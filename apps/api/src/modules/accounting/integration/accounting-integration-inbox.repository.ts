/**
 * PHASE 8A — INTEGRATION INBOX DATA ACCESS (AC-INT-08).
 *
 * Same rules as every accounting repository: every statement carries
 * `tenantId`; the deduplication fact is the `(tenant_id, source_event_id)`
 * unique; claims are `FOR UPDATE SKIP LOCKED` inside a short transaction
 * with a lease token, so a crashed processor's rows recover without a
 * sweeper and two processors can never work one row.
 */
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingPrismaService } from '../database/accounting-prisma.service';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

const client = (h: AccountingTransactionHandle) => unwrapAccountingTransaction(h);

export interface InboxRow {
  readonly id: string;
  readonly tenantId: string;
  readonly sourceEventId: string;
  readonly eventType: string;
  readonly schemaVersion: string;
  readonly sourceMovementId: string;
  readonly sourceType: string;
  readonly sourceId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly occurredAt: Date;
  readonly payload: Prisma.JsonValue;
  readonly status: string;
  readonly failureCode: string | null;
  readonly attempts: number;
  readonly journalEntryId: string | null;
  readonly payloadDigest: string | null;
}

const INBOX_SELECT = {
  id: true,
  tenantId: true,
  sourceEventId: true,
  eventType: true,
  schemaVersion: true,
  sourceMovementId: true,
  sourceType: true,
  sourceId: true,
  itemId: true,
  warehouseId: true,
  occurredAt: true,
  payload: true,
  status: true,
  failureCode: true,
  attempts: true,
  journalEntryId: true,
  payloadDigest: true,
} as const;

@Injectable()
export class AccountingIntegrationInboxRepository {
  constructor(private readonly prisma: AccountingPrismaService) {}

  /**
   * Insert the event exactly once. A concurrent or replayed delivery hits
   * the unique key — the caller treats that as "already received", which is
   * the WHOLE point of an inbox.
   */
  create(
    h: AccountingTransactionHandle,
    row: {
      tenantId: string;
      sourceEventId: string;
      eventType: string;
      schemaVersion: string;
      sourceMovementId: string;
      sourceType: string;
      sourceId: string;
      itemId: string;
      warehouseId: string;
      occurredAt: Date;
      payload: Prisma.JsonValue;
      payloadDigest: string;
      correlationId: string | null;
    }
  ) {
    return client(h).accountingIntegrationInbox.create({
      data: {
        tenantId: row.tenantId,
        sourceEventId: row.sourceEventId,
        eventType: row.eventType,
        schemaVersion: row.schemaVersion,
        sourceMovementId: row.sourceMovementId,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        occurredAt: row.occurredAt,
        payload: row.payload as Prisma.InputJsonValue,
        payloadDigest: row.payloadDigest,
        correlationId: row.correlationId,
      },
      select: INBOX_SELECT,
    }) as Promise<InboxRow>;
  }

  findByEvent(h: AccountingTransactionHandle, tenantId: string, sourceEventId: string) {
    return client(h).accountingIntegrationInbox.findUnique({
      where: { tenantId_sourceEventId: { tenantId, sourceEventId } },
      select: INBOX_SELECT,
    }) as Promise<InboxRow | null>;
  }

