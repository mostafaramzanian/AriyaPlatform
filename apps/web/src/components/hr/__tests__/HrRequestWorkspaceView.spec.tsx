import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreApiError } from '@/lib/core-http';
import * as leave from '@/lib/hr-api';
import * as mission from '@/lib/hr-mission-api';
import { HrLeaveWorkspaceView, HrMissionWorkspaceView } from '../HrRequestWorkspaceView';
import LeaveApprovals from '@/app/home/hr/leave/approvals/page';
import LeaveTeam from '@/app/home/hr/leave/team/page';
import MissionApprovals from '@/app/home/hr/missions/approvals/page';
import MissionTeam from '@/app/home/hr/missions/team/page';
import { permanentRedirect } from 'next/navigation';
import { leaveRequest, missionRequest } from './hr-fixtures';

jest.mock('next/navigation', () => ({
  usePathname: jest.fn(),
  useRouter: jest.fn(),
  useSearchParams: jest.fn(),
  permanentRedirect: jest.fn(),
}));
jest.mock('@/components/core/useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchMyHrLeaveRequests: jest.fn(),
  fetchMyHrLeaveBalance: jest.fn(),
  fetchTeamLeaveRequests: jest.fn(),
  fetchHrLeaveRequests: jest.fn(),
  fetchHrLeaveTypes: jest.fn(),
  fetchMyLeaveApprovals: jest.fn(),
  fetchHrEmployees: jest.fn(),
}));
jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchMyMissions: jest.fn(),
  fetchTeamMissions: jest.fn(),
  fetchMissions: jest.fn(),
  fetchPendingMissionApprovals: jest.fn(),
  fetchMissionOptionGroups: jest.fn(),
}));
const push = jest.fn();
const replace = jest.fn();
const page = {
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
  linked: true,
  employees: [],
  hasDirectReports: true,
};
const domains = [
  {
    domain: 'leave',
    View: HrLeaveWorkspaceView,
    path: '/home/hr/leave',
    mine: leave.fetchMyHrLeaveRequests,
    team: leave.fetchTeamLeaveRequests,
    organization: leave.fetchHrLeaveRequests,
    approvals: leave.fetchMyLeaveApprovals,
  },
  {
    domain: 'mission',
    View: HrMissionWorkspaceView,
    path: '/home/hr/missions',
    mine: mission.fetchMyMissions,
    team: mission.fetchTeamMissions,
    organization: mission.fetchMissions,
    approvals: mission.fetchPendingMissionApprovals,
  },
] as const;
function grant(permissions: string[], isLoading = false) {
  jest
    .mocked(useCorePermissions)
    .mockReturnValue({
      permissions,
      isLoading,
      roles: [],
      highestRole: null,
      status: null,
      error: null,
      reload: jest.fn(),
    });
}
function query(value: string) {
  jest
    .mocked(useSearchParams)
    .mockReturnValue(new URLSearchParams(value) as ReturnType<typeof useSearchParams>);
}
const reads = [
  leave.fetchMyHrLeaveRequests,
  leave.fetchTeamLeaveRequests,
  leave.fetchHrLeaveRequests,
  leave.fetchMyLeaveApprovals,
  mission.fetchMyMissions,
  mission.fetchTeamMissions,
  mission.fetchMissions,
  mission.fetchPendingMissionApprovals,
];
beforeEach(() => {
  jest.clearAllMocks();
  jest
    .mocked(useRouter)
    .mockReturnValue({ push, replace } as unknown as ReturnType<typeof useRouter>);
  query('');
  for (const api of [
    leave.fetchMyHrLeaveRequests,
    leave.fetchTeamLeaveRequests,
    leave.fetchHrLeaveRequests,
    leave.fetchHrLeaveTypes,
    mission.fetchMyMissions,
    mission.fetchTeamMissions,
    mission.fetchMissions,
    mission.fetchMissionOptionGroups,
  ])
    jest.mocked(api).mockResolvedValue(page);
  jest
    .mocked(leave.fetchMyHrLeaveBalance)
    .mockResolvedValue({ linked: true, employees: [], balances: [] });
  jest.mocked(leave.fetchMyLeaveApprovals).mockResolvedValue([]);
  jest.mocked(mission.fetchPendingMissionApprovals).mockResolvedValue([]);
});
for (const config of domains) {
  describe(`${config.domain} workspace (real panels)`, () => {
    beforeEach(() => jest.mocked(usePathname).mockReturnValue(config.path));
    it.each([
      ['read.self', 'mine'],
      ['read.team', 'team'],
      ['read', 'organization'],
      ['approve', 'approvals'],
    ] as const)(
      '%s-only: mounts only the authorized panel and its API',
      async (permission, tab) => {
        grant([`hr.${config.domain}.${permission}`]);
        query('tab=forbidden');
        render(<config.View />);
        await waitFor(() => expect(config[tab]).toHaveBeenCalledTimes(1));
        expect(screen.getAllByRole('tab')).toHaveLength(1);
        expect(screen.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
        for (const api of reads) if (api !== config[tab]) expect(api).not.toHaveBeenCalled();
        expect(replace).toHaveBeenCalledWith(`${config.path}?tab=${tab}`, { scroll: false });
        expect(leave.fetchHrEmployees).not.toHaveBeenCalled();
        if (config.domain === 'leave' && tab === 'mine')
          expect(leave.fetchMyHrLeaveBalance).toHaveBeenCalledTimes(1);
        else expect(leave.fetchMyHrLeaveBalance).not.toHaveBeenCalled();
        if (tab === 'mine') {
          const sent = jest.mocked(config.mine).mock.calls[0][0];
          for (const field of ['employeeId', 'userId', 'tenantId'])
            expect(sent).not.toHaveProperty(field);
        }
      }
    );
    it('multi-grant: defaults to the FIRST tab (mine), then lazy-loads each URL-selected tab', async () => {
      grant(['read.self', 'read.team', 'read', 'approve'].map((p) => `hr.${config.domain}.${p}`));
      const view = render(<config.View />);
      await waitFor(() => expect(config.mine).toHaveBeenCalledTimes(1));
      expect(config.organization).not.toHaveBeenCalled();
      expect(config.team).not.toHaveBeenCalled();
      expect(config.approvals).not.toHaveBeenCalled();
      expect(screen.getAllByRole('tab')).toHaveLength(4);
      for (const tab of ['team', 'organization', 'approvals'] as const) {
        query(`tab=${tab}`);
        view.rerender(<config.View />);
        await waitFor(() => expect(config[tab]).toHaveBeenCalledTimes(1));
      }
      expect(config.mine).toHaveBeenCalledTimes(1);
    });
    it('no permissions: forbidden and no data reads', () => {
      grant([]);
      query('tab=organization');
      render(<config.View />);
      expect(screen.getByText(/دسترسی به این فضای کاری/)).toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      for (const api of reads) expect(api).not.toHaveBeenCalled();
      expect(leave.fetchMyHrLeaveBalance).not.toHaveBeenCalled();
    });
    it('permissions loading wins over stale permissions and URL', () => {
      grant([`hr.${config.domain}.read`], true);
      render(<config.View />);
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      for (const api of reads) expect(api).not.toHaveBeenCalled();
    });
    it('forbidden explicit URL falls back before any unauthorized fetch', async () => {
      grant([`hr.${config.domain}.read.self`]);
      query('tab=organization&keep=yes');
      render(<config.View />);
      await waitFor(() => expect(config.mine).toHaveBeenCalled());
      expect(config.organization).not.toHaveBeenCalled();
      expect(replace).toHaveBeenCalledWith(`${config.path}?tab=mine&keep=yes`, { scroll: false });
    });
    it('supports RTL arrow keys, Home/End, and URL navigation', async () => {
      grant(['read.self', 'read.team'].map((p) => `hr.${config.domain}.${p}`));
      query('tab=mine');
      render(<config.View />);
      const tabs = screen.getAllByRole('tab');
      fireEvent.keyDown(tabs[0], { key: 'ArrowLeft' });
      expect(tabs[1]).toHaveFocus();
      expect(push).toHaveBeenLastCalledWith(`${config.path}?tab=team`, { scroll: false });
      fireEvent.keyDown(tabs[1], { key: 'Home' });
      expect(tabs[0]).toHaveFocus();
      fireEvent.keyDown(tabs[0], { key: 'End' });
      expect(tabs[1]).toHaveFocus();
      await waitFor(() => expect(config.mine).toHaveBeenCalled());
    });
    it('distinguishes unlinked self from no requests', async () => {
      jest.mocked(config.mine).mockResolvedValueOnce({ ...page, linked: false });
      grant([`hr.${config.domain}.read.self`]);
      render(<config.View />);
      expect(
        await screen.findByText(/هیچ پروندهٔ پرسنلی به حساب کاربری شما متصل نیست/)
      ).toBeInTheDocument();
    });
    it('distinguishes no direct reports from an empty request register', async () => {
      jest.mocked(config.team).mockResolvedValueOnce({ ...page, hasDirectReports: false });
      grant([`hr.${config.domain}.read.team`]);
      render(<config.View />);
      expect(
        await screen.findByText('هیچ کار‌مندی مستقیم به شما گزارش نمی‌دهد.')
      ).toBeInTheDocument();
    });
    it('shows self API errors and backend forbidden states', async () => {
      jest.mocked(config.mine).mockRejectedValueOnce(new CoreApiError('self unavailable', 500));
      grant([`hr.${config.domain}.read.self`]);
      const view = render(<config.View />);
      expect(await screen.findByText('self unavailable')).toBeInTheDocument();
      view.unmount();
      jest.mocked(config.mine).mockRejectedValueOnce(new CoreApiError('denied', 403));
      render(<config.View />);
      expect(await screen.findByText(/دسترسی ندارید/)).toBeInTheDocument();
    });
  });
}
it('renders own leave type, period, status and evaluated balance without a register read', async () => {
  grant(['hr.leave.read.self']);
  jest.mocked(usePathname).mockReturnValue('/home/hr/leave');
  jest
    .mocked(leave.fetchMyHrLeaveRequests)
    .mockResolvedValue({
      ...page,
      items: [leaveRequest({ reason: 'سفر شخصی', status: 'APPROVED' })],
      total: 1,
    });
  jest
    .mocked(leave.fetchMyHrLeaveBalance)
    .mockResolvedValue({
      linked: true,
      employees: [],
      balances: [
        {
          employeeId: 'e1',
          employeeCode: 'E1',
          leaveType: { id: 'lt1', name: 'سهمیه سالانه', code: 'ANNUAL', granularity: 'DAILY' },
          governed: true,
          limits: [
            {
              limitId: 'lim1',
              decidable: true,
              countingBasis: 'DAY_COUNT',
              consumed: 10,
              maximum: 26,
              remaining: 16,
            },
          ],
        },
      ],
    });
  render(<HrLeaveWorkspaceView />);
  expect(await screen.findByText('سفر شخصی')).toBeInTheDocument();
  expect(screen.getAllByText('سهمیه سالانه').length).toBeGreaterThan(0);
  expect(screen.getByText(/۱۰ از ۲۶ روز مصرف شده/)).toBeInTheDocument();
  expect(screen.getByText('۱۶')).toBeInTheDocument();
  expect(leave.fetchHrLeaveRequests).not.toHaveBeenCalled();
});
it('renders own mission decision reason and period', async () => {
  grant(['hr.mission.read.self']);
  jest.mocked(usePathname).mockReturnValue('/home/hr/missions');
  jest
    .mocked(mission.fetchMyMissions)
    .mockResolvedValue({
      ...page,
      items: [
        missionRequest({
          status: 'REJECTED',
          rejectionReason: 'نیاز به اصلاح مقصد',
          correctionReason: 'stale',
          destination: 'کارخانه',
        }),
      ],
      total: 1,
    });
  render(<HrMissionWorkspaceView />);
  expect(await screen.findByText('کارخانه')).toBeInTheDocument();
  expect(screen.getByText('نیاز به اصلاح مقصد')).toBeInTheDocument();
  expect(screen.queryByText('stale')).not.toBeInTheDocument();
});
it.each([
  [LeaveApprovals, '/home/hr/leave?tab=approvals'],
  [LeaveTeam, '/home/hr/leave?tab=team'],
  [MissionApprovals, '/home/hr/missions?tab=approvals'],
  [MissionTeam, '/home/hr/missions?tab=team'],
])('legacy route issues a permanent redirect (%s)', (Page, destination) => {
  Page();
  expect(permanentRedirect).toHaveBeenCalledWith(destination);
});
