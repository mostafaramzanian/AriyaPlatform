import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

/** No document-level navigation may stand in for a re-read. */
const routerRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: jest.fn(() => ({ refresh: routerRefresh })) }));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(),
  getCalendarMonth: jest.fn(() => new Promise(() => {})),
}));

jest.mock('@/lib/hr-personnel-traffic-report-api', () => ({
  ...jest.requireActual('@/lib/hr-personnel-traffic-report-api'),
  fetchHrPersonnelTrafficReport: jest.fn(),
}));

import { HrPersonnelTrafficReportView } from '../HrPersonnelTrafficReportView';
import { RESYNC_STAGGER_MS, RealtimeProvider } from '@/components/providers/RealtimeProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { getCalendarToday } from '@/lib/calendar-api';
import {
  fetchHrPersonnelTrafficReport,
  type ReportingPersonnelTrafficPage,
} from '@/lib/hr-personnel-traffic-report-api';

/**
 * Phase 6.9 — the END-TO-END consumer proof for «گزارش تردد پرسنل».
 *
 * The chain died between the frame and the grid, so this suite pins every link
 * of it against the REAL `RealtimeProvider`: a real `request.status_changed`
 * frame with `kind: 'attendance'` — the exact payload `AttendanceService.fanout`
 * publishes to the employee's direct manager — must make the REAL view re-run
 * its authorized read of the SAME window and repaint the register, with NO
 * document reload.
 *
 * `useRealtimeVersion` is deliberately NOT mocked here: a mocked hook would only
 * prove that a number was passed around, which is precisely the assumption that
 * failed. The socket, the channel mapping, the version bump, the render, the
 * effect and the request are all real; only the API client and the perimeter
 * (auth/permissions/calendar) are stubbed.
 */

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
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

function latestSocket(): FakeWebSocket {
  const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  if (!socket) throw new Error('no socket constructed — the provider never connected');
  return socket;
}

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchMock = fetchHrPersonnelTrafficReport as jest.MockedFunction<
  typeof fetchHrPersonnelTrafficReport
>;
const todayMock = getCalendarToday as jest.MockedFunction<typeof getCalendarToday>;

/** 1405/06/27 — the SERVER's today: the day this report opens on. */
const TODAY = {
  date: '1405/06/27',
  jy: 1405,
  jm: 6,
  jd: 27,
  monthName: 'شهریور',
  weekdayName: 'پنجشنبه',
  weekday: 4,
};

/** One register row — the shape the API's eight-field whitelist returns. */
function row(overrides: Partial<ReportingPersonnelTrafficPage['items'][number]> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    employeeCode: 'E-1042',
    workDate: '2026-09-18',
    dateKey: '1405/06/27',
    clockIn: '2026-09-18T04:30:00.000Z',
    clockOut: '2026-09-18T13:00:00.000Z',
    source: 'DEVICE',
    reason: null,
    ...overrides,
  } as ReportingPersonnelTrafficPage['items'][number];
}

function page(items = [row()], total = items.length): ReportingPersonnelTrafficPage {
  return {
    items,
    total,
    page: 1,
    pageSize: 20,
    summary: {
      total,
      bySource: { DEVICE: items.length, MANUAL: 0 },
      openCount: items.filter((item) => item.clockOut === null).length,
    },
  };
}

/** Every read must ask the SAME authorized window — no window may drift. */
const WINDOW_QUERY = {
  page: 1,
  pageSize: 20,
  dateKey: TODAY.date,
  source: undefined,
  search: '',
};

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

beforeEach(() => {
  FakeWebSocket.instances = [];
  // @ts-expect-error — the provider takes the global constructor.
  globalThis.WebSocket = FakeWebSocket;
  jest.clearAllMocks();
  grant(['hr.attendance.read']);
  authMock.mockReturnValue({
    user: { userId: 'u-manager' },
    isLoading: false,
    error: null,
    isAuthenticated: true,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
  } as unknown as ReturnType<typeof useAuth>);
  todayMock.mockResolvedValue(TODAY);
  fetchMock.mockResolvedValue(page());
});