  /**
   * Claim a batch of due rows — strict `occurredAt` order so the valuation
   * stream stays sequential inside a tenant. The claim writes status +
   * claim token in the same short transaction; the locks are never held
   * across the posting work that follows.
   */
  async claim(tenantId: string | null, limit: number, leaseMs: number) {
    return this.prisma.$transaction(async (tx) => {
      const token = randomUUID();
      const rows = tenantId
        ? await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM accounting_integration_inbox
            WHERE tenant_id = ${tenantId}
              AND (status IN ('RECEIVED', 'FAILED', 'UNVALUED', 'PARTIALLY_COMPLETED')
                   OR (status = 'PROCESSING' AND claimed_at < now() - (${leaseMs} || ' milliseconds')::interval))
              AND (next_retry_at IS NULL OR next_retry_at <= now())
            ORDER BY occurred_at, created_at
            LIMIT ${limit} FOR UPDATE SKIP LOCKED`
        : await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM accounting_integration_inbox
            WHERE (status IN ('RECEIVED', 'FAILED', 'UNVALUED', 'PARTIALLY_COMPLETED')
                   OR (status = 'PROCESSING' AND claimed_at < now() - (${leaseMs} || ' milliseconds')::interval))
              AND (next_retry_at IS NULL OR next_retry_at <= now())
            ORDER BY tenant_id, occurred_at, created_at
            LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      if (rows.length === 0) return [] as InboxRow[];
      await tx.accountingIntegrationInbox.updateMany({
        where: { id: { in: rows.map((r) => r.id) } },
        data: { status: 'PROCESSING', claimToken: token, claimedAt: new Date() },
      });
      return tx.accountingIntegrationInbox.findMany({
        where: { id: { in: rows.map((r) => r.id) } },
        select: INBOX_SELECT,
        orderBy: { occurredAt: 'asc' },
      }) as Promise<InboxRow[]>;
    });
  }

  markProcessed(h: AccountingTransactionHandle, row: InboxRow, bookId: string, journalEntryId: string | null) {
    return client(h).accountingIntegrationInbox.update({
      where: { id: row.id },
      data: {
        status: 'PROCESSED',
        bookId,
        journalEntryId,
        failureCode: null,
        processedAt: new Date(),
        lastError: null,
        claimToken: null,
      },
    });
  }

  markHeld(
    h: AccountingTransactionHandle,
    row: InboxRow,
    status: 'UNVALUED' | 'FAILED' | 'DEAD_LETTER' | 'PARTIALLY_COMPLETED',
    failureCode: string,
    error: string,
    retryAt: Date | null
  ) {
    return client(h).accountingIntegrationInbox.update({
      where: { id: row.id },
      data: {
        status,
        failureCode,
        attempts: { increment: 1 },
        lastError: error.slice(0, 500),
        nextRetryAt: retryAt,
        claimToken: null,
      },
    });
  }

  /** The books of this tenant carrying a PUBLISHED inventory valuation policy. */
  async listPolicyBooks(h: AccountingTransactionHandle, tenantId: string) {
    const rows = await client(h).$queryRaw<Array<{ bookId: string }>>`
      SELECT DISTINCT "bookId" FROM accounting_inventory_policy
      WHERE "tenantId" = ${tenantId} AND status = 'PUBLISHED'`;
    return rows.map((r) => r.bookId);
  }

  /* --------------------------------------------------- per-book deliveries */

  /**
   * The published policies of this tenant with their version identity — the
   * recipient set that gets FROZEN onto the event's first processing. A book
   * whose policy is published later never retro-joins a historical event.
   */
  async listPublishedPolicies(h: AccountingTransactionHandle, tenantId: string) {
    const rows = await client(h).accountingInventoryPolicy.findMany({
      where: { tenantId, status: 'PUBLISHED' },
      select: { id: true, bookId: true, versionNumber: true, method: true },
    });
    const books = await client(h).accountingBook.findMany({
      where: { tenantId, id: { in: rows.map((r) => r.bookId) } },
      select: { id: true, chartVersionId: true },
    });
    const chart = new Map(books.map((b) => [b.id, b.chartVersionId]));
    return rows.map((r) => ({
      bookId: r.bookId,
      policyId: r.id,
      policyVersion: r.versionNumber,
      method: r.method,
      chartVersionId: chart.get(r.bookId) ?? null,
    }));
  }

  /**
   * Freeze the recipient set: one delivery row per (event, book), idempotent
   * via the (inboxId, bookId) unique. Only called when the event has no
   * deliveries yet — reprocessing never rewrites the frozen recipients.
   */
  async freezeRecipients(
    h: AccountingTransactionHandle,
    row: InboxRow,
    recipients: Array<{
      bookId: string;
      policyId: string;
      policyVersion: number;
      method: string;
      chartVersionId: string | null;
    }>
  ) {
    return client(h).accountingIntegrationInboxBook.createMany({
      data: recipients.map((r) => ({
        tenantId: row.tenantId,
        inboxId: row.id,
        sourceEventId: row.sourceEventId,
        bookId: r.bookId,
        policyId: r.policyId,
        policyVersion: r.policyVersion,
        method: r.method,
        chartVersionId: r.chartVersionId,
      })),
      skipDuplicates: true,
    });
  }

  /** Every frozen delivery of one event, in deterministic book order. */
  listDeliveries(h: AccountingTransactionHandle, inboxId: string) {
    return client(h).accountingIntegrationInboxBook.findMany({
      where: { inboxId },
      orderBy: { bookId: 'asc' },
    });
  }

  /**
   * A delivery enters work: status + attempt + lease token, guarded by
   * state. A PROCESSING row is only reclaimable once its claim is older
   * than the lease — the crash-after-posting boundary — so a live worker's
   * delivery can never be stolen mid-flight.
   */
  async claimDelivery(
    h: AccountingTransactionHandle,
    deliveryId: string,
    token: string,
    leaseMs = 5 * 60_000
  ) {
    const staleBefore = new Date(Date.now() - leaseMs);
    const claimed = await client(h).accountingIntegrationInboxBook.updateMany({
      where: {
        id: deliveryId,
        OR: [
          { status: { in: ['PENDING', 'RETRY_WAIT', 'BLOCKED'] } },
          { status: 'PROCESSING', claimedAt: { lt: staleBefore } },
        ],
      },
      data: {
        status: 'PROCESSING',
        claimToken: token,
        claimedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    return claimed.count === 1;
  }

  markDeliveryProcessed(h: AccountingTransactionHandle, deliveryId: string, journalEntryId: string | null) {
    return client(h).accountingIntegrationInboxBook.update({
      where: { id: deliveryId },
      data: {
        status: 'PROCESSED',
        journalEntryId,
        failureCode: null,
        failureCategory: null,
        lastError: null,
        nextRetryAt: null,
        claimToken: null,
        processedAt: new Date(),
      },
    });
  }

  markDeliveryHeld(
    h: AccountingTransactionHandle,
    deliveryId: string,
    status: 'RETRY_WAIT' | 'BLOCKED' | 'DEAD_LETTER' | 'QUARANTINED',
    category: 'TRANSIENT' | 'CONFIGURATION' | 'VALIDATION',
    failureCode: string,
    error: string,
    retryAt: Date | null
  ) {
    return client(h).accountingIntegrationInboxBook.update({
      where: { id: deliveryId },
      data: {
        status,
        failureCategory: category,
        failureCode,
        lastError: error.slice(0, 500),
        nextRetryAt: retryAt,
        claimToken: null,
      },
    });
  }

  /**
   * Controlled replay at per-book granularity. Only deliveries that have NOT
   * posted are returned to PENDING — a PROCESSED book can never be replayed,
   * so a manual replay can never create a second financial effect. Every
   * replay stamps its operator and reason (the audit trail §7 requires).
   */
  requeueDeliveries(
    tenantId: string,
    inboxId: string,
    bookId: string | null,
    operator: { userId: string; reason: string }
  ) {
    return this.prisma.accountingIntegrationInboxBook.updateMany({
      where: {
        tenantId,
        inboxId,
        ...(bookId ? { bookId } : {}),
        status: { in: ['RETRY_WAIT', 'BLOCKED', 'DEAD_LETTER', 'QUARANTINED'] },
      },
      data: {
        status: 'PENDING',
        nextRetryAt: null,
        claimToken: null,
        replayCount: { increment: 1 },
        replayedBy: operator.userId,
        replayedAt: new Date(),
        replayReason: operator.reason.slice(0, 500),
      },
    });
  }

  quarantineDeliveries(
    tenantId: string,
    inboxId: string,
    bookId: string | null,
    operator: { userId: string; reason: string }
  ) {
    return this.prisma.accountingIntegrationInboxBook.updateMany({
      where: {
        tenantId,
        inboxId,
        ...(bookId ? { bookId } : {}),
        status: { in: ['PENDING', 'RETRY_WAIT', 'BLOCKED', 'DEAD_LETTER'] },
      },
      data: {
        status: 'QUARANTINED',
        claimToken: null,
        replayedBy: operator.userId,
        replayedAt: new Date(),
        replayReason: `quarantine: ${operator.reason.slice(0, 480)}`,
      },
    });
  }

  /** Queue health for the operations surface: status counts + oldest wait. */
  async deliveryHealth(tenantId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ status: string; count: number; oldest: Date | null }>
    >`
      SELECT status, COUNT(*)::int AS count, MIN(created_at) AS oldest
      FROM accounting_integration_inbox_book
      WHERE tenant_id = ${tenantId}
      GROUP BY status`;
    return rows;
  }

  /** Status/history reads for the integration surface — newest first. */
  list(tenantId: string, opts: { status?: string; limit?: number }) {
    return this.prisma.accountingIntegrationInbox.findMany({
      where: { tenantId, ...(opts.status ? { status: opts.status } : {}) },
      orderBy: { occurredAt: 'desc' },
      take: opts.limit ?? 100,
      select: INBOX_SELECT,
    }) as Promise<InboxRow[]>;
  }

  /** One inbox row with its tenant scope pinned — the detail surface. */
  findById(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingIntegrationInbox.findFirst({
      where: { tenantId, id },
      select: INBOX_SELECT,
    }) as Promise<InboxRow | null>;
  }

  /**
   * Controlled replay: reopen the inbox row to match its deliveries —
   * RECEIVED when no book has posted yet, PARTIALLY_COMPLETED when some did
   * (a PROCESSED book is never reset by a replay).
   */
  async requeue(h: AccountingTransactionHandle, tenantId: string, id: string) {
    const deliveries = await this.listDeliveries(h, id);
    const anyProcessed = deliveries.some((d) => d.status === 'PROCESSED');
    return client(h).accountingIntegrationInbox.updateMany({
      where: {
        tenantId,
        id,
        status: { in: ['FAILED', 'DEAD_LETTER', 'UNVALUED', 'PARTIALLY_COMPLETED'] },
      },
      data: {
        status: anyProcessed ? 'PARTIALLY_COMPLETED' : 'RECEIVED',
        lastError: null,
        nextRetryAt: null,
        claimToken: null,
      },
    });
  }
}
