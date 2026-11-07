import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { IncomingMessage } from 'http';
import { WebSocket } from 'ws';
import { PrismaService } from '../database/prisma.service';
import { MessagingService } from './messaging.service';
import {
  MessagingGateway,
  WS_CLOSE_UNAUTHORIZED,
  WS_CLOSE_UNAVAILABLE,
  WS_SEND_LIMIT,
  WS_SEND_WINDOW_MS,
} from './messaging.gateway';
import { type ConnectionRegistryPort } from './connection-registry';
import { InMemoryRevocationRegistry, type TokenRevocationRegistry } from '../platform/auth/token-revocation';
import type { PrincipalStatusAuthority } from '../platform/auth/principal-status.contract';
import { MESSAGING_SUBPROTOCOL, MESSAGING_TICKET_PROTOCOL_PREFIX } from './socket-ticket.protocol';
import type { SocketTicketGrant, SocketTicketService } from './socket-ticket.service';

/**
 * Phase 49F unit coverage for the messaging WebSocket gateway.
 *
 * The gateway is transport only, so what is asserted here is exactly that: how a
 * handshake is authenticated, how a frame is validated, which identity is used for
 * the service call, and what is written back. Membership and tenant rules live in
 * MessagingService and are proven against a real database in
 * test/messaging.e2e-spec.ts — they are deliberately NOT re-asserted here, so this
 * spec cannot pass while the two layers disagree.
 *
 * MessagingService, the ticket authority and PrismaService are doubles because they leave
 * the process (database, Redis); the gateway itself — state map, throttle, DTO
 * validation, error translation and registry wiring — is the real class.
 *
 * Phase 8.4: the handshake no longer verifies an access token at all. What arrives is a
 * ONE-USE TICKET in the `Sec-WebSocket-Protocol` offer, and this suite asserts the
 * delegation (the ticket goes to one authority and nothing else is trusted), the ordering
 * that makes the refusals meaningful (protocol, then Origin, then the ticket, then durable
 * identity), and the two trust branches: a ticket carrying a tenant resolves identity and
 * tenant from it with no Core read, a ticket without one re-reads the user exactly as the
 * HTTP strategy's legacy bridge does.
 */

/** A stand-in `ws` socket recording every frame, close call and control frame. */
interface FakeSocket {
  readyState: number;
  /**
   * The protocol `ws` negotiated for this connection.
   *
   * Real: the handshake reads it, because a ticket can only arrive in the subprotocol offer
   * and `ws` reports the SELECTED protocol here. A socket that negotiated anything else
   * never carried a ticket, which is why the handshake refuses it before doing any work.
   */
  protocol: string;
  frames: string[];
  closes: { code: number; reason: string }[];
  send: jest.Mock<void, [string]>;
  close: jest.Mock<void, [number?, string?]>;
  /**
   * Phase 7.24 / B-724-3: the handshake now registers a `pong` listener, so the double
   * models the control-frame surface the gateway uses. This spec never starts the
   * heartbeat — it only has to tolerate the registration.
   */
  ping: jest.Mock<void, []>;
  terminate: jest.Mock<void, []>;
  on: jest.Mock;
  removeListener: jest.Mock;
}

const makeSocket = (
  readyState: number = WebSocket.OPEN,
  protocol: string = MESSAGING_SUBPROTOCOL,
): FakeSocket => {
  const socket = {
    readyState,
    protocol,
    frames: [] as string[],
    closes: [] as { code: number; reason: string }[],
  } as FakeSocket;

  socket.send = jest.fn((frame: string) => {
    socket.frames.push(frame);
  });
  socket.close = jest.fn((code?: number, reason?: string) => {
    socket.closes.push({ code: code ?? 1000, reason: reason ?? '' });
    socket.readyState = WebSocket.CLOSED;
  });
  socket.ping = jest.fn();
  socket.terminate = jest.fn(() => {
    socket.readyState = WebSocket.CLOSED;
  });
  socket.on = jest.fn();
  socket.removeListener = jest.fn();

  return socket;
};

/** The `ws` socket the gateway is typed against; the double supplies all it uses. */
const asClient = (socket: FakeSocket) => socket as unknown as WebSocket;

/**
 * A handshake offer carrying `ticket` the way a browser does: in the subprotocol list.
 *
 * The URL stays a parameter so a test can vary the path, and it is ALWAYS credential-free —
 * that is the property under test, so nothing here may smuggle a credential through it. An
 * offer with no ticket omits the header entirely, which is what a client with nothing to
 * present actually sends.
 *
 * `origin` is left absent by default, which is the non-browser case (the harness, an
 * operator's CLI): no cross-site context exists there, and the gateway's own rule is
 * `originAllowed(undefined, …) === true`. Tests that exercise the Origin policy pass one.
 */
const makeOffer = (
  ticket: string | null,
  options: { url?: string; origin?: string } = {},
): IncomingMessage =>
  ({
    url: options.url ?? '/ws/messaging',
    headers: {
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(ticket === null
        ? {}
        : {
            'sec-websocket-protocol': `${MESSAGING_SUBPROTOCOL}, ${MESSAGING_TICKET_PROTOCOL_PREFIX}${ticket}`,
          }),
    },
  }) as unknown as IncomingMessage;

/** An offer listing TWO tickets, which the protocol layer refuses rather than resolving. */
const makeAmbiguousOffer = (first: string, second: string): IncomingMessage =>
  ({
    url: '/ws/messaging',
    headers: {
      'sec-websocket-protocol': [
        MESSAGING_SUBPROTOCOL,
        `${MESSAGING_TICKET_PROTOCOL_PREFIX}${first}`,
        `${MESSAGING_TICKET_PROTOCOL_PREFIX}${second}`,
      ].join(', '),
    },
  }) as unknown as IncomingMessage;

const frames = (socket: FakeSocket) => socket.frames.map((frame) => JSON.parse(frame));

const lastFrame = (socket: FakeSocket) => frames(socket)[socket.frames.length - 1];

const framesNamed = (socket: FakeSocket, event: string) =>
  frames(socket).filter((frame) => frame.event === event);

/** Fields that must never leave the server on a socket frame. */
const FORBIDDEN_FRAME_FIELDS = ['tenantId', 'passwordHash', 'tokenVersion', 'email'];

