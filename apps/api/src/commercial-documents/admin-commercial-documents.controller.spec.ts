/**
 * PHASE 8.4.1 §14.3.1 — THE HTTP SURFACE, DRIVEN OVER A REAL SOCKET.
 *
 * WHY THIS FILE IS NOT ANOTHER SERVICE SPEC. PHASE 8.4's report recorded the gap precisely: "no
 * HTTP request has been executed against the commercial-document controller". The service specs
 * prove the DOMAIN's decisions by calling the service directly, which is exactly why they cannot
 * see the four things that live ABOVE it and exist only on a request:
 *
 *   1. THE GUARD CHAIN. `@UseGuards(JwtAuthGuard)` plus the global `RolesGuard` decide whether a
 *      handler is reached at all. A missing guard, a `@Roles()` on the wrong method or a permission
 *      code nothing grants is invisible to a spec that never dispatches a request.
 *   2. THE VALIDATION PIPE. `main.ts` configures `whitelist: true` + `forbidNonWhitelisted: true`,
 *      which is what makes a client-supplied `status`, `subtotalAmount` or `tenantId` a REFUSAL
 *      rather than a field the service has to remember to ignore.
 *   3. THE MAPPING FROM CODE TO STATUS. `toHttpException` runs in the controller, so "an issued
 *      document cannot be edited" is a 409 and an unknown document is a 404 only here.
 *   4. THE TRANSLATION OF A BODY INTO SERVICE ARGUMENTS. The controller maps DTO fields ONE BY ONE,
 *      and the actor's tenant comes from the request context rather than from the request.
 *
 * WHAT IS REAL HERE, AND WHAT IS A DOUBLE — because the difference is what makes this evidence:
 *
 *   REAL  the controller, the service, `JwtAuthGuard`, `RolesGuard`, `CorePermissionSource`,
 *         `RequestContextMiddleware`, `TenantContextInterceptor`, `ValidationPipe`.
 *   DOUBLE the JWT STRATEGY's verification (an HMAC secret instead of the deployment's keyset) and
 *         therefore the `claims` object — the one thing a test cannot obtain without the issuer's
 *         private key. Everything downstream of those claims is the production path: the tenant
 *         comes from `claims.tid` through the real interceptor, and the permissions come from
 *         `perm` through the real permission port.
 *   DOUBLE the repository, the renderer, the storage provider and the audit writer, so that
 *         "nothing was written" is an assertion about call history rather than an inference from a
 *         database a test may not leave dirty. No row is created in any database by this file, and
 *         no customer receives a document.
 */
import {
  INestApplication,
  UnprocessableEntityException,
  ValidationError,
  ValidationPipe,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule, PassportStrategy } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ExtractJwt, Strategy } from 'passport-jwt';
import request from 'supertest';
import { AuditService } from '../common/audit.service';
import { RequestContextMiddleware } from '../common/middleware/request-context.middleware';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Permissions } from '../auth/rbac/constants/permissions';
import { RolesGuard } from '../auth/rbac/guards/roles.guard';
import { CorePermissionSource } from '../auth/rbac/services/core-permission-source';
import { PermissionService } from '../auth/rbac/services/permission.service';
import { PermissionSource } from '../platform/auth/permission-source.contract';
import type { TrustedTokenClaims } from '../platform/auth/token-contract';
import {
  TenantResolver,
  type TenantResolutionInput,
} from '../platform/auth/tenant-resolver.contract';
import { TenantContextInterceptor } from '../tenant/tenant-context.interceptor';
import type { IStorageProvider } from '../storage/i-storage.provider';
import { AdminCommercialDocumentsController } from './admin-commercial-documents.controller';
import { CommercialDocumentError } from './commercial-document.errors';
import { CommercialDocumentRepository, type DocumentRow } from './commercial-document.repository';
import { CommercialDocumentService } from './commercial-document.service';
import { PDF_RENDERER } from './pdf-renderer.port';
import type { StoredDocumentLine } from './commercial-document.view';

/** The signing secret this spec's strategy verifies with. A test secret, never a deployment one. */
const TEST_SECRET = 'phase-8.4.1-http-verification-secret';

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const DOCUMENT_ID = 'doc-1';

/**
 * The principal the stub strategy resolves: a verified, asymmetric token's claims.
 *
 * `trust: 'asymmetric'` IS THE LOAD-BEARING FIELD. It is what makes `CorePermissionSource` answer
 * from `perm` without touching Core, and what makes the tenant resolver's `source` be `'claim'` —
 * both production behaviours, driven here with no database in sight.
 */
