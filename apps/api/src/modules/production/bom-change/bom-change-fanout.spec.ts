import { BomChangeRequestService } from './bom-change.service';

/**
 * Phase RT-4.3: production fanout — a successful submit publishes
 * `request.status_changed` to the row's FROZEN approver; a successful decision
 * publishes to the row's requester. Post-write only, deduped, actor-excluded,
 * fail-closed when no registry or audience exists.
 */

const TENANT = 't1';
const REQUESTER = 'u-requester';
const APPROVER = 'u-approver';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'bcr-1',
  tenantId: TENANT,
  bomId: 'bom-1',
  title: 't',
  projectRef: null,
  productTreeRef: null,
  requesterUserId: REQUESTER,
  approverUserId: APPROVER,
  status: 'DRAFT',
  managerOpinion: null,
  notes: null,
  requestDate: new Date('2026-10-26T00:00:00Z'),
  submittedAt: null,
  decidedAt: null,
  decidedByUserId: null,
  createdAt: new Date('2026-10-26T00:00:00Z'),
  updatedAt: new Date('2026-10-26T00:00:00Z'),
  ...over,
});

function makeService() {
  const repository = {
    findById: jest.fn(),
    listItems: jest.fn().mockResolvedValue([]),
    submit: jest.fn(),
    decide: jest.fn(),
  };
  const audit = { buildOutboxPayload: jest.fn().mockReturnValue({}) };
  const directory = { findTenantMember: jest.fn().mockResolvedValue({ id: APPROVER }) };
  const registry = { publishToUsers: jest.fn() };

  const service = new BomChangeRequestService(
    repository as never,
    {} as never,
    {} as never,
    audit as never,
    directory as never,
    registry as never,
  );
  return { service, repository, registry };
}

const requester = { tenantId: TENANT, userId: REQUESTER } as never;
const approver = { tenantId: TENANT, userId: APPROVER } as never;

describe('bom-change fanout — submit', () => {
  it('publishes request.status_changed to the frozen approver after a committed submit', async () => {
    const { service, repository, registry } = makeService();
    const draft = row();
    repository.findById.mockResolvedValue(draft);
    repository.submit.mockResolvedValue({ ...draft, status: 'SUBMITTED' });

    await service.submit(requester, 'bcr-1');

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0];
    expect(users).toEqual([APPROVER]);
    expect(event).toBe('request.status_changed');
    expect(payload).toEqual({ id: 'bcr-1', kind: 'bom-change', status: 'SUBMITTED', v: expect.any(String) });
  });

  it('publishes nothing when the conditional submit fails', async () => {
    const { service, repository, registry } = makeService();
    const draft = row();
    repository.findById.mockResolvedValue({ ...draft, status: 'SUBMITTED' });
    repository.submit.mockResolvedValue(null);

    await expect(service.submit(requester, 'bcr-1')).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('publishes nothing when the actor IS the approver (self-submit excluded)', async () => {
    const { service, repository, registry } = makeService();
    const draft = row();
    repository.findById.mockResolvedValue(draft);
    repository.submit.mockResolvedValue({ ...draft, status: 'SUBMITTED' });

    await service.submit(approver, 'bcr-1');
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('bom-change fanout — decide', () => {
  it('publishes the decision to the requester, not the approver-actor', async () => {
    const { service, repository, registry } = makeService();
    const submitted = row({ status: 'SUBMITTED' });
    repository.findById.mockResolvedValue(submitted);
    repository.decide.mockResolvedValue({ ...submitted, status: 'APPROVED', managerOpinion: 'APPROVED' });

    await service.decide(approver, 'bcr-1', 'APPROVED', {} as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, , payload] = registry.publishToUsers.mock.calls[0];
    expect(users).toEqual([REQUESTER]);
    expect(payload).toEqual({ id: 'bcr-1', kind: 'bom-change', status: 'APPROVED', v: expect.any(String) });
  });

  it('publishes nothing when the conditional decide fails', async () => {
    const { service, repository, registry } = makeService();
    const submitted = row({ status: 'SUBMITTED' });
    repository.findById.mockResolvedValue({ ...submitted, status: 'APPROVED' });
    repository.decide.mockResolvedValue(null);

    await expect(service.decide(approver, 'bcr-1', 'APPROVED', {} as never)).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});
