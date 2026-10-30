import { HttpException, Inject, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import { PrismaService } from '../database/prisma.service';
import { TokenVerifier } from '../platform/auth/token-verifier';
import {
  PRINCIPAL_STATUS_AUTHORITY,
  PrincipalStatusAuthority,
} from '../platform/auth/principal-status.contract';
import {
  TokenRevocationRegistry,
  type RevocationEvictionTarget,
} from '../platform/auth/token-revocation';
import { MessagingService } from './messaging.service';
import { CONNECTION_REGISTRY, ConnectionRegistryPort } from './connection-registry';
import { WsConversationRefDto, WsSendMessageDto } from './dto/conversation.dto';
import { WsTypingDto } from './dto/ws-typing.dto';

/**
 * Phase 49F: raw-`ws` messaging gateway.
 *
 * Transport only. It authenticates the socket, translates frames into calls on
 * MessagingService, and hands fan-out to ConnectionRegistry. It contains no
 * authorization logic of its own — membership and tenant checks live in the
 * service, so the HTTP and WebSocket paths cannot drift apart.
 *
 * Uses `ws` via @nestjs/platform-ws. Deliberately NOT Socket.IO: no fallback
 * transports, no room abstraction, no extra protocol layered on WebSocket.
 *
 * Authentication happens at handshake time from `?token=`, because the browser
 * WebSocket API cannot set an Authorization header. The token is verified by the
 * platform `TokenVerifier` — the same class the HTTP guard chain uses — so this
 * process has ONE definition of an acceptable token rather than a second, weaker
 * copy. For a legacy (shared-secret) token `tokenVersion` is still re-checked
 * against the database, so a revoked token cannot hold a socket open even though no
 * HTTP request is involved; for an asymmetric token the verified `tid`/`ver` claims
 * are the authority and no database is consulted.
 */

/** Close code for an unauthenticated or unauthorizable handshake. */
export const WS_CLOSE_UNAUTHORIZED = 4401;

/** In-gateway send throttle: 30 messages per 10 seconds, per connection. */
export const WS_SEND_LIMIT = 30;
export const WS_SEND_WINDOW_MS = 10_000;

/**
 * Phase 7.24 / B-724-3 (F-724-02): liveness probe interval.
 *
 * A half-open socket — the peer is gone (asleep laptop, dropped network, a proxy that
 * swallowed the flow) but no FIN ever arrived — stays OPEN from this process's point of
 * view forever: presence keeps reporting the user online, and every fan-out writes into
 * a void. `ws` has no idle timeout of its own, so the gateway probes for one.
 *
 * 30 seconds is the detection budget rather than a heartbeat for its own sake: it is
 * well under the shortest time any client-side backoff reconnect uses, so a dead socket
 * is closed by the server before the client has finished its own first retry.
 */
export const WS_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Consecutive unanswered pings tolerated before the connection is terminated.
 *
 * Two, not one: a single missed pong is a stalled event loop, a garbage-collection
 * pause or a one-off stall the client recovers from on its own, and killing a healthy
 * socket costs that user their live updates until the next reconnect. TWO CONSECUTIVE
 * misses span a full minute of complete silence while the socket still looks OPEN —
 * something a working browser cannot produce, because a pong is written by the network
 * stack and needs no JavaScript to run.
 */
export const WS_HEARTBEAT_MISS_LIMIT = 2;

/**
 * Phase 7.29: the close code for "your identity could not be verified right now".
 *
 * DISTINCT FROM 4401 ON PURPOSE. 4401 means "these credentials are no longer valid" and the client's
 * established reaction is to refresh once and reconnect — which is the right reaction to a revoked
 * token and the WRONG one for a dependency outage (a refresh would fail too, and the retry loop would
 * look like a credential problem in every log). 4503 is the application-space analogue of HTTP 503:
 * not your fault, not your token's fault, try again.
 */
export const WS_CLOSE_UNAVAILABLE = 4503;

/**
 * Phase 7.29: how often an OPEN socket re-asks the durable question, per user.
 *
 * WHY A SOCKET HAS TO ASK AT ALL. A handshake is one verification, and a socket that is already open
 * does not perform another one. The broker feed closes such sockets promptly — but the feed is an
 * OPTIONAL dependency: a process with `RABBITMQ_URL` unset, or whose consumer is disconnected, would
 * otherwise hold a revoked user's socket until the token's own expiry. This interval is that
 * process's detection bound, and it is deliberately the SAME order as the heartbeat tick: it costs
 * one indexed primary-key read per user per interval, NOT one per heartbeat per socket, and it never
 * runs per frame.
 *
 * 30 seconds, and bounded on both sides by the resolver below: any answer must be fast enough to be
 * a security control and slow enough not to hammer a database that every request already touches.
 */
export const WS_PRINCIPAL_RECHECK_INTERVAL_MS = 30_000;

/**
 * The effective re-check interval, from `AUTH_PRINCIPAL_RECHECK_MS`.
 *
 * Clamped rather than trusted: a value of `0` would turn the re-validation into a query per frame
 * (the cost the mandate forbids) and an hour would be a longer window than the access TTL itself,
 * which would make the interval decorative. An unparseable value falls back to the default instead of
 * disabling the check — a typo must not be able to switch a security control off.
 */
export function principalRecheckIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.AUTH_PRINCIPAL_RECHECK_MS);
  if (!Number.isFinite(raw) || raw <= 0) return WS_PRINCIPAL_RECHECK_INTERVAL_MS;
  return Math.max(1_000, Math.min(raw, 300_000));
}