function claimsFor(input: {
  sub: string;
  tid: string | null;
  perm: readonly string[];
  email?: string;
}): TrustedTokenClaims {
  const iat = Math.floor(Date.now() / 1000) - 5;
  return {
    trust: 'asymmetric',
    sub: input.sub,
    tid: input.tid,
    ver: 3,
    perm: input.perm,
    email: input.email ?? `${input.sub}@example.invalid`,
    iat,
    nbf: iat,
    exp: iat + 300,
    ttlSeconds: 300,
    kid: 'test-key-1',
  };
}

/**
 * The JWT strategy with only its VERIFICATION replaced.
 *
 * It is `passport-jwt`'s own strategy over a shared secret, so `JwtAuthGuard` behaves exactly as it
 * does in a deployment: a missing header, a malformed token and a bad signature all arrive at
 * `handleRequest` as a failure and become the same 401. What the deployment's keyset adds is
 * asymmetric trust — which is already present in the claims below, and is why the permission port
 * takes its `asymmetric` path for real rather than through a double.
 */
class StubJwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: TEST_SECRET,
    });
  }

  validate(payload: { sub?: string; tid?: string | null; perm?: string[]; email?: string }) {
    if (!payload.sub) return false;
    return {
      sub: payload.sub,
      userId: payload.sub,
      email: payload.email ?? null,
      tokenVersion: 3,
      tenantId: payload.tid ?? null,
      claims: claimsFor({
        sub: payload.sub,
        tid: payload.tid ?? null,
        perm: payload.perm ?? [],
        ...(payload.email !== undefined ? { email: payload.email } : {}),
      }),
    };
  }
}

/**
 * The tenant resolver, answering from the verified claims — the `asymmetric` behaviour of the
 * deployment's resolver, without Core's binding (which would need a database).
 */
class StubTenantResolver extends TenantResolver {
  async resolve(input: TenantResolutionInput) {
    return { tenantId: input.claims?.tid ?? null, source: 'claim' as const };
  }
}

// -------------------------------------------------------------------------------------------------
// The rows the fake repository serves, and the doubles the service is assembled from
// -------------------------------------------------------------------------------------------------

/** Midnight UTC of the day this spec's clock sits in. */
const NOW = new Date('2030-01-10T12:00:00.000Z');
const VALID_UNTIL = new Date('2030-02-09T00:00:00.000Z');

/** The document row as the repository decodes it: strings for money, `Date`s for instants. */
function documentRow(over: Partial<DocumentRow> = {}): DocumentRow {
  return {
    id: DOCUMENT_ID,
    documentType: 'COMMERCIAL_PROPOSAL',
    status: 'DRAFT',
    documentNumber: null,
    version: 1,
    rootDocumentId: null,
    supersedesDocumentId: null,
    replacedByDocumentId: null,
    tenantId: TENANT,
    estimateId: 'estimate-1',
    catalogCode: 'aria-erp-standard',
    catalogVersion: 4,
    currencyCode: 'USD',
    currencyScale: 2,
    contractMonths: 12,
    recurrence: 'MONTHLY',
    customerName: 'شرکت نمونه',
    customerCompany: null,
    customerEmail: null,
    customerPhone: null,
    customerAddress: null,
    customerReference: 'LEAD-77',
    notes: null,
    validUntil: VALID_UNTIL,
    issueDate: null,
    issuedAt: null,
    subtotalAmount: '1000.00',
    discountAmount: '0.00',
    taxAmount: '0.00',
    oneTimeTotal: '25000.00',
    recurringMonthlyTotal: '250.00',
    recurringAnnualTotal: '3000.00',
    firstYearTotal: '28000.00',
    pdfObjectKey: null,
    pdfSha256: null,
    pdfBytes: null,
    pdfGeneratedAt: null,
    createdByActorId: 'user-1',
    createdAt: new Date('2030-01-10T08:00:00.000Z'),
    taxLinesApplied: 0,
    ...over,
  };
}

