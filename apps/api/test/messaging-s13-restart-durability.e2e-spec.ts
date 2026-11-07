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
// Same reasoning as the S12 suite: the create-input types must come from the CORE client this
// suite actually writes through.
import type { Prisma } from '../src/generated/core-client';
import { PrismaService } from '../src/database/prisma.service';
import { PrismaModule } from '../src/database/prisma.module';
import { MessagingModule } from '../src/messaging/messaging.module';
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
 * Phase 7.26 — S13-B: `lastSeenAt` OUTLIVES THE PROCESS THAT WROTE IT.
 *
 * THE CLAIM, STATED SO IT CAN FAIL
 * --------------------------------
 * The presence registry is in memory; the «last seen» timestamp is a Postgres column. A restart
 * is therefore expected to lose «who is online» and keep «when they were last seen». The Phase
 * 7.25 evidence for this was a single observation whose process start time came from the
 * operator, so it could not distinguish a persisted read from a coincidence. This suite removes
 * that ambiguity by supervising the restart ITSELF:
 *
 *   phase `write` — boots an app, opens a REAL socket, closes it, and waits for the disconnect
 *                   path to persist `lastSeenAt`. It records the value AND the pid of the
 *                   process that wrote it, then EXITS WITHOUT CLEANING ANYTHING UP.
 *   phase `read`  — a SEPARATE OS PROCESS (separate jest invocation) boots a fresh app with an
 *                   empty in-memory registry and reads presence back over HTTP, then proves the
 *                   value it was served predates its own start, matches the column, and was not
 *                   written by the read itself. Finally it removes the fixtures.
 *   phase `cleanup` — safety net: removes the fixtures by id and asserts the disposable
 *                   database holds none of them. Safe to run repeatedly.
 *
 * Run with `.tmp-p726-run.cjs`, which points `CORE_DATABASE_URL` at `core_db_p726iso` and gives
 * the child an empty CWD so the deployment `.env` (asymmetric keys) is not loaded: this suite
 * therefore exercises the LEGACY HMAC trust path and the Core-resolution tenant lookup that the
 * S12 suite — running against the real `.env` — leaves untouched. Between them, both token
 * paths are covered by a real verification rather than by a stand-in.
 */
