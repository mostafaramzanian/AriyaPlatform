import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'fs';
import { join } from 'path';

import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import {
  HR_MAX_LEAVE_TYPE_CODE_LENGTH,
  HR_MAX_LEAVE_TYPE_NAME_LENGTH,
  HR_MAX_PAGE_SIZE,
  createHrLeaveType,
  fetchHrLeaveTypes,
  setHrLeaveTypeStatus,
} from '@/lib/hr-api';
import { HrLeaveTypesPanel } from '../HrLeaveTypesPanel';
import { leaveType, page } from './hr-fixtures';

/**
 * CONFIGURATION BRIEF: the leave-type CATALOGUE as the Settings Center mounts it
 * (`?tab=hr&view=leave-types`, through `HrSettingsView`).
 *
 * WHAT THESE SPECS ARE FOR. This panel IS the card the leave register used to host, moved whole: the
 * same endpoint, the same two grants and the same single lifecycle act. The claims that only THIS
 * surface can get wrong therefore are:
 *
 *   * that it reads through the REAL client at the API's own page cap, and issues NOTHING without
 *     `hr.leave.read` — the refusal is on screen, never a 403 on the wire;
 *   * that the ONE lifecycle act asks for the state OPPOSITE the one the SERVER last sent, chosen
 *     from `type.status` rather than from anything this screen remembers, and that the list is
 *     RE-READ afterwards instead of being patched locally;
 *   * that `code` is an IDENTITY node: sent on create, never as an edit;
 *   * that a holder of the read alone gets the catalogue fully readable and an em dash where the
 *     action would be — never a disabled button implying a grant might unlock it;
 *   * that a failed read renders the server's own state with a retry, and never a fallback row.
 *
 * THE PERMISSION SIGNAL IS STUBBED, THE CLIENT IS NOT: `useCorePermissions` is mocked because a spec
 * cannot enrol a user, while everything else is the production module (`jest.requireActual`).
 */

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrLeaveTypes: jest.fn(),
  createHrLeaveType: jest.fn(),
  setHrLeaveTypeStatus: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const catalogueMock = fetchHrLeaveTypes as jest.MockedFunction<typeof fetchHrLeaveTypes>;
const createTypeMock = createHrLeaveType as jest.MockedFunction<typeof createHrLeaveType>;
const toggleTypeMock = setHrLeaveTypeStatus as jest.MockedFunction<typeof setHrLeaveTypeStatus>;

/** The two grants `LeaveTypesController` declares: the read, and the write every act answers to. */
const READ = 'hr.leave.read';
const MANAGE = 'hr.leave.manage';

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

