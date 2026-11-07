import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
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

import { PrismaService as CorePrismaService } from '../src/database/prisma.service';
import { RoleName } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { SearchIndexerService } from '../src/search/search-indexer.service';
import { SearchRepository } from '../src/search/search.repository';
import {
  EMBEDDING_DIMENSIONS,
  EXTERNAL_SEARCH_SOURCE_TYPE,
  LEXICAL_WEIGHT,
  SEARCH_MODE,
  SEMANTIC_WEIGHT,
} from '../src/search/search.constants';
import { normalizeForQuery } from '../src/search/persian-normalize';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { PermissionService } from '../src/auth/rbac/services/permission.service';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { HrModule } from '../src/modules/hr/hr.module';
import { HrPrismaService } from '../src/modules/hr/database/hr-prisma.service';
import {
  HR_LEAVE_SEARCH_SOURCE_KEY,
  LeaveSearchSourceService,
} from '../src/modules/hr/leave/leave-search-source.service';
import { ensureHrReportingTestProvisioning } from './fixtures/hr-provisioning';
import { PlatformSearchSourceModule } from '../src/platform/search-source/platform-search-source.module';
import { SearchSourceService } from '../src/platform/search-source/search-source.service';
import { ENTITLEMENT_PORT } from '../src/platform/entitlement/entitlement.contract';

/**
 * PHASE SEARCH-POSTGRES-VERIFICATION — the `hr.leave-request` search source and the
 * platform's hybrid retrieval pipeline, against a REAL PostgreSQL 16 + pgvector
 * cluster (a disposable container, `localhost:5545`), over REAL HTTP.
 *
 * WHAT IS REAL HERE, AND WHAT IS A TEST DOUBLE
 * -------------------------------------------
 *   REAL  — PostgreSQL (persistence, `tsvector`, the `vector(1536)` column, the GIN
 *           and HNSW indexes, `<=>` cosine distance, the CHECK constraints).
 *   REAL  — the HR projection path (`LeaveSearchSourceService.refresh` → the
 *           platform's `SearchDocumentWriter` raw INSERT ... ON CONFLICT ...).
 *   REAL  — retrieval and ranking (`SearchRepository`'s two raw statements,
 *           `SearchService.assemble`, `search-ranking`, `SearchAuthorizer`, the
 *           search-source registry and its entitlement gate through the real
 *           `ENTITLEMENT_PORT`, the real `leave-visibility.ts` rules).
 *   REAL  — HTTP: the real controller, the real global validation pipe, the real
 *           `RolesGuard` and `PermissionService` resolving grants from `core_db`.
 *   DOUBLE— the EMBEDDING PROVIDER. A deterministic, in-process OpenAI-compatible
 *           endpoint (`/v1/embeddings`) is configured through `OPENAI_BASE_URL` /
 *           `OPENAI_API_KEY` at module load — i.e. BEFORE the Nest graphs exist — so
 *           the production `OpenAIProvider` (unchanged) makes a real HTTP call, and
 *           the vector that reaches PostgreSQL is a deterministic function of the
 *           text. Deterministic embeddings + real pgvector prove the DATABASE
 *           retrieval path; they prove NOTHING about the semantic quality of a
 *           commercial model, and this suite never claims otherwise.
 *
 * WHY THE DOUBLE IS NECESSARY. `.env.e2e` configures no provider credential, so the
 * platform's own search suites assert `LEXICAL`/`degraded` — which leaves the entire
 * vector arm unproven. That is the gap this phase closes.
 *
 * THE SUITE IS STATEFUL ON PURPOSE (provider up → down → wrong width) and therefore
 * MUST run in band against a cluster only this run writes to:
 *
 *   node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
 *     --config ./jest-e2e.json --runInBand \
 *     test/search-postgres-pgvector.e2e-spec.ts
 *
 * It provisions and removes its OWN tenants, users, HR rows and grant changes, and it
 * restores every entitlement toggle it flips.
 */

/** Loopback port for the deterministic embedding endpoint. Never a real provider. */
const DETERMINISTIC_EMBEDDING_PORT = 4646;

/** The model id the double reports, so `SearchDocument.embeddingModel` is self-describing. */
const DETERMINISTIC_EMBEDDING_MODEL = 'deterministic-test-embedding-1536';

// Set BEFORE any Nest module is compiled (`test/setup.ts` boots `AppModule` in a
// `beforeAll` that runs after this file is evaluated), so the production
// `OpenAIProvider` singleton reads this configuration and nothing else about it is
// faked: the adapter still builds the request, still asserts the response width and
// still classifies failures.
process.env.OPENAI_API_KEY = 'deterministic-test-provider-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${DETERMINISTIC_EMBEDDING_PORT}/v1`;

/**
 * The double's three behaviours. `UPSTREAM` makes every embedding call fail (the
 * degraded-mode criterion); `BAD_DIMENSION` answers 1535 floats, which the production
 * adapter MUST refuse rather than store or compare.
 */
type EmbeddingMode = 'NORMAL' | 'UPSTREAM' | 'BAD_DIMENSION';

let embeddingMode: EmbeddingMode = 'NORMAL';
let embeddingCalls = 0;
/** Every text the provider was asked to embed, so a test can prove a call happened. */
const embeddedTexts: string[] = [];

/**
 * The deterministic vector space: a handful of named CONCEPT dimensions plus a hashed
 * bag-of-words tail, L2-normalized.
 *
 * It exists to make ONE property observable, and it is the property the semantic arm
 * exists for: «تعطیلات سالانه» (holidays/annual) and «مرخصی استحقاقی» (entitlement
 * leave) share NO token but DO share both concept dimensions, so the vector arm finds
 * the annual-leave document that the lexical arm provably cannot.
 */
const DETERMINISTIC_CONCEPTS: ReadonlyArray<{
  readonly dim: number;
  readonly patterns: readonly string[];
}> = [
  // Leave, in both Persian spellings plus the English synonyms a paraphrase might use.
  {
    dim: 0,
    patterns: [
      'مرخصی',
      'مرخصي',
      'تعطیلات',
      'تعطيلات',
      'استعلاجی',
      'leave',
      'vacation',
      'absence',
      'holiday',
    ],
  },
  // The "annual / entitlement" flavour of leave.
  { dim: 1, patterns: ['استحقاقی', 'استحقاقي', 'سالانه', 'annual', 'entitlement', 'yearly'] },
  // An unrelated business domain, so a semantic query provably does NOT reach it.
  { dim: 2, patterns: ['فاکتور', 'خرید', 'invoice', 'purchase'] },
  // Identifiers, so an identifier-only query is semantically meaningful too.
  { dim: 3, patterns: ['e-1042', 'e1042'] },
  { dim: 4, patterns: ['e-2001', 'e-3001'] },
];

/** Concept dimensions occupy [0, CONCEPT_DIMENSION_COUNT); hashed tokens use the rest. */
const CONCEPT_DIMENSION_COUNT = 64;

function deterministicVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const lowered = text.toLowerCase();

  for (const concept of DETERMINISTIC_CONCEPTS) {
    if (concept.patterns.some((pattern) => lowered.includes(pattern))) vector[concept.dim] = 1;
  }

  for (const token of lowered.split(/[^\p{L}\p{N}-]+/u)) {
    if (token.length === 0) continue;

    let hash = 2166136261;
    for (let index = 0; index < token.length; index += 1) {
      hash ^= token.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }

    const dim =
      (Math.abs(hash) % (EMBEDDING_DIMENSIONS - CONCEPT_DIMENSION_COUNT)) + CONCEPT_DIMENSION_COUNT;
    vector[dim] += 0.35;
  }

  let norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    // Never a zero vector: it has a defined cosine distance to every query.
    vector[EMBEDDING_DIMENSIONS - 1] = 1;
    norm = 1;
  }

  return vector.map((value) => value / norm);
}

/** True when the double was asked to embed this text (exact match). */
const providerWasAskedFor = (text: string): boolean => embeddedTexts.includes(text);

/** The OpenAI-compatible `/v1/embeddings` response this double serves. */
const embeddingServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (chunk) => {
    body += String(chunk);
  });

  req.on('end', () => {
    embeddingCalls += 1;

    if (embeddingMode === 'UPSTREAM') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'deterministic provider unavailable' } }));
      return;
    }

    let inputs: string[] = [];
    try {
      const parsed = JSON.parse(body) as { input?: unknown };
      inputs = Array.isArray(parsed.input)
        ? (parsed.input as unknown[]).map(String)
        : [String(parsed.input ?? '')];
    } catch {
      inputs = [''];
    }

    embeddedTexts.push(...inputs);

    const width =
      embeddingMode === 'BAD_DIMENSION' ? EMBEDDING_DIMENSIONS - 1 : EMBEDDING_DIMENSIONS;

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        object: 'list',
        model: DETERMINISTIC_EMBEDDING_MODEL,
        data: inputs.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: deterministicVector(text).slice(0, width),
        })),
      }),
    );
  });
});

