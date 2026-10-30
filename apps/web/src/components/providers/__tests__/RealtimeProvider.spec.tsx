import { act, render, screen } from '@testing-library/react';

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  useAuth: jest.fn(() => ({ isAuthenticated: true })),
}));

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ refresh: jest.fn() })),
}));

import { useAuth } from '@/components/providers/AuthProvider';
import { WS_CLOSE_UNAUTHORIZED } from '@/lib/messaging-socket';

import {
  RESYNC_STAGGER_MS,
  RealtimeProvider,
  useRealtimeStatus,
  useRealtimeVersion,
} from '../RealtimeProvider';

/** The mocked auth hook, so a test can drive a session churn (sign-out / sign-in). */
const mockedUseAuth = useAuth as jest.Mock;

/**
 * Phase RT-2.2A: the REAL provider dispatch path — a fake WebSocket global
 * delivers raw frames and a probe renders the live channel versions, so an
 * event is proven to invalidate exactly its mapped channel.
 */

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(): void {}
  close(code = 1000): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  emit(event: string, data: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ event, data }) });
  }
}

function latest(): FakeWebSocket {
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (!ws) throw new Error('no socket constructed');
  return ws;
}

/** Renders every channel version; the test reads them straight off the DOM. */
function Probe() {
  const inbox = useRealtimeVersion('inbox');
  const notifications = useRealtimeVersion('notifications');
  const announcements = useRealtimeVersion('announcements');
  const messaging = useRealtimeVersion('messaging');
  // `shared` is read too: the visibility resync bumps EVERY channel, so the probe has to be
  // able to see all five.
  const shared = useRealtimeVersion('shared');
  return (
    <output data-testid="versions">
      {JSON.stringify({ inbox, notifications, announcements, messaging, shared })}
    </output>
  );
}

function readVersions() {
  return JSON.parse(screen.getByTestId('versions').textContent ?? '{}') as Record<string, number>;
}

