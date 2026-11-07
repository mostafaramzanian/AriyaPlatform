import { generateKeyPairSync } from 'crypto';
import jwt from 'jsonwebtoken';
import { Test } from '@nestjs/testing';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  UnprocessableEntityException,
  ValidationPipe,
  WebSocketAdapter,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { Request } from 'express';
import request from 'supertest';
import { ValidationError } from 'class-validator';
import { AddressInfo } from 'net';
import { WebSocket } from 'ws';
// Phase 7.28 §B: the socket harness and its run-scoped registry. Extracted so the teardown's
// failure modes are testable without this suite's database, server or fixtures.
import {
  SocketRunRegistry,
  harnessStats,
  issueSocketTicket,
  openSocket as openSocketHarness,
  type ClientEventName,
  type SocketHarness,
} from './support/messaging-socket-harness';
import { PrismaService } from '../src/database/prisma.service';
// Phase 7.28 §A: the create-input types come from the CORE client this suite actually writes
// through — `PrismaService` extends `generated/core-client`, so `Prisma.UserCreateInput` is the
// type of the very call below. The root `@prisma/client` project is the deprecated all-in-one
// schema and has no `User` model at all, which is why the fixture writes could not be typed by
// it; `messaging-tenant-isolation.e2e-spec.ts` imports from here for the same reason.
import type { Prisma } from '../src/generated/core-client';
import { PrismaModule } from '../src/database/prisma.module';
import { MessagingModule } from '../src/messaging/messaging.module';
// `MessageDto` is the projection `announceMessage` publishes on `message.created`, so the frame
// type below is the product's own contract rather than a hand-written subset of it.
import { MessagingService, type MessageDto } from '../src/messaging/messaging.service';
import { WS_CLOSE_UNAUTHORIZED } from '../src/messaging/messaging.gateway';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_BODY,
} from '../src/messaging/dto/conversation.dto';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { TokenIssuer } from '../src/platform/auth/token-issuer';
import { TokenPolicy } from '../src/platform/auth/token-policy';

// Same require-style import as app.e2e-spec.ts: the package ships CommonJS types
// that do not resolve through this project's path mapping.

/**
 * Phase 49F — Internal Messaging E2E against the real Core database.
 *
 * Modelled on notifications.e2e-spec.ts (49E): a minimal test guard stands in for
 * JwtAuthGuard so HTTP identity arrives in a header, while the REAL global
 * TenantContextInterceptor resolves tenantId from the database. Membership and
 * tenant scope are therefore exercised exactly as in production — nothing in the
 * request can influence either.
 *
 * The controller carries no `@Roles(...)` gate by design (a conversation is
 * personal, not an administered resource), so RolesGuard is not part of this
 * module: the only authorization boundary under test is membership.
 *
 * The WebSocket gateway is mounted with the same WsAdapter core-main.ts uses, and
 * the app really listens, so the handshake assertions run against a genuine
 * RFC 6455 upgrade rather than a mocked socket.
 */

/** Fields that must never appear on a projected conversation member. */
const FORBIDDEN_MEMBER_FIELDS = [
  'email',
  'passwordHash',
  'refreshTokenHash',
  'tokenVersion',
  'emailVerified',
  'status',
  'tenantId',
];

/**
 * Stands in for JwtAuthGuard on the HTTP surface. Missing header → 401, exactly as
 * an absent or invalid bearer token behaves in production; a present header
 * supplies the same shape jwt.strategy.ts returns (`sub` + `userId`).
 *
 * Non-HTTP contexts pass straight through: a WebSocket frame has no Express
 * request, and the gateway authenticates its own handshake from the JWT.
 */
class MessagingTestGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.getType() !== 'http') {
      return true;
    }

    const req = context.switchToHttp().getRequest<Request>();
    const userId = req.headers['x-user-id'] as string;
    if (!userId) {
      throw new UnauthorizedException();
    }
    (req as unknown as { user: { sub: string; userId: string } }).user = { sub: userId, userId };
    return true;
  }
}

