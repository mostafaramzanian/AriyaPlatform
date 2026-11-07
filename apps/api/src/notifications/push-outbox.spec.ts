import { Test } from '@nestjs/testing';
import { PushSubscriptionService } from './push-subscription.service';
import { PrismaService } from '../database/prisma.service';

/**
 * Web Push outbox durability coverage: enqueue idempotency, dispatcher claim
 * lease, retry backoff, terminal parking, expired-endpoint cleanup and the
 * crash-recovery path (a row left behind keeps its delivery intent).
 */

const NOW = () => new Date();

describe('PushSubscriptionService outbox', () => {
  let service: PushSubscriptionService;
  let prisma: {
    pushOutbox: {
      upsert: jest.Mock;
      findMany: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
      deleteMany: jest.Mock;
    };
    pushSubscription: { findMany: jest.Mock; deleteMany: jest.Mock };
    notification: { findUnique: jest.Mock };
  };
  let webpush: { sendNotification: jest.Mock; setVapidDetails: jest.Mock };

  const makeService = async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [PushSubscriptionService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    return moduleRef.get(PushSubscriptionService);
  };

  beforeEach(() => {
    prisma = {
      pushOutbox: {
        upsert: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
        delete: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      pushSubscription: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      notification: { findUnique: jest.fn() },
    };
    webpush = {
      sendNotification: jest.fn().mockResolvedValue({ statusCode: 201 }),
      setVapidDetails: jest.fn(),
    };
  });

  const wireClient = async () => {
    const svc = await makeService();
    // Inject a stubbed web-push client directly — no VAPID env needed.
    (svc as unknown as { webpush: unknown }).webpush = webpush;
    return svc;
  };

  it('enqueue upserts by notificationId so a retried fanout cannot duplicate the intent', async () => {
    service = await makeService();
    const tx = { pushOutbox: prisma.pushOutbox };
    await service.enqueue(tx as unknown as PrismaService, 'n1', 'u1');
    await service.enqueue(tx as unknown as PrismaService, 'n1', 'u1');
    expect(prisma.pushOutbox.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.pushOutbox.upsert.mock.calls[0][0].where).toEqual({ notificationId: 'n1' });
  });

  it('returns a no-op result when no VAPID client is configured', async () => {
    service = await makeService();
    const res = await service.sendToUser('u1', { id: 'n1', title: 'ت' });
    expect(res).toEqual({ sent: 0, retryable: 0, subscriptions: 0 });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it('delivers to every subscription with the notification id as Topic dedupe', async () => {
    service = await wireClient();
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://p/1', p256dh: 'k1', auth: 'a1' },
      { id: 's2', endpoint: 'https://p/2', p256dh: 'k2', auth: 'a2' },
    ]);
    const res = await service.sendToUser('u1', { id: 'n1', title: 'اعلان' });
    expect(res.sent).toBe(2);
    expect(res.retryable).toBe(0);
    for (const call of webpush.sendNotification.mock.calls) {
      expect(call[2].headers.Topic).toBe('n1');
      const payload = JSON.parse(call[1]);
      expect(payload.href).toBe('/home/notifications');
      expect(payload.notificationId).toBe('n1');
    }
  });

  it('deletes expired endpoints (404/410) and does not count them as retryable', async () => {
    service = await wireClient();
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://p/gone', p256dh: 'k', auth: 'a' },
    ]);
    webpush.sendNotification.mockRejectedValue({ statusCode: 410 });
    const res = await service.sendToUser('u1', { id: 'n1', title: 'ت' });
    expect(res.retryable).toBe(0);
    expect(prisma.pushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] } },
    });
  });

  it('dispatcher drains a due row after a complete send (crash-recovery path)', async () => {
    service = await wireClient();
    prisma.pushOutbox.findMany.mockResolvedValue([
      { id: 'o1', notificationId: 'n1', userId: 'u1', attempts: 0 },
    ]);
    prisma.notification.findUnique.mockResolvedValue({ id: 'n1', title: 'ت', type: 'SYSTEM' });
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://p/1', p256dh: 'k', auth: 'a' },
    ]);
    await service.dispatchPending();
    expect(prisma.pushOutbox.updateMany).toHaveBeenCalled(); // claim lease
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(prisma.pushOutbox.delete).toHaveBeenCalledWith({ where: { id: 'o1' } });
  });

  it('dispatcher reschedules with backoff when sends fail retryably', async () => {
    service = await wireClient();
    prisma.pushOutbox.findMany.mockResolvedValue([
      { id: 'o1', notificationId: 'n1', userId: 'u1', attempts: 2 },
    ]);
    prisma.notification.findUnique.mockResolvedValue({ id: 'n1', title: 'ت', type: 'SYSTEM' });
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://p/1', p256dh: 'k', auth: 'a' },
    ]);
    webpush.sendNotification.mockRejectedValue(new Error('ECONNREFUSED'));
    await service.dispatchPending();
    expect(prisma.pushOutbox.delete).not.toHaveBeenCalled();
    const update = prisma.pushOutbox.update.mock.calls[0][0];
    expect(update.data.attempts).toBe(3);
    expect(update.data.nextAt.getTime()).toBeGreaterThan(NOW().getTime());
  });

  it('parks the row after MAX_ATTEMPTS instead of discarding it', async () => {
    service = await wireClient();
    prisma.pushOutbox.findMany.mockResolvedValue([
      { id: 'o1', notificationId: 'n1', userId: 'u1', attempts: 7 },
    ]);
    prisma.notification.findUnique.mockResolvedValue({ id: 'n1', title: 'ت', type: 'SYSTEM' });
    prisma.pushSubscription.findMany.mockResolvedValue([
      { id: 's1', endpoint: 'https://p/1', p256dh: 'k', auth: 'a' },
    ]);
    webpush.sendNotification.mockRejectedValue(new Error('503'));
    await service.dispatchPending();
    const update = prisma.pushOutbox.update.mock.calls[0][0];
    expect(update.data.attempts).toBe(8);
    // Parked ~24h out — kept for operators, never silently deleted.
    expect(update.data.nextAt.getTime()).toBeGreaterThan(NOW().getTime() + 20 * 3600_000);
  });

  it('skips a row that lost its claim race (second instance/tick safety)', async () => {
    service = await wireClient();
    prisma.pushOutbox.findMany.mockResolvedValue([
      { id: 'o1', notificationId: 'n1', userId: 'u1', attempts: 0 },
    ]);
    prisma.pushOutbox.updateMany.mockResolvedValue({ count: 0 }); // claimed elsewhere
    await service.dispatchPending();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(prisma.pushOutbox.delete).not.toHaveBeenCalled();
  });

  it('removes the outbox row when the notification itself is gone', async () => {
    service = await wireClient();
    prisma.pushOutbox.findMany.mockResolvedValue([
      { id: 'o1', notificationId: 'ghost', userId: 'u1', attempts: 0 },
    ]);
    prisma.notification.findUnique.mockResolvedValue(null);
    await service.dispatchPending();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(prisma.pushOutbox.delete).toHaveBeenCalledWith({ where: { id: 'o1' } });
  });

  it('is single-flight: a second tick while dispatching returns immediately', async () => {
    service = await wireClient();
    let release: () => void;
    prisma.pushOutbox.findMany.mockImplementation(
      () =>
        new Promise((r) => {
          release = () => r([]);
        })
    );
    const first = service.dispatchPending();
    const second = service.dispatchPending(); // must no-op
    await second;
    release!();
    await first;
    expect(prisma.pushOutbox.findMany).toHaveBeenCalledTimes(1);
  });
});
