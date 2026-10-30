import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrDraftsView } from '../CorrDraftsView';
import {
  deleteDraft,
  fetchDraftsSummary,
  listDrafts,
  sendLetter,
  type CorrLetter,
} from '@/lib/correspondence-api';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/lib/calendar-api', () => ({
  ...jest.requireActual('@/lib/calendar-api'),
  getCalendarToday: jest.fn(() =>
    Promise.resolve({
      date: '1405/07/20',
      jy: 1405,
      jm: 7,
      jd: 20,
      monthName: 'مهر',
      weekdayName: 'دوشنبه',
      weekday: 2,
    }),
  ),
}));

// Stub the real (API-backed) month grid; the test only needs onSelect.
jest.mock('@/components/core/CoreJalaliDatePicker', () => ({
  CoreJalaliDatePicker: ({ onSelect }: { onSelect: (date: string) => void }) => (
    <button type="button" data-testid="jalali-picker-stub" onClick={() => onSelect('1405/07/15')}>
      انتخاب ۱۵ مهر
    </button>
  ),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  listDrafts: jest.fn(),
  fetchDraftsSummary: jest.fn(),
  deleteDraft: jest.fn(),
  sendLetter: jest.fn(),
  newCorrKey: jest.fn(() => 'key-1'),
}));

const listDraftsMock = listDrafts as jest.MockedFunction<typeof listDrafts>;
const summaryMock = fetchDraftsSummary as jest.MockedFunction<typeof fetchDraftsSummary>;
const deleteMock = deleteDraft as jest.MockedFunction<typeof deleteDraft>;
const sendMock = sendLetter as jest.MockedFunction<typeof sendLetter>;

const SUMMARY = { total: 17, urgent: 3, readyToSend: 5, lastEditedAt: '2026-01-10T08:00:00Z' };

function draft(partial: Partial<CorrLetter> = {}): CorrLetter {
  return {
    id: 'd-1',
    letterNumber: 'AR-1405-00012',
    subject: 'درخواست اعتبار پروژه',
    category: 'مالی',
    urgency: 'URGENT',
    classification: 'CONFIDENTIAL',
    status: 'DRAFT',
    letterDate: null,
    sentAt: null,
    createdAt: '2026-01-09T10:00:00Z',
    updatedAt: '2026-01-10T08:00:00Z',
    sender: { id: 'u-1', firstName: 'سارا', lastName: 'محمدی', email: null, department: null },
    recipients: [
      {
        id: 'r-1',
        kind: 'TO',
        state: 'PENDING',
        deliveredAt: null,
        viewedAt: null,
        readAt: null,
        user: { id: 'u-2', firstName: 'علی', lastName: 'رضایی', email: null, department: null },
      },
    ],
    ...partial,
  } as CorrLetter;
}

/**
 * «پیش‌نویس‌ها» — Stitch corporate redesign. KPIs come ONLY from
 * `GET /correspondence/drafts/summary`; every filter control must reach the
 * server query (q / from / to / hasAttachment / recent / classification /
 * order) — nothing may be filtered in the browser.
 */
beforeEach(() => {
  jest.clearAllMocks();
  listDraftsMock.mockResolvedValue({ items: [draft()], hasMore: false });
  summaryMock.mockResolvedValue(SUMMARY);
  deleteMock.mockResolvedValue(undefined as never);
  sendMock.mockResolvedValue({} as never);
});

describe('header and KPI strip', () => {
  it('renders the title, the active-drafts chip and compose CTA', async () => {
    render(<CorrDraftsView />);

    expect(screen.getByRole('heading', { name: 'پیش‌نویس‌ها', level: 1 })).toBeInTheDocument();
    expect(await screen.findByText('۱۷ پیش‌نویس فعال')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ایجاد پیش‌نویس جدید/ })).toBeInTheDocument();
  });

  it('renders KPI counts straight from drafts/summary — never from rows', async () => {
    render(<CorrDraftsView />);
    await waitFor(() => expect(summaryMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('۱۷')).toBeInTheDocument(); // total
    expect(screen.getByText('۳')).toBeInTheDocument(); // urgent
    expect(screen.getByText('۵')).toBeInTheDocument(); // readyToSend
    expect(screen.getByText('آخرین ذخیره')).toBeInTheDocument();
  });

  it('keeps the list alive when the summary endpoint fails', async () => {
    summaryMock.mockRejectedValue(new Error('سرویس قطع است'));
    render(<CorrDraftsView />);

    expect(await screen.findByText('درخواست اعتبار پروژه')).toBeInTheDocument();
    expect(screen.queryByText('۱۷ پیش‌نویس فعال')).not.toBeInTheDocument();
  });
});

