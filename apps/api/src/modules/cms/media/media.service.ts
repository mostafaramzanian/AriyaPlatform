import { TRASH_HANDLERS } from '../../../trash/trash-handler.contract';
import { TrashService } from '../../../trash/trash.service';
import { RequestContextService } from '../../../common/request-context.service';
import {
  Injectable,
  Optional,
  Inject,
  InternalServerErrorException,
  ConflictException,
  NotFoundException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { CmsChangeFanout } from '../cms-realtime';
import { CmsPrismaService } from '../../../database/cms-prisma.service';
import { IStorageProvider } from '../../../storage/i-storage.provider';
import { Prisma } from '../../../generated/cms-client';
import { randomUUID } from 'crypto';
import { normalizeSlug } from '../common/sanitize.util';

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  constructor(
    private readonly prisma: CmsPrismaService,
    @Inject('IStorageProvider') private readonly storage: IStorageProvider,
    @Optional() private readonly fanout?: CmsChangeFanout,
    @Optional() private readonly trash?: TrashService,
    @Optional()
    @Inject(TRASH_HANDLERS)
    private readonly trashHandlers?: {
      register(t: string, h: import('../../../trash/trash-handler.contract').TrashHandler): void;
    }
  ) {}

  onModuleInit() {
    this.trashHandlers?.register('MEDIA', {
      listTrashed: async (limit) => {
        const rows = await this.prisma.media.findMany({
          where: { deletedAt: { not: null } },
          orderBy: { deletedAt: 'asc' },
          take: limit,
          select: { id: true, name: true, uploadedBy: true },
        });
        return rows.map((r) => ({
          entityId: r.id,
          tenantId: null,
          deletedById: r.uploadedBy ?? null,
          title: r.name,
        }));
      },
      restore: async (_actor, id) => {
        const r = await this.prisma.media.updateMany({
          where: { id, deletedAt: { not: null } },
          data: { deletedAt: null },
        });
        if (r.count === 0) throw new NotFoundException('Media no longer restorable');
      },
      preview: async (_actor, id) => {
        const media = await this.prisma.media.findFirst({
          where: { id, deletedAt: { not: null } },
          select: { name: true, mimeType: true, size: true, createdAt: true },
        });
        if (!media) throw new NotFoundException('Media no longer viewable');
        return { ...media, title: media.name };
      },
    });
  }

  private mimeToMediaType(mime: string) {
    const lower = (mime || '').toLowerCase();
    if (lower.startsWith('image/')) return 'IMAGE';
    if (lower.startsWith('video/')) return 'VIDEO';
    if (lower.startsWith('audio/')) return 'AUDIO';
    // treat common document types as DOCUMENT
    if (
      lower === 'application/pdf' ||
      lower.startsWith('text/') ||
      lower.includes('officedocument') ||
      lower.includes('sheet') ||
      lower.includes('msword')
    )
      return 'DOCUMENT';
    return null;
  }

  async uploadFile(
    file: any,
    uploadedBy?: string,
    extras?: { altText?: string; caption?: string; tags?: string[]; metadata?: any }
  ) {
    if (!file || !file.buffer) throw new BadRequestException('No file provided');
    const mediaType = this.mimeToMediaType(file.mimetype);
    if (!mediaType) {
      // validation error - unsupported media
      throw new BadRequestException(`Unsupported MIME type: ${file.mimetype}`);
    }

    const id = randomUUID();
    const safeName = file.originalname ? file.originalname.replace(/[^a-zA-Z0-9.\- _]/g, '') : id;
    const slug = normalizeSlug((safeName || id).replace(/\.[^.]+$/, '')) + '-' + id.slice(0, 8);
    const key = `media/${slug}/${safeName}`;

    // Upload to storage
    let url: string;
    try {
      url = await this.storage.upload(key, file.buffer, file.mimetype);
    } catch (e) {
      this.logger.error({ err: e }, 'Storage upload failed');
      throw new InternalServerErrorException('Failed uploading file to storage');
    }

    // Create DB row
    const data: Prisma.MediaCreateInput = {
      id,
      name: file.originalname,
      slug,
      type: mediaType as any,
      mimeType: file.mimetype,
      size: file.size,
      path: key,
      url,
      altText: extras?.altText,
      caption: extras?.caption,
      tags: extras?.tags ?? [],
      metadata: extras?.metadata ?? undefined,
      uploadedBy: uploadedBy ?? 'unknown',
    } as any;

    try {
      const created = await this.prisma.media.create({ data });
      await this.fanout?.emit(uploadedBy, 'media', created.id);
      return created;
    } catch (err) {
      this.logger.error({ err }, 'DB insert failed after storage upload - attempting cleanup');
      // attempt cleanup
      try {
        await this.storage.delete(key);
      } catch (cleanupErr) {
        this.logger.warn({ err: cleanupErr }, 'Failed to cleanup storage after DB failure');
      }
      throw new InternalServerErrorException('Failed creating media record');
    }
  }

  async getById(id: string) {
    if (!id) throw new NotFoundException('Media not found');
    const row = await this.prisma.media.findUnique({ where: { id } });
    if (!row || row.deletedAt) throw new NotFoundException('Media not found');
    return row;
  }

  async softDelete(id: string) {
    const existing = await this.prisma.media.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Media not found');
    if (existing.deletedAt) throw new NotFoundException('Media already deleted');
    // Dependency guard — every persisted reference path is checked, not just
    // the declared FK. Published posts can embed the media `url` or the
    // storage `path` inline in `content` (markdown/HTML body) or via
    // `seoMetadata.ogImage`. Both values are unique storage identifiers, so a
    // contains-match cannot collide with unrelated text. Draft references do
    // not block deletion — they resolve to 404 only after publish.
    const inUse = await this.prisma.blogPost.count({
      where: {
        status: 'PUBLISHED',
        deletedAt: null,
        OR: [
          { featuredImageId: id },
          { content: { contains: existing.url } },
          { content: { contains: existing.path } },
          { seoMetadata: { is: { ogImage: existing.url } } },
          { seoMetadata: { is: { ogImage: existing.path } } },
        ],
      },
    });
    if (inUse > 0) {
      throw new ConflictException('این رسانه در محتوای منتشرشده استفاده می‌شود و قابل حذف نیست.');
    }
    const updated = await this.prisma.media.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    try {
      const ctx = RequestContextService.get();
      await this.trash?.registerDeleted(
        { userId: ctx?.userId ?? '', tenantId: ctx?.tenantId ?? null },
        { entityType: 'MEDIA', entityId: id, title: existing.name ?? id }
      );
    } catch {
      // best-effort — the soft delete itself already committed
    }
    await this.fanout?.emit(undefined, 'media', id);
    return updated;
  }
}
