import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Phase 7.16.2 — row 2 of the Phase 7.16 smallest-test plan: the CONSUMER leg for
 * the ADMIN BLOG LIST (matrix row 10, the half `BlogListView.spec.tsx` never
 * covered — 7.16 §4 item 7: "the list half of that row has no coverage of any
 * class").
 *
 * The producer is the `cms.changed` fan-out, whose audience rule is already
 * asserted inside `inventory-realtime.spec.ts` (a `cms.changed` block: tenant's
 * `blog.read` holders, no actor exclusion). The other consumer half — the dirty
 * guard on the EDIT form — is already proven by `BlogEditForm.realtime.spec.tsx`.
 * What is proven here is the list's OWN `'shared'` subscription
 * (`BlogListView.tsx:83`): a real frame makes the real list re-run its authorized
 * read over the SAME status view and the SAME cursor page and repaint.
 *
 * The payload used here is the exact one `cms-realtime.ts:47` publishes:
 * `{ resource, id }`.
 *
 * FALSIFICATION: every case below is driven by the `sharedVersion` dep on the
 * list's fetch effect (`BlogListView.tsx:124`). Delete that dep and the frame
 * never causes a read, so the re-read assertions fail.
 */

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home/blog',
}));

// The real provider reads the session from AuthProvider; only the hook is
// replaced, so the provider's own connection logic stays the real thing.
jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: () => ({ isAuthenticated: true }),
}));

// SWC-compiled ES module exports are non-configurable, so the module is mocked
// rather than spied on. Everything except the network calls stays real.
jest.mock('@/lib/cms-api', () => ({
  ...jest.requireActual('@/lib/cms-api'),
  listAdminPosts: jest.fn(),
  listTrashedPosts: jest.fn(),
  listBlogCategories: jest.fn(),
  getAdminBlogStats: jest.fn(),
  archivePost: jest.fn(),
  deletePost: jest.fn(),
  restorePost: jest.fn(),
}));

import { BlogListView } from '../BlogListView';
import { RESYNC_STAGGER_MS, RealtimeProvider } from '../../providers/RealtimeProvider';
import {
  CmsApiError,
  getAdminBlogStats,
  listAdminPosts,
  listBlogCategories,
  listTrashedPosts,
  type AdminBlogListItem,
} from '@/lib/cms-api';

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

const listMock = listAdminPosts as jest.MockedFunction<typeof listAdminPosts>;
const trashMock = listTrashedPosts as jest.MockedFunction<typeof listTrashedPosts>;
const categoriesMock = listBlogCategories as jest.MockedFunction<typeof listBlogCategories>;
const statsMock = getAdminBlogStats as jest.MockedFunction<typeof getAdminBlogStats>;

function post(overrides: Partial<AdminBlogListItem> = {}): AdminBlogListItem {
  return {
    id: 'post-1',
    title: 'اولین مطلب',
    slug: 'first-post',
    excerpt: null,
    publishedAt: null,
    status: 'PUBLISHED',
    readingTimeMin: 3,
    featuredImageId: null,
    authorId: 'user-1',
    ...overrides,
  };
}

/** Mounts the real list inside the real provider and opens the socket. */
async function mountList(): Promise<FakeWebSocket> {
  await act(async () => {
    render(
      <RealtimeProvider>
        <BlogListView />
      </RealtimeProvider>
    );
  });
  await act(async () => {}); // let connect() resolve the token
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  await act(async () => {
    ws.open();
  });
  // Socket OPEN bumps every channel once (the reconnect-resync contract), and that resync is
  // delivered in TWO bounded waves (Phase 7.24 / F-724-10). Every baseline below is taken after
  // BOTH waves have landed, never between them — a wave arriving mid-test would look like a
  // second, unexplained read.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RESYNC_STAGGER_MS + 10));
  });
  return ws;
}

/** Delivers `times` copies of one frame in a single commit, then settles. */
async function deliver(ws: FakeWebSocket, event: string, data: unknown, times = 1): Promise<void> {
  await act(async () => {
    for (let i = 0; i < times; i += 1) ws.emit(event, data);
  });
  await act(async () => {});
}

function reads(): number {
  return listMock.mock.calls.length;
}

