import {
  INestApplication,
  UnauthorizedException,
  UnprocessableEntityException,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
  type ValidationError,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Request } from 'express';
import request from 'supertest';
import { PrismaService as CorePrismaService } from '../src/database/prisma.service';
import { RoleName } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { Permissions } from '../src/auth/rbac/constants/permissions';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { TrashModule } from '../src/trash/trash.module';
import { InboxSourceModule } from '../src/platform/home-inbox/inbox-source.module';
import { CorrespondenceModule } from '../src/modules/correspondence/correspondence.module';
import { CorrespondencePrismaService } from '../src/modules/correspondence/database/correspondence-prisma.service';

/**
 * PHASE SEARCH-CORRESPONDENCE-13 (§6.6), closed over REAL PostgreSQL and the module's OWN
 * `GET /correspondence/search` route: `scope=all`.
 *
 * The unit suite pins the WHERE and the entitlement branch, but not the HTTP STATUS — and a
 * security parameter whose refusal is only proven in-process is a parameter that can silently
 * become permissive in front of a real router, real pipes and the real `RolesGuard`. This suite
 * therefore asks the question twice, from the two callers it is actually about:
 *
 *   - a NON-manager, who owns a letter of their own and cannot see another one, gets 403
 *     (never an empty 200 that would look like "no matches"), even when their query names only
 *     the letter they may not see;
 *   - a MANAGER (`correspondence.manage`) gets 200 AND the tenant-wide answer — the entitlement
 *     is exercised positively too, because a refusal that nobody can pass proves nothing either.
 *
 * The default (no `scope`) and the explicit `scope=visible` stay 200 for everyone: §6.6 made
 * `scope=all` a NARROWER claim than the default, so widening must be the thing that is refused.
 *
 * Everything else is production: the route, the DTO pipe (`whitelist` + `@IsIn`), the service,
 * the visibility predicate and `RolesGuard`. Identity alone is doubled — the same `x-user-id`
 * header guard the module's own suites use — because token minting is not under test here.
 */

/** The test guard: identity by header, exactly as the module's own E2E suites supply it. */
class ScopeTestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) throw new UnauthorizedException();
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

