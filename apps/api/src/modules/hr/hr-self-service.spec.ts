import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { LeaveService } from './leave/leave.service';
import { LeaveRepository } from './leave/leave.repository';
import { MissionService } from './mission/mission.service';
import { MissionRepository } from './mission/mission.repository';
import { HrActor } from './hr-actor';

/**
 * Self-service leave and mission — `GET /hr/leave-requests/me`,
 * `GET /hr/leave-requests/me/balance`, `GET /hr/missions/me`.
 *
 * THE BOUNDARY THESE PIN: the subject is ALWAYS resolved server-side — every
 * Employee of this tenant whose `userId` is the actor's (a `findMany`, because
 * `Employee.userId` is non-unique by design) — and every read is constrained to
 * those ids and this tenant. A missing `userId` is a 403; an unlinked account is
 * `linked: false` with zero reads against the register. `balanceMine` computes the
 * entitlement position through the SAME runtime engine a submission is judged by.
 */

const TENANT = 'tenant-a';
const EMPLOYEE_ID = '6f1c2f2a-0f0e-4a1c-9c1e-8f2b1d3a4c5e';
const OTHER_EMPLOYEE_ID = 'aaaaaaaa-1111-2222-3333-444455556666';

const ACTOR: HrActor = {
  tenantId: TENANT,
  userId: 'user-1',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: '10.0.0.7',
  userAgent: 'jest',
};

const LINKED = [
  { id: EMPLOYEE_ID, employeeCode: 'E-1', status: 'ACTIVE' },
  { id: OTHER_EMPLOYEE_ID, employeeCode: 'E-2', status: 'TERMINATED' },
];

describe('LeaveService self-service', () => {
  function makeService() {
    const prisma = {
      leaveRequest: { findMany: jest.fn(), count: jest.fn() },
      leaveType: { findMany: jest.fn(), count: jest.fn() },
      $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
    };
    const employees = { listByIdentityUserId: jest.fn() };
    const employment = { findIntervalCoveringRange: jest.fn() };
    const policies = { resolveEffective: jest.fn() };
    const service = new LeaveService(
      new LeaveRepository(prisma as never),
      employees as never,
      employment as never,
      { record: jest.fn() } as never,
      policies as never,
      // The approval workflow is not exercised by these reads; the stub is inert.
      { routeToDirectManager: jest.fn(), closeOnWithdrawal: jest.fn() } as never
    );
    return { service, prisma, employees, employment, policies };
  }

  it('listMine fails closed without an authenticated userId', async () => {
    const { service, prisma, employees } = makeService();
    const anonymous: HrActor = { ...ACTOR, userId: null };

    await expect(service.listMine(anonymous, {})).rejects.toBeInstanceOf(ForbiddenException);
    expect(employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
  });

  it('listMine reports linked:false and reads nothing for an unlinked account', async () => {
    const { service, prisma, employees } = makeService();
    employees.listByIdentityUserId.mockResolvedValue([]);

    const result = await service.listMine(ACTOR, {});

    expect(result).toMatchObject({ linked: false, items: [], total: 0 });
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
    expect(employees.listByIdentityUserId).toHaveBeenCalledWith(TENANT, 'user-1');
  });

  it('listMine constrains the page to EVERY linked employee id of this tenant', async () => {
    const { service, prisma, employees } = makeService();
    employees.listByIdentityUserId.mockResolvedValue(LINKED);
    prisma.leaveRequest.findMany.mockResolvedValue([]);
    prisma.leaveRequest.count.mockResolvedValue(0);

    const result = await service.listMine(ACTOR, {});

    expect(result.linked).toBe(true);
    const where = prisma.leaveRequest.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.employeeId).toEqual({ in: [EMPLOYEE_ID, OTHER_EMPLOYEE_ID] });
    expect(prisma.leaveRequest.count.mock.calls[0][0].where.employeeId).toEqual({
      in: [EMPLOYEE_ID, OTHER_EMPLOYEE_ID],
    });
  });

  it('balanceMine evaluates every ACTIVE type per linked employee through the runtime engine', async () => {
    const { service, prisma, employees, employment, policies } = makeService();
    employees.listByIdentityUserId.mockResolvedValue([
      { id: EMPLOYEE_ID, employeeCode: 'E-1', status: 'ACTIVE' },
    ]);
    employment.findIntervalCoveringRange.mockResolvedValue('FULL_TIME');
    prisma.leaveType.findMany.mockResolvedValue([
      { id: 'lt-1', code: 'ANNUAL', name: 'استحقاقی', status: 'ACTIVE' },
    ]);
    prisma.leaveType.count.mockResolvedValue(1);
    policies.resolveEffective.mockResolvedValue({
      version: { id: 'pv-1' },
      limits: [
        {
          id: 'lim-1',
          policyVersionId: 'pv-1',
          leaveTypeId: 'lt-1',
          employmentType: null,
          maximum: 26,
          countingBasis: 'DAY_COUNT',
          consumesStates: ['APPROVED'],
          windowStart: new Date('2026-03-21T00:00:00.000Z'),
          windowEnd: new Date('2027-03-20T00:00:00.000Z'),
        },
      ],
      undecidableLimits: [],
      policy: { id: 'p-1' },
      historical: false,
    });
    prisma.leaveRequest.findMany.mockResolvedValue([
      { id: 'r-1', startDate: new Date('2026-06-01'), endDate: new Date('2026-06-03'), status: 'APPROVED' },
      { id: 'r-2', startDate: new Date('2026-07-01'), endDate: new Date('2026-07-01'), status: 'APPROVED' },
    ]);

    const result = await service.balanceMine(ACTOR);

    expect(result.linked).toBe(true);
    expect(result.balances).toHaveLength(1);
    const balance = result.balances[0];
    expect(balance.governed).toBe(true);
    expect(balance.leaveType).toMatchObject({ id: 'lt-1', code: 'ANNUAL' });
    const limit = balance.limits[0] as {
      decidable: boolean;
      maximum: number;
      consumed: number;
      remaining: number;
    };
    // 3 days + 1 day = 4 of 26, remaining 22 — the engine's own arithmetic.
    expect(limit.decidable).toBe(true);
    expect(limit.maximum).toBe(26);
    expect(limit.consumed).toBe(4);
    expect(limit.remaining).toBe(22);
    // The count was scoped to THE PERSON — the engine asked for the employee's rows.
    expect(prisma.leaveRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT, employeeId: EMPLOYEE_ID }),
      })
    );
  });

  it('balanceMine reports governed:false for a type no published policy covers', async () => {
    const { service, prisma, employees, employment, policies } = makeService();
    employees.listByIdentityUserId.mockResolvedValue([
      { id: EMPLOYEE_ID, employeeCode: 'E-1', status: 'ACTIVE' },
    ]);
    employment.findIntervalCoveringRange.mockResolvedValue(null);
    prisma.leaveType.findMany.mockResolvedValue([
      { id: 'lt-9', code: 'UNPAID', name: 'بدون حقوق', status: 'ACTIVE' },
    ]);
    prisma.leaveType.count.mockResolvedValue(1);
    policies.resolveEffective.mockResolvedValue({
      version: null,
      limits: [],
      undecidableLimits: [],
      policy: null,
      historical: false,
    });

    const result = await service.balanceMine(ACTOR);

    expect(result.balances[0].governed).toBe(false);
    expect(result.balances[0].limits).toEqual([]);
  });

  it('balanceMine fails closed without userId and on an unlinked account', async () => {
    const { service, prisma, employees } = makeService();

    await expect(
      service.balanceMine({ ...ACTOR, userId: null })
    ).rejects.toBeInstanceOf(ForbiddenException);

    employees.listByIdentityUserId.mockResolvedValue([]);
    const result = await service.balanceMine(ACTOR);
    expect(result).toMatchObject({ linked: false, balances: [] });
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
  });
});