embeddingServer.on('error', (error) => {
  // Loud, never swallowed: a busy port would make every "semantic" assertion below
  // meaningless, so it must fail the run rather than quietly degrade it.
   
  console.error(`[deterministic embedding provider] listen failed: ${String(error)}`);
});

embeddingServer.listen(DETERMINISTIC_EMBEDDING_PORT, '127.0.0.1');

/**
 * Supplies identity from a header, exactly as `search.e2e-spec.ts` does. Every other
 * guard, interceptor and service in the graph is the production one: the real
 * `RolesGuard`, the real `PermissionService` (reading grants from `core_db`) and the
 * real `TenantContextInterceptor` resolving the tenant from the database.
 */
class SearchVerificationGuard implements CanActivate {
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

/** The lexical anchor: the leave type's own name, in Persian with a Farsi yeh. */
const LEAVE_TYPE_NAME = 'مرخصی استحقاقی';
/** The same word spelled with ARABIC yeh (U+064A) — the normalization criterion. */
const LEAVE_TYPE_NAME_ARABIC_YEH = 'مرخصي';
/** Exact employee code, the identifier criterion. */
const ANNUAL_EMPLOYEE_CODE = 'E-1042';
const MANAGER_EMPLOYEE_CODE = 'E-2001';
const REPORT_EMPLOYEE_CODE = 'E-3001';
/** A paraphrase that shares NO token with the annual-leave document. */
const SEMANTIC_ONLY_QUERY = 'تعطیلات سالانه';
/** An unrelated business record, present in the SAME tenant. */
const UNRELATED_TICKET_SUBJECT = 'فاکتور خرید تجهیزات اداری';
/** Never indexed: it appears only in `LeaveRequest.reason`. */
const REASON_SENTINEL = 'zzreasononlysentinel';
/** A query that matches nothing at all. */
const NON_MATCHING_QUERY = 'qqzzxxnomatch';

/** `LeaveRequest.reason` CHECK requires non-blank text; the sentinel is the point. */
const REASON_A = `${REASON_SENTINEL} مراسم خانوادگی`;
const REASON_B = `${REASON_SENTINEL} سفر زیارتی`;

/** One search result, as the assertions read it. */
interface SearchHit {
  sourceType: string;
  sourceKey?: string;
  sourceId: string;
  title: string;
  snippet: string;
  score: number;
  matchedBy: { lexical: boolean; semantic: boolean };
  navigation: { href: string; anchor?: string | null };
}

interface SearchBody {
  query: string;
  normalizedQuery: string;
  results: SearchHit[];
  count: number;
  hasMore: boolean;
  mode: string;
  degraded: boolean;
  sourceCounts: Record<string, number>;
  intents: Array<{ id: string; route: string; moduleId?: string }>;
}

describe('Global Search against real PostgreSQL + pgvector (hr.leave-request source)', () => {
  const runTag = Date.now().toString(36);

  let app: INestApplication;
  let core: CorePrismaService;
  let hr: HrPrismaService;
  let permissions: PermissionService;
  let indexer: SearchIndexerService;
  let repository: SearchRepository;
  let leaveSearchSource: LeaveSearchSourceService;

  let tenantAId: string;
  let tenantBId: string;

  /** Actors. Each one exists to isolate ONE authorization or visibility variable. */
  let registerActorId: string; // hr.leave.read — the tenant-wide register
  let selfActorId: string; // hr.leave.read.self, linked to the annual-leave employee
  let teamActorId: string; // hr.leave.read.team, linked to the manager of the report
  let unlinkedActorId: string; // holds self/team but is linked to NO employee
  let noPermissionActorId: string; // holds no leave read permission at all
  let foreignActorId: string; // tenant B

  const createdUserIds: string[] = [];
  const createdRolePermissionIds: string[] = [];
  /** Grants removed for the duration of the run and restored in `afterAll`. */
  const removedRolePermissions: Array<{ roleId: string; permissionId: string }> = [];

  /** The `hr` module registration and the `hr/leave` feature row, for the gate toggles. */
  let hrModuleRegistration: { id: string; enabled: boolean } = { id: '', enabled: false };
  let leaveFeatureRowId = '';

  /** Fixture row ids, so assertions can name them exactly. */
  const ids = {
    annualRequest: '',
    reportRequest: '',
    foreignRequest: '',
    ticket: '',
  };

  const hrRows: Array<{ employeeIds: string[]; unitIds: string[]; positionIds: string[]; typeIds: string[]; requestIds: string[] }> = [];

  /** The read-side lookups the assertions use against the REAL projection table. */
  const projectionRow = (sourceId: string) =>
    core.searchDocument.findFirst({ where: { sourceKey: HR_LEAVE_SEARCH_SOURCE_KEY, sourceId } });

  const search = (q: string, userId?: string, extra: Record<string, string | number> = {}) => {
    const params = new URLSearchParams({ q });
    for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
    const req = request(app.getHttpServer()).get(`/search?${params.toString()}`);
    return userId ? req.set('x-user-id', userId) : req;
  };

  const bodyOf = async (
    q: string,
    userId: string,
    extra: Record<string, string | number> = {},
  ): Promise<SearchBody> => {
    const response = await search(q, userId, extra);
    expect(response.status).toBe(200);
    return response.body as SearchBody;
  };

  /** The HR row of a response, or undefined. */
  const leaveHit = (body: SearchBody) =>
    body.results.find((hit) => hit.sourceKey === HR_LEAVE_SEARCH_SOURCE_KEY);

  const makeUser = async (tenantId: string, firstName: string) => {
    const user = await core.user.create({
      data: {
        tenantId,
        email: `pgv-${Math.random().toString(36).slice(2)}-${runTag}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName,
        lastName: 'آزمون',
      },
    });
    createdUserIds.push(user.id);
    return user.id;
  };

  /** Every permission that opens a leave read scope. Exactly three, by design. */
  const LEAVE_READ_PERMISSIONS = [
    'hr.leave.read',
    'hr.leave.read.self',
    'hr.leave.read.team',
  ] as const;

  const roleIdByName = async (name: RoleName) => {
    const role = await core.role.findUnique({ where: { name } });
    if (!role) throw new Error(`Role ${name} is not seeded`);
    return role.id;
  };

  /**
   * Makes a role hold EXACTLY `desired` of the three leave-read permissions.
   *
   * A removed grant is recorded and restored in `afterAll`; a created one is recorded
   * and deleted. Without the removal half, a scenario could pass for the wrong reason
   * (an actor that unexpectedly also holds `hr.leave.read` sees everything).
   */
  const setLeaveReadGrants = async (roleId: string, desired: readonly string[]) => {
    const permissionIds = new Map<string, string>();
    for (const name of LEAVE_READ_PERMISSIONS) {
      const permission = await core.permission.findUnique({ where: { name } });
      if (!permission) throw new Error(`Permission ${name} is not seeded`);
      permissionIds.set(name, permission.id);
    }

    for (const [name, permissionId] of permissionIds) {
      const existing = await core.rolePermission.findFirst({ where: { roleId, permissionId } });
      const shouldHold = desired.includes(name);

      if (shouldHold && !existing) {
        const created = await core.rolePermission.create({ data: { roleId, permissionId } });
        createdRolePermissionIds.push(created.id);
      }

      if (!shouldHold && existing) {
        await core.rolePermission.delete({ where: { id: existing.id } });
        removedRolePermissions.push({ roleId, permissionId });
      }
    }

    await permissions.invalidateRolePermissions(roleId);
  };

  const assignRole = async (userId: string, roleId: string) => {
    await core.userRole.create({ data: { userId, roleId } });
    await permissions.invalidateUserPermissions(userId);
  };


  /** `Ticket_trackingNumber_shape` requires `^TK-[0-9A-Z]{10}$`. */
  const trackingNumber = () => {
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let suffix = '';
    for (let index = 0; index < 10; index += 1) {
      suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return `TK-${suffix}`;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      // `HrModule` is what composes the real `LeaveSearchSourceService` (which registers
      // with `SEARCH_SOURCE_PORT` in its constructor) and the real HR repositories the
      // adapter authorizes from. `SearchModule` is the query path. Everything else is
      // the same trimmed graph the platform's own search and HR suites use.
      imports: [SearchModule, HrModule, PrismaModule, RbacModule, TenantModule],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: SearchVerificationGuard },
        // The REAL RolesGuard, so the absence of a route-level gate is provable.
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

    core = app.get(CorePrismaService);
    hr = app.get(HrPrismaService);
    permissions = app.get(PermissionService);
    indexer = app.get(SearchIndexerService);
    repository = app.get(SearchRepository, { strict: false });
    leaveSearchSource = app.get(LeaveSearchSourceService, { strict: false });

    const tenantA = await core.tenant.create({ data: { code: `pgv-a-${runTag}` } });
    const tenantB = await core.tenant.create({ data: { code: `pgv-b-${runTag}` } });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    registerActorId = await makeUser(tenantAId, 'ثبت‌کننده');
    selfActorId = await makeUser(tenantAId, 'کارمند');
    teamActorId = await makeUser(tenantAId, 'مدیر');
    unlinkedActorId = await makeUser(tenantAId, 'بدون‌پرونده');
    noPermissionActorId = await makeUser(tenantAId, 'بی‌مجوز');
    foreignActorId = await makeUser(tenantBId, 'کارمند‌دیگر');

    // The same prerequisites `hr-provisioning.ts` documents for every HR suite: the
    // `hr.*` grants on SUPER_ADMIN/ADMIN, the `hr` module membership and the two HR
    // feature grants — for BOTH tenants, so the entitlement toggles below start from a
    // genuinely entitled state.
    await ensureHrReportingTestProvisioning(core, [tenantAId, tenantBId]);

    // Each actor gets a DIFFERENT role so the three read scopes can be held apart.
    const registerRoleId = await roleIdByName('OPERATIONS_ADMIN' as RoleName);
    const selfRoleId = await roleIdByName('EMPLOYEE' as RoleName);
    const teamRoleId = await roleIdByName('SECURITY_ADMIN' as RoleName);
    const unlinkedRoleId = await roleIdByName('PARTNER' as RoleName);
    const noPermissionRoleId = await roleIdByName('VISITOR' as RoleName);
    const foreignRoleId = await roleIdByName('CUSTOMER' as RoleName);

    await setLeaveReadGrants(registerRoleId, ['hr.leave.read']);
    await setLeaveReadGrants(selfRoleId, ['hr.leave.read.self']);
    await setLeaveReadGrants(teamRoleId, ['hr.leave.read.team']);
    await setLeaveReadGrants(unlinkedRoleId, ['hr.leave.read.self']);
    await setLeaveReadGrants(noPermissionRoleId, []);
    await setLeaveReadGrants(foreignRoleId, ['hr.leave.read']);

    await assignRole(registerActorId, registerRoleId);
    await assignRole(selfActorId, selfRoleId);
    await assignRole(teamActorId, teamRoleId);
    await assignRole(unlinkedActorId, unlinkedRoleId);
    await assignRole(noPermissionActorId, noPermissionRoleId);
    await assignRole(foreignActorId, foreignRoleId);

    // ---- HR fixtures (`hr_db`), tenant A ------------------------------------------
    //
    // Created through the HR Prisma client rather than the HR HTTP API: this phase
    // verifies the SEARCH projection and retrieval, and the HTTP write path is already
    // covered by hr.e2e-spec.ts. What is NOT bypassed is the projection itself — every
    // `SearchDocument` row below is written by `LeaveSearchSourceService.refresh`, the
    // same method `LeaveService` calls after a create, a restatement, a withdrawal and
    // a decision.
    const unitA = await hr.organizationUnit.create({
      data: { tenantId: tenantAId, code: `UNIT-${runTag.toUpperCase()}`, name: 'واحد آزمون' },
    });
    const positionA = await hr.position.create({
      data: {
        tenantId: tenantAId,
        organizationUnitId: unitA.id,
        code: `POS-${runTag.toUpperCase()}`,
        title: 'کارشناس آزمون',
      },
    });
    const unitB = await hr.organizationUnit.create({
      data: { tenantId: tenantBId, code: `UNITB${runTag.toUpperCase()}`, name: 'واحد آزمون ب' },
    });
    const positionB = await hr.position.create({
      data: {
        tenantId: tenantBId,
        organizationUnitId: unitB.id,
        code: `POSB${runTag.toUpperCase()}`,
        title: 'کارشناس آزمون ب',
      },
    });

    const managerEmployee = await hr.employee.create({
      data: {
        tenantId: tenantAId,
        employeeCode: MANAGER_EMPLOYEE_CODE,
        userId: teamActorId, // a Core user, which is what TEAM scope resolves from
      },
    });
    const annualEmployee = await hr.employee.create({
      data: {
        tenantId: tenantAId,
        employeeCode: ANNUAL_EMPLOYEE_CODE,
        userId: selfActorId, // a Core user, which is what SELF scope resolves from
      },
    });
    const reportEmployee = await hr.employee.create({
      data: { tenantId: tenantAId, employeeCode: REPORT_EMPLOYEE_CODE },
    });
    // The SAME employee code in another tenant: the tenant predicate, not the code, is
    // the boundary.
    const foreignEmployee = await hr.employee.create({
      data: { tenantId: tenantBId, employeeCode: ANNUAL_EMPLOYEE_CODE },
    });

    const interval = {
      employmentType: 'FULL_TIME' as const,
      status: 'ACTIVE' as const,
      startDate: new Date('2026-01-01'),
    };

    await hr.employmentRecord.create({
      data: {
        ...interval,
        tenantId: tenantAId,
        employeeId: managerEmployee.id,
        organizationUnitId: unitA.id,
        positionId: positionA.id,
      },
    });
    await hr.employmentRecord.create({
      data: {
        ...interval,
        tenantId: tenantAId,
        employeeId: annualEmployee.id,
        organizationUnitId: unitA.id,
        positionId: positionA.id,
      },
    });
    // The report's CURRENT, ACTIVE interval names the manager: the ONE edge TEAM reads.
    await hr.employmentRecord.create({
      data: {
        ...interval,
        tenantId: tenantAId,
        employeeId: reportEmployee.id,
        organizationUnitId: unitA.id,
        positionId: positionA.id,
        managerEmployeeId: managerEmployee.id,
      },
    });
    await hr.employmentRecord.create({
      data: {
        ...interval,
        tenantId: tenantBId,
        employeeId: foreignEmployee.id,
        organizationUnitId: unitB.id,
        positionId: positionB.id,
      },
    });

    const annualType = await hr.leaveType.create({
      data: { tenantId: tenantAId, code: `ANNUAL${runTag.toUpperCase()}`, name: LEAVE_TYPE_NAME },
    });
    const foreignType = await hr.leaveType.create({
      data: { tenantId: tenantBId, code: `ANNUALB${runTag.toUpperCase()}`, name: LEAVE_TYPE_NAME },
    });

    const annualRequest = await hr.leaveRequest.create({
      data: {
        tenantId: tenantAId,
        employeeId: annualEmployee.id,
        leaveTypeId: annualType.id,
        startDate: new Date('2026-03-01'),
        endDate: new Date('2026-03-05'),
        reason: REASON_A,
        status: 'PENDING',
      },
    });
    const reportRequest = await hr.leaveRequest.create({
      data: {
        tenantId: tenantAId,
        employeeId: reportEmployee.id,
        leaveTypeId: annualType.id,
        startDate: new Date('2026-04-01'),
        endDate: new Date('2026-04-02'),
        reason: REASON_B,
        status: 'APPROVED',
        approvedAt: new Date(),
      },
    });
    const foreignRequest = await hr.leaveRequest.create({
      data: {
        tenantId: tenantBId,
        employeeId: foreignEmployee.id,
        leaveTypeId: foreignType.id,
        startDate: new Date('2026-05-01'),
        endDate: new Date('2026-05-01'),
        reason: REASON_B,
        status: 'PENDING',
      },
    });

    ids.annualRequest = annualRequest.id;
    ids.reportRequest = reportRequest.id;
    ids.foreignRequest = foreignRequest.id;
    hrRows.push({
      employeeIds: [managerEmployee.id, annualEmployee.id, reportEmployee.id, foreignEmployee.id],
      unitIds: [unitA.id, unitB.id],
      positionIds: [positionA.id, positionB.id],
      typeIds: [annualType.id, foreignType.id],
      requestIds: [annualRequest.id, reportRequest.id, foreignRequest.id],
    });

    // An unrelated business record in the SAME tenant, so "does not outrank" is testable.
    const ticket = await core.ticket.create({
      data: {
        tenantId: tenantAId,
        trackingNumber: trackingNumber(),
        requesterId: registerActorId,
        type: 'SUPPORT',
        subject: UNRELATED_TICKET_SUBJECT,
        body: 'خرید تجهیزات برای واحد اداری',
      },
    });
    ids.ticket = ticket.id;

    // Platform sources (the ticket) go through the platform indexer; the HR rows go
    // through the HR source's OWN projection entry point.
    await indexer.rebuildAll();
    for (const [tenantId, requestId] of [
      [tenantAId, annualRequest.id],
      [tenantAId, reportRequest.id],
      [tenantBId, foreignRequest.id],
    ] as const) {
      await leaveSearchSource.refresh(tenantId, requestId);
    }

    // The entitlement rows this suite will toggle, captured so `afterAll` can put the
    // database back exactly as it was.
    const registration = await core.moduleRegistration.findUnique({ where: { moduleId: 'hr' } });
    if (!registration) throw new Error('hr module registration is not provisioned');
    hrModuleRegistration = { id: registration.id, enabled: registration.enabled };

    const leaveFeature = await core.moduleFeature.findUnique({
      where: { moduleId_featureId: { moduleId: 'hr', featureId: 'leave' } },
    });
    if (!leaveFeature) throw new Error('hr/leave feature is not provisioned');
    leaveFeatureRowId = leaveFeature.id;
  });

  /** Grants or withdraws `hr/leave` for ONE tenant. The gate's per-tenant unit. */
  const setLeaveFeatureFor = async (tenantId: string, held: boolean) => {
    if (held) {
      const existing = await core.moduleFeatureGrant.findFirst({
        where: { featureRowId: leaveFeatureRowId, tenantId },
      });
      if (!existing) {
        await core.moduleFeatureGrant.create({ data: { featureRowId: leaveFeatureRowId, tenantId } });
      }
      return;
    }

    await core.moduleFeatureGrant.deleteMany({ where: { featureRowId: leaveFeatureRowId, tenantId } });
  };

  /** Platform-wide: whether the `hr` module is enabled at all. Restored in `afterAll`. */
  const setHrModuleEnabled = async (enabled: boolean) => {
    await core.moduleRegistration.update({
      where: { moduleId: 'hr' },
      data: { enabled },
    });
  };

  afterAll(async () => {
    // 1. The runs that could not complete leave the provider in a known state for the
    //    next suite in the same process (there is none in an `--runInBand` run, but a
    //    failure must not leave a 1535-wide provider alive either).
    embeddingMode = 'NORMAL';
    await new Promise<void>((resolve) => {
      embeddingServer.close(() => resolve());
    });

    // 2. Entitlement toggles back to their captured state.
    if (hrModuleRegistration.id) {
      await core.moduleRegistration.update({
        where: { id: hrModuleRegistration.id },
        data: { enabled: hrModuleRegistration.enabled },
      });
      await core.moduleFeatureGrant.deleteMany({
        where: { featureRowId: leaveFeatureRowId, tenantId: { in: [tenantAId, tenantBId] } },
      });
      for (const tenantId of [tenantAId, tenantBId]) {
        await core.moduleFeatureGrant.create({
          data: { featureRowId: leaveFeatureRowId, tenantId },
        });
      }
    }

    // 3. Projection rows first: they hold NO foreign key, so deleting the business rows
    //    would otherwise leave orphans in a shared table.
    await core.searchDocument.deleteMany({ where: { tenantId: { in: [tenantAId, tenantBId] } } });
    await core.searchDocument.deleteMany({ where: { sourceId: { in: createdUserIds } } });

    // 4. Business rows.
    await core.ticketComment.deleteMany({ where: { ticketId: ids.ticket } });
    await core.ticket.deleteMany({ where: { id: ids.ticket } });

    for (const group of hrRows) {
      await hr.leaveRequest.deleteMany({ where: { id: { in: group.requestIds } } });
      await hr.leaveType.deleteMany({ where: { id: { in: group.typeIds } } });
      await hr.employmentRecord.deleteMany({ where: { employeeId: { in: group.employeeIds } } });
      await hr.employee.deleteMany({ where: { id: { in: group.employeeIds } } });
      await hr.position.deleteMany({ where: { id: { in: group.positionIds } } });
      await hr.organizationUnit.deleteMany({ where: { id: { in: group.unitIds } } });
    }

    // 5. Identity, grants and tenants.
    await core.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } });
    await core.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
    await core.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await core.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });

    await core.rolePermission.deleteMany({ where: { id: { in: createdRolePermissionIds } } });
    for (const removed of removedRolePermissions) {
      await core.rolePermission.create({ data: removed });
    }

    await app.close();
  });

  // -------------------------------------------------------------------------------
  // 1. The real projection write (upsert, repeat, update, non-indexed field).
  // -------------------------------------------------------------------------------
  describe('hr.leave-request projection against PostgreSQL', () => {
    it('persists exactly one EXTERNAL document per request, carrying the allowlist only', async () => {
      const rows = await core.searchDocument.findMany({
        where: { sourceKey: HR_LEAVE_SEARCH_SOURCE_KEY, tenantId: tenantAId },
      });
      expect(rows).toHaveLength(2);

      const annual = rows.find((row) => row.sourceId === ids.annualRequest);
      expect(annual).toBeDefined();
      expect(annual?.sourceType).toBe(EXTERNAL_SEARCH_SOURCE_TYPE);
      expect(annual?.tenantId).toBe(tenantAId);

      // The allowlist, normalized by the PLATFORM's pipeline: leave type name + code,
      // employee code, status. «مرخص» rather than the whole word, so the assertion does
      // not depend on which Persian yeh the fixture text happens to carry.
      expect(annual?.searchText).toContain('مرخص');
      // The normalizer turns the hyphen into a TOKEN BOUNDARY, so the indexed form of
      // `E-1042` is `e 1042` — recorded here because it is a real property of the
      // pipeline that a naive `??` assertion would misread as data loss.
      expect(annual?.searchText).toContain('e 1042');
      expect(annual?.searchText).not.toContain('e-1042');
      expect(annual?.searchText).toContain('pending');

      // THE REASON IS NOT INDEXED — not in the projection text, in either tenant.
      const withReason = await core.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) AS count FROM "SearchDocument"
        WHERE "searchText" LIKE ${'%' + REASON_SENTINEL + '%'}`;
      expect(Number(withReason[0].count)).toBe(0);
    });

    it('stores a real 1536-dimension vector, non-null, unit-norm, tied to this document', async () => {
      const annual = await projectionRow(ids.annualRequest);
      expect(annual).not.toBeNull();

      const [stored] = await core.$queryRaw<
        Array<{ dims: number; norm: number; model: string | null; rows: bigint }>
      >`
        SELECT vector_dims("embedding") AS dims,
               (SELECT sqrt(SUM(POWER(value, 2))) FROM UNNEST("embedding"::real[]) AS value) AS norm,
               "embeddingModel" AS model,
               (SELECT COUNT(*) FROM "SearchDocument" d2
                 WHERE d2."sourceKey" = ${HR_LEAVE_SEARCH_SOURCE_KEY}
                   AND d2."sourceId" = ${ids.annualRequest}) AS rows
        FROM "SearchDocument"
        WHERE "id" = ${annual?.id ?? ''}`;

       
      console.log(
        `[evidence] stored vector: sourceKey=${HR_LEAVE_SEARCH_SOURCE_KEY} sourceId=${ids.annualRequest} ` +
          `dims=${stored.dims} norm=${stored.norm} embeddingModel=${stored.model}`,
      );

      expect(stored.dims).toBe(EMBEDDING_DIMENSIONS);
      expect(Number(stored.rows)).toBe(1);
      // A unit vector, i.e. a real point in the vector space rather than zeros.
      expect(Math.abs(stored.norm - 1)).toBeLessThan(0.001);
      expect(stored.model).toBeTruthy();

      // No row anywhere carries a vector of another width.
      const widths = await core.$queryRaw<Array<{ dims: number }>>`
        SELECT DISTINCT vector_dims("embedding") AS dims FROM "SearchDocument"
        WHERE "embedding" IS NOT NULL`;
      expect(widths.map((row) => row.dims)).toEqual([EMBEDDING_DIMENSIONS]);
    });

    it('is idempotent: refreshing twice more does not add, duplicate or re-key a row', async () => {
      const before = await projectionRow(ids.annualRequest);

      await leaveSearchSource.refresh(tenantAId, ids.annualRequest);
      await leaveSearchSource.refresh(tenantAId, ids.annualRequest);

      const after = await projectionRow(ids.annualRequest);
      expect(after?.id).toBe(before?.id);
      expect(after?.sourceKey).toBe(HR_LEAVE_SEARCH_SOURCE_KEY);

      const counts = await core.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) AS count FROM "SearchDocument"
        WHERE "sourceKey" = ${HR_LEAVE_SEARCH_SOURCE_KEY} AND "sourceId" = ${ids.annualRequest}`;
      expect(Number(counts[0].count)).toBe(1);
    });

    it('re-projects an indexed change: new status searchable, identity unchanged, vector updated', async () => {
      const before = await projectionRow(ids.annualRequest);
      const [vectorBefore] = await core.$queryRaw<Array<{ embedding: string }>>`
        SELECT "embedding"::text AS embedding FROM "SearchDocument" WHERE "id" = ${before?.id ?? ''}`;

      // The lifecycle step a DECISION performs: `LeaveService.decide` writes the status
      // and then calls exactly this projection method.
      await hr.leaveRequest.update({
        where: { id: ids.annualRequest },
        data: { status: 'APPROVED', approvedAt: new Date() },
      });
      await leaveSearchSource.refresh(tenantAId, ids.annualRequest);

      const after = await projectionRow(ids.annualRequest);
      const [vectorAfter] = await core.$queryRaw<Array<{ embedding: string }>>`
        SELECT "embedding"::text AS embedding FROM "SearchDocument" WHERE "id" = ${before?.id ?? ''}`;

      expect(after?.id).toBe(before?.id);
      expect(after?.searchText).toContain('approved');
      expect(after?.searchText).not.toContain('pending');
      // The vector moved WITH the text: a stale vector beside fresh text is the failure
      // this assertion exists for.
      expect(vectorAfter.embedding).not.toBe(vectorBefore.embedding);

      // Put the fixture back, so the retrieval assertions below see PENDING again.
      await hr.leaveRequest.update({
        where: { id: ids.annualRequest },
        data: { status: 'PENDING', approvedAt: null },
      });
      await leaveSearchSource.refresh(tenantAId, ids.annualRequest);
      const restored = await projectionRow(ids.annualRequest);
      expect(restored?.searchText).toContain('pending');
    });
  });
  // -------------------------------------------------------------------------------
  // 2. Environment and schema — asserted from PostgreSQL's OWN catalogues.
  // -------------------------------------------------------------------------------
  describe('environment and schema (PostgreSQL catalogues, not application config)', () => {
    it('has the pgvector extension installed and a usable `<=>` cosine operator', async () => {
      const extensions = await core.$queryRaw<Array<{ extname: string; extversion: string }>>`
        SELECT extname, extversion FROM pg_extension WHERE extname = 'vector'`;
      expect(extensions).toHaveLength(1);
       
      console.log(`[evidence] pgvector extension version: ${extensions[0].extversion}`);

      const operators = await core.$queryRaw<Array<{ oprname: string }>>`
        SELECT oprname FROM pg_operator
        WHERE oprname = '<=>' AND oprnamespace = 'public'::regnamespace`;
      expect(operators.length).toBeGreaterThan(0);
    });

    it('declares `embedding` as vector(1536) and `searchVector` as a GENERATED tsvector', async () => {
      const columns = await core.$queryRaw<
        Array<{ attname: string; type: string; generated: boolean }>
      >`
        SELECT a.attname AS attname,
               format_type(a.atttypid, a.atttypmod) AS type,
               a.attgenerated <> '' AS generated
        FROM pg_attribute a
        WHERE a.attrelid = '"SearchDocument"'::regclass
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attnum`;

      const byName = new Map(columns.map((column) => [column.attname, column]));

      expect(byName.get('embedding')?.type).toBe(`vector(${EMBEDDING_DIMENSIONS})`);
      expect(byName.get('searchVector')?.type).toBe('tsvector');
      // GENERATED ALWAYS: no write path may supply it, which is why the writer never
      // names the column.
      expect(byName.get('searchVector')?.generated).toBe(true);
      expect(byName.get('embedding')?.generated).toBe(false);
    });

    it('carries the GIN and HNSW indexes, the cosine operator class and both CHECKs', async () => {
      const indexes = await core.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
        SELECT indexname AS indexname, indexdef AS indexdef
        FROM pg_indexes WHERE tablename = 'SearchDocument' ORDER BY indexname`;
      const definitions = new Map(indexes.map((index) => [index.indexname, index.indexdef]));
       
      console.log(`[evidence] SearchDocument indexes:\n${indexes.map((i) => `  ${i.indexdef}`).join('\n')}`);

      expect(definitions.get('SearchDocument_searchVector_idx')).toContain('USING gin');
      expect(definitions.get('SearchDocument_embedding_idx')).toContain('USING hnsw');
      // `vector_cosine_ops` is load-bearing: an index built for another operator class
      // cannot serve `<=>`, and the query would silently fall back to a seq scan.
      expect(definitions.get('SearchDocument_embedding_idx')).toContain('vector_cosine_ops');

      const constraints = await core.$queryRaw<Array<{ conname: string }>>`
        SELECT conname AS conname FROM pg_constraint
        WHERE conrelid = '"SearchDocument"'::regclass AND contype = 'c' ORDER BY conname`;
      expect(constraints.map((row) => row.conname)).toEqual(
        expect.arrayContaining(['SearchDocument_embedding_complete', 'SearchDocument_searchText_nonblank']),
      );
    });
  });

  // -------------------------------------------------------------------------------
  // 3. Real lexical retrieval — GIN/tsvector, PostgreSQL -> SearchService -> HTTP.
  // -------------------------------------------------------------------------------
  describe('lexical retrieval through the real database path', () => {
    it('finds the eligible request by EXACT employee code and ranks it first', async () => {
      const body = await bodyOf(ANNUAL_EMPLOYEE_CODE, registerActorId);

      expect(body.mode).toBe(SEARCH_MODE.HYBRID);
      expect(body.degraded).toBe(false);

      const hit = leaveHit(body);
      expect(hit?.sourceId).toBe(ids.annualRequest);
      expect(hit?.matchedBy.lexical).toBe(true);

      // Title and snippet come from the AUTHORITATIVE `hr_db` row, after authorization.
      expect(hit?.title).toContain(ANNUAL_EMPLOYEE_CODE);
      expect(hit?.title).toContain('مرخص');
      expect(hit?.navigation.href).toBe('/home/hr/leave');

      // Descending score, and the HR hit is the top result for its own code.
      const scores = body.results.map((result) => result.score);
      expect([...scores].sort((a, b) => b - a)).toEqual(scores);
      expect(body.results[0].sourceId).toBe(ids.annualRequest);

       
      console.log(
        `[evidence] exact code "${ANNUAL_EMPLOYEE_CODE}": score=${hit?.score} ` +
          `title="${hit?.title}" snippet="${hit?.snippet}"`,
      );
    });

    it('finds it by the leave type name, and by the ARABIC-yeh spelling of the same word', async () => {
      const persian = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(persian.results.map((result) => result.sourceId)).toContain(ids.annualRequest);

      // The query is written with ARABIC YEH (U+064A); the stored text carries FARSI
      // YEH. Only the platform's normalization pipeline can bridge the two.
      const arabic = await bodyOf(LEAVE_TYPE_NAME_ARABIC_YEH, registerActorId);
      expect(arabic.results.map((result) => result.sourceId)).toContain(ids.annualRequest);
      expect(arabic.normalizedQuery).not.toBe(LEAVE_TYPE_NAME_ARABIC_YEH);
    });

    it('matches the projected status, and returns nothing for a non-matching query', async () => {
      const byStatus = await bodyOf('pending', registerActorId);
      expect(byStatus.results.map((result) => result.sourceId)).toContain(ids.annualRequest);

      const nothing = await bodyOf(NON_MATCHING_QUERY, registerActorId);
      // The LEXICAL arm finds nothing: no document in this tenant contains those tokens.
      const lexicalArm = await repository.lexicalCandidates(
        normalizeForQuery(NON_MATCHING_QUERY),
        tenantAId,
      );
      expect(lexicalArm).toEqual([]);
      expect(nothing.results.filter((result) => result.matchedBy.lexical)).toEqual([]);

      // OBSERVED CONTRACT, and worth stating plainly: the VECTOR arm is a top-K
      // nearest-neighbour arm with NO similarity floor, so in HYBRID mode a nonsense
      // query still returns its nearest neighbours — at a zero score, never promoted,
      // and still subject to authorization. That is the current behaviour of
      // `SearchRepository.semanticCandidates`, reported rather than "fixed" here.
      const annual = nothing.results.find((result) => result.sourceId === ids.annualRequest);
      if (annual) {
        expect(annual.matchedBy.lexical).toBe(false);
        expect(annual.score).toBeLessThan(0.05);
      }
    });
  });



  // -------------------------------------------------------------------------------
  // 4. REAL pgvector semantic retrieval — the criterion a mock cannot demonstrate.
  // -------------------------------------------------------------------------------
  describe('semantic retrieval against real pgvector', () => {
    it('proves the LEXICAL arm cannot answer this query, so the vector arm is what does', async () => {
      const lexical = await repository.lexicalCandidates(
        normalizeForQuery(SEMANTIC_ONLY_QUERY),
        tenantAId,
      );
      expect(lexical.map((candidate) => candidate.sourceId)).not.toContain(ids.annualRequest);
      // The paraphrase shares no token with the indexed text.
      expect(normalizeForQuery(SEMANTIC_ONLY_QUERY)).not.toContain('مرخص');
    });

    it('executes `<=>` in PostgreSQL and ranks the annual request above the unrelated ticket', async () => {
      const vector = deterministicVector(SEMANTIC_ONLY_QUERY);
      const semantic = await repository.semanticCandidates(vector, tenantAId);

      const annual = semantic.find((candidate) => candidate.sourceId === ids.annualRequest);
      const ticket = semantic.find((candidate) => candidate.sourceId === ids.ticket);

      expect(annual).toBeDefined();

      // The score the platform reports IS pgvector's own cosine distance, not a
      // similarity computed in TypeScript: PostgreSQL is asked for the distance here.
      const literal = `[${vector.join(',')}]`;
      const [raw] = await core.$queryRaw<Array<{ distance: number }>>`
        SELECT ("embedding" <=> ${literal}::vector) AS distance
        FROM "SearchDocument"
        WHERE "sourceKey" = ${HR_LEAVE_SEARCH_SOURCE_KEY} AND "sourceId" = ${ids.annualRequest}`;
      expect(annual?.score).toBeCloseTo(Math.max(0, 1 - Number(raw.distance)), 6);

      // An unrelated document must not outrank it.
      if (ticket) {
        expect(annual?.score ?? 0).toBeGreaterThan(ticket.score);
      }

       
      console.log(
        `[evidence] pgvector: distance=${Number(raw.distance)} annualScore=${annual?.score} ` +
          `ticketPresent=${Boolean(ticket)} ticketScore=${ticket?.score ?? 'n/a'}`,
      );
    });

    it('reaches that path over HTTP, and the semantic hit survives HR authorization', async () => {
      const callsBefore = embeddingCalls;
      const body = await bodyOf(SEMANTIC_ONLY_QUERY, registerActorId);

      // The QUERY embedding really crossed the provider boundary (a real HTTP call into
      // the deterministic double), and the pipeline reports a working semantic arm.
      expect(embeddingCalls).toBeGreaterThan(callsBefore);
      expect(providerWasAskedFor(normalizeForQuery(SEMANTIC_ONLY_QUERY))).toBe(true);
      expect(body.mode).toBe(SEARCH_MODE.HYBRID);
      expect(body.degraded).toBe(false);

      const hit = leaveHit(body);
      expect(hit?.sourceId).toBe(ids.annualRequest);
      expect(hit?.matchedBy.semantic).toBe(true);
      // FOUND BY THE VECTOR ARM ONLY — the property that makes this semantic retrieval.
      expect(hit?.matchedBy.lexical).toBe(false);
      expect(hit?.title).toContain('مرخص');

      const ticketHit = body.results.find((result) => result.sourceId === ids.ticket);
      if (ticketHit) expect(hit?.score ?? 0).toBeGreaterThan(ticketHit.score);

       
      console.log(
        `[evidence] semantic-only query "${SEMANTIC_ONLY_QUERY}": mode=${body.mode} degraded=${body.degraded} ` +
          `hrScore=${hit?.score} matchedBy=${JSON.stringify(hit?.matchedBy)} ` +
          `results=${body.results.length}`,
      );
    });
  });
// -------------------------------------------------------------------------------
  // 5. Hybrid merge, dedupe, weighting and exact-match priority.
  // -------------------------------------------------------------------------------
  describe('hybrid ranking over both real arms', () => {
    it('deduplicates a document found by BOTH arms into one result, flagged on both', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);

      const hits = body.results.filter((result) => result.sourceId === ids.annualRequest);
      expect(hits).toHaveLength(1);
      expect(hits[0].matchedBy.lexical).toBe(true);
      expect(hits[0].matchedBy.semantic).toBe(true);
    });

    it('applies the EXISTING hybrid formula with the PRIMARY source weight (unchanged)', async () => {
      const normalized = normalizeForQuery(LEAVE_TYPE_NAME);
      const lexical = await repository.lexicalCandidates(normalized, tenantAId);
      const semantic = await repository.semanticCandidates(deterministicVector(normalized), tenantAId);

      const lexicalScore =
        lexical.find((candidate) => candidate.sourceId === ids.annualRequest)?.score ?? null;
      const semanticScore =
        semantic.find((candidate) => candidate.sourceId === ids.annualRequest)?.score ?? null;
      expect(lexicalScore).not.toBeNull();
      expect(semanticScore).not.toBeNull();

      // `hybridScore` + `weightCandidate` for an EXTERNAL row: the registered weight
      // CLASS (PRIMARY = 1) multiplies the two weighted arm scores. No new formula.
      const expected =
        (lexicalScore ?? 0) * LEXICAL_WEIGHT + (semanticScore ?? 0) * SEMANTIC_WEIGHT;

      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      const hit = body.results.find((result) => result.sourceId === ids.annualRequest);
      expect(hit).toBeDefined();
      expect(hit?.score).toBeCloseTo(expected, 3);

       
      console.log(
        `[evidence] hybrid: lexical=${lexicalScore} semantic=${semanticScore} ` +
          `expected=${expected} reported=${hit?.score}`,
      );
    });

    it('keeps an exact identifier ahead of a merely-related document', async () => {
      const body = await bodyOf(ANNUAL_EMPLOYEE_CODE, registerActorId);
      const annualIndex = body.results.findIndex((result) => result.sourceId === ids.annualRequest);
      expect(annualIndex).toBe(0);
    });

    it('counts facets and pages AFTER authorization, never from the candidate set', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(body.sourceCounts[EXTERNAL_SEARCH_SOURCE_TYPE]).toBe(
        body.results.filter((result) => result.sourceType === EXTERNAL_SEARCH_SOURCE_TYPE).length,
      );

      const firstPage = await bodyOf(LEAVE_TYPE_NAME, registerActorId, { limit: 1 });
      expect(firstPage.results).toHaveLength(1);
      expect(firstPage.count).toBe(1);
      expect(firstPage.hasMore).toBe(true);
    });
  });

  // -------------------------------------------------------------------------------
  // 6. Tenant isolation against PERSISTED records.
  // -------------------------------------------------------------------------------
  describe('tenant isolation against real rows', () => {
    it('shows tenant A its own request, and never tenant B the same id', async () => {
      const own = await bodyOf(ANNUAL_EMPLOYEE_CODE, registerActorId);
      expect(own.results.map((result) => result.sourceId)).toContain(ids.annualRequest);

      const foreign = await bodyOf(ANNUAL_EMPLOYEE_CODE, foreignActorId);
      const foreignIds = foreign.results.map((result) => result.sourceId);
      expect(foreignIds).not.toContain(ids.annualRequest);
      // Tenant B sees ITS OWN request for the SAME employee code.
      expect(foreignIds).toContain(ids.foreignRequest);
    });

    it('refuses an attempt to steer the tenant through the query string', async () => {
      const response = await search(ANNUAL_EMPLOYEE_CODE, foreignActorId, {
        tenantId: tenantAId,
      } as Record<string, string>);
      // `whitelist` + `forbidNonWhitelisted`: an undeclared parameter is REJECTED, so
      // the absence of a tenant parameter is a boundary rather than an omission.
      expect(response.status).toBe(422);
    });

    it('does not treat indexed tenant metadata as authorization', async () => {
      // The row exists in the index for tenant A. Tenant B's actor cannot see it even
      // though the SAME `sourceId` is a legitimate HR id, because authorization re-reads
      // `hr_db` under the actor's own tenant.
      const row = await projectionRow(ids.annualRequest);
      expect(row?.tenantId).toBe(tenantAId);

      const foreign = await bodyOf('pending', foreignActorId);
      expect(foreign.results.map((result) => result.sourceId)).not.toContain(ids.annualRequest);
    });
  });
