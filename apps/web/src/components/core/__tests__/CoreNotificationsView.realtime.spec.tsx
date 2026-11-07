import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Phase 7.16.1 — the END-TO-END consumer proof for the Notification Center PAGE.
 *
 * A REAL `notification.created` frame on the socket — the exact event
 * `apps/api/src/notifications/notification.service.ts` publishes to this user
 * alone after the row is committed — must make the REAL page re-run its
 * authorized `GET /notifications` read over the SAME cursor and the SAME filter
 * and repaint, with no reload, no remount and no navigation.
 *
 * FALSIFICATION: every assertion here is driven by the `realtimeVersion` dep on
 * `CoreNotificationsView`'s two read effects. Delete that dep and these cases
 * fail (no re-read ever happens) — recorded by running this suite both ways in
 * `docs/reports/PHASE-7.16.1-NOTIFICATIONS-REALTIME-FIX.md`.
 */

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));

const mockRouterRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home/notifications',
}));

// The same mock shape as `CoreNotificationsView.spec.tsx`: only the four client
// calls are replaced, every pure helper stays real.
jest.mock('@/lib/notifications-api', () => ({
  ...jest.requireActual('@/lib/notifications-api'),
  listNotifications: jest.fn(),
  getUnreadCount: jest.fn(),
  getNotificationSummary: jest.fn().mockResolvedValue({
    unread: 0,
    read: 0,
    total: 0,
    bySourceUnread: {},
    systemUnread: 0,
    remindersActive: 0,
    nextReminderAt: null,
    latestAt: null,
  }),
  markNotificationRead: jest.fn(),
  markAllNotificationsRead: jest.fn(),
}));

import { CoreNotificationsView } from '../CoreNotificationsView';
import { RealtimeProvider } from '../../providers/RealtimeProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  getNotificationSummary,
  listNotifications,
  type NotificationItem,
} from '@/lib/notifications-api';

/** Same fake transport the other realtime consumer specs drive. */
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

/** Titles are own constants, so a mock value and its assertion can never drift. */
const OLD_TITLE = 'اعلان اول';
const SECOND_TITLE = 'اعلان دوم';
const NEW_TITLE = 'اعلان تازه';

function item(id: string, title: string): NotificationItem {
  return {
    id,
    type: 'SYSTEM',
    title,
    body: `${title} body`,
    readAt: null,
    sourceType: null,
    sourceId: null,
    createdAt: '2026-10-27T08:00:00.000Z',
  };
}

/** The exact post-commit frame the API publishes (a hint: it carries no body). */
function frame(id: string, title: string) {
  return { id, type: 'SYSTEM', title, createdAt: '2026-10-27T08:00:00.000Z' };
}

const listMock = listNotifications as jest.MockedFunction<typeof listNotifications>;
const countMock = getNotificationSummary as jest.MockedFunction<typeof getNotificationSummary>;