describe('MissionService.listMine — the self scope is resolved, never supplied', () => {
  function makeService() {
    const prisma = {
      missionRequest: { findMany: jest.fn(), count: jest.fn() },
      $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
    };
    const employees = { listByIdentityUserId: jest.fn() };
    const service = new MissionService(
      new MissionRepository(prisma as never),
      {} as never,
      {} as never,
      {} as never,
      employees as never,
      { listEmployeeIdsByManager: jest.fn().mockResolvedValue([]) } as never,
      { record: jest.fn() } as never,
      {} as never
    );
    return { service, prisma, employees };
  }

  it('fails closed without an authenticated userId', async () => {
    const { service, prisma, employees } = makeService();

    await expect(
      service.listMine({ ...ACTOR, userId: null }, {})
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(prisma.missionRequest.findMany).not.toHaveBeenCalled();
  });

  it('reports linked:false for an unlinked account without touching the register', async () => {
    const { service, prisma, employees } = makeService();
    employees.listByIdentityUserId.mockResolvedValue([]);

    const result = await service.listMine(ACTOR, {});

    expect(result).toMatchObject({ linked: false, items: [], total: 0 });
    expect(prisma.missionRequest.findMany).not.toHaveBeenCalled();
  });

  it('constrains the page to every linked employee id of this tenant', async () => {
    const { service, prisma, employees } = makeService();
    employees.listByIdentityUserId.mockResolvedValue(LINKED);
    prisma.missionRequest.findMany.mockResolvedValue([]);
    prisma.missionRequest.count.mockResolvedValue(0);

    const result = await service.listMine(ACTOR, {});

    expect(result.linked).toBe(true);
    const where = prisma.missionRequest.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.employeeId).toEqual({ in: [EMPLOYEE_ID, OTHER_EMPLOYEE_ID] });
    expect(prisma.missionRequest.count.mock.calls[0][0].where.employeeId).toEqual({
      in: [EMPLOYEE_ID, OTHER_EMPLOYEE_ID],
    });
  });
});
