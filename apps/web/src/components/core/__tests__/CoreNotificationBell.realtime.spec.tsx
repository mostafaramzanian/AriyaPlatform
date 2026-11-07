import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Phase 7.16.2 — row 2 of the Phase 7.16 smallest-test plan: the CONSUMER leg for
 * the CORE NOTIFICATION BELL in the header (matrix row 10, "bell + widgets").
 *
 * The producer is `notification.service.ts:257` — post-commit, audience exactly
 * `[user.id]`, payload a hint that never carries the body. This spec proves the
 * consumer half the 7.16 reconciliation found untested: a REAL frame on the socket
 * makes the REAL bell re-run its OWN authorized unread-count read and repaint the
 * badge (and the screen-reader label that mirrors it).
 *
 * The payload used here is the exact one the service publishes:
 * `{ id, type, title, sourceType, sourceId, createdAt }`.
 *
 * PHASE 7.16.3: the frame now refreshes the list of an OPEN panel too — both
 * effects carry `realtimeVersion` (`CoreNotificationBell.tsx:98` for the badge,
 * `:137` for the list). Cases 4-6 below are the positive refresh assertions that
 * replaced 7.16.2's PINNED "keeps the list read at open time" case.
 *
 * FALSIFICATION: cases 4, 5 and 6 are driven by the `realtimeVersion` dep on the
 * bell's LIST effect (`CoreNotificationBell.tsx:137`); remove that dep and the
 * open panel never re-reads, so those three fail. Cases 1-3 are driven by the dep
 * on the BADGE effect (`:98`). Case 2 is the mirror image of all of them: it
 * asserts an ABSENCE, so removing a dependency must leave it green — it fails only
 * if a foreign channel (or no channel at all) ever caused a read.
 */

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home',
}));

// The real provider reads the session from AuthProvider; only the hook is
// replaced, so the provider's own connection logic stays the real thing.
jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: () => ({ isAuthenticated: true }),
}));

// `corePost` is answered here as well as in `jest.setup.ts`, because this factory REPLACES the
// setup's mock of the same module: without it the provider's ticket exchange would be a real
// request, and no socket would ever be constructed for the frames these cases drive.
jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  hasLocalSession: jest.fn(() => true),
  corePost: jest.fn(async () => ({ ticket: 'test-socket-ticket', expiresIn: 30 })),
}));

jest.mock('@/lib/notifications-api', () => ({
  ...jest.requireActual('@/lib/notifications-api'),
  listNotifications: jest.fn(),
  getUnreadCount: jest.fn(),
  markNotificationRead: jest.fn(),
  markAllNotificationsRead: jest.fn(),
}));

import { CoreNotificationBell } from '../CoreNotificationBell';
import { RealtimeProvider } from '../../providers/RealtimeProvider';
import { getUnreadCount, listNotifications, type NotificationItem } from '@/lib/notifications-api';
import { CoreApiError } from '@/lib/core-http';

/** The same fake transport every other realtime consumer spec drives. */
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
  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  emit(event: string, data: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ event, data }) });
  }
}

const countMock = getUnreadCount as jest.MockedFunction<typeof getUnreadCount>;
const listMock = listNotifications as jest.MockedFunction<typeof listNotifications>;

function item(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: 'n1',
    type: 'SYSTEM',
    title: 'اعلان اول',
    body: 'متن اعلان اول',
    readAt: null,
    sourceType: null,
    sourceId: null,
    createdAt: '2026-10-27T10:00:00.000Z',
    ...overrides,
  };
}

/** The exact post-commit frame `notification.service.ts:257` publishes. */
function frame(id: string, title: string) {
  return {
    id,
    type: 'SYSTEM',
    title,
    sourceType: null,
    sourceId: null,
    createdAt: '2026-10-27T10:00:00.000Z',
  };
}