describe('RealtimeProvider — work-item events invalidate the inbox channel', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** Flushes mocked timers — including a resync wave that has not landed yet. */
  async function elapse(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  }

  async function mount() {
    await act(async () => {
      render(
        <RealtimeProvider>
          <Probe />
        </RealtimeProvider>,
      );
    });
    // The connect() path awaits the token before constructing the socket.
    await act(async () => {});
    await act(async () => {
      latest().open();
    });
    // Opening bumps every channel once — the reconnect resync contract — in two bounded
    // waves (F-724-10). The second is flushed here, so the baseline below is the page after
    // the WHOLE resync, which is what every assertion in this block is relative to.
    await elapse(RESYNC_STAGGER_MS);
    const baseline = readVersions();
    expect(baseline.inbox).toBe(1);
    return baseline;
  }

  it.each([
    { event: 'request.created', data: { id: 'r1', kind: 'leave', status: 'PENDING' } },
    { event: 'request.created', data: { id: 'r2', kind: 'mission', status: 'IN_APPROVAL' } },
    { event: 'request.status_changed', data: { id: 'r3', kind: 'leave', status: 'APPROVED' } },
    { event: 'request.status_changed', data: { id: 'r4', kind: 'mission', status: 'CANCELLED' } },
    { event: 'request.status_changed', data: { id: 'r5', kind: 'check-request', status: 3 } },
    { event: 'request.status_changed', data: { id: 'r6', kind: 'check-request', status: 4 } },
    // Phase 6.9: the attendance fan-out — the EXACT payload
    // `AttendanceService.fanout` sends the employee's direct manager after a
    // committed punch. The mapping is by event NAME, so this case must bump
    // `inbox` like every other `request.status_changed`.
    { event: 'request.status_changed', data: { id: 'att-1', kind: 'attendance', status: 'recorded' } },
  ])('$event ($data.kind) bumps ONLY inbox', async ({ event, data }) => {
    await mount();
    await act(async () => {
      latest().emit(event, data);
    });
    const v = readVersions();
    expect(v.inbox).toBe(2);
    expect(v.notifications).toBe(1);
    expect(v.announcements).toBe(1);
    expect(v.messaging).toBe(1);
  });

  it('notification.created bumps inbox AND notifications — never announcements', async () => {
    await mount();
    await act(async () => {
      latest().emit('notification.created', { id: 'n1', type: 'x', title: 't' });
    });
    const v = readVersions();
    expect(v.notifications).toBe(2);
    expect(v.inbox).toBe(2);
    expect(v.announcements).toBe(1);
  });

  it('an unknown event invalidates nothing', async () => {
    await mount();
    await act(async () => {
      latest().emit('some.unknown.event', { id: 'x' });
    });
    const v = readVersions();
    expect(v.inbox).toBe(1);
    expect(v.notifications).toBe(1);
  });

  it('the same event id twice bumps once — replay dedupe', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', { id: 'r9', kind: 'leave', status: 'APPROVED' });
      latest().emit('request.status_changed', { id: 'r9', kind: 'leave', status: 'APPROVED' });
    });
    expect(readVersions().inbox).toBe(2);
  });

  /*
   * Phase 7.1 — the dedupe key. `payload.id` is a ROW id, and one row changes more than
   * once inside the window, so a key of `event:id` alone silently swallowed the second
   * change. These four cases pin the corrected key: the TRANSITION is part of it.
   */

  it('a second transition on the same row bumps AGAIN — recorded then closed', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', {
        id: 'att-7',
        kind: 'attendance',
        status: 'recorded',
      });
      latest().emit('request.status_changed', {
        id: 'att-7',
        kind: 'attendance',
        status: 'closed',
      });
    });
    // 1 (open resync) + recorded + closed. Before the fix this read 2: the clock-out was
    // dropped as a replay of the clock-in, so the manager's register kept rendering the
    // open day.
    expect(readVersions().inbox).toBe(3);
  });

  it('a second transition on the same REQUEST bumps again — APPROVED then CANCELLED', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', { id: 'lr-9', kind: 'leave', status: 'APPROVED' });
      latest().emit('request.status_changed', { id: 'lr-9', kind: 'leave', status: 'CANCELLED' });
    });
    expect(readVersions().inbox).toBe(3);
  });

  it('the same id under a different kind is a different row — both delivered', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', { id: 'x-1', kind: 'leave', status: 'PENDING' });
      latest().emit('request.status_changed', { id: 'x-1', kind: 'mission', status: 'PENDING' });
    });
    expect(readVersions().inbox).toBe(3);
  });

  it('a NUMERIC status is part of the key too — check-request 3 then 4', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', { id: 'chk-4', kind: 'check-request', status: 3 });
      latest().emit('request.status_changed', { id: 'chk-4', kind: 'check-request', status: 4 });
    });
    expect(readVersions().inbox).toBe(3);
  });

  it('the window expires: an identical frame 61s later is delivered again', async () => {
    await mount();
    await act(async () => {
      latest().emit('request.status_changed', {
        id: 'att-8',
        kind: 'attendance',
        status: 'adjusted',
      });
    });
    expect(readVersions().inbox).toBe(2);

    // A frame the client has not seen for longer than the window is not a replay of the
    // one it did see — the stored timestamp is read, not merely the key's presence.
    await act(async () => {
      jest.setSystemTime(Date.now() + 61_000);
      latest().emit('request.status_changed', {
        id: 'att-8',
        kind: 'attendance',
        status: 'adjusted',
      });
    });
    expect(readVersions().inbox).toBe(3);
  });
});

/**
 * Phase 7.24 / B-724-3 (F-724-10): a tab that was hidden for a long time resynchronizes when
 * it comes back.
 *
 * The transport cannot cover this on its own. A hidden tab KEEPS its socket — browsers
 * throttle timers, they do not close WebSockets — so nothing reconnects and nothing resyncs,
 * while the data behind the page has moved on and the frames that would have refreshed it
 * were delivered to a tab nobody was looking at. The guards matter as much as the resync: a
 * return to a tab that is already current must not buy a wave of reads, and neither must a
 * return that follows the reconnect's own resync.
 */
