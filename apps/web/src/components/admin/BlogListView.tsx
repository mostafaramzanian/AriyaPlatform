'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  BookOpen,
  CheckCircle2,
  Clock3,
  Eye,
  FileText,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { CoreForbidden } from '@/components/core/CoreStates';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  AdminBlogListItem,
  AdminBlogStats,
  BLOG_STATUSES,
  BLOG_STATUS_LABELS,
  BlogCategory,
  BlogStatusFilter,
  CmsApiError,
  archivePost,
  canArchive,
  deletePost,
  formatAdminDate,
  getAdminBlogStats,
  listAdminPosts,
  listBlogCategories,
  listTrashedPosts,
  restorePost,
} from '@/lib/cms-api';
import { cn } from '@/lib/utils';

/**
 * GET /blog/admin accepts an explicit status or ALL, while trash is a separate
 * endpoint because archived/deleted rows carry deletedAt. PUBLISHED is the
 * default: it matches the management surface in the Stitch reference and shows
 * the visible content inventory before workflow-specific queues.
 */
const DEFAULT_STATUS: BlogStatusFilter = 'PUBLISHED';
const TRASH_VIEW = 'TRASH' as const;
type ListView = BlogStatusFilter | typeof TRASH_VIEW;
type RowAction = 'archive' | 'delete' | 'restore';

const statusOptions = [
  { value: 'ALL', label: 'همه وضعیت‌ها' },
  ...BLOG_STATUSES.map((value) => ({
    value: value as string,
    label: BLOG_STATUS_LABELS[value] ?? value,
  })),
  { value: TRASH_VIEW, label: 'بایگانی/حذف‌شده (قابل بازگردانی)' },
];

const STATUS_STYLES: Record<string, string> = {
  PUBLISHED: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  DRAFT: 'border-muted-foreground/20 bg-muted text-muted-foreground',
  REVIEW: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400',
  SCHEDULED: 'border-sky-500/25 bg-sky-500/10 text-sky-600 dark:text-sky-400',
  ARCHIVED: 'border-slate-500/25 bg-slate-500/10 text-slate-600 dark:text-slate-400',
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
        STATUS_STYLES[status] ?? STATUS_STYLES.DRAFT
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {BLOG_STATUS_LABELS[status as keyof typeof BLOG_STATUS_LABELS] ?? status}
    </span>
  );
}

function MetricCard({
  title,
  value,
  caption,
  icon: Icon,
  tone,
}: {
  title: string;
  value: string;
  caption: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'emerald' | 'amber' | 'sky' | 'violet';
}) {
  const tones = {
    emerald: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    amber: 'border-amber-500/20 bg-amber-500/10 text-amber-600 dark:text-amber-400',
    sky: 'border-sky-500/20 bg-sky-500/10 text-sky-600 dark:text-sky-400',
    violet: 'border-violet-500/20 bg-violet-500/10 text-violet-600 dark:text-violet-400',
  };
  return (
    <section className="card-panel rounded-2xl p-4 shadow-sm transition-colors hover:border-primary/25">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-muted-foreground">{title}</p>
          <p className="mt-3 text-2xl font-extrabold tracking-tight text-foreground">{value}</p>
          <p className="mt-2 text-[11px] font-medium text-muted-foreground">{caption}</p>
        </div>
        <span
          className={cn(
            'grid h-10 w-10 shrink-0 place-items-center rounded-xl border',
            tones[tone]
          )}
        >
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
      </div>
    </section>
  );
}

