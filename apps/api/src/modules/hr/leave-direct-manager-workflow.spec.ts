import 'reflect-metadata';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { LeaveService } from './leave/leave.service';
import { LeaveApprovalService } from './leave/leave-approval.service';
import { MissionService } from './mission/mission.service';
import { MissionApprovalService } from './mission/mission-approval.service';
import type { HrActor } from './hr-actor';

/**
 * The DIRECT-MANAGER approval workflow, pinned without a database.
 *
 * WHAT THIS FILE PROVES, with hand-built stubs (the same convention
 * `leave-approval.service.spec.ts` states: only the collaborator methods the behaviour under
 * test may depend on exist, so an unexpected second call is a failure rather than a silent
 * round-trip):
 *
 *   * `LeaveService.create` ROUTES a submitted request — the instance is opened by
 *     `LeaveApprovalService.routeToDirectManager`, never by the request aggregate itself;
 *   * routing is FAIL-CLOSED in both directions: no direct manager (or a manager edge pointing
 *     at the requester, which `findDirectManagerId` collapses to the same `null`) is a 409, and
 *     no unbound `LeavePolicyVersion` to hang the lazily provisioned `DIRECT_MANAGER`
 *     definition on is a 409 that names the missing publish act;
 *   * `LeaveService.cancel` closes the flow the request opened — a withdrawal never leaves an
 *     `ACTIVE` step orphaned against a request that no longer asks anything;
 *   * the pending queue is the UNION over EVERY personnel record linked to the login
 *     (`Employee.userId` is non-unique by design), for leave AND for mission;
 *   * `/team` reads are scoped to DIRECT REPORTS through the active manager edges — a
 *     non-manager resolves to an empty page, never to the register;
 *   * Mission's `DIRECT_MANAGER` step resolves `PRIMARY` from the reporting line, a missing
 *     manager fails the submission (a mission routed to nobody would sit `IN_APPROVAL`
 *     forever), and any OTHER role-only step keeps its existing refusal.
 */

const TENANT = 'tenant-a';
const ACTOR: HrActor = {
  tenantId: TENANT,
  userId: 'user-1',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: '10.0.0.7',
  userAgent: 'jest',
};

const REQUESTER_ID = 'emp-requester';
const MANAGER_ID = 'emp-manager';

const REQUEST_ROW = {
  id: 'leave-1',
  tenantId: TENANT,
  employeeId: REQUESTER_ID,
  leaveTypeId: 'type-1',
  startDate: new Date('2026-09-18T00:00:00.000Z'),
  endDate: new Date('2026-09-20T00:00:00.000Z'),
  reason: 'Family trip',
  status: 'PENDING',
  cancelledAt: null,
  createdAt: new Date('2026-09-10T08:00:00.000Z'),
  updatedAt: new Date('2026-09-10T08:00:00.000Z'),
  employee: { id: REQUESTER_ID, employeeCode: 'E-1' },
  leaveType: { id: 'type-1', code: 'ANNUAL', name: 'Annual', status: 'ACTIVE' },
};

// ---------------------------------------------------------------------------
// Leave: submission routes to the direct manager
// ---------------------------------------------------------------------------

