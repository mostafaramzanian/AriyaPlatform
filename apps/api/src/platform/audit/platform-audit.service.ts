import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { redactPayload } from '../../common/audit-redactor.util';
import {
  auditEventDigest,
  historicalAuditActorId,
  toAuditEnvelope,
  validateAuditEvent,
  validateAuditReadQuery,
  type AuditDigestSubject,
  type AuditEvent,
  type AuditEventInput,
  type AuditPort,
  type AuditReadItem,
  type AuditReadQuery,
  type AuditReadResult,
  type AuditRecordResult,
} from './audit.contract';

/**
 * The PostgreSQL constraint name Prisma reports for the actor foreign key.
 *
 * MEASURED, not guessed: the nine historical outbox rows produce `P2003` with
 * `meta.field_name: 'AuditLog_userId_fkey (index)'` (`logs/api-out-2.log`, PHASE 7.9/7.10), and
 * `apps/api/test/hr.e2e-spec.ts:1747-1752` records the same `'<name> (index)'` shape for a
 * differently named constraint. The suffix is Prisma's, so BOTH spellings are accepted below.
 */
const ACTOR_FK_CONSTRAINT = 'AuditLog_userId_fkey';

/**
 * Is this failure the ACTOR foreign key refusing the write? (PHASE 7.11 §4.2b / PHASE 7.12)
 *
 * A BARE `P2003` IS NOT ENOUGH. `AuditLog` has more than one referenceable column in every
 * plausible schema change, and a caller that parked "some foreign key" would park the wrong
 * class of failure — so the discriminator is `meta.field_name`, which Prisma fills from the
 * PostgreSQL constraint name: the exact detail this method was already being handed and
 * discarding (PHASE-7.11 §2.5).
 *
 * The NAME is compared, never a substring, so a future `AuditLog_tenantId_fkey` cannot match and
 * neither can an `XAuditLog_userId_fkey`. The error MESSAGE is never consulted: this codebase's
 * rule is "by CODE, never by message", because a message is a driver's prose while a code and a
 * constraint name are contract.
 */
function actorUnresolved(err: unknown): boolean {
  const failure = err as { code?: string; meta?: { field_name?: unknown } } | null;

  if (failure?.code !== 'P2003') return false;

  const field = failure.meta?.field_name;

  if (typeof field !== 'string') return false;

  return field === ACTOR_FK_CONSTRAINT || field === `${ACTOR_FK_CONSTRAINT} (index)`;
}

