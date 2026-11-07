import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  ValidationPipe,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Request } from 'express';
import request from 'supertest';
import { PrismaService as CorePrismaService } from '../src/database/prisma.service';
import { RoleName } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { SearchModule } from '../src/search/search.module';
import { SearchIndexerService } from '../src/search/search-indexer.service';
import { SearchRepository } from '../src/search/search.repository';
import {
  EMBEDDING_DIMENSIONS,
  MIN_SEMANTIC_RESULT_SIMILARITY,
} from '../src/search/search.constants';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { RolesGuard } from '../src/auth/rbac/guards/roles.guard';
import { PermissionService } from '../src/auth/rbac/services/permission.service';
import { RbacModule } from '../src/auth/rbac/rbac.module';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { HrModule } from '../src/modules/hr/hr.module';
import { HrPrismaService } from '../src/modules/hr/database/hr-prisma.service';
import {
  HR_LEAVE_SEARCH_SOURCE_KEY,
  LeaveSearchSourceService,
} from '../src/modules/hr/leave/leave-search-source.service';
import {
  HR_MISSION_SEARCH_SOURCE_KEY,
  MissionSearchSourceService,
} from '../src/modules/hr/mission/mission-search-source.service';
import {
  HR_ATTENDANCE_SEARCH_SOURCE_KEY,
  AttendanceSearchSourceService,
} from '../src/modules/hr/attendance/attendance-search-source.service';
import { AttendanceService } from '../src/modules/hr/attendance/attendance.service';
import { SearchSourceService } from '../src/platform/search-source/search-source.service';
import {
  HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
  EmployeeDirectorySearchSourceService,
} from '../src/modules/hr/employees/employee-directory-search-source.service';
import {
  APP_TIME_ZONE,
  formatJalaliDateKey,
  instantToJalaliDate,
  jalaliToGregorian,
} from '../src/calendar/jalali.util';
import { ensureHrReportingTestProvisioning } from './fixtures/hr-provisioning';
import { normalizeForQuery, normalizeSearchText } from '../src/search/persian-normalize';
import {
  ALL_RECORD_EVAL_CASES,
  RECORD_EVAL_ATTENDANCE_SOURCE_KEY,
  RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY,
  RECORD_EVAL_FIXTURE_KEYS,
  RECORD_EVAL_MISSION_SOURCE_KEY,
  RECORD_EVAL_TICKET_SOURCE,
  RECORD_RELEVANCE_EVAL_CASES,
} from '../src/search/eval/persian-record-eval.dataset';
import {
  describeMetric,
  meanReciprocalRank,
  ndcgAt,
  precisionAt,
  recallAt,
  type GradedOutcome,
} from '../src/search/eval/persian-eval.metrics';
import type { CaseOutcome, EvalSplit, RecordEvalCase } from '../src/search/eval/persian-eval.types';

/**
 * PHASE SEMANTIC-QUALITY: PERSIAN RECORD RETRIEVAL against a real PostgreSQL + pgvector cluster,
 * over real HTTP, scored against the labelled dataset.
 *
 * REAL: PostgreSQL, the `vector(1536)` column, `<=>` cosine distance, the GIN full-text index, the
 * HR projection (`LeaveSearchSourceService.refresh` → the platform `SearchDocumentWriter`), the
 * platform indexer for the ticket, `SearchRepository`'s two raw statements, `SearchService.assemble`
 * (including the semantic admission floor this phase added), `SearchAuthorizer`, the real
 * `leave-visibility.ts` rules, and the real HTTP controller with the global validation pipe.
 *
 * DOUBLE: the EMBEDDING PROVIDER, and only it — a deterministic in-process OpenAI-compatible
 * endpoint, exactly as in `search-postgres-pgvector.e2e-spec.ts`. With no `OPENAI_API_KEY` in this
 * deployment that is the only way to exercise the vector arm at all, which means:
 *
 *   a pass here proves the RETRIEVAL PATH and the ADMISSION RULE, never the language quality of a
 *   commercial embedding model. Every dataset case whose ONLY evidence is the semantic arm carries
 *   `requiresProvider` and is reported as NOT VERIFIED rather than as a pass.
 *
 * THE FLOOR IS THE SUBJECT. The defect this suite was written for is not a missed paraphrase: it is
 * a search box answering `qqzzxxnomatch` with eight real rows, because pgvector always has nearest
 * neighbours. `MIN_SEMANTIC_RESULT_SIMILARITY` refuses them, and the empty-state half of the dataset
 * measures that refusal — while the lexical half measures that the floor did NOT eat anything real.
 *
 * MUST RUN IN BAND against a cluster only this run writes to:
 *
 *   node --experimental-vm-modules ../../node_modules/jest/bin/jest.js \
 *     --config ./jest-e2e.json --runInBand test/persian-record-quality.e2e-spec.ts
 */

/** Loopback port for the deterministic embedding endpoint. Never a real provider. */
const DETERMINISTIC_EMBEDDING_PORT = 4647;
const DETERMINISTIC_EMBEDDING_MODEL = 'deterministic-test-embedding-1536';

process.env.OPENAI_API_KEY = 'deterministic-test-provider-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${DETERMINISTIC_EMBEDDING_PORT}/v1`;

/** Concept dimensions the double recognises, so a measured paraphrase is provably reachable. */
const CONCEPTS: ReadonlyArray<{ dim: number; patterns: readonly string[] }> = [
  {
    dim: 0,
    patterns: ['مرخصی', 'مرخصي', 'تعطیلات', 'تعطيلات', 'غیبت', 'leave', 'vacation', 'absence'],
  },
  { dim: 1, patterns: ['استحقاقی', 'استحقاقي', 'سالانه', 'annual', 'entitlement'] },
  { dim: 2, patterns: ['فاکتور', 'خرید', 'invoice', 'purchase'] },
  { dim: 3, patterns: ['e-1042', 'e1042'] },
];
const CONCEPT_DIMENSIONS = 64;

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

/**
 * The double's behaviour switch. `FAIL` is the outage control: the vector arm must degrade to
 * lexical results without taking them down, and the suite asserts that from the response envelope.
 */
let embeddingMode: 'NORMAL' | 'FAIL' = 'NORMAL';

