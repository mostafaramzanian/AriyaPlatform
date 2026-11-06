import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { RequestContextService } from '../../common/request-context.service';
import type { CorrespondenceService } from './correspondence.service';
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  CorrespondenceAttachmentService,
} from './correspondence-attachment.service';

/**
 * Phase 50: the ATTACHMENT-LIST contract. The listing endpoint must apply the
 * SAME letter-visibility predicate as every other read (it takes the predicate
 * from CorrespondenceService, never a weaker local one) and must project
 * METADATA ONLY — storageKey is a server secret and never crosses the boundary.
 * The full authorization matrix (recipient/referral/manager edges, cross-tenant
 * invisibility) is the letter predicate's own responsibility and is pinned by
 * the real-Postgres integration suite; this file pins what the LIST layer adds.
 */
describe('CorrespondenceAttachmentService.listForLetter', () => {
  const TENANT = 'tenant-1';
  const USER = 'user-1';
  const LETTER = '11111111-1111-4111-8111-111111111111';

  function makeService(rows: unknown[]) {
    const findMany = jest.fn().mockResolvedValue(rows);
    const findFirst = jest.fn().mockResolvedValue({ id: LETTER });
    const prisma = {
      letter: { findFirst },
      letterAttachment: { findMany },
    };
    const correspondence = {
      visiblePredicateFor: jest
        .fn()
        .mockResolvedValue({ tenantId: TENANT, where: { OR: [{ senderId: USER }] } }),
    } as unknown as CorrespondenceService;
    const service = new CorrespondenceAttachmentService(
      prisma as never,
      {} as never,
      correspondence
    );
    return { service, findMany, findFirst, correspondence };
  }

  function withContext(run: () => Promise<unknown>): Promise<unknown> {
    RequestContextService.set({
      requestId: 'req-1',
      correlationId: 'corr-1',
      startTime: Date.now(),
      userId: USER,
      tenantId: TENANT,
    });
    return run();
  }

  it('projects metadata ONLY — storageKey never appears in the result', async () => {
    const { service, findMany } = makeService([
      {
        id: 'att-1',
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        size: 1024,
        storageKey: 'correspondence/x/y/report.pdf',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ]);

    await withContext(async () => {
      const result = await service.listForLetter(USER, LETTER);
      expect(result).toEqual([
        { id: 'att-1', fileName: 'report.pdf', mimeType: 'application/pdf', size: 1024 },
      ]);
    });

    // The query itself must not even select storageKey.
    const select = findMany.mock.calls[0][0].select as Record<string, unknown>;
    expect(Object.keys(select).sort()).toEqual(['fileName', 'id', 'mimeType', 'size']);
  });

  it('applies the SAME visibility predicate plus the tenant and throws 404 when the letter is invisible', async () => {
    const { service, findMany, findFirst, correspondence } = makeService([]);

    await withContext(async () => {
      await service.listForLetter(USER, LETTER);
    });

    expect(correspondence.visiblePredicateFor).toHaveBeenCalledWith(USER);
    // Letter existence edge: scoped by id + tenant + the caller's visibility
    // predicate — the SAME 404 contract as the letter detail and download paths.
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        AND: [{ id: LETTER, tenantId: TENANT }, { OR: [{ senderId: USER }] }],
      },
      select: { id: true },
    });
    // Attachments are queried only after the letter edge passed, by letterId.
    const args = findMany.mock.calls[0][0];
    expect(args.where).toEqual({ letterId: LETTER });
    expect(args.orderBy).toEqual({ createdAt: 'asc' });

    // The invisible-letter contract: no letter edge → 404, no attachment query.
    findFirst.mockResolvedValue(null);
    findMany.mockClear();
    await withContext(async () => {
      await expect(service.listForLetter(USER, LETTER)).rejects.toThrow(NotFoundException);
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('refuses when the request context does not belong to the caller', async () => {
    const { service } = makeService([]);

    RequestContextService.set({
      requestId: 'req-2',
      correlationId: 'corr-2',
      startTime: Date.now(),
      userId: 'someone-else',
      tenantId: TENANT,
    });

    await expect(service.listForLetter(USER, LETTER)).rejects.toThrow(ForbiddenException);
  });

  it('refuses when there is no request context at all', async () => {
    const { service } = makeService([]);
    await expect(service.listForLetter(USER, LETTER)).rejects.toThrow(ForbiddenException);
  });
});

describe('ALLOWED_ATTACHMENT_MIME_TYPES', () => {
  it('is an allowlist and deliberately excludes SVG (executable document)', () => {
    expect(ALLOWED_ATTACHMENT_MIME_TYPES.has('image/svg+xml')).toBe(false);
    expect(ALLOWED_ATTACHMENT_MIME_TYPES.has('application/pdf')).toBe(true);
    expect(ALLOWED_ATTACHMENT_MIME_TYPES.has('image/png')).toBe(true);
    expect(ALLOWED_ATTACHMENT_MIME_TYPES.has('text/html')).toBe(false);
  });
});

describe('CorrespondenceAttachmentService — the Global Search hooks', () => {
  /**
   * PHASE SEARCH-CORRESPONDENCE-3: the attachment lifecycle's ONLY writes into the index, and the only place
   * this service knows the index exists.
   *
   * THE PROPERTIES ASSERTED HERE, and why each one is a defect if it fails:
   *   * the hook fires AFTER the authoritative write — a hook that ran first would project a row that the
   *     transaction then rolled back;
   *   * a hook failure NEVER fails the business operation — an index problem must not make an upload fail;
   *   * the DETACH hook names exactly the deleted attachment's passage, because that id is not derivable once
   *     the row is gone;
   *   * a refused delete (no attachment found) withdraws nothing;
   *   * a tenant-less context projects nothing, because correspondence has no scope without a tenant.
   */
  const TENANT = 'tenant-1';
  const USER = 'user-1';
  const LETTER = '11111111-1111-4111-8111-111111111111';
  const ATTACHMENT = '5f4d3c2b-1a09-4b8c-9d7e-6f5a4b3c2d1e';

  const PDF = {
    originalname: 'report.pdf',
    mimetype: 'application/pdf',
    size: 1024,
    buffer: Buffer.from('%PDF-1.4 synthetic'),
  };

  function makeService(options: { tenantId?: string | null } = {}) {
    const letterFindFirst = jest.fn().mockResolvedValue({ id: LETTER });
    const create = jest.fn().mockResolvedValue({
      id: ATTACHMENT,
      fileName: 'report.pdf',
      mimeType: 'application/pdf',
      size: 1024,
    });
    const attachFindFirst = jest.fn().mockResolvedValue({
      id: ATTACHMENT,
      letterId: LETTER,
      storageKey: `correspondence/${LETTER}/${ATTACHMENT}/report.pdf`,
    });
    const deleteRow = jest.fn().mockResolvedValue({ id: ATTACHMENT });

    const prisma = {
      letter: { findFirst: letterFindFirst },
      letterAttachment: { create, findFirst: attachFindFirst, delete: deleteRow },
    };
    const storage = {
      upload: jest.fn().mockResolvedValue('ok'),
      getUrl: jest.fn().mockResolvedValue('https://signed'),
      delete: jest.fn().mockResolvedValue(true),
    };
    const correspondence = { visiblePredicateFor: jest.fn() } as unknown as CorrespondenceService;
    const letterSearch = {
      refresh: jest.fn().mockResolvedValue(undefined),
      withdrawAttachmentPassages: jest.fn().mockResolvedValue(undefined),
    };

    RequestContextService.set({
      requestId: 'req-hook',
      correlationId: 'corr-hook',
      startTime: Date.now(),
      userId: USER,
      tenantId: options.tenantId === undefined ? TENANT : options.tenantId,
    });

    const service = new CorrespondenceAttachmentService(
      prisma as never,
      storage as never,
      correspondence,
      letterSearch as never
    );

    return { service, letterSearch, storage, create, deleteRow, attachFindFirst };
  }

  it('refreshes the letter projection AFTER an upload commits, for the letter the file landed on', async () => {
    const { service, letterSearch, create } = makeService();

    const created = await service.upload(USER, LETTER, PDF);

    expect(created.id).toBe(ATTACHMENT);
    expect(create).toHaveBeenCalledTimes(1);
    expect(letterSearch.refresh).toHaveBeenCalledTimes(1);
    expect(letterSearch.refresh).toHaveBeenCalledWith(TENANT, LETTER);
  });

  it('returns the created row even when the projection fails, and does NOT delete the object', async () => {
    // The row is committed; a search failure must not be mistaken for a storage failure and remove the object
    // the committed row now references.
    const { service, letterSearch, storage } = makeService();
    letterSearch.refresh.mockRejectedValueOnce(new Error('index unavailable'));

    const created = await service.upload(USER, LETTER, PDF);

    expect(created.id).toBe(ATTACHMENT);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('withdraws EXACTLY the deleted attachment’s passage on detach', async () => {
    const { service, letterSearch, deleteRow } = makeService();

    const result = await service.remove(USER, ATTACHMENT);

    expect(result).toEqual({ deleted: true, id: ATTACHMENT });
    expect(deleteRow).toHaveBeenCalledWith({ where: { id: ATTACHMENT } });
    // The id is passed in because it is not derivable after the delete — the row that carried it is gone.
    expect(letterSearch.withdrawAttachmentPassages).toHaveBeenCalledTimes(1);
    expect(letterSearch.withdrawAttachmentPassages).toHaveBeenCalledWith(LETTER, [ATTACHMENT]);
  });

  it('returns the deleted id even when the withdrawal fails', async () => {
    const { service, letterSearch } = makeService();
    letterSearch.withdrawAttachmentPassages.mockRejectedValueOnce(new Error('index unavailable'));

    await expect(service.remove(USER, ATTACHMENT)).resolves.toEqual({
      deleted: true,
      id: ATTACHMENT,
    });
  });

  it('withdraws NOTHING when the attachment is not there to delete', async () => {
    const { service, letterSearch, deleteRow, attachFindFirst } = makeService();
    attachFindFirst.mockResolvedValueOnce(null);

    await expect(service.remove(USER, ATTACHMENT)).rejects.toThrow(NotFoundException);
    expect(deleteRow).not.toHaveBeenCalled();
    expect(letterSearch.withdrawAttachmentPassages).not.toHaveBeenCalled();
  });

  it('projects NOTHING for a tenant-less request context, and still uploads', async () => {
    // Correspondence has no scope without a tenant, so there is no projection the adapter would accept.
    const { service, letterSearch } = makeService({ tenantId: null });

    const created = await service.upload(USER, LETTER, PDF);

    expect(created.id).toBe(ATTACHMENT);
    expect(letterSearch.refresh).not.toHaveBeenCalled();
  });
});
