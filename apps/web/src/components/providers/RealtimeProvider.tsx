'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Bell, Megaphone, X } from 'lucide-react';

import { useAuth } from '@/components/providers/AuthProvider';
import {
  WS_CLOSE_UNAUTHORIZED,
  messagingSocketUrl,
  requestSocketTicket,
  socketProtocols,
} from '@/lib/messaging-socket';
import { getAccessToken, isTokenExpired, refreshAccessToken } from '@/lib/auth-api';
import {
  enqueueDesktopNotification,
  type DesktopNotificationItem,
} from '@/lib/desktop-notifications';

/**
 * Platform realtime layer — ONE WebSocket per session, shared by every surface.
 *
 * Transport: the same raw-`ws` gateway the messaging pages use (`/ws/messaging`),
 * authenticated by `TokenVerifier` server-side, fanned out per authenticated
 * user id. The socket is an OPTIMISATION, never the source of truth: every
 * event payload is a minimal hint ({id, title, ts}), and consumers re-read
 * through their own authorized endpoints — so a forged, stale or replayed frame
 * can never leak or corrupt data it wasn't entitled to.
 *
 * WHAT AN EVENT DOES: bumps the version of the CHANNELS it affects. Widgets and
 * pages subscribe to a channel and include the version in their fetch-effect
 * deps, so an event re-reads exactly the data it touched — never a blanket
 * refetch of the whole app.
 *
 * RECONNECT: exponential backoff (1s→30s); on reconnect all subscribed channels
 * bump once, which is the targeted resync — Postgres is authoritative, so the
 * gap closes by re-reading, not by replaying frames. A tab that was hidden for longer than
 * a minute resyncs the same way when it becomes visible again (`VISIBILITY_RESYNC_AFTER_MS`),
 * on the same bet: re-read, never replay.
 *
 * TOASTS: only for personally-relevant events (notification.created,
 * announcement.published). Quiet updates (counters, inbox deltas) refresh data
 * silently. A toast never contains more than the event title.
 */

/** Logical invalidation channels consumers subscribe to. */
export type RealtimeChannel =
  'notifications' | 'announcements' | 'inbox' | 'messaging' | 'shared' | 'surveys';

interface RealtimeContextValue {
  /** channel → monotonically increasing version; include in fetch deps. */
  versions: Record<RealtimeChannel, number>;
  /** live transport state for diagnostics/badges. */
  status: 'idle' | 'connecting' | 'open' | 'closed';
}

const RealtimeContext = React.createContext<RealtimeContextValue | null>(null);

const ALL_CHANNELS: RealtimeChannel[] = [
  'notifications',
  'announcements',
  'inbox',
  'messaging',
  'shared',
  'surveys',
];

/** server event → the channels it invalidates. Unknown events touch nothing. */
const EVENT_CHANNELS: Record<string, RealtimeChannel[]> = {
  'notification.created': ['notifications', 'inbox'],
  'notification.read': ['notifications'],
  'notification.read-all': ['notifications'],
  'announcement.published': ['announcements', 'inbox'],
  'announcement.read': ['announcements'],
  'message.created': ['messaging', 'inbox'],
  /*
   * Phase 7.24 / B-724-5 (F-724-05). A READ changes the same unread state a
   * `message.created` frame changes, so it invalidates the channel that renders that
   * state: the home-inbox `messaging.unreadCount` source (`core-inbox.sources.ts`) kept
   * showing a count a read had already lowered, until some unrelated event happened to
   * refresh it.
   *
   * `inbox` ONLY, deliberately not `messaging`: nothing subscribes to the `messaging`
   * channel in this tree (F-724-07), and the chat surfaces carry their own frames over
   * the dedicated `messaging-socket.ts` transport (which handles `message.read` itself),
   * so a `messaging` entry here would add a second piece of dead wiring, not a fix.
   */
  'message.read': ['inbox', 'messaging'],
  'conversation.updated': ['messaging'],
  'request.created': ['inbox'],
  'request.status_changed': ['inbox'],
  /* `approval.pending` / `reminder.created` removed: no backend producer emits
   * them — every workflow persists a deduped Notification row whose canonical
   * `notification.created` frame already covers the popup and the inbox
   * invalidation. Dead mappings only promised behavior nothing delivers. */
  'inventory.changed': ['shared'],
  'cms.changed': ['shared'],
  'survey.changed': ['surveys'],
  'survey.read': ['surveys'],
};

