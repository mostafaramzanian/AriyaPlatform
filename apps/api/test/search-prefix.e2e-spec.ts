import { Test } from '@nestjs/testing';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  UnprocessableEntityException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Request } from 'express';
import request from 'supertest';
import { ValidationError } from 'class-validator';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { SearchIndexerService } from '../src/search/search-indexer.service';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';

/**
 * PHASE SEARCH-14 — the PREFIX ARM against real PostgreSQL.
 *
 * WHAT THIS SPEC PROVES THAT A UNIT TEST CANNOT. `prefix-query.spec.ts` pins the STRING the arm
 * builds and `search.service.spec.ts` pins that arm 1d is consulted and merged. Neither can answer
 * the only question the feature actually stands on: does PostgreSQL AGREE? The expansion has to run
 * as `to_tsquery('simple', $1)` against a `GENERATED ALWAYS AS (to_tsvector('simple', "searchText"))
 * STORED` column through the SAME GIN index every other arm uses, and the observable behaviour — a
 * partial word typed forwards — only exists in that combination. So this suite writes real source
 * rows, projects them with the REAL indexer and asks the REAL HTTP route.
 *
 * THE WORDS ARE CHOSEN AS A MATRIX, not as samples:
 *
 *   «نامهها» / «نامه»   reached by «نا» and «نام»      (the acceptance case)
 *   «مرخصی»              reached by «مر» and «مرخ»      (a PREFIX, not a substring: «خصی» must not)
 *   «محرمانه»            reached by NEITHER «مر» nor «نا» (a prefix is a prefix of a WORD, and this
 *                                                          word merely starts with the same letters)
 *   «مرخصی استحقاقی»     reached by «مرخصی استحق»        (a finished token AND a prefix, ANDed)
 *   «مرخصی نام»          reaching NOTHING                (the conjunction survives: the prefix arm
 *                                                          must not turn a query into a disjunction)
 *
 * REMINDER is the source used here on purpose: a reminder is a PERSONAL row, visible to its owner
 * and to nobody else, so visibility is decided by ownership rather than by a permission table — which
 * is what makes the tenant assertion below a statement about the ARM rather than about the seed.
 */

class PrefixTestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) {
      throw new UnauthorizedException();
    }
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

