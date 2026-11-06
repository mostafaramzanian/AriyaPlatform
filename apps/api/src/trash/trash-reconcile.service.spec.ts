import { TrashReconcileService } from './trash-reconcile.service';
import { PrismaService } from '../database/prisma.service';
import type { TrashHandler } from './trash-handler.contract';

/** The shape the reconcile sweep actually consumes from the registry token. */
interface RegistryIterable {
  entries(): Iterable<[string, TrashHandler]>;
}

interface TrashRow {
  entityId: string;
  tenantId: string | null;
  deletedById: string | null;
  title: string;
}

function handlerWith(listTrashed: jest.Mock): TrashHandler {
  return { listTrashed, restore: jest.fn() } satisfies TrashHandler;
}

function makeService(over: { trashed?: TrashRow[]; existing?: string[]; entityType?: string }) {
  const prisma = {
    trashItem: {
      findMany: jest.fn().mockResolvedValue((over.existing ?? []).map((id) => ({ entityId: id }))),
      upsert: jest.fn().mockResolvedValue({}),
    },
  };
  const handler = handlerWith(jest.fn().mockResolvedValue(over.trashed ?? []));
  const registry: RegistryIterable = {
    entries: () => [[over.entityType ?? 'STOCK_TRANSFER_DRAFT', handler]],
  };
  const svc = new TrashReconcileService(prisma as unknown as PrismaService, registry);
  return { svc, prisma, handler };
}

describe('TrashReconcileService', () => {
  it('re-registers an orphaned trashed entity with its real actor and tenant', async () => {
    const { svc, prisma } = makeService({
      trashed: [{ entityId: 'e1', tenantId: 'tenant-1', deletedById: 'u9', title: 'انتقال X' }],
    });
    const r = await svc.sweep();
    expect(r.registered).toBe(1);
    expect(prisma.trashItem.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          entityType: 'STOCK_TRANSFER_DRAFT',
          entityId: 'e1',
          tenantId: 'tenant-1',
          deletedById: 'u9',
        }),
      })
    );
  });

  it('is idempotent — a second sweep over the same orphan does not duplicate', async () => {
    const { svc, prisma } = makeService({
      trashed: [{ entityId: 'e1', tenantId: 't', deletedById: 'u', title: 'x' }],
      existing: ['e1'],
    });
    const r = await svc.sweep();
    expect(r.registered).toBe(0);
    expect(prisma.trashItem.upsert).not.toHaveBeenCalled();
  });

  it('falls back to a system deleter when the source row predates actor persistence', async () => {
    const { svc, prisma } = makeService({
      trashed: [{ entityId: 'e2', tenantId: 't', deletedById: null, title: 'x' }],
    });
    await svc.sweep();
    expect(prisma.trashItem.upsert.mock.calls[0][0].create.deletedById).toBe('trash-reconcile');
  });

  it('keeps scanning other entity types when one scan fails', async () => {
    const prisma = {
      trashItem: {
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };
    const bad = handlerWith(jest.fn().mockRejectedValue(new Error('db down')));
    const good = handlerWith(
      jest.fn().mockResolvedValue([{ entityId: 'e9', tenantId: 't', deletedById: 'u', title: 'x' }])
    );
    const registry: RegistryIterable = {
      entries: () => [
        ['BROKEN', bad],
        ['STOCK_TRANSFER_DRAFT', good],
      ],
    };
    const svc = new TrashReconcileService(prisma as unknown as PrismaService, registry);
    const r = await svc.sweep();
    expect(r.failed).toBe(1);
    expect(r.registered).toBe(1);
  });
});