describe('LeaveService.create — a submitted request is ROUTED, not merely stored', () => {
  function makeService(managerId: string | null = MANAGER_ID) {
    const leave = {
      findRequestById: jest.fn(),
      createRequest: jest.fn().mockResolvedValue(REQUEST_ROW),
      cancelRequest: jest.fn().mockResolvedValue({ ...REQUEST_ROW, status: 'CANCELLED' }),
      listRequestPage: jest.fn().mockResolvedValue([[], 0]),
      findTypeById: jest.fn().mockResolvedValue({ id: 'type-1', code: 'ANNUAL', status: 'ACTIVE' }),
      listTypePage: jest.fn().mockResolvedValue([[], 0]),
      findCountableRequests: jest.fn().mockResolvedValue([]),
    };
    const employees = {
      findById: jest.fn().mockResolvedValue({ id: REQUESTER_ID, status: 'ACTIVE' }),
      listByIdentityUserId: jest.fn().mockResolvedValue([]),
    };
    const employment = {
      findIntervalCoveringRange: jest.fn().mockResolvedValue(null),
      listEmployeeIdsByManager: jest.fn().mockResolvedValue([]),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const policies = {
      resolveEffective: jest.fn().mockResolvedValue({
        version: null,
        limits: [],
        undecidableLimits: [],
      }),
    };
    // A REAL LeaveApprovalService against fake repositories, so the assertion reads the call
    // the routing actually performs rather than a restated expectation.
    const approvalRepo = {
      findDefinitionByCode: jest.fn(),
      findFlowBindablePolicyVersion: jest.fn(),
      createDirectManagerFlow: jest.fn(),
      openInstance: jest.fn().mockResolvedValue({ id: 'inst-1' }),
      findLiveInstance: jest.fn().mockResolvedValue(null),
      listInstances: jest.fn().mockResolvedValue([]),
      listAwaitingSteps: jest.fn().mockResolvedValue([]),
      closeInstanceOnWithdrawal: jest.fn().mockResolvedValue(0),
    };
    const approvalEmployment = { findDirectManagerId: jest.fn().mockResolvedValue(managerId) };
    const approvals = new LeaveApprovalService(
      approvalRepo as never,
      leave as never,
      employees as never,
      approvalEmployment as never,
      audit as never
    );

    const service = new LeaveService(
      leave as never,
      employees as never,
      employment as never,
      audit as never,
      policies as never,
      approvals
    );
    return { service, leave, approvalRepo, approvalEmployment, audit };
  }

  const EXISTING_DEFINITION = {
    id: 'def-1',
    tenantId: TENANT,
    code: 'DIRECT_MANAGER',
    policyVersion: { versionLabel: '1405-01' },
    steps: [
      {
        id: 'stepdef-1',
        order: 1,
        name: 'تأیید مدیر مستقیم',
        approverRole: 'DIRECT_MANAGER',
        approverEmployeeId: null,
      },
    ],
  };

  it('opens a one-step ACTIVE flow resolved to the requester’s direct manager', async () => {
    const { service, approvalRepo, approvalEmployment } = makeService();
    approvalRepo.findDefinitionByCode.mockResolvedValue(EXISTING_DEFINITION);

    await service.create(ACTOR, {
      employeeId: REQUESTER_ID,
      leaveTypeId: 'type-1',
      startDate: '2026-09-18',
      endDate: '2026-09-20',
      reason: 'Family trip',
    });

    expect(approvalEmployment.findDirectManagerId).toHaveBeenCalledWith(TENANT, REQUESTER_ID);
    const open = approvalRepo.openInstance.mock.calls[0][0];
    expect(open.tenantId).toBe(TENANT);
    expect(open.leaveRequestId).toBe('leave-1');
    expect(open.approvalDefinitionId).toBe('def-1');
    expect(open.steps).toEqual([
      expect.objectContaining({
        approvalStepDefinitionId: 'stepdef-1',
        order: 1,
        resolvedApproverEmployeeId: MANAGER_ID,
        resolutionReason: 'PRIMARY',
        ruleVersionLabel: '1405-01',
      }),
    ]);
  });

  it('lazily provisions the DIRECT_MANAGER flow on an unbound policy version', async () => {
    const { service, approvalRepo } = makeService();
    approvalRepo.findDefinitionByCode.mockResolvedValue(null);
    approvalRepo.findFlowBindablePolicyVersion.mockResolvedValue({
      id: 'pv-1',
      versionLabel: 'v1',
    });
    approvalRepo.createDirectManagerFlow.mockResolvedValue({
      ...EXISTING_DEFINITION,
      policyVersion: { versionLabel: 'v1' },
    });

    await service.create(ACTOR, {
      employeeId: REQUESTER_ID,
      leaveTypeId: 'type-1',
      startDate: '2026-09-18',
      endDate: '2026-09-20',
      reason: 'Family trip',
    });

    expect(approvalRepo.createDirectManagerFlow).toHaveBeenCalledWith(TENANT, 'pv-1');
    expect(approvalRepo.openInstance).toHaveBeenCalled();
  });

  it('refuses with 409 when the requester has no direct manager (or the edge is self)', async () => {
    // `findDirectManagerId` collapses "no open interval", "no manager on it" and
    // "manager IS the requester" to the same `null` — fail-closed, no substitute person.
    const { service, approvalRepo } = makeService(null);

    await expect(
      service.create(ACTOR, {
        employeeId: REQUESTER_ID,
        leaveTypeId: 'type-1',
        startDate: '2026-09-18',
        endDate: '2026-09-20',
        reason: 'Family trip',
      })
    ).rejects.toBeInstanceOf(ConflictException);

    expect(approvalRepo.openInstance).not.toHaveBeenCalled();
  });

  it('refuses with 409 when no policy version can carry the flow', async () => {
    const { service, approvalRepo } = makeService();
    approvalRepo.findDefinitionByCode.mockResolvedValue(null);
    approvalRepo.findFlowBindablePolicyVersion.mockResolvedValue(null);

    await expect(
      service.create(ACTOR, {
        employeeId: REQUESTER_ID,
        leaveTypeId: 'type-1',
        startDate: '2026-09-18',
        endDate: '2026-09-20',
        reason: 'Family trip',
      })
    ).rejects.toThrow(/publish a leave policy/);

    expect(approvalRepo.createDirectManagerFlow).not.toHaveBeenCalled();
    expect(approvalRepo.openInstance).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Leave: withdrawal closes the flow
// ---------------------------------------------------------------------------

describe('LeaveService.cancel — a withdrawal ends the flow it opened', () => {
  it('calls closeOnWithdrawal after the row moves to CANCELLED', async () => {
    const leave = {
      findRequestById: jest.fn().mockResolvedValue(REQUEST_ROW),
      cancelRequest: jest
        .fn()
        .mockResolvedValue({ ...REQUEST_ROW, status: 'CANCELLED', cancelledAt: new Date() }),
    };
    const approvals = {
      routeToDirectManager: jest.fn(),
      closeOnWithdrawal: jest.fn().mockResolvedValue({ cancelledSteps: 1 }),
    };
    const service = new LeaveService(
      leave as never,
      { findById: jest.fn(), listByIdentityUserId: jest.fn() } as never,
      { findIntervalCoveringRange: jest.fn(), listEmployeeIdsByManager: jest.fn() } as never,
      { record: jest.fn().mockResolvedValue(undefined) } as never,
      { resolveEffective: jest.fn() } as never,
      approvals as never
    );

    await service.cancel(ACTOR, 'leave-1', { reason: 'No longer needed' });

    expect(approvals.closeOnWithdrawal).toHaveBeenCalledWith(ACTOR, 'leave-1', 'No longer needed');
  });
});

// ---------------------------------------------------------------------------
// Leave: the pending queue is the union over linked records; /team is reports
// ---------------------------------------------------------------------------

describe('LeaveApprovalService.listMyQueue — every linked record, not one', () => {
  it('unions the awaiting steps over ALL employees linked to the login', async () => {
    const approvalRepo = {
      listAwaitingSteps: jest.fn().mockResolvedValue([{ id: 'step-1' }]),
      findLiveInstance: jest.fn(),
      listInstances: jest.fn(),
    };
    const employees = {
      findByIdentityUserId: jest.fn(),
      listByIdentityUserId: jest
        .fn()
        .mockResolvedValue([
          { id: 'e-1', employeeCode: 'E-1' },
          { id: 'e-2', employeeCode: 'E-2' },
        ]),
    };
    const service = new LeaveApprovalService(
      approvalRepo as never,
      { findRequestById: jest.fn() } as never,
      employees as never,
      { findDirectManagerId: jest.fn() } as never,
      { record: jest.fn() } as never
    );

    const queue = await service.listMyQueue(ACTOR);

    expect(employees.listByIdentityUserId).toHaveBeenCalledWith(TENANT, 'user-1');
    expect(approvalRepo.listAwaitingSteps).toHaveBeenCalledWith(TENANT, ['e-1', 'e-2']);
    expect(queue).toEqual([{ id: 'step-1' }]);
  });

  it('answers an empty queue for a login with no linked record and for no userId', async () => {
    const approvalRepo = { listAwaitingSteps: jest.fn().mockResolvedValue([]) };
    const employees = { listByIdentityUserId: jest.fn().mockResolvedValue([]) };
    const service = new LeaveApprovalService(
      approvalRepo as never,
      { findRequestById: jest.fn() } as never,
      employees as never,
      { findDirectManagerId: jest.fn() } as never,
      { record: jest.fn() } as never
    );

    await expect(service.listMyQueue(ACTOR)).resolves.toEqual([]);
    await expect(service.listMyQueue({ ...ACTOR, userId: null })).resolves.toEqual([]);
  });
});

describe('LeaveService.listTeam — the scope is the reporting line, not a parameter', () => {
  function makeTeamService(reportIds: string[]) {
    const prisma = {
      leaveRequest: { findMany: jest.fn().mockResolvedValue([REQUEST_ROW]), count: jest.fn().mockResolvedValue(1) },
      $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
    };
    const employees = {
      listByIdentityUserId: jest
        .fn()
        .mockResolvedValue([{ id: 'e-mgr', employeeCode: 'E-M', status: 'ACTIVE' }]),
    };
    const employment = { listEmployeeIdsByManager: jest.fn().mockResolvedValue(reportIds) };
    // The REAL repository over the fake client, so the `where` the database would receive is
    // what is asserted — the same shape leave.service.spec.ts uses.
    const { LeaveRepository } = jest.requireActual<typeof import('./leave/leave.repository')>(
      './leave/leave.repository'
    );
    const service = new LeaveService(
      new LeaveRepository(prisma as never),
      employees as never,
      employment as never,
      { record: jest.fn() } as never,
      { resolveEffective: jest.fn() } as never,
      { routeToDirectManager: jest.fn(), closeOnWithdrawal: jest.fn() } as never
    );
    return { service, prisma, employees, employment };
  }

  it('constrains the page to the caller’s direct reports only', async () => {
    const { service, prisma, employment } = makeTeamService(['e-a', 'e-b']);

    const result = await service.listTeam(ACTOR, {});

    expect(employment.listEmployeeIdsByManager).toHaveBeenCalledWith(TENANT, ['e-mgr']);
    const where = prisma.leaveRequest.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.employeeId).toEqual({ in: ['e-a', 'e-b'] });
    expect(result.hasDirectReports).toBe(true);
    expect(result.total).toBe(1);
  });

  it('answers an empty page for a non-manager without touching the register', async () => {
    const { service, prisma } = makeTeamService([]);

    const result = await service.listTeam(ACTOR, {});

    expect(result.hasDirectReports).toBe(false);
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
  });

  it('fails closed without an authenticated userId', async () => {
    const { service, prisma } = makeTeamService(['e-a']);

    await expect(service.listTeam({ ...ACTOR, userId: null }, {})).rejects.toBeInstanceOf(
      ForbiddenException
    );
    expect(prisma.leaveRequest.findMany).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Mission: DIRECT_MANAGER resolves; other role-only steps still refuse
// ---------------------------------------------------------------------------

describe('MissionApprovalService.prepareInstanceSteps — DIRECT_MANAGER is the one resolved role', () => {
  function makeApprovalService(managerId: string | null) {
    const employment = { findDirectManagerId: jest.fn().mockResolvedValue(managerId) };
    const service = new MissionApprovalService(
      { listActiveStepsForApprover: jest.fn() } as never,
      { listEffectiveSubstitutions: jest.fn().mockResolvedValue([]) } as never,
      { findRequestById: jest.fn() } as never,
      { findByIdentityUserId: jest.fn(), listByIdentityUserId: jest.fn() } as never,
      employment as never,
      { record: jest.fn() } as never,
      { notifySubmitted: jest.fn() } as never
    );
    return { service, employment };
  }

  const range = {
    startDate: new Date('2026-10-01T00:00:00.000Z'),
    endDate: new Date('2026-10-02T00:00:00.000Z'),
  };

  function definitionWith(steps: unknown[]) {
    return { id: 'def-1', tenantId: TENANT, steps } as never;
  }

  it('resolves DIRECT_MANAGER to the requester’s manager as PRIMARY', async () => {
    const { service, employment } = makeApprovalService(MANAGER_ID);
    const definition = definitionWith([
      { id: 'sd-1', order: 1, approverEmployeeId: null, approverRole: 'DIRECT_MANAGER' },
    ]);

    const steps = await service.prepareInstanceSteps(TENANT, definition, REQUESTER_ID, range);

    expect(employment.findDirectManagerId).toHaveBeenCalledWith(TENANT, REQUESTER_ID);
    expect(steps).toEqual([
      expect.objectContaining({
        approvalStepDefinitionId: 'sd-1',
        order: 1,
        resolvedApproverEmployeeId: MANAGER_ID,
        resolutionReason: 'PRIMARY',
      }),
    ]);
  });

  it('fails the submission with 409 when no direct manager exists — never an unroutable request', async () => {
    const { service } = makeApprovalService(null);
    const definition = definitionWith([
      { id: 'sd-1', order: 1, approverEmployeeId: null, approverRole: 'DIRECT_MANAGER' },
    ]);

    await expect(
      service.prepareInstanceSteps(TENANT, definition, REQUESTER_ID, range)
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps a concrete approverEmployeeId unchanged', async () => {
    const { service, employment } = makeApprovalService(MANAGER_ID);
    const definition = definitionWith([
      { id: 'sd-1', order: 1, approverEmployeeId: 'emp-named', approverRole: null },
    ]);

    const steps = await service.prepareInstanceSteps(TENANT, definition, REQUESTER_ID, range);

    expect(steps).toEqual([
      expect.objectContaining({
        resolvedApproverEmployeeId: 'emp-named',
        resolutionReason: 'PRIMARY',
      }),
    ]);
    // No role to resolve, so the reporting line was never consulted.
    expect(employment.findDirectManagerId).not.toHaveBeenCalled();
  });

  it('still refuses any OTHER role-only step', async () => {
    const { service } = makeApprovalService(MANAGER_ID);
    const definition = definitionWith([
      { id: 'sd-1', order: 1, approverEmployeeId: null, approverRole: 'HR_MANAGER' },
    ]);

    await expect(
      service.prepareInstanceSteps(TENANT, definition, REQUESTER_ID, range)
    ).rejects.toThrow(/Role-based approver resolution is not available for Mission/);
  });
});

describe('MissionApprovalService.listPendingApprovals — the union over linked records', () => {
  it('queries every linked employee id and merges the requests', async () => {
    const approvalRepo = {
      listActiveStepsForApprover: jest
        .fn()
        .mockResolvedValueOnce([{ instance: { missionRequestId: 'mr-1' } }])
        .mockResolvedValueOnce([{ instance: { missionRequestId: 'mr-2' } }]),
    };
    const employees = {
      listByIdentityUserId: jest
        .fn()
        .mockResolvedValue([
          { id: 'e-1', employeeCode: 'E-1' },
          { id: 'e-2', employeeCode: 'E-2' },
        ]),
    };
    const missionRepo = {
      findRequestById: jest
        .fn()
        .mockImplementation(async (_t: string, id: string) => ({
          id,
          status: 'IN_APPROVAL',
          employeeId: 'emp-x',
          durationMode: 'FULL_DAY',
          locationType: 'ONSITE',
          engagementType: 'CLIENT',
          startDate: new Date('2026-10-01T00:00:00.000Z'),
          endDate: new Date('2026-10-01T00:00:00.000Z'),
          startTime: null,
          endTime: null,
          destination: null,
          description: null,
          createdAt: new Date('2026-09-01T00:00:00.000Z'),
          updatedAt: new Date('2026-09-01T00:00:00.000Z'),
        })),
    };
    const service = new MissionApprovalService(
      approvalRepo as never,
      { listEffectiveSubstitutions: jest.fn() } as never,
      missionRepo as never,
      employees as never,
      { findDirectManagerId: jest.fn() } as never,
      { record: jest.fn() } as never,
      {} as never
    );

    const result = await service.listPendingApprovals(ACTOR);

    expect(approvalRepo.listActiveStepsForApprover).toHaveBeenCalledWith(TENANT, 'e-1');
    expect(approvalRepo.listActiveStepsForApprover).toHaveBeenCalledWith(TENANT, 'e-2');
    expect(result.map((r) => r.id).sort()).toEqual(['mr-1', 'mr-2']);
  });
});

describe('MissionService.listTeam — the same reporting-line scope for missions', () => {
  function makeMissionTeamService(reportIds: string[]) {
    const prisma = {
      missionRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'mr-1',
            status: 'IN_APPROVAL',
            submittedRevision: 1,
            employeeId: 'e-a',
            employee: { id: 'e-a', employeeCode: 'E-A' },
            durationMode: 'FULL_DAY',
            locationType: 'ONSITE',
            engagementType: 'CLIENT',
            startDate: new Date('2026-10-01T00:00:00.000Z'),
            endDate: new Date('2026-10-01T00:00:00.000Z'),
            startTime: null,
            endTime: null,
            destination: null,
            description: null,
            correctionReason: null,
            rejectionReason: null,
            optionSelections: [],
            approvalInstances: [],
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
      $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
    };
    const employees = {
      listByIdentityUserId: jest
        .fn()
        .mockResolvedValue([{ id: 'e-mgr', employeeCode: 'E-M', status: 'ACTIVE' }]),
    };
    const employment = { listEmployeeIdsByManager: jest.fn().mockResolvedValue(reportIds) };
    const { MissionRepository } = jest.requireActual<typeof import('./mission/mission.repository')>(
      './mission/mission.repository'
    );
    const service = new MissionService(
      new MissionRepository(prisma as never),
      {} as never,
      {} as never,
      {} as never,
      employees as never,
      employment as never,
      { record: jest.fn() } as never,
      {} as never
    );
    return { service, prisma, employment };
  }

  it('constrains the page to the caller’s direct reports only', async () => {
    const { service, prisma, employment } = makeMissionTeamService(['e-a']);

    const result = await service.listTeam(ACTOR, {});

    expect(employment.listEmployeeIdsByManager).toHaveBeenCalledWith(TENANT, ['e-mgr']);
    const where = prisma.missionRequest.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(TENANT);
    expect(where.employeeId).toEqual({ in: ['e-a'] });
    expect(result.hasDirectReports).toBe(true);
    expect(result.total).toBe(1);
  });

  it('answers an empty page for a non-manager without touching the register', async () => {
    const { service, prisma } = makeMissionTeamService([]);

    const result = await service.listTeam(ACTOR, {});

    expect(result.hasDirectReports).toBe(false);
    expect(result.items).toEqual([]);
    expect(prisma.missionRequest.findMany).not.toHaveBeenCalled();
  });
});
