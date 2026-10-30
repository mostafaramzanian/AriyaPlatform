import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { HrEmployeesView } from '../HrEmployeesView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import {
  createHrEmployee,
  fetchHrEmployeeSummary,
  fetchHrEmployees,
  fetchNextHrEmployeeCode,
  fetchHrPositions,
  fetchHrUnits,
} from '@/lib/hr-api';
import { fetchDirectory } from '@/lib/directory-api';
import { assignCoreRole, fetchAssignableRoles } from '@/lib/rbac-api';
import { createUserAccount } from '@/lib/users-api';
import { UNIT_IT, POS_ENGINEER, employee, employeeDetail, page, position, unit } from './hr-fixtures';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrEmployees: jest.fn(),
  fetchHrUnits: jest.fn(),
  fetchHrPositions: jest.fn(),
  createHrEmployee: jest.fn(),
  fetchHrEmployeeSummary: jest.fn(),
  fetchNextHrEmployeeCode: jest.fn(),
  importHrEmployees: jest.fn(),
  downloadHrEmployeesXlsx: jest.fn(),
}));

jest.mock('@/lib/directory-api', () => ({
  ...jest.requireActual('@/lib/directory-api'),
  fetchDirectory: jest.fn(),
}));

jest.mock('@/lib/rbac-api', () => ({
  ...jest.requireActual('@/lib/rbac-api'),
  fetchAssignableRoles: jest.fn(),
  assignCoreRole: jest.fn(),
}));

