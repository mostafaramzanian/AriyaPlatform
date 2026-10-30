import { act, render, screen } from '@testing-library/react';
import { AnnouncementsBody } from '../CoreAnnouncements';
import { listAnnouncements, type Announcement } from '@/lib/announcements-api';
import { useCorePermissions } from '../useCorePermissions';
import type { CoreWidgetContext } from '../CoreDashboardWidgets';

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));
jest.mock('@/components/providers/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
const routerRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: jest.fn(() => ({ refresh: routerRefresh })) }));
jest.mock('../useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/lib/announcements-api', () => ({
  listAnnouncements: jest.fn(), createAnnouncement: jest.fn(), editAnnouncement: jest.fn(), transitionAnnouncement: jest.fn(),
}));

import { RealtimeProvider } from '../../providers/RealtimeProvider';

/**
 * Phase RT-3.8: the END-TO-END consumer proof at the component level — a real
 * `announcement.published` frame on the socket must make the REAL widget
 * re-run its authorized `listAnnouncements` read and show the new item,
 * with NO document reload.
 */

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeWebSocket.instances.push(this); }
  send(): void {}
  close(): void { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code: 1000 }); }
  open(): void { this.readyState = FakeWebSocket.OPEN; this.onopen?.(); }
  emit(event: string, data: unknown): void { this.onmessage?.({ data: JSON.stringify({ event, data }) }); }
}

const list = jest.mocked(listAnnouncements);
const context = { enforcePermissions: true, rbac: { permissions: [] } } as unknown as CoreWidgetContext;
const page = (items: Announcement[] = []) => ({ items, total: items.length, page: 1, pageSize: 10 });
const item = (id: string, title: string): Announcement => ({
  id, title, body: 'x', status: 'PUBLISHED', publisherName: 'n', startsAt: null, endsAt: null,
  publishedAt: '2026-10-26T08:00:00Z', createdAt: '2026-10-26T08:00:00Z', updatedAt: '2026-10-26T08:00:00Z',
  version: 1, audienceMode: 'ALL',
});

describe('announcement.published → consumer refetch without reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    list.mockResolvedValue(page());
    jest.mocked(useCorePermissions).mockReturnValue({
      roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: [], isLoading: false, error: null,
    } as ReturnType<typeof useCorePermissions>);
  });

  it('re-reads the authorized endpoint and renders the new item — no document reload', async () => {
    await act(async () => {
      render(<RealtimeProvider><AnnouncementsBody context={context} /></RealtimeProvider>);
    });
    await act(async () => {}); // let connect() resolve the token
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    await act(async () => { ws.open(); });
    await act(async () => {}); // initial fetch resolves

    expect(await screen.findByText(/اطلاعیه فعالی برای سازمان/)).toBeInTheDocument();
    // Socket OPEN bumps every channel once — the reconnect resync contract —
    // so the baseline is mount + open-resync reads, whatever count that is.
    const baseline = list.mock.calls.length;

    // A new announcement exists backend-side; the FRAME arrives, then the
    // widget must re-read — the frame itself never carries the record.
    list.mockResolvedValue(page([item('a1', 'اطلاعیه تازه')]));
    await act(async () => { ws.emit('announcement.published', { id: 'a1' }); });
    await act(async () => {});

    expect(await screen.findByText('اطلاعیه تازه')).toBeInTheDocument();
    expect(list.mock.calls.length).toBe(baseline + 1);
    expect(list).toHaveBeenLastCalledWith(1, false);
    // No page-level refresh path was taken: the update came from the widget's
    // own authorized re-read, not router.refresh() or a document navigation.
    expect(routerRefresh).not.toHaveBeenCalled();
  });
});
