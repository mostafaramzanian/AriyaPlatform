import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CoreTrashView } from '../CoreTrashView';
import * as trashApi from '@/lib/trash-api';

jest.mock('@/lib/trash-api', () => ({
  listTrash: jest.fn(),
  restoreTrashItem: jest.fn(),
}));

const items = [
  {
    id: 't1',
    entityType: 'REMINDER',
    entityId: 'r1',
    title: 'یادآور جلسه',
    deletedAt: '2026-11-01T10:00:00Z',
  },
  {
    id: 't2',
    entityType: 'SURVEY_DRAFT',
    entityId: 's1',
    title: 'نظر‌سنجی پیش‌نویس',
    deletedAt: '2026-10-30T08:00:00Z',
  },
];

const list = trashApi.listTrash as jest.Mock;
const restore = trashApi.restoreTrashItem as jest.Mock;

describe('CoreTrashView', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows a loading state then the empty message', async () => {
    let resolve!: (v: unknown) => void;
    list.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<CoreTrashView />);
    expect(screen.getByText(/در حال بار‌گذاری/)).toBeInTheDocument();
    resolve({ items: [], nextCursor: null, canManage: false });
    await screen.findByText('موردی در سطل زباله وجود ندارد.');
  });

  it('renders each item with its Persian type label and Jalali date', async () => {
    list.mockResolvedValue({ items, nextCursor: null, canManage: false });
    render(<CoreTrashView />);
    expect(await screen.findByText('یادآور جلسه')).toBeInTheDocument();
    expect(screen.getByText('نظر‌سنجی پیش‌نویس')).toBeInTheDocument();
    expect(screen.getByText(/یادآور · حذف‌شده در/)).toBeInTheDocument();
    expect(screen.getByText(/پیش‌نویس نظرسنجی · حذف‌شده در/)).toBeInTheDocument();
  });

  it('restores an item and removes it from the list; the button is busy-guarded', async () => {
    list.mockResolvedValue({ items, nextCursor: null, canManage: false });
    let finish!: () => void;
    restore.mockReturnValue(new Promise<void>((r) => (finish = r)));
    render(<CoreTrashView />);
    const btn = (await screen.findAllByRole('button', { name: /بازیابی/ }))[0];
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    fireEvent.click(btn); // repeated click while pending — must not double-fire
    expect(restore).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(screen.queryByText('یادآور جلسه')).not.toBeInTheDocument());
  });

  it('keeps the item and allows a deliberate retry after a restore failure', async () => {
    list.mockResolvedValue({ items, nextCursor: null, canManage: false });
    restore.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ restored: true });
    render(<CoreTrashView />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'بازیابی' }))[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'بازیابی با خطا مواجه شد. لطفاً دوباره تلاش کنید.'
    );
    expect(screen.getByText('یادآور جلسه')).toBeInTheDocument();
    const button = screen.getAllByRole('button', { name: 'بازیابی' })[0];
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText('یادآور جلسه')).not.toBeInTheDocument());
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it('exposes only the approved type filters and uses the API filter', async () => {
    list.mockResolvedValue({ items: [], nextCursor: null, canManage: false });
    render(<CoreTrashView />);
    const filter = await screen.findByRole('combobox', { name: 'نوع رکورد' });
    expect(Array.from(filter.querySelectorAll('option')).map((option) => option.value)).toEqual([
      '',
      'SURVEY_DRAFT',
      'CORRESPONDENCE_DRAFT',
      'REMINDER',
      'BLOG_POST',
      'MEDIA',
      'STOCK_TRANSFER_DRAFT',
      'BOM_DRAFT',
      'STOCK_COUNT_OPEN',
      'PURCHASE_DRAFT',
      'CHECK_REQUEST_DRAFT',
    ]);
    fireEvent.change(filter, { target: { value: 'CORRESPONDENCE_DRAFT' } });
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ entityType: 'CORRESPONDENCE_DRAFT' })
    );
    expect(await screen.findByText('موردی در سطل زباله وجود ندارد.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /حذف دائمی|پاک‌سازی/ })).not.toBeInTheDocument();
  });

  it('surfaces a fetch error instead of an empty list', async () => {
    list.mockRejectedValue(new Error('network'));
    render(<CoreTrashView />);
    expect(await screen.findByRole('alert')).toHaveTextContent('دریافت فهرست با خطا مواجه شد.');
  });
});