jest.mock('@/lib/users-api', () => ({
  ...jest.requireActual('@/lib/users-api'),
  createUserAccount: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const employeesMock = fetchHrEmployees as jest.MockedFunction<typeof fetchHrEmployees>;
const unitsMock = fetchHrUnits as jest.MockedFunction<typeof fetchHrUnits>;
const positionsMock = fetchHrPositions as jest.MockedFunction<typeof fetchHrPositions>;
const summaryMock = fetchHrEmployeeSummary as jest.MockedFunction<typeof fetchHrEmployeeSummary>;
const createMock = createHrEmployee as jest.MockedFunction<typeof createHrEmployee>;
const nextCodeMock = fetchNextHrEmployeeCode as jest.MockedFunction<
  typeof fetchNextHrEmployeeCode
>;
const directoryMock = fetchDirectory as jest.MockedFunction<typeof fetchDirectory>;
const rolesMock = fetchAssignableRoles as jest.MockedFunction<typeof fetchAssignableRoles>;
const assignRoleMock = assignCoreRole as jest.MockedFunction<typeof assignCoreRole>;
const createUserMock = createUserAccount as jest.MockedFunction<typeof createUserAccount>;

const READ = 'hr.employees.read';
const MANAGE = 'hr.employees.manage';
const ORG_READ = 'hr.organization.read';
const POS_READ = 'hr.positions.read';
const USERS_READ = 'admin.users.read';
const ROLES_ASSIGN = 'admin.roles.assign';

function grant(permissions: string[], isLoading = false) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

/** Elements are reached by id: the create form duplicates several filter labels. */
const byId = <T extends HTMLElement>(id: string) => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
};

const FORBIDDEN = 'برای مشاهده پرونده‌های پرسنلی به مجوز hr.employees.read نیاز دارید.';

function settleCatalogues() {
  unitsMock.mockResolvedValue(page([unit()]));
  positionsMock.mockResolvedValue(page([position()]));
}

describe('HrEmployeesView', () => {
  beforeEach(() => {
    grant([READ, MANAGE, ORG_READ, POS_READ]);
    employeesMock.mockResolvedValue(page([employee()], 1));
    summaryMock.mockResolvedValue({
      total: 1284,
      active: 1200,
      linkedAccounts: 856,
      missingAccounts: 428,
      activeUnits: 24,
      units: 30,
      positions: 60,
      activePositions: 54,
      withoutAssignment: 3,
      hiredLast90Days: 12,
      monthlyHires: [2, 4, 3, 6, 5, 8],
    });
    settleCatalogues();
    // The create form reads these only when opened and only with the right grants; the
    // defaults keep an unopened form from touching them and an opened one deterministic.
    createMock.mockResolvedValue(employeeDetail());
    nextCodeMock.mockResolvedValue({ employeeCode: 'EMP-1405-1000' });
    rolesMock.mockResolvedValue([]);
    assignRoleMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('waits for the permission answer before it decides what to show', () => {
    grant([], true);

    render(<HrEmployeesView />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-employees')).not.toBeInTheDocument();
    // No request is issued while the grant is still unknown.
    expect(employeesMock).not.toHaveBeenCalled();
  });

  it('refuses the screen without hr.employees.read and reads nothing', () => {
    grant([]);

    render(<HrEmployeesView />);

    expect(screen.getByText(FORBIDDEN)).toBeInTheDocument();
    expect(screen.queryByTestId('hr-employee-table')).not.toBeInTheDocument();
    expect(employeesMock).not.toHaveBeenCalled();
  });

  it('renders the real list route, each row linking to its detail route', async () => {
    employeesMock.mockResolvedValue(page([employee({ id: 'emp-7', employeeCode: 'E-7' })], 1));

    render(<HrEmployeesView />);

    const link = await screen.findByTestId('hr-employee-link-E-7');
    expect(link).toHaveAttribute('href', '/admin/hr/employees/emp-7');

    // Scoped to the table: the unit and position names are also the filter `<option>`
    // labels, so an unscoped query would match the filter as well as the row.
    const table = within(screen.getByTestId('hr-employee-table'));
    // The unit and the position come from the derived assignment, not from the employee row.
    // The expected strings are taken FROM THE FIXTURE rather than retyped: these labels carry
    // a Persian zero-width non-joiner, and a hand-copied literal is a different string which
    // would then fail for a reason that has nothing to do with the screen under test.
    expect(table.getByText(unit().name)).toBeInTheDocument();
    // The title legitimately renders twice: under the name (job title) and in the سمت column.
    expect(table.getAllByText(position().title).length).toBeGreaterThan(0);
  });

  it('never renders security metadata even when the API returns it', async () => {
    employeesMock.mockResolvedValue(
      page([
        employee({
          passwordHash: 'super-secret-hash',
          tokenVersion: 7,
        } as never),
      ]),
    );

    render(<HrEmployeesView />);

    await screen.findByTestId('hr-employee-table');
    expect(screen.queryByText('super-secret-hash')).not.toBeInTheDocument();
    // The tenant is never echoed back to the operator either.
    expect(screen.queryByText('tenant-hr-2b')).not.toBeInTheDocument();
  });

  it('debounces typing into a single server-backed search request', async () => {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.type(byId<HTMLInputElement>('hr-employee-search'), 'نوری');

    await waitFor(
      () =>
        expect(employeesMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: 'نوری' }),
        ),
      { timeout: 5000 },
    );
    // A filter change is a NEW query: it goes back to page one.
    expect(employeesMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });

  it('sends the status filter to the server instead of filtering locally', async () => {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.selectOptions(
      byId<HTMLSelectElement>('hr-employee-status-filter'),
      'TERMINATED',
    );

    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'TERMINATED', page: 1 }),
      ),
    );
  });

  it('scopes by unit and drops a position that does not belong to the new unit', async () => {
    unitsMock.mockResolvedValue(page([unit(), unit({ id: 'unit-2', code: 'U-200' })]));
    positionsMock.mockResolvedValue(
      page([position(), position({ id: 'pos-2', organizationUnitId: 'unit-2' })]),
    );

    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.selectOptions(byId<HTMLSelectElement>('hr-employee-unit-filter'), 'unit-1');
    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationUnitId: 'unit-1' }),
      ),
    );

    // pos-1 is a legal filter for unit-1 …
    await userEvent.selectOptions(byId<HTMLSelectElement>('hr-employee-position-filter'), 'pos-1');
    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationUnitId: 'unit-1', positionId: 'pos-1' }),
      ),
    );

    // … but not for unit-2, so switching units must clear it rather than send it.
    await userEvent.selectOptions(byId<HTMLSelectElement>('hr-employee-unit-filter'), 'unit-2');

    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationUnitId: 'unit-2' }),
      ),
    );
    const lastCall = employeesMock.mock.calls.at(-1)?.[0];
    expect(lastCall?.positionId).toBeUndefined();
    expect(byId<HTMLSelectElement>('hr-employee-position-filter').value).toBe('');
  });

  it('distinguishes an honestly empty tenant from an empty filter result', async () => {
    employeesMock.mockResolvedValue(page([]));

    render(<HrEmployeesView />);

    expect(await screen.findByText('هنوز پرونده پرسنلی ثبت نشده است.')).toBeInTheDocument();

    await userEvent.selectOptions(byId<HTMLSelectElement>('hr-employee-status-filter'), 'ACTIVE');

    expect(await screen.findByText('هیچ کارمندی با این فیلترها یافت نشد.')).toBeInTheDocument();
  });

  it('renders a 403 from the list route as forbidden, with no retry', async () => {
    employeesMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));

    render(<HrEmployeesView />);

    expect(await screen.findByText('شما به این بخش دسترسی ندارید.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).not.toBeInTheDocument();
  });

  it('renders a retryable failure and re-reads the same query', async () => {
    employeesMock.mockRejectedValueOnce(
      new CoreApiError('دریافت فهرست کارکنان با خطا مواجه شد.', 500),
    );

    render(<HrEmployeesView />);

    expect(await screen.findByText('دریافت فهرست کارکنان با خطا مواجه شد.')).toBeInTheDocument();

    employeesMock.mockResolvedValue(page([employee()], 1));
    await userEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    expect(await screen.findByTestId('hr-employee-table')).toBeInTheDocument();
  });

  it('disables the previous control on page one and pages forward through the server', async () => {
    employeesMock.mockResolvedValue(page([employee()], 45));

    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    expect(screen.getByTestId('hr-employee-prev')).toBeDisabled();

    await userEvent.click(screen.getByTestId('hr-employee-next'));

    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
    );
    expect(screen.getByTestId('hr-employee-prev')).toBeEnabled();
  });

  it('hides every mutation control without hr.employees.manage', async () => {
    grant([READ]);

    render(<HrEmployeesView />);

    await screen.findByTestId('hr-employee-table');
    expect(screen.queryByTestId('hr-employee-create-open')).not.toBeInTheDocument();
    // And it does not read the catalogues it has no permission for.
    expect(unitsMock).not.toHaveBeenCalled();
    expect(positionsMock).not.toHaveBeenCalled();
  });

  it('disables creation when manage is held without the catalogue reads', async () => {
    grant([READ, MANAGE]);

    render(<HrEmployeesView />);

    await screen.findByTestId('hr-employee-table');
    expect(screen.getByTestId('hr-employee-create-open')).toBeDisabled();
    expect(
      screen.getByText(
        'برای ثبت پرونده جدید، مجوز خواندن چارت سازمانی (hr.organization.read) و سمت‌ها (hr.positions.read) نیز لازم است.',
      ),
    ).toBeInTheDocument();
  });

  it('renders the KPI strip from the directory summary', async () => {
    render(<HrEmployeesView />);

    await screen.findByTestId('hr-employee-kpis');
    expect(screen.getByText('کل پرسنل ثبت‌شده')).toBeInTheDocument();
    expect(screen.getByText('حساب‌های فعال سامانه')).toBeInTheDocument();
    expect(summaryMock).toHaveBeenCalledTimes(1);
  });

  it('lists employees even when the summary read fails', async () => {
    summaryMock.mockRejectedValue(new CoreApiError('boom', 500));

    render(<HrEmployeesView />);

    // The KPI strip is a complement, not a gate: the register still renders.
    await screen.findByTestId('hr-employee-table');
    expect(screen.queryByTestId('hr-employee-kpis')).not.toBeInTheDocument();
  });

  it('sends the account-linkage filter to the server', async () => {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.selectOptions(
      byId<HTMLSelectElement>('hr-employee-account-filter'),
      'unlinked',
    );

    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ linked: false, page: 1 }),
      ),
    );
  });

  it('shows each applied filter as a removable chip and clears them all', async () => {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.selectOptions(
      byId<HTMLSelectElement>('hr-employee-status-filter'),
      'ACTIVE',
    );
    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'ACTIVE' }),
      ),
    );
    expect(await screen.findByText(/وضعیت: فعال/)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('hr-employee-clear-filters'));
    await waitFor(() =>
      expect(employeesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined }),
      ),
    );
    expect(screen.queryByText(/وضعیت: فعال/)).not.toBeInTheDocument();
  });

  it('hides a column from the table through the column settings', async () => {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');

    await userEvent.click(screen.getByTestId('hr-employee-columns'));
    await userEvent.click(screen.getByRole('menu').querySelectorAll('input[type=checkbox]')[0]);

    // The first toggleable column is «کد پرسنلی» — its header is gone.
    const table = within(screen.getByTestId('hr-employee-table'));
    expect(table.queryByText('کد پرسنلی')).not.toBeInTheDocument();
    expect(table.queryByText('E-001')).not.toBeInTheDocument();
  });

  // __HR_EMPLOYEES_SPEC_PART_4__

  // --- The redesigned create form (Stitch «افزودن و ثبت پرونده پرسنلی جدید») ---------

  async function openCreateForm() {
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employee-table');
    await userEvent.click(screen.getByTestId('hr-employee-create-open'));
    await screen.findByTestId('hr-employee-create-form');
  }

  it('renders the redesigned card: title, live status pill and the security note', async () => {
    await openCreateForm();

    expect(screen.getByText('افزودن و ثبت پرونده پرسنلی جدید')).toBeInTheDocument();
    // The breadcrumb row names the page's place in the tree.
    expect(screen.getByText('پرسنل و پرونده‌ها')).toBeInTheDocument();
    expect(screen.getByText('فرم ثبت پرسنل جدید')).toBeInTheDocument();
    // The security pill is live on the title row.
    expect(screen.getByText('امنیت داده‌های منابع انسانی فعال است')).toBeInTheDocument();
    // The four Stitch sections render in order, each reachable from the stepper.
    for (const id of ['section-org', 'section-identity', 'section-sso', 'section-contact']) {
      expect(document.getElementById(id)).toBeInTheDocument();
      expect(screen.getByTestId(`hr-step-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByText('اطلاعات سازمانی، پست و قرارداد')).toBeInTheDocument();
    expect(screen.getByText('مشخصات هویتی و ثبت احوال')).toBeInTheDocument();
    expect(screen.getByText('شناسه کاربری هسته، SSO و سطوح دسترسی')).toBeInTheDocument();
    expect(screen.getByText('اطلاعات تماس، ارتباطات و محل سکونت')).toBeInTheDocument();
    // Header + sticky-bar actions.
    expect(screen.getByTestId('hr-employee-draft-export')).toBeInTheDocument();
    expect(screen.getByTestId('hr-employee-draft-save')).toBeInTheDocument();
    // The footer note must be TRUE for this system: no approval workflow exists, so the
    // old mock's «کارتال» sentence is replaced with what actually happens after a create.
    // The sentence is split by the «فعال» <strong>, so match a node containing a part.
    expect(screen.getByText(/پس از ثبت اولیه، پرونده با وضعیت/)).toBeInTheDocument();
    expect(screen.getByText('«فعال»')).toBeInTheDocument();
  });

  it('saves a local draft, restores it on reopen, and exports it as JSON', async () => {
    // jsdom does not implement the object-URL API — define it so it can be spied on.
    if (typeof URL.createObjectURL !== 'function') {
      Object.defineProperty(URL, 'createObjectURL', { value: () => '', writable: true });
      Object.defineProperty(URL, 'revokeObjectURL', { value: () => undefined, writable: true });
    }
    const createObjectURL = jest
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:draft');
    const revokeObjectURL = jest
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined);
    const anchorClick = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    await openCreateForm();
    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'EMP-1405-0001');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-national-code'), '0012345678');
    await userEvent.click(screen.getByTestId('hr-employee-draft-save'));

    // The note is honest: files are excluded from the local snapshot.
    expect(await screen.findByTestId('hr-employee-draft-note')).toHaveTextContent(
      'پیش‌نویس روی این مرورگر ذخیره شد',
    );
    const raw = window.localStorage.getItem('hr-employee-create-draft');
    expect(raw).toBeTruthy();
    const draft = JSON.parse(raw!);
    expect(draft.employeeCode).toBe('EMP-1405-0001');
    expect(draft.nationalCode).toBe('0012345678');
    expect(draft).not.toHaveProperty('avatarFile');
    expect(draft).not.toHaveProperty('signatureFile');

    // Reopening the form hydrates the draft.
    await userEvent.click(screen.getByText('انصراف'));
    await screen.findByTestId('hr-employee-table');
    await userEvent.click(screen.getByTestId('hr-employee-create-open'));
    await screen.findByTestId('hr-employee-create-form');
    expect(byId<HTMLInputElement>('hr-employee-code').value).toBe('EMP-1405-0001');

    // The header «خروجی پیش‌نویس» produces a downloadable blob.
    await userEvent.click(screen.getByTestId('hr-employee-draft-export'));
    expect(createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();

    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
    anchorClick.mockRestore();
    window.localStorage.removeItem('hr-employee-create-draft');
  });

  it('fills the code field through the «تولید‌خودکار» chip', async () => {
    nextCodeMock.mockResolvedValue({ employeeCode: 'EMP-1405-1042' });
    await openCreateForm();

    await userEvent.click(screen.getByTestId('hr-employee-code-autogenerate'));

    await waitFor(() => expect(nextCodeMock).toHaveBeenCalledTimes(1));
    expect(byId<HTMLInputElement>('hr-employee-code').value).toBe('EMP-1405-1042');
  });

  it('offers ACTIVE employees as the direct-manager select, never a raw UUID field', async () => {
    await openCreateForm();

    const manager = byId<HTMLSelectElement>('hr-employee-manager');
    expect(manager.tagName).toBe('SELECT');
    // The manager read is the form's own bounded read of ACTIVE employees.
    expect(employeesMock).toHaveBeenCalledWith(expect.objectContaining({ status: 'ACTIVE' }));
    // The fixture employee is offered by name+code, and the empty option means «no manager».
    expect(within(manager).getByRole('option', { name: /E-1042/ })).toBeInTheDocument();
    expect(within(manager).getByRole('option', { name: 'بدون مدیر مستقیم' })).toBeInTheDocument();
  });

  it('degrades the SSO picker to manual entry and names the missing grant', async () => {
    // Default grant set has no admin.users.read — the directory must NOT be requested.
    await openCreateForm();

    expect(directoryMock).not.toHaveBeenCalled();
    expect(screen.getByText(/به مجوز admin\.users\.read نیاز دارید/)).toBeInTheDocument();
    expect(byId('hr-employee-user-id')).toBeInTheDocument();
  });

  it('searches the directory, links an account and sends its id in the payload', async () => {
    grant([READ, MANAGE, ORG_READ, POS_READ, USERS_READ]);
    settleCatalogues();
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    directoryMock.mockResolvedValue({
      items: [
        {
          id: uuid,
          firstName: 'سارا',
          lastName: 'مرادی',
          email: 's.moradi@ariaerp.ir',
          phone: null,
          avatarUrl: null,
          status: 'ACTIVE',
          department: null,
          jobTitle: null,
          extension: null,
          managerId: null,
          manager: null,
        },
      ],
      hasMore: false,
    });
    await openCreateForm();

    await userEvent.type(byId<HTMLInputElement>('hr-employee-sso-search'), 'مرادی');
    await userEvent.click(screen.getByTestId('hr-employee-sso-search-submit'));

    const option = await screen.findByTestId(`hr-employee-sso-option-${uuid}`);
    await userEvent.click(option);

    expect(screen.getByTestId('hr-employee-sso-linked')).toHaveTextContent('سارا مرادی');

    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'E-3001');
    fireEvent.change(byId<HTMLInputElement>('hr-employee-start-date'), {
      target: { value: '2026-04-01' },
    });
    await userEvent.selectOptions(byId('hr-employee-unit'), UNIT_IT);
    await userEvent.selectOptions(byId('hr-employee-position'), POS_ENGINEER);
    await userEvent.click(screen.getByTestId('hr-employee-create-submit'));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ userId: uuid }));
  });

  it('refuses an access level without a linked login before any request is sent', async () => {
    grant([READ, MANAGE, ORG_READ, POS_READ, ROLES_ASSIGN]);
    settleCatalogues();
    rolesMock.mockResolvedValue([
      { id: 'role-1', name: 'viewer', displayName: 'کارشناس', description: null, hierarchy: 1 },
    ]);
    await openCreateForm();

    await userEvent.selectOptions(byId('hr-employee-access-level'), 'role-1');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'E-3002');
    fireEvent.change(byId<HTMLInputElement>('hr-employee-start-date'), {
      target: { value: '2026-04-01' },
    });
    await userEvent.selectOptions(byId('hr-employee-unit'), UNIT_IT);
    await userEvent.selectOptions(byId('hr-employee-position'), POS_ENGINEER);
    await userEvent.click(screen.getByTestId('hr-employee-create-submit'));

    expect(
      await screen.findByText(
        'برای اعمال سطح دسترسی اولیه، ابتدا حساب کاربری هسته (SSO) را متصل یا بسازید.',
      ),
    ).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();
    expect(assignRoleMock).not.toHaveBeenCalled();
  });

  it('creates the personnel record first, then grants the chosen role', async () => {
    grant([READ, MANAGE, ORG_READ, POS_READ, ROLES_ASSIGN]);
    settleCatalogues();
    rolesMock.mockResolvedValue([
      {
        id: 'role-1',
        name: 'viewer',
        displayName: 'کارشناس',
        description: 'دسترسی فنی',
        hierarchy: 1,
      },
    ]);
    createMock.mockResolvedValue(employeeDetail({ employeeCode: 'E-3003' }));
    assignRoleMock.mockResolvedValue(undefined);
    await openCreateForm();

    expect(rolesMock).toHaveBeenCalledTimes(1);
    await userEvent.selectOptions(byId('hr-employee-access-level'), 'role-1');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'E-3003');
    fireEvent.change(byId<HTMLInputElement>('hr-employee-start-date'), {
      target: { value: '2026-04-01' },
    });
    await userEvent.selectOptions(byId('hr-employee-unit'), UNIT_IT);
    await userEvent.selectOptions(byId('hr-employee-position'), POS_ENGINEER);
    // The SSO link comes from manual entry here (no directory grant in this set) —
    // a valid UUID satisfies the form and the DTO alike.
    await userEvent.type(
      byId<HTMLInputElement>('hr-employee-user-id'),
      '0f0f9d34-9d1b-4a5e-8f6d-2b7a1c2d3e4f',
    );
    await userEvent.click(screen.getByTestId('hr-employee-create-submit'));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    // The access level is NEVER inside the HR payload — HR owns no roles.
    expect(createMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ accessRoleId: expect.anything() }),
    );
    await waitFor(() => expect(assignRoleMock).toHaveBeenCalledTimes(1));
    expect(assignRoleMock).toHaveBeenCalledWith(
      '0f0f9d34-9d1b-4a5e-8f6d-2b7a1c2d3e4f',
      'role-1',
    );
    expect(await screen.findByTestId('hr-notice-ok')).toHaveTextContent(
      'پرونده E-3003 ثبت شد و سطح دسترسی اولیه اعمال گردید.',
    );
  });

  it('provisions a NEW account first, then links its id to the personnel record', async () => {
    grant([READ, MANAGE, ORG_READ, POS_READ]);
    settleCatalogues();
    createUserMock.mockResolvedValue({
      user: { id: 'aaaaaaaa-1111-4111-8111-222222222222', email: 'new@aria.local' },
      temporaryPassword: 'Aria-temp-123',
    });
    createMock.mockResolvedValue(employeeDetail({ employeeCode: 'E-4001' }));
    await openCreateForm();

    await userEvent.click(screen.getByTestId('hr-employee-account-mode-create'));
    await userEvent.type(byId<HTMLInputElement>('hr-employee-new-email'), 'new@aria.local');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'E-4001');
    fireEvent.change(byId<HTMLInputElement>('hr-employee-start-date'), {
      target: { value: '2026-04-01' },
    });
    await userEvent.selectOptions(byId('hr-employee-unit'), UNIT_IT);
    await userEvent.selectOptions(byId('hr-employee-position'), POS_ENGINEER);
    await userEvent.type(byId<HTMLInputElement>('hr-employee-first-name'), 'سارا');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-national-code'), '0012345678');
    await userEvent.click(screen.getByTestId('hr-employee-create-submit'));

    await waitFor(() => expect(createUserMock).toHaveBeenCalledTimes(1));
    expect(createUserMock).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'new@aria.local', firstName: 'سارا' }),
    );
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    // The personnel record links the PROVISIONED id and carries the profile fields.
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'aaaaaaaa-1111-4111-8111-222222222222',
        firstName: 'سارا',
        nationalCode: '0012345678',
      }),
    );
    const notice = await screen.findByTestId('hr-notice-ok');
    expect(notice).toHaveTextContent('پرونده E-4001 ثبت شد');
    expect(notice).toHaveTextContent('Aria-temp-123');
  });

  it('states a partial success when the record exists but the role grant fails', async () => {
    grant([READ, MANAGE, ORG_READ, POS_READ, ROLES_ASSIGN]);
    settleCatalogues();
    rolesMock.mockResolvedValue([
      { id: 'role-1', name: 'viewer', displayName: 'کارشناس', description: null, hierarchy: 1 },
    ]);
    createMock.mockResolvedValue(employeeDetail({ employeeCode: 'E-3004' }));
    assignRoleMock.mockRejectedValue(
      new CoreApiError('نشست شما منقضی شده است. لطفاً دوباره وارد شوید.', 401),
    );
    await openCreateForm();

    await userEvent.selectOptions(byId('hr-employee-access-level'), 'role-1');
    await userEvent.type(byId<HTMLInputElement>('hr-employee-code'), 'E-3004');
    fireEvent.change(byId<HTMLInputElement>('hr-employee-start-date'), {
      target: { value: '2026-04-01' },
    });
    await userEvent.selectOptions(byId('hr-employee-unit'), UNIT_IT);
    await userEvent.selectOptions(byId('hr-employee-position'), POS_ENGINEER);
    await userEvent.type(
      byId<HTMLInputElement>('hr-employee-user-id'),
      '0f0f9d34-9d1b-4a5e-8f6d-2b7a1c2d3e4f',
    );
    await userEvent.click(screen.getByTestId('hr-employee-create-submit'));

    // The employee exists; hiding that would send the operator to create a duplicate.
    const notice = await screen.findByTestId('hr-notice-error');
    expect(notice).toHaveTextContent(
      'پرونده E-3004 ثبت شد، اما اعطای سطح دسترسی اولیه ناموفق بود',
    );
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  /**
   * THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md) on «بارگذاری گروهی پرسنل»,
   * which previously had NEITHER dismissal path. Both ways out are asserted, plus the one
   * click that must NOT dismiss — a click inside the card.
   */
  it('closes the bulk-import dialog on Escape and on a click on the empty backdrop', async () => {
    const user = userEvent.setup();
    render(<HrEmployeesView />);
    await screen.findByTestId('hr-employees');

    const dialogId = 'hr-employee-import-dialog';
    const openImport = async () => {
      await user.click(screen.getByTestId('hr-employee-import-open'));
      return screen.findByTestId(dialogId);
    };

    await openImport();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId(dialogId)).not.toBeInTheDocument());

    // A click on the backdrop itself is the empty area; `fireEvent` dispatches exactly there.
    const dialog = await openImport();
    await user.click(within(dialog).getByText('بارگذاری گروهی پرسنل'));
    expect(screen.getByTestId(dialogId)).toBeInTheDocument();
    fireEvent.click(dialog);
    await waitFor(() => expect(screen.queryByTestId(dialogId)).not.toBeInTheDocument());
  });
});