describe('cms.changed -> admin blog list re-reads without a reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    listMock.mockResolvedValue({ items: [post()], hasMore: false });
    categoriesMock.mockResolvedValue([]);
    statsMock.mockResolvedValue({
      total: 1,
      published: 1,
      draft: 0,
      review: 0,
      scheduled: 0,
      archived: 0,
      inProgress: 0,
      totalViews: 0,
      averageReadingTimeMin: 0,
    });
  });

  it('re-reads the same status view and paints the row the frame only hinted at', async () => {
    const ws = await mountList();
    expect(await screen.findByText('اولین مطلب')).toBeInTheDocument();
    const readsBefore = reads();

    // The post was created/changed backend-side; the frame carries `{resource, id}`
    // and never the row — so the new row can only come from the authorized read.
    listMock.mockResolvedValue({
      items: [post({ id: 'post-2', title: 'مطلب تازه' }), post()],
      hasMore: false,
    });
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-2' });

    expect(await screen.findByText('مطلب تازه')).toBeInTheDocument();
    expect(listMock).toHaveBeenLastCalledWith({ status: 'PUBLISHED', cursor: undefined });
    expect(reads()).toBe(readsBefore + 1);
    // The trash endpoint is a DIFFERENT view and was not the one on screen.
    expect(trashMock).not.toHaveBeenCalled();
  });

  it('keeps the selected status view while re-reading through it', async () => {
    const ws = await mountList();
    await screen.findByText('اولین مطلب');

    listMock.mockResolvedValue({
      items: [post({ id: 'post-2', title: 'مطلب منتشر‌شده', status: 'PUBLISHED' })],
      hasMore: false,
    });
    await userEvent.selectOptions(screen.getByLabelText(/وضعیت/), 'PUBLISHED');
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith({ status: 'PUBLISHED', cursor: undefined })
    );
    const readsBefore = reads();

    listMock.mockResolvedValue({
      items: [post({ id: 'post-3', title: 'مطلب منتشر‌شده تازه', status: 'PUBLISHED' })],
      hasMore: false,
    });
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-3' });

    expect(await screen.findByText('مطلب منتشر‌شده تازه')).toBeInTheDocument();
    // Same view, same cursor: a remount would have dropped back to DRAFT page 1.
    expect(listMock).toHaveBeenLastCalledWith({ status: 'PUBLISHED', cursor: undefined });
    expect(reads()).toBe(readsBefore + 1);
  });

  it('keeps the CURRENT cursor page instead of resetting to page one', async () => {
    listMock.mockResolvedValue({ items: [post()], hasMore: true });
    const ws = await mountList();
    await screen.findByText('اولین مطلب');

    listMock.mockResolvedValue({
      items: [post({ id: 'post-9', title: 'صفحه دوم' })],
      hasMore: false,
    });
    await userEvent.click(screen.getByRole('button', { name: 'صفحه بعد' }));
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith({ status: 'PUBLISHED', cursor: 'post-1' })
    );
    const readsBefore = reads();

    listMock.mockResolvedValue({
      items: [post({ id: 'post-10', title: 'صفحه دوم تازه' })],
      hasMore: false,
    });
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-10' });

    expect(await screen.findByText('صفحه دوم تازه')).toBeInTheDocument();
    expect(listMock).toHaveBeenLastCalledWith({ status: 'PUBLISHED', cursor: 'post-1' });
    expect(reads()).toBe(readsBefore + 1);
  });

  it('dedupes a replay, ignores foreign channels, and reads again for a new row', async () => {
    const ws = await mountList();
    await screen.findByText('اولین مطلب');
    const readsBefore = reads();

    // Same row twice in one window: one replay key, one read.
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-1' }, 2);
    expect(reads()).toBe(readsBefore + 1);

    // `request.status_changed` bumps `inbox` — the blog list listens to `shared`.
    await deliver(ws, 'request.status_changed', { id: 'req-1', kind: 'check-request', status: 1 });
    expect(reads()).toBe(readsBefore + 1);

    // A different row is a different fact and is delivered.
    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-5' });
    expect(reads()).toBe(readsBefore + 2);
  });

  it('a 403 keeps the forbidden surface — a frame can never render a row', async () => {
    listMock.mockRejectedValue(
      new CmsApiError(403, 'FORBIDDEN', 'شما اجازه دسترسی به این بخش را ندارید.')
    );
    const ws = await mountList();

    expect(await screen.findByRole('alert')).toHaveTextContent('اجازه دسترسی');
    const readsBefore = reads();

    await deliver(ws, 'cms.changed', { resource: 'post', id: 'post-1' });

    // It re-reads through the SAME authorized endpoint and is refused again: the
    // frame carries no record, so nothing can leak past the permission edge.
    expect(reads()).toBe(readsBefore + 1);
    expect(await screen.findByRole('alert')).toHaveTextContent('اجازه دسترسی');
    expect(screen.queryByText('اولین مطلب')).not.toBeInTheDocument();
  });
});
