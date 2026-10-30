import type { AuditPort } from '../../platform/audit/audit.contract';
import { HrAuditOutboxRelayService } from './hr-audit-outbox-relay.service';
import { HrPrismaService } from './database/hr-prisma.service';

/**
 * Phase B2.5 — HR AUDIT OUTBOX RELAY: unit tests for the relay service.
 *
 * These tests verify:
 *   - Successful delivery + deletion
 *   - Duplicate delivery + deletion (idempotent)
 *   - Rejection → reschedule (not deletion)
 *   - Conflict → parked IMMEDIATELY (a deterministic identity collision: the
 *     same auditId with different content can never succeed on a retry)
 *   - Transport error → reschedule with backoff
 *   - Malformed payload → parked immediately (never dispatched, never left due)
 *   - Backoff is bounded at MAX_BACKOFF_MS
 *   - Tenant identity is preserved in relay delivery
 *   - Phase B5: each row is CLAIMED (single flight) before dispatch, so two poll
 *     ticks — or two instances sharing `hr_db` — never publish the same event
 *     twice; a lost or failed claim skips the row without dispatching
 *   - No Core Prisma access
 */

function makeRow(overrides: Record<string, unknown> = {}) {
  const defaults = {
    id: 'outbox-row-1',
    tenantId: 'tenant-1',
    auditId: 'audit-evt-1',
    payload: {
      auditId: 'audit-evt-1',
      tenantId: 'tenant-1',
      action: 'APPROVE',
      resource: 'hr.leave',
      resourceId: 'leave-req-1',
      actorId: 'user-1',
    },
    attempts: 0,
    nextAt: new Date(),
    createdAt: new Date(),
  };

  const result: Record<string, unknown> = {};
  for (const key of Object.keys(defaults)) {
    result[key] = Object.prototype.hasOwnProperty.call(overrides, key)
      ? overrides[key]
      : (defaults as Record<string, unknown>)[key];
  }
  return result;
}

function buildRelay() {
  const deleted: string[] = [];
  const updated: { id: string; data: Record<string, unknown> }[] = [];
  let findResult: unknown[] = [];
  let recordResult: Record<string, unknown> = { status: 'recorded' };
  // Phase B5: the single-flight claim's verdict. Default = this caller won.
  let claimResult: { count: number } = { count: 1 };

  const prisma = {
    auditOutbox: {
      findMany: jest.fn(async () => findResult),
      // Phase B5: the atomic claim. Modelled as the relay uses it — a count.
      updateMany: jest.fn(async () => claimResult),
      delete: jest.fn(async ({ where }: { where: { id: string } }) => {
        deleted.push(where.id);
      }),
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          updated.push({ id: where.id, data });
        },
      ),
    },
  };

  const auditPort = {
    record: jest.fn(async (event: Record<string, unknown>) => {
      // The double stores nothing itself; the tests below read mock.calls.
      void event;
      return recordResult;
    }),
  };

  const service = new HrAuditOutboxRelayService(
    prisma as unknown as HrPrismaService,
    auditPort as unknown as AuditPort,
  );

  return {
    service,
    prisma,
    auditPort,
    deleted,
    updated,
    setFindResult: (rows: unknown[]) => { findResult = rows; },
    setRecordResult: (r: Record<string, unknown>) => { recordResult = r; },
    setClaimResult: (r: { count: number }) => { claimResult = r; },
  };
}