function RowActions({
  post,
  isTrashView,
  pending,
  onArchive,
  onDelete,
  onRestore,
}: {
  post: AdminBlogListItem;
  isTrashView: boolean;
  pending: { id: string; action: RowAction } | null;
  onArchive: (post: AdminBlogListItem) => void;
  onDelete: (post: AdminBlogListItem) => void;
  onRestore: (post: AdminBlogListItem) => void;
}) {
  const busy = pending !== null;
  if (isTrashView) {
    return (
      <button
        type="button"
        onClick={() => onRestore(post)}
        disabled={busy}
        className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-emerald-600 transition hover:bg-emerald-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:text-emerald-400"
      >
        {pending?.id === post.id && pending.action === 'restore'
          ? 'در حال بازگردانی...'
          : 'بازگردانی'}
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-center gap-1">
      <Link
        href={`/home/blog/${post.id}/edit`}
        className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        ویرایش
      </Link>
      {post.status === 'PUBLISHED' && post.slug && (
        <Link
          href={`/blog/${post.slug}`}
          target="_blank"
          className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          مشاهده
        </Link>
      )}
      {canArchive(post.status) && (
        <button
          type="button"
          onClick={() => onArchive(post)}
          disabled={busy}
          className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-amber-600 transition hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:text-amber-400"
        >
          {pending?.id === post.id && pending.action === 'archive'
            ? 'در حال بایگانی...'
            : 'بایگانی'}
        </button>
      )}
      <button
        type="button"
        onClick={() => onDelete(post)}
        disabled={busy}
        className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-destructive transition hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {pending?.id === post.id && pending.action === 'delete' ? 'در حال حذف...' : 'حذف'}
      </button>
    </div>
  );
}

export function BlogListView() {
  const [view, setView] = React.useState<ListView>(DEFAULT_STATUS);
  const [query, setQuery] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [categories, setCategories] = React.useState<BlogCategory[]>([]);
  const [items, setItems] = React.useState<AdminBlogListItem[]>([]);
  const [stats, setStats] = React.useState<AdminBlogStats | null>(null);
  const [hasMore, setHasMore] = React.useState(false);
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<CmsApiError | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);
  const sharedVersion = useRealtimeVersion('shared');
  const [pending, setPending] = React.useState<{ id: string; action: RowAction } | null>(null);
  const [actionError, setActionError] = React.useState<CmsApiError | null>(null);
  const [actionNotice, setActionNotice] = React.useState<string | null>(null);
  const currentCursor = cursors[cursors.length - 1];
  const isTrashView = view === TRASH_VIEW;
  const isCompact = useMediaQuery('(max-width: 767px)');

  React.useEffect(() => {
    let cancelled = false;
    const filters: { cursor?: string; q?: string; categoryId?: string } = {
      cursor: currentCursor,
    };
    if (query) filters.q = query;
    if (categoryId) filters.categoryId = categoryId;
    const list = isTrashView
      ? listTrashedPosts(filters)
      : listAdminPosts({ ...filters, status: view as BlogStatusFilter });
    const stats = isTrashView ? Promise.resolve(null) : getAdminBlogStats().catch(() => null);

    Promise.all([list, stats])
      .then(([result, statsResult]) => {
        if (cancelled) return;
        setItems(result.items);
        setHasMore(result.hasMore);
        setStats(statsResult);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setHasMore(false);
        setStats(null);
        setError(
          err instanceof CmsApiError
            ? err
            : new CmsApiError(0, 'UNKNOWN', 'بار‌گذاری فهرست مطالب ناموفق بود.')
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [view, query, categoryId, currentCursor, reloadToken, sharedVersion, isTrashView]);

  React.useEffect(() => {
    let cancelled = false;
    listBlogCategories()
      .then((result) => {
        if (!cancelled) setCategories(result);
      })
      .catch(() => {
        // The list itself remains usable when the optional category facet fails.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function resetList() {
    setCursors([undefined]);
    setActionError(null);
    setActionNotice(null);
    setIsLoading(true);
    setError(null);
  }

  function handleStatusChange(next: string) {
    if (next === view) return;
    setView(next as ListView);
    resetList();
  }

  function handleSearchChange(value: string) {
    setQuery(value);
    resetList();
  }

  function handleCategoryChange(value: string) {
    setCategoryId(value);
    resetList();
  }

  function resetFilters() {
    setQuery('');
    setCategoryId('');
    setView(DEFAULT_STATUS);
    resetList();
  }

  async function runRowAction(
    post: AdminBlogListItem,
    action: RowAction,
    call: () => Promise<unknown>,
    notice: string
  ) {
    setActionError(null);
    setActionNotice(null);
    setPending({ id: post.id, action });
    try {
      await call();
      setActionNotice(notice);
      reload();
    } catch (err) {
      setActionError(
        err instanceof CmsApiError
          ? err
          : new CmsApiError(0, 'UNKNOWN', 'انجام این عملیات ناموفق بود.')
      );
    } finally {
      setPending(null);
    }
  }

  function handleArchive(post: AdminBlogListItem) {
    if (!window.confirm(`«${post.title}» بایگانی شود؟ پس از بایگانی از سایت حذف می‌شود.`)) return;
    void runRowAction(post, 'archive', () => archivePost(post.id), 'مطلب بایگانی شد.');
  }

  function handleDelete(post: AdminBlogListItem) {
    if (!window.confirm(`«${post.title}» حذف شود؟ حذف قابل بازگردانی است.`)) return;
    void runRowAction(post, 'delete', () => deletePost(post.id), 'مطلب حذف شد.');
  }

  function handleRestore(post: AdminBlogListItem) {
    if (!window.confirm(`«${post.title}» بازگردانی شود؟`)) return;
    void runRowAction(post, 'restore', () => restorePost(post.id), 'مطلب بازگردانی شد.');
  }

  function goNext() {
    const last = items[items.length - 1];
    if (!last) return;
    setCursors((prev) => [...prev, last.id]);
    setIsLoading(true);
    setError(null);
  }

  function goPrevious() {
    setCursors((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
    setIsLoading(true);
    setError(null);
  }

  if (error !== null && error.status === 403) return <CoreForbidden message={error.message} />;

  const publishedPercent =
    stats && stats.total > 0 ? Math.round((stats.published / stats.total) * 100) : 0;
  const categoryOptions = [
    { value: '', label: 'همه دسته‌ها' },
    ...categories.map((category) => ({ value: category.id, label: category.name })),
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-4 border-b border-border pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <nav aria-label="مسیر صفحه" className="mb-2 flex items-center gap-2 text-xs text-primary">
            <span>سامانه محتوا</span>
            <span aria-hidden="true">/</span>
            <span className="text-muted-foreground">فهرست و انتشارات</span>
          </nav>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
              مدیریت وبلاگ
            </h1>
            {stats && (
              <span className="rounded-full border border-border bg-muted/50 px-3 py-1 text-xs font-medium text-muted-foreground">
                کل مطالب: {stats.total.toLocaleString('fa-IR')} مورد
              </span>
            )}
          </div>
          <p className="mt-2 text-sm leading-7 text-muted-foreground">
            نظارت، بازبینی کیفیت و مدیریت وضعیت انتشار مطالب پلتفرم
          </p>
        </div>
        <Link
          href="/home/blog/new"
          className="btn-primary inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold shadow-sm transition active:scale-[0.98]"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          مطلب جدید
        </Link>
      </header>

      {!isTrashView && (
        <section
          aria-label="شاخص‌های مدیریت وبلاگ"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
        >
          <MetricCard
            title="مطالب منتشرشده"
            value={stats ? stats.published.toLocaleString('fa-IR') : '—'}
            caption={`${publishedPercent.toLocaleString('fa-IR')}٪ از کل مطالب`}
            icon={CheckCircle2}
            tone="emerald"
          />
          <MetricCard
            title="پیش‌نویس و در دست بررسی"
            value={stats ? stats.inProgress.toLocaleString('fa-IR') : '—'}
            caption="نیاز به پیگیری نویسندگی یا تأیید"
            icon={Clock3}
            tone="amber"
          />
          <MetricCard
            title="مجموع بازدید"
            value={stats ? stats.totalViews.toLocaleString('fa-IR') : '—'}
            caption="از شمارندهٔ واقعی بازدید مطالب"
            icon={Eye}
            tone="sky"
          />
          <MetricCard
            title="میانگین زمان مطالعه"
            value={
              stats
                ? stats.averageReadingTimeMin.toLocaleString('fa-IR', { maximumFractionDigits: 1 })
                : '—'
            }
            caption="دقیقه برای هر مطلب"
            icon={BookOpen}
            tone="violet"
          />
        </section>
      )}

      <section aria-label="فیلترهای فهرست وبلاگ" className="card-panel rounded-2xl p-4 shadow-sm">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_190px_190px_auto] lg:items-end">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-muted-foreground">
              جستجو در عنوان، نامک یا خلاصه
            </span>
            <span className="relative block">
              <Search
                className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => handleSearchChange(event.target.value)}
                disabled={isLoading}
                placeholder="جستجو در عنوان، شناسه یا نامک (slug)..."
                aria-label="جستجو در مطالب وبلاگ"
                className="w-full rounded-xl border border-border bg-background py-2.5 pe-4 ps-10 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
              />
            </span>
          </label>
          <Select
            label="وضعیت"
            name="status"
            id="status"
            value={view}
            options={statusOptions}
            onChange={(event) => handleStatusChange(event.target.value)}
            disabled={isLoading}
          />
          <Select
            label="دسته‌بندی"
            name="category"
            id="category"
            value={categoryId}
            options={categoryOptions}
            onChange={(event) => handleCategoryChange(event.target.value)}
            disabled={isLoading || isTrashView}
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={reload}
              disabled={isLoading}
              aria-label="تازه‌سازی فهرست"
              title="تازه‌سازی فهرست"
              className="grid h-10 w-10 place-items-center rounded-xl border border-border bg-muted/40 text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <RefreshCw
                className={cn('h-4 w-4', isLoading && 'animate-spin')}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={resetFilters}
              disabled={isLoading}
              className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs font-medium text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              حذف فیلترها
            </button>
          </div>
        </div>
      </section>

      {error && <Alert type="error" message={error.message} />}
      {actionNotice && <Alert type="success" message={actionNotice} />}
      {actionError && (
        <Alert
          type={actionError.status === 403 ? 'warning' : 'error'}
          message={
            actionError.status === 404
              ? 'این مطلب یافت نشد یا پیش‌تر حذف شده است.'
              : actionError.message
          }
        />
      )}

      {isLoading && (
        <div className="card-panel rounded-2xl p-10 text-center" role="status" aria-live="polite">
          <p className="text-sm text-muted-foreground">در حال بار‌گذاری مطالب...</p>
        </div>
      )}

      {!isLoading && !error && items.length === 0 && (
        <div className="card-panel rounded-2xl p-10 text-center">
          <FileText className="mx-auto h-10 w-10 text-muted-foreground/50" aria-hidden="true" />
          <h2 className="mt-4 text-sm font-bold text-foreground">مطلبی یافت نشد</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {isTrashView
              ? 'مطلب بایگانی‌شده یا حذف‌شده‌ای وجود ندارد.'
              : 'با فیلترهای فعلی مطلبی وجود ندارد. جستجو یا فیلترها را تغییر دهید.'}
          </p>
        </div>
      )}

      {!isLoading && !error && items.length > 0 && (
        <section
          aria-label="فهرست مطالب وبلاگ"
          className="card-panel overflow-hidden rounded-2xl p-0 shadow-sm"
        >
          {!isCompact ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-right text-sm">
                <caption className="sr-only">فهرست مطالب وبلاگ</caption>
                <thead className="border-b border-border bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-3.5 font-semibold">
                      عنوان مطلب
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-semibold">
                      نامک
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-semibold">
                      وضعیت
                    </th>
                    <th scope="col" className="px-4 py-3.5 font-semibold">
                      تاریخ انتشار
                    </th>
                    <th scope="col" className="px-4 py-3.5 text-center font-semibold">
                      مدت مطالعه
                    </th>
                    <th scope="col" className="px-4 py-3.5 text-center font-semibold">
                      آمار بازدید
                    </th>
                    <th scope="col" className="px-4 py-3.5 text-center font-semibold">
                      عملیات
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((post, index) => (
                    <tr key={post.id} className="transition-colors hover:bg-muted/30">
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-3">
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-xs font-black text-primary">
                            {(index + 1).toLocaleString('fa-IR', { minimumIntegerDigits: 2 })}
                          </span>
                          <div className="min-w-0">
                            <Link
                              href={`/home/blog/${post.id}/edit`}
                              className="block truncate font-bold text-foreground transition hover:text-primary"
                            >
                              {post.title}
                            </Link>
                            <p className="mt-1 max-w-md truncate text-[11px] text-muted-foreground">
                              {post.excerpt || `نویسنده: ${post.authorId ?? 'نامشخص'}`}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <code
                          className="inline-block max-w-[220px] truncate rounded-md border border-border bg-muted/50 px-2 py-1 text-left font-mono text-[11px] text-muted-foreground"
                          dir="ltr"
                        >
                          {post.slug || '—'}
                        </code>
                      </td>
                      <td className="px-4 py-4">
                        <StatusBadge status={post.status} />
                      </td>
                      <td className="px-4 py-4 text-muted-foreground">
                        {formatAdminDate(post.publishedAt)}
                      </td>
                      <td className="px-4 py-4 text-center">
                        <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
                          {post.readingTimeMin.toLocaleString('fa-IR')} دقیقه
                        </span>
                      </td>
                      <td className="px-4 py-4 text-center font-semibold text-foreground">
                        {(post.viewCount ?? 0).toLocaleString('fa-IR')}
                      </td>
                      <td className="px-4 py-4">
                        <RowActions
                          post={post}
                          isTrashView={isTrashView}
                          pending={pending}
                          onArchive={handleArchive}
                          onDelete={handleDelete}
                          onRestore={handleRestore}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.map((post, index) => (
                <article key={post.id} className="space-y-4 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-xs font-black text-primary">
                        {(index + 1).toLocaleString('fa-IR', { minimumIntegerDigits: 2 })}
                      </span>
                      <div className="min-w-0">
                        <Link
                          href={`/home/blog/${post.id}/edit`}
                          className="font-bold text-foreground"
                        >
                          {post.title}
                        </Link>
                        <p className="mt-1 text-xs leading-6 text-muted-foreground">
                          {post.excerpt || 'بدون خلاصه'}
                        </p>
                      </div>
                    </div>
                    <StatusBadge status={post.status} />
                  </div>
                  <dl className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                    <div className="rounded-xl bg-muted/40 p-2">
                      <dt>نامک</dt>
                      <dd className="mt-1 truncate font-mono text-foreground" dir="ltr">
                        {post.slug || '—'}
                      </dd>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-2">
                      <dt>انتشار</dt>
                      <dd className="mt-1 text-foreground">{formatAdminDate(post.publishedAt)}</dd>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-2">
                      <dt>مدت مطالعه</dt>
                      <dd className="mt-1 text-foreground">
                        {post.readingTimeMin.toLocaleString('fa-IR')} دقیقه
                      </dd>
                    </div>
                    <div className="rounded-xl bg-muted/40 p-2">
                      <dt>بازدید</dt>
                      <dd className="mt-1 text-foreground">
                        {(post.viewCount ?? 0).toLocaleString('fa-IR')}
                      </dd>
                    </div>
                  </dl>
                  <div className="flex justify-end">
                    <RowActions
                      post={post}
                      isTrashView={isTrashView}
                      pending={pending}
                      onArchive={handleArchive}
                      onDelete={handleDelete}
                      onRestore={handleRestore}
                    />
                  </div>
                </article>
              ))}
            </div>
          )}

          <footer className="flex flex-col gap-3 border-t border-border bg-muted/20 px-4 py-4 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <p>
              نمایش{' '}
              <strong className="text-foreground">{items.length.toLocaleString('fa-IR')}</strong>{' '}
              مطلب در صفحه {cursors.length.toLocaleString('fa-IR')}
            </p>
            {!error && (cursors.length > 1 || hasMore) && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  onClick={goPrevious}
                  disabled={cursors.length === 1 || isLoading}
                >
                  صفحه قبل
                </Button>
                <Button type="button" onClick={goNext} disabled={!hasMore || isLoading}>
                  صفحه بعد
                </Button>
              </div>
            )}
          </footer>
        </section>
      )}
    </div>
  );
}
