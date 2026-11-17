import { FinancialPostingIntentService } from './financial-posting-intent.service';
import type {
  FinancialPostingIntentInsert,
  FinancialPostingIntentRepository,
  FinancialPostingIntentRow,
  FinancialPostingIntentTx,
} from './financial-posting-intent.repository';
import {
  FinancialPostingIntentError,
  FINANCIAL_POSTING_INTENT_ERROR,
} from './financial-posting-intent.errors';
import type {
  FinancialPostingDispatchOutcome,
  FinancialPostingDispatchPort,
  FinancialPostingDispatchRequest,
} from '../../../bridges/financial-accounting-posting/financial-accounting-posting.port';

/**
 * WP-G — THE LIFECYCLE'S BEHAVIOUR, measured against an in-memory intent table that mimics the SQL semantics
 * that matter: `U-23`/`U-24` refuse a duplicate, the transition writes are CONDITIONAL on `status`/`attempts`,
 * and `claimDue` leases the rows it returns. The real-PostgreSQL suite measures the same behaviour against the
 * real statements; this suite measures the DECISIONS without a database, so a regression fails in seconds.
 */

const TENANT = 'tenant-wpg-unit';
const OTHER_TENANT = 'tenant-wpg-unit-other';
const BOOK = { legalEntityId: 'le-1', framework: 'IFRS' } as const;
const JOURNAL = 'journal-1';
const CASH = 'account-cash';
const SALES = 'account-sales';

const KEY = 'financial:CHECK_ISSUE:doc-1:ISSUED';

function row(overrides: Partial<FinancialPostingIntentRow> = {}): FinancialPostingIntentRow {
  return {
    id: overrides.id ?? 'intent-1',
    tenantId: overrides.tenantId ?? TENANT,
    idempotencyKey: overrides.idempotencyKey ?? KEY,
    sourceType: overrides.sourceType ?? 'CHECK_ISSUE',
    sourceDocumentId: overrides.sourceDocumentId ?? 'doc-1',
    sourceState: overrides.sourceState ?? 'ISSUED',
    bookRef: overrides.bookRef ?? { ...BOOK },
    payload: overrides.payload ?? {},
    status: overrides.status ?? 'PENDING',
    attempts: overrides.attempts ?? 0,
    nextAttemptAt:
      overrides.nextAttemptAt === undefined
        ? new Date('2026-11-13T10:00:00Z')
        : overrides.nextAttemptAt,
    journalEntryId: overrides.journalEntryId ?? null,
    entryNumber: overrides.entryNumber ?? null,
    journalCode: overrides.journalCode ?? null,
    lastErrorCode: overrides.lastErrorCode ?? null,
    lastErrorMessage: overrides.lastErrorMessage ?? null,
    createdAt: overrides.createdAt ?? new Date('2026-11-13T09:00:00Z'),
    updatedAt: overrides.updatedAt ?? new Date('2026-11-13T09:00:00Z'),
  };
}

/** One balanced two-line request, in the book's own vocabulary. */
function request(overrides: Partial<FinancialPostingDispatchRequest> = {}): FinancialPostingDispatchRequest {
  return {
    tenantId: TENANT,
    bookRef: { ...BOOK },
    businessDate: '2026-11-13',
    sourceContext: 'financial',
    sourceType: 'CHECK_ISSUE',
    sourceDocumentId: 'doc-1',
    sourceState: 'ISSUED',
    idempotencyKey: KEY,
    journalId: JOURNAL,
    lines: [
      { accountIdentityId: CASH, debit: '100.00', credit: '0' },
      { accountIdentityId: SALES, debit: '0', credit: '100.00' },
    ],
    ...overrides,
  };
}

/** The in-memory table: `U-23`/`U-24` on insert, conditional transitions, leasing `claimDue`. */
class MemoryIntentTable {
  rows: FinancialPostingIntentRow[] = [];

