import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TrashService, TRASH_ENTITY_TYPES } from './trash.service';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { TRASH_HANDLERS } from './trash-handler.contract';
import { TrashPurgeJob } from './trash-purge.job';
import { TrashController } from './trash.controller';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

describe('TrashController identity contract', () => {
  it('requires the JWT guard for all routes', () => {
    expect(Reflect.getMetadata('__guards__', TrashController)).toContain(JwtAuthGuard);
  });

  it('lists using only the authenticated subject, ignoring client identity fields', async () => {
    const trash = { list: jest.fn().mockResolvedValue({ items: [] }) };
    const controller = new TrashController(trash as never);
    await controller.list(
      { user: { sub: 'owner' }, query: { userId: 'other', tenantId: 'foreign' } } as never,
      'REMINDER'
    );
    expect(trash.list).toHaveBeenCalledWith('owner', {
      entityType: 'REMINDER',
      search: undefined,
      cursor: undefined,
    });
  });

  it('restores using only the authenticated subject, ignoring client identity fields', async () => {
    const trash = { restore: jest.fn().mockResolvedValue({ restored: true }) };
    const controller = new TrashController(trash as never);
    await controller.restore(
      { user: { sub: 'owner' }, body: { userId: 'other', tenantId: 'foreign' } } as never,
      'trash-id'
    );
    expect(trash.restore).toHaveBeenCalledWith('owner', 'trash-id');
  });
});

const U1 = 'user-1';
const OTHER = 'user-2';
const TENANT = 't-1';
const NOW = new Date('2026-11-01T10:00:00Z');

const trashRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'trash-1',
  entityType: 'REMINDER',
  entityId: 'ent-1',
  tenantId: TENANT,
  title: 'یادآور',
  deletedById: U1,
  deletedAt: NOW,
  purgedAt: null,
  ...overrides,
});