/**
 * Phase ARCH-3B (§3/§6/§14): the CORE binding of the audit port.
 *
 * THIS CLASS IS THE ONLY WRITER OF A NEW-STYLE AUDIT ROW. `AUDIT_PORT` is bound to it in
 * `PlatformAuditModule`, so a module that injects the port receives exactly this
 * implementation and cannot reach the legacy `AuditService`, its optional `auditId`, or
 * Core's Prisma client.
 *
 * PHASE P-AUDIT-READ adds the other half: `read` is the ONLY read path over the trail a bounded
 * context may use. It is tenant-scoped, index-backed, deterministically ordered, bounded by page
 * size, and it SELECTS a least-privilege projection so a sensitive column never leaves the
 * database even if the mapping changed. The phase contract is
 * docs/PHASE-P-AUDIT-READ-CONTRACT.md.
 *
 * PHASE 7.13 - THE ACTOR'S IDENTITY OUTLIVES THE ACTOR
 * ----------------------------------------------------
 * `AuditLog."userId"` is a relation with `ON DELETE SET NULL`, so deleting a user used to erase
 * the actor from every row that named them, and - because the digest reads that column - it also
 * made those rows unverifiable. Every new row therefore ALSO carries `actorIdSnapshot`, the
 * producer's own `actorId`, written by the SAME insert (no lookup, no extra round trip) and never
 * updated. When the actor constraint refuses a write, this class attempts exactly ONE fallback
 * insert that drops the relational link and keeps the snapshot, so the trail records WHO acted
 * even after the user is gone, while the foreign key keeps its integrity guarantees. The full
 * reasoning lives on `historicalAuditActorId` in the contract.
 *
 * WHY IT DUPLICATES *SOME* OF `AuditService` RATHER THAN DELEGATING TO IT
 * ---------------------------------------------------------------------
 * The three things it re-uses are imported, not copied: the redactor, the table, the
 * PrismaService. What it does NOT re-use is `AuditService`'s control flow, because that control
 * flow cannot express this contract: `AuditService` GENERATES an `auditId` when none is given
 * (the platform contract requires the producer's own), treats a unique violation as
 * "return the existing row" and then DISCARDS the fact (the platform contract must distinguish
 * a replay from a conflict), and PUBLISHES the row it just wrote (a `platform.audit@v1` row is
 * the terminal record — republishing it would have the consumer ingest its own output and
 * double the trail). Delegating would have meant adding three flags to a class six other
 * producers depend on, which is a larger change than this class.
 *
 * THE COMPARISON THAT MAKES INGEST IDEMPOTENT (§14)
 * ------------------------------------------------
 * Before writing, the row for `auditId` is read. If it exists:
 *   * SAME digest  → `duplicate`. Nothing is written; the trail already holds the event, which
 *     is a SUCCESS for an at-least-once delivery.
 *   * OTHER digest → `conflict`. Nothing is written and the mismatch is logged as an error. An
 *     audit row is never UPDATED: history is append-only, so a second arrival of one identity
 *     with different content is an alarm, not an upsert.
 * The digest is computed over the fields `AuditLog` can prove (see `AuditDigestSubject`) on
 * BOTH sides — the arriving event and the stored row — so no new column is needed and no
 * comparison depends on key order or on the database-generated `id`/`createdAt`.
 *
 * IT NEVER THROWS. A completed business mutation must not become a 500 because its audit row
 * could not be written; a rejection is RETURNED so the caller can log it.
 */
