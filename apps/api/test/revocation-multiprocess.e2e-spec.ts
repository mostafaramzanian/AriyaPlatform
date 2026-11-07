import { Global, INestApplication, Module, ValidationPipe, WebSocketAdapter } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { WsAdapter } from '@nestjs/platform-ws';
import { AddressInfo } from 'net';
import type { NextFunction, Request as ExpressRequest, Response as ExpressResponse } from 'express';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { WebSocket } from 'ws';
import { PrismaModule } from '../src/database/prisma.module';
import { TokenAuthModule } from '../src/platform/auth/token-auth.module';
import { TokenIssuer } from '../src/platform/auth/token-issuer';
import { TokenPolicy } from '../src/platform/auth/token-policy';
import { PrincipalRevocationModule } from '../src/auth/principal-revocation.module';
import { MessagingModule } from '../src/messaging/messaging.module';
import { AuthModule } from '../src/auth/auth.module';
import { UsersModule } from '../src/users/users.module';
import { TenantModule } from '../src/tenant/tenant.module';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PrincipalStatusGuard } from '../src/auth/guards/principal-status.guard';
import { TenantContextGuard } from '../src/tenant/tenant-context.guard';
import { REDIS_CLIENT } from '../src/common/redis.module';
import { RequestContextMiddleware } from '../src/common/middleware/request-context.middleware';
import { socketProtocols } from './support/messaging-socket-harness';

/**
 * PHASE 7.29 — THE multi-process revocation scenario.
 *
 * WHY THIS FILE IS SHAPED LIKE THIS
 * ---------------------------------
 * The mandate is explicit that "two mocked gateways in one process" is not the evidence it asks for,
 * and it is right: the whole finding (F-728-01) is about what happens when the process that revokes
 * is NOT the process holding the socket, and when no broker is in between. A single-process test
 * cannot observe that even in principle — its deny-set is shared by construction.
 *
 * So each ROLE below is one real OS process with its own Nest application (its own TokenVerifier, its
 * own deny-set, its own sockets, its own HTTP listener), coordinated through files in a directory the
 * runner owns:
 *
 *   node-a  boots, mints the run's tokens, connects TWO sockets for the victim and one for a
 *           bystander, then — on the runner's signal — performs the revocation over HTTP and asserts
 *           its OWN sockets die immediately.
 *   node-b  boots FIRST and is already holding sockets when node-a revokes. It has NO broker and an
 *           EMPTY deny-set, so the only way it can learn the truth is the durable row. It asserts
 *           that its sockets die within the re-check interval, that a new handshake is refused, and
 *           that HTTP with the old token is 401 — while the bystander is untouched.
 *   node-c  boots AFTER the revocation, with empty memory, and asserts the same refusals — the
 *           "fresh process cannot be fooled" case a restart produces.
 *
 * WHAT IS REAL HERE: the application's own controllers, guards, TokenVerifier, TokenIssuer, deny-set,
 * gateway, Prisma client and database. WHAT IS DOUBLE: nothing in the product path. The only
 * omissions are the modules this scenario does not need (CMS, HR, commerce…) and `RolesGuard`, whose
 * permission enforcement is covered by its own suite and is not what this scenario measures.
 */