/** The document's lines. One of each bucket, so the template and the totals both have content. */
const DOCUMENT_LINES: StoredDocumentLine[] = [
  {
    lineNumber: 1,
    refCode: 'implementation',
    kind: 'SERVICE',
    displayName: 'استقرار',
    chargeModel: 'ONE_TIME',
    bucket: 'ONE_TIME',
    recurrence: 'NONE',
    quantity: '1.0000',
    unitPrice: '25000.0000',
    includedUsers: 0,
    unitLabel: null,
    lineTotal: '25000.0000',
  },
  {
    lineNumber: 2,
    refCode: 'hr',
    kind: 'MODULE',
    displayName: 'ماژول منابع انسانی',
    chargeModel: 'SUBSCRIPTION',
    bucket: 'RECURRING',
    recurrence: 'MONTHLY',
    quantity: '25.0000',
    unitPrice: '10.0000',
    includedUsers: 0,
    unitLabel: 'per named user / month',
    lineTotal: '250.0000',
  },
];

/** The transaction client the fake repository hands to its work function. Nothing is behind it. */
const TX = {} as never;

interface Harness {
  app: INestApplication;
  repository: Record<string, jest.Mock>;
  renderer: { version: string; render: jest.Mock };
  storage: { upload: jest.Mock; getUrl: jest.Mock; delete: jest.Mock };
  audit: { log: jest.Mock };
  permissionService: { getUserPermissions: jest.Mock };
  /** A signed token carrying this subject, tenant and permission list. */
  token: (input?: { sub?: string; tid?: string | null; perm?: readonly string[] }) => string;
}

/**
 * The application under test: the REAL pipeline, with its far end replaced.
 *
 * The fakes behave like the real ones where behaviour is being observed — `findAggregate` returns
 * `null` for a document the actor may not see (which is what the real scope does), `transition`
 * refuses when the row is not in the state the caller expected (the concurrency contract), and
 * `list` returns a row so the read route has something to publish.
 */