describe('Internal Messaging E2E (membership, tenant isolation, idempotency, WS handshake)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let policy: TokenPolicy;
  let issuer: TokenIssuer;
  let port: number;

  const now = Date.now();

  /**
   * TRUST POSTURE (Phase 7.27 §3).
   *
   * This suite was written while the deployment accepted the shared secret: it minted HS256 tokens
   * from `JWT_SECRET` and then waited for `connection.ready`. When issuance moved to RS256
   * (Phase 51-HR-ARCH-3A / 7.25) that token stopped being acceptable here. The gateway then did the
   * correct thing — refused the handshake with 4401 — and the suite, which only knew how to wait for
   * a frame, reported a five-second timeout instead of the refusal. Twelve tests failed that way, in
   * every configuration, which is why the failure was read as a product regression.
   *
   * `P727_TRUST=legacy` selects the bridge posture (HS256 + Core `tokenVersion` re-read);
   * anything else selects `deployment`, the posture this repository actually runs (RS256 with
   * `tid`/`ver`/`perm` claims). Both postures mint through the mechanism the app itself uses, and
   * `beforeAll` asserts that the app's own policy agrees with the posture this suite selected.
   */
  const TRUST: 'deployment' | 'legacy' =
    process.env.P727_TRUST === 'legacy' ? 'legacy' : 'deployment';

  const jwtSecret = process.env.JWT_SECRET || 'dev-secret-key-change-in-production';

  let tenantAId: string;
  let tenantBId: string;
  const createdUsers: string[] = [];

  // Tenant A: three users (the caller, a peer, an outsider inside the same
  // tenant). Tenant B: one user, who must be unreachable from tenant A.
  let userA1Id: string;
  let userA2Id: string;
  let userA3Id: string;
  let userBId: string;

  const makeUser = async (data: Record<string, unknown>) => {
    const user = await prisma.user.create({
      data: {
        email: `msg-${Math.random().toString(36).slice(2)}-${now}@example.com`,
        passwordHash: 'not-a-real-hash',
        ...data,
      } as Prisma.UserCreateInput,
    });
    createdUsers.push(user.id);
    return user;
  };

  /**
   * One access token, minted exactly the way THIS posture mints them.
   *
   * `deployment`: the app's own `TokenIssuer` — RS256 with `tid`/`ver`/`perm`, the only shape the
   * verifier accepts here, and the tenant claim the gateway scopes the socket to.
   * `legacy`: HS256 with Core's `tokenVersion`, which the gateway re-reads from the database.
   */
  const signToken = async (
    userId: string,
    overrides: { tokenVersion?: number } = {},
  ): Promise<string> => {
    if (TRUST === 'legacy') {
      return jwt.sign(
        { sub: userId, email: `${userId}@example.com`, tokenVersion: overrides.tokenVersion ?? 1 },
        jwtSecret,
        { expiresIn: 600, audience: policy.audience, issuer: policy.issuer },
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { tenantId: true, tokenVersion: true },
    });
    const issued = await issuer.issueAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      tid: user?.tenantId ?? null,
      ver: overrides.tokenVersion ?? user?.tokenVersion ?? 1,
    });
    return issued.token;
  };

  /**
   * A hand-crafted token, signed as THIS posture signs, so a negative case can vary exactly one
   * claim and still be refused for the reason it names rather than for its algorithm.
   */
  const signRaw = (
    payload: Record<string, unknown>,
    options: { expiresIn?: number; audience?: string; issuer?: string } = {},
  ): string => {
    const audience = options.audience ?? policy.audience;
    const issuerName = options.issuer ?? policy.issuer;
    const expiresIn = options.expiresIn ?? 600;

    if (TRUST === 'legacy') {
      return jwt.sign(payload, jwtSecret, { expiresIn, audience, issuer: issuerName });
    }

    const key = policy.signingKey;
    if (!key) throw new Error('deployment trust selected but the policy holds no signing key');
    return jwt.sign(payload, key.privatePem, {
      algorithm: 'RS256',
      keyid: key.kid,
      expiresIn,
      audience,
      issuer: issuerName,
    });
  };

  /** The claim set this posture uses, so a negative case changes one claim and nothing else. */
  const baseClaims = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
    TRUST === 'legacy'
      ? { sub: 'x', tokenVersion: 1, ...overrides }
      : { sub: 'x', ver: 1, tid: tenantAId, perm: [], ...overrides };

  const get = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return userId ? req.set('x-user-id', userId) : req;
  };

  const post = (path: string, userId?: string) => {
    const req = request(app.getHttpServer()).post(path);
    return userId ? req.set('x-user-id', userId) : req;
  };

  /** Creates (or resolves) a DIRECT conversation through the public route. */
  const createDirect = async (callerId: string, otherId: string) => {
    const res = await post('/conversations', callerId).send({
      type: 'DIRECT',
      participantIds: [otherId],
    });
    expect(res.status).toBe(200);
    return res.body;
  };

  const sendMessage = (callerId: string, conversationId: string, body: Record<string, unknown>) =>
    post(`/conversations/${conversationId}/messages`, callerId).send(body);

  /**
   * The run's socket registry (Phase 7.28 §B).
   *
   * Every socket this suite opens is tracked HERE, so cleanup is scoped to this run and is not a
   * best-effort sweep. The harness that does the tracking lives in
   * `./support/messaging-socket-harness` — extracted so its failure modes (a socket that never
   * opens, a waiter whose frame never arrives, a teardown that runs twice) are tested directly,
   * without a database, a server or this spec's fixtures.
   */
  const sockets = new SocketRunRegistry();

  /**
   * Server→client frames in exactly the shapes the authored assertions compare against.
   *
   * Phase 7.28 §A: two of these types were wrong in ways the compiler had been reporting and a
   * `diagnostics: warnOnly` runner had been hiding —
   *
   *   * `message.created` was declared `{ id: string }`, i.e. a subset of the projection the
   *     service actually publishes (`announceMessage` → `MessageDto`), which is why asserting
   *     the delivered `body`/`senderId` was a compile error against a payload that really has
   *     them. It is the product type now.
   *   * There is deliberately NO index signature. `[event: string]: unknown` made
   *     `keyof SocketPayloads` include `number`, so the event name passed to `waitFor` could not
   *     be typed as one; worse, it let a typo compile into a five-second wait for an event nobody
   *     declares. The map IS the contract, and the six events below are every name this suite
   *     waits for.
   *
   * The values are the SERVER side of the wire (the objects handed to `publishToUsers`), so a
   * `Date` here is what the server published; JSON serialisation turns it into an ISO string on
   * the way out, which is the client's view and is asserted over HTTP/DB where it matters.
   */
  interface SocketPayloads {
    'connection.ready': { userId: string };
    'conversation.subscribed': { conversationId: string; items: unknown[]; hasMore: boolean };
    error: { message: string; details?: unknown };
    'message.created': MessageDto;
    'typing.changed': { conversationId: string; userId: string; isTyping: boolean };
    'message.read': { conversationId: string; userId: string; lastReadAt: Date };
  }

  /** This suite's harness, narrowed to its own payload contract. */
  type OpenHarness = SocketHarness<SocketPayloads>;

  /**
   * Opens a real WebSocket against the running server, through the run's registry, offering
   * `ticket` — or NOTHING at all when it is undefined, which is the "presented no credential"
   * case.
   *
   * Resolves as soon as the socket is OPEN — NOT once it is authenticated — so a rejected handshake
   * is observable as a close frame (the 4401 assertions depend on it) rather than as a hang. The
   * socket is registered before the promise settles, so an assertion that fails a millisecond later
   * still leaves it under `destroyAll`.
   *
   * The URL is credential-free on purpose. A ticket is a subprotocol token, so nothing about the
   * handshake ends up in a request line, an access log or a proxy trace.
   */
  const openWithTicket = (ticket?: string): Promise<OpenHarness> =>
    openSocketHarness<SocketPayloads>({
      url: `ws://127.0.0.1:${port}/ws/messaging`,
      ticket,
      registry: sockets,
    });

  /**
   * Mints ONE ticket over the same authenticated HTTP path this suite's other calls use.
   *
   * `x-user-id` is sent alongside the bearer token because THIS suite's HTTP guard is a stand-in
   * that resolves the caller from that header (`MessagingTestGuard`); the deployment resolves it
   * from the token. The exchange is identical either way, and the credential under test is the
   * one the socket then receives.
   */
  const ticketFor = async (userId: string, accessToken?: string): Promise<string> =>
    issueSocketTicket({
      port,
      accessToken: accessToken ?? (await signToken(userId)),
      extraHeaders: { 'x-user-id': userId },
    });

  /**
   * The full browser handshake: exchange an access token for ONE ticket over HTTPS, then spend
   * that ticket on the socket.
   *
   * Every authenticated socket in this suite goes through here — which is the property under
   * test, stated as code: the access token is presented to the API, and the socket receives a
   * value that dies with the handshake.
   */
  const openAs = async (
    userId: string,
    overrides: { tokenVersion?: number } = {},
  ): Promise<OpenHarness> =>
    openWithTicket(await ticketFor(userId, await signToken(userId, overrides)));

  const emit = (harness: OpenHarness, event: ClientEventName, data: unknown) =>
    harness.socket.send(JSON.stringify({ event, data }));

  /**
   * The run-scoped teardown (Phase 7.28 §B).
   *
   * It runs after EVERY test, not only after a passing one — that is the whole point. A test that
   * throws, times out or is cut short by a failed assertion leaves its sockets in the registry, and
   * this closes them before the next test can inherit a half-open connection. Because it is a
   * `afterEach` and not a `beforeAll`/`afterAll` pair, a socket cannot leak from one assertion into
   * the next, and because the registry forgets what it closed, running it twice is a no-op.
   *
   * A teardown failure is REPORTED (with the socket's label and reason) but never thrown: Jest
   * already has the real failure, and replacing it with a cleanup error would hide the diagnosis
   * that matters.
   */
  afterEach(async () => {
    const report = await sockets.destroyAll();
    if (report.failures.length > 0) {
      console.warn(
        '[49F] socket teardown reported failures:',
        JSON.stringify(report.failures),
      );
    }
    expect(sockets.size).toBe(0);
  });

  beforeAll(async () => {
    const builder = Test.createTestingModule({
      // Phase 51-HR-ARCH-3A: the interceptor injects the `TenantResolver` PORT now, so the
      // module that binds it has to be in this trimmed graph. `TenantModule` binds
      // `CoreTenantResolver` — the same Core-database resolution this suite has always
      // described; the seam changed who owns the query, not what it answers.
      imports: [ConfigModule.forRoot({ isGlobal: true }), MessagingModule, PrismaModule, TenantModule],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        { provide: APP_GUARD, useClass: MessagingTestGuard },
      ],
    })
      // Passport's 'jwt' strategy is not registered in this trimmed test module,
      // so the route-level guard is replaced by a pass-through; HTTP authentication
      // is decided by MessagingTestGuard above. The gateway still verifies real
      // JWTs itself, so nothing about socket authentication is stubbed.
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true });

    if (TRUST === 'legacy') {
      /**
       * The posture is SELECTED, not raced.
       *
       * Deleting `JWT_SIGNING_KEYS` from `process.env` cannot work: the generated Core Prisma client
       * re-applies `apps/api/.env` on every `new PrismaClient()` (PrismaService is instantiated while
       * this module compiles), so a key removed a moment ago is back before `TokenPolicy` is built.
       * That mechanism — documented in docs/PHASE-GAP-ENV-PREFLIGHT.md, row «Prisma Client, at import
       * time» — is also why the Phase 7.26 "legacy-hmac" run was really an asymmetric run, in both
       * token modes. The bridge posture is therefore stated explicitly: the same policy class, built
       * from a view of the environment with the asymmetric material removed.
       */
      const withoutKeyMaterial = {
        get: (name: string) =>
          name === 'JWT_SIGNING_KEYS' || name === 'JWT_ACTIVE_KEY_ID'
            ? undefined
            : process.env[name],
      } as unknown as ConfigService;

      builder.overrideProvider(TokenPolicy).useValue(TokenPolicy.fromConfig(withoutKeyMaterial));
    }

    const moduleRef = await builder.compile();

    app = moduleRef.createNestApplication();
    // Same pipe configuration as production, so `forbidNonWhitelisted` rejection
    // of an injected senderId/tenantId field is genuinely exercised.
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

    // Identical to core-main.ts, including the documented declaration-only cast
    // between @nestjs/common 11.1.28 and @nestjs/platform-ws 11.1.6.
    app.useWebSocketAdapter(new WsAdapter(app) as unknown as WebSocketAdapter);

    // The gateway needs a real HTTP server to attach its upgrade handler to, so
    // this listens rather than calling init().
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;

    prisma = app.get(PrismaService);
    // Resolving the provider proves it is registered on the test module; the
    // suite drives behaviour over HTTP/WS and never calls the service directly.
    app.get(MessagingService);

    // Phase 7.27: the two seams every token below is minted through, plus an explicit assertion
    // that the posture this suite selected IS the posture the app has. A suite that mints one token
    // shape while running against a deployment that accepts another is the exact failure this phase
    // diagnosed, so it is checked once, loudly, at boot — not discovered later as a timeout.
    policy = app.get(TokenPolicy);
    issuer = app.get(TokenIssuer);
    expect(policy.acceptedAlgorithm).toBe(TRUST === 'legacy' ? 'HS256' : 'RS256');

    const tenantA = await prisma.tenant.create({ data: { code: `msg-tenant-a-${now}` } });
    const tenantB = await prisma.tenant.create({ data: { code: `msg-tenant-b-${now}` } });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    userA1Id = (await makeUser({ tenantId: tenantAId, firstName: 'بهار', lastName: 'نوری' })).id;
    userA2Id = (await makeUser({ tenantId: tenantAId, firstName: 'پویا', lastName: 'رستمی' })).id;
    userA3Id = (await makeUser({ tenantId: tenantAId, firstName: 'سارا', lastName: 'کریمی' })).id;
    userBId = (await makeUser({ tenantId: tenantBId, firstName: 'ثمین', lastName: 'حیدری' })).id;
  });

  /**
   * Phase 7.28 §B: the suite's own teardown, ordered and individually guarded.
   *
   * Every step runs even if an earlier one failed, because the outcome this replaces (Phase 7.27:
   * "teardown leaves fixtures behind after a mass failure") is exactly a chain where the first
   * rejection skips every step after it. Sockets go first — each one holds a live gateway
   * connection over Prisma — then the fixtures, then the application. Nothing here throws: the
   * failures are reported as a warning, because a cleanup error must never replace the assertion
   * failure that came before it.
   */
  afterAll(async () => {
    const appRef: INestApplication | undefined = app;
    const prismaRef: PrismaService | undefined = prisma;
    const tenantIds = [tenantAId, tenantBId].filter(Boolean);

    const steps: [string, () => Promise<unknown>][] = [
      ['socket registry', () => sockets.destroyAll()],
      [
        'conversation fixtures',
        async () =>
          prismaRef?.conversation.deleteMany({ where: { createdBy: { in: createdUsers } } }),
      ],
      ['user fixtures', async () => prismaRef?.user.deleteMany({ where: { id: { in: createdUsers } } })],
      [
        'tenant fixtures',
        async () => (tenantIds.length > 0 ? prismaRef?.tenant.deleteMany({ where: { id: { in: tenantIds } } }) : undefined),
      ],
      ['application', async () => appRef?.close()],
    ];

    const failed: string[] = [];
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        failed.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (failed.length > 0) {
      console.warn('[49F] teardown steps failed:', JSON.stringify(failed));
    }
  });

  describe('authentication', () => {
    it.each([
      ['/conversations'],
      ['/conversations/unread-count'],
    ])('rejects an unauthenticated GET %s with 401', async (path) => {
      const res = await get(path);
      expect(res.status).toBe(401);
    });

    it('rejects an unauthenticated create with 401', async () => {
      const res = await request(app.getHttpServer())
        .post('/conversations')
        .send({ type: 'DIRECT', participantIds: [userA2Id] });
      expect(res.status).toBe(401);
    });
  });

  describe('route ordering', () => {
    /**
     * `unread-count` and `attachments/:id` are literal segments declared before
     * `:id`. If that order regressed they would be swallowed by the UUID pipe and
     * come back 400 instead of doing their job.
     */
    it('resolves unread-count as a literal, not as :id', async () => {
      const res = await get('/conversations/unread-count', userA1Id);
      expect(res.status).toBe(200);
      expect(typeof res.body.count).toBe('number');
    });

    it('resolves attachments/:attachmentId as a literal, not as :id', async () => {
      // A well-formed but unknown attachment id: reaching the attachment handler
      // yields 404 from the ownership predicate. A 400 here would mean the request
      // was routed to `:id` and rejected by ParseUUIDPipe on the wrong parameter.
      const res = await get(
        '/conversations/attachments/11111111-1111-4111-8111-111111111111',
        userA1Id,
      );
      expect(res.status).toBe(404);
    });
  });

  describe('conversation creation', () => {
    it('deduplicates a DIRECT conversation by directKey, in both participant orders', async () => {
      const first = await createDirect(userA1Id, userA2Id);
      const again = await createDirect(userA1Id, userA2Id);
      // The other participant asking for the same thread must land on the same row:
      // the key sorts its two ids, so (a,b) and (b,a) collapse.
      const reversed = await createDirect(userA2Id, userA1Id);

      expect(again.id).toBe(first.id);
      expect(reversed.id).toBe(first.id);

      const rows = await prisma.conversation.count({
        where: { type: 'DIRECT', createdBy: { in: [userA1Id, userA2Id] }, tenantId: tenantAId },
      });
      expect(rows).toBe(1);
    });

    it('stores a deterministic directKey and never projects it', async () => {
      const conversation = await createDirect(userA1Id, userA3Id);

      const row = await prisma.conversation.findUnique({
        where: { id: conversation.id },
        select: { directKey: true, tenantId: true, name: true, type: true },
      });

      expect(row).toEqual({
        directKey: `${tenantAId}:${[userA1Id, userA3Id].sort().join(':')}`,
        tenantId: tenantAId,
        name: null,
        type: 'DIRECT',
      });

      expect(conversation).not.toHaveProperty('directKey');
      expect(conversation).not.toHaveProperty('tenantId');
    });

    it('refuses a participant from another tenant exactly like an unknown id', async () => {
      const foreign = await post('/conversations', userA1Id).send({
        type: 'DIRECT',
        participantIds: [userBId],
      });
      const unknown = await post('/conversations', userA1Id).send({
        type: 'DIRECT',
        participantIds: ['11111111-1111-4111-8111-111111111111'],
      });

      expect(foreign.status).toBe(400);
      expect(unknown.status).toBe(400);
      expect(foreign.body.message).toBe(unknown.body.message);
    });

    it('refuses a conversation with only the caller', async () => {
      const res = await post('/conversations', userA1Id).send({
        type: 'DIRECT',
        participantIds: [userA1Id],
      });
      expect(res.status).toBe(400);
    });

    it('refuses a named DIRECT and an unnamed GROUP', async () => {
      const namedDirect = await post('/conversations', userA1Id).send({
        type: 'DIRECT',
        participantIds: [userA2Id],
        name: 'نام نامعتبر',
      });
      const unnamedGroup = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id, userA3Id],
      });

      expect(namedDirect.status).toBe(400);
      expect(unnamedGroup.status).toBe(400);
    });

    it('creates a GROUP with the caller as creator and member, projecting no secrets', async () => {
      const res = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id, userA3Id],
        name: 'گروه پروژه',
      });

      expect(res.status).toBe(200);
      expect(res.body.type).toBe('GROUP');
      expect(res.body.createdBy).toBe(userA1Id);

      const memberIds = res.body.members.map((m: { id: string }) => m.id).sort();
      expect(memberIds).toEqual([userA1Id, userA2Id, userA3Id].sort());

      for (const member of res.body.members) {
        for (const field of FORBIDDEN_MEMBER_FIELDS) {
          expect(member).not.toHaveProperty(field);
        }
      }

      const row = await prisma.conversation.findUnique({
        where: { id: res.body.id },
        select: { directKey: true, tenantId: true },
      });
      // A GROUP carries no dedupe key — two groups with the same members are
      // legitimately distinct.
      expect(row).toEqual({ directKey: null, tenantId: tenantAId });
    });

    it('rejects a client-supplied createdBy or tenantId outright', async () => {
      const res = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه',
        createdBy: userA2Id,
        tenantId: tenantBId,
      });
      expect(res.status).toBe(422);
    });
  });

  describe('membership as the only authorization boundary', () => {
    let a1a2: { id: string };

    beforeAll(async () => {
      a1a2 = await createDirect(userA1Id, userA2Id);
    });

    /**
     * A non-member inside the same tenant and a user from another tenant must be
     * indistinguishable from someone asking about a conversation that does not
     * exist. Otherwise the status code itself becomes an id oracle.
     */
    it.each([
      ['a same-tenant non-member', () => userA3Id],
      ['a cross-tenant user', () => userBId],
    ])('returns 404 to %s on every conversation-scoped read', async (_label, subject) => {
      const userId = subject();

      const one = await get(`/conversations/${a1a2.id}`, userId);
      const messages = await get(`/conversations/${a1a2.id}/messages`, userId);
      const presence = await get(`/conversations/${a1a2.id}/presence`, userId);

      expect(one.status).toBe(404);
      expect(messages.status).toBe(404);
      expect(presence.status).toBe(404);
    });

    it('returns 404 to a non-member on every conversation-scoped write', async () => {
      const send = await sendMessage(userA3Id, a1a2.id, { body: 'نفوذ' });
      const read = await post(`/conversations/${a1a2.id}/read`, userA3Id);

      expect(send.status).toBe(404);
      expect(read.status).toBe(404);

      // Nothing was persisted by the refused send.
      const count = await prisma.message.count({
        where: { conversationId: a1a2.id, senderId: userA3Id },
      });
      expect(count).toBe(0);
    });

    it('gives the same 404 for an unknown id as for a forbidden one', async () => {
      const unknown = await get(
        '/conversations/11111111-1111-4111-8111-111111111111',
        userA3Id,
      );
      const forbidden = await get(`/conversations/${a1a2.id}`, userA3Id);

      expect(unknown.status).toBe(404);
      expect(forbidden.status).toBe(404);
      expect(unknown.body.message).toBe(forbidden.body.message);
    });

    it('lists only the caller\'s own conversations', async () => {
      const mine = await get('/conversations?limit=100', userA1Id);
      const outsider = await get('/conversations?limit=100', userBId);

      expect(mine.status).toBe(200);
      expect(mine.body.items.map((c: { id: string }) => c.id)).toContain(a1a2.id);

      expect(outsider.status).toBe(200);
      expect(outsider.body.items.map((c: { id: string }) => c.id)).not.toContain(a1a2.id);
    });

    it('rejects an injected userId or tenantId query parameter', async () => {
      const res = await get(`/conversations?userId=${userA2Id}`, userA1Id);
      expect(res.status).toBe(422);
    });
  });

  describe('sending and reading messages', () => {
    let conversationId: string;

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه پیام‌ها',
      });
      conversationId = group.body.id;
    });

    it('persists a message and advances lastMessageAt in the same transaction', async () => {
      const res = await sendMessage(userA1Id, conversationId, { body: 'سلام' });

      expect(res.status).toBe(201);
      expect(res.body.senderId).toBe(userA1Id);
      expect(res.body.body).toBe('سلام');
      // storageKey and tenantId are internal; a message projects neither.
      expect(res.body).not.toHaveProperty('tenantId');

      const conversation = await prisma.conversation.findUnique({
        where: { id: conversationId },
        select: { lastMessageAt: true },
      });
      expect(conversation?.lastMessageAt?.toISOString()).toBe(
        new Date(res.body.createdAt).toISOString(),
      );
    });

    it('is idempotent for a repeated clientMessageId from the same sender', async () => {
      const clientMessageId = `retry-${now}`;

      const first = await sendMessage(userA1Id, conversationId, {
        body: 'ارسال دوباره',
        clientMessageId,
      });
      const retry = await sendMessage(userA1Id, conversationId, {
        body: 'ارسال دوباره',
        clientMessageId,
      });

      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect(retry.body.id).toBe(first.body.id);

      const stored = await prisma.message.count({
        where: { conversationId, senderId: userA1Id, clientMessageId },
      });
      expect(stored).toBe(1);
    });

    it('lets a different sender reuse the same clientMessageId', async () => {
      const clientMessageId = `shared-${now}`;

      const mine = await sendMessage(userA1Id, conversationId, {
        body: 'از من',
        clientMessageId,
      });
      const theirs = await sendMessage(userA2Id, conversationId, {
        body: 'از او',
        clientMessageId,
      });

      expect(mine.status).toBe(201);
      expect(theirs.status).toBe(201);
      // The uniqueness is per (conversation, sender, key), so two people cannot
      // collide with each other's retry keys.
      expect(theirs.body.id).not.toBe(mine.body.id);
    });

    it('rejects an empty or oversized body', async () => {
      const empty = await sendMessage(userA1Id, conversationId, { body: '   ' });
      const oversized = await sendMessage(userA1Id, conversationId, {
        body: 'x'.repeat(MAX_MESSAGE_BODY + 1),
      });

      expect(empty.status).toBe(422);
      expect(oversized.status).toBe(422);
    });

    it('rejects a client-supplied senderId', async () => {
      const res = await sendMessage(userA1Id, conversationId, {
        body: 'جعل فرستنده',
        senderId: userA2Id,
      });
      expect(res.status).toBe(422);
    });

    it('pages newest-first and recovers newer messages with `after`', async () => {
      const fresh = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه صفحه‌بندی',
      });
      const id = fresh.body.id;

      // Rows are inserted directly, one second apart, so `createdAt DESC, id DESC`
      // is unambiguous. Sending five messages through the API in a loop can land
      // several inside the same millisecond, which would leave the expected order
      // dependent on random uuids rather than on the ordering under test.
      const sent: string[] = [];
      for (let i = 0; i < 5; i++) {
        const row = await prisma.message.create({
          data: {
            conversationId: id,
            senderId: userA1Id,
            body: `پیام ${i + 1}`,
            createdAt: new Date(now - (5 - i) * 1000),
          },
          select: { id: true },
        });
        sent.push(row.id);
      }

      const page = await get(`/conversations/${id}/messages?limit=3`, userA1Id);
      expect(page.status).toBe(200);
      expect(page.body.hasMore).toBe(true);
      // Newest first: the last three inserted, reversed.
      expect(page.body.items.map((m: { id: string }) => m.id)).toEqual(
        [...sent].slice(-3).reverse(),
      );

      // Recovery: everything strictly newer than the second message — exactly what
      // a reconnecting client asks for.
      const recovered = await get(
        `/conversations/${id}/messages?after=${sent[1]}&limit=100`,
        userA1Id,
      );
      expect(recovered.status).toBe(200);
      expect(recovered.body.items.map((m: { id: string }) => m.id)).toEqual(
        [...sent].slice(2).reverse(),
      );
    });

    it('refuses an `after` anchor from another conversation', async () => {
      const other = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA3Id],
        name: 'گروه دیگر',
      });
      const foreign = await sendMessage(userA1Id, other.body.id, { body: 'لنگر بیگانه' });

      const res = await get(
        `/conversations/${conversationId}/messages?after=${foreign.body.id}`,
        userA1Id,
      );
      expect(res.status).toBe(404);
    });
  });

  describe('read state and unread counts', () => {
    let conversationId: string;

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه خوانده‌نشده',
      });
      conversationId = group.body.id;
    });

    it('counts only messages the caller did not send and has not read', async () => {
      const before = await get('/conversations/unread-count', userA2Id);

      await sendMessage(userA1Id, conversationId, { body: 'اولی' });
      await sendMessage(userA1Id, conversationId, { body: 'دومی' });
      // The recipient's own message must never count against them.
      await sendMessage(userA2Id, conversationId, { body: 'پاسخ' });

      const after = await get('/conversations/unread-count', userA2Id);
      expect(after.body.count).toBe(before.body.count + 2);

      // The sender sees only the reply as unread, not their own two messages.
      const senderView = await get(`/conversations/${conversationId}`, userA1Id);
      expect(senderView.body.unreadCount).toBe(1);
    });

    it('clears the conversation unread count on read, idempotently', async () => {
      const first = await post(`/conversations/${conversationId}/read`, userA2Id);
      expect(first.status).toBe(200);
      expect(first.body.conversationId).toBe(conversationId);

      const one = await get(`/conversations/${conversationId}`, userA2Id);
      expect(one.body.unreadCount).toBe(0);

      // Reading again is a no-op rather than an error, and never moves the cursor
      // backwards.
      const again = await post(`/conversations/${conversationId}/read`, userA2Id);
      expect(again.status).toBe(200);
      expect(new Date(again.body.lastReadAt).getTime()).toBeGreaterThanOrEqual(
        new Date(first.body.lastReadAt).getTime(),
      );

      const still = await get(`/conversations/${conversationId}`, userA2Id);
      expect(still.body.unreadCount).toBe(0);
    });

    it('keeps read state per member', async () => {
      await sendMessage(userA1Id, conversationId, { body: 'پیام تازه' });

      const recipient = await get(`/conversations/${conversationId}`, userA2Id);
      expect(recipient.body.unreadCount).toBe(1);

      await post(`/conversations/${conversationId}/read`, userA2Id);

      const cleared = await get(`/conversations/${conversationId}`, userA2Id);
      const other = await get(`/conversations/${conversationId}`, userA1Id);
      expect(cleared.body.unreadCount).toBe(0);
      // The other member's cursor was not touched by someone else reading.
      expect(other.body.unreadCount).toBe(1);
    });
  });

  describe('attachment binding ownership', () => {
    let conversationId: string;
    let otherConversationId: string;

    /**
     * Attachment rows are inserted directly rather than uploaded through the route.
     * The upload path needs MinIO, but the property under test is the BINDING
     * predicate (`uploadedBy` + `conversationId` + still unbound), which is pure
     * database logic — so this exercises it without depending on object storage
     * being reachable.
     */
    const makeAttachment = async (
      uploadedBy: string,
      convId: string,
      overrides: Record<string, unknown> = {},
    ) => {
      const row = await prisma.messageAttachment.create({
        data: {
          conversationId: convId,
          uploadedBy,
          fileName: 'sanad.pdf',
          mimeType: 'application/pdf',
          size: 1024,
          storageKey: `messaging/${convId}/${Math.random().toString(36).slice(2)}/sanad.pdf`,
          ...overrides,
          // Phase 7.28 §A: the fixture writes SCALAR foreign keys (`conversationId`,
          // `uploadedBy`) rather than nested relation connects, so the unchecked input is the
          // type of this call — the checked variant would demand `conversation` and `uploader`
          // objects the fixture does not build. `messaging-tenant-isolation.e2e-spec.ts` uses
          // the same variant for the same insert.
        } as Prisma.MessageAttachmentUncheckedCreateInput,
        select: { id: true },
      });
      return row.id;
    };

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه پیوست',
      });
      conversationId = group.body.id;

      const other = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA3Id],
        name: 'گروه پیوست دیگر',
      });
      otherConversationId = other.body.id;
    });

    it('binds the caller\'s own unbound attachment for this conversation', async () => {
      const attachmentId = await makeAttachment(userA1Id, conversationId);

      const res = await sendMessage(userA1Id, conversationId, {
        body: 'سند پیوست شد',
        attachmentIds: [attachmentId],
      });

      expect(res.status).toBe(201);
      expect(res.body.attachments.map((a: { id: string }) => a.id)).toEqual([attachmentId]);
      // The projection stops at the metadata: storageKey never crosses the boundary.
      expect(res.body.attachments[0]).not.toHaveProperty('storageKey');

      const row = await prisma.messageAttachment.findUnique({
        where: { id: attachmentId },
        select: { messageId: true },
      });
      expect(row?.messageId).toBe(res.body.id);
    });

    it('refuses an attachment uploaded by someone else', async () => {
      const theirs = await makeAttachment(userA2Id, conversationId);

      const res = await sendMessage(userA1Id, conversationId, {
        body: 'پیوست دیگری',
        attachmentIds: [theirs],
      });

      expect(res.status).toBe(400);

      // Refused, not silently skipped: the attachment is still unbound.
      const row = await prisma.messageAttachment.findUnique({
        where: { id: theirs },
        select: { messageId: true },
      });
      expect(row?.messageId).toBeNull();
    });

    it('refuses an attachment uploaded for a different conversation', async () => {
      const elsewhere = await makeAttachment(userA1Id, otherConversationId);

      const res = await sendMessage(userA1Id, conversationId, {
        body: 'پیوست جابجا شده',
        attachmentIds: [elsewhere],
      });

      expect(res.status).toBe(400);
    });

    it('refuses an attachment that is already bound to a message', async () => {
      const attachmentId = await makeAttachment(userA1Id, conversationId);

      const first = await sendMessage(userA1Id, conversationId, {
        body: 'اولین استفاده',
        attachmentIds: [attachmentId],
      });
      expect(first.status).toBe(201);

      const replay = await sendMessage(userA1Id, conversationId, {
        body: 'استفاده دوباره',
        attachmentIds: [attachmentId],
      });
      expect(replay.status).toBe(400);

      // Still bound to the FIRST message — a replay cannot steal it.
      const row = await prisma.messageAttachment.findUnique({
        where: { id: attachmentId },
        select: { messageId: true },
      });
      expect(row?.messageId).toBe(first.body.id);
    });

    it('refuses to resolve a download for a non-member', async () => {
      const attachmentId = await makeAttachment(userA1Id, conversationId);
      await sendMessage(userA1Id, conversationId, {
        body: 'برای دانلود',
        attachmentIds: [attachmentId],
      });

      const outsider = await get(`/conversations/attachments/${attachmentId}`, userA3Id);
      const foreign = await get(`/conversations/attachments/${attachmentId}`, userBId);

      expect(outsider.status).toBe(404);
      expect(foreign.status).toBe(404);
    });
  });

  describe('WebSocket handshake', () => {
    /**
     * The credential is exchanged BEFORE the upgrade: the access token goes to
     * `POST /messaging/socket-tickets` — an ordinary authenticated HTTPS request — and only the
     * resulting ONE-USE ticket is offered to the socket, in `Sec-WebSocket-Protocol`.
     *
     * A browser cannot set an `Authorization` header on a WebSocket, and putting the access token
     * in the URL instead would put a reusable credential into every access log and proxy trace on
     * the way. Every unverifiable case below must close with 4401 rather than linger anonymous.
     */
    it('spends a ticket minted from a valid session and announces the connection', async () => {
      const accessToken = await signToken(userA1Id);
      const ticket = await ticketFor(userA1Id, accessToken);

      const harness = await openWithTicket(ticket);

      const ready = await harness.waitFor('connection.ready');
      expect(ready).toEqual({ userId: userA1Id });
      // The credential is consumed by the handshake, so the ticket is dead the moment it arrived.
      expect(harness.socket.url).not.toContain(ticket);

      harness.close();
      await harness.closed;
    });

    /**
     * ONE TICKET, ONE SOCKET. The second handshake offers the same string and is refused, which is
     * the whole reason the credential is a ticket rather than a token: nothing that recorded the
     * handshake — a log, a trace, a proxy — holds anything that opens another one.
     */
    it('refuses a replay of a ticket that was already spent', async () => {
      const ticket = await ticketFor(userA1Id);

      const first = await openWithTicket(ticket);
      await first.waitFor('connection.ready');

      const replay = await openWithTicket(ticket);
      const { code } = await replay.closed;
      expect(code).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    it('closes a handshake that presents no ticket at all with 4401', async () => {
      const harness = await openWithTicket(undefined);

      const { code } = await harness.closed;
      expect(code).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    /**
     * The issuance route is behind the same guard as the rest of the authenticated API and takes
     * NO body, so the identity a ticket is bound to is the one the guard resolved — there is no
     * request field anywhere in this contract that could ask for someone else's ticket.
     *
     * (This suite runs a stand-in HTTP guard, so what is asserted here is the CONTRACT: a ticket
     * is only ever minted for the caller, and the socket it opens is bound to that same caller.
     * The trust judgment of the token itself is the guard chain's, exercised by the guard's own
     * suite.)
     */
    it('mints a ticket for the authenticated caller, and only them', async () => {
      const res = await request(app.getHttpServer())
        .post('/messaging/socket-tickets')
        .set('x-user-id', userA1Id);

      expect(res.status).toBe(201);
      expect(res.body.expiresIn).toBe(30);
      expect(res.body.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // A credential in a response body must never be cached, by anything.
      expect(res.headers['cache-control']).toContain('no-store');

      const harness = await openWithTicket(res.body.ticket);
      expect(await harness.waitFor('connection.ready')).toEqual({ userId: userA1Id });
    });

    it('refuses to mint a ticket with no session at all', async () => {
      // No `x-user-id` and no bearer token: the guard refuses before the handler runs.
      const res = await request(app.getHttpServer()).post('/messaging/socket-tickets');

      expect(res.status).toBe(401);
      expect(res.body).not.toHaveProperty('ticket');
    });

    /**
     * The signature alone is not the whole story, and WHAT "not the whole story" MEANS depends on
     * the trust level — so both answers are asserted here rather than one being assumed:
     *
     *   * `legacy` — `tokenVersion` is Core's column and the strategy re-reads it on every
     *     authenticated request, so a bumped version cannot even buy a ticket: the refusal has
     *     moved to issuance, which is where a credential is presented now.
     *   * `deployment` — `ver` is a claim of an RS256 token signed by this platform, and revocation
     *     is the deny-set's job (ADR-0006 §C1), so a higher `ver` is not by itself a refusal and the
     *     connection is accepted. No Core read happens on this path.
     */
    it('answers a stale token version the way this trust level defines it', async () => {
      if (TRUST === 'legacy') {
        const stale = await signToken(userA2Id, { tokenVersion: 999 });
        const res = await request(app.getHttpServer())
          .post('/messaging/socket-tickets')
          .set('x-user-id', userA2Id)
          .set('authorization', `Bearer ${stale}`);

        expect(res.status).toBe(401);
        return;
      }

      const harness = await openAs(userA2Id, { tokenVersion: 999 });

      expect(await harness.waitFor('connection.ready')).toEqual({ userId: userA2Id });
      harness.close();
      await harness.closed;
    });

    /**
     * PHASE 7.29 — THIS TEST USED TO ASSERT THE OPPOSITE, AND THAT IS THE POINT.
     *
     * Under asymmetric trust the verified claims were the whole authority, so a token whose account had
     * been DELETED still opened a socket: the signature was valid, and nothing asked whether the
     * identity still existed. The suite asserted that behaviour "so it cannot change silently", and it
     * is recorded in Phase 7.28 §D as finding F-728-01.
     *
     * This phase changes the contract on purpose: `PrincipalStatusGuard` (HTTP) and the gateway's
     * handshake/re-validation (socket) now ask the durable row, so a deleted account is refused at
     * BOTH trust levels — at issuance where the token is judged, and at the handshake where the
     * ticket's durable identity is. The assertion is therefore strengthened rather than relaxed:
     * the pre-7.29 answer is now a failure, and it cannot come back without this test going red.
     */
    it('refuses a session whose user no longer exists, at BOTH trust levels', async () => {
      const ghost = await makeUser({ tenantId: tenantAId, firstName: 'حذف', lastName: 'شده' });
      const token = await signToken(ghost.id);
      await prisma.user.delete({ where: { id: ghost.id } });

      if (TRUST === 'legacy') {
        const res = await request(app.getHttpServer())
          .post('/messaging/socket-tickets')
          .set('x-user-id', ghost.id)
          .set('authorization', `Bearer ${token}`);
        expect(res.status).toBe(401);
        return;
      }

      // The ticket is minted from a signature-valid token — the durable row is the only thing that
      // can refuse it, and the handshake is where it is asked.
      const harness = await openWithTicket(await ticketFor(ghost.id, token));

      const { code } = await harness.closed;
      expect(code).toBe(WS_CLOSE_UNAUTHORIZED);
    });
  });

  describe('WebSocket events', () => {
    let conversationId: string;

    /**
     * Phase 7.28 §B: the socket is tracked by the RUN'S registry, not by an array this describe
     * owns. That ordering matters on the failure path — an array pushed at the end of a helper is
     * simply never reached when the helper throws, while the registry is written before the
     * handshake even settles.
     */
    const connect = async (userId: string): Promise<OpenHarness> => {
      const harness = await openAs(userId);
      await harness.waitFor('connection.ready');
      return harness;
    };

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه سوکت',
      });
      conversationId = group.body.id;
    });

    it('subscribing doubles as the authorization probe and returns page one', async () => {
      const harness = await connect(userA1Id);

      emit(harness, 'conversation.subscribe', { conversationId });
      const page = await harness.waitFor('conversation.subscribed');

      expect(page.conversationId).toBe(conversationId);
      expect(Array.isArray(page.items)).toBe(true);
      expect(typeof page.hasMore).toBe('boolean');
    });

    it('refuses a subscribe to a conversation the socket is not a member of', async () => {
      const harness = await connect(userA3Id);

      emit(harness, 'conversation.subscribe', { conversationId });
      const error = await harness.waitFor('error');

      // Same message the HTTP route produces — the socket is not a looser interface.
      expect(error.message).toBe('Conversation not found');
      // And no subscription was granted.
      expect(harness.events.some((f) => f.event === 'conversation.subscribed')).toBe(false);
    });

    it('rejects a malformed payload without closing the socket', async () => {
      const harness = await connect(userA1Id);

      emit(harness, 'conversation.subscribe', { conversationId: 'not-a-uuid' });
      const error = await harness.waitFor('error');
      expect(error.message).toBe('Validation failed');

      // The connection survives one bad frame and still serves a good one.
      emit(harness, 'conversation.subscribe', { conversationId });
      const page = await harness.waitFor('conversation.subscribed');
      expect(page.conversationId).toBe(conversationId);
    });

    it('delivers a socket send to every member, including the sender', async () => {
      const sender = await connect(userA1Id);
      const recipient = await connect(userA2Id);

      const body = `از سوکت ${Date.now()}`;
      emit(sender, 'message.send', { conversationId, body });

      const [mine, theirs] = await Promise.all([
        sender.waitFor('message.created'),
        recipient.waitFor('message.created'),
      ]);

      // No separate echo: the sender receives their own message through the same
      // member fan-out everybody else does, so the two payloads are identical.
      expect(mine.id).toBe(theirs.id);
      expect(mine.body).toBe(body);
      expect(mine.senderId).toBe(userA1Id);

      // Persisted before it was ever published.
      const row = await prisma.message.findUnique({
        where: { id: mine.id },
        select: { conversationId: true, senderId: true, body: true },
      });
      expect(row).toEqual({ conversationId, senderId: userA1Id, body });
    });

    it('takes the sender from the socket, never from the payload', async () => {
      const harness = await connect(userA1Id);

      // `senderId` is not part of WsSendMessageDto, and forbidNonWhitelisted is on,
      // so an attempt to name a sender is rejected rather than honoured.
      emit(harness, 'message.send', {
        conversationId,
        body: 'جعل از سوکت',
        senderId: userA2Id,
      });

      const error = await harness.waitFor('error');
      expect(error.message).toBe('Validation failed');

      const forged = await prisma.message.count({
        where: { conversationId, senderId: userA2Id, body: 'جعل از سوکت' },
      });
      expect(forged).toBe(0);
    });

    it('relays typing state from the event name, not the payload, and never to the author', async () => {
      const author = await connect(userA1Id);
      const peer = await connect(userA2Id);

      // A `typing.stop` carrying `isTyping: true` must still stop: the two cannot
      // contradict each other because the state comes from the event name.
      emit(author, 'typing.stop', { conversationId, isTyping: true });
      const stopped = await peer.waitFor('typing.changed');

      expect(stopped).toEqual({ conversationId, userId: userA1Id, isTyping: false });
      // The author is never told that they are typing.
      expect(author.events.some((f) => f.event === 'typing.changed')).toBe(false);
    });

    it('advances the read cursor over the socket', async () => {
      await sendMessage(userA1Id, conversationId, { body: 'برای علامت خواندن' });

      const harness = await connect(userA2Id);
      emit(harness, 'message.read', { conversationId });
      const ack = await harness.waitFor('message.read');

      expect(ack.conversationId).toBe(conversationId);
      expect(ack.userId).toBe(userA2Id);

      const membership = await prisma.conversationMember.findFirst({
        where: { conversationId, userId: userA2Id },
        select: { lastReadAt: true },
      });
      expect(membership?.lastReadAt).toBeTruthy();
    });

    /**
     * Phase 7.27: the payload is `{ userId, status, lastSeenAt }` — `lastSeenAt` arrived with durable
     * last-seen, and this assertion used to compare WHOLE objects against `{ userId, status }`, so it
     * failed on the extra (deliberate) field rather than on anything about presence. The replacement
     * pins the contract instead of loosening it: the exact key set per row, the status of every
     * member, and the documented rule that a connected member has no last-seen moment.
     */
    it('reports presence only to members, and only for connected members', async () => {
      type PresenceRow = { userId: string; status: string; lastSeenAt: string | null };

      const offline = await get(`/conversations/${conversationId}/presence`, userA1Id);
      expect(offline.status).toBe(200);

      const offlineById = new Map(
        (offline.body as PresenceRow[]).map((row) => [row.userId, row] as const),
      );
      // Members only — and no invented fields on any row.
      expect([...offlineById.keys()].sort()).toEqual([userA1Id, userA2Id].sort());
      for (const row of offlineById.values()) {
        expect(Object.keys(row).sort()).toEqual(['lastSeenAt', 'status', 'userId']);
        expect(row.status).toBe('offline');
      }

      await connect(userA2Id);

      const online = await get(`/conversations/${conversationId}/presence`, userA1Id);
      const peer = (online.body as PresenceRow[]).find((row) => row.userId === userA2Id);
      expect(peer?.status).toBe('online');
      // Online means "has a live socket", so there is no last-seen moment to report.
      expect(peer?.lastSeenAt).toBeNull();

      // A non-member cannot read presence at all.
      const outsider = await get(`/conversations/${conversationId}/presence`, userA3Id);
      expect(outsider.status).toBe(404);
    });
  });

  /**
   * Phase 49F-2: the properties that only appear once the socket, the durable store
   * and the notification centre are exercised TOGETHER.
   *
   * Each test here asserts something no earlier test does: that a gap while the
   * socket is down is fully recoverable from Postgres, that ordering survives
   * concurrency, that the aggregate badge agrees with the per-conversation ones, and
   * that an offline recipient — and only an offline recipient — is notified.
   */
  describe('reconnect recovery, ordering under concurrency, and notification integration', () => {
    let conversationId: string;

    /** Tracked by the run's registry (Phase 7.28 §B) — see `connect` in the describe above. */
    const connect = async (userId: string): Promise<OpenHarness> => {
      const harness = await openAs(userId);
      await harness.waitFor('connection.ready');
      return harness;
    };

    /** Closes one socket now, without waiting for the run's teardown. */
    const disconnect = async (harness: OpenHarness) => {
      await harness.destroy();
    };

    /**
     * Waits until at least `count` frames named `event` have arrived.
     *
     * Distinct from `waitFor`, which resolves on the FIRST match: the ordering and
     * duplication assertions need the whole set, not the earliest element.
     */
    const waitForFrames = <K extends keyof SocketPayloads & string>(
      harness: OpenHarness,
      event: K,
      count: number,
      timeoutMs = 8000,
    ): Promise<SocketPayloads[K][]> => harness.waitForFrames(event, count, timeoutMs);

    /** Server-side truth for the page ordering: newest first, id breaking ties. */
    const storedIdsDescending = async (id: string) => {
      const rows = await prisma.message.findMany({
        where: { conversationId: id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      return rows.map((row) => row.id);
    };

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه بازیابی',
      });
      conversationId = group.body.id;
    });

    /**
     * The reconnect contract: nothing sent while a client was disconnected is lost,
     * because the message was durable before it was ever published. The client asks
     * for everything strictly newer than the last id it holds.
     */
    it('recovers every message missed while the socket was down, in order and exactly once', async () => {
      const recipient = await connect(userA2Id);

      // Page one arrives with the subscription and seeds the recovery anchor —
      // exactly how the browser client obtains it.
      emit(recipient, 'conversation.subscribe', { conversationId });
      const subscribed = await recipient.waitFor('conversation.subscribed');
      expect(subscribed.conversationId).toBe(conversationId);

      const seed = await sendMessage(userA1Id, conversationId, { body: 'قبل از قطع اتصال' });
      expect(seed.status).toBe(201);
      const anchor = (await recipient.waitFor('message.created')).id;
      expect(anchor).toBe(seed.body.id);

      await disconnect(recipient);

      // Sent while nobody is listening. Each send still commits and still returns.
      const missed: string[] = [];
      for (let i = 0; i < 4; i++) {
        const res = await sendMessage(userA1Id, conversationId, { body: `آفلاین ${i + 1}` });
        expect(res.status).toBe(201);
        missed.push(res.body.id);
      }

      const reconnected = await connect(userA2Id);

      const recovered = await get(
        `/conversations/${conversationId}/messages?after=${anchor}&limit=100`,
        userA2Id,
      );
      expect(recovered.status).toBe(200);

      // The API is newest-first; the client replays oldest-first. Both the set and
      // the order must match what was sent, with no repeats and no anchor echo.
      const recoveredIds = recovered.body.items.map((m: { id: string }) => m.id);
      expect(recoveredIds).toEqual([...missed].reverse());
      expect(new Set(recoveredIds).size).toBe(recoveredIds.length);
      expect(recoveredIds).not.toContain(anchor);

      // Recovery is a pure read: asking twice returns the same window, so a retried
      // reconnect cannot duplicate anything.
      const again = await get(
        `/conversations/${conversationId}/messages?after=${anchor}&limit=100`,
        userA2Id,
      );
      expect(again.body.items.map((m: { id: string }) => m.id)).toEqual(recoveredIds);

      // Nothing arrived over the new socket for the gap — it is HTTP that closes it.
      expect(reconnected.events.filter((f) => f.event === 'message.created')).toHaveLength(0);
    });

    /**
     * Rapid-fire from a single sender: ten sends issued together must produce ten
     * distinct messages, delivered once each, in an order the page read agrees with.
     */
    it('keeps rapid-fire sends from one sender distinct, delivered once, and consistently ordered', async () => {
      const burst = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه رگبار',
      });
      const burstId = burst.body.id;

      const recipient = await connect(userA2Id);

      const responses = await Promise.all(
        Array.from({ length: 10 }, (_unused, i) =>
          sendMessage(userA1Id, burstId, {
            body: `رگبار ${i + 1}`,
            clientMessageId: `burst-${now}-${i}`,
          }),
        ),
      );

      for (const res of responses) expect(res.status).toBe(201);
      const sentIds = responses.map((res) => res.body.id);
      expect(new Set(sentIds).size).toBe(10);

      const frames = await waitForFrames(recipient, 'message.created', 10);
      // Phase 7.28 §A: the payload is the product's `MessageDto`, so `.id` needs no cast.
      const deliveredIds = frames.map((message) => message.id);
      // Delivered exactly once each, and nothing beyond what was sent.
      expect(new Set(deliveredIds).size).toBe(10);
      expect([...deliveredIds].sort()).toEqual([...sentIds].sort());

      // The page read reproduces the stored (createdAt, id) order exactly.
      const page = await get(`/conversations/${burstId}/messages?limit=100`, userA2Id);
      expect(page.status).toBe(200);
      expect(page.body.items.map((m: { id: string }) => m.id)).toEqual(
        await storedIdsDescending(burstId),
      );
    });

    /**
     * Two senders writing at once. Both members must converge on the same total set
     * and the same ordering — there is no per-sender stream that could interleave
     * differently for different readers.
     */
    it('converges both members on one order when two senders write concurrently', async () => {
      const race = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه همزمان',
      });
      const raceId = race.body.id;

      const first = await connect(userA1Id);
      const second = await connect(userA2Id);

      await Promise.all([
        ...Array.from({ length: 5 }, (_unused, i) =>
          sendMessage(userA1Id, raceId, { body: `الف ${i + 1}` }),
        ),
        ...Array.from({ length: 5 }, (_unused, i) =>
          sendMessage(userA2Id, raceId, { body: `ب ${i + 1}` }),
        ),
      ]);

      const mine = (await waitForFrames(first, 'message.created', 10)).map((m) => m.id);
      const theirs = (await waitForFrames(second, 'message.created', 10)).map((m) => m.id);

      // Same ten messages for both, once each — the sender's own copy comes through
      // the same member fan-out as everyone else's.
      expect(new Set(mine).size).toBe(10);
      expect(new Set(theirs).size).toBe(10);
      expect([...mine].sort()).toEqual([...theirs].sort());

      const stored = await storedIdsDescending(raceId);
      expect(stored).toHaveLength(10);
      expect([...stored].sort()).toEqual([...mine].sort());

      const asA = await get(`/conversations/${raceId}/messages?limit=100`, userA1Id);
      const asB = await get(`/conversations/${raceId}/messages?limit=100`, userA2Id);
      expect(asA.body.items.map((m: { id: string }) => m.id)).toEqual(stored);
      expect(asB.body.items.map((m: { id: string }) => m.id)).toEqual(stored);
    });

    /**
     * The header badge and the rail must never disagree: the aggregate is derived
     * from the same per-member predicate, not stored separately.
     */
    it('keeps the aggregate unread count equal to the sum of per-conversation counts', async () => {
      const extra = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه شمارش',
      });

      await sendMessage(userA1Id, conversationId, { body: 'شمارش الف' });
      await sendMessage(userA1Id, extra.body.id, { body: 'شمارش ب' });
      await sendMessage(userA1Id, extra.body.id, { body: 'شمارش ج' });

      const rail = await get('/conversations?limit=100', userA2Id);
      const aggregate = await get('/conversations/unread-count', userA2Id);

      expect(rail.status).toBe(200);
      expect(aggregate.status).toBe(200);

      const summed = rail.body.items.reduce(
        (total: number, item: { unreadCount: number }) => total + item.unreadCount,
        0,
      );
      expect(aggregate.body.count).toBe(summed);
      expect(aggregate.body.count).toBeGreaterThanOrEqual(3);

      // Reading one conversation reduces the aggregate by exactly that
      // conversation's share, and never below zero.
      const cleared = rail.body.items.find(
        (item: { id: string }) => item.id === extra.body.id,
      ).unreadCount;
      await post(`/conversations/${extra.body.id}/read`, userA2Id);

      const afterRead = await get('/conversations/unread-count', userA2Id);
      expect(afterRead.body.count).toBe(aggregate.body.count - cleared);
      expect(afterRead.body.count).toBeGreaterThanOrEqual(0);
    });

    /**
     * Notification integration is deliberately OFFLINE-ONLY: someone whose socket is
     * open has already seen the message, so notifying them would duplicate it.
     */
    it('notifies an offline recipient only, referencing the message it came from', async () => {
      const offlineSend = await sendMessage(userA1Id, conversationId, {
        body: 'اعلان برای کاربر آفلاین',
      });
      expect(offlineSend.status).toBe(201);

      const notification = await prisma.notification.findFirst({
        where: {
          userId: userA2Id,
          sourceType: 'messaging.message',
          sourceId: offlineSend.body.id,
        },
        select: { body: true, type: true, readAt: true },
      });

      expect(notification).toBeTruthy();
      expect(notification?.type).toBe('INFORMATION');
      expect(notification?.readAt).toBeNull();
      // A plain-text preview of the body, never markup.
      expect(notification?.body).toBe('اعلان برای کاربر آفلاین');

      // The sender never notifies themselves.
      const selfNotified = await prisma.notification.count({
        where: {
          userId: userA1Id,
          sourceType: 'messaging.message',
          sourceId: offlineSend.body.id,
        },
      });
      expect(selfNotified).toBe(0);

      // Now the recipient is connected: the next message is delivered live, so no
      // notification is written for it.
      const recipient = await connect(userA2Id);
      const liveSend = await sendMessage(userA1Id, conversationId, {
        body: 'اعلان نباید ساخته شود',
      });
      expect(liveSend.status).toBe(201);
      await recipient.waitFor('message.created');

      const whileOnline = await prisma.notification.count({
        where: { userId: userA2Id, sourceType: 'messaging.message', sourceId: liveSend.body.id },
      });
      expect(whileOnline).toBe(0);
    });

    /**
     * The per-message attachment cap is a DTO bound, so it is refused by the
     * ValidationPipe before the service or the database is reached.
     */
    it('refuses more attachments on one message than the cap allows', async () => {
      const tooMany = Array.from(
        { length: MAX_ATTACHMENTS_PER_MESSAGE + 1 },
        (_unused, i) => `2222${i}222-2222-4222-8222-222222222222`,
      );

      const res = await sendMessage(userA1Id, conversationId, {
        body: 'پیوست بیش از حد',
        attachmentIds: tooMany,
      });

      expect(res.status).toBe(422);
      // Refused before any binding was attempted.
      const bound = await prisma.messageAttachment.count({ where: { id: { in: tooMany } } });
      expect(bound).toBe(0);
    });

    /**
     * The one place the REAL upload route and object storage are exercised.
     *
     * The rest of the attachment coverage inserts rows directly, because the
     * property under test there is the binding predicate. Here the point is the
     * whole path: multipart upload → stored object → bound to a message →
     * authorized download → refused for a non-member.
     *
     * Skipped rather than failed when object storage is unreachable, so the suite
     * stays honest about what it actually proved instead of reporting a storage
     * outage as a messaging defect.
     */
    it('uploads, binds and authorizes a real attachment download', async () => {
      // 1x1 PNG, the same fixture shape media.e2e-spec.ts uses.
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
        'base64',
      );

      const upload = await post(`/conversations/${conversationId}/attachments`, userA1Id)
        .attach('file', png, { filename: 'گزارش نهایی.png', contentType: 'image/png' })
        .catch(() => null);

      if (!upload || upload.status === 500) {
        console.warn('[49F-2] Object storage unreachable — real attachment path not verified');
        return;
      }

      expect(upload.status).toBe(201);
      // Metadata only: storageKey never crosses the boundary.
      expect(upload.body).not.toHaveProperty('storageKey');
      expect(upload.body.mimeType).toBe('image/png');
      expect(upload.body.size).toBe(png.length);
      // The non-ASCII filename is reduced to a safe bounded basename server-side.
      expect(upload.body.fileName).toMatch(/^[A-Za-z0-9._-]+$/);

      const attachmentId = upload.body.id;

      // Still inert: uploaded, owned, but bound to no message.
      const pending = await prisma.messageAttachment.findUnique({
        where: { id: attachmentId },
        select: { messageId: true, uploadedBy: true, conversationId: true },
      });
      expect(pending).toEqual({
        messageId: null,
        uploadedBy: userA1Id,
        conversationId,
      });

      const sent = await sendMessage(userA1Id, conversationId, {
        body: 'فایل پیوست واقعی',
        attachmentIds: [attachmentId],
      });
      expect(sent.status).toBe(201);
      expect(sent.body.attachments.map((a: { id: string }) => a.id)).toEqual([attachmentId]);

      const download = await get(`/conversations/attachments/${attachmentId}`, userA1Id);
      expect(download.status).toBe(200);
      expect(typeof download.body.url).toBe('string');
      expect(download.body.url.length).toBeGreaterThan(0);
      expect(download.body).not.toHaveProperty('storageKey');

      // The other member may download it too — it is their conversation as well.
      const peerDownload = await get(`/conversations/attachments/${attachmentId}`, userA2Id);
      expect(peerDownload.status).toBe(200);

      // A same-tenant non-member and a cross-tenant user are both indistinguishable
      // from an attachment that does not exist.
      const outsider = await get(`/conversations/attachments/${attachmentId}`, userA3Id);
      const foreign = await get(`/conversations/attachments/${attachmentId}`, userBId);
      expect(outsider.status).toBe(404);
      expect(foreign.status).toBe(404);
      expect(outsider.body.message).toBe(foreign.body.message);

      // And a non-member cannot upload into the conversation at all.
      const intrusion = await post(`/conversations/${conversationId}/attachments`, userA3Id)
        .attach('file', png, { filename: 'intrusion.png', contentType: 'image/png' });
      expect(intrusion.status).toBe(404);
    });
  });

  /**
   * Phase 7.28 §B — the teardown, exercised on the failure paths a green run never reaches.
   *
   * Each test below deliberately leaves a socket OPEN: that is the only way to prove cleanup does
   * not depend on the test body finishing cleanly. Two mechanisms are under test, and they are
   * separate on purpose — the per-test `afterEach` (which must find and close whatever the run
   * registered) and the run-level `afterAll` (which must survive its own partial failures).
   *
   * What a test here can assert is the state BEFORE teardown (`readyState === OPEN`, the socket is
   * tracked); what proves the cleanup is the `afterEach` assertion that the registry ends empty on
   * every one of the 60-odd tests in this file, plus Jest's own "did not exit" warning staying
   * silent with `forceExit` off.
   */
  describe('socket teardown under failure', () => {
    let conversationId: string;

    const captureFailure = (assert: () => void): string => {
      try {
        assert();
        return '';
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    };

    beforeAll(async () => {
      const group = await post('/conversations', userA1Id).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'گروه پاک‌سازی',
      });
      conversationId = group.body.id;
    });

    it('leaves a socket it opened tracked, so teardown — not the test body — closes it', async () => {
      const harness = await openAs(userA1Id);
      await harness.waitFor('connection.ready');

      expect(harness.socket.readyState).toBe(WebSocket.OPEN);
      expect(sockets.labels).toHaveLength(1);

      // A REAL assertion failure, captured so the socket survives into teardown. This is the
      // "assertion fails before subscribing" path: no frame was ever sent, and nothing in the test
      // body closes the socket — the `afterEach` has to.
      const failure = captureFailure(() => expect('a same-tenant non-member').toBe('404'));
      expect(failure).toContain('404');
      expect(harness.socket.readyState).toBe(WebSocket.OPEN);
    });

    it('starts the next test with no socket inherited from the previous one', () => {
      // The previous test's socket was closed by the shared `afterEach`; this asserts the property
      // that makes per-test isolation real rather than hoped for.
      expect(sockets.size).toBe(0);
    });
it('closes a socket whose frame never arrived, and cancels the waiter with it', async () => {
      const harness = await openAs(userA2Id);
      await harness.waitFor('connection.ready');

      // Presence is not announced on a handshake, so this can only end in a timeout — the exact
      // five-second stall Phase 7.27 mistook for a product hang. 80ms keeps it cheap.
      await expect(harness.waitFor('typing.changed', 80)).rejects.toThrow(
        /Timed out waiting for 'typing.changed'/,
      );

      const pending = harness.waitFor('message.created', 5000);
      const cancelled = expect(pending).rejects.toThrow();
      const before = { ...harnessStats };

      // Teardown runs after this body; the waiter above must die with the socket instead of holding
      // the event loop for the rest of its budget.
      expect(harness.socket.readyState).toBe(WebSocket.OPEN);
      await sockets.destroyAll();
      await cancelled;

      expect(harness.socket.readyState).toBe(WebSocket.CLOSED);
      expect(harnessStats.waitersCancelled).toBeGreaterThan(before.waitersCancelled);
    });

    it('closes every socket of a multi-socket test', async () => {
      const first = await openAs(userA1Id);
      const second = await openAs(userA2Id);
      const third = await openAs(userA2Id);
      await Promise.all([
        first.waitFor('connection.ready'),
        second.waitFor('connection.ready'),
        third.waitFor('connection.ready'),
      ]);

      expect(sockets.size).toBe(3);

      const report = await sockets.destroyAll();
      expect(report.closed).toBe(3);
      expect(report.failures).toEqual([]);
      expect([first, second, third].every((harness) => harness.destroyed)).toBe(true);
      expect(first.socket.readyState).toBe(WebSocket.CLOSED);
    });

    it('keeps a socket that never opened out of the registry', async () => {
      // Port 1 is refused immediately on this platform, so this is the "handshake could not be made
      // at all" path: the attempt must fail WITHOUT leaving a handle behind.
      await expect(
        openSocketHarness<SocketPayloads>({
          url: 'ws://127.0.0.1:1/ws/messaging',
          registry: sockets,
          openTimeoutMs: 2000,
        }),
      ).rejects.toThrow();

      expect(sockets.size).toBe(0);
    });

    it('is idempotent: repeating the run teardown closes nothing and fails nothing', async () => {
      const harness = await openAs(userA1Id);
      await harness.waitFor('connection.ready');

      const first = await sockets.destroyAll();
      const second = await sockets.destroyAll();

      expect(first.closed).toBe(1);
      expect(second).toEqual({ closed: 0, alreadyClosed: 0, failures: [] });
    });

    it('has nothing left to close once the suite is done with it', async () => {
      // The fixture this describe created is real, and the only thing asserted here is that the
      // socket layer is empty: no registry entry, no open socket, no waiter. Timers are covered by
      // the process exiting on its own with `forceExit` off.
      const harness = await openAs(userA1Id);
      await harness.waitFor('connection.ready');
      await sockets.destroyAll();

      expect(sockets.size).toBe(0);
      expect(harness.socket.readyState).toBe(WebSocket.CLOSED);
      expect(conversationId).toMatch(/^[0-9a-f-]{36}$/);
    });
  });
});





