import { ConflictException } from '@nestjs/common';
import { MissionService } from './mission.service';
import { MissionRepository } from './mission.repository';
import { MissionApprovalRepository } from './mission-approval.repository';
import { MissionApprovalService } from './mission-approval.service';
import { MissionPolicyService } from './mission-policy.service';
import { EmployeeRepository } from '../employees/employees.repository';
import { EmploymentRepository } from '../employment/employment.repository';
import { HrAuditGateway } from '../hr-audit.gateway';
import { HrNotificationGateway } from '../hr-notification.gateway';
import type { HrActor } from '../hr-actor';

/**
 * Phase RT-2.1.1: the Real-Time fan-out contract for the mission request cycle —
 * audience, event name, minimal payload, actor exclusion, dedupe, and NO frame
 * when the write fails.
 */

function option(id: string, code: string, groupId: string) {
  return {
    id, code, label: code, active: true, sortOrder: 0,
    optionGroupId: groupId, tenantId: 't1',
    createdAt: new Date(), updatedAt: new Date(),
  };
}

const actor: HrActor = {
  tenantId: 't1', userId: 'u1', requestId: 'r1',
  correlationId: 'c1', ip: '127.0.0.1', userAgent: 'jest',
};

const groups = [
  { id: 'g-duration', code: 'DURATION', label: 'Duration', required: true, active: true, sortOrder: 0,
    options: [option('o-daily', 'DAILY', 'g-duration')] },
  { id: 'g-location', code: 'LOCATION', label: 'Location', required: true, active: true, sortOrder: 1,
    options: [option('o-in-city', 'IN_CITY', 'g-location')] },
  { id: 'g-engagement', code: 'ENGAGEMENT', label: 'Engagement', required: true, active: true, sortOrder: 2,
    options: [option('o-non-project', 'NON_PROJECT', 'g-engagement')] },
];

const selections = [
  { optionGroupId: 'g-duration', missionOptionId: 'o-daily' },
  { optionGroupId: 'g-location', missionOptionId: 'o-in-city' },
  { optionGroupId: 'g-engagement', missionOptionId: 'o-non-project' },
];

const employee = { id: 'e1', employeeCode: 'E001', userId: 'u1' };
const draftRequest = {
  id: 'mr1', tenantId: 't1', employeeId: employee.id, status: 'DRAFT', submittedRevision: 0,
  durationMode: 'DAILY', locationType: 'IN_CITY', engagementType: 'NON_PROJECT',
  startDate: new Date('2026-10-01T00:00:00.000Z'), endDate: new Date('2026-10-02T00:00:00.000Z'),
  startTime: null, endTime: null, destination: null, description: null,
  employee, optionSelections: selections, approvalInstances: [],
  createdAt: new Date(), updatedAt: new Date(),
};