@Injectable()
export class PlatformAuditService implements AuditPort {
  private readonly logger = new Logger(PlatformAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes (or recognises) one logical event.
   *
   * The arriving input is re-validated through the SAME `validateAuditEvent` the queue consumer
   * uses, after stamping the capability descriptor — so an in-process caller that omits the
   * tenant is rejected by the identical code path, with the identical code, as a remote one.
   */
  async record(input: AuditEventInput): Promise<AuditRecordResult> {
    const validation = validateAuditEvent(toAuditEnvelope(input));

    if (!validation.ok) {
      this.logger.error(
        { code: validation.code, auditId: input?.auditId, stage: 'record.rejected' },
        'Rejected an audit event that does not satisfy platform.audit@v1'
      );
      return {
        status: 'rejected',
        auditId: typeof input?.auditId === 'string' ? input.auditId : '',
        auditLogId: null,
        code: validation.code,
      };
    }

    const event = validation.event;
    const subject = redactedSubject(event);
    const digest = auditEventDigest(subject);

    // PHASE 7.13: the row's data is built ONCE, BEFORE either insert, so the primary insert and
    // the single fallback insert cannot disagree about what the event says - they differ in
    // exactly one key, and that key is the relational link.
    const data = {
      auditId: event.auditId,
      tenantId: event.tenantId,
      requestId: subject.requestId ?? '',
      correlationId: subject.correlationId ?? undefined,
      userId: subject.actorId ?? undefined,
      // THE HISTORICAL IDENTITY, WRITTEN BY THIS SAME INSERT. It is the producer's own `actorId`
      // - not the result of a lookup - so the equality with `userId` above is true BY
      // CONSTRUCTION whenever the relation is written at all, and the snapshot is what survives
      // the day that user is deleted. No preflight `SELECT`, no second round trip: this is the
      // structural performance gate of PHASE 7.13.
      actorIdSnapshot: subject.actorId ?? undefined,
      ipAddress: subject.ip ?? undefined,
      userAgent: subject.userAgent ?? undefined,
      sessionId: subject.sessionId ?? undefined,
      action: subject.action,
      resourceType: subject.resource,
      resourceId: subject.resourceId,
      oldValue: subject.oldValue ?? undefined,
      newValue: subject.newValue ?? undefined,
      changedFields: subject.changedFields ?? [],
      success: subject.success ?? true,
      reason: subject.reason ?? undefined,
      durationMs: subject.durationMs ?? undefined,
    };

    try {
      const existing = await this.prisma.auditLog.findUnique({
        where: { auditId: event.auditId },
      });

      if (existing) {
        return this.classify(existing, subject, digest);
      }

      const row = await this.prisma.auditLog.create({ data });

      return { status: 'recorded', auditId: event.auditId, auditLogId: row.id };
    } catch (err) {
      // PHASE 7.13: THE ONE PERMITTED FALLBACK. `actorUnresolved` matched the ACTOR constraint by
      // name, i.e. PostgreSQL just told us that the user this event names no longer exists. The
      // event itself is fine and its actor is KNOWN - `data.actorIdSnapshot` is the producer's own
      // `actorId`, never a lookup result - so exactly ONE insert is attempted, with the relational
      // link dropped and the snapshot intact.
      //
      // WHY THIS IS NOT REWRITING HISTORY. Nothing about the event changes: the identity that
      // identifies it (`auditId`) and the identity of its actor (`actorIdSnapshot`) are preserved
      // verbatim, so the stored row digests EXACTLY as the arriving event does and a redelivery
      // stays a `duplicate` instead of becoming a false `conflict` alarm. What is dropped is only
      // the foreign key's claim that the actor is still a live `User` - a claim the database has
      // just refuted.
      //
      // WHY ONLY THIS ERROR, AND ONLY ONCE. The matcher accepts the actor constraint's NAME and
      // nothing else, so a refusal by another constraint and every general persistence failure
      // keep the path they had (retryable, `AUDIT_WRITE_FAILED`); and the fallback does not
      // recurse, so a second refusal is REPORTED by `failed` rather than retried in a loop.
      if (actorUnresolved(err)) {
        try {
          const row = await this.prisma.auditLog.create({
            data: { ...data, userId: undefined },
          });

          this.logger.warn(
            {
              // The raw failure is kept for the same reason PHASE 7.12 kept it: this is the only
              // place the PostgreSQL constraint name survives, and an operator asking "why is this
              // row unlinked?" needs it.
              err,
              auditId: event.auditId,
              auditLogId: row.id,
              actorId: subject.actorId,
              stage: 'record.actor.unlinked',
            },
            'Audit actor is no longer resolvable - recorded with the actor snapshot and no relational link'
          );

          return { status: 'recorded', auditId: event.auditId, auditLogId: row.id };
        } catch (fallbackErr) {
          return this.failed(fallbackErr, event, subject, digest);
        }
      }

      return this.failed(err, event, subject, digest);
    }
  }

  /**
   * The ONE rejection path - shared by the primary insert and by the single fallback insert
   * (PHASE 7.13), so that the two cannot report the same database answer differently.
   *
   * A `P2002` unique violation means a CONCURRENT writer inserted the same `auditId` between the
   * read and the write. That is not an error: re-read and classify exactly as the non-racing path
   * does. The fallback insert must ask the same question, because it is an insert like any other
   * and can lose the same race.
   *
   * Everything else is REPORTED, never raised - a completed business mutation must not become a
   * 500 because its audit row could not be written - with the ONE deterministic code this class
   * can name (PHASE 7.12): the actor constraint means "this row needs a data fix", everything else
   * stays `AUDIT_WRITE_FAILED`, i.e. "this could be an outage: retry me".
   */
  private async failed(
    err: unknown,
    event: AuditEvent,
    subject: AuditDigestSubject,
    digest: string
  ): Promise<AuditRecordResult> {
    if ((err as { code?: string })?.code === 'P2002') {
      const raced = await this.prisma.auditLog
        .findUnique({ where: { auditId: event.auditId } })
        .catch(() => null);

      if (raced) return this.classify(raced, subject, digest);
    }

    this.logger.error(
      { err, auditId: event.auditId, tenantId: event.tenantId },
      'Failed to persist a platform audit event'
    );

    return {
      status: 'rejected',
      auditId: event.auditId,
      auditLogId: null,
      code: actorUnresolved(err) ? 'AUDIT_ACTOR_UNRESOLVED' : 'AUDIT_WRITE_FAILED',
    };
  }

  /**
   * PHASE P-AUDIT-READ: one bounded, tenant-scoped page of ONE resource's audit events.
   *
   * WHAT IT DOES, IN ORDER (and why each step is where it is)
   * --------------------------------------------------------
   *  1. VALIDATES through `validateAuditReadQuery` BEFORE any database work. A query that is not
   *     the closed shape is `rejected` and NOTHING is read — a missing tenant fails closed rather
   *     than becoming a wider query.
   *  2. QUERIES with a WHERE that always carries the tenant FIRST. `resourceType`/`resourceId`
   *     are required by the contract, so the predicate leads with `@@index([resourceType,
   *     resourceId])` and the tenant narrows rows WITHIN one resource instead of scanning the
   *     trail. `tenantId = <string>` also makes the legacy tenant-less rows unreachable, which is
   *     the correct outcome: they are historical, not any tenant's.
   *  3. SELECTS only the safe projection, so `ipAddress`, `userAgent`, `sessionId`, `oldValue`,
   *     `newValue`, `changes`, `requestId`, `correlationId` (and `tenantId` itself) are never
   *     loaded. "Redacted on write" is not trusted to make a payload safe for a reader.
   *  4. ORDERS by `(createdAt ASC, id ASC)` — the only chronology the trail persists, made TOTAL
   *     by the `id` tie-break, so two events sharing a millisecond cannot make a page duplicate
   *     or lose a row. Ascending also keeps earlier pages stable while new events append.
   *  5. READS the page and its COUNT in ONE array-form transaction, so `total` describes the same
   *     instant as `items` — the shape the module lists (`{ items, page, pageSize, total }`)
   *     already established. The COUNT is bounded by the same resource-scoped predicate.
   *
   * IT NEVER THROWS, like `record`: an outage is REPORTED as `AUDIT_READ_FAILED` so the port
   * keeps one error idiom and the consumer decides what a failed read means for its own surface.
   */
  async read(input: AuditReadQuery): Promise<AuditReadResult> {
    const validation = validateAuditReadQuery(input);

    if (!validation.ok) {
      this.logger.error(
        { code: validation.code, stage: 'read.rejected' },
        'Rejected a read that does not satisfy the platform audit read contract'
      );

      return { status: 'rejected', code: validation.code };
    }

    const query = validation.query;
    const createdAt = readRange(query.from, query.to);

    // The tenant is the FIRST predicate and is never optional: it comes from the caller's trusted
    // context, and there is no branch in which this WHERE is tenant-less.
    const where = {
      tenantId: query.tenantId,
      resourceType: query.resource,
      resourceId: query.resourceId,
      ...(query.action === undefined ? {} : { action: query.action }),
      ...(createdAt === undefined ? {} : { createdAt }),
    };

    try {
      const [rows, total] = await this.prisma.$transaction([
        this.prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
          select: SAFE_AUDIT_SELECT,
        }),
        this.prisma.auditLog.count({ where }),
      ]);

      return {
        status: 'ok',
        page: {
          items: rows.map(toReadItem),
          page: query.page,
          pageSize: query.pageSize,
          total,
        },
      };
    } catch (err) {
      this.logger.error(
        {
          err,
          tenantId: query.tenantId,
          resource: query.resource,
          resourceId: query.resourceId,
          stage: 'read.failed',
        },
        'Failed to read the platform audit trail'
      );

      return { status: 'rejected', code: 'AUDIT_READ_FAILED' };
    }
  }

  /**
   * Decides what an ALREADY PRESENT row means for this arrival (§14).
   *
   * Split out because three paths reach it — the found-before-write path, the raced path, and
   * (via the same comparison) the spec — and a second copy of the digest comparison is how one
   * of them eventually compares something slightly different.
   */
  private classify(
    existing: StoredAuditRow,
    subject: AuditDigestSubject,
    digest: string
  ): AuditRecordResult {
    const storedDigest = auditEventDigest(storedSubject(existing, subject.auditId));

    if (storedDigest === digest) {
      this.logger.warn(
        { auditId: subject.auditId, auditLogId: existing.id, stage: 'record.duplicate' },
        'Audit event already recorded; this arrival is a replay'
      );

      return { status: 'duplicate', auditId: subject.auditId, auditLogId: existing.id };
    }

    // The alarms an operator must see: one identity, two different events.
    this.logger.error(
      {
        auditId: subject.auditId,
        auditLogId: existing.id,
        incomingTenant: subject.tenantId,
        storedTenant: existing.tenantId,
        incomingAction: `${subject.resource}.${subject.action}`,
        storedAction: `${existing.resourceType}.${existing.action}`,
        stage: 'record.conflict',
      },
      'auditId already exists with a different payload; refusing to overwrite an audit row'
    );

    return { status: 'conflict', auditId: subject.auditId, auditLogId: existing.id };
  }
}