interface ToastItem {
  key: number;
  event: string;
  title: string;
  href: string | null;
}

/*
 * DESKTOP POPUPS. The same event stream also feeds the centralized Windows
 * notification engine (`lib/desktop-notifications`). Only PERSONALLY-RELEVANT
 * events qualify — the server already fans each one out to its actual
 * recipients, so appearing here is proof of audience, not a guess. Shared
 * invalidations (`inventory.changed`, `cms.changed`, counters) never pop up:
 * they are data hints with no actionable recipient.
 *
 * Titles are the payload's own short fields plus a kind label; never bodies of
 * letters or chat text — previews stay previews and the center holds the rest.
 */
/** Builds the desktop item for one event, or null when it must not pop up. */
function desktopItemFor(
  event: string,
  payload: Record<string, unknown>,
  replay: string | null,
  selfUserId: string | null
): DesktopNotificationItem | null {
  const ts =
    typeof payload.createdAt === 'string' && !Number.isNaN(Date.parse(payload.createdAt))
      ? Date.parse(payload.createdAt)
      : Date.now();
  const key = replay ?? `${event}:${ts}:${Math.random()}`;

  switch (event) {
    case 'notification.created':
      return {
        key,
        title: typeof payload.title === 'string' ? payload.title : 'اعلان جدید',
        href: '/home/notifications',
        ts,
      };
    case 'announcement.published':
      return {
        key,
        title: typeof payload.title === 'string' ? payload.title : 'اطلاعیه جدید',
        href: '/home/announcements',
        ts,
      };
    case 'message.created':
      // The frame reaches every member INCLUDING the sender — a user must never
      // be notified about their own message.
      if (selfUserId && payload.senderId === selfUserId) return null;
      return { key, title: 'پیام جدید در پیام‌رسان', href: '/home/messages', ts };
    /*
     * `request.created` / `request.status_changed` deliberately produce NO popup:
     * every server-side producer of those frames now also persists a deduped
     * Notification row, which fans out `notification.created` for the same
     * transition — popups travel on that single canonical event instead of
     * doubling. The socket frames keep their `inbox` invalidation above.
     */
    /* `approval.pending` / `reminder.created` popup cases removed with the
     * dead channel mappings — see EVENT_CHANNELS above. */
    default:
      return null;
  }
}

/**
 * The replay key of one frame: the EVENT, the ROW it addresses, and the TRANSITION it
 * announces — or `null` when the payload names no row, in which case nothing is deduped.
 *
 * WHY THE TRANSITION IS PART OF THE KEY, AND NOT JUST `event:id`. `payload.id` is a ROW
 * id for every work-item event this provider carries: one attendance row for a punch, one
 * `LeaveRequest` row for a decision, one check request row for a status change. ONE ROW
 * LEGITIMATELY CHANGES MORE THAN ONCE INSIDE THE 60s WINDOW — a day is `recorded` at 08:00
 * and `closed` at 08:00:20, a request is decided and then withdrawn — and keyed on
 * `event:id` alone the SECOND frame was read as a replay of the first and dropped. The
 * observable damage was a register that kept rendering the older state until some unrelated
 * event refreshed it, i.e. the dedupe hid real data.
 *
 * The discriminator is taken from the contract the publishers ALREADY send (`kind` and
 * `status` on every `request.created` / `request.status_changed` payload — see
 * `AttendanceService.fanout`, `LeaveService.fanout`, `MissionService.fanout`), so no
 * publisher changed and no payload grew a field for this. A `status` may be a number
 * (`check-request` statuses are), which is why the value is stringified rather than required
 * to be a string.
 *
 * WHAT IS STILL DEDUPED: a byte-identical repeat — the same row, the same transition, the
 * same event — inside the window. That case is indistinguishable from a network replay, and
 * it is the case the dedupe exists for.
 */
