import { Test, TestingModule } from '@nestjs/testing';
import { MediaService } from './media.service';
import { CmsPrismaService } from '../../../database/cms-prisma.service';

describe('MediaService', () => {
  let service: MediaService;
  const mockStorage = {
    upload: jest.fn(),
    getUrl: jest.fn(),
    delete: jest.fn(),
  };
  const mockPrisma: any = {
    media: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    blogPost: {
      count: jest.fn().mockResolvedValue(0),
    },
  } as any;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MediaService,
        { provide: CmsPrismaService, useValue: mockPrisma },
        { provide: 'IStorageProvider', useValue: mockStorage },
      ],
    }).compile();

    service = module.get<MediaService>(MediaService);
    jest.clearAllMocks();
  });

  it('uploads file and creates media row', async () => {
    const fakeFile: any = {
      originalname: 'a.png',
      buffer: Buffer.from('x'),
      mimetype: 'image/png',
      size: 1,
    };
    mockStorage.upload.mockResolvedValue('http://minio/media/a.png');
    mockPrisma.media.create.mockResolvedValue({ id: '1', name: 'a.png' });

    const res = await service.uploadFile(fakeFile, 'user-1');
    expect(mockStorage.upload).toHaveBeenCalled();
    expect(mockPrisma.media.create).toHaveBeenCalled();
    expect(res).toHaveProperty('id');
  });

  it('softDelete registers the row in central Trash and publishes the change', async () => {
    const trash = { registerDeleted: jest.fn().mockResolvedValue(undefined) };
    const svc = new MediaService(mockPrisma, mockStorage as any, undefined, trash as any);
    mockPrisma.media.findUnique.mockResolvedValue({ id: 'm1', name: 'doc.pdf', deletedAt: null });
    mockPrisma.blogPost.count.mockResolvedValue(0);
    mockPrisma.media.update.mockResolvedValue({ id: 'm1', deletedAt: new Date() });

    await svc.softDelete('m1');

    expect(mockPrisma.media.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'm1' } })
    );
    expect(trash.registerDeleted).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entityType: 'MEDIA', entityId: 'm1', title: 'doc.pdf' })
    );
  });

  it('refuses to soft-delete media used as a featured image of published content', async () => {
    const svc = new MediaService(mockPrisma, mockStorage as any);
    mockPrisma.media.findUnique.mockResolvedValue({ id: 'm2', name: 'hero.png', deletedAt: null });
    mockPrisma.blogPost.count.mockResolvedValue(1);

    await expect(svc.softDelete('m2')).rejects.toThrow(/قابل حذف نیست/);
    expect(mockPrisma.media.update).not.toHaveBeenCalled();
  });

  it('guard covers every persisted reference path, not just the featured image FK', async () => {
    const svc = new MediaService(mockPrisma, mockStorage as any);
    mockPrisma.media.findUnique.mockResolvedValue({
      id: 'm3',
      name: 'hero.png',
      deletedAt: null,
      url: 'http://minio/cms/uuid-key',
      path: 'cms/uuid-key',
    });
    mockPrisma.blogPost.count.mockResolvedValue(0);

    await svc.softDelete('m3');

    const where = mockPrisma.blogPost.count.mock.calls[0][0].where;
    expect(where.status).toBe('PUBLISHED');
    expect(where.deletedAt).toBeNull();
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { featuredImageId: 'm3' },
        { content: { contains: 'http://minio/cms/uuid-key' } },
        { content: { contains: 'cms/uuid-key' } },
        { seoMetadata: { is: { ogImage: 'http://minio/cms/uuid-key' } } },
        { seoMetadata: { is: { ogImage: 'cms/uuid-key' } } },
      ])
    );
    // Any single hit — featured image, inline url, inline path, or og:image —
    // blocks the delete with the same Persian message.
    mockPrisma.blogPost.count.mockResolvedValue(1);
    mockPrisma.media.findUnique.mockResolvedValue({
      id: 'm4',
      name: 'x.png',
      deletedAt: null,
      url: 'u',
      path: 'p',
    });
    await expect(svc.softDelete('m4')).rejects.toThrow(/قابل حذف نیست/);
  });

  it('allows soft-delete when references exist only on drafts (count stays zero)', async () => {
    const svc = new MediaService(mockPrisma, mockStorage as any);
    mockPrisma.media.findUnique.mockResolvedValue({
      id: 'm5',
      name: 'draft-only.png',
      deletedAt: null,
      url: 'u5',
      path: 'p5',
    });
    mockPrisma.blogPost.count.mockResolvedValue(0);
    mockPrisma.media.update.mockResolvedValue({ id: 'm5', deletedAt: new Date() });

    await expect(svc.softDelete('m5')).resolves.toMatchObject({ id: 'm5' });
    // The published-only predicate is what makes draft references non-blocking.
    expect(mockPrisma.blogPost.count.mock.calls[0][0].where.status).toBe('PUBLISHED');
  });

  it('registered Trash handler restores and previews only deleted media', async () => {
    let handler: any;
    const svc = new MediaService(mockPrisma, mockStorage as any, undefined, undefined, {
      register: (type: string, h: any) => (handler = h),
    } as any);
    svc.onModuleInit();
    expect(handler).toBeDefined();

    mockPrisma.media.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    await handler.restore({ userId: 'u1' }, 'm1');
    expect(mockPrisma.media.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'm1', deletedAt: { not: null } } })
    );

    mockPrisma.media.findFirst = jest.fn().mockResolvedValue({
      name: 'doc.pdf',
      mimeType: 'application/pdf',
      size: 10,
      createdAt: new Date(),
    });
    const preview = await handler.preview({ userId: 'u1' }, 'm1');
    expect(preview.title).toBe('doc.pdf');

    mockPrisma.media.findFirst.mockResolvedValue(null);
    await expect(handler.preview({ userId: 'u1' }, 'gone')).rejects.toThrow();
  });

  it('cleans up storage on DB failure', async () => {
    const fakeFile: any = {
      originalname: 'b.pdf',
      buffer: Buffer.from('x'),
      mimetype: 'application/pdf',
      size: 2,
    };
    mockStorage.upload.mockResolvedValue('http://minio/media/b.pdf');
    mockPrisma.media.create.mockRejectedValue(new Error('DB error'));
    mockStorage.delete.mockResolvedValue(true);

    await expect(service.uploadFile(fakeFile, 'user-1')).rejects.toThrow();
    expect(mockStorage.upload).toHaveBeenCalled();
    expect(mockPrisma.media.create).toHaveBeenCalled();
    expect(mockStorage.delete).toHaveBeenCalled();
  });
});