interface SocketState {
  connectionId: string;
  userId: string;
  tenantId: string | null;
  /**
   * Phase 7.29: the credential version this socket was accepted with.
   *
   * Kept per socket because it is what the deny-set is asked about (`isRevoked(userId, ver)`), and
   * because a socket must be judged by the version it HANDSHAKED with — not by whatever the process
   * happens to believe later. A revocation for a later version does not need to close this socket
   * (its token is already below the bar); a revocation AT OR ABOVE it must.
   */
  verifiedVer: number;
  /**
   * Phase 7.29: when the durable question was last answered `active` for this socket (or for its
   * user, see `lastPrincipalCheckAt`). The interval gate reads this; it is an optimisation for cost
   * and NOT a cache of the ANSWER: the answer is never reused, only the decision to ask again.
   */
  principalCheckedAt: number;
  /** Timestamps of recent sends, for the sliding-window throttle. */
  sendTimestamps: number[];
  /**
   * Consecutive pings this socket has not answered with a pong. Cleared to zero by every
   * pong that arrives, which is what makes it CONSECUTIVE: the counter is liveness, not a
   * history of hiccups, so one late pong fully restores the connection's standing.
   */
  missedHeartbeats: number;
  /**
   * This socket's own `pong` listener. Kept with the state so a connection ending can
   * detach exactly the one listener it attached, instead of leaving one behind on a
   * socket that no longer serves anybody.
   */
  onPong: () => void;
}