describe('MessagingGateway', () => {
  let gateway: MessagingGateway;
  let messaging: jest.Mocked<Pick<
    MessagingService,
    'listMessages' | 'sendMessage' | 'markRead' | 'relayTyping' | 'announcePresence' | 'recordLastSeen'
  >>;
  /**
   * The ticket authority double.
   *
   * `consume` is the ONLY method the handshake calls, and its THREE-outcome answer is what
   * the handshake branches on — so the double mirrors the real service's contract
   * (`SocketTicketConsumption`) rather than faking a boolean. A double that could only say
   * yes/no would let the fail-closed-on-outage branch go untested.
   */
  let tickets: { consume: jest.Mock };
  let prisma: { user: { findUnique: jest.Mock } };
  let registry: jest.Mocked<ConnectionRegistryPort>;
  /** Phase 7.24 / B-724-4: the revocation seam the gateway registers itself with at init. */
  let revocation: { registerEvictionTarget: jest.Mock; isRevoked: jest.Mock };
  /**
   * Phase 7.29: the durable authority double.
   *
   * `active` + `durable` is the PRODUCT posture (the combined runtime binds the Core row), so the
   * handshake and re-validation paths below exercise the same branch a deployment takes. The
   * `declared-absent` posture is a separate, explicit case, not this default.
   */
  let principalStatus: { check: jest.Mock; posture: jest.Mock };

  const userId = '11111111-1111-4111-8111-111111111111';
  const conversationId = '22222222-2222-4222-8222-222222222222';
  const tenantId = '33333333-3333-4333-8333-333333333333';

  /** The row prisma returns for a valid, current token. */
  const userRow = { id: userId, tenantId, tokenVersion: 1, status: 'ACTIVE' };

  /**
   * A ticket of the exact shape the protocol module issues: 43 base64url characters.
   *
   * The `seed` makes tickets distinguishable in assertions; the padding keeps every one of
   * them WELL FORMED, because a malformed offer is refused by the protocol layer before the
   * authority ever sees it and would therefore prove nothing about the handshake.
   */
  const ticketId = (seed = ''): string => `${seed}${'a'.repeat(43 - seed.length)}`;

  /** A granted ticket bound to the default user. Tenant-less by default: the legacy bridge. */
  const stubTicketGrant = (grant: Partial<SocketTicketGrant> = {}) => {
    tickets.consume.mockResolvedValue({
      outcome: 'granted',
      grant: { sub: userId, ver: 1, tid: null, ...grant },
    });
  };

  /** The two ways a ticket fails to be spent, exactly as the real service answers. */
  const stubTicketRefusal = (outcome: 'refused' | 'unavailable' = 'refused') => {
    tickets.consume.mockResolvedValue({ outcome });
  };

  /** An asymmetric-trust ticket: it carries the tenant, so the handshake reads no Core row. */
  const asymmetricTicket = () => stubTicketGrant({ tid: tenantId });

  const emptyPage = { items: [], hasMore: false, nextCursor: null };

  beforeEach(() => {
    messaging = {
      listMessages: jest.fn().mockResolvedValue(emptyPage),
      sendMessage: jest.fn().mockResolvedValue(undefined),
      markRead: jest.fn().mockResolvedValue(undefined),
      relayTyping: jest.fn().mockResolvedValue(undefined),
      announcePresence: jest.fn().mockResolvedValue(undefined),
      // «Last seen» is written by the disconnect path, so its double must exist or the
      // gateway's `await this.messaging.recordLastSeen(...)` would throw before the
      // offline announcement is reached.
      recordLastSeen: jest.fn().mockResolvedValue(undefined),
    } as unknown as typeof messaging;

    // The ticket authority grants, for the default user, until a test says otherwise. It is
    // a double because the real one needs Redis: the atomicity of the spend is proven in
    // socket-ticket.service.spec.ts against a real client.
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

    principalStatus = {
      // Nothing is revoked and the identity is allowed, until a test says otherwise.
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

    // The gateway logs rejected handshakes and failed writes at debug level.
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /**
   * Opens an authenticated socket the way a real handshake would: with ONE fresh ticket,
   * offered in the subprotocol list.
   */
  const connect = async (options: { ticket?: string | null; protocol?: string } = {}) => {
    const socket = makeSocket(WebSocket.OPEN, options.protocol);
    await gateway.handleConnection(
      asClient(socket),
      makeOffer(options.ticket === undefined ? ticketId() : options.ticket),
    );
    // Drop the handshake frames so each test asserts only on what it provoked.
    socket.frames.length = 0;
    socket.send.mockClear();
    return socket;
  };

  describe('handshake authentication', () => {
    it('spends a ticket, registers the connection and announces readiness', async () => {
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId('good')));

      // The ticket goes to THE ticket authority and the gateway trusts nothing else. What
      // arrives is not the access JWT: that was verified exactly once, by the HTTP guard
      // chain, on the request that issued the ticket.
      expect(tickets.consume).toHaveBeenCalledWith(ticketId('good'));
      expect(socket.close).not.toHaveBeenCalled();
      expect(lastFrame(socket)).toEqual({ event: 'connection.ready', data: { userId } });
      expect(registry.register).toHaveBeenCalledTimes(1);
      expect(messaging.announcePresence).toHaveBeenCalledWith(userId, 'online');
    });

    /**
     * The property ADR-0006 §B1 is about, on the socket transport: when the ticket carries a
     * tenant, that tenant IS the authority, so the handshake performs NO Core read — which is
     * what makes this gateway usable by a runtime whose tenant is not in a database it can
     * reach.
     */
    it('resolves identity and tenant from the ticket without reading Core', async () => {
      asymmetricTicket();
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      expect(lastFrame(socket)).toEqual({ event: 'connection.ready', data: { userId } });
      expect(registry.register).toHaveBeenCalledTimes(1);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();

      // The ticket's tenant is what every subsequent service call is scoped by, so "no Core
      // read" must not mean "no tenant": the socket carries the bound `tid`.
      messaging.listMessages.mockResolvedValue(emptyPage as never);
      await gateway.onSubscribe(asClient(socket), { conversationId });
      expect(messaging.listMessages).toHaveBeenCalledWith(userId, conversationId, {}, tenantId);
    });

    /**
     * The OPPOSITE branch, and the reason an access log can no longer be mined for a tenant:
     * a ticket with no tenant — the legacy bridge's shape — makes the handshake re-read the
     * user, exactly as the HTTP strategy's legacy path does.
     */
    it('reads the user when the ticket carries no tenant', async () => {
      stubTicketGrant({ tid: null });
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, tenantId: true, tokenVersion: true },
      });
      expect(lastFrame(socket)).toEqual({ event: 'connection.ready', data: { userId } });
    });

    it('registers under a distinct connectionId per socket', async () => {
      await gateway.handleConnection(asClient(makeSocket()), makeOffer(ticketId('a')));
      await gateway.handleConnection(asClient(makeSocket()), makeOffer(ticketId('a')));

      const [firstUser, firstConnectionId] = registry.register.mock.calls[0];
      const [secondUser, secondConnectionId] = registry.register.mock.calls[1];

      // Same user, two tabs: presence must be able to tell the sockets apart.
      expect(firstUser).toBe(userId);
      expect(secondUser).toBe(userId);
      expect(firstConnectionId).not.toBe(secondConnectionId);
    });

    it('announces presence only after the connection is registered', async () => {
      const order: string[] = [];
      registry.register.mockImplementation(() => {
        order.push('register');
      });
      messaging.announcePresence.mockImplementation(async () => {
        order.push('announce');
      });

      await gateway.handleConnection(asClient(makeSocket()), makeOffer(ticketId('a')));

      // Otherwise a listener reacting to `online` could publish to a user the
      // registry does not yet know about.
      expect(order).toEqual(['register', 'announce']);
    });

    it('hands the registry an adapter bound to this socket', async () => {
      const socket = makeSocket();
      await gateway.handleConnection(asClient(socket), makeOffer(ticketId('a')));

      const connection = registry.register.mock.calls[0][2];

      connection.send('{"event":"x","data":null}');
      expect(socket.send).toHaveBeenCalledWith('{"event":"x","data":null}');

      expect(connection.isOpen()).toBe(true);
      socket.readyState = WebSocket.CLOSED;
      expect(connection.isOpen()).toBe(false);
    });

    it.each([
      ['no negotiated protocol', '', ticketId()],
      ['a negotiated protocol but no ticket', MESSAGING_SUBPROTOCOL, null],
    ] as const)(
      'refuses a handshake with %s before spending anything',
      async (_label, protocol, ticket) => {
        const socket = makeSocket(WebSocket.OPEN, protocol);

        await gateway.handleConnection(asClient(socket), makeOffer(ticket));

        // Neither refusal reaches the ticket authority: the ticket can only travel in the
        // subprotocol offer, so a handshake that offered none never had a credential to check
        // — and a malformed token is not a near miss, it is nothing.
        expect(tickets.consume).not.toHaveBeenCalled();
        expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
        expect(registry.register).not.toHaveBeenCalled();
        expect(messaging.announcePresence).not.toHaveBeenCalled();
      },
    );

    it('refuses an offer carrying two tickets instead of choosing one', async () => {
      const socket = makeSocket();

      await gateway.handleConnection(
        asClient(socket),
        makeAmbiguousOffer(ticketId('one'), ticketId('two')),
      );

      // Ambiguity is refused, not resolved: "pick the first" is exactly the leniency that
      // would let a replayed ticket ride along beside a fresh one.
      expect(tickets.consume).not.toHaveBeenCalled();
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    it('never offers a malformed ticket to the authority', async () => {
      const socket = makeSocket();

      // One character short of the shape this deployment issues. The check happens in the
      // protocol layer, which is also what protects `ws` itself: a token outside the RFC 6455
      // grammar would be a 400 from the upgrade parser — an unauthenticated failure reported
      // as a malformed request, with no close code a client can act on.
      await gateway.handleConnection(asClient(socket), makeOffer('a'.repeat(42)));

      expect(tickets.consume).not.toHaveBeenCalled();
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    it.each([
      ['refused', WS_CLOSE_UNAUTHORIZED, 'WebSocket ticket is invalid, expired or already used'],
      ['unavailable', WS_CLOSE_UNAVAILABLE, 'Authentication could not be verified'],
    ] as const)('answers %s with its own close code and message', async (outcome, code, message) => {
      stubTicketRefusal(outcome);
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      expect(lastFrame(socket)).toEqual({ event: 'error', data: { message } });
      expect(socket.closes[0].code).toBe(code);
      expect(registry.register).not.toHaveBeenCalled();
    });

    /**
     * The only thing a client may learn is WHICH of the two generic answers it got.
     *
     * "expired", "already used" and "no such ticket" are ONE refusal here — the authority does
     * not report which one it was, precisely so no oracle for probing this deployment's Redis
     * state exists — and an outage is reported as an outage rather than as a bad credential.
     */
    it('never lets a cause reach the wire, only the outcome', async () => {
      for (const cause of ['expired at', 'never issued', 'unknown ticket', 'revoked', 'redis']) {
        stubTicketRefusal('refused');
        const socket = makeSocket();

        await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

        expect(socket.frames.join('\n')).not.toContain(cause);
        expect(lastFrame(socket).data.message).toBe(
          'WebSocket ticket is invalid, expired or already used',
        );
      }
    });

    it('refuses a replay of a spent ticket, and only the first handshake registers', async () => {
      // The authority answers `refused` for a ticket it has already spent — that is what makes
      // a replay a dead handshake rather than a second socket. Both attempts below offer the
      // SAME string, exactly as a replayed capture would.
      const ticket = ticketId('spent');
      const first = makeSocket();
      await gateway.handleConnection(asClient(first), makeOffer(ticket));
      expect(first.closes).toEqual([]);

      stubTicketRefusal('refused');
      const replay = makeSocket();
      await gateway.handleConnection(asClient(replay), makeOffer(ticket));

      expect(framesNamed(replay, 'connection.ready')).toEqual([]);
      expect(replay.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(registry.register).toHaveBeenCalledTimes(1);
      expect(messaging.announcePresence).toHaveBeenCalledTimes(1);
    });

    it('re-reads the user and closes with 4401 when the account is gone', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { id: userId },
        select: { id: true, tenantId: true, tokenVersion: true },
      });
      expect(lastFrame(socket).data.message).toBe('Token is no longer valid');
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('closes with 4401 when the account version moved on', async () => {
      stubTicketGrant({ ver: 1 });
      prisma.user.findUnique.mockResolvedValue({ ...userRow, tokenVersion: 2 });
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      // A revoked session cannot hold a socket open even though no HTTP request is involved
      // after the handshake. The re-read is the BRIDGE path: a ticket issued WITHOUT a tenant
      // carries only the version it saw at issuance, which is meaningful against Core's row
      // and nowhere else.
      expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
      expect(lastFrame(socket).data.message).toBe('Token is no longer valid');
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('closes with 4401 when the database read fails', async () => {
      prisma.user.findUnique.mockRejectedValue(new Error('connection refused'));
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      // Fail closed: an unverifiable socket is never left open in an anonymous state.
      expect(lastFrame(socket).data.message).toBe('Authentication failed');
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
    });

    it('never puts the tenant or any credential field in the ready frame', async () => {
      const socket = makeSocket();

      await gateway.handleConnection(asClient(socket), makeOffer(ticketId()));

      const raw = socket.frames.join('\n');
      for (const field of FORBIDDEN_FRAME_FIELDS) {
        expect(raw).not.toContain(field);
      }
      expect(lastFrame(socket).data).toEqual({ userId });
    });

    /**
     * The Origin policy, from the gateway's own boot-time allowlist.
     *
     * The list is resolved ONCE from configuration and never from `Host` or
     * `X-Forwarded-Host`: those are attacker-controlled request values, so deriving the policy
     * from them would let anyone who can set a header nominate their own origin as trusted.
     */
    describe('origin policy', () => {
      /** A gateway built with a specific allowlist, since the policy is resolved at construction. */
      const gatewayWithOrigins = (origins: string): MessagingGateway => {
        const previous = process.env.CORS_ORIGINS;
        process.env.CORS_ORIGINS = origins;

        try {
          return new MessagingGateway(
            messaging as unknown as MessagingService,
            tickets as unknown as SocketTicketService,
            prisma as unknown as PrismaService,
            registry as ConnectionRegistryPort,
            revocation as unknown as TokenRevocationRegistry,
            principalStatus as unknown as PrincipalStatusAuthority,
          );
        } finally {
          if (previous === undefined) delete process.env.CORS_ORIGINS;
          else process.env.CORS_ORIGINS = previous;
        }
      };

      it('accepts a browser origin that is on the allowlist', async () => {
        const guarded = gatewayWithOrigins('https://app.example.com');
        const socket = makeSocket();

        await guarded.handleConnection(
          asClient(socket),
          makeOffer(ticketId(), { origin: 'https://app.example.com' }),
        );

        expect(lastFrame(socket)).toEqual({ event: 'connection.ready', data: { userId } });
      });

      it('refuses an origin that is not on the allowlist without spending the ticket', async () => {
        const guarded = gatewayWithOrigins('https://app.example.com');
        const socket = makeSocket();

        await guarded.handleConnection(
          asClient(socket),
          makeOffer(ticketId(), { origin: 'https://evil.example.com' }),
        );

        // The ticket is NOT spent: a cross-site page that captured one gets a refusal that
        // leaves the legitimate client's own handshake intact.
        expect(tickets.consume).not.toHaveBeenCalled();
        expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
        expect(registry.register).not.toHaveBeenCalled();
      });

      it('still allows a client that sends no Origin at all', async () => {
        const guarded = gatewayWithOrigins('https://app.example.com');
        const socket = makeSocket();

        // No Origin means no browser, so there is no cross-site context to abuse: the harness
        // and an operator's CLI are not being handed a general exemption, they are simply not
        // the case the policy is about.
        await guarded.handleConnection(asClient(socket), makeOffer(ticketId()));

        expect(lastFrame(socket)).toEqual({ event: 'connection.ready', data: { userId } });
      });
    });
  });

  describe('disconnect', () => {
    it('unregisters the connection it registered', async () => {
      const socket = await connect();
      const connectionId = registry.register.mock.calls[0][1];

      await gateway.handleDisconnect(asClient(socket));

      expect(registry.unregister).toHaveBeenCalledWith(userId, connectionId);
    });

    it('announces offline once the user holds no further connection', async () => {
      const socket = await connect();
      registry.isOnline.mockReturnValue(false);
      messaging.announcePresence.mockClear();

      await gateway.handleDisconnect(asClient(socket));

      expect(messaging.announcePresence).toHaveBeenCalledWith(userId, 'offline');
    });

    it('stays silent while another connection of the same user is live', async () => {
      const socket = await connect();
      registry.isOnline.mockReturnValue(true);
      messaging.announcePresence.mockClear();

      await gateway.handleDisconnect(asClient(socket));

      // Closing one tab must not make the user look offline in another.
      expect(messaging.announcePresence).not.toHaveBeenCalled();
    });

    it('records the last-seen moment before announcing offline', async () => {
      const socket = await connect();
      registry.isOnline.mockReturnValue(false);
      messaging.recordLastSeen.mockClear();
      messaging.announcePresence.mockClear();

      const order: string[] = [];
      messaging.recordLastSeen.mockImplementation(async () => {
        order.push('recordLastSeen');
      });
      messaging.announcePresence.mockImplementation(async () => {
        order.push('announcePresence');
      });

      await gateway.handleDisconnect(asClient(socket));

      // A reader of `presenceFor` must never see "offline" without a timestamp to show.
      expect(messaging.recordLastSeen).toHaveBeenCalledWith(userId);
      expect(order).toEqual(['recordLastSeen', 'announcePresence']);
    });

    it('records no last-seen while another connection of the same user is live', async () => {
      const socket = await connect();
      registry.isOnline.mockReturnValue(true);
      messaging.recordLastSeen.mockClear();

      await gateway.handleDisconnect(asClient(socket));

      // Closing one tab must not date the user as "last seen" while they are still here.
      expect(messaging.recordLastSeen).not.toHaveBeenCalled();
    });

    it('swallows a failure to announce offline', async () => {
      const socket = await connect();
      messaging.announcePresence.mockRejectedValue(new Error('db down'));

      await expect(gateway.handleDisconnect(asClient(socket))).resolves.toBeUndefined();
      expect(registry.unregister).toHaveBeenCalled();
    });

    it('does nothing for a socket that never authenticated', async () => {
      await gateway.handleDisconnect(asClient(makeSocket()));

      expect(registry.unregister).not.toHaveBeenCalled();
      expect(messaging.announcePresence).not.toHaveBeenCalled();
    });

    it('drops the socket state, so a later frame is treated as unauthenticated', async () => {
      const socket = await connect();
      await gateway.handleDisconnect(asClient(socket));

      socket.readyState = WebSocket.OPEN;
      await gateway.onMarkRead(asClient(socket), { conversationId });

      expect(messaging.markRead).not.toHaveBeenCalled();
      expect(lastFrame(socket).data.message).toBe('Socket is not authenticated');
    });
  });

  describe('frames from an unauthenticated socket', () => {
    /** Every inbound handler, so no new event can quietly skip the state check. */
    const handlers: [string, (client: WebSocket, payload: unknown) => Promise<void>][] = [
      ['conversation.subscribe', (c, p) => gateway.onSubscribe(c, p)],
      ['conversation.unsubscribe', (c, p) => gateway.onUnsubscribe(c, p)],
      ['message.send', (c, p) => gateway.onSendMessage(c, p)],
      ['message.read', (c, p) => gateway.onMarkRead(c, p)],
      ['typing.start', (c, p) => gateway.onTypingStart(c, p)],
      ['typing.stop', (c, p) => gateway.onTypingStop(c, p)],
    ];

    it.each(handlers)('rejects and closes %s', async (_event, invoke) => {
      const socket = makeSocket();

      await invoke(asClient(socket), { conversationId });

      // There is no anonymous mode: a frame on a socket whose handshake was
      // rejected is refused rather than served.
      expect(lastFrame(socket)).toEqual({
        event: 'error',
        data: { message: 'Socket is not authenticated' },
      });
      expect(socket.closes[0].code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(messaging.listMessages).not.toHaveBeenCalled();
      expect(messaging.sendMessage).not.toHaveBeenCalled();
      expect(messaging.markRead).not.toHaveBeenCalled();
      expect(messaging.relayTyping).not.toHaveBeenCalled();
    });
  });

  describe('payload validation', () => {
    it.each([
      ['null', null],
      ['undefined', undefined],
      ['a string', 'conversationId'],
      ['a number', 7],
      ['an array', [{ conversationId }]],
    ])('rejects %s as a malformed payload without closing the socket', async (_label, payload) => {
      const socket = await connect();

      await gateway.onSubscribe(asClient(socket), payload);

      expect(lastFrame(socket)).toEqual({
        event: 'error',
        data: { message: 'Malformed payload' },
      });
      expect(socket.close).not.toHaveBeenCalled();
      expect(messaging.listMessages).not.toHaveBeenCalled();
    });

    it('reports a validation failure with the offending property', async () => {
      const socket = await connect();

      await gateway.onSubscribe(asClient(socket), { conversationId: 'not-a-uuid' });

      const frame = lastFrame(socket);
      expect(frame.event).toBe('error');
      expect(frame.data.message).toBe('Validation failed');
      expect(frame.data.details).toEqual([
        expect.objectContaining({ property: 'conversationId' }),
      ]);
      expect(messaging.listMessages).not.toHaveBeenCalled();
    });

    it('refuses an unknown property rather than stripping it', async () => {
      const socket = await connect();

      // Same `forbidNonWhitelisted` posture as the global HTTP ValidationPipe, so a
      // client cannot smuggle a field the socket path happens to ignore.
      await gateway.onSendMessage(asClient(socket), {
        conversationId,
        body: 'سلام',
        senderId: 'someone-else',
      });

      expect(lastFrame(socket).data.message).toBe('Validation failed');
      expect(messaging.sendMessage).not.toHaveBeenCalled();
    });

    it('keeps serving a good frame after a bad one', async () => {
      const socket = await connect();

      await gateway.onSubscribe(asClient(socket), { conversationId: 'nope' });
      await gateway.onSubscribe(asClient(socket), { conversationId });

      // One bad frame is not grounds for tearing down a working connection.
      expect(socket.close).not.toHaveBeenCalled();
      expect(framesNamed(socket, 'conversation.subscribed')).toHaveLength(1);
    });
  });
  describe('conversation.subscribe', () => {
    it('reads page one as the authorization probe and echoes the conversation id', async () => {
      const page = { items: [{ id: 'm1', body: 'سلام' }], hasMore: true, nextCursor: 'cursor-1' };
      messaging.listMessages.mockResolvedValue(page as never);
      const socket = await connect();

      await gateway.onSubscribe(asClient(socket), { conversationId });

      expect(messaging.listMessages).toHaveBeenCalledWith(userId, conversationId, {}, tenantId);
      expect(lastFrame(socket)).toEqual({
        event: 'conversation.subscribed',
        data: { conversationId, ...page },
      });
    });

    it('grants no subscription when the service refuses the conversation', async () => {
      messaging.listMessages.mockRejectedValue(new NotFoundException('Conversation not found'));
      const socket = await connect();

      await gateway.onSubscribe(asClient(socket), { conversationId });

      // Identical wording to the HTTP route: the socket is not a looser interface.
      expect(lastFrame(socket)).toEqual({
        event: 'error',
        data: { message: 'Conversation not found' },
      });
      expect(framesNamed(socket, 'conversation.subscribed')).toHaveLength(0);
      expect(socket.close).not.toHaveBeenCalled();
    });
  });

  describe('conversation.unsubscribe', () => {
    it('acknowledges without calling the service', async () => {
      const socket = await connect();

      await gateway.onUnsubscribe(asClient(socket), { conversationId });

      // There is no server-side room to leave — fan-out is by user id — so this is
      // purely a client-facing acknowledgement.
      expect(lastFrame(socket)).toEqual({
        event: 'conversation.unsubscribed',
        data: { conversationId },
      });
      expect(messaging.listMessages).not.toHaveBeenCalled();
    });

    it('validates the payload like every other frame', async () => {
      const socket = await connect();

      await gateway.onUnsubscribe(asClient(socket), { conversationId: 'nope' });

      expect(lastFrame(socket).data.message).toBe('Validation failed');
    });
  });

  describe('message.send', () => {
    it('takes the sender and tenant from the socket, and strips conversationId from the DTO', async () => {
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), {
        conversationId,
        body: 'سلام',
        clientMessageId: 'idem-1',
      });

      expect(messaging.sendMessage).toHaveBeenCalledWith(
        userId,
        conversationId,
        { body: 'سلام', clientMessageId: 'idem-1' },
        tenantId,
      );
    });

    it('emits nothing itself — the sender receives their copy through fan-out', async () => {
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'سلام' });

      // No separate echo that could disagree with what every other member receives.
      expect(socket.frames).toHaveLength(0);
    });

    it('trims the body before handing it to the service', async () => {
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), { conversationId, body: '  سلام  ' });

      expect(messaging.sendMessage).toHaveBeenCalledWith(
        userId,
        conversationId,
        expect.objectContaining({ body: 'سلام' }),
        tenantId,
      );
    });

    it.each([
      ['an empty body', { conversationId, body: '   ' }],
      ['an over-long clientMessageId', { conversationId, body: 'x', clientMessageId: 'c'.repeat(65) }],
      ['a non-uuid attachment id', { conversationId, body: 'x', attachmentIds: ['nope'] }],
    ])('rejects a send with %s', async (_label, payload) => {
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), payload);

      expect(lastFrame(socket).data.message).toBe('Validation failed');
      expect(messaging.sendMessage).not.toHaveBeenCalled();
    });

    it('translates a domain rejection into an error frame', async () => {
      messaging.sendMessage.mockRejectedValue(new ForbiddenException('Conversation not found'));
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'سلام' });

      expect(lastFrame(socket)).toEqual({
        event: 'error',
        data: { message: 'Conversation not found' },
      });
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('reports a generic failure for a non-HTTP error, leaking no internals', async () => {
      messaging.sendMessage.mockRejectedValue(
        new Error('duplicate key value violates unique constraint'),
      );
      const socket = await connect();

      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'سلام' });

      expect(lastFrame(socket)).toEqual({ event: 'error', data: { message: 'Request failed' } });
      expect(socket.frames.join('')).not.toContain('unique constraint');
    });
  });

  describe('send throttle', () => {
    it(`allows ${WS_SEND_LIMIT} sends in one window and refuses the next`, async () => {
      const socket = await connect();

      for (let i = 0; i < WS_SEND_LIMIT; i++) {
        await gateway.onSendMessage(asClient(socket), { conversationId, body: `m${i}` });
      }
      expect(messaging.sendMessage).toHaveBeenCalledTimes(WS_SEND_LIMIT);
      expect(socket.frames).toHaveLength(0);

      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'one too many' });

      expect(messaging.sendMessage).toHaveBeenCalledTimes(WS_SEND_LIMIT);
      expect(lastFrame(socket)).toEqual({
        event: 'error',
        data: {
          message: `Rate limit exceeded: at most ${WS_SEND_LIMIT} messages per ${WS_SEND_WINDOW_MS / 1000} seconds`,
        },
      });
    });

    it('lets sends through again once the window has slid past', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-08-29T10:00:00Z'));
      const socket = await connect();

      for (let i = 0; i < WS_SEND_LIMIT; i++) {
        await gateway.onSendMessage(asClient(socket), { conversationId, body: `m${i}` });
      }
      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'blocked' });
      expect(messaging.sendMessage).toHaveBeenCalledTimes(WS_SEND_LIMIT);

      jest.setSystemTime(new Date(Date.now() + WS_SEND_WINDOW_MS + 1));
      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'allowed' });

      expect(messaging.sendMessage).toHaveBeenCalledTimes(WS_SEND_LIMIT + 1);
    });

    it('is not spent by a rejected frame', async () => {
      const socket = await connect();

      // Validation runs before the budget check, so a malformed frame cannot be used
      // to exhaust the connection's own quota.
      for (let i = 0; i < WS_SEND_LIMIT + 5; i++) {
        await gateway.onSendMessage(asClient(socket), { conversationId, body: '' });
      }
      socket.frames.length = 0;

      await gateway.onSendMessage(asClient(socket), { conversationId, body: 'سلام' });

      expect(messaging.sendMessage).toHaveBeenCalledTimes(1);
      expect(socket.frames).toHaveLength(0);
    });

    it('budgets per connection, not per user', async () => {
      const first = await connect();
      const second = await connect();

      for (let i = 0; i < WS_SEND_LIMIT; i++) {
        await gateway.onSendMessage(asClient(first), { conversationId, body: `m${i}` });
      }
      await gateway.onSendMessage(asClient(second), { conversationId, body: 'from the other tab' });

      expect(messaging.sendMessage).toHaveBeenCalledTimes(WS_SEND_LIMIT + 1);
      expect(second.frames).toHaveLength(0);
    });

    it('does not throttle reads or typing', async () => {
      const socket = await connect();

      for (let i = 0; i < WS_SEND_LIMIT + 5; i++) {
        await gateway.onMarkRead(asClient(socket), { conversationId });
        await gateway.onTypingStart(asClient(socket), { conversationId });
      }

      expect(messaging.markRead).toHaveBeenCalledTimes(WS_SEND_LIMIT + 5);
      expect(messaging.relayTyping).toHaveBeenCalledTimes(WS_SEND_LIMIT + 5);
      expect(socket.frames).toHaveLength(0);
    });
  });

  describe('message.read', () => {
    it('advances the cursor for the socket identity', async () => {
      const socket = await connect();

      await gateway.onMarkRead(asClient(socket), { conversationId });

      expect(messaging.markRead).toHaveBeenCalledWith(userId, conversationId, tenantId);
      // The acknowledgement is published by the service through the registry, so the
      // gateway writes nothing directly.
      expect(socket.frames).toHaveLength(0);
    });

    it('translates a refusal into an error frame', async () => {
      messaging.markRead.mockRejectedValue(new NotFoundException('Conversation not found'));
      const socket = await connect();

      await gateway.onMarkRead(asClient(socket), { conversationId });

      expect(lastFrame(socket).data.message).toBe('Conversation not found');
    });
  });

  describe('typing', () => {
    it('relays true for typing.start', async () => {
      const socket = await connect();

      await gateway.onTypingStart(asClient(socket), { conversationId });

      expect(messaging.relayTyping).toHaveBeenCalledWith(userId, conversationId, true, tenantId);
    });

    it('relays false for typing.stop', async () => {
      const socket = await connect();

      await gateway.onTypingStop(asClient(socket), { conversationId });

      expect(messaging.relayTyping).toHaveBeenCalledWith(userId, conversationId, false, tenantId);
    });

    it('ignores a payload flag that contradicts typing.start', async () => {
      const socket = await connect();

      await gateway.onTypingStart(asClient(socket), { conversationId, isTyping: false });

      // The state comes from the event name, so the two cannot disagree.
      expect(messaging.relayTyping).toHaveBeenCalledWith(userId, conversationId, true, tenantId);
    });

    it('ignores a payload flag that contradicts typing.stop', async () => {
      const socket = await connect();

      await gateway.onTypingStop(asClient(socket), { conversationId, isTyping: true });

      expect(messaging.relayTyping).toHaveBeenCalledWith(userId, conversationId, false, tenantId);
    });

    it('translates a refusal into an error frame', async () => {
      messaging.relayTyping.mockRejectedValue(new NotFoundException('Conversation not found'));
      const socket = await connect();

      await gateway.onTypingStart(asClient(socket), { conversationId });

      expect(lastFrame(socket).data.message).toBe('Conversation not found');
    });
  });
  describe('writing to a socket that is no longer open', () => {
    it('skips the write instead of throwing', async () => {
      const socket = await connect();
      messaging.listMessages.mockRejectedValue(new NotFoundException('Conversation not found'));
      socket.readyState = WebSocket.CLOSING;

      await expect(
        gateway.onSubscribe(asClient(socket), { conversationId }),
      ).resolves.toBeUndefined();

      expect(socket.send).not.toHaveBeenCalled();
    });

    it('survives a socket whose send throws', async () => {
      const socket = await connect();
      socket.send.mockImplementation(() => {
        throw new Error('not writable');
      });
      messaging.markRead.mockRejectedValue(new NotFoundException('Conversation not found'));

      await expect(
        gateway.onMarkRead(asClient(socket), { conversationId }),
      ).resolves.toBeUndefined();
    });
  });

  describe('tenant scope', () => {
    it('passes a null tenant through unchanged for a tenant-less account', async () => {
      prisma.user.findUnique.mockResolvedValue({ ...userRow, tenantId: null });
      const socket = await connect();

      await gateway.onMarkRead(asClient(socket), { conversationId });

      // The tenant is a snapshot of the authenticated account, never client input, so
      // a null must stay null rather than becoming an unscoped wildcard downstream.
      expect(messaging.markRead).toHaveBeenCalledWith(userId, conversationId, null);
    });

    it('never accepts a tenantId from the payload', async () => {
      const socket = await connect();

      await gateway.onMarkRead(asClient(socket), { conversationId, tenantId: 'other-tenant' });

      expect(lastFrame(socket).data.message).toBe('Validation failed');
      expect(messaging.markRead).not.toHaveBeenCalled();
    });
  });







  /**
   * Phase 7.24 / B-724-4 (F-724-06): a revocation has to reach the sockets that are ALREADY
   * open.
   *
   * The handshake was the only point at which a connected socket was authorized, so recording
   * a revocation in the deny-set left that socket receiving frames until its own token
   * expired. These cases pin the eviction: the revoked user's connections and nobody else's,
   * driven through the REAL seam (`apply` → registered target) rather than by calling the
   * eviction method directly, one teardown per socket, and no identity in the log.
   */
  describe('a revoked user is evicted from its live sockets', () => {
    const otherUser = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    it('registers itself as the eviction target at init', () => {
      gateway.onModuleInit();
      try {
        expect(revocation.registerEvictionTarget).toHaveBeenCalledWith(gateway);
      } finally {
        gateway.onModuleDestroy();
      }
    });

    it('closes every socket of the revoked user and leaves other users connected', async () => {
      const firstTab = await connect();
      const secondTab = await connect();
      // A different account, holding a token of its own that was never revoked.
      stubTicketGrant({ sub: otherUser });
      prisma.user.findUnique.mockResolvedValue({ ...userRow, id: otherUser });
      const bystander = await connect();

      expect(gateway.evictRevokedUser(userId)).toBe(2);

      // BOTH tabs. A revocation is not a per-socket event, and leaving the second tab
      // connected would leave the revoked session live in another window.
      expect(firstTab.closes).toEqual([
        { code: WS_CLOSE_UNAUTHORIZED, reason: 'Session revoked' },
      ]);
      expect(secondTab.closes).toEqual([
        { code: WS_CLOSE_UNAUTHORIZED, reason: 'Session revoked' },
      ]);
      expect(bystander.closes).toEqual([]);
      expect(bystander.frames).toEqual([]);
    });

    it('evicts through the real seam: an APPLIED event closes the sockets', async () => {
      const revocationRegistry = new InMemoryRevocationRegistry(300);
      gateway = new MessagingGateway(
        messaging as unknown as MessagingService,
        tickets as unknown as SocketTicketService,
        prisma as unknown as PrismaService,
        registry as ConnectionRegistryPort,
        revocationRegistry,
        // Phase 7.29: the same product posture as the suite's default gateway — a real deny-set, and
        // a durable authority that allows the identity.
        {
          check: jest.fn().mockResolvedValue({ status: 'active', detail: null }),
          posture: jest.fn().mockReturnValue({ mode: 'durable', detail: 'test double' }),
        } as unknown as PrincipalStatusAuthority,
      );
      gateway.onModuleInit();

      try {
        const tab = await connect();
        const event = { userId, ver: 2, tid: tenantId, revokedAt: new Date().toISOString() };

        expect(revocationRegistry.apply(event)).toBe('applied');
        expect(tab.closes).toEqual([
          { code: WS_CLOSE_UNAUTHORIZED, reason: 'Session revoked' },
        ]);

        // A re-delivered revocation is the SAME revocation: the deny-set refuses it as stale
        // and nothing is closed a second time.
        expect(revocationRegistry.apply(event)).toBe('stale');
        expect(tab.closes).toHaveLength(1);
      } finally {
        gateway.onModuleDestroy();
      }
    });

    it('tears the connection down exactly once, through the ordinary disconnect path', async () => {
      const tab = await connect();
      registry.isOnline.mockReturnValue(false);

      gateway.evictRevokedUser(userId);
      // What the socket's own close event triggers in a running process.
      await gateway.handleDisconnect(asClient(tab));

      expect(registry.unregister).toHaveBeenCalledTimes(1);
      expect(messaging.announcePresence).toHaveBeenCalledWith(userId, 'offline');

      // A duplicate callback for the same socket finds no state, so nothing is unregistered
      // or announced twice — no ghost "online" entry is left behind.
      await gateway.handleDisconnect(asClient(tab));
      expect(registry.unregister).toHaveBeenCalledTimes(1);
    });

    it('ignores a missing user id', async () => {
      const tab = await connect();

      expect(gateway.evictRevokedUser('')).toBe(0);
      expect(tab.closes).toEqual([]);
    });

    it('reports how many connections were closed, never who they belonged to', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await connect();

      expect(gateway.evictRevokedUser(userId)).toBe(1);

      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain('Closed live sockets after a token revocation');
      expect(logged).not.toContain(userId);
    });
  });

  /**
   * PHASE 7.29 — the durable principal-status boundary on the SOCKET transport.
   *
   * What is asserted here is the point of the phase, as behaviour rather than as design: a
   * signature-valid token belonging to an account that durable state no longer allows must not hold a
   * socket, must not open a new one, and must not have its frames acted upon — even while the
   * transport is still open, and with no broker anywhere in the picture.
   *
   * The authority is a double, so this suite is about the GATEWAY's use of the answer. The answer
   * itself (existence, version, tenant) is proven against the real Core row in
   * `principal-status.core.spec.ts`, and end to end across two real processes by the isolated runner.
   */
  describe('durable principal status', () => {
    /** Handshakes with a tenant-bearing ticket, so the ticket's tenant is the one compared. */
    const connectAsymmetric = async () => {
      asymmetricTicket();
      const socket = makeSocket();
      await gateway.handleConnection(asClient(socket), makeOffer(ticketId('a')));
      socket.frames.length = 0;
      return socket;
    };

    it('refuses a handshake when durable state says the credential version is revoked', async () => {
      principalStatus.check.mockResolvedValue({ status: 'revoked', detail: 'version behind' });

      const socket = await connectAsymmetric();

      expect(socket.closes).toEqual([
        { code: WS_CLOSE_UNAUTHORIZED, reason: 'Token is no longer valid' },
      ]);
      expect(registry.register).not.toHaveBeenCalled();
      expect(messaging.announcePresence).not.toHaveBeenCalled();
      // The tenant claim is compared against the row — for an asymmetric token, and only for one
      // (the legacy bridge resolves the tenant FROM the row, so it has no claim to distrust).
      expect(principalStatus.check).toHaveBeenCalledWith({
        userId,
        ver: 1,
        tenantIdClaim: tenantId,
      });
    });

    it('refuses a handshake for an account that no longer exists', async () => {
      principalStatus.check.mockResolvedValue({ status: 'unknown-principal', detail: 'no row' });

      const socket = await connectAsymmetric();

      // A deleted account and a revoked token are the SAME refusal to the client: distinguishing
      // them would tell a holder of a stolen token which of the two happened.
      expect(socket.closes).toEqual([
        { code: WS_CLOSE_UNAUTHORIZED, reason: 'Token is no longer valid' },
      ]);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('refuses a handshake when the token names a tenant the account does not hold', async () => {
      principalStatus.check.mockResolvedValue({ status: 'tenant-mismatch', detail: 'moved tenant' });

      const socket = await connectAsymmetric();

      expect(socket.closes).toEqual([
        { code: WS_CLOSE_UNAUTHORIZED, reason: 'Token is no longer valid' },
      ]);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('fails closed, distinguishably, when the authority cannot answer at all', async () => {
      principalStatus.check.mockResolvedValue({ status: 'unavailable', detail: 'database down' });

      const socket = await connectAsymmetric();

      // 4503, not 4401: "could not be verified" is not "your credentials are bad", and a client that
      // conflated them would refresh a perfectly valid token on every dependency blip.
      expect(socket.closes).toEqual([
        { code: WS_CLOSE_UNAVAILABLE, reason: 'Authentication could not be verified' },
      ]);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('fails closed when the authority THROWS instead of answering', async () => {
      principalStatus.check.mockRejectedValue(new Error('connection reset'));

      const socket = await connectAsymmetric();

      expect(socket.closes).toEqual([
        { code: WS_CLOSE_UNAVAILABLE, reason: 'Authentication could not be verified' },
      ]);
      expect(registry.register).not.toHaveBeenCalled();
    });

    it('accepts the handshake in a runtime that DECLARES the source absent', async () => {
      principalStatus.posture.mockReturnValue({ mode: 'declared-absent', detail: 'no Core here' });

      const socket = await connectAsymmetric();

      // The documented degraded posture: the deny-set and the TTL bound still apply. The runtime says
      // so through `posture()` and readiness reports it — what it never does is claim the durable
      // check passed.
      expect(socket.closes).toEqual([]);
      expect(registry.register).toHaveBeenCalledTimes(1);
      expect(principalStatus.check).not.toHaveBeenCalled();
    });

    it('refuses an OPERATION on an open socket the deny-set already knows is revoked', async () => {
      const socket = await connectAsymmetric();
      expect(socket.closes).toEqual([]);

      // A revocation this process has applied (locally, or from the feed) whose close has not reached
      // the client yet: the transport is open, the credential is not valid any more.
      revocation.isRevoked.mockReturnValue(true);
      messaging.listMessages.mockClear();

      await gateway.onSubscribe(asClient(socket), { conversationId });

      expect(socket.closes).toEqual([{ code: WS_CLOSE_UNAUTHORIZED, reason: 'Session revoked' }]);
      // The frame reached NO service: "close it and hope" is not the guarantee this phase promises.
      expect(messaging.listMessages).not.toHaveBeenCalled();
    });

    /** A gateway whose re-check interval is the given value, so the gate is observable. */
    const gatewayWithInterval = (ms: string) => {
      process.env.AUTH_PRINCIPAL_RECHECK_MS = ms;
      return new MessagingGateway(
        messaging as unknown as MessagingService,
        tickets as unknown as SocketTicketService,
        prisma as unknown as PrismaService,
        registry as ConnectionRegistryPort,
        revocation as unknown as TokenRevocationRegistry,
        principalStatus as unknown as PrincipalStatusAuthority,
      );
    };

    it('does not re-ask the authority inside the re-check interval', async () => {
      const slow = gatewayWithInterval('60000');

      try {
        const socket = makeSocket();
        await slow.handleConnection(asClient(socket), makeOffer(ticketId('a')));
        socket.frames.length = 0;
        const afterHandshake = principalStatus.check.mock.calls.length;

        await slow.onSubscribe(asClient(socket), { conversationId });
        await slow.onMarkRead(asClient(socket), { conversationId });

        // The interval gates the QUESTION, not the answer: two operations inside it cost no query,
        // while the deny-set (free, synchronous) was still consulted for both.
        expect(principalStatus.check.mock.calls.length).toBe(afterHandshake);
        expect(messaging.listMessages).toHaveBeenCalledTimes(1);
        expect(revocation.isRevoked).toHaveBeenCalled();
      } finally {
        slow.onModuleDestroy();
        delete process.env.AUTH_PRINCIPAL_RECHECK_MS;
      }
    });

    it('refuses the next operation once the interval elapsed and the answer turned negative', async () => {
      const quick = gatewayWithInterval('1000');

      try {
        const socket = makeSocket();
        await quick.handleConnection(asClient(socket), makeOffer(ticketId('a')));
        socket.frames.length = 0;

        // Revoked by ANOTHER process whose event this one never received (no broker configured): the
        // durable row is the only thing that can tell this socket the truth, and the interval is how
        // long it takes to ask. NOT a cache of the answer — a bound on how long the question waits.
        principalStatus.check.mockResolvedValue({ status: 'revoked', detail: 'revoked elsewhere' });
        await new Promise((resolve) => setTimeout(resolve, 1_100));

        messaging.listMessages.mockClear();
        await quick.onSubscribe(asClient(socket), { conversationId });

        expect(socket.closes).toEqual([
          { code: WS_CLOSE_UNAUTHORIZED, reason: 'Token is no longer valid' },
        ]);
        expect(messaging.listMessages).not.toHaveBeenCalled();
      } finally {
        quick.onModuleDestroy();
        delete process.env.AUTH_PRINCIPAL_RECHECK_MS;
      }
    });
  });
});
