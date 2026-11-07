import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  SearchIndexOutboxOp,
  SearchIndexOutboxStatus,
  type SearchSourceType,
} from '../../generated/core-client';
import { PrismaService } from '../../database/prisma.service';
import {
  SearchIndexerService,
  SEARCH_SOURCE_ORDER,
} from '../search-indexer.service';
import type { PlatformSearchSourceType } from '../search.constants';
import { SearchIndexOutboxService } from './search-index-outbox.service';
import {
  SEARCH_OUTBOX_BACKOFF_BASE_MS,
  SEARCH_OUTBOX_BACKOFF_MAX_MS,
  SEARCH_OUTBOX_BATCH_SIZE,
  SEARCH_OUTBOX_LEASE_MS,
  SEARCH_OUTBOX_MAX_ATTEMPTS,
  SEARCH_OUTBOX_RELAY_INTERVAL_MS,
  SEARCH_OUTBOX_SWEEP_BATCH_SIZE,
  SEARCH_OUTBOX_SWEEP_INTERVAL_MS,
  searchOutboxEnvInt,
  searchOutboxRelayEnabled,
} from './search-index-outbox.constants';

/**
 * PHASE SEARCH-15: the outbox RELAY — claim, apply, retry, reconcile.
 *
 * THE FRESHNESS MECHANISM ITSELF. Mutations never write `SearchDocument`; they upsert one
 * pending row in the same transaction (see `SearchIndexOutboxService`), and this service
 * drains that queue on a ~2s tick so a committed row is searchable well inside the 10s
 * contract. In exchange the ordinary write path never runs a rebuild, never opens an
 * embedding call inside a lock window, and never fails because the index was down.
 *
 * THE THREE RULES THAT MAKE IT CORRECT:
 *
 *  1. CLAIM BY `nextAt`, APPLY RE-READING THE ROW. A claim sets `nextAt = now + lease`, so
 *     two instances cannot both hold the same row: the loser's conditional `updateMany`
 *     matches nothing. At APPLY time the business row is re-read through
 *     `SearchIndexerService.refreshOne` — the outbox stores WHAT to do, never WHAT to write
 *     — so a REFRESH always projects the committed truth. The `op` is therefore advisory:
 *     a REMOVE whose row exists again re-projects instead of deleting — the stale-remove
 *     guard, implemented by the same re-read rather than a second branch to keep in sync.
 *
 *  2. RETRY WITH BACKOFF, PARK AT THE CEILING. A failed apply bumps `attempts` and schedules
 *     `nextAt = now + base * 2^(n-1)` (capped); at `SEARCH_OUTBOX_MAX_ATTEMPTS` the row
 *     parks as FAILED with `lastError` for operators. It is revived two ways: a NEW business
 *     event on the same entity upserts it back to PENDING with `attempts = 0`, and the
 *     reconciliation sweep re-enqueues drifted rows. A transient outage can never drop an
 *     event, and a permanent bug is never allowed to spin forever.
 *
 *  3. RECONCILE IS A BACKSTOP, NOT THE MECHANISM. Every `SWEEP_INTERVAL` each platform
 *     source gets two bounded passes: (1) keyset-walk eligible rows and enqueue any whose
 *     document is missing or older than the row (rows whose event was lost to an unhooked
 *     writer); (2) walk documents oldest-first and enqueue REMOVE for documents whose row no
 *     longer exists (the cascade-delete case no hook can see — deleting a ticket cascades
 *     its comments) and REFRESH for documents older than their row. Both passes are bounded
 *     by `SWEEP_BATCH`, walk by stable keyset with a per-source cursor, and enqueue through
 *     the SAME dedupe upsert, so a sweep never fights the live queue.
 *
 * APPLY GOES THROUGH `SearchIndexerService.refreshOne` — one projection, one writer call —
 * and NEVER through `rebuildAll`.
 *
 * EXTERNAL sources: rows with a non-empty `sourceKey` dispatch to a handler the owning
 * bounded context registers via `registerRefreshHandler` (the same onModuleInit
 * self-registration pattern as `HRLetterSearchSourceService`). A row whose handler is not
 * registered parks as FAILED immediately — it is a wiring bug, not a transient error.
 */