@WebSocketGateway({ path: '/ws/messaging' })
export class MessagingGateway
  implements
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy,
    RevocationEvictionTarget
{
  private readonly logger = new Logger(MessagingGateway.name);

  /**
   * Per-socket state, keyed by the socket itself. A WeakMap means a closed
   * socket's state becomes collectable without an explicit cleanup step.
   */
  private readonly state = new WeakMap<WebSocket, SocketState>();

  /**
   * Authenticated sockets, so the heartbeat has something to iterate.
   *
   * `state` above is a WeakMap and therefore deliberately NOT iterable — being keyed by
   * the socket is what makes its cleanup automatic. A liveness probe needs the opposite
   * property, so this Set holds exactly the sockets that completed a handshake and is
   * emptied again on every disconnect. It is NOT a second registry: routing, presence and
   * fan-out still go through ConnectionRegistry and nothing else.
   */
  private readonly sockets = new Set<WebSocket>();

  /** The one heartbeat timer, or null while the gateway is not started. */
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Phase 7.29: the AUTHORIZATION timer — deliberately separate from the liveness probe.
   *
   * These are two different questions on two different clocks, and merging them is a mistake the
   * multi-process scenario caught: the liveness tick runs every `WS_HEARTBEAT_INTERVAL_MS` (30s) for
   * its own reasons, so riding it made an idle socket's detection bound `max(30s, recheck)` — while
   * the configuration promised `recheck`. On this timer, `AUTH_PRINCIPAL_RECHECK_MS` means exactly
   * what it says, whether or not the socket is talking and whether or not the peer answers pings.
   */
  private principalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly messaging: MessagingService,
    /**
     * Phase 51-HR-ARCH-3A: the SAME verifier the HTTP path uses. This gateway used to
     * verify tokens itself with `JwtService` and its own copy of the secret, audience and
     * issuer — a second verification path that the migration to asymmetric keys would have
     * left behind as an unpinned HMAC verifier. It now delegates, so there is exactly one
     * answer in this process to "what is an acceptable token?".
     */
    private readonly tokenVerifier: TokenVerifier,
    private readonly prisma: PrismaService,
    @Inject(CONNECTION_REGISTRY) private readonly registry: ConnectionRegistryPort,
    /**
     * Phase 7.24 / B-724-4 (F-724-06): the revocation seam, so a revoked session cannot keep
     * receiving frames (see `evictRevokedUser`).
     *
     * The dependency runs this way on purpose: the gateway (messaging) depends on the
     * platform registry, never the reverse. The seam must stay bindable by a runtime with no
     * sockets at all — that is the same rule that made `ConnectionRegistryModule` a separate
     * module — so the platform cannot be the side that knows about `ws`.
     */
    private readonly revocation: TokenRevocationRegistry,
    /**
     * Phase 7.29: the DURABLE answer, for the handshake and for every re-validation afterwards.
     *
     * Injected as the port, not as the Core class: a runtime that binds the declared absence still
     * constructs this gateway, and its posture is then reported (and skipped) rather than turned into
     * a boot failure — the same rule `ConnectionRegistryModule` follows for the registry itself.
     */
    @Inject(PRINCIPAL_STATUS_AUTHORITY)
    private readonly principalStatus: PrincipalStatusAuthority,
  ) {}

  /**
   * Phase 7.29: the interval gate for the durable re-check, resolved ONCE per gateway.
   *
   * Resolved at construction so a test can set `AUTH_PRINCIPAL_RECHECK_MS` before the module boots
   * and so the clamp is applied to one value rather than re-parsed per frame.
   */
  private readonly principalRecheckMs = principalRecheckIntervalMs();

  /**
   * userId → the last instant this process answered the durable question for them.
   *
   * WHY PER USER AND NOT PER SOCKET: a user with five tabs must not cost five queries. The map is
   * pruned when the user's last socket closes (`handleDisconnect`), so it cannot grow with churn.
   */
  private readonly lastPrincipalCheckAt = new Map<string, number>();

  /**
   * Phase 7.24 / B-724-3 (F-724-02): starts the liveness probe.
   *
   * ONE timer for the whole gateway rather than one per socket: a tick is a handful of
   * `ping` writes, and per-socket timers would multiply both the timer count and the race
   * surface by the number of open tabs. `unref` so that a liveness probe can never be the
   * reason the process refuses to exit.
   */
  onModuleInit(): void {
    // Phase 7.24 / B-724-4 (F-724-06): this gateway holds the sockets, so it is the
    // revocation seam's eviction target (see `evictRevokedUser`). Registered BEFORE the
    // liveness probe starts, so a revocation processed during boot cannot miss it. The
    // registry deduplicates by identity, so a second init is harmless.
    this.revocation.registerEvictionTarget(this);

    // Idempotent by construction: a second init must not leave a second timer behind.
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => this.heartbeat(), WS_HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();

    /*
     * Phase 7.29: the authorization clock. `unref` for the same reason as the heartbeat — a
     * revalidation timer must never be what keeps a shutting-down process alive — and ONE timer for
     * the whole gateway, because the per-user gate inside `revalidate` already collapses N sockets of
     * one user into a single query.
     */
    if (!this.principalTimer) {
      this.principalTimer = setInterval(() => this.revalidateAll(), this.principalRecheckMs);
      this.principalTimer.unref?.();
    }
  }

  /** Stops the probe and detaches from every socket it was still watching. */
  onModuleDestroy(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;

    // Phase 7.29: the authorization timer is cleared with the liveness probe, so a destroyed gateway
    // holds no timer that could revalidate (or log about) sockets it no longer tracks.
    if (this.principalTimer) clearInterval(this.principalTimer);
    this.principalTimer = null;

    for (const client of this.sockets) {
      const state = this.state.get(client);
      if (state) client.removeListener('pong', state.onPong);
    }
    this.sockets.clear();
  }

  /**
   * One liveness tick: probe every authenticated socket, and end the ones that have
   * stopped answering.
   *
   * The ORDER is the policy. A socket that has already missed
   * `WS_HEARTBEAT_MISS_LIMIT` pings is terminated at the tick that PROVES it and is not
   * pinged again on the way out, because the second miss only becomes knowable one
   * interval after the second ping was written. Detection therefore costs exactly two
   * unanswered pings: 60 seconds after the first ping the peer ignored, and never more
   * than 90 seconds after the last pong it sent.
   *
   * NOTHING HERE MAY THROW. This runs from a `setInterval` callback, where an exception
   * escapes into the timer instead of into a request, so both writes below are guarded.
   */
  private heartbeat(): void {
    // Snapshot: a `close` event can run `handleDisconnect` while this loop is walking.
    for (const client of [...this.sockets]) {
      const state = this.state.get(client);

      // No state means the connection was already cleaned up. A socket that is no longer
      // OPEN has closed (its close event owns the cleanup) or is closing; neither is this
      // tick's business, so it leaves the watch list without a probe.
      if (!state || client.readyState !== WebSocket.OPEN) {
        this.sockets.delete(client);
        continue;
      }

      if (state.missedHeartbeats >= WS_HEARTBEAT_MISS_LIMIT) {
        this.sockets.delete(client);
        this.terminateUnresponsive(client, state);
        continue;
      }

      // Counted BEFORE the write, so a ping the transport refuses to send is judged by
      // the same rule as a ping the peer ignored: the limit ends the connection either
      // way rather than the socket sitting here unprobed for the life of the process.
      state.missedHeartbeats += 1;
      try {
        client.ping();
      } catch (err) {
        this.logger.debug({ err }, 'Failed pinging messaging socket');
      }
    }

    /*
     * PHASE 7.29: NO AUTHORIZATION WORK ON THIS TICK.
     *
     * The heartbeat answers "is the peer still there?" and runs on its own 30-second clock. The
     * authorization question — "is this identity still allowed?" — has its OWN clock
     * (`principalTimer`, `AUTH_PRINCIPAL_RECHECK_MS`), because riding this timer made an idle socket's
     * detection bound `max(30s, recheck)` while the configuration promised `recheck`. The
     * multi-process scenario is what found that, and the separation is what fixes it.
     */
  }

  /**
   * Phase 7.29: ONE authorization tick over every open socket.
   *
   * A quiet socket is the case a per-frame check cannot cover: a revoked user who simply stops typing
   * holds a connection the deny-set would refuse the moment they spoke — but they do not speak, so
   * without this tick and without a broker the socket would live until the token expired. With a
   * broker the feed closes it in milliseconds; without one, this is the only thing that ever asks
   * again.
   *
   * The per-user gate inside `revalidate` keeps the cost at one primary-key read per user per tick,
   * whatever the number of tabs, and an agent that has just been checked (by a frame) is skipped.
   *
   * `void` + `.catch`: this is a timer callback, so a rejected promise would escape into the event
   * loop. `revalidate` does not throw by construction; the catch keeps that an invariant.
   */
  private revalidateAll(): void {
    for (const client of [...this.sockets]) {
      const state = this.state.get(client);
      if (!state || client.readyState !== WebSocket.OPEN) continue;

      void this.revalidate(state, client, 'timer').catch(() => undefined);
    }
  }

  /**
   * Ends a connection that stopped answering.
   *
   * `terminate`, not `close`: a close handshake is a CONVERSATION, and the peer that owes
   * this socket a pong is by definition not answering. `terminate` destroys the socket,
   * whose own `close` event runs the single existing disconnect path — so presence and the
   * registry entry are still torn down by `handleDisconnect` alone, and a socket this
   * probe kills cannot be unregistered twice or left behind as a ghost "online".
   */
  private terminateUnresponsive(client: WebSocket, state: SocketState): void {
    this.logger.debug(
      { connectionId: state.connectionId, missed: state.missedHeartbeats },
      'Terminating messaging socket that stopped answering heartbeats',
    );
    try {
      client.terminate();
    } catch (err) {
      // Already destroyed, or the transport refused the teardown. The socket is off the
      // watch list either way, and ConnectionRegistry skips non-open connections on
      // fan-out, so this cannot become an "online" entry that is written to forever.
      this.logger.debug({ err }, 'Failed terminating unresponsive messaging socket');
    }
  }

  /**
   * Token comes from the query string because the browser WebSocket API cannot set
   * headers. It is read from the URL only — never from a frame — so an already-open
   * socket cannot re-authenticate as someone else.
   */
  private extractToken(request: IncomingMessage): string | null {
    try {
      const url = new URL(request.url ?? '', 'http://localhost');
      const token = url.searchParams.get('token');
      return token && token.trim().length > 0 ? token.trim() : null;
    } catch {
      return null;
    }
  }

  private reject(client: WebSocket, reason: string, code: number = WS_CLOSE_UNAUTHORIZED): void {
    try {
      this.emit(client, 'error', { message: reason });
      client.close(code, reason);
    } catch {
      // The socket may already be gone; nothing to do.
    }
  }

  /**
   * Authenticates the handshake and registers the connection.
   *
   * Anything unverifiable closes the socket with 4401 rather than leaving it open
   * in an anonymous state — an unauthenticated socket is never usable, so there is
   * no reason to keep it around.
   */
  async handleConnection(client: WebSocket, request: IncomingMessage): Promise<void> {
    try {
      const token = this.extractToken(request);

      if (!token) {
        this.reject(client, 'Authentication token is required');
        return;
      }

      const claims = await this.tokenVerifier.verify(token);

      // Asymmetric trust: the verified claims are the authority for WHICH identity this is, and the
      // durable row is the authority for WHETHER that identity is still allowed. Phase 7.29 added
      // the second half: before it, a socket was accepted on a valid signature alone, so an account
      // deleted — or revoked — in another process kept a live socket for up to the access TTL.
      if (claims.trust === 'asymmetric') {
        const refusal = await this.durableRefusal(claims.sub, claims.ver, claims.tid);
        if (refusal) {
          this.reject(client, refusal.reason, refusal.code);
          return;
        }

        await this.accept(client, claims.sub, claims.tid, claims.ver);
        return;
      }

      // Legacy bridge: re-read the user so a deleted, suspended or re-versioned account
      // cannot keep a socket. Mirrors JwtStrategy.validate exactly.
      const user = await this.prisma.user.findUnique({
        where: { id: claims.sub },
        select: { id: true, tenantId: true, tokenVersion: true, status: true },
      });

      if (!user || user.tokenVersion !== claims.ver) {
        this.reject(client, 'Token is no longer valid');
        return;
      }

      // The row read above IS this transport's durable answer, so the handshake does not ask twice;
      // `accept` records the verification time, which is what the re-validation interval counts from.
      await this.accept(client, user.id, user.tenantId, user.tokenVersion);
    } catch (err) {
      this.logger.debug({ err }, 'Rejected messaging socket handshake');
      this.reject(client, 'Authentication failed');
    }
  }

  /**
   * Registers the connection and announces readiness — for BOTH trust levels.
   *
   * Shared deliberately: the ordering (register, then announce) is the part that matters, and
   * having one copy means a future change cannot apply it to one trust level only.
   */
  private async accept(
    client: WebSocket,
    userId: string,
    tenantId: string | null,
    verifiedVer: number,
  ): Promise<void> {
    const connectionId = randomUUID();
    // Captured per socket, so a pong can be attributed without a second map from socket
    // to listener.
    const onPong = () => {
      const current = this.state.get(client);
      if (current) current.missedHeartbeats = 0;
    };
    this.state.set(client, {
      connectionId,
      userId,
      tenantId,
      // Phase 7.29: the version this socket was ACCEPTED with, and the instant the durable question
      // was answered `active` — the two facts every later re-validation is decided from.
      verifiedVer,
      principalCheckedAt: Date.now(),
      sendTimestamps: [],
      missedHeartbeats: 0,
      onPong,
    });
    this.lastPrincipalCheckAt.set(userId, Date.now());
    this.sockets.add(client);
    // Liveness listens on the RAW socket: the browser answers a ping from its network
    // stack, so a pong is proof the peer is still there even when the page itself is
    // wedged — which is precisely the failure a ping-timeout is meant to catch.
    client.on('pong', onPong);

    this.registry.register(userId, connectionId, {
      send: (frame: string) => client.send(frame),
      isOpen: () => client.readyState === WebSocket.OPEN,
    });

    this.emit(client, 'connection.ready', { userId });

    // Presence is announced only after the socket is registered, so a listener that reacts
    // by sending immediately finds a live connection.
    await this.messaging.announcePresence(userId, 'online');
  }

  async handleDisconnect(client: WebSocket): Promise<void> {
    const state = this.state.get(client);
    if (!state) return;

    this.state.delete(client);
    // Off the watchdog and detached from its own pong listener before anything else: a
    // tick that is already walking its snapshot then finds no state for this socket, so
    // a closing connection is never probed, terminated or unregistered twice.
    this.sockets.delete(client);
    client.removeListener('pong', state.onPong);
    this.registry.unregister(state.userId, state.connectionId);

    // Only announce offline once the user's LAST socket is gone: closing one tab
    // must not make someone look offline in another.
    if (!this.registry.isOnline(state.userId)) {
      // Phase 7.29: the per-user re-check stamp belongs to the sockets, not to the process: it is
      // dropped with the user's last connection so the map cannot accumulate one entry per user who
      // ever opened a tab.
      this.lastPrincipalCheckAt.delete(state.userId);

      // Persist the last-seen moment BEFORE announcing: readers of
      // `presenceFor` must never see "offline" without a timestamp to show.
      await this.messaging.recordLastSeen(state.userId);
      await this.messaging.announcePresence(state.userId, 'offline').catch(() => undefined);
    }
  }

  /**
   * Phase 7.24 / B-724-4 (F-724-06): ends every live socket held for a user whose tokens
   * were just revoked, and reports how many were ended.
   *
   * WHY HERE, AND NOT IN THE CONNECTION REGISTRY. The registry can only *unroute* a
   * connection; ending one is a transport act that needs the socket itself, and both the live
   * socket set and the single teardown path (`handleDisconnect`) live in this gateway.
   * Registering this class as the revocation seam's target therefore adds no second registry,
   * no second cleanup path and no new module edge: the socket's own `close` event runs the
   * SAME teardown an ordinary disconnect runs, so the registry entry and the presence
   * transition happen exactly once, and a ghost "online" entry cannot be left behind.
   *
   * THE SCOPE IS THE USER, BECAUSE THE CONTRACT IS. `platform.revocation@v1` carries
   * `{userId, ver, tid, revokedAt}` — a token-version bump, which invalidates every access
   * token that user holds. It names no session and no token, so the eviction is user-wide by
   * construction, and there is nothing selective to get wrong: every connection of that user
   * is affected by the event, and no other user's connection is touched.
   *
   * WHAT IS DELIBERATELY NOT GUESSED. `AuthService.revokeSession` (one refresh token) emits
   * no event on this contract and is NOT evicted here. Its access token is unaffected — the
   * session ends at the next refresh — which is exactly the bound ADR-0006 §C layer 1
   * states, and inventing a session dimension the event does not carry would mean closing
   * sockets on a guess. That is the failure this finding describes, not a fix for it.
   *
   * 4401 IS THE ESTABLISHED CODE for "these credentials are no longer valid", so the client
   * reacts the way it already does to a refused handshake: refresh once, then reconnect.
   * With the token revoked that refresh fails, so the page stops retrying instead of looping
   * a socket the server would refuse anyway.
   */
  evictRevokedUser(userId: string): number {
    if (!userId) return 0;

    let ended = 0;
    // A SNAPSHOT: `close` (and `terminate`) can run `handleDisconnect`, which mutates
    // `this.sockets` while this loop is walking it.
    for (const client of [...this.sockets]) {
      const state = this.state.get(client);
      if (!state || state.userId !== userId) continue;

      ended += 1;
      try {
        // Told why, in the same shape every other refusal uses, so a client can surface it
        // rather than looking like a random network blip.
        this.emit(client, 'error', { message: 'Session revoked' });
        client.close(WS_CLOSE_UNAUTHORIZED, 'Session revoked');
      } catch (err) {
        // A peer that will not complete a close handshake is on its way out either way: the
        // socket is destroyed, and its close event still runs the one teardown path. Kept
        // because a revoked socket that silently stayed OPEN would be the finding itself.
        this.logger.debug({ err }, 'Failed closing revoked messaging socket');
        try {
          client.terminate();
        } catch (terminationError) {
          this.logger.debug(
            { err: terminationError },
            'Failed terminating revoked messaging socket',
          );
        }
      }
    }

    // NO USER ID, NO TENANT, NO TOKEN: the count is the whole record, which is all an
    // operator needs to see that eviction happened.
    if (ended > 0) {
      this.logger.warn(
        { connections: ended },
        'Closed live sockets after a token revocation',
      );
    }

    return ended;
  }

  private emit(client: WebSocket, event: string, data: unknown): void {
    if (client.readyState !== WebSocket.OPEN) return;
    try {
      client.send(JSON.stringify({ event, data }));
    } catch (err) {
      this.logger.debug({ err, event }, 'Failed writing messaging frame');
    }
  }

  /**
   * Phase 7.29: the durable question, answered as a refusal — or as nothing at all.
   *
   * RETURNING `null` IS NOT "YES". It means "no durable source to ask" (a runtime that declared the
   * absence) or "the answer was active". The distinction lives in `posture()`, which is reported, and
   * in the fact that every caller of this method treats a non-null answer as terminal.
   *
   * A `declared-absent` runtime keeps the behaviour it has always documented: the deny-set feed plus
   * the access TTL bound. What it does NOT get is a silent claim that the durable check passed.
   */
  private async durableRefusal(
    userId: string,
    ver: number,
    tenantIdClaim: string | null,
  ): Promise<{ code: number; reason: string } | null> {
    if (this.principalStatus.posture().mode === 'declared-absent') return null;

    try {
      const result = await this.principalStatus.check({ userId, ver, tenantIdClaim });

      switch (result.status) {
        case 'active':
          return null;
        case 'unavailable':
          // FAIL CLOSED, and say so with a code the client can tell apart from a bad credential.
          this.logger.error(
            { stage: 'ws.principal-status.unavailable', detail: result.detail },
            'Closing a messaging socket: the identity could not be verified against durable state',
          );
          return { code: WS_CLOSE_UNAVAILABLE, reason: 'Authentication could not be verified' };
        default:
          this.logger.warn(
            { stage: `ws.principal-status.${result.status}`, detail: result.detail },
            'Closing a messaging socket: the identity is not valid according to durable state',
          );
          return { code: WS_CLOSE_UNAUTHORIZED, reason: 'Token is no longer valid' };
      }
    } catch (err) {
      this.logger.error(
        { err, stage: 'ws.principal-status.threw' },
        'The durable principal-status source threw instead of answering; failing closed',
      );
      return { code: WS_CLOSE_UNAVAILABLE, reason: 'Authentication could not be verified' };
    }
  }

  /**
   * Phase 7.29: re-validates ONE open socket. Returns true when the socket may act.
   *
   * TWO CHECKS, AND THE ORDER IS THE COST MODEL
   * -------------------------------------------
   *   1. the DENY-SET — free, synchronous, this process's own knowledge, filled by the local
   *      revocation act (no broker needed) and by the feed (for revocations performed elsewhere);
   *   2. the DURABLE authority — at most once per interval per USER, whatever the frame rate.
   *
   * WHY BOTH, WHEN THE SOCKET WILL BE CLOSED ANYWAY. Closing is the outcome; it is not the guarantee.
   * Between the instant a revocation commits and the instant this process learns of it, a frame can
   * arrive on a socket that is still open — and the mandate for this phase is explicit that such a
   * frame must not be acted on. The deny-set catches everything this process already knows; the
   * interval catches everything the durable row knows. Neither is a cache of the ANSWER: the
   * interval only decides when to ask again.
   */
  private async revalidate(
    state: SocketState,
    client: WebSocket,
    trigger: 'frame' | 'timer',
  ): Promise<boolean> {
    if (this.revocation.isRevoked(state.userId, state.verifiedVer)) {
      this.logger.warn(
        { stage: 'ws.revalidation.deny-set', trigger },
        'Refusing an operation on a revoked credential version and closing the socket',
      );
      this.reject(client, 'Session revoked');
      return false;
    }

    const now = Date.now();
    const lastCheck = Math.max(
      this.lastPrincipalCheckAt.get(state.userId) ?? 0,
      state.principalCheckedAt,
    );

    if (now - lastCheck < this.principalRecheckMs) return true;

    /*
     * STAMPED BEFORE THE `await`, DELIBERATELY. Ten frames arriving together must not queue ten
     * identical primary-key reads. A refusal closes the socket either way, so the optimistic stamp
     * cannot let an unverified socket through: the only thing it suppresses is a duplicate of the
     * question currently being asked.
     */
    state.principalCheckedAt = now;
    this.lastPrincipalCheckAt.set(state.userId, now);

    const refusal = await this.durableRefusal(state.userId, state.verifiedVer, state.tenantId);

    if (refusal) {
      this.logger.warn(
        { stage: 'ws.revalidation.durable', trigger },
        'Refusing an operation: durable state no longer allows this identity',
      );
      this.reject(client, refusal.reason, refusal.code);
      return false;
    }

    return true;
  }

  /**
   * Phase 7.29: the identity gate EVERY inbound frame goes through.
   *
   * Before this phase a handler's first line was `requireState`, which answered "is there a verified
   * socket?" and nothing else. A revoked user's frames were therefore accepted until the socket was
   * physically closed — and if no broker was wired, that was never. Every handler now asks this
   * question instead, so the check cannot be forgotten by a handler added later: the only way to
   * reach `/...` service call is through the state this method returns.
   */
  private async requireAuthorizedState(client: WebSocket): Promise<SocketState | null> {
    const state = this.requireState(client);
    if (!state) return null;

    return (await this.revalidate(state, client, 'frame')) ? state : null;
  }

  /**
   * Resolves the identity of an already-authenticated socket.
   *
   * Returns null for a socket with no state, which can only happen if a frame
   * arrives after the handshake was rejected. Such frames are dropped rather than
   * treated as anonymous — there is no anonymous mode.
   */
  private requireState(client: WebSocket): SocketState | null {
    const state = this.state.get(client);
    if (!state) {
      this.reject(client, 'Socket is not authenticated');
      return null;
    }
    return state;
  }

  /**
   * Sliding-window send throttle, per connection.
   *
   * Applies only to `message.send` — reads and typing are cheap, but a send writes
   * to Postgres and fans out to every member, so it is the one path worth bounding.
   * This is the gateway's own limit and is independent of the HTTP RateLimitGuard,
   * which never sees socket frames.
   */
  private withinSendBudget(state: SocketState): boolean {
    const now = Date.now();
    state.sendTimestamps = state.sendTimestamps.filter((ts) => now - ts < WS_SEND_WINDOW_MS);

    if (state.sendTimestamps.length >= WS_SEND_LIMIT) return false;

    state.sendTimestamps.push(now);
    return true;
  }

  /**
   * Coerces one inbound payload into a validated DTO.
   *
   * Frames arrive as untyped JSON, so every payload goes through class-validator
   * with the same `whitelist`/`forbidNonWhitelisted` posture as the global HTTP
   * ValidationPipe. A malformed frame produces an `error` event and is dropped —
   * it never reaches the service and never closes the socket, because one bad
   * frame is not grounds for tearing down a working connection.
   */
  private async parse<T extends object>(
    client: WebSocket,
    cls: new () => T,
    payload: unknown,
  ): Promise<T | null> {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      this.emit(client, 'error', { message: 'Malformed payload' });
      return null;
    }

    const instance = plainToInstance(cls, payload, { enableImplicitConversion: true });
    const errors = await validate(instance as object, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    });

    if (errors.length > 0) {
      this.emit(client, 'error', {
        message: 'Validation failed',
        details: errors.map((error) => ({ property: error.property, constraints: error.constraints })),
      });
      return null;
    }

    return instance;
  }

  /**
   * Runs a service call for a socket, translating a thrown domain error into an
   * `error` event.
   *
   * The message is taken from the exception the service already threw, so an
   * unauthorized subscribe or send reports exactly what the HTTP route would —
   * the socket is not a second, looser interface.
   */
  private async guard(client: WebSocket, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      const message =
        err instanceof HttpException
          ? ((err.getResponse() as { message?: string })?.message ?? err.message)
          : 'Request failed';
      this.emit(client, 'error', { message });
    }
  }

  /**
   * Confirms the caller may see a conversation.
   *
   * There is no server-side room to join: fan-out is by user id, and the service
   * re-checks membership on every read and write. So this event is an explicit
   * authorization probe — the client learns immediately whether it is allowed,
   * rather than discovering it on the first send. An unauthorized id yields an
   * `error` event and no subscription.
   */
  @SubscribeMessage('conversation.subscribe')
  async onSubscribe(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const state = await this.requireAuthorizedState(client);
    if (!state) return;

    const dto = await this.parse(client, WsConversationRefDto, payload);
    if (!dto) return;

    await this.guard(client, async () => {
      // Reading page 1 both proves membership and gives the client something
      // useful, so authorization and the initial load are a single round trip.
      const page = await this.messaging.listMessages(
        state.userId,
        dto.conversationId,
        {},
        state.tenantId,
      );

      this.emit(client, 'conversation.subscribed', {
        conversationId: dto.conversationId,
        ...page,
      });
    });
  }

  /**
   * Acknowledges that the client has stopped viewing a conversation.
   *
   * Fan-out is by user id, not by room, so there is nothing server-side to tear
   * down — every member keeps receiving events for every conversation they belong
   * to regardless of what they are looking at. The event exists so the contract is
   * symmetric and the client can mark its own view state; the acknowledgement is
   * deliberately honest about that rather than implying delivery has stopped.
   *
   * Membership is NOT checked: refusing to unsubscribe from a conversation you
   * cannot see would confirm the id exists.
   */
  @SubscribeMessage('conversation.unsubscribe')
  async onUnsubscribe(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const state = await this.requireAuthorizedState(client);
    if (!state) return;

    const dto = await this.parse(client, WsConversationRefDto, payload);
    if (!dto) return;

    this.emit(client, 'conversation.unsubscribed', { conversationId: dto.conversationId });
  }

  /**
   * Sends a message over the socket.
   *
   * Delegates to the same MessagingService.sendMessage the HTTP route uses, so
   * validation, membership, idempotency and fan-out are identical. The sender is
   * taken from the socket's authenticated state, never from the payload.
   *
   * The sender's own copy arrives through normal fan-out (they are a member), so
   * there is no separate echo that could disagree with what everyone else receives.
   */
  @SubscribeMessage('message.send')
  async onSendMessage(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const state = await this.requireAuthorizedState(client);
    if (!state) return;

    const dto = await this.parse(client, WsSendMessageDto, payload);
    if (!dto) return;

    if (!this.withinSendBudget(state)) {
      this.emit(client, 'error', {
        message: `Rate limit exceeded: at most ${WS_SEND_LIMIT} messages per ${WS_SEND_WINDOW_MS / 1000} seconds`,
      });
      return;
    }

    await this.guard(client, async () => {
      const { conversationId, ...rest } = dto;
      await this.messaging.sendMessage(state.userId, conversationId, rest, state.tenantId);
    });
  }

  /**
   * Advances the caller's read cursor. Idempotent and monotonic in the service.
   *
   * Named `message.read` to match the frozen contract. The server→client
   * acknowledgement uses the same name in the opposite direction; the two never
   * collide because a client never receives its own inbound event names.
   */
  @SubscribeMessage('message.read')
  async onMarkRead(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const state = await this.requireAuthorizedState(client);
    if (!state) return;

    const dto = await this.parse(client, WsConversationRefDto, payload);
    if (!dto) return;

    await this.guard(client, async () => {
      await this.messaging.markRead(state.userId, dto.conversationId, state.tenantId);
    });
  }

  @SubscribeMessage('typing.start')
  async onTypingStart(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    await this.relayTyping(client, payload, true);
  }

  @SubscribeMessage('typing.stop')
  async onTypingStop(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    await this.relayTyping(client, payload, false);
  }

  /**
   * Shared typing path. The state comes from the EVENT NAME, not the payload, so a
   * `typing.stop` carrying `isTyping: true` still stops — the two cannot contradict
   * each other.
   */
  private async relayTyping(client: WebSocket, payload: unknown, isTyping: boolean): Promise<void> {
    const state = await this.requireAuthorizedState(client);
    if (!state) return;

    const dto = await this.parse(client, WsTypingDto, payload);
    if (!dto) return;

    await this.guard(client, async () => {
      await this.messaging.relayTyping(state.userId, dto.conversationId, isTyping, state.tenantId);
    });
  }
}