describe('RealtimeProvider — a hidden tab resynchronizes on return', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T08:00:00.000Z'));
  });

  afterEach(() => {
    // Undo the own-property override so the next test sees jsdom's real visibility.
    delete (document as { visibilityState?: string }).visibilityState;
    jest.useRealTimers();
  });

  async function mount() {
    await act(async () => {
      render(
        <RealtimeProvider>
          <Probe />
        </RealtimeProvider>,
      );
    });
    // The connect() path awaits the token before constructing the socket.
    await act(async () => {});
    await act(async () => {
      latest().open();
    });
    // The reconnect resync lands in two bounded waves (F-724-10); flush the second so the
    // baseline is the page AFTER the whole resync.
    await elapse(RESYNC_STAGGER_MS);
    const baseline = readVersions();
    expect(baseline.inbox).toBe(1);
    return baseline;
  }

  /** Advances the mocked clock — which is what the hidden-time measurement reads. */
  async function elapse(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  }

  /**
   * Drives jsdom's visibility the way the browser does: set the state, then let the event
   * fire. `visibilityState` is read-only on the instance, hence the own-property override,
   * and the dispatch runs inside `act` because the handler can set state (a resync).
   */
  async function visibility(state: 'visible' | 'hidden') {
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }

  const CHANNELS = ['inbox', 'notifications', 'announcements', 'messaging', 'shared'] as const;

  it('a short absence is not worth a resync', async () => {
    const baseline = await mount();

    await visibility('hidden');
    await elapse(30_000);
    await visibility('visible');

    expect(readVersions()).toEqual(baseline);
  });

  it('a long absence resyncs every channel exactly once', async () => {
    const baseline = await mount();

    await visibility('hidden');
    await elapse(61_000);
    await visibility('visible');

    const after = readVersions();
    for (const channel of CHANNELS) expect(after[channel]).toBe(baseline[channel] + 1);
  });

  it('resyncs once per return, however many events the browser fires', async () => {
    const baseline = await mount();

    await visibility('hidden');
    await elapse(61_000);
    await visibility('visible');
    expect(readVersions().inbox).toBe(baseline.inbox + 1);

    // Browsers can re-fire `visibilitychange` while already visible. A repeat is not a new
    // absence, so nothing is owed.
    await visibility('visible');
    expect(readVersions().inbox).toBe(baseline.inbox + 1);
  });

  it('a return after two absences resyncs twice — once each', async () => {
    const baseline = await mount();

    await visibility('hidden');
    await elapse(61_000);
    await visibility('visible');
    await visibility('hidden');
    await elapse(61_000);
    await visibility('visible');

    expect(readVersions().inbox).toBe(baseline.inbox + 2);
  });

  it('does not resync twice when the reconnect already did it while hidden', async () => {
    const baseline = await mount();

    await visibility('hidden');
    // The socket drops and the provider reconnects while the tab is still hidden: that
    // reconnect resyncs, and the user is not looking at the result.
    await act(async () => {
      latest().close();
    });
    await elapse(1_000);
    await act(async () => {
      latest().open();
    });
    await elapse(RESYNC_STAGGER_MS);
    const afterReconnect = readVersions();
    expect(afterReconnect.inbox).toBe(baseline.inbox + 1);

    await elapse(61_000);
    await visibility('visible');

    expect(readVersions()).toEqual(afterReconnect);
  });

  it('leaves the resync to the reconnect while the socket is down', async () => {
    const baseline = await mount();

    await visibility('hidden');
    await act(async () => {
      latest().close();
    });
    // The backoff timer fires while the tab is STILL hidden: a new socket exists but has not
    // opened, so the transport still owes this page a resync.
    await elapse(61_000);
    expect(latest().readyState).toBe(FakeWebSocket.CONNECTING);

    await visibility('visible');
    expect(readVersions().inbox).toBe(baseline.inbox);

    // And the debt is paid by the transport, exactly once.
    await act(async () => {
      latest().open();
    });
    await elapse(RESYNC_STAGGER_MS);
    expect(readVersions().inbox).toBe(baseline.inbox + 1);
  });

  it('measures the absence even when the tab was already hidden at mount', async () => {
    await visibility('hidden');
    const baseline = await mount();

    await elapse(61_000);
    await visibility('visible');

    expect(readVersions().inbox).toBe(baseline.inbox + 1);
  });

  it('detaches its listener on unmount', async () => {
    const addSpy = jest.spyOn(document, 'addEventListener');
    const removeSpy = jest.spyOn(document, 'removeEventListener');

    const view = render(
      <RealtimeProvider>
        <Probe />
      </RealtimeProvider>,
    );
    await act(async () => {});

    const attached = addSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    expect(attached).toHaveLength(1);

    view.unmount();

    const detached = removeSpy.mock.calls.filter(([type]) => type === 'visibilitychange');
    // The SAME handler, not merely a handler of the same type: a mismatch here is a leak
    // that would outlive the provider.
    expect(detached).toHaveLength(1);
    expect(detached[0][1]).toBe(attached[0][1]);

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});

