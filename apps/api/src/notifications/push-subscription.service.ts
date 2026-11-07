import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

/**
 * WEB PUSH — subscription storage + delivery.
 *
 * VAPID comes from env (`PUSH_VAPID_PUBLIC_KEY` / `PUSH_VAPID_PRIVATE_KEY` /
 * `PUSH_VAPID_SUBJECT`); missing keys mean push is OFF, not an error — the
 * in-app/websocket pipeline keeps working exactly as before.
 *
 * Delivery is fire-and-forget INSIDE the canonical `createForUser` path: the
 * Notification row commits first, a push attempt can never roll it back, and
 * the notification's own id is the dedupe key — a retried fanout of the same
 * row cannot produce two pushes. Gone/stale endpoints (404/410) are removed.
 * Payloads stay generic: no financial amounts, payee names or document bodies
 * on a lock screen — only a safe internal route.
 */
@Injectable()
export class PushSubscriptionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PushSubscriptionService.name);
  private webpush: typeof import('web-push') | null = null;
  private dispatchHandle: NodeJS.Timeout | null = null;
  private dispatching = false;

  // OUTBOX: `createForUser` writes a PushOutbox row in the SAME transaction as
  // the Notification row, so a crash after commit can never lose the delivery
  // intent. The dispatcher below drains due rows; the immediate best-effort
  // send in createForUser deletes its row on success (the SW `tag` dedupes the
  // rare double-send). Bounded retries: linear backoff capped at 5 minutes,
  // parked once a day after MAX_ATTEMPTS — never silently discarded.
  private static readonly DISPATCH_INTERVAL_MS = 10_000;
  private static readonly DISPATCH_BATCH = 25;
  private static readonly CLAIM_LEASE_MS = 30_000;
  private static readonly MAX_BACKOFF_MS = 300_000;
  private static readonly MAX_ATTEMPTS = 8;
  private static readonly PARK_MS = 86_400_000;

  onModuleInit() {
    this.dispatchHandle = setInterval(
      () => void this.dispatchPending(),
      PushSubscriptionService.DISPATCH_INTERVAL_MS
    );
    this.dispatchHandle.unref?.();
    void this.dispatchPending();
  }

  onModuleDestroy() {
    if (this.dispatchHandle) clearInterval(this.dispatchHandle);
    this.dispatchHandle = null;
  }

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly pushVapid?: {
      publicKey: string;
      privateKey: string;
      subject: string;
    }
  ) {}

  vapidPublicKey(): string | null {
    return this.pushVapid?.publicKey ?? process.env.PUSH_VAPID_PUBLIC_KEY ?? null;
  }

  private get client() {
    if (this.webpush) return this.webpush;
    const pub = this.pushVapid?.publicKey ?? process.env.PUSH_VAPID_PUBLIC_KEY;
    const priv = this.pushVapid?.privateKey ?? process.env.PUSH_VAPID_PRIVATE_KEY;
    const sub =
      this.pushVapid?.subject ?? process.env.PUSH_VAPID_SUBJECT ?? 'mailto:admin@aria.local';
    if (!pub || !priv) return null;
    // Lazy require keeps the dep optional in specs/environments without it.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const wp = require('web-push');
    wp.setVapidDetails(sub, pub, priv);
    this.webpush = wp;
    return this.webpush;
  }

  async list(userId: string) {
    return this.prisma.pushSubscription.findMany({
      where: { userId },
      select: { id: true, endpoint: true, userAgent: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async subscribe(
    userId: string,
    dto: { endpoint: string; p256dh: string; auth: string; userAgent?: string }
  ) {
    // Reject structurally dead keys at the door: web-push requires p256dh to be
    // a 65-byte uncompressed EC point and auth a >=12-byte secret. A malformed
    // key can never deliver and would only burn outbox retries.
    const b64urlLen = (s: string) => {
      const clean = s.replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(clean, 'base64').length;
    };
    if (b64urlLen(dto.p256dh) !== 65 || b64urlLen(dto.auth) < 12) {
      throw new BadRequestException('Invalid push subscription keys');
    }
    // Upsert on the unique endpoint: a re-subscribe of the same device refreshes
    // the keys/owner instead of erroring or duplicating — and the unique index
    // means a stolen endpoint can't create a second row.
    const row = await this.prisma.pushSubscription.upsert({
      where: { endpoint: dto.endpoint },
      create: {
        userId,
        endpoint: dto.endpoint,
        p256dh: dto.p256dh,
        auth: dto.auth,
        userAgent: dto.userAgent ?? null,
      },
      update: {
        userId,
        p256dh: dto.p256dh,
        auth: dto.auth,
        userAgent: dto.userAgent ?? null,
      },
      select: { id: true, endpoint: true },
    });
    return { id: row.id, endpoint: row.endpoint };
  }

  async unsubscribe(userId: string, id: string) {
    const res = await this.prisma.pushSubscription.deleteMany({
      where: { id, userId },
    });
    return { removed: res.count };
  }

  /**
   * Enqueue a durable delivery intent. Called inside the Notification create
   * transaction so persistence and delivery intent are atomic. Upsert keyed on
   * the unique notificationId keeps a retried fanout idempotent.
   */
  async enqueue(tx: Pick<PrismaService, 'pushOutbox'>, notificationId: string, userId: string) {
    await tx.pushOutbox.upsert({
      where: { notificationId },
      create: { notificationId, userId },
      update: {},
    });
  }

  /**
   * Delivery for one persisted notification. Never throws: a dead endpoint can
   * never fail the business write that produced the notification. Returns the
   * outcome so callers (immediate fast path / outbox dispatcher) can decide
   * whether the outbox row is drained or must be retried.
   */
  async sendToUser(
    userId: string,
    notification: { id: string; title: string; type?: string | null }
  ): Promise<{ sent: number; retryable: number; subscriptions: number }> {
    const client = this.client;
    if (!client) return { sent: 0, retryable: 0, subscriptions: 0 };

    const subs = await this.prisma.pushSubscription.findMany({
      where: { userId },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    });
    if (subs.length === 0) return { sent: 0, retryable: 0, subscriptions: 0 };

    const payload = JSON.stringify({
      notificationId: notification.id,
      title: notification.title?.slice(0, 120) || 'اعلان جدید',
      body: '',
      href: '/home/notifications',
    });

    let sent = 0;
    let retryable = 0;
    const stale: string[] = [];
    await Promise.all(
      subs.map(async (sub: { id: string; endpoint: string; p256dh: string; auth: string }) => {
        try {
          await client!.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.p256dh, auth: sub.auth },
            },
            payload,
            // Notification id as the stable dedupe identity for the push layer.
            { headers: { Topic: notification.id } }
          );
          sent += 1;
        } catch (err: unknown) {
          const status = (err as { statusCode?: number })?.statusCode;
          // 404/410 are terminal for the endpoint — remove it, don't retry.
          if (status === 404 || status === 410) stale.push(sub.id);
          else retryable += 1;
          this.logger.warn(
            `web-push send failed for subscription ${sub.id}: ${status ?? (err as Error)?.message}`
          );
        }
      })
    );
    if (stale.length > 0) {
      await this.prisma.pushSubscription.deleteMany({
        where: { id: { in: stale } },
      });
    }
    return { sent, retryable, subscriptions: subs.length };
  }

  /**
   * Drain due PushOutbox rows. Single-flight per process (dispatching flag)
   * plus a claim lease on each row so a second tick or a second instance finds
   * the row NOT due; a crash mid-dispatch costs at most CLAIM_LEASE_MS.
   */
  async dispatchPending(): Promise<void> {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      const due = await this.prisma.pushOutbox.findMany({
        where: { nextAt: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        take: PushSubscriptionService.DISPATCH_BATCH,
        select: { id: true, notificationId: true, userId: true, attempts: true },
      });
      for (const row of due) {
        const lease = new Date(Date.now() + PushSubscriptionService.CLAIM_LEASE_MS);
        const claimed = await this.prisma.pushOutbox.updateMany({
          where: { id: row.id, nextAt: { lte: new Date() } },
          data: { nextAt: lease },
        });
        if (claimed.count === 0) continue;
        try {
          const notification = await this.prisma.notification.findUnique({
            where: { id: row.notificationId },
            select: { id: true, title: true, type: true },
          });
          // Notification gone (or never committed): nothing to deliver.
          if (!notification) {
            await this.prisma.pushOutbox.delete({ where: { id: row.id } });
            continue;
          }
          const result = await this.sendToUser(row.userId, notification);
          const complete = result.retryable === 0;
          if (complete) {
            await this.prisma.pushOutbox.delete({ where: { id: row.id } });
            continue;
          }
          const attempts = row.attempts + 1;
          const backoff = Math.min(15_000 * attempts, PushSubscriptionService.MAX_BACKOFF_MS);
          const parked = attempts >= PushSubscriptionService.MAX_ATTEMPTS;
          await this.prisma.pushOutbox.update({
            where: { id: row.id },
            data: {
              attempts,
              lastError: `${result.retryable} retryable send failure(s)`,
              nextAt: new Date(Date.now() + (parked ? PushSubscriptionService.PARK_MS : backoff)),
            },
          });
          if (parked) {
            this.logger.error(
              `web-push delivery ${row.id} (notification ${row.notificationId}) parked after ${attempts} attempts — kept for inspection`
            );
          }
        } catch (err) {
          this.logger.warn(
            `web-push dispatch failed for outbox ${row.id}: ${(err as Error)?.message}`
          );
          // Leave the lease to expire; next sweep re-claims the row.
        }
      }
    } finally {
      this.dispatching = false;
    }
  }
}
