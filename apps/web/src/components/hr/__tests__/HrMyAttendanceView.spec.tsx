import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HrMyAttendanceView } from '../HrMyAttendanceView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import { fetchMyHrAttendance, fetchMyHrLeaveBalance, fetchMyHrLeaveRequests } from '@/lib/hr-api';
import { fetchMyMissions } from '@/lib/hr-mission-api';
import { getCalendarToday } from '@/lib/calendar-api';
import { attendance } from './hr-fixtures';

jest.mock('@/components/core/useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchMyHrAttendance: jest.fn(),
  fetchMyHrLeaveRequests: jest.fn(),
  fetchMyHrLeaveBalance: jest.fn(),
}));
jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchMyMissions: jest.fn(),
}));
jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(),
}));
const permissionsMock = jest.mocked(useCorePermissions);
const apiMock = jest.mocked(fetchMyHrAttendance);
function grant(permissions: string[], isLoading = false) {
  permissionsMock.mockReturnValue({
    permissions,
    isLoading,
    roles: [],
    highestRole: null,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}
function selfPage(items = [attendance()], overrides = {}) {
  return {
    linked: true,
    employees: [{ id: 'emp-1', employeeCode: 'E-1042', status: 'ACTIVE' }],
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
    today: { dateKey: '1405/07/01', rows: [] },
    summary: {
      recordedDays: items.length,
      closedDays: items.filter((r) => r.clockOut).length,
      openDays: items.filter((r) => !r.clockOut).length,
      manualCorrections: 0,
      totalWorkedMinutes: 540,
      avgWorkedMinutes: 540,
    },
    monthly: [{ monthKey: '1405/06', days: items.length, workedMinutes: 540 }],
    ...overrides,
  };
}
describe('HrMyAttendanceView — attendance only', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    apiMock.mockReset();
    grant(['hr.attendance.read.self', 'hr.leave.read.self', 'hr.mission.read.self']);
    apiMock.mockResolvedValue(selfPage());
    jest
      .mocked(getCalendarToday)
      .mockResolvedValue({
        date: '1405/07/01',
        jy: 1405,
        jm: 7,
        jd: 1,
        monthName: 'مهر',
        weekdayName: 'جمعه',
        weekday: 6,
      });
  });
  it('calls only attendance without identity fields, even when all self permissions are held', async () => {
    render(<HrMyAttendanceView />);
    await screen.findByTestId(`hr-my-attendance-row-${attendance().id}`);
    const sent = apiMock.mock.calls[0][0];
    for (const field of ['employeeId', 'userId', 'tenantId', 'search'])
      expect(sent).not.toHaveProperty(field);
    expect(sent?.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sent?.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    await userEvent.click(screen.getByTestId('hr-my-attendance-tab-analytics'));
    expect(await screen.findByTestId('hr-my-att-avg')).toHaveTextContent('۹:۰۰');
    expect(screen.getByTestId('hr-my-att-monthly')).toBeInTheDocument();
    expect(fetchMyHrLeaveRequests).not.toHaveBeenCalled();
    expect(fetchMyHrLeaveBalance).not.toHaveBeenCalled();
    expect(fetchMyMissions).not.toHaveBeenCalled();
  });
  it('renders factual rows and correction reasons', async () => {
    apiMock.mockResolvedValue(
      selfPage([
        attendance({
          id: 'manual',
          source: 'MANUAL',
          reason: 'فراموشی ثبت ورود یا خروج',
          clockOut: null,
        }),
      ])
    );
    render(<HrMyAttendanceView />);
    await screen.findByTestId('hr-my-attendance-row-manual');
    expect(screen.getByText('فراموشی ثبت ورود یا خروج')).toBeInTheDocument();
    expect(screen.getByText('اصلاح‌شده')).toBeInTheDocument();
  });
  it('renders live status from the server today block', async () => {
    apiMock.mockResolvedValue(
      selfPage([attendance()], {
        today: { dateKey: '1405/07/01', rows: [attendance({ clockOut: null })] },
      })
    );
    render(<HrMyAttendanceView />);
    await screen.findByTestId('hr-my-att-today-in');
    expect(screen.getByText('حاضر — روز باز')).toBeInTheDocument();
  });
  it('distinguishes an unlinked employee', async () => {
    apiMock.mockResolvedValue(selfPage([], { linked: false, employees: [] }));
    render(<HrMyAttendanceView />);
    await screen.findByTestId('hr-my-attendance-unlinked');
  });
  it('does not fetch without attendance permission or while permissions load', async () => {
    grant(['hr.leave.read.self']);
    const { rerender } = render(<HrMyAttendanceView />);
    expect(screen.getByText(/دسترسی به حضور و غیاب شخصی/)).toBeInTheDocument();
    grant(['hr.attendance.read.self'], true);
    rerender(<HrMyAttendanceView />);
    await act(async () => {});
    expect(apiMock).not.toHaveBeenCalled();
  });
  it('retries an API failure', async () => {
    apiMock.mockRejectedValueOnce(new CoreApiError('boom', 500));
    render(<HrMyAttendanceView />);
    await userEvent.click(await screen.findByRole('button', { name: /تلاش دوباره/ }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledTimes(2));
  });
  it('shows multiple linked personnel files', async () => {
    apiMock.mockResolvedValue(
      selfPage([attendance()], {
        employees: [
          { id: '1', employeeCode: 'E-1042' },
          { id: '2', employeeCode: 'E-2050' },
        ],
      })
    );
    render(<HrMyAttendanceView />);
    expect(await screen.findByTestId('hr-my-attendance-multi-link')).toHaveTextContent('E-2050');
  });
  it('changes server-side date ranges with presets', async () => {
    render(<HrMyAttendanceView />);
    await screen.findByTestId(`hr-my-attendance-row-${attendance().id}`);
    await userEvent.click(screen.getByTestId('hr-my-attendance-preset-all'));
    await waitFor(() => expect(apiMock.mock.calls.at(-1)?.[0]?.from).toBeUndefined());
  });
});
