import { ConflictException } from '@nestjs/common';
import { LeaveService } from './leave.service';
import { LeaveRepository } from './leave.repository';
import type { HrActor } from '../hr-actor';

/**
 * Phase RT-2.1.1: the Real-Time fan-out contract for the leave request cycle.
 *
 * These specs pin WHO receives a frame and WHEN: post-commit only, audience
 * resolved from the flow's own rows, actor excluded, userIds deduped, and NO
 * frame at all when the write or the routing fails.
 */

const TENANT = 'tenant-1';
const EMPLOYEE_ID = 'emp-1';
const MANAGER_EMPLOYEE_ID = 'emp-mgr';
const MANAGER_USER_ID = 'user-mgr';
const ACTOR: HrActor = { tenantId: TENANT, userId: 'user-1', permissions: [] } as never;

const pendingRow = {
  id: 'leave-1', tenantId: TENANT, employeeId: EMPLOYEE_ID, leaveTypeId: 'type-1',
  startDate: new Date('2026-10-01T00:00:00.000Z'), endDate: new Date('2026-10-03T00:00:00.000Z'),
  reason: 'trip', status: 'PENDING', cancelledAt: null,
  createdAt: new Date('2026-10-01T00:00:00.000Z'), updatedAt: new Date('2026-10-01T00:00:00.000Z'),
  employee: { id: EMPLOYEE_ID, employeeCode: 'E-1' },
  leaveType: { id: 'type-1', code: 'A', name: 'Annual', status: 'ACTIVE' },
};

function makeService() {
  const prisma = {
    leaveRequest: { create: jest.fn(), findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    leaveType: { findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
  };
  const employees = { findById: jest.fn() };
  const employment = {
    findIntervalCoveringRange: jest.fn().mockResolvedValue(null),
    findDirectManagerId: jest.fn().mockResolvedValue(MANAGER_EMPLOYEE_ID),
  };
  const audit = { record: jest.fn() };
  const policies = { resolveEffective: jest.fn().mockResolvedValue({ version: null, limits: [], undecidableLimits: [] }) };
  const approvals = { routeToDirectManager: jest.fn().mockResolvedValue(undefined), closeOnWithdrawal: jest.fn().mockResolvedValue(null) };
  const approvalRepo = { findLiveInstance: jest.fn().mockResolvedValue(null) };
  const registry = { publishToUsers: jest.fn().mockReturnValue(0) };

  const service = new LeaveService(
    new LeaveRepository(prisma as never),
    employees as never,
    employment as never,
    audit as never,
    policies as never,
    approvals as never,
    approvalRepo as never,
    registry as never,
  );
  return { service, prisma, employees, employment, approvals, approvalRepo, registry };
}

describe('leave fan-out — request.created on submit', () => {
  it('publishes request.created to the routed manager after the flow opens', async () => {
    const { service, prisma, employees, registry } = makeService();
    employees.findById
      .mockResolvedValueOnce({ id: EMPLOYEE_ID, status: 'ACTIVE' })
      .mockResolvedValueOnce({ id: MANAGER_EMPLOYEE_ID, userId: MANAGER_USER_ID });
    prisma.leaveType.findFirst.mockResolvedValue({ id: 'type-1', code: 'A', name: 'Annual', status: 'ACTIVE' });
    prisma.leaveRequest.create.mockResolvedValue(pendingRow);

    await service.create(ACTOR, { employeeId: EMPLOYEE_ID, leaveTypeId: 'type-1', startDate: '2026-10-01', endDate: '2026-10-03', reason: 'trip' });

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers).toHaveBeenCalledWith(
      [MANAGER_USER_ID],
      'request.created',
      { id: 'leave-1', kind: 'leave', status: 'PENDING', v: expect.any(String) },
    );
  });

  it('publishes nothing when routing fails (no frame for a flow that never opened)', async () => {
    const { service, prisma, employees, approvals, registry } = makeService();
    employees.findById.mockResolvedValue({ id: EMPLOYEE_ID, status: 'ACTIVE' });
    prisma.leaveType.findFirst.mockResolvedValue({ id: 'type-1', code: 'A', name: 'Annual', status: 'ACTIVE' });
    prisma.leaveRequest.create.mockResolvedValue(pendingRow);
    approvals.routeToDirectManager.mockRejectedValue(new ConflictException('no manager'));

    await expect(
      service.create(ACTOR, { employeeId: EMPLOYEE_ID, leaveTypeId: 'type-1', startDate: '2026-10-01', endDate: '2026-10-03', reason: 'trip' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('leave fan-out — request.status_changed on cancel', () => {
  it('reads the still-open approvers BEFORE the flow closes, dedupes, and excludes the actor', async () => {
    const { service, prisma, employees, approvals, approvalRepo, registry } = makeService();
    employees.findById
      .mockResolvedValueOnce({ id: EMPLOYEE_ID, userId: 'user-owner' }) // the requester
      .mockResolvedValueOnce({ id: MANAGER_EMPLOYEE_ID, userId: MANAGER_USER_ID })
      .mockResolvedValueOnce({ id: 'emp-b', userId: 'user-1' }); // actor — must be filtered out
    prisma.leaveRequest.findFirst.mockResolvedValue(pendingRow);
    prisma.leaveRequest.update.mockResolvedValue({ ...pendingRow, status: 'CANCELLED', cancelledAt: new Date() });
    approvalRepo.findLiveInstance.mockResolvedValue({
      steps: [
        { order: 1, status: 'ACTIVE', resolvedApproverEmployeeId: MANAGER_EMPLOYEE_ID },
        { order: 2, status: 'PENDING', resolvedApproverEmployeeId: 'emp-b' },
        { order: 3, status: 'CANCELLED', resolvedApproverEmployeeId: 'emp-old' }, // closed — excluded
      ],
    });

    await service.cancel(ACTOR, 'leave-1', { reason: 'plans changed' });

    // Audience is resolved BEFORE the flow closes: `findLiveInstance`'s call
    // order index must precede `closeOnWithdrawal`'s.
    const readOrder = approvalRepo.findLiveInstance.mock.invocationCallOrder[0];
    const closeOrder = approvals.closeOnWithdrawal.mock.invocationCallOrder[0];
    expect(readOrder).toBeLessThan(closeOrder);
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0];
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'leave-1', kind: 'leave', status: 'CANCELLED', v: expect.any(String) });
    expect(new Set(users).size).toBe(users.length); // deduped
    expect(users).toContain('user-owner');
    expect(users).toContain(MANAGER_USER_ID);
    expect(users).not.toContain('user-1'); // actor excluded
    expect(users).not.toContain('emp-old');
  });
});
