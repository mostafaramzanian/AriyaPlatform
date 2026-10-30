import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommerceSupplierFormView } from '../CommerceSupplierFormView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { createSupplier, fetchSupplier, updateSupplier } from '@/lib/supplier-api';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/supplier-api', () => ({
  ...jest.requireActual('@/lib/supplier-api'),
  createSupplier: jest.fn(),
  updateSupplier: jest.fn(),
  fetchSupplier: jest.fn(),
}));

const push = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const createMock = createSupplier as jest.MockedFunction<typeof createSupplier>;
const updateMock = updateSupplier as jest.MockedFunction<typeof updateSupplier>;
const fetchMock = fetchSupplier as jest.MockedFunction<typeof fetchSupplier>;

const SUPPLIER_ID = '11111111-1111-4111-8111-111111111111';

function grant(permissions: string[]) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading: false,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

function authState(user: { userId?: string } | null = { userId: 'u-1' }) {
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

/** CoreSelect is a custom listbox: open the trigger, then pick the option. */
async function pickOption(testId: string, optionLabel: string) {
  const user = userEvent.setup();
  await user.click(screen.getByTestId(testId));
  await user.click(await screen.findByRole('option', { name: optionLabel }));
}

/**
 * The supplier form's contract: writes require `commerce.supplier.manage`,
 * the payload carries only stated (trimmed) fields — no tenant, no actor,
 * blanks dropped — and the LEGAL/companyName conditional is refused before
 * a request when the form can see it (the server refuses it again).
 */
describe('CommerceSupplierFormView — create', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue(authState());
    grant(['commerce.read', 'commerce.supplier.manage']);
    createMock.mockResolvedValue({ id: SUPPLIER_ID } as never);
    updateMock.mockResolvedValue({ id: SUPPLIER_ID } as never);
    fetchMock.mockResolvedValue({
      id: SUPPLIER_ID,
      entityType: 'LEGAL',
      name: 'شرکت الف',
      companyName: 'الف',
      address: null,
      phone: null,
      email: null,
      notes: null,
      status: 'ACTIVE',
      createdByUserId: 'u-1',
      updatedByUserId: null,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as never);
  });

  it('forbids a user without commerce.supplier.manage', () => {
    grant(['commerce.read']);
    render(<CommerceSupplierFormView />);
    expect(screen.getByTestId('core-forbidden')).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();
  });

  it('posts only stated, trimmed fields', async () => {
    const user = userEvent.setup();
    render(<CommerceSupplierFormView />);
    await screen.findByTestId('supplier-form');

    await user.type(screen.getByTestId('supplier-form-name'), '  علی رضایی  ');
    await user.type(screen.getByTestId('supplier-form-nationalCode'), '1234567890');
    await user.type(screen.getByTestId('supplier-form-shebaNumber'), 'ir123456789012345678901234');
    // company address left BLANK on purpose — it must not appear at all.
    await user.click(screen.getByTestId('supplier-form-submit'));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      entityType: 'INDIVIDUAL',
      name: 'علی رضایی',
      nationalCode: '1234567890',
      shebaNumber: 'ir123456789012345678901234',
    });
    expect(push).toHaveBeenCalledWith(`/admin/commerce/suppliers/${SUPPLIER_ID}`);
  });

  it('refuses a LEGAL supplier without a company name before posting', async () => {
    const user = userEvent.setup();
    render(<CommerceSupplierFormView />);
    await screen.findByTestId('supplier-form');

    await user.type(screen.getByTestId('supplier-form-name'), 'شرکت بی‌نام');
    await pickOption('supplier-form-entityType', 'حقوقی');
    await user.click(screen.getByTestId('supplier-form-submit'));

    expect(await screen.findByTestId('supplier-form-error')).toBeInTheDocument();
    expect(createMock).not.toHaveBeenCalled();
  });
});

describe('CommerceSupplierFormView — edit', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue(authState());
    grant(['commerce.read', 'commerce.supplier.manage']);
    createMock.mockResolvedValue({ id: SUPPLIER_ID } as never);
    updateMock.mockResolvedValue({ id: SUPPLIER_ID } as never);
    fetchMock.mockResolvedValue({
      id: SUPPLIER_ID,
      entityType: 'LEGAL',
      name: 'شرکت الف',
      companyName: 'الف',
      address: null,
      phone: null,
      email: null,
      notes: null,
      status: 'ACTIVE',
      createdByUserId: 'u-1',
      updatedByUserId: null,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    } as never);
  });

  it('loads the row, prefills, and PATCHes the stated changes', async () => {
    const user = userEvent.setup();
    render(<CommerceSupplierFormView supplierId={SUPPLIER_ID} />);

    const nameField = await screen.findByTestId('supplier-form-name');
    await waitFor(() => expect(nameField).toHaveValue('شرکت الف'));
    expect(fetchMock).toHaveBeenCalledWith(SUPPLIER_ID);

    await user.type(screen.getByTestId('supplier-form-phone'), '02155559999');
    await user.click(screen.getByTestId('supplier-form-submit'));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(updateMock).toHaveBeenCalledWith(
      SUPPLIER_ID,
      expect.objectContaining({
        entityType: 'LEGAL',
        name: 'شرکت الف',
        companyName: 'الف',
        phone: '02155559999',
      })
    );
    // The create verb is never used for an edit, and no banking field this
    // form does not hold can leak into the payload.
    expect(createMock).not.toHaveBeenCalled();
    const payload = updateMock.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('shebaNumber');
    expect(payload).not.toHaveProperty('tenantId');
  });

  it('surfaces a failed load honestly', async () => {
    fetchMock.mockRejectedValue(new Error('یافت نشد'));
    render(<CommerceSupplierFormView supplierId={SUPPLIER_ID} />);
    expect(await screen.findByTestId('supplier-form-load-error')).toBeInTheDocument();
  });
});