function replayKey(event: string, payload: Record<string, unknown>): string | null {
  if (typeof payload.id !== 'string') return null;
  const parts = [event, payload.id];
  for (const field of ['kind', 'status'] as const) {
    const value = payload[field];
    if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
  }
  return parts.join(':');
}

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30_000;

/**
 * RFC 6455's "abnormal closure": what a socket reports when it died without a close frame.
 * Used only by the error path below, which has no close code of its own to carry.
 */
const WS_CLOSE_ABNORMAL = 1006;

/**
 * Phase 7.24 (F-724-10): the resync owed after a reconnect is delivered in BOUNDED WAVES,
 * this far apart, instead of one simultaneous invalidation of every channel.
 *
 * WHY SPLIT IT AT ALL. `bump(ALL_CHANNELS)` in a single tick re-renders every mounted
 * consumer and dispatches all of their reads at once — the burst F-724-10 measured ("all 30
 * consumer files refetch at once after any network blip"). Splitting the SAME total work
 * across two ticks does not drop a single refresh: every channel still bumps exactly once,
 * so eventual freshness is untouched. It only stops the API being hit by one wall of
 * requests per blip.
 *
 * WHY 40ms. What makes the split real is crossing a MACROTASK boundary: React batches the
 * two `setVersions` calls of one tick into one commit, so a microtask boundary would be a
 * wave in name only. 40ms is then roughly one frame plus the dispatch of the first wave —
 * long enough that the first requests are on the wire before the second wave is issued,
 * short enough that the second wave is not perceptibly late.
 */
export const RESYNC_STAGGER_MS = 40;

/**
 * The two waves, and their order: what a person is looking at first (the bell and the
 * announcements chip both count unread state), the heavier registers and dashboards second.
 *
 * A LIST OF CHANNELS, DELIBERATELY NOT A SUBSCRIBER REGISTRY. The audit's other option was
 * to bump only channels that have live subscribers; F-724-07 already showed this tree has no
 * `messaging` subscriber at all, so tracking would buy at most one entry out of five while
 * adding the machinery the provider has so far avoided (a register/unregister protocol that
 * every consumer must be trusted to follow). Bounded staggering reaches the same goal —
 * no consumer is invalidated in the same tick as every other — without that.
 */
const RESYNC_WAVES: RealtimeChannel[][] = [
  ['notifications', 'announcements'],
  ['inbox', 'messaging', 'shared', 'surveys'],
];

/**
 * Phase 7.24 / B-724-3 (F-724-10): how long a tab must stay hidden before returning to it
 * is worth a resynchronization.
 *
 * Below this the socket has almost certainly stayed up — a hidden tab has its timers
 * throttled but does not lose an open WebSocket — and the frames that arrived while the
 * user was away already refreshed whatever they can see, so a resync would buy a wave of
 * reads for nothing. Above it the tab has been away long enough that both the socket AND
 * the data are suspect: proxies close idle flows and laptops sleep, and a reconnect may
 * well have happened while the tab was hidden, where its own resync is invisible.
 */
