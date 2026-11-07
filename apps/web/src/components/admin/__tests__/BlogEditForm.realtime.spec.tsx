import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BlogEditForm } from '../BlogEditForm';
import * as cmsApi from '@/lib/cms-api';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/home/blog/post-1/edit',
}));

jest.mock('@/lib/cms-api', () => ({
  ...jest.requireActual('@/lib/cms-api'),
  getAdminPost: jest.fn(),
  updatePost: jest.fn(),
  listBlogCategories: jest.fn().mockResolvedValue([]),
  listBlogTags: jest.fn().mockResolvedValue([]),
}));

jest.mock('@/components/providers/RealtimeProvider', () => ({
  useRealtimeVersion: jest.fn(),
}));

const getAdminPost = cmsApi.getAdminPost as jest.MockedFunction<typeof cmsApi.getAdminPost>;
const versionMock = useRealtimeVersion as jest.MockedFunction<typeof useRealtimeVersion>;

const post = (title = 'عنوان موجود'): cmsApi.AdminBlogPost => ({
  id: 'post-1',
  title,
  slug: 'existing-post',
  content: 'محتوای موجود که به‌اندازه کافی طولانی است برای عبور از اعتبار‌سنجی.',
  excerpt: 'خلاصه موجود',
  status: 'DRAFT',
  publishedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  deletedAt: null,
  authorId: 'user-1',
  readingTimeMin: 2,
  featuredImageId: null,
  seoMetadata: null,
  categories: [],
  tags: [],
});

describe('BlogEditForm — realtime dirty guard', () => {
  afterEach(() => jest.clearAllMocks());

  it('keeps unsaved local edits and warns instead of overwriting on an external update', async () => {
    getAdminPost.mockResolvedValue(post());
    versionMock.mockReturnValue(0);
    const { rerender } = render(<BlogEditForm id="post-1" />);
    const titleInput = await screen.findByDisplayValue('عنوان موجود');

    await userEvent.clear(titleInput);
    await userEvent.type(titleInput, 'ویرایش ذخیره‌نشده');

    // Another editor changed the post: the version bump refetches, but the
    // dirty form must NOT silently lose local work.
    getAdminPost.mockResolvedValue(post('عنوان تغییرکرده توسط دیگری'));
    versionMock.mockReturnValue(1);
    rerender(<BlogEditForm id="post-1" />);

    await waitFor(() => expect(getAdminPost).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByText(/در session دیگری به‌روزرسانی شده/)).toBeInTheDocument()
    );
    // Local edit survived — the fetched "other" title did not overwrite it.
    expect(screen.getByDisplayValue('ویرایش ذخیره‌نشده')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('عنوان تغییرکرده توسط دیگری')).not.toBeInTheDocument();
  });

  it('applies the external version when the form is clean', async () => {
    getAdminPost.mockResolvedValue(post());
    versionMock.mockReturnValue(0);
    const { rerender } = render(<BlogEditForm id="post-1" />);
    await screen.findByDisplayValue('عنوان موجود');

    getAdminPost.mockResolvedValue(post('عنوان جدید خارجی'));
    versionMock.mockReturnValue(1);
    rerender(<BlogEditForm id="post-1" />);

    await waitFor(() => expect(screen.getByDisplayValue('عنوان جدید خارجی')).toBeInTheDocument());
    expect(screen.queryByText(/در session دیگری به‌روزرسانی شده/)).not.toBeInTheDocument();
  });
});