/** Elements are reached by id where the labels alone would be ambiguous. */
const byId = <T extends HTMLElement>(id: string) => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing #${id}`);
  return element as T;
};
describe('HrLeaveTypesPanel', () => {
  beforeEach(() => {
    grant([READ, MANAGE]);
    catalogueMock.mockResolvedValue(page([leaveType()]));
    createTypeMock.mockResolvedValue(
      leaveType({ id: 'lt-2', code: 'SICK', name: 'مرخصی استعلاجی' })
    );
    toggleTypeMock.mockResolvedValue(leaveType({ status: 'INACTIVE' }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // -- The read, its grant and its cap -----------------------------------------------------------

  it('reads the catalogue through the real client, at the cap, and renders the server’s own row', async () => {
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    // The cap, not a page: this list is a CATALOGUE, and a tenant that had to page through its own
    // leave kinds to find one would be reading a truncated policy.
    expect(catalogueMock).toHaveBeenCalledWith({ pageSize: HR_MAX_PAGE_SIZE });

    const row = within(screen.getByTestId('hr-leave-type-row-lt-1'));
    expect(row.getByText('ANNUAL')).toBeInTheDocument();
    expect(row.getByText('مرخصی استحقاقی')).toBeInTheDocument();
  });

  it('refuses without hr.leave.read, and asks for nothing at all', async () => {
    grant([MANAGE]);
    render(<HrLeaveTypesPanel />);

    expect(await screen.findByText(/hr\.leave\.read/)).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-catalogue')).not.toBeInTheDocument();
    expect(catalogueMock).not.toHaveBeenCalled();
    // A write grant is not a read grant: even the form stays away while the read is refused.
    expect(screen.queryByTestId('hr-leave-type-submit')).not.toBeInTheDocument();
  });

  it('waits for the permission answer before it issues any read', () => {
    grant([READ, MANAGE], true);
    render(<HrLeaveTypesPanel />);

    // A loading permission state is not an empty one: neither a read nor a refusal yet.
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-catalogue')).not.toBeInTheDocument();
    expect(catalogueMock).not.toHaveBeenCalled();
  });

  it('renders a failed read as a retryable state, and invents no rows to fill the gap', async () => {
    const user = userEvent.setup();
    catalogueMock.mockRejectedValue(new CoreApiError('دسترسی ممکن نیست.', 500));
    render(<HrLeaveTypesPanel />);

    // The card states its OWN sentence — the catalogue's read is a list, not a record, so there is no
    // server sentence to carry here — and it offers the retry a failed read can still pass.
    expect(await screen.findByText('دریافت انواع مرخصی با خطا مواجه شد.')).toBeInTheDocument();
    expect(screen.getByText('تلاش دوباره')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-type-table')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-type-row-lt-1')).not.toBeInTheDocument();

    // A failed read is a failure the server can answer differently the second time, so the retry
    // re-reads the same endpoint and the previous failure leaves the screen with it.
    catalogueMock.mockResolvedValue(page([leaveType()]));
    await user.click(screen.getByText('تلاش دوباره'));

    await waitFor(() => expect(catalogueMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('hr-leave-type-table')).toBeInTheDocument();
    expect(screen.queryByText('دریافت انواع مرخصی با خطا مواجه شد.')).not.toBeInTheDocument();
  });

  it('holds no taxonomy of its own: the kinds are the tenant’s rows, and the API’s bounds are shown', async () => {
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    expect(byId('hr-leave-type-code')).toHaveAttribute(
      'maxLength',
      String(HR_MAX_LEAVE_TYPE_CODE_LENGTH)
    );
    expect(byId('hr-leave-type-name')).toHaveAttribute(
      'maxLength',
      String(HR_MAX_LEAVE_TYPE_NAME_LENGTH)
    );

    // The same claim in the shipped source, where no comment can excuse it: no built-in list of
    // kinds, and the two grants the controller declares are the only authority named anywhere.
    const source = readFileSync(join(__dirname, '..', 'HrLeaveTypesPanel.tsx'), 'utf8');
    expect(source).not.toMatch(/'ANNUAL'|'SICK'|DEFAULT_LEAVE_TYPES/);
    expect(source).toContain('hr.leave.read');
    expect(source).toContain('hr.leave.manage');
  });

  // -- The one lifecycle act, and the grant it answers to ----------------------------------------

  it('adds a kind only when both fields are stated, then RE-READS the catalogue', async () => {
    const user = userEvent.setup();
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    const submit = screen.getByTestId('hr-leave-type-submit');
    expect(submit).toBeDisabled();

    await user.type(byId('hr-leave-type-code'), 'SICK');
    expect(submit).toBeDisabled(); // the name is still missing
    await user.type(byId('hr-leave-type-name'), 'مرخصی استعلاجی');
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() =>
      expect(createTypeMock).toHaveBeenCalledWith({ code: 'SICK', name: 'مرخصی استعلاجی' })
    );
    // `status` never travels: a new entry's lifecycle state is the server's own constant.
    expect(createTypeMock.mock.calls[0][0]).not.toHaveProperty('status');
    // The entry the panel now names is the SERVER's row, so the list is RE-READ, never patched here.
    await waitFor(() => expect(catalogueMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('نوع مرخصی «مرخصی استعلاجی» ثبت شد.')).toBeInTheDocument();
  });

  it('retires a kind rather than deleting it, choosing the next state from the server’s own', async () => {
    const user = userEvent.setup();
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    // The button asks for the state OPPOSITE to the one the server sent — a type that has ever been
    // requested cannot be deleted from under its own history (`ON DELETE RESTRICT`).
    expect(screen.getByTestId('hr-leave-type-toggle-lt-1')).toHaveTextContent('بازنشستگی');
    await user.click(screen.getByTestId('hr-leave-type-toggle-lt-1'));

    await waitFor(() => expect(toggleTypeMock).toHaveBeenCalledWith('lt-1', 'INACTIVE'));
    // `code` is an identity node, exactly as it is on `OrganizationUnit`: never sent as an edit, so a
    // report that cites it keeps citing the same entry.
    expect(toggleTypeMock.mock.calls[0]).toHaveLength(2);
    await waitFor(() => expect(catalogueMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('نوع مرخصی «مرخصی استحقاقی» بازنشسته شد.')).toBeInTheDocument();
  });

  it('returns a retired kind to use, reading the direction from the state the server sent', async () => {
    const user = userEvent.setup();
    catalogueMock.mockResolvedValue(page([leaveType({ status: 'INACTIVE' })]));
    toggleTypeMock.mockResolvedValue(leaveType({ status: 'ACTIVE' }));
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    expect(screen.getByTestId('hr-leave-type-toggle-lt-1')).toHaveTextContent(
      'بازگرداندن به استفاده'
    );
    await user.click(screen.getByTestId('hr-leave-type-toggle-lt-1'));

    await waitFor(() => expect(toggleTypeMock).toHaveBeenCalledWith('lt-1', 'ACTIVE'));
    expect(
      await screen.findByText('نوع مرخصی «مرخصی استحقاقی» دوباره در دسترس است.')
    ).toBeInTheDocument();
  });

  it('offers the catalogue and NO lifecycle control with the read alone', async () => {
    grant([READ]);
    render(<HrLeaveTypesPanel />);
    await screen.findByTestId('hr-leave-type-table');

    // Fully readable for a holder of the read, and no act offered that would answer 403 — not even as
    // a disabled button, which would imply that some grant were waiting to unlock it.
    expect(screen.getByTestId('hr-leave-type-row-lt-1')).toHaveTextContent('مرخصی استحقاقی');
    expect(screen.queryByTestId('hr-leave-type-toggle-lt-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-type-submit')).not.toBeInTheDocument();
    expect(screen.getByTestId('hr-leave-type-row-lt-1')).toHaveTextContent('—');
    expect(toggleTypeMock).not.toHaveBeenCalled();
    expect(createTypeMock).not.toHaveBeenCalled();
  });
});
