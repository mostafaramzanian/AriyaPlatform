/**
 * PHASE 8A — THE ACCOUNTING-OWNED EVENT CONSUMER (AC-INT-08/09, DR-16).
 *
 * Inventory's committed `inventory.movement.*` outbox events are delivered
 * here at-least-once; this service turns each into AT-MOST-ONCE financial
 * effect through the existing valuation engine — never a second writer.
 *
 * THE GUARANTEES, AND WHERE EACH LIVES
 * ------------------------------------
 *   * Durable receipt before processing — `ingest` writes the inbox row
 *     first; an event that cannot be persisted is not "consumed" at all.
 *   * Delivery deduplication — `(tenantId, sourceEventId)` unique; a replay
 *     re-reads the existing row.
 *   * Exactly-once financial effect — `AccountingInventoryService` is
 *     idempotent on `movementId` (the durable movement unique), so a
 *     reprocessed event lands on the same journal, never a second one.
 *   * Ordering — claims run in strict `occurredAt` order per tenant and
 *     `postReceipt`/`postIssue` take the stock-key advisory lock inside the
 *     posting transaction; parallel workers cannot interleave a stream.
 *   * Fail closed — an envelope that fails validation is DEAD_LETTER at the
 *     producer, a missing policy is `FAILED/MISSING_POLICY` (retryable —
 *     a policy may be published later), a receipt without a cost basis is
 *     `UNVALUED` (held, visible, re-evaluated on each sweep — AC-INT-08),
 *     and a source reference Commerce cannot resolve is `FAILED/
 *     UNRESOLVED_SOURCE`, never an invented price.
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '../../../generated/accounting-client';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
  prismaErrorCodeOf,
} from '../posting/accounting-posting.errors';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import {
  AccountingIntegrationInboxRepository,
  type InboxRow,
} from './accounting-integration-inbox.repository';
import { AccountingInventoryService } from '../posting/accounting-inventory.service';
import type { AccountingActor } from '../posting/accounting-posting.types';
import { COMMERCE_PURCHASE_READ, type CommercePurchaseRead } from './accounting-commerce-read.port';

/** The feed the consumer claims from — Inventory's source-owned facade. */
export const INVENTORY_FINANCIAL_FEED = 'INVENTORY_FINANCIAL_FEED';
export interface InventoryFinancialFeed {
  claim(limit: number): Promise<
    Array<{
      id: string;
      tenantId: string;
      eventType: string;
      schemaVersion: string;
      idempotencyKey: string;
      correlationId: string | null;
      payload: unknown;
      attempts: number;
      createdAt: Date;
    }>
  >;
  delivered(tenantId: string, eventId: string): Promise<void>;
  failed(
    tenantId: string,
    event: { id: string; attempts: number },
    error: unknown
  ): Promise<void>;
  history(tenantId: string, opts: { status?: string; limit?: number }): Promise<unknown[]>;
}

/**
 * AC-INT-10 / OD-03 — the port is DECLARED in its own file and re-exported here, so every
 * importer of this service keeps one path while the neutral bridge can depend on the port
 * WITHOUT pulling this service — and the Accounting Prisma client it imports — into its own
 * module graph.
 */
export { COMMERCE_PURCHASE_READ };
export type { CommercePurchaseRead };

