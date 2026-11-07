import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { Permissions } from '../auth/rbac/constants/permissions';
import type { IStorageProvider } from '../storage/i-storage.provider';

const MAX_SIZE = 10 * 1024 * 1024; // 10 MB — documented conservative limit
const ALLOWED_MIME = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain', 'text/csv',
]);
const BLOCKED_EXT = /\.(exe|bat|cmd|ps1|sh|js|html?|svg|dll|msi|scr|jar|php|py|vb)$/i;

@Injectable()
export class AnnouncementAttachmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionService,
    @Inject('IStorageProvider') private readonly storage: IStorageProvider,
  ) {}

  private async manager(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true } });
    if (!user?.tenantId) throw new ForbiddenException('عضویت سازمانی معتبر لازم است.');
    if (!(await this.permissions.getUserPermissions(userId)).includes(Permissions.ANNOUNCEMENTS_MANAGE))
      throw new ForbiddenException('مجوز مدیریت اطلاعیه‌ها لازم است.');
    return user.tenantId;
  }

  /** Upload to an existing tenant-owned announcement (draft or editable state). */
  async upload(userId: string, announcementId: string, file: { originalname: string; mimetype: string; size: number; buffer: Buffer }) {
    const tenantId = await this.manager(userId);
    const ann = await this.prisma.announcement.findFirst({ where: { id: announcementId, tenantId } });
    if (!ann) throw new NotFoundException('اطلاعیه یافت نشد.');
    if (ann.status !== 'DRAFT') throw new BadRequestException('فقط پیش‌نویس قابل ویرایش است.');
    if (!file?.buffer?.length) throw new BadRequestException('فایل خالی است.');
    if (file.size > MAX_SIZE) throw new BadRequestException('حجم فایل بیش از ۱۰ مگابایت است.');
    const name = (file.originalname || 'file').replace(/[/\\?%*:|"<>]/g, '_').slice(-180);
    if (BLOCKED_EXT.test(name)) throw new BadRequestException('نوع فایل مجاز نیست.');
    const mime = file.mimetype?.toLowerCase() ?? '';
    if (!ALLOWED_MIME.has(mime)) throw new BadRequestException('نوع فایل مجاز نیست.');

    const id = randomUUID();
    const storageKey = `announcements/${tenantId}/${announcementId}/${id}/${name}`;
    try {
      await this.storage.upload(storageKey, file.buffer, mime);
    } catch {
      throw new BadRequestException('بار‌گذاری فایل ناموفق بود.');
    }
    try {
      return await this.prisma.announcementAttachment.create({
        data: { id, announcementId, tenantId, uploaderId: userId, fileName: name, mimeType: mime, sizeBytes: file.size, storageKey, status: 'LINKED' },
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
      });
    } catch (e) {
      await this.storage.delete(storageKey).catch(() => false);
      throw e;
    }
  }

  async remove(userId: string, attachmentId: string) {
    const tenantId = await this.manager(userId);
    const att = await this.prisma.announcementAttachment.findFirst({
      where: { id: attachmentId, tenantId },
      include: { announcement: { select: { status: true } } },
    });
    if (!att) throw new NotFoundException('پیوست یافت نشد.');
    if (att.announcement.status !== 'DRAFT') throw new BadRequestException('فقط پیش‌نویس قابل ویرایش است.');
    await this.prisma.announcementAttachment.delete({ where: { id: att.id } });
    await this.storage.delete(att.storageKey).catch(() => false); // storage cleanup is best-effort; row is gone
    return { removed: true };
  }

  /**
   * Signed download URL. Management sees all tenant attachments; employees
   * only attachments of announcements currently visible to them (audience-aware).
   */
  async downloadUrl(userId: string, attachmentId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true } });
    if (!user?.tenantId) throw new ForbiddenException('عضویت سازمانی معتبر لازم است.');
    const att = await this.prisma.announcementAttachment.findFirst({
      where: { id: attachmentId, tenantId: user.tenantId, status: 'LINKED' },
      include: { announcement: { select: { status: true, startsAt: true, endsAt: true, audienceMode: true,
        userRecipients: { where: { userId }, select: { userId: true } },
        groupRecipients: { select: { groupKey: true } } } } },
    });
    if (!att) throw new NotFoundException('پیوست یافت نشد.');
    const isManager = (await this.permissions.getUserPermissions(userId)).includes(Permissions.ANNOUNCEMENTS_MANAGE);
    if (!isManager) {
      const ann = att.announcement;
      const now = new Date();
      const inWindow = ann.status === 'PUBLISHED' &&
        (!ann.startsAt || ann.startsAt <= now) && (!ann.endsAt || ann.endsAt > now);
      const visible = inWindow && (
        ann.audienceMode === 'ALL' ||
        (ann.audienceMode === 'USERS' && ann.userRecipients.length > 0) ||
        (ann.audienceMode === 'GROUPS' && ann.groupRecipients.length > 0 && await this.isGroupMember(userId, user.tenantId, ann.groupRecipients.map((g) => g.groupKey)))
      );
      if (!visible) throw new NotFoundException('پیوست یافت نشد.');
    }
    const url = await this.storage.getUrl(att.storageKey, { fileName: att.fileName, mimeType: att.mimeType });
    return { url };
  }

  private async isGroupMember(_userId: string, _tenantId: string, _keys: string[]): Promise<boolean> {
    // Fail-closed until the HR directory contract lands (see service TODO).
    return false;
  }
}
