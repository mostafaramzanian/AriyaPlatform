import { createHash } from 'crypto';
import { IncomingMessage } from 'http';

/**
 * The WebSocket handshake contract for internal messaging — PURE, no I/O, no DI.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * A browser cannot set an `Authorization` header on a WebSocket, so the transport
 * credential has to travel somewhere the browser CAN write. The two places it can write
 * are the URL and `Sec-WebSocket-Protocol`, and the URL is the wrong one: it is captured
 * verbatim by every access log, proxy trace and error report between here and the client,
 * and an access JWT in a URL is therefore a credential that leaks by default.
 *
 * So the credential travels as a SUBPROTOCOL token, and what travels is not the access
 * JWT at all: the browser first asks for a short-lived one-use TICKET over authenticated
 * HTTPS, and only that ticket is offered here. The URL never carries a credential, and
 * neither does any persistent browser storage — the ticket lives in memory for exactly
 * one handshake and is consumed atomically server-side.
 *
 * This module owns the parsing of that offer, the selection of the ONE application
 * subprotocol, the Redis key derivation and the Origin policy, so the `ws` negotiation
 * hook (which runs outside Nest's DI container) and the gateway's handshake cannot
 * disagree about any of it.
 */

/**
 * The only application subprotocol this gateway negotiates.
 *
 * `ws` echoes the subprotocol a client asked for unless a selection hook is installed,
 * and its default hook picks the FIRST token offered. That default is why the client
 * sends this token first and why `selectMessagingSubprotocol` exists at all: without an
 * explicit hook, a ticket offered as a subprotocol would be echoed straight back in the
 * `101` response header — credential material in a response header, in the response of
 * the very handshake it authenticates. Selecting here means the ticket is never the
 * negotiated protocol; this string always is.
 */
export const MESSAGING_SUBPROTOCOL = 'aria.messaging.v1';

/**
 * Prefix carried by the ticket subprotocol token: `aria.ticket.<43 base64url chars>`.
 *
 * The ticket is base64url WITHOUT padding, so the whole token is also a valid RFC 6455
 * subprotocol token (the alphabet — `A-Z a-z 0-9 - _` — and `.` contain no separators).
 * `ws` parses the header into a `Set<string>` BEFORE any hook runs and throws a
 * SyntaxError on a malformed token, which would fail the handshake with a 400 before
 * authentication is even reached; staying inside the grammar is what avoids that.
 */
export const MESSAGING_TICKET_PROTOCOL_PREFIX = 'aria.ticket.';

/** Redis namespace for a live ticket record. Versioned so a key-shape change is explicit. */
export const SOCKET_TICKET_KEY_PREFIX = 'aria:ws:ticket:v1:';

/**
 * How long a ticket may be spent, in seconds.
 *
 * Bounded on both sides: long enough to cover the round trip it is issued for (the
 * client issues and opens the socket immediately), short enough that a ticket captured
 * in flight is worthless by the time anyone could use it. It is ALSO the window in which
 * an unspent ticket is removed by Redis, so no reaper is needed.
 */
export const SOCKET_TICKET_TTL_SECONDS = 30;

/** 32 bytes of CSPRNG output — 256 bits, rendered as 43 base64url characters. */
export const SOCKET_TICKET_ENTROPY_BYTES = 32;

/**
 * How many tickets one principal may be issued per window.
 *
 * A ticket is a capability, so issuance is the operation worth bounding: the endpoint is
 * JWT-authenticated and each ticket is single-use, which is why this is a permissive
 * ceiling that stops a loop rather than a tight budget that would break a page opening
 * several connections at once (a global provider plus a messaging screen, with backoff
 * retries, all within one minute).
 */
export const SOCKET_TICKET_ISSUE_LIMIT = 60;
export const SOCKET_TICKET_ISSUE_WINDOW_SECONDS = 60;

/** base64url, unpadded, exactly `SOCKET_TICKET_ENTROPY_BYTES` bytes wide. */
const TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** What one client offer contained, after parsing. Absent values are `null`, never guesses. */
export interface SocketProtocolOffer {
  /** The application subprotocol, when the client asked for it. */
  readonly subprotocol: string | null;
  /** The one well-formed ticket offered, or `null` when none/many were. */
  readonly ticket: string | null;
}

