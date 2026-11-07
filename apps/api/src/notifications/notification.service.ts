import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PushSubscriptionService } from './push-subscription.service';
import { CONNECTION_REGISTRY, ConnectionRegistryPort } from '../messaging/connection-registry';
import { NotificationType, Prisma } from '../generated/core-client';
import { PrismaService } from '../database/prisma.service';
import { RequestContextService } from '../common/request-context.service';
import { NotificationQueryDto } from './dto/notification-query.dto';

/**
 * Phase 49E: persistent in-app Notification Center (COL-008, COL-009, COL-016).
 *
 * Scope is USER-SCOPED + TENANT CONTEXT. Every read and write is keyed on the
 * authenticated recipient resolved from RequestContextService (populated by the
 * global TenantContextInterceptor) — never from a query parameter, body field or
 * path segment. Same pattern as DirectoryService (Phase 49D-1).
 *
 * Notifications are NOT created by clients. `createForUser` is the single
 * server-side creation path; no HTTP route reaches it.
 *
 * This service does not publish, consume or reshape RabbitMQ events.
 * NotificationPublisher remains untouched event infrastructure.
 */

export const DEFAULT_NOTIFICATION_LIMIT = 20;
export const MAX_NOTIFICATION_LIMIT = 100;
export const MAX_TITLE_LENGTH = 160;
export const MAX_BODY_LENGTH = 1000;
export const MAX_SOURCE_LENGTH = 64;

/**
 * Allowlisted projection. Never contains `userId` or `tenantId`: the recipient is
 * always the caller, so echoing the id adds nothing, and the tenant is internal
 * isolation metadata that must not reach the browser.
 */
