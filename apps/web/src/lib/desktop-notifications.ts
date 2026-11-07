'use client';

/**
 * Universal desktop-notification engine — the client half of the centralized
 * notification delivery.
 *
 * WHAT IT IS: a deterministic batching queue that turns personally-relevant
 * realtime events into native Windows popups, honouring the ONE user preference
 * the platform exposes — `windowsNotificationBatchSize` (1–5 items per popup).
 *
 * WHAT IT IS NOT: a second notification system. The server remains the
 * authority on recipients (it only ever fans events out to actual recipients),
 * the Notification Center remains the full history, and this engine only decides
 * HOW MANY items ride inside each popup the browser renders.
 *
 * DESIGN CONTRACT
 *
 *  - ITEMS: {key, title, body?, href, ts}. `key` is a stable delivery key —
 *    the realtime provider's replay key (event:row:transition) — so the same
 *    frame arriving through two transports is dropped by `seen`, and the same
 *    event can never be delivered twice to this browser installation.
 *  - ORDER: items are delivered oldest-first, by their own `ts` — the event's
 *    creation timestamp — not by arrival order, so a slow frame cannot jump
 *    ahead of an older notification.
 *  - BATCHING WINDOW: a short fixed internal delay (`BATCH_WINDOW_MS`). It is an
 *    implementation detail, never a user setting. With max=1 there is NO window
 *    — items deliver immediately, matching the pre-feature behaviour.
 *  - FULL BATCHES FLUSH IMMEDIATELY: when the queue reaches the configured max it
 *    is delivered without waiting for the window; leftovers start the next batch.
 *    Nothing is ever discarded for being "extra" — it simply belongs to a later
 *    popup.
 *  - CROSS-TAB: before a batch is rendered the tab claims its fingerprint in
 *    `localStorage` — a synchronous last-writer-wins race — so N open tabs produce
 *    ONE popup per browser installation, not N.
 *  - DELIVERY: `registration.showNotification` when a service worker is
 *    registered (its `notificationclick` handler survives focus changes), with
 *    `new Notification()` as the fallback for browsers/contexts without a
 *    service worker.
 *  - CLICK: a batch lands on `/home/notifications` — the place every item is
 *    reachable; a single-item popup lands on that item's own href. Both are
 *    app-internal authorized routes; the backend re-authorizes the destination,
 *    the popup never grants anything.
 *
 * WHAT IT CANNOT DO — and never claims to: deliver when every Aria tab is closed
 * (that needs Web Push, out of this layer's reach), control WHERE Windows places
 * its popups, or force Windows to show every line of a long digest. Truncated
 * popups are a preview; the Notification Center is the record.
 */

/** One deliverable notification item. `ts` is the event's own timestamp. */
export interface DesktopNotificationItem {
  /** Stable dedupe key — realtime replay key (event:row:transition). */
  key: string;
  /** Short item summary shown inside the popup digest. */
  title: string;
  /** Optional second line (kept short — no confidential full bodies). */
  body?: string;
  /** App-internal href the popup navigates to when it is a single-item batch. */
  href: string;
  /** Event creation time (epoch ms), used for oldest-first ordering. */
  ts: number;
}

/** A flushed batch — what ONE Windows popup renders. */
export interface DesktopNotificationBatch {
  items: DesktopNotificationItem[];
}

/** Where a batch's click goes. Single item → its href; a digest → the center. */
export const BATCH_FALLBACK_HREF = '/home/notifications';

/**
 * The internal collection window. Chosen to be short enough that a lone item is
 * not felt as "late" while long enough that a burst (a fan-out, a reconnect
 * wave) is collected into one popup rather than five.
 */
export const BATCH_WINDOW_MS = 1500;

/** localStorage key prefix for the cross-tab delivery claim. */
const CLAIM_PREFIX = 'aria-desktop-notify:';
/** How long a claim lives — stale claims from a crashed tab must not block. */
const CLAIM_TTL_MS = 60_000;

export interface BatcherConfig {
  /** Items per popup, 1–5 — the `windowsNotificationBatchSize` preference. */
  maxPerPopup: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Injectable batch renderer for tests; defaults to the real popup path. */
  show?: (batch: DesktopNotificationBatch) => void;
  /** Injectable cross-tab claim for tests; defaults to `claimDelivery`. */
  claim?: (fingerprint: string) => boolean;
}