/** Renders the transport status, so a stale 'closed' cannot hide behind a live socket. */
function StatusProbe() {
  return <output data-testid="status">{useRealtimeStatus()}</output>;
}

/**
 * Phase 7.24 (F-724-02): the reconnect path itself.
 *
 * The audit recorded `onerror` as ignored (`onerror = () => undefined`) and left the client
 * half of liveness open. These cases pin the shape the provider now guarantees: every
 * failure signal travels ONE recovery path, at most one reconnect is ever pending, and an
 * obsolete socket — one a later attempt replaced — cannot touch the state of the live one.
 * The regressions matter as much as the fix: a reconnect must still make every channel
 * current, and it must still do it in bounded waves rather than one wall of reads.
 */
describe('RealtimeProvider — one socket, one recovery path', () => {
  const CHANNELS = ['inbox', 'notifications', 'announcements', 'messaging', 'shared'] as const;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T08:00:00.000Z'));
    mockedUseAuth.mockReturnValue({ isAuthenticated: true });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function elapse(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  }

  /** Renders the provider and lands it in its steady state: one open socket, resynced. */
  async function mountOpen() {
    const view = render(
      <RealtimeProvider>
        <Probe />
        <StatusProbe />
      </RealtimeProvider>,
    );
    // The connect() path awaits the token before constructing the socket.
    await act(async () => {});
    await act(async () => {
      latest().open();
    });
    await elapse(RESYNC_STAGGER_MS);
    return view;
  }

  function status(): string {
    return screen.getByTestId('status').textContent ?? '';
  }

  it('reconnects after an error, once', async () => {
    await mountOpen();
    expect(FakeWebSocket.instances).toHaveLength(1);

    // The transport reports a failure. A browser always follows `error` with `close`, and
    // the fake's `close()` fires it — the same hand-off the provider relies on.
    await act(async () => {
      latest().onerror?.();
    });
    expect(status()).toBe('closed');

    // Backoff first: a failed connection is not retried immediately.
    await elapse(999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await elapse(1);

    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(status()).toBe('connecting');
  });

  it('an error followed by a close schedules exactly one reconnect', async () => {
    await mountOpen();
    const socket = latest();

    // `error` → recovery (through the close it triggers) …
    await act(async () => {
      socket.onerror?.();
    });
    // … and the close event that follows the error arrives again. It is the same failure,
    // so it must not arm a second timer or build a second socket.
    await act(async () => {
      socket.onclose?.({ code: 1006 });
    });

    await elapse(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    // And no second timer is left waiting behind it.
    await elapse(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('recovers when an error arrives on an already-closed socket', async () => {
    await mountOpen();
    const socket = latest();

    // A transport that reports the failure and destroys the socket in the same step: the
    // close event the provider would otherwise wait for can never arrive. Before the fix
    // this path scheduled nothing, so the page stayed dead until a reload.
    socket.readyState = FakeWebSocket.CLOSED;
    await act(async () => {
      socket.onerror?.();
    });

    expect(status()).toBe('closed');
    await elapse(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('a late close from an abandoned socket cannot orphan the live connection', async () => {
    const view = await mountOpen();
    const abandoned = latest();

    // The browser has not delivered this socket's close yet — it arrives asynchronously,
    // which is the ordering that used to let it destroy a LIVE replacement.
    const lateClose = abandoned.onclose;
    abandoned.onclose = null;

    // Session churn: the transport is torn down and brought back up.
    mockedUseAuth.mockReturnValue({ isAuthenticated: false });
    await act(async () => {
      view.rerender(
        <RealtimeProvider>
          <Probe />
          <StatusProbe />
        </RealtimeProvider>,
      );
    });
    mockedUseAuth.mockReturnValue({ isAuthenticated: true });
    await act(async () => {
      view.rerender(
        <RealtimeProvider>
          <Probe />
          <StatusProbe />
        </RealtimeProvider>,
      );
    });
    await act(async () => {});
    await act(async () => {
      latest().open();
    });
    await elapse(RESYNC_STAGGER_MS);
    expect(status()).toBe('open');
    expect(FakeWebSocket.instances).toHaveLength(2);

    // The abandoned socket's close finally lands, while a healthy socket is live.
    await act(async () => {
      lateClose?.({ code: 1006 });
    });

    // It must not report the live connection closed, and it must not arm a reconnect that
    // would leave two sockets racing for the same frames.
    expect(status()).toBe('open');
    await elapse(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('backs off exponentially between attempts, up to the ceiling', async () => {
    await mountOpen();

    // The first retry is due after the base interval — not immediately, and not later.
    await act(async () => {
      latest().close();
    });
    await elapse(999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await elapse(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Each further failure waits twice as long: 2s, 4s, 8s, 16s, then the 30s ceiling that
    // stops a dead server from being hammered.
    let expected = 2;
    for (const delay of [2_000, 4_000, 8_000, 16_000, 30_000]) {
      await act(async () => {
        latest().close();
      });
      await elapse(delay - 1);
      expect(FakeWebSocket.instances).toHaveLength(expected);
      await elapse(1);
      expected += 1;
      expect(FakeWebSocket.instances).toHaveLength(expected);
    }
  });

  it('refreshes the token once before reconnecting after a 4401 refusal', async () => {
    await mountOpen();
    const refresh = (jest.requireMock('@/lib/auth-api') as { refreshAccessToken: jest.Mock })
      .refreshAccessToken;
    refresh.mockClear();

    await act(async () => {
      latest().close(WS_CLOSE_UNAUTHORIZED);
    });
    expect(status()).toBe('closed');

    // The refresh happens BEFORE a timer is armed: retrying the same refused token would
    // loop the handshake forever.
    await act(async () => {});
    expect(refresh).toHaveBeenCalledTimes(1);

    await elapse(1_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('resynchronizes every channel exactly once after a reconnect, in two bounded waves', async () => {
    await mountOpen();
    const baseline = readVersions();

    // The socket drops and comes back.
    await act(async () => {
      latest().close();
    });
    await elapse(1_000);
    await act(async () => {
      latest().open();
    });

    // Wave one: the counters a person reads first. Deliberately NOT a wall of five channels
    // invalidated in one tick (F-724-10).
    const firstWave = readVersions();
    expect(firstWave.notifications).toBe(baseline.notifications + 1);
    expect(firstWave.announcements).toBe(baseline.announcements + 1);
    expect(firstWave.inbox).toBe(baseline.inbox);
    expect(firstWave.messaging).toBe(baseline.messaging);
    expect(firstWave.shared).toBe(baseline.shared);

    // Wave two: nothing was dropped — the rest of the tree becomes current on the next tick.
    await elapse(RESYNC_STAGGER_MS);
    const after = readVersions();
    for (const channel of CHANNELS) expect(after[channel]).toBe(baseline[channel] + 1);
  });

  it('recovers and resynchronizes after the server terminates the socket (heartbeat)', async () => {
    await mountOpen();
    const baseline = readVersions();

    // This is what an unresponsive socket looks like from here: the server's liveness probe
    // terminates it, so the client sees an abnormal close with no reason of its own.
    await act(async () => {
      latest().close(1006);
    });
    expect(status()).toBe('closed');

    await elapse(1_000);
    await act(async () => {
      latest().open();
    });
    await elapse(RESYNC_STAGGER_MS);

    expect(status()).toBe('open');
    const after = readVersions();
    for (const channel of CHANNELS) expect(after[channel]).toBe(baseline[channel] + 1);
  });

  it('holds one socket while healthy — no stray reconnect', async () => {
    await mountOpen();

    await elapse(120_000);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(status()).toBe('open');
  });

  it('leaves nothing scheduled behind on unmount', async () => {
    const view = await mountOpen();
    const socket = latest();

    view.unmount();
    await act(async () => {});

    // The live socket is closed by the teardown, and neither a reconnect nor a pending
    // resync wave survives it.
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    await elapse(120_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});