async function createHarness(subjects: { document?: Partial<DocumentRow> } = {}): Promise<Harness> {
  const document = documentRow(subjects.document);

  const repository: Record<string, jest.Mock> = {
    findEstimate: jest.fn(async () => null),
    findAggregate: jest.fn(
      async (id: string, scope: { tenantId: string | null; platformAdmin: boolean }) => {
        if (id !== document.id) return null;
        if (scope.platformAdmin) return { document, lines: DOCUMENT_LINES, events: [] };
        return scope.tenantId !== null && scope.tenantId === document.tenantId
          ? { document, lines: DOCUMENT_LINES, events: [] }
          : null;
      }
    ),
    list: jest.fn(async () => ({ items: [document], hasMore: false })),
    findNumber: jest.fn(async () => null),
    createDocument: jest.fn(async (_tx: unknown, input: object) => ({ ...document, ...input })),
    createLines: jest.fn(async () => DOCUMENT_LINES.length),
    appendEvent: jest.fn(async () => undefined),
    allocateDocumentNumber: jest.fn(async () => ({
      documentNumber: 'CP-2030-0001',
      sequence: 1,
      scope: 'COMMERCIAL_PROPOSAL:2030',
    })),
    transition: jest.fn(
      async (
        _tx: unknown,
        _id: string,
        from: string,
        to: string,
        fields: {
          documentNumber?: string;
          issueDate?: Date;
          issuedAt?: Date;
          artifact?: { objectKey: string; sha256: string; bytes: number; generatedAt: Date };
        }
      ) => {
        if (document.status !== from) return null;
        return documentRow({
          ...document,
          status: to as DocumentRow['status'],
          ...(fields.documentNumber !== undefined ? { documentNumber: fields.documentNumber } : {}),
          ...(fields.issueDate !== undefined ? { issueDate: fields.issueDate } : {}),
          ...(fields.issuedAt !== undefined ? { issuedAt: fields.issuedAt } : {}),
          ...(fields.artifact
            ? {
                pdfObjectKey: fields.artifact.objectKey,
                pdfSha256: fields.artifact.sha256,
                pdfBytes: fields.artifact.bytes,
                pdfGeneratedAt: fields.artifact.generatedAt,
              }
            : {}),
        });
      }
    ),
    markReplaced: jest.fn(async () => undefined),
    transaction: jest.fn(async (work: (tx: never) => Promise<unknown>) => work(TX)),
    updateDraft: jest.fn(async (_tx: unknown, _id: string, fields: object) => ({
      ...document,
      ...fields,
    })),
  };

  const renderer = {
    version: '8.4.0-http-verify',
    // NOT A REAL PDF, and the boundary of this file's claim is exactly there: what is checked about
    // issuance is the WIRING — that the bytes the renderer produced are the bytes handed to storage,
    // at a content-addressed key, and that the columns recording the artifact are the ones the
    // transaction wrote. Whether those bytes are a readable Persian document is
    // `commercial-document.live-verify.spec.ts`'s question, answered there with a real browser.
    render: jest.fn(async () => Buffer.from('%PDF-1.7 http-verification')),
  };
  const storage = {
    upload: jest.fn(async () => 'etag-1'),
    getUrl: jest.fn(async () => 'https://storage.example/signed.pdf'),
    delete: jest.fn(async () => true),
  };
  const audit = { log: jest.fn(async () => ({ id: 'audit-1' })) };
  const permissionService = { getUserPermissions: jest.fn(async () => []) };

  const moduleRef = await Test.createTestingModule({
    imports: [PassportModule],
    controllers: [AdminCommercialDocumentsController],
    providers: [
      CommercialDocumentService,
      { provide: CommercialDocumentRepository, useValue: repository },
      { provide: PDF_RENDERER, useValue: renderer },
      { provide: 'IStorageProvider', useValue: storage as unknown as IStorageProvider },
      { provide: AuditService, useValue: audit },
      // THE REAL AUTHORIZATION CHAIN, including the real permission port: its `asymmetric` branch is
      // reached by the claims the stub strategy produces, so no Core read happens and no double is
      // standing in for an authorization DECISION.
      //
      // THE ORDER IS THE PRODUCTION ORDER AND IT IS LOAD-BEARING: `app.module.ts` registers
      // `JwtAuthGuard` as a global guard BEFORE `RolesGuard`, and Nest runs global guards in
      // registration order. Reverse them and `RolesGuard` asks `request.user` for a principal that
      // no guard has resolved yet, and answers 403 for EVERY request — including an anonymous one
      // that should be a 401. That is how this harness failed first, and it is why the two guards
      // are listed here in the order the runtime uses rather than in the order they were written.
      StubJwtStrategy,
      JwtAuthGuard,
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      CorePermissionSource,
      { provide: PermissionSource, useExisting: CorePermissionSource },
      { provide: PermissionService, useValue: permissionService },
      { provide: APP_GUARD, useClass: RolesGuard },
      { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
      { provide: TenantResolver, useValue: new StubTenantResolver() },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();

  // The REAL middleware: it is what establishes the per-request context store the controller reads.
  const contextMiddleware = new RequestContextMiddleware();
  app.use(contextMiddleware.use.bind(contextMiddleware));

  // THE PIPE IS CONFIGURED EXACTLY AS `main.ts` CONFIGURES IT, including its custom factory — and
  // that factory is why an invalid payload answers **422**, not 400: the repository reports
  // `{ code: 'VALIDATION_FAILED', details: [...] }` with UNPROCESSABLE_ENTITY, and the tests below
  // assert that rather than the status a reader of the phase prompt might have expected.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      transform: true,
      stopAtFirstError: false,
      transformOptions: { enableImplicitConversion: true },
      exceptionFactory: (errors: ValidationError[]) =>
        new UnprocessableEntityException({
          code: 'VALIDATION_FAILED',
          message: 'Validation failed',
          details: errors.map((error) => ({
            property: error.property,
            constraints: error.constraints,
            children: error.children?.map((child) => child.property),
          })),
        }),
    })
  );

  await app.init();

  const jwt = new JwtService({ secret: TEST_SECRET });
  const token = (input?: { sub?: string; tid?: string | null; perm?: readonly string[] }) =>
    jwt.sign(
      {
        sub: input?.sub ?? 'user-1',
        tid: input?.tid === undefined ? TENANT : input.tid,
        perm: [...(input?.perm ?? [Permissions.ADMIN_SYSTEM_READ])],
        ver: 3,
      },
      { expiresIn: '5m' }
    );

  return { app, repository, renderer, storage, audit, permissionService, token };
}

/** Where the routes live. The real app adds a version prefix; the controller's own path is what matters here. */
const BASE = '/admin/commercial-documents';

/**
 * An ISO calendar day `days` from NOW — the real clock, not this file's fixture date.
 *
 * The SERVICE measures a validity window from `new Date()` (the controller passes no clock), so a
 * literal date is only valid for a while: `validUntil: '2030-02-20'` was refused with
 * `DOCUMENT_VALIDITY_INVALID` ("longer than 365 days") the moment this suite ran on a 2026 clock.
 * Computing the day keeps the fixture meaningful whatever year the suite runs in, and the bound it
 * crosses is asserted deliberately in its own test rather than by accident in another.
 */
function inDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** SHA-256 of what the stub renderer returns — the value the artifact columns must receive. */
const FAKE_PDF = Buffer.from('%PDF-1.7 http-verification');
const FAKE_PDF_SHA256 = createHash('sha256').update(FAKE_PDF).digest('hex');

describe('PHASE 8.4.1 HTTP surface — admin/commercial-documents over a real socket', () => {
  let harness: Harness;

  afterEach(async () => {
    if (harness?.app) await harness.app.close();
  });

  describe('nothing reaches a handler without a verified token', () => {
    it('answers 401 with no Authorization header — and issues nothing', async () => {
      harness = await createHarness();

      await request(harness.app.getHttpServer()).get(BASE).expect(401);
      await request(harness.app.getHttpServer()).post(`${BASE}/${DOCUMENT_ID}/issue`).expect(401);

      // A REFUSAL AT THE GUARD IS NOT A REFUSAL SOMEWHERE ELSE: the handler was never entered, so
      // no number was allocated, no row moved and no artifact was stored.
      expect(harness.repository.allocateDocumentNumber).not.toHaveBeenCalled();
      expect(harness.repository.transition).not.toHaveBeenCalled();
      expect(harness.repository.updateDraft).not.toHaveBeenCalled();
      expect(harness.storage.upload).not.toHaveBeenCalled();
    });

    it('answers 401 for a malformed token and for a token signed by somebody else', async () => {
      harness = await createHarness();

      await request(harness.app.getHttpServer())
        .get(BASE)
        .set('authorization', 'Bearer not-a-jwt')
        .expect(401);

      // A well-formed token whose signature does not verify: the failure mode a leaked secret from
      // ANOTHER system would produce, and the one a guard that only PARSES a token would miss.
      const foreign = new JwtService({ secret: 'some-other-systems-secret' }).sign({
        sub: 'user-1',
        tid: TENANT,
        perm: [Permissions.ADMIN_SYSTEM_READ],
      });

      await request(harness.app.getHttpServer())
        .get(BASE)
        .set('authorization', `Bearer ${foreign}`)
        .expect(401);
    });
  });

  describe('a token that lacks the permission is refused by the real RolesGuard', () => {
    it('answers 403 on the read route for an unrelated permission', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .get(BASE)
        .set('authorization', `Bearer ${harness.token({ perm: ['blog.write'] })}`)
        .expect(403);

      expect(response.body.message).toContain('Insufficient permissions');
      // The guard refuses BEFORE the handler: the repository was never asked for a page.
      expect(harness.repository.list).not.toHaveBeenCalled();
    });

    /**
     * THE ONE PLACE THE TWO PERMISSION CODES DIFFER, AND WHY IT IS WORTH A TEST.
     *
     * `admin.system.read` reads; `admin.system.settings` writes. A token holding only the read code
     * must be able to list documents and must NOT be able to issue one — which is a property of the
     * annotation on each method, invisible to every spec that calls the service directly.
     */
    it('answers 403 on every write route for a read-only token, and writes nothing', async () => {
      harness = await createHarness();
      const readOnly = `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`;

      await request(harness.app.getHttpServer())
        .patch(`${BASE}/${DOCUMENT_ID}`)
        .set('authorization', readOnly)
        .send({ customerName: 'شرکت نمونه ویرایش‌شده' })
        .expect(403);

      await request(harness.app.getHttpServer())
        .post(`${BASE}/${DOCUMENT_ID}/transitions`)
        .set('authorization', readOnly)
        .send({ to: 'PENDING_REVIEW' })
        .expect(403);

      await request(harness.app.getHttpServer())
        .post(`${BASE}/${DOCUMENT_ID}/replacements`)
        .set('authorization', readOnly)
        .send({})
        .expect(403);

      expect(harness.repository.updateDraft).not.toHaveBeenCalled();
      expect(harness.repository.transition).not.toHaveBeenCalled();
      expect(harness.repository.createDocument).not.toHaveBeenCalled();
      expect(harness.storage.upload).not.toHaveBeenCalled();
    });
  });

  describe('the read routes', () => {
    it('answers 200 with a page, and the tenant it hands the repository came from the token', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .get(BASE)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(200);

      expect(Object.keys(response.body).sort()).toEqual(['hasMore', 'items']);
      expect(response.body.items).toHaveLength(1);

      // THE SCOPE IS THE CONTROLLER'S TRANSLATION OF THE TOKEN, not of the request: `tenantId` is
      // the claim the interceptor published into the context, and `platformAdmin: true` is what this
      // administrative surface declares for every caller it admits.
      expect(harness.repository.list.mock.calls[0][0]).toEqual({
        tenantId: TENANT,
        platformAdmin: true,
      });

      // THE STORAGE KEY IS NOT PUBLISHED, even though the row carries it as a column.
      expect(response.body.items[0]).not.toHaveProperty('pdfObjectKey');
      expect(JSON.stringify(response.body)).not.toContain('commercial-documents/');
    });

    it("takes the page's tenant from a DIFFERENT tenant's token, not from anything the caller sent", async () => {
      harness = await createHarness();

      await request(harness.app.getHttpServer())
        .get(BASE)
        .set(
          'authorization',
          `Bearer ${harness.token({ tid: OTHER_TENANT, perm: [Permissions.ADMIN_SYSTEM_READ] })}`
        )
        .expect(200);

      expect(harness.repository.list.mock.calls[0][0]).toEqual({
        tenantId: OTHER_TENANT,
        platformAdmin: true,
      });
    });

    /**
     * THE CROSS-TENANT ATTEMPT, AT THE LAYER WHERE IT CAN BE MADE.
     *
     * This surface is administrative: every caller who reaches it holds an administrative
     * permission and reads the organisation's own commercial record, so the tenant is deliberately
     * NOT a request field. A caller who tries to make it one is refused by the validation pipe —
     * which is the strongest available answer, because the refusal happens before any query exists
     * that could be scoped wrongly. (The tenant-vs-tenant refusal for a tenant-scoped actor —
     * `404 DOCUMENT_NOT_FOUND`, indistinguishable from a document that does not exist — is asserted
     * in `commercial-document.service.spec.ts`, against the real scope.)
     */
    it('answers 422 when a caller tries to CHOOSE a tenant with a query parameter', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}?tenantId=${OTHER_TENANT}`)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(422);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(response.body.details)).toContain('tenantId');
      expect(harness.repository.list).not.toHaveBeenCalled();
    });

    it('answers 422 for a status this system does not define, before any query runs', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}?status=MOSTLY_DONE`)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(422);

      expect(JSON.stringify(response.body.details)).toContain('status');
      expect(harness.repository.list).not.toHaveBeenCalled();
    });

    it('answers 404 with the domain code for a document that does not exist', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}/no-such-document`)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(404);

      expect(response.body.code).toBe('DOCUMENT_NOT_FOUND');
    });
  });

  describe('the write routes', () => {
    const write = () => `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_SETTINGS] })}`;

    it('answers 200 and edits ONLY the fields the DTO declares', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .patch(`${BASE}/${DOCUMENT_ID}`)
        .set('authorization', write())
        .send({ customerName: 'شرکت نمونه ویرایش‌شده', validUntil: inDays(30) })
        .expect(200);

      expect(response.body).toHaveProperty('document');

      // THE TRANSLATION IS FIELD BY FIELD, so the columns the repository receives are exactly the
      // DTO's own fields. A `...dto` spread would let a future DTO field — or a field the pipe let
      // through — reach a column nobody decided to expose, and this assertion is what would fail.
      const fields = harness.repository.updateDraft.mock.calls[0][2] as Record<string, unknown>;
      expect(Object.keys(fields).sort()).toEqual(['customerName', 'validUntil']);
      expect(fields.customerName).toBe('شرکت نمونه ویرایش‌شده');
    });

    it('answers 409 with the domain code when the document is already issued', async () => {
      harness = await createHarness({
        document: { status: 'ISSUED', documentNumber: 'CP-2030-0009' },
      });

      const response = await request(harness.app.getHttpServer())
        .patch(`${BASE}/${DOCUMENT_ID}`)
        .set('authorization', write())
        .send({ customerName: 'شرکت نمونه ویرایش‌شده' })
        .expect(409);

      // THE CODE, NOT THE WORDING: `toHttpException` is the single place a code becomes a status,
      // and the status is what a client branches on.
      expect(response.body.code).toBe('DOCUMENT_NOT_EDITABLE');
      expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it('answers 422 and writes nothing when the body is invalid', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .post(BASE)
        .set('authorization', write())
        // No `estimateId`, no `customerName`, and a date that is not an ISO day: three separate
        // reasons the pipe must refuse before the handler exists.
        .send({ documentType: 'COMMERCIAL_PROPOSAL', validUntil: 'next Tuesday' })
        .expect(422);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(harness.repository.createDocument).not.toHaveBeenCalled();
      expect(harness.repository.createLines).not.toHaveBeenCalled();
    });

    /**
     * THE ASSERTION THE WHOLE `whitelist` CONFIGURATION EXISTS FOR.
     *
     * Every field in this body is one a CLIENT must not be able to set: the lifecycle state, an
     * amount, and the document number that the sequence owns. They are not on the DTO at all, so
     * `forbidNonWhitelisted` turns the request into a refusal rather than a payload the service has
     * to be careful about.
     */
    it('answers 422 when a caller tries to set a status, an amount or a document number', async () => {
      harness = await createHarness();

      const response = await request(harness.app.getHttpServer())
        .post(BASE)
        .set('authorization', write())
        .send({
          estimateId: 'estimate-1',
          documentType: 'COMMERCIAL_PROPOSAL',
          customerName: 'شرکت نمونه',
          status: 'ISSUED',
          subtotalAmount: '1.00',
          documentNumber: 'CP-2030-9999',
        })
        .expect(422);

      const details = JSON.stringify(response.body.details);
      expect(details).toContain('status');
      expect(details).toContain('subtotalAmount');
      expect(details).toContain('documentNumber');
      expect(harness.repository.createDocument).not.toHaveBeenCalled();
    });

    /**
     * ISSUANCE, OVER HTTP — the whole pipeline behind one request.
     *
     * This is the request PHASE 8.4's report said had never been made. What it proves is the
     * WIRING, and the assertions name each hop: the font was resolved on disk, the template was
     * built for the row the transaction was about to write, the renderer received that HTML, the
     * BYTES the renderer returned are the bytes handed to storage, the key is content-addressed
     * under the tenant, and the artifact columns carry the same hash. Whether those bytes are a
     * readable Persian page is the other suite's question, answered there with a real browser.
     */
    it('issues over HTTP: number allocated, artifact stored, columns written', async () => {
      // FROM `APPROVED`, because that is the only edge into `ISSUED` (the lifecycle's table in
      // `commercial-document.lifecycle.ts`) — and the DRAFT attempt is asserted as its own refusal
      // below, since "a working paper is not an offer" is a rule this suite should see enforced.
      harness = await createHarness({ document: { status: 'APPROVED' } });

      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/${DOCUMENT_ID}/issue`)
        .set('authorization', write())
        .send({})
        .expect(200);

      expect(response.body.document.documentNumber).toBe('CP-2030-0001');
      expect(response.body.document.status).toBe('ISSUED');

      // The renderer was asked for the document, with the Persian font INLINED from a real path.
      expect(harness.renderer.render).toHaveBeenCalledTimes(1);
      const renderRequest = harness.renderer.render.mock.calls[0][0] as {
        html: string;
        footerHtml: string;
        fontWoff2Path: string;
      };
      expect(renderRequest.html).toContain('<!DOCTYPE html>');
      expect(renderRequest.fontWoff2Path).toMatch(/vazirmatn-arabic-wght-normal\.woff2$/);
      // The number the sequence allocated is IN the page: the projection is the row that was about
      // to be written rather than a placeholder, so the PDF and the row cannot disagree.
      expect(renderRequest.html).toContain('CP-2030-0001');

      // Storage received the renderer's own bytes, at a key naming the tenant, the document, the
      // version and the first 16 characters of the content hash.
      const uploadKey = harness.storage.upload.mock.calls[0][0] as string;
      expect(uploadKey).toMatch(/^commercial-documents\/tenant-a\/doc-1\/v1-[0-9a-f]{16}\.pdf$/);
      expect(harness.storage.upload.mock.calls[0][1]).toEqual(FAKE_PDF);
      expect(harness.storage.upload.mock.calls[0][2]).toBe('application/pdf');

      // ...and the same hash is what the row records, so the object and the database agree.
      const artifact = harness.repository.transition.mock.calls[0][4].artifact as {
        objectKey: string;
        sha256: string;
        bytes: number;
        rendererVersion: string;
      };
      expect(artifact.objectKey).toBe(uploadKey);
      expect(artifact.sha256).toBe(FAKE_PDF_SHA256);
      expect(artifact.bytes).toBe(FAKE_PDF.byteLength);
      expect(artifact.rendererVersion).toBe('8.4.0-http-verify');

      // The audit was written, and the append-only event records THAT it was.
      expect(harness.audit.log).toHaveBeenCalledTimes(1);
      expect(harness.repository.appendEvent.mock.calls[0][2]).toMatchObject({
        toStatus: 'ISSUED',
        platformAuditWritten: true,
      });
    });

    it('answers 503 PDF_RENDERER_UNAVAILABLE and issues NOTHING when no browser exists', async () => {
      harness = await createHarness({ document: { status: 'APPROVED' } });
      harness.renderer.render.mockRejectedValueOnce(
        new CommercialDocumentError(
          'PDF_RENDERER_UNAVAILABLE',
          'No PDF rendering engine is installed in this deployment.'
        )
      );

      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/${DOCUMENT_ID}/issue`)
        .set('authorization', write())
        .send({})
        .expect(503);

      expect(response.body.code).toBe('PDF_RENDERER_UNAVAILABLE');

      // THE DEPLOYMENT FAILURE IS REPORTED AS ITSELF, and nothing was issued: no artifact was
      // stored and no row reached `ISSUED`. (That the number is also released is the transaction's
      // property, asserted in `commercial-document.service.spec.ts`, where a rollback is observable.)
      expect(harness.storage.upload).not.toHaveBeenCalled();
      expect(harness.repository.transition).not.toHaveBeenCalled();
      expect(harness.audit.log).not.toHaveBeenCalled();
    });

    it('answers 200 with a signed URL for an issued artifact, and never a public path', async () => {
      harness = await createHarness({
        document: {
          status: 'ISSUED',
          documentNumber: 'CP-2030-0009',
          pdfObjectKey: 'commercial-documents/tenant-a/doc-1/v1-abcdef0123456789.pdf',
          pdfSha256: 'deadbeef',
          pdfBytes: 1234,
          pdfGeneratedAt: NOW,
        },
      });

      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}/${DOCUMENT_ID}/download`)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(200);

      expect(response.body).toEqual({
        url: 'https://storage.example/signed.pdf',
        expiresInSeconds: 300,
        fileName: 'CP-2030-0009.pdf',
      });

      // The key handed to the signing provider is the STORED one, and the lifetime is the DOMAIN's
      // own bound rather than anything the caller asked for.
      expect(harness.storage.getUrl).toHaveBeenCalledWith(
        'commercial-documents/tenant-a/doc-1/v1-abcdef0123456789.pdf',
        { fileName: 'CP-2030-0009.pdf', mimeType: 'application/pdf', expirySeconds: 300 }
      );
    });

    it('answers 409 DOCUMENT_NOT_ISSUED and mints no URL when there is no artifact yet', async () => {
      harness = await createHarness({ document: { status: 'DRAFT' } });

      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}/${DOCUMENT_ID}/download`)
        .set('authorization', `Bearer ${harness.token({ perm: [Permissions.ADMIN_SYSTEM_READ] })}`)
        .expect(409);

      // 409 RATHER THAN 404, and the reason is in the domain's own table: "this document has no
      // artifact" is a STATE conflict, not a missing resource — the document is right there.
      expect(response.body.code).toBe('DOCUMENT_NOT_ISSUED');
      // NO SIGNED URL FOR A DOCUMENT THAT WAS NEVER ISSUED — the provider was never consulted.
      expect(harness.storage.getUrl).not.toHaveBeenCalled();
    });

    /**
     * A DRAFT IS NOT AN OFFER, AND THE EDGE TABLE SAYS SO.
     *
     * Asserted over HTTP because this is the request an operator's UI would send first, and the
     * answer must be the domain's refusal rather than a number allocated and a page printed.
     */
    it('answers 409 DOCUMENT_TRANSITION_NOT_ALLOWED when a DRAFT is issued', async () => {
      harness = await createHarness({ document: { status: 'DRAFT' } });

      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/${DOCUMENT_ID}/issue`)
        .set('authorization', write())
        .send({})
        .expect(409);

      expect(response.body.code).toBe('DOCUMENT_TRANSITION_NOT_ALLOWED');
      expect(harness.repository.allocateDocumentNumber).not.toHaveBeenCalled();
      expect(harness.renderer.render).not.toHaveBeenCalled();
      expect(harness.storage.upload).not.toHaveBeenCalled();
    });
  });
});