/** True when `value` has the exact shape this module issues. Nothing else is a ticket. */
export function isWellFormedTicket(value: unknown): value is string {
  return typeof value === 'string' && TICKET_PATTERN.test(value);
}

/**
 * Parses the subprotocol offers a handshake carried.
 *
 * Accepts either a `ws` protocols `Set` (what the negotiation hook receives) or a raw
 * header value, because both callers must use ONE parser or the negotiation and the
 * authentication could drift apart.
 *
 * AMBIGUITY IS A REFUSAL. Two well-formed ticket tokens means this module cannot say
 * which handshake is being attempted, and "pick the first" is exactly the leniency that
 * lets a replayed token ride along beside a fresh one. One ticket, or none.
 */
export function parseSocketProtocolOffer(values: Iterable<string>): SocketProtocolOffer {
  let subprotocol: string | null = null;
  const tickets: string[] = [];

  for (const value of values) {
    for (const candidate of String(value).split(',')) {
      const token = candidate.trim();
      if (token.length === 0) continue;

      if (token === MESSAGING_SUBPROTOCOL) {
        subprotocol = token;
        continue;
      }

      if (token.startsWith(MESSAGING_TICKET_PROTOCOL_PREFIX)) {
        const ticket = token.slice(MESSAGING_TICKET_PROTOCOL_PREFIX.length);
        if (isWellFormedTicket(ticket)) tickets.push(ticket);
      }
    }
  }

  return { subprotocol, ticket: tickets.length === 1 ? tickets[0] : null };
}

/**
 * The `ws` `handleProtocols` hook.
 *
 * Runs inside the handshake, synchronously, outside DI — which is why it only SELECTS
 * here and never validates a credential: consuming a ticket needs Redis, and answering
 * `false` synchronously would not even abort the upgrade (`ws` omits the response header
 * and completes the 101 anyway). Validation belongs to the connection handler, which runs
 * before a single frame is processed and can therefore close the socket with an honest
 * code.
 */
export function selectMessagingSubprotocol(protocols: Set<string>): string | false {
  return parseSocketProtocolOffer(protocols).subprotocol ?? false;
}

/** Reads the ticket out of a raw handshake request. Same parser as the negotiation hook. */
export function ticketFromRequest(request: IncomingMessage): string | null {
  const header = request.headers['sec-websocket-protocol'];
  const value = Array.isArray(header) ? header.join(',') : (header ?? '');
  return parseSocketProtocolOffer([value]).ticket;
}

/**
 * The Redis key a ticket is stored under.
 *
 * The RAW ticket never reaches Redis — only its SHA-256. A database dump, a `KEYS` from an
 * operator's shell, a slow-query log or a stray debug print therefore yields a key that is
 * useless as a credential, while the handshake can still look the ticket up in one get.
 */
export function ticketKey(ticket: string): string {
  return `${SOCKET_TICKET_KEY_PREFIX}${createHash('sha256').update(ticket).digest('hex')}`;
}

/** The per-principal issuance counter key. */
export function ticketBudgetKey(subject: string): string {
  return `${SOCKET_TICKET_KEY_PREFIX}issue:${subject}`;
}

/**
 * Whether a handshake's `Origin` is one this deployment trusts.
 *
 * An ABSENT Origin is allowed and is not an exemption: browsers always send one on a
 * WebSocket handshake, so a missing header means the client is not a browser (the test
 * harness, an operator's CLI) and there is no cross-site context to abuse. A PRESENT
 * origin must match the configured allowlist — the same list the HTTP CORS policy uses —
 * and is compared after normalisation, never against `Host` or `X-Forwarded-Host`: those
 * are attacker-controlled request values, so trusting them would let anyone who can set a
 * header nominate their own origin as trusted.
 */
export function originAllowed(origin: string | undefined, allowlist: readonly string[]): boolean {
  if (!origin) return true;
  if (allowlist.includes('*')) return true;

  const normalised = normaliseOrigin(origin);
  if (!normalised) return false;

  return allowlist.some((entry) => normaliseOrigin(entry) === normalised);
}

/** `scheme://host[:port]`, lowercased, or `null` when the value is not a URL. */
function normaliseOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}`.toLowerCase();
  } catch {
    return null;
  }
}
