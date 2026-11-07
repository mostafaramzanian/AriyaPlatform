import { API_BASE_URL } from './constants';
import { getAccessToken, isTokenExpired, refreshAccessToken } from './auth-api';
import { corePost } from './core-http';
import { listMessages, type Message, type Conversation, type PresenceEntry } from './messaging-api';

/**
 * Phase 49F: Internal Messaging WebSocket client.
 *
 * Raw `WebSocket` against `/ws/messaging`. Deliberately NOT Socket.IO: the server
 * runs `@nestjs/platform-ws`, so there is no client library to load and no extra
 * framing on top of RFC 6455.
 *
 * The socket is an OPTIMISATION, never the source of truth. Postgres is
 * authoritative and the server persists before it emits, so every gap is
 * recoverable: on reconnect this asks `listMessages({ after })` for everything
 * newer than the last message it holds. That is why a dropped frame, a failed
 * handshake or a long offline period degrades to a re-read instead of data loss.
 *
 * The credential is a ONE-USE TICKET, not the access JWT: the client exchanges its token
 * for one over authenticated HTTPS (`POST /api/v1/messaging/socket-tickets`) and offers
 * only the ticket, in the `Sec-WebSocket-Protocol` list. Nothing reusable reaches the URL,
 * and the ticket is never written to storage — it lives in memory for one handshake and
 * dies when it is spent or when its 30-second lifetime runs out.
 */

/** Server → client event names, frozen by the Phase 49F contract. */
export type ServerEvent =
  | 'connection.ready'
  | 'conversation.subscribed'
  | 'conversation.unsubscribed'
  | 'conversation.updated'
  | 'message.created'
  | 'message.read'
  | 'message.pinned'
  | 'message.unpinned'
  | 'typing.changed'
  | 'presence.changed'
  | 'error';

export interface MessagingSocketHandlers {
  onReady?: (data: { userId: string }) => void;
  onMessage?: (message: Message) => void;
  onConversationUpdated?: (conversation: Conversation) => void;
  onRead?: (data: { conversationId: string; userId: string; lastReadAt: string }) => void;
  /** Pin state changed — the payload is the FULL updated message row, so the
      stream/banner patch in place and never need a re-fetch to render. */
  onPinned?: (message: Message) => void;
  onUnpinned?: (message: Message) => void;
  onTyping?: (data: { conversationId: string; userId: string; isTyping: boolean }) => void;
  onPresence?: (data: PresenceEntry) => void;
  onError?: (data: { message: string }) => void;
  /**
   * Messages recovered from HTTP after a reconnect, oldest-first. Emitted instead
   * of silently dropping whatever arrived while the socket was down.
   */
  onRecovered?: (conversationId: string, messages: Message[]) => void;
  onStatusChange?: (status: SocketStatus) => void;
  /**
   * Ticket issuance failed, so NO socket was attempted.
   *
   * Separate from `onError` (a frame from inside an open connection) and from
   * `onStatusChange` (which cannot say why): a caller that wants to tell "the API refused to
   * mint a credential" apart from "the socket dropped" needs the distinction here, because
   * the two have different remedies.
   */
  onTicketIssueFailed?: (error: unknown) => void;
}

export type SocketStatus = 'idle' | 'connecting' | 'open' | 'closed';

/** Close code the gateway uses for an unauthenticated handshake. */
export const WS_CLOSE_UNAUTHORIZED = 4401;

/** Reconnect backoff: 1s doubling to 30s, so a dead server is not hammered. */
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

/**
 * Derives the socket URL from the configured API origin.
 *
 * NO CREDENTIAL GOES IN THIS URL, and that is the point of the ticket mechanism: a URL is
 * copied into access logs, proxy traces and error reports by default, so anything reusable
 * printed here has already leaked. The ticket travels in the subprotocol offer instead.
 *
 * The gateway path is NOT under the `/api/v1` global prefix (Nest does not apply
 * prefixes to WebSocket paths), so the origin is taken and the path appended.
 */
