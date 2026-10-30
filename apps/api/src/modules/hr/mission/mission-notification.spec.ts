import { ConflictException, ForbiddenException } from '@nestjs/common';
import { MissionService } from './mission.service';
import { MissionApprovalService } from './mission-approval.service';
import { HrNotificationGateway } from '../hr-notification.gateway';
import type { MissionRepository } from './mission.repository';
import type { MissionApprovalRepository } from './mission-approval.repository';
import type { MissionPolicyService } from './mission-policy.service';
import type { EmployeeRepository } from '../employees/employees.repository';
import type { EmploymentRepository } from '../employment/employment.repository';
import type { LeaveApprovalRepository } from '../leave/leave-approval.repository';
import type { HrAuditGateway } from '../hr-audit.gateway';
import type { HrActor } from '../hr-actor';

/**
 * Phase 7.24 B-724-3 / F-724-03: a COMMITTED mission transition reaches the Notification
 * Centre.
 *
 * WHAT THIS PROVES, AND WHAT IT CANNOT
 * ------------------------------------
 * The REAL `MissionService`, the REAL `MissionApprovalService` and the REAL
 * `HrNotificationGateway` run against fake repositories and a fake `createForUser`, so
 * what is exercised is the production wiring: transition → committed write → employee →
 * linked login → gateway → Core's creation input. It cannot prove that Postgres stored the
 * row or that the socket frame reached a browser — that needs the live harness — but it
 * does prove the mapping the defect was about, and it fails the moment any path stops
 * creating the row.
 *
 * THE CONTRACT, PATH BY PATH (the recipients are the SAME list the transport payload
 * publishes as `recipientEmployeeIds`, so both surfaces name the same people):
 *
 *   mission.submitted      → every approver the instance resolved
 *   mission.resubmitted    → every approver of the NEW instance
 *   mission.approved       → the requester, on the automatic path and a decision alike
 *   mission.rejected       → the requester, carrying the stated reason
 *   mission.correction     → the requester, carrying the stated reason
 *   mission.next_approver  → the next step's resolved approver
 *
 * A transition that failed or rolled back announces NOTHING (creation happens after the
 * durable write), a recipient with no linked login contributes nobody, and one transition
 * creates at most one row per person.
 */

const TENANT = 't1';
const REQUEST = 'mr-1';
const OWNER_EMPLOYEE = 'e-owner';
const APPROVER_EMPLOYEE = 'e-approver';
const SECOND_APPROVER_EMPLOYEE = 'e-second';
const OWNER_USER = 'u-owner';
const APPROVER_USER = 'u-approver';
const SECOND_APPROVER_USER = 'u-second';

const ownerActor: HrActor = {
  tenantId: TENANT,
  userId: OWNER_USER,
  requestId: 'r1',
  correlationId: 'c1',
  ip: '127.0.0.1',
  userAgent: 'jest',
};
const approverActor: HrActor = { ...ownerActor, userId: APPROVER_USER };

