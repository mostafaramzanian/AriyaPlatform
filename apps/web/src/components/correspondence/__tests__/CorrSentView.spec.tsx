import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrSentView } from '../CorrSentView';
import {
  archiveLetter,
  fetchSentSummary,
  listSent,
  removeSentFromList,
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

jest.mock('@/components/core/CoreJalaliDatePicker', () => ({
  CoreJalaliDatePicker: ({ onSelect }: { onSelect: (date: string) => void }) => (
    <button type="button" data-testid="jalali-picker-stub" onClick={() => onSelect('1405/07/15')}>
      انتخاب ۱۵ مهر
    </button>
  ),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  listSent: jest.fn(),
  fetchSentSummary: jest.fn(),
  archiveLetter: jest.fn(),
  removeSentFromList: jest.fn(),
  fetchLetterContent: jest.fn(),
}));

const listSentMock = listSent as jest.MockedFunction<typeof listSent>;
const summaryMock = fetchSentSummary as jest.MockedFunction<typeof fetchSentSummary>;
const archiveMock = archiveLetter as jest.MockedFunction<typeof archiveLetter>;
const removeMock = removeSentFromList as jest.MockedFunction<typeof removeSentFromList>;

const SUMMARY = {
  total: 24,
  viewed: 18,
  readRate: 75,
  acted: 14,
  inProgress: 4,
  attachmentOrConfidential: 6,
  signed: 2,
  monthDeltaPct: 14,
};

function sent(partial: Partial<CorrLetter> = {}): CorrLetter {
  return {
    id: 's-1',
    letterNumber: 'AR-1405-00124',
    subject: 'ابلاغیه برنامه ارتقای زیرساخت',
    category: 'فناوری اطلاعات',
    urgency: 'URGENT',
    classification: 'NORMAL',
    status: 'SENT',
    letterDate: null,
    sentAt: '2026-10-10T10:15:00Z',
    createdAt: '2026-10-10T09:00:00Z',
    updatedAt: '2026-10-10T10:15:00Z',
    excerpt: 'با سلام و احترام، پیرو تصمیمات هیئت مدیره…',
    attachmentCount: 1,
    recipientStats: { total: 2, read: 1 },
    sender: { id: 'me', firstName: 'مدیر', lastName: 'سیستم', email: null, department: null },
    recipients: [
      {
        id: 'r-1',
        kind: 'TO',
        state: 'READ',
        deliveredAt: '2026-10-10T10:16:00Z',
        viewedAt: '2026-10-10T11:00:00Z',
        readAt: '2026-10-10T11:05:00Z',
        user: { id: 'u-2', firstName: 'احسان', lastName: 'رحیمی', email: null, department: 'مدیریت فناوری اطلاعات' },
      },
    ],
    ...partial,
  } as CorrLetter;
}

/**
 * «نامه‌های ارسالی» — Stitch corporate redesign. KPIs come ONLY from
 * `GET /correspondence/sent/summary`; every filter reaches the server query
 * (q / from / to / unviewed / urgent / confidential / hasAttachment / order).
 */
beforeEach(() => {
  jest.clearAllMocks();
  listSentMock.mockResolvedValue({ items: [sent()], hasMore: false });
  summaryMock.mockResolvedValue(SUMMARY);
  archiveMock.mockResolvedValue({} as never);
  removeMock.mockResolvedValue({ removed: true, id: 's-1' });
});

describe('header and KPI strip', () => {
  it('renders the title, the active chip and both actions', async () => {
    render(<CorrSentView />);

    expect(screen.getByRole('heading', { name: 'نامه‌های ارسالی', level: 1 })).toBeInTheDocument();
    expect(await screen.findByText('۲۴ نامه فعال')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ایجاد نامه جدید/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /خروجی اکسل/ })).toBeInTheDocument();
  });

  it('renders the four KPIs straight from sent/summary', async () => {
    render(<CorrSentView />);
    await waitFor(() => expect(summaryMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('۲۴')).toBeInTheDocument(); // total
    expect(screen.getByText('۱۸')).toBeInTheDocument(); // viewed
    expect(screen.getByText('۱۴')).toBeInTheDocument(); // acted
    expect(screen.getByText('۶')).toBeInTheDocument(); // attachmentOrConfidential
    expect(screen.getByText('نرخ مطالعه ۷۵٪')).toBeInTheDocument();
    expect(screen.getByText('۴ نامه در جریان')).toBeInTheDocument();
    expect(screen.getByText('۲ دارای امضای ترسیمی')).toBeInTheDocument();
    expect(screen.getByText('+۱۴٪ نسبت به ماه پیش')).toBeInTheDocument();
  });

  it('keeps the list alive when the summary endpoint fails', async () => {
    summaryMock.mockRejectedValue(new Error('سرویس قطع است'));
    render(<CorrSentView />);

    expect(await screen.findByText('ابلاغیه برنامه ارتقای زیرساخت')).toBeInTheDocument();
    expect(screen.queryByText('۲۴ نامه فعال')).not.toBeInTheDocument();
  });
});

