import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CoreDashboard } from '../CoreDashboard';
import { CoreWidgetBoundary } from '../CoreWidgetCard';
import { PreferenceProvider } from '@/components/providers/PreferenceProvider';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchPreferences,
  savePreferences,
  type PreferenceLayoutEntry,
  type UserPreferences,
} from '@/lib/preferences-api';
import { fetchMyRbac, type CoreRbacSummary } from '@/lib/rbac-api';
import { getUnreadCount, listNotifications } from '@/lib/notifications-api';
import { listUpcomingReminders } from '@/lib/calendar-api';
import { fetchInboxUnreadCount } from '@/lib/correspondence-api';
import { fetchMyHrLeaveRequests, fetchMyLeaveApprovals } from '@/lib/hr-api';
import { fetchMyMissions, fetchPendingMissionApprovals } from '@/lib/hr-mission-api';
import { WIDGET_IDS, WIDGET_LABELS } from '../core-widgets';
import { getAnnouncementsUnreadCount, listAnnouncements } from '@/lib/announcements-api';
import { fetchHomeInbox, type HomeInboxSource } from '@/lib/home-inbox-api';

jest.mock('@/lib/announcements-api', () => ({
  listAnnouncements: jest.fn(),
  // Phase 7.23 / D-722-2: the communications centre reads the caller's unread aggregate for
  // its chip, so this suite has to provide it — the widget is REAL here, and an undefined
  // import would throw inside its effect and take the whole card down with it.
  getAnnouncementsUnreadCount: jest.fn().mockResolvedValue({ count: 0 }),
}));

/**
 * Phase 49K coverage for the registry-driven dashboard.
 *
 * Mounted over the REAL `PreferenceProvider` with only the HTTP layer mocked, for the
 * same reason as `CoreAppearanceSettings.spec.tsx`: every risk worth asserting lives in
 * the seam between the stored layout and what the page renders. A mocked
 * `useOptionalPreferences` would assert that the JSX calls a function — not the part
 * that breaks.
 *
 * WHAT IS ACTUALLY AT RISK:
 *
 *  1. THE STORED ORDER MUST BE THE RENDERED ORDER. A page that renders registry order
 *     while the server holds the user's order silently discards a saved choice.
 *  2. A HIDDEN WIDGET MUST NOT RENDER AT ALL — not render-then-hide, which would still
 *     issue its request and still be reachable by a screen reader.
 *  3. HIDING EVERYTHING MUST STAY RECOVERABLE. Without an empty state that names the
 *     control, "hide the last widget" is a one-way door.
 *  4. ONE WIDGET'S FAILURE MUST NOT TAKE THE PAGE. This is the landing page; a single
 *     bad response cannot be allowed to blank it.
 *  5. A LINK THE CALLER CANNOT OPEN MUST NOT BE OFFERED. The pre-49K quick-link card
 *     pointed every user at `/home/blog`, including users without `blog.read`.
 *  6. NO PROVIDER MUST STILL RENDER. The dashboard is mounted in trees (and tests) that
 *     have no session context.
 */

jest.mock('@/lib/preferences-api', () => ({
  ...jest.requireActual('@/lib/preferences-api'),
  fetchPreferences: jest.fn(),
  savePreferences: jest.fn(),
}));

jest.mock('@/lib/rbac-api', () => ({
  ...jest.requireActual('@/lib/rbac-api'),
  fetchMyRbac: jest.fn(),
}));

// Only the reads are mocked: `isUnread` / `formatNotificationTime` / `formatReminderTime`
// stay real, so the row markup is exercised rather than stubbed.
jest.mock('@/lib/notifications-api', () => ({
  ...jest.requireActual('@/lib/notifications-api'),
  listNotifications: jest.fn(),
  getUnreadCount: jest.fn(),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  fetchInboxUnreadCount: jest.fn(),
}));

// The aggregated operational-inbox read: the attention widget's ONLY request.
jest.mock('@/lib/home-inbox-api', () => ({
  ...jest.requireActual('@/lib/home-inbox-api'),
  fetchHomeInbox: jest.fn(),
}));

jest.mock('@/lib/hr-api', () => ({
  ...jest.requireActual('@/lib/hr-api'),
  fetchMyHrLeaveRequests: jest.fn(),
  fetchMyLeaveApprovals: jest.fn(),
}));

jest.mock('@/lib/hr-mission-api', () => ({
  ...jest.requireActual('@/lib/hr-mission-api'),
  fetchMyMissions: jest.fn(),
  fetchPendingMissionApprovals: jest.fn(),
}));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  listUpcomingReminders: jest.fn(),
}));

// The widgets skip their request without a local session, exactly as CoreDateChip does.
jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  hasLocalSession: jest.fn(() => true),
}));

