import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { CorrespondencePrismaService } from './database/correspondence-prisma.service';
import { RequestContextService } from '../../common/request-context.service';
import { IStorageProvider } from '../../storage/i-storage.provider';
import { CorrespondenceService } from './correspondence.service';
import type { UploadedAttachmentFile } from './correspondence-attachment.service';

export interface SignatureRefDto {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  url?: string;
}

/**
 * THE SIGNATURE FILE POLICY — deliberately NOT the general attachment allowlist. A signature is
 * an image and nothing else: PNG or JPEG, at most 2 MB (the limit the UI has always stated; the
 * shared 10 MB attachment ceiling was wrong here and is corrected). The client's `mimetype`
 * header is never trusted — the bytes themselves are sniffed for the PNG/JPEG magic numbers, so
 * a `.pdf` or `.svg` renamed to `signature.png` still fails.
 */
export const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;
const SIGNATURE_MIME_BY_MAGIC: ReadonlyArray<{ mime: string; magic: readonly number[] }> = [
  { mime: 'image/png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', magic: [0xff, 0xd8, 0xff] },
];

function sniffImageMime(buffer: Buffer): string | null {
  for (const { mime, magic } of SIGNATURE_MIME_BY_MAGIC) {
    if (magic.every((byte, i) => buffer[i] === byte)) return mime;
  }
  return null;
}

@Injectable()
export class CorrespondenceSignatureService {
  private readonly logger = new Logger(CorrespondenceSignatureService.name);

  constructor(
    private prisma: CorrespondencePrismaService,
    @Inject('IStorageProvider') private storage: IStorageProvider,
    /*
     * The letter-visibility predicate lives in CorrespondenceService: a recipient who may SEE a
     * letter may also see the signature attached to it, under exactly the same edge rule — never
     * because they guessed a signature id. One direction only: the service does not depend on us.
     */
    private correspondence: CorrespondenceService,
  ) {}

  private scope(userId: string): { userId: string; tenantId: string | null } {
    const context = RequestContextService.get();

    if (!userId || !context?.userId || context.userId !== userId) {
      throw new NotFoundException('Correspondence context is required');
    }

    return { userId, tenantId: context.tenantId ?? null };
  }

  /**
   * Admin path: a privileged actor (HR registrar / user admin) registers a
   * signature for ANOTHER user — e.g. while onboarding a new employee. The
   * row is still scoped to the ACTOR'S tenant and to the TARGET user, so the
   * signature is later owned by that user and resolvable only by them (or by
   * the same admin route) — never cross-tenant.
   */
  async uploadForUser(
    actorUserId: string,
    targetUserId: string,
    file: UploadedAttachmentFile | undefined,
  ): Promise<SignatureRefDto> {
    const context = RequestContextService.get();

    if (!actorUserId || !context?.userId || context.userId !== actorUserId || !targetUserId) {
      throw new NotFoundException('Correspondence context is required');
    }

    return this.persist({ userId: targetUserId, tenantId: context.tenantId ?? null }, file);
  }

  /**
   * The caller's own most recent signature, if any — the "profile" signature
   * captured at registration or uploaded from the composer. Used to prefill
   * the compose preview and to attach the signature on send.
   */
  async latestFor(userId: string): Promise<SignatureRefDto | null> {
    const scope = this.scope(userId);

    const signature = await this.prisma.letterSignature.findFirst({
      where: { userId: scope.userId, tenantId: scope.tenantId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, fileName: true, mimeType: true, size: true, storageKey: true },
    });

    if (!signature) {
      return null;
    }

    const url = await this.storage.getUrl(signature.storageKey, {
      fileName: signature.fileName,
      mimeType: signature.mimeType,
    });

    return {
      id: signature.id,
      fileName: signature.fileName,
      mimeType: signature.mimeType,
      size: signature.size,
      url,
    };
  }

  async upload(userId: string, file: UploadedAttachmentFile | undefined): Promise<SignatureRefDto> {
    return this.persist(this.scope(userId), file);
  }

