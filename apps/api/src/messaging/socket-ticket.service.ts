import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis.module';
import { PrismaService } from '../database/prisma.service';
import {
  SOCKET_TICKET_ENTROPY_BYTES,
  SOCKET_TICKET_ISSUE_LIMIT,
  SOCKET_TICKET_ISSUE_WINDOW_SECONDS,
  SOCKET_TICKET_TTL_SECONDS,
  isWellFormedTicket,
  ticketBudgetKey,
  ticketKey,
} from './socket-ticket.protocol';

/**
 * One-use WebSocket tickets — the credential the messaging socket is authenticated with.
 *
 * WHAT IT REPLACES, AND WHY
 * -------------------------
 * The handshake used to read the caller's ACCESS JWT out of `?token=`. That put a
 * reusable credential — valid for the whole access TTL, usable against the HTTP API as
 * well as the socket — into a URL, where it is captured by access logs, proxies and error
 * reports by default. A ticket is the opposite kind of credential on every axis: opaque,
 * short-lived, single-use, bound to one identity, and worthless for anything except
 * opening one socket.
 *
 * FAIL CLOSED, ALWAYS
 * -------------------
 * Every path that cannot prove the ticket is good refuses the handshake. There is no
 * in-memory fallback and none is possible: the record lives in Redis and is consumed by a
 * single atomic script, so a Redis outage means "cannot verify", which means "refuse".
 * A process-local map would silently break exactly the property the ticket exists for —
 * one use, once — the moment a second instance is running, which is why the absence of
 * Redis is a refusal and not a degradation.
 */

/**
 * `GET` + `DEL` as ONE operation.
 *
 * Not a `GET` followed by a `DEL`: between those two commands a second handshake could
 * read the same ticket, and both would be accepted. Redis runs a script atomically, so
 * the record is either gone and returned to exactly one caller, or still there and
 * returned to nobody. The script reads and deletes in that order and returns the value,
 * which makes "first use wins, every later use sees nothing" a property of the data store
 * rather than of this process's timing.
 */