// SWC-compiled ES module exports are non-configurable, so the module is mocked.
jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

const fetchMock = fetchPreferences as jest.MockedFunction<typeof fetchPreferences>;
const saveMock = savePreferences as jest.MockedFunction<typeof savePreferences>;
const rbacMock = fetchMyRbac as jest.MockedFunction<typeof fetchMyRbac>;
const notificationsMock = listNotifications as jest.MockedFunction<typeof listNotifications>;
const notifUnreadMock = getUnreadCount as jest.MockedFunction<typeof getUnreadCount>;
const inboxUnreadMock = fetchInboxUnreadCount as jest.MockedFunction<typeof fetchInboxUnreadCount>;
const homeInboxMock = fetchHomeInbox as jest.MockedFunction<typeof fetchHomeInbox>;
const announcementsUnreadMock = jest.mocked(getAnnouncementsUnreadCount);

/** The sources every test starts from; individual tests replace the list. */
function inboxSources(overrides: HomeInboxSource[] = []): HomeInboxSource[] {
  return [
    {
      source: 'CORRESPONDENCE',
      label: 'مکاتبات',
      category: 'COMMUNICATION',
      state: 'READY',
      items: [],
      unreadCount: 0,
    },
    {
      source: 'MESSAGE',
      label: 'پیام‌رسان',
      category: 'COMMUNICATION',
      state: 'READY',
      items: [],
      unreadCount: 0,
    },
    ...overrides,
  ];
}
const myLeaveMock = fetchMyHrLeaveRequests as jest.MockedFunction<typeof fetchMyHrLeaveRequests>;
const leaveApprovalsMock = fetchMyLeaveApprovals as jest.MockedFunction<
  typeof fetchMyLeaveApprovals
>;
const myMissionsMock = fetchMyMissions as jest.MockedFunction<typeof fetchMyMissions>;
const missionApprovalsMock = fetchPendingMissionApprovals as jest.MockedFunction<
  typeof fetchPendingMissionApprovals
>;
const remindersMock = listUpcomingReminders as jest.MockedFunction<typeof listUpcomingReminders>;
const useAuthMock = useAuth as jest.MockedFunction<typeof useAuth>;

function authState(overrides: Partial<ReturnType<typeof useAuth>> = {}) {
  return {
    user: null,
    isLoading: false,
    error: null,
    isAuthenticated: false,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
    ...overrides,
  } as ReturnType<typeof useAuth>;
}

const USER = { userId: 'u-1', email: 'ali@example.com' } as never;

const RBAC: CoreRbacSummary = {
  userId: 'u-1',
  roles: [{ id: 'r-1', name: 'EDITOR', displayName: 'ویراستار', hierarchy: 40 }],
  permissions: ['blog.read'],
  highestRole: { id: 'r-1', name: 'EDITOR', displayName: 'ویراستار', hierarchy: 40 },
};

const DEFAULT_LAYOUT: PreferenceLayoutEntry[] = WIDGET_IDS.map((id) => ({ id, visible: true }));

function preferences(overrides: Partial<UserPreferences> = {}): UserPreferences {
  return {
    theme: 'SYSTEM',
    density: 'COMFORTABLE',
    textScale: 100,
    motion: 'SYSTEM',
    sidebarCollapsed: false,
    navFavoritesEnabled: false,
    navRecentEnabled: false,
    navFavorites: [],
    navRecent: [],
    dashboardLayout: DEFAULT_LAYOUT,
    windowsNotificationBatchSize: 1,
    customized: true,
    updatedAt: '2026-09-04T08:00:00.000Z',
    ...overrides,
  };
}

const NOTIFICATIONS = {
  items: [
    {
      id: 'n-1',
      type: 'system',
      title: 'خوش آمدید',
      body: 'حساب شما ساخته شد.',
      readAt: null,
      sourceType: null,
      sourceId: null,
      createdAt: '2026-09-04T07:00:00.000Z',
    },
  ],
  hasMore: false,
};

const REMINDERS = {
  items: [
    {
      id: 'rm-1',
      title: 'جلسه هفتگی',
      note: null,
      dueAt: '2026-09-05T06:30:00.000Z',
      date: '1405/06/14',
      time: '10:00',
      allDay: false,
      enabled: true,
      deliveredAt: null,
      createdAt: '2026-09-01T06:30:00.000Z',
      updatedAt: '2026-09-01T06:30:00.000Z',
    },
  ],
  hasMore: false,
};

function renderDashboard() {
  return render(
    <ThemeProvider>
      <PreferenceProvider>
        <CoreDashboard />
      </PreferenceProvider>
    </ThemeProvider>
  );
}