export function messagingSocketUrl(apiBase: string = API_BASE_URL): string {
  const origin = new URL(apiBase, typeof window === 'undefined' ? 'http://localhost' : window.location.href);
  const protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';

  return `${protocol}//${origin.host}/ws/messaging`;
}

/** The one application subprotocol this client speaks. Mirrors the API's constant exactly. */
export const MESSAGING_SUBPROTOCOL = 'aria.messaging.v1';

/** The prefix the ticket is offered under, inside the same subprotocol list. */
export const MESSAGING_TICKET_PROTOCOL_PREFIX = 'aria.ticket.';

/** A minted, unspent ticket. In memory only — never written to any storage. */
export interface SocketTicket {
  readonly ticket: string;
  readonly expiresIn: number;
}

/**
 * The subprotocol list for ONE handshake.
 *
 * The application protocol is FIRST, deliberately: a server with no selection hook echoes
 * back the first token offered, and echoing the ticket would put credential material in a
 * response header. Ordering this way means such a server still negotiates the harmless
 * value; this platform's gateway selects explicitly, so it cannot get it wrong at all.
 */
export function socketProtocols(ticket: string): string[] {
  return [MESSAGING_SUBPROTOCOL, `${MESSAGING_TICKET_PROTOCOL_PREFIX}${ticket}`];
}

/**
 * Mints a one-use ticket over the existing authenticated HTTP transport.
 *
 * Uses the same session mechanism as every other core call, so the ticket request inherits
 * the refresh-on-401 behaviour and the same error mapping. It THROWS when no usable session
 * exists, which is what lets the caller tell "I could not even ask" apart from "the socket
 * refused me".
 */
export async function requestSocketTicket(): Promise<SocketTicket> {
  const issued = await corePost<SocketTicket>('/messaging/socket-tickets');
  if (!issued || typeof issued.ticket !== 'string' || issued.ticket.length === 0) {
    throw new Error('The socket ticket endpoint returned no ticket');
  }
  return issued;
}

/**
 * A single reconnecting messaging connection.
 *
 * Owns exactly one socket at a time. Subscriptions are remembered so a reconnect
 * can re-subscribe and recover, which is what makes the transport transparent to
 * the UI.
 */
export class MessagingSocket {
  private socket: WebSocket | null = null;
  private status: SocketStatus = 'idle';
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Explicitly closed by the caller — suppresses reconnect. */
  private disposed = false;

  /**
   * conversationId → id of the newest message this client has seen.
   *
   * The anchor is what recovery is built on: after a reconnect the client asks the
   * server for everything after it, so nothing missed while offline is lost.
   */
  private readonly anchors = new Map<string, string | null>();

  constructor(private readonly handlers: MessagingSocketHandlers = {}) {}

  getStatus(): SocketStatus {
    return this.status;
  }

  private setStatus(status: SocketStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.handlers.onStatusChange?.(status);
  }