  async insert(
    _tx: FinancialPostingIntentTx,
    input: FinancialPostingIntentInsert
  ): Promise<FinancialPostingIntentRow> {
    const duplicateKey = this.rows.some(
      (entry) => entry.tenantId === input.tenantId && entry.idempotencyKey === input.idempotencyKey
    );
    const duplicateFact = this.rows.some(
      (entry) =>
        entry.tenantId === input.tenantId &&
        entry.sourceType === input.sourceType &&
        entry.sourceDocumentId === input.sourceDocumentId &&
        entry.sourceState === input.sourceState
    );
    if (duplicateKey || duplicateFact) {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    }
    const created = row({
      id: input.id,
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      sourceType: input.sourceType,
      sourceDocumentId: input.sourceDocumentId,
      sourceState: input.sourceState,
      bookRef: input.bookRef as unknown as FinancialPostingIntentRow['bookRef'],
      payload: input.payload as unknown as FinancialPostingIntentRow['payload'],
      nextAttemptAt: input.nextAttemptAt,
      status: 'PENDING',
      attempts: 0,
    });
    this.rows.push(created);
    return created;
  }

  async findByKey(_tx: FinancialPostingIntentTx, tenantId: string, key: string) {
    return this.rows.find((entry) => entry.tenantId === tenantId && entry.idempotencyKey === key) ?? null;
  }

  async findById(_tx: FinancialPostingIntentTx, tenantId: string, id: string) {
    return this.rows.find((entry) => entry.tenantId === tenantId && entry.id === id) ?? null;
  }

  async findBySource(
    _tx: FinancialPostingIntentTx,
    tenantId: string,
    sourceType: string,
    sourceDocumentId: string
  ) {
    return this.rows.filter(
      (entry) =>
        entry.tenantId === tenantId &&
        entry.sourceType === sourceType &&
        entry.sourceDocumentId === sourceDocumentId
    );
  }

  async claimDue(params: {
    tenantId: string;
    now: Date;
    leaseUntil: Date;
    limit: number;
  }): Promise<readonly string[]> {
    const due = this.rows
      .filter(
        (entry) =>
          entry.tenantId === params.tenantId &&
          entry.status === 'PENDING' &&
          entry.nextAttemptAt !== null &&
          entry.nextAttemptAt.getTime() <= params.now.getTime()
      )
      .slice(0, params.limit);
    for (const entry of due) entry.nextAttemptAt = params.leaseUntil;
    return due.map((entry) => entry.id);
  }

  private replace(next: FinancialPostingIntentRow): void {
    const index = this.rows.findIndex((entry) => entry.id === next.id);
    if (index >= 0) this.rows[index] = next;
  }

  async recordPosted(
    _tx: FinancialPostingIntentTx,
    params: {
      tenantId: string;
      id: string;
      journalEntryId: string;
      entryNumber: string;
      journalCode: string | null;
    }
  ): Promise<number> {
    const entry = this.rows.find(
      (candidate) =>
        candidate.tenantId === params.tenantId &&
        candidate.id === params.id &&
        candidate.status === 'PENDING'
    );
    if (!entry) return 0;
    this.replace({
      ...entry,
      status: 'POSTED',
      journalEntryId: params.journalEntryId,
      entryNumber: params.entryNumber,
      journalCode: params.journalCode,
      nextAttemptAt: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    });
    return 1;
  }

  async recordPermanentFailure(
    _tx: FinancialPostingIntentTx,
    params: { tenantId: string; id: string; errorCode: string | null; errorMessage: string | null }
  ): Promise<number> {
    const entry = this.rows.find(
      (candidate) =>
        candidate.tenantId === params.tenantId &&
        candidate.id === params.id &&
        candidate.status === 'PENDING'
    );
    if (!entry) return 0;
    this.replace({
      ...entry,
      status: 'FAILED',
      attempts: entry.attempts + 1,
      nextAttemptAt: null,
      lastErrorCode: params.errorCode,
      lastErrorMessage: params.errorMessage,
    });
    return 1;
  }

  async recordRetry(
    _tx: FinancialPostingIntentTx,
    params: {
      tenantId: string;
      id: string;
      expectedAttempts: number;
      nextAttemptAt: Date | null;
      errorCode: string | null;
      errorMessage: string | null;
    }
  ): Promise<number> {
    const entry = this.rows.find(
      (candidate) =>
        candidate.tenantId === params.tenantId &&
        candidate.id === params.id &&
        candidate.status === 'PENDING' &&
        candidate.attempts === params.expectedAttempts
    );
    if (!entry) return 0;
    this.replace({
      ...entry,
      attempts: entry.attempts + 1,
      nextAttemptAt: params.nextAttemptAt,
      lastErrorCode: params.errorCode,
      lastErrorMessage: params.errorMessage,
    });
    return 1;
  }

