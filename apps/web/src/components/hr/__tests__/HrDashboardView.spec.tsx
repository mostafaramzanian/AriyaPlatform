import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { HrDashboardView } from '../HrDashboardView';
import { CoreApiError } from '@/lib/core-http';
import {
  downloadHrEmployeesXlsx,
  fetchHrAttendance,
  fetchHrEmployeeSummary,
  fetchHrEmployees,
  fetchHrLeaveRequests,
  fetchHrOrganizationSummary,
} from '@/lib/hr-api';
import { fetchMissionApprovalsPendingCount } from '@/lib/hr-mission-pending-count';
import { getCalendarToday } from '@/lib/calendar-api';
import { attendance, employee, leaveRequest, page, summary } from './hr-fixtures';

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchHrAttendance: jest.fn(),
  fetchHrEmployeeSummary: jest.fn(),
  fetchHrEmployees: jest.fn(),
  fetchHrLeaveRequests: jest.fn(),
  fetchHrOrganizationSummary: jest.fn(),
  downloadHrEmployeesXlsx: jest.fn(),
}));

jest.mock('@/lib/hr-mission-pending-count', () => ({
  fetchMissionApprovalsPendingCount: jest.fn(),
}));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(),
}));

const summaryMock = fetchHrOrganizationSummary as jest.MockedFunction<
  typeof fetchHrOrganizationSummary
>;
const empSummaryMock = fetchHrEmployeeSummary as jest.MockedFunction<
  typeof fetchHrEmployeeSummary
>;
const employeesMock = fetchHrEmployees as jest.MockedFunction<typeof fetchHrEmployees>;
const attendanceMock = fetchHrAttendance as jest.MockedFunction<typeof fetchHrAttendance>;
const leavesMock = fetchHrLeaveRequests as jest.MockedFunction<typeof fetchHrLeaveRequests>;
const missionsMock = fetchMissionApprovalsPendingCount as jest.MockedFunction<
  typeof fetchMissionApprovalsPendingCount
>;
const todayMock = getCalendarToday as jest.MockedFunction<typeof getCalendarToday>;
const xlsxMock = downloadHrEmployeesXlsx as jest.MockedFunction<typeof downloadHrEmployeesXlsx>;

const fa = (value: number) => value.toLocaleString('fa-IR');

const TODAY = {
  date: '1405/07/30',
  jy: 1405,
  jm: 7,
  jd: 30,
  monthName: 'مهر',
  weekdayName: 'جمعه',
  weekday: 6,
};

function empSummary(overrides = {}) {
  return {
    total: 12,
    active: 11,
    linkedAccounts: 8,
    missingAccounts: 3,
    withoutAssignment: 1,
    hiredLast90Days: 2,
    monthlyHires: [0, 1, 0, 0, 0, 1],
    units: 4,
    activeUnits: 3,
    positions: 7,
    activePositions: 6,
    ...overrides,
  };
}

/** Arms every read with its ordinary resolved shape; specs override before render. */
function armAll() {
  summaryMock.mockResolvedValue(summary());
  empSummaryMock.mockResolvedValue(empSummary());
  employeesMock.mockResolvedValue(page([employee()], 12));
  attendanceMock.mockResolvedValue(page([attendance()]));
  leavesMock.mockResolvedValue(page([leaveRequest()], 2));
  missionsMock.mockResolvedValue(0);
  todayMock.mockResolvedValue(TODAY);
  xlsxMock.mockResolvedValue(new Blob(['x']));
}

