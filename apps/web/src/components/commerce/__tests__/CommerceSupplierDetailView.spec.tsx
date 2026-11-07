import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommerceSupplierDetailView } from '../CommerceSupplierDetailView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchSupplier,
  fetchSupplierBanking,
  fetchSupplierPurchases,
  fetchSupplierQuotations,
} from '@/lib/supplier-api';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/supplier-api', () => ({
  ...jest.requireActual('@/lib/supplier-api'),
  fetchSupplier: jest.fn(),
  fetchSupplierBanking: jest.fn(),
  fetchSupplierPurchases: jest.fn(),
  fetchSupplierQuotations: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const detailMock = fetchSupplier as jest.MockedFunction<typeof fetchSupplier>;
const bankingMock = fetchSupplierBanking as jest.MockedFunction<typeof fetchSupplierBanking>;
const purchasesMock = fetchSupplierPurchases as jest.MockedFunction<typeof fetchSupplierPurchases>;
const quotationsMock = fetchSupplierQuotations as jest.MockedFunction<typeof fetchSupplierQuotations>;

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

const detail = {
  id: SUPPLIER_ID,
  entityType: 'LEGAL',
  name: 'شرکت پخش البرز',
  companyName: 'پخش البرز',
  address: 'تهران',
  phone: '02155551234',
  email: null,
  notes: 'تأمین‌کنندهٔ رسمی',
  status: 'ACTIVE',
  createdByUserId: 'u-1',
  updatedByUserId: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-02T00:00:00.000Z',
};

/**
 * THE contract this screen exists for: the ordinary detail read carries NO
 * banking facts, the banking endpoint is requested ONLY for
 * `commerce.supplier.manage` and ONLY on demand, and a read-only visitor
 * is told why the card is locked — without the endpoint ever being called.
 */
describe('CommerceSupplierDetailView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue(authState());
    grant(['commerce.read']);
    detailMock.mockResolvedValue(detail as never);
    purchasesMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    quotationsMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    bankingMock.mockResolvedValue({
      id: SUPPLIER_ID,
      name: 'شرکت پخش البرز',
      nationalCode: '1086123456',
      shebaNumber: 'IR123456789012345678901234',
      cardNumber: '6037991234567890',
      bankName: 'بانک ملت',
    });
  });

  it('renders contact facts from the ordinary detail read', async () => {
    render(<CommerceSupplierDetailView supplierId={SUPPLIER_ID} />);

    expect(await screen.findByTestId('supplier-detail-view')).toBeInTheDocument();
    expect(screen.getByTestId('supplier-detail-phone')).toHaveTextContent('02155551234');
    expect(screen.getByTestId('supplier-detail-notes')).toHaveTextContent('تأمین‌کنندهٔ رسمی');
  });

  it('never requests banking for a read-only user and says why the card is locked', async () => {
    render(<CommerceSupplierDetailView supplierId={SUPPLIER_ID} />);

    expect(await screen.findByTestId('supplier-banking-locked')).toBeInTheDocument();
    // The gate proven by absence: no request, no data, no button.
    expect(bankingMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('supplier-banking-load')).not.toBeInTheDocument();
    expect(screen.queryByTestId('supplier-banking-card')).not.toBeInTheDocument();
  });

  it('loads banking only after the manage-holder asks for it', async () => {
    const user = userEvent.setup();
    grant(['commerce.read', 'commerce.supplier.manage']);
    render(<CommerceSupplierDetailView supplierId={SUPPLIER_ID} />);

    expect(await screen.findByTestId('supplier-banking-load')).toBeInTheDocument();
    // Present but NOT fetched until the user asks — banking is opt-in even
    // for an authorized viewer.
    expect(bankingMock).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('supplier-banking-load'));

    expect(await screen.findByTestId('supplier-banking-card')).toBeInTheDocument();
    expect(bankingMock).toHaveBeenCalledWith(SUPPLIER_ID);
    expect(screen.getByTestId('supplier-banking-shebaNumber')).toHaveTextContent(
      'IR123456789012345678901234'
    );
  });

  it('surfaces a refused banking request instead of a blank card', async () => {
    const user = userEvent.setup();
    grant(['commerce.read', 'commerce.supplier.manage']);
    bankingMock.mockRejectedValue(new Error('دسترسی غیر‌مجاز'));
    render(<CommerceSupplierDetailView supplierId={SUPPLIER_ID} />);

    await user.click(await screen.findByTestId('supplier-banking-load'));
    expect(await screen.findByTestId('supplier-banking-error')).toBeInTheDocument();
    expect(screen.queryByTestId('supplier-banking-card')).not.toBeInTheDocument();
  });

  it('renders the two histories and the edit link only for the manage remit', async () => {
    purchasesMock.mockResolvedValue({
      items: [
        {
          id: 'd1',
          documentNumber: 'PR-1405-00001',
          kind: 'PURCHASE_REQUEST',
          status: 'APPROVED',
          currency: 'IRR',
          totalAmount: '1200.0000',
          createdAt: '2026-10-03T00:00:00.000Z',
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    render(<CommerceSupplierDetailView supplierId={SUPPLIER_ID} />);

    expect(await screen.findByTestId('supplier-purchases-table')).toBeInTheDocument();
    expect(screen.getByText('PR-1405-00001')).toBeInTheDocument();
    expect(await screen.findByTestId('supplier-quotations-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('supplier-edit-link')).not.toBeInTheDocument();

    expect(purchasesMock).toHaveBeenCalledWith(
      SUPPLIER_ID,
      expect.objectContaining({ page: 1 })
    );
    await waitFor(() => expect(quotationsMock).toHaveBeenCalled());
  });
});
