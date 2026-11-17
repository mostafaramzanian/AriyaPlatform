/**
 * WP-G — THE POSTING-INTENT LIFECYCLE: create, accept idempotently, dispatch, record, retry, give up, replay.
 *
 * WHAT THIS SERVICE IS FOR. `10` §E.4 is the clause that stops the port from being a fire-and-forget call, and
 * this file is that clause in code: the source writes its intent IN ITS OWN TRANSACTION, commits, calls the port
 * OUTSIDE that transaction, and writes the answer back ONTO the intent row. No cross-database atomicity is
 * claimed anywhere (`10` §0); what exists instead is a durable record of intent, a unique key on the accounting
 * side, and a query that can always answer *"is there a source document whose posting is not confirmed?"*.
 *
 * THE STATES IT CAN AND CANNOT PRODUCE. `PENDING → POSTED` (accepted, with Accounting's three reference
 * scalars), `PENDING → FAILED` (a PERMANENT refusal — the document must be corrected, so retrying would append
 * noise), and `PENDING → PENDING` (a transient outcome: the row stays due after a backoff, and `next_attempt_at
 * = NULL` once the attempt budget is spent). There is **no fourth status**: the migration's enum is the source
 * of truth (`13` §C§7.4) and a convenient extra state is exactly how a recovery model stops being verifiable.
 *
 * WHAT IT REFUSES TO DO, AND WHY EACH REFUSAL IS A TEST
 * -----------------------------------------------------
 *   * **A key it did not derive.** `CD-17` derives `<context>:<documentType>:<documentId>:<state>`; a caller's
 *     key is VERIFIED against that derivation, never trusted. A retry that regenerated its key would create a
 *     second entry (`E.5.1`), so the key is a function of the fact, not of the attempt.
 *   * **A second intent for one fact.** `U-23`/`U-24` make it unrepresentable; the second call returns the
 *     EXISTING row (`created: false`) after verifying the source triple and the payload are the same fact. Two
 *     different payloads for one source state is `SOURCE_CONFLICT`, not an idempotent replay.
 *   * **A rejection it did not receive.** An infrastructure failure propagates as `POSTING_UNAVAILABLE` and the
 *     row stays `PENDING`: recording `FAILED` would state that the document cannot be accounted for, which
 *     nobody established (`C8`, W5/W6).
 *   * **Its own port.** The dispatch port is injected and MAY be absent (`@Optional`). Absent is a configuration
 *     fact, not a delivery attempt: it refuses without touching `attempts`, so composing the module before a
 *     source exists cannot silently consume the retry budget.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type { Prisma } from '../../../generated/financial-client';
import {
  FinancialPostingIntentRepository,
  type FinancialPostingIntentInsert,
  type FinancialPostingIntentRow,
  type FinancialPostingIntentTx,
} from './financial-posting-intent.repository';
import {
  classifyPostingErrorCode,
  financialPostingIdempotencyKey,
  nextAttemptAt,
  FINANCIAL_POSTING_CLAIM_LEASE_MS,
} from './financial-posting-intent.policy';
import {
  FINANCIAL_POSTING_INTENT_ERROR,
  isFinancialPostingIntentError,
  refusePostingIntent,
} from './financial-posting-intent.errors';
import {
  FINANCIAL_POSTING_DISPATCH_PORT,
  type FinancialPostingBookRef,
  type FinancialPostingDispatchOutcome,
  type FinancialPostingDispatchPort,
  type FinancialPostingDispatchRequest,
} from '../../../bridges/financial-accounting-posting/financial-accounting-posting.port';

/** A decimal string, as `10` §D.6 requires. A JavaScript number is refused before it can be parsed. */
const DECIMAL_STRING = /^-?\d+(?:\.\d{1,6})?$/;

/** What `register` accepts: the replayable request, and optionally the key the caller believes it derived. */
export interface RegisterPostingIntentInput {
  readonly request: FinancialPostingDispatchRequest;
  readonly idempotencyKey?: string;
}

/** What `register` answers. `created: false` means an identical intent already existed — a replay, not an error. */
export interface RegisterPostingIntentResult {
  readonly intent: FinancialPostingIntentRow;
  readonly created: boolean;
}

