import { act, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';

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
jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ refresh: routerRefresh })),
  usePathname: jest.fn(() => '/admin/hr'),
  useSearchParams: jest.fn(() => new URLSearchParams()),
}));

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(),
  getCalendarMonth: jest.fn(() => new Promise(() => {})),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrAttendance: jest.fn(),
  fetchMyHrAttendance: jest.fn(),
  fetchHrEmployees: jest.fn(),
  fetchMyLeaveApprovals: jest.fn(),
  fetchTeamLeaveRequests: jest.fn(),
  fetchMyHrLeaveRequests: jest.fn(),
  fetchMyHrLeaveBalance: jest.fn(),
}));

jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchPendingMissionApprovals: jest.fn(),
  fetchMissionApproval: jest.fn(),
  fetchTeamMissions: jest.fn(),
  fetchMyMissions: jest.fn(),
  fetchMissionOptionGroups: jest.fn(),
}));

import {
  HR_DEFAULT_PAGE_SIZE,
  fetchHrAttendance,
  fetchHrEmployees,
  fetchMyHrAttendance,
  fetchMyHrLeaveBalance,
  fetchMyHrLeaveRequests,
  fetchMyLeaveApprovals,
  fetchTeamLeaveRequests,
  type HrAttendance,
  type HrLeaveApprovalQueueItem,
  type HrLeaveRequest,
} from '@/lib/hr-api';
import {
  HR_MISSION_DEFAULT_PAGE_SIZE,
  fetchMyMissions,
  fetchPendingMissionApprovals,
  fetchTeamMissions,
  type HrMissionRequest,
} from '@/lib/hr-mission-api';
import { getCalendarToday } from '@/lib/calendar-api';
import { HrAttendanceView } from '../HrAttendanceView';
import { HrLeaveApprovalView } from '../HrLeaveApprovalView';
import { HrLeaveTeamView } from '../HrLeaveTeamView';
import { HrMissionApprovalView } from '../HrMissionApprovalView';
import { HrMissionTeamView } from '../HrMissionTeamView';
import { HrTrafficReportView } from '../HrTrafficReportView';
import { HrMyAttendanceView, HrSelfRequestsView } from '../HrMyAttendanceView';
import { RESYNC_STAGGER_MS, RealtimeProvider } from '@/components/providers/RealtimeProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { attendance, employee, leaveRequest, missionRequest, page } from './hr-fixtures';

