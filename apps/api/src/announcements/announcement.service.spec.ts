import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AnnouncementService } from './announcement.service';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AnnouncementQueryDto, WriteAnnouncementDto } from './announcement.dto';

describe('organization announcements', () => {
  const row = { id: 'a', status: 'DRAFT', version: 1, endsAt: null };
  let service: AnnouncementService;
  let db: {
    user: { findUnique: jest.Mock; findMany: jest.Mock; count: jest.Mock };
    announcement: { findMany: jest.Mock; count: jest.Mock; create: jest.Mock; findFirst: jest.Mock; updateMany: jest.Mock; findFirstOrThrow: jest.Mock };
    auditLog: { create: jest.Mock };
    announcementUserRecipient: { deleteMany: jest.Mock; createMany: jest.Mock; findMany: jest.Mock; count: jest.Mock };
    announcementGroupRecipient: { deleteMany: jest.Mock; createMany: jest.Mock };
    announcementReadState: { findMany: jest.Mock; upsert: jest.Mock; count: jest.Mock };
    $transaction: jest.Mock;
  };
  let permissions: { getUserPermissions: jest.Mock };

  beforeEach(() => {
    db = {
      user: { findUnique: jest.fn().mockResolvedValue({ tenantId: 'tenant-a', firstName: 'ناشر', lastName: null }),
        findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      announcement: {
        findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(19),
        create: jest.fn().mockResolvedValue(row), findFirst: jest.fn().mockResolvedValue(row),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirstOrThrow: jest.fn().mockResolvedValue(row),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      announcementUserRecipient: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      announcementGroupRecipient: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
      announcementReadState: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}), count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn(),
    };
    db.$transaction.mockImplementation((work: unknown) => typeof work === 'function' ? work(db) : Promise.all(work as Promise<unknown>[]));
    permissions = { getUserPermissions: jest.fn().mockResolvedValue(['announcements.manage']) };
    service = new AnnouncementService(db as unknown as PrismaService, permissions as unknown as PermissionService);
  });

  it('rejects a tenantless user without reading announcements', async () => {
    db.user.findUnique.mockResolvedValue({ tenantId: null });
    await expect(service.list('u', { page: 1, pageSize: 10 })).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.announcement.findMany).not.toHaveBeenCalled();
  });

  it('lists only current tenant published entries within their window, with an authoritative total', async () => {
    const result = await service.list('u', { page: 2, pageSize: 5 });
    expect(db.announcement.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ tenantId: 'tenant-a', status: 'PUBLISHED', AND: expect.any(Array) }),
      skip: 5, take: 5,
    }));
    expect(db.announcement.count.mock.calls[0][0].where).toEqual(db.announcement.findMany.mock.calls[0][0].where);
    expect(result.total).toBe(19);
    expect(db.announcement.findMany.mock.calls[0][0].select).not.toHaveProperty('tenantId');
    expect(db.announcement.findMany.mock.calls[0][0].select).not.toHaveProperty('publisherId');
  });

  it('does not grant management through an admin role name or a list flag', async () => {
    permissions.getUserPermissions.mockResolvedValue([]);
    await expect(service.list('u', { page: 1, pageSize: 10 }, true)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.create('u', { title: 'عنوان', body: 'متن' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.announcement.findMany).not.toHaveBeenCalled();
    expect(db.announcement.create).not.toHaveBeenCalled();
  });

  it('creates a draft with server-resolved tenant and an audit in the same transaction', async () => {
    await service.create('u', { title: ' عنوان ', body: ' متن ' });
    expect(db.announcement.create).toHaveBeenCalledWith(expect.objectContaining({ data: {
      tenantId: 'tenant-a', title: 'عنوان', body: 'متن', startsAt: null, endsAt: null, audienceMode: 'ALL',
    } }));
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ tenantId: 'tenant-a', userId: 'u', action: 'announcement.created' }) }));
  });

  it('rejects blank content and reversed dates', async () => {
    await expect(service.create('u', { title: ' ', body: 'متن' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create('u', { title: 'عنوان', body: 'متن', startsAt: '2026-10-29T00:00:00Z', endsAt: '2026-10-28T00:00:00Z' })).rejects.toBeInstanceOf(BadRequestException);
    expect(db.announcement.create).not.toHaveBeenCalled();
  });

  it('hides foreign identifiers and never edits them', async () => {
    db.announcement.findFirst.mockResolvedValue(null);
    await expect(service.edit('u', 'foreign', { title: 'عنوان', body: 'متن', version: 1 })).rejects.toBeInstanceOf(NotFoundException);
    expect(db.announcement.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'foreign', tenantId: 'tenant-a' } }));
    expect(db.announcement.updateMany).not.toHaveBeenCalled();
  });

  it('allows editing only the current draft revision', async () => {
    await service.edit('u', 'a', { title: 'عنوان', body: 'متن', version: 1 });
    expect(db.announcement.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a', tenantId: 'tenant-a', status: 'DRAFT', version: 1 } }));
    db.announcement.findFirst.mockResolvedValue({ ...row, status: 'PUBLISHED' });
    await expect(service.edit('u', 'a', { title: 'عنوان', body: 'متن', version: 1 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('publishes using the real publisher and rejects concurrent transitions', async () => {
    await service.transition('u', 'a', { status: 'PUBLISHED', version: 1 });
    expect(db.announcement.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'PUBLISHED', publisherId: 'u', publisherName: 'ناشر', publishedAt: expect.any(Date) }) }));
    db.announcement.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.transition('u', 'a', { status: 'PUBLISHED', version: 1 })).rejects.toBeInstanceOf(ConflictException);
  });

  it('archives without republishing and refuses revival', async () => {
    db.announcement.findFirst.mockResolvedValue({ ...row, status: 'PUBLISHED' });
    await service.transition('u', 'a', { status: 'ARCHIVED', version: 1 });
    expect(db.announcement.updateMany.mock.calls[0][0].data).not.toHaveProperty('publishedAt');
    db.announcement.findFirst.mockResolvedValue({ ...row, status: 'ARCHIVED' });
    await expect(service.transition('u', 'a', { status: 'PUBLISHED', version: 1 })).rejects.toBeInstanceOf(ConflictException);
  });

  describe('read report', () => {
    const published = { id: 'a', status: 'PUBLISHED', audienceMode: 'USERS', publishedAt: new Date() };
    const q = { page: 1, pageSize: 20, filter: 'all' as const };

    it('rejects the report for drafts and archived announcements', async () => {
      db.announcement.findFirst.mockResolvedValue({ ...published, status: 'DRAFT' });
      await expect(service.readReport('u', 'a', q)).rejects.toBeInstanceOf(NotFoundException);
      db.announcement.findFirst.mockResolvedValue({ ...published, status: 'ARCHIVED' });
      await expect(service.readReport('u', 'a', q)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('requires the manage permission and the tenant scope', async () => {
      permissions.getUserPermissions.mockResolvedValue([]);
      await expect(service.readReport('u', 'a', q)).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.announcement.findFirst).not.toHaveBeenCalled();
      permissions.getUserPermissions.mockResolvedValue(['announcements.manage']);
      db.announcement.findFirst.mockResolvedValue(published);
      await service.readReport('u', 'a', q);
      expect(db.announcement.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'a', tenantId: 'tenant-a' } }));
    });

    it('USERS: reports each targeted recipient with persisted readAt and unread markers', async () => {
      db.announcement.findFirst.mockResolvedValue(published);
      db.announcementUserRecipient.findMany.mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
      db.announcementUserRecipient.count.mockResolvedValue(2);
      db.user.findMany.mockResolvedValue([
        { id: 'u1', firstName: 'علی', lastName: 'رضایی', email: 'a@x' },
        { id: 'u2', firstName: null, lastName: null, email: 'b@x' },
      ]);
      const t = new Date('2026-10-26T14:32:00Z');
      db.announcementReadState.findMany.mockResolvedValue([{ userId: 'u1', readAt: t }]);
      const r = await service.readReport('u', 'a', q);
      expect(r).toMatchObject({ audienceMode: 'USERS', resolvable: true, total: 2, read: 1, unread: 1 });
      expect(r.items.find((i: { id: string }) => i.id === 'u1')!.readAt).toEqual(t);
      expect(r.items.find((i: { id: string }) => i.id === 'u2')!.readAt).toBeNull();
    });

    it('markRead is idempotent — upsert never overwrites the first readAt', async () => {
      db.announcement.count.mockResolvedValue(1);
      await service.markRead('u1', 'a');
      expect(db.announcementReadState.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: {} }));
    });

    it('markRead is invisible outside the publication window', async () => {
      db.announcement.count.mockResolvedValue(0);
      await expect(service.markRead('u1', 'a')).rejects.toBeInstanceOf(NotFoundException);
      expect(db.announcementReadState.upsert).not.toHaveBeenCalled();
    });

    it('ALL: resolves audience from same-tenant users; GROUPS reports unresolved without guessing', async () => {
      db.announcement.findFirst.mockResolvedValue({ ...published, audienceMode: 'ALL' });
      db.user.count.mockResolvedValue(5);
      db.user.findMany.mockResolvedValue([{ id: 'u1', firstName: 'ع', lastName: null, email: 'a@x' }]);
      db.announcementReadState.count.mockResolvedValue(2);
      const all = await service.readReport('u', 'a', q);
      expect(all).toMatchObject({ audienceMode: 'ALL', resolvable: true, total: 5, read: 2, unread: 3 });
      db.announcement.findFirst.mockResolvedValue({ ...published, audienceMode: 'GROUPS' });
      const g = await service.readReport('u', 'a', q);
      expect(g).toMatchObject({ resolvable: false, total: 0 });
      expect(db.announcementReadState.count.mock.calls.length).toBe(1);
    });
  });

  it('does not turn database failure into an empty list', async () => {
    db.announcement.findMany.mockRejectedValue(new Error('unavailable'));
    await expect(service.list('u', { page: 1, pageSize: 10 })).rejects.toThrow('unavailable');
  });

  /*
   * Phase 7.23 / D-722-2 (option (a), the owner's ruling) — the caller's unread aggregate.
   *
   * What these cases are really guarding is DRIFT: the number must be exactly what the list
   * would show unread, so it is asserted against the LIST's own predicate rather than against
   * a hand-written expectation that could agree with a wrong implementation.
   */

  it('counts the caller’s unread announcements through the same predicate the list uses', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-10-29T00:00:00.000Z'));
    try {
      db.announcement.count.mockResolvedValue(12);
      db.announcementReadState.count.mockResolvedValue(5);

      await expect(service.unreadCount('u')).resolves.toEqual({ count: 7 });

      const countWhere = db.announcement.count.mock.calls[0][0].where;
      await service.list('u', { page: 1, pageSize: 10 });
      const listWhere = db.announcement.count.mock.calls[1][0].where;

      // Same tenant, same publication state and window, same audience rules — an aggregate
      // that invented its own predicate would answer a number no page can corroborate.
      expect(countWhere).toEqual(listWhere);

      // The read arm is the CALLER's own rows, read inside the same transaction AND filtered
      // by that predicate, so a read row whose announcement is no longer visible cannot
      // subtract from the count.
      expect(db.announcementReadState.count).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-a', userId: 'u', announcement: countWhere },
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('counts only published, in-window announcements', async () => {
    await service.unreadCount('u');

    const where = db.announcement.count.mock.calls[0][0].where;
    expect(where.tenantId).toBe('tenant-a');
    expect(where.status).toBe('PUBLISHED');
    // The opening edge, the closing edge, and the audience.
    expect(where.AND).toHaveLength(3);
  });

  it('scopes the count to the authenticated caller, never to a recipient in the request', async () => {
    await service.unreadCount('caller-1');

    const predicate = JSON.stringify(db.announcement.count.mock.calls[0][0].where);
    // The audience arm carries the AUTHENTICATED id, and nothing in the predicate can come
    // from a request: the method takes no query object at all, so there is no field to trust.
    expect(predicate).toContain('caller-1');
    expect(predicate).not.toContain('other-user');
    expect(db.announcementReadState.count.mock.calls[0][0].where.userId).toBe('caller-1');
  });

  it('never reports a negative count when a read row outlives the announcement', async () => {
    db.announcement.count.mockResolvedValue(0);
    db.announcementReadState.count.mockResolvedValue(3);

    await expect(service.unreadCount('u')).resolves.toEqual({ count: 0 });
  });

  it('refuses a tenantless caller without counting anything', async () => {
    db.user.findUnique.mockResolvedValue({ tenantId: null });

    await expect(service.unreadCount('u')).rejects.toBeInstanceOf(ForbiddenException);

    expect(db.announcement.count).not.toHaveBeenCalled();
    expect(db.announcementReadState.count).not.toHaveBeenCalled();
  });

  it('rejects invalid pagination and client-supplied authority fields', async () => {
    const query = plainToInstance(AnnouncementQueryDto, { page: 0, pageSize: 1000, tenantId: 'other' });
    expect((await validate(query, { whitelist: true, forbidNonWhitelisted: true })).length).toBeGreaterThan(0);
    const dto = plainToInstance(WriteAnnouncementDto, { title: 'عنوان', body: 'متن', status: 'PUBLISHED', publisherId: 'other' });
    expect((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length).toBe(2);
  });
});
