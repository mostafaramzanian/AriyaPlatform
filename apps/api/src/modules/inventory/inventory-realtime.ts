import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CONNECTION_REGISTRY, type ConnectionRegistryPort } from '../../messaging/connection-registry';
import {
  PERMISSION_AUDIENCE,
  type PermissionAudienceContract,
} from '../../platform/user-directory/permission-audience.contract';
import { Permissions } from '../../auth/rbac/constants/permissions';
import type { InventoryActor } from './inventory-actor';

export type InventoryChangeEntity = 'stock' | 'item' | 'warehouse' | 'count' | 'transfer';

/**
 * Phase RT-4.6 — SHARED-DATA invalidation for the inventory registers.
 *
 * WHY A PERMISSION AUDIENCE AND NOT A ROW OWNER. Stock moves, items and
 * warehouses have no per-row assignee: the SAME register is what every
 * `inventory.read` holder in the tenant is looking at. The audience is
 * therefore exactly the set the read edge already admits — the permission
 * graph is reversed by `PERMISSION_AUDIENCE`, never guessed.
 *
 * THE FRAME IS A HINT, NOT DATA. `{entity, id}` is all it carries; every
 * consumer re-reads through its authorized endpoint. A fanout failure can
 * never fail or roll back the committed write that triggered it, and the
 * actor who just wrote is never told to refetch what their own response
 * already returned.
 */
@Injectable()
export class InventoryChangeFanout {
  private readonly logger = new Logger(InventoryChangeFanout.name);

  constructor(
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    @Optional() @Inject(PERMISSION_AUDIENCE) private readonly audience?: PermissionAudienceContract
  ) {}

  async emit(actor: InventoryActor, entity: InventoryChangeEntity, id: string): Promise<void> {
    try {
      if (!this.registry || !this.audience || !actor.tenantId) return;
      // No actor exclusion: the frame is a harmless refetch hint, and the SAME
      // user's other tabs/devices would otherwise silently go stale.
      const recipients = new Set(await this.audience.userIdsWithPermission(actor.tenantId, Permissions.INVENTORY_READ));
      if (recipients.size === 0) return;
      this.registry.publishToUsers([...recipients], 'inventory.changed', { entity, id });
    } catch (err) {
      this.logger.warn(`inventory.changed fanout failed for ${entity}:${id}: ${(err as Error).message}`);
    }
  }
}