function option(id: string, code: string, groupId: string) {
  return {
    id,
    code,
    label: code,
    active: true,
    sortOrder: 0,
    optionGroupId: groupId,
    tenantId: TENANT,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

const groups = [
  {
    id: 'g-duration',
    code: 'DURATION',
    label: 'Duration',
    required: true,
    active: true,
    sortOrder: 0,
    options: [option('o-daily', 'DAILY', 'g-duration')],
  },
  {
    id: 'g-location',
    code: 'LOCATION',
    label: 'Location',
    required: true,
    active: true,
    sortOrder: 1,
    options: [option('o-in-city', 'IN_CITY', 'g-location')],
  },
  {
    id: 'g-engagement',
    code: 'ENGAGEMENT',
    label: 'Engagement',
    required: true,
    active: true,
    sortOrder: 2,
    options: [option('o-non-project', 'NON_PROJECT', 'g-engagement')],
  },
];

const selections = [
  { optionGroupId: 'g-duration', missionOptionId: 'o-daily' },
  { optionGroupId: 'g-location', missionOptionId: 'o-in-city' },
  { optionGroupId: 'g-engagement', missionOptionId: 'o-non-project' },
];

/** A mission request row as the repositories hand it over. */
function request(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST,
    tenantId: TENANT,
    employeeId: OWNER_EMPLOYEE,
    status: 'DRAFT',
    submittedRevision: 0,
    durationMode: 'DAILY',
    locationType: 'IN_CITY',
    engagementType: 'NON_PROJECT',
    startDate: new Date('2026-10-01T00:00:00.000Z'),
    endDate: new Date('2026-10-02T00:00:00.000Z'),
    startTime: null,
    endTime: null,
    destination: null,
    description: null,
    correctionReason: null,
    rejectionReason: null,
    employee: { id: OWNER_EMPLOYEE, employeeCode: 'E-OWNER', userId: OWNER_USER },
    optionSelections: selections,
    approvalInstances: [] as unknown[],
    createdAt: new Date('2026-09-30T08:00:00.000Z'),
    updatedAt: new Date('2026-09-30T08:00:00.000Z'),
    ...overrides,
  };
}

interface DirectoryEntry {
  id: string;
  employeeCode: string;
  userId: string | null;
}

/** The personnel records this test's tenant can see, keyed by employee id. */
function directory(overrides: Record<string, DirectoryEntry | null> = {}) {
  const entries: Record<string, DirectoryEntry | null> = {
    [OWNER_EMPLOYEE]: { id: OWNER_EMPLOYEE, employeeCode: 'E-OWNER', userId: OWNER_USER },
    [APPROVER_EMPLOYEE]: { id: APPROVER_EMPLOYEE, employeeCode: 'E-APP', userId: APPROVER_USER },
    [SECOND_APPROVER_EMPLOYEE]: {
      id: SECOND_APPROVER_EMPLOYEE,
      employeeCode: 'E-SEC',
      userId: SECOND_APPROVER_USER,
    },
    ...overrides,
  };

  return {
    findById: jest.fn(async (_tenantId: string, id: string) => entries[id] ?? null),
    findByIdentityUserId: jest.fn(
      async (_tenantId: string, userId: string) =>
        Object.values(entries).find((entry) => entry?.userId === userId) ?? null
    ),
  };
}

interface CreateRow {
  userId: string;
  tenantId?: string | null;
  type: string;
  title: string;
  body: string;
  sourceType?: string | null;
  sourceId?: string | null;
}

/** The real notification boundary over a fake Core creation path. */
function makeCore() {
  const publisher = { publish: jest.fn().mockResolvedValue(undefined) };
  const createForUser = jest
    .fn()
    .mockImplementation(async (input: CreateRow) => ({ id: `n-${input.userId}`, ...input }));

  const notifications = new HrNotificationGateway(
    publisher as unknown as ConstructorParameters<typeof HrNotificationGateway>[0],
    { createForUser } as unknown as ConstructorParameters<typeof HrNotificationGateway>[1]
  );

  return {
    notifications,
    createForUser,
    publisher,
    /** Every notification row Core was asked to create, in call order. */
    rows: () => createForUser.mock.calls.map((call: unknown[]) => call[0] as CreateRow),
  };
}

/** The Mission request surface: a real `MissionService` over fake repositories. */
function makeMissionService(
  options: {
    employees?: ReturnType<typeof directory>;
    decision?: Record<string, unknown>;
    approverEmployeeIds?: readonly string[];
  } = {}
) {
  const core = makeCore();
  const employees = options.employees ?? directory();
  const approverEmployeeIds = options.approverEmployeeIds ?? [APPROVER_EMPLOYEE];
  const instanceSteps = approverEmployeeIds.map((employeeId, index) => ({
    order: index + 1,
    status: 'ACTIVE',
    resolvedApproverEmployeeId: employeeId,
    resolutionReason: 'PRIMARY',
  }));

  const missionRepo = {
    listOptionGroupPage: jest.fn().mockResolvedValue([groups, 3]),
    replaceOptionSelections: jest.fn().mockResolvedValue(undefined),
    findRequestById: jest.fn().mockResolvedValue(request()),
    updateRequest: jest.fn().mockResolvedValue(request()),
    markSubmitted: jest.fn().mockResolvedValue(request({ status: 'SUBMITTED' })),
    markInApprovalDurable: jest.fn().mockResolvedValue(undefined),
    submitAndAutoApprove: jest.fn().mockResolvedValue(undefined),
    submitAndAutoReject: jest.fn().mockResolvedValue(undefined),
  };
  const approvalRepo = {
    findDefinitionById: jest.fn().mockResolvedValue({
      id: 'def-1',
      tenantId: TENANT,
      name: 'Sequential',
      routingMode: 'SEQUENTIAL',
      parallelCompletionMode: 'ALL_REQUIRED',
      selfApprovalMode: 'NOT_ALLOWED',
      steps: [
        {
          id: 'sd-1',
          order: 1,
          name: 'Manager',
          approverEmployeeId: APPROVER_EMPLOYEE,
          approverRole: null,
          required: true,
        },
      ],
    }),
    supersedeInstance: jest.fn().mockResolvedValue(undefined),
    findLiveInstance: jest.fn().mockResolvedValue(null),
    openInstance: jest.fn().mockResolvedValue({
      id: 'inst-1',
      tenantId: TENANT,
      missionRequestId: REQUEST,
      sequenceNumber: 1,
      status: 'ACTIVE',
      routingMode: 'SEQUENTIAL',
      steps: instanceSteps,
    }),
  };
  const approvals = {
    // The instance is what `openInstance` returns; this only has to satisfy the call.
    prepareInstanceSteps: jest.fn().mockResolvedValue(
      approverEmployeeIds.map((employeeId, index) => ({
        approvalStepDefinitionId: `sd-${index + 1}`,
        order: index + 1,
        resolvedApproverEmployeeId: employeeId,
        resolutionReason: 'PRIMARY',
        resolutionSignal: null,
      }))
    ),
  };
  const policy = {
    resolveDecision: jest.fn().mockResolvedValue(
      options.decision ?? {
        kind: 'REQUIRED_APPROVAL',
        approvalDefinitionId: 'def-1',
        versionLabel: 'v1',
      }
    ),
  };
  const employment = {
    listEmployeeIdsByManager: jest.fn().mockResolvedValue([]),
    findDirectManagerId: jest.fn().mockResolvedValue(null),
  };
  const audit = {
    record: jest.fn().mockResolvedValue(undefined),
    buildOutboxPayload: jest.fn().mockReturnValue({ tenantId: TENANT, auditId: 'a1', payload: {} }),
  };

  const service = new MissionService(
    missionRepo as unknown as MissionRepository,
    approvalRepo as unknown as MissionApprovalRepository,
    approvals as unknown as MissionApprovalService,
    policy as unknown as MissionPolicyService,
    employees as unknown as EmployeeRepository,
    employment as unknown as EmploymentRepository,
    audit as unknown as HrAuditGateway,
    core.notifications
  );

  return { service, core, missionRepo, approvalRepo, policy, employees };
}

describe('submit / resubmit — the approver is told in the Notification Centre', () => {
  it('creates one row for the resolved approver, addressed to the request', async () => {
    const { service, core, missionRepo } = makeMissionService();
    missionRepo.findRequestById
      .mockResolvedValueOnce(request())
      .mockResolvedValue(request({ status: 'IN_APPROVAL' }));

    await service.submit(ownerActor, REQUEST);

    expect(core.rows()).toMatchObject([
      {
        userId: APPROVER_USER,
        tenantId: TENANT,
        type: 'INFORMATION',
        title: 'درخواست مأموریت در انتظار تأیید شما',
        sourceType: 'hr.mission',
        sourceId: REQUEST,
      },
    ]);
  });

  it('tells each approver once, even when two steps resolve to the same person', async () => {
    const { service, core, missionRepo } = makeMissionService({
      approverEmployeeIds: [APPROVER_EMPLOYEE, SECOND_APPROVER_EMPLOYEE, APPROVER_EMPLOYEE],
    });
    missionRepo.findRequestById
      .mockResolvedValueOnce(request())
      .mockResolvedValue(request({ status: 'IN_APPROVAL' }));

    await service.submit(ownerActor, REQUEST);

    expect(core.rows().map((row) => row.userId)).toEqual([APPROVER_USER, SECOND_APPROVER_USER]);
  });

  it('announces a resubmission as a resubmission, to the new flow approvers', async () => {
    const { service, core, missionRepo, approvalRepo } = makeMissionService();
    missionRepo.findRequestById
      .mockResolvedValueOnce(request({ status: 'CORRECTION_REQUIRED' }))
      .mockResolvedValueOnce(request({ status: 'CORRECTION_REQUIRED' }))
      .mockResolvedValue(request({ status: 'IN_APPROVAL' }));
    approvalRepo.findLiveInstance.mockResolvedValue({ id: 'inst-0', sequenceNumber: 1, steps: [] });

    await service.resubmit(ownerActor, REQUEST, { destination: 'شیراز' });

    expect(core.rows()).toMatchObject([
      {
        userId: APPROVER_USER,
        title: 'درخواست مأموریت اصلاح‌شده در انتظار تأیید شما',
        sourceId: REQUEST,
      },
    ]);
  });

  it('does not invent a recipient: an approver with no linked login is told nothing', async () => {
    const { service, core, missionRepo } = makeMissionService({
      employees: directory({
        [APPROVER_EMPLOYEE]: { id: APPROVER_EMPLOYEE, employeeCode: 'E-APP', userId: null },
      }),
    });
    missionRepo.findRequestById
      .mockResolvedValueOnce(request())
      .mockResolvedValue(request({ status: 'IN_APPROVAL' }));

    await service.submit(ownerActor, REQUEST);

    expect(core.rows()).toEqual([]);
  });

  it('creates no row when the durable transition rolled back', async () => {
    const { service, core, missionRepo } = makeMissionService();
    missionRepo.markInApprovalDurable.mockRejectedValue(new ConflictException('write failed'));

    await expect(service.submit(ownerActor, REQUEST)).rejects.toBeInstanceOf(ConflictException);

    expect(core.rows()).toEqual([]);
  });
});

describe('the automatic policy paths — the requester learns the outcome', () => {
  it('announces an automatic approval to the requester, who performed the submission', async () => {
    const { service, core, missionRepo } = makeMissionService({
      decision: { kind: 'AUTO_APPROVE', versionLabel: 'v1' },
    });
    missionRepo.findRequestById
      .mockResolvedValueOnce(request())
      .mockResolvedValue(request({ status: 'APPROVED' }));

    await service.submit(ownerActor, REQUEST);

    // The actor IS the requester here, and the row is created anyway: the outcome is theirs
    // to read. The realtime frame's actor exclusion is a refresh rule for a live queue, not
    // a rule about who owns a notification.
    expect(core.rows()).toMatchObject([
      { userId: OWNER_USER, title: 'مأموریت شما تأیید شد', sourceId: REQUEST },
    ]);
  });

  it('announces an automatic rejection with the policy reason code', async () => {
    const { service, core, missionRepo } = makeMissionService({
      decision: {
        kind: 'AUTO_REJECT',
        versionLabel: 'v1',
        reasonCode: 'MISSION_DURATION_EXCEEDED',
      },
    });
    missionRepo.findRequestById
      .mockResolvedValueOnce(request())
      .mockResolvedValue(request({ status: 'REJECTED' }));

    await service.submit(ownerActor, REQUEST);

    expect(core.rows()).toMatchObject([
      { userId: OWNER_USER, title: 'مأموریت شما رد شد', sourceId: REQUEST },
    ]);
    expect(core.rows()[0].body).toContain('MISSION_DURATION_EXCEEDED');
  });
});

/** The Mission decision surface: a real `MissionApprovalService` over fake repositories. */
function makeApprovalService(
  options: {
    steps?: readonly Record<string, unknown>[];
    describedSteps?: readonly Record<string, unknown>[];
    employees?: ReturnType<typeof directory>;
  } = {}
) {
  const core = makeCore();
  const employees = options.employees ?? directory();
  const steps = options.steps ?? [
    {
      order: 1,
      status: 'ACTIVE',
      resolvedApproverEmployeeId: APPROVER_EMPLOYEE,
      resolutionReason: 'PRIMARY',
      required: true,
    },
  ];

  const missionRepo = {
    findRequestById: jest.fn().mockResolvedValue(request({ status: 'IN_APPROVAL' })),
  };
  const approvalRepo = {
    findLiveInstance: jest.fn().mockResolvedValue({
      id: 'inst-1',
      tenantId: TENANT,
      missionRequestId: REQUEST,
      sequenceNumber: 1,
      status: 'ACTIVE',
      routingMode: 'SEQUENTIAL',
      selfApprovalMode: 'NOT_ALLOWED',
      steps,
    }),
    recordDecision: jest.fn().mockResolvedValue(undefined),
    describeInstance: jest.fn().mockResolvedValue({ steps: options.describedSteps ?? [] }),
  };
  const audit = {
    buildOutboxPayload: jest.fn().mockReturnValue({ tenantId: TENANT, auditId: 'a1', payload: {} }),
  };

  const service = new MissionApprovalService(
    approvalRepo as unknown as MissionApprovalRepository,
    {} as unknown as LeaveApprovalRepository,
    missionRepo as unknown as MissionRepository,
    employees as unknown as EmployeeRepository,
    { findDirectManagerId: jest.fn() } as unknown as EmploymentRepository,
    audit as unknown as HrAuditGateway,
    core.notifications
  );

  return { service, core, approvalRepo, missionRepo, employees };
}

describe('a decision — the requester learns the outcome in the Notification Centre', () => {
  it('announces a completed approval to the requester', async () => {
    const { service, core } = makeApprovalService();

    await service.approve(approverActor, REQUEST, null);

    expect(core.rows()).toMatchObject([
      {
        userId: OWNER_USER,
        tenantId: TENANT,
        type: 'INFORMATION',
        title: 'مأموریت شما تأیید شد',
        sourceType: 'hr.mission',
        sourceId: REQUEST,
      },
    ]);
  });

  it('announces a rejection with the reason the approver stated', async () => {
    const { service, core } = makeApprovalService();

    await service.reject(approverActor, REQUEST, 'خارج از بودجه');

    expect(core.rows()).toMatchObject([
      { userId: OWNER_USER, title: 'مأموریت شما رد شد', sourceId: REQUEST },
    ]);
    expect(core.rows()[0].body).toContain('خارج از بودجه');
  });

  it('announces a correction request with its reason', async () => {
    const { service, core } = makeApprovalService();

    await service.requestCorrection(approverActor, REQUEST, 'تاریخ پایان اشتباه است');

    expect(core.rows()).toMatchObject([
      { userId: OWNER_USER, title: 'مأموریت شما نیازمند اصلاح است', sourceId: REQUEST },
    ]);
    expect(core.rows()[0].body).toContain('تاریخ پایان اشتباه است');
  });

  it('hands a mid-flow approval to the NEXT approver, not to the requester', async () => {
    // Three steps, decided at the first: `resolveSequentialRouting` only produces a next
    // step while the decided order is at least two below the step count — a domain rule,
    // unchanged here — so a two-step flow is already its own last step.
    const { service, core } = makeApprovalService({
      steps: [
        {
          order: 1,
          status: 'ACTIVE',
          resolvedApproverEmployeeId: APPROVER_EMPLOYEE,
          resolutionReason: 'PRIMARY',
          required: true,
        },
        {
          order: 2,
          status: 'PENDING',
          resolvedApproverEmployeeId: SECOND_APPROVER_EMPLOYEE,
          resolutionReason: 'PRIMARY',
          required: true,
        },
        {
          order: 3,
          status: 'PENDING',
          resolvedApproverEmployeeId: SECOND_APPROVER_EMPLOYEE,
          resolutionReason: 'PRIMARY',
          required: true,
        },
      ],
      describedSteps: [
        { order: 2, status: 'ACTIVE', resolvedApproverEmployeeId: SECOND_APPROVER_EMPLOYEE },
      ],
    });

    await service.approve(approverActor, REQUEST, null);

    expect(core.rows().map((row) => row.userId)).toEqual([SECOND_APPROVER_USER]);
    expect(core.rows()[0].title).toBe('درخواست مأموریت در انتظار تأیید شما');
  });

  it('resolves the requester under the actor tenant, and tells nobody it cannot resolve', async () => {
    const { service, core, employees } = makeApprovalService({
      // The requester's personnel record is not visible in this tenant.
      employees: directory({ [OWNER_EMPLOYEE]: null }),
    });

    await service.approve(approverActor, REQUEST, null);

    expect(employees.findById).toHaveBeenCalledWith(TENANT, OWNER_EMPLOYEE);
    expect(core.rows()).toEqual([]);
  });

  it('creates no row when the decision write failed', async () => {
    const { service, core, approvalRepo } = makeApprovalService();
    approvalRepo.recordDecision.mockRejectedValue(new ConflictException('write failed'));

    await expect(service.approve(approverActor, REQUEST, null)).rejects.toBeInstanceOf(
      ConflictException
    );

    expect(core.rows()).toEqual([]);
  });

  it('never fails a decision that already stands when Core refuses the row', async () => {
    const { service, core } = makeApprovalService();
    core.createForUser.mockRejectedValue(new ForbiddenException('Notification tenant does not match'));

    await expect(service.approve(approverActor, REQUEST, null)).resolves.toMatchObject({
      id: REQUEST,
      status: 'IN_APPROVAL',
    });

    // The row was attempted and Core refused it; the committed decision is unaffected.
    expect(core.rows()).toHaveLength(1);
  });
});