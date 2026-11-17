import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingOwnedBookPolicyDirectory } from './accounting-book-policy.directory';
import { AccountingBookAccessResolver } from './accounting-book-access.resolver';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from '../posting/accounting-posting.repository';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const PRINCIPAL = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  grantedPermissions: [
    Permissions.FINANCIAL_SETTINGS_MANAGE,
    Permissions.FINANCIAL_LEDGER_OPERATIONS,
  ],
};
const BOOK = {
  id: BOOK_ID,
  legalEntityId: '22222222-2222-4222-8222-222222222222',
  framework: 'TEST_FRAMEWORK',
  chartVersionId: '33333333-3333-4333-8333-333333333333',
  legalEntity: { name: 'Test entity' },
};
const REFUSED = { outcome: 'REFUSED', code: 'ACCOUNTING_BOOK_NOT_FOUND' };

function build() {
  const access = { resolve: jest.fn().mockResolvedValue({ authorizedBookIds: [BOOK_ID] }) };
  const handle = {};
  const unitOfWork = { run: jest.fn(async (fn: (tx: object) => unknown) => fn(handle)) };
  const repository = {
    findEligiblePolicyBook: jest.fn().mockResolvedValue(BOOK),
    listEligiblePolicyBooks: jest.fn().mockResolvedValue([BOOK]),
  };
  const directory = new AccountingOwnedBookPolicyDirectory(
    access as unknown as AccountingBookAccessResolver,
    unitOfWork as unknown as AccountingUnitOfWork,
    repository as unknown as AccountingPostingRepository
  );
  return { directory, access, unitOfWork, repository, handle };
}

describe('Accounting-owned Book policy identity', () => {
  it('lists only through the server-authorized tenant Book scope', async () => {
    const { directory, repository, handle } = build();
    const result = await directory.list(PRINCIPAL);
    expect(result.books.map((book) => book.accountingBookId)).toEqual([BOOK_ID]);
    expect(result.nextBookId).toBeNull();
    expect(repository.listEligiblePolicyBooks).toHaveBeenCalledWith(
      handle,
      'tenant-1',
      [BOOK_ID],
      undefined
    );
  });

  it('returns an empty list without reading identity when authority is missing', async () => {
    const { directory, access, repository } = build();
    expect(await directory.list({ ...PRINCIPAL, grantedPermissions: [] })).toEqual({
      books: [],
      unavailable: [],
      nextBookId: null,
    });
    expect(access.resolve).not.toHaveBeenCalled();
    expect(repository.listEligiblePolicyBooks).not.toHaveBeenCalled();
  });

  it('paginates at 100 Books and carries the last returned identity as the next cursor', async () => {
    const { directory, repository } = build();
    const rows = Array.from({ length: 101 }, (_, index) => ({
      ...BOOK,
      id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`,
    }));
    repository.listEligiblePolicyBooks.mockResolvedValue(rows);
    const result = await directory.list(PRINCIPAL, BOOK_ID);
    expect(result.books).toHaveLength(100);
    expect(result.nextBookId).toBe(rows[99].id);
  });

  it('reports unconfigured authorized Books explicitly rather than synthesizing a framework', async () => {
    const { directory, repository } = build();
    repository.listEligiblePolicyBooks.mockResolvedValue([{ ...BOOK, framework: '' }]);
    expect(await directory.list(PRINCIPAL)).toEqual({
      books: [],
      nextBookId: null,
      unavailable: [{ accountingBookId: BOOK_ID, code: 'ACCOUNTING_BOOK_REQUIRES_CONFIGURATION' }],
    });
  });

  it('returns authoritative natural scope and chart facts through the neutral contract', async () => {
    const { directory, access, repository, handle } = build();
    expect(await directory.resolve(PRINCIPAL, BOOK_ID, 'MANAGE')).toEqual({
      outcome: 'RESOLVED',
      book: {
        accountingBookId: BOOK_ID,
        legalEntityId: BOOK.legalEntityId,
        legalEntityName: BOOK.legalEntity.name,
        framework: BOOK.framework,
        chartVersionId: BOOK.chartVersionId,
      },
    });
    expect(access.resolve).toHaveBeenCalledWith({ principal: PRINCIPAL });
    expect(repository.findEligiblePolicyBook).toHaveBeenCalledWith(handle, 'tenant-1', BOOK_ID);
  });

  it.each([
    { ...PRINCIPAL, userId: '' },
    { ...PRINCIPAL, tenantId: '' },
    { ...PRINCIPAL, grantedPermissions: [] },
    { ...PRINCIPAL, grantedPermissions: [Permissions.FINANCIAL_SETTINGS_READ] },
  ])('refuses a management request without authenticated settings authority', async (principal) => {
    const { directory, access, repository } = build();
    expect(await directory.resolve(principal, BOOK_ID, 'MANAGE')).toEqual(REFUSED);
    expect(access.resolve).not.toHaveBeenCalled();
    expect(repository.findEligiblePolicyBook).not.toHaveBeenCalled();
  });

  it('allows settings readers to resolve only through the Accounting access scope', async () => {
    const { directory, access } = build();
    const reader = { ...PRINCIPAL, grantedPermissions: [Permissions.FINANCIAL_SETTINGS_READ] };
    access.resolve.mockResolvedValue({ authorizedBookIds: [] });
    expect(await directory.resolve(reader, BOOK_ID, 'READ')).toEqual(REFUSED);
    expect(access.resolve).toHaveBeenCalledWith({ principal: reader });
  });

  it('does not read identity for a foreign or unauthorized Book', async () => {
    const { directory, access, repository } = build();
    access.resolve.mockResolvedValue({ authorizedBookIds: [] });
    expect(await directory.resolve(PRINCIPAL, BOOK_ID, 'MANAGE')).toEqual(REFUSED);
    expect(repository.findEligiblePolicyBook).not.toHaveBeenCalled();
  });

  it('uses the same refusal for absent or ineligible identity', async () => {
    const { directory, repository } = build();
    repository.findEligiblePolicyBook.mockResolvedValue(null);
    expect(await directory.resolve(PRINCIPAL, BOOK_ID, 'MANAGE')).toEqual(REFUSED);
  });

  it.each(['', ' ', 'x'.repeat(65)])(
    'does not fabricate missing or unrepresentable framework %p',
    async (framework) => {
      const { directory, repository } = build();
      repository.findEligiblePolicyBook.mockResolvedValue({ ...BOOK, framework });
      expect(await directory.resolve(PRINCIPAL, BOOK_ID, 'MANAGE')).toEqual({
        outcome: 'REFUSED',
        code: 'ACCOUNTING_BOOK_REQUIRES_CONFIGURATION',
      });
    }
  );

  it('rejects a malformed Book ID before a database read', async () => {
    const { directory, access } = build();
    expect(await directory.resolve(PRINCIPAL, 'not-a-uuid', 'MANAGE')).toEqual(REFUSED);
    expect(access.resolve).not.toHaveBeenCalled();
  });
});