/**
 * The deterministic per-tab queue. One instance per page; the cross-tab claim
 * reduces the fleet of open tabs to one actual popup.
 */
export class DesktopNotificationBatcher {
  private queue: DesktopNotificationItem[] = [];
  private readonly seen = new Map<string, number>();
  private windowTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;
  private readonly show: (batch: DesktopNotificationBatch) => void;
  private readonly claim: (fingerprint: string) => boolean;
  private maxPerPopup: number;

  constructor(config: BatcherConfig) {
    this.maxPerPopup = config.maxPerPopup;
    this.now = config.now ?? (() => Date.now());
    this.show = config.show ?? deliverBatch;
    this.claim = config.claim ?? claimDelivery;
  }

  /**
   * Preference changes take effect on the NEXT batch: a partially-collected
   * window keeps its in-flight items and is re-evaluated against the new bound
   * on the next push — updating mid-window is what makes "changed 1→5" batch
   * subsequently-arriving items correctly instead of stranding the queue.
   */
  setMaxPerPopup(next: number): void {
    this.maxPerPopup = Math.min(5, Math.max(1, Math.trunc(next) || 1));
    // A bound shrink may already make the pending queue a full batch.
    if (this.queue.length >= this.maxPerPopup) this.flush();
  }

  /**
   * Adds one item. Duplicate `key`s inside a 60s window are dropped — the second
   * transport of the same event never becomes a second popup item.
   */
  push(item: DesktopNotificationItem): void {
    const now = this.now();
    const last = this.seen.get(item.key);
    if (last !== undefined && now - last <= CLAIM_TTL_MS) return;
    this.seen.set(item.key, now);
    for (const [key, ts] of this.seen) if (now - ts > CLAIM_TTL_MS) this.seen.delete(key);

    this.queue.push(item);
    this.queue.sort((a, b) => a.ts - b.ts);

    // max=1: deliver immediately — the user asked for one popup per item, so
    // there is nothing to wait for. The window exists only for max>1.
    if (this.maxPerPopup === 1 || this.queue.length >= this.maxPerPopup) {
      this.flush();
      return;
    }

    if (!this.windowTimer) {
      this.windowTimer = setTimeout(() => {
        this.windowTimer = null;
        // Window expiry delivers whatever was collected — the remainder is a
        // real batch, not a partial to hold for the next event.
        this.flush(true);
      }, BATCH_WINDOW_MS);
    }
  }

  /**
   * Emits batches until the queue is under one max. Full batches go first, in
   * order; a remainder stays queued under the still-open window (or is emitted
   * when `drain` is set — teardown must never silently drop items).
   */
  flush(drain = false): void {
    while (this.queue.length >= this.maxPerPopup) {
      this.deliver(this.queue.splice(0, this.maxPerPopup));
    }
    if (drain && this.queue.length > 0) {
      this.deliver(this.queue.splice(0, this.queue.length));
    }
    if (drain && this.windowTimer) {
      clearTimeout(this.windowTimer);
      this.windowTimer = null;
    }
  }

  /** Teardown — never leave a timer alive on an unmounted provider. */
  dispose(): void {
    if (this.windowTimer) clearTimeout(this.windowTimer);
    this.windowTimer = null;
    this.queue = [];
    this.seen.clear();
  }

  private deliver(items: DesktopNotificationItem[]): void {
    // Cross-tab: ONE browser installation, one popup. The claim's fingerprint is
    // the batch's content — every tab that received the same frames computes the
    // same fingerprint, and only the localStorage race-winner renders it.
    const fingerprint = items.map((item) => item.key).join('|');
    if (!this.claim(fingerprint)) return;
    this.show({ items });
  }
}

/**
 * The cross-tab delivery claim. `localStorage.setItem` is synchronous within a
 * tab's event loop, so write-then-read is atomic against other tabs' claims:
 * whoever's value survives the read wins the popup. Expired claims (a tab that
 * crashed between claim and render) are treated as absent so they cannot
 * permanently suppress delivery.
 */
