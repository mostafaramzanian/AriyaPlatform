import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrSearchView } from '../CorrSearchView';
import {
  fetchSearchStats,
  searchLetters,
  type CorrSearchItem,
} from '@/lib/correspondence-api';
import { fetchDirectory } from '@/lib/directory-api';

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
  searchLetters: jest.fn(),
  fetchSearchStats: jest.fn(),
}));

jest.mock('@/lib/directory-api', () => ({
  ...jest.requireActual('@/lib/directory-api'),
  fetchDirectory: jest.fn(),
}));

const searchMock = searchLetters as jest.MockedFunction<typeof searchLetters>;
const statsMock = fetchSearchStats as jest.MockedFunction<typeof fetchSearchStats>;
const directoryMock = fetchDirectory as jest.MockedFunction<typeof fetchDirectory>;

function row(partial: Partial<CorrSearchItem> = {}): CorrSearchItem {
  return {
    id: 's-1',
    letterNumber: 'AR-1405-00118',
    subject: 'قرارداد توسعه نرم‌افزار مالی',
    excerpt: 'این نامه در خصوص تمدید قرارداد توسعه ارسال می‌شود.',
    category: 'مکاتبات اداری',
    urgency: 'URGENT',
    classification: 'CONFIDENTIAL',
    status: 'SENT',
    letterDate: null,
    sentAt: '2026-01-09T10:00:00Z',
    createdAt: '2026-01-09T10:00:00Z',
    updatedAt: '2026-01-10T08:00:00Z',
    signed: true,
    attachmentCount: 1,
    firstAttachment: { fileName: 'contract.pdf', mimeType: 'application/pdf', size: 2_600_000 },
    sender: { id: 'u-1', firstName: 'سارا', lastName: 'محمدی', email: null, department: null },
    recipients: [
      {
        id: 'r-1',
        kind: 'TO',
        state: 'READ',
        deliveredAt: null,
        viewedAt: null,
        readAt: null,
        user: { id: 'u-2', firstName: 'علی', lastName: 'رضایی', email: null, department: null },
      },
    ],
    ...partial,
  } as CorrSearchItem;
}

/**
 * «جستجوی پیشرفته مکاتبات اداری» — Stitch redesign. Every control must reach
 * the REAL `GET /correspondence/search` query (q / letterNumber / subject /
 * partyId / status / urgency / classification / date range / attachments /
 * signed / order); the banner reads `search/stats`; nothing is client-only.
 */
beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  searchMock.mockResolvedValue({ items: [row()], hasMore: false, tookMs: 40 });
  statsMock.mockResolvedValue({ total: 1234, thisMonth: 88 });
  directoryMock.mockResolvedValue({ items: [], hasMore: false });
});