/**
 * The columns this class reads back. Declared structurally rather than imported from the
 * generated client so the comparison cannot silently start depending on a column that is not
 * part of `AuditDigestSubject`.
 */
interface StoredAuditRow {
  id: string;
  tenantId: string | null;
  requestId: string;
  correlationId: string | null;
  userId: string | null;
  /**
   * PHASE 7.13: the actor's IMMUTABLE identity. It is `null` on every row written before this
   * phase, which is exactly why the digest still has to be able to fall back to `userId`.
   */
  actorIdSnapshot: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  sessionId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  success: boolean;
  reason: string | null;
  durationMs: number | null;
  changedFields: string[];
  oldValue: unknown;
  newValue: unknown;
}

/**
 * The redacted, normalised view of an arriving event.
 *
 * TWO JOBS, AND BOTH MATTER FOR IDEMPOTENCY:
 *   1. REDACTION — the same `redactPayload` the legacy service uses, so a password or an email
 *      mask is applied once per trail rather than once per producer;
 *   2. NORMALISATION — every optional field gets the value that will actually be STORED, so the
 *      digest of the event equals the digest of the row it produces. Comparing "the event as
 *      sent" with "the row as stored" would otherwise report a conflict for every event that
 *      simply omitted an optional field.
 */
function redactedSubject(event: AuditEventInput): AuditDigestSubject {
  let oldValue: unknown = null;
  let newValue: unknown = null;

  if (event.oldValue !== undefined && event.oldValue !== null) {
    oldValue = redactPayload(event.oldValue, { emailMask: true, phoneMask: true }).redacted;
  }

  if (event.newValue !== undefined && event.newValue !== null) {
    newValue = redactPayload(event.newValue, { emailMask: true, phoneMask: true }).redacted;
  }

  return {
    auditId: event.auditId,
    tenantId: event.tenantId,
    // `AuditLog."requestId"` is NOT NULL for historical reasons (it used to carry the unique
    // constraint). An event with no request context stores the empty string, which no legacy
    // producer ever writes — the legacy service always passes a non-empty id — so "absent" is
    // distinguishable from "this request" without inventing a placeholder that looks real.
    requestId: event.requestId ?? '',
    correlationId: event.correlationId ?? null,
    actorId: event.actorId ?? null,
    action: event.action,
    resource: event.resource,
    resourceId: event.resourceId,
    success: event.success ?? true,
    reason: event.reason ?? null,
    sessionId: event.sessionId ?? null,
    ip: event.ip ?? null,
    userAgent: event.userAgent ?? null,
    durationMs: event.durationMs ?? null,
    changedFields: event.changedFields ?? [],
    oldValue,
    newValue,
  };
}

