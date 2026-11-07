import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CoreApiError } from '@/lib/core-http';

/**
 * Phase 7.16.2 — row 2 of the Phase 7.16 smallest-test plan: the CONSUMER leg for
 * the financial check-request register (matrix row 5).
 *
 * The PRODUCER half is already proven (`check-request-fanout.spec.ts`:
 * `request.status_changed` to the requester — or to `financial.check.approve`
 * holders on submit — actor removed, silent with no audience, never failing the
 * committed write). This spec proves the other half: a REAL frame on the socket
 * makes the REAL register re-run its OWN authorized read over the SAME window and
 * repaint — no reload, no permission bypass, no second read for a replayed frame.
 *
 * The payload used here is the exact one `check-request.service.ts:652,740,…`
 * publishes post-commit: `{ id, kind: 'check-request', status }`.
 *
 * FALSIFICATION: every case below is driven by the `inboxVersion` dep on the
 * register's fetch effect (`CheckRequestListView.tsx:119`). Delete that dep and
 * the frame never causes a read, so the re-read assertions fail.
 */

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

const mockRouterRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRouterRefresh, push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home/financial/check-requests',
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/financial-api', () => ({
  ...jest.requireActual('@/lib/financial-api'),
  fetchFinancialCheckRequests: jest.fn(),
  fetchFinancialCheckRegisterSummary: jest.fn().mockResolvedValue({
    total: 1,
    drafts: 1,
    waitingManager: 0,
    readyToIssue: 0,
    readyAmount: '0',
  }),
}));

import { CheckRequestListView } from '../CheckRequestListView';
import { RESYNC_STAGGER_MS, RealtimeProvider } from '../../providers/RealtimeProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchFinancialCheckRequests,
  fetchFinancialCheckRegisterSummary,
  type FinancialCheckRequestPage,
} from '@/lib/financial-api';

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

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchMock = fetchFinancialCheckRequests as jest.MockedFunction<
  typeof fetchFinancialCheckRequests
>;

function grant(permissions: string[]) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading: false,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

function request(overrides: Partial<FinancialCheckRequestPage['items'][number]> = {}) {
  return {
    id: 'req-1',
    title: 'چک خرید غیر پروژه ای',
    checkIssueType: 'PURCHASE' as const,
    purchaseType: 'NON_PROJECT' as const,
    orderReference: 'ORDER-1',
    projectReference: null,
    projectManagerUserId: null,
    requesterUserId: 'u-1',
    requestDate: '2026-10-03T08:00:00.000Z',
    requesterOpinion: 'CONTINUE' as const,
    status: 0,
    managerDecision: null,
    managerComment: null,
    submittedAt: null,
    decidedAt: null,
    decidedByUserId: null,
    createdAt: '2026-10-03T08:00:00.000Z',
    updatedAt: '2026-10-03T08:00:00.000Z',
    ...overrides,
  };
}

function page(
  items: FinancialCheckRequestPage['items'],
  total?: number
): FinancialCheckRequestPage {
  return { items, total: total ?? items.length, page: 1, pageSize: 20 };
}

