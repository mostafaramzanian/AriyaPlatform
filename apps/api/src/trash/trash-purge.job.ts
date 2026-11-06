import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { TRASH_ENTITY_TYPES } from './trash.service';

const RETENTION_DAYS = Number(process.env.TRASH_RETENTION_DAYS ?? 30);
const BATCH_SIZE = 50;
/** Same in-process cadence as the reminder dispatcher — no second scheduler. */
const SWEEP_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Phase 4 — retention sweep. DISABLED BY DEFAULT and stays disabled until the
 * Stage-A retention policy is separately approved for production: when
 * TRASH_AUTO_PURGE_ENABLED !== 'true' the tick returns immediately and removes
 * nothing. Even enabled, it only touches allowlisted entity types, only after
 * the full retention window, and claims each row with a conditional UPDATE —
 * a second worker or a restored-then-retrashed record can never double-purge.
 */
@Injectable()
export class TrashPurgeJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TrashPurgeJob.name);
  private handle: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.handle = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.handle.unref?.();
  }

  onModuleDestroy() {
    if (this.handle) clearInterval(this.handle);
  }

  async sweep() {
    if (process.env.TRASH_AUTO_PURGE_ENABLED !== 'true') return;
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
    const due = await this.prisma.trashItem.findMany({
      where: { purgedAt: null, deletedAt: { lte: cutoff } },
      orderBy: { deletedAt: 'asc' },
      take: BATCH_SIZE,
      select: { id: true, entityType: true },
    });
    for (const row of due) {
      if (!(TRASH_ENTITY_TYPES as readonly string[]).includes(row.entityType)) {
        this.logger.warn(
          { id: row.id, entityType: row.entityType },
          'Skip purge — type not allowlisted'
        );
        continue;
      }
      // Conditional claim: only the worker that flips purgedAt proceeds.
      const claimed = await this.prisma.trashItem.updateMany({
        where: { id: row.id, purgedAt: null },
        data: { purgedAt: new Date() },
      });
      if (claimed.count !== 1) continue;
      // NOTE (Stage C, approved-only): call the owning module's purge handler to
      // physically delete the entity here. Until Stage C is approved the sweep
      // deliberately performs NO physical delete — the row is marked, the
      // entity row stays, and a restored record can never reach this point.
      this.logger.log(
        { id: row.id, entityType: row.entityType },
        'Trash row past retention — marked, entity preserved'
      );
    }
  }
}