// -------------------------------------------------------------------------------
  // 7. HR visibility and stale projections.
  // -------------------------------------------------------------------------------
  describe('HR visibility rules evaluated against authoritative hr_db rows', () => {
    const externalIdsOf = (body: SearchBody) =>
      body.results
        .filter((result) => result.sourceType === EXTERNAL_SEARCH_SOURCE_TYPE)
        .map((result) => result.sourceId);

    it('REGISTER scope (hr.leave.read) reaches the whole tenant register', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      const seen = externalIdsOf(body);
      expect(seen).toContain(ids.annualRequest);
      expect(seen).toContain(ids.reportRequest);
    });

    it('SELF scope reaches the linked employee only — never a colleague', async () => {
      const granted = await permissions.getUserPermissions(selfActorId);
      expect(granted).toContain('hr.leave.read.self');
      expect(granted).not.toContain('hr.leave.read');

      const body = await bodyOf(LEAVE_TYPE_NAME, selfActorId);
      const seen = externalIdsOf(body);
      expect(seen).toContain(ids.annualRequest);
      expect(seen).not.toContain(ids.reportRequest);
    });

    it('TEAM scope reaches a CURRENT direct report only', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, teamActorId);
      const seen = externalIdsOf(body);
      expect(seen).toContain(ids.reportRequest);
      // A colleague who does NOT report to this manager stays invisible.
      expect(seen).not.toContain(ids.annualRequest);
    });

    it('an unlinked actor holding SELF scope resolves to nobody (fail closed)', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, unlinkedActorId);
      expect(externalIdsOf(body)).toEqual([]);
    });

    it('an actor with no leave read permission discovers nothing', async () => {
      const granted = await permissions.getUserPermissions(noPermissionActorId);
      expect(granted.filter((permission) => permission.startsWith('hr.leave'))).toEqual([]);

      const body = await bodyOf(LEAVE_TYPE_NAME, noPermissionActorId);
      expect(externalIdsOf(body)).toEqual([]);
    });

    it('drops a STALE projection: the index row survives, the result does not', async () => {
      const source = await hr.leaveRequest.findUnique({ where: { id: ids.annualRequest } });
      if (!source) throw new Error('fixture missing');

      const stale = await hr.leaveRequest.create({
        data: {
          tenantId: tenantAId,
          employeeId: source.employeeId,
          leaveTypeId: source.leaveTypeId,
          startDate: new Date('2026-06-01'),
          endDate: new Date('2026-06-01'),
          reason: REASON_B,
          status: 'PENDING',
        },
      });

      await leaveSearchSource.refresh(tenantAId, stale.id);
      const whilePresent = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(externalIdsOf(whilePresent)).toContain(stale.id);

      // The authoritative row disappears. (This suite does NOT invent an HR deletion
      // route — it proves what the platform does with an index row whose source row is
      // gone, which is the documented lifecycle consequence.)
      await hr.leaveRequest.delete({ where: { id: stale.id } });

      // The projection is STILL THERE: the drop must come from authorization, not from a
      // silent index cleanup.
      expect(await projectionRow(stale.id)).not.toBeNull();

      const after = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(externalIdsOf(after)).not.toContain(stale.id);
      expect(after.results.some((result) => result.sourceId === stale.id)).toBe(false);
      expect(after.count).toBe(after.results.length);
    });
  });