describe('Phase 7.26 — S13-B: lastSeenAt survives an API process restart', () => {
  const phase = (process.env.P726_S13_PHASE ?? 'write') as 'write' | 'read' | 'cleanup';
  const REQUIRED_DATABASE = 'core_db_p726iso';
  const evidenceDir = path.join(__dirname, '..', '..', '..', '.tmp-p726-evidence');
  const fixtureFile = path.join(evidenceDir, 's13b-fixtures.json');
  const outFile = path.join(evidenceDir, `s13b-${phase}.json`);

  /**
   * `process.uptime()` rather than a module-scope `new Date()`: the module is loaded during
   * jest's collection phase, so uptime is what actually dates THIS process.
   */
  const processPid = process.pid;
  const processStartedAt = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();

  interface LastSeen {
    pid: number;
    processStartedAt: string;
    socketClosedAt: string;
    /** Raw `to_char` rendering of the column: the stored value, free of any JS Date parsing. */
    columnRawText: string;
    /** The column as this process's Prisma read it — the value the API will serialize. */
    columnAsIso: string;
    /** What the same process was served right after the close (the write was observed live). */
    presenceAfterCloseIso: string | null;
  }

  interface Fixture {
    runId: string;
    tenantId: string;
    userId: string;
    peerId: string;
    conversationId: string;
    write?: LastSeen;
  }

  let app: INestApplication;
  let prisma: PrismaService;
  let port: number;
  let fixture: Fixture;
  let token: string;

  const readFixtureFile = (): Fixture | null =>
    fs.existsSync(fixtureFile)
      ? (JSON.parse(fs.readFileSync(fixtureFile, 'utf8')) as Fixture)
      : null;

  const get = (url: string) =>
    request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`);

  /**
   * The column, read two ways on purpose: the exact stored text (so no assertion can be
   * satisfied merely by two processes resolving a naive timestamp to the same instant) and the
   * parsed Date the application itself would serialize.
   */
  const readLastSeen = async (userId: string) => {
    const rows = await prisma.$queryRawUnsafe<{ raw: string | null; ts: Date | null }[]>(
      'select to_char("lastSeenAt", \'YYYY-MM-DD"T"HH24:MI:SS.MS\') as raw, "lastSeenAt" as ts from "User" where id = $1',
      userId,
    );
    const row = rows[0];
    return {
      columnRawText: row?.raw ?? '',
      columnAsIso: row?.ts ? row.ts.toISOString() : null,
    };
  };

  const presenceFor = async (conversationId: string, userId: string) => {
    const res = await get(`/conversations/${conversationId}/presence`);
    expect(res.status).toBe(200);
    const items = res.body as { userId: string; status: string; lastSeenAt: string | null }[];
    const entry = items.find((item) => item.userId === userId);
    expect(entry).toBeDefined();
    return entry as { userId: string; status: string; lastSeenAt: string | null };
  };
// ---------------------------------------------------------------- token minting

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

  const trustMode = activeKey?.privateKey ? 'asymmetric-rs256' : 'legacy-hmac-hs256';

  /**
   * A token in the shape this deployment mints. 240s keeps an asymmetric token inside
   * `TokenPolicy.maxAcceptedTtlSeconds` (300) — the ceiling the platform's own verifiers apply
   * at asymmetric trust — so a green handshake here cannot be an artefact of a lenient bound.
   */
  const accessToken = (userId: string, tenantId: string): string => {
    const common = { issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE, expiresIn: 240 };

    if (activeKey?.privateKey) {
      return jwt.sign(
        { sub: userId, tid: tenantId, ver: 1, email: `${userId}@example.invalid` },
        activeKey.privateKey,
        { ...common, algorithm: 'RS256', keyid: activeKey.kid },
      );
    }

    return jwt.sign(
      { sub: userId, tokenVersion: 1, email: `${userId}@example.invalid` },
      process.env.JWT_SECRET || 'dev-secret-key-change-in-production',
      { ...common, algorithm: 'HS256' },
    );
  };

  // ---------------------------------------------------------------- app lifecycle

  const boot = async (): Promise<void> => {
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
        // The real strategy: the HTTP token is verified by the same verifier the gateway uses.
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
  };

  const shutdown = async (): Promise<void> => {
    if (app) await app.close();
  };

  const writeEvidence = (payload: Record<string, unknown>): void => {
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(payload, null, 2)}\n`);
  };

  const saveFixture = (value: Fixture): void => {
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(fixtureFile, `${JSON.stringify(value, null, 2)}\n`);
    fixture = value;
  };

  /**
   * Opens a real RFC 6455 socket and resolves only once the gateway acknowledges it.
   *
   * The access token is exchanged for ONE ticket over HTTPS first, exactly as a browser does:
   * the socket never sees the token, and the ticket it offers is spent by this handshake.
   */
  const openSocket = async (accessTokenValue: string): Promise<WebSocket> => {
    const ticket = await issueSocketTicket({ port, accessToken: accessTokenValue });

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(
        `ws://127.0.0.1:${port}/ws/messaging`,
        socketProtocols(ticket),
      );
      const onMessage = (raw: unknown) => {
        let event: string | undefined;
        try {
          event = (JSON.parse(String(raw)) as { event?: string }).event;
        } catch {
          return;
        }
        if (event === 'connection.ready') {
          socket.removeListener('close', onClose);
          resolve(socket);
        }
      };
      const onClose = (code: number, reason: Buffer) =>
        reject(new Error(`socket closed before connection.ready: ${code} ${reason.toString()}`));
      socket.on('message', onMessage);
      socket.on('error', reject);
      socket.on('close', onClose);
    });
  };

  /** Closes a socket and resolves once the close completed. */
  const closeSocket = (socket: WebSocket): Promise<string> =>
    new Promise((resolve) => {
      socket.once('close', () => resolve(new Date().toISOString()));
      socket.close();
    });

  const describePhase = (target: 'write' | 'read' | 'cleanup') =>
    phase === target ? describe : describe.skip;

  // ---------------------------------------------------------------- phase: write

  describePhase('write')('write phase — a socket close persists lastSeenAt, then the process dies', () => {
    const runId = `s13b-${Date.now()}`;
    let socket: WebSocket | null = null;
    let socketClosedAt = '';

    beforeAll(async () => {
      await boot();

      const tenant = await prisma.tenant.create({
        data: { code: runId },
        select: { id: true },
      });
      const user = await prisma.user.create({
        data: {
          email: `${runId}-subject@example.invalid`,
          passwordHash: 'not-a-real-hash',
          tenantId: tenant.id,
          firstName: 'بهار',
          lastName: 'نوری',
          tokenVersion: 1,
        } as Prisma.UserCreateInput,
        select: { id: true },
      });
      const peer = await prisma.user.create({
        data: {
          email: `${runId}-peer@example.invalid`,
          passwordHash: 'not-a-real-hash',
          tenantId: tenant.id,
          firstName: 'پویا',
          lastName: 'رستمی',
          tokenVersion: 1,
        } as Prisma.UserCreateInput,
        select: { id: true },
      });

      token = accessToken(user.id, tenant.id);

      const res = await request(app.getHttpServer())
        .post('/conversations')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: 'GROUP', participantIds: [peer.id], name: 'S13B-THREAD' });
      expect([200, 201]).toContain(res.status);

      // Saved BEFORE the first assertion: whatever happens next, the `cleanup` phase can always
      // find these rows.
      saveFixture({
        runId,
        tenantId: tenant.id,
        userId: user.id,
        peerId: peer.id,
        conversationId: res.body.id as string,
      });
    });

    afterAll(shutdown);

    it('reports the subject online with NO last-seen while the socket is held', async () => {
      socket = await openSocket(token);
      const entry = await presenceFor(fixture.conversationId, fixture.userId);
      expect(entry.status).toBe('online');
      // Deliberate: the registry answers «online NOW», and an online member has no last-seen.
      expect(entry.lastSeenAt).toBeNull();

      socketClosedAt = await closeSocket(socket);
      socket = null;
    });

    it('persists lastSeenAt on the disconnect path and serves it back in the same process', async () => {
      let observed = { columnRawText: '', columnAsIso: null as string | null };
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        observed = await readLastSeen(fixture.userId);
        if (observed.columnAsIso) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      expect(observed.columnAsIso).not.toBeNull();

      const entry = await presenceFor(fixture.conversationId, fixture.userId);
      expect(entry.status).toBe('offline');
      expect(entry.lastSeenAt).toBe(observed.columnAsIso);

      saveFixture({
        ...fixture,
        write: {
          pid: processPid,
          processStartedAt,
          socketClosedAt,
          columnRawText: observed.columnRawText,
          columnAsIso: observed.columnAsIso as string,
          presenceAfterCloseIso: entry.lastSeenAt,
        },
      });

      writeEvidence({
        phase,
        runId: fixture.runId,
        database: REQUIRED_DATABASE,
        trustMode,
        writer: { pid: processPid, processStartedAt },
        socketClosedAt,
        observed,
        servedImmediatelyAfterClose: entry.lastSeenAt,
        note:
          'fixtures are deliberately left in place: the read phase runs in a separate process ' +
          'and needs them. The Cleanup phase removes them.',
      });
    });
  });

  // ---------------------------------------------------------------- phase: read

  describePhase('read')('read phase — a NEW process serves the persisted value', () => {
    beforeAll(async () => {
      const saved = readFixtureFile();
      if (!saved?.write) {
        throw new Error(
          '[S13-B] REFUSED: no write-phase fixture on disk. Run the write phase first — this ' +
            'suite proves a CROSS-PROCESS claim and cannot manufacture it from one process.',
        );
      }
      fixture = saved;
      token = accessToken(fixture.userId, fixture.tenantId);
      await boot();
    });

    afterAll(shutdown);

    it('runs in a different process than the one that wrote the value', () => {
      expect(fixture.write!.pid).not.toBe(processPid);
      expect(new Date(fixture.write!.processStartedAt).getTime()).toBeLessThan(
        new Date(processStartedAt).getTime(),
      );
    });

    it('reads the same stored value back from the column', async () => {
      const stored = await readLastSeen(fixture.userId);
      expect(stored.columnRawText).toBe(fixture.write!.columnRawText);
      expect(stored.columnAsIso).toBe(fixture.write!.columnAsIso);
    });

    it('serves that value over HTTP, offline, from a registry that never saw the connection', async () => {
      const before = await readLastSeen(fixture.userId);
      const entry = await presenceFor(fixture.conversationId, fixture.userId);

      expect(entry.status).toBe('offline');
      expect(entry.lastSeenAt).toBe(fixture.write!.columnAsIso);

      // THE CLAIM: the moment served predates this process, so it cannot have come from this
      // process's in-memory registry — the only place the previous process ever held it.
      expect(new Date(entry.lastSeenAt as string).getTime()).toBeLessThan(
        new Date(processStartedAt).getTime(),
      );

      // And the read itself wrote nothing: presence is a read path, not a heartbeat.
      const after = await readLastSeen(fixture.userId);
      expect(after.columnRawText).toBe(before.columnRawText);

      writeEvidence({
        phase,
        runId: fixture.runId,
        database: REQUIRED_DATABASE,
        trustMode,
        writer: fixture.write,
        reader: { pid: processPid, processStartedAt },
        servedNow: entry,
        columnBeforeRead: before,
        columnAfterRead: after,
        verdict: 'PASS',
      });
    });

    it('removes every fixture it created, leaving the disposable database empty', async () => {
      await prisma.conversation.deleteMany({ where: { id: fixture.conversationId } });
      await prisma.user.deleteMany({ where: { id: { in: [fixture.userId, fixture.peerId] } } });
      await prisma.tenant.deleteMany({ where: { id: { in: [fixture.tenantId] } } });

      const remaining = {
        conversations: await prisma.conversation.count({ where: { id: fixture.conversationId } }),
        users: await prisma.user.count({
          where: { id: { in: [fixture.userId, fixture.peerId] } },
        }),
        tenants: await prisma.tenant.count({ where: { id: fixture.tenantId } }),
      };

      expect(remaining).toEqual({ conversations: 0, users: 0, tenants: 0 });

      writeEvidence({
        phase,
        runId: fixture.runId,
        database: REQUIRED_DATABASE,
        trustMode,
        writer: fixture.write,
        reader: { pid: processPid, processStartedAt },
        remainingAfterCleanup: remaining,
        note: 'the disposable database is left holding none of this run rows',
      });
    });
  });

  // ---------------------------------------------------------------- phase: cleanup

  describePhase('cleanup')('cleanup phase — idempotent removal by id', () => {
    let present = false;

    beforeAll(async () => {
      const saved = readFixtureFile();
      present = Boolean(saved);
      if (saved) fixture = saved;
      await boot();
    });

    afterAll(shutdown);

    it('removes the fixtures, or reports that there was nothing to remove', async () => {
      if (!present) {
        writeEvidence({ phase, database: REQUIRED_DATABASE, verdict: 'NOTHING_TO_CLEAN' });
        return;
      }

      await prisma.conversation.deleteMany({ where: { id: fixture.conversationId } });
      await prisma.user.deleteMany({ where: { id: { in: [fixture.userId, fixture.peerId] } } });
      await prisma.tenant.deleteMany({ where: { id: { in: [fixture.tenantId] } } });

      const remaining = {
        conversations: await prisma.conversation.count({ where: { id: fixture.conversationId } }),
        users: await prisma.user.count({
          where: { id: { in: [fixture.userId, fixture.peerId] } },
        }),
        tenants: await prisma.tenant.count({ where: { id: fixture.tenantId } }),
      };
      expect(remaining).toEqual({ conversations: 0, users: 0, tenants: 0 });

      writeEvidence({ phase, database: REQUIRED_DATABASE, runId: fixture.runId, remaining, verdict: 'CLEAN' });
    });
  });
});