describe('TrashService + TrashPurgeJob (Phase B)', () => {
  let service: TrashService;
  let job: TrashPurgeJob;
  let prisma: {
    user: Record<string, jest.Mock>;
    trashItem: Record<string, jest.Mock>;
  };
  let permissions: { userHasPermission: jest.Mock };
  let handlerRestore: jest.Mock;
  let handlers: { resolve: jest.Mock; register: jest.Mock };

  beforeEach(async () => {
    handlerRestore = jest.fn().mockResolvedValue(undefined);
    handlers = {
      resolve: jest.fn().mockReturnValue({ restore: handlerRestore }),
      register: jest.fn(),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        TrashService,
        TrashPurgeJob,
        {
          provide: PrismaService,
          useValue: {
            user: { findUnique: jest.fn().mockResolvedValue({ tenantId: TENANT }) },
            trashItem: {
              upsert: jest.fn(),
              findMany: jest.fn().mockResolvedValue([]),
              findFirst: jest.fn().mockResolvedValue(null),
              delete: jest.fn(),
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
          },
        },
        { provide: PermissionService, useValue: { userHasPermission: jest.fn() } },
        { provide: TRASH_HANDLERS, useValue: handlers },
      ],
    }).compile();

    service = moduleRef.get(TrashService);
    job = moduleRef.get(TrashPurgeJob);
    prisma = moduleRef.get(PrismaService) as never;
    permissions = moduleRef.get(PermissionService) as never;
    permissions.userHasPermission.mockResolvedValue(false);
  });

  describe('registerDeleted — idempotent card, one row per entity', () => {
    it('upserts keyed by entityType+entityId so a second delete cannot double-card', async () => {
      await service.registerDeleted(
        { userId: U1, tenantId: TENANT },
        { entityType: 'REMINDER', entityId: 'ent-1', title: 'یادآور' }
      );
      await service.registerDeleted(
        { userId: U1, tenantId: TENANT },
        { entityType: 'REMINDER', entityId: 'ent-1', title: 'یادآور' }
      );
      expect(prisma.trashItem.upsert).toHaveBeenCalledTimes(2);
      const arg = prisma.trashItem.upsert.mock.calls[0][0];
      expect(arg.where.entityType_entityId).toEqual({ entityType: 'REMINDER', entityId: 'ent-1' });
      expect(arg.update).toEqual({}); // existing row wins — no duplicate, no overwrite
    });
  });

  describe('list — own items vs tenant scope', () => {
    it('a regular user sees only their OWN deleted items', async () => {
      await service.list(U1, {});
      expect(prisma.trashItem.findMany.mock.calls[0][0].where.deletedById).toBe(U1);
    });
    it('admin.trash.manage widens to the SAME tenant only — never another', async () => {
      permissions.userHasPermission.mockResolvedValue(true);
      await service.list(U1, {});
      const where = prisma.trashItem.findMany.mock.calls[0][0].where;
      expect(where.tenantId).toBe(TENANT);
      expect(where.deletedById).toBeUndefined();
      expect(permissions.userHasPermission).toHaveBeenCalledWith(U1, 'admin.trash.manage');
    });
    it.each(['SURVEY_DRAFT', 'REMINDER'])(
      'scopes even an ordinary owner listing to the current tenant for %s',
      async (entityType) => {
        await service.list(U1, { entityType });
        expect(prisma.trashItem.findMany.mock.calls[0][0].where.tenantId).toBe(TENANT);
      }
    );
    it('keeps correspondence drafts owner-only even for a tenant trash administrator', async () => {
      permissions.userHasPermission.mockResolvedValue(true);
      await service.list(U1, { entityType: 'CORRESPONDENCE_DRAFT' });
      const where = prisma.trashItem.findMany.mock.calls[0][0].where;
      expect(where.tenantId).toBe(TENANT);
      expect(where.entityType).toBe('CORRESPONDENCE_DRAFT');
      expect(where.deletedById).toBe(U1);
    });
    it('client-supplied entityType outside the allowlist is ignored, never trashed', async () => {
      await service.list(U1, { entityType: 'FINANCIAL_CHECK' });
      const where = prisma.trashItem.findMany.mock.calls[0][0].where;
      expect(where.entityType).toBeUndefined();
    });
  });

  describe('correspondence listing authorization matrix', () => {
    const matches = (row: Record<string, unknown>, where: Record<string, unknown>): boolean =>
      Object.entries(where).every(([key, value]) => {
        if (value === undefined) return true;
        if (key === 'OR')
          return (value as Record<string, unknown>[]).some((part) => matches(row, part));
        if (value && typeof value === 'object' && 'not' in value) return row[key] !== value.not;
        return row[key] === value;
      });

    it.each([
      ['owner', U1, TENANT, false, true],
      ['other user', OTHER, TENANT, false, false],
      ['tenant administrator', OTHER, TENANT, true, false],
      ['owner administrator', U1, TENANT, true, true],
      ['foreign user', 'foreign-user', 't-2', false, false],
      ['foreign administrator', 'foreign-admin', 't-2', true, false],
      ['owner moved to another tenant', U1, 't-2', false, false],
      ['owner administrator moved to another tenant', U1, 't-2', true, false],
    ])(
      '%s has the same correspondence access in general and type-filtered listings',
      async (_label, userId, tenantId, isAdmin, visible) => {
        const row = trashRow({ entityType: 'CORRESPONDENCE_DRAFT' });
        prisma.user.findUnique.mockResolvedValue({ tenantId });
        permissions.userHasPermission.mockResolvedValue(isAdmin);
        prisma.trashItem.findMany.mockImplementation(async ({ where }) =>
          matches(row, where) ? [row] : []
        );
        for (const query of [{}, { entityType: 'CORRESPONDENCE_DRAFT' }]) {
          const result = await service.list(userId as string, query);
          expect(result.items).toEqual(visible ? [row] : []);
          expect(result.nextCursor).toBeNull();
        }
        expect(prisma.user.findUnique).toHaveBeenCalledWith({
          where: { id: userId },
          select: { tenantId: true },
        });
      }
    );

    it.each(['SURVEY_DRAFT', 'REMINDER'])(
      'preserves administrator tenant-wide visibility for %s in general and filtered listings',
      async (entityType) => {
        const own = trashRow({ id: 'own', entityType });
        const other = trashRow({ id: 'other', entityType, deletedById: OTHER });
        const foreign = trashRow({
          id: 'foreign',
          entityType,
          tenantId: 't-2',
          deletedById: OTHER,
        });
        permissions.userHasPermission.mockResolvedValue(true);
        prisma.trashItem.findMany.mockImplementation(async ({ where }) =>
          [own, other, foreign].filter((row) => matches(row, where))
        );
        for (const query of [{}, { entityType }]) {
          const result = await service.list(U1, query);
          expect(result.items).toEqual([own, other]);
        }
      }
    );

    it.each(['SURVEY_DRAFT', 'REMINDER'])(
      'preserves regular-user own-only visibility for %s',
      async (entityType) => {
        const own = trashRow({ id: 'own', entityType });
        const other = trashRow({ id: 'other', entityType, deletedById: OTHER });
        prisma.trashItem.findMany.mockImplementation(async ({ where }) =>
          [own, other].filter((row) => matches(row, where))
        );
        for (const query of [{}, { entityType }]) {
          expect((await service.list(U1, query)).items).toEqual([own]);
        }
      }
    );
  });

  describe('restore — scope, liveness, cycles', () => {
    it('restores own item via the registered handler, then removes the card', async () => {
      prisma.trashItem.findFirst.mockResolvedValue(trashRow());
      const r = await service.restore(U1, 'trash-1');
      expect(r).toEqual({ restored: true });
      expect(handlerRestore).toHaveBeenCalledWith({ userId: U1, tenantId: TENANT }, 'ent-1');
      expect(prisma.trashItem.delete).toHaveBeenCalledWith({ where: { id: 'trash-1' } });
    });
    it('restores correspondence before removing its card and allows registration again', async () => {
      prisma.trashItem.findFirst.mockResolvedValue(
        trashRow({ entityType: 'CORRESPONDENCE_DRAFT' })
      );
      await service.restore(U1, 'trash-1');
      expect(handlers.resolve).toHaveBeenCalledWith('CORRESPONDENCE_DRAFT');
      expect(handlerRestore.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.trashItem.delete.mock.invocationCallOrder[0]
      );
      await service.registerDeleted(
        { userId: U1, tenantId: TENANT },
        { entityType: 'CORRESPONDENCE_DRAFT', entityId: 'ent-1', title: 'پیش‌نویس' }
      );
      expect(prisma.trashItem.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { entityType_entityId: { entityType: 'CORRESPONDENCE_DRAFT', entityId: 'ent-1' } },
          update: {},
        })
      );
    });
    it('surfaces card-removal failure after source restoration without claiming rollback', async () => {
      const failure = new Error('core unavailable');
      prisma.trashItem.findFirst.mockResolvedValue(
        trashRow({ entityType: 'CORRESPONDENCE_DRAFT' })
      );
      prisma.trashItem.delete.mockRejectedValueOnce(failure);
      await expect(service.restore(U1, 'trash-1')).rejects.toBe(failure);
      expect(handlerRestore).toHaveBeenCalledTimes(1);
    });
    it("rejects another user's trash row with a plain 404 — no cross-user probe", async () => {
      prisma.trashItem.findFirst.mockResolvedValue(trashRow({ deletedById: OTHER }));
      await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(handlerRestore).not.toHaveBeenCalled();
    });
    it('admin restores within its own tenant; the same admin on another tenant cannot', async () => {
      permissions.userHasPermission.mockResolvedValue(true);
      prisma.trashItem.findFirst.mockResolvedValue(trashRow({ deletedById: OTHER }));
      await expect(service.restore(U1, 'trash-1')).resolves.toEqual({ restored: true });
      prisma.trashItem.findFirst.mockResolvedValue(
        trashRow({ deletedById: OTHER, tenantId: 't-2' })
      );
      await expect(service.restore(U1, 'trash-2')).rejects.toBeInstanceOf(NotFoundException);
    });
    it.each([false, true])(
      'rejects an owner moved to another tenant, admin=%s',
      async (isAdmin) => {
        permissions.userHasPermission.mockResolvedValue(isAdmin);
        prisma.trashItem.findFirst.mockResolvedValue(trashRow({ tenantId: 't-2' }));
        await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
        expect(handlerRestore).not.toHaveBeenCalled();
        expect(prisma.trashItem.delete).not.toHaveBeenCalled();
      }
    );
    it('a missing handler is a clear error, not a silent success', async () => {
      handlers.resolve.mockReturnValue(undefined);
      prisma.trashItem.findFirst.mockResolvedValue(trashRow());
      await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.trashItem.delete).not.toHaveBeenCalled();
    });
    it('a protected / unknown entityType cannot be restored', async () => {
      prisma.trashItem.findFirst.mockResolvedValue(trashRow({ entityType: 'AUDIT_LOG' }));
      await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
    });
    it('a purged row is never restorable', async () => {
      prisma.trashItem.findFirst.mockResolvedValue(null);
      await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
    });
    it('handler failure keeps the card — the trash row is NOT deleted', async () => {
      handlerRestore.mockRejectedValue(new NotFoundException());
      prisma.trashItem.findFirst.mockResolvedValue(trashRow());
      await expect(service.restore(U1, 'trash-1')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.trashItem.delete).not.toHaveBeenCalled();
    });
  });

  describe('entity-type allowlist', () => {
    it('exactly the approved types are trashable', () => {
      expect([...TRASH_ENTITY_TYPES].sort()).toEqual(
        [
          'BLOG_POST',
          'CORRESPONDENCE_DRAFT',
          'BOM_DRAFT',
          'MEDIA',
          'STOCK_COUNT_OPEN',
          'CHECK_REQUEST_DRAFT',
          'PURCHASE_DRAFT',
          'REMINDER',
          'STOCK_TRANSFER_DRAFT',
          'SURVEY_DRAFT',
        ].sort()
      );
    });
  });

  describe('purge job — disabled by default, never destructive', () => {
    it('returns immediately without touching anything when the flag is not true', async () => {
      delete process.env.TRASH_AUTO_PURGE_ENABLED;
      await job.sweep();
      expect(prisma.trashItem.findMany).not.toHaveBeenCalled();
      expect(prisma.trashItem.updateMany).not.toHaveBeenCalled();
    });
    it('even when enabled it only MARKS rows — never physically deletes an entity or file', async () => {
      process.env.TRASH_AUTO_PURGE_ENABLED = 'true';
      prisma.trashItem.findMany.mockResolvedValue([
        { id: 'trash-1', entityType: 'REMINDER' },
        { id: 'trash-2', entityType: 'UNKNOWN_TYPE' },
      ]);
      await job.sweep();
      // allowlisted row claimed exactly once; the foreign type skipped entirely
      expect(prisma.trashItem.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.trashItem.updateMany.mock.calls[0][0].where).toEqual({
        id: 'trash-1',
        purgedAt: null,
      });
      delete process.env.TRASH_AUTO_PURGE_ENABLED;
    });
    it('a row already claimed by another worker is skipped — no double purge', async () => {
      process.env.TRASH_AUTO_PURGE_ENABLED = 'true';
      prisma.trashItem.findMany.mockResolvedValue([{ id: 'trash-1', entityType: 'REMINDER' }]);
      prisma.trashItem.updateMany.mockResolvedValue({ count: 0 });
      await job.sweep();
      expect(prisma.trashItem.updateMany).toHaveBeenCalledTimes(1);
      // count !== 1 → claim lost → nothing further happens (no second write)
      delete process.env.TRASH_AUTO_PURGE_ENABLED;
    });
  });
});