describe('PHASE SEARCH-14 — prefix search over real PostgreSQL', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let indexer: SearchIndexerService;

  const now = Date.now();
  let tenantAId: string;
  let tenantBId: string;
  let ownerId: string;
  let foreignId: string;

  const ids = { names: '', leave: '', other: '', foreign: '' };

  const makeUser = async (tenantId: string) =>
    (
      await prisma.user.create({
        data: {
          tenantId,
          email: `prefix-${Math.random().toString(36).slice(2)}-${now}@example.com`,
          passwordHash: 'not-a-real-hash',
          firstName: 'بهار',
          lastName: 'نوری',
        },
      })
    ).id;

  const makeReminder = async (userId: string, tenantId: string, title: string, note: string) =>
    (
      await prisma.reminder.create({
        data: { userId, tenantId, title, note, dueAt: new Date(Date.now() + 86_400_000) },
      })
    ).id;

  /** `GET /search?q=...`, encoded exactly as the web client encodes it. */
  const search = async (q: string, userId: string) =>
    request(app.getHttpServer())
      .get(`/search?${new URLSearchParams({ q }).toString()}`)
      .set('x-user-id', userId);

  interface SearchHit {
    sourceType: string;
    sourceId: string;
    score: number;
    matchedBy?: { lexical: boolean; semantic: boolean };
  }

  const hasRow = (body: { results?: SearchHit[] }, sourceId: string) =>
    (body.results ?? []).some((row) => row.sourceType === 'REMINDER' && row.sourceId === sourceId);

  const rowFor = (body: { results?: SearchHit[] }, sourceId: string) =>
    (body.results ?? []).find((row) => row.sourceType === 'REMINDER' && row.sourceId === sourceId);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [SearchModule, PrismaModule, RbacModule, TenantModule],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: PrefixTestGuard },
        // The REAL `RolesGuard`, for the same reason 49J uses it: the search route declares no
        // `@Roles(...)`, and only the real guard can show the route is open to any authenticated
        // caller instead of to whoever the harness happened to allow.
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
        exceptionFactory: (errors: ValidationError[]) =>
          new UnprocessableEntityException({
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            details: errors.length,
          }),
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    indexer = app.get(SearchIndexerService);

    tenantAId = (await prisma.tenant.create({ data: { code: `prefix-a-${now}` } })).id;
    tenantBId = (await prisma.tenant.create({ data: { code: `prefix-b-${now}` } })).id;
    ownerId = await makeUser(tenantAId);
    foreignId = await makeUser(tenantBId);

    ids.names = await makeReminder(ownerId, tenantAId, 'نامه‌ها اداری', 'ارسال نامه به سازمان');
    ids.leave = await makeReminder(ownerId, tenantAId, 'مرخصی استحقاقی', 'ثبت درخواست مرخصی ساعتی');
    ids.other = await makeReminder(ownerId, tenantAId, 'محرمانه داخلی', 'پرونده محرمانه کارکنان');
    // Tenant B, carrying the SAME word as `ids.names`: the isolation case is a PREFIX query.
    ids.foreign = await makeReminder(foreignId, tenantBId, 'نامه‌ها سازمان دیگر', 'نامه محرمانه');

    // The REAL indexer: `searchVector` is produced by the database, exactly as in production.
    await indexer.rebuildSource('REMINDER');
  });

  afterAll(async () => {
    if (prisma) {
      const sourceIds = Object.values(ids).filter(Boolean);
      await prisma.searchDocument.deleteMany({ where: { sourceId: { in: sourceIds } } });
      await prisma.reminder.deleteMany({ where: { id: { in: sourceIds } } });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, foreignId].filter(Boolean) } },
      });
      await prisma.tenant.deleteMany({
        where: { id: { in: [tenantAId, tenantBId].filter(Boolean) } },
      });
    }
    await app?.close();
  });

  describe('a partial word is a real query', () => {
    it('finds «نامه‌ها» from «نا» — the acceptance case', async () => {
      const res = await search('نا', ownerId);

      expect(res.status).toBe(200);
      expect(hasRow(res.body, ids.names)).toBe(true);
    });

    it('finds it from «نام» as well, and from the finished word', async () => {
      const partial = await search('نام', ownerId);
      const finished = await search('نامه‌ها', ownerId);

      expect(hasRow(partial.body, ids.names)).toBe(true);
      expect(hasRow(finished.body, ids.names)).toBe(true);
    });

    it('finds «مرخصی» from «مر»', async () => {
      const res = await search('مر', ownerId);

      expect(res.status).toBe(200);
      expect(hasRow(res.body, ids.leave)).toBe(true);
    });

    it('ANDs a finished token with a prefix: «مرخصی استحق» reaches the row with both', async () => {
      const res = await search('مرخصی استحق', ownerId);

      expect(hasRow(res.body, ids.leave)).toBe(true);
    });

    it('keeps the conjunction: «مرخصی نام» matches NEITHER row', async () => {
      // The single most important negative in this suite. Expanding the final token must not turn a
      // conjunction into a disjunction: no row contains both «مرخصی» and a word starting with «نام»,
      // so the honest answer is silence. An arm that ORed them would return both rows here and the
      // feature would be a recall machine with no precision.
      const res = await search('مرخصی نام', ownerId);

      expect(res.status).toBe(200);
      expect(hasRow(res.body, ids.leave)).toBe(false);
      expect(hasRow(res.body, ids.names)).toBe(false);
    });

    it('expands a WORD, not a substring: «مر» misses «محرمانه»', async () => {
      const res = await search('مر', ownerId);

      expect(hasRow(res.body, ids.other)).toBe(false);
      // …and the same query DOES reach the row it should, so the assertion above is about the word
      // boundary rather than about retrieval being broken.
      expect(hasRow(res.body, ids.leave)).toBe(true);
    });
  });

  describe('the arm changes nothing it must not', () => {
    it('serves a prefix hit as LEXICAL evidence, never as degraded', async () => {
      const res = await search('مر', ownerId);

      const row = rowFor(res.body, ids.leave);
      expect(row).toBeDefined();
      expect(row?.matchedBy?.lexical).toBe(true);
      expect(row?.score).toBeGreaterThan(0);
      // No embedding credential exists in this environment, so semantic retrieval is unavailable —
      // and a missing EXPANSION is not that: the prefix arm must not raise the degraded flag.
      expect(res.body.mode).toBe('LEXICAL');
    });

    it('does not cross tenants on a prefix match', async () => {
      const mine = await search('نا', ownerId);
      const theirs = await search('نا', foreignId);

      expect(hasRow(mine.body, ids.names)).toBe(true);
      expect(hasRow(mine.body, ids.foreign)).toBe(false);
      // The owner of the other tenant's row sees it, so the assertion above is isolation rather than
      // an unindexed row.
      expect(hasRow(theirs.body, ids.foreign)).toBe(true);
      expect(hasRow(theirs.body, ids.names)).toBe(false);
    });

    it('refuses a one-character query at the contract boundary', async () => {
      // `MIN_QUERY_LENGTH` on the DTO and `MIN_PREFIX_LENGTH` in the arm are the same policy read
      // twice: a one-character prefix is not a search, and the refusal happens BEFORE retrieval.
      const res = await search('م', ownerId);

      expect(res.status).toBe(422);
      expect(res.body?.code).toBe('VALIDATION_FAILED');
    });
  });
});
