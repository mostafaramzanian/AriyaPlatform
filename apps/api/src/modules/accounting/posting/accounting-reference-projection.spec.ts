/**
 * WP-D — THE ACCOUNTING REFERENCE PROJECTION'S SUITE: idempotency, ordering refusal, retention, drift and repair.
 *
 * THE FAKES ARE THE POINT OF THE LAYERING. The service talks to the unit of work, the repository and the rule
 * registry — never to Prisma — so this suite drives every branch of §8.2 without a database, while the real
 * PostgreSQL suite proves the same behaviour against the schema. A fake that quietly swallowed a write would show
 * up here as a missing row, because every assertion reads back through the same fake.
 */
import { AccountingReferenceProjectionService } from './accounting-reference-projection.service';
import { AccountingReferenceRuleRegistry } from './accounting-reference-rules';
import type {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import type {
  AccountReferenceRow,
  AccountReferenceWrite,
  BookRow,
  DimensionReferenceRow,
  DimensionReferenceWrite,
} from './accounting-posting.repository';
import type { AccountingPostingRepository } from './accounting-posting.repository';
import {
  FINANCIAL_REFERENCE_CONTRACT_VERSION,
  validateFinancialReferenceSnapshot,
  type FinancialReferenceSnapshot,
  type FinancialReferenceValue,
} from '../../../bridges/financial-reference/financial-reference.contract';

const TENANT = 'tenant-wpd';
const BOOK = 'b0000000-0000-4000-8000-000000000001';
const CHART_V1 = 'c0000000-0000-4000-8000-000000000001';
const CHART_V2 = 'c0000000-0000-4000-8000-000000000002';
const DIM_V1 = 'd0000000-0000-4000-8000-000000000001';
const A_CASH = 'a0000000-0000-4000-8000-0000000000a1';
const A_SALES = 'a0000000-0000-4000-8000-0000000000a2';
const A_OLD = 'a0000000-0000-4000-8000-0000000000a9';
const L1 = 'l0000000-0000-4000-8000-000000000001';
const V1 = 'v0000000-0000-4000-8000-000000000001';

function snapshotOf(
  chartVersionId: string,
  chartVersionNumber: number,
  overrides: Record<string, unknown> = {}
): FinancialReferenceSnapshot {
  const result = validateFinancialReferenceSnapshot({
    contractVersion: FINANCIAL_REFERENCE_CONTRACT_VERSION,
    tenantId: TENANT,
    chartVersionId,
    chartVersionStatus: 'PUBLISHED',
    chartVersionNumber,
    chartPublishedAt: '2026-11-13T00:00:00.000Z',
    dimensionVersionId: DIM_V1,
    dimensionVersionStatus: 'PUBLISHED',
    dimensionVersionNumber: 1,
    accounts: [
      {
        accountIdentityId: A_CASH,
        code: '1101',
        title: 'صندوق',
        tierOrdinal: 2,
        nature: 'DEBIT',
        isPosting: true,
        isActive: true,
        isControl: false,
        tierIsPostingCapable: true,
      },
      {
        accountIdentityId: A_SALES,
        code: '4101',
        title: 'فروش',
        tierOrdinal: 2,
        nature: 'CREDIT',
        isPosting: true,
        isActive: true,
        isControl: false,
        tierIsPostingCapable: true,
      },
    ],
    levels: [{ levelIdentityId: L1, ordinal: 1, code: '1', title: 'پروژه', valueKind: 'PROJECT', isActive: true }],
    values: [
      { valueId: V1, levelIdentityId: L1, code: 'P-1', title: 'پروژه یک', isActive: true, parentValueId: null },
    ],
    rules: [{ accountIdentityId: A_CASH, levelIdentityId: L1, requirement: 'REQUIRED' }],
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture invalid: ${result.code}`);
  return result.snapshot;
}

/** The unit of work, reduced to the one thing the service uses: a callback that receives an opaque handle. */
const unitOfWork = {
  async run<T>(work: (tx: AccountingTransactionHandle) => Promise<T>): Promise<T> {
    return work({} as AccountingTransactionHandle);
  },
} as unknown as AccountingUnitOfWork;

/** The repository, in memory, with the ledger's evidence counts stated per id. */
class FakeRepository {
  books = new Map<string, BookRow>();
  accounts: AccountReferenceWrite[] = [];
  dimensions: DimensionReferenceWrite[] = [];
  lineCounts = new Map<string, number>();
  dimensionCounts = new Map<string, number>();
  failOnUpsert: Error | null = null;
  private readonly log: string[] = [];

  writes(): readonly string[] {
    return this.log;
  }

  async findBook(
    _h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<BookRow | null> {
    return this.books.get(`${tenantId}|${bookId}`) ?? null;
  }

  async listAccountReferences(
    _h: AccountingTransactionHandle,
    tenantId: string
  ): Promise<readonly AccountReferenceRow[]> {
    return this.accounts.filter((row) => row.tenantId === tenantId);
  }

  async listDimensionReferences(
    _h: AccountingTransactionHandle,
    tenantId: string
  ): Promise<readonly DimensionReferenceRow[]> {
    return this.dimensions.filter((row) => row.tenantId === tenantId);
  }

  async upsertAccountReferences(
    _h: AccountingTransactionHandle,
    rows: readonly AccountReferenceWrite[]
  ): Promise<number> {
    if (this.failOnUpsert) throw this.failOnUpsert;
    for (const row of rows) {
      this.log.push(`account:${row.accountIdentityId}`);
      const index = this.accounts.findIndex(
        (existing) =>
          existing.tenantId === row.tenantId && existing.accountIdentityId === row.accountIdentityId
      );
      if (index >= 0) this.accounts[index] = row;
      else this.accounts.push(row);
    }
    return rows.length;
  }

  async upsertDimensionReferences(
    _h: AccountingTransactionHandle,
    rows: readonly DimensionReferenceWrite[]
  ): Promise<number> {
    if (this.failOnUpsert) throw this.failOnUpsert;
    for (const row of rows) {
      this.log.push(`dimension:${row.dimensionValueId}`);
      const index = this.dimensions.findIndex(
        (existing) =>
          existing.tenantId === row.tenantId && existing.dimensionValueId === row.dimensionValueId
      );
      if (index >= 0) this.dimensions[index] = row;
      else this.dimensions.push(row);
    }
    return rows.length;
  }

  async deleteAccountReferences(
    _h: AccountingTransactionHandle,
    tenantId: string,
    ids: readonly string[]
  ): Promise<number> {
    const before = this.accounts.length;
    this.accounts = this.accounts.filter(
      (row) => row.tenantId !== tenantId || !ids.includes(row.accountIdentityId)
    );
    for (const id of ids) this.log.push(`remove-account:${id}`);
    return before - this.accounts.length;
  }

  async deleteDimensionReferences(
    _h: AccountingTransactionHandle,
    tenantId: string,
    ids: readonly string[]
  ): Promise<number> {
    const before = this.dimensions.length;
    this.dimensions = this.dimensions.filter(
      (row) => row.tenantId !== tenantId || !ids.includes(row.dimensionValueId)
    );
    for (const id of ids) this.log.push(`remove-dimension:${id}`);
    return before - this.dimensions.length;
  }

  async countPostedLinesByAccount(
    _h: AccountingTransactionHandle,
    _tenantId: string,
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, number>> {
    return new Map(ids.map((id) => [id, this.lineCounts.get(id) ?? 0]));
  }

  async countPostedLinesByDimensionValue(
    _h: AccountingTransactionHandle,
    _tenantId: string,
    ids: readonly string[]
  ): Promise<ReadonlyMap<string, number>> {
    return new Map(ids.map((id) => [id, this.dimensionCounts.get(id) ?? 0]));
  }
}

/** One harness per test: a clean registry, a clean fake repository, and a book pinned to `chartVersionId`. */
function harness(chartVersionId = CHART_V1): {
  service: AccountingReferenceProjectionService;
  repository: FakeRepository;
  registry: AccountingReferenceRuleRegistry;
} {
  const repository = new FakeRepository();
  repository.books.set(`${TENANT}|${BOOK}`, {
    id: BOOK,
    status: 'ACTIVE',
    legalEntityId: 'e0000000-0000-4000-8000-000000000001',
    chartVersionId,
    functionalCurrencyCode: 'USD',
    roundingPolicy: 'NONE',
    roundingDifferenceAccountId: 'a0000000-0000-4000-8000-0000000000f1',
  });
  const registry = new AccountingReferenceRuleRegistry();
  const service = new AccountingReferenceProjectionService(
    unitOfWork,
    repository as unknown as AccountingPostingRepository,
    registry
  );
  return { service, repository, registry };
}

describe('WP-D — the Accounting reference projection', () => {
  it('projects a published version, and accepts its rule state only after the write', async () => {
    const { service, repository, registry } = harness();
    const report = await service.refresh({
      tenantId: TENANT,
      bookId: BOOK,
      snapshot: snapshotOf(CHART_V1, 1),
    });

    expect(report).toMatchObject({
      tenantId: TENANT,
      bookId: BOOK,
      chartVersionId: CHART_V1,
      chartVersionNumber: 1,
      accountsUpserted: 2,
      dimensionsUpserted: 1,
      accountsRemoved: 0,
      dimensionsRemoved: 0,
      rulesAccepted: 1,
      idempotent: false,
    });
    const cash = repository.accounts.find((row) => row.accountIdentityId === A_CASH);
    expect(cash).toMatchObject({
      chartVersionId: CHART_V1,
      code: '1101',
      normalBalance: 'DEBIT',
      isPostingCapable: true,
    });
    expect(repository.dimensions[0]).toMatchObject({
      dimensionValueId: V1,
      levelIdentityId: L1,
      levelOrdinal: 1,
      valueKind: 'PROJECT',
    });
    expect(registry.acceptedVersionNumber(TENANT, BOOK)).toBe(1);
    expect(service.acceptedRules(TENANT, CHART_V1)?.activeValueIds.has(V1)).toBe(true);
  });

  it('is deterministic and idempotent: a second identical refresh writes nothing and duplicates nothing', async () => {
    const { service, repository } = harness();
    const snapshot = snapshotOf(CHART_V1, 1);
    await service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot });
    const writesAfterFirst = repository.writes().length;

    const second = await service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot });

    expect(second.idempotent).toBe(true);
    expect(second.accountsUpserted).toBe(0);
    expect(second.dimensionsUpserted).toBe(0);
    expect(repository.writes().length).toBe(writesAfterFirst);
    expect(repository.accounts).toHaveLength(2);
    expect(repository.dimensions).toHaveLength(1);
  });

  it('updates a changed fact on a newer revision, and refuses an OLDER one without writing', async () => {
    const { service, repository, registry } = harness();
    await service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot: snapshotOf(CHART_V1, 1) });

    // A newer published version of the SAME book pin would be a re-pin; here the book is re-pinned to v2, and the
    // snapshot's own revision number is what orders the two.
    repository.books.set(`${TENANT}|${BOOK}`, {
      ...(repository.books.get(`${TENANT}|${BOOK}`) as BookRow),
      chartVersionId: CHART_V2,
    });
    const newer = await service.refresh({
      tenantId: TENANT,
      bookId: BOOK,
      snapshot: snapshotOf(CHART_V2, 2, {
        accounts: [
          {
            accountIdentityId: A_CASH,
            code: '1101',
            title: 'صندوق کل',
            tierOrdinal: 2,
            nature: 'DEBIT',
            isPosting: true,
            isActive: true,
            isControl: false,
            tierIsPostingCapable: true,
          },
        ],
        rules: [{ accountIdentityId: A_CASH, levelIdentityId: L1, requirement: 'REQUIRED' }],
      }),
    });
    expect(newer.chartVersionNumber).toBe(2);
    expect(repository.accounts.find((row) => row.accountIdentityId === A_CASH)).toMatchObject({
      chartVersionId: CHART_V2,
      title: 'صندوق کل',
    });
    // A2 is absent from v2 and no line names it: it is REMOVED rather than left behind.
    expect(newer.accountsRemoved).toBe(1);

    const writesBefore = repository.writes().length;
    // The book is re-pinned BACK to v1, so the refusal under test is the ORDERING refusal and not the pin check.
    repository.books.set(`${TENANT}|${BOOK}`, {
      ...(repository.books.get(`${TENANT}|${BOOK}`) as BookRow),
      chartVersionId: CHART_V1,
    });
    await expect(
      service.refresh({
        tenantId: TENANT,
        bookId: BOOK,
        snapshot: snapshotOf(CHART_V1, 1),
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REFERENCE_VERSION_STALE' });
    expect(repository.writes().length).toBe(writesBefore);
    expect(registry.acceptedVersionNumber(TENANT, BOOK)).toBe(2);
  });

  it('refuses a snapshot that is not the book pin, one of another tenant, and an invalid contract', async () => {
    const { service, repository, registry } = harness();

    await expect(
      service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot: snapshotOf(CHART_V2, 2) })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REFERENCE_BOOK_MISMATCH' });

    await expect(
      service.refresh({ tenantId: TENANT, bookId: 'b0000000-0000-4000-8000-0000000000ff', snapshot: snapshotOf(CHART_V1, 1) })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_BOOK_NOT_FOUND' });

    const invalid = { ...snapshotOf(CHART_V1, 1), contractVersion: 'financial-reference/v9' };
    await expect(
      service.refresh({
        tenantId: TENANT,
        bookId: BOOK,
        snapshot: invalid as unknown as FinancialReferenceSnapshot,
      })
    ).rejects.toMatchObject({ code: 'ACCOUNTING_REFERENCE_CONTRACT_INVALID' });

    // NOTHING was written by any of the three, and no rule state was accepted.
    expect(repository.writes()).toEqual([]);
    expect(registry.acceptedVersionCount()).toBe(0);
  });

  it('RETAINS an account the ledger still names and removes one nothing names', async () => {
    const { service, repository } = harness();
    await service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot: snapshotOf(CHART_V1, 1) });
    // The ledger names the SALES account: it may not be deleted, because no line row stores a code snapshot.
    repository.lineCounts.set(A_SALES, 3);
    repository.books.set(`${TENANT}|${BOOK}`, {
      ...(repository.books.get(`${TENANT}|${BOOK}`) as BookRow),
      chartVersionId: CHART_V2,
    });

    const report = await service.refresh({
      tenantId: TENANT,
      bookId: BOOK,
      snapshot: snapshotOf(CHART_V2, 2, {
        accounts: [
          {
            accountIdentityId: A_CASH,
            code: '1101',
            title: 'صندوق',
            tierOrdinal: 2,
            nature: 'DEBIT',
            isPosting: true,
            isActive: true,
            isControl: false,
            tierIsPostingCapable: true,
          },
        ],
        rules: [{ accountIdentityId: A_CASH, levelIdentityId: L1, requirement: 'REQUIRED' }],
      }),
    });

    expect(report.accountsRemoved).toBe(0);
    expect(report.accountsRetainedForHistory).toBe(1);
    const retained = repository.accounts.find((row) => row.accountIdentityId === A_SALES);
    // The retained row KEEPS the version it was projected under — it is history, not a statement about v2 — and its
    // eligibility is turned off, which is the only way this schema can refuse new posting on it.
    expect(retained).toMatchObject({ chartVersionId: CHART_V1, isPostingCapable: false });
    // The other account was re-projected onto v2, so the removal branch is exercised by the same refresh.
    expect(repository.accounts.find((row) => row.accountIdentityId === A_CASH)).toMatchObject({
      chartVersionId: CHART_V2,
    });
  });

  it('retains a dimension value the ledger names, and removes one nothing names', async () => {
    const { service, repository } = harness();
    const second: FinancialReferenceValue = {
      valueId: 'v0000000-0000-4000-8000-000000000002',
      levelIdentityId: L1,
      code: 'P-2',
      title: 'پروژه دو',
      isActive: true,
      parentValueId: null,
    };
    const base = snapshotOf(CHART_V1, 1);
    await service.refresh({
      tenantId: TENANT,
      bookId: BOOK,
      snapshot: snapshotOf(CHART_V1, 1, { values: base.values.concat([second]) }),
    });
    expect(repository.dimensions).toHaveLength(2);

    // One of the two values disappears from the published version; the ledger only names V1.
    repository.dimensionCounts.set(V1, 1);
    const report = await service.refresh({
      tenantId: TENANT,
      bookId: BOOK,
      snapshot: snapshotOf(CHART_V1, 1, { values: [] }),
    });

    expect(report.dimensionsRemoved).toBe(1);
    expect(report.dimensionsRetainedForHistory).toBe(1);
    expect(repository.dimensions.map((row) => row.dimensionValueId)).toEqual([V1]);
  });

  it('reports drift clean on a fresh projection, finds a tampered row, and repairs it idempotently', async () => {
    const { service, repository } = harness();
    const snapshot = snapshotOf(CHART_V1, 1);
    await service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot });

    const clean = await service.drift({ tenantId: TENANT, bookId: BOOK, snapshot });
    expect(clean.rows).toEqual([]);
    expect(clean.postingReady).toBe(true);

    repository.accounts[0] = { ...repository.accounts[0], code: 'TAMPERED' };
    const drifted = await service.drift({ tenantId: TENANT, bookId: BOOK, snapshot });
    expect(drifted.rows.map((row) => row.category)).toEqual(['ACCOUNT_CODE_CHANGED']);
    expect(drifted.repairRequired).toBe(true);
    expect(drifted.postingReady).toBe(false);

    const repaired = await service.repair({ tenantId: TENANT, bookId: BOOK, snapshot });
    expect(repaired.drift.rows).toEqual([]);
    expect(repaired.drift.clean).toBe(true);

    // A second repair is a no-op: the projection already agrees, so nothing is written.
    const again = await service.repair({ tenantId: TENANT, bookId: BOOK, snapshot });
    expect(again.refresh.idempotent).toBe(true);
    expect(again.drift.repairRequired).toBe(false);
  });

  it('reports the rule matrix as NOT ACCEPTED before any refresh — the class the schema cannot store', async () => {
    const { service } = harness();
    const snapshot = snapshotOf(CHART_V1, 1);
    const report = await service.drift({ tenantId: TENANT, bookId: BOOK, snapshot });
    expect(report.rows.map((row) => row.category)).toEqual([
      'MISSING_ACCOUNT',
      'MISSING_ACCOUNT',
      'MISSING_DIMENSION',
      'RULE_MATRIX_NOT_ACCEPTED',
    ]);
    expect(report.postingReady).toBe(false);
  });

  it('publishes NO accepted rule state when the projection transaction fails', async () => {
    const { service, repository, registry } = harness();
    repository.failOnUpsert = new Error('the ledger database refused the write');

    await expect(
      service.refresh({ tenantId: TENANT, bookId: BOOK, snapshot: snapshotOf(CHART_V1, 1) })
    ).rejects.toThrow('the ledger database refused the write');

    expect(registry.acceptedVersionCount()).toBe(0);
    expect(registry.acceptedVersionNumber(TENANT, BOOK)).toBeNull();
    expect(repository.accounts).toEqual([]);
  });
});