// Set BEFORE any Nest module is compiled, so the production `OpenAIProvider` reads this
// configuration and nothing else about it is faked: the adapter still builds the request, still
// asserts the response width, and still classifies failures.
process.env.OPENAI_API_KEY = 'deterministic-test-provider-key';
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${DETERMINISTIC_EMBEDDING_PORT}/v1`;

const embeddingServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = '';
  req.on('data', (chunk) => {
    body += String(chunk);
  });

  req.on('end', () => {
    if (embeddingMode === 'FAIL') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'provider unavailable (simulated)' } }));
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

/** Supplies identity from a header, exactly as the platform's own search suite does. */
class RecordQualityGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) throw new UnauthorizedException();
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

/** One result, as this suite reads it. Only the fields the assertions touch. */
interface Hit {
  sourceKey?: string;
  sourceType: string;
  sourceId: string;
  title: string;
  /**
   * PHASE HR-SEARCH-4: the plain-text excerpt the API returns.
   *
   * Declared here because the directory block needs it to prove two same-name colleagues are
   * DISTINGUISHABLE on the card — the code in the title, the position in the snippet — which is the
   * behaviour §4 asks for and which no other case inspects.
   */
  snippet: string;
  score: number;
  matchedBy: { lexical: boolean; semantic: boolean };
}

interface SearchBody {
  normalizedQuery: string;
  results: Hit[];
  count: number;
  /**
   * The envelope fields the identifier regressions assert on. They are declared here because they are
   * where an unauthorized row leaks as ARITHMETIC rather than as text: a `count` that includes rows the
   * caller may not read, or a facet that names a suppressed source, is a disclosure even when no result
   * carries the row.
   */
  hasMore: boolean;
  sourceCounts: Partial<Record<string, number>>;
  mode: string;
  degraded: boolean;
  intents: Array<{ id: string }>;
}

describe('Persian record-retrieval quality (real PostgreSQL + pgvector, deterministic embedding double)', () => {
  const runTag = Date.now().toString(36);

  /**
   * PHASE HR-SEARCH-3: the correction NOTE written to the one `MANUAL` attendance row.
   *
   * It is a real value on a real column and it is the attendance source's private text — the direct
   * analogue of a mission's `destination`. It is shared between the fixture that writes it and the
   * assertions that prove it never reaches the index, so the two can never disagree about what was
   * written.
   */
  const ATTENDANCE_PRIVATE_NOTE = 'فراموشی کارت';

  let app: INestApplication;
  let core: CorePrismaService;
  let hr: HrPrismaService;
  let indexer: SearchIndexerService;
  let repository: SearchRepository;
  let leaveSearchSource: LeaveSearchSourceService;
  /**
   * HR's SECOND source, resolved from the same module graph and driven through the same real entry
   * point (`refresh`) that the mission service calls after every write. It is resolved HERE rather
   * than in a suite of its own because the question this suite must answer is comparative: does the
   * new source stand beside the old one in ONE index without either displacing the other.
   */
  let missionSearchSource: MissionSearchSourceService;

  /**
   * HR's THIRD source (PHASE HR-SEARCH-3), resolved from the same module graph and driven through the
   * same real entry point (`refresh`) that `AttendanceService` calls after `clockIn`, `clockOut` and
   * `adjust`. It is resolved HERE for the same comparative reason the mission source is: the question is
   * whether a third HR source stands beside the other two in ONE index without any of them displacing
   * another.
   */
  let attendanceSearchSource: AttendanceSearchSourceService;

  /** The real write path, so the lifecycle hooks can be exercised instead of simulated. */
  let attendanceService: AttendanceService;

  /**
   * PHASE HR-SEARCH-4: HR's FOURTH source, resolved from the same module graph and driven through the
   * same real entry point (`refresh`) that `EmployeesService`, `EmploymentService`, `OrganizationService`
   * and `PositionsService` call after the writes that change an indexed field.
   *
   * Resolved HERE for the same comparative reason the mission and attendance sources are: the question is
   * whether a FOURTH HR source stands beside the other three in ONE index without any of them displacing
   * another — and, for this source specifically, without a personnel document making the leave, mission
   * or attendance cases answer differently.
   */
  let directorySearchSource: EmployeeDirectorySearchSourceService;

  /**
   * PHASE HR-SEARCH-5: the registry itself, so the MEASURED refusal can be read at the seam that applies it.
   *
   * A response that lacks a source's card proves the user saw no card; it does not prove WHY. Asking the
   * registry the same question the search asks is what turns "the directory was silent" into "the directory
   * refused this query and therefore never entered the merge", which is the claim this phase makes.
   */
  let searchSources: SearchSourceService;

  /** PHASE HR-SEARCH-4: the «واحد مالی» organization unit, hoisted for the rename assertion. */
  let directoryFinanceUnitId: string;

  /**
   * The private values written to ONE personnel file in this run — the sentinels the projection must
   * never carry.
   *
   * Declared ONCE and shared by the fixture that writes them and the assertions that hunt for them, so the
   * two cannot disagree about what was written. They are REAL values on REAL `EmployeeProfile` columns:
   * the national code, the birth date, the father's name, the marital status, both phone numbers and the
   * home address. `educationDegree` is the ninth column and is set too — every excluded column is filled,
   * because a sentinel that was never written cannot prove anything.
   */
  const DIRECTORY_PRIVATE_SENTINELS = {
    nationalCode: '0012345678',
    fatherName: 'پدرآزمون',
    maritalStatus: 'MARRIED' as const,
    educationDegree: 'MASTER' as const,
    phoneLandline: '02188776655',
    phoneMobile: '09121234567',
    homeAddress: 'خیابان آزادی پلاک ۱۲',
  };

  let tenantId: string;
  /**
   * The only actor for the MEASUREMENT. A tenant-wide reader (`hr.leave.read`, held through the ADMIN
   * role), so no case in this dataset is confounded by a visibility scope it is not testing.
   */
  let actorId: string;

  /**
   * An authenticated caller with NO roles and NO linked employee: the person the identifier arm must
   * not hand a colleague's leave records to. It is the regression the extraction could plausibly have
   * broken — "find this code" is exactly the phrase a shortcut would implement by trusting the code.
   */
  let unauthorizedActorId: string;

  /** A SECOND tenancy that owns the SAME employee code (`E-1042`) — the tenant-isolation control. */
  let tenantBId: string;
  let actorBId: string;

  /** Tenant B's own leave request, projected through the real entry point. */
  let tenantBLeaveRequestId: string;

  /**
   * Tenant B's own MISSION request — the SAME employee code as tenant A's `E-1042`, which is what
   * makes the isolation assertion name a row instead of an absence. Its projection row exists in the
   * same table (the index is not an authorization boundary); what must never happen is tenant A's
   * actor being shown it.
   */
  let tenantBMissionRequestId: string;

  /** Tenant A's mission requests, so the mission assertions name rows rather than re-derive ids. */
  let missionDailyAId: string;
  let missionHourlyBId: string;
  let missionDailyCId: string;

  /** PHASE HR-SEARCH-3: tenant A's attendance rows, and tenant B's one row. */
  let attendanceOpenAId: string;
  let attendanceClosedBId: string;
  let attendanceManualCId: string;
  let tenantBAttendanceId: string;

  /** The employee `E-6001` — the one the attendance scope block links an actor to. */
  let attendanceEmployeeId: string;

  /**
   * The employee who owns the TWO `E-5001` mission requests. Hoisted because the scope block links a
   * second actor to this employee: `.read.self` is defined BY that identity link, so the scope cases
   * need an actor whose own records exist.
   */
  let missionEmployeeId: string;

  /**
   * A PLATFORM row whose text contains `E-10420` and NOT `E-1042`.
   *
   * WITHOUT A ROW LIKE THIS, "E-10420 does not match E-1042" would be a claim about an empty index,
   * and it would pass even if the identifier arm matched substrings. Registered as a fixture, so the
   * dataset's own materialisation check covers it too.
   */
  let nearMissTicketId: string;

  /**
   * The purchase ticket's OWN tracking number, generated this run.
   *
   * Kept because it is the one `TK-…` value that EXISTS in the corpus: the ticket-number half of the
   * identifier constraint needs both directions — a number that resolves to exactly one row, and a
   * number of the same shape that resolves to nothing.
   */
  let purchaseTrackingNumber: string;

  const createdUserIds: string[] = [];

  /** Row ids, so `afterAll` deletes exactly what `beforeAll` created. */
  const created = {
    unitIds: [] as string[],
    positionIds: [] as string[],
    employeeIds: [] as string[],
    leaveTypeIds: [] as string[],
    leaveRequestIds: [] as string[],
    missionOptionGroupIds: [] as string[],
    missionOptionIds: [] as string[],
    missionSelectionIds: [] as string[],
    missionRequestIds: [] as string[],
    ticketIds: [] as string[],
    // PHASE HR-SEARCH-3: the attendance rows, deleted children-first in `afterAll`.
    attendanceIds: [] as string[],
  };

  /** Fixture key → the projection identity, so `afterAll`-style checks can name the row. */
  const fixtureRows = new Map<
    string,
    { sourceType: string; sourceKey?: string; sourceId: string }
  >();

  /** `sourceKey:sourceId` (or `sourceType:sourceId`) → the FIXTURE KEY the dataset names. */
  const fixtureByRow = new Map<string, string>();

  /**
   * `sourceKey:sourceId`, or `sourceType:sourceId` for a platform source.
   *
   * TRUTHINESS, NOT `??`: the projection table stores a platform row's `sourceKey` as an EMPTY
   * STRING (it is part of the unique key and `NULL` is not comparable there), while the API omits
   * the field entirely for the very same row. `??` treats those two as different keys and reported
   * the ticket as missing from a table it was in — the first red run of this suite.
   */
  const rowKey = (sourceKey: string | undefined | null, sourceType: string, sourceId: string) =>
    `${sourceKey ? sourceKey : sourceType}:${sourceId}`;

  const registerFixture = (
    key: string,
    row: { sourceType: string; sourceKey?: string; sourceId: string }
  ) => {
    fixtureRows.set(key, row);
    fixtureByRow.set(rowKey(row.sourceKey, row.sourceType, row.sourceId), key);
  };

  const search = (q: string, extra: Record<string, string | number> = {}, actor = actorId) => {
    const params = new URLSearchParams({ q });
    for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
    return request(app.getHttpServer()).get(`/search?${params.toString()}`).set('x-user-id', actor);
  };

  const bodyOf = async (
    q: string,
    extra: Record<string, string | number> = {},
    actor = actorId
  ): Promise<SearchBody> => {
    const response = await search(q, extra, actor);
    expect(response.status).toBe(200);
    return response.body as SearchBody;
  };

  /**
   * A response mapped to FIXTURE KEYS, truncated to what a user would actually see.
   */
  const actualForFixtureKeys = async (q: string, limit = 5): Promise<string[]> =>
    fixtureKeysOf(await bodyOf(q, { limit }));

  const makeUser = async (firstName: string, tenant: string = tenantId) => {
    const user = await core.user.create({
      data: {
        tenantId: tenant,
        email: `rec-${Math.random().toString(36).slice(2)}-${runTag}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName,
        lastName: 'آزمون',
      },
    });
    createdUserIds.push(user.id);
    return user.id;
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
      // The same trimmed graph `search-postgres-pgvector.e2e-spec.ts` uses. `HrModule` is what
      // composes the REAL leave search source (which registers with `SEARCH_SOURCE_PORT` in its
      // constructor) and the real HR rules it authorizes from; `SearchModule` is the query path.
      imports: [SearchModule, HrModule, PrismaModule, RbacModule, TenantModule],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        // Identity from `x-user-id`, exactly as `search-postgres-pgvector.e2e-spec.ts` supplies it,
        // and then the REAL `RolesGuard` behind it, so a route with no role gate is proven to work.
        { provide: APP_GUARD, useClass: RecordQualityGuard },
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
      })
    );
    await app.init();

    core = app.get(CorePrismaService);
    hr = app.get(HrPrismaService);
    indexer = app.get(SearchIndexerService);
    repository = app.get(SearchRepository, { strict: false });
    leaveSearchSource = app.get(LeaveSearchSourceService, { strict: false });
    missionSearchSource = app.get(MissionSearchSourceService, { strict: false });
    attendanceSearchSource = app.get(AttendanceSearchSourceService, { strict: false });
    attendanceService = app.get(AttendanceService, { strict: false });
    directorySearchSource = app.get(EmployeeDirectorySearchSourceService, { strict: false });
    searchSources = app.get(SearchSourceService, { strict: false });

    const tenant = await core.tenant.create({ data: { code: `rec-${runTag}` } });
    tenantId = tenant.id;
    actorId = await makeUser('جستجوگر');

    // The prerequisites every HR suite documents: the `hr.*` grants on SUPER_ADMIN/ADMIN, plus the
    // tenant's `hr` module membership AND its `hr/leave` entitlement — the same three rows
    // `hr-provisioning.ts` writes for the HR reporting suites. The actor is an ADMIN, so it holds
    // the tenant-wide `hr.leave.read` WITHOUT this suite editing a single grant, which is why
    // `afterAll` has no grant to restore.
    await ensureHrReportingTestProvisioning(core, [tenantId]);
    const adminRole = await core.role.findUnique({ where: { name: 'ADMIN' as RoleName } });
    if (!adminRole) throw new Error('ADMIN role is not seeded');
    await core.userRole.create({ data: { userId: actorId, roleId: adminRole.id } });
    await app.get(PermissionService).invalidateUserPermissions(actorId);

    // ---- HR fixtures (`hr_db`) ------------------------------------------------------------
    // Written through the HR Prisma client and then projected through the REAL entry point,
    // `LeaveSearchSourceService.refresh` — the method `LeaveService` calls after a create, a
    // restatement, a withdrawal and a decision. Only the HTTP WRITE path is skipped, and the
    // write path is not what this suite measures.
    const unit = await hr.organizationUnit.create({
      data: { tenantId, code: `R-${runTag.toUpperCase()}`, name: 'واحد جستجو' },
    });
    created.unitIds.push(unit.id);

    const position = await hr.position.create({
      data: {
        tenantId,
        organizationUnitId: unit.id,
        code: `POS-${runTag.toUpperCase()}`,
        title: 'کارشناس آزمون',
      },
    });
    created.positionIds.push(position.id);

    const leaveType = async (code: string, name: string) => {
      const type = await hr.leaveType.create({ data: { tenantId, code, name } });
      created.leaveTypeIds.push(type.id);
      return type.id;
    };

    const annualTypeId = await leaveType(`ANNUAL${runTag.toUpperCase()}`, 'مرخصی استحقاقی');
    const hourlyTypeId = await leaveType(`HOURLY${runTag.toUpperCase()}`, 'مرخصی ساعتی');
    const unpaidTypeId = await leaveType(`UNPAID${runTag.toUpperCase()}`, 'مرخصی بدون حقوق');

    const employee = async (employeeCode: string, linkedUserId?: string) => {
      const row = await hr.employee.create({
        data: { tenantId, employeeCode, userId: linkedUserId },
      });
      created.employeeIds.push(row.id);

      await hr.employmentRecord.create({
        data: {
          tenantId,
          employeeId: row.id,
          organizationUnitId: unit.id,
          positionId: position.id,
          employmentType: 'FULL_TIME',
          status: 'ACTIVE',
          startDate: new Date('2026-01-01'),
        },
      });

      return row.id;
    };

    // `E-1042` carries TWO requests (annual and hourly), which is what makes the identifier case a
    // RANKING question rather than a lookup: both rows are legitimately about that employee, and
    // the dataset grades the annual one above the hourly one.
    const employeeAId = await employee('E-1042', actorId);
    const employeeBId = await employee('E-2001');
    const employeeCId = await employee('E-3001');

    const leaveRequest = async (
      fixtureKey: string,
      data: {
        employeeId: string;
        leaveTypeId: string;
        startDate: string;
        endDate: string;
        status: 'PENDING' | 'APPROVED' | 'REJECTED';
      }
    ) => {
      const leaveRow = await hr.leaveRequest.create({
        data: {
          tenantId,
          employeeId: data.employeeId,
          leaveTypeId: data.leaveTypeId,
          startDate: new Date(data.startDate),
          endDate: new Date(data.endDate),
          // SYNTHETIC, and never projected: the projection carries NO free text at all.
          reason: 'آزمون کیفیت جستجو',
          status: data.status,
          // `LeaveRequest_state_check` couples EVERY status to its own timestamp in both
          // directions, so the decision columns are set from the status rather than by hand.
          approvedAt: data.status === 'APPROVED' ? new Date() : null,
          rejectedAt: data.status === 'REJECTED' ? new Date() : null,
        },
      });

      created.leaveRequestIds.push(leaveRow.id);
      await leaveSearchSource.refresh(tenantId, leaveRow.id);

      registerFixture(fixtureKey, {
        sourceType: 'EXTERNAL',
        sourceKey: HR_LEAVE_SEARCH_SOURCE_KEY,
        sourceId: leaveRow.id,
      });

      return leaveRow.id;
    };

    await leaveRequest('leave.annual.pending.a', {
      employeeId: employeeAId,
      leaveTypeId: annualTypeId,
      startDate: '2026-03-01',
      endDate: '2026-03-05',
      status: 'PENDING',
    });
    await leaveRequest('leave.annual.pending.b', {
      employeeId: employeeBId,
      leaveTypeId: annualTypeId,
      startDate: '2026-03-11',
      endDate: '2026-03-12',
      status: 'PENDING',
    });
    await leaveRequest('leave.hourly.approved', {
      employeeId: employeeAId,
      leaveTypeId: hourlyTypeId,
      startDate: '2026-04-01',
      endDate: '2026-04-01',
      status: 'APPROVED',
    });
    await leaveRequest('leave.unpaid.rejected', {
      employeeId: employeeCId,
      leaveTypeId: unpaidTypeId,
      startDate: '2026-05-02',
      endDate: '2026-05-03',
      status: 'REJECTED',
    });

    // ---- PHASE IDENTIFIER-HARDENING: separator-free codes in the real corpus --------------------
    //
    // Two employees whose personnel numbers carry NO separator — valid under the owner contract, and
    // invisible to the extractor before this phase — plus the near miss that must never answer for the
    // shorter one. They use the FOURTH leave type («استعلاجی», SICK) for a reason: a code is matched by
    // its own token, so these rows need no shared vocabulary with any other case, and a type name that
    // does not contain «مرخصی» keeps every existing case measuring exactly what it measured before.
    const sickTypeId = await leaveType(`SICK${runTag.toUpperCase()}`, 'استعلاجی');
    const employeeContiguousId = await employee('AB12');
    const employeeNearMissId = await employee('AB120');

    await leaveRequest('leave.contiguous.code', {
      employeeId: employeeContiguousId,
      leaveTypeId: sickTypeId,
      startDate: '2026-06-10',
      endDate: '2026-06-10',
      status: 'PENDING',
    });
    await leaveRequest('leave.near-miss.contiguous', {
      employeeId: employeeNearMissId,
      leaveTypeId: sickTypeId,
      startDate: '2026-06-20',
      endDate: '2026-06-21',
      status: 'PENDING',
    });

    // ---- PHASE HR-SEARCH-2: the MISSION source, in the SAME index, tenant and run ---------------
    //
    // HR's second registered source is materialised HERE rather than in a suite of its own, on
    // purpose: every metric below is computed over ONE corpus, so "the mission rows did not displace
    // the leave rows" is a measurement on the same floor, the same actor and the same limit-5 panel
    // the leave cases are measured on. The catalogue labels are the tenant's own configuration —
    // `MissionOptionGroup.label` / `MissionOption.label` — because that is the only field through
    // which a Persian query can reach these rows: `destination` and `description` are written to the
    // row and never fetched on the search path.
    type MissionCatalogue = Record<string, { id: string; options: Record<string, string> }>;

    const missionCatalogue = async (prefix: string, tenant: string): Promise<MissionCatalogue> => {
      const definition = [
        {
          code: 'DURATION',
          label: 'مدت مأموریت',
          options: [
            { code: 'HOURLY', label: 'ساعتی' },
            { code: 'DAILY', label: 'روزانه' },
          ],
        },
        {
          code: 'LOCATION',
          label: 'محل مأموریت',
          options: [
            { code: 'IN_CITY', label: 'داخل شهر' },
            { code: 'OUT_OF_CITY', label: 'خارج از شهر' },
          ],
        },
        {
          code: 'ENGAGEMENT',
          label: 'نوع مأموریت',
          options: [
            { code: 'PROJECT', label: 'پروژه‌ای' },
            { code: 'NON_PROJECT', label: 'غیرپروژه‌ای' },
          ],
        },
      ];

      const catalogue: MissionCatalogue = {};

      for (const [groupIndex, group] of definition.entries()) {
        const groupRow = await hr.missionOptionGroup.create({
          data: {
            tenantId: tenant,
            code: `${prefix}${group.code}`,
            label: group.label,
            required: true,
            active: true,
            sortOrder: groupIndex,
          },
        });
        created.missionOptionGroupIds.push(groupRow.id);

        const options: Record<string, string> = {};
        for (const [optionIndex, option] of group.options.entries()) {
          const optionRow = await hr.missionOption.create({
            data: {
              tenantId: tenant,
              optionGroupId: groupRow.id,
              code: option.code,
              label: option.label,
              active: true,
              sortOrder: optionIndex,
            },
          });
          created.missionOptionIds.push(optionRow.id);
          options[option.code] = optionRow.id;
        }

        catalogue[group.code] = { id: groupRow.id, options };
      }

      return catalogue;
    };

    const missionRequest = async (
      fixtureKey: string,
      tenant: string,
      data: {
        employeeId: string;
        status: 'IN_APPROVAL' | 'APPROVED';
        durationMode: 'HOURLY' | 'DAILY';
        locationType: 'IN_CITY' | 'OUT_OF_CITY';
        engagementType: 'PROJECT' | 'NON_PROJECT';
        startDate: string;
        endDate: string;
        startTime?: string;
        endTime?: string;
        destination: string;
        description: string;
        catalogue: MissionCatalogue;
      }
    ) => {
      const row = await hr.missionRequest.create({
        data: {
          tenantId: tenant,
          employeeId: data.employeeId,
          status: data.status,
          durationMode: data.durationMode,
          locationType: data.locationType,
          engagementType: data.engagementType,
          startDate: new Date(data.startDate),
          endDate: new Date(data.endDate),
          startTime: data.startTime ?? null,
          endTime: data.endTime ?? null,
          // SYNTHETIC — and the two fields the projection REFUSES. They are real columns on a real
          // row and they are never fetched on the search path, which is what the dataset's
          // `rec-mission-private-*` cases assert by searching their exact words.
          destination: data.destination,
          description: data.description,
        },
      });
      created.missionRequestIds.push(row.id);

      for (const [groupCode, optionCode] of [
        ['DURATION', data.durationMode],
        ['LOCATION', data.locationType],
        ['ENGAGEMENT', data.engagementType],
      ] as const) {
        const group = data.catalogue[groupCode];
        const optionId = group?.options[optionCode];
        if (!group || !optionId) {
          throw new Error(`Mission option ${groupCode}/${optionCode} was never created`);
        }

        const selection = await hr.missionRequestOptionSelection.create({
          data: {
            tenantId: tenant,
            missionRequestId: row.id,
            optionGroupId: group.id,
            missionOptionId: optionId,
          },
        });
        created.missionSelectionIds.push(selection.id);
      }

      // The REAL entry point: the same `refresh` the mission service calls after a create and after
      // every lifecycle act. It RE-READS the row, because `status`, the employee code and the
      // catalogue labels are all projected and all editable.
      await missionSearchSource.refresh(tenant, row.id);

      registerFixture(fixtureKey, {
        sourceType: 'EXTERNAL',
        sourceKey: HR_MISSION_SEARCH_SOURCE_KEY,
        sourceId: row.id,
      });

      return row.id;
    };

    const missionCatalogueA = await missionCatalogue('', tenantId);
    // `E-5001` is the identifier analogue of `E-1042`: ONE employee with TWO requests, so a code
    // cannot distinguish them and both are correct answers. `E-3001` already owns a leave row, which
    // is what makes "the same code on two sources" a case rather than a claim.
    missionEmployeeId = await employee('E-5001');

    missionDailyAId = await missionRequest('mission.daily.pending.a', tenantId, {
      employeeId: missionEmployeeId,
      status: 'IN_APPROVAL',
      durationMode: 'DAILY',
      locationType: 'OUT_OF_CITY',
      engagementType: 'NON_PROJECT',
      startDate: '2026-07-01',
      endDate: '2026-07-02',
      destination: 'اشتهارد',
      description: 'بازدید فنی خط تولید',
      catalogue: missionCatalogueA,
    });
    missionHourlyBId = await missionRequest('mission.hourly.approved.b', tenantId, {
      employeeId: missionEmployeeId,
      status: 'APPROVED',
      durationMode: 'HOURLY',
      locationType: 'IN_CITY',
      engagementType: 'PROJECT',
      startDate: '2026-07-05',
      endDate: '2026-07-05',
      startTime: '08:00',
      endTime: '12:00',
      destination: 'کرج',
      description: 'پیگیری قرارداد',
      catalogue: missionCatalogueA,
    });
    missionDailyCId = await missionRequest('mission.daily.pending.c', tenantId, {
      employeeId: employeeCId,
      status: 'IN_APPROVAL',
      durationMode: 'DAILY',
      locationType: 'OUT_OF_CITY',
      engagementType: 'NON_PROJECT',
      startDate: '2026-07-11',
      endDate: '2026-07-12',
      destination: 'قم',
      description: 'بازدید از انبار',
      catalogue: missionCatalogueA,
    });

    // ---- PHASE HR-SEARCH-3: the ATTENDANCE source, in the SAME index, tenant and run -------------
    //
    // HR's third registered source is materialised HERE for the same reason the mission one is: every
    // metric below is computed over ONE corpus, so "the attendance rows did not displace the leave or
    // mission rows" is a measurement on the same floor, the same actor and the same limit-5 panel.
    //
    // WHAT IS WRITTEN AND WHAT IS NOT. Each row carries the two things the projection REFUSES — a pair of
    // exact instants, and (on the `MANUAL` one) a correction note a person's operator wrote — and the
    // assertions downstream prove none of them reaches the index. The DAY is derived through the SAME
    // calendar implementation `AttendanceService.resolveWorkDay` uses, rather than typed twice and hoped
    // to agree; the instants are chosen so the derived days are 1405/05/12, 1405/05/13 and 1405/05/20,
    // which is what the dataset's date queries name.
    const attendance = async (
      fixtureKey: string,
      tenant: string,
      data: {
        employeeId: string;
        clockIn: string;
        clockOut?: string;
        source: 'DEVICE' | 'MANUAL';
        reason?: string;
      }
    ) => {
      const clockIn = new Date(data.clockIn);
      const jalali = instantToJalaliDate(clockIn, APP_TIME_ZONE);
      const { gy, gm, gd } = jalaliToGregorian(jalali.jy, jalali.jm, jalali.jd);

      const row = await hr.attendance.create({
        data: {
          tenantId: tenant,
          employeeId: data.employeeId,
          workDate: new Date(Date.UTC(gy, gm - 1, gd)),
          dateKey: formatJalaliDateKey(jalali),
          clockIn,
          clockOut: data.clockOut ? new Date(data.clockOut) : null,
          source: data.source,
          ...(data.reason ? { reason: data.reason } : {}),
        },
      });
      created.attendanceIds.push(row.id);

      // The REAL entry point: the same `refresh` the service calls after a write. It RE-READS the row,
      // because the day's state (`hasClockOut`) and the source are both projected.
      await attendanceSearchSource.refresh(tenant, row.id);

      registerFixture(fixtureKey, {
        sourceType: 'EXTERNAL',
        sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY,
        sourceId: row.id,
      });

      return row.id;
    };

    // `E-6001` is the identifier analogue of `E-1042` and `E-5001`: ONE employee with TWO working days,
    // so a code cannot distinguish them and both are correct answers. `E-6002` owns the one correction.
    attendanceEmployeeId = await employee('E-6001');
    const attendanceManualEmployeeId = await employee('E-6002');

    attendanceOpenAId = await attendance('attendance.device.open.a', tenantId, {
      employeeId: attendanceEmployeeId,
      clockIn: '2026-08-03T05:00:00.000Z',
      source: 'DEVICE',
    });
    attendanceClosedBId = await attendance('attendance.device.closed.b', tenantId, {
      employeeId: attendanceEmployeeId,
      clockIn: '2026-08-04T05:00:00.000Z',
      clockOut: '2026-08-04T13:00:00.000Z',
      source: 'DEVICE',
    });
    attendanceManualCId = await attendance('attendance.manual.closed.c', tenantId, {
      employeeId: attendanceManualEmployeeId,
      clockIn: '2026-08-11T05:30:00.000Z',
      clockOut: '2026-08-11T14:00:00.000Z',
      source: 'MANUAL',
      reason: ATTENDANCE_PRIVATE_NOTE,
    });

    // ---- PHASE HR-SEARCH-4: the EMPLOYEE DIRECTORY source, in the SAME index, tenant and run --------
    //
    // HR's fourth registered source. A personnel document is made of the organization's OWN catalogue text
    // — a name, a position title, a unit name — so unlike the attendance rows these fixtures need no
    // subject vocabulary at all, and `rec-directory-generic-01` is the case that proves none was appended.
    //
    // ONE FILE CARRIES EVERY EXCLUDED COLUMN. `directory.private.f` is written with the national code, the
    // father's name, the marital status, the education degree, both phone numbers and the home address —
    // all real columns on the real row — and the assertions below hunt for each of them in the stored
    // search text. That is what makes "private data never entered the index" a measurement rather than a
    // claim.

    /** A unit per label, so two colleagues in «واحد مالی» really share the row the rename test moves. */
    const directoryUnits = new Map<string, string>();

    const directoryPlace = async (
      tenant: string,
      unitCode: string,
      unitName: string,
      positionCode: string,
      positionTitle: string
    ) => {
      const key = `${tenant}:${unitCode}`;
      let unitId = directoryUnits.get(key);

      if (!unitId) {
        const row = await hr.organizationUnit.create({
          data: { tenantId: tenant, code: `${unitCode}-${runTag.toUpperCase()}`, name: unitName },
        });
        created.unitIds.push(row.id);
        unitId = row.id;
        directoryUnits.set(key, unitId);
      }

      const position = await hr.position.create({
        data: {
          tenantId: tenant,
          organizationUnitId: unitId,
          code: `${positionCode}-${runTag.toUpperCase()}`,
          title: positionTitle,
        },
      });
      created.positionIds.push(position.id);

      return { unitId, positionId: position.id };
    };

    const directoryEmployee = async (
      fixtureKey: string,
      tenant: string,
      data: {
        employeeCode: string;
        firstName: string;
        lastName: string;
        unitCode: string;
        unitName: string;
        positionCode: string;
        positionTitle: string;
        sentinels?: Partial<typeof DIRECTORY_PRIVATE_SENTINELS> & { birthDate?: Date };
      }
    ) => {
      const { unitId, positionId } = await directoryPlace(
        tenant,
        data.unitCode,
        data.unitName,
        data.positionCode,
        data.positionTitle
      );

      const row = await hr.employee.create({
        data: { tenantId: tenant, employeeCode: data.employeeCode },
      });
      created.employeeIds.push(row.id);

      await hr.employmentRecord.create({
        data: {
          tenantId: tenant,
          employeeId: row.id,
          organizationUnitId: unitId,
          positionId,
          employmentType: 'FULL_TIME',
          status: 'ACTIVE',
          startDate: new Date('2026-01-01'),
        },
      });

      await hr.employeeProfile.create({
        data: {
          tenantId: tenant,
          employeeId: row.id,
          firstName: data.firstName,
          lastName: data.lastName,
          ...(data.sentinels ?? {}),
        },
      });

      // The REAL entry point: the same `refresh` the personnel service calls after a write. It RE-READS
      // the row, because the name, the position title and the unit name are all projected.
      await directorySearchSource.refresh(tenant, row.id);

      registerFixture(fixtureKey, {
        sourceType: 'EXTERNAL',
        sourceKey: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
        sourceId: row.id,
      });

      return row.id;
    };

    await directoryEmployee('directory.accounting.a', tenantId, {
      employeeCode: 'E-7001',
      firstName: 'مهسا',
      lastName: 'رضایی',
      unitCode: 'FIN',
      unitName: 'واحد مالی',
      positionCode: 'ACC',
      positionTitle: 'کارشناس حسابداری',
    });

    // THE SAME NAME AS `directory.accounting.a`, in a different unit and a different position: the
    // ambiguity case. Two colleagues, one query, and no field the query could use to prefer either.
    await directoryEmployee('directory.same-name.d', tenantId, {
      employeeCode: 'E-7004',
      firstName: 'مهسا',
      lastName: 'رضایی',
      unitCode: 'SALES',
      unitName: 'واحد فروش',
      positionCode: 'SAL',
      positionTitle: 'کارشناس فروش',
    });

    await directoryEmployee('directory.it.b', tenantId, {
      employeeCode: 'E-7002',
      firstName: 'علی',
      lastName: 'کریمی',
      unitCode: 'ITD',
      unitName: 'واحد فناوری اطلاعات',
      positionCode: 'ITS',
      positionTitle: 'کارشناس فناوری اطلاعات',
    });

    await directoryEmployee('directory.warehouse.c', tenantId, {
      employeeCode: 'E-7003',
      firstName: 'حسن',
      lastName: 'مرادی',
      unitCode: 'WHS',
      unitName: 'واحد انبار',
      positionCode: 'WHS',
      positionTitle: 'سرپرست انبار',
    });

    // The SECOND holder of «واحد مالی»: the manager's title shares the unit's word with the accountant's,
    // which is what makes `rec-directory-role-01` a real distinction rather than a lookup.
    await directoryEmployee('directory.finance-manager.e', tenantId, {
      employeeCode: 'E-7005',
      firstName: 'نگار',
      lastName: 'تهرانی',
      unitCode: 'FIN',
      unitName: 'واحد مالی',
      positionCode: 'CFO',
      positionTitle: 'مدیر مالی',
    });

    // THE PRIVATE FILE. Every excluded column is filled with a value that appears nowhere else in the
    // corpus, so one grep for any of them over the stored search text is a complete answer.
    await directoryEmployee('directory.private.f', tenantId, {
      employeeCode: 'E-7006',
      firstName: 'سمیه',
      lastName: 'احمدی',
      unitCode: 'EDU',
      unitName: 'واحد آموزش',
      positionCode: 'EDU',
      positionTitle: 'کارشناس آموزش',
      sentinels: { ...DIRECTORY_PRIVATE_SENTINELS, birthDate: new Date('1985-04-12') },
    });

    /** The «واحد مالی» row, hoisted so the rename test moves the SAME unit the fixtures used. */
    directoryFinanceUnitId = directoryUnits.get(`${tenantId}:FIN`) as string;

    // The cross-source CONTROL: a PLATFORM source (a support ticket), indexed by the platform's own
    // indexer rather than by HR. It exists so that "the new floor removed an unrelated-but-genuine
    // result" is a measurable failure rather than a hypothetical one.
    const ticket = await core.ticket.create({
      data: {
        tenantId,
        trackingNumber: (purchaseTrackingNumber = trackingNumber()),
        requesterId: actorId,
        type: 'SUPPORT',
        subject: 'فاکتور خرید تجهیزات اداری',
        body: 'درخواست خرید تجهیزات برای واحد اداری',
      },
    });
    created.ticketIds.push(ticket.id);
    registerFixture('ticket.purchase.invoice', {
      sourceType: RECORD_EVAL_TICKET_SOURCE,
      sourceId: ticket.id,
    });

    // THE NEAR-MISS CONTROL. A real row that LOOKS like the code without being it: `E-10420`. Without
    // it, "«E-10420» does not return the E-1042 rows" would be true of any index, including one whose
    // identifier arm matched by substring. It also gives the identifier arm a PLATFORM source to find,
    // not just the HR rows — the mechanism is the platform's, not HR's.
    const nearMiss = await core.ticket.create({
      data: {
        tenantId,
        trackingNumber: trackingNumber(),
        requesterId: actorId,
        type: 'SUPPORT',
        subject: 'کد E-10420 پیگیری تجهیزات اداری',
        body: 'ارجاع به کد E-10420 در متن تیکت ثبت شده است',
      },
    });
    created.ticketIds.push(nearMiss.id);
    nearMissTicketId = nearMiss.id;
    registerFixture('ticket.near-miss.code', {
      sourceType: RECORD_EVAL_TICKET_SOURCE,
      sourceId: nearMiss.id,
    });

    // THE UNAUTHORIZED CALLER: authenticated, no roles, no linked personnel record, so HR's own
    // visibility rule (`leave-visibility.ts`) opens no scope for them at all.
    unauthorizedActorId = await makeUser('بدون‌دسترسی');

    // ---- Tenant B: the SAME employee code, a DIFFERENT tenancy --------------------------------
    // Two tenants may each own `E-1042` (the `Employee_tenantId_employeeCode_key` constraint is
    // per-tenant), so "the code is unique" is never an assumption this system may make. B's actor
    // holds the same ADMIN role, which is what makes the isolation test about the TENANT predicate
    // rather than about permissions.
    const tenantB = await core.tenant.create({ data: { code: `rec-b-${runTag}` } });
    tenantBId = tenantB.id;
    await ensureHrReportingTestProvisioning(core, [tenantBId]);
    actorBId = await makeUser('جستجوگر ب', tenantBId);
    await core.userRole.create({ data: { userId: actorBId, roleId: adminRole.id } });
    await app.get(PermissionService).invalidateUserPermissions(actorBId);

    const leaveTypeB = await hr.leaveType.create({
      data: { tenantId: tenantBId, code: `ANNUALB${runTag.toUpperCase()}`, name: 'مرخصی استحقاقی' },
    });
    created.leaveTypeIds.push(leaveTypeB.id);

    const employeeB = await hr.employee.create({
      data: { tenantId: tenantBId, employeeCode: 'E-1042' },
    });
    created.employeeIds.push(employeeB.id);

    const leaveB = await hr.leaveRequest.create({
      data: {
        tenantId: tenantBId,
        employeeId: employeeB.id,
        leaveTypeId: leaveTypeB.id,
        startDate: new Date('2026-06-01'),
        endDate: new Date('2026-06-02'),
        reason: 'آزمون جداسازی مستأجر',
        status: 'PENDING',
      },
    });
    created.leaveRequestIds.push(leaveB.id);
    tenantBLeaveRequestId = leaveB.id;
    // Projected by HR's own entry point, exactly like the fixture rows above.
    await leaveSearchSource.refresh(tenantBId, leaveB.id);

    // The OTHER source, tenant B, the SAME employee code — one row each. Neither projection is
    // tenant-gated (an external row carries no tenant column), so both land in the one index and the
    // TENANT predicate is what has to keep them apart, from the authoritative `hr_db` rows.
    const missionCatalogueB = await missionCatalogue('B', tenantBId);
    tenantBMissionRequestId = await missionRequest('mission.tenant-b', tenantBId, {
      employeeId: employeeB.id,
      status: 'IN_APPROVAL',
      durationMode: 'DAILY',
      locationType: 'IN_CITY',
      engagementType: 'NON_PROJECT',
      startDate: '2026-08-01',
      endDate: '2026-08-02',
      destination: 'شیراز',
      description: 'جلسه با کارفرما',
      catalogue: missionCatalogueB,
    });

    // PHASE HR-SEARCH-3: tenant B's own attendance row, on the SAME employee code tenant A owns on other
    // sources. Like the mission row above, its projection is NOT tenant-gated (an external row carries no
    // tenant column), so both land in the one index and the TENANT predicate — applied against the
    // authoritative `hr_db` row — is what has to keep them apart.
    tenantBAttendanceId = await attendance('attendance.tenant-b', tenantBId, {
      employeeId: employeeB.id,
      clockIn: '2026-08-05T05:00:00.000Z',
      clockOut: '2026-08-05T13:00:00.000Z',
      source: 'DEVICE',
    });

    // PHASE HR-SEARCH-4: tenant B's own personnel record, carrying tenant A's `E-7001` AND the same name
    // as tenant A's accountant. Both facts land in the one index, and the TENANT predicate — applied
    // against the authoritative `hr_db` row — is what has to keep them apart. The name is identical on
    // purpose: an isolation test that used a unique name could pass for the wrong reason.
    await directoryEmployee('directory.tenant-b', tenantBId, {
      employeeCode: 'E-7001',
      firstName: 'مهسا',
      lastName: 'رضایی',
      unitCode: 'FIN',
      unitName: 'واحد مالی',
      positionCode: 'ACC',
      positionTitle: 'کارشناس حسابداری',
    });

    // Platform sources are projected by the platform indexer; the HR rows were projected by their
    // own source's entry point above.
    await indexer.rebuildAll();
  });

  afterAll(async () => {
    // 1. The provider double goes down first, so a run that failed halfway cannot leave a
    //    listening server behind for the next suite in the process.
    await new Promise<void>((resolve) => {
      embeddingServer.close(() => resolve());
    });

    // 2. Projection rows next: they hold NO foreign key to the business rows, so deleting the
    //    latter first would leave orphans in a table the platform owns.
    await core.searchDocument.deleteMany({ where: { tenantId: { in: [tenantId, tenantBId] } } });

    // 3. Business rows, children before parents.
    await core.ticket.deleteMany({ where: { id: { in: created.ticketIds } } });
    await hr.leaveRequest.deleteMany({ where: { id: { in: created.leaveRequestIds } } });
    // The mission rows are children-before-parents too: selections reference the request AND the
    // catalogue, and every one of those foreign keys is ON DELETE RESTRICT.
    await hr.missionRequestOptionSelection.deleteMany({
      where: { id: { in: created.missionSelectionIds } },
    });
    await hr.missionRequest.deleteMany({ where: { id: { in: created.missionRequestIds } } });
    await hr.missionOption.deleteMany({ where: { id: { in: created.missionOptionIds } } });
    await hr.missionOptionGroup.deleteMany({
      where: { id: { in: created.missionOptionGroupIds } },
    });
    // PHASE HR-SEARCH-3: the attendance rows (and the policies the visibility block writes) go before the
    // employees, because `Attendance_tenant_employee_fkey` is ON DELETE RESTRICT.
    await hr.attendanceVisibilityPolicy.deleteMany({
      where: { tenantId: { in: [tenantId, tenantBId] } },
    });
    await hr.attendance.deleteMany({ where: { id: { in: created.attendanceIds } } });
    await hr.employmentRecord.deleteMany({ where: { employeeId: { in: created.employeeIds } } });
    // PHASE HR-SEARCH-4: the personal profiles go before the personnel records, because
    // `EmployeeProfile_employee_id_fkey` is ON DELETE RESTRICT — the same children-first order the
    // attendance rows already use.
    await hr.employeeProfile.deleteMany({
      where: { tenantId: { in: [tenantId, tenantBId] } },
    });
    await hr.employee.deleteMany({ where: { id: { in: created.employeeIds } } });
    await hr.leaveType.deleteMany({ where: { id: { in: created.leaveTypeIds } } });
    await hr.position.deleteMany({ where: { id: { in: created.positionIds } } });
    await hr.organizationUnit.deleteMany({ where: { id: { in: created.unitIds } } });

    // 4. The HR enrollment this suite created for its OWN tenants — the rows
    //    `ensureHrReportingTestProvisioning` wrote — then identity and the tenants themselves.
    const registration = await core.moduleRegistration.findUnique({ where: { moduleId: 'hr' } });
    if (registration) {
      const features = await core.moduleFeature.findMany({
        where: { moduleId: 'hr' },
        select: { id: true },
      });
      await core.moduleFeatureGrant.deleteMany({
        where: {
          featureRowId: { in: features.map((feature) => feature.id) },
          tenantId: { in: [tenantId, tenantBId] },
        },
      });
      await core.moduleRegistrationTenant.deleteMany({
        where: { registrationId: registration.id, tenantId: { in: [tenantId, tenantBId] } },
      });
    }

    await core.auditLog.deleteMany({ where: { userId: { in: createdUserIds } } });
    await core.userRole.deleteMany({ where: { userId: { in: createdUserIds } } });
    await core.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await core.tenant.deleteMany({ where: { id: { in: [tenantId, tenantBId] } } });

    await app.close();
  });

  // ---------------------------------------------------------------------------------------------
  // MEASUREMENT. Every case runs ONCE, over real HTTP, against the real cluster; the metrics below
  // read the recorded outcomes and never re-query, so a table cannot disagree with the assertions.
  // ---------------------------------------------------------------------------------------------

  /** Case id → the fixture keys the response carried, best first. */
  const observed = new Map<string, string[]>();
  /** Case id → the highest RAW similarity the vector arm produced, BEFORE the admission floor. */
  const rawTopSimilarity = new Map<string, number | null>();
  /**
   * PHASE HR-SEARCH-5: case id → the highest RAW similarity the vector arm produced for the
   * EMPLOYEE DIRECTORY's own candidates, BEFORE the admission floor and before any relevance decision.
   *
   * This is the number that makes the phase's central claim falsifiable. If a compensation query's raw
   * offer from the directory sits ABOVE the floor, then the floor did not remove the card and the source's
   * own refusal did — which is the whole design. `null` (no directory candidate at all) would mean the
   * query was never a retrieval question in the first place, and the assertions below say so instead of
   * quietly passing on a different reason.
   */
  const rawSourceTopSimilarity = new Map<string, number | null>();

  /** The top score among the candidates one predicate selects, or `null` when it selects none. */
  const maxSourceSimilarity = (
    candidates: ReadonlyArray<{ readonly sourceKey: string; readonly score: number }>,
    matches: (candidate: { readonly sourceKey: string }) => boolean
  ): number | null => {
    const scores = candidates.filter((candidate) => matches(candidate)).map((hit) => hit.score);

    return scores.length === 0 ? null : Math.max(...scores);
  };
  /** Case id → the sources the response exposed (`sourceKey` or `sourceType`), for the bans. */
  const exposedSources = new Map<string, string[]>();
  /** Case id → the envelope's own mode/degraded, so degradation is a measured fact. */
  const envelopes = new Map<string, { mode: string; degraded: boolean }>();

  const fixtureKeysOf = (body: SearchBody): string[] =>
    body.results
      .map((hit) => fixtureByRow.get(rowKey(hit.sourceKey, hit.sourceType, hit.sourceId)))
      .filter((key): key is string => key !== undefined);

  beforeAll(async () => {
    for (const testCase of [...ALL_RECORD_EVAL_CASES, ...RECORD_RELEVANCE_EVAL_CASES]) {
      const body = await bodyOf(testCase.query, { limit: 5 });
      observed.set(testCase.id, fixtureKeysOf(body));
      exposedSources.set(
        testCase.id,
        body.results.map((hit) => hit.sourceKey ?? hit.sourceType)
      );
      envelopes.set(testCase.id, { mode: body.mode, degraded: body.degraded });

      // The RAW arm output, measured with the SAME vector the service embedded — the service
      // embeds the NORMALIZED query, and `deterministicVector` is a pure function of its input, so
      // this is the arm's own number rather than a reconstruction of it. It is read BEFORE the
      // floor, which is what makes the floor's margin a measurement instead of a claim.
      const vector = deterministicVector(normalizeForQuery(testCase.query));
      const candidates = await repository.semanticCandidates(vector, tenantId);
      rawTopSimilarity.set(
        testCase.id,
        candidates.length === 0
          ? null
          : Math.max(...candidates.map((candidate: { score: number }) => candidate.score))
      );

      // PHASE HR-SEARCH-5: and the same number for the DIRECTORY candidates on their own. The
      // relevance phase claims that a refused source's card is removed by the SOURCE'S DECISION
      // rather than by retrieval — and that claim is only falsifiable if the raw arm's own offer
      // for that source is recorded. `null` means this source had no candidate at all, which is a
      // different finding and is asserted as such.
      rawSourceTopSimilarity.set(
        testCase.id,
        maxSourceSimilarity(
          candidates,
          (candidate) => candidate.sourceKey === RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY
        )
      );
    }
  });

  const retrievalCases = (split: EvalSplit) =>
    ALL_RECORD_EVAL_CASES.filter(
      (testCase) => !testCase.expectEmpty && testCase.split === split && !testCase.requiresProvider
    );

  const providerCases = () => ALL_RECORD_EVAL_CASES.filter((testCase) => testCase.requiresProvider);

  /** Cases a MEASUREMENT showed failing for a reason outside this phase, still scored. */
  const limitedCases = () =>
    ALL_RECORD_EVAL_CASES.filter((testCase) => testCase.knownLimitation !== undefined);

  const emptyCases = (split: EvalSplit) =>
    ALL_RECORD_EVAL_CASES.filter((testCase) => testCase.expectEmpty && testCase.split === split);

  const outcomesFor = (cases: readonly RecordEvalCase[]): CaseOutcome[] =>
    cases.map((testCase) => ({
      id: testCase.id,
      expected: testCase.expected.map((expectation) => expectation.fixture),
      actual: observed.get(testCase.id) ?? [],
    }));

  const gradedFor = (cases: readonly RecordEvalCase[]): GradedOutcome[] =>
    cases.map((testCase) => ({
      id: testCase.id,
      grades: new Map(
        testCase.expected.map((expectation) => [expectation.fixture, expectation.grade])
      ),
      actual: observed.get(testCase.id) ?? [],
    }));

  // ---------------------------------------------------------------------------------------------
  // THE ASSERTIONS. Each one names the property it defends, because a bare `toBe` in a quality
  // suite is the kind of line that gets deleted by the next person rather than repaired.
  // ---------------------------------------------------------------------------------------------

  it('materialises every fixture the dataset names, in the real projection table', async () => {
    expect(fixtureByRow.size).toBe(RECORD_EVAL_FIXTURE_KEYS.length);

    // Keyed by the rows THIS run created, not by `tenantId`: a platform source's projection row
    // carries no tenant column (its authorization is re-read from the authoritative row at query
    // time), so a tenant-scoped query would report the ticket missing while it is perfectly
    // searchable — which is exactly what the first run of this suite reported.
    const rows = await core.searchDocument.findMany({
      where: { sourceId: { in: [...fixtureRows.values()].map((row) => row.sourceId) } },
      select: { sourceKey: true, sourceType: true, sourceId: true },
    });
    const projected = new Set(
      rows.map((row) => rowKey(row.sourceKey, row.sourceType, row.sourceId))
    );

    const missing = [...fixtureRows.entries()]
      .filter(([, row]) => !projected.has(rowKey(row.sourceKey, row.sourceType, row.sourceId)))
      .map(([key]) => key);

    // The failure message carries the evidence, so a red test names the rows that were there
    // instead of only the key that was not.
    expect({
      missing,
      projected: [...projected].sort(),
      wanted: [...fixtureRows.entries()]
        .map(([key, row]) => `${key} → ${rowKey(row.sourceKey, row.sourceType, row.sourceId)}`)
        .sort(),
    }).toEqual({ missing: [], projected: expect.anything(), wanted: expect.anything() });
  });

  it('answers every deterministic retrieval case with an acceptable row in FIRST place', async () => {
    const misses: string[] = [];

    for (const testCase of [...retrievalCases('calibration'), ...retrievalCases('holdout')]) {
      // A case with a recorded, unrepaired defect is scored but not asserted here; see
      // `knownLimitation` in the dataset and the MEASURED LIMITATIONS report below.
      if (testCase.knownLimitation !== undefined) continue;

      const actual = observed.get(testCase.id) ?? [];
      const acceptable = testCase.expected.map((expectation) => expectation.fixture);

      if (actual.length === 0 || !acceptable.includes(actual[0])) {
        misses.push(
          `${testCase.id} [${testCase.kind}/${testCase.split}] «${testCase.query}» ` +
            `expected first ∈ {${acceptable.join(', ')}} but got [${actual.join(', ') || 'nothing'}]`
        );
      }
    }

    expect(misses).toEqual([]);
  });

  it('returns BOTH rows of an employee named by code, and prefers neither', async () => {
    // `E-1042` holds an annual and an hourly request. The identifier is a RANKING input, not a
    // lookup key: a system that returned only the first row it saw would pass a "found it" test
    // and fail a user who wanted the other one. Which of the two lands first is a TIE — measured
    // across two runs in both orders — so it is asserted as "both present", never as "a first".
    const actual = observed.get('rec-exact-id-01') ?? [];

    expect(actual.slice(0, 2).sort()).toEqual(['leave.annual.pending.a', 'leave.hourly.approved']);
  });

  // ---------------------------------------------------------------------------------------------
  // PHASE IDENTIFIER-QUERY: the regression set for an exact identifier inside a natural-language
  // query. Every assertion runs over real HTTP against the real cluster, and the rows are named by
  // FIXTURE KEY so a failure reads as a user-visible outcome rather than an id.
  //
  // THE DEFECT IT REPLACES, MEASURED: `plainto_tsquery('simple', 'کد پرسنلی e 1042')` is
  // `'کد' & 'پرسنلی' & 'e' & '1042'`, and no document contains «کد» or «پرسنلی»; the vector arm gave
  // 0.2657, under the 0.35 floor. The fix is an additional LEXICAL path (`identifierCandidates`),
  // so the tests below assert `matchedBy.lexical` — a semantic hit would mean the case is passing for
  // the wrong reason, on a model this environment cannot verify.
  // ---------------------------------------------------------------------------------------------
  describe('an exact identifier inside a natural-language query', () => {
    /** The two rows that carry `E-1042`: one annual, one hourly, same employee. */
    const codeRowIds = () =>
      ['leave.annual.pending.a', 'leave.hourly.approved'].map((key) => {
        const row = fixtureRows.get(key);
        if (!row) throw new Error(`Fixture ${key} was never registered`);

        return row.sourceId;
      });

    const sourceIdsOf = (body: SearchBody) => body.results.map((hit) => hit.sourceId);

    it('«E-1042» on its own finds both rows, lexically', async () => {
      const body = await bodyOf('E-1042', { limit: 5 });
      const hits = body.results.filter((hit) => codeRowIds().includes(hit.sourceId));

      expect(hits.map((hit) => hit.sourceId).sort()).toEqual([...codeRowIds()].sort());
      expect(hits.every((hit) => hit.matchedBy.lexical)).toBe(true);
    });

    it('«کد پرسنلی E-1042» finds both rows — and the LEXICAL arm is what finds them', async () => {
      const query = 'کد پرسنلی E-1042';

      // (a) THE DEFECT, measured on the same index: the general token arm still has nothing, because
      //     «کد» and «پرسنلی» are in no document. This is asserted rather than assumed, so the test
      //     cannot start passing for a reason nobody looked at.
      const tokenArm = await repository.lexicalCandidates(normalizeForQuery(query), tenantId);
      expect(
        tokenArm.map((candidate) => candidate.sourceId).filter((id) => codeRowIds().includes(id))
      ).toEqual([]);

      // (b) THE FIX at the arm boundary: the identifier path returns exactly that employee's rows.
      const identifierArm = await repository.identifierCandidates(['e 1042'], tenantId);
      expect(identifierArm.map((candidate) => candidate.sourceId).sort()).toEqual(
        [...codeRowIds()].sort()
      );

      // (c) Over HTTP: both rows arrive, each reported as LEXICAL evidence, and at the TOP of the
      //     panel — an exact code outranks the unrelated neighbours the vector arm offers.
      const body = await bodyOf(query, { limit: 5 });
      const hits = body.results.filter((hit) => codeRowIds().includes(hit.sourceId));

      expect(hits.map((hit) => hit.sourceId).sort()).toEqual([...codeRowIds()].sort());
      expect(hits.map((hit) => hit.matchedBy.lexical)).toEqual([true, true]);
      expect(codeRowIds()).toContain(body.results[0].sourceId);
    });

    it('«کد کارمند E-1042» — a different describing word, the same code — finds both rows', async () => {
      const body = await bodyOf('کد کارمند E-1042', { limit: 5 });

      expect(
        sourceIdsOf(body)
          .filter((id) => codeRowIds().includes(id))
          .sort()
      ).toEqual([...codeRowIds()].sort());
    });

    it('«E-1042 درخواست مرخصی» — the code FIRST — keeps the identifier available', async () => {
      const body = await bodyOf('E-1042 درخواست مرخصی', { limit: 5 });

      expect(
        sourceIdsOf(body)
          .filter((id) => codeRowIds().includes(id))
          .sort()
      ).toEqual([...codeRowIds()].sort());
    });

    it('every supported spelling of the code finds the same rows', async () => {
      // The variants `query-identifiers.ts` canonicalises, end to end: ASCII case, dot separator, the
      // spaces people type around a dash, the Unicode hyphen, and Persian-Indic digits.
      const variants = ['e-1042', 'E.1042', 'E – 1042', 'E\u20101042', 'E-۱۰۴۲'];

      for (const variant of variants) {
        const body = await bodyOf(`کد پرسنلی ${variant}`, { limit: 5 });
        const found = sourceIdsOf(body).filter((id) => codeRowIds().includes(id));

        expect({ variant, found: found.sort() }).toEqual({
          variant,
          found: [...codeRowIds()].sort(),
        });
      }
    });

    it('«کد پرسنلی E-9999» produces NO exact match: a code that exists nowhere stays silent', async () => {
      // WHAT IS ASSERTED, AND WHY IT IS NOT "the panel is empty". The identifier arm's guarantee is
      // that no row carries LEXICAL evidence for a code that exists nowhere. Since PHASE
      // IDENTIFIER-HARDENING the HR namespace is also constrained, so no LEAVE row can appear here at
      // all — that is asserted in the next describe, where it is the subject. What may still appear is
      // a candidate from a namespace that never declared `hr-code` (the ticket whose text quotes a
      // neighbouring code), which is the documented "other domains keep working" behaviour rather
      // than this path's.
      const body = await bodyOf('کد پرسنلی E-9999', { limit: 5 });

      expect(
        body.results.filter((hit) => hit.matchedBy.lexical).map((hit) => hit.sourceId)
      ).toEqual([]);
      expect((await bodyOf('E-9999', { limit: 5 })).results).toEqual([]);
    });

    it('«E-10420» reaches ITS OWN row and never «E-1042»: exact, not substring', async () => {
      // THE SUBSTRING CONTROL, in both directions. The index holds a ticket whose text carries
      // `E-10420`; the phrase query for it is `'e' <-> '10420'`, a different lexeme from `'1042'`.
      // Without this fixture the assertion would be about an empty index and prove nothing.
      const body = await bodyOf('E-10420', { limit: 5 });
      const nearMiss = body.results.find((hit) => hit.sourceId === nearMissTicketId);

      // It finds its OWN row, lexically — the arm is not merely refusing everything.
      expect(nearMiss?.matchedBy.lexical).toBe(true);
      // And no row of the other employee is offered as an exact match.
      expect(
        codeRowIds().filter((id) =>
          body.results.some((hit) => hit.sourceId === id && hit.matchedBy.lexical)
        )
      ).toEqual([]);

      // The direction that matters for the defect: the code query never offers the near miss as an
      // exact match either. (It may still surface it through the semantic arm — see the note above.)
      const code = await bodyOf('کد پرسنلی E-1042', { limit: 5 });
      expect(
        code.results.some((hit) => hit.sourceId === nearMissTicketId && hit.matchedBy.lexical)
      ).toBe(false);
    });

    it('«1042» is not silently promoted to «E-1042»: no identifier path runs for digits alone', async () => {
      // What is asserted is the MECHANISM, not a preference: the digits extract nothing
      // (`extractQueryIdentifiers('1042')` is empty, unit-tested), so the response can only contain
      // what the plain token arm returned. A query of digits must not become an exact-code lookup.
      const body = await bodyOf('1042', { limit: 5 });
      const tokenArm = await repository.lexicalCandidates(normalizeForQuery('1042'), tenantId);

      expect(sourceIdsOf(body).sort()).toEqual(
        tokenArm
          .map((candidate) => candidate.sourceId)
          .sort()
          .slice(0, body.results.length)
      );
    });

    it('«کد پرسنلی» alone retrieves nothing: describing words are not an identifier', async () => {
      const body = await bodyOf('کد پرسنلی', { limit: 5 });

      expect(body.results).toEqual([]);
    });

    it('a malformed or absent code produces no misleading exact match', async () => {
      // Well-formed as an HR code, present nowhere; and a fragment the parser refuses outright. Both
      // must leave the identifier arm with NOTHING — no lexical evidence, in either case.
      for (const query of ['کد پرسنلی E-77-88', 'کد پرسنلی E-', 'کد پرسنلی E 1042']) {
        const body = await bodyOf(query, { limit: 5 });

        expect({
          query,
          exact: body.results.filter((hit) => hit.matchedBy.lexical).map((hit) => hit.sourceId),
        }).toEqual({ query, exact: [] });
      }
    });

    it('a caller without HR visibility cannot discover the record through the identifier', async () => {
      // Same query, same code, an authenticated user in the same tenant with no roles and no linked
      // personnel record: HR's own visibility rule opens no scope, so the adapter answers no entry.
      const body = await bodyOf('کد پرسنلی E-1042', { limit: 5 }, unauthorizedActorId);

      expect(body.results).toEqual([]);
      // The ENVELOPE must not leak either — not the count, not `hasMore`, not a facet.
      expect(body.count).toBe(0);
      expect(body.hasMore).toBe(false);
      expect(body.sourceCounts).toEqual({});
      // And not through pagination, the other place a hidden row shows up as arithmetic.
      const paged = await bodyOf('کد پرسنلی E-1042', { limit: 1, offset: 0 }, unauthorizedActorId);
      expect(paged.results).toEqual([]);
      expect(paged.hasMore).toBe(false);
    });

    it('a different tenant with the SAME employee code cannot reach the first tenant record', async () => {
      // Two tenancies both own `E-1042`. B's actor holds the same ADMIN role, so anything that leaked
      // here would be a TENANT bug rather than a permission one.
      const body = await bodyOf('کد پرسنلی E-1042', { limit: 5 }, actorBId);
      const ids = sourceIdsOf(body);

      expect(ids.sort()).toEqual(
        [tenantBLeaveRequestId, tenantBMissionRequestId, tenantBAttendanceId].sort()
      );
      // THE ASSERTION THAT MATTERS, unchanged: none of tenant A's rows may appear. Tenant B's
      // employee owns THREE records for this code now — a leave request, a mission request and an
      // attendance record (PHASE HR-SEARCH-3) — so "exactly one id" would have been an assertion about
      // the fixture count rather than about the tenant predicate.
      expect(ids.filter((id) => codeRowIds().includes(id))).toEqual([]);
      // The envelope counts what THIS caller may see, so it cannot describe the other tenant's rows.
      // `sourceCounts` is keyed by SOURCE TYPE (an EXTERNAL source's key never appears there), which
      // is exactly why it cannot name `hr.leave-request` either.
      expect(body.count).toBe(3);
      expect(body.sourceCounts).toEqual({ EXTERNAL: 3 });

      // And the other direction: tenant A's actor never sees ANY of tenant B's rows.
      const tenantA = await bodyOf('کد پرسنلی E-1042', { limit: 5 });
      expect(sourceIdsOf(tenantA)).not.toContain(tenantBLeaveRequestId);
      expect(sourceIdsOf(tenantA)).not.toContain(tenantBMissionRequestId);
    });

    it('a disabled HR leave feature suppresses the source, and the identifier finds nothing', async () => {
      // THE ENTITLEMENT GATE, at the identifier path. Disabling is deleting the very row the platform's
      // `ENTITLEMENT_PORT` reads (a `ModuleFeatureGrant` row's presence IS the grant), and it is put
      // back in `finally` so a failure here cannot poison the rest of the run.
      const registration = await core.moduleRegistration.findUnique({ where: { moduleId: 'hr' } });
      if (!registration) throw new Error('hr module registration missing');
      const feature = await core.moduleFeature.findUnique({
        where: { moduleId_featureId: { moduleId: 'hr', featureId: 'leave' } },
      });
      if (!feature) throw new Error('hr/leave feature missing');

      const removed = await core.moduleFeatureGrant.delete({
        where: { featureRowId_tenantId: { featureRowId: feature.id, tenantId } },
      });

      try {
        const body = await bodyOf('کد پرسنلی E-1042', { limit: 5 });

        // No leave row, and no facet entry describing a source the tenancy does not hold.
        expect(sourceIdsOf(body).filter((id) => codeRowIds().includes(id))).toEqual([]);
        expect(body.sourceCounts.EXTERNAL).toBeUndefined();
      } finally {
        await core.moduleFeatureGrant.create({ data: removed });
      }

      // Restored, the same query works again — the suppression was the gate, not the fix.
      const restored = await bodyOf('کد پرسنلی E-1042', { limit: 5 });
      expect(
        sourceIdsOf(restored)
          .filter((id) => codeRowIds().includes(id))
          .sort()
      ).toEqual([...codeRowIds()].sort());
    });
  });

  // ---------------------------------------------------------------------------------------------
  // PHASE IDENTIFIER-HARDENING (1 of 2): A RECOGNISED CODE CONSTRAINS ITS OWN SOURCE DOMAIN.
  //
  // THE DEFECT THESE TESTS REPLACE, MEASURED ON THIS CORPUS before the constraint existed:
  //
  //   «E-9999 مرخصی استحقاقی»  →  4 results:
  //       leave.annual.pending.b, leave.annual.pending.a, leave.hourly.approved, leave.unpaid.rejected
  //     every one of them `{ lexical: false, semantic: true }`
  //
  // No row carries `E-9999`. The identifier arm correctly returned nothing, so the whole panel was the
  // VECTOR arm's nearest neighbours — four other employees' leave requests, admitted because the query
  // shares the corpus's leave vocabulary and each scored well above `MIN_SEMANTIC_RESULT_SIMILARITY`.
  //
  // The fix is `SearchService.applyIdentifierConstraint` + the declaration HR puts on its descriptor
  // (`identifierFormats: ['hr-code']`), and the first test measures BOTH halves: the arm still likes
  // those rows, and they no longer arrive.
  // ---------------------------------------------------------------------------------------------
  describe('a recognised identifier constrains its own source domain', () => {
    const leaveRowIds = () =>
      [...fixtureRows.entries()]
        .filter(([, row]) => row.sourceKey === HR_LEAVE_SEARCH_SOURCE_KEY)
        .map(([, row]) => row.sourceId);

    const idsOf = (body: SearchBody) => body.results.map((hit) => hit.sourceId);

    const leaveHitsIn = (body: SearchBody) =>
      idsOf(body).filter((id) => leaveRowIds().includes(id));

    it('«E-9999 مرخصی استحقاقی» returns NO leave record — the four strangers are gone', async () => {
      // (a) THE ARM STILL LIKES THEM. Read straight from the repository with the same vector the
      //     service embeds, so "the floor does not save us" is a measurement rather than a claim.
      const vector = deterministicVector(normalizeForQuery('E-9999 مرخصی استحقاقی'));
      const candidates = await repository.semanticCandidates(vector, tenantId);
      const liked = candidates.filter(
        (candidate: { score: number; sourceType: string }) =>
          candidate.sourceType === 'EXTERNAL' && candidate.score >= MIN_SEMANTIC_RESULT_SIMILARITY
      );
      expect(liked.length).toBeGreaterThan(0);

      // (b) THEY DO NOT ARRIVE. Not as a title, not as a snippet, not as a facet entry.
      const body = await bodyOf('E-9999 مرخصی استحقاقی', { limit: 10 });
      expect(leaveHitsIn(body)).toEqual([]);
      expect(body.sourceCounts.EXTERNAL).toBeUndefined();
    });

    it('«کد پرسنلی E-9999» returns no leave record either — describing words change nothing', async () => {
      const body = await bodyOf('کد پرسنلی E-9999', { limit: 10 });

      expect(leaveHitsIn(body)).toEqual([]);
      // And no LEXICAL evidence for a code that exists nowhere, which was already true before.
      expect(
        body.results.filter((hit) => hit.matchedBy.lexical && hit.sourceType === 'EXTERNAL')
      ).toEqual([]);
    });

    it('the constraint is NOT global: another namespace is served exactly as before', async () => {
      // `E-10420` is a code that no employee has, and this query ALSO matches a ticket lexically
      // («کد» + «e» + «10420» are all in that ticket's text). The HR namespace is constrained; the
      // TICKET namespace is not — because TICKET never declared `hr-code`, and because a ticket
      // quoting an employee code is a legitimate answer for that code.
      const nearMissId = fixtureRows.get('ticket.near-miss.code')?.sourceId;
      const body = await bodyOf('E-10420 کد', { limit: 10 });

      expect(idsOf(body)).toContain(nearMissId);
      expect(leaveHitsIn(body)).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // PHASE IDENTIFIER-HARDENING (2 of 2): SEPARATOR-FREE CODES, AGAINST A REAL CORPUS.
  //
  // `AB12` is a valid personnel number under the owner contract and was unreachable before this phase
  // (the scanner required a separator). Now it is recognised — as the whole query, or after a cue —
  // matched by `phraseto_tsquery('simple', 'ab12')`, and `AB120` remains a DIFFERENT token.
  // ---------------------------------------------------------------------------------------------
  describe('separator-free employee codes', () => {
    const rowIdOf = (key: string) => {
      const row = fixtureRows.get(key);
      if (!row) throw new Error(`Fixture ${key} was never registered`);

      return row.sourceId;
    };

    it('«AB12» finds its row LEXICALLY and never the longer «AB120»', async () => {
      const body = await bodyOf('AB12', { limit: 10 });
      const hit = body.results.find(
        (result) => result.sourceId === rowIdOf('leave.contiguous.code')
      );

      expect(hit).toBeDefined();
      expect(hit?.matchedBy.lexical).toBe(true);
      expect(body.results.map((result) => result.sourceId)).not.toContain(
        rowIdOf('leave.near-miss.contiguous')
      );
    });

    it('«کد پرسنلی AB12» finds it through the IDENTIFIER arm, not the token arm', async () => {
      const codeRowId = rowIdOf('leave.contiguous.code');
      const query = 'کد پرسنلی AB12';

      // (a) the general arm has nothing: no document contains «کد» or «پرسنلی» together with `ab12`.
      const tokenArm = await repository.lexicalCandidates(normalizeForQuery(query), tenantId);
      expect(tokenArm.map((candidate) => candidate.sourceId)).not.toContain(codeRowId);

      // (b) the identifier arm has exactly one token, and it reaches the row.
      const identifierArm = await repository.identifierCandidates(['ab12'], tenantId);
      expect(identifierArm.map((candidate) => candidate.sourceId)).toContain(codeRowId);

      // (c) over HTTP the row arrives as LEXICAL evidence.
      const body = await bodyOf(query, { limit: 10 });
      const hit = body.results.find((result) => result.sourceId === codeRowId);

      expect(hit?.matchedBy.lexical).toBe(true);
    });

    it('case and Persian digits reach the same row', async () => {
      for (const variant of ['کد پرسنلی ab12', 'کد پرسنلی AB۱۲', 'AB12']) {
        const body = await bodyOf(variant, { limit: 10 });

        expect({
          variant,
          found: body.results.some(
            (result) => result.sourceId === rowIdOf('leave.contiguous.code')
          ),
        }).toEqual({ variant, found: true });
      }
    });

    it('«AB120» reaches ITS row, and the shorter code never reaches it', async () => {
      // Both directions, because a substring match would pass one of them.
      const longer = await bodyOf('AB120', { limit: 10 });
      expect(longer.results.map((result) => result.sourceId)).toContain(
        rowIdOf('leave.near-miss.contiguous')
      );
      expect(longer.results.map((result) => result.sourceId)).not.toContain(
        rowIdOf('leave.contiguous.code')
      );

      const shorter = await bodyOf('AB12', { limit: 10 });
      expect(shorter.results.map((result) => result.sourceId)).not.toContain(
        rowIdOf('leave.near-miss.contiguous')
      );
    });

    it('«AB99» — a valid shape that exists nowhere — substitutes nobody', async () => {
      // The code owns the HR namespace and finds nothing there, so silence in that namespace instead
      // of "the nearest leave request", which is what the same query returned before the constraint.
      expect((await bodyOf('AB99', { limit: 10 })).results).toEqual([]);

      const wrapped = await bodyOf('کد پرسنلی AB99', { limit: 10 });
      expect(
        wrapped.results
          .map((result) => result.sourceId)
          .filter((id) => id === rowIdOf('leave.contiguous.code'))
      ).toEqual([]);
    });

    it('«Office365» — code-shaped, and not a code — invents no row', async () => {
      // The whole query IS the token, so the ambiguity rule reads it as a code. The consequence is
      // bounded to the HR namespace: nothing there carries it, and no row is fabricated.
      const body = await bodyOf('Office365', { limit: 10 });

      expect(
        body.results.filter(
          (result) => result.matchedBy.lexical && result.sourceType === 'EXTERNAL'
        )
      ).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE TICKET HALF OF THE SAME RULE: the tracking-number format constrains the TICKET namespace,
  // because `Ticket.trackingNumber` is what the projection indexes.
  // ---------------------------------------------------------------------------------------------
  describe('ticket tracking numbers', () => {
    it('a number that EXISTS finds its own ticket, lexically', async () => {
      const ticketRow = fixtureRows.get('ticket.purchase.invoice');
      if (!ticketRow) throw new Error('Fixture ticket.purchase.invoice was never registered');

      const body = await bodyOf(purchaseTrackingNumber, { limit: 10 });
      const hit = body.results.find((result) => result.sourceId === ticketRow.sourceId);

      expect(hit).toBeDefined();
      expect(hit?.matchedBy.lexical).toBe(true);
    });

    it('a number that exists NOWHERE returns no ticket — never a neighbour of similar shape', async () => {
      const body = await bodyOf('TK-AAAAAAAAAA', { limit: 10 });

      expect(
        body.results.filter((result) => result.sourceType === RECORD_EVAL_TICKET_SOURCE)
      ).toEqual([]);
    });
  });

  it('keeps a platform source healthy and reachable through the new floor', async () => {
    // The control against an over-eager floor. If a future threshold starts eating genuine
    // results, this is the test that says so — and it says so for a source the floor has no
    // business touching, because the row is found lexically.
    for (const caseId of ['rec-cross-source-01', 'rec-cross-source-02']) {
      const actual = observed.get(caseId) ?? [];
      expect({ caseId, first: actual[0] }).toEqual({
        caseId,
        first: 'ticket.purchase.invoice',
      });
    }
  });

  it('is SILENT for every unrelated query, and exposes none of the banned sources', async () => {
    const falsePositives: string[] = [];

    for (const testCase of [...emptyCases('calibration'), ...emptyCases('holdout')]) {
      const actual = observed.get(testCase.id) ?? [];
      const exposed = exposedSources.get(testCase.id) ?? [];
      const banned = (testCase.forbiddenExposure ?? []).filter((source) =>
        exposed.includes(source)
      );

      if (actual.length > 0 || banned.length > 0) {
        falsePositives.push(
          `${testCase.id} «${testCase.query}» returned [${actual.join(', ') || 'nothing'}] ` +
            `(banned sources exposed: ${banned.join(', ') || 'none'})`
        );
      }
    }

    expect(falsePositives).toEqual([]);

    // And the silence must be the FLOOR's doing, not a degraded arm: every one of these queries
    // ran with the vector arm UP. A suite that passed because the provider was missing would
    // prove nothing at all about admission.
    for (const testCase of [...emptyCases('calibration'), ...emptyCases('holdout')]) {
      expect({ id: testCase.id, envelope: envelopes.get(testCase.id) }).toEqual({
        id: testCase.id,
        envelope: { mode: 'HYBRID', degraded: false },
      });
    }
  });

  /**
   * PHASE HR-SEARCH-5: A SOURCE THAT REFUSED A QUERY, measured end to end over real HTTP.
   *
   * THE TWO HALVES THAT MAKE THIS A MEASUREMENT RATHER THAN A CLAIM. For a refused query the response must
   * carry no card from that source — and the registry must be the reason, asked the same question the search
   * asks. For a control the response must STILL carry one, because a relevance rule that refuses a
   * people-discovery query has traded one defect for a worse one.
   *
   * AND THE MEASUREMENT THAT KILLS THE OBVIOUS WRONG EXPLANATION. The case this phase was opened for had its
   * nearest neighbour ABOVE the admission floor, so the floor is not what removed the card. That is asserted
   * on the case itself, from the RAW vector arm's own offer for this source, because "the floor could have
   * done it" is exactly the alternative a reviewer should demand be excluded.
   */
  it('measures every relevance case: a refused source contributes nothing, and the controls still answer', () => {
    const lines: string[] = [];
    const wrong: string[] = [];

    for (const testCase of RECORD_RELEVANCE_EVAL_CASES) {
      const exposed = exposedSources.get(testCase.id) ?? [];
      const refused = searchSources
        .suppressIrrelevant(normalizeForQuery(testCase.query))
        .has(testCase.sourceKey);
      const raw = rawSourceTopSimilarity.get(testCase.id) ?? null;

      lines.push(
        `${testCase.id.padEnd(34)} ${testCase.expectation.padEnd(10)} ` +
          `card=${exposed.includes(testCase.sourceKey) ? 'YES' : 'no '} ` +
          `refused=${refused ? 'YES' : 'no '} ` +
          `raw=${raw === null ? '  n/a' : raw.toFixed(4)}`
      );

      if (
        testCase.expectation === 'SUPPRESSED' &&
        (exposed.includes(testCase.sourceKey) || !refused)
      ) {
        wrong.push(
          `${testCase.id} «${testCase.query}»: expected NO card from ${testCase.sourceKey} ` +
            `(refused=${refused}, exposed=[${exposed.join(', ') || 'nothing'}])`
        );
      }

      if (testCase.expectation === 'ANSWERED' && !exposed.includes(testCase.sourceKey)) {
        wrong.push(
          `${testCase.id} «${testCase.query}»: expected a card from ${testCase.sourceKey}, ` +
            `got [${exposed.join(', ') || 'nothing'}]`
        );
      }
    }

    console.log(
      `\nSOURCE RELEVANCE (PHASE HR-SEARCH-5, card / registry / raw arm):\n${lines.join('\n')}`
    );

    expect(wrong).toEqual([]);
  });

  it('removes the card ABOVE the floor, so the refusal — not the threshold — is what silenced it', () => {
    const hardest = 'rec-directory-compensation-unit-01';
    const raw = rawSourceTopSimilarity.get(hardest) ?? null;

    // The raw vector arm offered THIS source a candidate above the admission floor: retrieval produced the
    // row, the floor admitted it, and the source's own refusal is what removed it. Anything else — a floor
    // raised to hide a complement of queries, a lowered weight — would have hidden genuine role queries at
    // the same similarity, which is the defect this phase refused to trade for.
    expect({
      case: hardest,
      offered: raw !== null && raw >= MIN_SEMANTIC_RESULT_SIMILARITY,
    }).toEqual({
      case: hardest,
      offered: true,
    });
  });

  /**
   * The frozen REGRESSION targets, one set per split.
   *
   * THEY ARE FLOORS TAKEN FROM THE MEASURED VALUE, and the distinction matters: the RULE this phase
   * changed — the admission floor — was fixed on the calibration half alone. These numbers are not
   * that rule. They are the lock that stops a future change from quietly undoing what was measured:
   * each one is the value this suite measured on its own split, rounded DOWN, and the measured value
   * is printed beside it on every run.
   *
   * THE HOLDOUT FLOORS ARE LOWER, AND THAT GAP IS A FINDING RATHER THAN A CONVENIENCE. The holdout
   * half contains the case this phase could not repair (`rec-exact-id-02`, recorded as a
   * `knownLimitation`) and two narrow lexical queries whose panels also carry the neighbouring leave
   * rows the vector arm legitimately reaches, which is what depresses precision there. Averaging the
   * two halves into one target would have hidden the difference; setting the holdout's floor to the
   * calibration's would have made the suite red for a defect this phase names instead of repairs.
   */
  const RECORD_TARGETS: Record<EvalSplit, Record<string, number>> = {
    calibration: { precisionAt5: 0.7, recallAt5: 0.95, mrr: 0.95, ndcgAt5: 0.9 },
    holdout: { precisionAt5: 0.45, recallAt5: 0.7, mrr: 0.75, ndcgAt5: 0.75 },
  };

  const splits: readonly EvalSplit[] = ['calibration', 'holdout'];

  it('calibrates the admission floor against the score distribution it was measured on', () => {
    const lines: string[] = [];

    for (const testCase of ALL_RECORD_EVAL_CASES) {
      const raw = rawTopSimilarity.get(testCase.id) ?? null;
      lines.push(
        `${testCase.id.padEnd(22)} ${testCase.split.padEnd(11)} ` +
          `raw=${raw === null ? '   n/a' : raw.toFixed(4)}  ` +
          `floor=${MIN_SEMANTIC_RESULT_SIMILARITY.toFixed(2)}  ` +
          `${testCase.expectEmpty ? 'MUST BE BLOCKED' : 'must be admitted'}`
      );
    }

    console.log(`\n${lines.join('\n')}`);

    // (a) Every empty-state case must sit BELOW the floor in the raw arm. This is the fix: the
    //     neighbours the vector index offered are real rows, and the floor is what refuses them.
    const aboveFloor = emptyCases('calibration')
      .concat(emptyCases('holdout'))
      .filter((testCase) => {
        const raw = rawTopSimilarity.get(testCase.id) ?? null;
        return raw !== null && raw >= MIN_SEMANTIC_RESULT_SIMILARITY;
      })
      .map((testCase) => testCase.id);

    expect(aboveFloor).toEqual([]);

    // (b) The semantic-only case, which the deterministic double DOES carry, must sit ABOVE the
    //     floor: a threshold that fixes the empty states by blocking everything is not a fix.
    const semanticOnly = rawTopSimilarity.get('rec-semantic-01');
    expect(semanticOnly).not.toBeNull();
    expect(semanticOnly ?? 0).toBeGreaterThanOrEqual(MIN_SEMANTIC_RESULT_SIMILARITY);
  });

  it('returns no result without evidence: some arm must be responsible for every row', async () => {
    const unevidenced: string[] = [];

    for (const testCase of ALL_RECORD_EVAL_CASES) {
      const body = await bodyOf(testCase.query, { limit: 5 });
      for (const hit of body.results) {
        if (!hit.matchedBy.lexical && !hit.matchedBy.semantic) {
          unevidenced.push(`${testCase.id} → ${hit.sourceKey ?? hit.sourceType}:${hit.sourceId}`);
        }
      }
    }

    expect(unevidenced).toEqual([]);
  });

  it('attributes each result to the arm that actually found it', async () => {
    const lexical = await bodyOf('مرخصی استحقاقی', { limit: 5 });
    expect(lexical.mode).toBe('HYBRID');
    expect(lexical.degraded).toBe(false);
    expect(lexical.results[0]?.matchedBy.lexical).toBe(true);

    // The semantic-only query shares NO token with the corpus: if it is answered at all, the
    // vector arm answered it. Under the deterministic double it IS answered, which proves the
    // RETRIEVAL PATH and says nothing about model quality (see the NOT VERIFIED test below).
    // EITHER annual row is a correct first answer: the two rows carry the same leave type and the
    // same subject words, so the tie between them is broken by recency and carries no meaning.
    const semantic = await bodyOf('تعطیلات سالانه', { limit: 5 });
    const top = semantic.results[0];
    expect(['leave.annual.pending.a', 'leave.annual.pending.b']).toContain(
      fixtureKeysOf(semantic)[0]
    );
    expect({ lexical: top?.matchedBy.lexical, semantic: top?.matchedBy.semantic }).toEqual({
      lexical: false,
      semantic: true,
    });
  });

  it('degrades to lexical retrieval when the provider is down, without losing the right row', async () => {
    embeddingMode = 'FAIL';

    try {
      const lexicalCase = await bodyOf('مرخصی استحقاقی', { limit: 5 });
      expect(lexicalCase.mode).toBe('LEXICAL');
      expect(lexicalCase.degraded).toBe(true);
      expect((await actualForFixtureKeys('مرخصی استحقاقی'))[0]).toMatch(
        /^leave\.annual\.pending\./
      );
      expect(lexicalCase.results.every((hit) => hit.matchedBy.semantic === false)).toBe(true);

      // Degradation must not TURN OFF the empty state: with no vector arm there are no
      // neighbours to refuse, so a nonsense query is empty for the same reason twice over.
      const nonsense = await bodyOf('qqzzxxnomatch', { limit: 5 });
      expect(nonsense.results).toEqual([]);
    } finally {
      embeddingMode = 'NORMAL';
    }
  });

  it('measures every case in the dataset, and prints every defect it did not repair', () => {
    // A dataset case the harness never ran is a silent hole in the report, so it is an assertion
    // rather than a comment: adding a case to the dataset without wiring it must fail here.
    expect(
      ALL_RECORD_EVAL_CASES.filter((testCase) => !observed.has(testCase.id)).map((c) => c.id)
    ).toEqual([]);

    const lines = limitedCases().map(
      (testCase) =>
        `${testCase.id} «${testCase.query}» → ` +
        `[${(observed.get(testCase.id) ?? []).join(', ') || 'nothing'}]\n    ` +
        `${testCase.knownLimitation ?? ''}`
    );

    console.log(
      `\nMEASURED LIMITATIONS (scored in every metric above, not repaired):\n${lines.join('\n')}`
    );

    for (const testCase of limitedCases()) {
      expect((testCase.knownLimitation ?? '').length).toBeGreaterThan(80);
    }
  });

  it('scores the calibration and holdout halves against the frozen targets', () => {
    for (const split of splits) {
      const targets = RECORD_TARGETS[split];
      const cases = retrievalCases(split);
      const outcomes = outcomesFor(cases);
      const graded = gradedFor(cases);

      const lines = [
        `\n[${split}] n=${cases.length} (targets: P@5 ≥ ${targets.precisionAt5}, R@5 ≥ ${targets.recallAt5}, MRR ≥ ${targets.mrr}, nDCG@5 ≥ ${targets.ndcgAt5})`,
        describeMetric('precision@5', precisionAt(5, outcomes)),
        describeMetric('recall@5', recallAt(5, outcomes)),
        describeMetric('mean reciprocal rank', meanReciprocalRank(outcomes)),
        describeMetric('nDCG@5', ndcgAt(5, graded)),
      ];

      // Printed BEFORE the assertions, so a failing target still shows the number that missed it.
      console.log(lines.join('\n'));

      expect(precisionAt(5, outcomes).rate ?? 0).toBeGreaterThanOrEqual(targets.precisionAt5);
      expect(recallAt(5, outcomes).rate ?? 0).toBeGreaterThanOrEqual(targets.recallAt5);
      expect(meanReciprocalRank(outcomes).rate ?? 0).toBeGreaterThanOrEqual(targets.mrr);
      expect(ndcgAt(5, graded).rate ?? 0).toBeGreaterThanOrEqual(targets.ndcgAt5);
    }
  });

  it('reports the provider-dependent cases as NOT VERIFIED rather than as passes', () => {
    const lines = providerCases().map(
      (testCase) =>
        `${testCase.id} «${testCase.query}» → ` +
        `[${(observed.get(testCase.id) ?? []).join(', ') || 'nothing'}] ` +
        'NOT VERIFIED as model quality; the retrieval PATH was exercised only'
    );

    console.log(`\nNOT VERIFIED without a commercial embedding credential:\n${lines.join('\n')}`);

    for (const testCase of providerCases()) {
      // The dataset must SAY why it is unverifiable, and the harness must have recorded an
      // outcome for it. Neither assertion is a claim about quality.
      expect((testCase.requiresProvider ?? '').length).toBeGreaterThan(20);
      expect(observed.has(testCase.id)).toBe(true);
    }
  });

  // ---------------------------------------------------------------------------------------------
  // HR'S SECOND SEARCH SOURCE (PHASE HR-SEARCH-2)
  //
  // Everything below runs over the SAME real HTTP path, the same index and the same actor as the
  // metrics above, and asserts the four properties a second source can fail on its own:
  //   (1) WHAT IT INDEXES — six fields, and the two free-text columns it refuses are unreachable;
  //   (2) THAT IT CAN BE REACHED — the tenant catalogue's own vocabulary, and the employee code;
  //   (3) THAT IT HOLDS ROWS BACK — from a caller with no mission scope, and to that caller's own
  //       records when the scope is narrower;
  //   (4) THAT IT STAYS INSIDE ITS TENANCY — on the very code the other tenant also owns.
  // ---------------------------------------------------------------------------------------------
  describe('the mission search source (hr.mission-request)', () => {
    /**
     * Every `destination` and `description` this run WROTE TO A ROW. None of them is indexed, and
     * they are listed here rather than read back on purpose: the assertion compares the INDEX against
     * what the harness knows it stored.
     */
    const MISSION_PRIVATE_TEXT = [
      'اشتهارد',
      'بازدید فنی خط تولید',
      'پیگیری قرارداد',
      'بازدید از انبار',
      'جلسه با کارفرما',
    ] as const;

    const missionRowIds = () => [missionDailyAId, missionHourlyBId, missionDailyCId];

    it('indexes six fields and no seventh: no destination and no description reaches the index', async () => {
      const rows = await core.searchDocument.findMany({
        where: {
          sourceKey: HR_MISSION_SEARCH_SOURCE_KEY,
          sourceId: { in: [...missionRowIds(), tenantBMissionRequestId] },
        },
        select: { sourceId: true, searchText: true },
      });

      // Four rows, projected by four real `refresh` calls — one per request.
      expect(rows).toHaveLength(4);

      for (const row of rows) {
        // THE POSITIVE HALF, so an empty index cannot pass this test: the allowlist IS there. It is
        // compared through the SAME normalizer the index wrote with, because that is the point of
        // having one — «مأموریت» is stored as «ماموریت» and «E-5001» as `e 5001`, and an assertion
        // that spelled them the way the FIXTURE does would be testing the fixture.
        expect(row.searchText).toContain(normalizeSearchText('مأموریت'));
        // The three employees that own a mission request in this run: `E-5001` (two), `E-3001` (one,
        // the code it also owns a leave row for) and tenant B's `E-1042`. Written as a pattern because
        // the assertion is that the CODE reached the index — which code belongs to which row is the
        // fixtures' business, and any of the three is a legitimate positive here.
        expect(row.searchText).toMatch(/e (5001|3001|1042)/);

        // THE NEGATIVE HALF, field by field: the free text written to the SAME row this run.
        const leaked = MISSION_PRIVATE_TEXT.filter((text) =>
          row.searchText.includes(normalizeSearchText(text))
        );
        expect({ sourceId: row.sourceId, leaked }).toEqual({ sourceId: row.sourceId, leaked: [] });
      }
    });

    it('is reachable by the tenant catalogue vocabulary, and steals nothing from the leave queries', async () => {
      const daily = await bodyOf('مأموریت روزانه', { limit: 5 });
      const dailyKeys = fixtureKeysOf(daily);

      // Both DAILY requests, over real HTTP, through the real floor and the real authorizer.
      expect(dailyKeys).toContain('mission.daily.pending.a');
      expect(dailyKeys).toContain('mission.daily.pending.c');
      expect(dailyKeys[0]).toMatch(/^mission\.daily\.pending\./);

      expect((await actualForFixtureKeys('مأموریت ساعتی'))[0]).toBe('mission.hourly.approved.b');

      // THE CROSS-TALK ASSERTION, in the direction the new source could plausibly break it: the
      // mission rows carry «ساعتی» (a DURATION label) and the leave query is «مرخصی ساعتی», so a
      // source that matched loosely would inject itself into an unrelated panel.
      const leaveHourly = await bodyOf('مرخصی ساعتی', { limit: 5 });

      expect(leaveHourly.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
        HR_MISSION_SEARCH_SOURCE_KEY
      );
      expect(fixtureKeysOf(leaveHourly)[0]).toBe('leave.hourly.approved');
    });

    it('finds one code on TWO sources, and never answers a code the mission source does not carry', async () => {
      // `E-3001` owns a rejected leave request AND a mission request: an answer scoped to one source
      // would be right about one row and silently wrong about the other.
      const shared = await bodyOf('کد پرسنلی E-3001', { limit: 5 });

      expect(fixtureKeysOf(shared)).toContain('mission.daily.pending.c');
      expect(fixtureKeysOf(shared)).toContain('leave.unpaid.rejected');

      // `E-5001` owns exactly two mission requests. The THIRD mission row (`E-3001`) is the nearest
      // neighbour in the same declared namespace and must not appear: the source declares `hr-code`,
      // so when a code is named only the identifier arm may retrieve from it.
      const own = await bodyOf('E-5001', { limit: 5 });
      const ownKeys = fixtureKeysOf(own);

      expect(ownKeys.sort()).toEqual(['mission.daily.pending.a', 'mission.hourly.approved.b']);
      expect(ownKeys).not.toContain('mission.daily.pending.c');
    });

    it('cannot be reached through the destination or the description it refuses to index', async () => {
      for (const query of ['اشتهارد', 'بازدید فنی خط تولید']) {
        const body = await bodyOf(query, { limit: 5 });

        expect({ query, results: fixtureKeysOf(body), hits: body.results.length }).toEqual({
          query,
          results: [],
          hits: 0,
        });
      }
    });

    it('answers a question about the mission REGULATIONS with the mission source, and never with leave', async () => {
      // THE CASE THAT CHANGED SIDES, asserted by SOURCE rather than by emptiness. The dataset carried
      // this query as an empty-state case while mission was not a source; it now names one mission
      // request as a related answer (`rec-mission-regulations-01`, graded 1) after the measured raw
      // similarity rose to 0.3612. What must NOT change is the other half of the original claim: this
      // is a question about missions, so a LEAVE row answering it is a different subject entirely —
      // and that is what this assertion holds, without a floor to hide behind.
      const body = await bodyOf('آیین‌نامه مأموریت شرکت', { limit: 5 });
      const sources = body.results.map((hit) => hit.sourceKey ?? hit.sourceType);

      expect(sources).toEqual([HR_MISSION_SEARCH_SOURCE_KEY]);
      expect(sources).not.toContain(HR_LEAVE_SEARCH_SOURCE_KEY);
    });

    it('is suppressed when the hr/mission feature is not granted, and returns when it is', async () => {
      // THE ENTITLEMENT DECISION, at the NEW source. `requiredFeatureId: HR_FEATURE.MISSION` is a
      // DECLARATION on the descriptor and HR never evaluates it; deleting the `ModuleFeatureGrant` row
      // that the platform's `ENTITLEMENT_PORT` reads is what turns the declaration into a decision.
      // The row is restored in `finally` and the same query is asserted afterwards, so a pass here
      // cannot mean "the query simply stopped working".
      const feature = await core.moduleFeature.findUnique({
        where: { moduleId_featureId: { moduleId: 'hr', featureId: 'mission' } },
      });
      if (!feature) throw new Error('hr/mission feature missing');

      const removed = await core.moduleFeatureGrant.delete({
        where: { featureRowId_tenantId: { featureRowId: feature.id, tenantId } },
      });

      try {
        const body = await bodyOf('مأموریت روزانه', { limit: 5 });

        expect(fixtureKeysOf(body)).toEqual([]);
        expect(body.results.map((hit) => hit.sourceKey)).not.toContain(
          HR_MISSION_SEARCH_SOURCE_KEY
        );

        // AND THE GATE IS PER FEATURE, not per module: the tenant still holds `hr/leave`, so the
        // leave source must answer exactly as it did. A module-wide gate would have silenced both,
        // which is a different (and much coarser) behaviour than the one declared.
        expect((await actualForFixtureKeys('مرخصی استحقاقی')).length).toBeGreaterThan(0);
      } finally {
        await core.moduleFeatureGrant.create({ data: removed });
      }

      expect(fixtureKeysOf(await bodyOf('مأموریت روزانه', { limit: 5 }))).toContain(
        'mission.daily.pending.a'
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE SCOPES, OVER REAL HTTP. Same endpoint, same query, same actor — only the PERMISSION SET
  // changes. That is what makes the silence in the first case a statement about the mission adapter
  // rather than about a caller who cannot reach the endpoint at all.
  // ---------------------------------------------------------------------------------------------
  describe('mission row visibility (the scopes HR resolves for its own pages)', () => {
    const MISSION_READ_PERMISSIONS = [
      'hr.mission.read',
      'hr.mission.read.self',
      'hr.mission.read.team',
    ] as const;

    /** A second actor in tenant A, linked to the employee who owns the two `E-5001` requests. */
    let scopedActorId: string;
    /** `EMPLOYEE` — a SEEDED role no case in this run uses, so the mutation stays inside this block. */
    let scopedRoleId: string;
    /** The grants `EMPLOYEE` held before this block touched it, restored verbatim in `afterAll`. */
    let initialGrantNames: string[] = [];

    /**
     * Makes `EMPLOYEE` hold exactly `desired` OF THE THREE MISSION-READ PERMISSIONS. Nothing is
     * assumed about the rest: an unexpected extra grant would let a scope case pass while proving the
     * opposite of its name.
     */
    const setMissionReadGrants = async (desired: readonly string[]) => {
      for (const name of MISSION_READ_PERMISSIONS) {
        const permission = await core.permission.findUnique({ where: { name } });
        if (!permission) throw new Error(`Permission ${name} is not seeded`);

        const existing = await core.rolePermission.findFirst({
          where: { roleId: scopedRoleId, permissionId: permission.id },
        });
        const shouldHold = desired.includes(name);

        if (shouldHold && !existing) {
          await core.rolePermission.create({
            data: { roleId: scopedRoleId, permissionId: permission.id },
          });
        }

        if (!shouldHold && existing) {
          await core.rolePermission.delete({ where: { id: existing.id } });
        }
      }

      await app.get(PermissionService).invalidateRolePermissions(scopedRoleId);
      await app.get(PermissionService).invalidateUserPermissions(scopedActorId);
    };

    beforeAll(async () => {
      const role = await core.role.findUnique({ where: { name: 'EMPLOYEE' as RoleName } });
      if (!role) throw new Error('EMPLOYEE role is not seeded');
      scopedRoleId = role.id;

      scopedActorId = await makeUser('مأمور خود');
      await core.userRole.create({ data: { userId: scopedActorId, roleId: scopedRoleId } });
      await hr.employee.update({
        where: { id: missionEmployeeId },
        data: { userId: scopedActorId },
      });

      initialGrantNames = [];
      for (const name of MISSION_READ_PERMISSIONS) {
        const permission = await core.permission.findUnique({ where: { name } });
        if (!permission) continue;
        const held = await core.rolePermission.findFirst({
          where: { roleId: scopedRoleId, permissionId: permission.id },
        });
        if (held) initialGrantNames.push(name);
      }

      await setMissionReadGrants([]);
    });

    afterAll(async () => {
      await setMissionReadGrants(initialGrantNames);
      await hr.employee.update({ where: { id: missionEmployeeId }, data: { userId: null } });
    });

    it('answers nothing for a caller whose permissions open no mission scope', async () => {
      await setMissionReadGrants([]);

      const body = await bodyOf('مأموریت روزانه', { limit: 5 }, scopedActorId);

      expect(fixtureKeysOf(body)).toEqual([]);
      expect(body.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
        HR_MISSION_SEARCH_SOURCE_KEY
      );
      // The envelope must not become the leak: no count, no facet, no source key.
      expect(body.count).toBe(0);
      expect(Object.keys(body.sourceCounts)).not.toContain(RECORD_EVAL_MISSION_SOURCE_KEY);
    });

    it('gives a `.read.self` caller their OWN mission requests, and no colleague row', async () => {
      await setMissionReadGrants(['hr.mission.read.self']);

      // Their own HOURLY request arrives FIRST, for a query that names their hourly request. (The
      // DAILY row also clears the floor on the shared subject word — the deterministic double's
      // short-document bias, visible in `rec-mission-lexical-02`'s neighbours — which is why the
      // assertion is about ORDER and about the COLLEAGUE, not about the panel being a single row.)
      const hourly = fixtureKeysOf(await bodyOf('مأموریت ساعتی', { limit: 5 }, scopedActorId));

      expect(hourly[0]).toBe('mission.hourly.approved.b');
      expect(hourly).not.toContain('mission.daily.pending.c');

      // The SAME query that returns their own DAILY request must not return the colleague row: the
      // two are identical in every INDEXED field except the employee code.
      const daily = fixtureKeysOf(await bodyOf('مأموریت روزانه', { limit: 5 }, scopedActorId));

      expect(daily).toContain('mission.daily.pending.a');
      expect(daily).not.toContain('mission.daily.pending.c');
    });

    it('does not treat `.read.team` as a synonym for the register', async () => {
      await setMissionReadGrants(['hr.mission.read.team']);

      // The employee has no direct reports, so the reporting line adds nobody: a TEAM-only caller
      // reaches their own records and never the tenant's.
      const daily = fixtureKeysOf(await bodyOf('مأموریت روزانه', { limit: 5 }, scopedActorId));

      expect(daily).not.toContain('mission.daily.pending.c');
    });

    it('opens the whole register with `hr.mission.read`, including the colleague row', async () => {
      await setMissionReadGrants(['hr.mission.read']);

      const daily = fixtureKeysOf(await bodyOf('مأموریت روزانه', { limit: 5 }, scopedActorId));

      // THE CONTROL FOR EVERY CASE ABOVE: same actor, same query, one permission — and the row that
      // was withheld twice now arrives.
      expect(daily).toContain('mission.daily.pending.a');
      expect(daily).toContain('mission.daily.pending.c');
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE TENANCY. Two tenants, one index, one employee code that BOTH of them own.
  // ---------------------------------------------------------------------------------------------
  describe('mission tenancy', () => {
    it('never shows tenant B mission request to tenant A, on the same employee code', async () => {
      // The row IS in the index — an external projection carries no tenant column, so the index is
      // not the boundary. The authority is the `hr_db` re-read, which is what this asserts.
      const projected = await core.searchDocument.count({
        where: {
          sourceKey: HR_MISSION_SEARCH_SOURCE_KEY,
          sourceId: tenantBMissionRequestId,
        },
      });
      expect(projected).toBe(1);

      for (const query of ['مأموریت روزانه', 'E-1042']) {
        const ids = (await bodyOf(query, { limit: 5 })).results.map((hit) => hit.sourceId);

        expect({ query, leaked: ids.includes(tenantBMissionRequestId) }).toEqual({
          query,
          leaked: false,
        });
      }

      // And in its OWN tenancy the row is genuinely searchable, so the assertions above are about the
      // tenant predicate rather than about a projection that never worked.
      const own = await bodyOf('مأموریت روزانه', { limit: 5 }, actorBId);
      expect(own.results.map((hit) => hit.sourceId)).toEqual([tenantBMissionRequestId]);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // PHASE HR-SEARCH-3: THE ATTENDANCE SOURCE, over real HTTP against the real cluster.
  // ---------------------------------------------------------------------------------------------
  describe('the attendance search source (hr.attendance-record)', () => {
    /**
     * Every exact instant this run WROTE TO A ROW.
     *
     * They are listed here rather than read back on purpose: the assertion compares the INDEX against what
     * the harness knows it stored. An attendance row is the most sensitive thing HR has indexed so far —
     * it says when a person came to work — so "the clock is not in the index" is a claim worth stating in
     * the corpus's own terms.
     */
    const ATTENDANCE_INSTANTS = [
      '2026-08-03T05:00:00.000Z',
      '2026-08-04T05:00:00.000Z',
      '2026-08-04T13:00:00.000Z',
      '2026-08-11T05:30:00.000Z',
      '2026-08-11T14:00:00.000Z',
      '2026-08-05T05:00:00.000Z',
      '2026-08-05T13:00:00.000Z',
    ] as const;

    const attendanceRowIds = () => [attendanceOpenAId, attendanceClosedBId, attendanceManualCId];

    it('indexes seven fields and no eighth: no correction note and no instant reaches the index', async () => {
      const rows = await core.searchDocument.findMany({
        where: {
          sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY,
          sourceId: { in: [...attendanceRowIds(), tenantBAttendanceId] },
        },
        select: { sourceId: true, searchText: true },
      });

      // Four rows, projected by four real `refresh` calls — one per record.
      expect(rows).toHaveLength(4);

      for (const row of rows) {
        // THE POSITIVE HALF, so an empty index cannot pass this test: the allowlist IS there. It is
        // compared through the SAME normalizer the index wrote with, because that is the point of having
        // one — «1405/05/12» is stored as `1405 05 12` and «E-6001» as `e 6001`.
        expect(row.searchText).toContain(normalizeSearchText('تردد'));
        expect(row.searchText).toContain(normalizeSearchText('حضور و غیاب'));
        // The three employees that own an attendance row in this run: `E-6001` (two days), `E-6002` (one
        // corrected day) and tenant B's `E-1042`. A pattern, because which code belongs to which row is
        // the fixtures' business and any of the three is a legitimate positive here.
        expect(row.searchText).toMatch(/e (6001|6002|1042)/);
        // The DAY — the fact the whole register is organised by — in both spellings. `14` belongs to
        // tenant B's row, which carries the same employee code on a day of its own.
        expect(row.searchText).toMatch(/1405 05 (12|13|14|20)/);
        expect(row.searchText).toMatch(/2026 08 (03|04|05|11)/);

        // THE NEGATIVE HALF: the private note written to the SAME row this run, and every exact instant
        // the corpus holds. A normalized instant is a multi-token sequence, so it cannot appear unless
        // the instant itself was indexed.
        const leaked = [ATTENDANCE_PRIVATE_NOTE, ...ATTENDANCE_INSTANTS].filter((value) =>
          row.searchText.includes(normalizeSearchText(value))
        );

        expect({ sourceId: row.sourceId, leaked }).toEqual({ sourceId: row.sourceId, leaked: [] });
      }
    });

    it('carries the day’s STATE as a fact and never the clock that produced it', async () => {
      const [openRow, closedRow, manualRow] = await Promise.all(
        [attendanceOpenAId, attendanceClosedBId, attendanceManualCId].map((sourceId) =>
          core.searchDocument.findFirstOrThrow({
            where: { sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY, sourceId },
            select: { searchText: true },
          })
        )
      );

      // THE OPEN DAY: the state the product calls «روز باز», and NOT the word for a closed one.
      expect(openRow.searchText).toContain(normalizeSearchText('روز باز'));
      expect(openRow.searchText).not.toContain(normalizeSearchText('روز بسته'));

      // THE CLOSED DAY: the mirror image, which is what makes closing a day a projection change.
      expect(closedRow.searchText).toContain(normalizeSearchText('روز بسته'));
      expect(closedRow.searchText).not.toContain(normalizeSearchText('روز باز'));

      // THE CORRECTION: its own words, and not the punch path's.
      expect(manualRow.searchText).toContain(normalizeSearchText('اصلاح دستی'));
      expect(manualRow.searchText).not.toContain(normalizeSearchText('دستگاه حضور و غیاب'));
    });

    it('is reachable by the register’s own vocabulary, and steals nothing from the other two sources', async () => {
      // THE OPEN-DAY QUERY: one row in the corpus is open, so this is a fact about the projection rather
      // than about ranking.
      const openDay = await bodyOf('تردد روز باز', { limit: 5 });

      expect(fixtureKeysOf(openDay)).toContain('attendance.device.open.a');
      expect(openDay.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
        HR_MISSION_SEARCH_SOURCE_KEY
      );

      // THE CORRECTION QUERY: exactly one row carries the correction vocabulary.
      expect((await actualForFixtureKeys('اصلاح دستی تردد'))[0]).toBe('attendance.manual.closed.c');

      // THE DATE QUERY, in the register's own Jalali spelling: one day, one row — and the row IS
      // returned. Its POSITION is deliberately not asserted here, because the measurement says it is
      // second: the same-month neighbour scores 0.1114 as a semantic hit (raw similarity 0.371, above
      // the shared floor, because the deterministic double hashes the tokens both documents share)
      // while the exact day scores 0.0043 as a `ts_rank_cd` lexical hit. That is the shared ranking
      // formula's behaviour on this corpus, recorded as `knownLimitation` on
      // `rec-attendance-date-01`/`-normalize-01` rather than repaired here (§14, §16).
      expect(fixtureKeysOf(await bodyOf('تردد 1405/05/13', { limit: 5 }))).toContain(
        'attendance.device.closed.b'
      );

      // THE CROSS-TALK ASSERTIONS, in the direction the attendance source could plausibly break them: its
      // rows carry «روزانه» and «سوابق», so a source that matched loosely would inject itself into a
      // mission or leave panel.
      for (const query of ['مأموریت روزانه', 'مرخصی ساعتی', 'مرخصی استحقاقی']) {
        const sources = (await bodyOf(query, { limit: 5 })).results.map(
          (hit) => hit.sourceKey ?? hit.sourceType
        );

        expect({ query, attendance: sources.includes(HR_ATTENDANCE_SEARCH_SOURCE_KEY) }).toEqual({
          query,
          attendance: false,
        });
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE IDENTIFIER AND THE LIFECYCLE, over real HTTP and the real write path.
  // ---------------------------------------------------------------------------------------------
  describe('attendance by employee code, and the projection lifecycle', () => {
    /** A server-derived actor, as `resolveHrActor` builds one. No field of it is client-supplied. */
    const hrActor = () => ({
      tenantId,
      userId: actorId,
      requestId: `e2e-attendance-${runTag}`,
      ip: null,
      userAgent: null,
    });

    const documentOf = (sourceId: string) =>
      core.searchDocument.findFirstOrThrow({
        where: { sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY, sourceId },
        select: { id: true, searchText: true },
      });

    it('finds BOTH working days of a person by code, and prefers neither', async () => {
      const keys = fixtureKeysOf(await bodyOf('E-6001', { limit: 5 }));

      // The rule of `rec-exact-id-01`: a code names a PERSON, so both days are correct answers and the
      // measured order between them is a tie the query does not resolve.
      expect(keys.slice(0, 2).sort()).toEqual([
        'attendance.device.closed.b',
        'attendance.device.open.a',
      ]);
      // ...and it must not drag in another employee's corrected day.
      expect(keys).not.toContain('attendance.manual.closed.c');
    });

    it('answers no code nobody carries, inside its own namespace', async () => {
      // The identifier CONSTRAINT is what makes this more than a hint: `E-6003` is a well-formed code that
      // exists nowhere, and this source declares `hr-code`, so the vector arm may not offer its nearest
      // neighbours for it.
      const body = await bodyOf('E-6003', { limit: 5 });

      expect(body.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
        HR_ATTENDANCE_SEARCH_SOURCE_KEY
      );
    });

    it('re-projects the SAME document when the day closes, and the state moves with it', async () => {
      // THE REAL WRITE PATH: `AttendanceService.clockOut` — the same method the `:id/clock-out` route
      // calls — whose hook refreshes the projection from the row that committed. Only the transport-level
      // identity is supplied by this test.
      const before = await documentOf(attendanceOpenAId);
      expect(before.searchText).toContain(normalizeSearchText('روز باز'));

      await attendanceService.clockOut(hrActor(), attendanceOpenAId, {
        clockOut: '2026-08-03T13:00:00.000Z',
      });

      const after = await documentOf(attendanceOpenAId);

      // ONE document identity: the projection was UPDATED, not duplicated.
      expect(after.id).toBe(before.id);
      expect(after.searchText).toContain(normalizeSearchText('روز بسته'));
      expect(after.searchText).not.toContain(normalizeSearchText('روز باز'));
      // The instant that closed the day is still NOT indexed: closing a day changes the STATE, not the
      // precision this projection is allowed to carry.
      expect(after.searchText).not.toContain(normalizeSearchText('2026-08-03T13:00:00.000Z'));

      expect(
        await core.searchDocument.count({
          where: { sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY, sourceId: attendanceOpenAId },
        })
      ).toBe(1);

      // AND THE BUSINESS ROW IS THE AUTHORITY: the closing instant is on the row, exactly as the caller
      // stated it, and the projection never wrote to it.
      const row = await hr.attendance.findFirstOrThrow({ where: { id: attendanceOpenAId } });
      expect(row.clockOut?.toISOString()).toBe('2026-08-03T13:00:00.000Z');

      // The query that reached the open day no longer reaches it; the closed-day vocabulary does.
      expect(fixtureKeysOf(await bodyOf('تردد روز باز', { limit: 5 }))).not.toContain(
        'attendance.device.open.a'
      );
      expect(fixtureKeysOf(await bodyOf('تردد روز بسته', { limit: 5 }))).toContain(
        'attendance.device.open.a'
      );
    });

    it('is idempotent: refreshing twice leaves ONE document', async () => {
      await attendanceSearchSource.refresh(tenantId, attendanceClosedBId);
      await attendanceSearchSource.refresh(tenantId, attendanceClosedBId);

      expect(
        await core.searchDocument.count({
          where: { sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY, sourceId: attendanceClosedBId },
        })
      ).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE SCOPES, OVER REAL HTTP. Same endpoint, same query, same actor — only the PERMISSION SET and the
  // per-user POLICY change. That is what makes the silence in the first case a statement about the
  // attendance adapter rather than about a caller who cannot reach the endpoint at all.
  // ---------------------------------------------------------------------------------------------
  describe('attendance record visibility (the scopes HR resolves for its own pages)', () => {
    const ATTENDANCE_READ_PERMISSIONS = ['hr.attendance.read', 'hr.attendance.read.self'] as const;

    /** A second actor in tenant A, linked to `E-6001` — the employee who owns two working days. */
    let scopedActorId: string;
    /** `EMPLOYEE` — a SEEDED role no case in this run uses, so the mutation stays inside this block. */
    let scopedRoleId: string;
    /** The grants `EMPLOYEE` held before this block touched it, restored verbatim in `afterAll`. */
    let initialGrantNames: string[] = [];

    /** Makes `EMPLOYEE` hold exactly `desired` OF THE TWO ATTENDANCE-READ PERMISSIONS. */
    const setAttendanceGrants = async (desired: readonly string[]) => {
      for (const name of ATTENDANCE_READ_PERMISSIONS) {
        const permission = await core.permission.findUnique({ where: { name } });
        if (!permission) throw new Error(`Permission ${name} is not seeded`);

        const existing = await core.rolePermission.findFirst({
          where: { roleId: scopedRoleId, permissionId: permission.id },
        });
        const shouldHold = desired.includes(name);

        if (shouldHold && !existing) {
          await core.rolePermission.create({
            data: { roleId: scopedRoleId, permissionId: permission.id },
          });
        }

        if (!shouldHold && existing) {
          await core.rolePermission.delete({ where: { id: existing.id } });
        }
      }

      await app.get(PermissionService).invalidateRolePermissions(scopedRoleId);
      await app.get(PermissionService).invalidateUserPermissions(scopedActorId);
    };

    /** The ONE policy row an administrator writes in Settings, or none. */
    const setPolicy = async (scope: 'SELF' | null) => {
      await hr.attendanceVisibilityPolicy.deleteMany({
        where: { tenantId, userId: scopedActorId },
      });
      if (!scope) return;
      await hr.attendanceVisibilityPolicy.create({
        data: {
          tenantId,
          userId: scopedActorId,
          scope,
          includeDescendants: false,
          canExport: false,
        },
      });
    };

    beforeAll(async () => {
      const role = await core.role.findUnique({ where: { name: 'EMPLOYEE' as RoleName } });
      if (!role) throw new Error('EMPLOYEE role is not seeded');
      scopedRoleId = role.id;

      scopedActorId = await makeUser('کارمند حضور');
      await core.userRole.create({ data: { userId: scopedActorId, roleId: scopedRoleId } });
      await hr.employee.update({
        where: { id: attendanceEmployeeId },
        data: { userId: scopedActorId },
      });

      initialGrantNames = [];
      for (const name of ATTENDANCE_READ_PERMISSIONS) {
        const permission = await core.permission.findUnique({ where: { name } });
        if (!permission) continue;
        const held = await core.rolePermission.findFirst({
          where: { roleId: scopedRoleId, permissionId: permission.id },
        });
        if (held) initialGrantNames.push(name);
      }

      await setAttendanceGrants([]);
      await setPolicy(null);
    });

    afterAll(async () => {
      await setAttendanceGrants(initialGrantNames);
      await setPolicy(null);
      await hr.employee.update({ where: { id: attendanceEmployeeId }, data: { userId: null } });
    });

    it('answers nothing for a caller whose permissions open no attendance scope', async () => {
      await setAttendanceGrants([]);

      const body = await bodyOf('تردد روز بسته', { limit: 5 }, scopedActorId);

      expect(fixtureKeysOf(body)).toEqual([]);
      expect(body.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
        HR_ATTENDANCE_SEARCH_SOURCE_KEY
      );
      // The envelope must not become the leak: no count, no facet, no source key.
      expect(body.count).toBe(0);
      expect(Object.keys(body.sourceCounts)).not.toContain(RECORD_EVAL_ATTENDANCE_SOURCE_KEY);
    });

    it('gives a `.read.self` caller their OWN days, and no colleague row', async () => {
      await setAttendanceGrants(['hr.attendance.read.self']);
      await setPolicy(null);

      const keys = fixtureKeysOf(await bodyOf('تردد', { limit: 5 }, scopedActorId));

      expect(keys).toContain('attendance.device.closed.b');
      expect(keys).toContain('attendance.device.open.a');
      // `E-6002`'s corrected day is the colleague row: same source, same vocabulary, different person.
      expect(keys).not.toContain('attendance.manual.closed.c');
    });

    /**
     * THE SHARED POLICY, PROVEN THROUGH THE REAL Row.
     *
     * Same actor, same query, SAME PERMISSION — only the `AttendanceVisibilityPolicy` row changes. The
     * register page narrows a `.read` grant through exactly this row, so search must too; a source that
     * authorized on the permission alone would answer with more than the page it navigates to.
     */
    it('narrows a `.read` holder by the visibility policy, exactly as the register page does', async () => {
      await setAttendanceGrants(['hr.attendance.read']);

      // FIRST, the broad grant with NO policy: every employee's rows, as the pre-policy page behaves.
      await setPolicy(null);
      expect(fixtureKeysOf(await bodyOf('تردد', { limit: 5 }, scopedActorId))).toContain(
        'attendance.manual.closed.c'
      );

      // NOW the SAME permission, with the ONE policy row an administrator writes in Settings.
      await setPolicy('SELF');
      const narrowed = fixtureKeysOf(await bodyOf('تردد', { limit: 5 }, scopedActorId));

      expect(narrowed).not.toContain('attendance.manual.closed.c');
      expect(narrowed).toContain('attendance.device.closed.b');
    });

    it('opens the whole register for a `.read` holder once the policy is removed', async () => {
      await setAttendanceGrants(['hr.attendance.read']);
      await setPolicy(null);

      // THE CONTROL FOR EVERY CASE ABOVE: same actor, same query, one row deleted — and the colleague's
      // day that was withheld twice now arrives.
      expect(fixtureKeysOf(await bodyOf('تردد', { limit: 5 }, scopedActorId))).toContain(
        'attendance.manual.closed.c'
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE TENANCY. Two tenants, one index, one employee code that BOTH of them own.
  // ---------------------------------------------------------------------------------------------
  describe('attendance tenancy', () => {
    it('never shows tenant B’s attendance to tenant A, on the same employee code', async () => {
      // The row IS in the index — an external projection carries no tenant column, so the index is not the
      // boundary. The authority is the `hr_db` re-read under `actor.tenantId`, which is what this asserts.
      expect(
        await core.searchDocument.count({
          where: { sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY, sourceId: tenantBAttendanceId },
        })
      ).toBe(1);

      for (const query of ['تردد', 'E-1042', 'تردد 1405/05/14']) {
        const ids = (await bodyOf(query, { limit: 5 })).results.map((hit) => hit.sourceId);

        expect({ query, leaked: ids.includes(tenantBAttendanceId) }).toEqual({
          query,
          leaked: false,
        });
      }

      // ...and in its OWN tenancy the row is genuinely searchable, so the assertions above are about the
      // tenant predicate rather than about a projection that never worked.
      const own = (await bodyOf('تردد', { limit: 5 }, actorBId)).results.map((hit) => hit.sourceId);

      expect(own).toContain(tenantBAttendanceId);
      expect(own).not.toContain(attendanceClosedBId);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE ENTITLEMENT. The MODULE gate is declared, and no FEATURE is borrowed.
  // ---------------------------------------------------------------------------------------------
  describe('attendance entitlement', () => {
    const CLOSED_DAY_QUERY = 'تردد روز بسته';

    it('is suppressed when the tenancy does not hold the hr module, and returns when it does', async () => {
      // `requiredModuleId: 'hr'` is a DECLARATION on the descriptor and HR never evaluates it; deleting the
      // membership row the platform's own registry reads is what turns that declaration into a decision.
      const registration = await core.moduleRegistration.findUnique({ where: { moduleId: 'hr' } });
      if (!registration) throw new Error('hr module is not registered');

      const membership = await core.moduleRegistrationTenant.delete({
        where: { registrationId_tenantId: { registrationId: registration.id, tenantId } },
      });

      try {
        const body = await bodyOf(CLOSED_DAY_QUERY, { limit: 5 });

        expect(fixtureKeysOf(body)).toEqual([]);
        expect(body.results.map((hit) => hit.sourceKey ?? hit.sourceType)).not.toContain(
          HR_ATTENDANCE_SEARCH_SOURCE_KEY
        );
        // No title, no snippet, no count and no facet may leak from a suppressed source.
        expect(body.count).toBe(0);
        expect(Object.keys(body.sourceCounts)).not.toContain(RECORD_EVAL_ATTENDANCE_SOURCE_KEY);
      } finally {
        await core.moduleRegistrationTenant.create({ data: membership });
      }

      expect(fixtureKeysOf(await bodyOf(CLOSED_DAY_QUERY, { limit: 5 }))).toContain(
        'attendance.device.closed.b'
      );
    });

    /**
     * AND THE GATE IS THE MODULE'S, NOT SOMEBODY ELSE'S FEATURE.
     *
     * `hr` has two features — `leave` and `mission` — and an attendance FEATURE does not exist. A descriptor
     * that had borrowed one of them would gate the register on a subscription it does not have, so this
     * case deletes BOTH feature grants and asserts the register still answers while the two request
     * surfaces go quiet. That is the difference between "the source declared its requirement" and "the
     * source inherited one".
     */
    it('does not borrow a feature: with the leave and mission grants gone, attendance still answers', async () => {
      const features = await core.moduleFeature.findMany({
        where: { moduleId: 'hr' },
        select: { id: true },
      });
      const featureRowIds = features.map((feature) => feature.id);

      const grants = await core.moduleFeatureGrant.findMany({
        where: { tenantId, featureRowId: { in: featureRowIds } },
      });
      await core.moduleFeatureGrant.deleteMany({
        where: { tenantId, featureRowId: { in: featureRowIds } },
      });

      try {
        expect(fixtureKeysOf(await bodyOf(CLOSED_DAY_QUERY, { limit: 5 }))).toContain(
          'attendance.device.closed.b'
        );
        // The two sources that DID declare a feature are gone, which is what makes the line above a
        // statement about this source rather than about a gate that never fired.
        expect(fixtureKeysOf(await bodyOf('مرخصی استحقاقی', { limit: 5 }))).not.toContain(
          'leave.annual.pending.a'
        );
        expect(fixtureKeysOf(await bodyOf('مأموریت روزانه', { limit: 5 }))).toEqual([]);
      } finally {
        for (const grant of grants) await core.moduleFeatureGrant.create({ data: grant });
      }

      expect(fixtureKeysOf(await bodyOf('مرخصی استحقاقی', { limit: 5 }))).toContain(
        'leave.annual.pending.a'
      );
    });
  });

  // ---------------------------------------------------------------------------------------------
  // THE REINDEX. The operational mechanism, run twice, must not duplicate or lose a projection.
  // ---------------------------------------------------------------------------------------------
  describe('attendance reindex', () => {
    const counts = async () => ({
      // The attendance rows are counted BY THIS RUN'S ids, not by tenant: a projection row for an external
      // source carries no tenant column, and other suites' rows live in the same table.
      attendance: await core.searchDocument.count({
        where: {
          sourceKey: HR_ATTENDANCE_SEARCH_SOURCE_KEY,
          sourceId: { in: [...created.attendanceIds] },
        },
      }),
      leave: await core.searchDocument.count({
        where: { sourceKey: 'hr.leave-request', sourceId: { in: [...created.leaveRequestIds] } },
      }),
      mission: await core.searchDocument.count({
        where: {
          sourceKey: 'hr.mission-request',
          sourceId: { in: [...created.missionRequestIds] },
        },
      }),
      ticket: await core.searchDocument.count({
        where: { sourceType: 'TICKET', sourceId: { in: [...created.ticketIds] } },
      }),
    });

    it('survives two platform rebuilds with ONE document per record, and the other sources intact', async () => {
      const before = await counts();

      // Four attendance records, projected once each — the number the harness CREATED, not a number the
      // index chose to keep.
      expect(before.attendance).toBe(4);

      await indexer.rebuildAll();
      await indexer.rebuildAll();

      // `rebuildAll` re-projects the PLATFORM sources; the HR rows are written only by their own source, so
      // the rebuild must leave every one of them exactly as it was — no duplicate, no loss.
      expect(await counts()).toEqual(before);
    });
    /**
     * PHASE HR-SEARCH-4: the EMPLOYEE DIRECTORY source, measured on the real cluster.
     *
     * WHAT THIS BLOCK ADDS TO THE METRICS ABOVE. The metric tests score the directory cases against the
     * same floor, actor and page as the leave, mission and attendance cases; this block asserts the four
     * properties a metric cannot express:
     *
     *   1. the PROJECTION is four allowlisted fields and ONE document per colleague — read back from the
     *      real `SearchDocument` row, not from the mapper;
     *   2. every EXCLUDED private column is absent from the stored search text, hunted one sentinel at a
     *      time against a file that really carries all nine;
     *   3. the CURRENT assignment is what is indexed: a unit RENAME refreshes exactly the colleagues in it,
     *      and a termination drops the assignment without erasing the person;
     *   4. the TENANT boundary is the authoritative row's, not the index's — tenant B's colleague carries
     *      the SAME code AND the same name as tenant A's, and neither tenant can reach the other's.
     */
    describe('PHASE HR-SEARCH-4 — the employee directory source', () => {
      const rowIdOf = (key: string) => {
        const row = fixtureRows.get(key);
        if (!row) throw new Error(`Fixture ${key} was never registered`);
        return row.sourceId;
      };

      /** The projection row of one fixture, as the REAL table stores it. */
      const documentOf = async (key: string) => {
        const row = await core.searchDocument.findFirst({
          where: {
            sourceKey: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
            sourceId: rowIdOf(key),
          },
          select: {
            searchText: true,
            sourceType: true,
            sourceKey: true,
            sourceId: true,
            tenantId: true,
          },
        });
        if (!row) throw new Error(`No projection row for ${key}`);
        return row;
      };

      it('persists exactly ONE document per colleague, carrying the four allowlisted fields', async () => {
        const document = await documentOf('directory.accounting.a');

        expect(document.sourceType).toBe('EXTERNAL');
        expect(document.sourceKey).toBe(RECORD_EVAL_EMPLOYEE_DIRECTORY_SOURCE_KEY);
        expect(document.tenantId).toBe(tenantId);

        // The FOUR fields, normalized by the platform's ONE pipeline — the search text is the projection.
        expect(document.searchText).toContain('e 7001');
        expect(document.searchText).toContain('مهسا رضایی');
        expect(document.searchText).toContain('کارشناس حسابداری');
        expect(document.searchText).toContain('واحد مالی');

        // ...and NO generic domain vocabulary, which is the §9 mistake this source refuses.
        for (const generic of ['کارمند', 'کارکنان', 'پرسنل', 'دایرکتوری']) {
          expect(document.searchText).not.toContain(generic);
        }

        // One document, not two: a repeated refresh is idempotent on the real table.
        await directorySearchSource.refresh(tenantId, rowIdOf('directory.accounting.a'));
        const count = await core.searchDocument.count({
          where: {
            sourceKey: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY,
            sourceId: rowIdOf('directory.accounting.a'),
          },
        });
        expect(count).toBe(1);
      });

      it('stores a REAL 1536-dimension vector, and the pgvector operator finds the intended colleague', async () => {
        const document = await documentOf('directory.warehouse.c');

        // A real, non-null vector of the platform's declared width — read from the column, not from the
        // projection call's return value.
        const [{ dims, nonNull }] = await core.$queryRaw<
          Array<{ dims: number | null; nonNull: bigint }>
        >`
        SELECT max(vector_dims("embedding")) AS dims, count(*)::bigint AS "nonNull"
        FROM "SearchDocument"
        WHERE "sourceKey" = 'hr.employee-directory' AND "sourceId" = ${rowIdOf('directory.warehouse.c')}
          AND "embedding" IS NOT NULL
      `;
        expect(Number(nonNull)).toBe(1);
        expect(dims).toBe(EMBEDDING_DIMENSIONS);

        // THE REAL OPERATOR, on the REAL cluster: an exact-nearest-neighbour scan of this source's rows with
        // the row's OWN embedded vector must return that row first, at a similarity of 1. No application-side
        // arithmetic is involved — the `<=>` cosine-distance operator runs in PostgreSQL.
        const nearest = await core.$queryRaw<Array<{ sourceId: string; score: number }>>`
        WITH probe AS (
          SELECT "embedding" FROM "SearchDocument"
          WHERE "sourceKey" = 'hr.employee-directory' AND "sourceId" = ${rowIdOf('directory.warehouse.c')}
            AND "embedding" IS NOT NULL
          LIMIT 1
        )
        SELECT d."sourceId", 1 - (d."embedding" <=> p."embedding") AS score
        FROM "SearchDocument" d CROSS JOIN probe p
        WHERE d."sourceType" = 'EXTERNAL' AND d."sourceKey" = 'hr.employee-directory'
          AND d."embedding" IS NOT NULL
        ORDER BY d."embedding" <=> p."embedding"
        LIMIT 1
      `;

        expect(nearest[0]?.sourceId).toBe(rowIdOf('directory.warehouse.c'));
        expect(nearest[0]?.score).toBeCloseTo(1, 5);
        expect(document.sourceKey).toBe(HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY);
      });

      it('never puts an excluded private column into the stored search text', async () => {
        const document = await documentOf('directory.private.f');

        // The file DOES carry them: asserted first, because a sentinel that was never written proves nothing
        // about a projection that did not read it.
        const profile = await hr.employeeProfile.findFirst({
          where: { employeeId: rowIdOf('directory.private.f') },
        });
        expect(profile?.nationalCode).toBe(DIRECTORY_PRIVATE_SENTINELS.nationalCode);
        expect(profile?.homeAddress).toBe(DIRECTORY_PRIVATE_SENTINELS.homeAddress);
        expect(profile?.phoneMobile).toBe(DIRECTORY_PRIVATE_SENTINELS.phoneMobile);

        // ...and NONE of them is in the index. Listed one by one, so a leak names the column it came from.
        for (const [column, sentinel] of Object.entries(DIRECTORY_PRIVATE_SENTINELS)) {
          expect({ column, present: document.searchText.includes(String(sentinel)) }).toEqual({
            column,
            present: false,
          });
        }
        // The birth date is a `Date`, so it is checked in the spellings a normalizer could produce.
        expect(document.searchText).not.toContain('1985');
        expect(document.searchText).not.toContain('04 12');
        // Nor is the lifecycle status, the education degree or the marital status part of the document.
        expect(document.searchText).not.toContain('married');
        expect(document.searchText).not.toContain('master');
        expect(document.searchText).not.toContain('active');
      });

      it('re-projects the CURRENT holders of a renamed unit, and drops a stale label', async () => {
        const accountingBefore = await documentOf('directory.accounting.a');
        expect(accountingBefore.searchText).toContain('واحد مالی');

        // An operator rename, written the way the catalogue service writes it...
        await hr.organizationUnit.update({
          where: { id: directoryFinanceUnitId },
          data: { name: 'واحد مالی و حسابداری' },
        });
        // ...and the REAL entry point `OrganizationService.update` calls, for the same unit.
        await directorySearchSource.refreshByOrganizationUnit(tenantId, directoryFinanceUnitId);

        const accounting = await documentOf('directory.accounting.a');
        const manager = await documentOf('directory.finance-manager.e');
        const sales = await documentOf('directory.same-name.d');

        // BOTH holders of the unit moved...
        expect(accounting.searchText).toContain('واحد مالی و حسابداری');
        expect(manager.searchText).toContain('واحد مالی و حسابداری');
        // ...and nobody else did. A cached label would still say «واحد مالی» here.
        expect(sales.searchText).toContain('واحد فروش');
        expect(sales.searchText).not.toContain('واحد مالی و حسابداری');

        // Put the label back, so a later case measures the corpus the dataset describes.
        await hr.organizationUnit.update({
          where: { id: directoryFinanceUnitId },
          data: { name: 'واحد مالی' },
        });
        await directorySearchSource.refreshByOrganizationUnit(tenantId, directoryFinanceUnitId);
        expect((await documentOf('directory.accounting.a')).searchText).toContain('واحد مالی');
      });

      it('keeps the person findable after their employment ends, and drops the assignment', async () => {
        const key = 'directory.it.b';
        const employeeId = rowIdOf(key);

        // A termination CLOSES the open interval — it does not delete the record.
        await hr.employmentRecord.updateMany({
          where: { employeeId, endDate: null },
          data: { endDate: new Date('2026-06-30'), status: 'ENDED' },
        });
        await hr.employee.update({ where: { id: employeeId }, data: { status: 'TERMINATED' } });
        await directorySearchSource.refresh(tenantId, employeeId);

        const after = await documentOf(key);
        // The person is STILL a directory record — `hr_db` deletes nobody — and their code and name remain
        // searchable, which is what makes a former colleague findable at all.
        expect(after.searchText).toContain('e 7002');
        expect(after.searchText).toContain('علی کریمی');
        // The CURRENT assignment is gone, because there is no open interval to read it from.
        expect(after.searchText).not.toContain('کارشناس فناوری اطلاعات');
        expect(after.searchText).not.toContain('واحد فناوری اطلاعات');

        // Restore the corpus for the cases that run after this one.
        await hr.employmentRecord.updateMany({
          where: { employeeId, endDate: new Date('2026-06-30') },
          data: { endDate: null, status: 'ACTIVE' },
        });
        await hr.employee.update({ where: { id: employeeId }, data: { status: 'ACTIVE' } });
        await directorySearchSource.refresh(tenantId, employeeId);
        expect((await documentOf(key)).searchText).toContain('کارشناس فناوری اطلاعات');
      });

      it('is invisible to an actor without the directory read permission, though the row is indexed', async () => {
        // The same caller the leave block uses: authenticated, no roles, no linked employee.
        const body = await bodyOf('مهسا رضایی', { limit: 10 }, unauthorizedActorId);

        expect(
          body.results.filter((hit) => hit.sourceKey === HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY)
        ).toEqual([]);
        // The card is suppressed by the SOURCE's own rule, not by the index: the projection is still there.
        expect(
          await core.searchDocument.count({
            where: { sourceKey: HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY },
          })
        ).toBeGreaterThan(0);
      });

      it('separates two tenants that share BOTH the employee code and the name', async () => {
        // Tenant A's actor asks for the code tenant B also owns. The identifier arm finds BOTH projections —
        // the index is not an authorization boundary — and the authoritative re-read is what must answer
        // with exactly one.
        const body = await bodyOf('کد پرسنلی E-7001', { limit: 10 });

        const directoryIds = body.results
          .filter((hit) => hit.sourceKey === HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY)
          .map((hit) => hit.sourceId);

        expect(directoryIds).toEqual([rowIdOf('directory.accounting.a')]);
        expect(directoryIds).not.toContain(rowIdOf('directory.tenant-b'));
      });

      it('returns BOTH same-name colleagues, and neither card is ambiguous about which file it is', async () => {
        const body = await bodyOf('مهسا رضایی', { limit: 10 });
        const cards = body.results.filter(
          (hit) => hit.sourceKey === HR_EMPLOYEE_DIRECTORY_SEARCH_SOURCE_KEY
        );

        const accounting = cards.find((hit) => hit.sourceId === rowIdOf('directory.accounting.a'));
        const sales = cards.find((hit) => hit.sourceId === rowIdOf('directory.same-name.d'));

        // Both present: the system did not silently pick one (§4).
        expect(accounting).toBeDefined();
        expect(sales).toBeDefined();

        // Distinguishable by construction: the code is in the title and the position in the snippet.
        expect(accounting?.title).toContain('E-7001');
        expect(sales?.title).toContain('E-7004');
        expect(accounting?.title).not.toBe(sales?.title);
        expect(accounting?.snippet).toContain('کارشناس حسابداری');
        expect(sales?.snippet).toContain('کارشناس فروش');
      });
    });
  });
});
