import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Request } from 'express';
import request from 'supertest';
import { PrismaService as CorePrismaService } from '../src/database/prisma.service';
import { RoleName } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { SearchIndexerService } from '../src/search/search-indexer.service';
import { EMBEDDING_DIMENSIONS } from '../src/search/search.constants';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { PermissionService } from '../src/auth/rbac/services/permission.service';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { HrModule } from '../src/modules/hr/hr.module';
import { HrPrismaService } from '../src/modules/hr/database/hr-prisma.service';
import {
  HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
  EmployeeDirectorySearchSourceService,
} from '../src/modules/hr/employees/employee-directory-search-source.service';
import { EmployeeRepository } from '../src/modules/hr/employees/employees.repository';
import { SearchSourceService } from '../src/platform/search-source/search-source.service';
import {
  SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT,
  deriveSearchResultIdentity,
  searchResultIdentityKey,
} from '../src/platform/search-source/result-identity';
import {
  ENTITLEMENT_PORT,
  type EntitlementDecision,
  type EntitlementRequest,
} from '../src/platform/entitlement/entitlement.contract';
import { ensureHrReportingTestProvisioning } from './fixtures/hr-provisioning';

/**
 * PHASE HR-SEARCH-6: CROSS-SOURCE PERSON IDENTITY — one person, one card, proven end to end.
 *
 * THE QUESTION THIS SUITE ANSWERS, AND WHY A UNIT TEST CANNOT ANSWER IT
 * --------------------------------------------------------------------
 * A person may hold BOTH a Core login account (`core_db."User"`, projected as the platform `USER`
 * source) and an HR personnel file (`hr_db."Employee"`, projected by `hr.employee-directory` through
 * the platform search source port). Both sources authorize independently, both cards are correct, and
 * a search that shows both is showing one person twice. The composition stage
 * (`search-composition.ts`) collapses them — but only when it is actually GIVEN two authorized cards
 * with the same opaque identity, and only when that identity is derived the same way on both sides.
 *
 * The previous phase proved that machinery against mocks. It could not prove it against real rows,
 * and it recorded two open items: the corpus never produced two cards to collapse, and a comment in
 * `search-authorizer.service.ts` claimed every Core user had `tenantId = NULL`. THIS SUITE is the
 * answer to both: real rows, real PostgreSQL + pgvector, and the real `GET /search` route.
 *
 * THE ACCEPTANCE CHAIN, ASSERTED IN ORDER
 * ---------------------------------------
 *   real tenant A + real Core user (authoritative `User.tenantId`) + real HR employee (same tenant,
 *   `Employee.userId` = that account) → both projections persisted → TWO candidates retrieved and
 *   authorized INDEPENDENTLY → one tenant-scoped opaque identity → ONE card in the HTTP response,
 *   with one count, one `sourceCounts` entry, and no internal metadata anywhere in the JSON.
 *
 * Each link in that chain has its own assertion. If the Core user is unreachable, this suite fails at
 * the first step instead of reporting a one-card result a mock produced.
 *
 * WHAT IS REAL HERE, AND WHAT IS DOUBLED — in the categories the phase requires
 * ----------------------------------------------------------------------------
 *   REAL: PostgreSQL 16 + pgvector, the `vector(1536)` column, the `<=>` cosine operator, the GIN
 *         full-text index, `SearchRepository`'s raw statements, `SearchService`, `SearchAuthorizer`,
 *         `SearchSourceService`, `EmployeesRepository`, `employee-directory-visibility.ts`,
 *         `result-identity.ts`, `search-composition.ts`, the real Nest module graph and the real HTTP
 *         controller under the production validation pipe.
 *   DOUBLE: the EMBEDDING PROVIDER, and only it — a deterministic in-process OpenAI-compatible
 *         endpoint on a loopback port, because this deployment holds no commercial credential. A
 *         pass therefore proves the RETRIEVAL and COMPOSITION path, never the Persian semantic
 *         quality of a commercial model (that is `persian-record-quality`'s separate category).
 *
 * MUST RUN IN BAND against a cluster only this run writes to:
 *
 *   node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
 *     --config ./jest-e2e.json --runInBand test/cross-source-identity.e2e-spec.ts
 */

/**
 * Loopback port for the deterministic endpoint. Deliberately NOT the port
 * `persian-record-quality.e2e-spec.ts` uses (4647): two suites in one `--runInBand` process, or in
 * two workers, must never fight over one listener.
 */
const DETERMINISTIC_EMBEDDING_PORT = 4648;
const DETERMINISTIC_EMBEDDING_MODEL = 'deterministic-test-embedding-1536';

/**
 * Concept dimensions, so a paraphrase is provably reachable and an unrelated document is provably
 * not. Without at least one concept dim, the double's token-hash part scores a two-word name query
 * against a seven-field document at almost exactly `MIN_SEMANTIC_RESULT_SIMILARITY`, which would make
 * the semantic arm's presence a coin flip instead of a measurement.
 */
const CONCEPTS: ReadonlyArray<{ dim: number; patterns: readonly string[] }> = [
  { dim: 0, patterns: ['سارا', 'موسوی'] },
  { dim: 1, patterns: ['بهرام', 'تنها'] },
  { dim: 2, patterns: ['نیما', 'همنام'] },
  { dim: 3, patterns: ['مهسا', 'رضایی'] },
  { dim: 4, patterns: ['سعید', 'کهنه'] },
  { dim: 5, patterns: ['کاوه'] },
  { dim: 6, patterns: ['لیلا', 'فرامرزی'] },
  { dim: 7, patterns: ['حقوق', 'دستمزد'] },
  { dim: 8, patterns: ['کارشناس', 'واحد', 'مالی'] },
  { dim: 9, patterns: ['آرش'] },
];
const CONCEPT_DIMENSIONS = 64;

/** The double: concept dims plus FNV-1a token hashes, L2-normalized exactly as a real provider's. */
function deterministicVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const lowered = text.toLowerCase();

  for (const concept of CONCEPTS) {
    if (concept.patterns.some((pattern) => lowered.includes(pattern))) vector[concept.dim] = 1;
  }

  for (const token of lowered.split(/[^\p{L}\p{N}-]+/u)) {
    if (token.length === 0) continue;

    let hash = 2166136261;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }

    vector[(Math.abs(hash) % (EMBEDDING_DIMENSIONS - CONCEPT_DIMENSIONS)) + CONCEPT_DIMENSIONS] +=
      0.35;
  }

  let norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    vector[EMBEDDING_DIMENSIONS - 1] = 1;
    norm = 1;
  }

  return vector.map((value) => value / norm);
}

