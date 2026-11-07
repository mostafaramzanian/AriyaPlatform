import {
  BATCH_WINDOW_MS,
  DesktopNotificationBatcher,
  claimDelivery,
  type DesktopNotificationBatch,
  type DesktopNotificationItem,
} from '@/lib/desktop-notifications';

/**
 * Coverage for the desktop-notification batching engine — the deterministic
 * queue that honours the ONE user preference (`windowsNotificationBatchSize`,
 * 1–5 items per popup).
 *
 * Fake timers drive the internal collection window; the cross-tab claim and the
 * renderer are injected so the tests are fully deterministic.
 */

let shown: DesktopNotificationBatch[];
let now: number;
let claimed: jest.MockedFunction<(fingerprint: string) => boolean>;

function makeBatcher(maxPerPopup: number) {
  return new DesktopNotificationBatcher({
    maxPerPopup,
    now: () => now,
    show: (batch) => shown.push(batch),
    claim: claimed,
  });
}

function item(key: string, ts = 1000): DesktopNotificationItem {
  return { key, title: `item-${key}`, href: '/home/notifications', ts };
}

function sizes(): number[] {
  return shown.map((batch) => batch.items.length);
}

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  now = 1_000_000;
  shown = [];
  claimed = jest.fn((_fingerprint: string) => true);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('DesktopNotificationBatcher — batch sizes', () => {
  it('max=1 delivers each item immediately with no window', () => {
    const b = makeBatcher(1);
    b.push(item('a'));
    b.push(item('b'));
    b.push(item('c'));
    expect(sizes()).toEqual([1, 1, 1]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('max=2 with 5 items produces 2+2+1', () => {
    const b = makeBatcher(2);
    for (const k of ['a', 'b', 'c', 'd', 'e']) b.push(item(k));
    expect(sizes()).toEqual([2, 2]); // two full batches flushed instantly
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(sizes()).toEqual([2, 2, 1]); // remainder at window expiry
  });

  it('max=3 with 8 items produces 3+3+2', () => {
    const b = makeBatcher(3);
    for (const k of 'abcdefgh'.split('')) b.push(item(k));
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(sizes()).toEqual([3, 3, 2]);
  });

  it('max=4 with 6 items produces 4+2', () => {
    const b = makeBatcher(4);
    for (const k of 'abcdef'.split('')) b.push(item(k));
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(sizes()).toEqual([4, 2]);
  });

  it('max=5 with 12 items produces 5+5+2', () => {
    const b = makeBatcher(5);
    for (let i = 0; i < 12; i += 1) b.push(item(`k${i}`));
    expect(sizes()).toEqual([5, 5]);
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(sizes()).toEqual([5, 5, 2]);
  });

  it('never exceeds the configured maximum', () => {
    const b = makeBatcher(2);
    for (let i = 0; i < 9; i += 1) b.push(item(`k${i}`));
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(Math.max(...sizes())).toBeLessThanOrEqual(2);
    expect(sizes().reduce((a, n) => a + n, 0)).toBe(9); // nothing lost
  });
});

describe('DesktopNotificationBatcher — ordering and dedupe', () => {
  it('delivers items oldest-first by event timestamp, not arrival order', () => {
    const b = makeBatcher(3);
    b.push(item('new', 3000));
    b.push(item('old', 1000));
    b.push(item('mid', 2000));
    expect(shown[0].items.map((i) => i.key)).toEqual(['old', 'mid', 'new']);
  });

  it('drops a duplicate key inside the window — second transport never re-delivers', () => {
    const b = makeBatcher(1);
    b.push(item('same'));
    b.push(item('same'));
    expect(sizes()).toEqual([1]);
  });

  it('delivers a repeated key again once the dedupe window has passed', () => {
    const b = makeBatcher(1);
    b.push(item('same'));
    now += 61_000;
    b.push(item('same'));
    expect(sizes()).toEqual([1, 1]);
  });
});

describe('DesktopNotificationBatcher — preference change', () => {
  it('a max increase applies to subsequently pushed items', () => {
    const b = makeBatcher(2);
    b.push(item('a'));
    b.push(item('b')); // flushed [a b]
    b.setMaxPerPopup(5);
    for (const k of ['c', 'd', 'e', 'f', 'g']) b.push(item(k));
    jest.advanceTimersByTime(BATCH_WINDOW_MS);
    expect(sizes()).toEqual([2, 5]);
  });

  it('a max shrink flushes a queue that is already at the new bound', () => {
    const b = makeBatcher(5);
    b.push(item('a'));
    b.push(item('b'));
    b.setMaxPerPopup(2);
    expect(sizes()).toEqual([2]); // a+b delivered immediately
  });
});

describe('DesktopNotificationBatcher — cross-tab claim', () => {
  it('does not render a batch whose claim is lost to another tab', () => {
    claimed.mockReturnValue(false);
    const b = makeBatcher(1);
    b.push(item('a'));
    expect(shown).toEqual([]);
  });

  it('drain never leaves queued items undelivered', () => {
    const b = makeBatcher(5);
    b.push(item('a'));
    b.push(item('b'));
    b.flush(true);
    expect(sizes()).toEqual([2]);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('claimDelivery — the localStorage race', () => {
  it('first claimant wins, second loses inside the TTL', () => {
    expect(claimDelivery('batch-x')).toBe(true);
    expect(claimDelivery('batch-x')).toBe(false);
  });

  it('a different fingerprint is an independent delivery', () => {
    expect(claimDelivery('batch-x')).toBe(true);
    expect(claimDelivery('batch-y')).toBe(true);
  });
});