  async listNotPosted(_tx: FinancialPostingIntentTx, tenantId: string, limit: number) {
    return this.rows
      .filter((entry) => entry.tenantId === tenantId && entry.status !== 'POSTED')
      .slice(0, limit);
  }

  async oldestPendingAt(_tx: FinancialPostingIntentTx, tenantId: string) {
    const pending = this.rows
      .filter((entry) => entry.tenantId === tenantId && entry.status === 'PENDING')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return pending[0]?.createdAt ?? null;
  }

  async counts(_tx: FinancialPostingIntentTx, tenantId: string) {
    const own = this.rows.filter((entry) => entry.tenantId === tenantId);
    return {
      pending: own.filter((entry) => entry.status === 'PENDING').length,
      posted: own.filter((entry) => entry.status === 'POSTED').length,
      failed: own.filter((entry) => entry.status === 'FAILED').length,
    };
  }

  async listPostedWithoutReference(_tx: FinancialPostingIntentTx, tenantId: string, limit: number) {
    return this.rows
      .filter((entry) => entry.tenantId === tenantId && entry.status === 'POSTED' && !entry.journalEntryId)
      .slice(0, limit);
  }
}

/** A port whose answers are scripted, so each transition is measured from the OUTSIDE. */
class ScriptedPort implements FinancialPostingDispatchPort {
  readonly calls: FinancialPostingDispatchRequest[] = [];
  private readonly script: (FinancialPostingDispatchOutcome | Error)[];

  constructor(...script: (FinancialPostingDispatchOutcome | Error)[]) {
    this.script = [...script];
  }

  async post(request: FinancialPostingDispatchRequest): Promise<FinancialPostingDispatchOutcome> {
    this.calls.push(request);
    const next = this.script.shift();
    if (next === undefined) {
      return {
        status: 'ACCEPTED',
        entryId: 'entry-1',
        documentNumber: '1001',
        errorCode: null,
        idempotencyKey: request.idempotencyKey,
        attempts: 1,
      };
    }
    if (next instanceof Error) throw next;
    return { ...next, idempotencyKey: request.idempotencyKey };
  }

  async status(): Promise<FinancialPostingDispatchOutcome | null> {
    return null;
  }
}

const accepted = (entryId = 'entry-1', documentNumber = '1001'): FinancialPostingDispatchOutcome => ({
  status: 'ACCEPTED',
  entryId,
  documentNumber,
  errorCode: null,
  idempotencyKey: '',
  attempts: 1,
});

const rejected = (errorCode: string): FinancialPostingDispatchOutcome => ({
  status: 'REJECTED',
  entryId: null,
  documentNumber: null,
  errorCode,
  idempotencyKey: '',
  attempts: 1,
});

function harness(options: { port?: FinancialPostingDispatchPort | null; rows?: FinancialPostingIntentRow[] } = {}) {
  const table = new MemoryIntentTable();
  if (options.rows) table.rows.push(...options.rows);
  const prisma = { $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({}) };
  const port = options.port === undefined ? new ScriptedPort() : options.port;
  const service = new FinancialPostingIntentService(
    prisma as never,
    table as unknown as FinancialPostingIntentRepository,
    port
  );
  return { table, service, port };
}

/** A refusal's CODE as a value, so an assertion names the code the domain chose. */
async function codeOf(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;
    return null;
  } catch (error) {
    return error instanceof FinancialPostingIntentError ? error.code : 'NOT_TYPED';
  }
}