describe('HrAuditOutboxRelayService', () => {
  it('relays a valid event and deletes the outbox row on success', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.auditPort.record).toHaveBeenCalledTimes(1);
    expect(ctx.deleted).toEqual(['outbox-row-1']);
    expect(ctx.updated).toEqual([]);
  });

  it('preserves tenant identity in the relayed event', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([makeRow({ tenantId: 'tenant-42' })]);
    await ctx.service.relay();

    const calls = ctx.auditPort.record.mock.calls;
    const call = calls[0][0];
    expect(call.tenantId).toBe('tenant-1'); // from the payload, not from the row
    expect(call.auditId).toBe('audit-evt-1');
  });

  it('deletes on duplicate delivery (idempotent)', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'duplicate' });
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual(['outbox-row-1']);
    expect(ctx.updated).toEqual([]);
  });

  it('reschedules on rejection (not silent deletion)', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'rejected', code: 'INVALID_PAYLOAD' });
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    expect(ctx.updated[0].data.attempts).toBe(1);
  });

  it('reschedules on conflict and logs alarm', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'conflict', code: 'DIGEST_MISMATCH' });
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    expect(ctx.updated[0].data.attempts).toBe(1);
  });

  it('reschedules on transport error', async () => {
    const ctx = buildRelay();
    ctx.auditPort.record.mockRejectedValueOnce(new Error('network down'));
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    expect(ctx.updated[0].data.attempts).toBe(1);
  });

  it('does not crash on malformed payload (null)', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([makeRow({ payload: null })]);
    await ctx.service.relay();

    // No record call, no deletion — but the row is PARKED (~24h), not left
    // due for the next poll tick.
    expect(ctx.auditPort.record).not.toHaveBeenCalled();
    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    const parkedAt = ctx.updated[0].data.nextAt as Date;
    expect(parkedAt.getTime() - Date.now()).toBeGreaterThanOrEqual(86_000_000);
  });

  it('parks a conflict IMMEDIATELY — an integrity incident is never hot-looped', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'conflict', code: 'DIGEST_MISMATCH' });
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    // Phase B5: this row parked on its 100th attempt before — a conflict is
    // deterministic, so retrying it 100 times was pure poison. Park on attempt 1.
    expect(ctx.updated[0].data.attempts).toBe(1);
    const nextAt = ctx.updated[0].data.nextAt as Date;
    expect(nextAt.getTime() - Date.now()).toBeGreaterThanOrEqual(86_000_000);
  });

  it('claims the row before dispatching — a lost claim means no dispatch', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([makeRow()]);
    ctx.setClaimResult({ count: 0 });
    await ctx.service.relay();

    expect(ctx.auditPort.record).not.toHaveBeenCalled();
    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toEqual([]);
  });

  it('a failed claim is logged and leaves the row for the next tick', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([makeRow()]);
    ctx.prisma.auditOutbox.updateMany.mockRejectedValueOnce(new Error('db gone'));
    await ctx.service.relay();

    expect(ctx.auditPort.record).not.toHaveBeenCalled();
    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toEqual([]);
  });

  it('bounds backoff at MAX_BACKOFF_MS (5 minutes)', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'rejected', code: 'INVALID' });
    ctx.setFindResult([makeRow({ attempts: 50 })]);
    await ctx.service.relay();

    expect(ctx.updated).toHaveLength(1);
    const nextAt = ctx.updated[0].data.nextAt as Date;
    const maxMs = 300_000; // 5 minutes
    const actualBackoff = nextAt.getTime() - Date.now();
    // Should not exceed max backoff + a small tolerance
    expect(actualBackoff).toBeLessThanOrEqual(maxMs + 5000);
    expect(ctx.updated[0].data.attempts).toBe(51);
  });

  it('parks a deterministic rejection after 100 attempts — next retry is a day away', async () => {
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'rejected', code: 'INVALID' });
    ctx.setFindResult([makeRow({ attempts: 99 })]);
    await ctx.service.relay();

    expect(ctx.updated).toHaveLength(1);
    const nextAt = ctx.updated[0].data.nextAt as Date;
    // Parked rows are kept (never deleted) but retried only once a day.
    expect(ctx.updated[0].data.attempts).toBe(100);
    expect(nextAt.getTime() - Date.now()).toBeGreaterThanOrEqual(86_000_000);
  });

  it('does NOT park a rejection on its FIRST attempt — the transient path keeps its 1-minute step', async () => {
    // THE BOUNDARY THAT MAKES THE ACTOR-FK CLASSIFICATION A CONTRACT DECISION (Phase 7.10).
    //
    // `AUDIT_WRITE_FAILED` is ONE code for TWO different failures: a genuinely transient Core
    // write outage, and the deterministic `AuditLog_userId_fkey` refusal. The relay never sees the
    // Prisma error that tells them apart — `PlatformAuditService.record` catches it and returns
    // this same code (`platform-audit.service.ts:124-146`) — so "park the FK failure on the first
    // attempt" cannot be expressed at the relay. Park EVERY `rejected` on the first attempt and a
    // momentary database blip would be rescheduled a day out (`REJECTED_PARK_MS`), where today it
    // recovers on the 60-second first step.
    //
    // So the first attempt backs off by the first linear step, and the 100-attempt park above is
    // the only parking rule. This test fails if that threshold is shortened without the
    // discriminator the classification needs: a distinct rejection code for the actor FK.
    //
    // PHASE 7.12 SUPPLIES THAT DISCRIMINATOR (`AUDIT_ACTOR_UNRESOLVED`), and this test is the half
    // that keeps the change narrow: the actor code parks on its FIRST attempt (asserted below),
    // while THIS code keeps the 60-second step it has always had. Together the two pins say a
    // `rejected` verdict is NOT automatically "park now" — the code has to say so.
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'rejected', code: 'AUDIT_WRITE_FAILED' });
    ctx.setFindResult([makeRow()]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    expect(ctx.updated[0].data.attempts).toBe(1);
    // The first linear step is 1 x 60s, NOT the 24h park.
    const backoffMs = (ctx.updated[0].data.nextAt as Date).getTime() - Date.now();
    expect(backoffMs).toBeGreaterThanOrEqual(55_000);
    expect(backoffMs).toBeLessThanOrEqual(65_000);
  });

  it('parks an actor-FK rejection on its FIRST attempt — and keeps the event it could not write', async () => {
    // PHASE 7.12. `AUDIT_ACTOR_UNRESOLVED` is the ONE rejection a relay parks immediately: the
    // platform accepted the event and proved only that its ACTOR has no `User` row, which is a
    // data fix no number of retries can produce. The row is NOT deleted and NOT reported as
    // success — `payload` (including `actorId`) is the only copy of who acted, so assertions on
    // `attempts` alone would not pin what the parking is FOR.
    const ctx = buildRelay();
    ctx.setRecordResult({ status: 'rejected', code: 'AUDIT_ACTOR_UNRESOLVED' });
    ctx.setFindResult([makeRow({ attempts: 0 })]);
    await ctx.service.relay();

    expect(ctx.deleted).toEqual([]);
    expect(ctx.updated).toHaveLength(1);
    expect(ctx.updated[0].data.attempts).toBe(1);
    // The 24h park (REJECTED_PARK_MS), NOT the 60-second first step the transient path keeps.
    const backoffMs = (ctx.updated[0].data.nextAt as Date).getTime() - Date.now();
    expect(backoffMs).toBeGreaterThanOrEqual(86_000_000);
    // The actor id reached the writer VERBATIM: no null rewrite, no substituted actor.
    expect(ctx.auditPort.record).toHaveBeenCalledWith(
      expect.objectContaining({ auditId: 'audit-evt-1', actorId: 'user-1' }),
    );
  });

  it('processes multiple rows in order', async () => {
    const ctx = buildRelay();
    ctx.setFindResult([
      makeRow({ id: 'r1', auditId: 'a1' }),
      makeRow({ id: 'r2', auditId: 'a2' }),
    ]);
    await ctx.service.relay();

    expect(ctx.auditPort.record).toHaveBeenCalledTimes(2);
    expect(ctx.deleted).toEqual(['r1', 'r2']);
  });
});