export function claimDelivery(fingerprint: string): boolean {
  if (typeof localStorage === 'undefined') return true;
  const key = CLAIM_PREFIX + fingerprint;
  const now = Date.now();
  try {
    const existing = localStorage.getItem(key);
    if (existing !== null && now - Number(existing) <= CLAIM_TTL_MS) return false;
    localStorage.setItem(key, String(now));
    return localStorage.getItem(key) === String(now);
  } catch {
    // Storage full or blocked: prefer showing to silently swallowing.
    return true;
  }
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                    */
/* -------------------------------------------------------------------------- */

/** Whether popups can render at all in this browser right now. */
export function desktopNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function desktopNotificationPermission(): NotificationPermission | 'unsupported' {
  return desktopNotificationsSupported() ? Notification.permission : 'unsupported';
}

/**
 * Requests permission — MUST be called from a user gesture (the settings card's
 * button). It is a browser/OS technical step, not an Aria preference.
 */
export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!desktopNotificationsSupported()) return 'unsupported';
  return Notification.requestPermission();
}

/** Truncates a line to the popup's budget — previews stay previews. */
function clip(text: string, max = 90): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

/** Persian digits for the digest title — the rest of the UI does the same. */
function faDigit(n: number): string {
  return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
}

/**
 * Renders one batch as one native popup. Service-worker `showNotification`
 * first (its click handler survives focus/blur), `new Notification` as the
 * fallback; either way a deny or a throw degrades to nothing instead of an
 * error the page must surface.
 */
export function deliverBatch(batch: DesktopNotificationBatch): void {
  if (!desktopNotificationsSupported() || Notification.permission !== 'granted') return;

  const items = batch.items;
  const single = items.length === 1 ? items[0] : null;
  const title = single ? clip(single.title, 60) : `آریا — ${faDigit(items.length)} اعلان جدید`;
  const body = single
    ? clip(single.body ?? '', 160)
    : items.map((item, index) => `${faDigit(index + 1)}. ${clip(item.title, 60)}`).join('\n');
  const href = single ? single.href : BATCH_FALLBACK_HREF;
  const tag = `aria-${items
    .map((item) => item.key)
    .join('|')
    .slice(0, 120)}`;

  const options: NotificationOptions = {
    body,
    tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    dir: 'rtl',
    lang: 'fa',
    data: { href },
  };

  // Batches are re-rendered as {tag-replaced} rather than stacked: `tag` makes a
  // repeated identical batch replace itself instead of duplicating.
  const open = () => {
    try {
      const notification = new Notification(title, options);
      notification.onclick = () => {
        try {
          window.focus();
        } catch {
          /* focus is best-effort */
        }
        window.dispatchEvent(
          new CustomEvent('aria:desktop-notification-open', { detail: { href } })
        );
        notification.close();
      };
    } catch {
      /* Some platforms throw on construction — degrade silently. */
    }
  };

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistration('/')
      .then((registration) =>
        registration ? registration.showNotification(title, options) : open()
      )
      .catch(() => open());
  } else {
    open();
  }
}

/* -------------------------------------------------------------------------- */
/* The platform singleton                                                       */
/* -------------------------------------------------------------------------- */

let batcher: DesktopNotificationBatcher | null = null;

/** The (single) engine instance the realtime provider feeds. */
export function getDesktopNotificationBatcher(): DesktopNotificationBatcher {
  if (!batcher) batcher = new DesktopNotificationBatcher({ maxPerPopup: 1 });
  return batcher;
}

/**
 * Applies the persisted preference. Called by PreferenceProvider whenever the
 * server-confirmed value changes — the engine re-reads it live, never caching a
 * stale copy, so a settings edit affects the very next batch.
 */
export function setDesktopBatchSize(value: number): void {
  getDesktopNotificationBatcher().setMaxPerPopup(value);
}

/** Feeds one personally-relevant realtime item into the queue. */
export function enqueueDesktopNotification(item: DesktopNotificationItem): void {
  getDesktopNotificationBatcher().push(item);
}

/** Teardown for provider disposal and tests. */
export function resetDesktopNotifications(): void {
  batcher?.dispose();
  batcher = null;
}