  /**
   * Opens the connection with a FRESH, single-use ticket.
   *
   * The session is still the gate — a ticket is issued only to an authenticated caller, so a
   * stale access token is refreshed BEFORE the issuance request rather than being spent on a
   * predictable 401. The ticket itself is not refreshable and must never be cached: it is
   * minted here, offered once, and dropped.
   */
  async connect(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (this.socket && (this.status === 'connecting' || this.status === 'open')) return;

    this.disposed = false;

    let token = getAccessToken();
    if (!token || isTokenExpired(token)) {
      token = (await refreshAccessToken()) ?? null;
    }
    if (!token) {
      // No usable session: the UI keeps working over HTTP, which is the whole
      // point of the socket being optional.
      this.setStatus('closed');
      return;
    }

    let ticket: SocketTicket;
    try {
      ticket = await requestSocketTicket();
    } catch (err) {
      // Issuance failed, so NOTHING was opened: there is no socket to recover, only a
      // credential to obtain. Reported separately and retried on the normal backoff.
      this.handlers.onTicketIssueFailed?.(err);
      this.setStatus('closed');
      if (!this.disposed) this.scheduleReconnect();
      return;
    }

    // The request was awaited, so the owner may have been disposed — or replaced — while it
    // was in flight. An unspent ticket costs nothing (it expires), but a socket created after
    // disposal would be a connection nobody owns.
    if (this.disposed) return;

    this.setStatus('connecting');
    const socket = new WebSocket(messagingSocketUrl(), socketProtocols(ticket.ticket));
    this.socket = socket;

    socket.onopen = () => {
      this.attempts = 0;
      this.setStatus('open');
      // Re-subscribe and catch up on everything missed while the socket was down.
      for (const conversationId of this.anchors.keys()) {
        this.send('conversation.subscribe', { conversationId });
        void this.recover(conversationId);
      }
    };

    socket.onmessage = (event) => this.handleFrame(event.data);

    socket.onclose = (event) => {
      this.socket = null;
      this.setStatus('closed');

      // 4401 means the ticket was refused (invalid, expired or already spent) — and since a
      // ticket is minted from the access token, a refused handshake often means the SESSION
      // moved on: revoked, expired, or replaced. Retrying the same credential would loop, so
      // this reconnects only after a successful refresh, which mints a different ticket.
      if (this.disposed) return;

      if (event.code === WS_CLOSE_UNAUTHORIZED) {
        void this.reconnectAfterRefresh();
        return;
      }

      this.scheduleReconnect();
    };

    // `onerror` is always followed by `onclose`, so reconnect is handled there
    // rather than in two places.
    socket.onerror = () => undefined;
  }

