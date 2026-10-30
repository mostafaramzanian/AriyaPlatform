import { PrincipalRevocationService } from './principal-revocation.service';
import { NotificationPublisher } from '../notifications/notification.publisher';
import { PrismaService } from '../database/prisma.service';
import { InMemoryRevocationRegistry } from '../platform/auth/token-revocation';

/**
 * PHASE 7.29 — THE revocation act, against the real class.
 *
 * The three steps and their ORDER are the subject: the durable commit is what a revocation IS, the
 * local deny-set record is what makes this process evict immediately with no transport in the path,
 * and the publish is how the OTHER processes hear. Each of the three has a failure mode, and the two
 * that must never be confused are asserted here: a publish that failed (the revocation stands,
 * propagation is degraded) and a durable write that failed (there is no revocation, and the caller
 * must be told).
 */
describe('PrincipalRevocationService', () => {
  let prisma: { user: { update: jest.Mock } };
  let publisher: { publish: jest.Mock };
  let registry: InMemoryRevocationRegistry;
  let service: PrincipalRevocationService;

  /** A row as the durable write returns it. */
  const updatedRow = { tokenVersion: 7, tenantId: 'tenant-1' };

  beforeEach(() => {
    prisma = { user: { update: jest.fn().mockResolvedValue(updatedRow) } };
    publisher = { publish: jest.fn().mockResolvedValue(undefined) };
    registry = new InMemoryRevocationRegistry(300);
    service = new PrincipalRevocationService(
      prisma as unknown as PrismaService,
      registry,
      publisher as unknown as NotificationPublisher,
    );
  });

  it('commits durably, records locally and then publishes — in that order', async () => {
    const order: string[] = [];
    prisma.user.update.mockImplementation(async () => {
      order.push('durable');
      return updatedRow;
    });
    publisher.publish.mockImplementation(async () => {
      order.push('publish');
      return undefined;
    });
    const originalRecord = registry.recordLocalRevocation.bind(registry);
    jest.spyOn(registry, 'recordLocalRevocation').mockImplementation((...args) => {
      order.push('local');
      return originalRecord(...args);
    });

    const outcome = await service.revoke('user-1', 'test');

    expect(order).toEqual(['durable', 'local', 'publish']);
    expect(outcome).toMatchObject({ durable: true, ver: 7, localRecord: 'applied', published: true });
  });

  it('records the revocation in THIS process deny-set even when the broker is absent', async () => {
    // What an unconfigured broker looks like: the publisher answers without publishing anything.
    publisher.publish.mockResolvedValue(undefined);

    await service.revoke('user-1', 'logout_all_for_user');

    // The property Phase 7.28 §D measured as missing: the process that revoked also STOPS accepting
    // the revoked version, with no transport in the path.
    //
    // PHASE 8.6.4: the revoked version is the one the superseded tokens CARRY (`7 - 1`), not the
    // version the durable write just created. The row went to 7, so the tokens that were live before
    // the act held 6 and are dead; a token minted afterwards holds 7 and is NOT.
    expect(registry.isRevoked('user-1', 6)).toBe(true);
    expect(registry.isRevoked('user-1', 7)).toBe(false);
    expect(registry.isRevoked('user-1', 8)).toBe(false);
  });

  it('evicts the sockets held for that user, through the registry seam', async () => {
    const evicted: string[] = [];
    registry.registerEvictionTarget({
      evictRevokedUser: (userId) => {
        evicted.push(userId);
        return 2;
      },
    });

    await service.revoke('user-1', 'admin_revocation');

    expect(evicted).toEqual(['user-1']);
  });

  it('publishes the contract vocabulary with the version the revoked tokens carry', async () => {
    await service.revoke('user-1', 'admin_revocation');

    // `ver` is the highest DEAD version — the contract's meaning, asserted by
    // `token-revocation-feed.spec.ts` (an event carrying 5 revokes 5 and not 6). The committed
    // version is 7, so the dead ceiling is 6.
    expect(publisher.publish).toHaveBeenCalledWith('platform.revocation', {
      contract: 'platform.revocation@v1',
      userId: 'user-1',
      ver: 6,
      tid: 'tenant-1',
      revokedAt: expect.any(String),
    });
  });

  it('treats a vanished account as nothing to revoke, without throwing', async () => {
    prisma.user.update.mockRejectedValue({ code: 'P2025' });

    const outcome = await service.revoke('gone', 'admin_revocation');

    expect(outcome).toMatchObject({
      durable: false,
      ver: null,
      localRecord: 'skipped',
      published: false,
    });
    expect(registry.isRevoked('gone', 0)).toBe(false);
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('propagates a durable failure, because a revocation that did not commit is not done', async () => {
    prisma.user.update.mockRejectedValue(new Error('deadlock detected'));

    await expect(service.revoke('user-1', 'admin_revocation')).rejects.toThrow('deadlock detected');
    // Nothing was recorded and nothing was announced: the three steps cannot disagree.
    expect(registry.isRevoked('user-1', 6)).toBe(false);
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('never lets a publish failure undo the durable revocation or the local record', async () => {
    publisher.publish.mockRejectedValue(new Error('broker refused the frame'));

    const outcome = await service.revoke('user-1', 'admin_revocation');

    expect(outcome).toMatchObject({ durable: true, ver: 7, localRecord: 'applied', published: false });
    expect(registry.isRevoked('user-1', 6)).toBe(true);
  });

  it('skips the event for a tenant-less account and still records it locally', async () => {
    prisma.user.update.mockResolvedValue({ tokenVersion: 3, tenantId: null });

    const outcome = await service.revoke('user-orphan', 'logout_all_for_user');

    // `tid` is required by the contract, so there is no valid event to send. The LOCAL record is what
    // keeps that from being a hole, and the degraded propagation is reported rather than hidden.
    expect(outcome).toMatchObject({ durable: true, localRecord: 'applied', published: false });
    expect(registry.isRevoked('user-orphan', 2)).toBe(true);
    expect(registry.isRevoked('user-orphan', 3)).toBe(false);
    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run raises the bar and cannot lower the first', async () => {
    await service.revoke('user-1', 'first');
    prisma.user.update.mockResolvedValue({ tokenVersion: 8, tenantId: 'tenant-1' });

    const second = await service.revoke('user-1', 'second');

    expect(second.ver).toBe(8);
    expect(registry.isRevoked('user-1', 7)).toBe(true);
    // An older version stays revoked, and nothing was un-revoked along the way.
    expect(registry.isRevoked('user-1', 6)).toBe(true);
    // ...and the version the second act created is the live one, so it stays accepted.
    expect(registry.isRevoked('user-1', 8)).toBe(false);
    expect(registry.snapshot().denySetEntries).toBe(1);
  });

  /**
   * PHASE 8.6.4 — CG-1 REGRESSION.
   *
   * The defect this pins: the act recorded the POST-increment version, so the `<=` deny-set rule
   * also refused the version that act had just brought into existence. An administrator who
   * established their password through the supported bootstrap flow could authenticate (HTTP 200)
   * and was then refused (HTTP 401) on every protected request for the whole TTL-bound window —
   * because `token_version_incremented` is itself a revocation act.
   */
  it('does not revoke the version it just created: a token minted AFTER the act is accepted', async () => {
    const outcome = await service.revoke('user-1', 'token_version_incremented');

    // The row is now at 7. A token minted from that row carries 7 — the version a client receives by
    // authenticating again — and must NOT be in the deny-set.
    expect(outcome.ver).toBe(7);
    expect(registry.isRevoked('user-1', outcome.ver as number)).toBe(false);
    // The versions the act superseded remain revoked, which is the entire point of the act.
    expect(registry.isRevoked('user-1', 6)).toBe(true);
    expect(registry.isRevoked('user-1', 5)).toBe(true);
  });
});
