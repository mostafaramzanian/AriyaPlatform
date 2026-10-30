import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnnouncementsBody, AnnouncementManagementView } from '../CoreAnnouncements';
import { useCorePermissions } from '../useCorePermissions';
import { listAnnouncements, createAnnouncement, transitionAnnouncement, type Announcement } from '@/lib/announcements-api';
import { CoreApiError } from '@/lib/core-http';
import type { CoreWidgetContext } from '../CoreDashboardWidgets';

jest.mock('../useCorePermissions', () => ({ useCorePermissions: jest.fn() }));
jest.mock('@/components/providers/AuthProvider', () => ({ useAuth: () => ({ isAuthenticated: true }) }));
jest.mock('@/lib/announcements-api', () => ({
  listAnnouncements: jest.fn(), createAnnouncement: jest.fn(), editAnnouncement: jest.fn(), transitionAnnouncement: jest.fn(),
}));

const list = jest.mocked(listAnnouncements);
const permissions = jest.mocked(useCorePermissions);
const item: Announcement = {
  id: 'a', title: 'اطلاعیه آزمایشی', body: '<script>محتوای اطلاعیه</script>', status: 'PUBLISHED',
  publisherName: 'ناشر سازمان', startsAt: null, endsAt: null, publishedAt: '2026-10-26T08:00:00Z',
  createdAt: '2026-10-26T08:00:00Z', updatedAt: '2026-10-26T08:00:00Z', version: 1, audienceMode: 'ALL',
};
const context = { enforcePermissions: true, rbac: { permissions: [] } } as unknown as CoreWidgetContext;
const page = (items: Announcement[] = [], total = items.length) => ({ items, total, page: 1, pageSize: 10 });

beforeEach(() => {
  jest.clearAllMocks();
  list.mockResolvedValue(page());
  permissions.mockReturnValue({ roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: [], isLoading: false, error: null } as ReturnType<typeof useCorePermissions>);
});

it('loads only the ordinary tenant-facing endpoint and never offers publishing to ordinary users', async () => {
  list.mockResolvedValue(page([item]));
  const { container } = render(<AnnouncementsBody context={context} />);
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(list).toHaveBeenCalledWith(1, false);
  expect(screen.queryByText('مدیریت اطلاعیه‌ها')).not.toBeInTheDocument();
  expect(screen.queryByText('اطلاعیه جدید')).not.toBeInTheDocument();
  expect(container.querySelector('script')).toBeNull();
  expect(screen.getByText(item.body)).toBeInTheDocument();
});

it('distinguishes loading, genuine empty results, and source failures', async () => {
  list.mockRejectedValueOnce(new CoreApiError('failed', 500));
  render(<AnnouncementsBody context={context} />);
  expect(screen.getByText('در حال دریافت اطلاعیه‌ها...')).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('خطا');
  expect(screen.queryByText(/اطلاعیه فعالی/)).not.toBeInTheDocument();
  list.mockResolvedValueOnce(page());
  await userEvent.click(screen.getByRole('button', { name: 'تلاش مجدد' }));
  expect(await screen.findByText('اطلاعیه فعالی برای سازمان شما وجود ندارد.')).toBeInTheDocument();
});

it.each([403, 404, 503])('distinguishes the source response %s from an empty list', async (status) => {
  list.mockRejectedValue(new CoreApiError('denied', status));
  render(<AnnouncementsBody context={context} />);
  expect(await screen.findByRole('alert')).toHaveTextContent(status === 403 ? 'دسترسی ندارید' : 'در دسترس نیست');
  expect(screen.queryByText(/اطلاعیه فعالی/)).not.toBeInTheDocument();
});

it('does not mount the management reader without permission or while RBAC is unresolved', () => {
  const { rerender } = render(<AnnouncementManagementView />);
  expect(screen.getByRole('alert')).toHaveTextContent('مجوز');
  expect(list).not.toHaveBeenCalled();
  permissions.mockReturnValue({ roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: [], isLoading: true, error: null } as ReturnType<typeof useCorePermissions>);
  rerender(<AnnouncementManagementView />);
  expect(list).not.toHaveBeenCalled();
});

it('does not issue a management read after RBAC failure', () => {
  permissions.mockReturnValue({ roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: ['announcements.manage'], isLoading: false, error: 'offline' } as ReturnType<typeof useCorePermissions>);
  render(<AnnouncementManagementView />);
  expect(screen.getByRole('alert')).toHaveTextContent('بررسی دسترسی ناموفق');
  expect(list).not.toHaveBeenCalled();
});

it('creates only a draft and sends no tenant, publisher or status authority fields', async () => {
  permissions.mockReturnValue({ roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: ['announcements.manage'], isLoading: false, error: null } as ReturnType<typeof useCorePermissions>);
  jest.mocked(createAnnouncement).mockResolvedValue({ ...item, status: 'DRAFT' });
  render(<AnnouncementManagementView />);
  await waitFor(() => expect(list).toHaveBeenCalledWith(1, true, {}));
  await userEvent.click(screen.getByRole('button', { name: /ایجاد اطلاعیه جدید/ }));
  await userEvent.type(screen.getByLabelText('عنوان اطلاعیه'), 'عنوان جدید');
  await userEvent.type(screen.getByLabelText('متن اطلاعیه'), 'متن جدید');
  await userEvent.click(screen.getByRole('button', { name: 'ذخیره پیش‌نویس' }));
  await waitFor(() => expect(createAnnouncement).toHaveBeenCalledWith({ title: 'عنوان جدید', body: 'متن جدید', startsAt: null, endsAt: null, audienceMode: 'ALL', audienceUserIds: [] }));
  expect(transitionAnnouncement).not.toHaveBeenCalled();
});

it('keeps publication explicit, versioned, and refreshes afterwards', async () => {
  permissions.mockReturnValue({ roles: [], highestRole: null, status: null, reload: jest.fn(), permissions: ['announcements.manage'], isLoading: false, error: null } as ReturnType<typeof useCorePermissions>);
  list.mockResolvedValue(page([{ ...item, status: 'DRAFT' }]));
  jest.mocked(transitionAnnouncement).mockResolvedValue(item);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  render(<AnnouncementManagementView />);
  await userEvent.click(await screen.findByRole('button', { name: 'انتشار' }));
  await waitFor(() => expect(transitionAnnouncement).toHaveBeenCalledWith('a', 'PUBLISHED', 1));
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  confirm.mockRestore();
});

it('pages using the server total rather than counting visible rows', async () => {
  list.mockResolvedValue(page([item], 25));
  render(<AnnouncementsBody context={context} />);
  await screen.findByText(item.title);
  await userEvent.click(screen.getByRole('button', { name: 'بعدی' }));
  await waitFor(() => expect(list).toHaveBeenCalledWith(2, false));
});
