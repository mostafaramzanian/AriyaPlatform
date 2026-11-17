import { AccountingPostingReconciliationService } from './accounting-posting-reconciliation.service';
import type { AccountingPostingRepository } from './accounting-posting.repository';
import type { AccountingUnitOfWork } from '../database/accounting-transaction';

/**
 * WP-H — the accounting half, measured as a REPORT.
 *
 * The service writes nothing, so the four consistency questions can be measured from the outside: every
 * assertion below feeds a shape and checks what the report says about it. The real-PostgreSQL suite feeds the
 * same questions with real rows; this one proves the decision table, including the two cases that must make
 * `healthy` FALSE — a reconciliation that has only ever been seen to pass is not proven to work (`10` §E.5.3).
 */

const TENANT = 'tenant-wph-unit';
const unitOfWork = {
  run: async (work: (tx: unknown) => Promise<unknown>) => work({}),
} as unknown as AccountingUnitOfWork;

type Pair = {
  idempotencyKey: string;
  status: string;
  attempts: number;
  errorCode: string | null;
  entryId: string | null;
  entryNumber: bigint | null;
  entryStatus: string | null;
  entryPostedAt: Date | null;
  createdAt: Date;
};

const pair = (overrides: Partial<Pair> = {}): Pair => ({
  idempotencyKey: 'financial:CHECK_ISSUE:doc-1:ISSUED',
  status: 'ACCEPTED',
  attempts: 1,
  errorCode: null,
  entryId: 'entry-1',
  entryNumber: 1001n,
  entryStatus: 'POSTED',
  entryPostedAt: new Date('2026-11-13T10:00:00Z'),
  createdAt: new Date('2026-11-13T09:59:00Z'),
  ...overrides,
});

function serviceWith(options: {
  pairs?: Pair[];
  nonTerminal?: Array<{
    idempotencyKey: string;
    status: string;
    errorCode: string | null;
    attempts: number;
    entryId: string | null;
    createdAt: Date;
  }>;
  entriesWithoutResult?: number;
  duplicatePostings?: number;
}): AccountingPostingReconciliationService {
  const repository = {
    listResultEntryPairs: async () => options.pairs ?? [],
    countEntriesWithoutResult: async () => options.entriesWithoutResult ?? 0,
    countDuplicatePostings: async () => options.duplicatePostings ?? 0,
    listNonTerminalResults: async () => options.nonTerminal ?? [],
  } as unknown as AccountingPostingRepository;
  return new AccountingPostingReconciliationService(unitOfWork, repository);
}

describe('WP-H accounting reconciliation — ACCEPTED ⇔ POSTED, and no duplicate posting', () => {
  it('reports a healthy ledger as healthy, with the pairing it counted', async () => {
    const report = await serviceWith({ pairs: [pair()] }).reconcile(TENANT);
    expect(report.results).toEqual({ total: 1, accepted: 1, pending: 0, rejected: 0 });
    expect(report.postedEntries).toBe(1);
    expect(report.healthy).toBe(true);
    expect(report.anomalies).toEqual({
      acceptedWithoutEntry: [],
      acceptedWithUnpostedEntry: [],
      nonAcceptedWithEntry: [],
      entriesWithoutResult: 0,
      duplicatePostings: 0,
    });
  });

  it('flags an ACCEPTED result that names no entry, and is NOT healthy', async () => {
    const report = await serviceWith({
      pairs: [pair({ entryId: null, entryNumber: null, entryStatus: null, entryPostedAt: null })],
    }).reconcile(TENANT);
    expect(report.healthy).toBe(false);
    expect(report.anomalies.acceptedWithoutEntry).toEqual(['financial:CHECK_ISSUE:doc-1:ISSUED']);
  });

  it('flags an ACCEPTED result whose entry is not POSTED', async () => {
    const report = await serviceWith({ pairs: [pair({ entryStatus: 'DRAFT' })] }).reconcile(TENANT);
    expect(report.healthy).toBe(false);
    expect(report.anomalies.acceptedWithUnpostedEntry).toEqual([
      'financial:CHECK_ISSUE:doc-1:ISSUED',
    ]);
  });

  it('flags a non-accepted result that names an entry — a rejection cannot own a posting', async () => {
    const report = await serviceWith({
      pairs: [pair({ status: 'REJECTED', errorCode: 'ACCOUNTING_ENTRY_UNBALANCED' })],
    }).reconcile(TENANT);
    expect(report.healthy).toBe(false);
    expect(report.anomalies.nonAcceptedWithEntry).toEqual(['financial:CHECK_ISSUE:doc-1:ISSUED']);
    expect(report.results.rejected).toBe(1);
  });

  it('flags an entry with no result and a duplicated idempotency key (W7 would show here first)', async () => {
    const report = await serviceWith({
      pairs: [pair()],
      entriesWithoutResult: 1,
      duplicatePostings: 2,
    }).reconcile(TENANT);
    expect(report.healthy).toBe(false);
    expect(report.anomalies.entriesWithoutResult).toBe(1);
    expect(report.anomalies.duplicatePostings).toBe(2);
  });

  it('sweeps the non-terminal set, ages its oldest row, and defers every key to the source', async () => {
    const report = await serviceWith({
      nonTerminal: [
        {
          idempotencyKey: 'k-pending',
          status: 'PENDING',
          errorCode: null,
          attempts: 0,
          entryId: null,
          createdAt: new Date('2026-11-13T08:00:00Z'),
        },
        {
          idempotencyKey: 'k-rejected',
          status: 'REJECTED',
          errorCode: 'ACCOUNTING_ENTRY_UNBALANCED',
          attempts: 1,
          entryId: null,
          createdAt: new Date('2026-11-13T09:00:00Z'),
        },
      ],
    }).sweep(TENANT);
    expect(report).toEqual({
      tenantId: TENANT,
      examined: 2,
      pending: 1,
      rejected: 1,
      keys: ['k-pending', 'k-rejected'],
      oldestPendingAt: new Date('2026-11-13T08:00:00Z'),
      deferredToSource: 2,
    });
  });

  it('reports an empty, healthy sweep when nothing is non-terminal', async () => {
    const report = await serviceWith({}).sweep(TENANT);
    expect(report.examined).toBe(0);
    expect(report.oldestPendingAt).toBeNull();
    expect(report.deferredToSource).toBe(0);
  });
});