describe('WP-G posting-intent lifecycle — creation, idempotent acceptance and source identity', () => {
  it('writes ONE pending intent whose key is derived from the fact and which is due immediately', async () => {
    const { table, service } = harness();
    const result = await service.register({ request: request() });

    expect(result.created).toBe(true);
    expect(table.rows).toHaveLength(1);
    expect({
      key: result.intent.idempotencyKey,
      status: result.intent.status,
      attempts: result.intent.attempts,
      entry: result.intent.journalEntryId,
    }).toEqual({ key: KEY, status: 'PENDING', attempts: 0, entry: null });
    /** `next_attempt_at` is set at insert: a new intent is due, and `NULL` means "no longer scheduled". */
    expect(result.intent.nextAttemptAt).not.toBeNull();
  });

  it('refuses a stated key that its own source state does not derive (CD-17)', async () => {
    const { table, service } = harness();
    const code = await codeOf(
      service.register({ request: request(), idempotencyKey: 'financial:CHECK_ISSUE:doc-1:OTHER' })
    );
    expect(code).toBe(FINANCIAL_POSTING_INTENT_ERROR.KEY_MISMATCH);
    expect(table.rows).toHaveLength(0);
  });

  it('refuses a malformed request before any row exists', async () => {
    const { table, service } = harness();
    const withNumber = request();
    const numberAmount = {
      ...withNumber,
      lines: [{ accountIdentityId: CASH, debit: 100 as unknown as string, credit: '0' }],
    };
    expect(await codeOf(service.register({ request: numberAmount }))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.INVALID_INPUT
    );
    expect(await codeOf(service.register({ request: { ...request(), lines: [] } }))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.INVALID_INPUT
    );
    expect(
      await codeOf(
        service.register({
          request: {
            ...request(),
            lines: [
              { accountIdentityId: CASH, debit: '0', credit: '0' },
              { accountIdentityId: SALES, debit: '0', credit: '100.00' },
            ],
          },
        })
      )
    ).toBe(FINANCIAL_POSTING_INTENT_ERROR.INVALID_INPUT);
    expect(table.rows).toHaveLength(0);
  });

  it('accepts a duplicate idempotently: the SAME row is returned and no second intent is written', async () => {
    const { table, service } = harness();
    const first = await service.register({ request: request() });
    const second = await service.register({ request: request() });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.intent.id).toBe(first.intent.id);
    expect(table.rows).toHaveLength(1);
  });

  it('refuses a second request for one source state when the payload differs (SOURCE_CONFLICT)', async () => {
    const { table, service } = harness();
    await service.register({ request: request() });
    const different = request({
      lines: [
        { accountIdentityId: CASH, debit: '250.00', credit: '0' },
        { accountIdentityId: SALES, debit: '0', credit: '250.00' },
      ],
    });
    expect(await codeOf(service.register({ request: different }))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.SOURCE_CONFLICT
    );
    expect(table.rows).toHaveLength(1);
  });
});

/** A stored row whose payload is the real replayable request — what `dispatch` re-posts. */
function storedRow(overrides: Partial<FinancialPostingIntentRow> = {}): FinancialPostingIntentRow {
  return row({
    payload: request() as unknown as FinancialPostingIntentRow['payload'],
    ...overrides,
  });
}

/**
 * A stored row for its own source document, with a payload whose key matches the row's. `readRequest` refuses a
 * payload that describes a different fact, which is the guard that keeps `W9`'s replay honest.
 */
function dueRow(id: string, documentId: string): FinancialPostingIntentRow {
  const idempotencyKey = `financial:CHECK_ISSUE:${documentId}:ISSUED`;
  return storedRow({
    id,
    sourceDocumentId: documentId,
    idempotencyKey,
    payload: request({ sourceDocumentId: documentId, idempotencyKey }) as unknown as
      FinancialPostingIntentRow['payload'],
    createdAt: new Date('2026-11-13T09:00:00Z'),
  });
}