  /** Closes for good. No reconnect follows. */
  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close();
    this.socket = null;
    this.setStatus('closed');
  }

  /** True while frames can actually be written. */
  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  /**
   * Writes one frame. Returns false when there is no open socket, so a caller can
   * fall back to the HTTP route rather than assuming the send happened.
   */
  private send(event: string, data: unknown): boolean {
    if (!this.isOpen()) return false;

    try {
      this.socket!.send(JSON.stringify({ event, data }));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Starts following a conversation.
   *
   * `latestMessageId` seeds the recovery anchor. Passing the newest message already
   * rendered means a later reconnect fetches exactly the gap.
   */
  subscribe(conversationId: string, latestMessageId: string | null = null): void {
    this.anchors.set(conversationId, latestMessageId);
    this.send('conversation.subscribe', { conversationId });
  }

  unsubscribe(conversationId: string): void {
    this.anchors.delete(conversationId);
    this.send('conversation.unsubscribe', { conversationId });
  }

  /**
   * Sends over the socket when possible.
   *
   * Returns false when the frame could not be written; the caller then uses
   * `sendMessage` from messaging-api, which reaches the same server-side method. The
   * two paths share `clientMessageId`, so a fallback after an ambiguous socket write
   * cannot produce a duplicate.
   */
  sendMessage(input: {
    conversationId: string;
    body: string;
    clientMessageId?: string;
    attachmentIds?: string[];
  }): boolean {
    return this.send('message.send', input);
  }

  markRead(conversationId: string): boolean {
    return this.send('message.read', { conversationId });
  }

  setTyping(conversationId: string, isTyping: boolean): boolean {
    // The event name carries the state; the server ignores any payload flag.
    return this.send(isTyping ? 'typing.start' : 'typing.stop', { conversationId });
  }

  /** Routes one inbound frame. An unparsable frame is dropped, never thrown. */
  private handleFrame(raw: unknown): void {
    if (typeof raw !== 'string') return;

    let frame: { event?: string; data?: unknown };
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }

    switch (frame.event as ServerEvent) {
      case 'connection.ready':
        this.handlers.onReady?.(frame.data as { userId: string });
        break;

      case 'message.created': {
        const message = frame.data as Message;
        // Advance the recovery anchor as messages arrive, so a later reconnect asks
        // only for what came after the last one actually received.
        if (this.anchors.has(message.conversationId)) {
          this.anchors.set(message.conversationId, message.id);
        }
        this.handlers.onMessage?.(message);
        break;
      }

      case 'conversation.subscribed': {
        // Page one arrives with the subscription; its newest item seeds the anchor.
        const page = frame.data as { conversationId: string; items: Message[] };
        const newest = page.items?.[0]?.id ?? null;
        if (newest) this.anchors.set(page.conversationId, newest);
        break;
      }

      case 'conversation.updated':
        this.handlers.onConversationUpdated?.(frame.data as Conversation);
        break;

      case 'message.read':
        this.handlers.onRead?.(
          frame.data as { conversationId: string; userId: string; lastReadAt: string },
        );
        break;

      case 'message.pinned':
        this.handlers.onPinned?.(frame.data as Message);
        break;

      case 'message.unpinned':
        this.handlers.onUnpinned?.(frame.data as Message);
        break;

      case 'typing.changed':
        this.handlers.onTyping?.(
          frame.data as { conversationId: string; userId: string; isTyping: boolean },
        );
        break;

      case 'presence.changed':
        this.handlers.onPresence?.(frame.data as PresenceEntry);
        break;

      case 'error':
        this.handlers.onError?.(frame.data as { message: string });
        break;

      default:
        // Unknown events are ignored rather than treated as errors, so the server
        // can add one without breaking an older client.
        break;
    }
  }

  /**
   * Fills the gap after a reconnect by re-reading from Postgres.
   *
   * This is what makes the socket disposable: whatever was emitted while the client
   * was disconnected is still durable server-side, so it is fetched rather than
   * mourned. Without an anchor there is nothing to catch up to — the caller loads the
   * conversation normally.
   */
  private async recover(conversationId: string): Promise<void> {
    const anchor = this.anchors.get(conversationId) ?? null;

    // AN ANCHOR OF `null` IS NOT "NOTHING TO RECOVER".
    //
    // It means this client cannot prove what it holds — the usual cause is that it
    // subscribed while the thread was EMPTY, so page one carried no message to seed an
    // anchor from. Returning early there lost the FIRST message of such a conversation if it
    // was written while the socket was down: the re-subscribe re-delivers page one, but
    // nothing folds that page into the thread, so the row stayed invisible until a manual
    // reload. Read the newest page instead and let the caller merge it; `mergeMessages` is
    // insert-only and keyed by id, so re-reading rows the UI already has cannot duplicate or
    // reorder anything.
    try {
      const page = await listMessages(
        conversationId,
        anchor ? { after: anchor, limit: 100 } : { limit: 100 },
      );
      if (page.items.length === 0) return;

      // The API returns newest-first; recovery is replayed oldest-first so the UI can
      // append in order.
      const ordered = [...page.items].reverse();
      this.anchors.set(conversationId, ordered[ordered.length - 1].id);
      this.handlers.onRecovered?.(conversationId, ordered);
    } catch {
      // A failed recovery is not fatal: the anchor is unchanged, so the next
      // reconnect tries the same gap again.
    }
  }

  /**
   * Reconnects after refreshing the session. Used for 4401 only.
   *
   * A refused ticket is a statement about the SESSION the ticket was minted from, not about
   * the ticket: tickets are objects this client just created, so the only credential that can
   * genuinely have gone bad is the access token behind it. Refreshing here — and then minting
   * a NEW ticket on the reconnect — is what keeps a revoked-then-restored session from being
   * locked out permanently by a loop that retries the same token forever.
   */
  private async reconnectAfterRefresh(): Promise<void> {
    const refreshed = await refreshAccessToken().catch(() => null);
    if (!refreshed || this.disposed) return;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;

    // Exponential backoff with a ceiling: a server that is down is retried
    // indefinitely but never flooded.
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** this.attempts, RECONNECT_MAX_MS);
    this.attempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}