/** The double's behaviour switch removed on purpose: this suite never simulates a provider outage. */

// Set BEFORE any Nest module is compiled, so the production provider adapter reads this
// configuration and nothing else about it is faked: it still builds the request, still asserts the
// response width, and still classifies failures.
process.env.OPENAI_API_KEY = 'deterministic-test-provider-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${DETERMINISTIC_EMBEDDING_PORT}/v1`;

const embeddingServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (chunk) => {
    body += String(chunk);
  });

  req.on('end', () => {
    let inputs: string[] = [];
    try {
      const parsed = JSON.parse(body) as { input?: unknown };
      inputs = Array.isArray(parsed.input)
        ? (parsed.input as unknown[]).map(String)
        : [String(parsed.input ?? '')];
    } catch {
      inputs = [''];
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        model: DETERMINISTIC_EMBEDDING_MODEL,
        data: inputs.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: deterministicVector(text),
        })),
      })
    );
  });
});

embeddingServer.listen(DETERMINISTIC_EMBEDDING_PORT, '127.0.0.1');

/** Supplies identity from a header, exactly as the platform's own search suites do. */
class IdentityGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) throw new UnauthorizedException();
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

/**
 * The entitlement double. The directory source declares `requiredModuleId: 'hr'` and NO feature, so
 * the registry asks exactly one question per search; `disabledModules` is how this suite simulates
 * "this tenancy does not hold the HR module" WITHOUT unregistering the source, editing a grant row or
 * weakening a guard. Everything else it answers `ok`, which is the state the real migration-seeded
 * rows produce for these fixture tenants.
 */
class EntitlementDouble {
  readonly disabledModules = new Set<string>();

  async decide(input: EntitlementRequest): Promise<EntitlementDecision> {
    return this.disabledModules.has(input.moduleId)
      ? { ok: false, failure: 'MODULE_DISABLED' }
      : { ok: true };
  }
}

/** One result, as this suite reads it. Only the fields the assertions touch. */
interface Hit {
  sourceKey?: string;
  sourceType: string;
  sourceId: string;
  title: string;
  snippet: string;
  score: number;
  matchedBy: { lexical: boolean; semantic: boolean };
  navigation: { href: string; anchor?: string };
}

interface SearchBody {
  normalizedQuery: string;
  results: Hit[];
  count: number;
  hasMore: boolean;
  sourceCounts: Partial<Record<string, number>>;
  mode: string;
  degraded: boolean;
  intents: Array<{ id: string }>;
}

/**
 * The synthetic corpus. EVERY value is invented for this run — no employee, account, code or name
 * here is copied from a real organization.
 *
 * `LINKED` is the acceptance case: a person with BOTH a Core account and a personnel file, linked by
 * `Employee.userId`. The other entries exist to make its result meaningful rather than accidental —
 * a deduplication test whose corpus holds exactly one candidate pair would pass even if the identity
 * comparison matched everything against everything.
 */
const PEOPLE = {
  linked: { first: 'سارا', last: 'موسوی', jobTitle: 'کارشناس مالی', department: 'واحد مالی' },
  solo: { first: 'بهرام', last: 'تنها', jobTitle: 'تحلیلگر داده', department: 'واحد فناوری' },
  nameTwin: { first: 'نیما', last: 'همنام', jobTitle: 'کارشناس فروش', department: 'واحد فروش' },
  unprojected: {
    first: 'رضا',
    last: 'کاوه',
    jobTitle: 'کارشناس پشتیبانی',
    department: 'واحد پشتیبانی',
  },
  crossTenant: {
    first: 'لیلا',
    last: 'فرامرزی',
    jobTitle: 'کارشناس منابع انسانی',
    department: 'واحد منابع انسانی',
  },
  stale: { first: 'سعید', last: 'کهنه' },
  twins: { first: 'مهسا', last: 'رضایی' },
  ambiguous: {
    first: 'آرش',
    last: 'دوپرونده',
    jobTitle: 'کارشناس کنترل کیفیت',
    department: 'واحد کنترل کیفیت',
  },
} as const;

/**
 * A well-formed v4 uuid that exists in NO database: the shape `CreateEmployeeDto` accepts, and the
 * only kind of value a real stale link can hold (the account was deleted; the plain-string column kept
 * the id, because `hr_db` has no foreign key to Core — `hr/schema.prisma` §16).
 */
const STALE_CORE_USER_ID = '9f1c2e33-0000-4000-8000-00000000dead';