describe('PHASE SEARCH-CORRESPONDENCE-13 §6.6 — scope=all over real HTTP', () => {
  let app: INestApplication;
  let core: CorePrismaService;
  let corrDb: CorrespondencePrismaService;

  const runId = Date.now();
  let tenantId: string;
  let managerId: string;
  let memberId: string;
  let strangerId: string;

  const createdLetterIds: string[] = [];

  /** Letter `member` SENT — the one a non-manager legitimately owns. */
  const SUBJECT_MINE = 'خرید تجهیزات آزمایشگاهی مرکز';
  /** Letter `manager` SENT — invisible to `member`, visible tenant-wide. Its probe token is unique. */
  const SUBJECT_TENANT = 'برنامه تعطیلات نوروزی کارکنان';
  const BODY = 'متن آزمونی کوتاه برای جستجوی پیشرفته مکاتبات.';

  const get = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return userId ? req.set('x-user-id', userId) : req;
  };
  const post = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).post(path);
    return userId ? req.set('x-user-id', userId) : req;
  };
  const patch = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).patch(path);
    return userId ? req.set('x-user-id', userId) : req;
  };

  /** The bounded search route itself — the one §6.6 documents. */
  const boundedSearch = (userId: string, extra: Record<string, string> = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    const suffix = params.toString();
    return get(`/correspondence/search${suffix ? `?${suffix}` : ''}`, userId);
  };

  interface CorrSearchPage {
    items: Array<{ id: string; subject?: string }>;
    hasMore: boolean;
    total?: number;
    tookMs?: number;
  }

  const itemIds = (body: CorrSearchPage) => (body.items ?? []).map((item) => item.id);

  const makeUser = async (firstName: string) =>
    (
      await core.user.create({
        data: {
          tenantId,
          email: `scope-all-${Math.random().toString(36).slice(2)}-${runId}@example.com`,
          passwordHash: 'not-a-real-hash',
          firstName,
          lastName: 'آزمون',
        },
      })
    ).id;

  const createSentLetter = async (senderId: string, subject: string, recipientId: string) => {
    const draft = await post('/correspondence/drafts', senderId).send({ subject, body: BODY });
    expect(draft.status).toBe(201);
    const draftId = String(draft.body?.id ?? '');
    expect(draftId).not.toBe('');
    createdLetterIds.push(draftId);

    const recipients = await patch(`/correspondence/drafts/${draftId}`, senderId).send({
      recipientIds: [recipientId],
    });
    expect(recipients.status).toBe(200);

    const send = await post(`/correspondence/drafts/${draftId}/send`, senderId).send({
      sendKey: `scope-all-${runId}-${createdLetterIds.length}`,
    });
    expect(send.status).toBe(200);
    return draftId;
  };

  let mineLetterId = '';
  let tenantWideLetterId = '';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        CorrespondenceModule,
        SearchModule,
        TrashModule,
        PrismaModule,
        RbacModule,
        TenantModule,
        // `CorrespondenceModule` registers an inbox source with the platform's global inbox-source
        // registry; the trimmed test graph must import it once for the token to resolve, exactly as
        // the composition root does.
        InboxSourceModule,
      ],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: ScopeTestGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        // The platform's contract for a pipe refusal: 422 + `VALIDATION_FAILED` (the shape
        // `standard-exception.filter` would produce), pinned here by the same exceptionFactory
        // the prefix-search suite uses — the trimmed graph carries no global filter.
        exceptionFactory: (errors: ValidationError[]) =>
          new UnprocessableEntityException({
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            details: errors.length,
          }),
      }),
    );
    await app.init();

    core = app.get(CorePrismaService);
    corrDb = app.get(CorrespondencePrismaService);

    tenantId = (await core.tenant.create({ data: { code: `scope-all-${runId}` } })).id;
    managerId = await makeUser('مدیر مکاتبات');
    memberId = await makeUser('کارمند عادی');
    strangerId = await makeUser('گیرنده سازمانی');

    /*
     * THE PERMISSION REPAIR — the same defect and the same idempotent repair the correspondence
     * search suite documents: `db:seed` creates the ADMIN role AFTER the migration that would grant
     * `correspondence.*` to it, so a freshly migrated database has the permission but no grant row.
     * Without this repair EVERY caller would be a non-manager and the positive half of §6.6 — that a
     * manager passes — could not be observed at all.
     */
    const adminRole = await core.role.findUnique({ where: { name: 'ADMIN' as RoleName } });
    if (!adminRole) throw new Error('ADMIN role is not seeded');

    const permission = await core.permission.findUnique({
      where: { name: Permissions.CORRESPONDENCE_MANAGE },
    });
    if (!permission) throw new Error(`permission ${Permissions.CORRESPONDENCE_MANAGE} is not seeded`);
    await core.rolePermission.createMany({
      data: [{ roleId: adminRole.id, permissionId: permission.id }],
      skipDuplicates: true,
    });
    await core.userRole.create({ data: { userId: managerId, roleId: adminRole.id } });

    mineLetterId = await createSentLetter(memberId, SUBJECT_MINE, strangerId);
    tenantWideLetterId = await createSentLetter(managerId, SUBJECT_TENANT, strangerId);
  });

  afterAll(async () => {
    if (core) {
      if (createdLetterIds.length > 0) {
        await core.$executeRaw`
          DELETE FROM "SearchDocument"
          WHERE "sourceType" = 'EXTERNAL'
            AND split_part("sourceId", '#', 1) = ANY(${createdLetterIds})`;
        await core.trashItem.deleteMany({ where: { entityId: { in: createdLetterIds } } });
        await corrDb.letter.deleteMany({ where: { id: { in: createdLetterIds } } });
      }
      const userIds = [managerId, memberId, strangerId].filter(Boolean);
      await core.userRole.deleteMany({ where: { userId: { in: userIds } } });
      await core.user.deleteMany({ where: { id: { in: userIds } } });
      await core.tenant.deleteMany({ where: { id: tenantId } });
    }
    await app?.close();
  });

  describe('the default and the narrower claim stay open', () => {
    it('answers a non-manager with NO scope — 200, their own letter only', async () => {
      const res = await boundedSearch(memberId);

      expect(res.status).toBe(200);
      const ids = itemIds(res.body as CorrSearchPage);
      expect(ids).toContain(mineLetterId);
      // Visibility is untouched by this phase: the letter they cannot see is still not there.
      expect(ids).not.toContain(tenantWideLetterId);
    });

    it('answers a non-manager with the EXPLICIT narrow scope — 200', async () => {
      const res = await boundedSearch(memberId, { scope: 'visible' });

      expect(res.status).toBe(200);
      const ids = itemIds(res.body as CorrSearchPage);
      expect(ids).toContain(mineLetterId);
      expect(ids).not.toContain(tenantWideLetterId);
    });
  });

  describe('scope=all is an entitlement, asked before the query', () => {
    it('refuses a non-manager with 403 — not an empty 200', async () => {
      // An empty 200 would answer the wrong question: it would say "nothing matched", when the
      // truth is "you may not ask this at all". The distinction is the whole §6.6 contract.
      const res = await boundedSearch(memberId, { scope: 'all' });

      expect(res.status).toBe(403);
      expect(String(res.body?.message ?? '')).toContain('مدیران مکاتبات');
    });

    it('refuses BEFORE filtering: a query naming only the unseen letter is still 403', async () => {
      const res = await boundedSearch(memberId, { scope: 'all', q: 'تعطیلات' });

      expect(res.status).toBe(403);
      // …and the letter exists and is retrievable by a caller who may ask, so this is the
      // entitlement refusing rather than a filter finding nothing.
      const byManager = await boundedSearch(managerId, { scope: 'all', q: 'تعطیلات' });
      expect(byManager.status).toBe(200);
      expect(itemIds(byManager.body as CorrSearchPage)).toContain(tenantWideLetterId);
    });

    it('grants a manager 200 AND the tenant-wide answer', async () => {
      const res = await boundedSearch(managerId, { scope: 'all' });

      expect(res.status).toBe(200);
      const ids = itemIds(res.body as CorrSearchPage);
      // Both letters: their own view and the one they are not a participant of. A refusal with no
      // pass would leave the endpoint merely locked, not correct.
      expect(ids).toContain(mineLetterId);
      expect(ids).toContain(tenantWideLetterId);
      expect(typeof (res.body as CorrSearchPage).total).toBe('number');
    });

    it('keeps the manager on 200 without the parameter too', async () => {
      const res = await boundedSearch(managerId);

      expect(res.status).toBe(200);
    });
  });

  describe('the parameter is an enum, not a string sink', () => {
    it('rejects an unknown scope value at the pipe with 422', async () => {
      // `whitelist` + `@IsIn(['visible','all'])`: a value nobody declared can never reach the
      // service, so no future spelling of "everything" can quietly become a wider scope.
      const res = await boundedSearch(managerId, { scope: 'everything' });

      expect(res.status).toBe(422);
      expect(res.body?.code).toBe('VALIDATION_FAILED');
    });
  });
});