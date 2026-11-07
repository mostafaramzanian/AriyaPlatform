import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CorrArchiveView } from '../CorrArchiveView';
import {
  archiveLetter,
  createArchiveFolder,
  deleteArchiveFolder,
  fetchArchiveSummary,
  listArchive,
  listArchiveFolders,
  unarchiveLetter,
  type CorrArchiveEntry,
  type CorrArchiveFolder,
  type CorrArchiveSummary,
} from '@/lib/correspondence-api';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/lib/correspondence-api', () => ({
  ...jest.requireActual('@/lib/correspondence-api'),
  listArchive: jest.fn(),
  listArchiveFolders: jest.fn(),
  fetchArchiveSummary: jest.fn(),
  createArchiveFolder: jest.fn(),
  deleteArchiveFolder: jest.fn(),
  archiveLetter: jest.fn(),
  unarchiveLetter: jest.fn(),
}));

const listMock = listArchive as jest.MockedFunction<typeof listArchive>;
const foldersMock = listArchiveFolders as jest.MockedFunction<typeof listArchiveFolders>;
const summaryMock = fetchArchiveSummary as jest.MockedFunction<typeof fetchArchiveSummary>;
const createMock = createArchiveFolder as jest.MockedFunction<typeof createArchiveFolder>;
const deleteMock = deleteArchiveFolder as jest.MockedFunction<typeof deleteArchiveFolder>;
const archiveMock = archiveLetter as jest.MockedFunction<typeof archiveLetter>;
const unarchiveMock = unarchiveLetter as jest.MockedFunction<typeof unarchiveLetter>;

const FOLDERS: CorrArchiveFolder[] = [
  { id: 'f-1', name: 'قرارداد‌ها و امور حقوقی', parentId: null, entryCount: 22, createdAt: '' },
  { id: 'f-2', name: 'مکاتبات هیئت مدیره و محرمانه', parentId: null, entryCount: 8, createdAt: '' },
];

const SUMMARY: CorrArchiveSummary = {
  total: 1480,
  last7Days: 24,
  signedLast7Days: 24,
  monthDeltaPct: 12,
  storageBytes: 1_288_490_189,
  storageQuotaBytes: 5 * 1024 * 1024 * 1024,
  folderCount: 2,
  confidentialFolderCount: 1,
  topCategories: ['فوری', 'مالیات_۱۴۰۴', 'پیمانکاران'],
};

function entry(partial: Partial<CorrArchiveEntry> = {}): CorrArchiveEntry {
  return {
    id: 'e-1',
    letterId: 'l-1',
    folderId: null,
    archivedAt: '2026-01-10T08:00:00Z',
    removedAt: null,
    letter: {
      id: 'l-1',
      letterNumber: 'AR-1404-09823',
      subject: 'انعقاد متمم قرارداد شماره ۴۲۲ توسعه زیرساخت و سرور‌ها',
      category: 'قرارداد‌ها',
      urgency: 'URGENT',
      classification: 'CONFIDENTIAL',
      status: 'SENT',
      letterDate: null,
      sentAt: '2026-01-09T10:00:00Z',
      createdAt: '2026-01-09T10:00:00Z',
      updatedAt: '2026-01-10T08:00:00Z',
      signed: true,
      attachmentCount: 1,
      firstAttachment: { fileName: 'contract.pdf', mimeType: 'application/pdf', size: 4_200_000 },
      sender: { id: 'u-1', firstName: 'سارا', lastName: 'محمدی', email: null, department: null },
      recipients: [],
    },
    ...partial,
  } as CorrArchiveEntry;
}

/**
 * «بایگانی مکاتبات» — Stitch redesign. KPIs come ONLY from
 * `archive/summary`; folders from `archive/folders`; every toolbar control
 * (q / urgency / category tag / order) must reach the REAL archive query.
 */
beforeEach(() => {
  jest.clearAllMocks();
  listMock.mockResolvedValue({ items: [entry()], hasMore: false });
  foldersMock.mockResolvedValue(FOLDERS);
  summaryMock.mockResolvedValue(SUMMARY);
  createMock.mockResolvedValue(FOLDERS[0]);
  deleteMock.mockResolvedValue({ deleted: true, id: 'f-1' });
  archiveMock.mockResolvedValue({} as never);
  unarchiveMock.mockResolvedValue({ removed: true, id: 'l-1' });
});