const NOTIFICATION_SELECT = {
  id: true,
  type: true,
  title: true,
  body: true,
  readAt: true,
  sourceType: true,
  sourceId: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

export interface NotificationDto {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  readAt: Date | null;
  sourceType: string | null;
  sourceId: string | null;
  createdAt: Date;
}

export interface NotificationListResult {
  items: NotificationDto[];
  hasMore: boolean;
  total: number;
}

export interface UnreadCountResult {
  count: number;
}

export interface MarkReadResult {
  id: string;
  readAt: Date;
}

export interface MarkAllReadResult {
  updated: number;
}

/** Server-side creation contract. Not reachable from any HTTP route. */
export interface CreateNotificationInput {
  userId: string;
  /** Optional assertion: when provided it must equal the recipient's tenant. */
  tenantId?: string | null;
  type: NotificationType;
  title: string;
  body: string;
  sourceType?: string | null;
  sourceId?: string | null;
  /**
   * Idempotency guard: when TRUE and both `sourceType`+`sourceId` are set, a
   * second call for the same recipient+source returns the existing row without
   * creating (or re-publishing) a duplicate. One user can still hold rows for
   * DIFFERENT events on the same source only when the caller varies sourceId —
   * e.g. `leave:42:approved` — so domain callers compose the event key into it.
   */
  dedupe?: boolean;
}

@Injectable()
export class NotificationService {
  constructor(
    private prisma: PrismaService,
    /**
     * Live-socket fan-out. Optional so the service stays usable in a process
     * that never loads ConnectionRegistryModule (e.g. a CMS-only runtime or a
     * unit test with no sockets); without it the notification is still
     * persisted and the client picks it up on its next read.
     */
    @Optional() @Inject(CONNECTION_REGISTRY) private readonly registry?: ConnectionRegistryPort,
    @Optional() private readonly pushSubscriptions?: PushSubscriptionService
  ) {}

  /**
   * Resolves the caller's own scope. The identity must come from the request
   * context that the interceptor populated from the database, and it must match
   * the subject the controller passed in — so a mismatch is refused rather than
   * silently trusting the argument.
   */
  private scope(userId: string): { userId: string; tenantId: string | null } {
    const context = RequestContextService.get();

    if (!userId || !context?.userId || context.userId !== userId) {
      throw new ForbiddenException('Notification context is required');
    }

    return { userId, tenantId: context.tenantId ?? null };
  }

  /**
   * Base predicate for every read/update. `userId` enforces ownership and
   * `tenantId` enforces tenant consistency, so a notification created in another
   * tenant context is invisible even to its own recipient.
   */
  private ownership(userId: string): Prisma.NotificationWhereInput {
    const { userId: id, tenantId } = this.scope(userId);
    return { userId: id, tenantId };
  }

  async listNotifications(
    userId: string,
    query: NotificationQueryDto
  ): Promise<NotificationListResult> {
    const limit = Math.min(
      Math.max(query.limit ?? DEFAULT_NOTIFICATION_LIMIT, 1),
      MAX_NOTIFICATION_LIMIT
    );

    const where: Prisma.NotificationWhereInput = this.ownership(userId);

    if (query.state === 'unread') where.readAt = null;
    if (query.state === 'read') where.readAt = { not: null };
    if (query.sourceType) {
      // Comma-separated list = OR over producer ids; `none` selects the
      // source-less system notifications (sourceType IS NULL).
      const parts = query.sourceType
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const hasNone = parts.includes('none');
      const named = parts.filter((p) => p !== 'none');
      if (hasNone && named.length === 0) where.sourceType = null;
      else if (hasNone) where.OR = [{ sourceType: null }, { sourceType: { in: named } }];
      else if (named.length === 1) where.sourceType = named[0];
      else where.sourceType = { in: named };
    }
    if (query.q) {
      where.OR = ['title', 'body', 'sourceId'].map((field) => ({
        [field]: { contains: query.q, mode: 'insensitive' as const },
      }));
    }

    const direction = query.order === 'asc' ? 'asc' : 'desc';

    // Over-fetch by one to decide `hasMore` without a second COUNT query. The
    // ordering is deterministic (id breaks ties) so the cursor is stable.
    const rows = await this.prisma.notification.findMany({
      where,
      select: NOTIFICATION_SELECT,
      orderBy: [{ createdAt: direction }, { id: direction }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });

    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();

    const total = await this.prisma.notification.count({ where });

    return { items: rows, hasMore, total };
  }

  /**
   * Aggregate counts for the KPI strip on the notification page. All figures
   * share the same ownership predicate as the list itself — the summary can
   * never aggregate another user's rows, and reminder counts exclude soft-
   * deleted rows (Trashed reminders are not "active").
   */
  async getSummary(userId: string) {
    const scope = this.scope(userId);
    const ownership: Prisma.NotificationWhereInput = {
      userId: scope.userId,
      tenantId: scope.tenantId,
    };
    const reminderScope: Prisma.ReminderWhereInput = {
      userId: scope.userId,
      tenantId: scope.tenantId,
    };
    const [unread, total, bySource, remindersActive, nextReminder, latest] = await Promise.all([
      this.prisma.notification.count({ where: { ...ownership, readAt: null } }),
      this.prisma.notification.count({ where: ownership }),
      this.prisma.notification.groupBy({
        by: ['sourceType'],
        where: { ...ownership, readAt: null },
        _count: { _all: true },
      }),
      this.prisma.reminder.count({
        where: { ...reminderScope, enabled: true, deliveredAt: null, deletedAt: null },
      }),
      this.prisma.reminder.findFirst({
        where: { ...reminderScope, enabled: true, deliveredAt: null, deletedAt: null },
        orderBy: { dueAt: 'asc' },
        select: { dueAt: true },
      }),
      this.prisma.notification.findFirst({
        where: ownership,
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      }),
    ]);

    const bySourceUnread: Record<string, number> = {};
    let systemUnread = 0;
    for (const row of bySource) {
      if (row.sourceType === null) systemUnread += row._count._all;
      else bySourceUnread[row.sourceType] = row._count._all;
    }

    return {
      unread,
      read: total - unread,
      total,
      bySourceUnread,
      systemUnread,
      remindersActive,
      nextReminderAt: nextReminder?.dueAt ?? null,
      latestAt: latest?.createdAt ?? null,
    };
  }

  /**
   * Bounded count query — never materialises notification rows. Served by
   * Notification_userId_readAt_idx.
   */
  async getUnreadCount(userId: string): Promise<UnreadCountResult> {
    const count = await this.prisma.notification.count({
      where: { ...this.ownership(userId), readAt: null },
    });

    return { count };
  }

  /**
   * Idempotent: an already-read notification keeps its original `readAt` and the
   * call still succeeds. A foreign or unknown id is indistinguishable — both are
   * 404 — so the endpoint cannot be used to probe other users' notifications.
   */
  async markRead(userId: string, id: string): Promise<MarkReadResult> {
    const where = { ...this.ownership(userId), id };

    const existing = await this.prisma.notification.findFirst({
      where,
      select: { id: true, readAt: true },
    });

    if (!existing) {
      throw new NotFoundException('Notification not found');
    }

    if (existing.readAt) {
      return { id: existing.id, readAt: existing.readAt };
    }

    // updateMany (not update) so the ownership predicate is part of the UPDATE
    // statement itself; `update` would only accept the primary key.
    const readAt = new Date();
    await this.prisma.notification.updateMany({ where, data: { readAt } });

    // Cross-tab read-state sync: the OTHER open tabs of this same user must
    // re-read the unread count and list — the frame carries only an
    // invalidation hint, never state a client would trust over the API.
    this.registry?.publishToUsers([userId], 'notification.read', { id: existing.id });

    return { id: existing.id, readAt };
  }

  /**
   * Marks every unread notification of the CALLER as read. Scoped by the same
   * ownership predicate, so it can never touch another user or tenant. Repeating
   * it is safe: the second call matches nothing and reports 0.
   */
  async markAllRead(userId: string): Promise<MarkAllReadResult> {
    const result = await this.prisma.notification.updateMany({
      where: { ...this.ownership(userId), readAt: null },
      data: { readAt: new Date() },
    });

    if (result.count > 0) {
      this.registry?.publishToUsers([userId], 'notification.read-all', {});
    }

    return { updated: result.count };
  }

  /**
   * The single server-side creation path (Phase 49E §12/§31).
   *
   * Callable only from approved Core application code. It validates that the
   * recipient exists, snapshots the recipient's tenant, and bounds/validates the
   * content. `tenantId`, when supplied by the caller, is treated as an assertion
   * that must match the recipient — never as a way to place a notification into
   * another tenant.
   */
  async createForUser(input: CreateNotificationInput): Promise<NotificationDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
      select: { id: true, tenantId: true },
    });

    if (!user) {
      throw new NotFoundException('Notification recipient not found');
    }

    if (input.tenantId !== undefined && (input.tenantId ?? null) !== user.tenantId) {
      throw new ForbiddenException('Notification tenant does not match the recipient');
    }

    if (input.dedupe && input.sourceType && input.sourceId) {
      const existing = await this.prisma.notification.findFirst({
        where: { userId: user.id, sourceType: input.sourceType, sourceId: input.sourceId },
        select: NOTIFICATION_SELECT,
      });
      if (existing) return existing;
    }

    let created: Prisma.NotificationGetPayload<{ select: typeof NOTIFICATION_SELECT }>;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const row = await tx.notification.create({
          data: {
            userId: user.id,
            // Always the recipient's own tenant — never the caller-supplied value.
            tenantId: user.tenantId,
            type: input.type,
            title: this.assertPlainText(input.title, 'title', MAX_TITLE_LENGTH),
            body: this.assertPlainText(input.body, 'body', MAX_BODY_LENGTH),
            sourceType: this.assertSourceRef(input.sourceType, 'sourceType'),
            sourceId: this.assertSourceRef(input.sourceId, 'sourceId'),
          },
          select: NOTIFICATION_SELECT,
        });
        // Durable push intent in the SAME transaction: a crash after commit can
        // no longer lose the delivery — the PushOutbox dispatcher retries it.
        if (this.pushSubscriptions) {
          await this.pushSubscriptions.enqueue(tx, row.id, user.id);
        }
        return row;
      });
    } catch (err) {
      // A concurrent request may win the insert between the lookup above and
      // this create. The partial unique index on (userId, sourceType, sourceId)
      // turns that race into a P2002; the loser's correct result is the row the
      // winner already wrote — same logical event, same recipient.
      const isUniqueConflict =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
      if (!isUniqueConflict || !input.dedupe || !input.sourceType || !input.sourceId) throw err;
      const existing = await this.prisma.notification.findFirst({
        where: { userId: user.id, sourceType: input.sourceType, sourceId: input.sourceId },
        select: NOTIFICATION_SELECT,
      });
      if (!existing) throw err;
      return existing;
    }

    // Fan out AFTER the row exists: the event is a hint, Postgres is the truth.
    // Audience is the single recipient — the event never leaves their own
    // connection set, so tenant isolation and the read edge cannot leak.
    this.registry?.publishToUsers([user.id], 'notification.created', {
      id: created.id,
      type: created.type,
      title: created.title,
      sourceType: created.sourceType,
      sourceId: created.sourceId,
      createdAt: created.createdAt,
    });

    // WEB PUSH — best-effort fast path after persistence + realtime fanout.
    // The durable outbox row already exists; a complete immediate delivery
    // drains it, anything else is retried by the dispatcher. A delivery
    // failure can never undo the committed row.
    if (this.pushSubscriptions) {
      void this.pushSubscriptions
        .sendToUser(user.id, {
          id: created.id,
          title: created.title,
          type: created.type,
        })
        .then(async (result) => {
          if (result.retryable === 0) {
            await this.prisma.pushOutbox.deleteMany({ where: { notificationId: created.id } });
          }
        })
        .catch(() => {
          /* delivery failure must not touch the committed row */
        });
    }

    return created;
  }

  /**
   * Notification content is plain text. Markup is refused outright rather than
   * escaped, so nothing that could ever be interpreted as HTML is persisted —
   * the stored value stays human-readable and the UI never needs to unescape it
   * (and never uses dangerouslySetInnerHTML).
   */
  private assertPlainText(value: string, field: string, max: number): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new BadRequestException(`Notification ${field} is required`);
    }

    const trimmed = value.trim();

    if (trimmed.length > max) {
      throw new BadRequestException(`Notification ${field} exceeds ${max} characters`);
    }

    if (/[<>]/.test(trimmed)) {
      throw new BadRequestException(`Notification ${field} must be plain text`);
    }

    return trimmed;
  }

  /**
   * Source references are opaque identifiers, so the character set is closed. A
   * blank value normalises to null rather than an empty string.
   */
  private assertSourceRef(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null) return null;

    const trimmed = String(value).trim();
    if (trimmed.length === 0) return null;

    if (trimmed.length > MAX_SOURCE_LENGTH) {
      throw new BadRequestException(
        `Notification ${field} exceeds ${MAX_SOURCE_LENGTH} characters`
      );
    }

    if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
      throw new BadRequestException(`Notification ${field} contains unsupported characters`);
    }

    return trimmed;
  }
}