/**
 * The stored row as a digest subject.
 *
 * `resourceType`/`userId`/`ipAddress` are the table's names for `resource`/`actorId`/`ip`; the
 * mapping is here, in one place, so the two renderings of one event cannot drift apart.
 *
 * PHASE 7.13: `actorId` is rendered by `historicalAuditActorId`, NOT from `userId` directly. The
 * two agree for every row whose relational link is intact - the snapshot is written from the same
 * `subject.actorId` - and they differ exactly where the old rendering was WRONG: a row whose actor
 * was deleted. Reading `userId` there compared `null` against the arriving actor and turned a
 * replay into a conflict; reading the snapshot compares the actor with the actor.
 *
 * `auditId` is taken from the CALLER rather than from the row: the arriving event is the
 * authority on the identity being compared — the row is looked up BY that identity — and
 * hard-coding it here once made every replay compare `'<id>'` against `''`.
 */
function storedSubject(row: StoredAuditRow, auditId: string): AuditDigestSubject {
  return {
    auditId,
    tenantId: row.tenantId,
    requestId: row.requestId,
    correlationId: row.correlationId,
    actorId: historicalAuditActorId(row),
    action: row.action,
    resource: row.resourceType,
    resourceId: row.resourceId,
    success: row.success,
    reason: row.reason,
    sessionId: row.sessionId,
    ip: row.ipAddress,
    userAgent: row.userAgent,
    durationMs: row.durationMs,
    changedFields: row.changedFields ?? [],
    oldValue: row.oldValue ?? null,
    newValue: row.newValue ?? null,
  };
}

