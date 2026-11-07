'use client';

import * as React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Clock3,
  Eye,
  FileText,
  Mail,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  getTrashPreview,
  listTrash,
  restoreTrashItem,
  type TrashItem,
  type TrashPreview,
} from '@/lib/trash-api';
import { CoreApiError } from '@/lib/core-http';
import { cn } from '@/lib/utils';

/** Days matching the purge job's default retention window (TRASH_RETENTION_DAYS). */
const RETENTION_DAYS = 30;

const TYPE_LABELS: Record<TrashItem['entityType'], string> = {
  SURVEY_DRAFT: 'پیش‌نویس نظرسنجی',
  CORRESPONDENCE_DRAFT: 'پیش‌نویس مکاتبات',
  REMINDER: 'یادآور',
  BLOG_POST: 'مطلب وبلاگ',
  MEDIA: 'رسانه',
  STOCK_TRANSFER_DRAFT: 'سند انتقال موجودی',
  BOM_DRAFT: 'ساختار محصول (پیش‌نویس)',
  STOCK_COUNT_OPEN: 'شمارش موجودی',
  PURCHASE_DRAFT: 'سند خرید (پیش‌نویس)',
  CHECK_REQUEST_DRAFT: 'درخواست چک (پیش‌نویس)',
};

const TYPE_BADGES: Record<TrashItem['entityType'], { label: string; className: string }> = {
  SURVEY_DRAFT: {
    label: 'پیش‌نویس نظرسنجی',
    className: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300',
  },
  CORRESPONDENCE_DRAFT: {
    label: 'پیش‌نویس مکاتبات',
    className: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
  },
  REMINDER: {
    label: 'یادآور سازمانی',
    className: 'border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
  },
  BLOG_POST: {
    label: 'مطلب وبلاگ',
    className: 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-300',
  },
  MEDIA: {
    label: 'رسانه',
    className: 'border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-300',
  },
  STOCK_TRANSFER_DRAFT: {
    label: 'سند انتقال موجودی',
    className: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300',
  },
  BOM_DRAFT: {
    label: 'ساختار محصول',
    className: 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-300',
  },
  STOCK_COUNT_OPEN: {
    label: 'شمارش موجودی',
    className: 'border-teal-500/25 bg-teal-500/10 text-teal-600 dark:text-teal-300',
  },
  PURCHASE_DRAFT: {
    label: 'سند خرید',
    className: 'border-violet-500/25 bg-violet-500/10 text-violet-600 dark:text-violet-300',
  },
  CHECK_REQUEST_DRAFT: {
    label: 'درخواست چک',
    className: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
  },
};

const TYPE_ICONS: Record<TrashItem['entityType'], { icon: typeof Clock3; className: string }> = {
  SURVEY_DRAFT: {
    icon: ClipboardList,
    className: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-500 dark:text-cyan-400',
  },
  CORRESPONDENCE_DRAFT: {
    icon: Mail,
    className: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-500 dark:text-emerald-400',
  },
  REMINDER: {
    icon: Clock3,
    className: 'border-indigo-500/25 bg-indigo-500/10 text-indigo-500 dark:text-indigo-400',
  },
  BLOG_POST: {
    icon: FileText,
    className: 'border-rose-500/25 bg-rose-500/10 text-rose-500 dark:text-rose-400',
  },
  MEDIA: {
    icon: FileText,
    className: 'border-violet-500/25 bg-violet-500/10 text-violet-500 dark:text-violet-400',
  },
  STOCK_TRANSFER_DRAFT: {
    icon: FileText,
    className: 'border-cyan-500/25 bg-cyan-500/10 text-cyan-500 dark:text-cyan-400',
  },
  BOM_DRAFT: {
    icon: FileText,
    className: 'border-amber-500/25 bg-amber-500/10 text-amber-500 dark:text-amber-400',
  },
  STOCK_COUNT_OPEN: {
    icon: FileText,
    className: 'border-teal-500/25 bg-teal-500/10 text-teal-500 dark:text-teal-400',
  },
  PURCHASE_DRAFT: {
    icon: FileText,
    className: 'border-violet-500/25 bg-violet-500/10 text-violet-500 dark:text-violet-400',
  },
  CHECK_REQUEST_DRAFT: {
    icon: FileText,
    className: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-500 dark:text-emerald-400',
  },
};