  private async persist(
    scope: { userId: string; tenantId: string | null },
    file: UploadedAttachmentFile | undefined,
  ): Promise<SignatureRefDto> {
    if (!file?.buffer?.length) {
      throw new BadRequestException('Signature file is required');
    }

    const size = file.size ?? file.buffer.length;
    const mimeType = file.mimetype ?? '';

    if (size > MAX_SIGNATURE_BYTES) {
      throw new PayloadTooLargeException('امضا نمی‌تواند بیش از ۲ مگابایت باشد.');
    }

    const detected = sniffImageMime(file.buffer);
    if (!detected || (mimeType && detected !== mimeType && mimeType !== 'image/x-png')) {
      throw new BadRequestException('امضا باید یک تصویر PNG یا JPEG سالم باشد.');
    }
    const verifiedMime = detected;

    const id = randomUUID();
    const fileName = this.safeFileName(file.originalname, id);
    const storageKey = `correspondence/signatures/${scope.userId}/${id}/${fileName}`;

    try {
      await this.storage.upload(storageKey, file.buffer, verifiedMime);
    } catch (err) {
      this.logger.error({ err }, 'Signature storage upload failed');
      throw new InternalServerErrorException('Failed uploading signature');
    }

    try {
      const row = await this.prisma.letterSignature.create({
        data: {
          id,
          tenantId: scope.tenantId,
          userId: scope.userId,
          fileName,
          mimeType: verifiedMime,
          size,
          storageKey,
        },
        select: { id: true, fileName: true, mimeType: true, size: true },
      });

      const url = await this.storage.getUrl(storageKey, { fileName, mimeType: verifiedMime });
      return { ...row, url };
    } catch (err) {
      this.logger.error({ err }, 'Signature row insert failed — cleaning up storage');
      try {
        await this.storage.delete(storageKey);
      } catch (cleanupErr) {
        this.logger.warn({ err: cleanupErr }, 'Failed cleaning up signature after DB failure');
      }
      throw new InternalServerErrorException('Failed creating signature record');
    }
  }

  /** Resolves a short-lived download URL for a signature the caller owns. */
  async resolveDownloadFor(userId: string, signatureId: string): Promise<SignatureRefDto> {
    const scope = this.scope(userId);

    const signature = await this.prisma.letterSignature.findFirst({
      where: { id: signatureId, userId: scope.userId, tenantId: scope.tenantId },
      select: { id: true, fileName: true, mimeType: true, size: true, storageKey: true },
    });

    if (!signature) {
      throw new NotFoundException('Signature not found');
    }

    const url = await this.storage.getUrl(signature.storageKey, {
      fileName: signature.fileName,
      mimeType: signature.mimeType,
    });

    return {
      id: signature.id,
      fileName: signature.fileName,
      mimeType: signature.mimeType,
      size: signature.size,
      url,
    };
  }

  /**
   * The signature attached to a VIEWABLE letter, resolved under the letter's own authorization
   * edge — this is what lets a legitimate recipient (and the A4 print path) see the image
   * without opening the owner-only `/signatures/:id/download` route. No storageKey, no guessable
   * id accepted: the caller names the LETTER, and the server decides which signature is inside.
   */
  async resolveForLetter(userId: string, letterId: string): Promise<SignatureRefDto | null> {
    const scope = this.scope(userId);
    const { tenantId, where } = await this.correspondence.visiblePredicateFor(userId);

    const letter = await this.prisma.letter.findFirst({
      where: { id: letterId, tenantId, AND: [where] },
      select: { signatureId: true },
    });
    if (!letter) {
      throw new NotFoundException('نامه یافت نشد.');
    }
    if (!letter.signatureId) {
      return null;
    }

    const signature = await this.prisma.letterSignature.findFirst({
      where: { id: letter.signatureId, tenantId: scope.tenantId ?? tenantId },
      select: { id: true, fileName: true, mimeType: true, size: true, storageKey: true },
    });
    if (!signature) {
      return null;
    }

    const url = await this.storage.getUrl(signature.storageKey, {
      fileName: signature.fileName,
      mimeType: signature.mimeType,
    });
    return {
      id: signature.id,
      fileName: signature.fileName,
      mimeType: signature.mimeType,
      size: signature.size,
      url,
    };
  }

  /** Removes an UNUSED signature owned by the caller — a signature attached to a letter refuses. */
  async remove(userId: string, signatureId: string): Promise<{ deleted: true; id: string }> {
    const scope = this.scope(userId);

    const signature = await this.prisma.letterSignature.findFirst({
      where: { id: signatureId, userId: scope.userId, tenantId: scope.tenantId },
      select: { id: true, storageKey: true },
    });

    if (!signature) {
      throw new NotFoundException('Signature not found');
    }

    /*
     * The FK is ON DELETE SET NULL: deleting a signature that a letter still references would
     * silently erase that letter's visual signature — a sent letter's history rewritten by a
     * profile cleanup. Referenced signatures are refused outright; only an asset no letter uses
     * may be removed.
     */
    const referenced = await this.prisma.letter.count({ where: { signatureId: signature.id } });
    if (referenced > 0) {
      throw new BadRequestException('این امضا در نامه‌ای استفاده شده و قابل حذف نیست.');
    }

    await this.prisma.letterSignature.delete({ where: { id: signature.id } });

    try {
      await this.storage.delete(signature.storageKey);
    } catch (err) {
      this.logger.warn({ err }, 'Failed deleting signature object after row delete');
    }

    return { deleted: true, id: signature.id };
  }

  private safeFileName(original: string | undefined, fallbackId: string): string {
    const base = (original ?? '').split(/[\\/]/).pop() ?? '';
    const cleaned = base
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/_{2,}/g, '_')
      .replace(/^[._]+/, '')
      .slice(-120);

    return cleaned.length > 0 ? cleaned : `signature-${fallbackId.slice(0, 8)}`;
  }
}