const SUPPORTED = new Set([
  'inventory.movement.receipt.v1',
  'inventory.movement.issue.v1',
  'inventory.movement.purchase-return.v1',
  'inventory.movement.sales-return.v1',
  'inventory.movement.adjustment.v1',
  'inventory.movement.count-finalized.v1',
  'inventory.movement.transfer-completed.v1',
  'inventory.movement.reversal.v1',
  'inventory.movement.write-off.v1',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RETRY_MS = 60_000;
const CONFIG_RETRY_MS = 15 * 60_000;
const MAX_ATTEMPTS = 8;
/**
 * CONFIGURATION — the event cannot post until the named configuration is
 * repaired (account mapping, journal, period, chart reference, policy, source
 * provenance, cost basis). Blocked deliveries re-evaluate on a slow sweep and
 * release on an authorized replay; they never burn the transient budget.
 */
const CONFIGURATION_CODES = new Set<string>([
  ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
  ACCOUNTING_POSTING_ERROR.INVENTORY_CONFIGURATION_REQUIRED,
  ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED,
  ACCOUNTING_POSTING_ERROR.FIXED_ASSET_CONFIGURATION_REQUIRED,
  ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
  ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
  ACCOUNTING_POSTING_ERROR.ACCOUNT_UNRESOLVED,
  ACCOUNTING_POSTING_ERROR.ACCOUNT_NOT_POSTABLE,
  ACCOUNTING_POSTING_ERROR.REFERENCE_CONTRACT_INVALID,
  ACCOUNTING_POSTING_ERROR.REFERENCE_BOOK_MISMATCH,
  ACCOUNTING_POSTING_ERROR.REFERENCE_VERSION_STALE,
  ACCOUNTING_POSTING_ERROR.BOOK_NOT_ACTIVE,
  ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
  'UNRESOLVED_SOURCE',
  'NO_COST_BASIS',
  'MISSING_POLICY',
]);
/** TRANSIENT — infrastructure failures that a bounded retry may outlive. */
const TRANSIENT_CODES = new Set<string>([
  'PRISMA_P1000', 'PRISMA_P1001', 'PRISMA_P1002', 'PRISMA_P1008',
  'PRISMA_P1017', 'PRISMA_P2024', 'PRISMA_P2034',
]);

class EnvelopeError extends Error {}

@Injectable()
export class AccountingIntegrationInboxService {
  private readonly logger = new Logger(AccountingIntegrationInboxService.name);

  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly inbox: AccountingIntegrationInboxRepository,
    private readonly inventory: AccountingInventoryService,
    @Optional() @Inject(INVENTORY_FINANCIAL_FEED) private readonly feed?: InventoryFinancialFeed,
    @Optional() @Inject(COMMERCE_PURCHASE_READ) private readonly commerce?: CommercePurchaseRead
  ) {}

  /* ---------------------------------------------------------------- ingest */

  /**
   * Persist one delivered event. Returns 'RECEIVED' | 'DUPLICATE'; throws
   * `EnvelopeError` for a malformed contract — the producer dead-letters
   * those, since a retry cannot fix a bad contract.
   */
  async ingest(event: {
    id: string;
    tenantId: string;
    eventType: string;
    schemaVersion: string;
    correlationId: string | null;
    payload: unknown;
  }): Promise<'RECEIVED' | 'DUPLICATE'> {
    const payload = event.payload as Record<string, unknown>;
    const fail = (field: string): never => {
      throw new EnvelopeError(`INVALID_ENVELOPE:${field}`);
    };
    if (!SUPPORTED.has(event.eventType)) fail('eventType');
    if (event.schemaVersion !== 'v1') fail('schemaVersion');
    if (!event.tenantId) fail('tenantId');
    for (const field of ['movementId', 'itemId', 'warehouseId', 'sourceType', 'sourceId']) {
      const value = payload?.[field];
      if (typeof value !== 'string' || value.length === 0) fail(field);
    }
    if (!UUID.test(String(payload.movementId))) fail('movementId');
    const occurredAt = new Date(String(payload.occurredAt ?? ''));
    if (Number.isNaN(occurredAt.getTime())) fail('occurredAt');
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');

    try {
      await this.unitOfWork.run((h) =>
        this.inbox.create(h, {
          tenantId: event.tenantId,
          sourceEventId: event.id,
          eventType: event.eventType,
          schemaVersion: event.schemaVersion,
          sourceMovementId: String(payload.movementId),
          sourceType: String(payload.sourceType),
          sourceId: String(payload.sourceId),
          itemId: String(payload.itemId),
          warehouseId: String(payload.warehouseId),
          occurredAt,
          payload: payload as Prisma.JsonValue,
          payloadDigest: digest,
          correlationId: event.correlationId,
        })
      );
      return 'RECEIVED';
    } catch (error) {
      if ((error as Prisma.PrismaClientKnownRequestError).code === 'P2002') return 'DUPLICATE';
      throw error;
    }
  }

  /* -------------------------------------------------------------- delivery */

  /**
   * One delivery cycle: claim pending `inventory.movement.*` outbox events
   * and hand each to the durable inbox. Delivery is acknowledged ONLY when
   * the inbox row exists — at-least-once in, never fire-and-forget.
   */
  async deliver(limit = 20): Promise<{ claimed: number; delivered: number }> {
    if (!this.feed) return { claimed: 0, delivered: 0 };
    const events = await this.feed.claim(limit);
    let delivered = 0;
    for (const event of events) {
      try {
        await this.ingest(event);
        await this.feed.delivered(event.tenantId, event.id);
        delivered++;
      } catch (error) {
        if (error instanceof EnvelopeError) {
          // A malformed contract can never succeed — dead-letter at the
          // producer instead of burning 8 retry cycles.
          await this.feed.failed(event.tenantId, { id: event.id, attempts: 99 }, error);
        } else {
          await this.feed.failed(event.tenantId, event, error);
        }
      }
    }
    return { claimed: events.length, delivered };
  }

  /* -------------------------------------------------------------- process */

  /**
   * One processing cycle over the durable inbox. Rows are claimed in
   * `occurredAt` order (the valuation stream's ordering) and each runs the
   * full posting path in its own transaction — a crash mid-row is
   * recoverable because a stale PROCESSING claim reclaims on lease expiry.
   */
  async process(limit = 20, tenantId: string | null = null): Promise<number> {
    const rows = await this.inbox.claim(tenantId, limit, 5 * 60_000);
    let processed = 0;
    for (const row of rows) {
      try {
        await this.processRow(row);
        processed++;
      } catch (error) {
        this.logger.warn(
          `inbox ${row.id} (${row.eventType}) failed attempt ${row.attempts + 1}: ${(error as Error).message}`
        );
        await this.unitOfWork.run((h) =>
          this.inbox.markHeld(
            h,
            row,
            row.attempts + 1 >= MAX_ATTEMPTS ? 'DEAD_LETTER' : 'FAILED',
            'PROCESSING_ERROR',
            (error as Error).message,
            new Date(Date.now() + RETRY_MS * Math.max(1, row.attempts + 1))
          )
        );
      }
    }
    return processed;
  }

  /**
   * PER-BOOK PROCESSING (Phase 8A reliability). The recipient set is FROZEN
   * onto `accounting_integration_inbox_book` at first processing — the policy
   * id/version, method and chart version in force — so a later-published book
   * never retro-joins a historical event, and one failed book can never hide
   * behind another's success or be reposted. The inbox status is only the
   * aggregate of its delivery rows: PROCESSED iff every frozen book posted.
   */
  private async processRow(row: InboxRow): Promise<void> {
    // Payload integrity: a mutated event is quarantined, never posted.
    const digest = createHash('sha256').update(JSON.stringify(row.payload)).digest('hex');
    if (row.payloadDigest && digest !== row.payloadDigest) {
      await this.unitOfWork.run(async (h) => {
        for (const d of await this.inbox.listDeliveries(h, row.id)) {
          if (!['PROCESSED', 'QUARANTINED'].includes(d.status)) {
            await this.inbox.markDeliveryHeld(
              h, d.id, 'QUARANTINED', 'VALIDATION', 'PAYLOAD_CORRUPT',
              'Event payload digest mismatch.', null
            );
          }
        }
        await this.inbox.markHeld(h, row, 'DEAD_LETTER', 'PAYLOAD_CORRUPT',
          'Event payload digest mismatch — quarantined, never posted.', null);
      });
      return;
    }

    // First processing freezes the recipient set.
    let deliveries = await this.unitOfWork.run((h) => this.inbox.listDeliveries(h, row.id));
    if (deliveries.length === 0) {
      const recipients = await this.unitOfWork.run((h) =>
        this.inbox.listPublishedPolicies(h, row.tenantId)
      );
      if (recipients.length === 0) {
        await this.unitOfWork.run((h) =>
          this.inbox.markHeld(
            h, row,
            row.attempts + 1 >= MAX_ATTEMPTS ? 'DEAD_LETTER' : 'FAILED',
            'MISSING_POLICY',
            'No book of this tenant has a published inventory valuation policy.',
            new Date(Date.now() + RETRY_MS * Math.max(1, row.attempts + 1))
          )
        );
        return;
      }
      await this.unitOfWork.run((h) => this.inbox.freezeRecipients(h, row, recipients));
      deliveries = await this.unitOfWork.run((h) => this.inbox.listDeliveries(h, row.id));
    }

    const payload = row.payload as Record<string, unknown>;
    const quantity = String(payload.quantity ?? '0').replace('-', '');
    const businessDate = String(payload.businessDate ?? '').slice(0, 10);
    let firstEntryId: string | null = null;
    const now = Date.now();

    for (const delivery of deliveries) {
      if (delivery.status === 'PROCESSED') {
        firstEntryId = firstEntryId ?? delivery.journalEntryId;
        continue;
      }
      if (['DEAD_LETTER', 'QUARANTINED'].includes(delivery.status)) continue;
      if (delivery.nextRetryAt && delivery.nextRetryAt.getTime() > now) continue;

      const claimed = await this.unitOfWork.run((h) =>
        this.inbox.claimDelivery(h, delivery.id, randomUUID())
      );
      if (!claimed) continue;

      try {
        const entryId = await this.postForBook(row, delivery.bookId, quantity, businessDate, payload);
        // LAB-ONLY fault injection: a REAL process kill at the exact
        // post-commit / pre-acknowledgement boundary. Inert unless the
        // environment variable is set; never enabled in any deployed env.
        if (process.env.E2E_INBOX_CRASH_POINT === 'after-book-post') {
          // eslint-disable-next-line no-process-exit
          process.exit(1);
        }
        await this.unitOfWork.run((h) =>
          this.inbox.markDeliveryProcessed(h, delivery.id, entryId)
        );
        firstEntryId = firstEntryId ?? entryId;
      } catch (error) {
        const verdict = this.classify(error, delivery.attempts + 1);
        await this.unitOfWork.run((h) =>
          this.inbox.markDeliveryHeld(
            h, delivery.id, verdict.status, verdict.category, verdict.code,
            (error as Error).message ?? String(error), verdict.retryAt
          )
        );
      }
    }

    // The inbox row is only the aggregate of its frozen deliveries.
    const final = await this.unitOfWork.run((h) => this.inbox.listDeliveries(h, row.id));
    const statuses = final.map((d) => d.status);
    if (statuses.every((s) => s === 'PROCESSED')) {
      await this.unitOfWork.run((h) =>
        this.inbox.markProcessed(h, row, final[0].bookId, firstEntryId)
      );
      return;
    }
    const open = final.filter((d) => !['PROCESSED'].includes(d.status));
    const nextRetry = open
      .map((d) => d.nextRetryAt?.getTime() ?? Date.now())
      .reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
    const anyProcessed = statuses.includes('PROCESSED');
    const allTerminal = statuses.every((s) => ['DEAD_LETTER', 'QUARANTINED'].includes(s));
    const allUnvalued =
      statuses.every((s) => s === 'BLOCKED') &&
      final.every((d) => d.failureCode === 'NO_COST_BASIS');
    const aggregate = allTerminal
      ? 'DEAD_LETTER'
      : anyProcessed
        ? 'PARTIALLY_COMPLETED'
        : allUnvalued
          ? 'UNVALUED'
          : 'FAILED';
    const firstOpen = open[0];
    await this.unitOfWork.run((h) =>
      this.inbox.markHeld(
        h, row, aggregate as 'FAILED' | 'DEAD_LETTER' | 'UNVALUED',
        allTerminal
          ? (firstOpen?.failureCode ?? 'TERMINAL')
          : (firstOpen?.failureCode ?? 'PARTIAL_FAILURE'),
        allTerminal
          ? (firstOpen?.lastError ?? 'Every book delivery reached a terminal non-posted state.')
          : `${open.length} of ${final.length} book deliveries incomplete: ${firstOpen?.lastError ?? ''}`,
        Number.isFinite(nextRetry) ? new Date(nextRetry) : null
      )
    );
  }

  /**
   * The failure classifier — the retry engine's one vocabulary:
   *   TRANSIENT      → RETRY_WAIT with bounded exponential backoff + jitter.
   *   CONFIGURATION  → BLOCKED, re-evaluated on a slow sweep and releasable by
   *                    an authorized replay after the configuration is fixed.
   *   VALIDATION     → DEAD_LETTER, terminal — a permanent business refusal is
   *                    never retried silently; only an operator replay may
   *                    resurrect it, and the posting idempotency key still
   *                    guarantees a single financial effect.
   */
  private classify(
    error: unknown,
    attempt: number
  ): {
    status: 'RETRY_WAIT' | 'BLOCKED' | 'DEAD_LETTER';
    category: 'TRANSIENT' | 'CONFIGURATION' | 'VALIDATION';
    code: string;
    retryAt: Date | null;
  } {
    const jitter = Math.floor(Math.random() * 5_000);
    const transient = () => ({
      status: (attempt >= MAX_ATTEMPTS ? 'DEAD_LETTER' : 'RETRY_WAIT') as 'RETRY_WAIT' | 'DEAD_LETTER',
      category: 'TRANSIENT' as const,
      code: 'TRANSIENT_FAILURE',
      retryAt: attempt >= MAX_ATTEMPTS ? null : new Date(Date.now() + RETRY_MS * 2 ** (attempt - 1) + jitter),
    });
    const message = (error as Error)?.message ?? String(error);
    const code = isAccountingPostingError(error)
      ? error.code
      : prismaErrorCodeOf(error)
        ? `PRISMA_${prismaErrorCodeOf(error)}`
        : message.startsWith('UNRESOLVED_SOURCE')
          ? 'UNRESOLVED_SOURCE'
          : message.startsWith('UNVALUED')
            ? 'NO_COST_BASIS'
            : null;
    if (code === null) return transient();
    if (CONFIGURATION_CODES.has(code)) {
      return {
        status: 'BLOCKED',
        category: 'CONFIGURATION',
        code,
        retryAt: new Date(Date.now() + CONFIG_RETRY_MS + jitter),
      };
    }
    if (TRANSIENT_CODES.has(code)) return transient();
    // Every remaining typed refusal is a permanent business verdict.
    return {
      status: attempt >= MAX_ATTEMPTS ? 'DEAD_LETTER' : 'DEAD_LETTER',
      category: 'VALIDATION',
      code,
      retryAt: null,
    };
  }

  /** One book's posting dispatch — the same mapping the consumer always used. */
  private async postForBook(
    row: InboxRow,
    bookId: string,
    quantity: string,
    businessDate: string,
    payload: Record<string, unknown>
  ): Promise<string | null> {
    const actor: AccountingActor = {
      tenantId: row.tenantId,
      userId: 'inventory-integration-consumer',
      authorizedBookIds: [bookId],
    };
    if (row.eventType === 'inventory.movement.receipt.v1') {
      const fact =
        row.sourceType === 'commerce.receipt' && this.commerce
          ? await this.commerce.receiptLineFact(row.tenantId, row.sourceId)
          : null;
      if (row.sourceType === 'commerce.receipt' && !fact) {
        throw new Error('UNRESOLVED_SOURCE: commerce receipt line is not resolvable.');
      }
      if (!fact?.unitPrice) {
        throw new Error('UNVALUED: the receipt has no cost basis yet.');
      }
      const result = await this.inventory.postReceipt(actor, bookId, {
        movementId: row.sourceMovementId,
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        quantity,
        unitCost: fact.unitPrice,
        businessDate,
        sourceType: 'INVENTORY',
        sourceId: row.sourceMovementId,
        receiptLineId: row.sourceType === 'commerce.receipt' ? row.sourceId : null,
        purchaseLineId: fact.purchaseLineId,
        purchaseDocumentId: fact.purchaseDocumentId,
      });
      return result.entryId;
    }
    if (
      row.eventType === 'inventory.movement.issue.v1' ||
      row.eventType === 'inventory.movement.write-off.v1' ||
      (row.eventType === 'inventory.movement.adjustment.v1' && String(payload.quantity).startsWith('-')) ||
      (row.eventType === 'inventory.movement.count-finalized.v1' && String(payload.quantity).startsWith('-'))
    ) {
      const result = await this.inventory.postIssue(actor, bookId, {
        movementId: row.sourceMovementId,
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        quantity,
        businessDate,
        sourceType: 'INVENTORY',
        sourceId: row.sourceMovementId,
        expense: row.eventType === 'inventory.movement.issue.v1' ? 'COGS' : 'WRITE_OFF',
      });
      return result.entryId;
    }
    if (
      (row.eventType === 'inventory.movement.adjustment.v1' || row.eventType === 'inventory.movement.count-finalized.v1') &&
      !String(payload.quantity).startsWith('-')
    ) {
      const result = await this.inventory.postCountGain(actor, bookId, {
        movementId: row.sourceMovementId,
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        quantity,
        businessDate,
        sourceType: 'INVENTORY',
        sourceId: row.sourceMovementId,
      });
      return result.entryId;
    }
    if (row.eventType === 'inventory.movement.purchase-return.v1') {
      const result = await this.inventory.postPurchaseReturn(actor, bookId, {
        movementId: row.sourceMovementId,
        itemId: row.itemId,
        warehouseId: row.warehouseId,
        quantity,
        businessDate,
        receiptMovementId: String(payload.receiptMovementId ?? ''),
        receiptLineId: payload.receiptLineId ? String(payload.receiptLineId) : null,
        purchaseLineId: payload.purchaseLineId ? String(payload.purchaseLineId) : null,
        purchaseDocumentId: payload.purchaseDocumentId ? String(payload.purchaseDocumentId) : null,
        purchaseReturnId: payload.purchaseReturnId ? String(payload.purchaseReturnId) : null,
        apInvoiceId: payload.apInvoiceId ? String(payload.apInvoiceId) : null,
        apInvoiceLineId: payload.apInvoiceLineId ? String(payload.apInvoiceLineId) : null,
        supplierRef: payload.supplierRef ? String(payload.supplierRef) : null,
      });
      return result.entryId;
    }
    throw postingError(
      ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
      `${row.eventType} has no valuation mapping in this phase.`,
      {}
    );
  }

  /* ---------------------------------------------------------------- reads */

  list(tenantId: string, opts: { status?: string; limit?: number }) {
    return this.inbox.list(tenantId, opts);
  }

  /**
   * Event detail for the operations surface — the inbox row plus every frozen
   * per-book delivery (the authoritative per-book completion state).
   */
  async detail(tenantId: string, id: string) {
    const row = await this.unitOfWork.run((h) =>
      this.inbox.listDeliveries(h, id).then(async (deliveries) => {
        const inbox = await this.inbox.findById(h, tenantId, id);
        return { inbox, deliveries };
      })
    );
    return row.inbox ? row : null;
  }

  /** Queue health — per-status delivery counts and the oldest open wait. */
  health(tenantId: string) {
    return this.inbox.deliveryHealth(tenantId);
  }

  /**
   * Controlled replay — per-book when `bookId` names one delivery, else every
   * non-posted delivery of the event. PROCESSED books are NEVER reset: a
   * replay can therefore never create a second financial effect, and the
   * posting idempotency key is the same logical identity anyway. Every replay
   * stamps its operator and reason on the delivery rows (audit §7).
   */
  async requeue(
    tenantId: string,
    id: string,
    operator: { userId: string; reason: string },
    bookId: string | null = null
  ): Promise<boolean> {
    const deliveries = await this.inbox.requeueDeliveries(tenantId, id, bookId, operator);
    if (deliveries.count === 0) return false;
    await this.unitOfWork.run((h) => this.inbox.requeue(h, tenantId, id));
    return true;
  }

  /**
   * Quarantine — take deliveries out of every retry path until an operator
   * releases them by replay. Posting the same logical event stays impossible
   * to duplicate either way.
   */
  async quarantine(
    tenantId: string,
    id: string,
    operator: { userId: string; reason: string },
    bookId: string | null = null
  ): Promise<boolean> {
    const deliveries = await this.inbox.quarantineDeliveries(tenantId, id, bookId, operator);
    if (deliveries.count === 0) return false;
    return true;
  }
}
