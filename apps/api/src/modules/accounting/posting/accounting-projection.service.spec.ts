import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import type { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingProjectionService } from './accounting-projection.service';

/**
 * STAGE 8 — THE DERIVED BALANCE: rebuild, reconciliation, and the one accounting judgement in this file.
 *
 * `INV-L9` says a balance is a QUERY and `accounting_ledger_balance_projection` is a rebuildable cache whose
 * disagreement with the lines is a test failure. These tests exercise that claim: the rebuild derives from the
 * posted lines alone, is idempotent, and the reconciliation REFUSES to agree when the cache is missing money or
 * holds money the ledger does not.
 */
type Repo = Record<string, jest.Mock>;

function repositoryWith(overrides: Repo): Repo {
  const base: Repo = {
    findPeriodById: jest.fn(async () => ({ id: 'period-1' })),
    listBookPeriodIds: jest.fn(async () => ['period-1', 'period-2']),
    listPostedLinesInPeriod: jest.fn(async () => []),
    listProjectionRowsInPeriod: jest.fn(async () => []),
    replaceProjectionForPeriod: jest.fn(async () => ({ written: 0, removed: 0 })),
  };
  return Object.assign(base, overrides);
}

function serviceWith(repository: Repo): AccountingProjectionService {
  const unitOfWork = { run: async (work: (handle: unknown) => unknown) => work({}) };
  return new AccountingProjectionService(
    unitOfWork as unknown as AccountingUnitOfWork,
    repository as unknown as AccountingPostingRepository
  );
}

const ACTOR = { tenantId: 'tenant-1', userId: 'user-1', authorizedBookIds: ['book-1'] };

function lineOf(accountIdentityId: string, debit: string, credit: string) {
  return {
    accountIdentityId,
    debit: new Prisma.Decimal(debit),
    credit: new Prisma.Decimal(credit),
    dimensions: [],
  };
}

describe('AccountingProjectionService — rebuild and reconcile the derived balance (INV-L9)', () => {
  it('refuses to scope a rebuild by anything but a tenant and a book, and writes nothing when it refuses', async () => {
    const repository = repositoryWith({});
    await expect(
      serviceWith(repository).rebuild(
        { tenantId: '', userId: 'u', authorizedBookIds: ['book-1'] },
        { bookId: 'book-1' }
      )
    ).rejects.toMatchObject({ code: 'ACCOUNTING_TENANT_REQUIRED', httpStatus: 403 });
    await expect(
      serviceWith(repository).rebuild({ ...ACTOR, authorizedBookIds: [] }, { bookId: 'book-1' })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_BOOK_NOT_FOUND' });
    expect(repository.replaceProjectionForPeriod).not.toHaveBeenCalled();
  });

  it('derives from posted lines and REPLACES the scope it rebuilt, tenant- and book-scoped', async () => {
    const repository = repositoryWith({
      listBookPeriodIds: jest.fn(async () => ['period-1']),
      listPostedLinesInPeriod: jest.fn(async () => [
        lineOf('acc-1', '10.0000', '0'),
        lineOf('acc-1', '0', '2.5000'),
        lineOf('acc-2', '0', '7.5000'),
      ]),
      replaceProjectionForPeriod: jest.fn(async () => ({ written: 2, removed: 1 })),
    });
    const report = await serviceWith(repository).rebuild(ACTOR, { bookId: 'book-1' });
    expect(report).toEqual({ periods: 1, lines: 3, keys: 2, written: 2, removed: 1 });
    const params = repository.replaceProjectionForPeriod.mock.calls[0][1] as {
      tenantId: string;
      bookId: string;
      periodId: string;
      rows: { accountIdentityId: string; debitTotal: Prisma.Decimal; lineCount: number }[];
    };
    expect(params.tenantId).toBe('tenant-1');
    expect(params.bookId).toBe('book-1');
    expect(params.periodId).toBe('period-1');
    const accountA = params.rows.find((row) => row.accountIdentityId === 'acc-1');
    expect(accountA?.debitTotal.toFixed()).toBe('10');
    expect(accountA?.lineCount).toBe(2);
  });

  it('is idempotent: the same posted history produces the same rows twice', async () => {
    const seen: string[] = [];
    const repository = repositoryWith({
      listBookPeriodIds: jest.fn(async () => ['period-1']),
      listPostedLinesInPeriod: jest.fn(async () => [
        lineOf('acc-1', '10.0000', '0'),
        lineOf('acc-2', '0', '10.0000'),
      ]),
      replaceProjectionForPeriod: jest.fn(
        async (
          _handle: unknown,
          params: { rows: { accountIdentityId: string; debitTotal: Prisma.Decimal }[] }
        ) => {
          seen.push(
            params.rows
              .map((row) => `${row.accountIdentityId}:${row.debitTotal.toFixed()}`)
              .join('|')
          );
          return { written: params.rows.length, removed: 0 };
        }
      ),
    });
    const service = serviceWith(repository);
    await service.rebuild(ACTOR, { bookId: 'book-1' });
    await service.rebuild(ACTOR, { bookId: 'book-1' });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[0]).toBe('acc-1:10|acc-2:0');
  });

  it('reconciles: agrees when the cache matches, and reports BOTH directions of disagreement', async () => {
    const lines = [lineOf('acc-1', '10.0000', '0'), lineOf('acc-2', '0', '10.0000')];
    const agreeing = repositoryWith({
      listBookPeriodIds: jest.fn(async () => ['period-1']),
      listPostedLinesInPeriod: jest.fn(async () => lines),
      listProjectionRowsInPeriod: jest.fn(async () => [
        {
          accountIdentityId: 'acc-1',
          dimensionKey: '',
          debitTotal: new Prisma.Decimal('10.0000'),
          creditTotal: new Prisma.Decimal('0'),
          lineCount: 1,
        },
        {
          accountIdentityId: 'acc-2',
          dimensionKey: '',
          debitTotal: new Prisma.Decimal('0'),
          creditTotal: new Prisma.Decimal('10.0000'),
          lineCount: 1,
        },
      ]),
    });
    const agreement = await serviceWith(agreeing).reconcile(ACTOR, { bookId: 'book-1' });
    expect(agreement.agrees).toBe(true);
    expect(agreement.keys).toBe(2);
    expect(agreement.mismatches).toEqual([]);

    const drifting = repositoryWith({
      listBookPeriodIds: jest.fn(async () => ['period-1']),
      listPostedLinesInPeriod: jest.fn(async () => lines),
      listProjectionRowsInPeriod: jest.fn(async () => [
        {
          // acc-1 is MISSING (the cache lost money) and acc-9 is STALE (the cache invented money).
          accountIdentityId: 'acc-9',
          dimensionKey: '',
          debitTotal: new Prisma.Decimal('99.0000'),
          creditTotal: new Prisma.Decimal('0'),
          lineCount: 1,
        },
      ]),
    });
    const drift = await serviceWith(drifting).reconcile(ACTOR, { bookId: 'book-1' });
    expect(drift.agrees).toBe(false);
    expect(drift.mismatches).toHaveLength(3);
    expect(
      drift.mismatches.some((row) => row.accountIdentityId === 'acc-1' && row.projectedDebit === null)
    ).toBe(true);
    expect(
      drift.mismatches.some((row) => row.accountIdentityId === 'acc-9' && row.projectedDebit === '99')
    ).toBe(true);
  });
});
// @APPEND