describe('server-side filters', () => {
  it('debounces search into the server q parameter', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(<CorrSentView />);
      const before = listSentMock.mock.calls.length;

      await user.type(screen.getByLabelText('جستجو در نامه‌های ارسالی'), 'AR-99');
      await act(async () => {
        jest.advanceTimersByTime(600);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(listSentMock.mock.calls.length).toBeGreaterThan(before);
      expect(listSentMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'AR-99' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('maps quick chips to real server params', async () => {
    const user = userEvent.setup();
    render(<CorrSentView />);
    await waitFor(() => expect(listSentMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'مشاهده‌نشده توسط گیرنده' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(expect.objectContaining({ unviewed: true })),
    );

    await user.click(screen.getByRole('button', { name: 'فوری و آنی' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(expect.objectContaining({ urgent: true })),
    );

    await user.click(screen.getByRole('button', { name: 'دارای پیوست رسمی' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ hasAttachment: true }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'محرمانه' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ confidential: true }),
      ),
    );
  });

  it('resets every filter with باز‌نشانی فیلتر‌ها', async () => {
    const user = userEvent.setup();
    render(<CorrSentView />);
    await waitFor(() => expect(listSentMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'محرمانه' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ confidential: true }),
      ),
    );

    await user.click(screen.getByRole('button', { name: /باز‌نشانی فیلتر‌ها/ }));
    await waitFor(() => {
      const last = listSentMock.mock.calls.at(-1)?.[0] ?? {};
      expect(last.confidential).toBeUndefined();
      expect(last.q).toBeUndefined();
    });
  });

  it('converts a Jalali pick into the Gregorian from param', async () => {
    const user = userEvent.setup();
    render(<CorrSentView />);
    await waitFor(() => expect(listSentMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'از تاریخ' }));
    await user.click(await screen.findByTestId('jalali-picker-stub'));

    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ from: '2026-10-07' }),
      ),
    );
  });
});

describe('row rendering and selection', () => {
  it('renders number, excerpt, recipient and read status per row', async () => {
    render(<CorrSentView />);

    expect(await screen.findByText('AR-1405-00124')).toBeInTheDocument();
    expect(screen.getByText(/با سلام و احترام/)).toBeInTheDocument();
    expect(screen.getByText('احسان رحیمی')).toBeInTheDocument();
    expect(screen.getByText(/مشاهده‌شده \(۱\/۲\)/)).toBeInTheDocument();
    expect(screen.getByText('۱ پیوست')).toBeInTheDocument();
  });

  it('bulk-archives the selected letters through the real endpoint', async () => {
    const user = userEvent.setup();
    render(<CorrSentView />);
    await screen.findByText('ابلاغیه برنامه ارتقای زیرساخت');

    await user.click(screen.getByRole('checkbox', { name: /انتخاب ابلاغیه/ }));
    await user.click(screen.getByRole('button', { name: 'بایگانی' }));

    await waitFor(() => expect(archiveMock).toHaveBeenCalledWith('s-1', null));
    await waitFor(() =>
      expect(screen.queryByText('ابلاغیه برنامه ارتقای زیرساخت')).not.toBeInTheDocument(),
    );
  });

  it('removes a letter from MY list only after the inline confirm', async () => {
    const user = userEvent.setup();
    render(<CorrSentView />);
    await screen.findByText('ابلاغیه برنامه ارتقای زیرساخت');

    await user.click(screen.getByRole('button', { name: /حذف ابلاغیه/ }));
    expect(removeMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'تأیید حذف؟' }));
    await waitFor(() => expect(removeMock).toHaveBeenCalledWith('s-1'));
  });
});

describe('pagination and states', () => {
  it('pages forward with the last item id as cursor', async () => {
    const user = userEvent.setup();
    listSentMock.mockResolvedValue({ items: [sent()], hasMore: true });
    render(<CorrSentView />);
    await waitFor(() => expect(listSentMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'بعدی' }));
    await waitFor(() =>
      expect(listSentMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 's-1' })),
    );
  });

  it('shows the error with a retry that reissues the real read', async () => {
    const user = userEvent.setup();
    listSentMock.mockRejectedValueOnce(new Error('شبکه قطع است'));
    render(<CorrSentView />);

    expect(await screen.findByText('شبکه قطع است')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تلاش مجدد' }));
    await waitFor(() => expect(listSentMock).toHaveBeenCalledTimes(2));
  });

  it('shows the design empty state', async () => {
    listSentMock.mockResolvedValue({ items: [], hasMore: false });
    render(<CorrSentView />);

    expect(await screen.findByText(/وضعیت پیش‌فرض کارتابل‌های خالی/)).toBeInTheDocument();
    // Header CTA + empty-state CTA both render the same compose action.
    expect(screen.getAllByRole('button', { name: /ایجاد نامه جدید/ })).toHaveLength(2);
  });
});