describe('Cross-source person identity (real PostgreSQL + pgvector, real HTTP)', () => {
  const runTag = Date.now().toString(36);

  let app: INestApplication;
  let core: CorePrismaService;
  let hr: HrPrismaService;
  let indexer: SearchIndexerService;
  let directorySearchSource: EmployeeDirectorySearchSourceService;
  let employeeRepository: EmployeeRepository;
  let searchSources: SearchSourceService;

  /** The entitlement double, constructed before the module so the override has its value. */
  const entitlement = new EntitlementDouble();

  let tenantAId: string;
  let tenantBId: string;

  /** ADMIN in tenant A: holds `hr.employees.read` plus both tenant enrolments. */
  let hrReaderId: string;
  /** Tenant A member with NO role at all: reaches Core USER, never the personnel directory. */
  let plainReaderId: string;
  /** ADMIN in tenant B: the other tenancy, for the isolation cases. */
  let tenantBReaderId: string;

  /** The linked person's Core account — the identity the HR row points at. */
  let linkedUserId: string;
  /** A Core account with no personnel file at all (§8 case 7). */
  let soloUserId: string;
  /** A Core account whose NAME collides with an unlinked personnel file (§8 case 4). */
  let nameTwinUserId: string;
  /** A Core account whose projection this suite removes on purpose (§8 cases 3 and 11). */
  let unprojectedUserId: string;
  /** A Core account living in tenant B, referenced by a tenant-A personnel file. */
  let crossTenantUserId: string;
  /** One account with TWO personnel files — the link the owner contract does not make unique. */
  let ambiguousUserId: string;

  let linkedEmployeeAId: string;
  let unprojectedEmployeeAId: string;
  /** Tenant B's personnel file: the same name AND code as tenant A's linked person. */
  let linkedEmployeeBId: string;
  /** Tenant A's file that points at a TENANT B account — the link the API refuses to create. */
  let crossTenantEmployeeAId: string;

  const createdUserIds: string[] = [];
  const createdUnitIds: string[] = [];
  const createdPositionIds: string[] = [];
  const createdEmployeeIds: string[] = [];

  /** The cluster the run actually attested, recorded so the report can state it. */
  let coreSystemId = '';

  /**
   * The query every assertion in this suite is ultimately about: the name of a REAL Core account that
   * also has a REAL personnel file in the same tenant, whose `userId` is that account. Nothing about
   * this person is special-cased anywhere in the product code.
   */
  const LINKED_QUERY = `${PEOPLE.linked.first} ${PEOPLE.linked.last}`;

  const makeUser = async (
    person: { first: string; last: string; jobTitle?: string; department?: string },
    tenantId: string
  ): Promise<string> => {
    const user = await core.user.create({
      data: {
        tenantId,
        email: `xsrc-${Math.random().toString(36).slice(2)}-${runTag}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName: person.first,
        lastName: person.last,
        ...(person.jobTitle === undefined ? {} : { jobTitle: person.jobTitle }),
        ...(person.department === undefined ? {} : { department: person.department }),
      },
    });
    createdUserIds.push(user.id);
    return user.id;
  };

  /** A unit + position pair per `(tenant, unitCode)`, so colleagues really share the unit row. */
  const units = new Map<string, string>();

  const place = async (
    tenantId: string,
    unitCode: string,
    unitName: string,
    positionCode: string,
    positionTitle: string
  ): Promise<{ unitId: string; positionId: string }> => {
    const key = `${tenantId}:${unitCode}`;
    let unitId = units.get(key);

    if (!unitId) {
      const row = await hr.organizationUnit.create({
        data: { tenantId, code: `${unitCode}-${runTag.toUpperCase()}`, name: unitName },
      });
      createdUnitIds.push(row.id);
      unitId = row.id;
      units.set(key, unitId);
    }

    const position = await hr.position.create({
      data: {
        tenantId,
        organizationUnitId: unitId,
        code: `${positionCode}-${runTag.toUpperCase()}`,
        title: positionTitle,
      },
    });
    createdPositionIds.push(position.id);

    return { unitId, positionId: position.id };
  };

  /**
   * A personnel file, built exactly as `EmployeesService.create` builds one (employee row → employment
   * interval → profile), then projected through the REAL entry point the service calls after a write:
   * `EmployeeDirectorySearchSourceService.refresh`.
   *
   * THE LINK IS `Employee.userId`, and it is written the way the owner contract requires — the account
   * exists, is active, and belongs to the SAME tenant (`HrIdentityGateway.assertMember` →
   * `USER_DIRECTORY.filterTenantMembers`). The one deliberate exception is `crossTenantUserId`, which
   * exists to prove that a link the API would REFUSE cannot produce a shared grouping identity even
   * when it is present in the database.
   */
  const employee = async (data: {
    tenantId: string;
    employeeCode: string;
    name?: { first: string; last: string };
    post?: { unitCode: string; unitName: string; positionCode: string; positionTitle: string };
    userId?: string | null;
  }): Promise<string> => {
    const row = await hr.employee.create({
      data: {
        tenantId: data.tenantId,
        employeeCode: data.employeeCode,
        userId: data.userId ?? null,
      },
    });
    createdEmployeeIds.push(row.id);

    if (data.post) {
      const { unitId, positionId } = await place(
        data.tenantId,
        data.post.unitCode,
        data.post.unitName,
        data.post.positionCode,
        data.post.positionTitle
      );

      await hr.employmentRecord.create({
        data: {
          tenantId: data.tenantId,
          employeeId: row.id,
          organizationUnitId: unitId,
          positionId,
          employmentType: 'FULL_TIME',
          status: 'ACTIVE',
          startDate: new Date('2026-01-01'),
        },
      });
    }

    if (data.name) {
      await hr.employeeProfile.create({
        data: {
          tenantId: data.tenantId,
          employeeId: row.id,
          firstName: data.name.first,
          lastName: data.name.last,
        },
      });
    }

    await directorySearchSource.refresh(data.tenantId, row.id);
    return row.id;
  };

  const search = (q: string, extra: Record<string, string | number> = {}, actor = hrReaderId) => {
    const params = new URLSearchParams({ q });
    for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
    return request(app.getHttpServer()).get(`/search?${params.toString()}`).set('x-user-id', actor);
  };

  const bodyOf = async (
    q: string,
    extra: Record<string, string | number> = {},
    actor = hrReaderId
  ): Promise<SearchBody> => {
    const response = await search(q, extra, actor);
    expect(response.status).toBe(200);
    return response.body as SearchBody;
  };

  /** The cards contributed by the HR directory source, whatever else a response holds. */
  const directoryCards = (body: SearchBody): Hit[] =>
    body.results.filter(
      (hit) =>
        hit.sourceType === 'EXTERNAL' && hit.sourceKey === HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY
    );

  /** The cards contributed by the platform's own `USER` source. */
  const userCards = (body: SearchBody): Hit[] =>
    body.results.filter((hit) => hit.sourceType === 'USER');

  /** Removes one platform projection row, simulating a source that produced no candidate. */
  const dropUserProjection = (userId: string) =>
    core.searchDocument.deleteMany({ where: { sourceType: 'USER', sourceId: userId } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      // The same trimmed graph the other real-database search suites mount: `HrModule` is what
      // composes the REAL personnel-directory search source (which registers with `SEARCH_SOURCE_PORT`
      // in its constructor) and the real HR rules it authorizes from; `SearchModule` is the query path.
      imports: [SearchModule, HrModule, PrismaModule, RbacModule, TenantModule],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: IdentityGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      // The ONE port this suite doubles, and only so a tenancy can be made unentitled without editing
      // a grant row. Every other seam is the production one.
      .overrideProvider(ENTITLEMENT_PORT)
      .useValue(entitlement)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      })
    );
    await app.init();

    core = app.get(CorePrismaService);
    hr = app.get(HrPrismaService);
    indexer = app.get(SearchIndexerService);
    directorySearchSource = app.get(EmployeeDirectorySearchSourceService, { strict: false });
    employeeRepository = app.get(EmployeeRepository, { strict: false });
    searchSources = app.get(SearchSourceService, { strict: false });

    // The cluster identity this run is writing to, read from the connection the suite will use. The
    // global-setup guard has already refused anything but the attested disposable cluster; recording
    // it here makes the report's claim checkable rather than asserted.
    const [{ id }] = await core.$queryRaw<Array<{ id: string }>>`
      SELECT system_identifier::text AS id FROM pg_control_system()
    `;
    coreSystemId = id;
  });

  beforeAll(async () => {
    // ---- tenants ---------------------------------------------------------------------------
    const tenantA = await core.tenant.create({ data: { code: `xsrc-a-${runTag}` } });
    const tenantB = await core.tenant.create({ data: { code: `xsrc-b-${runTag}` } });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    // The prerequisites every HR suite documents: the `hr.*` grants on SUPER_ADMIN/ADMIN, the `hr`
    // module membership and the feature entitlements — written for BOTH tenants, because the isolation
    // cases need a second tenancy that is provisioned exactly as the first one is.
    await ensureHrReportingTestProvisioning(core, [tenantAId, tenantBId]);
    const adminRole = await core.role.findUnique({ where: { name: 'ADMIN' as RoleName } });
    if (!adminRole) throw new Error('ADMIN role is not seeded');

    // ---- Core accounts ----------------------------------------------------------------------
    // `User.tenantId` is set HERE, through the same authoritative column `prisma/seed.ts` and
    // `UsersService.adminCreate` write. Nothing in this suite infers a tenant from an HR row.
    hrReaderId = await makeUser({ first: 'ناظر', last: 'منابع‌انسانی' }, tenantAId);
    plainReaderId = await makeUser({ first: 'کاربر', last: 'ساده' }, tenantAId);
    tenantBReaderId = await makeUser({ first: 'ناظر', last: 'مستأجر دوم' }, tenantBId);

    linkedUserId = await makeUser(PEOPLE.linked, tenantAId);
    soloUserId = await makeUser(PEOPLE.solo, tenantAId);
    nameTwinUserId = await makeUser(PEOPLE.nameTwin, tenantAId);
    unprojectedUserId = await makeUser(PEOPLE.unprojected, tenantAId);
    crossTenantUserId = await makeUser(PEOPLE.crossTenant, tenantBId);
    ambiguousUserId = await makeUser(PEOPLE.ambiguous, tenantAId);

    await core.userRole.create({ data: { userId: hrReaderId, roleId: adminRole.id } });
    await core.userRole.create({ data: { userId: tenantBReaderId, roleId: adminRole.id } });
    await app.get(PermissionService).invalidateUserPermissions(hrReaderId);
    await app.get(PermissionService).invalidateUserPermissions(tenantBReaderId);
  });

  beforeAll(async () => {
    // ---- HR files (tenant A): the linked person and the controls -------------------------
    linkedEmployeeAId = await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8801',
      name: { first: PEOPLE.linked.first, last: PEOPLE.linked.last },
      post: {
        unitCode: 'FIN',
        unitName: PEOPLE.linked.department,
        positionCode: 'ACC',
        positionTitle: PEOPLE.linked.jobTitle,
      },
      userId: linkedUserId,
    });

    // §8 case 4 — a personnel file whose NAME matches a Core account that is NOT linked to it.
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8804',
      name: { first: PEOPLE.nameTwin.first, last: PEOPLE.nameTwin.last },
      post: {
        unitCode: 'WHS',
        unitName: 'واحد انبار',
        positionCode: 'WHS',
        positionTitle: 'کارشناس انبار',
      },
    });

    // §8 cases 3 and 11 — linked, but its Core projection is removed inside the test.
    unprojectedEmployeeAId = await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8806',
      name: { first: PEOPLE.unprojected.first, last: PEOPLE.unprojected.last },
      post: {
        unitCode: 'SUP',
        unitName: PEOPLE.unprojected.department,
        positionCode: 'SUP',
        positionTitle: PEOPLE.unprojected.jobTitle,
      },
      userId: unprojectedUserId,
    });

    // §8 case 5 — two colleagues, one name, no account link on either.
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8802',
      name: { first: PEOPLE.twins.first, last: PEOPLE.twins.last },
      post: {
        unitCode: 'FIN',
        unitName: PEOPLE.linked.department,
        positionCode: 'ACC2',
        positionTitle: 'کارشناس حسابداری',
      },
    });
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8803',
      name: { first: PEOPLE.twins.first, last: PEOPLE.twins.last },
      post: {
        unitCode: 'SAL',
        unitName: 'واحد فروش',
        positionCode: 'SAL',
        positionTitle: 'کارشناس فروش',
      },
    });

    // §8 case 9 — a STALE link: the id is well-formed and the account is gone. This is what a deleted
    // login leaves behind, because `Employee.userId` is a plain string with no foreign key.
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8805',
      name: { first: PEOPLE.stale.first, last: PEOPLE.stale.last },
      post: {
        unitCode: 'OPS',
        unitName: 'واحد عملیات',
        positionCode: 'OPS',
        positionTitle: 'کارشناس عملیات',
      },
      userId: STALE_CORE_USER_ID,
    });

    // The CROSS-TENANT link. `EmployeesService` would REFUSE this —
    // `HrIdentityGateway.assertMember` asks Core `filterTenantMembers` and answers `400` — and it is
    // written here precisely to prove that a link which bypassed that check still cannot collapse two
    // tenancies' cards, because the identity token carries the tenant.
    crossTenantEmployeeAId = await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8807',
      name: { first: PEOPLE.crossTenant.first, last: PEOPLE.crossTenant.last },
      post: {
        unitCode: 'HRD',
        unitName: PEOPLE.crossTenant.department,
        positionCode: 'HRD',
        positionTitle: PEOPLE.crossTenant.jobTitle,
      },
      userId: crossTenantUserId,
    });

    // §4 ONE-TO-ONE: two personnel files pointing at ONE account. The owner contract does NOT make
    // `(tenantId, userId)` unique — a person may hold two concurrent engagements — so this state is
    // reachable and legitimate. The platform must NOT pick one arbitrarily: all three cards stay.
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8808',
      name: { first: PEOPLE.ambiguous.first, last: PEOPLE.ambiguous.last },
      post: {
        unitCode: 'QC1',
        unitName: PEOPLE.ambiguous.department,
        positionCode: 'QC1',
        positionTitle: PEOPLE.ambiguous.jobTitle,
      },
      userId: ambiguousUserId,
    });
    await employee({
      tenantId: tenantAId,
      employeeCode: 'E-8809',
      name: { first: PEOPLE.ambiguous.first, last: PEOPLE.ambiguous.last },
      post: {
        unitCode: 'QC2',
        unitName: 'واحد تضمین کیفیت',
        positionCode: 'QC2',
        positionTitle: 'مسئول تضمین کیفیت',
      },
      userId: ambiguousUserId,
    });

    // ---- HR files (tenant B): the same name AND the same personnel code as tenant A's person ----
    linkedEmployeeBId = await employee({
      tenantId: tenantBId,
      employeeCode: 'E-8801',
      name: { first: PEOPLE.linked.first, last: PEOPLE.linked.last },
      post: {
        unitCode: 'FIN',
        unitName: 'واحد مالی',
        positionCode: 'ACC',
        positionTitle: 'کارشناس مالی',
      },
    });

    // Platform sources (including `USER`) are projected by the platform's own indexer; the HR rows were
    // projected by their own source's entry point above.
    await indexer.rebuildAll();
  });

  /**
   * (1) THE BASELINE CLAIM, MEASURED.
   *
   * The previous phase recorded that the Core `USER` source was unreachable and cited a code comment
   * asserting that every account in `core_db` had `tenantId = NULL`. These two cases are the
   * measurement that settles it: a tenant-scoped account IS projected, IS retrieved through the real
   * PostgreSQL statement, and IS authorized by `SearchAuthorizer.users` — and its stored projection
   * really carries the authoritative tenant and a real `vector(1536)`.
   */
  describe('(1) the Core USER source is reachable for a tenant-scoped account', () => {
    it('answers a name query with the account its authoritative tenant column scoped', async () => {
      const body = await bodyOf(LINKED_QUERY, { sourceType: 'USER' });

      const cards = userCards(body);
      expect(cards).toHaveLength(1);
      expect(cards[0].sourceId).toBe(linkedUserId);
      expect(cards[0].title).toBe(`${PEOPLE.linked.first} ${PEOPLE.linked.last}`);
      // A real, existing destination — the directory member page — never a dead link.
      expect(cards[0].navigation.href).toBe(`/home/directory/${linkedUserId}`);
    });

    it('stores the projection under the account’s own tenant, with a persisted embedding', async () => {
      const rows = await core.$queryRaw<
        Array<{ tenantId: string | null; hasEmbedding: boolean; model: string | null }>
      >`
        SELECT "tenantId"                    AS "tenantId",
               ("embedding" IS NOT NULL)     AS "hasEmbedding",
               "embeddingModel"              AS "model"
        FROM "SearchDocument"
        WHERE "sourceType" = 'USER' AND "sourceId" = ${linkedUserId}
      `;

      expect(rows).toHaveLength(1);
      expect(rows[0].tenantId).toBe(tenantAId);
      expect(rows[0].hasEmbedding).toBe(true);
    });

    it('runs the real pgvector cosine operator over that vector', async () => {
      // `<=>` is the cosine-distance operator the query path itself uses. Against the row's own vector
      // it must be 0, which is a statement about the COLUMN and the extension, not about an in-memory
      // calculation this suite could have simulated.
      const [row] = await core.$queryRaw<Array<{ distance: number }>>`
        SELECT ("embedding" <=> (
          SELECT "embedding" FROM "SearchDocument"
          WHERE "sourceType" = 'USER' AND "sourceId" = ${linkedUserId}
        ))::float8 AS distance
        FROM "SearchDocument"
        WHERE "sourceType" = 'USER' AND "sourceId" = ${linkedUserId}
      `;

      expect(row.distance).toBeCloseTo(0, 10);
    });

    it('keeps a tenant-less account out of every tenant’s directory', async () => {
      // The protection the phase must NOT trade away. A platform-wide account (no `User.tenantId`) gets
      // no projection at all, and even if one existed the authorizer refuses a row whose tenant is not
      // the caller's — so neither the projection filter nor the authorizer can be relaxed into
      // "null means everybody".
      const orphan = await core.user.create({
        data: {
          email: `xsrc-orphan-${runTag}@example.com`,
          passwordHash: 'not-a-real-hash',
          firstName: PEOPLE.solo.first,
          lastName: 'بی‌مستأجر',
        },
      });
      createdUserIds.push(orphan.id);

      await indexer.rebuildAll();

      const rows = await core.searchDocument.findMany({
        where: { sourceType: 'USER', sourceId: orphan.id },
        select: { id: true },
      });
      expect(rows).toHaveLength(0);

      const body = await bodyOf(`${PEOPLE.solo.first} بی‌مستأجر`);
      expect(body.results.some((hit) => hit.sourceId === orphan.id)).toBe(false);

      await core.user.delete({ where: { id: orphan.id } });
      createdUserIds.pop();
    });

    it('reports the cluster it attested (evidence for the report, not a claim)', () => {
      expect(coreSystemId).toMatch(/^\d+$/);
    });
  });

  /**
   * (2) THE ACCEPTANCE CASE — one linked person, one card, through real HTTP.
   *
   * The measurement is deliberately split so that "one card" cannot be an accident:
   *   a) the USER representation alone, narrowed with `sourceType=USER`, yields ONE card and its score;
   *   b) with that representation removed from the index, the DIRECTORY representation alone yields ONE
   *      card and its own score;
   *   c) with BOTH present, the response holds exactly ONE card, and it is the one winner selection
   *      must choose — the higher of the two measured scores. Nothing else changed between the runs, so
   *      the comparison is between numbers this cluster produced, not between numbers this suite
   *      assumed.
   */
  describe('(2) one linked person is one card', () => {
    it('collapses two independently authorized representations into one', async () => {
      const userOnly = await bodyOf(LINKED_QUERY, { sourceType: 'USER' });
      const [userCard] = userCards(userOnly);
      expect(userCard).toBeDefined();
      const userScore = userCard.score;

      // The directory card's own score, with the Core representation absent from the index.
      await dropUserProjection(linkedUserId);
      const directoryOnly = await bodyOf(LINKED_QUERY);
      expect(userCards(directoryOnly)).toHaveLength(0);
      const [directoryCard] = directoryCards(directoryOnly);
      expect(directoryCard).toBeDefined();
      expect(directoryCard.sourceId).toBe(linkedEmployeeAId);
      const directoryScore = directoryCard.score;
      expect(directoryScore).toBeGreaterThan(0);

      // Restore through the REAL platform write path — the same indexer a rebuild runs, not a hand-
      // written INSERT that could disagree with it.
      await indexer.rebuildAll();

      const composed = await bodyOf(LINKED_QUERY);
      const cards = composed.results.filter(
        (hit) => hit.sourceId === linkedUserId || hit.sourceId === linkedEmployeeAId
      );

      // THE ASSERTION THE PHASE EXISTS FOR.
      expect(cards).toHaveLength(1);

      const winner = cards[0];
      const expectedSource = userScore >= directoryScore ? 'USER' : 'EXTERNAL';
      const expectedScore = Math.max(userScore, directoryScore);

      // Recorded, because "one card" is only half the claim: WHICH card survives is a measurement, not
      // an assumption, and the report has to state the numbers this cluster produced.
      console.log(
        `[identity] linked pair — userScore=${userScore.toFixed(6)} ` +
          `directoryScore=${directoryScore.toFixed(6)} winner=${expectedSource} ` +
          `score=${expectedScore.toFixed(6)} removed=1`
      );

      expect(winner.sourceType).toBe(expectedSource);
      expect(winner.score).toBeCloseTo(expectedScore, 10);
      // The survivor is ONE source's own authorized card, verbatim: the record's title carries its own
      // personnel code, the account's title is the account's own name. Fields are never spliced.
      if (expectedSource === 'EXTERNAL') {
        expect(winner.title).toContain('E-8801');
        expect(winner.navigation.href).toBe(`/home/hr/employees/${linkedEmployeeAId}`);
      } else {
        expect(winner.title).toBe(`${PEOPLE.linked.first} ${PEOPLE.linked.last}`);
        expect(winner.navigation.href).toBe(`/home/directory/${linkedUserId}`);
      }
    });

    it('counts the person once, with one facet entry and an honest page envelope', async () => {
      const body = await bodyOf(LINKED_QUERY);

      expect(body.count).toBe(1);
      expect(body.results).toHaveLength(1);
      expect(body.hasMore).toBe(false);

      const total = Object.values(body.sourceCounts).reduce<number>(
        (sum, value) => sum + (value ?? 0),
        0
      );
      expect(total).toBe(1);

      // Pagination after composition: one person, one row, and NO phantom second page.
      const page = await bodyOf(LINKED_QUERY, { limit: 1, offset: 0 });
      expect(page.count).toBe(1);
      expect(page.hasMore).toBe(false);
      expect(page.results).toHaveLength(1);

      const beyond = await bodyOf(LINKED_QUERY, { limit: 1, offset: 1 });
      expect(beyond.count).toBe(0);
      expect(beyond.hasMore).toBe(false);
    });

    it('derives the SAME opaque identity on both sides (the derivation, not just its effect)', async () => {
      // The composition stage is fed by two independent derivations: the platform authorizer computes
      // the USER side from the account row it re-read, the HR source computes its side from
      // `Employee.userId`. If those two ever disagreed, the pair would silently stop collapsing — a
      // failure mode invisible in a one-card assertion, because a wrong-but-consistent answer looks the
      // same. This case asks both sides directly.
      const assignment = await directorySearchSource.deduplicationIdentities({
        actor: { userId: hrReaderId, tenantId: tenantAId, permissions: [] },
        entityIds: [linkedEmployeeAId],
      });

      expect(assignment.assignments).toHaveLength(1);
      expect(searchResultIdentityKey(assignment.assignments[0].identity)).toBe(
        searchResultIdentityKey(
          deriveSearchResultIdentity(SEARCH_RESULT_IDENTITY_PERSON_ACCOUNT, tenantAId, linkedUserId)
        )
      );

      // And the declaration that makes the RECORD card the richer answer is the one the platform
      // actually holds for this source — read here from the registry, not from the service.
      expect(searchSources.identityRepresentation(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY)).toBe(
        'RECORD'
      );
    });
  });

  /**
   * (3) INDEPENDENT AUTHORIZATION — the order the phase forbids reversing.
   *
   * Each case removes ONE side's access and asserts that the OTHER side's card survives untouched.
   * That is the whole content of "never let an HR record authorize a Core account, and never let a Core
   * account authorize an HR record": when a source cannot answer, its own results disappear and nobody
   * else's change.
   */
  describe('(3) independent authorization, asymmetric access and failures', () => {
    it('returns the Core card alone when the actor cannot read the personnel directory', async () => {
      const body = await bodyOf(LINKED_QUERY, {}, plainReaderId);

      expect(userCards(body)).toHaveLength(1);
      expect(directoryCards(body)).toHaveLength(0);
      // Not merely absent from the page: absent from the FACET too, which is the arithmetic a hidden
      // row leaks through.
      expect(body.sourceCounts.EXTERNAL).toBeUndefined();
      expect(body.count).toBe(1);
    });

    it('returns the directory card alone when the Core representation produced no candidate', async () => {
      // §8 cases 3 and 11: a person whose personnel file is authorized while the account side is not
      // reachable at all. The link exists on the HR row; with no second card there is nothing to
      // compare, and the authorized record must still be shown.
      await dropUserProjection(unprojectedUserId);

      const body = await bodyOf(`${PEOPLE.unprojected.first} ${PEOPLE.unprojected.last}`);

      expect(userCards(body)).toHaveLength(0);
      const cards = directoryCards(body);
      expect(cards).toHaveLength(1);
      expect(cards[0].sourceId).toBe(unprojectedEmployeeAId);
      expect(body.sourceCounts.USER).toBeUndefined();
      expect(body.hasMore).toBe(false);
    });

    it('returns the Core card alone when the tenancy does not hold the HR module', async () => {
      entitlement.disabledModules.add('hr');

      try {
        const body = await bodyOf(LINKED_QUERY);

        expect(userCards(body)).toHaveLength(1);
        expect(directoryCards(body)).toHaveLength(0);
        expect(body.sourceCounts.EXTERNAL).toBeUndefined();
      } finally {
        entitlement.disabledModules.delete('hr');
      }
    });

    it('keeps BOTH authorized cards when the identity answer fails', async () => {
      // Fail-closed for GROUPING, fail-open for VISIBILITY: an identity read that throws can cost a
      // duplicate card and must never hide a result that already passed its own authorization.
      const spy = jest
        .spyOn(employeeRepository, 'findDirectorySearchAccountIds')
        .mockRejectedValueOnce(new Error('identity read failed (simulated)'));

      try {
        const response = await search(LINKED_QUERY);
        expect(response.status).toBe(200);

        const body = response.body as SearchBody;
        expect(userCards(body)).toHaveLength(1);
        expect(directoryCards(body)).toHaveLength(1);
        expect(body.count).toBe(2);

        // The failure is still not a disclosure: the extra card is an AUTHORIZED card, and the response
        // carries no identity metadata to explain the grouping that did not happen.
        expect(JSON.stringify(body)).not.toContain('resultIdentity');
        expect(JSON.stringify(body)).not.toContain('person-account');
      } finally {
        spy.mockRestore();
      }
    });

    it('logs the identity failure by source key, without a token or a private id', async () => {
      const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const spy = jest
        .spyOn(employeeRepository, 'findDirectorySearchAccountIds')
        .mockRejectedValueOnce(new Error('identity read failed (simulated)'));

      try {
        await bodyOf(LINKED_QUERY);

        const lines = logged.mock.calls.map((call) => call.map(String).join(' '));
        const identityLine = lines.find((line) =>
          line.includes(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY)
        );

        expect(identityLine).toBeDefined();
        expect(identityLine).not.toContain(linkedUserId);
        expect(identityLine).not.toContain('person-account');
      } finally {
        spy.mockRestore();
        logged.mockRestore();
      }
    });
  });

  /**
   * (4) DISTINCT PEOPLE ARE NEVER COLLAPSED.
   *
   * The mirror image of the acceptance case, and the reason it is not enough to prove "one card": a
   * deduplication that merged by NAME, by an employee CODE, or by a link it never verified would also
   * produce one card for the linked pair — and would destroy the six cases below. Each of them is a
   * shape the phase explicitly forbids merging.
   */
  describe('(4) distinct people are never collapsed', () => {
    it('keeps an unlinked personnel file and a same-named account as two cards', async () => {
      const body = await bodyOf(`${PEOPLE.nameTwin.first} ${PEOPLE.nameTwin.last}`);

      expect(userCards(body)).toHaveLength(1);
      expect(userCards(body)[0].sourceId).toBe(nameTwinUserId);

      const records = directoryCards(body);
      expect(records).toHaveLength(1);
      expect(records[0].title).toContain('E-8804');

      // Two cards, because no verified link exists — the NAME is not identity.
      expect(body.count).toBe(2);
    });

    it('keeps two colleagues who share a name as two cards', async () => {
      const body = await bodyOf(`${PEOPLE.twins.first} ${PEOPLE.twins.last}`);

      expect(userCards(body)).toHaveLength(0);
      const cards = directoryCards(body);
      expect(cards).toHaveLength(2);

      // Distinguishable on the wire: each card carries its OWN personnel code in the title, which is
      // the organization's own answer to "which of the two", not a tie broken by array order.
      const titles = cards.map((card) => card.title).sort();
      expect(titles[0]).not.toBe(titles[1]);
      expect(titles.some((title) => title.includes('E-8802'))).toBe(true);
      expect(titles.some((title) => title.includes('E-8803'))).toBe(true);
    });

    it('keeps the same name and the same personnel code in two tenants apart', async () => {
      const bodyA = await bodyOf(LINKED_QUERY, {}, hrReaderId);
      expect(bodyA.results.some((hit) => hit.sourceId === linkedEmployeeBId)).toBe(false);

      const bodyB = await bodyOf(LINKED_QUERY, {}, tenantBReaderId);

      // Tenant B holds exactly ONE representation of that name: its own personnel file. Tenant A's
      // linked person — account and file alike — is invisible here, and no identity comparison across
      // tenancies can occur, because the token is scoped to the ACTOR's tenant on both sides.
      expect(bodyB.results).toHaveLength(1);
      expect(bodyB.results[0].sourceId).toBe(linkedEmployeeBId);
      expect(bodyB.results[0].title).toContain('E-8801');
      expect(bodyB.results[0].sourceType).toBe('EXTERNAL');
    });

    it('shows an account with no personnel file as one Core card', async () => {
      const body = await bodyOf(`${PEOPLE.solo.first} ${PEOPLE.solo.last}`);

      expect(userCards(body)).toHaveLength(1);
      expect(userCards(body)[0].sourceId).toBe(soloUserId);
      expect(directoryCards(body)).toHaveLength(0);
      expect(body.count).toBe(1);
    });

    it('does not invent an identity from a STALE account link', async () => {
      // `Employee.userId` still names an account that no longer exists. The HR card is authorized and
      // must be shown; the account side contributes nothing, so there is nothing to group — and no
      // fallback may synthesize a match from the id's shape.
      const body = await bodyOf(`${PEOPLE.stale.first} ${PEOPLE.stale.last}`);

      expect(userCards(body)).toHaveLength(0);
      const cards = directoryCards(body);
      expect(cards).toHaveLength(1);
      expect(cards[0].title).toContain('E-8805');
      expect(body.count).toBe(1);
      expect(JSON.stringify(body)).not.toContain('person-account');
    });

    it('never groups a personnel file with an account in ANOTHER tenant', async () => {
      // The link exists in `hr_db` — written directly, bypassing the membership check the API applies on
      // every write. Tenant A sees the file and NOT the account; tenant B sees the account and NOT the
      // file. One card each, never one card BETWEEN them, which is exactly what a tenant-scoped token
      // guarantees and what an unscoped "person id" token would break.
      const bodyA = await bodyOf(`${PEOPLE.crossTenant.first} ${PEOPLE.crossTenant.last}`);
      expect(userCards(bodyA)).toHaveLength(0);
      expect(directoryCards(bodyA)).toHaveLength(1);
      expect(directoryCards(bodyA)[0].sourceId).toBe(crossTenantEmployeeAId);

      const bodyB = await bodyOf(
        `${PEOPLE.crossTenant.first} ${PEOPLE.crossTenant.last}`,
        {},
        tenantBReaderId
      );
      expect(userCards(bodyB)).toHaveLength(1);
      expect(userCards(bodyB)[0].sourceId).toBe(crossTenantUserId);
      expect(directoryCards(bodyB)).toHaveLength(0);
    });

    it('leaves an AMBIGUOUS link ungrouped instead of picking a winner', async () => {
      // Two personnel files name the same account, which the owner contract permits (no
      // `@@unique([tenantId, userId])`, deliberately — §4 of the HR schema). Collapsing the group would
      // silently delete one legitimate record, so the platform refuses to group the set at all: every
      // card stays visible, and the ambiguity is COUNTED rather than resolved.
      const body = await bodyOf(`${PEOPLE.ambiguous.first} ${PEOPLE.ambiguous.last}`);

      expect(userCards(body)).toHaveLength(1);
      expect(userCards(body)[0].sourceId).toBe(ambiguousUserId);

      const records = directoryCards(body);
      expect(records).toHaveLength(2);
      expect(records.some((card) => card.title.includes('E-8808'))).toBe(true);
      expect(records.some((card) => card.title.includes('E-8809'))).toBe(true);

      expect(body.count).toBe(3);
      expect(JSON.stringify(body)).not.toContain('person-account');
    });
  });

  /**
   * (5) THE DIRECTORY'S OWN RELEVANCE POLICY STILL RUNS.
   *
   * Deduplication must not have been bought by weakening the source's refusal, and the refusal must not
   * have been bought by suppressing this source's ordinary answers. Both directions are measured on the
   * SAME corpus that holds a linked person whose unit is «واحد مالی» — the exact row the compensation
   * query used to surface.
   */
  describe('(5) directory relevance is unchanged', () => {
    it('refuses a compensation question instead of answering it with a colleague', async () => {
      const body = await bodyOf('حقوق کارکنان واحد مالی');

      expect(directoryCards(body)).toHaveLength(0);
      // The refusal is TOTAL: no card, no facet, no count contribution.
      expect(body.sourceCounts.EXTERNAL).toBeUndefined();
    });

    it('still answers an ordinary role query with personnel records', async () => {
      const body = await bodyOf('کارشناس واحد مالی را پیدا کن');

      expect(directoryCards(body).length).toBeGreaterThan(0);
      expect(body.sourceCounts.EXTERNAL ?? 0).toBeGreaterThan(0);
    });
  });

  /**
   * (6) THE PUBLIC RESPONSE CARRIES NO INTERNAL IDENTITY — on every path.
   *
   * The strongest form of this claim is structural: every serialized result has only the declared
   * fields, so there is no key an identity could hide under. The second form is textual: no path emits
   * the metadata key, the namespace or the token, including the empty and error paths a UI also renders.
   */
  describe('(6) public serialization', () => {
    /** `SearchResultDto`, field for field. A new key here is a new public field, and must be declared. */
    const ALLOWED_RESULT_KEYS = [
      'sourceType',
      'sourceKey',
      'sourceId',
      'title',
      'snippet',
      'highlights',
      'score',
      'matchedBy',
      'timestamp',
      'navigation',
    ];

    it('serializes only declared result fields', async () => {
      const body = await bodyOf('کارشناس واحد مالی را پیدا کن');
      expect(body.results.length).toBeGreaterThan(0);

      for (const hit of body.results) {
        for (const key of Object.keys(hit)) {
          expect(ALLOWED_RESULT_KEYS).toContain(key);
        }
      }
    });

    it('never emits the token, the namespace or the metadata key', async () => {
      const paths: Array<[string, Record<string, string | number>, string?]> = [
        [LINKED_QUERY, {}],
        [LINKED_QUERY, { limit: 1 }],
        [LINKED_QUERY, { limit: 2, offset: 1 }],
        [`${PEOPLE.nameTwin.first} ${PEOPLE.nameTwin.last}`, {}],
        ['qqzzxxnomatch', {}],
        ['کارشناس واحد مالی را پیدا کن', {}],
      ];

      for (const [q, extra, actor] of paths) {
        const response =
          actor === undefined ? await search(q, extra) : await search(q, extra, actor);
        expect(response.status).toBe(200);

        const text = JSON.stringify(response.body);
        expect(text).not.toContain('resultIdentity');
        expect(text).not.toContain('person-account');
        expect(text).not.toContain('identity');
      }
    });

    it('does not leak internal metadata through a rejected request either', async () => {
      // `tenantId` is not a declared parameter, so the production pipe refuses it. The refusal body is
      // the other place a debug-shaped field tends to appear.
      const response = await request(app.getHttpServer())
        .get(`/search?q=${encodeURIComponent(LINKED_QUERY)}&tenantId=${tenantBId}`)
        .set('x-user-id', hrReaderId);

      // The trimmed graph mounts the same validation rules as `main.ts`; without the custom
      // `exceptionFactory` `test/setup.ts` installs for the full bootstrap, an unknown parameter is a
      // 400 rather than a 422. Either way it is REFUSED, which is the point of the case.
      expect([400, 422]).toContain(response.status);
      const text = JSON.stringify(response.body);
      expect(text).not.toContain('resultIdentity');
      expect(text).not.toContain('person-account');
      expect(text).not.toContain(tenantBId);
    });
  });

  /**
   * (7) BATCHED, NOT N+1.
   *
   * The identity stage adds ONE read per source per search, never one per candidate: the same statement
   * serves the whole candidate set. Measured with a spy on the repository rather than inferred from the
   * code, because "batched" is an operational claim about call counts.
   */
  describe('(7) batching', () => {
    it('answers a whole candidate set with one authorization read and at most one identity read', async () => {
      const authorization = jest.spyOn(employeeRepository, 'findDirectorySearchRows');
      const identity = jest.spyOn(employeeRepository, 'findDirectorySearchAccountIds');

      try {
        const body = await bodyOf('کارشناس واحد مالی را پیدا کن');
        expect(body.results.length).toBeGreaterThan(1);

        expect(authorization.mock.calls.length).toBe(1);
        expect(identity.mock.calls.length).toBeLessThanOrEqual(1);

        // And the ONE call carried the whole candidate list, as a single tenant-scoped batch.
        const [, ids] = authorization.mock.calls[0];
        expect(ids.length).toBeGreaterThan(1);
        expect(authorization.mock.calls[0][0]).toBe(tenantAId);
      } finally {
        authorization.mockRestore();
        identity.mockRestore();
      }
    });
  });

  /**
   * TEARDOWN — this suite writes to a disposable cluster, and it leaves the databases as it found them.
   *
   * CHILDREN BEFORE PARENTS, and the projection rows first: they hold no foreign key to any business
   * row (by design — the index is a cache, not a relation), so nothing cascades them. Everything here is
   * scoped to the ids this run created, so a failure part-way through cannot touch another suite's data.
   */
  afterAll(async () => {
    if (core) {
      await core.searchDocument
        .deleteMany({
          where: { sourceId: { in: [...createdEmployeeIds, ...createdUserIds] } },
        })
        .catch(() => undefined);

      if (hr && createdEmployeeIds.length > 0) {
        await hr.employmentRecord
          .deleteMany({ where: { employeeId: { in: createdEmployeeIds } } })
          .catch(() => undefined);
        await hr.employeeProfile
          .deleteMany({ where: { employeeId: { in: createdEmployeeIds } } })
          .catch(() => undefined);
        await hr.employee
          .deleteMany({ where: { id: { in: createdEmployeeIds } } })
          .catch(() => undefined);
      }

      if (hr && createdPositionIds.length > 0) {
        await hr.position
          .deleteMany({ where: { id: { in: createdPositionIds } } })
          .catch(() => undefined);
      }

      if (hr && createdUnitIds.length > 0) {
        await hr.organizationUnit
          .deleteMany({ where: { id: { in: createdUnitIds } } })
          .catch(() => undefined);
      }

      if (createdUserIds.length > 0) {
        await core.userRole
          .deleteMany({ where: { userId: { in: createdUserIds } } })
          .catch(() => undefined);
        await core.user
          .deleteMany({ where: { id: { in: createdUserIds } } })
          .catch(() => undefined);
      }

      const tenantIds = [tenantAId, tenantBId].filter((id): id is string => typeof id === 'string');
      if (tenantIds.length > 0) {
        await core.tenant.deleteMany({ where: { id: { in: tenantIds } } }).catch(() => undefined);
      }
    }

    await new Promise<void>((resolve) => {
      embeddingServer.close(() => resolve());
    });

    if (app) {
      await app.close();
    }
  });
});
