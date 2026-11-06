import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { RbacModule } from '../auth/rbac/rbac.module';
import { TrashService } from './trash.service';
import { TrashController } from './trash.controller';
import { TrashPurgeJob } from './trash-purge.job';
import { TrashReconcileService } from './trash-reconcile.service';
import {
  TRASH_HANDLERS,
  type TrashHandler,
  type TrashHandlerRegistryPort,
} from './trash-handler.contract';

/** Concrete registry behind TRASH_HANDLERS — the single map every owning
 *  module writes into and the trash service reads from. */
class TrashHandlerRegistry implements TrashHandlerRegistryPort {
  private readonly handlers = new Map<string, TrashHandler>();
  register(entityType: string, handler: TrashHandler): void {
    this.handlers.set(entityType, handler);
  }
  resolve(entityType: string): TrashHandler | undefined {
    return this.handlers.get(entityType);
  }
  entries(): Iterable<[string, TrashHandler]> {
    return this.handlers.entries();
  }
}

@Module({
  imports: [PrismaModule, RbacModule],
  controllers: [TrashController],
  providers: [
    TrashService,
    TrashPurgeJob,
    TrashReconcileService,
    { provide: TRASH_HANDLERS, useClass: TrashHandlerRegistry },
  ],
  exports: [TrashService, TRASH_HANDLERS],
})
export class TrashModule {}