/**
 * Phase 7.0 — the HR realtime CONSUMER matrix, one describe per ACTIVE view.
 *
 * Phase 6.9 proved the chain for `HrPersonnelTrafficReportView`; this suite proves it for
 * the rest of the HR surfaces whose audience is the fan-out's own audience. Every case
 * carries the SAME `request.status_changed` / `request.created` frames the services
 * publish (`attendance.service.ts:460`, `leave.service.ts:480/915`,
 * `leave-approval.service.ts:446`, `mission.service.ts:563/798`,
 * `mission-approval.service.ts:445`) through the REAL `RealtimeProvider` and a fake
 * socket, and then asserts FOUR things per view:
 *
 *   1. the initial authorized read happened (with the grant the route demands);
 *   2. the frame produced exactly ONE new read of the SAME arguments — the window, the
 *      page and the filters on screen are not reset by a hint;
 *   3. the new answer is what the operator now sees in the DOM;
 *   4. no document reload was used as a substitute for the re-read.
 *
 * `useRealtimeVersion` is deliberately NOT mocked: a mocked hook would only prove that a
 * number was passed around — the exact assumption that failed in phase 6.9. Only the API
 * clients and the perimeter (auth / permissions / calendar) are stubbed.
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
const attendanceMock = fetchHrAttendance as jest.MockedFunction<typeof fetchHrAttendance>;
const myAttendanceMock = fetchMyHrAttendance as jest.MockedFunction<typeof fetchMyHrAttendance>;
const employeesMock = fetchHrEmployees as jest.MockedFunction<typeof fetchHrEmployees>;
const leaveQueueMock = fetchMyLeaveApprovals as jest.MockedFunction<typeof fetchMyLeaveApprovals>;
const teamLeaveMock = fetchTeamLeaveRequests as jest.MockedFunction<
  typeof fetchTeamLeaveRequests
>;
const myLeaveMock = fetchMyHrLeaveRequests as jest.MockedFunction<typeof fetchMyHrLeaveRequests>;
const balanceMock = fetchMyHrLeaveBalance as jest.MockedFunction<typeof fetchMyHrLeaveBalance>;
const missionQueueMock = fetchPendingMissionApprovals as jest.MockedFunction<
  typeof fetchPendingMissionApprovals
>;
const teamMissionMock = fetchTeamMissions as jest.MockedFunction<typeof fetchTeamMissions>;
const myMissionMock = fetchMyMissions as jest.MockedFunction<typeof fetchMyMissions>;
const todayMock = getCalendarToday as jest.MockedFunction<typeof getCalendarToday>;

/** 1405/06/27 — the SERVER's today: the day both attendance surfaces open on. */
const TODAY = {
  date: '1405/06/27',
  jy: 1405,
  jm: 6,
  jd: 27,
  monthName: 'شهریور',
  weekdayName: 'جمعه',
  weekday: 6,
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

/** The REAL provider around ONE real view, with a socket the test can speak through. */
async function mounted(view: ReactElement) {
  await act(async () => {
    render(<RealtimeProvider>{view}</RealtimeProvider>);
  });
  // connect() awaits the access token before it constructs the socket.
  await act(async () => {});
  const socket = latestSocket();
  // Opening bumps EVERY channel once (the reconnect-resync contract) in TWO bounded waves
  // (Phase 7.24 / F-724-10), so each baseline below is taken after BOTH waves — whatever read
  // count that is. A wave arriving mid-test would look like an extra read.
  await act(async () => {
    socket.open();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RESYNC_STAGGER_MS + 10));
  });
  return socket;
}

/** One awaiting leave STEP, as `listAwaitingSteps` emits it. */
function queueItem(id: string, requestId: string): HrLeaveApprovalQueueItem {
  return {
    id,
    approvalInstanceId: 'inst-1',
    approvalStepDefinitionId: 'def-step-1',
    order: 1,
    status: 'ACTIVE',
    resolvedApproverEmployeeId: 'emp-mgr',
    resolutionReason: 'PRIMARY',
    resolutionSignal: null,
    decision: null,
    decidedByEmployeeId: null,
    decisionReason: null,
    decidedAt: null,
    ruleVersionLabel: 'v1',
    resolvedApproverEmployee: { id: 'emp-mgr', employeeCode: 'E-2001' },
    decidedByEmployee: null,
    approvalInstance: {
      id: 'inst-1',
      leaveRequestId: requestId,
      requestStartDate: '2026-09-20T00:00:00.000Z',
      requestEndDate: '2026-09-22T00:00:00.000Z',
      stepCount: 2,
    },
  };
}

function teamLeavePage(items: HrLeaveRequest[]): Awaited<ReturnType<typeof fetchTeamLeaveRequests>> {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: HR_DEFAULT_PAGE_SIZE,
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042' }],
    hasDirectReports: true,
  };
}

function teamMissionPage(items: HrMissionRequest[]): Awaited<ReturnType<typeof fetchTeamMissions>> {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: HR_MISSION_DEFAULT_PAGE_SIZE,
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042' }],
    hasDirectReports: true,
  };
}

function myMissionPage(items: HrMissionRequest[]): Awaited<ReturnType<typeof fetchMyMissions>> {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042' }],
  };
}

function emptyBalancePage(): Awaited<ReturnType<typeof fetchMyHrLeaveBalance>> {
  return {
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042' }],
    balances: [],
  };
}

function myAttendancePage(
  items: HrAttendance[]
): Awaited<ReturnType<typeof fetchMyHrAttendance>> {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: HR_DEFAULT_PAGE_SIZE,
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042', status: 'ACTIVE' }],
    today: { dateKey: TODAY.date, rows: items },
    summary: {
      recordedDays: items.length,
      closedDays: 0,
      openDays: 1,
      manualCorrections: 0,
      totalWorkedMinutes: 0,
      avgWorkedMinutes: 0,
    },
    monthly: [{ monthKey: '1405/06', days: items.length, workedMinutes: 0 }],
  };
}