/** Renders and waits for the layout read to settle, i.e. for the editor toggle to exist. */
async function ready() {
  const user = userEvent.setup();
  renderDashboard();
  await waitFor(() => expect(screen.getByTestId('core-layout-toggle')).toBeInTheDocument());
  return user;
}

const widgetOrder = () =>
  screen.getAllByTestId('core-widget').map((node) => node.getAttribute('data-widget-id'));

/** The layout sent in the most recent PATCH that carried one. */
const lastLayoutPatch = () => {
  const patch = saveMock.mock.calls
    .map(([body]) => body)
    .reverse()
    .find((body) => Array.isArray(body.dashboardLayout));

  return (patch?.dashboardLayout ?? []) as PreferenceLayoutEntry[];
};

describe('CoreDashboard', () => {
  beforeEach(() => {
    useAuthMock.mockReturnValue(authState({ isAuthenticated: true, user: USER }));
    fetchMock.mockResolvedValue(preferences());
    saveMock.mockImplementation(async (patch) => {
      if (patch.resetDashboardLayout) {
        return preferences({ dashboardLayout: DEFAULT_LAYOUT });
      }
      return preferences(patch as Partial<UserPreferences>);
    });
    rbacMock.mockResolvedValue(RBAC);
    notificationsMock.mockResolvedValue(NOTIFICATIONS);
    jest
      .mocked(listAnnouncements)
      .mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
    remindersMock.mockResolvedValue(REMINDERS as never);
    // The action-centre reads settle quiet by default; individual tests arm them.
    notifUnreadMock.mockResolvedValue({ count: 0 });
    inboxUnreadMock.mockResolvedValue({ count: 0 });
    announcementsUnreadMock.mockResolvedValue({ count: 0 });
    homeInboxMock.mockResolvedValue({
      sources: inboxSources(),
      refreshedAt: '2026-10-26T00:00:00Z',
    });
    myLeaveMock.mockResolvedValue({ items: [], total: 0, linked: true, employees: [] } as never);
    myMissionsMock.mockResolvedValue({ items: [], total: 0, linked: true, employees: [] } as never);
    leaveApprovalsMock.mockResolvedValue([]);
    missionApprovalsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
  });

  describe('rendering from the stored layout', () => {
    it('renders every widget in registry order by default', async () => {
      await ready();

      // The three action-centre widgets are lazy: wait for their chunks to land.
      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
    });

    it('renders the stored order, dropping ids the registry retired', async () => {
      fetchMock.mockResolvedValue(
        preferences({
          dashboardLayout: [
            { id: 'communications-center', visible: true },
            // Legacy entries a layout saved before this release still carries —
            // retired ids are dropped rather than rendered as ghost cards.
            { id: 'reminders', visible: true },
            { id: 'identity', visible: true },
            { id: 'access', visible: true },
            { id: 'attention', visible: true },
            { id: 'my-requests', visible: true },
            { id: 'team-approvals', visible: true },
            { id: 'announcements', visible: true },
            { id: 'notifications', visible: true },
            { id: 'quick-actions', visible: true },
            { id: 'modules', visible: true },
          ],
        })
      );

      await ready();

      // The stored entries keep their order first; widgets the layout never
      // mentioned are appended in registry order. The retired `reminders` id
      // collapses into the `communications-center` tab that now hosts it —
      // never a ghost card.
      expect(widgetOrder()).toEqual(['communications-center', 'action-center']);
    });

    /**
     * The hidden widget must never MOUNT: `listNotifications` firing here would mean the
     * page pays for a card the user removed, which is exactly what waiting for the stored
     * layout before the first widget render prevents.
     */
    it('does not render — or request for — a hidden widget', async () => {
      fetchMock.mockResolvedValue(
        preferences({
          dashboardLayout: DEFAULT_LAYOUT.map((entry) =>
            entry.id === 'communications-center' ? { ...entry, visible: false } : entry
          ),
        })
      );

      await ready();

      expect(widgetOrder()).not.toContain('communications-center');
      // Precise on purpose: the label also appears as a NAV item in the modules card, so
      // a text query would pass for the wrong reason.
      expect(document.getElementById('core-widget-communications-center-heading')).toBeNull();
      // Hidden means NEITHER tab body mounted — the notifications LIST never went
      // out. The metric strip reads the aggregate endpoint, not the announcement list.
      expect(notificationsMock).not.toHaveBeenCalled();
      await waitFor(() => expect(announcementsUnreadMock).toHaveBeenCalled());
      expect(jest.mocked(listAnnouncements)).not.toHaveBeenCalled();
      // No lazy body mounts while its card is hidden — reminders is a tab of
      // the hidden card now, so it must stay silent too.
      expect(remindersMock).toHaveBeenCalledTimes(1);
    });

    it('offers a way back when every widget is hidden', async () => {
      fetchMock.mockResolvedValue(
        preferences({
          dashboardLayout: DEFAULT_LAYOUT.map((entry) => ({ ...entry, visible: false })),
        })
      );

      await ready();

      expect(screen.queryAllByTestId('core-widget')).toHaveLength(0);
      expect(screen.getByText(/همه کارت‌ها پنهان شده‌اند/)).toBeInTheDocument();
      expect(screen.getByTestId('core-layout-toggle')).toBeInTheDocument();
    });

    it('reads RBAC once for the whole page', async () => {
      await ready();

      // One `GET /rbac` for the whole page: the shared context, not per-widget fan-out.
      expect(rbacMock).toHaveBeenCalledTimes(1);
      // The default tab of the communications centre mounts its own read; the
      // lazy bodies (personal notifications retired; reminders tab unopened)
      // stay silent until their tab is opened.
      await waitFor(() => expect(jest.mocked(listAnnouncements)).toHaveBeenCalledTimes(1));
      expect(remindersMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('the layout editor', () => {
    async function openEditor() {
      const user = await ready();
      await user.click(screen.getByTestId('core-layout-toggle'));
      expect(screen.getByTestId('core-layout-editor')).toBeInTheDocument();
      return user;
    }

    const rowFor = (id: string) =>
      screen
        .getAllByTestId('core-layout-row')
        .find((row) => row.getAttribute('data-widget-id') === id)!;

    it('lists the full registry, hidden widgets included', async () => {
      fetchMock.mockResolvedValue(
        preferences({
          dashboardLayout: DEFAULT_LAYOUT.map((entry) =>
            entry.id === 'communications-center' ? { ...entry, visible: false } : entry
          ),
        })
      );

      await openEditor();

      // A control that only listed VISIBLE widgets would make hiding one irreversible.
      expect(screen.getAllByTestId('core-layout-row')).toHaveLength(WIDGET_IDS.length);
      expect(rowFor('communications-center')).toHaveAttribute('data-visible', 'false');
    });

    it('moves a widget up, on the page and in the request', async () => {
      const user = await openEditor();

      await user.click(within(rowFor('communications-center')).getByTestId('core-layout-up'));

      await waitFor(() =>
        expect(lastLayoutPatch().map((entry) => entry.id)).toEqual([
          'communications-center',
          'action-center',
        ])
      );
      expect(widgetOrder()[0]).toBe('communications-center');
    });

    it('disables the move that does not exist', async () => {
      await openEditor();

      // Clamping instead of disabling would report success for a move that never happened.
      expect(within(rowFor('action-center')).getByTestId('core-layout-up')).toBeDisabled();
      expect(
        within(rowFor('communications-center')).getByTestId('core-layout-down')
      ).toBeDisabled();
    });

    it('hides a widget from the page and persists the choice', async () => {
      const user = await openEditor();

      await user.click(within(rowFor('communications-center')).getByRole('checkbox'));

      await waitFor(() => expect(widgetOrder()).not.toContain('communications-center'));
      expect(lastLayoutPatch()).toContainEqual({ id: 'communications-center', visible: false });
    });

    it('resets with resetDashboardLayout, never a layout body', async () => {
      fetchMock.mockResolvedValue(
        preferences({
          dashboardLayout: [
            { id: 'communications-center', visible: true },
            { id: 'action-center', visible: false },
          ],
        })
      );

      const user = await openEditor();
      expect(widgetOrder()[0]).toBe('communications-center');

      await user.click(screen.getByTestId('core-layout-reset'));

      // Only SQL NULL is the server's "never customised" state, and the two fields are
      // mutually exclusive in one request.
      await waitFor(() => expect(saveMock).toHaveBeenCalledWith({ resetDashboardLayout: true }));
      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
    });

    it('stays usable but honest with no session to persist to', async () => {
      useAuthMock.mockReturnValue(authState({ isAuthenticated: false }));

      const user = await openEditor();
      expect(screen.getByText(/ذخیره نمی‌شود/)).toBeInTheDocument();

      await user.click(within(rowFor('communications-center')).getByTestId('core-layout-up'));

      expect(widgetOrder()[0]).toBe('communications-center');
      expect(saveMock).not.toHaveBeenCalled();
    });
  });

  describe('failure isolation', () => {
    it('keeps the neighbouring widgets alive when one request fails', async () => {
      jest.mocked(listAnnouncements).mockRejectedValue(new Error('اطلاعیه‌ها در دسترس نیست'));

      await ready();

      // The failing view owns its own error state; a rejected fetch never reaches the
      // boundary, which is why both layers exist.
      expect(await screen.findByText(/دریافت یا ذخیره اطلاعیه‌ها با خطا/)).toBeInTheDocument();
      expect(await screen.findByTestId('core-widget-attention-list')).toBeInTheDocument();
      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
    });

    it('isolates a widget that throws while rendering', () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      function Boom(): never {
        throw new Error('این کارت شکست');
      }

      render(
        <div>
          <CoreWidgetBoundary
            widgetId="communications-center"
            title={WIDGET_LABELS['communications-center']}
          >
            <Boom />
          </CoreWidgetBoundary>
          <CoreWidgetBoundary widgetId="action-center" title={WIDGET_LABELS['action-center']}>
            <p>کارت سالم</p>
          </CoreWidgetBoundary>
        </div>
      );

      const failed = screen.getByTestId('core-widget-error');
      expect(failed).toHaveAttribute('data-widget-id', 'communications-center');
      // The fallback names the card, so a failure is identifiable rather than anonymous.
      expect(within(failed).getByText(WIDGET_LABELS['communications-center'])).toBeInTheDocument();
      expect(screen.getByText('کارت سالم')).toBeInTheDocument();

      consoleError.mockRestore();
    });
  });

  describe('phase 49C-4 dashboard cleanup', () => {
    it('no longer renders the quick-access or modules cards', async () => {
      await ready();

      // The registry itself shrank, so the default layout cannot contain them — but
      // assert the negative explicitly, because a ghost card would defeat the phase.
      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
      expect(screen.queryByTestId('core-widget-quick-actions')).not.toBeInTheDocument();
      expect(screen.queryByTestId('core-widget-modules')).not.toBeInTheDocument();
      expect(screen.queryByText('دسترسی سریع')).not.toBeInTheDocument();
      expect(screen.queryByText('ماژول‌های در دسترس')).not.toBeInTheDocument();
    });

    it('still renders the remaining dashboard surfaces', async () => {
      await ready();

      // The action centre and announcements cards by their headings; the two
      // fetchers by their single requests, so isolation is proven rather than assumed.
      expect(screen.getByText('کارتابل هوشمند')).toBeInTheDocument();
      expect(screen.queryByText('حساب کاربری')).not.toBeInTheDocument();
      expect(screen.queryByText('نقش‌ها و دسترسی‌ها')).not.toBeInTheDocument();
      await waitFor(() => expect(jest.mocked(listAnnouncements)).toHaveBeenCalledTimes(1));
      // Reminders is a lazy tab inside the communications card now — silent
      // until that tab is opened.
      expect(remindersMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('action-centre widgets', () => {
    const rbacWith = (permissions: string[]): CoreRbacSummary => ({ ...RBAC, permissions });

    it('shows only the personal rows for a self-service employee', async () => {
      rbacMock.mockResolvedValue(rbacWith(['hr.leave.read.self', 'hr.mission.read.self']));
      myLeaveMock.mockResolvedValue({
        items: [
          {
            id: 'lr-1',
            status: 'PENDING',
            startDate: '1405-06-10',
            endDate: '1405-06-11',
            leaveType: { id: 'lt-1', code: 'annual', name: 'مرخصی استحقاقی' },
            employee: { id: 'e-1', employeeCode: 'E-1' },
          },
          {
            id: 'lr-2',
            status: 'APPROVED',
            startDate: '1405-06-01',
            endDate: '1405-06-01',
            leaveType: { id: 'lt-1' },
            employee: null,
          },
        ],
        total: 2,
        linked: true,
        employees: [{ id: 'e-1', employeeCode: 'E-1' }],
      } as never);
      myMissionsMock.mockResolvedValue({
        items: [
          {
            id: 'm-1',
            status: 'IN_APPROVAL',
            startDate: '1405-06-12',
            endDate: '1405-06-13',
            destination: 'تهران',
            selections: [],
          },
          {
            id: 'm-2',
            status: 'DRAFT',
            startDate: '1405-06-20',
            endDate: '1405-06-20',
            destination: null,
            selections: [],
          },
        ],
        total: 2,
        linked: true,
        employees: [{ id: 'e-1', employeeCode: 'E-1' }],
      } as never);

      const user = await ready();
      await user.click(await screen.findByRole('button', { name: /درخواست‌های من/ }));

      // The self reads went out…
      await waitFor(() => expect(myLeaveMock).toHaveBeenCalledTimes(1));
      expect(myMissionsMock).toHaveBeenCalledTimes(1);
      // …and only the PENDING leave + in-flight mission are listed.
      const leaveList = await screen.findByTestId('core-widget-my-leave');
      expect(within(leaveList).getAllByRole('listitem')).toHaveLength(1);
      expect(within(leaveList).getByText(/مرخصی استحقاقی/)).toBeInTheDocument();
      const missionList = screen.getByTestId('core-widget-my-missions');
      expect(within(missionList).getAllByRole('listitem')).toHaveLength(1);
      expect(within(missionList).getByText(/تهران/)).toBeInTheDocument();
      // Links land on the employee's own workspace tabs.
      expect(screen.getByTestId('core-widget-my-leave-link')).toHaveAttribute(
        'href',
        '/home/hr/leave?tab=mine'
      );
      expect(screen.getByTestId('core-widget-my-missions-link')).toHaveAttribute(
        'href',
        '/home/hr/missions?tab=mine'
      );
      // No approve grant → the queues were never asked for.
      expect(leaveApprovalsMock).not.toHaveBeenCalled();
      expect(missionApprovalsMock).not.toHaveBeenCalled();
      expect(screen.queryByText('تأیید مرخصی')).not.toBeInTheDocument();
    });

    it('shows the approval queues for a manager, never the self reads', async () => {
      rbacMock.mockResolvedValue(rbacWith(['hr.leave.approve', 'hr.mission.approve']));
      leaveApprovalsMock.mockResolvedValue([
        {
          id: 'step-1',
          order: 1,
          approvalInstance: {
            leaveRequestId: 'lr-9',
            requestStartDate: '2026-09-10T00:00:00.000Z',
            requestEndDate: '2026-09-12T00:00:00.000Z',
            stepCount: 2,
          },
        },
      ] as never);
      missionApprovalsMock.mockResolvedValue([
        {
          id: 'm-9',
          status: 'IN_APPROVAL',
          startDate: '1405-06-15',
          endDate: '1405-06-16',
          destination: 'اصفهان',
          selections: [],
        },
      ] as never);
      // The aggregated inbox answers the manager's two approver sources.
      homeInboxMock.mockResolvedValue({
        refreshedAt: '2026-10-26T00:00:00Z',
        sources: inboxSources([
          {
            source: 'HR_LEAVE',
            label: 'تأیید مرخصی',
            category: 'ACTION',
            state: 'READY',
            items: [],
            pendingCount: 1,
          },
          {
            source: 'HR_MISSION',
            label: 'تأیید مأموریت',
            category: 'ACTION',
            state: 'READY',
            items: [],
            pendingCount: 1,
          },
        ]),
      });

      const user = await ready();

      // The kartable carries the approver sources beside the personal ones —
      // the SAME /home/inbox rows the retired «تأیید‌های تیم» tab read twice.
      const attention = await screen.findByTestId('core-widget-attention-list');
      expect(within(attention).getByText('تأیید مرخصی')).toBeInTheDocument();
      expect(within(attention).getByText('تأیید مأموریت')).toBeInTheDocument();
      // The self-service reads stay silent without their grant.
      expect(myLeaveMock).not.toHaveBeenCalled();
      expect(myMissionsMock).not.toHaveBeenCalled();

      // «تأیید‌ها و اقدامات» filters to the approver sources — no second read:
      // the dedicated per-queue fetches of the retired tab are gone entirely.
      await user.click(await screen.findByRole('button', { name: /تأیید‌ها و اقدامات/ }));
      expect(leaveApprovalsMock).not.toHaveBeenCalled();
      expect(missionApprovalsMock).not.toHaveBeenCalled();
      expect(within(attention).getByText('تأیید مرخصی')).toBeInTheDocument();
      // Sources start collapsed — expand the row, then the capability the old
      // tab carried (reaching the approval workspace) is preserved by the
      // source's own "view all" link.
      await user.click(within(attention).getByRole('button', { name: /تأیید مرخصی/ }));
      expect(
        await within(attention).findByRole('link', { name: /مشاهده همه در تأیید مرخصی/ })
      ).toHaveAttribute('href', '/home/hr/leave/approvals');
      await user.click(within(attention).getByRole('button', { name: /تأیید مأموریت/ }));
      expect(
        await within(attention).findByRole('link', { name: /مشاهده همه در تأیید مأموریت/ })
      ).toHaveAttribute('href', '/home/hr/missions/approvals');
    });

    it('shows every gated section to an HR reader holding both grant kinds', async () => {
      rbacMock.mockResolvedValue(
        rbacWith([
          'hr.leave.read.self',
          'hr.mission.read.self',
          'hr.leave.approve',
          'hr.mission.approve',
        ])
      );

      const user = await ready();

      await user.click(await screen.findByRole('button', { name: /درخواست‌های من/ }));
      await waitFor(() => {
        expect(myLeaveMock).toHaveBeenCalledTimes(1);
        expect(myMissionsMock).toHaveBeenCalledTimes(1);
      });
      expect(screen.getByTestId('core-widget-my-leave-link')).toBeInTheDocument();
      // Even with approve grants held, no second queue read ever goes out —
      // the inbox sources are the only approver view now.
      expect(leaveApprovalsMock).not.toHaveBeenCalled();
      expect(missionApprovalsMock).not.toHaveBeenCalled();
    });

    it('issues no HR request and renders the empty states for a user with no grant', async () => {
      rbacMock.mockResolvedValue(rbacWith(['blog.read']));

      await ready();

      await waitFor(() => expect(homeInboxMock).toHaveBeenCalledTimes(2));
      expect(myLeaveMock).not.toHaveBeenCalled();
      expect(myMissionsMock).not.toHaveBeenCalled();
      expect(leaveApprovalsMock).not.toHaveBeenCalled();
      expect(missionApprovalsMock).not.toHaveBeenCalled();
      // The personal sources still render; the approver sources simply do not exist.
      const attention = await screen.findByTestId('core-widget-attention-list');
      expect(within(attention).getByText('مکاتبات')).toBeInTheDocument();
      expect(within(attention).getByText('پیام‌رسان')).toBeInTheDocument();
      expect(within(attention).queryByText('تأیید مرخصی')).not.toBeInTheDocument();
    });

    it('keeps a failed source inside its own row', async () => {
      homeInboxMock.mockResolvedValue({
        refreshedAt: '2026-10-26T00:00:00Z',
        sources: [
          { source: 'CORRESPONDENCE', label: 'مکاتبات', category: 'COMMUNICATION', state: 'ERROR' },
          ...inboxSources().filter((s) => s.source !== 'CORRESPONDENCE'),
        ],
      });

      await ready();

      const attention = await screen.findByTestId('core-widget-attention-list');
      expect(await within(attention).findByText('خطا — تلاش مجدد')).toBeInTheDocument();
      // The neighbouring source is unaffected, and no retry storm was triggered.
      expect(await within(attention).findByText('پیام‌رسان')).toBeInTheDocument();
      expect(homeInboxMock).toHaveBeenCalledTimes(2);
    });

    it('renders the survey inbox source instead of failing the card', async () => {
      homeInboxMock.mockResolvedValue({
        refreshedAt: '2026-11-02T00:00:00Z',
        sources: inboxSources([
          {
            source: 'SURVEY',
            label: 'نظر‌سنجی',
            category: 'ACTION',
            state: 'READY',
            items: [
              {
                id: 'survey-1',
                title: 'نظرسنجی رضایت',
                status: 'در انتظار پاسخ',
                timestamp: '2026-11-02T08:00:00Z',
                href: '/home/surveys/survey-1',
                unread: true,
              },
            ],
            pendingCount: 1,
          },
        ]),
      });

      await ready();

      const attention = await screen.findByTestId('core-widget-attention-list');
      const surveyRow = within(attention).getByRole('button', { name: /نظر‌سنجی/ });
      expect(within(surveyRow).getByText('۱ مورد باز')).toBeInTheDocument();
      await userEvent.click(surveyRow);
      expect(await within(attention).findByRole('link', { name: /نظرسنجی رضایت/ })).toHaveAttribute(
        'href',
        '/home/surveys/survey-1'
      );
      expect(
        within(attention).getByRole('link', { name: /مشاهده همه در نظر‌سنجی/ })
      ).toHaveAttribute('href', '/home/surveys');
    });

    it('renders the consolidated action centre and keeps the retired cards out', async () => {
      await ready();

      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
      expect(screen.getByText('کارتابل هوشمند')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: /همه/ })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /تأیید‌ها و اقدامات/ })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /درخواست‌های من/ })).toBeInTheDocument();
      expect(screen.queryByText('حساب کاربری')).not.toBeInTheDocument();
      expect(screen.queryByText('نقش‌ها و دسترسی‌ها')).not.toBeInTheDocument();
      expect(remindersMock).toHaveBeenCalledTimes(1);
      // Lazy tabs: the HR queues are never fetched until their tab opens.
      expect(myLeaveMock).not.toHaveBeenCalled();
      expect(leaveApprovalsMock).not.toHaveBeenCalled();
    });
  });

  describe('communications centre', () => {
    it('renders one card of organizational announcements — the personal-notifications tab is retired', async () => {
      await ready();

      await waitFor(() => expect(widgetOrder()).toEqual([...WIDGET_IDS]));
      expect(
        screen
          .getAllByTestId('core-widget')
          .filter((n) => n.getAttribute('data-widget-id') === 'communications-center')
      ).toHaveLength(1);
      // The label also appears inside the announcements body — pin the card heading.
      expect(
        document.getElementById('core-widget-communications-center-heading')
      ).toHaveTextContent('اطلاعیه‌ها و یادآور‌ها');
      // The kartable owns personal notifications now: that tab is gone, and
      // the reminders tab that replaced it stays silent until opened.
      expect(screen.queryByRole('tab', { name: 'اعلان‌های شخصی' })).not.toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'یادآور‌ها' })).toBeInTheDocument();
      // The announcements body mounts on the default tab — no read needed for
      // the reminders body until its tab opens.
      await waitFor(() => expect(jest.mocked(listAnnouncements)).toHaveBeenCalledTimes(1));
      expect(remindersMock).toHaveBeenCalledTimes(1);
    });

    it('never issues a notifications read from the dashboard', async () => {
      await ready();

      // The announcements read went out; the personal-notifications list never
      // mounts on this page any more — «کارتابل هوشمند» is its single home.
      await waitFor(() => expect(jest.mocked(listAnnouncements)).toHaveBeenCalledTimes(1));
      expect(notificationsMock).not.toHaveBeenCalled();
    });

    it('mounts the reminders body only when its tab opens', async () => {
      const user = await ready();

      await user.click(screen.getByRole('tab', { name: 'یادآور‌ها' }));
      await waitFor(() => expect(remindersMock).toHaveBeenCalledTimes(2));
      expect(await screen.findByTestId('core-widget-reminder-list')).toBeInTheDocument();
    });
  });

  describe('home metrics strip', () => {
    it('renders a tile per resolved contract, with real counts and real destinations', async () => {
      inboxUnreadMock.mockResolvedValue({ count: 8 });
      notifUnreadMock.mockResolvedValue({ count: 3 });
      homeInboxMock.mockResolvedValue({
        refreshedAt: '2026-10-26T00:00:00Z',
        sources: [
          {
            source: 'CORRESPONDENCE',
            label: 'مکاتبات',
            category: 'COMMUNICATION',
            state: 'READY',
            items: [],
            pendingCount: 5,
          },
          {
            source: 'HR_LEAVE',
            label: 'تأیید مرخصی',
            category: 'ACTION',
            state: 'READY',
            items: [],
            pendingCount: 4,
          },
        ],
      });
      announcementsUnreadMock.mockResolvedValue({ count: 5 });

      await ready();

      await waitFor(() =>
        expect(screen.getByTestId('core-metric-unreadLetters')).toHaveTextContent('۸')
      );
      // pendingActions = 5 + 4 across the two READY sources — never a sum the API
      // did not produce, and FORBIDDEN sources contribute nothing.
      expect(screen.getByTestId('core-metric-pendingActions')).toHaveTextContent('۹');
      expect(screen.getByTestId('core-metric-unreadNotifications')).toHaveTextContent('۳');
      // The overview tile uses the same caller-scoped aggregate as the sidebar chip.
      expect(screen.getByTestId('core-metric-unreadAnnouncements')).toHaveTextContent('۵');
      expect(screen.getByTestId('core-metric-unreadLetters')).toHaveAttribute(
        'href',
        '/home/correspondence'
      );
      expect(screen.getByTestId('core-metric-unreadNotifications')).toHaveAttribute(
        'href',
        '/home/notifications'
      );
    });

    it('hides only the failed contract instead of blanking the strip', async () => {
      inboxUnreadMock.mockRejectedValue(new Error('کارتابل در دسترس نیست'));

      await ready();

      await waitFor(() => expect(screen.getByTestId('core-home-metrics')).toBeInTheDocument());
      expect(screen.queryByTestId('core-metric-unreadLetters')).not.toBeInTheDocument();
      expect(screen.getByTestId('core-metric-unreadNotifications')).toBeInTheDocument();
      expect(screen.getByTestId('core-metric-upcomingReminders')).toBeInTheDocument();
    });

    it('issues no overview request without a session', async () => {
      useAuthMock.mockReturnValue(authState({ isAuthenticated: false }));

      await ready();

      expect(inboxUnreadMock).not.toHaveBeenCalled();
      expect(notifUnreadMock).not.toHaveBeenCalled();
      expect(screen.queryByTestId('core-home-metrics')).not.toBeInTheDocument();
    });
  });

  describe('without a PreferenceProvider', () => {
    it('renders the default layout, read-only', async () => {
      render(<CoreDashboard />);

      await waitFor(() =>
        expect(screen.getAllByTestId('core-widget')).toHaveLength(WIDGET_IDS.length)
      );
      expect(widgetOrder()).toEqual([...WIDGET_IDS]);
      // Nothing could be persisted, so no control claims otherwise.
      expect(screen.queryByTestId('core-layout-toggle')).not.toBeInTheDocument();
    });
  });
});