/** The REAL provider around the REAL view, with a socket the test can speak through. */
async function mounted() {
  await act(async () => {
    render(
      <RealtimeProvider>
        <HrPersonnelTrafficReportView />
      </RealtimeProvider>
    );
  });
  // connect() awaits the access token before it constructs the socket.
  await act(async () => {});
  const socket = latestSocket();
  // Opening bumps every channel once — the reconnect-resync contract — in TWO bounded waves
  // (Phase 7.24 / F-724-10), so every baseline below is «mount + both waves» reads, whatever
  // count that is. A wave landing mid-test would look like an extra, unexplained read.
  await act(async () => {
    socket.open();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RESYNC_STAGGER_MS + 10));
  });
  return socket;
}

describe('HrPersonnelTrafficReportView — an attendance frame repaints the grid', () => {
  it('re-reads the SAME window and repaints the register — no reload', async () => {
    const socket = await mounted();
    await screen.findByTestId('hr-personnel-traffic-report-table');

    const baseline = fetchMock.mock.calls.length;
    expect(baseline).toBeGreaterThanOrEqual(1);
    expect(fetchMock).toHaveBeenLastCalledWith(WINDOW_QUERY);
    expect(screen.getByText('E-1042')).toBeInTheDocument();

    // The employee clocks in from their OWN session and the manager's socket is
    // the fan-out target. This is the EXACT payload `AttendanceService.fanout`
    // emits — an id and a status, never the punch itself.
    fetchMock.mockResolvedValue(page([row({ employeeCode: 'E-7777' })]));
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-11111111',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    // ONE new read, of the window already on screen — the frame is a hint, the
    // authorized re-read is the refresh.
    expect(fetchMock.mock.calls.length).toBe(baseline + 1);
    expect(fetchMock).toHaveBeenLastCalledWith(WINDOW_QUERY);

    // …and the fresh answer is what the manager now sees, with no document reload.
    expect(await screen.findByText('E-7777')).toBeInTheDocument();
    expect(screen.queryByText('E-1042')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('keeps the operator in scope — a live refresh lands on the page being read', async () => {
    const user = userEvent.setup();
    // 21 rows means a second page EXISTS, so the register really asks for it.
    fetchMock.mockResolvedValue(page([row()], 21));
    const socket = await mounted();
    await screen.findByTestId('hr-personnel-traffic-report-table');

    // The operator has moved on to page 2 of the register.
    await user.click(screen.getByTestId('hr-personnel-traffic-report-pagination-next'));
    // The register follows the server: page 2 is its own query, so wait for the
    // request rather than for the (already rendered) pagination chip.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, dateKey: TODAY.date })
      )
    );

    const baseline = fetchMock.mock.calls.length;

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-22222222',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    // ONE new read, and the refetch is NOT a reset: same day, same page, same size.
    expect(fetchMock.mock.calls.length).toBe(baseline + 1);
    expect(fetchMock).toHaveBeenLastCalledWith({ ...WINDOW_QUERY, page: 2 });
  });

  it('refuses to turn a frame into a read without hr.attendance.read', async () => {
    grant([]);
    const socket = await mounted();

    expect(await screen.findByTestId('hr-personnel-traffic-report-view')).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-33333333',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    // A socket frame may not widen the gate the route itself enforces.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a replayed frame (same event id) does not double-read — dedupe is intact', async () => {
    const socket = await mounted();
    await screen.findByTestId('hr-personnel-traffic-report-table');
    const baseline = fetchMock.mock.calls.length;

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-44444444',
        kind: 'attendance',
        status: 'recorded',
      });
      // Identical frame, same id: the replay window must swallow the second copy.
      socket.emit('request.status_changed', {
        id: 'att-44444444',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    expect(fetchMock.mock.calls.length).toBe(baseline + 1);
  });
});