function myLeavePage(items: HrLeaveRequest[]): Awaited<ReturnType<typeof fetchMyHrLeaveRequests>> {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042' }],
  };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  // @ts-expect-error — the provider takes the global constructor.
  globalThis.WebSocket = FakeWebSocket;
  jest.clearAllMocks();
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
});

describe('HrAttendanceView (/admin/hr/attendance) — a frame repaints the register', () => {
  beforeEach(() => {
    employeesMock.mockResolvedValue(page([employee()]));
    attendanceMock.mockResolvedValue(page([attendance()], 1));
  });

  it('re-reads the SAME window and repaints the register — no reload', async () => {
    grant(['hr.attendance.read', 'hr.employees.read']);
    const socket = await mounted(<HrAttendanceView />);
    await screen.findByTestId('hr-attendance-table');

    const baseline = attendanceMock.mock.calls.length;
    const windowQuery = attendanceMock.mock.calls[0][0];
    expect(baseline).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('hr-attendance-row-att-1')).toBeInTheDocument();

    // The employee punches from their OWN session; the frame lands on the manager — the
    // exact payload `AttendanceService.fanout` publishes: an id and a status, no punch.
    attendanceMock.mockResolvedValue(
      page([attendance({ id: 'att-2', employee: { id: 'emp-2', employeeCode: 'E-7777' } })], 1)
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'punch-1',
        kind: 'attendance',
        status: 'closed',
      });
    });
    await act(async () => {});

    expect(attendanceMock.mock.calls.length).toBe(baseline + 1);
    expect(attendanceMock).toHaveBeenLastCalledWith(windowQuery);
    expect(await screen.findByTestId('hr-attendance-row-att-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-attendance-row-att-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.attendance.read', async () => {
    grant([]);
    const socket = await mounted(<HrAttendanceView />);
    expect(await screen.findByText(/hr\.attendance\.read/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'punch-2',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    // A socket frame may not widen the gate the route itself enforces.
    expect(attendanceMock).not.toHaveBeenCalled();
    expect(employeesMock).not.toHaveBeenCalled();
  });
});

describe('HrLeaveApprovalView (/admin/hr/leave?tab=approvals) — the queue refreshes itself', () => {
  it('re-reads the queue and repaints it on a routed request — no reload', async () => {
    grant(['hr.leave.approve']);
    leaveQueueMock.mockResolvedValue([queueItem('step-1', 'lr-1')]);
    const socket = await mounted(<HrLeaveApprovalView />);
    await screen.findByTestId('hr-leave-approval-queue');

    const baseline = leaveQueueMock.mock.calls.length;
    expect(screen.getByTestId('hr-leave-approval-row-step-1')).toBeInTheDocument();

    // `LeaveService.create` published this to the ROUTED manager; the queue is that
    // manager's surface, so the step it must decide appears without a manual reload.
    leaveQueueMock.mockResolvedValue([queueItem('step-2', 'lr-2')]);
    await act(async () => {
      socket.emit('request.created', { id: 'leave-routed-1', kind: 'leave', status: 'PENDING' });
    });
    await act(async () => {});

    expect(leaveQueueMock.mock.calls.length).toBe(baseline + 1);
    // The queue takes NO argument: the server resolves it from the actor, and a frame may
    // not turn it into a search.
    expect(leaveQueueMock).toHaveBeenLastCalledWith();
    expect(await screen.findByTestId('hr-leave-approval-row-step-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-approval-row-step-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.leave.approve', async () => {
    grant([]);
    const socket = await mounted(<HrLeaveApprovalView />);
    expect(await screen.findByText(/hr\.leave\.approve/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'leave-routed-2',
        kind: 'leave',
        status: 'PENDING',
      });
    });
    await act(async () => {});

    expect(leaveQueueMock).not.toHaveBeenCalled();
  });
});

describe('HrLeaveTeamView (/admin/hr/leave?tab=team) — the reporting line refreshes itself', () => {
  it('re-reads the same page of the team register — no reload', async () => {
    grant(['hr.leave.read.team']);
    teamLeaveMock.mockResolvedValue(teamLeavePage([leaveRequest()]));
    const socket = await mounted(<HrLeaveTeamView />);
    await screen.findByTestId('hr-leave-team-table');

    const baseline = teamLeaveMock.mock.calls.length;
    const windowQuery = teamLeaveMock.mock.calls[0][0];
    expect(screen.getByTestId('hr-leave-team-row-lr-1')).toBeInTheDocument();

    teamLeaveMock.mockResolvedValue(
      teamLeavePage([leaveRequest({ id: 'lr-2', status: 'APPROVED' })])
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'leave-team-1',
        kind: 'leave',
        status: 'APPROVED',
      });
    });
    await act(async () => {});

    expect(teamLeaveMock.mock.calls.length).toBe(baseline + 1);
    expect(teamLeaveMock).toHaveBeenLastCalledWith(windowQuery);
    expect(await screen.findByTestId('hr-leave-team-row-lr-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-leave-team-row-lr-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.leave.read.team', async () => {
    grant([]);
    const socket = await mounted(<HrLeaveTeamView />);
    expect(await screen.findByText(/hr\.leave\.read\.team/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.created', { id: 'leave-team-2', kind: 'leave', status: 'PENDING' });
    });
    await act(async () => {});

    expect(teamLeaveMock).not.toHaveBeenCalled();
  });
});

describe('HrMissionApprovalView (/admin/hr/missions?tab=approvals) — the queue refreshes itself', () => {
  it('re-reads the queue and repaints it on a submitted mission — no reload', async () => {
    grant(['hr.mission.approve']);
    missionQueueMock.mockResolvedValue([missionRequest({ status: 'IN_APPROVAL' })]);
    const socket = await mounted(<HrMissionApprovalView />);
    await screen.findByTestId('hr-mission-approval-queue');

    const baseline = missionQueueMock.mock.calls.length;
    expect(screen.getByTestId('hr-mission-approval-row-mis-1')).toBeInTheDocument();

    // `MissionService.submit` published this to the routed approvers.
    missionQueueMock.mockResolvedValue([
      missionRequest({ id: 'mis-2', status: 'IN_APPROVAL', destination: 'کارخانه' }),
    ]);
    await act(async () => {
      socket.emit('request.created', {
        id: 'mission-routed-1',
        kind: 'mission',
        status: 'IN_APPROVAL',
      });
    });
    await act(async () => {});

    expect(missionQueueMock.mock.calls.length).toBe(baseline + 1);
    expect(missionQueueMock).toHaveBeenLastCalledWith();
    expect(await screen.findByTestId('hr-mission-approval-row-mis-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-mission-approval-row-mis-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.mission.approve', async () => {
    grant([]);
    const socket = await mounted(<HrMissionApprovalView />);
    expect(await screen.findByText(/hr\.mission\.approve/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.created', {
        id: 'mission-routed-2',
        kind: 'mission',
        status: 'IN_APPROVAL',
      });
    });
    await act(async () => {});

    expect(missionQueueMock).not.toHaveBeenCalled();
  });
});

describe('HrTrafficReportView (/admin/hr/traffic-report) — the same frame repaints it', () => {

  beforeEach(() => {
    employeesMock.mockResolvedValue(page([employee()]));
    attendanceMock.mockResolvedValue(page([attendance()], 1));
  });

  it('re-reads the SAME window and repaints the report — no reload', async () => {
    grant(['hr.attendance.read', 'hr.employees.read']);
    const socket = await mounted(<HrTrafficReportView />);
    await screen.findByTestId('hr-traffic-table');

    const baseline = attendanceMock.mock.calls.length;
    const windowQuery = attendanceMock.mock.calls[0][0];
    expect(windowQuery).toEqual(expect.objectContaining({ dateKey: TODAY.date }));
    expect(screen.getByTestId('hr-traffic-row-att-1')).toBeInTheDocument();

    attendanceMock.mockResolvedValue(
      page([attendance({ id: 'att-2', employee: { id: 'emp-2', employeeCode: 'E-7777' } })], 1)
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'punch-3',
        kind: 'attendance',
        status: 'adjusted',
      });
    });
    await act(async () => {});

    expect(attendanceMock.mock.calls.length).toBe(baseline + 1);
    expect(attendanceMock).toHaveBeenLastCalledWith(windowQuery);
    expect(await screen.findByTestId('hr-traffic-row-att-2')).toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.attendance.read', async () => {
    grant([]);
    const socket = await mounted(<HrTrafficReportView />);
    expect(await screen.findByText(/hr\.attendance\.read/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'punch-4',
        kind: 'attendance',
        status: 'recorded',
      });
    });
    await act(async () => {});

    expect(attendanceMock).not.toHaveBeenCalled();
  });
});