describe('header and KPI strip', () => {
  it('renders the title, cloud-sync chip and action buttons', async () => {
    render(<CorrArchiveView />);

    expect(screen.getByRole('heading', { name: 'بایگانی مکاتبات', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('همگام‌سازی ابری فعال')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /خروجی و بکاپ اسناد/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /ایجاد پوشه جدید/ })).toBeInTheDocument();
  });

  it('renders KPI counts straight from archive/summary', async () => {
    render(<CorrArchiveView />);
    await waitFor(() => expect(summaryMock).toHaveBeenCalledTimes(1));

    expect(await screen.findByText('۱,۴۸۰')).toBeInTheDocument();
    expect(screen.getByText(/٪۱۲ بیشتر از ماه گذشته/)).toBeInTheDocument();
    expect(screen.getByText('۲')).toBeInTheDocument(); // folderCount
    expect(screen.getByText('۲۴')).toBeInTheDocument(); // last7Days
    expect(screen.getByText(/۲۴ فقره با امضای ترسیمی/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });
});

describe('folders rail', () => {
  it('renders server folders with real entry counts and the «بدون پوشه» row', async () => {
    render(<CorrArchiveView />);

    expect(await screen.findByText('قرارداد‌ها و امور حقوقی')).toBeInTheDocument();
    expect(screen.getByText('مکاتبات هیئت مدیره و محرمانه')).toBeInTheDocument();
    expect(screen.getByText('۲۲')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /بدون پوشه/ })).toBeInTheDocument();
  });

  it('switches folder → next list call carries that folderId', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText('قرارداد‌ها و امور حقوقی');

    await user.click(screen.getByRole('button', { name: /^قرارداد‌ها و امور حقوقی/ }));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith('f-1', expect.anything()));
  });

  it('creates a folder through the real endpoint', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText('قرارداد‌ها و امور حقوقی');

    await user.type(screen.getByLabelText('پوشه جدید'), 'پروژه‌های IT');
    await user.click(screen.getByRole('button', { name: 'ایجاد پوشه' }));
    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith({ name: 'پروژه‌های IT' }),
    );
  });

  it('deletes a folder only after the inline confirm', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText('قرارداد‌ها و امور حقوقی');

    await user.click(screen.getByRole('button', { name: 'حذف پوشه قرارداد‌ها و امور حقوقی' }));
    expect(deleteMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'مطمئنم' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith('f-1'));
  });
});

describe('server-side toolbar', () => {
  it('debounces the search box into the real q param', async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(<CorrArchiveView />);
      const before = listMock.mock.calls.length;
      await user.type(screen.getByLabelText('جستجو در پوشه'), 'قرارداد');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(500);
      });
      expect(listMock.mock.calls.length).toBeGreaterThan(before);
      expect(listMock).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ q: 'قرارداد' }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('maps urgency select, tag chips and sort to real params', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText('قرارداد‌ها و امور حقوقی');

    await user.selectOptions(screen.getByLabelText('فیلتر فوریت'), 'URGENT');
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(null, expect.objectContaining({ urgency: 'URGENT' })),
    );

    await user.click(screen.getByRole('button', { name: /مالیات_۱۴۰۴/ }));
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ category: 'مالیات_۱۴۰۴' }),
      ),
    );

    await user.selectOptions(screen.getByLabelText('مرتب‌سازی نامه‌های بایگانی'), 'subject_asc');
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(
        null,
        expect.objectContaining({ order: 'subject_asc' }),
      ),
    );
  });
});

describe('entry cards', () => {
  it('renders the real letter data — number, badges, sender, archive date, attachment', async () => {
    render(<CorrArchiveView />);

    expect(await screen.findByText('AR-1404-09823')).toBeInTheDocument();
    expect(screen.getByText(/انعقاد متمم قرارداد شماره/)).toBeInTheDocument();
    expect(screen.getByText('نسخه تأیید شده سند')).toBeInTheDocument();
    expect(screen.getByText(/فرستنده: سارا محمدی/)).toBeInTheDocument();
    expect(screen.getByText(/تاریخ بایگانی:/)).toBeInTheDocument();
    expect(screen.getByText(/پیوست: contract.pdf \(PDF/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'مشاهده سند' })).toBeInTheDocument();
  });

  it('moves the entry to another folder through the real archive endpoint', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText(/انعقاد متمم قرارداد شماره/);

    await user.click(
      screen.getByRole('button', { name: /تغییر پوشه انعقاد متمم قرارداد شماره/ }),
    );
    await user.selectOptions(
      screen.getByLabelText(/پوشه مقصد برای/),
      'f-1',
    );
    await user.click(screen.getByRole('button', { name: 'انتقال' }));
    await waitFor(() => expect(archiveMock).toHaveBeenCalledWith('l-1', 'f-1'));
  });

  it('unarchives only after the inline confirm', async () => {
    const user = userEvent.setup();
    render(<CorrArchiveView />);
    await screen.findByText(/انعقاد متمم قرارداد شماره/);

    await user.click(
      screen.getByRole('button', { name: /برداشتن انعقاد متمم قرارداد شماره.*از بایگانی/ }),
    );
    expect(unarchiveMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'برداشتن؟' }));
    await waitFor(() => expect(unarchiveMock).toHaveBeenCalledWith('l-1'));
  });

  it('shows the empty state with a kanban action', async () => {
    listMock.mockResolvedValue({ items: [], hasMore: false });
    render(<CorrArchiveView />);

    expect(await screen.findByText(/نامه‌ای بایگانی نشده است/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /مشاهده کارتابل نامه‌ها/ })).toBeInTheDocument();
  });
});