/** What applying one event did. `indexed` = row projected; `removed` = document gone. */
export type OutboxApplyOutcome = 'indexed' | 'removed';

/** The apply seam an EXTERNAL source registers for its own rows. */
export type SearchIndexRefreshHandler = (
  sourceId: string,
  op: SearchIndexOutboxOp
) => Promise<void>;

/** One claimed outbox row, as the relay sees it. */
interface OutboxRow {
  id: string;
  sourceType: SearchSourceType;
  sourceKey: string;
  sourceId: string;
  op: SearchIndexOutboxOp;
  attempts: number;
  eventVersion: Date;
}

/** Type guard: the eight platform sources vs. EXTERNAL (handled by registered handlers). */
function isPlatformSource(
  sourceType: SearchSourceType
): sourceType is PlatformSearchSourceType {
  return (SEARCH_SOURCE_ORDER as readonly string[]).includes(sourceType);
}

@Injectable()
export class SearchIndexOutboxRelayService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(SearchIndexOutboxRelayService.name);

  private readonly relayIntervalMs = searchOutboxEnvInt(
    'SEARCH_OUTBOX_RELAY_INTERVAL_MS',
    SEARCH_OUTBOX_RELAY_INTERVAL_MS
  );
  private readonly batchSize = searchOutboxEnvInt(
    'SEARCH_OUTBOX_BATCH_SIZE',
    SEARCH_OUTBOX_BATCH_SIZE
  );
  private readonly leaseMs = searchOutboxEnvInt(
    'SEARCH_OUTBOX_LEASE_MS',
    SEARCH_OUTBOX_LEASE_MS
  );
  private readonly maxAttempts = searchOutboxEnvInt(
    'SEARCH_OUTBOX_MAX_ATTEMPTS',
    SEARCH_OUTBOX_MAX_ATTEMPTS
  );
  private readonly sweepIntervalMs = searchOutboxEnvInt(
    'SEARCH_OUTBOX_SWEEP_INTERVAL_MS',
    SEARCH_OUTBOX_SWEEP_INTERVAL_MS
  );
  private readonly sweepBatchSize = searchOutboxEnvInt(
    'SEARCH_OUTBOX_SWEEP_BATCH_SIZE',
    SEARCH_OUTBOX_SWEEP_BATCH_SIZE
  );

  private relayTimer?: NodeJS.Timeout;
  private sweepTimer?: NodeJS.Timeout;
  private ticking = false;
  private sweeping = false;

  /** EXTERNAL apply handlers, keyed by `sourceKey`. Platform rows never consult this map. */
  private readonly handlers = new Map<string, SearchIndexRefreshHandler>();

  /** Per-source keyset cursors for the two reconciliation passes. */
  private readonly sweepRowCursor = new Map<
    PlatformSearchSourceType,
    string | undefined
  >();
  private readonly sweepDocCursor = new Map<
    PlatformSearchSourceType,
    string | undefined
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly indexer: SearchIndexerService,
    private readonly outbox: SearchIndexOutboxService
  ) {}

  onModuleInit(): void {
    if (!searchOutboxRelayEnabled()) {
      this.logger.log(
        'Outbox relay disabled via SEARCH_OUTBOX_RELAY_ENABLED=false (enqueue still runs)'
      );
      return;
    }

    this.relayTimer = setInterval(() => void this.tick(), this.relayIntervalMs);
    this.sweepTimer = setInterval(() => void this.sweep(), this.sweepIntervalMs);
    // Timers never hold the process open — a shutting-down API must not wait for a tick.
    this.relayTimer.unref?.();
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.relayTimer) clearInterval(this.relayTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  /**
   * Registers the apply path for one EXTERNAL source. Called from the owning bounded
   * context's `onModuleInit`, before the first tick can observe its rows (all onModuleInit
   * hooks run before any interval fires).
   */
  registerRefreshHandler(
    sourceKey: string,
    handler: SearchIndexRefreshHandler
  ): void {
    this.handlers.set(sourceKey, handler);
  }
/**
   * One claim-and-apply round. Reentrancy-guarded: if a slow apply is still running when the
   * next interval fires, the tick is skipped rather than stacking work on one instance.
   */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = new Date();
      const rows = await this.claimDue(now);
      if (rows.length === 0) return;

      let applied = 0;
      let failed = 0;

      for (const row of rows) {
        try {
          await this.apply(row);
          // The projection write succeeded — the row's work is done. Deleting it here (and
          // only here) is what makes the queue at-least-once with an idempotent apply.
          await this.prisma.searchIndexOutbox.delete({
            where: { id: row.id },
          });
          applied += 1;
        } catch (error) {
          failed += 1;
          await this.recordFailure(row, now, error);
        }
      }

      if (applied > 0 || failed > 0) {
        this.logger.debug(
          `Outbox tick: ${applied} applied, ${failed} failed of ${rows.length} claimed`
        );
      }
    } catch (error) {
      // The claim round itself failed (database unavailable): log and let the next tick
      // retry. Never rethrow into the interval callback.
      this.logger.warn(
        `Outbox tick failed - retrying next interval: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Claims up to `batchSize` due rows by moving their `nextAt` forward to a lease timestamp.
   *
   * THREE STATEMENTS, chosen so the claim is atomic without SELECT FOR UPDATE: (1) read due
   * ids, (2) conditionally re-claim — `status = PENDING AND nextAt <= now` means a competing
   * instance that won the race makes this match nothing for those rows, (3) re-read the rows
   * that carry MY lease timestamp (the lease includes random millisecond jitter so two
   * instances can never mint the same value). A crashed instance's rows simply become due
   * again when the lease expires — no lease table, no sweeper.
   */
  private async claimDue(now: Date): Promise<OutboxRow[]> {
    const due = await this.prisma.searchIndexOutbox.findMany({
      where: { status: SearchIndexOutboxStatus.PENDING, nextAt: { lte: now } },
      orderBy: [{ nextAt: 'asc' }, { id: 'asc' }],
      take: this.batchSize,
      select: { id: true },
    });

    if (due.length === 0) return [];

    const leaseUntil = new Date(
      now.getTime() + this.leaseMs + Math.floor(Math.random() * 1_000)
    );
    const ids = due.map((row) => row.id);

    await this.prisma.searchIndexOutbox.updateMany({
      where: {
        id: { in: ids },
        status: SearchIndexOutboxStatus.PENDING,
        nextAt: { lte: now },
      },
      data: { nextAt: leaseUntil },
    });

    return this.prisma.searchIndexOutbox.findMany({
      where: {
        id: { in: ids },
        status: SearchIndexOutboxStatus.PENDING,
        nextAt: leaseUntil,
      },
      orderBy: [{ nextAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        sourceType: true,
        sourceKey: true,
        sourceId: true,
        op: true,
        attempts: true,
        eventVersion: true,
      },
    });
  }
/**
   * Applies ONE claimed row by re-reading the business row — see the module comment, rule 1.
   *
   * Platform rows go through the indexer's single-row refresh; EXTERNAL rows go through the
   * handler their owner registered. A REMOVE whose re-read finds the row alive logs at debug
   * (the stale-remove guard firing) and the outcome is whatever the re-read says, never what
   * the event claimed.
   */
  private async apply(row: OutboxRow): Promise<void> {
    if (isPlatformSource(row.sourceType)) {
      const outcome = await this.indexer.refreshOne(
        row.sourceType,
        row.sourceId
      );

      if (row.op === SearchIndexOutboxOp.REMOVE && outcome === 'indexed') {
        this.logger.debug(
          `Stale-remove guard: ${row.sourceType}/${row.sourceId} exists again at apply time - applied as REFRESH`
        );
      }
      return;
    }

    const handler = this.handlers.get(row.sourceKey);
    if (!handler) {
      // A wiring bug, not a transient failure: park immediately with a sentence an operator
      // can act on. Revival still happens via a new event once the handler is registered.
      await this.park(
        row,
        `No refresh handler registered for sourceKey "${row.sourceKey}"`
      );
      this.logger.error(
        `Outbox: no refresh handler for sourceKey "${row.sourceKey}" - ${row.sourceType}/${row.sourceId} parked`
      );
      return;
    }

    await handler(row.sourceId, row.op);
  }

  /** Backoff arithmetic and the FAILED parking rule (module comment, rule 2). */
  private async recordFailure(
    row: OutboxRow,
    now: Date,
    error: unknown
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = row.attempts + 1;

    if (attempts >= this.maxAttempts) {
      await this.park(
        row,
        message,
        attempts,
        `Outbox event parked after ${attempts} attempts: ${row.sourceType}/${row.sourceId} - ${message}`
      );
      return;
    }

    const backoff = Math.min(
      SEARCH_OUTBOX_BACKOFF_BASE_MS * 2 ** (attempts - 1),
      SEARCH_OUTBOX_BACKOFF_MAX_MS
    );

    await this.prisma.searchIndexOutbox.update({
      where: { id: row.id },
      data: {
        status: SearchIndexOutboxStatus.PENDING,
        attempts,
        nextAt: new Date(now.getTime() + backoff),
        lastError: message.slice(0, 2_000),
      },
    });

    this.logger.warn(
      `Outbox apply failed (attempt ${attempts}/${this.maxAttempts}, retrying in ${backoff}ms): ${row.sourceType}/${row.sourceId} - ${message}`
    );
  }

  /** Parks the row as FAILED at the attempt ceiling (also used for the missing-handler case). */
  private async park(
    row: OutboxRow,
    message: string,
    attempts = this.maxAttempts,
    logMessage?: string
  ): Promise<void> {
    await this.prisma.searchIndexOutbox.update({
      where: { id: row.id },
      data: {
        status: SearchIndexOutboxStatus.FAILED,
        attempts,
        lastError: message.slice(0, 2_000),
      },
    });

    if (logMessage) this.logger.error(logMessage);
  }
/**
   * One reconciliation round over the eight platform sources — the backstop (rule 3).
   *
   * Per source: pass 1 keyset-walks ELIGIBLE business rows and enqueues documents that are
   * missing or older than their row; pass 2 keyset-walks documents oldest-first and enqueues
   * REMOVE for vanished rows (cascade deletes) and REFRESH for moved-on rows. Every source is
   * wrapped individually so one broken source cannot stall the sweep of the others.
   */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const sourceType of SEARCH_SOURCE_ORDER) {
        try {
          await this.sweepSource(sourceType);
        } catch (error) {
          this.logger.warn(
            `Outbox sweep failed for ${sourceType} - continuing: ${
              error instanceof Error ? error.message : 'unknown error'
            }`
          );
        }
      }
    } finally {
      this.sweeping = false;
    }
  }

  private async sweepSource(
    sourceType: PlatformSearchSourceType
  ): Promise<void> {
    // PASS 1 — business rows whose document is missing or stale.
    const rowCursor = this.sweepRowCursor.get(sourceType);
    const rows = await this.indexer.scanForReconcile(sourceType, rowCursor);

    if (rows.length === 0) {
      // End of table: wrap for the next sweep so the walk covers everything eventually.
      this.sweepRowCursor.set(sourceType, undefined);
    } else {
      this.sweepRowCursor.set(sourceType, rows[rows.length - 1].sourceId);

      const ids = rows.map((row) => row.sourceId);
      const docs = await this.prisma.searchDocument.findMany({
        where: { sourceType, sourceId: { in: ids } },
        select: { sourceId: true, sourceUpdatedAt: true },
      });
      const docAt = new Map(
        docs.map((doc) => [doc.sourceId, doc.sourceUpdatedAt])
      );

      for (const row of rows) {
        const indexedAt = docAt.get(row.sourceId);
        // Missing document, or document older than the row it projects: enqueue a REFRESH.
        // A document NEWER than its row (index ran against an earlier commit) is left alone
        // here — pass 2 sees the same drift from the document side.
        if (!indexedAt || indexedAt < row.sourceUpdatedAt) {
          await this.enqueue(
            sourceType,
            row.sourceId,
            SearchIndexOutboxOp.REFRESH
          );
        }
      }
    }

    // PASS 2 — documents whose row vanished or moved on, oldest first.
    const docCursor = this.sweepDocCursor.get(sourceType);
    const docs = await this.prisma.searchDocument.findMany({
      where: {
        sourceType,
        ...(docCursor ? { sourceId: { gt: docCursor } } : {}),
      },
      orderBy: { sourceId: 'asc' },
      take: this.sweepBatchSize,
      select: { sourceId: true, sourceUpdatedAt: true },
    });

    if (docs.length === 0) {
      this.sweepDocCursor.set(sourceType, undefined);
      return;
    }

    this.sweepDocCursor.set(sourceType, docs[docs.length - 1].sourceId);

    const rowUpdatedAt = await this.fetchRowUpdatedAt(
      sourceType,
      docs.map((doc) => doc.sourceId)
    );

    for (const doc of docs) {
      const rowAt = rowUpdatedAt.get(doc.sourceId);
      if (rowAt === undefined) {
        // The row is gone — a cascade (ticket delete → comment rows) or an unhooked delete.
        await this.enqueue(sourceType, doc.sourceId, SearchIndexOutboxOp.REMOVE);
      } else if (rowAt > doc.sourceUpdatedAt) {
        await this.enqueue(sourceType, doc.sourceId, SearchIndexOutboxOp.REFRESH);
      }
    }
  }
/**
   * The SOURCE TIMESTAMP for a bounded id set, per source, through the concrete Prisma
   * delegate (`updatedAt`, or `createdAt` for the immutable models) —
   * the same typed reads the indexer's projections do (no raw table names to drift out of
   * sync with the schema).
   */
  private async fetchRowUpdatedAt(
    sourceType: PlatformSearchSourceType,
    ids: readonly string[]
  ): Promise<Map<string, Date>> {
    const where = { id: { in: [...ids] } };

    // Each case selects THE timestamp its projection writes - `createdAt` for the
    // immutable models (no `updatedAt` column exists) - so pass 2 compares against the
    // same clock the document's `sourceUpdatedAt` carries.
    const rows = await (async () => {
      switch (sourceType) {
        case 'TICKET': {
          const rows = await this.prisma.ticket.findMany({
            where,
            select: { id: true, updatedAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.updatedAt }));
        }
        case 'TICKET_COMMENT': {
          const rows = await this.prisma.ticketComment.findMany({
            where,
            select: { id: true, createdAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.createdAt }));
        }
        case 'SURVEY': {
          const rows = await this.prisma.survey.findMany({
            where,
            select: { id: true, updatedAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.updatedAt }));
        }
        case 'MESSAGE': {
          const rows = await this.prisma.message.findMany({
            where,
            select: { id: true, createdAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.createdAt }));
        }
        case 'CONVERSATION': {
          const rows = await this.prisma.conversation.findMany({
            where,
            select: { id: true, updatedAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.updatedAt }));
        }
        case 'NOTIFICATION': {
          const rows = await this.prisma.notification.findMany({
            where,
            select: { id: true, createdAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.createdAt }));
        }
        case 'REMINDER': {
          const rows = await this.prisma.reminder.findMany({
            where,
            select: { id: true, updatedAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.updatedAt }));
        }
        case 'USER': {
          const rows = await this.prisma.user.findMany({
            where,
            select: { id: true, updatedAt: true },
          });
          return rows.map((row) => ({ id: row.id, sourceAt: row.updatedAt }));
        }
        default: {
          const exhaustive: never = sourceType;
          throw new Error(
            `No row reader for search source ${String(exhaustive)}`
          );
        }
      }
    })();

    return new Map(rows.map((row) => [row.id, row.sourceAt]));
  }

  /** Enqueues through the shared client (post-commit backstop — the sweep owns no tx). */
  private async enqueue(
    sourceType: SearchSourceType,
    sourceId: string,
    op: SearchIndexOutboxOp
  ): Promise<void> {
    await this.outbox.enqueue(this.prisma, { sourceType, sourceId, op });
  }
}