/** What one dispatch produced. `delivered` is false when the row was already terminal and nothing was called. */
export interface DispatchPostingIntentResult {
  readonly intent: FinancialPostingIntentRow;
  readonly outcome: FinancialPostingDispatchOutcome | null;
  readonly delivered: boolean;
}

/** H-1's report: counts and keys, never an amount (`CD-19`). */
export interface FinancialPostingSweepReport {
  readonly tenantId: string;
  readonly examined: number;
  readonly posted: number;
  readonly failed: number;
  readonly pending: number;
  readonly unavailable: number;
  readonly keys: readonly string[];
  readonly oldestPendingAt: string | null;
}

/** C5's SOURCE half: every intent that is not `POSTED`, and the anomalies that must never occur. */
export interface FinancialPostingReconciliationReport {
  readonly tenantId: string;
  readonly counts: { readonly pending: number; readonly posted: number; readonly failed: number };
  readonly notPosted: readonly {
    readonly idempotencyKey: string;
    readonly status: string;
    readonly attempts: number;
    readonly scheduled: boolean;
    readonly lastErrorCode: string | null;
    readonly createdAt: string;
  }[];
  readonly postedWithoutReference: readonly string[];
  readonly oldestPendingAt: string | null;
  readonly dueNow: number;
}

/** A failed attempt's sentence, bounded so a driver's page of text cannot become a column value. */
function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.slice(0, 1000);
}

/** `P2002` by VALUE, so a version bump in the generated client cannot turn a duplicate into a hard failure. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** A decimal string that is zero. Used only to refuse a line with no amount on either side. */
function isZeroAmount(value: string): boolean {
  return /^-?0*(?:\.0*)?$/.test(value);
}

/**
 * The canonical form of a JSON value, used to decide whether a stored payload IS the request being replayed.
 *
 * WHY NOT `JSON.stringify` ON BOTH SIDES. `payload` is `JSONB`, and PostgreSQL stores JSONB with its OWN key
 * order (shortest first, then bytewise), so a row written from `{tenantId, bookRef, …}` reads back in a different
 * order and a naive string comparison reports "a different request" for an identical one. That is not a
 * theoretical risk: the first real-PostgreSQL run of this work package produced exactly a false
 * `SOURCE_CONFLICT` in the concurrent-registration scenario, which is why the comparison is canonical here.
 */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

@Injectable()
export class FinancialPostingIntentService {
  constructor(
    private readonly prisma: FinancialPrismaService,
    private readonly repository: FinancialPostingIntentRepository,
    /**
     * The neutral dispatch port. `@Optional` is the fail-closed-but-bootable direction: a Financial runtime can
     * exist before a source is authorized, and `dispatch` refuses with `POSTING_UNAVAILABLE` rather than
     * pretending it posted.
     */
    @Optional()
    @Inject(FINANCIAL_POSTING_DISPATCH_PORT)
    private readonly dispatchPort: FinancialPostingDispatchPort | null = null
  ) {}

  /** Whether a dispatch port is bound. A health signal, not a substitute for the refusal in `dispatch`. */
  get dispatchPortBound(): boolean {
    return this.dispatchPort !== null;
  }

