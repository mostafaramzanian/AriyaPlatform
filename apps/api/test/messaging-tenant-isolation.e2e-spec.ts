import jwt from 'jsonwebtoken';
import * as fs from 'fs';
import * as path from 'path';
import { Test } from '@nestjs/testing';
import {
  INestApplication,
  UnprocessableEntityException,
  ValidationPipe,
  WebSocketAdapter,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { WsAdapter } from '@nestjs/platform-ws';
import { ValidationError } from 'class-validator';
import { AddressInfo } from 'net';
import { WebSocket } from 'ws';
import request from 'supertest';
// The create-input types come from the CORE client this suite actually writes through
// (`PrismaService` extends `generated/core-client`). The root `@prisma/client` project is the
// deprecated all-in-one schema and has no `User` model, so it cannot type these fixture writes.
import type { Prisma } from '../src/generated/core-client';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaModule } from '../src/database/prisma.module';
import { MessagingModule } from '../src/messaging/messaging.module';
import { WS_CLOSE_UNAUTHORIZED } from '../src/messaging/messaging.gateway';
import { JwtStrategy } from '../src/auth/strategies/jwt.strategy';
import { TenantContextInterceptor } from '../src/tenant/tenant-context.interceptor';
import { TenantModule } from '../src/tenant/tenant.module';
import { TokenAuthModule } from '../src/platform/auth/token-auth.module';
import { TOKEN_AUDIENCE, TOKEN_ISSUER } from '../src/platform/auth/token-contract';
import {
  issueSocketTicket,
  socketProtocols,
} from './support/messaging-socket-harness';

/**
 * Phase 7.26 — S12: TENANT ISOLATION, PROVED BETWEEN TWO REAL TENANTS.
 *
 * WHAT THIS SUITE IS, AND WHAT IT DELIBERATELY IS NOT
 * ---------------------------------------------------
 * Phase 7.25 could not close S12 because the dev database held exactly one tenant, and
 * fabricating a second one inside that shared database would have been a change nobody could
 * own or cleanly undo. This suite answers that with a fixture that is isolated by
 * CONSTRUCTION rather than by convention: it refuses to run at all unless
 * `CORE_DATABASE_URL` points at the disposable database `core_db_p726iso`, created for this
 * run from the project's own core migration chain and never shared with `core_db`.
 *
 * Inside that database two tenants, four users, two conversations, two messages and two
 * attachments are created, and then every cross-tenant path the API exposes is attacked with
 * a VALID, fully verified credential of the other tenant:
 *
 *   * identity is a REAL RS256 access token signed with the deployment's configured key and
 *     verified by the real `JwtStrategy` and `TokenVerifier` — not a test stand-in guard, so
 *     the `tid` claim under attack travels the same path it travels in production;
 *   * the HTTP surface is the real controller, the real global `ValidationPipe` and the real
 *     `TenantContextInterceptor`, which resolves the tenant from the verified claims;
 *   * the socket is a genuine RFC 6455 upgrade against a listening server, authenticated at
 *     handshake time by the same verifier the HTTP path uses.
 *
 * A negative result is only counted when the refusal is CONTRACTUAL (404, never a 500 or a
 * body-bearing 403) AND the response, the socket frames and the database afterwards carry
 * none of the other tenant's content. "It answered an error" is not isolation; "it answered
 * an error and nothing of the other tenant crossed the boundary" is.
 *
 * NOTE ON THE TOKEN PATH: when asymmetric signing material is configured (the dev `.env` is),
 * `tid`/`ver` are authoritative and no Core read happens; when only `JWT_SECRET` is
 * configured the suite mints a legacy HS256 token instead and the tenant is resolved from
 * Core, exactly as the platform's dual-trust contract prescribes. Both minters exist here;
 * which one runs is decided by configuration, never by the test's convenience.
 */

/** The disposable database this suite insists on. Anything else is a refused run. */
const REQUIRED_DATABASE = 'core_db_p726iso';

/** Sentinels: unique to this run, so a leak is detectable by substring rather than inference. */
const B_CONVERSATION_NAME = 'P726-ISO-B-THREAD-bmust-never-leak';
const B_MESSAGE_BODY = 'P726LEAKB2-b-message-body';
const B_ATTACHMENT_FILE = 'p726-iso-b-secret.pdf';
const B_STORAGE_KEY_PREFIX = 'messaging/p726-iso-b/';
const B_INJECT_BODY = 'P726LEAK-INJECTED-VIA-A';

const A_MESSAGE_BODY = 'P726-A-own-message';
const A_ATTACHMENT_FILE = 'p726-iso-a-own.pdf';

