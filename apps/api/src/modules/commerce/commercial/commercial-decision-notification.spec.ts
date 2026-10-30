import { CommercialLifecycleService } from './commercial-lifecycle.service';

/**
 * Phase RT-4.3: a commercial approval decision changes the document the
 * REQUESTER sees — the requester is notified strictly AFTER the commit, through
 * the existing notification chain (notification.created → live frame). A failed
 * decision notifies nobody.
 */

const TENANT = 't1';
const REQUESTER = 'u-requester';
const APPROVER = 'u-approver';

const actor = { tenantId: TENANT, userId: APPROVER } as never;

function makeService() {
  const lifecycleRepository = {
    findApprovalById: jest.fn(),
    decideApprovalIn: jest.fn(),
  };
  const purchaseRepository = { findDocumentById: jest.fn() };
  const audit = { buildOutboxPayload: jest.fn().mockReturnValue({}) };
  const unitOfWork = { run: jest.fn(async (cb: (tx: never) => Promise<unknown>) => cb({} as never)) };
  const notification = { notifyUsers: jest.fn() };

  const service = new CommercialLifecycleService(
    {} as never,
    lifecycleRepository as never,
    purchaseRepository as never,
    {} as never,
    {} as never,
    {} as never,
    audit as never,
    unitOfWork as never,
    notification as never,
  );
  return { service, lifecycleRepository, purchaseRepository, unitOfWork, notification };
}

const pending = {
  id: 'appr-1',
  tenantId: TENANT,
  approverUserId: APPROVER,
  status: 'PENDING',
  purchaseDocumentId: 'doc-1',
};
const document = {
  id: 'doc-1',
  tenantId: TENANT,
  documentNumber: 'PO-1',
  requesterId: REQUESTER,
  commercialConfigurationVersionId: null, // recompute exits early — projection not under test
  lines: [],
};

describe('commercial decide — requester notification', () => {
  it('notifies the document requester after a committed decision', async () => {
    const { service, lifecycleRepository, purchaseRepository, notification } = makeService();
    lifecycleRepository.findApprovalById.mockResolvedValue(pending);
    lifecycleRepository.decideApprovalIn.mockResolvedValue({ ...pending, status: 'APPROVED' });
    purchaseRepository.findDocumentById.mockResolvedValue(document);

    await service.decide(actor, 'appr-1', { decision: 'APPROVED' } as never);

    expect(notification.notifyUsers).toHaveBeenCalledTimes(1);
    const [, users, payload] = notification.notifyUsers.mock.calls[0];
    expect(users).toEqual([REQUESTER]);
    expect(payload).toMatchObject({ sourceType: 'purchase-document', sourceId: 'doc-1' });
  });

  it('notifies nobody when the conditional write fails', async () => {
    const { service, lifecycleRepository, notification } = makeService();
    lifecycleRepository.findApprovalById.mockResolvedValue(pending);
    lifecycleRepository.decideApprovalIn.mockResolvedValue(null);

    await expect(service.decide(actor, 'appr-1', { decision: 'APPROVED' } as never)).rejects.toThrow();
    expect(notification.notifyUsers).not.toHaveBeenCalled();
  });

  it('notifies nobody when the actor is not the stored approver', async () => {
    const { service, lifecycleRepository, notification } = makeService();
    lifecycleRepository.findApprovalById.mockResolvedValue(pending);

    await expect(
      service.decide({ tenantId: TENANT, userId: 'u-other' } as never, 'appr-1', { decision: 'APPROVED' } as never)
    ).rejects.toThrow();
    expect(notification.notifyUsers).not.toHaveBeenCalled();
  });
});