describe('HrMissionTeamView (/admin/hr/missions?tab=team) — the reporting line refreshes itself', () => {
  it('re-reads the same page of the team missions — no reload', async () => {
    grant(['hr.mission.read.team']);
    teamMissionMock.mockResolvedValue(teamMissionPage([missionRequest()]));
    const socket = await mounted(<HrMissionTeamView />);
    await screen.findByTestId('hr-mission-team-table');

    const baseline = teamMissionMock.mock.calls.length;
    const windowQuery = teamMissionMock.mock.calls[0][0];
    expect(screen.getByTestId('hr-mission-team-row-mis-1')).toBeInTheDocument();

    teamMissionMock.mockResolvedValue(
      teamMissionPage([missionRequest({ id: 'mis-2', status: 'APPROVED' })])
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'mission-team-1',
        kind: 'mission',
        status: 'APPROVED',
      });
    });
    await act(async () => {});

    expect(teamMissionMock.mock.calls.length).toBe(baseline + 1);
    expect(teamMissionMock).toHaveBeenLastCalledWith(windowQuery);
    expect(await screen.findByTestId('hr-mission-team-row-mis-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-mission-team-row-mis-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.mission.read.team', async () => {
    grant([]);
    const socket = await mounted(<HrMissionTeamView />);
    expect(await screen.findByText(/hr\.mission\.read\.team/)).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.created', {
        id: 'mission-team-2',
        kind: 'mission',
        status: 'IN_APPROVAL',
      });
    });
    await act(async () => {});

    expect(teamMissionMock).not.toHaveBeenCalled();
  });
});