/** Mounts the real bell inside the real provider and opens the socket. */
async function mountBell(): Promise<FakeWebSocket> {
  await act(async () => {
    render(
      <RealtimeProvider>
        <CoreNotificationBell />
      </RealtimeProvider>
    );
  });
  await act(async () => {}); // let connect() resolve the token
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  await act(async () => {
    ws.open();
  });
  // Socket OPEN bumps every channel once (the reconnect-resync contract), so
  // every baseline below is taken after that settle, never before.
  await act(async () => {});
  return ws;
}

/** Delivers `times` copies of one frame in a single commit, then settles. */
async function deliver(ws: FakeWebSocket, event: string, data: unknown, times = 1): Promise<void> {
  await act(async () => {
    for (let i = 0; i < times; i += 1) ws.emit(event, data);
  });
  await act(async () => {});
}

function counts(): number {
  return countMock.mock.calls.length;
}

describe('notification.created -> header bell re-reads its own count without a reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    countMock.mockResolvedValue({ count: 0 });
    listMock.mockResolvedValue({ items: [], hasMore: false });
  });

  it('re-reads the count endpoint and repaints the badge the frame only hinted at', async () => {
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());
    expect(screen.queryByTestId('notification-badge')).not.toBeInTheDocument();
    // With nothing unread the label carries no number at all.
    const labelBefore = screen.getByTestId('notification-bell').getAttribute('aria-label');
    const countsBefore = counts();

    // The notification exists backend-side; the frame names it and never carries
    // the count, so the badge can only move through the authorized read.
    countMock.mockResolvedValue({ count: 3 });
    await deliver(ws, 'notification.created', frame('n9', 'اعلان تازه'));

    expect(await screen.findByTestId('notification-badge')).toHaveTextContent('3');
    expect(counts()).toBe(countsBefore + 1);
    // The count endpoint takes no argument at all — never a userId or tenantId.
    expect(countMock).toHaveBeenLastCalledWith();
    // The accessible label mirrors the badge, so the new count is announced too.
    // Its exact wording (ZWNJ-joined copy) is pinned by the existing
    // `CoreNotificationBell.spec.tsx`; what is asserted here is that the live
    // count reached the label as well as the badge.
    const labelAfter = screen.getByTestId('notification-bell').getAttribute('aria-label');
    expect(labelAfter).not.toBe(labelBefore);
    expect(labelAfter).toContain('3');
  });

  it('ignores events that target other channels — correct-channel proof', async () => {
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());

    // The panel is opened FIRST so this check covers both effects the bell owns:
    // the badge read and the open panel's list read.
    await userEvent.click(screen.getByTestId('notification-bell'));
    await screen.findByTestId('notification-panel');
    const countsBefore = counts();
    const listReadsBefore = listMock.mock.calls.length;

    // `announcement.published` bumps announcements + inbox; `cms.changed` bumps
    // shared. Neither concerns the bell, which listens to `notifications` alone.
    await deliver(ws, 'announcement.published', { id: 'a1', title: 'اطلاعیه تازه' });
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'p-1' });

    expect(counts()).toBe(countsBefore);
    expect(listMock.mock.calls.length).toBe(listReadsBefore);
  });

  it('dedupes a replayed frame — a new notification is a new fact', async () => {
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());
    const countsBefore = counts();

    // Same row twice in the provider's 60s window: one replay key, one read.
    await deliver(ws, 'notification.created', frame('n5', 'اعلان پنجم'), 2);
    expect(counts()).toBe(countsBefore + 1);

    // A different notification is a different fact and is delivered.
    await deliver(ws, 'notification.created', frame('n6', 'اعلان ششم'));
    expect(counts()).toBe(countsBefore + 2);
  });

  /**
   * PHASE 7.16.3 — the positive form of the case Phase 7.16.2 had to PIN.
   *
   * 7.16.2 recorded that a frame arriving while the panel was OPEN moved the badge
   * and left the visible list at its open-time read (the list effect depended on
   * `[open, reloadToken]` alone). That pinned case proved the gap; this case proves
   * the fix: `realtimeVersion` is now a dependency of the list effect as well
   * (`CoreNotificationBell.tsx:137`), so ONE frame re-reads both halves of the bell
   * through the same authorized endpoints and the open panel repaints in place.
   */
  it('refreshes the OPEN panel list on a real frame — badge and list stay consistent', async () => {
    countMock.mockResolvedValue({ count: 1 });
    listMock.mockResolvedValue({ items: [item()], hasMore: false });
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());

    await userEvent.click(screen.getByTestId('notification-bell'));
    const panel = await screen.findByTestId('notification-panel');
    expect(within(panel).getByText('اعلان اول')).toBeInTheDocument();
    const listReadsBefore = listMock.mock.calls.length;
    const countsBefore = counts();

    countMock.mockResolvedValue({ count: 5 });
    listMock.mockResolvedValue({
      items: [item({ id: 'n7', title: 'اعلان هفتم' }), item()],
      hasMore: false,
    });
    await deliver(ws, 'notification.created', frame('n7', 'اعلان هفتم'));

    // Badge: unchanged behaviour, one authorized count read.
    expect(counts()).toBe(countsBefore + 1);
    expect(await screen.findByTestId('notification-badge')).toHaveTextContent('5');

    // List: the phase-7.16.3 fix — exactly one re-read, with the same query the
    // open handler uses, and the frame's row painted from that read.
    expect(listMock.mock.calls.length).toBe(listReadsBefore + 1);
    expect(listMock).toHaveBeenLastCalledWith({ limit: 8, state: 'unread' });
    expect(await within(panel).findByText('اعلان هفتم')).toBeInTheDocument();

    // Consistency: the panel now shows the new row ALONGSIDE the row it opened
    // with — a realtime refresh must not drop what the open-time read returned.
    expect(within(panel).getByText('اعلان اول')).toBeInTheDocument();
    expect(within(panel).getAllByTestId('notification-item')).toHaveLength(2);
  });

  it('refreshes the open list exactly once per fact — replayed frames stay deduped', async () => {
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId('notification-bell'));
    await screen.findByTestId('notification-panel');
    const listReadsBefore = listMock.mock.calls.length;

    // Same row twice inside the provider's replay window: one version bump, so the
    // open panel re-reads ONCE — the badge and the list share the provider's dedup.
    await deliver(ws, 'notification.created', frame('n5', 'اعلان پنجم'), 2);
    expect(listMock.mock.calls.length).toBe(listReadsBefore + 1);

    // A different notification is a different fact, and refreshes once more.
    await deliver(ws, 'notification.created', frame('n6', 'اعلان ششم'));
    expect(listMock.mock.calls.length).toBe(listReadsBefore + 2);
  });

  it('keeps the forbidden surface when the refresh read is denied — a frame can never render a row', async () => {
    listMock.mockResolvedValue({ items: [item()], hasMore: false });
    const ws = await mountBell();
    await waitFor(() => expect(countMock).toHaveBeenCalled());
    await userEvent.click(screen.getByTestId('notification-bell'));
    const panel = await screen.findByTestId('notification-panel');
    const listReadsBefore = listMock.mock.calls.length;

    // The frame is public to the socket; the LIST is not. The refresh goes back
    // through the same authorized endpoint, so a 403 keeps the panel's error
    // surface and never paints the row the frame named. (The count endpoint is a
    // separate read and is not part of this assertion.)
    listMock.mockRejectedValue(new CoreApiError('forbidden', 403));
    await deliver(ws, 'notification.created', frame('n8', 'اعلان هشتم'));

    expect(listMock.mock.calls.length).toBe(listReadsBefore + 1);
    expect(await within(panel).findByRole('button', { name: 'تلاش دوباره' })).toBeInTheDocument();
    expect(within(panel).queryByText('اعلان هشتم')).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('notification-item')).not.toBeInTheDocument();
  });
});