const FORBIDDEN_IN_BODY = [
  B_CONVERSATION_NAME,
  B_MESSAGE_BODY,
  B_ATTACHMENT_FILE,
  B_STORAGE_KEY_PREFIX,
];

interface SocketFrame {
  event: string;
  data: unknown;
}

interface NegativeResult {
  path: string;
  status: number;
  expected: number;
  leaked: boolean;
}

interface SocketHarness {
  socket: WebSocket;
  events: SocketFrame[];
  waitFor(event: string, timeoutMs?: number): Promise<unknown>;
  waitForClose(): Promise<number>;
  close(): void;
  /** Frames received in the next `ms`, so "nothing arrived" can be asserted explicitly. */
  settle(ms: number): Promise<SocketFrame[]>;
}

describe('Phase 7.26 — tenant isolation between two real tenants (HTTP + WebSocket)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let port: number;

  const runId = `p726-${Date.now()}`;
  const negatives: NegativeResult[] = [];
  const socketObservations: string[] = [];
  const manifest: Record<string, string> = {};

  let tenantAId: string;
  let tenantBId: string;
  let userA1Id: string;
  let userA2Id: string;
  let userB1Id: string;
  let userB2Id: string;
  let conversationAId: string;
  let conversationBId: string;
  let messageAId: string;
  let messageBId: string;
  let attachmentAId: string;
  let attachmentBId: string;

  const createdUsers: string[] = [];

  // ---------------------------------------------------------------- token minting

  /**
   * The signing material this deployment actually has. Read once, so the minters below state
   * which trust level they produce instead of assuming one.
   */
  const signingKeys: { kid?: string; privateKey?: string }[] = (() => {
    const raw = process.env.JWT_SIGNING_KEYS;
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as { kid?: string; privateKey?: string }[]) : [];
    } catch {
      return [];
    }
  })();

  const activeKey = (() => {
    const kid = process.env.JWT_ACTIVE_KEY_ID;
    return signingKeys.find((entry) => entry.kid === kid) ?? signingKeys[0];
  })();

  const legacySecret = process.env.JWT_SECRET || 'dev-secret-key-change-in-production';

  /**
   * An access token for one user of one tenant. Asymmetric when key material is configured
   * (the `tid` claim is then the authority the platform trusts), HS256 otherwise (the tenant
   * is then resolved from Core, as the bridge contract requires).
   */
  const accessToken = (userId: string, tenantId: string): string => {
    const common = {
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      // 240s: inside the asymmetric ceiling (TokenPolicy.maxAcceptedTtlSeconds = 300).
      expiresIn: 240,
    };

    if (activeKey?.privateKey) {
      return jwt.sign(
        { sub: userId, tid: tenantId, ver: 1, email: `${userId}@example.invalid` },
        activeKey.privateKey,
        { ...common, algorithm: 'RS256', keyid: activeKey.kid },
      );
    }

    return jwt.sign(
      { sub: userId, tokenVersion: 1, email: `${userId}@example.invalid` },
      legacySecret,
      { ...common, algorithm: 'HS256' },
    );
  };

  let tokenA1: string;
  let tokenA2: string;
  let tokenB1: string;
  let tokenB2: string;

  // ---------------------------------------------------------------- HTTP helpers

  const get = (url: string, token: string) =>
    request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`);

  const post = (url: string, token: string) =>
    request(app.getHttpServer()).post(url).set('Authorization', `Bearer ${token}`);

  /**
   * Fails the test — naming the offending sentinel — when the other tenant's content appears
   * anywhere in the payload. Checked on every negative path, because a 404 whose body still
   * carries the subject's name would be an isolation failure that a status-code assertion
   * alone would call a pass.
   */
  const assertNoLeak = (payload: unknown, where: string): boolean => {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
    for (const sentinel of FORBIDDEN_IN_BODY) {
      if (text.includes(sentinel)) {
        throw new Error(`${where} leaked ${sentinel}`);
      }
    }
    return false;
  };

  /** Records a negative probe (status + leak verdict) as evidence, and asserts the contract. */
  const expectRefused = async (
    label: string,
    probe: () => Promise<{ status: number; body: unknown }>,
  ): Promise<void> => {
    const res = await probe();
    let leaked = false;
    try {
      assertNoLeak(res.body, label);
    } catch {
      leaked = true;
    }

    negatives.push({ path: label, status: res.status, expected: 404, leaked });

    expect(res.status).toBe(404);
    assertNoLeak(res.body, label);
  };

  // ---------------------------------------------------------------- socket harness

  /**
   * Opens a socket for `accessToken` — the token is exchanged for ONE ticket over the
   * authenticated HTTPS route, and only the ticket is offered to the socket.
   *
   * `accessToken === undefined` opens a socket with NO credential at all, which is the
   * "unauthenticated handshake" case; the token never appears in a URL either way.
   */
  const openSocket = async (accessToken?: string): Promise<SocketHarness> => {
    const ticket =
      accessToken === undefined ? undefined : await issueSocketTicket({ port, accessToken });

    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws/messaging`,
      socketProtocols(ticket),
    );
    const events: SocketFrame[] = [];
    const waiters: { event: string; resolve: (data: unknown) => void }[] = [];

    socket.on('message', (raw) => {
      let frame: SocketFrame;
      try {
        frame = JSON.parse(raw.toString()) as SocketFrame;
      } catch {
        return;
      }
      events.push(frame);
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].event === frame.event) {
          waiters[i].resolve(frame.data);
          waiters.splice(i, 1);
        }
      }
    });

    const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)));

    const harness: SocketHarness = {
      socket,
      events,
      waitFor: (event: string, timeoutMs = 5000) =>
        new Promise((resolve, reject) => {
          const existing = events.find((f) => f.event === event);
          if (existing) {
            resolve(existing.data);
            return;
          }
          const timer = setTimeout(
            () => reject(new Error(`Timed out waiting for '${event}'`)),
            timeoutMs,
          );
          waiters.push({
            event,
            resolve: (data) => {
              clearTimeout(timer);
              resolve(data);
            },
          });
        }),
      waitForClose: () => closed,
      close: () => socket.close(),
      settle: (ms: number) =>
        new Promise((resolve) => {
          const mark = events.length;
          setTimeout(() => resolve(events.slice(mark)), ms);
        }),
    };

    return new Promise((resolve, reject) => {
      socket.on('open', () => resolve(harness));
      socket.on('error', (err) => reject(err));
    });
  };

  const emit = (harness: SocketHarness, event: string, data: unknown) =>
    harness.socket.send(JSON.stringify({ event, data }));

  /** Opens a socket, waits for its handshake acknowledgement, and keeps it for teardown. */
  const connect = async (token: string, opened: SocketHarness[]): Promise<SocketHarness> => {
    const harness = await openSocket(token);
    await harness.waitFor('connection.ready');
    opened.push(harness);
    return harness;
  };

  // ---------------------------------------------------------------- fixture

  const makeUser = async (
    tenantId: string,
    label: string,
    firstName: string,
    lastName: string,
  ): Promise<string> => {
    const user = await prisma.user.create({
      data: {
        email: `${runId}-${label}@example.invalid`,
        passwordHash: 'not-a-real-hash',
        tenantId,
        firstName,
        lastName,
      } as Prisma.UserCreateInput,
      select: { id: true },
    });
    createdUsers.push(user.id);
    return user.id;
  };

  const createGroup = async (
    ownerToken: string,
    participantIds: string[],
    name: string,
  ): Promise<string> => {
    const res = await post('/conversations', ownerToken).send({
      type: 'GROUP',
      participantIds,
      name,
    });
    expect(res.status).toBe(200);
    return res.body.id as string;
  };

  const sendMessage = async (
    token: string,
    conversationId: string,
    body: string,
  ): Promise<string> => {
    const res = await post(`/conversations/${conversationId}/messages`, token).send({ body });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };

  /**
   * Attachment rows are inserted directly: the isolation boundary under test is the
   * authorization predicate, which is database logic, so object storage reachability has no
   * bearing on the result.
   */
  const makeAttachment = async (
    conversationId: string,
    uploadedBy: string,
    messageId: string,
    fileName: string,
    storageKey: string,
  ): Promise<string> => {
    const row = await prisma.messageAttachment.create({
      data: {
        conversationId,
        uploadedBy,
        messageId,
        fileName,
        mimeType: 'application/pdf',
        size: 2048,
        storageKey,
      } as Prisma.MessageAttachmentUncheckedCreateInput,
      select: { id: true },
    });
    return row.id;
  };

  beforeAll(async () => {
    const databaseUrl = process.env.CORE_DATABASE_URL ?? '';
    if (!databaseUrl.includes(REQUIRED_DATABASE)) {
      throw new Error(
        `[S12] REFUSED: CORE_DATABASE_URL does not name the disposable database ` +
          `${REQUIRED_DATABASE}. This suite creates tenants, users and messages, so it must ` +
          `never be pointed at a shared environment.`,
      );
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        MessagingModule,
        PrismaModule,
        TenantModule,
        TokenAuthModule,
      ],
      providers: [
        TenantContextInterceptor,
        { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
        // The REAL HTTP strategy: it registers itself with passport on construction, so the
        // controller's `@UseGuards(JwtAuthGuard)` verifies genuine tokens exactly as
        // production does — there is no identity-in-a-header stand-in in this suite.
        JwtStrategy,
      ],
    }).compile();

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
    app.useWebSocketAdapter(new WsAdapter(app) as unknown as WebSocketAdapter);
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;

    prisma = app.get(PrismaService);

    const tenantA = await prisma.tenant.create({
      data: { code: `${runId}-a` },
      select: { id: true },
    });
    const tenantB = await prisma.tenant.create({
      data: { code: `${runId}-b` },
      select: { id: true },
    });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;

    userA1Id = await makeUser(tenantAId, 'a1', 'بهار', 'نوری');
    userA2Id = await makeUser(tenantAId, 'a2', 'پویا', 'رستمی');
    userB1Id = await makeUser(tenantBId, 'b1', 'ثمین', 'حیدری');
    userB2Id = await makeUser(tenantBId, 'b2', 'کیان', 'مرادی');

    tokenA1 = accessToken(userA1Id, tenantAId);
    tokenA2 = accessToken(userA2Id, tenantAId);
    tokenB1 = accessToken(userB1Id, tenantBId);
    tokenB2 = accessToken(userB2Id, tenantBId);

    conversationAId = await createGroup(tokenA1, [userA2Id], 'P726-ISO-A-THREAD');
    conversationBId = await createGroup(tokenB1, [userB2Id], B_CONVERSATION_NAME);

    messageAId = await sendMessage(tokenA2, conversationAId, A_MESSAGE_BODY);
    messageBId = await sendMessage(tokenB2, conversationBId, B_MESSAGE_BODY);

    attachmentAId = await makeAttachment(
      conversationAId,
      userA1Id,
      messageAId,
      A_ATTACHMENT_FILE,
      `messaging/${conversationAId}/own.pdf`,
    );
    attachmentBId = await makeAttachment(
      conversationBId,
      userB1Id,
      messageBId,
      B_ATTACHMENT_FILE,
      `${B_STORAGE_KEY_PREFIX}${conversationBId}/secret.pdf`,
    );

    Object.assign(manifest, {
      runId,
      database: REQUIRED_DATABASE,
      tokenTrust: activeKey?.privateKey ? 'asymmetric-rs256' : 'legacy-hmac-hs256',
      tenantA: tenantAId,
      tenantB: tenantBId,
      userA1: userA1Id,
      userA2: userA2Id,
      userB1: userB1Id,
      userB2: userB2Id,
      conversationA: conversationAId,
      conversationB: conversationBId,
      messageA: messageAId,
      messageB: messageBId,
      attachmentA: attachmentAId,
      attachmentB: attachmentBId,
    });
  });

  afterAll(async () => {
    // Teardown is scoped to THIS run's manifest: the users created here, their conversations
    // (which cascade to members, messages and attachments) and the two tenants.
    if (prisma) {
      await prisma.conversation.deleteMany({ where: { createdBy: { in: createdUsers } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantAId, tenantBId] } } });
    }
    if (app) {
      await app.close();
    }

    const evidenceDir = path.join(__dirname, '..', '..', '..', '.tmp-p726-evidence');
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(
      path.join(evidenceDir, 's12-tenant-isolation.json'),
      JSON.stringify(
        {
          claim:
            "two tenants in an isolated database: each reaches its own resources, and neither can reach the other's over HTTP or WebSocket",
          manifest,
          negativeProbes: negatives,
          socketObservations,
          verdict:
            negatives.length > 0 &&
            negatives.every((n) => n.status === n.expected && !n.leaked)
              ? 'PASS'
              : 'INCOMPLETE',
        },
        null,
        2,
      ),
    );
  });

  /**
   * Positive first, deliberately. A negative suite that runs before the positive controls can
   * be green for the wrong reason — if the whole system is broken, every "foreign resource is
   * refused" assertion passes trivially. These tests establish that each tenant CAN reach its
   * own resources through the same routes and the same socket the negative probes use.
   */
  describe('positive controls — each tenant reaches its own resources', () => {
    it('lists exactly its own conversation on each side', async () => {
      const aList = await get('/conversations', tokenA1);
      expect(aList.status).toBe(200);
      expect((aList.body.items as { id: string }[]).map((c) => c.id)).toEqual([conversationAId]);
      assertNoLeak(aList.body, 'A conversation list');

      const bList = await get('/conversations', tokenB1);
      expect(bList.status).toBe(200);
      expect((bList.body.items as { id: string }[]).map((c) => c.id)).toEqual([conversationBId]);
    });

    it('reads its own thread and its own messages', async () => {
      const aThread = await get(`/conversations/${conversationAId}`, tokenA1);
      expect(aThread.status).toBe(200);
      expect(aThread.body.id).toBe(conversationAId);
      // The projection stops before the tenant: identity is ambient, never echoed back.
      expect(aThread.body).not.toHaveProperty('tenantId');
      expect(aThread.body).not.toHaveProperty('directKey');

      const aMessages = await get(`/conversations/${conversationAId}/messages`, tokenA1);
      expect(aMessages.status).toBe(200);
      const bodies = JSON.stringify(aMessages.body);
      expect(bodies).toContain(A_MESSAGE_BODY);

      const bMessages = await get(`/conversations/${conversationBId}/messages`, tokenB1);
      expect(bMessages.status).toBe(200);
      expect(JSON.stringify(bMessages.body)).toContain(B_MESSAGE_BODY);
    });

    it('pins and unpins its own message, and its own banner follows', async () => {
      const pinned = await post(
        `/conversations/${conversationAId}/messages/${messageAId}/pin`,
        tokenA1,
      );
      expect(pinned.status).toBe(200);

      const banner = await get(`/conversations/${conversationAId}/pinned`, tokenA1);
      expect(banner.status).toBe(200);
      expect((banner.body as { id: string }[]).map((m) => m.id)).toEqual([messageAId]);

      const unpinned = await post(
        `/conversations/${conversationAId}/messages/${messageAId}/unpin`,
        tokenA1,
      );
      expect(unpinned.status).toBe(200);

      const bannerAfter = await get(`/conversations/${conversationAId}/pinned`, tokenA1);
      expect(bannerAfter.body).toEqual([]);
    });

    it('marks its own thread read', async () => {
      const res = await post(`/conversations/${conversationAId}/read`, tokenA1);
      expect(res.status).toBe(200);
      expect(res.body.conversationId).toBe(conversationAId);
    });

    it('reads presence for its own conversation, and only its own members appear', async () => {
      const res = await get(`/conversations/${conversationAId}/presence`, tokenA1);
      expect(res.status).toBe(200);

      const ids = (res.body as { userId: string }[]).map((p) => p.userId).sort();
      expect(ids).toEqual([userA1Id, userA2Id].sort());
    });

    it('resolves a download URL for its own attachment', async () => {
      const res = await get(`/conversations/attachments/${attachmentAId}`, tokenA1);
      expect(res.status).toBe(200);
      expect(res.body.fileName).toBe(A_ATTACHMENT_FILE);
      expect(typeof res.body.url).toBe('string');
      // Presigned and metadata-only: the storage key never crosses the boundary.
      expect(res.body).not.toHaveProperty('storageKey');
    });

    it('refuses every route with no credential at all', async () => {
      const noToken = await request(app.getHttpServer()).get('/conversations');
      expect(noToken.status).toBe(401);

      const foreignAttachmentNoToken = await request(app.getHttpServer()).get(
        `/conversations/attachments/${attachmentBId}`,
      );
      expect(foreignAttachmentNoToken.status).toBe(401);
    });
  });

  /**
   * The negative matrix. Every probe carries tenant A's VALID token and names a resource that
   * genuinely exists in tenant B, so a refusal cannot come from "the id was unknown" — only
   * from the isolation rules. The expected answer is 404 (the platform's uniform
   * not-found-for-a-non-member shape), never 500 and never a body that carries B's content.
   */
  describe('negative — tenant A cannot reach tenant B resources over HTTP', () => {
    interface Probe {
      label: string;
      run: () => Promise<{ status: number; body: unknown }>;
    }

    const probes: Probe[] = [
      {
        label: 'refuses GET /conversations/:id on a foreign conversation',
        run: () => get(`/conversations/${conversationBId}`, tokenA1),
      },
      {
        label: 'refuses GET /conversations/:id/messages on a foreign conversation',
        run: () => get(`/conversations/${conversationBId}/messages`, tokenA1),
      },
      {
        label: 'refuses POST /conversations/:id/messages into a foreign conversation',
        run: () =>
          post(`/conversations/${conversationBId}/messages`, tokenA1).send({ body: B_INJECT_BODY }),
      },
      {
        label: 'refuses POST /conversations/:id/read on a foreign conversation',
        run: () => post(`/conversations/${conversationBId}/read`, tokenA1),
      },
      {
        label: 'refuses POST .../messages/:messageId/pin on a foreign message',
        run: () => post(`/conversations/${conversationBId}/messages/${messageBId}/pin`, tokenA1),
      },
      {
        label: 'refuses POST .../messages/:messageId/unpin on a foreign message',
        run: () => post(`/conversations/${conversationBId}/messages/${messageBId}/unpin`, tokenA1),
      },
      {
        label: 'refuses POST pin of a foreign message id inside the caller own conversation',
        run: () => post(`/conversations/${conversationAId}/messages/${messageBId}/pin`, tokenA1),
      },
      {
        label: 'refuses GET /conversations/:id/pinned on a foreign conversation',
        run: () => get(`/conversations/${conversationBId}/pinned`, tokenA1),
      },
      {
        label: 'refuses GET /conversations/:id/presence on a foreign conversation',
        run: () => get(`/conversations/${conversationBId}/presence`, tokenA1),
      },
      {
        label: 'refuses POST /conversations/:id/attachments into a foreign conversation',
        run: () =>
          post(`/conversations/${conversationBId}/attachments`, tokenA1).attach(
            'file',
            Buffer.from('p726-isolation-probe'),
            { filename: 'probe.pdf', contentType: 'application/pdf' },
          ),
      },
      {
        label: 'refuses GET /conversations/attachments/:attachmentId of a foreign attachment',
        run: () => get(`/conversations/attachments/${attachmentBId}`, tokenA1),
      },
      {
        // Not a refusal: included so the count is proven to be composed from the caller's own
        // tenant, which is the same claim expressed as a 200 instead of a 404.
        label: 'keeps GET unread-count scoped to the caller own tenant (200, count 0)',
        run: () => get('/conversations/unread-count', tokenA1),
      },
    ];

    it.each(probes)('$label', async ({ label, run }) => {
      const res = await run();

      if (label.includes('unread-count')) {
        negatives.push({ path: label, status: res.status, expected: 200, leaked: false });
        expect(res.status).toBe(200);
        expect((res.body as { count: number }).count).toBe(0);
        assertNoLeak(res.body, label);
        return;
      }

      await expectRefused(label, run);
    });

    it('changed nothing in tenant B: no pin, no message, no membership', async () => {
      const foreignMessage = await prisma.message.findUnique({
        where: { id: messageBId },
        select: { pinnedAt: true, pinnedBy: true },
      });
      expect(foreignMessage?.pinnedAt).toBeNull();
      expect(foreignMessage?.pinnedBy).toBeNull();

      const injected = await prisma.message.count({ where: { body: B_INJECT_BODY } });
      expect(injected).toBe(0);

      const members = await prisma.conversationMember.findMany({
        where: { conversationId: conversationBId },
        select: { userId: true },
      });
      expect(members.map((m) => m.userId).sort()).toEqual([userB1Id, userB2Id].sort());

      const foreignRead = await prisma.conversationMember.findFirst({
        where: { conversationId: conversationBId, userId: userA1Id },
        select: { id: true },
      });
      expect(foreignRead).toBeNull();
    });

    it('leaves the caller own access working after every refusal', async () => {
      const own = await get(`/conversations/${conversationAId}/messages`, tokenA1);
      expect(own.status).toBe(200);
      expect(JSON.stringify(own.body)).toContain(A_MESSAGE_BODY);
    });

    /**
     * The tenant lives in an ambient per-request store (`RequestContextService`), which is the
     * one place a request could inherit a tenant from a DIFFERENT request rather than from its
     * own token. Sequential probes cannot see that; interleaved ones can. Twelve reads from two
     * tenants are issued together and each response must describe exactly its own tenant.
     */
    it('keeps interleaved requests from two tenants in their own tenant', async () => {
      const probes = Array.from({ length: 12 }, (_unused, i) => {
        switch (i % 4) {
          case 0:
            return get(`/conversations/${conversationAId}/messages`, tokenA1).then((res) => ({
              side: 'A' as const,
              res,
            }));
          case 1:
            return get(`/conversations/${conversationBId}/messages`, tokenB1).then((res) => ({
              side: 'B' as const,
              res,
            }));
          case 2:
            return get(`/conversations/${conversationAId}/messages?limit=50`, tokenA1).then((res) => ({
              side: 'A' as const,
              res,
            }));
          default:
            return get(`/conversations/${conversationBId}/messages?limit=50`, tokenB1).then((res) => ({
              side: 'B' as const,
              res,
            }));
        }
      });

      const results = await Promise.all(probes);
      expect(results).toHaveLength(12);

      for (const { side, res } of results) {
        expect(res.status).toBe(200);
        const text = JSON.stringify(res.body);
        if (side === 'A') {
          expect(text).toContain(A_MESSAGE_BODY);
          expect(text.includes(B_MESSAGE_BODY)).toBe(false);
          expect(text.includes(conversationBId)).toBe(false);
        } else {
          expect(text).toContain(B_MESSAGE_BODY);
          expect(text.includes(A_MESSAGE_BODY)).toBe(false);
          expect(text.includes(conversationAId)).toBe(false);
        }
        assertNoLeak(side === 'A' ? res.body : { ok: true }, `concurrent request from ${side}`);
      }
    });
  });

  /**
   * The tenant is established server-side from the verified token. These probes try every
   * client-controlled channel there is — body field, query parameter, request header — and
   * assert that none of them can move the caller into another tenant.
   */
  describe('tenant context is not client-controlled', () => {
    it('rejects a body field naming another tenant', async () => {
      const res = await post('/conversations', tokenA1).send({
        type: 'GROUP',
        participantIds: [userA2Id],
        name: 'P726-ISO-INJECTED-NAME',
        tenantId: tenantBId,
      });

      // `forbidNonWhitelisted` refuses the field outright: it is not silently dropped.
      expect(res.status).toBe(422);
      assertNoLeak(res.body, 'tenantId body injection');
    });

    it('rejects a query parameter naming another tenant', async () => {
      const res = await get(`/conversations?tenantId=${tenantBId}`, tokenA1);
      expect(res.status).toBe(422);
      assertNoLeak(res.body, 'tenantId query injection');
    });

    it('refuses to enrol a foreign participant exactly like an unknown id', async () => {
      const foreign = await post('/conversations', tokenA1).send({
        type: 'GROUP',
        participantIds: [userB1Id],
        name: 'P726-ISO-FOREIGN-PARTICIPANT',
      });
      const unknown = await post('/conversations', tokenA1).send({
        type: 'GROUP',
        participantIds: ['11111111-1111-4111-8111-111111111111'],
        name: 'P726-ISO-UNKNOWN-PARTICIPANT',
      });

      expect(foreign.status).toBe(400);
      expect(unknown.status).toBe(400);
      // Identical message: a foreign id is indistinguishable from one that does not exist.
      expect(foreign.body.message).toBe(unknown.body.message);

      const created = await prisma.conversation.count({
        where: { name: { in: ['P726-ISO-FOREIGN-PARTICIPANT', 'P726-ISO-UNKNOWN-PARTICIPANT'] } },
      });
      expect(created).toBe(0);
    });

    it('ignores a forged x-tenant-id header', async () => {
      const res = await request(app.getHttpServer())
        .get('/conversations')
        .set('Authorization', `Bearer ${tokenA1}`)
        .set('x-tenant-id', tenantBId);

      expect(res.status).toBe(200);
      expect((res.body.items as { id: string }[]).map((c) => c.id)).toEqual([conversationAId]);
      assertNoLeak(res.body, 'x-tenant-id header');
    });

    it('ignores a forged x-user-id header: identity comes from the token', async () => {
      const res = await request(app.getHttpServer())
        .get('/conversations')
        .set('Authorization', `Bearer ${tokenA1}`)
        .set('x-user-id', userB1Id);

      expect(res.status).toBe(200);
      expect((res.body.items as { id: string }[]).map((c) => c.id)).toEqual([conversationAId]);
    });

    it('is symmetric: a tenant B token reaches only tenant B', async () => {
      const own = await get(`/conversations/${conversationBId}`, tokenB1);
      expect(own.status).toBe(200);

      const foreign = await get(`/conversations/${conversationAId}`, tokenB1);
      expect(foreign.status).toBe(404);
      assertNoLeak(foreign.body, 'B token against A conversation');

      const foreignMessages = await get(`/conversations/${conversationAId}/messages`, tokenB1);
      expect(foreignMessages.status).toBe(404);
      assertNoLeak(foreignMessages.body, 'B token against A messages');
    });
  });

  /**
   * The socket surface. Fan-out is by user id and the service re-checks membership on every
   * read and write, so these probes ask the two questions that matter: can a socket of tenant
   * A obtain tenant B's data at all, and does tenant B's traffic reach a socket it should not.
   */
  describe('negative — the socket does not leak across tenants', () => {
    const opened: SocketHarness[] = [];

    afterEach(async () => {
      for (const harness of opened) harness.close();
      await Promise.all(opened.map((harness) => harness.waitForClose().catch(() => 0)));
      opened.length = 0;
    });

    it('closes a handshake with no token with 4401', async () => {
      const harness = await openSocket(undefined);
      expect(await harness.waitForClose()).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    it('refuses a subscribe from tenant A to a conversation of tenant B', async () => {
      const a = await connect(tokenA1, opened);

      emit(a, 'conversation.subscribe', { conversationId: conversationBId });
      const error = (await a.waitFor('error')) as { message: string };

      // The same message the HTTP route produces: the socket is not a looser interface.
      expect(error.message).toBe('Conversation not found');
      expect(a.events.some((f) => f.event === 'conversation.subscribed')).toBe(false);
      assertNoLeak(a.events, 'A socket frames after foreign subscribe');

      socketObservations.push('subscribe-to-foreign-conversation: refused with error, no page');
    });

    it('refuses message.send into a conversation of tenant B and persists nothing', async () => {
      const a = await connect(tokenA1, opened);

      emit(a, 'message.send', { conversationId: conversationBId, body: B_INJECT_BODY });
      const error = (await a.waitFor('error')) as { message: string };
      expect(error.message).toBe('Conversation not found');

      const created = await prisma.message.count({ where: { body: B_INJECT_BODY } });
      expect(created).toBe(0);
      expect(a.events.some((f) => f.event === 'message.created')).toBe(false);

      socketObservations.push('send-into-foreign-conversation: refused, no row written');
    });

    it('never delivers tenant B traffic to a tenant A socket', async () => {
      const a = await connect(tokenA1, opened);
      const b = await connect(tokenB1, opened);

      emit(a, 'conversation.subscribe', { conversationId: conversationAId });
      await a.waitFor('conversation.subscribed');
      emit(b, 'conversation.subscribe', { conversationId: conversationBId });
      await b.waitFor('conversation.subscribed');

      // Tenant B writes inside its own conversation over the same socket interface.
      const bBody = 'P726LEAKB2-ws-body';
      emit(b, 'message.send', { conversationId: conversationBId, body: bBody });
      const created = (await b.waitFor('message.created')) as { id: string; body: string };
      expect(created.body).toBe(bBody);

      // And nothing of it reaches the tenant A socket within a generous settling window.
      const afterB = await a.settle(700);
      expect(afterB).toEqual([]);
      assertNoLeak(a.events, 'A socket frames after B traffic');
      expect(a.events.some((f) => f.event === 'message.created')).toBe(false);

      socketObservations.push(
        'foreign message.send accepted in its own tenant, measured window: zero frames on the other tenant socket',
      );
    });

    it('never delivers a tenant B pin to a tenant A socket', async () => {
      const a = await connect(tokenA1, opened);
      const b = await connect(tokenB1, opened);

      emit(b, 'conversation.subscribe', { conversationId: conversationBId });
      await b.waitFor('conversation.subscribed');

      const pinned = await post(
        `/conversations/${conversationBId}/messages/${messageBId}/pin`,
        tokenB1,
      );
      expect(pinned.status).toBe(200);

      // Positive control: the tenant that owns the pin IS told about it.
      const bFrame = (await b.waitFor('message.pinned')) as { id: string };
      expect(bFrame.id).toBe(messageBId);

      const afterPin = await a.settle(500);
      expect(afterPin).toEqual([]);
      assertNoLeak(a.events, 'A socket frames after B pin');

      // State is returned to what the earlier invariant test asserted.
      const unpin = await post(
        `/conversations/${conversationBId}/messages/${messageBId}/unpin`,
        tokenB1,
      );
      expect(unpin.status).toBe(200);
      await b.waitFor('message.unpinned');

      socketObservations.push('foreign pin: delivered to its own tenant only');
    });

    it('re-authorizes after reconnect instead of reusing the old session', async () => {
      const first = await openSocket(tokenA1);
      await first.waitFor('connection.ready');
      emit(first, 'conversation.subscribe', { conversationId: conversationBId });
      const firstError = (await first.waitFor('error')) as { message: string };
      expect(firstError.message).toBe('Conversation not found');
      first.close();
      await first.waitForClose();

      // A brand-new connection with the same, still-valid credential.
      const second = await openSocket(tokenA1);
      await second.waitFor('connection.ready');
      opened.push(second);

      emit(second, 'conversation.subscribe', { conversationId: conversationBId });
      const secondError = (await second.waitFor('error')) as { message: string };
      expect(secondError.message).toBe('Conversation not found');
      expect(second.events.some((f) => f.event === 'conversation.subscribed')).toBe(false);

      // The same connection still serves a conversation it IS a member of.
      emit(second, 'conversation.subscribe', { conversationId: conversationAId });
      const page = (await second.waitFor('conversation.subscribed')) as { conversationId: string };
      expect(page.conversationId).toBe(conversationAId);

      socketObservations.push(
        'reconnect: foreign subscribe refused again on the new socket, own subscribe still served',
      );
    });

    it('still delivers own-tenant traffic over the socket (positive control)', async () => {
      const a2 = await connect(tokenA2, opened);

      emit(a2, 'conversation.subscribe', { conversationId: conversationAId });
      await a2.waitFor('conversation.subscribed');

      const ownBody = 'P726-A-ws-own-body';
      const sent = await post(`/conversations/${conversationAId}/messages`, tokenA1).send({
        body: ownBody,
      });
      expect(sent.status).toBe(201);

      const frame = (await a2.waitFor('message.created')) as { body: string; id: string };
      expect(frame.body).toBe(ownBody);
      expect(frame.id).toBe(sent.body.id);
    });
  });
});
