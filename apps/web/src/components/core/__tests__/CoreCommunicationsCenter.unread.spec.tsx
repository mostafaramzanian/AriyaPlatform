import { cleanup, render, screen, waitFor } from '@testing-library/react';

import { CommunicationsCenterWidget } from '../CoreCommunicationsCenter';
import { useCorePermissions } from '../useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { listAnnouncements, getAnnouncementsUnreadCount, type Announcement } from '@/lib/announcements-api';
import { getUnreadCount, listNotifications, type NotificationItem } from '@/lib/notifications-api';
import type { CoreWidgetContext } from '../CoreDashboardWidgets';

/**
 * Phase 7.24 / B-724-1 (the A-724-1 ruling) graded a PERSONAL-NOTIFICATIONS chip on this card.
 * THAT SURFACE IS GONE, DELIBERATELY — see the removal note on `CommunicationsCenterWidget`:
 * the tab and its kartable-duplicating `GET /notifications` read were retired, because the
 * kartable is the single home for personal notifications.
 *
 * The first block below is therefore no longer chip coverage. It is the REMOVAL guard: it pins
 * the absence of the retired tab, testid and read, so a chip reappearing on this card has to be
 * a deliberate edit rather than a regression. The chip behaviour that DOES still govern this
 * card — the caller-scoped ANNOUNCEMENTS aggregate — is graded in the second block below.
 *
 * The expected chip text is written as literals (`\u06F0`..`\u06F9` are the platform's
 * Persian digits, `digits.ts`), so this spec cannot pass by re-using the code under test.
 */

jest.mock('@/lib/core-http', () => ({
  ...jest.requireActual('@/lib/core-http'),
  hasLocalSession: jest.fn(() => true),
}));

