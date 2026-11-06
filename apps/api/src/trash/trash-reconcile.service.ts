import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  Inject,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TRASH_HANDLERS, type TrashHandler } from './trash-handler.contract';

/** In-process cadence — same pattern as TrashPurgeJob and the reminder dispatcher. */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const BATCH_SIZE = 100;
/** Attribute a reconciled card when the source row predates actor persistence. */
const SYSTEM_DELETER = 'trash-reconcile';

interface TrashRegistryIterable {
  entries(): Iterable<[string, TrashHandler]>;
}

/**
 * Cross-database backstop. The source soft-delete commits in the OWNING
 * database while the TrashItem card commits in core_db — a crash between them
 * leaves a trashed entity with no restore card. This sweep asks every
 * registered handler for its soft-deleted rows and upserts the missing cards.
 *
 * Safety properties:
 *  - IDEMPOTENT: registration is an upsert on the unique (entityType, entityId)
 *    pair — repeated sweeps can never create duplicate cards.
 *  - TENANT-SAFE: the card's tenantId comes from the source row itself.
 *  - NEVER RE-TRASHES: handlers only return rows whose deletedAt is still set;
 *    a restored record is invisible to the scan.
 *  - BOUNDED: BATCH_SIZE per entity type per tick; the remainder waits for the
 *    next interval — the sweep cannot stampede the database.
 */
@Injectable()
export class TrashReconcileService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrashReconcileService.name);
  private handle: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(TRASH_HANDLERS)
    private readonly registry?: TrashRegistryIterable
  ) {}

  onModuleInit() {
    // First tick shortly after boot — an orphan left by a pre-restart crash is
    // healed within seconds, not on the next half-hour.
    const first = setTimeout(() => void this.sweep(), 15_000);
    first.unref?.();
    this.handle = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.handle.unref?.();
  }

  onModuleDestroy() {
    if (this.handle) clearInterval(this.handle);
  }

  async sweep(): Promise<{ scanned: number; registered: number; failed: number }> {
    let scanned = 0;
    let registered = 0;
    let failed = 0;
    if (!this.registry?.entries) return { scanned, registered, failed };

    for (const [entityType, handler] of this.registry.entries()) {
      if (!handler.listTrashed) continue;
      let orphans;
      try {
        orphans = await handler.listTrashed(BATCH_SIZE);
      } catch (err) {
        failed++;
        this.logger.warn(
          { entityType, err: (err as Error).message },
          'Reconcile scan failed for entity type'
        );
        continue;
      }
      if (orphans.length === 0) continue;
      scanned += orphans.length;

      const existing = await this.prisma.trashItem.findMany({
        where: { entityType, entityId: { in: orphans.map((o) => o.entityId) } },
        select: { entityId: true },
      });
      const have = new Set(existing.map((r) => r.entityId));

      for (const orphan of orphans) {
        if (have.has(orphan.entityId)) continue;
        try {
          await this.prisma.trashItem.upsert({
            where: {
              entityType_entityId: { entityType, entityId: orphan.entityId },
            },
            create: {
              entityType,
              entityId: orphan.entityId,
              tenantId: orphan.tenantId,
              title: orphan.title.slice(0, 200),
              reason: 'reconciled-after-registration-failure',
              deletedById: orphan.deletedById ?? SYSTEM_DELETER,
            },
            update: {},
          });
          registered++;
          this.logger.warn(
            { entityType, entityId: orphan.entityId },
            'Orphaned trashed entity re-registered by reconcile sweep'
          );
        } catch (err) {
          failed++;
          this.logger.error(
            { entityType, entityId: orphan.entityId, err: (err as Error).message },
            'Reconcile registration failed — will retry next sweep'
          );
        }
      }
    }
    return { scanned, registered, failed };
  }
}