// -------------------------------------------------------------------------------
  // 8. The SEARCH-ENTITLEMENT gate, against real search documents.
  // -------------------------------------------------------------------------------
  describe('platform entitlement gate over real documents', () => {
    const leaveResults = (body: SearchBody) =>
      body.results.filter((result) => result.sourceKey === HR_LEAVE_SEARCH_SOURCE_KEY);

    it('baseline: HR enabled + Leave held + a read permission ⇒ the source answers', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(leaveResults(body)).toHaveLength(2);
    });

    it('HR enabled + LEAVE WITHDRAWN from tenant A ⇒ nothing leaks, and tenant B is unaffected', async () => {
      await setLeaveFeatureFor(tenantAId, false);

      try {
        const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
        // No result, no title, no snippet, no facet entry — the candidate is excluded
        // at the MERGE, before authorization and before paging.
        expect(leaveResults(body)).toEqual([]);
        expect(body.results.some((result) => result.title.includes(ANNUAL_EMPLOYEE_CODE))).toBe(false);
        expect(body.sourceCounts[EXTERNAL_SEARCH_SOURCE_TYPE] ?? 0).toBe(0);
        expect(body.count).toBe(body.results.length);

        // The documents themselves are untouched: this is a DECISION, not a deletion.
        expect(await projectionRow(ids.annualRequest)).not.toBeNull();

        // ONE TENANT'S ENTITLEMENT CANNOT AFFECT ANOTHER'S.
        const foreign = await bodyOf(LEAVE_TYPE_NAME, foreignActorId);
        expect(leaveResults(foreign)).toHaveLength(1);
      } finally {
        await setLeaveFeatureFor(tenantAId, true);
      }
    });

    it('leave-related INTENT suggestions obey the same gate', async () => {
      const entitled = await bodyOf(LEAVE_TYPE_NAME, selfActorId);
      const entitledLeaveRoutes = entitled.intents
        .filter((intent) => intent.route.startsWith('/home/hr/leave'))
        .map((intent) => intent.route);
      // Not vacuous: the entitled state must actually produce a suggestion, or the
      // comparison below would prove nothing.
      expect(entitledLeaveRoutes.length).toBeGreaterThan(0);

      await setLeaveFeatureFor(tenantAId, false);
      try {
        const withdrawn = await bodyOf(LEAVE_TYPE_NAME, selfActorId);
        expect(
          withdrawn.intents.filter((intent) => intent.route.startsWith('/home/hr/leave')),
        ).toEqual([]);
      } finally {
        await setLeaveFeatureFor(tenantAId, true);
      }
    });

    it('HR MODULE disabled ⇒ no tenant gets a leave result, while other sources keep working', async () => {
      await setHrModuleEnabled(false);
      try {
        const own = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
        const foreign = await bodyOf(LEAVE_TYPE_NAME, foreignActorId);
        expect(leaveResults(own)).toEqual([]);
        expect(leaveResults(foreign)).toEqual([]);

        // A healthy platform source is NOT suppressed by another source's refusal.
        const other = await bodyOf(UNRELATED_TICKET_SUBJECT, registerActorId);
        expect(other.results.map((result) => result.sourceId)).toContain(ids.ticket);
      } finally {
        await setHrModuleEnabled(true);
      }
    });

    it('HR enabled + Leave held + NO read permission ⇒ no unauthorized result', async () => {
      const body = await bodyOf(LEAVE_TYPE_NAME, noPermissionActorId);
      expect(leaveResults(body)).toEqual([]);
      expect(body.results.some((result) => result.sourceKey === HR_LEAVE_SEARCH_SOURCE_KEY)).toBe(
        false,
      );
    });
  });
