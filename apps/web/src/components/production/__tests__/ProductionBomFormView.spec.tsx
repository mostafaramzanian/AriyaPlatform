import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ProductionBomFormView } from '../ProductionBomFormView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  createProductionBom,
  fetchProductionBom,
  fetchProductionBomItems,
  fetchProductionBomSummary,
  updateProductionBom,
} from '@/lib/production-api';
import { fetchDirectory } from '@/lib/directory-api';

const pushMock = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: jest.fn(), refresh: jest.fn() }),
}));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/production-api', () => ({
  ...jest.requireActual('@/lib/production-api'),
  createProductionBom: jest.fn(),
  updateProductionBom: jest.fn(),
  fetchProductionBom: jest.fn(),
  fetchProductionBomItems: jest.fn(),
  fetchProductionBomSummary: jest.fn(),
}));

jest.mock('@/lib/directory-api', () => ({
  ...jest.requireActual('@/lib/directory-api'),
  fetchDirectory: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const createMock = createProductionBom as jest.MockedFunction<typeof createProductionBom>;
const updateMock = updateProductionBom as jest.MockedFunction<typeof updateProductionBom>;
const fetchBomMock = fetchProductionBom as jest.MockedFunction<typeof fetchProductionBom>;
const itemsMock = fetchProductionBomItems as jest.MockedFunction<typeof fetchProductionBomItems>;
const summaryMock = fetchProductionBomSummary as jest.MockedFunction<
  typeof fetchProductionBomSummary
>;
const directoryMock = fetchDirectory as jest.MockedFunction<typeof fetchDirectory>;

/**
 * Phase PRODUCTION-BOM (Stitch redesign): the author form — create + draft edit.
 *
 * The specs pin the honesty contract the redesign keeps: the requester is the SESSION
 * user (locked, never an input), project/tree selects offer only refs the tenant stores
 * with a custom escape hatch, the approver select lists real directory members only when
 * `admin.users.read` is held (else the opaque input), and nothing the server owns is sent.
 */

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

function authState(user: { userId?: string; sub?: string; email?: string } | null = {
  userId: 'u-requester',
  email: 'req@x.ir',
}) {
  return {
    user,
    isLoading: false,
    error: null,
    isAuthenticated: user !== null,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
  } as ReturnType<typeof useAuth>;
}

const SUMMARY = {
  total: 4,
  statusCounts: { DRAFT: 3, SUBMITTED: 1, APPROVED: 0, REJECTED: 0 },
  activeItems: 2,
  inFlightChanges: 1,
  projectRefs: ['proj-100', 'proj-300'],
  productTreeRefs: ['tree-10'],
};

const MEMBERS = [
  { id: 'u-approver', firstName: 'سارا', lastName: 'نیک‌پی', email: 'sara@x.ir' },
  { id: 'u-requester', firstName: 'کاربر', lastName: 'جاری', email: 'req@x.ir' },
];

beforeEach(() => {
  jest.clearAllMocks();
  grant(['production.bom.manage', 'admin.users.read']);
  authMock.mockReturnValue(authState());
  summaryMock.mockResolvedValue(SUMMARY as never);
  directoryMock.mockResolvedValue({ items: MEMBERS, hasMore: false } as never);
  createMock.mockResolvedValue({ id: 'bom-9' } as never);
  updateMock.mockResolvedValue({ id: 'bom-1' } as never);
  itemsMock.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 } as never);
});

describe('ProductionBomFormView — gates and identity', () => {
  it('refuses without production.bom.manage and renders no form fields', () => {
    grant(['production.bom.read']);

    render(<ProductionBomFormView editBomId={null} />);

    expect(screen.queryByTestId('production-bom-form')).toBeNull();
    expect(screen.queryByLabelText(/عنوان ساختار مواد/)).toBeNull();
  });

  it('locks the requester to the session user instead of offering an input', async () => {
    render(<ProductionBomFormView editBomId={null} />);

    const requester = await screen.findByTestId('production-requester-locked');
    expect(requester).toHaveAttribute('readonly');
    await waitFor(() => expect(requester).toHaveValue('u-requester'));
  });

  it('feeds the project and tree selects from the stored distinct refs', async () => {
    const user = userEvent.setup();
    render(<ProductionBomFormView editBomId={null} />);

    // The custom dropdown replaces the native select: the labelled TRIGGER appears once
    // the summary resolves, and its options render when it opens.
    await waitFor(() =>
      expect(screen.getByLabelText(/پروژه مربوطه/).tagName).toBe('BUTTON')
    );
    await user.click(screen.getByLabelText(/پروژه مربوطه/));
    expect(await screen.findByRole('option', { name: 'proj-100' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'proj-300' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'پروژه جدید (ورود دستی)…' })
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const tree = screen.getByLabelText(/گره درخت محصول/);
    expect(tree.tagName).toBe('BUTTON');
    await user.click(tree);
    expect(await screen.findByRole('option', { name: 'tree-10' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'گره جدید (ورود دستی)…' })
    ).toBeInTheDocument();
  });

  it('falls back to the free-text input when the summary cannot be read', async () => {
    summaryMock.mockRejectedValue(new Error('boom'));

    render(<ProductionBomFormView editBomId={null} />);

    await waitFor(() => expect(summaryMock).toHaveBeenCalled());
    const project = await screen.findByLabelText(/پروژه مربوطه/);
    expect(project.tagName).toBe('INPUT');
  });

  it('offers real directory members as approver options when the grant is held', async () => {
    render(<ProductionBomFormView editBomId={null} />);

    await waitFor(() =>
      expect(screen.getByLabelText(/مدیر تاییدکننده نهایی/).tagName).toBe('BUTTON')
    );
    expect(directoryMock).toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText(/مدیر تاییدکننده نهایی/));
    expect(
      await screen.findByRole('option', { name: /سارا نیک‌پی/ })
    ).toBeInTheDocument();
  });

  it('keeps the opaque approver input when admin.users.read is absent', async () => {
    grant(['production.bom.manage']);

    render(<ProductionBomFormView editBomId={null} />);

    const approver = await screen.findByLabelText(/مدیر تاییدکننده نهایی/);
    expect(approver.tagName).toBe('INPUT');
    expect(directoryMock).not.toHaveBeenCalled();
  });
});

/** Open the labelled CoreSelect trigger and click the option by its visible label. */
async function pick(
  user: ReturnType<typeof userEvent.setup>,
  label: RegExp,
  optionName: string | RegExp
) {
  await user.click(screen.getByLabelText(label));
  fireEvent.click(await screen.findByRole('option', { name: optionName }));
}

describe('ProductionBomFormView — submit', () => {
  async function fillValidForm() {
    const user = userEvent.setup();
    render(<ProductionBomFormView editBomId={null} />);
    await user.type(await screen.findByLabelText(/عنوان ساختار مواد/), 'BOM تست');
    await waitFor(() =>
      expect(screen.getByLabelText(/پروژه مربوطه/).tagName).toBe('BUTTON')
    );
    await pick(user, /پروژه مربوطه/, 'proj-100');
    await pick(user, /گره درخت محصول/, 'tree-10');
    await waitFor(() =>
      expect(screen.getByLabelText(/مدیر تاییدکننده نهایی/).tagName).toBe('BUTTON')
    );
    await pick(user, /مدیر تاییدکننده نهایی/, /سارا نیک‌پی/);
    return user;
  }

  it('posts exactly the caller-owned fields and routes to the new BOM', async () => {
    const user = await fillValidForm();

    await user.click(screen.getByTestId('production-bom-form-submit'));

    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(createMock.mock.calls[0][0]).toEqual({
      title: 'BOM تست',
      projectRef: 'proj-100',
      productTreeRef: 'tree-10',
      requesterUserId: 'u-requester',
      approverUserId: 'u-approver',
    });
    expect(pushMock).toHaveBeenCalledWith('/admin/production/bom-9');
  });

  it('shows the self-approval hint and refuses to arm a submit the server would reject', async () => {
    const user = await fillValidForm();
    await pick(user, /مدیر تاییدکننده نهایی/, /کاربر جاری/);
    expect(await screen.findByTestId('production-bom-form-self-approval')).toBeInTheDocument();
    expect(screen.getByTestId('production-bom-form-submit')).toBeDisabled();
    await user.click(screen.getByTestId('production-bom-form-submit'));
    expect(createMock).not.toHaveBeenCalled();
  });

  it('renders the server error from its typed code instead of a raw English token', async () => {
    createMock.mockRejectedValue(
      new CoreApiError('self approval', 409, { code: 'SELF_APPROVAL_FORBIDDEN' })
    );
    const user = await fillValidForm();

    await user.click(screen.getByTestId('production-bom-form-submit'));

    expect(await screen.findByTestId('production-bom-form-error')).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });
});

describe('ProductionBomFormView — edit mode', () => {
  const BOM = {
    id: 'bom-1',
    title: 'اقلام پروژه الف',
    projectRef: 'proj-100',
    productTreeRef: 'tree-10',
    requesterUserId: 'u-requester',
    approverUserId: 'u-approver',
    comments: null,
    status: 'DRAFT',
  };

  beforeEach(() => {
    fetchBomMock.mockResolvedValue(BOM as never);
    itemsMock.mockResolvedValue({ items: [], total: 3, page: 1, pageSize: 1 } as never);
  });

  it('seeds the stored row, shows the real item count and PATCHes', async () => {
    const user = userEvent.setup();
    render(<ProductionBomFormView editBomId="bom-1" />);

    expect(await screen.findByDisplayValue('اقلام پروژه الف')).toBeInTheDocument();
    await screen.findByText(/۳|3 ردیف/);
    expect(itemsMock).toHaveBeenCalledWith('bom-1', { page: 1, pageSize: 1 });

    await user.clear(screen.getByLabelText(/عنوان ساختار مواد/));
    await user.type(screen.getByLabelText(/عنوان ساختار مواد/), 'عنوان جدید');
    await user.click(screen.getByTestId('production-bom-form-submit'));

    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][0]).toBe('bom-1');
    expect(updateMock.mock.calls[0][1].title).toBe('عنوان جدید');
    expect(pushMock).toHaveBeenCalledWith('/admin/production/bom-1');
  });

  it('locks the form when the stored row has left DRAFT', async () => {
    fetchBomMock.mockResolvedValue({ ...BOM, status: 'SUBMITTED' } as never);

    render(<ProductionBomFormView editBomId="bom-1" />);

    expect(await screen.findByTestId('production-bom-form-locked')).toBeInTheDocument();
    expect(screen.queryByTestId('production-bom-form-submit')).toBeNull();
  });
});
