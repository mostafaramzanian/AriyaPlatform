import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrInboxView } from '../CorrInboxView';
import {
  fetchCartableSummary,
  listInbox,
  listReferralInbox,
} from '@/lib/correspondence-api';

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  listInbox: jest.fn(),
  listReferralInbox: jest.fn(),
  fetchCartableSummary: jest.fn(),
  markLetter: jest.fn(),
  removeInboxItem: jest.fn(),
  updateReferralStatus: jest.fn(),
}));

const listInboxMock = listInbox as jest.MockedFunction<typeof listInbox>;
const listReferralsMock = listReferralInbox as jest.MockedFunction<typeof listReferralInbox>;
const summaryMock = fetchCartableSummary as jest.MockedFunction<typeof fetchCartableSummary>;

const SUMMARY = { inboxTotal: 24, unread: 5, referralsTotal: 7, draftsTotal: 6, sentTotal: 18 };

/**
 * پیشخوان مکاتبات (`/admin/correspondence`) — Stitch(15) redesign.
 *
 * Every KPI number must come from `GET /correspondence/cartable/summary`
 * (actor-scoped server counts), every filter control must reach the server
 * query, and a summary failure must never blank the cartable.
 */

beforeEach(() => {
  jest.clearAllMocks();
  listInboxMock.mockResolvedValue({ items: [], hasMore: false });
  listReferralsMock.mockResolvedValue({ items: [], hasMore: false });
  summaryMock.mockResolvedValue(SUMMARY);
});

describe('workspace header and shortcuts', () => {
  it('renders the title, compose action and the four real-route shortcuts', async () => {
    render(<CorrInboxView />);

    expect(screen.getByRole('heading', { name: 'پیشخوان مکاتبات', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /ایجاد نامه جدید/ })).toHaveAttribute(
      'href',
      '/admin/correspondence/new',
    );

    const nav = screen.getByRole('navigation', { name: 'میان‌برهای مکاتبات' });
    const hrefs = Array.from(nav.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/admin/correspondence/drafts',
      '/admin/correspondence/sent',
      '/admin/correspondence/search',
      '/admin/correspondence/archive',
    ]);
  });
});

describe('KPI strip', () => {
  it('renders the four counts straight from cartable/summary', async () => {
    render(<CorrInboxView />);
    await waitFor(() => expect(summaryMock).toHaveBeenCalledTimes(1));

    const strip = screen.getByRole('region', { name: 'شاخص‌های کارتابل' });
    expect(within(strip).getByText('۲۴')).toBeInTheDocument(); // inboxTotal
    expect(within(strip).getByText('۷')).toBeInTheDocument(); // referralsTotal
    expect(within(strip).getByText('۱۸')).toBeInTheDocument(); // sentTotal
    expect(within(strip).getByText('۶')).toBeInTheDocument(); // draftsTotal
    expect(screen.getByText(/۵ نامهٔ خوانده‌نشده/)).toBeInTheDocument();
    expect(within(strip).getByText('ارجاع‌های دریافتی')).toBeInTheDocument();
  });

  it('keeps the cartable alive when the summary endpoint fails', async () => {
    summaryMock.mockRejectedValue(new Error('سرویس قطع است'));
    render(<CorrInboxView />);

    expect(await screen.findByText('سرویس قطع است')).toBeInTheDocument();
    expect(await screen.findByText('نامه دریافتی یافت نشد')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /ایجاد نامه جدید/ })).toBeInTheDocument();
  });
});

describe('server-side cartable filters', () => {
  it('sends urgency and classification in the inbox query', async () => {
    const user = userEvent.setup();
    render(<CorrInboxView />);
    await waitFor(() => expect(listInboxMock).toHaveBeenCalled());

    await user.selectOptions(screen.getByLabelText('فیلتر فوریت'), 'URGENT');
    await waitFor(() =>
      expect(listInboxMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ urgency: 'URGENT' }),
      ),
    );

    await user.selectOptions(screen.getByLabelText('فیلتر طبقه‌بندی'), 'CONFIDENTIAL');
    await waitFor(() =>
      expect(listInboxMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ urgency: 'URGENT', classification: 'CONFIDENTIAL' }),
      ),
    );
  });

  it('debounces the search text into the server q parameter', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(<CorrInboxView />);
      const before = listInboxMock.mock.calls.length;

      await user.type(screen.getByLabelText('جستجوی کارتابل'), 'CR-99');
      await act(async () => {
        jest.advanceTimersByTime(600);
      });

      await act(async () => {
        await Promise.resolve();
      });
      expect(listInboxMock.mock.calls.length).toBeGreaterThan(before);
      expect(listInboxMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'CR-99' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('maps the referrals-tab state filter to referral statuses', async () => {
    const user = userEvent.setup();
    render(<CorrInboxView />);
    await waitFor(() => expect(listInboxMock).toHaveBeenCalled());

    await user.click(screen.getByRole('tab', { name: /ارجاع‌های دریافتی/ }));
    await waitFor(() => expect(listReferralsMock).toHaveBeenCalledTimes(1));

    await user.selectOptions(screen.getByLabelText('فیلتر وضعیت'), 'PENDING');
    await waitFor(() =>
      expect(listReferralsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: 'PENDING' }),
      ),
    );
  });
});

describe('cartable states', () => {
  it('shows the list error with a retry that reissues the real read', async () => {
    const user = userEvent.setup();
    listInboxMock.mockRejectedValueOnce(new Error('شبکه قطع است'));
    render(<CorrInboxView />);

    expect(await screen.findByText('شبکه قطع است')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'تلاش دوباره' })[0]);
    await waitFor(() => expect(listInboxMock).toHaveBeenCalledTimes(2));
  });

  it('does not derive tab counts from loaded rows — summary is the only source', async () => {
    render(<CorrInboxView />);
    await waitFor(() => expect(summaryMock).toHaveBeenCalled());
    const strip = screen.getByRole('region', { name: 'شاخص‌های کارتابل' });
    expect(await within(strip).findByText('۲۴')).toBeInTheDocument();
    expect(listInboxMock).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });
});