describe('server-side filters', () => {
  it('debounces search text into the server q parameter', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(<CorrDraftsView />);
      const before = listDraftsMock.mock.calls.length;

      await user.type(screen.getByLabelText('جستجو در پیش‌نویس‌ها'), 'CR-99');
      await act(async () => {
        jest.advanceTimersByTime(600);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(listDraftsMock.mock.calls.length).toBeGreaterThan(before);
      expect(listDraftsMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'CR-99' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('maps quick chips to real server params', async () => {
    const user = userEvent.setup();
    render(<CorrDraftsView />);
    await waitFor(() => expect(listDraftsMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'فقط محرمانه' }));
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ classification: 'CONFIDENTIAL' }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'دارای پیوست' }));
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ hasAttachment: true }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'ویرایش‌های اخیر' }));
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(expect.objectContaining({ recent: true })),
    );

    await user.click(screen.getByRole('button', { name: 'همهٔ موارد' }));
    await waitFor(() => {
      const last = listDraftsMock.mock.calls.at(-1)?.[0] ?? {};
      expect(last.classification).toBeUndefined();
      expect(last.hasAttachment).toBeUndefined();
      expect(last.recent).toBeUndefined();
    });
  });

  it('converts a Jalali pick into the Gregorian from/to query params', async () => {
    const user = userEvent.setup();
    render(<CorrDraftsView />);
    await waitFor(() => expect(listDraftsMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'از تاریخ' }));
    await user.click(await screen.findByTestId('jalali-picker-stub'));
    // ۱۴۰۵/۰۷/۱۵ → ۲۰۲۶-۱۰-۰۷
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: '2026-10-07' }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'تا تاریخ' }));
    await user.click(await screen.findByTestId('jalali-picker-stub'));
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: '2026-10-07', to: '2026-10-07' }),
      ),
    );

    await user.selectOptions(screen.getByLabelText('مرتب‌سازی پیش‌نویس‌ها'), 'createdAt_desc');
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ order: 'createdAt_desc' }),
      ),
    );
  });
});

describe('pagination', () => {
  it('pages forward with the last item id as cursor', async () => {
    const user = userEvent.setup();
    listDraftsMock.mockResolvedValue({ items: [draft()], hasMore: true });
    render(<CorrDraftsView />);
    await waitFor(() => expect(listDraftsMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'بعدی' }));
    await waitFor(() =>
      expect(listDraftsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ cursor: 'd-1' }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'قبلی' }));
    await waitFor(() => {
      const last = listDraftsMock.mock.calls.at(-1)?.[0] ?? {};
      expect(last.cursor).toBeUndefined();
    });
  });
});

describe('row actions', () => {
  it('deletes a draft only after the inline confirm', async () => {
    const user = userEvent.setup();
    render(<CorrDraftsView />);
    await screen.findByText('درخواست اعتبار پروژه');

    await user.click(screen.getByRole('button', { name: 'حذف درخواست اعتبار پروژه' }));
    expect(deleteMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'تأیید حذف؟' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith('d-1'));
    await waitFor(() =>
      expect(screen.queryByText('درخواست اعتبار پروژه')).not.toBeInTheDocument(),
    );
  });

  it('sends through the idempotent send endpoint', async () => {
    const user = userEvent.setup();
    render(<CorrDraftsView />);
    await screen.findByText('درخواست اعتبار پروژه');

    await user.click(screen.getByRole('button', { name: 'ارسال درخواست اعتبار پروژه' }));
    await waitFor(() => expect(sendMock).toHaveBeenCalledWith('d-1', 'key-1'));
  });
});

describe('list states', () => {
  it('shows the error with a retry that reissues the real read', async () => {
    const user = userEvent.setup();
    listDraftsMock.mockRejectedValueOnce(new Error('شبکه قطع است'));
    render(<CorrDraftsView />);

    expect(await screen.findByText('شبکه قطع است')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تلاش مجدد' }));
    await waitFor(() => expect(listDraftsMock).toHaveBeenCalledTimes(2));
  });

  it('shows the empty state with a compose action', async () => {
    listDraftsMock.mockResolvedValue({ items: [], hasMore: false });
    render(<CorrDraftsView />);

    expect(await screen.findByText('پیش‌نویسی یافت نشد')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ایجاد نامه جدید/ })).toBeInTheDocument();
  });
});