describe('banner', () => {
  it('renders the title, «دبیرخانه فعال» chip and stats from search/stats', async () => {
    render(<CorrSearchView />);

    expect(
      screen.getByRole('heading', { name: 'جستجوی پیشرفته مکاتبات اداری', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByText('دبیرخانه فعال')).toBeInTheDocument();
    expect(await screen.findByText('۱۲۳۴ نامه')).toBeInTheDocument();
    expect(screen.getByText('۸۸ فقره')).toBeInTheDocument();
  });

  it('survives a stats failure — the results list still renders', async () => {
    statsMock.mockRejectedValue(new Error('قطع'));
    render(<CorrSearchView />);

    expect(await screen.findByText('قرارداد توسعه نرم‌افزار مالی')).toBeInTheDocument();
    expect(screen.queryByText('۱۲۳۴ نامه')).not.toBeInTheDocument();
  });
});

describe('result cards', () => {
  it('renders letter number, badges, sender/recipient, attachment chip and tookMs', async () => {
    render(<CorrSearchView />);

    expect(await screen.findByText('AR-1405-00118')).toBeInTheDocument();
    expect(screen.getAllByText('فوری').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('محرمانه').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/فرستنده:/)).toHaveTextContent('سارا محمدی');
    expect(screen.getByText(/گیرنده:/)).toHaveTextContent('علی رضایی');
    expect(screen.getAllByText(/پیوست \(PDF/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/زمان پردازش/)).toHaveTextContent('۰.۰۴ ثانیه');
    expect(screen.getByRole('button', { name: 'مشاهده نامه و گردش' })).toBeInTheDocument();
  });
});

describe('server-side filtering', () => {
  it('sends the text query on «جستجو»', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.type(screen.getByLabelText('عبارت جستجو'), 'قرارداد');
    await user.click(screen.getByRole('button', { name: /^جستجو$/ }));
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'قرارداد' })),
    );
  });

  it('maps every panel field to real server params on «اعمال فیلتر‌ها»', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.type(screen.getByLabelText('شماره ثبت دبیرخانه / کد رهگیری'), 'AR-1405');
    await user.type(screen.getByLabelText('موضوع یا خلاصه نامه'), 'تمدید');
    await user.selectOptions(screen.getByLabelText('وضعیت نامه'), 'SENT');
    await user.selectOptions(screen.getByLabelText('فوریت'), 'URGENT');
    await user.selectOptions(screen.getByLabelText('طبقه‌بندی محرمانگی'), 'SECRET');
    await user.selectOptions(screen.getByLabelText('دسته‌بندی و حوزه موضوعی'), 'بخشنامه');
    await user.click(screen.getByRole('checkbox', { name: /فایل پیوست/ }));
    await user.click(screen.getByRole('checkbox', { name: /امضای ترسیمی/ }));

    await user.click(screen.getByRole('button', { name: /اعمال فیلتر‌ها/ }));
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          letterNumber: 'AR-1405',
          subject: 'تمدید',
          status: 'SENT',
          urgency: 'URGENT',
          classification: 'SECRET',
          category: 'بخشنامه',
          hasAttachments: 'yes',
          signed: 'yes',
        }),
      ),
    );
  });

  it('sends the picked Jalali day as the official-date bound key', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'از تاریخ' }));
    await user.click(await screen.findByTestId('jalali-picker-stub'));
    await user.click(screen.getByRole('button', { name: /اعمال فیلتر‌ها/ }));

    // ۱۴۰۵/۰۷/۱۵ → ۲۰۲۶-۱۰-۰۷ start-of-day ISO bound
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ dateFrom: '1405/07/15' }),
      ),
    );
  });

  it('resolves the party picker through the tenant-scoped directory and sends partyId', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      directoryMock.mockResolvedValue({
        items: [
          { id: 'u-9', firstName: 'رضا', lastName: 'کریمی', email: 'r@x.ir', department: 'مالی' },
        ],
        hasMore: false,
      });
      render(<CorrSearchView />);
      await act(async () => {
        await Promise.resolve();
      });

      await user.type(
        screen.getByPlaceholderText('نام شخص، اداره کل، یا شرکت طرف قرارداد…'),
        'رضا',
      );
      await act(async () => {
        jest.advanceTimersByTime(400);
      });
      await act(async () => {
        await Promise.resolve();
      });
      await user.click(await screen.findByRole('button', { name: /رضا کریمی/ }));

      await user.click(screen.getByRole('button', { name: /اعمال فیلتر‌ها/ }));
      await waitFor(() =>
        expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ partyId: 'u-9' })),
      );
      expect(directoryMock).toHaveBeenCalledWith(expect.objectContaining({ q: 'رضا' }));
    } finally {
      jest.useRealTimers();
    }
  });

  it('switches ordering through the sort select', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.selectOptions(screen.getByLabelText('مرتب‌سازی نتایج'), 'oldest');
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ order: 'oldest' })),
    );
  });

  it('«پاک کردن» clears every applied filter from the next query', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.selectOptions(screen.getByLabelText('فوریت'), 'URGENT');
    await user.click(screen.getByRole('button', { name: /اعمال فیلتر‌ها/ }));
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ urgency: 'URGENT' })),
    );

    await user.click(screen.getByRole('button', { name: /پاک کردن/ }));
    await waitFor(() => {
      const last = searchMock.mock.calls.at(-1)?.[0] ?? {};
      expect(last.urgency).toBeUndefined();
      expect(last.letterNumber).toBeUndefined();
    });
  });
});

describe('pagination', () => {
  it('pages forward with the last item id as cursor', async () => {
    const user = userEvent.setup();
    searchMock.mockResolvedValue({ items: [row()], hasMore: true, tookMs: 10 });
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.click(screen.getByRole('button', { name: 'صفحه بعدی' }));
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 's-1' })),
    );

    await user.click(screen.getByRole('button', { name: 'صفحه قبلی' }));
    await waitFor(() => {
      const last = searchMock.mock.calls.at(-1)?.[0] ?? {};
      expect(last.cursor).toBeUndefined();
    });
  });
});

describe('list states', () => {
  it('shows the error with a retry', async () => {
    const user = userEvent.setup();
    searchMock.mockRejectedValueOnce(new Error('شبکه قطع است'));
    render(<CorrSearchView />);

    expect(await screen.findByText('شبکه قطع است')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'تلاش دوباره' }));
    await waitFor(() => expect(searchMock).toHaveBeenCalledTimes(2));
  });

  it('shows the empty state', async () => {
    searchMock.mockResolvedValue({ items: [], hasMore: false });
    render(<CorrSearchView />);

    expect(await screen.findByText('نتیجه‌ای یافت نشد')).toBeInTheDocument();
  });
});

describe('recent searches and presets (localStorage)', () => {
  it('records the applied term as a recent chip and re-applies it', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.type(screen.getByLabelText('عبارت جستجو'), 'بخشنامه');
    await user.click(screen.getByRole('button', { name: /^جستجو$/ }));
    await screen.findByRole('button', { name: 'بخشنامه' });

    await user.click(screen.getByRole('button', { name: 'بخشنامه' }));
    await waitFor(() =>
      expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'بخشنامه' })),
    );
  });

  it('saves a filter preset and restores it', async () => {
    const user = userEvent.setup();
    render(<CorrSearchView />);
    await waitFor(() => expect(searchMock).toHaveBeenCalled());

    await user.selectOptions(screen.getByLabelText('فوریت'), 'CRITICAL');
    await user.type(screen.getByLabelText('نام الگوی فیلتر'), 'نامه‌های فوری');
    await user.click(screen.getByRole('button', { name: /ذخیرهٔ این الگو/ }));

    const chip = await screen.findByRole('button', { name: 'نامه‌های فوری' });
    await user.selectOptions(screen.getByLabelText('فوریت'), 'NORMAL');
    await user.click(chip);
    expect((screen.getByLabelText('فوریت') as HTMLSelectElement).value).toBe('CRITICAL');
  });
});
