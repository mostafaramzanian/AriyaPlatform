import { CheckRequestService } from './check-request.service';
import { CheckRequestRepository } from './check-request.repository';
import { CheckAttachmentRepository } from './check-attachment.repository';
import type { FinancialAuditGateway } from '../financial-audit.gateway';
import type { UserDirectoryContract } from '../../../platform/user-directory/user-directory.contract';

/**
 * Phase RT-2.2.1: the Real-Time fan-out contract for `check-request`.
 *
 * Pinned: the frame goes ONLY to the row's own `requesterUserId`, ONLY after the
 * conditional write commits, with the minimal `{ id, kind, status }` hint — and
 * never when the write reports it lost the race (null) or throws.
 */

const TENANT = 't1';
const REQUESTER = 'u-requester';
const MANAGER = 'u-manager';

const actor = (userId: string) => ({
  tenantId: TENANT,
  userId,
  requestId: 'req-1',
  ip: '127.0.0.1',
  userAgent: 'jest',
});

const managerActor = () => actor(MANAGER);

function row(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-10-03T08:00:00.000Z');
  return {
    id: 'cr-1',
    tenantId: TENANT,
    title: 'چک',
    checkIssueType: 'PURCHASE',
    purchaseType: 'NON_PROJECT',
    orderReference: 'ORDER-1',
    projectReference: null,
    projectManagerUserId: null,
    requesterUserId: REQUESTER,
    requestDate: now,
    requesterOpinion: 'CONTINUE',
    status: 0,
    processKey: 'financial.check-issuance',
    processVersion: 1,
    managerDecision: null,
    managerComment: null,
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildService() {
  const repository = {
    create: jest.fn(),
    findById: jest.fn(),
    findByIdWithStages: jest.fn(),
    list: jest.fn(),
    updateEditable: jest.fn(),
    submit: jest.fn(),
    decide: jest.fn(),
    allocate: jest.fn(),
    recordDocumentReview: jest.fn(),
    recordExecutiveApproval: jest.fn(),
    confirmIssue: jest.fn(),
    completeDelivery: jest.fn(),
    listActionable: jest.fn(),
  };
  const attachments = { countByRequestSection: jest.fn().mockResolvedValue(0) };
  const audit = {
    record: jest.fn().mockResolvedValue(undefined),
    read: jest.fn(),
    buildOutboxPayload: jest.fn().mockReturnValue({ tenantId: TENANT, auditId: 'a1', payload: {} }),
  };
  const directory = { findTenantMember: jest.fn().mockResolvedValue({ id: 'member' }) };
  const orderReferences = {
    resolve: jest.fn(async (_t: string, orderReference: string) => ({
      orderReference, projectReference: null, displayName: orderReference,
    })),
  };
  const registry = { publishToUsers: jest.fn().mockReturnValue(0) };
  const audience = { userIdsWithPermission: jest.fn().mockResolvedValue([MANAGER, 'u-other-approver']) };

  const service = new CheckRequestService(
    repository as unknown as CheckRequestRepository,
    attachments as unknown as CheckAttachmentRepository,
    audit as unknown as FinancialAuditGateway,
    directory as unknown as UserDirectoryContract,
    orderReferences as never,
    registry as never,
    audience as never,
  );
  return { service, repository, attachments, audit, registry, audience };
}

describe('check-request fan-out — decide', () => {
  it('publishes request.status_changed to the row requester after a committed APPROVE', async () => {
    const { service, repository, registry } = buildService();
    const current = row({ status: 2 });
    repository.findById.mockResolvedValue(current);
    repository.decide.mockResolvedValue(row({ status: 3, managerDecision: 'APPROVE' }));

    await service.decide(managerActor(), 'cr-1', 'APPROVE', {});

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0] as [
      string[], string, { id: string; kind: string; status: number },
    ];
    expect(users).toEqual([REQUESTER]);
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'cr-1', kind: 'check-request' });
    expect(typeof payload.status).toBe('number');
  });

  it('publishes request.status_changed to the row requester after a committed REJECT', async () => {
    const { service, repository, registry } = buildService();
    repository.findById.mockResolvedValue(row({ status: 2 }));
    repository.decide.mockResolvedValue(row({ status: 4, managerDecision: 'REJECT' }));

    await service.decide(managerActor(), 'cr-1', 'REJECT', {});

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([REQUESTER]);
    expect(registry.publishToUsers.mock.calls[0][1]).toBe('request.status_changed');
  });

  it('publishes nothing when the conditional write loses the race (null)', async () => {
    const { service, repository, registry } = buildService();
    // decide's conditional write returned null → the service re-reads to name
    // the CURRENT status in its 409; nothing may be emitted either way.
    repository.findById
      .mockResolvedValueOnce(row({ status: 2 }))
      .mockResolvedValueOnce(row({ status: 2 }));
    repository.decide.mockResolvedValue(null);

    await expect(service.decide(managerActor(), 'cr-1', 'APPROVE', {})).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('publishes nothing when the row is in a non-decidable state', async () => {
    const { service, repository, registry } = buildService();
    repository.findById.mockResolvedValue(row({ status: 0 }));

    await expect(service.decide(managerActor(), 'cr-1', 'APPROVE', {})).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
    expect(repository.decide).not.toHaveBeenCalled();
  });
});

describe('check-request fan-out — submit to approvers (RT-4.2)', () => {
  it('publishes to the tenant\'s financial.check.approve holders after a committed submit', async () => {
    const { service, repository, registry, audience } = buildService();
    repository.findById.mockResolvedValue(row({ status: 0 }));
    repository.submit.mockResolvedValue(row({ status: 2 }));

    await service.submit(actor(REQUESTER), 'cr-1');

    expect(audience.userIdsWithPermission).toHaveBeenCalledWith(TENANT, 'financial.check.approve');
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0] as [
      string[], string, { id: string; kind: string },
    ];
    expect(users).toEqual([MANAGER, 'u-other-approver']);
    expect(users).not.toContain(REQUESTER); // actor excluded
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'cr-1', kind: 'check-request' });
  });

  it('publishes nothing on a failed submit', async () => {
    const { service, repository, registry } = buildService();
    repository.findById.mockResolvedValue(row({ status: 0 }));
    repository.submit.mockResolvedValue(null);
    repository.findByIdWithStages.mockResolvedValue(row({ status: 0 }));

    await expect(service.submit(actor(REQUESTER), 'cr-1')).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('emits nothing when the tenant has no approver holders — fail closed', async () => {
    const { service, repository, registry, audience } = buildService();
    repository.findById.mockResolvedValue(row({ status: 0 }));
    repository.submit.mockResolvedValue(row({ status: 2 }));
    audience.userIdsWithPermission.mockResolvedValue([]);

    await service.submit(actor(REQUESTER), 'cr-1');
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('check-request fan-out — reviewDocuments / executiveDecision / issue / deliver', () => {
  it.each([
    {
      method: 'reviewDocuments' as const,
      repo: 'recordDocumentReview' as const,
      from: 4,
      dto: { decision: 'APPROVE' },
    },
    {
      method: 'executiveDecision' as const,
      repo: 'recordExecutiveApproval' as const,
      from: 5,
      dto: { decision: 'APPROVE' },
    },
    {
      method: 'issue' as const,
      repo: 'confirmIssue' as const,
      from: 6,
      dto: { confirmed: true },
    },
    {
      method: 'deliver' as const,
      repo: 'completeDelivery' as const,
      from: 7,
      dto: { completed: true },
    },
  ])('$method publishes request.status_changed to the requester after a committed write', async ({ method, repo, from, dto }) => {
    const { service, repository, attachments, registry } = buildService();
    const current = row({ status: from });
    repository.findById.mockResolvedValue(current);
    repository.findByIdWithStages.mockResolvedValue(current);
    attachments.countByRequestSection.mockResolvedValue(1); // section evidence present
    repository[repo].mockResolvedValue(row({ status: from + 1 }));

    await service[method](managerActor(), 'cr-1', dto as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0] as [
      string[], string, { id: string; kind: string },
    ];
    expect(users).toEqual([REQUESTER]);
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'cr-1', kind: 'check-request' });
  });

  it.each([
    { method: 'reviewDocuments' as const, repo: 'recordDocumentReview' as const, from: 4, dto: { decision: 'APPROVE' } },
    { method: 'executiveDecision' as const, repo: 'recordExecutiveApproval' as const, from: 5, dto: { decision: 'REJECT' } },
    { method: 'issue' as const, repo: 'confirmIssue' as const, from: 6, dto: { confirmed: true } },
    { method: 'deliver' as const, repo: 'completeDelivery' as const, from: 7, dto: { completed: true } },
  ])('$method publishes nothing when the write reports a lost race (null)', async ({ method, repo, from, dto }) => {
    const { service, repository, attachments, registry } = buildService();
    const current = row({ status: from });
    repository.findById.mockResolvedValue(current);
    repository.findByIdWithStages.mockResolvedValue(current);
    attachments.countByRequestSection.mockResolvedValue(1);
    repository[repo].mockResolvedValue(null);

    await expect(service[method](managerActor(), 'cr-1', dto as never)).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('check-request fan-out — allocate', () => {
  const allocateDto = {
    allocationPlace: 'خزانه',
    checkAmount: '1000',
    checkDate: '2026-10-05',
  };

  it('publishes request.status_changed to the row requester after a committed allocate', async () => {
    const { service, repository, registry } = buildService();
    repository.findById.mockResolvedValue(row({ status: 3 }));
    repository.findByIdWithStages.mockResolvedValue(row({ status: 3 }));
    repository.allocate.mockResolvedValue(row({ status: 4 }));

    await service.allocate(managerActor(), 'cr-1', allocateDto as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0] as [
      string[], string, { id: string; kind: string; status: number },
    ];
    expect(users).toEqual([REQUESTER]);
    expect(event).toBe('request.status_changed');
    expect(payload).toMatchObject({ id: 'cr-1', kind: 'check-request' });
  });

  it('publishes nothing when the allocate write reports a lost race (null)', async () => {
    const { service, repository, registry } = buildService();
    repository.findById
      .mockResolvedValueOnce(row({ status: 3 }))
      .mockResolvedValueOnce(row({ status: 3 }));
    repository.findByIdWithStages.mockResolvedValue(row({ status: 3 }));
    repository.allocate.mockResolvedValue(null);

    await expect(service.allocate(managerActor(), 'cr-1', allocateDto as never)).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('dedupes and excludes the actor when the requester IS the actor (guard permitting)', async () => {
    const { service, repository, registry } = buildService();
    // The requester performing their own stage act: audience resolves to them,
    // then the actor filter removes them — nobody is told about their own act.
    repository.findById.mockResolvedValue(row({ status: 3 }));
    repository.findByIdWithStages.mockResolvedValue(row({ status: 3 }));
    repository.allocate.mockResolvedValue(row({ status: 4 }));

    try {
      await service.allocate(actor(REQUESTER), 'cr-1', allocateDto as never);
    } catch {
      // Self-actor guards may legitimately refuse; what matters is no frame.
    }
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});