describe('HrSelfRequestsView (my leave tab) — a decision on MY request repaints it', () => {
  it('re-reads the list AND the quota on one decision frame — no reload', async () => {
    grant(['hr.leave.read.self']);
    myLeaveMock.mockResolvedValue(myLeavePage([leaveRequest()]));
    balanceMock.mockResolvedValue(emptyBalancePage());
    const socket = await mounted(<HrSelfRequestsView domain="leave" />);
    await screen.findByTestId('hr-my-leave-section');

    const baselineList = myLeaveMock.mock.calls.length;
    const baselineBalance = balanceMock.mock.calls.length;
    const windowQuery = myLeaveMock.mock.calls[0][0];
    expect(screen.getByTestId('hr-my-leave-row-lr-1')).toBeInTheDocument();

    myLeaveMock.mockResolvedValue(
      myLeavePage([leaveRequest({ id: 'lr-2', status: 'APPROVED' })])
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'leave-decided-1',
        kind: 'leave',
        status: 'APPROVED',
      });
    });
    await act(async () => {});

    expect(myLeaveMock.mock.calls.length).toBe(baselineList + 1);
    // Read with the filters the employee chose — a hint may not reset them.
    expect(myLeaveMock).toHaveBeenLastCalledWith(windowQuery);
    // A decision CONSUMES quota: one frame, both reads, so a fresh status can never sit
    // beside a stale balance.
    expect(balanceMock.mock.calls.length).toBe(baselineBalance + 1);
    expect(await screen.findByTestId('hr-my-leave-row-lr-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-my-leave-row-lr-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('renders forbidden and reads nothing without hr.leave.read.self', async () => {
    grant(['hr.mission.read.self']);
    const socket = await mounted(<HrSelfRequestsView domain="leave" />);
    expect(await screen.findByTestId('core-forbidden')).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'leave-decided-2',
        kind: 'leave',
        status: 'APPROVED',
      });
    });
    await act(async () => {});

    expect(myLeaveMock).not.toHaveBeenCalled();
    expect(balanceMock).not.toHaveBeenCalled();
  });
});

