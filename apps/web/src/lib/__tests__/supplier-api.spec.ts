import { coreGet, corePatch, corePost } from '../core-http';
import {
  buildSupplierListQuery,
  createSupplier,
  fetchSupplier,
  fetchSupplierBanking,
  fetchSupplierPurchases,
  fetchSupplierQuotations,
  fetchSuppliers,
  updateSupplier,
} from '../supplier-api';

jest.mock('../core-http', () => ({
  ...jest.requireActual('../core-http'),
  coreGet: jest.fn(),
  corePost: jest.fn(),
  corePatch: jest.fn(),
}));

const getMock = coreGet as jest.MockedFunction<typeof coreGet>;
const postMock = corePost as jest.MockedFunction<typeof corePost>;
const patchMock = corePatch as jest.MockedFunction<typeof corePatch>;

/**
 * The supplier client's wire contract — every path and verb pinned against
 * `supplier.controller.ts`. The two properties that matter most: an unstated
 * filter never reaches the query string, and no payload can carry a tenant
 * (the client has no field for one, which the shape assertions prove).
 */
describe('supplier-api query building', () => {
  it('omits every unstated filter and drops a blank search', () => {
    expect(buildSupplierListQuery({})).toBe('');
    expect(buildSupplierListQuery({ page: 1, pageSize: 20 })).toBe('?page=1&pageSize=20');
    expect(buildSupplierListQuery({ search: '   ' })).toBe('');
    expect(buildSupplierListQuery({ search: '  البرز  ' })).toBe(`?search=${encodeURIComponent('البرز')}`);
  });

  it('carries the exact-enum filters and the page window', () => {
    expect(
      buildSupplierListQuery({ page: 2, pageSize: 50, entityType: 'LEGAL', status: 'INACTIVE' })
    ).toBe('?page=2&pageSize=50&entityType=LEGAL&status=INACTIVE');
  });
});

describe('supplier-api endpoints', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads the directory through the pinned list path', async () => {
    getMock.mockResolvedValue({ items: [], page: 1, pageSize: 20, total: 0 });
    await fetchSuppliers({ page: 1, entityType: 'INDIVIDUAL' });
    expect(getMock).toHaveBeenCalledWith('/commerce/suppliers?page=1&entityType=INDIVIDUAL');
  });

  it('reads detail, banking and both histories on their own paths', async () => {
    getMock.mockResolvedValue({});
    await fetchSupplier('11111111-1111-4111-8111-111111111111');
    await fetchSupplierBanking('11111111-1111-4111-8111-111111111111');
    await fetchSupplierPurchases('11111111-1111-4111-8111-111111111111', { page: 2 });
    await fetchSupplierQuotations('11111111-1111-4111-8111-111111111111');

    expect(getMock.mock.calls.map(([path]) => path)).toEqual([
      '/commerce/suppliers/11111111-1111-4111-8111-111111111111',
      '/commerce/suppliers/11111111-1111-4111-8111-111111111111/banking',
      '/commerce/suppliers/11111111-1111-4111-8111-111111111111/purchases?page=2',
      '/commerce/suppliers/11111111-1111-4111-8111-111111111111/quotations',
    ]);
  });

  it('creates and updates through the pinned verbs, echoing the payload unchanged', async () => {
    postMock.mockResolvedValue({ id: 's1' });
    patchMock.mockResolvedValue({ id: 's1' });

    await createSupplier({ entityType: 'LEGAL', name: 'شرکت الف', companyName: 'الف' });
    expect(postMock).toHaveBeenCalledWith('/commerce/suppliers', {
      entityType: 'LEGAL',
      name: 'شرکت الف',
      companyName: 'الف',
    });

    await updateSupplier('s1', { status: 'INACTIVE' });
    expect(patchMock).toHaveBeenCalledWith('/commerce/suppliers/s1', { status: 'INACTIVE' });
  });

  it('ignores undeclared keys entirely — a stray tenantId never reaches the wire', () => {
    // The builders read ONLY their declared fields, so even a caller that
    // hands them an object carrying a tenant or actor (the shapes the API's
    // forbidNonWhitelisted pipe would 400) cannot smuggle it into a query.
    const smuggled = { page: 1, tenantId: 'foreign-tenant', userId: 'u-9' } as never;
    expect(buildSupplierListQuery(smuggled)).toBe('?page=1');
  });
});