const VISIBILITY_RESYNC_AFTER_MS = 60_000;

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, user } = useAuth();
  const router = useRouter();
  const [status, setStatus] = React.useState<RealtimeContextValue['status']>('idle');
  const [versions, setVersions] = React.useState<Record<RealtimeChannel, number>>({
    notifications: 0,
    announcements: 0,
    inbox: 0,
    messaging: 0,
    shared: 0,
    surveys: 0,
  });
  const [toasts, setToasts] = React.useState<ToastItem[]>([]);
  const socketRef = React.useRef<WebSocket | null>(null);
  const attemptsRef = React.useRef(0);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * True while a connect attempt is inside its token-refresh `await`.
   *
   * The attempt's own "is a socket already open?" check cannot cover that window — the
   * socket does not exist yet — so this latch is what keeps two attempts that overlap
   * there from constructing two sockets (Phase 7.24 / F-724-02).
   */
  const connectingRef = React.useRef(false);
  /**
   * Pending resync waves (see `resyncChannels`). Tracked so teardown CLEARS them instead of
   * letting a timer bump versions in a provider that no longer exists.
   */
  const resyncTimersRef = React.useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  /**
   * When the document became hidden, or null while it is visible. A TIMESTAMP rather than
   * a flag, because what decides whether a resync is owed is the LENGTH of the absence.
   */
  const hiddenAtRef = React.useRef<number | null>(null);
  /**
   * When this provider last resynchronized every channel. The reconnect bump is a resync
   * too, so recording it here is what stops a return to the tab from buying the same wave
   * of reads a second time.
   */
  const resyncedAtRef = React.useRef(0);
  const disposedRef = React.useRef(false);
  const toastKeyRef = React.useRef(0);
  /**
   * Dedupe: one REPLAY KEY (event + row + transition, see `replayKey`) is delivered once
   * inside a 60s window. A replayed or double-fanned frame must not produce a second toast,
   * and two identical bumps are cheap no-ops anyway — while two DIFFERENT transitions on the
   * same row are two different facts and are both delivered.
   */
  const seenRef = React.useRef<Map<string, number>>(new Map());

  const bump = React.useCallback((channels: RealtimeChannel[]) => {
    if (channels.length === 0) return;
    setVersions((prev) => {
      const next = { ...prev };
      for (const channel of channels) next[channel] += 1;
      return next;
    });
  }, []);

  const pushToast = React.useCallback((item: Omit<ToastItem, 'key'>) => {
    const key = ++toastKeyRef.current;
    setToasts((prev) => [...prev.slice(-3), { ...item, key }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.key !== key)), 7000);
  }, []);

  const handleEvent = React.useCallback(
    (event: string, data: unknown) => {
      const payload = (data ?? {}) as Record<string, unknown>;
      const replay = replayKey(event, payload);

      // Dedupe by replay key for 60s — a replayed or double-fanned frame must not
      // produce a second toast, and identical bumps are cheap no-ops anyway. Note
      // what is NOT deduped: a SECOND transition on the same row (`recorded` then
      // `closed`), which is a different fact and re-reads the register.
      if (replay) {
        const now = Date.now();
        const seen = seenRef.current;
        const lastSeen = seen.get(replay);
        // The window is a REAL window: a key older than 60s is stale, so the frame is a
        // fresh delivery rather than a replay. Reading the stored timestamp (instead of
        // "present ⇒ replay, and expired keys are only swept when something else arrives")
        // is what keeps a legitimate LATER repeat — a second correction of the same row
        // minutes on — from being swallowed by a frame the client saw once, long ago.
        if (lastSeen !== undefined && now - lastSeen <= 60_000) return;
        seen.set(replay, now);
        for (const [key, ts] of seen) if (now - ts > 60_000) seen.delete(key);
      }

      bump(EVENT_CHANNELS[event] ?? []);

      if (event === 'notification.created' || event === 'announcement.published') {
        pushToast({
          event,
          title: typeof payload.title === 'string' ? payload.title : 'رویداد جدید',
          href: event === 'notification.created' ? '/home/notifications' : '/home/announcements',
        });
      }

      // The same deduped frame feeds the Windows popup queue — AFTER the replay
      // check, so a double-fanned frame can never become a second popup item.
      const item = desktopItemFor(event, payload, replay, user?.userId ?? user?.sub ?? null);
      if (item) enqueueDesktopNotification(item);
    },
    [bump, pushToast, user]
  );

  /**
   * Phase 7.24 (F-724-10): the resync owed after a reconnect, delivered in two bounded
   * waves instead of one tick that invalidates every channel (see `RESYNC_STAGGER_MS`).
   *
   * The first wave is synchronous on purpose: a reconnect is already at least a backoff
   * interval after the gap, the wave is what makes the page current, and the bell and the
   * announcements chip — the counters a person reads first — are in it.
   */
  const resyncChannels = React.useCallback(() => {
    // Stamped BEFORE the first wave, because the stamp answers the question the visibility
    // guard asks — "has the transport already paid for the absence this tab is returning
    // from?" — and the answer is yes from the moment the resync starts, not when its last
    // wave lands.
    resyncedAtRef.current = Date.now();
    bump(RESYNC_WAVES[0]);

    const timer = setTimeout(() => {
      resyncTimersRef.current.delete(timer);
      // A wave that is already owed when the provider goes away is dropped rather than
      // rendered into a dead tree.
      if (disposedRef.current) return;
      bump(RESYNC_WAVES[1]);
    }, RESYNC_STAGGER_MS);
    resyncTimersRef.current.add(timer);
  }, [bump]);

  /**
   * Clears waves that have not landed yet. Every teardown path calls it, so the provider
   * cannot leave a timer behind that would wake up and bump versions for nothing.
   */
  const clearResyncTimers = React.useCallback(() => {
    for (const timer of resyncTimersRef.current) clearTimeout(timer);
    resyncTimersRef.current.clear();
  }, []);

  const connect = React.useCallback(async () => {
    if (disposedRef.current || typeof window === 'undefined') return;
    if (socketRef.current && socketRef.current.readyState <= WebSocket.OPEN) return;

    /*
     * Phase 7.24 (F-724-02): ONE socket at a time, guarded on BOTH sides of the token await
     * below.
     *
     * The check above cannot cover the window this attempt itself opens: the refresh is
     * asynchronous and the socket does not exist yet, so two attempts that overlap there (a
     * backoff timer firing as the auth effect re-runs, say) would both pass the check and
     * both construct a socket — two live sockets for one page, every frame delivered twice,
     * every consumer re-reading twice. The latch makes that window unreachable.
     */
    if (connectingRef.current) return;
    connectingRef.current = true;

    try {
      let token = getAccessToken();
      if (!token || isTokenExpired(token)) {
        token = (await refreshAccessToken().catch(() => null)) ?? null;
      }
      if (!token) {
        // No usable session: there is nothing to open, and retrying with the same absent
        // credentials would spin. Every surface keeps working over authorized HTTP.
        setStatus('closed');
        return;
      }

      // Re-checked after the `await`: this attempt may have outlived its reason to exist (an
      // unmount, or a socket that opened while the refresh was in flight). An attempt that
      // would now create a SECOND socket stops here instead.
      if (disposedRef.current) return;
      if (socketRef.current && socketRef.current.readyState <= WebSocket.OPEN) return;

      /*
       * Phase 8.4: the handshake credential is a ONE-USE TICKET, not the access token.
       *
       * The access token is exchanged for the ticket over this same authenticated HTTP
       * transport, and only the ticket is offered to the socket. A URL is recorded by
       * default — access logs, proxy traces, error reports — so a reusable credential in one
       * is a credential that has already leaked; a ticket that is spent by the very next
       * handshake cannot be replayed from anything that recorded it.
       *
       * Minted per ATTEMPT, never reused: a second connect (a backoff timer, a wake from
       * sleep) is a new handshake and gets a new ticket, because the previous one is dead the
       * moment it was offered.
       */
      let ticket: string;
      try {
        ticket = (await requestSocketTicket()).ticket;
      } catch {
        // Nothing was opened, so there is no socket to recover — only a credential to
        // obtain. Treated exactly like an absent session: report closed and come back on the
        // normal backoff, which is what makes an API restart a pause rather than a dead page.
        setStatus('closed');
        if (!disposedRef.current) scheduleReconnect();
        return;
      }

      // Re-checked again: the ticket request is a second await, so the same window the token
      // await opened exists here too.
      if (disposedRef.current) return;
      if (socketRef.current && socketRef.current.readyState <= WebSocket.OPEN) return;

      let socket: WebSocket;
      try {
        socket = new WebSocket(messagingSocketUrl(), socketProtocols(ticket));
      } catch {
        // The constructor can throw synchronously (a malformed URL, a blocked origin). No
        // socket exists to close and no `close` event will ever arrive, so this IS the
        // recovery path — never an unhandled rejection that leaves the page 'connecting'
        // for the rest of the session.
        setStatus('closed');
        scheduleReconnect();
        return;
      }

      socketRef.current = socket;
      setStatus('connecting');

      /** True while THIS socket is still the one the provider is using. */
      const isCurrent = () => socketRef.current === socket;
      /** One recovery per socket, however many of `error` and `close` fire. */
      let settled = false;

      /**
       * The SINGLE recovery path. Every failure signal below funnels into it, which is what
       * makes "error followed by close" two views of one failure rather than two reconnects.
       *
       * The identity check is what makes a STALE signal harmless. An obsolete socket — one a
       * newer connect already replaced — must not touch shared state: clearing `socketRef`
       * would orphan the live socket (and the next connect would then build a second one),
       * and reporting 'closed' would make the header indicator lie while a working
       * connection is up.
       */
      const recover = (code: number) => {
        if (settled) return;
        settled = true;
        if (!isCurrent()) return;

        socketRef.current = null;
        setStatus('closed');
        if (disposedRef.current) return;

        if (code === WS_CLOSE_UNAUTHORIZED) {
          // Refused token: refresh once, then reconnect — retrying the same token would loop
          // the handshake forever.
          void refreshAccessToken()
            .catch(() => null)
            .then(() => {
              if (!disposedRef.current) scheduleReconnect();
            });
          return;
        }

        scheduleReconnect();
      };

      /**
       * Schedules the ONE pending reconnect, with exponential backoff.
       *
       * It refuses to schedule while a live socket exists or while a timer is already
       * pending: a timer that fires into an open connection would leave two sockets racing
       * for the same frames, which is the failure this whole path exists to prevent.
       */
      function scheduleReconnect(): void {
        if (disposedRef.current || timerRef.current) return;
        if (socketRef.current && socketRef.current.readyState <= WebSocket.OPEN) return;

        const delay = Math.min(RECONNECT_BASE_MS * 2 ** attemptsRef.current, RECONNECT_MAX_MS);
        attemptsRef.current += 1;
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          void connect();
        }, delay);
      }

      socket.onopen = () => {
        // A socket that a newer attempt already replaced must not reset the backoff counter
        // or claim the 'open' status on behalf of the provider.
        if (!isCurrent()) return;
        attemptsRef.current = 0;
        setStatus('open');
        // Targeted resync after a gap: every channel re-reads once through its own
        // authorized endpoint — Postgres is the truth, never replayed frames — in bounded
        // waves rather than all at once (F-724-10; see `RESYNC_STAGGER_MS`).
        resyncChannels();
      };

      socket.onmessage = (frame) => {
        // Frames from a socket the provider has already replaced belong to nobody: the
        // consumers of this page must be driven by the current connection only.
        if (!isCurrent()) return;
        try {
          const parsed = JSON.parse(String(frame.data)) as { event?: string; data?: unknown };
          if (parsed.event) handleEvent(parsed.event, parsed.data);
        } catch {
          // An unparsable frame is dropped, never thrown.
        }
      };

      // Recovery for an ordinary close. The identity and one-shot guards live in `recover`,
      // so a stale close (from a socket a newer attempt replaced) is inert.
      socket.onclose = (event) => recover(event.code);

      /*
       * Phase 7.24 (F-724-02): `onerror` is no longer a no-op.
       *
       * The common case is a HAND-OFF: a browser fires `error` and then `close`, so closing
       * here is enough — the single close handler above runs the recovery, and the error
       * itself schedules nothing. That is what makes an error-followed-by-close ONE
       * reconnect rather than two.
       *
       * The exception is a socket that is ALREADY fully closed when the error surfaces (a
       * transport that reports the failure and destroys the socket in the same step). No
       * `close` event can still arrive for it, so the error is the last word and the
       * recovery runs from here instead of never. Either way it runs once, through `recover`.
       */
      socket.onerror = () => {
        if (settled || !isCurrent()) return;
        if (socket.readyState === WebSocket.CLOSED) {
          recover(WS_CLOSE_ABNORMAL);
          return;
        }
        try {
          socket.close();
        } catch {
          // A transport that refuses to close has no close event left to fire.
          recover(WS_CLOSE_ABNORMAL);
        }
      };
    } finally {
      // Released on EVERY exit from the attempt, including the three early returns above: a
      // latch left set would silently disable reconnection for the rest of the session.
      connectingRef.current = false;
    }
  }, [handleEvent, resyncChannels]);

  /**
   * Phase 7.24 / B-724-3 (F-724-10): resynchronize after a long absence from the tab.
   *
   * Guarded on three things, because the unguarded version is worse than no resync at all:
   *
   *  - the socket must be OPEN. While it is down, `onopen` already owes this page a full
   *    resync, so bumping now would be the first half of a double read and the reconnect
   *    would pay for the second half moments later.
   *  - the absence must have been long enough to have plausibly cost us something.
   *  - the transport must not have resynced since the tab was hidden. A reconnect that
   *    happened WHILE the tab was hidden already bumped every channel; repeating it on
   *    return is a wave of reads for a page that is already current.
   */
  const resyncAfterHidden = React.useCallback(
    (hiddenAt: number) => {
      if (socketRef.current?.readyState !== WebSocket.OPEN) return;
      if (resyncedAtRef.current > hiddenAt) return;
      resyncedAtRef.current = Date.now();
      bump(ALL_CHANNELS);
    },
    [bump]
  );

  /**
   * Records when the tab becomes hidden, and resynchronizes when it comes back.
   *
   * `visibilitychange` on the document, not `focus` on the window: it is the one event
   * fired for switching tabs, minimising the window and locking the screen alike, and the
   * last two are exactly the cases where the socket goes unobserved the longest.
   */
  React.useEffect(() => {
    if (typeof document === 'undefined') return;

    // A provider that mounts into an ALREADY hidden tab still records the moment, so its
    // first return to visible is measured rather than read as "was never hidden".
    if (document.visibilityState === 'hidden') hiddenAtRef.current = Date.now();

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }

      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (hiddenAt === null) return;
      // A short absence is not worth a wave of reads; see `VISIBILITY_RESYNC_AFTER_MS`.
      if (Date.now() - hiddenAt < VISIBILITY_RESYNC_AFTER_MS) return;
      resyncAfterHidden(hiddenAt);
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [resyncAfterHidden]);

  /*
   * DESKTOP NOTIFICATIONS — service worker + click navigation.
   *
   * `navigator.serviceWorker.register` is idempotent: re-registering the same
   * script is a no-op, so this runs once per session without a "am I already
   * registered" flag. The worker owns `notificationclick` (focus the open tab +
   * postMessage, or open a new window) — which is what keeps popup clicks
   * working while the tab sits in the background.
   *
   * CLICK ROUTING, two inbound paths for the same href:
   *  - SW path: `postMessage({type:'aria:notification-click', href})`.
   *  - In-page `new Notification` fallback: the `aria:desktop-notification-open`
   *    CustomEvent.
   * Both resolve to `router.push` — an internal navigation, so the destination
   * re-authorizes through the normal route guards. External hrefs are dropped.
   */
  React.useEffect(() => {
    if (!isAuthenticated || typeof navigator === 'undefined') return;
    if (!('serviceWorker' in navigator)) return;

    navigator.serviceWorker.register('/aria-sw.js').catch(() => {
      // A blocked or unsupported registration degrades to `new Notification`,
      // which still pops up while the tab lives — never a hard failure.
    });

    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; href?: string } | undefined;
      if (data?.type === 'aria:notification-click' && data.href?.startsWith('/')) {
        router.push(data.href);
      }
    };
    const onOpen = (event: Event) => {
      const href = (event as CustomEvent<{ href?: string }>).detail?.href;
      if (href?.startsWith('/')) router.push(href);
    };

    navigator.serviceWorker.addEventListener('message', onSwMessage);
    window.addEventListener('aria:desktop-notification-open', onOpen);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
      window.removeEventListener('aria:desktop-notification-open', onOpen);
    };
  }, [isAuthenticated, router]);

  React.useEffect(() => {
    if (!isAuthenticated) {
      disposedRef.current = true;
      timerRef.current && clearTimeout(timerRef.current);
      timerRef.current = null;
      clearResyncTimers();
      socketRef.current?.close();
      socketRef.current = null;
      // NO `setStatus('idle')` HERE. The exposed status is DERIVED below from
      // `isAuthenticated`, so the idle state needs no write at all — a synchronous setState in
      // an effect body is what `react-hooks/set-state-in-effect` forbids, and deriving removes
      // the extra render the write used to cost on every logout.
      return;
    }
    disposedRef.current = false;
    void connect();
    return () => {
      disposedRef.current = true;
      // The timer ref is NULLED as well as cleared. Clearing the timer while leaving the ref
      // set leaves `scheduleReconnect` believing a reconnect is still pending — the next
      // socket to close would then never be retried, a latch that only looks like cleanup.
      timerRef.current && clearTimeout(timerRef.current);
      timerRef.current = null;
      clearResyncTimers();
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [isAuthenticated, connect, clearResyncTimers]);

  // The exposed status is DERIVED, so "idle while signed out" is a fact about the session
  // rather than a second piece of state that a logout had to remember to write.
  const effectiveStatus: RealtimeContextValue['status'] = isAuthenticated ? status : 'idle';
  const value = React.useMemo(
    () => ({ versions, status: effectiveStatus }),
    [versions, effectiveStatus]
  );

  return (
    <RealtimeContext.Provider value={value}>
      {children}
      {/* Non-blocking toasts — top of the stack, self-dismissing, navigable. */}
      <div
        aria-live="polite"
        className="pointer-events-none fixed bottom-4 left-4 z-[70] flex w-72 flex-col gap-2 sm:w-80"
      >
        {toasts.map((toast) => {
          const Icon = toast.event === 'announcement.published' ? Megaphone : Bell;
          return (
            <div
              key={toast.key}
              role="status"
              className="pointer-events-auto flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-card-foreground shadow-elevated"
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-primary/20 bg-primary/10 text-primary">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-foreground">
                  {toast.event === 'announcement.published' ? 'اطلاعیه جدید' : 'اعلان جدید'}
                </p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{toast.title}</p>
                {toast.href && (
                  <Link
                    href={toast.href}
                    onClick={() => router.refresh?.()}
                    className="mt-1 inline-block text-[11px] font-medium text-primary hover:underline"
                  >
                    مشاهده
                  </Link>
                )}
              </div>
              <button
                type="button"
                aria-label="بستن"
                onClick={() => setToasts((prev) => prev.filter((t) => t.key !== toast.key))}
                className="shrink-0 text-muted-foreground transition hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </RealtimeContext.Provider>
  );
}

/**
 * The invalidation version for one channel — 0 without a provider (tests,
 * non-admin trees), so every consumer can safely add it to its fetch deps.
 */
export function useRealtimeVersion(channel: RealtimeChannel): number {
  const ctx = React.useContext(RealtimeContext);
  return ctx?.versions[channel] ?? 0;
}

export function useRealtimeStatus(): RealtimeContextValue['status'] {
  return React.useContext(RealtimeContext)?.status ?? 'idle';
}