/** Mounts the real register inside the real provider and opens the socket. */
async function mountRegister(): Promise<FakeWebSocket> {
  await act(async () => {
    render(
      <RealtimeProvider>
        <CheckRequestListView />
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
  return fetchMock.mock.calls.length;
}

describe('request.status_changed -> check-request register re-reads without a reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    grant(['financial.check.read', 'financial.check.manage']);
    authMock.mockReturnValue({ isAuthenticated: true } as unknown as ReturnType<typeof useAuth>);
    fetchMock.mockResolvedValue(page([request()]));
  });

  it('re-reads the SAME window and paints the new state the frame only hinted at', async () => {
    const ws = await mountRegister();
    await screen.findByTestId('financial-check-status-0');
    const readsBefore = reads();
    const summaryReadsBefore = (fetchFinancialCheckRegisterSummary as jest.Mock).mock.calls.length;

    // The decision is committed backend-side; the frame carries the transition,
    // never the row — so the new status can only come from the authorized read.
    fetchMock.mockResolvedValue(page([request({ status: 2 })]));
    await deliver(ws, 'request.status_changed', { id: 'req-1', kind: 'check-request', status: 2 });

    await waitFor(() => expect(screen.getByTestId('financial-check-status-2')).toBeInTheDocument());
    expect(screen.queryByTestId('financial-check-status-0')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 20,
      search: '',
      status: undefined,
    });
    expect(reads()).toBe(readsBefore + 1);
    expect(fetchFinancialCheckRegisterSummary).toHaveBeenCalledTimes(summaryReadsBefore + 1);
    // The register updated itself; no page-level refresh path was taken.
    expect(mockRouterRefresh).not.toHaveBeenCalled();
    expect(screen.getByTestId('financial-check-link-req-1')).toHaveAttribute(
      'href',
      '/home/financial/check-requests/req-1'
    );
  });

  it('keeps the applied status filter while re-reading through it', async () => {
    const ws = await mountRegister();
    await screen.findByTestId('financial-check-list-table');

    await userEvent.click(screen.getByTestId('financial-check-status-filter'));
    await userEvent.click(screen.getByTestId('financial-check-status-filter-option-2'));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 2, page: 1 }))
    );
    const readsBefore = reads();

    fetchMock.mockResolvedValue(
      page([request({ id: 'req-9', title: 'چک در انتظار مدیر', status: 2 })])
    );
    await deliver(ws, 'request.status_changed', { id: 'req-9', kind: 'check-request', status: 2 });

    expect(await screen.findByText('چک در انتظار مدیر')).toBeInTheDocument();
    // Same filter, new page of truth: a remount would have dropped back to «همه».
    expect(fetchMock).toHaveBeenLastCalledWith({
      page: 1,
      pageSize: 20,
      search: '',
      status: 2,
    });
    expect(reads()).toBe(readsBefore + 1);
  });

  it('re-reads the CURRENT page window instead of resetting to page one', async () => {
    fetchMock.mockResolvedValue(page([request({ id: 'req-1' })], 40));
    const ws = await mountRegister();
    await screen.findByTestId('financial-check-list-table');

    fetchMock.mockResolvedValue(page([request({ id: 'req-2', title: 'صفحه دوم' })], 40));
    await userEvent.click(screen.getByTestId('financial-pagination-next'));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    );
    const readsBefore = reads();

    await deliver(ws, 'request.status_changed', { id: 'req-2', kind: 'check-request', status: 1 });

    expect(fetchMock).toHaveBeenLastCalledWith({
      page: 2,
      pageSize: 20,
      search: '',
      status: undefined,
    });
    expect(reads()).toBe(readsBefore + 1);
  });

  it('turns no frame into a read without financial.check.read', async () => {
    // The WRITE grant alone: the register is a closed door, and a live frame must
    // not become the side channel that opens it.
    grant(['financial.check.manage']);
    const ws = await mountRegister();

    expect(await screen.findByText('شما به این بخش دسترسی ندارید.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    await deliver(ws, 'request.status_changed', { id: 'req-1', kind: 'check-request', status: 1 });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryAllByTestId('financial-check-row')).toHaveLength(0);
    expect(screen.queryByTestId('financial-check-list-table')).not.toBeInTheDocument();
  });

  it('dedupes a replayed frame — a second transition on the same row is a new fact', async () => {
    const ws = await mountRegister();
    await screen.findByTestId('financial-check-list-table');
    const readsBefore = reads();

    // Same transition twice: one replay key, one read.
    await deliver(
      ws,
      'request.status_changed',
      { id: 'req-1', kind: 'check-request', status: 1 },
      2
    );
    expect(reads()).toBe(readsBefore + 1);

    // A LATER transition on the same row is a different fact and is delivered.
    await deliver(ws, 'request.status_changed', { id: 'req-1', kind: 'check-request', status: 2 });
    expect(reads()).toBe(readsBefore + 2);
  });

  it('a 403 keeps the forbidden surface — a frame can never render a row', async () => {
    // The SERVER's own refusal text, so the assertion proves the 403 branch was
    // taken (the client-side gate prints a different sentence) and that the
    // surface shows what the authorized endpoint actually returned.
    fetchMock.mockRejectedValue(new CoreApiError('دفتر چک برای این سازمان فعال نیست.', 403));
    const ws = await mountRegister();

    expect(await screen.findByText('دفتر چک برای این سازمان فعال نیست.')).toBeInTheDocument();
    const readsBefore = reads();

    await deliver(ws, 'request.status_changed', { id: 'req-1', kind: 'check-request', status: 1 });

    // It re-reads through the SAME authorized endpoint and is refused again: the
    // frame carries no record, so nothing can leak past the permission edge.
    expect(reads()).toBe(readsBefore + 1);
    expect(await screen.findByText('دفتر چک برای این سازمان فعال نیست.')).toBeInTheDocument();
    expect(screen.queryAllByTestId('financial-check-row')).toHaveLength(0);
    expect(screen.queryByTestId('financial-check-list-table')).not.toBeInTheDocument();
  });
});