describe('HrDashboardView', () => {
  beforeEach(() => {
    armAll();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('holds the screen in an accessible loading state until the reads settle', () => {
    summaryMock.mockReturnValue(new Promise(() => undefined));

    render(<HrDashboardView />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('hr-dashboard')).not.toBeInTheDocument();
  });

  it('shows the counts the SERVER computed, not arithmetic over the returned page', async () => {
    summaryMock.mockResolvedValue(
      summary({ employees: 137, units: 9, activeUnits: 7, positions: 41 }),
    );
    employeesMock.mockResolvedValue(page([employee()], 137));

    render(<HrDashboardView />);

    expect(await screen.findByTestId('hr-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('hr-count-employees')).toHaveTextContent(fa(137));
    expect(screen.getByTestId('hr-count-units')).toHaveTextContent(fa(9));
    expect(screen.getByTestId('hr-count-active-units')).toHaveTextContent(fa(7));
    expect(screen.getByTestId('hr-count-positions')).toHaveTextContent(fa(41));
    // One rendered row out of 137 — the totals provably came from the summary routes.
    expect(screen.getAllByTestId(/^hr-dashboard-employee-/)).toHaveLength(1);
  });

  it('sums leave + mission pending counts into the کارتابل KPI', async () => {
    leavesMock.mockResolvedValue(page([leaveRequest()], 4));
    missionsMock.mockResolvedValue(2);

    render(<HrDashboardView />);

    await screen.findByTestId('hr-dashboard');
    expect(screen.getByTestId('hr-count-pending')).toHaveTextContent(fa(6));
    expect(screen.getByText('۴ مرخصی · ۲ مأموریت')).toBeInTheDocument();
    expect(leavesMock).toHaveBeenCalledWith({ status: 'PENDING', pageSize: 1 });
  });

  it('computes today presence from real attendance rows over active employees', async () => {
    summaryMock.mockResolvedValue(summary({ activeEmployees: 10 }));
    attendanceMock.mockResolvedValue(
      page([
        attendance({ employeeId: 'e1' }),
        attendance({ employeeId: 'e2' }),
        // A second punch for the same person counts once.
        attendance({ id: 'att-2', employeeId: 'e2' }),
      ]),
    );

    render(<HrDashboardView />);

    await screen.findByTestId('hr-dashboard');
    await waitFor(() =>
      expect(screen.getByTestId('hr-count-attendance')).toHaveTextContent('۲۰٪'),
    );
    expect(attendanceMock).toHaveBeenCalledWith({ dateKey: '1405/07/30', pageSize: 100 });
  });

  it('refetches the register with a month range when «این ماه» is picked', async () => {
    render(<HrDashboardView />);
    await screen.findByTestId('hr-dashboard');

    await userEvent.click(screen.getByTestId('hr-window-month'));

    await waitFor(() =>
      expect(attendanceMock).toHaveBeenCalledWith({
        from: '2026-09-23',
        to: '2026-10-22',
        pageSize: 100,
      }),
    );
  });

  it('refetches the register with a year-to-date range when «سال جاری» is picked', async () => {
    render(<HrDashboardView />);
    await screen.findByTestId('hr-dashboard');

    await userEvent.click(screen.getByTestId('hr-window-year'));

    await waitFor(() =>
      expect(attendanceMock).toHaveBeenCalledWith({
        from: '2026-03-21',
        to: '2026-10-22',
        pageSize: 100,
      }),
    );
  });

  it('points the five module cards at the real HR routes', async () => {
    render(<HrDashboardView />);
    await screen.findByTestId('hr-dashboard');

    expect(screen.getByTestId('hr-area-employees')).toHaveAttribute('href', '/admin/hr/employees');
    expect(screen.getByTestId('hr-area-organization')).toHaveAttribute(
      'href',
      '/admin/hr/organization',
    );
    expect(screen.getByTestId('hr-area-positions')).toHaveAttribute('href', '/admin/hr/positions');
    expect(screen.getByTestId('hr-area-attendance')).toHaveAttribute('href', '/admin/hr/attendance');
    expect(screen.getByTestId('hr-area-leave')).toHaveAttribute('href', '/admin/hr/leave');
  });

  it('renders account state per row and links each file to its detail route', async () => {
    employeesMock.mockResolvedValue(
      page([
        employee({ id: 'emp-9', employeeCode: 'E-9', userId: 'user-9' }),
        employee({ id: 'emp-10', employeeCode: 'E-10', userId: null }),
      ]),
    );

    render(<HrDashboardView />);

    await screen.findByTestId('hr-dashboard');
    expect(screen.getByTestId('hr-dashboard-employee-E-9')).toBeInTheDocument();
    expect(screen.getByText('دارای حساب کاربری')).toBeInTheDocument();
    expect(screen.getByText('بدون حساب کاربری')).toBeInTheDocument();
    const nameLinks = screen.getAllByRole('link', { name: /بهار نوری/ });
    expect(nameLinks[0]).toHaveAttribute('href', '/admin/hr/employees/emp-9');
  });

  it('points «ثبت پرونده جدید» at the directory with the create form armed', async () => {
    render(<HrDashboardView />);
    await screen.findByTestId('hr-dashboard');

    expect(screen.getByTestId('hr-new-employee')).toHaveAttribute(
      'href',
      '/admin/hr/employees?new=1',
    );
  });

  it('downloads the employees workbook through the export action', async () => {
    const createUrl = jest.fn().mockReturnValue('blob:mock');
    const revokeUrl = jest.fn();
    Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revokeUrl });

    render(<HrDashboardView />);
    await screen.findByTestId('hr-dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'خروجی اکسل' }));

    await waitFor(() => expect(xlsxMock).toHaveBeenCalledTimes(1));
    expect(createUrl).toHaveBeenCalled();
  });

  it('renders the organisation events from the same server reads', async () => {
    empSummaryMock.mockResolvedValue(empSummary({ missingAccounts: 3 }));
    leavesMock.mockResolvedValue(page([leaveRequest()], 2));
    missionsMock.mockResolvedValue(1);

    render(<HrDashboardView />);

    await screen.findByTestId('hr-dashboard');
    expect(screen.getByText('صدور حساب کاربری سامانه')).toBeInTheDocument();
    expect(screen.getByText('درخواست‌های در انتظار بررسی')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /مشاهده پرونده‌های فاقد حساب/ })).toHaveAttribute(
      'href',
      '/admin/hr/employees?linked=unlinked',
    );
  });

  it('derives the completeness ring from the server-computed summary fields', async () => {
    // active=10 → linked 8/10 = 80%; total 12 files, 2 unassigned → 83%; ring = (80+83)/2 = 82%.
    summaryMock.mockResolvedValue(summary({ activeEmployees: 10 }));
    empSummaryMock.mockResolvedValue(
      empSummary({ active: 10, linkedAccounts: 8, total: 12, withoutAssignment: 2 }),
    );
    employeesMock.mockResolvedValue(page([employee()], 12));

    render(<HrDashboardView />);

    await screen.findByTestId('hr-dashboard');
    expect(screen.getByTestId('hr-completeness')).toHaveTextContent('۸۲٪');
  });

  it('still renders the dashboard when a grant-refused OPTIONAL slice fails', async () => {
    // Leave inbox and mission approvals are enrichments behind their own grants —
    // a 403 on them zeroes the slice instead of vetoing the whole screen.
    leavesMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));
    missionsMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));
    empSummaryMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));

    render(<HrDashboardView />);

    expect(await screen.findByTestId('hr-dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('hr-count-pending')).toHaveTextContent(fa(0));
    expect(screen.getByTestId('hr-count-employees')).toHaveTextContent(fa(12));
  });

  it('renders the empty state when the tenant has no personnel file', async () => {
    summaryMock.mockResolvedValue(summary({ employees: 0 }));
    employeesMock.mockResolvedValue(page([], 0));

    render(<HrDashboardView />);

    expect(await screen.findByText('هنوز پرونده پرسنلی ثبت نشده است.')).toBeInTheDocument();
    expect(screen.getByTestId('hr-count-employees')).toHaveTextContent(fa(0));
  });

  it('renders 403 as an authorization answer with NO retry control', async () => {
    summaryMock.mockRejectedValue(new CoreApiError('شما به این بخش دسترسی ندارید.', 403));

    render(<HrDashboardView />);

    expect(await screen.findByText('شما به این بخش دسترسی ندارید.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'تلاش دوباره' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('hr-dashboard')).not.toBeInTheDocument();
  });

  it('renders a failure with the API message and re-reads on retry', async () => {
    summaryMock.mockRejectedValueOnce(new CoreApiError('دریافت با خطا مواجه شد.', 500));

    render(<HrDashboardView />);

    expect(await screen.findByText('دریافت با خطا مواجه شد.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'تلاش دوباره' }));

    await waitFor(() => expect(screen.getByTestId('hr-dashboard')).toBeInTheDocument());
    expect(summaryMock).toHaveBeenCalledTimes(2);
  });
});
