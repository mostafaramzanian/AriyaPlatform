import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../database/prisma.service';
import type { User } from '../generated/core-client';
import { escapeHtml } from '../common/sanitize.util';
import {
  PHONE_LOOKUP_CANDIDATE_LIMIT,
  canonicalPhoneMatches,
  phoneLookupSuffix,
} from '../common/phone-identity';
import { UpdateUserProfileDto } from './dto/update-user-profile.dto';
import { CreateUserDto } from './dto/create-user.dto';
import { RequestContextService } from '../common/request-context.service';
import { IStorageProvider } from '../storage/i-storage.provider';
import { PrincipalRevocationService } from '../auth/principal-revocation.service';

/**
 * The in-memory upload multer's `memoryStorage` produces for avatars — the
 * four fields this service actually reads. Structural on purpose: multer has
 * no installed type declarations in this repo, so this is the contract both
 * the controller parameter and this method bind to.
 */
export interface UploadedAvatarFile {
  readonly mimetype: string;
  readonly size: number;
  readonly originalname: string;
  readonly buffer: Buffer;
}

/** What `AuthService.register` sanitizes before handing to `create`. */
export interface CreateUserInput {
  readonly email: string;
  readonly password: string;
  readonly firstName?: string;
  readonly lastName?: string;
}

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    @Inject('IStorageProvider') private readonly storageProvider: IStorageProvider,
    /**
     * Phase 7.29: the one revocation act. Injected here because the ADMINISTRATIVE revocation path
     * is a users-surface operation ("this account's access ends now") while the identity it revokes
     * belongs to auth — and both must run the same ordered act rather than two similar ones.
     */
    private readonly revocation: PrincipalRevocationService
  ) {}

  /**
   * The public projection of a Core user row: everything except the two
   * security-version fields. `delete` on a spread copy (rather than a
   * destructuring discard) so no binding is declared without being read.
   */
  private safeUser(user: User | null): Omit<User, 'passwordHash' | 'tokenVersion'> | null {
    if (!user) return null;
    const safe: Partial<User> = { ...user };
    delete safe.passwordHash;
    delete safe.tokenVersion;
    return safe as Omit<User, 'passwordHash' | 'tokenVersion'>;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  /**
   * The account that owns a mobile number, or `null` when no single account does.
   *
   * WHY THIS IS NOT `findUnique({ where: { phone } })`. `User.phone` is neither unique nor indexed —
   * the profile validator accepts the separators a person types, and two colleagues may genuinely
   * share an office line — so an equality query would miss every number stored in another style
   * («۰۹۱۲ ۳۴۵ ۶۷۸۹» vs «0912-345-6789» vs «+989123456789») and a `findUnique` would be impossible
   * anyway.
   *
   * SO THE QUERY NARROWS AND THE CODE DECIDES. The database is asked for rows whose stored value ends
   * with the same four digits (the most selective filter the column can answer), and
   * `canonicalPhoneMatches` then applies the ONE matching rule — the same rule the pure module
   * tests — to the candidates it received.
   *
   * THE CAP IS A REFUSAL, NOT A TRUNCATION. If the narrowing returns more rows than the cap, this
   * method answers `null` rather than picking a winner out of an arbitrary subset: `null` reaches the
   * caller as the same neutral sentence as "no such account", which is the only safe answer when the
   * platform cannot tell WHICH account a number belongs to.
   */
  async findByPhone(phone: string) {
    const suffix = phoneLookupSuffix(phone);
    if (!suffix) return null;

    const candidates = await this.prisma.user.findMany({
      where: { phone: { endsWith: suffix } },
      take: PHONE_LOOKUP_CANDIDATE_LIMIT + 1,
    });

    if (candidates.length > PHONE_LOOKUP_CANDIDATE_LIMIT) return null;

    return canonicalPhoneMatches(candidates, phone);
  }

  async create(data: CreateUserInput) {
    const passwordHash = await bcrypt.hash(data.password, 12);
    const firstName = data.firstName ? escapeHtml(data.firstName) : '';
    const lastName = data.lastName ? escapeHtml(data.lastName) : '';
    const user = await this.prisma.user.create({
      data: {
        email: data.email,
        passwordHash,
        firstName,
        lastName,
      },
    });
    return user;
  }

  /**
   * Admin-provisioned account (HR onboarding). The tenant comes from the
   * REQUEST CONTEXT, never the body; the person is created as `EMPLOYEE` —
   * the status the directory and HR linkage actually mean. When the caller
   * omits `password`, a strong temporary secret is generated and returned
   * once so the registrar can hand it to the person.
   */
  async adminCreate(dto: CreateUserDto) {
    const tenantId = RequestContextService.get()?.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant context is required to create a user');
    }

    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('A user with this email already exists');
    }

    const temporaryPassword = dto.password ? null : `Aria-${randomBytes(9).toString('base64url')}`;
    const passwordHash = await bcrypt.hash(dto.password ?? (temporaryPassword as string), 12);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName: dto.firstName?.trim() ? escapeHtml(dto.firstName.trim()) : null,
        lastName: dto.lastName?.trim() ? escapeHtml(dto.lastName.trim()) : null,
        phone: dto.phone?.trim() ? dto.phone.trim() : null,
        status: 'EMPLOYEE',
        tenantId,
      },
    });

    return { user: this.safeUser(user), ...(temporaryPassword ? { temporaryPassword } : {}) };
  }

  async findById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  async findByIdSafe(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    return this.safeUser(user);
  }

  async updateSelfProfile(userId: string, dto: UpdateUserProfileDto) {
    // Phase 49D-1 self-edit boundary: only firstName/lastName/phone are ever
    // written here. The organization attributes added in 49D-1 (department,
    // jobTitle, extension, managerId) are organization-controlled and must never
    // be self-settable. Two independent layers enforce that: UpdateUserProfileDto
    // does not declare them (the global ValidationPipe runs with `whitelist` +
    // `forbidNonWhitelisted`, so sending them is rejected outright), and this
    // method builds `data` from an explicit field list rather than spreading dto.
    const data: Record<string, string | null> = {};
    if (dto.firstName !== undefined)
      data.firstName = dto.firstName?.trim() ? escapeHtml(dto.firstName.trim()) : null;
    if (dto.lastName !== undefined)
      data.lastName = dto.lastName?.trim() ? escapeHtml(dto.lastName.trim()) : null;
    if (dto.phone !== undefined) data.phone = dto.phone?.trim() ? dto.phone.trim() : null;

    if (Object.keys(data).length === 0) {
      return this.findByIdSafe(userId);
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data,
    });

    return this.safeUser(updated);
  }

  async getLoginHistory(userId: string) {
    return this.prisma.auditLog.findMany({
      where: {
        userId,
        action: { in: ['login', 'login_failed'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        action: true,
        success: true,
        reason: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
      },
    });
  }

  async listSessions(userId: string) {
    return this.prisma.refreshToken.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        createdAt: true,
        expiresAt: true,
        revoked: true,
      },
    });
  }

  async revokeSession(userId: string, sessionId: string) {
    const result = await this.prisma.refreshToken.updateMany({
      where: { id: sessionId, userId },
      data: { revoked: true },
    });

    if (result.count !== 1) {
      throw new BadRequestException('Session not found or not owned by this user');
    }

    return { revoked: true, sessionId };
  }

  /**
   * Ends every session of ONE user: refresh tokens first, then the access tokens.
   *
   * PHASE 7.29 — THIS USED TO REVOKE REFRESH TOKENS ONLY. That is not "log out everywhere": it is
   * "you may not refresh", and every access token the user already held stayed valid until it
   * expired on its own — the exact TTL window this phase exists to close. The durable identity
   * revocation is what ends the access tokens (and evicts the sockets this process holds); the
   * refresh revocation is what stops new ones being minted.
   */
  async logoutAllForUser(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: { userId },
      data: { revoked: true },
    });

    const outcome = await this.revocation.revoke(userId, 'logout_all_for_user');

    return { revokedAll: true, ver: outcome.ver };
  }

  /**
   * Phase 7.29: ADMINISTRATIVE revocation — ends every session and every access token of ANOTHER
   * user, in one act.
   *
   * WHY THIS EXISTS AT ALL. Until this phase the only way to end another person's access was to
   * change their password, which is a credential change wearing a revocation's clothes: it does not
   * tell the account owner why, it cannot be undone, and it requires knowing a secret. An
   * administrator locking an account out after an incident needs the revocation itself, and it must
   * be the same act every other path runs (durable commit → local deny-set + socket eviction →
   * dissemination), not a second implementation that could rot.
   *
   * TENANT SCOPING IS AUTHORIZATION, NOT A FILTER. The actor's tenant comes from the verified request
   * context (never from a body, a query or a path), and a target outside it is answered exactly like
   * a target that does not exist. Anything else would make this endpoint answer "does this id exist?"
   * for every id an administrator can guess.
   *
   * IT DOES NOT DELETE AND IT DOES NOT DISABLE. There is no product delete/deactivate path for a
   * Core account (Phase 7.28 §D, re-verified here: no `user.delete` call site exists, and the row is
   * referenced by messaging, letters, tickets and audit history), so ending access is the operation
   * this product actually has. A durable "disabled" lifecycle state would need a schema field this
   * phase did not add; see the report's PENDING DECISION.
   */
  async revokeAccessForUser(actorTenantId: string | null, targetUserId: string) {
    if (!actorTenantId) {
      throw new ForbiddenException('Tenant context is required to revoke another user');
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, tenantId: true },
    });

    if (!target || target.tenantId !== actorTenantId) {
      throw new NotFoundException('User not found');
    }

    await this.prisma.refreshToken.updateMany({
      where: { userId: target.id },
      data: { revoked: true },
    });

    const outcome = await this.revocation.revoke(target.id, 'admin_revocation');

    return {
      userId: target.id,
      revoked: true,
      ver: outcome.ver,
      // Reported so an operator can see which of the three propagation steps happened. `durable:
      // false` can only mean the row vanished between the read above and the write — a revoked
      // account whose tokens are refused because no row exists at all.
      durable: outcome.durable,
      evictedLocally: outcome.localRecord === 'applied',
      disseminated: outcome.published,
    };
  }

  private getStorageKeyFromUrl(url: string | null): string | null {
    if (!url) return null;
    try {
      const parsed = new URL(url);
      const pathname = decodeURIComponent(parsed.pathname);
      return pathname.replace(/^\/[^/]+\//, '');
    } catch {
      return url.split('/').slice(-2).join('/');
    }
  }

  async uploadAvatar(userId: string, file: UploadedAvatarFile) {
    if (!file) throw new BadRequestException('Avatar file is required');
    const validMime = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    if (!validMime.has(file.mimetype)) {
      throw new BadRequestException('Only PNG, JPG, WEBP, and GIF images are allowed');
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new BadRequestException('Avatar must be 10 MB or less');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('User not found');

    const ext = file.originalname.split('.').pop()?.toLowerCase() || 'png';
    const storageKey = `avatars/${userId}-${Date.now()}.${ext}`;
    const uploadedUrl = await this.storageProvider.upload(storageKey, file.buffer, file.mimetype);

    const previousKey = this.getStorageKeyFromUrl(user.avatarUrl);
    if (previousKey) {
      try {
        await this.storageProvider.delete(previousKey);
      } catch {
        // ignore stale delete failure
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: uploadedUrl },
    });

    return this.safeUser(updated);
  }

  async removeAvatar(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException('User not found');

    const previousKey = this.getStorageKeyFromUrl(user.avatarUrl);
    if (previousKey) {
      try {
        await this.storageProvider.delete(previousKey);
      } catch {
        // ignore stale delete failure
      }
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: null },
    });

    return this.safeUser(updated);
  }
}
