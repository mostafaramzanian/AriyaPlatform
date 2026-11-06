import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { CorrespondenceService } from './correspondence.service';
import { RequestContextService } from '../../common/request-context.service';
import { TrashService } from '../../trash/trash.service';

const USER = 'u-1';
const TENANT = 't-1';

describe('CorrespondenceService.deleteDraft — Phase B trash wiring', () => {
  const prisma = { letter: { findFirst: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() } };
  const trash = { registerDeleted: jest.fn() };
  const handlers = { register: jest.fn() };
  const service = new CorrespondenceService(
    prisma as never,
    {} as never,
    { userHasPermission: jest.fn().mockResolvedValue(false) } as never,
    {} as never,
    undefined,
    undefined,
    trash as never,
    handlers as never
  );

  const logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

  beforeEach(() => {
    jest.resetAllMocks();
    logError.mockImplementation(() => undefined);
    jest.spyOn(RequestContextService, 'get').mockReturnValue({ userId: USER, tenantId: TENANT } as never);
    prisma.letter.findFirst.mockResolvedValue({ subject: 'پیش‌نویس' });
    prisma.letter.updateMany.mockResolvedValue({ count: 1 });
    trash.registerDeleted.mockResolvedValue(undefined);
  });

  it('restores the same source ID with tenant and owner constraints', async () => {
    service.onModuleInit();
    const [type, handler] = handlers.register.mock.calls[0];
    expect(type).toBe('CORRESPONDENCE_DRAFT');
    await handler.restore({ userId: USER, tenantId: TENANT }, 'letter-1');
    expect(prisma.letter.updateMany).toHaveBeenCalledWith({
      where: { id: 'letter-1', senderId: USER, tenantId: TENANT, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    expect(prisma.letter.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects restore when no source matches the tenant and owner constraints', async () => {
    service.onModuleInit();
    prisma.letter.updateMany.mockResolvedValueOnce({ count: 0 });
    const handler = handlers.register.mock.calls[0][1];
    await expect(handler.restore({ userId: USER, tenantId: 'other-tenant' }, 'letter-1'))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['owner', USER, TENANT, false, true],
    ['owner administrator', USER, TENANT, true, true],
    ['other user', 'u-2', TENANT, false, false],
    ['tenant administrator', 'admin-1', TENANT, true, false],
    ['foreign administrator', 'admin-2', 't-2', true, false],
  ])('preserves owner-only correspondence restore for %s through the real handler', async (
    _label, userId, tenantId, isAdmin, allowed,
  ) => {
    service.onModuleInit();
    const handler = handlers.register.mock.calls[0][1];
    const core = {
      user: { findUnique: jest.fn().mockResolvedValue({ tenantId }) },
      trashItem: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'trash-1', entityId: 'letter-1', entityType: 'CORRESPONDENCE_DRAFT',
          deletedById: USER, tenantId: TENANT,
        }),
        delete: jest.fn().mockResolvedValue(undefined),
      },
    };
    prisma.letter.updateMany.mockImplementation(async ({ where }) => ({
      count: where.senderId === USER && where.tenantId === TENANT ? 1 : 0,
    }));
    const trashService = new TrashService(
      core as never,
      { userHasPermission: jest.fn().mockResolvedValue(isAdmin) } as never,
      { resolve: () => handler },
    );
    if (allowed) {
      await expect(trashService.restore(userId as string, 'trash-1')).resolves.toEqual({ restored: true });
      expect(core.trashItem.delete).toHaveBeenCalledTimes(1);
    } else {
      await expect(trashService.restore(userId as string, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(core.trashItem.delete).not.toHaveBeenCalled();
    }
    expect(prisma.letter.deleteMany).not.toHaveBeenCalled();
  });

  it('soft-deletes — never physically — and registers the TrashItem', async () => {
    await service.deleteDraft(USER, 'letter-1');
    expect(prisma.letter.deleteMany).not.toHaveBeenCalled();
    const upd = prisma.letter.updateMany.mock.calls.at(-1)[0];
    expect(upd.data.deletedAt).toBeInstanceOf(Date);
    expect(upd.where).toMatchObject({ id: 'letter-1', senderId: USER, tenantId: TENANT });
    expect(trash.registerDeleted).toHaveBeenCalledWith(
      { userId: USER, tenantId: TENANT },
      { entityType: 'CORRESPONDENCE_DRAFT', entityId: 'letter-1', title: 'پیش‌نویس' }
    );
  });

  it('compensates the soft delete when core_db registration fails, then propagates', async () => {
    trash.registerDeleted.mockRejectedValueOnce(new Error('core down'));
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toThrow('core down');
    expect(prisma.letter.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'letter-1', senderId: USER, tenantId: TENANT }),
        data: { deletedAt: null },
      })
    );
  });

  it('logs registration and compensation failures separately, preserving the original error', async () => {
    const original = Object.assign(new Error('secret letter contents'), { code: 'P1001' });
    const compensation = Object.assign(new Error('postgresql://user:password@host/db'), { code: 'P2024' });
    trash.registerDeleted.mockRejectedValueOnce(original);
    prisma.letter.updateMany.mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(compensation);
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toBe(original);
    expect(logError).toHaveBeenCalledTimes(2);
    expect(logError).toHaveBeenNthCalledWith(1, expect.objectContaining({
      entityType: 'CORRESPONDENCE_DRAFT', entityId: 'letter-1', tenantId: TENANT,
      stage: 'trash_registration', error: { type: 'Error', code: 'P1001' },
    }), expect.any(String));
    expect(logError).toHaveBeenNthCalledWith(2, expect.objectContaining({
      entityType: 'CORRESPONDENCE_DRAFT', entityId: 'letter-1', tenantId: TENANT,
      stage: 'soft_delete_compensation', error: { type: 'Error', code: 'P2024' },
    }), expect.any(String));
    expect(JSON.stringify(logError.mock.calls)).not.toMatch(/secret letter|password|postgresql/);
    expect(prisma.letter.deleteMany).not.toHaveBeenCalled();
  });

  it('reports a zero-row compensation rather than treating it as successful', async () => {
    const original = new Error('registration failed');
    trash.registerDeleted.mockRejectedValueOnce(original);
    prisma.letter.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toBe(original);
    expect(logError).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'soft_delete_compensation', affectedRows: 0,
    }), expect.any(String));
  });

  it('does not register or compensate when the source update fails', async () => {
    const error = new Error('source unavailable');
    prisma.letter.updateMany.mockRejectedValueOnce(error);
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toBe(error);
    expect(trash.registerDeleted).not.toHaveBeenCalled();
    expect(prisma.letter.updateMany).toHaveBeenCalledTimes(1);
  });

  it('does not register an absent or already trashed source on a repeated delete', async () => {
    prisma.letter.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(trash.registerDeleted).not.toHaveBeenCalled();
  });

  it('rejects a user differing from the authenticated context without querying', async () => {
    await expect(service.deleteDraft('other-user', 'letter-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.letter.findFirst).not.toHaveBeenCalled();
    expect(prisma.letter.updateMany).not.toHaveBeenCalled();
  });

  it('scopes source and compensation updates to tenant, owner, and the deletion timestamp', async () => {
    const error = new Error('registration failed');
    trash.registerDeleted.mockRejectedValueOnce(error);
    await expect(service.deleteDraft(USER, 'letter-1')).rejects.toBe(error);
    const [source, compensation] = prisma.letter.updateMany.mock.calls.map(([arg]) => arg);
    expect(source.where).toMatchObject({ tenantId: TENANT, senderId: USER, deletedAt: null });
    expect(compensation.where).toMatchObject({
      tenantId: TENANT, senderId: USER, deletedAt: source.data.deletedAt,
    });
    expect(prisma.letter.updateMany.mock.invocationCallOrder[0]).toBeLessThan(trash.registerDeleted.mock.invocationCallOrder[0]);
    expect(trash.registerDeleted.mock.invocationCallOrder[0]).toBeLessThan(prisma.letter.updateMany.mock.invocationCallOrder[1]);
    expect(logError).toHaveBeenCalledTimes(1);
  });
});