type SortKey = 'newest' | 'oldest' | 'expiring';

function daysRemaining(deletedAt: string): number {
  const elapsed = Math.floor((Date.now() - new Date(deletedAt).getTime()) / 86_400_000);
  return Math.max(0, RETENTION_DAYS - elapsed);
}

function formatDeletedAt(iso: string): string {
  return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso)
  );
}

function KpiCard({
  title,
  value,
  caption,
  icon: Icon,
  tone,
}: {
  title: string;
  value: string;
  caption: string;
  icon: typeof Clock3;
  tone: string;
}) {
  return (
    <section className="card-panel flex items-center justify-between gap-3 rounded-2xl p-4 shadow-sm transition-colors hover:border-primary/25">
      <div>
        <p className="text-xs font-medium text-muted-foreground">{title}</p>
        <h3 className="mt-1 text-2xl font-black text-foreground">
          {value} <span className="text-xs font-normal text-muted-foreground">مورد</span>
        </h3>
        <p className="mt-1 text-[11px] text-muted-foreground">{caption}</p>
      </div>
      <span className={cn('grid h-12 w-12 shrink-0 place-items-center rounded-xl border', tone)}>
        <Icon className="h-6 w-6" aria-hidden="true" />
      </span>
    </section>
  );
}

export function CoreTrashView() {
  const [items, setItems] = React.useState<TrashItem[]>([]);
  const [counts, setCounts] = React.useState<Record<TrashItem['entityType'], number>>({
    SURVEY_DRAFT: 0,
    CORRESPONDENCE_DRAFT: 0,
    REMINDER: 0,
    BLOG_POST: 0,
    MEDIA: 0,
    STOCK_TRANSFER_DRAFT: 0,
    BOM_DRAFT: 0,
    STOCK_COUNT_OPEN: 0,
    PURCHASE_DRAFT: 0,
    CHECK_REQUEST_DRAFT: 0,
  });
  const [total, setTotal] = React.useState(0);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [restoreError, setRestoreError] = React.useState<string | null>(null);
  const [entityType, setEntityType] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [searchInput, setSearchInput] = React.useState('');
  const [sort, setSort] = React.useState<SortKey>('newest');
  const [preview, setPreview] = React.useState<TrashPreview | null>(null);
  const [previewId, setPreviewId] = React.useState<string | null>(null);
  const [previewError, setPreviewError] = React.useState<string | null>(null);

  const currentCursor = cursors[cursors.length - 1];

  React.useEffect(() => {
    const timer = setTimeout(() => setQuery(searchInput.trim()), 350);
    return () => clearTimeout(timer);
  }, [searchInput]);

  React.useEffect(() => {
    let active = true;
    listTrash({
      ...(entityType ? { entityType } : {}),
      ...(query ? { search: query } : {}),
      ...(currentCursor ? { cursor: currentCursor } : {}),
    })
      .then((r) => {
        if (!active) return;
        setItems(r.items);
        setNextCursor(r.nextCursor);
        if (r.counts) setCounts(r.counts);
        setTotal(r.total ?? r.items.length);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!active) return;
        setError(
          e instanceof CoreApiError && e.status === 403
            ? 'دسترسی ندارید.'
            : 'دریافت فهرست با خطا مواجه شد.'
        );
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [entityType, query, currentCursor]);

  function refilter(mutate: () => void) {
    mutate();
    setCursors([undefined]);
    setRestoreError(null);
    setLoading(true);
    setError(null);
  }

  const restore = async (id: string) => {
    setBusyId(id);
    setRestoreError(null);
    try {
      await restoreTrashItem(id);
      setItems((prev) => prev.filter((i) => i.id !== id));
      const removed = items.find((i) => i.id === id);
      if (removed) {
        setCounts((prev) => ({
          ...prev,
          [removed.entityType]: Math.max(0, prev[removed.entityType] - 1),
        }));
        setTotal((prev) => Math.max(0, prev - 1));
      }
    } catch (e: unknown) {
      setRestoreError(
        e instanceof CoreApiError && e.status === 403
          ? 'دسترسی ندارید.'
          : 'بازیابی با خطا مواجه شد. لطفاً دوباره تلاش کنید.'
      );
    } finally {
      setBusyId(null);
    }
  };

  async function openPreview(item: TrashItem) {
    setPreviewId(item.id);
    setPreview(null);
    setPreviewError(null);
    try {
      const result = await getTrashPreview(item.id);
      // The API unwraps the projection into the response body, so entityType
      // comes from the list row the user clicked rather than the payload.
      setPreview({ ...result, entityType: item.entityType });
    } catch (e: unknown) {
      setPreviewError(
        e instanceof CoreApiError && e.status === 403
          ? 'دسترسی ندارید.'
          : 'مشاهدهٔ این رکورد با خطا مواجه شد.'
      );
    }
  }

  function closePreview() {
    setPreviewId(null);
    setPreview(null);
    setPreviewError(null);
  }

  const sorted = React.useMemo(() => {
    const list = [...items];
    if (sort === 'oldest')
      list.sort((a, b) => new Date(a.deletedAt).getTime() - new Date(b.deletedAt).getTime());
    else if (sort === 'expiring')
      list.sort((a, b) => daysRemaining(a.deletedAt) - daysRemaining(b.deletedAt));
    return list;
  }, [items, sort]);

  if (loading && items.length === 0 && !error) {
    return (
      <section className="card-panel rounded-2xl p-10 text-center" aria-busy="true" role="status">
        <p className="text-sm text-muted-foreground">در حال بار‌گذاری...</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card-panel rounded-2xl p-10 text-center">
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="card-panel flex flex-col gap-4 rounded-2xl p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between">
        <div>
          <nav
            aria-label="مسیر صفحه"
            className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"
          >
            <span>سامانه یکپارچه</span>
            <span aria-hidden="true">/</span>
            <span>ابزارهای عمومی</span>
            <span aria-hidden="true">/</span>
            <span className="font-medium text-primary">سطل زباله</span>
          </nav>
          <div className="flex flex-wrap items-center gap-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
              <Trash2 className="h-5 w-5" aria-hidden="true" />
            </span>
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground">سطل زباله</h1>
            <span className="rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
              {total.toLocaleString('fa-IR')} مورد در سطل زباله
            </span>
          </div>
          <p className="mt-2 max-w-3xl text-xs leading-6 text-muted-foreground sm:text-sm">
            مدیریت و بازیابی موارد حذف‌شده از بخش‌های مختلف سامانه. اقلام پس از{' '}
            {RETENTION_DAYS.toLocaleString('fa-IR')} روز از چرخهٔ نگهداری خارج می‌شوند.
          </p>
        </div>
      </header>

      <section
        aria-label="شاخص‌های سطل زباله"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5"
      >
        <KpiCard
          title="کل اقلام حذف‌شده"
          value={total.toLocaleString('fa-IR')}
          caption={`${RETENTION_DAYS.toLocaleString('fa-IR')} روز تا حذف قطعی`}
          icon={Trash2}
          tone="border-primary/25 bg-primary/10 text-primary"
        />
        <KpiCard
          title="یادآورهای سازمانی"
          value={counts.REMINDER.toLocaleString('fa-IR')}
          caption="بخش وظایف شخصی و گروهی"
          icon={Clock3}
          tone="border-indigo-500/25 bg-indigo-500/10 text-indigo-500 dark:text-indigo-400"
        />
        <KpiCard
          title="مکاتبات و نامه‌های اداری"
          value={counts.CORRESPONDENCE_DRAFT.toLocaleString('fa-IR')}
          caption="پیش‌نویس کارتابل اداری"
          icon={Mail}
          tone="border-emerald-500/25 bg-emerald-500/10 text-emerald-500 dark:text-emerald-400"
        />
        <KpiCard
          title="پیش‌نویس نظرسنجی‌ها"
          value={counts.SURVEY_DRAFT.toLocaleString('fa-IR')}
          caption="فرم‌ها و ارزیابی داخلی"
          icon={ClipboardList}
          tone="border-cyan-500/25 bg-cyan-500/10 text-cyan-500 dark:text-cyan-400"
        />
        <KpiCard
          title="مطالب وبلاگ"
          value={counts.BLOG_POST.toLocaleString('fa-IR')}
          caption="محتوای منتشرشده و پیش‌نویس"
          icon={FileText}
          tone="border-rose-500/25 bg-rose-500/10 text-rose-500 dark:text-rose-400"
        />
      </section>

      <section
        aria-label="فیلترهای سطل زباله"
        className="card-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 shadow-sm"
      >
        <div className="flex min-w-[240px] flex-1 flex-wrap items-center gap-3">
          <label className="relative w-full sm:w-72">
            <span className="sr-only">جستجو در سطل زباله</span>
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(event) => refilter(() => setSearchInput(event.target.value))}
              disabled={busyId !== null}
              placeholder="جستجو در سطل زباله..."
              aria-label="جستجو در سطل زباله"
              className="w-full rounded-xl border border-border bg-muted/40 py-2.5 pe-3 ps-9 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
            />
          </label>
          <select
            aria-label="نوع رکورد"
            value={entityType}
            disabled={busyId !== null}
            onChange={(event) => refilter(() => setEntityType(event.target.value))}
            className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
          >
            <option value="">همهٔ انواع ({total.toLocaleString('fa-IR')} مورد)</option>
            {Object.entries(TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            aria-label="مرتب‌سازی"
            value={sort}
            onChange={(event) => setSort(event.target.value as SortKey)}
            className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            <option value="newest">جدیدترین حذف‌شده‌ها</option>
            <option value="oldest">قدیمی‌ترین‌ها</option>
            <option value="expiring">در آستانهٔ حذف دائمی</option>
          </select>
        </div>
        <p className="text-xs text-muted-foreground">
          نمایش {sorted.length.toLocaleString('fa-IR')} ردیف
        </p>
      </section>

      {restoreError && (
        <p className="text-sm text-destructive" role="alert">
          {restoreError}
        </p>
      )}

      {sorted.length === 0 ? (
        <section className="card-panel rounded-2xl p-10 text-center">
          <Trash2 className="mx-auto h-10 w-10 text-muted-foreground/50" aria-hidden="true" />
          <p className="mt-4 text-sm text-muted-foreground">موردی در سطل زباله وجود ندارد.</p>
        </section>
      ) : (
        <section aria-label="اقلام حذف‌شده" className="space-y-3" aria-busy={loading}>
          {sorted.map((item) => {
            const typeIcon = TYPE_ICONS[item.entityType];
            const badge = TYPE_BADGES[item.entityType];
            const remaining = daysRemaining(item.deletedAt);
            const Icon = typeIcon?.icon ?? Trash2;
            return (
              <article
                key={item.id}
                className="group flex flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-4 shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/30 sm:px-6 sm:py-5 md:flex-row md:items-center"
              >
                <div className="flex min-w-0 items-start gap-4 md:items-center">
                  <span
                    className={cn(
                      'grid h-11 w-11 shrink-0 place-items-center rounded-xl border',
                      typeIcon?.className
                    )}
                  >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-sm font-bold text-foreground transition group-hover:text-primary sm:text-base">
                        {item.title}
                      </h3>
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[11px] font-medium',
                          badge?.className
                        )}
                      >
                        {badge?.label ?? item.entityType}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                        {TYPE_LABELS[item.entityType] ?? item.entityType} · حذف‌شده در{' '}
                        {formatDeletedAt(item.deletedAt)}
                      </span>
                      <span className="hidden text-muted-foreground/50 sm:inline">•</span>
                      <span className="flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        {remaining.toLocaleString('fa-IR')} روز تا حذف دائمی
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2 self-end md:self-center">
                  <button
                    type="button"
                    onClick={() => void openPreview(item)}
                    className="inline-flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-1.5 text-xs font-semibold text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    مشاهده
                  </button>
                  <button
                    type="button"
                    onClick={() => restore(item.id)}
                    disabled={busyId === item.id}
                    className="inline-flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-primary hover:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-95 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    {busyId === item.id ? 'در حال بازیابی...' : 'بازیابی'}
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      <footer className="flex flex-col items-center justify-between gap-3 py-2 text-xs text-muted-foreground sm:flex-row">
        <p>
          نمایش <strong className="text-foreground">{sorted.length.toLocaleString('fa-IR')}</strong>{' '}
          ردیف در صفحه {cursors.length.toLocaleString('fa-IR')}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="صفحه قبل"
            disabled={cursors.length === 1 || loading}
            onClick={() =>
              refilter(() => setCursors((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev)))
            }
            className="grid h-8 w-8 place-items-center rounded-lg border border-border bg-card text-muted-foreground transition hover:text-foreground disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
            {cursors.length.toLocaleString('fa-IR')}
          </span>
          <button
            type="button"
            aria-label="صفحه بعد"
            disabled={!nextCursor || loading}
            onClick={() => {
              if (!nextCursor) return;
              setCursors((prev) => [...prev, nextCursor]);
              setLoading(true);
              setError(null);
            }}
            className="grid h-8 w-8 place-items-center rounded-lg border border-border bg-card text-muted-foreground transition hover:text-foreground disabled:opacity-40"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </footer>

      {previewId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="trash-preview-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md sm:p-6"
          onClick={closePreview}
        >
          <article
            className="card-panel flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-3 border-b border-border bg-muted/40 px-6 py-5">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2.5">
                  <span className="grid place-items-center rounded-lg border border-primary/25 bg-primary/10 p-1.5 text-primary">
                    <Eye className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <h2
                    id="trash-preview-title"
                    className="text-lg font-bold tracking-normal text-foreground md:text-xl"
                  >
                    مشاهدهٔ رکورد حذف‌شده
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {preview && (
                    <span className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {preview.title}
                    </span>
                  )}
                  {preview && (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium',
                        TYPE_BADGES[preview.entityType]?.className
                      )}
                    >
                      <span
                        className="h-1.5 w-1.5 animate-pulse rounded-full bg-current"
                        aria-hidden="true"
                      />
                      {TYPE_BADGES[preview.entityType]?.label ?? preview.entityType}
                    </span>
                  )}
                  {typeof preview?.deletedAt === 'string' && preview.deletedAt && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/25 bg-amber-500/10 px-2.5 py-0.5 text-amber-600 dark:text-amber-300">
                      <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
                      {daysRemaining(String(preview.deletedAt)).toLocaleString('fa-IR')} روز تا حذف
                      قطعی
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={closePreview}
                aria-label="بستن"
                className="rounded-xl border border-transparent p-2 text-muted-foreground transition hover:border-border hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </header>

            <section className="max-h-[calc(85vh-160px)] space-y-5 overflow-y-auto p-6">
              {!preview && !previewError && (
                <p className="text-sm text-muted-foreground" role="status">
                  در حال بار‌گذاری...
                </p>
              )}
              {previewError && (
                <p className="text-sm text-destructive" role="alert">
                  {previewError}
                </p>
              )}
              {preview && <TrashPreviewBody preview={preview} />}
            </section>

            {preview && (
              <footer className="flex flex-wrap items-center justify-end gap-2.5 border-t border-border bg-muted/40 px-6 py-4">
                <button
                  type="button"
                  onClick={closePreview}
                  className="rounded-xl border border-border bg-card/80 px-4 py-2 text-xs font-semibold text-foreground transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  بستن پنجره
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await restore(previewId);
                    closePreview();
                  }}
                  disabled={busyId === previewId}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-xs font-bold text-primary-foreground shadow-lg shadow-primary/30 transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-95 disabled:opacity-50"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  {busyId === previewId ? 'در حال بازیابی...' : 'بازیابی این رکورد'}
                </button>
              </footer>
            )}
          </article>
        </div>
      )}
    </div>
  );
}

function PreviewFieldCard({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-4 transition-colors hover:border-muted-foreground/25">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

function StatusChip({ active }: { active: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-semibold',
        active
          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
          : 'border-slate-500/30 bg-slate-500/10 text-muted-foreground'
      )}
    >
      <span
        className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-emerald-500' : 'bg-slate-400')}
        aria-hidden="true"
      />
      {active ? 'فعال' : 'غیرفعال'}
    </span>
  );
}

function TrashPreviewBody({ preview }: { preview: TrashPreview }) {
  const data = preview;
  const fmtInstant = (value: unknown) =>
    value
      ? new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(
          new Date(String(value))
        )
      : '—';
  const questions = Array.isArray(data.questions)
    ? (data.questions as Array<{
        text?: string;
        type?: string;
        isRequired?: boolean;
        options?: string[];
      }>)
    : [];

  return (
    <div className="space-y-4">
      <PreviewFieldCard label="عنوان رکورد">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-base font-semibold text-foreground">
            {String(data.title ?? '')}
          </span>
          {Boolean(data.entityId) && (
            <span className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">
              REC-{String(data.entityId).slice(0, 8).toUpperCase()}
            </span>
          )}
        </div>
      </PreviewFieldCard>

      <PreviewFieldCard label="یادداشت و جزئیات محتوا">
        {preview.entityType === 'BLOG_POST' ? (
          <div className="space-y-2">
            {Boolean(data.excerpt) ? (
              <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
                {String(data.excerpt)}
              </p>
            ) : (
              <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
                —
              </p>
            )}
            {Boolean(data.slug) && (
              <p className="px-1 font-mono text-xs text-muted-foreground" dir="ltr">
                {String(data.slug)}
              </p>
            )}
          </div>
        ) : preview.entityType === 'CORRESPONDENCE_DRAFT' ? (
          <div
            className="max-h-64 overflow-y-auto rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground [&_p]:m-0"
            dangerouslySetInnerHTML={{ __html: String(data.bodyHtml ?? '') }}
          />
        ) : preview.entityType === 'SURVEY_DRAFT' ? (
          <div className="space-y-3">
            {Boolean(data.description) && (
              <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
                {String(data.description)}
              </p>
            )}
            <ol className="space-y-2">
              {questions.map((q, index) => (
                <li
                  key={index}
                  className="rounded-lg border border-border/60 bg-background/60 p-3 text-xs leading-6"
                >
                  <p className="font-medium text-foreground">
                    {(index + 1).toLocaleString('fa-IR')}. {q.text}
                    {q.isRequired ? ' *' : ''}
                  </p>
                  {Array.isArray(q.options) && q.options.length > 0 && (
                    <p className="mt-1 text-muted-foreground">گزینه‌ها: {q.options.join('، ')}</p>
                  )}
                </li>
              ))}
            </ol>
          </div>
        ) : preview.entityType === 'CHECK_REQUEST_DRAFT' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              {String(data.title ?? 'درخواست چک')}
            </p>
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-xs leading-6 text-muted-foreground">
              نوع صدور: {String(data.checkIssueType ?? '—')} — پیوست‌ها:{' '}
              {String(data.attachmentCount ?? '۰')}
            </p>
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              {data.checkAmount
                ? `مبلغ: ${String(data.checkAmount)} ریال${data.payableTo ? ` — در وجه ${String(data.payableTo)}` : ''}`
                : 'مبلغ ثبت نشده است.'}
            </p>
          </div>
        ) : preview.entityType === 'PURCHASE_DRAFT' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              سند {String(data.documentNumber ?? '—')} — {String(data.lineCount ?? '۰')} قلم
              {data.totalAmount
                ? ` — مبلغ ${String(data.totalAmount)} ${String(data.currency ?? '')}`
                : ''}
            </p>
          </div>
        ) : preview.entityType === 'STOCK_COUNT_OPEN' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              شمارش انبار {String(data.warehouse ?? '—')} — {String(data.lineCount ?? '۰')} قلم
            </p>
            {Boolean(data.note) && (
              <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm text-muted-foreground">
                {String(data.note)}
              </p>
            )}
          </div>
        ) : preview.entityType === 'BOM_DRAFT' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              {String(data.title ?? '—')}
            </p>
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-xs leading-6 text-muted-foreground">
              پروژه: {String(data.projectRef ?? '—')} — درخت محصول:{' '}
              {String(data.productTreeRef ?? '—')}
            </p>
          </div>
        ) : preview.entityType === 'STOCK_TRANSFER_DRAFT' ? (
          <div className="space-y-2">
            <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
              <span className="font-semibold text-foreground">
                {String(data.quantity ?? '—')} {String(data.unit ?? '')}
              </span>{' '}
              {String(data.itemName ?? '')} — از {String(data.fromWarehouse ?? '—')} به{' '}
              {String(data.toWarehouse ?? '—')}
            </p>
            {Boolean(data.note) && (
              <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-muted-foreground">
                {String(data.note)}
              </p>
            )}
          </div>
        ) : (
          <p className="rounded-lg border border-border/60 bg-background/60 p-3 text-sm leading-7 text-foreground">
            {data.note ? String(data.note) : '—'}
          </p>
        )}
      </PreviewFieldCard>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        {preview.entityType === 'REMINDER' && (
          <>
            <PreviewFieldCard label="زمان‌بندی">
              <div className="flex items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
                  <Clock3 className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="text-sm font-semibold text-foreground">
                  {data.allDay ? 'تمام روز' : fmtInstant(data.dueAt)}
                </span>
              </div>
            </PreviewFieldCard>
            <PreviewFieldCard label="وضعیت پیش از حذف">
              <div className="flex items-center gap-3">
                <StatusChip active={Boolean(data.enabled)} />
              </div>
            </PreviewFieldCard>
          </>
        )}
        {preview.entityType === 'CORRESPONDENCE_DRAFT' && (
          <>
            <PreviewFieldCard label="دسته">
              <span className="text-sm font-semibold text-foreground">
                {data.category ? String(data.category) : '—'}
              </span>
            </PreviewFieldCard>
            <PreviewFieldCard label="فوریت">
              <span className="text-sm font-semibold text-foreground">
                {data.urgency ? String(data.urgency) : '—'}
              </span>
            </PreviewFieldCard>
          </>
        )}
        {preview.entityType === 'SURVEY_DRAFT' && (
          <>
            <PreviewFieldCard label="تعداد سؤال‌ها">
              <span className="text-sm font-semibold text-foreground">
                {questions.length.toLocaleString('fa-IR')} سؤال
              </span>
            </PreviewFieldCard>
            <PreviewFieldCard label="ناشناس بودن پاسخ‌ها">
              <StatusChip active={Boolean(data.isAnonymous)} />
            </PreviewFieldCard>
          </>
        )}
        {preview.entityType === 'BLOG_POST' && (
          <>
            <PreviewFieldCard label="وضعیت پیش از حذف">
              <span className="text-sm font-semibold text-foreground">
                {data.status ? String(data.status) : '—'}
              </span>
            </PreviewFieldCard>
            <PreviewFieldCard label="بازدید">
              <span className="text-sm font-semibold text-foreground">
                {typeof data.viewCount === 'number' ? data.viewCount.toLocaleString('fa-IR') : '۰'}
              </span>
            </PreviewFieldCard>
          </>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-muted/20 p-3.5 text-xs text-muted-foreground sm:grid-cols-3">
        <div>
          <span className="block text-muted-foreground/70">ثبت‌کننده:</span>
          <span className="font-medium text-foreground">
            {data.deletedByName ? String(data.deletedByName) : '—'}
          </span>
        </div>
        <div>
          <span className="block text-muted-foreground/70">تاریخ ایجاد:</span>
          <span className="font-medium text-foreground">{fmtInstant(data.createdAt)}</span>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <span className="block text-muted-foreground/70">تاریخ انتقال به سطل:</span>
          <span className="font-medium text-foreground">{fmtInstant(data.deletedAt)}</span>
        </div>
      </div>

      <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs leading-5 text-amber-700 dark:text-amber-200/90">
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-amber-500 dark:text-amber-400"
          aria-hidden="true"
        />
        <div>
          <span className="mb-0.5 block font-bold text-amber-700 dark:text-amber-300">
            هشدار نگهداری موقت:
          </span>
          این داده‌ها به مدت {RETENTION_DAYS.toLocaleString('fa-IR')} روز در سطل زباله بایگانی
          می‌شوند. پس از پایان این موعد، رکورد بدون امکان بازیابی از چرخهٔ نگهداری خارج خواهد شد.
        </div>
      </div>
    </div>
  );
}