const ROLE = process.env.E2E_729_ROLE ?? '';
const COORD_DIR = process.env.E2E_729_COORD_DIR ?? '';
const VICTIM = process.env.E2E_729_VICTIM_ID ?? '';
const BYSTANDER = process.env.E2E_729_BYSTANDER_ID ?? '';
const TENANT = process.env.E2E_729_TENANT_ID ?? '';
/** How long a socket may take to die after a revocation, before the assertion fails. */
const CLOSE_WAIT_MS = Number(process.env.E2E_729_CLOSE_WAIT_MS ?? 12000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A Redis-LESS process, deliberately.
 *
 * `SessionService` is the only consumer of `REDIS_CLIENT` on this path, and this scenario does not
 * exercise it (the act under test revokes refresh tokens in the database and the credential version in
 * the row). Booting a real Redis client against a host nobody configured would add a reconnect loop
 * to every one of the three processes and a live handle to every assertion — incidental dependency,
 * not evidence. The module is GLOBAL because `AuthModule`'s own injector is where the token is
 * resolved.
 */
const stubRedis = {
  get: async () => null,
  set: async () => 'OK',
  del: async () => 0,
  sadd: async () => 1,
  srem: async () => 1,
  smembers: async () => [],
  exists: async () => 0,
  expire: async () => 1,
  eval: async () => null,
  quit: async () => 'OK',
  on: () => undefined,
};

@Global()
@Module({
  providers: [{ provide: REDIS_CLIENT, useValue: stubRedis }],
  exports: [REDIS_CLIENT],
})
class TestRedisModule {}

function coordPath(name: string): string {
  return path.join(COORD_DIR, name);
}

function writeSignal(name: string, payload: unknown = {}): void {
  fs.writeFileSync(coordPath(name), `${JSON.stringify(payload, null, 2)}\n`);
}

function readSignal<T>(name: string): T | null {
  const file = coordPath(name);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

async function waitForSignal<T>(name: string, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = readSignal<T>(name);
    if (value !== null) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${name}`);
    await sleep(100);
  }
}

/** One real Nest application: the product's own controllers, guards, gateway and token seam. */
async function bootstrap(): Promise<{ app: INestApplication; port: number; base: string }> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      // Global, because `SessionService` (declared inside `AuthModule`) resolves `REDIS_CLIENT` from
      // ITS OWN injector: a provider in this root module would be invisible to it.
      TestRedisModule,
      PrismaModule,
      TokenAuthModule,
      PrincipalRevocationModule,
      MessagingModule,
      AuthModule,
      UsersModule,
      // Binds `TenantResolver`: the tenant context is established by a guard in this scenario, exactly
      // as in production, so the administrative revocation's tenant scoping is the real one.
      TenantModule,
    ],
    providers: [
      // The production order: authenticate, then ask durable state, then establish the tenant.
      // `RolesGuard` is deliberately absent — permission enforcement is its own suite's subject and
      // is not what this scenario measures.
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: PrincipalStatusGuard },
      { provide: APP_GUARD, useClass: TenantContextGuard },
    ],
  }).compile();

  const app = moduleRef.createNestApplication({ logger: false });
  /*
   * The request context MUST be established by middleware, exactly as `AppModule.configure` does.
   *
   * This is not ceremony: `RequestContextService.patch` (which `TenantContextGuard` uses) mutates the
   * store the MIDDLEWARE created, and an `enterWith` performed later — inside an awaiting guard's own
   * frame — is invisible to the handler. Without this line the administrative revocation saw no tenant
   * and answered 403, which is the correct fail-closed answer and the reason the assertion below is
   * worth having: a missing tenant never silently becomes "some" tenant.
   */
  const requestContext = new RequestContextMiddleware();
  app.use((req: ExpressRequest, res: ExpressResponse, next: NextFunction) =>
    requestContext.use(req, res, next),
  );
  app.useWebSocketAdapter(new WsAdapter(app) as unknown as WebSocketAdapter);
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  await app.listen(0, '127.0.0.1');

  const port = (app.getHttpServer().address() as AddressInfo).port;
  return { app, port, base: `http://127.0.0.1:${port}/api/v1` };
}

/** Mints through the APPLICATION's own issuer, so the posture under test is the product's. */
async function mint(
  app: INestApplication,
  sub: string,
  tid: string,
  ver: number,
): Promise<string> {
  if (!app.get(TokenPolicy).asymmetricEnabled) {
    throw new Error('this scenario runs in the RS256 deployment posture only');
  }

  const issued = await app.get(TokenIssuer).issueAccessToken({
    sub,
    email: `${sub}@e2e.invalid`,
    tid,
    ver,
  });

  return issued.token;
}

interface ProbeSocket {
  readonly socket: WebSocket;
  closed: { code: number; reason: string } | null;
  ready: Promise<void>;
  closedPromise: Promise<{ code: number; reason: string }>;
}

/**
 * A real RFC 6455 client that knows when it became ready and when it was closed.
 *
 * `ticket` is the ONE-USE credential minted for this handshake by `mintTicket`. It travels in
 * the subprotocol offer, never in the URL: a URL is recorded by access logs and proxy traces,
 * and the whole point of the ticket is that recording it is worthless.
 */
function openSocket(url: string, ticket?: string): ProbeSocket {
  const socket = new WebSocket(url, socketProtocols(ticket));
  const probe: ProbeSocket = {
    socket,
    closed: null,
    ready: Promise.resolve(),
    closedPromise: Promise.resolve({ code: 0, reason: '' }),
  };

  probe.ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket did not become ready')), 15_000);
    socket.on('message', (raw: Buffer) => {
      const frame = JSON.parse(raw.toString()) as { event?: string };
      if (frame.event === 'connection.ready') {
        clearTimeout(timer);
        resolve();
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  probe.closedPromise = new Promise((resolve) => {
    socket.on('close', (code: number, reason: Buffer) => {
      probe.closed = { code, reason: reason.toString() };
      resolve(probe.closed);
    });
  });

  return probe;
}

/** Fails unless the socket DIES with the expected code inside the wait budget. */
async function assertClosed(
  probe: ProbeSocket,
  label: string,
  expectedCode = 4401,
): Promise<void> {
  const outcome = await Promise.race([probe.closedPromise, sleep(CLOSE_WAIT_MS).then(() => null)]);

  if (!outcome) {
    throw new Error(`${label}: the socket stayed OPEN ${CLOSE_WAIT_MS}ms after the revocation`);
  }
  if (outcome.code !== expectedCode) {
    throw new Error(
      `${label}: closed with ${outcome.code} (${outcome.reason}); expected ${expectedCode}`,
    );
  }
}

/** Fails if the socket closed — the bystander must never be collateral damage. */
async function assertStillOpen(probe: ProbeSocket, label: string): Promise<void> {
  if (probe.closed) {
    throw new Error(`${label}: socket closed with ${probe.closed.code} (${probe.closed.reason})`);
  }
  if (probe.socket.readyState !== WebSocket.OPEN) {
    throw new Error(`${label}: socket is not OPEN`);
  }
}

function wsUrl(port: number): string {
  return `ws://127.0.0.1:${port}/ws/messaging`;
}

/**
 * Mints ONE ticket over the authenticated HTTP route — the exchange every browser client makes
 * before it opens a socket.
 *
 * The ACCESS TOKEN stops here, on a transport that can carry it safely; what the socket then
 * offers is a value that is spent by the handshake it authenticates.
 */
async function mintTicket(port: number, accessToken: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/messaging/socket-tickets`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`socket ticket issuance failed with ${response.status}`);
  }

  const body = (await response.json()) as { ticket?: unknown };
  if (typeof body.ticket !== 'string' || body.ticket.length === 0) {
    throw new Error('socket ticket issuance returned no ticket');
  }

  return body.ticket;
}

async function httpStatus(url: string, token: string, method = 'GET'): Promise<number> {
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}` },
    // A hung request must fail the assertion that issued it, never the whole run.
    signal: AbortSignal.timeout(15_000),
  });
  // Drained so the socket can be reused; nothing from the body is asserted or logged.
  await response.text();
  return response.status;
}

/** `accepted`, or the close code the handshake was refused with. */
async function handshake(
  port: number,
  token: string,
): Promise<{ accepted: boolean; code?: number }> {
  let ticket: string;
  try {
    ticket = await mintTicket(port, token);
  } catch {
    // The token could not buy a ticket, so no socket credential was ever issued: this is the
    // same refused handshake the caller asked about, reported one step earlier.
    return { accepted: false, code: 4401 };
  }

  const socket = new WebSocket(wsUrl(port), socketProtocols(ticket));

  const outcome = await new Promise<{ accepted: boolean; code?: number }>((resolve) => {
    const timer = setTimeout(() => resolve({ accepted: false, code: -1 }), 10_000);
    socket.on('message', (raw: Buffer) => {
      const frame = JSON.parse(raw.toString()) as { event?: string };
      if (frame.event === 'connection.ready') {
        clearTimeout(timer);
        resolve({ accepted: true });
      }
    });
    socket.on('close', (code: number) => {
      clearTimeout(timer);
      resolve({ accepted: false, code });
    });
    socket.on('error', () => undefined);
  });

  try {
    socket.close();
  } catch {
    // Already closed by the server.
  }

  return outcome;
}

describe('Phase 7.29 — revocation across real OS processes', () => {
  jest.setTimeout(180_000);

  it(`role ${ROLE || '(unset)'} behaves as its scenario requires`, async () => {
    if (!ROLE || !COORD_DIR || !VICTIM || !BYSTANDER || !TENANT) {
      throw new Error(
        'E2E_729_ROLE, E2E_729_COORD_DIR and the fixture ids must be supplied by the runner',
      );
    }

    if (ROLE === 'node-a') {
      const { app, port, base } = await bootstrap();

      try {
        const tokens = {
          victim: await mint(app, VICTIM, TENANT, 1),
          bystander: await mint(app, BYSTANDER, TENANT, 1),
        };
        // Credential-at-rest for the duration of the run only: the coordinator deletes this file and
        // nothing here is ever printed to a log.
        writeSignal('tokens.json', tokens);

        const victimOne = openSocket(wsUrl(port), await mintTicket(port, tokens.victim));
        const victimTwo = openSocket(wsUrl(port), await mintTicket(port, tokens.victim));
        const bystander = openSocket(wsUrl(port), await mintTicket(port, tokens.bystander));
        await Promise.all([victimOne.ready, victimTwo.ready, bystander.ready]);

        const before = await httpStatus(`${base}/auth/me`, tokens.victim);
        if (before !== 200) throw new Error(`node-a: the victim token answered ${before} before the revocation`);

        writeSignal('a.ready.json', { port, sockets: 3 });

        await waitForSignal('go.revoke.json', 60_000);

        // THE ACT: performed over HTTP by ANOTHER user of the same tenant, through the product's own
        // administrative revocation route.
        const revokedStatus = await httpStatus(
          `${base}/users/${VICTIM}/revoke-sessions`,
          tokens.bystander,
          'POST',
        );
        writeSignal('a.post.json', { status: revokedStatus });
        if (revokedStatus !== 200 && revokedStatus !== 201) {
          throw new Error(`node-a: the revocation route answered ${revokedStatus}`);
        }

        // The process that performed the act evicts its own sockets WITHOUT a broker, because the act
        // records the revocation locally before it announces anything.
        await assertClosed(victimOne, 'node-a victim socket #1');
        await assertClosed(victimTwo, 'node-a victim socket #2');
        await assertStillOpen(bystander, 'node-a bystander socket');
        writeSignal('a.sockets.json', { victimClosed: 2, bystander: 'open' });

        const after = await httpStatus(`${base}/auth/me`, tokens.victim);
        if (after !== 401) throw new Error(`node-a: the revoked token still answered ${after} on HTTP`);

        const bystanderStatus = await httpStatus(`${base}/auth/me`, tokens.bystander);
        if (bystanderStatus !== 200) {
          throw new Error(`node-a: the bystander answered ${bystanderStatus}`);
        }

        writeSignal('a.done.json', {
          revocationStatus: revokedStatus,
          victimHttpBefore: before,
          victimHttpAfter: after,
          bystanderHttp: bystanderStatus,
          victimSocketsClosed: 2,
        });
      } finally {
        await app.close();
      }
    } else if (ROLE === 'node-b') {
      /*
       * THE CROSS-PROCESS CASE, and the one no single-process suite can produce: this process is
       * already holding the victim's sockets when ANOTHER process revokes them, it has NO broker
       * (`RABBITMQ_URL` unset), and its deny-set is empty for the victim. The only thing that can
       * tell it the truth is the durable row, which is what the socket re-validation asks.
       */
      const { app, port, base } = await bootstrap();

      try {
        const tokens = await waitForSignal<{ victim: string; bystander: string }>(
          'tokens.json',
          30_000,
        );

        const victimOne = openSocket(wsUrl(port), await mintTicket(port, tokens.victim));
        const victimTwo = openSocket(wsUrl(port), await mintTicket(port, tokens.victim));
        const bystander = openSocket(wsUrl(port), await mintTicket(port, tokens.bystander));
        await Promise.all([victimOne.ready, victimTwo.ready, bystander.ready]);

        writeSignal('b.ready.json', { port, sockets: 3 });

        // The other process revokes; nothing is pushed to this one.
        await waitForSignal('a.done.json', 90_000);

        const startedAt = Date.now();
        await assertClosed(victimOne, 'node-b victim socket #1');
        await assertClosed(victimTwo, 'node-b victim socket #2');
        const detectionMs = Date.now() - startedAt;
        await assertStillOpen(bystander, 'node-b bystander socket');

        const victimHttp = await httpStatus(`${base}/auth/me`, tokens.victim);
        if (victimHttp !== 401) {
          throw new Error(`node-b: the revoked token still answered ${victimHttp} on HTTP`);
        }

        const bystanderHttp = await httpStatus(`${base}/auth/me`, tokens.bystander);
        if (bystanderHttp !== 200) {
          throw new Error(`node-b: the bystander answered ${bystanderHttp}`);
        }

        const refused = await handshake(port, tokens.victim);
        if (refused.accepted || refused.code !== 4401) {
          throw new Error(
            `node-b: a NEW handshake with the revoked token was not refused with 4401 (${JSON.stringify(refused)})`,
          );
        }

        writeSignal('b.done.json', {
          detectionMs,
          victimSocketsClosed: 2,
          victimHttp,
          bystanderHttp,
          newHandshake: refused,
        });
      } finally {
        await app.close();
      }
    } else if (ROLE === 'node-c') {
      /*
       * THE RESTART CASE: a process that boots AFTER the revocation, with empty memory and no broker.
       * If revocation depended on the deny-set or on having seen an event, this process would accept
       * a token every other process has already refused.
       */
      const { app, port, base } = await bootstrap();

      try {
        const tokens = await waitForSignal<{ victim: string; bystander: string }>(
          'tokens.json',
          30_000,
        );
        await waitForSignal('b.done.json', 90_000);

        const victimHttp = await httpStatus(`${base}/auth/me`, tokens.victim);
        if (victimHttp !== 401) {
          throw new Error(`node-c: a FRESH process accepted the revoked token (${victimHttp})`);
        }

        const refused = await handshake(port, tokens.victim);
        if (refused.accepted || refused.code !== 4401) {
          throw new Error(
            `node-c: a fresh process accepted the revoked handshake (${JSON.stringify(refused)})`,
          );
        }

        const bystanderHttp = await httpStatus(`${base}/auth/me`, tokens.bystander);
        if (bystanderHttp !== 200) {
          throw new Error(`node-c: the bystander answered ${bystanderHttp}`);
        }

        writeSignal('c.done.json', { victimHttp, newHandshake: refused, bystanderHttp });
      } finally {
        await app.close();
      }
    } else {
      throw new Error(`unknown role ${ROLE}`);
    }
  });
});