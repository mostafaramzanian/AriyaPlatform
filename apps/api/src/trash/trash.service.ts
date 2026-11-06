import {
  Injectable,
  Inject,
  Optional,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { Permissions } from '../auth/rbac/constants/permissions';
import { TRASH_HANDLERS, type TrashHandler } from './trash-handler.contract';

/**
 * Phase 4 — centralized Recycle Bin (Stage B).
 *
 * ELIGIBLE entity types are EXPLICITLY allowlisted — a record never enters the
 * trash (and never purges) just because some module exposes DELETE elsewhere.
 * Everything not listed here is protected by default (Stage-A classification).
 */
export const TRASH_ENTITY_TYPES = [
  'SURVEY_DRAFT',
  'CORRESPONDENCE_DRAFT',
  'REMINDER',
  'BLOG_POST',
  'MEDIA',
  'BOM_DRAFT',
  'CHECK_REQUEST_DRAFT',
  'PURCHASE_DRAFT',
  'STOCK_COUNT_OPEN',
  'STOCK_TRANSFER_DRAFT',
] as const;
export type TrashEntityType = (typeof TRASH_ENTITY_TYPES)[number];

export function isTrashEntityType(value: string): value is TrashEntityType {
  return (TRASH_ENTITY_TYPES as readonly string[]).includes(value);
}

const PAGE_SIZE = 20;

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    @Optional()
    @Inject(TRASH_HANDLERS)
    private readonly handlers?: {
      resolve(entityType: string): TrashHandler | undefined;
    }
  ) {}

  private async actor(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { tenantId: true },
    });
    return { userId, tenantId: user?.tenantId ?? null };
  }

  /**
   * Register a soft-deleted entity. Called BY the owning module's delete path —
   * never by an HTTP caller, so entityType can never be spoofed into trashing a
   * protected record. The caller must already have checked ownership/tenant.
   * The unique (entityType, entityId) pair makes a double-delete idempotent:
   * a second call for the same row is a no-op, not a second card.
   */
  async registerDeleted(
    actor: { userId: string; tenantId: string | null },
    input: { entityType: TrashEntityType; entityId: string; title: string; reason?: string }
  ): Promise<void> {
    await this.prisma.trashItem.upsert({
      where: {
        entityType_entityId: { entityType: input.entityType, entityId: input.entityId },
      },
      create: {
        entityType: input.entityType,
        entityId: input.entityId,
        tenantId: actor.tenantId,
        title: input.title.slice(0, 200),
        reason: input.reason?.slice(0, 500) ?? null,
        deletedById: actor.userId,
      },
      update: {},
    });
  }

  /**
   * Centralized trash listing — tenant-scoped, allowlisted types only,
   * server-side pagination and optional type/search filters. The snapshot only
   * holds display fields; entity liveness is re-verified per restore, not here.
   */
  async list(userId: string, query: { entityType?: string; search?: string; cursor?: string }) {
    const actor = await this.actor(userId);
    const where = {
      purgedAt: null,
      deletedById: userId, // users see their OWN trash; admins see the tenant's — enforced below
      ...(query.entityType && isTrashEntityType(query.entityType)
        ? { entityType: query.entityType }
        : {}),
      ...(query.search ? { title: { contains: query.search, mode: 'insensitive' as const } } : {}),
    };
    const canManage = await this.permissions.userHasPermission(
      userId,
      Permissions.ADMIN_TRASH_MANAGE
    );
    const scopedWhere = canManage
      ? {
          ...where,
          deletedById: query.entityType === 'CORRESPONDENCE_DRAFT' ? userId : undefined,
          tenantId: actor.tenantId,
          OR: [{ entityType: { not: 'CORRESPONDENCE_DRAFT' } }, { deletedById: userId }],
        }
      : {
          ...where,
          tenantId: actor.tenantId,
          OR: [{ entityType: { not: 'CORRESPONDENCE_DRAFT' } }, { tenantId: actor.tenantId }],
        };
    // KPI counts describe the WHOLE bin in this caller's permission scope —
    // intentionally independent of entityType/search filters so the cards stay
    // truthful while the user narrows the list.
    const unfilteredScope = { ...scopedWhere } as Record<string, unknown>;
    delete unfilteredScope.entityType;
    delete unfilteredScope.title;
    const [rows, grouped] = await Promise.all([
      this.prisma.trashItem.findMany({
        where: scopedWhere,
        orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
        take: PAGE_SIZE + 1,
        ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      }),
      // A second, projection-only read keeps counts correct without a new
      // repository path — Prisma select keeps it to one column.
      this.prisma.trashItem.findMany({
        where: unfilteredScope,
        select: { entityType: true },
      }),
    ]);
    const counts: Record<TrashEntityType, number> = {
      SURVEY_DRAFT: 0,
      CORRESPONDENCE_DRAFT: 0,
      REMINDER: 0,
      BLOG_POST: 0,
      MEDIA: 0,
      BOM_DRAFT: 0,
      CHECK_REQUEST_DRAFT: 0,
      PURCHASE_DRAFT: 0,
      STOCK_COUNT_OPEN: 0,
      STOCK_TRANSFER_DRAFT: 0,
    };
    for (const row of grouped) {
      if (isTrashEntityType(row.entityType)) counts[row.entityType] += 1;
    }
    const page = rows.slice(0, PAGE_SIZE);
    return {
      items: page,
      nextCursor: rows.length > PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
      canManage,
      counts,
      total: grouped.length,
    };
  }

  /**
   * Read-only preview of a trashed entity. Authorization is identical to
   * restore: the trash row must be the caller's own OR the caller must hold
   * admin.trash.manage in the same tenant. The OWNING module's optional
   * preview handler then re-checks and returns a display-safe projection —
   * the trash row never stores the entity body itself.
   */
  async preview(
    userId: string,
    trashItemId: string
  ): Promise<{ entityType: TrashEntityType; title: string; data: Record<string, unknown> }> {
    const actor = await this.actor(userId);
    const item = await this.prisma.trashItem.findFirst({
      where: { id: trashItemId, purgedAt: null },
    });
    if (!item || !isTrashEntityType(item.entityType)) throw new NotFoundException();
    const canManage = await this.permissions.userHasPermission(
      userId,
      Permissions.ADMIN_TRASH_MANAGE
    );
    if (item.tenantId !== actor.tenantId || (item.deletedById !== userId && !canManage)) {
      throw new NotFoundException();
    }
    const handler = this.handlers?.resolve(item.entityType);
    if (!handler?.preview) {
      throw new BadRequestException('مشاهدهٔ این نوع رکورد پشتیبانی نمی‌شود.');
    }
    const data = await handler.preview(actor, item.entityId);
    // Audit fields the modal needs — resolved here (not in each handler) so the
    // identity convention lives in exactly one place.
    const deleter = item.deletedById
      ? await this.prisma.user.findUnique({
          where: { id: item.deletedById },
          select: { firstName: true, lastName: true },
        })
      : null;
    const deletedByName = [deleter?.firstName, deleter?.lastName].filter(Boolean).join(' ').trim();
    return {
      entityType: item.entityType,
      title: item.title,
      data: {
        ...data,
        entityId: item.entityId,
        deletedAt: item.deletedAt,
        deletedByName: deletedByName || null,
      },
    };
  }

  /**
   * Restore during retention: ownership/tenant re-verified against the trash row
   * (own row always; any tenant row needs admin.trash.manage), then the OWNING
   * module's handler re-validates and clears the soft-delete. The trash row is
   * removed only after the handler commits — a failed restore leaves the card
   * exactly where it was.
   */
  async restore(userId: string, trashItemId: string): Promise<{ restored: true }> {
    const actor = await this.actor(userId);
    const item = await this.prisma.trashItem.findFirst({
      where: { id: trashItemId, purgedAt: null },
    });
    if (!item || !isTrashEntityType(item.entityType)) throw new NotFoundException();
    const canManage = await this.permissions.userHasPermission(
      userId,
      Permissions.ADMIN_TRASH_MANAGE
    );
    if (item.tenantId !== actor.tenantId || (item.deletedById !== userId && !canManage)) {
      throw new NotFoundException(); // foreign trash row — same outcome as missing
    }
    const handler = this.handlers?.resolve(item.entityType);
    if (!handler) throw new BadRequestException('بازیابی این نوع رکورد پشتیبانی نمی‌شود.');
    await handler.restore(actor, item.entityId);
    await this.prisma.trashItem.delete({ where: { id: item.id } });
    return { restored: true };
  }
}