  /**
   * E.4 STEP 1, on its own — `register` writes the durable intent and NOTHING ELSE.
   *
   * It accepts the source's own transaction (`tx`) so the intent commits with the business state change, which
   * is the whole content of C1. When the caller has no transaction of its own it opens exactly one, because the
   * insert must not be visible before its own commit either.
   */
  async register(
    input: RegisterPostingIntentInput,
    tx?: FinancialPostingIntentTx
  ): Promise<RegisterPostingIntentResult> {
    const request = this.assertRequest(input.request);
    const key = financialPostingIdempotencyKey({
      sourceContext: request.sourceContext,
      sourceType: request.sourceType,
      sourceDocumentId: request.sourceDocumentId,
      sourceState: request.sourceState,
    });
    if (input.idempotencyKey !== undefined && input.idempotencyKey !== key) {
      refusePostingIntent(
        FINANCIAL_POSTING_INTENT_ERROR.KEY_MISMATCH,
        'The stated idempotency key is not the key this source state derives; a key is never regenerated on retry.',
        {}
      );
    }

    const insert: FinancialPostingIntentInsert = {
      id: randomUUID(),
      tenantId: request.tenantId,
      idempotencyKey: key,
      sourceType: request.sourceType,
      sourceDocumentId: request.sourceDocumentId,
      sourceState: request.sourceState,
      bookRef: { legalEntityId: request.bookRef.legalEntityId, framework: request.bookRef.framework },
      payload: request as unknown as Prisma.InputJsonValue,
      nextAttemptAt: new Date(),
    };

    try {
      const intent = tx
        ? await this.repository.insert(tx, insert)
        : await this.prisma.$transaction((client) => this.repository.insert(client, insert));
      return { intent, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.adoptExisting(request, key, tx);
    }
  }

  /**
   * The idempotent ACCEPTANCE of a duplicate (`U-23`/`U-24`), and the identity check that makes it safe.
   *
   * It looks the existing row up by key first (the ordinary replay) and by source triple second (a second key
   * for one fact). Either way the stored row must describe the SAME FACT: same triple, same key, same payload.
   * Anything else is `SOURCE_CONFLICT` — because "two requests for one source state" is a protocol defect the
   * sweeper would otherwise replay forever.
   */
  private async adoptExisting(
    request: FinancialPostingDispatchRequest,
    key: string,
    tx?: FinancialPostingIntentTx
  ): Promise<RegisterPostingIntentResult> {
    const work = async (client: FinancialPostingIntentTx): Promise<RegisterPostingIntentResult> => {
      const byKey = await this.repository.findByKey(client, request.tenantId, key);
      const existing =
        byKey ??
        (
          await this.repository.findBySource(
            client,
            request.tenantId,
            request.sourceType,
            request.sourceDocumentId
          )
        ).find((row) => row.sourceState === request.sourceState) ??
        null;
      if (!existing) {
        refusePostingIntent(
          FINANCIAL_POSTING_INTENT_ERROR.SOURCE_CONFLICT,
          'A unique constraint refused this intent, but no stored intent describes the same source fact.',
          {}
        );
      }
      const sameTriple =
        existing.sourceType === request.sourceType &&
        existing.sourceDocumentId === request.sourceDocumentId &&
        existing.sourceState === request.sourceState &&
        existing.idempotencyKey === key;
      const samePayload =
        canonicalJson(existing.payload) === canonicalJson(request);
      if (!sameTriple || !samePayload) {
        refusePostingIntent(
          FINANCIAL_POSTING_INTENT_ERROR.SOURCE_CONFLICT,
          'An intent already exists for this source state with a different key or a different request.',
          { intentId: existing.id }
        );
      }
      return { intent: existing, created: false };
    };
    return tx ? work(tx) : this.prisma.$transaction((client) => work(client));
  }

  /**
   * E.4 STEP 3 — the port call, OUTSIDE any transaction this service holds.
   *
   * `register` must have committed first. Calling the ledger inside the source's transaction would be ordering 1
   * (`10` §E.4, explicitly not recommended): it holds a `finance_db` transaction open across a call that takes a
   * period lock in `accounting_db`, which is two databases' locks in one hand and no atomicity to show for it.
   *
   * IT IS SAFE TO CALL TWICE. A row that is already `POSTED` or `FAILED` returns its stored outcome and the
   * ledger is not touched (`delivered: false`); a row that is `PENDING` re-posts with the SAME key, and
   * Accounting's `U-08`/`U-09` make the second call return the FIRST entry (`C2`).
   */
  async dispatch(tenantId: string, intentId: string): Promise<DispatchPostingIntentResult> {
    const port = this.requirePort();
    const row = await this.load(tenantId, intentId);
    if (row.status !== 'PENDING') {
      return { intent: row, outcome: this.outcomeFromRow(row), delivered: false };
    }
    const request = this.readRequest(row);

    let outcome: FinancialPostingDispatchOutcome;
    try {
      outcome = await port.post(request);
    } catch (error) {
      /**
       * `C8` — the ledger is unreachable, so the caller receives an ERROR and the intent stays `PENDING`. The
       * attempt is recorded (it did happen) but it is NOT a rejection: only Accounting can reject a document.
       */
      await this.recordTransient(row, null, messageOf(error));
      refusePostingIntent(
        FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE,
        'The ledger could not be reached, so this posting is still pending. Retry with the same key.',
        { intentId, cause: error }
      );
    }

    /**
     * An `ACCEPTED` answer without an entry reference is an integrity failure of the ANSWER, not a posting: the
     * intent is not marked `POSTED` (it would then be a link to nothing) and the row stays retryable, so the next
     * call replays the key and receives the entry id the first call failed to carry.
     */
    if (outcome.status === 'ACCEPTED' && (!outcome.entryId || !outcome.documentNumber)) {
      const recorded = await this.recordTransient(
        row,
        'ACCOUNTING_POSTING_INTEGRITY_FAILURE',
        'Accounting answered ACCEPTED without an entry reference; the intent stays pending.'
      );
      return { intent: recorded, outcome, delivered: true };
    }

    const recorded = await this.applyOutcome(row, outcome);
    return { intent: recorded, outcome, delivered: true };
  }

  /** `register` then `dispatch`, which is the ONE call a source makes inside E.4's five steps. */
  async registerAndDispatch(
    input: RegisterPostingIntentInput
  ): Promise<{ readonly registered: RegisterPostingIntentResult; readonly dispatched: DispatchPostingIntentResult }> {
    const registered = await this.register(input);
    const dispatched = await this.dispatch(registered.intent.tenantId, registered.intent.id);
    return { registered, dispatched };
  }

  /** The terminal-or-retry write that a dispatch outcome implies. One transaction, one row. */
  private async applyOutcome(
    row: FinancialPostingIntentRow,
    outcome: FinancialPostingDispatchOutcome
  ): Promise<FinancialPostingIntentRow> {
    if (outcome.status === 'ACCEPTED' && outcome.entryId && outcome.documentNumber) {
      await this.prisma.$transaction((tx) =>
        this.repository.recordPosted(tx, {
          tenantId: row.tenantId,
          id: row.id,
          journalEntryId: outcome.entryId as string,
          entryNumber: outcome.documentNumber as string,
          journalCode: null,
        })
      );
      return this.load(row.tenantId, row.id);
    }

    if (outcome.status === 'REJECTED' && classifyPostingErrorCode(outcome.errorCode) === 'PERMANENT') {
      await this.prisma.$transaction((tx) =>
        this.repository.recordPermanentFailure(tx, {
          tenantId: row.tenantId,
          id: row.id,
          errorCode: outcome.errorCode,
          errorMessage: 'Accounting refused this posting permanently; the source document must be corrected.',
        })
      );
      return this.load(row.tenantId, row.id);
    }

    /** `PENDING` is a normal, recoverable protocol state, and every non-permanent code is retried (`E.5.1`). */
    return this.recordTransient(
      row,
      outcome.errorCode,
      outcome.status === 'PENDING'
        ? 'Accounting holds this request but has not finished deciding.'
        : 'Accounting refused this posting with a retryable code.'
    );
  }

  /** `PENDING → PENDING`: one more attempt recorded, and the next instant made explicit (or `NULL` at the cap). */
  private async recordTransient(
    row: FinancialPostingIntentRow,
    errorCode: string | null,
    errorMessage: string | null
  ): Promise<FinancialPostingIntentRow> {
    const madeAttempts = row.attempts + 1;
    await this.prisma.$transaction((tx) =>
      this.repository.recordRetry(tx, {
        tenantId: row.tenantId,
        id: row.id,
        expectedAttempts: row.attempts,
        nextAttemptAt: nextAttemptAt(madeAttempts, row.idempotencyKey, new Date()),
        errorCode,
        errorMessage,
      })
    );
    return this.load(row.tenantId, row.id);
  }

  /**
   * H-1 — THE SOURCE SWEEPER (`10` §E.5.2, source row).
   *
   * It reads its OWN intent table only (`I-17`), re-calls `post` with the SAME key, and writes each answer back
   * onto its row. It closes W1, W4, W5 and W9 — the windows where nothing exists on the accounting side — and it
   * deliberately does NOT call `port.sweep`: neither party may sweep the other's rows (`13` §C§7.5).
   *
   * ONE RECORD PER TRANSACTION. `claimDue` is a statement, `dispatch` opens its own transaction per row, and the
   * loop never holds a transaction across the network call: a single poisoned row cannot block the rest, and a
   * worker that dies leaves a lease that expires instead of a lock that must be found.
   */
  async sweep(
    tenantId: string,
    options: { readonly limit?: number; readonly now?: Date; readonly leaseMs?: number } = {}
  ): Promise<FinancialPostingSweepReport> {
    this.requirePort();
    const now = options.now ?? new Date();
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? 25)), 200);
    const leaseMs = Math.max(1_000, Math.floor(options.leaseMs ?? FINANCIAL_POSTING_CLAIM_LEASE_MS));
    const claimed = await this.repository.claimDue({
      tenantId,
      now,
      leaseUntil: new Date(now.getTime() + leaseMs),
      limit,
    });

    let posted = 0;
    let failed = 0;
    let pending = 0;
    let unavailable = 0;
    const keys: string[] = [];
    for (const id of claimed) {
      try {
        const result = await this.dispatch(tenantId, id);
        keys.push(result.intent.idempotencyKey);
        if (result.intent.status === 'POSTED') posted += 1;
        else if (result.intent.status === 'FAILED') failed += 1;
        else pending += 1;
      } catch (error) {
        /** A per-record infrastructure failure is COUNTED, not thrown: the next row deserves its attempt. */
        if (
          isFinancialPostingIntentError(error) &&
          error.code === FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE
        ) {
          unavailable += 1;
          continue;
        }
        throw error;
      }
    }

    const oldest = await this.prisma.$transaction((tx) =>
      this.repository.oldestPendingAt(tx, tenantId)
    );
    return {
      tenantId,
      examined: claimed.length,
      posted,
      failed,
      pending,
      unavailable,
      keys,
      oldestPendingAt: oldest ? oldest.toISOString() : null,
    };
  }

  /**
   * C5's SOURCE HALF (`10` §E.5.3) — *"which intents are not `POSTED`?"* — answered from `finance_db` only.
   *
   * It is a REPORT, not a repair: a `PENDING` row is money in limbo and an operator has to see it, and a `FAILED`
   * row is a document that needs correcting (`C8`). `postedWithoutReference` is an invariant violation rather
   * than a recovery state — a `POSTED` intent with no entry id is a link to nothing — and it must always be
   * empty, which is what makes reporting it worth doing.
   */
  async reconcile(
    tenantId: string,
    options: { readonly limit?: number; readonly now?: Date } = {}
  ): Promise<FinancialPostingReconciliationReport> {
    const now = options.now ?? new Date();
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? 100)), 500);
    const snapshot = await this.prisma.$transaction(async (tx) => ({
      counts: await this.repository.counts(tx, tenantId),
      notPosted: await this.repository.listNotPosted(tx, tenantId, limit),
      withoutReference: await this.repository.listPostedWithoutReference(tx, tenantId, limit),
      oldest: await this.repository.oldestPendingAt(tx, tenantId),
    }));

    return {
      tenantId,
      counts: snapshot.counts,
      notPosted: snapshot.notPosted.map((row) => ({
        idempotencyKey: row.idempotencyKey,
        status: row.status,
        attempts: row.attempts,
        scheduled: row.nextAttemptAt !== null,
        lastErrorCode: row.lastErrorCode,
        createdAt: row.createdAt.toISOString(),
      })),
      postedWithoutReference: snapshot.withoutReference.map((row) => row.idempotencyKey),
      oldestPendingAt: snapshot.oldest ? snapshot.oldest.toISOString() : null,
      dueNow: snapshot.notPosted.filter(
        (row) =>
          row.status === 'PENDING' &&
          row.nextAttemptAt !== null &&
          row.nextAttemptAt.getTime() <= now.getTime()
      ).length,
    };
  }

  /** The row, tenant-scoped, or the same not-found a foreign tenant receives (`AC-PERM-10`). */
  private async load(tenantId: string, intentId: string): Promise<FinancialPostingIntentRow> {
    const row = await this.prisma.$transaction((tx) =>
      this.repository.findById(tx, tenantId, intentId)
    );
    if (!row) {
      refusePostingIntent(
        FINANCIAL_POSTING_INTENT_ERROR.NOT_FOUND,
        'No posting intent exists for that id in this tenant.',
        { intentId }
      );
    }
    return row;
  }

  /**
   * The stored payload, read back as the request it was written as.
   *
   * The key check is the integrity guard: the payload IS the replayable request (`W9`), so a payload whose key
   * differs from its own row's key would replay a different fact than the row claims.
   */
  private readRequest(row: FinancialPostingIntentRow): FinancialPostingDispatchRequest {
    const payload = row.payload as unknown as FinancialPostingDispatchRequest;
    if (
      !payload ||
      typeof payload !== 'object' ||
      payload.idempotencyKey !== row.idempotencyKey ||
      !Array.isArray(payload.lines) ||
      !payload.bookRef
    ) {
      refusePostingIntent(
        FINANCIAL_POSTING_INTENT_ERROR.INVALID_INPUT,
        'The stored payload is not the replayable request this intent claims to hold.',
        { intentId: row.id }
      );
    }
    return payload;
  }

  /** A terminal (or in-flight) row as the port's own outcome vocabulary, so a replay answers in one shape. */
  private outcomeFromRow(row: FinancialPostingIntentRow): FinancialPostingDispatchOutcome {
    if (row.status === 'POSTED') {
      return {
        status: 'ACCEPTED',
        entryId: row.journalEntryId,
        documentNumber: row.entryNumber,
        errorCode: null,
        idempotencyKey: row.idempotencyKey,
        attempts: row.attempts,
      };
    }
    return {
      status: row.status === 'FAILED' ? 'REJECTED' : 'PENDING',
      entryId: null,
      documentNumber: null,
      errorCode: row.lastErrorCode,
      idempotencyKey: row.idempotencyKey,
      attempts: row.attempts,
    };
  }

  /** The port, or `POSTING_UNAVAILABLE`. Absent is a CONFIGURATION fact and never consumes an attempt. */
  private requirePort(): FinancialPostingDispatchPort {
    const port = this.dispatchPort;
    if (!port) {
      refusePostingIntent(
        FINANCIAL_POSTING_INTENT_ERROR.POSTING_UNAVAILABLE,
        'No posting dispatch port is bound, so this posting cannot be delivered; the intent stays pending.'
      );
    }
    return port;
  }

  /**
   * The request's shape, refused BEFORE a row is written — a malformed intent that reached the table would be
   * retried forever against a payload no ledger can accept.
   */
  private assertRequest(
    request: FinancialPostingDispatchRequest
  ): FinancialPostingDispatchRequest {
    const invalid = (why: string): never =>
      refusePostingIntent(FINANCIAL_POSTING_INTENT_ERROR.INVALID_INPUT, why, {});
    if (!request || typeof request !== 'object') invalid('A posting intent must carry a request.');
    if (!request.tenantId) invalid('A posting intent must name its tenant explicitly.');
    if (!request.bookRef || !request.bookRef.legalEntityId || !request.bookRef.framework) {
      invalid('A posting intent must name the book by legal entity and framework.');
    }
    if (!request.businessDate || Number.isNaN(Date.parse(request.businessDate))) {
      invalid('A posting intent must carry a parseable business date.');
    }
    for (const component of [
      request.sourceContext,
      request.sourceType,
      request.sourceDocumentId,
      request.sourceState,
      request.journalId,
    ]) {
      if (!component) invalid('Every provenance component and the journal register are required.');
    }
    if (!Array.isArray(request.lines) || request.lines.length === 0) {
      invalid('A posting intent must carry at least one line.');
    }
    for (const line of request.lines) {
      if (!line || !line.accountIdentityId) invalid('Every line must name an account identity.');
      if (
        typeof line.debit !== 'string' ||
        !DECIMAL_STRING.test(line.debit) ||
        typeof line.credit !== 'string' ||
        !DECIMAL_STRING.test(line.credit)
      ) {
        invalid('Debit and credit must be decimal STRINGS; a JavaScript number is refused (§D.6).');
      }
      if (isZeroAmount(line.debit) && isZeroAmount(line.credit)) {
        invalid('A line with no amount on either side is not a posting line.');
      }
    }
    return request;
  }
}