jest.mock('@/components/providers/RealtimeProvider', () => ({
  useRealtimeVersion: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

// `formatUnreadBadge` / `UNREAD_BADGE_CAP` stay REAL: the chip is required to reuse the
// bell's own rule, so this spec must not be able to swap that rule out.
jest.mock('@/lib/notifications-api', () => ({
  ...jest.requireActual('@/lib/notifications-api'),
  getUnreadCount: jest.fn(),
  listNotifications: jest.fn(),
}));

jest.mock('../useCorePermissions', () => ({ useCorePermissions: jest.fn() }));

jest.mock('next/navigation', () => ({
  useRouter: jest.fn(() => ({ refresh: jest.fn(), push: jest.fn(), replace: jest.fn() })),
  usePathname: jest.fn(() => '/admin'),
}));

jest.mock('@/lib/announcements-api', () => ({
  listAnnouncements: jest.fn(),
  getAnnouncementsUnreadCount: jest.fn(),
  createAnnouncement: jest.fn(),
  editAnnouncement: jest.fn(),
  transitionAnnouncement: jest.fn(),
}));

const countMock = jest.mocked(getUnreadCount);
const listMock = jest.mocked(listNotifications);
const announcementsMock = jest.mocked(listAnnouncements);
const announcementsCountMock = jest.mocked(getAnnouncementsUnreadCount);
const versionMock = jest.mocked(useRealtimeVersion);
const authMock = jest.mocked(useAuth);
const permissionsMock = jest.mocked(useCorePermissions);

const context = {
  enforcePermissions: true,
  rbac: { permissions: [] },
} as unknown as CoreWidgetContext;

/**
 * ONE unread row of the RETIRED personal-notifications feed. It is kept so the removal guard
 * below can prove the card never fetches such a page: the payload is available to the mock,
 * and the read is still never issued.
 */
const notification = (id: string): NotificationItem => ({
  id,
  type: 'SYSTEM',
  title: id,
  body: 'body',
  readAt: null,
  sourceType: null,
  sourceId: null,
  createdAt: '2026-10-26T08:00:00Z',
});

/** One unread row of the announcements feed, shaped as the list endpoint returns it. */
const announcementRow = (id: string): Announcement => ({
  id,
  title: id,
  body: 'body',
  status: 'PUBLISHED',
  publisherName: null,
  startsAt: null,
  endsAt: null,
  publishedAt: '2026-10-01T00:00:00.000Z',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  version: 1,
  audienceMode: 'ALL',
  readAt: null,
});

/** The testid of the chip and the tab this card retired; the removal guard queries it. */
const RETIRED_CHIP = 'comm-chip-notifications';

beforeEach(() => {
  jest.clearAllMocks();
  versionMock.mockReturnValue(0);
  authMock.mockReturnValue({ isAuthenticated: true } as unknown as ReturnType<typeof useAuth>);
  countMock.mockResolvedValue({ count: 0 });
  listMock.mockResolvedValue({ items: [], hasMore: false });
  // The announcements tab (the default one) is not what this spec grades: its read is held
  // pending so nothing settles outside the assertions' act() windows.
  announcementsMock.mockReturnValue(new Promise<never>(() => {}));
  // Neither chip reads a body-reported number any more, so both aggregates answer by default.
  announcementsCountMock.mockResolvedValue({ count: 0 });
  permissionsMock.mockReturnValue({
    roles: [],
    highestRole: null,
    status: null,
    reload: jest.fn(),
    permissions: [],
    isLoading: false,
    error: null,
  } as ReturnType<typeof useCorePermissions>);
});

describe('communications centre — the personal-notifications surface stays retired', () => {
  it('renders the two surviving tabs and leaves no trace of the retired one', () => {
    render(<CommunicationsCenterWidget context={context} />);

    // The two tabs whose contracts this card still answers...
    expect(document.getElementById('comm-tab-announcements')).toBeInTheDocument();
    expect(document.getElementById('comm-tab-reminders')).toBeInTheDocument();
    // ...and the retired one leaves nothing behind: no tab, no panel, no chip, no link.
    expect(document.getElementById('comm-tab-notifications')).toBeNull();
    expect(document.getElementById('comm-panel-notifications')).toBeNull();
    expect(screen.queryByTestId(RETIRED_CHIP)).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="notifications"]')).toBeNull();
  });

  it('issues no personal-notifications read, so no retired chip can come back', () => {
    listMock.mockResolvedValue({ items: [notification('n1')], hasMore: false });

    render(<CommunicationsCenterWidget context={context} />);

    // The payload is available to the mock and the card still never asks for it. The retired
    // chip's number came from `GET /notifications/unread-count`, and the kartable is the single
    // home for personal notifications — which is why that read was REMOVED rather than renamed.
    expect(countMock).not.toHaveBeenCalled();
    expect(listMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId(RETIRED_CHIP)).not.toBeInTheDocument();
  });

  it('keeps both surviving tabs usable when the announcements aggregate read fails', async () => {
    announcementsCountMock.mockRejectedValue(new Error('down'));

    render(<CommunicationsCenterWidget context={context} />);

    // A failed aggregate never breaks the card, and never fabricates a number.
    await waitFor(() =>
      expect(screen.queryByTestId('comm-chip-announcements')).not.toBeInTheDocument(),
    );
    const announcementsTab = document.getElementById('comm-tab-announcements') as HTMLButtonElement;
    const remindersTab = document.getElementById('comm-tab-reminders') as HTMLButtonElement;
    expect(announcementsTab).toBeEnabled();
    expect(remindersTab).toBeEnabled();
    expect(announcementsTab).toHaveAttribute('aria-selected', 'true');
  });

});

/**
 * Phase 7.23 / D-722-2 (option (a), the owner's ruling) — the ANNOUNCEMENTS chip.
 *
 * The ruling's whole point is that this number must be an aggregate over what the caller may
 * see, not a count of the ten rows the announcements tab happens to have loaded. So the cases
 * below grade the SOURCE: the chip answers while its body is still loading, it ignores unread
 * rows the page did bring, and it re-reads on the announcements channel's own version.
 */
describe('communications centre — the announcements chip reports the caller aggregate', () => {
  /** The aggregate's number, deliberately different from the loaded page's unread count. */
  const AGGREGATE = 7;
  const CHIP_AGGREGATE = '\u06F7';
  const CHIP_PAGE_LOCAL = '\u06F3';

  const announcementsChip = () => screen.getByTestId('comm-chip-announcements');

  it('answers with the aggregate while the announcements body is still loading', async () => {
    announcementsCountMock.mockResolvedValue({ count: AGGREGATE });

    render(<CommunicationsCenterWidget context={context} />);

    await waitFor(() => expect(announcementsChip()).toHaveTextContent(CHIP_AGGREGATE));
    // The body's read is still pending (see `beforeEach`): the number on screen cannot be a
    // count of rows that have not arrived.
    expect(announcementsMock).toHaveBeenCalled();
  });

  it('never presents the loaded page’s unread rows as the total', async () => {
    announcementsCountMock.mockResolvedValue({ count: AGGREGATE });
    announcementsMock.mockResolvedValue({
      items: [announcementRow('a1'), announcementRow('a2'), announcementRow('a3')],
      total: 30,
      page: 1,
      pageSize: 10,
    });

    render(<CommunicationsCenterWidget context={context} />);

    await waitFor(() => expect(announcementsChip()).toHaveTextContent(CHIP_AGGREGATE));
    // Three unread rows are rendered below it, and the chip is still the aggregate: 3 is what
    // the retired page-local arithmetic would have shown.
    expect(announcementsChip()).not.toHaveTextContent(CHIP_PAGE_LOCAL);
  });

  it('re-reads the aggregate when the announcements channel version bumps', async () => {
    announcementsCountMock.mockResolvedValue({ count: AGGREGATE });
    const { rerender } = render(<CommunicationsCenterWidget context={context} />);
    await waitFor(() => expect(announcementsChip()).toHaveTextContent(CHIP_AGGREGATE));

    announcementsCountMock.mockResolvedValue({ count: 3 });
    versionMock.mockImplementation((channel) => (channel === 'announcements' ? 1 : 0));
    rerender(<CommunicationsCenterWidget context={context} />);

    await waitFor(() => expect(announcementsChip()).toHaveTextContent(CHIP_PAGE_LOCAL));
    expect(announcementsCountMock).toHaveBeenCalledTimes(2);
  });

  it('shows no chip at zero and no chip without an authenticated caller', async () => {
    render(<CommunicationsCenterWidget context={context} />);

    await waitFor(() => expect(announcementsCountMock).toHaveBeenCalled());
    // Zero is no chip — the bell's rule, since a chip exists to say "something is waiting".
    await waitFor(() =>
      expect(screen.queryByTestId('comm-chip-announcements')).not.toBeInTheDocument(),
    );

    cleanup();
    authMock.mockReturnValue({ isAuthenticated: false } as unknown as ReturnType<typeof useAuth>);

    render(<CommunicationsCenterWidget context={context} />);

    await waitFor(() =>
      expect(screen.queryByTestId('comm-chip-announcements')).not.toBeInTheDocument(),
    );
    expect(announcementsCountMock).toHaveBeenCalledTimes(1);
  });
});