/**
 * The columns a read is allowed to LOAD — the projection's whitelist at the DATABASE level.
 *
 * Declared structurally like `StoredAuditRow`, and deliberately not derived from "every column
 * minus the sensitive ones": a future column added to `AuditLog` is NOT readable through this
 * port until the read contract names it, so the default for new columns is "not exposed" rather
 * than "exposed until someone remembers to exclude it" (§13/§15).
 */
const SAFE_AUDIT_SELECT = {
  id: true,
  resourceType: true,
  resourceId: true,
  action: true,
  userId: true,
  // PHASE 7.13: the actor's historical identity. Read because it is the SAME class of datum the
  // projection already exposes (`actorId`) - a row's actor is not a secret from a tenant-scoped
  // reader - and because a row whose user was deleted would otherwise report `actorId: null`,
  // which is a lie about the trail rather than a redaction of it.
  actorIdSnapshot: true,
  success: true,
  reason: true,
  changedFields: true,
  createdAt: true,
} as const;

/** The shape `SAFE_AUDIT_SELECT` produces. Structural, like `StoredAuditRow` above. */
interface SafeAuditRow {
  id: string;
  resourceType: string;
  resourceId: string;
  action: string;
  userId: string | null;
  /** PHASE 7.13: read so the projection can answer with the actor the row can still prove. */
  actorIdSnapshot: string | null;
  success: boolean;
  reason: string | null;
  changedFields: string[];
  createdAt: Date;
}

/**
 * The `createdAt` predicate for one window: `from` is INCLUSIVE and `to` is EXCLUSIVE.
 *
 * The same `gte`/`lt` convention the observability reader applies, kept identical so two
 * platform readers cannot disagree about what "up to this instant" means.
 */
function readRange(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (from === undefined && to === undefined) return undefined;

  return {
    ...(from === undefined ? {} : { gte: new Date(from) }),
    ...(to === undefined ? {} : { lt: new Date(to) }),
  };
}

/**
 * The row → view mapping, in ONE place: the table's names become the port's vocabulary here
 * (`resourceType` → `resource`, `userId` → `actorId`, `Date` → ISO-8601 string), so no caller
 * ever sees a database shape (§13).
 */
function toReadItem(row: SafeAuditRow): AuditReadItem {
  return {
    id: row.id,
    resource: row.resourceType,
    resourceId: row.resourceId,
    action: row.action,
    actorId: historicalAuditActorId(row),
    success: row.success,
    reason: row.reason,
    changedFields: row.changedFields ?? [],
    createdAt: row.createdAt.toISOString(),
  };
}