describe('WP-G posting-intent lifecycle — dispatch, transitions and recovery', () => {
  it('marks the intent POSTED with Accounting’s reference, and a replay does not call the ledger again', async () => {
    const port = new ScriptedPort(accepted('entry-9', '9001'));
    const { table, service } = harness({ port, rows: [storedRow()] });

    const first = await service.dispatch(TENANT, 'intent-1');
    expect({
      status: first.intent.status,
      entry: first.intent.journalEntryId,
      number: first.intent.entryNumber,
      delivered: first.delivered,
    }).toEqual({ status: 'POSTED', entry: 'entry-9', number: '9001', delivered: true });

    const replay = await service.dispatch(TENANT, 'intent-1');
    expect(replay.delivered).toBe(false);
    expect(replay.outcome).toMatchObject({ status: 'ACCEPTED', entryId: 'entry-9' });
    /** One call, one entry: the replay answered from the row (`C2`). */
    expect(port.calls).toHaveLength(1);
    expect(table.rows).toHaveLength(1);
  });

  it('marks a PERMANENT refusal FAILED, stores the code and stops scheduling', async () => {
    const port = new ScriptedPort(rejected('ACCOUNTING_ENTRY_UNBALANCED'));
    const { service } = harness({ port, rows: [storedRow()] });

    const result = await service.dispatch(TENANT, 'intent-1');
    expect({
      status: result.intent.status,
      code: result.intent.lastErrorCode,
      next: result.intent.nextAttemptAt,
      attempts: result.intent.attempts,
    }).toEqual({
      status: 'FAILED',
      code: 'ACCOUNTING_ENTRY_UNBALANCED',
      next: null,
      attempts: 1,
    });
    expect(result.outcome).toMatchObject({ status: 'REJECTED' });
  });

  it('keeps a RETRYABLE refusal PENDING with one more attempt and a scheduled instant', async () => {
    const port = new ScriptedPort(rejected('ACCOUNTING_NUMBER_ALLOCATION_FAILED'));
    const { service } = harness({ port, rows: [storedRow()] });

    const result = await service.dispatch(TENANT, 'intent-1');
    expect(result.intent.status).toBe('PENDING');
    expect(result.intent.attempts).toBe(1);
    expect(result.intent.lastErrorCode).toBe('ACCOUNTING_NUMBER_ALLOCATION_FAILED');
    expect(result.intent.nextAttemptAt).not.toBeNull();
    expect(result.intent.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('treats a PENDING outcome as a normal recoverable state, not a failure', async () => {
    const port = new ScriptedPort({
      status: 'PENDING',
      entryId: null,
      documentNumber: null,
      errorCode: null,
      idempotencyKey: '',
      attempts: 1,
    });
    const { service } = harness({ port, rows: [storedRow()] });

    const result = await service.dispatch(TENANT, 'intent-1');
    expect(result.intent.status).toBe('PENDING');
    expect(result.intent.attempts).toBe(1);
  });

  it('fails closed when the ledger is unreachable: an error to the caller, a PENDING row, no rejection', async () => {
    const port = new ScriptedPort(new Error('connect ECONNREFUSED 127.0.0.1:55435'));
    const { table, service } = harness({ port, rows: [storedRow()] });

    expect(await codeOf(service.dispatch(TENANT, 'intent-1'))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE
    );
    expect({
      status: table.rows[0].status,
      attempts: table.rows[0].attempts,
    }).toEqual({ status: 'PENDING', attempts: 1 });
    /** Not a rejection: no accounting code was invented for a connection failure (`C8`). */
    expect(table.rows[0].lastErrorCode).toBeNull();
  });

  it('refuses without consuming an attempt when NO dispatch port is bound', async () => {
    const { table, service } = harness({ port: null, rows: [storedRow()] });

    expect(service.dispatchPortBound).toBe(false);
    expect(await codeOf(service.dispatch(TENANT, 'intent-1'))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE
    );
    expect(table.rows[0].attempts).toBe(0);
    expect(table.rows[0].nextAttemptAt).not.toBeNull();
  });

  it('never touches another tenant’s intent, whether by id or by sweep', async () => {
    const { service } = harness({ rows: [storedRow({ tenantId: OTHER_TENANT })] });
    expect(await codeOf(service.dispatch(TENANT, 'intent-1'))).toBe(
      FINANCIAL_POSTING_INTENT_ERROR.NOT_FOUND
    );
    const report = await service.sweep(TENANT);
    expect(report.examined).toBe(0);
  });
});

describe('WP-H source sweeper — bounded claiming, leases and per-record recovery', () => {
  const NOW = new Date('2026-11-13T12:00:00Z');
  const due = dueRow;

  it('claims only what is DUE, disposes each row, and leases it against a second sweeper', async () => {
    const port = new ScriptedPort();
    const { table, service } = harness({
      port,
      rows: [
        due('intent-1', 'doc-1'),
        due('intent-2', 'doc-2'),
        /** Not due yet: a row inside its backoff must be invisible to this pass. */
        storedRow({
          id: 'intent-3',
          sourceDocumentId: 'doc-3',
          idempotencyKey: 'financial:CHECK_ISSUE:doc-3:ISSUED',
          nextAttemptAt: new Date('2026-11-13T13:00:00Z'),
        }),
      ],
    });

    const first = await service.sweep(TENANT, { now: NOW });
    expect({ examined: first.examined, posted: first.posted, failed: first.failed }).toEqual({
      examined: 2,
      posted: 2,
      failed: 0,
    });
    expect([...first.keys].sort()).toEqual([
      'financial:CHECK_ISSUE:doc-1:ISSUED',
      'financial:CHECK_ISSUE:doc-2:ISSUED',
    ]);

    /** The lease makes the second pass a no-op at the same instant — no in-memory lock involved. */
    const second = await service.sweep(TENANT, { now: NOW });
    expect(second.examined).toBe(0);
    expect(port.calls).toHaveLength(2);
    expect(table.rows.filter((entry) => entry.status === 'POSTED')).toHaveLength(2);

    /** A row that was not due is untouched: the claim moved only what it took. */
    const untouched = table.rows.find((entry) => entry.id === 'intent-3');
    expect(untouched!.nextAttemptAt).toEqual(new Date('2026-11-13T13:00:00Z'));
  });

  it('honours the batch bound, so one pass never becomes an unbounded scan', async () => {
    const { service } = harness({
      rows: [due('intent-1', 'doc-1'), due('intent-2', 'doc-2'), due('intent-3', 'doc-3')],
    });
    const report = await service.sweep(TENANT, { now: NOW, limit: 2 });
    expect(report.examined).toBe(2);
  });

  it('counts a per-record infrastructure failure and still processes the next row', async () => {
    const port = new ScriptedPort(new Error('lock timeout'), accepted('entry-2', '1002'));
    const { table, service } = harness({ port, rows: [due('intent-1', 'doc-1'), due('intent-2', 'doc-2')] });

    const report = await service.sweep(TENANT, { now: NOW });
    expect({ examined: report.examined, unavailable: report.unavailable, posted: report.posted }).toEqual({
      examined: 2,
      unavailable: 1,
      posted: 1,
    });
    /** The failed row stays PENDING and due later; the other one reached POSTED. */
    const states = table.rows.map((entry) => ({ id: entry.id, status: entry.status }));
    expect(states).toEqual([
      { id: 'intent-1', status: 'PENDING' },
      { id: 'intent-2', status: 'POSTED' },
    ]);
  });
});

describe('WP-H C5 source half — the reconciliation that must be seen to fail, not only to pass', () => {
  it('reports an empty healthy set, then a non-empty one when a posting is deliberately stranded', async () => {
    const port = new ScriptedPort();
    const { table, service } = harness({ port, rows: [storedRow()] });
    const now = new Date('2026-11-13T12:00:00Z');

    /** Healthy: one intent, posted. */
    await service.sweep(TENANT, { now });
    const healthy = await service.reconcile(TENANT, { now });
    expect({ counts: healthy.counts, notPosted: healthy.notPosted, dueNow: healthy.dueNow }).toEqual({
      counts: { pending: 0, posted: 1, failed: 0 },
      notPosted: [],
      dueNow: 0,
    });
    expect(healthy.postedWithoutReference).toEqual([]);

    /** Stranded: a second intent that never reaches the ledger (W1/W4's state). */
    table.rows.push(dueRow('intent-2', 'doc-2'));
    const stranded = await service.reconcile(TENANT, { now });
    expect(stranded.counts).toEqual({ pending: 1, posted: 1, failed: 0 });
    expect(stranded.notPosted.map((entry) => entry.idempotencyKey)).toEqual([
      'financial:CHECK_ISSUE:doc-2:ISSUED',
    ]);
    expect(stranded.dueNow).toBe(1);
    expect(stranded.oldestPendingAt).not.toBeNull();
  });

  it('reports a POSTED intent with no entry reference as an invariant violation', async () => {
    const { service } = harness({
      rows: [storedRow({ status: 'POSTED', journalEntryId: null, nextAttemptAt: null })],
    });
    const report = await service.reconcile(TENANT);
    expect(report.postedWithoutReference).toEqual([KEY]);
  });
});