// -------------------------------------------------------------------------------
  // 9. An entitlement decision that CANNOT be made fails closed.
  // -------------------------------------------------------------------------------
  describe('an unavailable entitlement decision fails CLOSED', () => {
    it('excludes a source whose declared requirement could not be decided', async () => {
      const moduleRef = await Test.createTestingModule({
        // The platform module alone: this test is about the REGISTRY's gate, not the
        // query pipeline, so nothing else is composed.
        imports: [PlatformSearchSourceModule],
      })
        .overrideProvider(ENTITLEMENT_PORT)
        .useValue({
          decide: async () => {
            throw new Error('entitlement registry unavailable');
          },
        })
        .compile();

      const isolated = moduleRef.createNestApplication();
      await isolated.init();

      try {
        const registry = isolated.get(SearchSourceService);

        // The descriptor declares the REAL HR requirement. What is replaced is the
        // DECISION, which is exactly the dependency this criterion is about.
        registry.register({
          descriptor: {
            key: HR_LEAVE_SEARCH_SOURCE_KEY,
            ownerModuleId: 'hr',
            weightClass: 'PRIMARY',
            routeTemplate: '/home/hr/leave',
            requiredModuleId: 'hr',
            requiredFeatureId: 'leave',
          },
          authorize: async () => ({ entries: [] }),
        });

        const available = await registry.availableSourceKeys();
        expect(available.has(HR_LEAVE_SEARCH_SOURCE_KEY)).toBe(false);
      } finally {
        await isolated.close();
      }
    });
  });

  // -------------------------------------------------------------------------------
  // 10. Reindex, idempotency and the absence of a public reindex route.
  // -------------------------------------------------------------------------------
  describe('reindex and idempotency', () => {
    it('exposes no public reindex route (the documented operational limitation)', async () => {
      const response = await request(app.getHttpServer())
        .post('/search/reindex')
        .set('x-user-id', registerActorId);
      expect(response.status).toBe(404);
    });

    it('rebuilds every platform source twice without duplicating rows or touching external ones', async () => {
      const snapshot = async () =>
        core.$queryRaw<Array<{ source: string; count: bigint }>>`
          SELECT "sourceType"::text AS source, COUNT(*) AS count
          FROM "SearchDocument" GROUP BY 1 ORDER BY 1`;

      const before = await snapshot();
      const hrBefore = await projectionRow(ids.annualRequest);

      const first = await indexer.rebuildAll();
      const second = await indexer.rebuildAll();
      // Eight platform sources, one pass each — `EXTERNAL` is never rebuilt from Core
      // tables, which is what keeps a reindex inside the platform's own data.
      expect(first).toHaveLength(8);
      expect(second).toHaveLength(8);

      const after = await snapshot();
      expect(after).toEqual(before);

      const hrAfter = await projectionRow(ids.annualRequest);
      expect(hrAfter?.id).toBe(hrBefore?.id);
      expect(hrAfter?.tenantId).toBe(tenantAId);
      expect(hrAfter?.sourceKey).toBe(HR_LEAVE_SEARCH_SOURCE_KEY);
      // Untouched by a platform rebuild: same row, same write timestamp.
      expect(hrAfter?.updatedAt).toEqual(hrBefore?.updatedAt);

      const duplicates = await core.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*) AS count FROM (
          SELECT "sourceType", "sourceKey", "sourceId" FROM "SearchDocument"
          GROUP BY 1, 2, 3 HAVING COUNT(*) > 1
        ) AS duplicated`;
      expect(Number(duplicates[0].count)).toBe(0);

      // Still retrievable afterwards.
      const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
      expect(body.results.map((result) => result.sourceId)).toContain(ids.annualRequest);
    });
  });
// -------------------------------------------------------------------------------
  // 11. Failure modes and degraded operation.
  // -------------------------------------------------------------------------------
  describe('degraded and failure modes', () => {
    it('an unavailable provider degrades to LEXICAL and never claims semantic evidence', async () => {
      embeddingMode = 'UPSTREAM';
      try {
        const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
        expect(body.mode).toBe(SEARCH_MODE.LEXICAL);
        expect(body.degraded).toBe(true);
        // Lexical fallback still answers.
        expect(body.results.map((result) => result.sourceId)).toContain(ids.annualRequest);
        // Nothing claims the semantic arm ran.
        expect(body.results.every((result) => result.matchedBy.semantic === false)).toBe(true);

        // And the paraphrase finds nothing, which is the honest consequence: semantic
        // retrieval is not reported — or treated — as available.
        const paraphrase = await bodyOf(SEMANTIC_ONLY_QUERY, registerActorId);
        expect(paraphrase.mode).toBe(SEARCH_MODE.LEXICAL);
        expect(paraphrase.results.map((result) => result.sourceId)).not.toContain(ids.annualRequest);
      } finally {
        embeddingMode = 'NORMAL';
      }
    });

    it('refuses a wrong-width vector rather than storing or comparing it', async () => {
      embeddingMode = 'BAD_DIMENSION';
      try {
        const body = await bodyOf(LEAVE_TYPE_NAME, registerActorId);
        expect(body.degraded).toBe(true);
        expect(body.mode).toBe(SEARCH_MODE.LEXICAL);
        expect(body.results.every((result) => result.matchedBy.semantic === false)).toBe(true);
      } finally {
        embeddingMode = 'NORMAL';
      }
    });

    it('an embedding failure at INDEX time writes a NULL vector, never a zero one', async () => {
      const source = await hr.leaveRequest.findUnique({ where: { id: ids.annualRequest } });
      if (!source) throw new Error('fixture missing');

      const unembedded = await hr.leaveRequest.create({
        data: {
          tenantId: tenantAId,
          employeeId: source.employeeId,
          leaveTypeId: source.leaveTypeId,
          startDate: new Date('2026-07-01'),
          endDate: new Date('2026-07-01'),
          reason: REASON_B,
          status: 'PENDING',
        },
      });

      embeddingMode = 'UPSTREAM';
      try {
        await leaveSearchSource.refresh(tenantAId, unembedded.id);
      } finally {
        embeddingMode = 'NORMAL';
      }

      const row = await projectionRow(unembedded.id);
      expect(row).not.toBeNull();
      expect(row?.searchText.length).toBeGreaterThan(0);
      // NULL, not zeros: a zero vector would have a defined distance to everything.
      expect(row?.embeddingModel).toBeNull();
      expect(row?.embeddedAt).toBeNull();

      // Lexically searchable...
      const body = await bodyOf(ANNUAL_EMPLOYEE_CODE, registerActorId);
      expect(body.results.map((result) => result.sourceId)).toContain(unembedded.id);

      // ...and absent from the vector arm (asked directly, against PostgreSQL).
      const semantic = await repository.semanticCandidates(
        deterministicVector(ANNUAL_EMPLOYEE_CODE),
        tenantAId,
      );
      expect(semantic.map((candidate) => candidate.sourceId)).not.toContain(unembedded.id);

      await hr.leaveRequest.delete({ where: { id: unembedded.id } });
      await core.searchDocument.deleteMany({ where: { sourceId: unembedded.id } });
    });

    it('keeps a search failure from corrupting committed HR business rows', async () => {
      // The projection is a cache: with the provider down, the HR row is unchanged and
      // the projection write still succeeds.
      const before = await hr.leaveRequest.findUnique({ where: { id: ids.annualRequest } });
      embeddingMode = 'UPSTREAM';
      try {
        await leaveSearchSource.refresh(tenantAId, ids.annualRequest);
      } finally {
        embeddingMode = 'NORMAL';
      }
      const after = await hr.leaveRequest.findUnique({ where: { id: ids.annualRequest } });

      expect(after).toEqual(before);
      // The previously stored vector survives the failed pass (COALESCE, not overwrite).
      const row = await projectionRow(ids.annualRequest);
      expect(row?.embeddingModel).toBeTruthy();

      // Restore the projection to the current text.
      await leaveSearchSource.refresh(tenantAId, ids.annualRequest);
    });
  });
// -------------------------------------------------------------------------------
  // 12. Database inspection and measurements (reported, not asserted into hard SLAs).
  // -------------------------------------------------------------------------------
  describe('database inspection and measurements', () => {
    it('measures the arms and reports the plans PostgreSQL actually chooses', async () => {
      const [corpus] = await core.$queryRaw<Array<{ total: bigint; withVector: bigint }>>`
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE "embedding" IS NOT NULL) AS "withVector"
        FROM "SearchDocument"`;

      const vector = deterministicVector(SEMANTIC_ONLY_QUERY);
      const literal = `[${vector.join(',')}]`;
      const normalized = normalizeForQuery(LEAVE_TYPE_NAME);

      const timed = async <T>(work: () => Promise<T>): Promise<{ ms: number; value: T }> => {
        const started = Date.now();
        const value = await work();
        return { ms: Date.now() - started, value };
      };

      const lexical = await timed(() => repository.lexicalCandidates(normalized, tenantAId));
      const semantic = await timed(() => repository.semanticCandidates(vector, tenantAId));
      const hybrid = await timed(() => bodyOf(LEAVE_TYPE_NAME, registerActorId));

      const lexicalPlan = await core.$queryRawUnsafe<Array<Record<string, string>>>(
        `EXPLAIN ANALYZE
         SELECT d."sourceId", ts_rank_cd(d."searchVector", q.query) AS rank
           FROM "SearchDocument" d, plainto_tsquery('simple', $1) AS q(query)
          WHERE d."searchVector" @@ q.query AND d."tenantId" = $2
          ORDER BY rank DESC LIMIT 120`,
        normalized,
        tenantAId,
      );

      const vectorPlan = await core.$queryRawUnsafe<Array<Record<string, string>>>(
        `EXPLAIN ANALYZE
         SELECT d."sourceId", (d."embedding" <=> $1::vector) AS distance
           FROM "SearchDocument" d
          WHERE d."embedding" IS NOT NULL AND d."tenantId" = $2
          ORDER BY d."embedding" <=> $1::vector LIMIT 60`,
        literal,
        tenantAId,
      );

      const lexicalLines = lexicalPlan.map((row) => Object.values(row)[0]);
      const vectorLines = vectorPlan.map((row) => Object.values(row)[0]);

       
      console.log(
        `[evidence] corpus: documents=${Number(corpus.total)} withVector=${Number(corpus.withVector)}`,
      );
      console.log(
        `[evidence] latency(ms): lexicalArm=${lexical.ms} vectorArm=${semantic.ms} hybridHttp=${hybrid.ms}`,
      );
      console.log(`[evidence] EXPLAIN lexical arm:\n${lexicalLines.join('\n')}`);
      console.log(`[evidence] EXPLAIN vector arm (<=>):\n${vectorLines.join('\n')}`);
       

      // The plans are real (non-empty) and mention the projection table. Whether
      // PostgreSQL picks the GIN/HNSW index or a sequential scan is REPORTED, not
      // forced: on a corpus this small a sequential scan is a legitimate plan.
      expect(lexicalLines.join('\n')).toContain('SearchDocument');
      expect(vectorLines.join('\n')).toContain('SearchDocument');

      expect(lexical.value.length).toBeGreaterThan(0);
      expect(semantic.value.length).toBeGreaterThan(0);
    });
  });
});
