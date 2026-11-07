import { Logger } from '@nestjs/common';
import { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import { PrismaService } from '../database/prisma.service';
import { MessagingService } from './messaging.service';
import {
  MessagingGateway,
  WS_CLOSE_UNAUTHORIZED,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_HEARTBEAT_MISS_LIMIT,
  principalRecheckIntervalMs,
} from './messaging.gateway';
import { type ConnectionRegistryPort } from './connection-registry';
import { MESSAGING_SUBPROTOCOL, MESSAGING_TICKET_PROTOCOL_PREFIX } from './socket-ticket.protocol';
import type { SocketTicketService } from './socket-ticket.service';
import { type TokenRevocationRegistry } from '../platform/auth/token-revocation';
import type { PrincipalStatusAuthority } from '../platform/auth/principal-status.contract';

/**
 * Phase 7.24 / B-724-3 (F-724-02): the gateway liveness probe.
 *
 * A socket whose peer vanished without a FIN stays OPEN forever, and until this probe
 * existed the gateway had no way to notice: presence kept reporting the user online and
 * every fan-out wrote into a void. What is asserted here is only the probe and what it
 * must NOT do — it never unregisters a connection, never announces presence, and never
 * touches a socket that is not authenticated and open. Its whole job is to write the ping
 * that proves the peer is gone and then destroy that one socket, leaving the close event
 * to run the single existing disconnect path.
 *
 * The socket double carries control frames (`ping`, `pong`, `terminate`) rather than only
 * text frames, because liveness lives on the control channel: a pong is written by the
 * peer's network stack, which is exactly why it is trustworthy evidence that the peer
 * still exists even if its page is wedged.
 */

/** A `ws` socket double that answers and records control frames too. */
class FakeSocket {
  readyState: number;
  /**
   * The protocol `ws` negotiated. Set, because a ticket can only arrive in the subprotocol
   * offer: a socket with no negotiated protocol never presented a credential at all.
   */
  protocol = MESSAGING_SUBPROTOCOL;
  readonly frames: string[] = [];
  readonly closes: { code: number; reason: string }[] = [];
  /** Every ping the gateway wrote, so the number of probes is exact. */
  readonly pings: number[] = [];
  terminated = false;

  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(readyState: number = WebSocket.OPEN) {
    this.readyState = readyState;
  }

  send = (frame: string): void => {
    this.frames.push(frame);
  };

  close = (code = 1000, reason = ''): void => {
    this.closes.push({ code, reason });
    this.readyState = WebSocket.CLOSED;
  };

  ping = (): void => {
    this.pings.push(Date.now());
  };

  /**
   * Real `terminate` destroys the socket without a close handshake. Firing the `close`
   * event is Nest's job, not the socket's, so the double stops here.
   */
  terminate = (): void => {
    this.terminated = true;
    this.readyState = WebSocket.CLOSED;
  };

  on = (event: string, listener: () => void): this => {
    const attached = this.listeners.get(event) ?? new Set<() => void>();
    attached.add(listener);
    this.listeners.set(event, attached);
    return this;
  };

  removeListener = (event: string, listener: () => void): this => {
    this.listeners.get(event)?.delete(listener);
    return this;
  };

  /** How many `pong` listeners are still attached, which is the leak check. */
  pongListeners(): number {
    return this.listeners.get('pong')?.size ?? 0;
  }

  /** The peer answering a ping, exactly as `ws` surfaces an inbound pong frame. */
  answerPong(): void {
    for (const listener of [...(this.listeners.get('pong') ?? [])]) listener();
  }
}

/** The `ws` socket the gateway is typed against; the double supplies all it uses. */
const asClient = (socket: FakeSocket) => socket as unknown as WebSocket;

/**
 * A handshake offer carrying `ticket` in the SUBPROTOCOL list, the way a browser does.
 * The URL never carries a credential, so it is fixed here.
 */
const makeOffer = (ticket: string | null): IncomingMessage =>
  ({
    url: '/ws/messaging',
    headers:
      ticket === null
        ? {}
        : {
            'sec-websocket-protocol': `${MESSAGING_SUBPROTOCOL}, ${MESSAGING_TICKET_PROTOCOL_PREFIX}${ticket}`,
          },
  }) as unknown as IncomingMessage;

describe('MessagingGateway heartbeat (B-724-3 / F-724-02)', () => {
  let gateway: MessagingGateway;
  let messaging: { announcePresence: jest.Mock; recordLastSeen: jest.Mock };
  let tickets: { consume: jest.Mock };
  let prisma: { user: { findUnique: jest.Mock } };
  let registry: jest.Mocked<ConnectionRegistryPort>;
  /** Phase 7.24 / B-724-4: the revocation seam the gateway registers itself with at init. */
  let revocation: { registerEvictionTarget: jest.Mock; isRevoked: jest.Mock };
  let principalStatus: { check: jest.Mock; posture: jest.Mock };

  const userId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '33333333-3333-4333-8333-333333333333';

  /** The row prisma returns for a valid, current token. */
  const userRow = { id: userId, tenantId, tokenVersion: 1, status: 'ACTIVE' };

  /**
   * A ticket of the exact shape the protocol issues: 43 base64url characters. The heartbeat
   * never touches the ticket path, so it only has to be well formed for the handshake to
   * reach the registration the probe is about.
   */
  const validTicket = 'a'.repeat(43);

  beforeEach(() => {
    jest.useFakeTimers();

    // The disconnect path writes «last seen» too, so the double has to carry it: the
    // probe only ever terminates sockets, never announcing or dating anything itself.
    messaging = {
      announcePresence: jest.fn().mockResolvedValue(undefined),
      recordLastSeen: jest.fn().mockResolvedValue(undefined),
    };
    tickets = {
      consume: jest.fn().mockResolvedValue({
        outcome: 'granted',
        grant: { sub: userId, ver: 1, tid: null },
      }),
    };
    prisma = { user: { findUnique: jest.fn().mockResolvedValue(userRow) } };
    registry = {
      register: jest.fn(),
      unregister: jest.fn(),
      isOnline: jest.fn().mockReturnValue(false),
      lastSeenAt: jest.fn().mockReturnValue(null),
      onlineAmong: jest.fn().mockReturnValue([]),
      publishToUsers: jest.fn().mockReturnValue(0),
    };

    revocation = { registerEvictionTarget: jest.fn(), isRevoked: jest.fn().mockReturnValue(false) };

    // Phase 7.29: the product posture — a durable authority that allows the identity, so the
    // heartbeat tests exercise the re-validation path without changing its outcome.
    principalStatus = {
      check: jest.fn().mockResolvedValue({ status: 'active', detail: null }),
      posture: jest.fn().mockReturnValue({ mode: 'durable', detail: 'test double' }),
    };

    gateway = new MessagingGateway(
      messaging as unknown as MessagingService,
      tickets as unknown as SocketTicketService,
      prisma as unknown as PrismaService,
      registry as ConnectionRegistryPort,
      revocation as unknown as TokenRevocationRegistry,
      principalStatus as unknown as PrincipalStatusAuthority,
    );

    // A rejected handshake and a refused write are logged at debug level.
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    // No test may leave the probe running into the next one.
    gateway.onModuleDestroy();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** Opens an authenticated socket the way a real handshake would. */
  const connect = async () => {
    const socket = new FakeSocket();
    await gateway.handleConnection(asClient(socket), makeOffer(validTicket));
    socket.frames.length = 0;
    return socket;
  };

  /** Lets the heartbeat interval fire the given number of times. */
  const beat = (times = 1) => {
    jest.advanceTimersByTime(WS_HEARTBEAT_INTERVAL_MS * times);
  };

  it('starts one timer per question, and cannot double them', () => {
    const spy = jest.spyOn(global, 'setInterval');
    gateway.onModuleInit();

    /*
     * PHASE 7.29 — TWO timers, deliberately, and each with its own interval:
     *
     *   1. LIVENESS, on `WS_HEARTBEAT_INTERVAL_MS`: "is the peer still there?"
     *   2. AUTHORIZATION, on `AUTH_PRINCIPAL_RECHECK_MS`: "is this identity still allowed?"
     *
     * Until this phase there was only the first, and the authorization re-check rode it — which made
     * an idle socket's revocation-detection bound `max(30s, recheck)` while the configuration promised
     * `recheck`. The multi-process scenario measured that; this assertion is what keeps the two clocks
     * from being merged again by a future edit that looks like a simplification.
     */
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenCalledWith(expect.any(Function), WS_HEARTBEAT_INTERVAL_MS);
    expect(spy).toHaveBeenCalledWith(expect.any(Function), principalRecheckIntervalMs());

    // Idempotent: Nest calls this once, but a second call must not leave a second timer
    // ticking against every socket in the process.
    gateway.onModuleInit();
    expect(spy).toHaveBeenCalledTimes(2);

    const clear = jest.spyOn(global, 'clearInterval');
    gateway.onModuleDestroy();
    // Both clocks stop with the gateway: a destroyed gateway must not keep revalidating sockets it no
    // longer tracks.
    expect(clear).toHaveBeenCalledTimes(2);

    clear.mockRestore();
    spy.mockRestore();
  });

  it('unrefs the timer, so a liveness probe can never hold the process open', () => {
    // Real timers: `hasRef()` is the only honest way to observe the unref, and the fake
    // clock does not model reference counts.
    jest.useRealTimers();
    const spy = jest.spyOn(global, 'setInterval');

    gateway.onModuleInit();

    const handle = spy.mock.results[0].value as NodeJS.Timeout;
    expect(handle.hasRef?.()).toBe(false);

    spy.mockRestore();
  });

  it('pings every open connection once per interval, and never before the first tick', async () => {
    gateway.onModuleInit();
    const first = await connect();
    const second = await connect();

    expect(first.pings).toHaveLength(0);
    expect(second.pings).toHaveLength(0);

    beat();
    expect(first.pings).toHaveLength(1);
    expect(second.pings).toHaveLength(1);

    beat();
    expect(first.pings).toHaveLength(2);
    expect(second.pings).toHaveLength(2);
  });

  it('keeps a connection whose peer answers every ping', async () => {
    gateway.onModuleInit();
    const socket = await connect();

    for (let i = 0; i < WS_HEARTBEAT_MISS_LIMIT + 3; i++) {
      beat();
      socket.answerPong();
    }

    expect(socket.pings).toHaveLength(WS_HEARTBEAT_MISS_LIMIT + 3);
    expect(socket.terminated).toBe(false);
    expect(registry.unregister).not.toHaveBeenCalled();
  });

  it('forgives a stall: one late pong clears the consecutive-miss count', async () => {
    gateway.onModuleInit();
    const socket = await connect();

    beat();
    beat();
    // Two unanswered pings in a row would end the connection on the NEXT tick...
    socket.answerPong();
    // ...and this is that next tick. The single late pong restored the connection.
    beat();

    expect(socket.terminated).toBe(false);
    expect(socket.pings).toHaveLength(3);
  });

  it('terminates after two consecutive missed pongs, with no third probe', async () => {
    gateway.onModuleInit();
    const socket = await connect();

    beat();
    expect(socket.terminated).toBe(false);

    beat();
    expect(socket.terminated).toBe(false);

    // The third tick is the first that can KNOW both pings went unanswered, so the socket
    // is destroyed there and is not probed again on the way out.
    beat();
    expect(socket.terminated).toBe(true);
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(socket.pings).toHaveLength(WS_HEARTBEAT_MISS_LIMIT);
  });

  it('leaves unregistering and presence to the close event, so nothing is torn down twice', async () => {
    gateway.onModuleInit();
    const socket = await connect();

    beat(WS_HEARTBEAT_MISS_LIMIT + 1);
    expect(socket.terminated).toBe(true);

    // The probe itself unregisters NOTHING. `terminate` fires the socket close event, which
    // Nest routes into handleDisconnect - the one path that owns presence and the registry.
    expect(registry.unregister).not.toHaveBeenCalled();
    expect(messaging.announcePresence).toHaveBeenCalledTimes(1);
    expect(messaging.announcePresence).toHaveBeenCalledWith(userId, 'online');
    // Nor does it date the user as gone: «last seen» belongs to the disconnect path only.
    expect(messaging.recordLastSeen).not.toHaveBeenCalled();

    // The close event arriving afterwards cleans up exactly once...
    await gateway.handleDisconnect(asClient(socket));
    expect(registry.unregister).toHaveBeenCalledTimes(1);
    expect(registry.unregister).toHaveBeenCalledWith(userId, expect.any(String));
    expect(messaging.announcePresence).toHaveBeenLastCalledWith(userId, 'offline');

    // ...including the last-seen write, which a duplicate close must not repeat.
    expect(messaging.recordLastSeen).toHaveBeenCalledTimes(1);
    expect(messaging.recordLastSeen).toHaveBeenCalledWith(userId);

    // ...and a duplicate delivery of it finds nothing left to do.
    await gateway.handleDisconnect(asClient(socket));
    expect(registry.unregister).toHaveBeenCalledTimes(1);
    expect(messaging.recordLastSeen).toHaveBeenCalledTimes(1);
  });
  it('never probes a socket that never authenticated', async () => {
    gateway.onModuleInit();
    const anonymous = new FakeSocket();
    await gateway.handleConnection(asClient(anonymous), makeOffer(null));

    beat(5);

    expect(anonymous.pings).toHaveLength(0);
    expect(anonymous.terminated).toBe(false);
    expect(anonymous.closes[0]?.code).toBe(WS_CLOSE_UNAUTHORIZED);
  });

  it('drops a socket the peer already closed instead of writing to a dead transport', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    // The peer is gone and the socket is closed, but Nest has not yet delivered the close
    // event into handleDisconnect.
    socket.readyState = WebSocket.CLOSED;

    beat();

    expect(socket.pings).toHaveLength(0);
    expect(socket.terminated).toBe(false);
  });

  it('does not probe a socket after it disconnected', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    await gateway.handleDisconnect(asClient(socket));

    beat(3);

    expect(socket.pings).toHaveLength(0);
    expect(socket.terminated).toBe(false);
  });

  it('survives a ping the transport refuses, and still enforces the miss limit', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    socket.ping = (): void => {
      throw new Error('write EPIPE');
    };

    // An exception escaping a setInterval callback would take the process with it.
    expect(() => beat(WS_HEARTBEAT_MISS_LIMIT + 1)).not.toThrow();
    expect(socket.terminated).toBe(true);
  });

  it('survives a terminate the transport refuses', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    socket.terminate = (): void => {
      throw new Error('already destroyed');
    };

    expect(() => beat(WS_HEARTBEAT_MISS_LIMIT + 1)).not.toThrow();
  });

  it('detaches its pong listener when a connection ends', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    expect(socket.pongListeners()).toBe(1);

    await gateway.handleDisconnect(asClient(socket));

    expect(socket.pongListeners()).toBe(0);
  });

  it('detaches from sockets still open when the module is destroyed', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    expect(socket.pongListeners()).toBe(1);

    gateway.onModuleDestroy();

    expect(socket.pongListeners()).toBe(0);
  });

  it('stops probing after shutdown', async () => {
    gateway.onModuleInit();
    const socket = await connect();
    beat();

    gateway.onModuleDestroy();
    beat(10);

    expect(socket.pings).toHaveLength(1);
  });
});