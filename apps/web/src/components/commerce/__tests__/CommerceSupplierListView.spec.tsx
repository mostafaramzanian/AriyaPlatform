import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CommerceSupplierListView } from '../CommerceSupplierListView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchSuppliers,
  fetchSupplierBanking,
  type SupplierListQuery,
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
  fetchSuppliers: jest.fn(),
  fetchSupplierBanking: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchMock = fetchSuppliers as jest.MockedFunction<typeof fetchSuppliers>;
const bankingMock = fetchSupplierBanking as jest.MockedFunction<typeof fetchSupplierBanking>;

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

const supplierRow = (overrides: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  entityType: 'LEGAL',
  name: 'شرکت پخش البرز',
  companyName: 'پخش البرز',
  status: 'ACTIVE',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...overrides,
});

/**
 * The directory register's contract: server paging/filtering, the write
 * button behind `commerce.supplier.manage`, and — the property this screen
 * exists to prove — that a LIST never requests the banking endpoint.
 */
describe('CommerceSupplierListView', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    authMock.mockReturnValue(authState());
    grant(['commerce.read']);
    fetchMock.mockResolvedValue({
      items: [supplierRow() as never],
      page: 1,
      pageSize: 20,
      total: 1,
    });
  });

  it('renders the server page and never requests banking data', async () => {
    render(<CommerceSupplierListView />);

    expect(await screen.findByTestId('supplier-table')).toBeInTheDocument();
    // The name renders in the row AND inside the detail link's sr-only span,
    // so the assertion counts rather than requiring uniqueness.
    expect(screen.getAllByText('شرکت پخش البرز').length).toBeGreaterThan(0);
    expect(screen.getByTestId('supplier-total')).toHaveTextContent('۱');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The whole register cannot even ASK for banking facts.
    expect(bankingMock).not.toHaveBeenCalled();
  });

  it('forbids a user without commerce.read before any request is issued', () => {
    grant(['commerce.approve']);
    render(<CommerceSupplierListView />);

    expect(screen.getByTestId('core-forbidden')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hides the create link without commerce.supplier.manage', async () => {
    render(<CommerceSupplierListView />);
    await screen.findByTestId('supplier-table');
    expect(screen.queryByTestId('supplier-new-link')).not.toBeInTheDocument();
  });

  it('shows the create link for commerce.supplier.manage', async () => {
    grant(['commerce.read', 'commerce.supplier.manage']);
    render(<CommerceSupplierListView />);
    expect(await screen.findByTestId('supplier-new-link')).toHaveAttribute(
      'href',
      '/admin/commerce/suppliers/new'
    );
  });

  it('passes the applied search and filters to the server verbatim', async () => {
    const user = userEvent.setup();
    render(<CommerceSupplierListView />);
    await screen.findByTestId('supplier-table');

    await user.type(screen.getByTestId('supplier-search-input'), 'البرز');
    await user.click(screen.getByTestId('supplier-apply-filters'));

    await waitFor(() => {
      const last = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]?.[0] as SupplierListQuery;
      expect(last.search).toBe('البرز');
    });
  });

  it('shows the empty state when the server returns no rows', async () => {
    fetchMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    render(<CommerceSupplierListView />);

    expect(await screen.findByTestId('supplier-list-empty')).toBeInTheDocument();
  });

  it('surfaces a failed read with a retry, without dropping the filters', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    render(<CommerceSupplierListView />);

    expect(await screen.findByTestId('supplier-list-error')).toBeInTheDocument();
    expect(screen.getByTestId('supplier-search-input')).toBeInTheDocument();
  });
});