function makeService() {
  const missionRepo = {
    listOptionGroupPage: jest.fn().mockResolvedValue([groups, 3]),
    createRequest: jest.fn().mockResolvedValue(draftRequest),
    replaceOptionSelections: jest.fn().mockResolvedValue(undefined),
    findRequestById: jest.fn().mockResolvedValue(draftRequest),
    markSubmitted: jest.fn().mockResolvedValue({ ...draftRequest, status: 'SUBMITTED' }),
    markInApprovalDurable: jest.fn().mockResolvedValue(undefined),
    markCancelled: jest.fn().mockResolvedValue({ ...draftRequest, status: 'CANCELLED' }),
    updateRequest: jest.fn().mockResolvedValue(draftRequest),
    submitAndAutoApprove: jest.fn().mockResolvedValue(undefined),
    submitAndAutoReject: jest.fn().mockResolvedValue(undefined),
  };
  const approvalRepo = {
    findDefinitionById: jest.fn().mockResolvedValue({
      id: 'def1', tenantId: 't1', name: 'Sequential', routingMode: 'SEQUENTIAL',
      parallelCompletionMode: 'ALL_REQUIRED', selfApprovalMode: 'NOT_ALLOWED',
      steps: [{ id: 'sd1', order: 1, name: 'Manager', approverEmployeeId: 'e2', approverRole: null, required: true }],
    }),
    openInstance: jest.fn().mockResolvedValue({
      id: 'inst1', tenantId: 't1', missionRequestId: 'mr1', sequenceNumber: 1,
      status: 'ACTIVE', routingMode: 'SEQUENTIAL',
      steps: [{ order: 1, status: 'ACTIVE', resolvedApproverEmployeeId: 'e2', resolutionReason: 'PRIMARY' }],
    }),
    findLiveInstance: jest.fn().mockResolvedValue(null),
  };
  const approvals = {
    prepareInstanceSteps: jest.fn().mockResolvedValue([
      { approvalStepDefinitionId: 'sd1', order: 1, resolvedApproverEmployeeId: 'e2', resolutionReason: 'PRIMARY', resolutionSignal: null },
    ]),
  };
  const policy = {
    resolveDecision: jest.fn().mockResolvedValue({ kind: 'REQUIRED_APPROVAL', approvalDefinitionId: 'def1', versionLabel: 'v1' }),
  };
  const employees = { findById: jest.fn() };
  const employment = { listEmployeeIdsByManager: jest.fn().mockResolvedValue([]), findDirectManagerId: jest.fn().mockResolvedValue(null) };
  const audit = { record: jest.fn().mockResolvedValue(undefined), buildOutboxPayload: jest.fn().mockReturnValue({ tenantId: 't1', auditId: 'a1', payload: {} }) };
  const notifications = {
    notifySubmitted: jest.fn().mockResolvedValue(undefined),
    notifyApproved: jest.fn().mockResolvedValue(undefined),
    notifyResubmitted: jest.fn().mockResolvedValue(undefined),
    // Phase 7.24 F-724-03: the durable Notification-Centre half of the same emit points.
    notifyUsers: jest.fn().mockResolvedValue(undefined),
  };
  const registry = { publishToUsers: jest.fn().mockReturnValue(0) };

  const service = new MissionService(
    missionRepo as unknown as MissionRepository,
    approvalRepo as unknown as MissionApprovalRepository,
    approvals as unknown as MissionApprovalService,
    policy as unknown as MissionPolicyService,
    employees as unknown as EmployeeRepository,
    employment as unknown as EmploymentRepository,
    audit as unknown as HrAuditGateway,
    notifications as unknown as HrNotificationGateway,
    registry as never,
  );
  return { service, missionRepo, approvalRepo, policy, employees, registry };
}

describe('mission fan-out — request.created on submit', () => {
  it('publishes request.created to the resolved approver, excluding the actor', async () => {
    const { service, missionRepo, employees, registry } = makeService();
    missionRepo.findRequestById
      .mockResolvedValueOnce(draftRequest) // requireRequestForSubmission
      .mockResolvedValueOnce({ ...draftRequest, status: 'IN_APPROVAL' }); // refresh
    employees.findById.mockResolvedValue({ id: 'e2', userId: 'u-approver' });

    await service.submit(actor, 'mr1');

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers).toHaveBeenCalledWith(
      ['u-approver'],
      'request.created',
      { id: 'mr1', kind: 'mission', status: 'IN_APPROVAL' },
    );
  });

  it('publishes nothing when the durable write fails', async () => {
    const { service, missionRepo, registry } = makeService();
    missionRepo.markInApprovalDurable.mockRejectedValue(new ConflictException('write failed'));

    await expect(service.submit(actor, 'mr1')).rejects.toBeInstanceOf(ConflictException);
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('mission fan-out — request.status_changed on cancel', () => {
  it('publishes to the requester plus still-open approvers, deduped, actor excluded', async () => {
    const { service, missionRepo, approvalRepo, employees, registry } = makeService();
    missionRepo.findRequestById
      .mockResolvedValueOnce({ ...draftRequest, status: 'IN_APPROVAL' }) // before
      .mockResolvedValueOnce({ ...draftRequest, status: 'CANCELLED' }); // refreshed
    approvalRepo.findLiveInstance.mockResolvedValue({
      steps: [
        { order: 1, status: 'ACTIVE', resolvedApproverEmployeeId: 'e2' },
        { order: 2, status: 'PENDING', resolvedApproverEmployeeId: 'e3' },
        { order: 3, status: 'CANCELLED', resolvedApproverEmployeeId: 'e-old' },
      ],
    });
    employees.findById
      .mockResolvedValueOnce({ id: 'e1', userId: 'u-owner' })
      .mockResolvedValueOnce({ id: 'e2', userId: 'u-approver' })
      .mockResolvedValueOnce({ id: 'e3', userId: 'u1' }); // the actor — filtered out

    await service.cancel(actor, 'mr1', { reason: 'plans changed' });

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0];
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'mr1', kind: 'mission', status: 'CANCELLED' });
    expect(new Set(users).size).toBe(users.length);
    expect(users).toEqual(expect.arrayContaining(['u-owner', 'u-approver']));
    expect(users).not.toContain('u1');
    expect(users).not.toContain('e-old');
  });
});