/** Mounts the real page inside the real provider and opens the socket. */
async function mountPage(): Promise<FakeWebSocket> {
  await act(async () => {
    render(
      <RealtimeProvider>
        <CoreNotificationsView />
      </RealtimeProvider>
    );
  });
  await act(async () => {}); // let connect() resolve the token
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  await act(async () => {
    ws.open();
  });
  // Socket OPEN bumps every channel once (the reconnect-resync contract), so the
  // baselines below are always taken after that settle, not before.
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

function listReads(): number {
  return listMock.mock.calls.length;
}

describe('notification.created -> Notification Center page re-reads without a reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    countMock.mockResolvedValue({
      unread: 1,
      read: 0,
      total: 1,
      bySourceUnread: {},
      systemUnread: 0,
      remindersActive: 0,
      nextReminderAt: null,
      latestAt: null,
    });
    listMock.mockResolvedValue({ items: [item('n1', OLD_TITLE)], hasMore: false });
  });

  it('re-reads the same page, renders the new row — no reload, no remount, no navigation', async () => {
    const ws = await mountPage();
    expect(await screen.findByText(OLD_TITLE)).toBeInTheDocument();
    const readsBefore = listReads();
    const countsBefore = countMock.mock.calls.length;

    // The notification now exists backend-side; the frame is only a hint.
    listMock.mockResolvedValue({
      items: [item('n2', NEW_TITLE), item('n1', OLD_TITLE)],
      hasMore: false,
    });
    countMock.mockResolvedValue({
      unread: 2,
      read: 0,
      total: 2,
      bySourceUnread: {},
      systemUnread: 0,
      remindersActive: 0,
      nextReminderAt: null,
      latestAt: null,
    });
    await deliver(ws, 'notification.created', frame('n2', NEW_TITLE));

    // Scoped to the LIST on purpose: the provider's toast carries the same
    // title, and the toast is not the surface under test.
    const list = screen.getByTestId('notifications-list');
    expect(await within(list).findByText(NEW_TITLE)).toBeInTheDocument();

    // The SAME authorized query, exactly one extra read, and the header count
    // moved with the list (a new unread row must not sit under a stale count).
    expect(listMock).toHaveBeenLastCalledWith({ cursor: undefined, limit: 10, order: 'desc' });
    expect(listReads()).toBe(readsBefore + 1);
    expect(countMock.mock.calls.length).toBe(countsBefore + 1);

    // Nothing navigated or refreshed: a remount would have re-armed the skeleton
    // and reset the tab selection.
    expect(mockRouterRefresh).not.toHaveBeenCalled();
    expect(screen.queryByTestId('notifications-skeleton')).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId('notifications-filters')).getAllByRole('button')[0]
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('ignores events that target other channels — correct-channel proof', async () => {
    const ws = await mountPage();
    await screen.findByText(OLD_TITLE);
    const readsBefore = listReads();
    const countsBefore = countMock.mock.calls.length;

    // `announcement.published` bumps announcements + inbox; `cms.changed` bumps
    // shared. Neither concerns this page, so neither may re-read it: the page is
    // subscribed to the `notifications` channel, not to every frame.
    await deliver(ws, 'announcement.published', { id: 'a1', title: NEW_TITLE });
    await deliver(ws, 'cms.changed', { id: 'c1' });

    expect(listReads()).toBe(readsBefore);
    expect(countMock.mock.calls.length).toBe(countsBefore);
  });

  it('a replayed frame is deduped by the provider and causes no second read', async () => {
    const ws = await mountPage();
    await screen.findByText(OLD_TITLE);
    const readsBefore = listReads();
    const countsBefore = countMock.mock.calls.length;

    // Two identical frames, same replay key, inside the provider's 60s window.
    await deliver(ws, 'notification.created', frame('n2', NEW_TITLE), 2);

    expect(listReads()).toBe(readsBefore + 1);
    expect(countMock.mock.calls.length).toBe(countsBefore + 1);
  });

  it('re-reads the CURRENT page window instead of resetting to page one', async () => {
    listMock.mockResolvedValue({ items: [item('n1', OLD_TITLE)], hasMore: true });
    const ws = await mountPage();
    await screen.findByText(OLD_TITLE);

    listMock.mockResolvedValue({ items: [item('n2', SECOND_TITLE)], hasMore: false });
    await userEvent.click(screen.getByRole('button', { name: 'صفحه بعد' }));
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith({ cursor: 'n1', limit: 10, order: 'desc' })
    );
    const readsBefore = listReads();

    listMock.mockResolvedValue({
      items: [item('n3', NEW_TITLE), item('n2', SECOND_TITLE)],
      hasMore: false,
    });
    await deliver(ws, 'notification.created', frame('n3', NEW_TITLE));

    // Same cursor, same limit: the live read never touches the cursor stack.
    expect(listMock).toHaveBeenLastCalledWith({ cursor: 'n1', limit: 10, order: 'desc' });
    expect(listReads()).toBe(readsBefore + 1);
    expect(
      await within(screen.getByTestId('notifications-list')).findByText(NEW_TITLE)
    ).toBeInTheDocument();
  });

  it('keeps the active state filter and re-reads through it', async () => {
    const ws = await mountPage();
    await screen.findByText(OLD_TITLE);

    const unreadTab = within(screen.getByTestId('notifications-filters')).getAllByRole('button')[1];
    await userEvent.click(unreadTab);
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith({
        cursor: undefined,
        limit: 10,
        order: 'desc',
        state: 'unread',
      })
    );
    const readsBefore = listReads();

    await deliver(ws, 'notification.created', frame('n2', NEW_TITLE));

    // Still filtered, exactly one more read, tab still selected: a remount would
    // have dropped back to `all` and sent no `state` at all.
    expect(listMock).toHaveBeenLastCalledWith({
      cursor: undefined,
      limit: 10,
      order: 'desc',
      state: 'unread',
    });
    expect(listReads()).toBe(readsBefore + 1);
    expect(
      within(screen.getByTestId('notifications-filters')).getAllByRole('button')[1]
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('a 403 keeps the forbidden surface — a frame can never render a row', async () => {
    listMock.mockRejectedValue(new CoreApiError('forbidden', 403));
    const ws = await mountPage();

    expect(await screen.findByText(/دسترسی ندارید/)).toBeInTheDocument();
    const readsBefore = listReads();

    await deliver(ws, 'notification.created', frame('n9', NEW_TITLE));

    // It re-reads through the SAME authorized endpoint and gets 403 again: the
    // frame carries no record, so nothing can leak past the permission edge.
    expect(listReads()).toBe(readsBefore + 1);
    expect(await screen.findByText(/دسترسی ندارید/)).toBeInTheDocument();
    expect(screen.queryByTestId('notifications-list')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('notification-row')).toHaveLength(0);
  });
});