const CONSUME_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then return nil end
redis.call('DEL', KEYS[1])
return value
`;

/** `INCR` + first-write `EXPIRE`, atomically, so the window can never be left unbounded. */
const ISSUE_BUDGET_SCRIPT = `
local used = redis.call('INCR', KEYS[1])
if used == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return used
`;

/** The verified principal the ticket is bound to. Derived from the JWT, never from input. */
export interface SocketTicketPrincipal {
  readonly sub: string;
  readonly tenantId?: string | null;
  readonly tokenVersion?: number;
}

/** What issuance returns. The raw ticket is returned exactly once, to this caller. */
export interface IssuedSocketTicket {
  readonly ticket: string;
  readonly expiresIn: number;
}

/** The bound identity a spent ticket yields. */
export interface SocketTicketGrant {
  readonly sub: string;
  readonly ver: number;
  readonly tid: string | null;
}

/**
 * The three answers consumption can give.
 *
 * `unavailable` is separate from `refused` on purpose: "this credential is bad" and "I
 * could not find out" need different close codes, and collapsing them would either
 * mislabel an outage as a rejected credential or (worse) invite a caller to retry a
 * genuine refusal.
 */
export type SocketTicketConsumption =
  | { readonly outcome: 'granted'; readonly grant: SocketTicketGrant }
  | { readonly outcome: 'refused' }
  | { readonly outcome: 'unavailable' };

@Injectable()
export class SocketTicketService {
  private readonly logger = new Logger(SocketTicketService.name);

  constructor(
    /**
     * The shared Redis client (`RedisModule`, `@Global()`). Required, not optional: a
     * runtime without it cannot consume a ticket atomically, and issuing tickets it could
     * never verify would be worse than failing here.
     */
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Issues one ticket to an already-authenticated principal.
   *
   * The principal is passed in rather than read from the request, so this service has no
   * way to accept a caller-supplied identity: `req.user` is the only thing the controller
   * can hand it, and that was resolved by the JWT guard.
   */
  async issue(principal: SocketTicketPrincipal): Promise<IssuedSocketTicket> {
    const subject = typeof principal.sub === 'string' ? principal.sub : '';
    if (subject.length === 0) {
      throw new UnauthorizedException('A verified principal is required');
    }

    const bound = await this.bind(subject, principal.tenantId ?? null, principal.tokenVersion);
    await this.spendIssueBudget(subject);

    // `base64url` rather than `base64`: no `=`, `+` or `/`, so the ticket is also a valid
    // RFC 6455 subprotocol token (see MESSAGING_TICKET_PROTOCOL_PREFIX).
    const ticket = randomBytes(SOCKET_TICKET_ENTROPY_BYTES).toString('base64url');

    // The TTL is the ticket's whole life: Redis removes an unspent one with no reaper.
    await this.redis.set(
      ticketKey(ticket),
      JSON.stringify({ sub: bound.sub, ver: bound.ver, tid: bound.tid }),
      'EX',
      SOCKET_TICKET_TTL_SECONDS,
    );

    return { ticket, expiresIn: SOCKET_TICKET_TTL_SECONDS };
  }

  /**
   * Spends a ticket, exactly once, or says why it could not.
   *
   * Never throws: a caller in a handshake needs an answer it can close a socket with, and
   * an exception on this path is the shape of bug that turns into a 500 in someone's error
   * tracker instead of a refusal on the wire.
   */
  async consume(ticket: unknown): Promise<SocketTicketConsumption> {
    if (!isWellFormedTicket(ticket)) return { outcome: 'refused' };

    let stored: unknown;
    try {
      stored = await this.redis.eval(CONSUME_SCRIPT, 1, ticketKey(ticket));
    } catch (err) {
      // The key is a hash of the ticket, so even this log line carries nothing spendable.
      this.logger.error(
        { err, stage: 'ws.ticket.consume' },
        'Could not consume a WebSocket ticket; refusing the handshake',
      );
      return { outcome: 'unavailable' };
    }

    if (typeof stored !== 'string' || stored.length === 0) return { outcome: 'refused' };

    const grant = parseGrant(stored);
    if (!grant) {
      this.logger.warn(
        { stage: 'ws.ticket.malformed-record' },
        'A stored WebSocket ticket record could not be interpreted; refusing the handshake',
      );
      return { outcome: 'refused' };
    }

    return { outcome: 'granted', grant };
  }

  /**
   * Binds the ticket to a durable identity and tenant.
   *
   * An asymmetric token's `tid`/`ver` claims are the authority, as they are everywhere
   * else (ADR-0006 §B1) — but a legacy (shared-secret) token carries no `tid`, so in that
   * case, and only then, the user row is read: the same read the HTTP strategy's legacy
   * bridge performs. Without it the socket could not be scoped to a tenant. A row that is
   * gone, or a row whose `tokenVersion` has moved on, is refused here rather than being
   * discovered later — the handshake refuses it again through the durable authority, so
   * this is a bound, not the only bound.
   */
  private async bind(
    subject: string,
    tenantIdClaim: string | null,
    tokenVersionClaim: number | undefined,
  ): Promise<{ sub: string; ver: number; tid: string | null }> {
    const hasTenant = typeof tenantIdClaim === 'string' && tenantIdClaim.length > 0;
    if (hasTenant && typeof tokenVersionClaim === 'number') {
      return { sub: subject, ver: tokenVersionClaim, tid: tenantIdClaim };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: subject },
      select: { id: true, tenantId: true, tokenVersion: true },
    });

    if (!user) throw new UnauthorizedException('Identity is no longer valid');
    if (typeof tokenVersionClaim === 'number' && user.tokenVersion !== tokenVersionClaim) {
      throw new UnauthorizedException('Identity is no longer valid');
    }

    return { sub: user.id, ver: user.tokenVersion, tid: user.tenantId ?? null };
  }

  /**
   * Counts this issuance against the principal's window.
   *
   * SHARED COUNTER OR NOTHING: the limit only means something if every instance counts in
   * the same place, so an unreachable Redis is a refusal (503) rather than a fallback to
   * per-process counting that a second instance would not see.
   */
  private async spendIssueBudget(subject: string): Promise<void> {
    let used: unknown;
    try {
      used = await this.redis.eval(
        ISSUE_BUDGET_SCRIPT,
        1,
        ticketBudgetKey(subject),
        String(SOCKET_TICKET_ISSUE_WINDOW_SECONDS),
      );
    } catch (err) {
      this.logger.error(
        { err, stage: 'ws.ticket.budget' },
        'Refusing ticket issuance: the shared issuance counter is unreachable',
      );
      throw new ServiceUnavailableException('Socket ticket service unavailable');
    }

    if (typeof used === 'number' && used > SOCKET_TICKET_ISSUE_LIMIT) {
      throw new HttpException('Too many socket tickets requested', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}

/** Reads a stored record back into a grant, or `null` when it is not the shape we wrote. */
function parseGrant(stored: string): SocketTicketGrant | null {
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object') return null;

    const record = parsed as { sub?: unknown; ver?: unknown; tid?: unknown };
    if (typeof record.sub !== 'string' || record.sub.length === 0) return null;

    return {
      sub: record.sub,
      ver: typeof record.ver === 'number' && Number.isFinite(record.ver) ? record.ver : 0,
      tid: typeof record.tid === 'string' && record.tid.length > 0 ? record.tid : null,
    };
  } catch {
    return null;
  }
}