describe('HrSelfRequestsView (my missions tab) — an approval repaints my mission', () => {
  it('re-reads MY missions on one status frame — no reload', async () => {
    grant(['hr.mission.read.self']);
    myMissionMock.mockResolvedValue(myMissionPage([missionRequest()]));
    const socket = await mounted(<HrSelfRequestsView domain="mission" />);
    await screen.findByTestId('hr-my-missions-section');

    const baseline = myMissionMock.mock.calls.length;
    const windowQuery = myMissionMock.mock.calls[0][0];
    expect(screen.getByTestId('hr-my-mission-row-mis-1')).toBeInTheDocument();

    myMissionMock.mockResolvedValue(
      myMissionPage([missionRequest({ id: 'mis-2', status: 'APPROVED' })])
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'mission-decided-1',
        kind: 'mission',
        status: 'APPROVED',
      });
    });
    await act(async () => {});

    expect(myMissionMock.mock.calls.length).toBe(baseline + 1);
    expect(myMissionMock).toHaveBeenLastCalledWith(windowQuery);
    expect(await screen.findByTestId('hr-my-mission-row-mis-2')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-my-mission-row-mis-1')).not.toBeInTheDocument();
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('renders forbidden and reads nothing without hr.mission.read.self', async () => {
    grant(['hr.leave.read.self']);
    const socket = await mounted(<HrSelfRequestsView domain="mission" />);
    expect(await screen.findByTestId('core-forbidden')).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.created', {
        id: 'mission-decided-2',
        kind: 'mission',
        status: 'IN_APPROVAL',
      });
    });
    await act(async () => {});

    expect(myMissionMock).not.toHaveBeenCalled();
  });
});

describe('HrMyAttendanceView (my punches) — another session converges on the punch', () => {
  it('re-reads MY register once and repaints the closed day — no reload', async () => {
    grant(['hr.attendance.read.self']);
    // The day as it stood: OPEN, no clock-out — the answer this screen was left on.
    myAttendanceMock.mockResolvedValue(myAttendancePage([attendance({ clockOut: null })]));
    const socket = await mounted(<HrMyAttendanceView />);
    const row = await screen.findByTestId('hr-my-attendance-row-att-1');
    expect(row.textContent).toContain('باز');

    const baseline = myAttendanceMock.mock.calls.length;
    const windowQuery = myAttendanceMock.mock.calls[0][0];

    // The SAME day after the clock-out SOME OTHER session performed: the frame the
    // subject's own login is now an addressee of (`AttendanceService.fanout`, Phase 7.1).
    myAttendanceMock.mockResolvedValue(
      myAttendancePage([attendance({ clockOut: '2026-09-18T17:00:00+03:30' })])
    );
    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-1',
        kind: 'attendance',
        status: 'closed',
      });
    });
    await act(async () => {});

    // EXACTLY ONE new read, of the SAME window on screen — a hint never resets the filter.
    expect(myAttendanceMock.mock.calls.length).toBe(baseline + 1);
    expect(myAttendanceMock).toHaveBeenLastCalledWith(windowQuery);
    // The operator now sees the CLOSED day: the open marker is gone and the punch's own
    // clock-out instant is on the row.
    const after = screen.getByTestId('hr-my-attendance-row-att-1');
    expect(after.textContent).not.toContain('باز');
    expect(after.textContent).toContain('۱۷:۰۰');
    expect(routerRefresh).not.toHaveBeenCalled();
  });

  it('refuses to turn a frame into a read without hr.attendance.read.self', async () => {
    grant(['hr.leave.read.self']);
    const socket = await mounted(<HrMyAttendanceView />);
    expect(await screen.findByTestId('core-forbidden')).toBeInTheDocument();

    await act(async () => {
      socket.emit('request.status_changed', {
        id: 'att-1',
        kind: 'attendance',
        status: 'closed',
      });
    });
    await act(async () => {});

    expect(myAttendanceMock).not.toHaveBeenCalled();
  });
});
