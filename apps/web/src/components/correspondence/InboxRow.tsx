'use client';

import {
  Archive,
  ArrowLeft,
  FileEdit,
  FilePlus,
  FileText,
  Inbox as InboxIcon,
  RefreshCw,
  Search,
  Send,
  Share2,
} from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import {
  CLASSIFICATION_LABELS,
  URGENCY_LABELS,
  type CartableQuery,
  type CartableSummary,
  type InboxItem,
} from '@/lib/correspondence-api';

import { InboxStamp } from './InboxStamp';

const WORKSPACE_SHORTCUTS = [
  {
    href: '/admin/correspondence/drafts',
    icon: FileEdit,
    label: 'پیش‌نویس‌ها',
    hint: 'ادامه و ارسال نامه‌های ناتمام',
    cta: 'ورود به کارتابل پیش‌نویس',
  },
  {
    href: '/admin/correspondence/sent',
    icon: Send,
    label: 'نامه‌های ارسالی',
    hint: 'پیگیری نامه‌های صادرشده',
    cta: 'مشاهدهٔ تاریخچهٔ صادره',
  },
  {
    href: '/admin/correspondence/search',
    icon: Search,
    label: 'جستجو و رهگیری',
    hint: 'یافتن نامه با موضوع یا شماره',
    cta: 'رهگیری با شمارهٔ اندیکاتور',
  },
  {
    href: '/admin/correspondence/archive',
    icon: Archive,
    label: 'بایگانی اسناد',
    hint: 'پوشه‌ها و نامه‌های بایگانی‌شده',
    cta: 'ورود به مخزن اسناد',
  },
] as const;

const INPUT_CLS =
  'h-9 rounded-lg border border-border bg-secondary/40 px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const SELECT_CLS =
  'h-9 appearance-none rounded-lg border border-border bg-secondary/40 px-3 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Letter lifecycle steps — static informational panel using the real vocabulary. */
const LETTER_FLOW = ['تنظیم پیش‌نویس', 'آمادهٔ ارسال', 'ابلاغ به گیرندگان', 'ارجاع و اقدام', 'بایگانی'] as const;

export function InboxSurface({
  tab,
  setTab,
  items,
  isLoading,
  error,
  actionError,
  summary,
  summaryError,
  filters,
  onFiltersChange,
  onViewed,
  onActed,
  onRemove,
  onRetry,
}: {
  tab: 'letters' | 'referrals';
  setTab: (value: 'letters' | 'referrals') => void;
  items: InboxItem[];
  isLoading: boolean;
  error: string | null;
  actionError: string | null;
  /** null = loading or unavailable (see summaryError). */
  summary: CartableSummary | null;
  summaryError: string | null;
  filters: CartableQuery;
  onFiltersChange: (next: CartableQuery) => void;
  onViewed: (item: InboxItem) => void;
  onActed: (item: InboxItem) => void;
  onRemove: (item: InboxItem) => void;
  onRetry: () => void;
}) {
  const kpis = [
    {
      icon: InboxIcon,
      label: 'نامه‌های دریافتی',
      value: summary?.inboxTotal ?? null,
      sub:
        summary && summary.unread > 0
          ? `${summary.unread.toLocaleString('fa-IR')} نامهٔ خوانده‌نشده`
          : 'کارتابل ورودی شما',
      tone: 'text-primary',
    },
    {
      icon: Share2,
      label: 'ارجاع‌های دریافتی',
      value: summary?.referralsTotal ?? null,
      sub: 'در انتظار یا مشاهده‌شده',
      tone: 'text-sky-500',
    },
    {
      icon: Send,
      label: 'نامه‌های ارسالی',
      value: summary?.sentTotal ?? null,
      sub: 'صادرشده از طرف شما',
      tone: 'text-emerald-500',
    },
    {
      icon: FileEdit,
      label: 'پیش‌نویس‌ها',
      value: summary?.draftsTotal ?? null,
      sub: 'در دست بررسی و تکمیل',
      tone: 'text-amber-500',
    },
  ];

  const stateOptions =
    tab === 'letters'
      ? ([
          { value: '', label: 'وضعیت: همهٔ آیتم‌ها' },
          { value: 'UNREAD', label: 'خوانده‌نشده' },
          { value: 'READ', label: 'خوانده‌شده' },
        ] as const)
      : ([
          { value: '', label: 'وضعیت: همهٔ ارجاع‌ها' },
          { value: 'PENDING', label: 'در انتظار اقدام' },
          { value: 'VIEWED', label: 'مشاهده‌شده' },
        ] as const);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6" dir="rtl">
      {/* ── Header band ─────────────────────────────────────────────── */}
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-foreground lg:text-2xl">
            پیشخوان مکاتبات
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            سامانهٔ گردش مکاتبات و کارتابل — نقطهٔ شروع کار روزانهٔ شما: تنظیم، دریافت، ارجاع و
            پیگیری نامه‌ها
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-3.5 text-xs font-medium text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            تازه‌سازی
          </button>
          <Link
            href="/admin/correspondence/new"
            className="inline-flex h-9 items-center gap-1.5 rounded-lg gradient-primary px-4 text-xs font-semibold text-primary-foreground shadow-glow transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FilePlus className="size-4" aria-hidden="true" />
            ایجاد نامه جدید
          </Link>
        </div>
      </header>

      {/* ── KPI cards — every number is a personal cartable count ────── */}
      <section aria-label="شاخص‌های کارتابل" className="mb-6">
        {summaryError && (
          <div
            role="alert"
            className="mb-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
          >
            {summaryError}
            <button type="button" className="mr-2 underline" onClick={onRetry}>
              تلاش دوباره
            </button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {kpis.map((kpi) => {
            const Icon = kpi.icon;
            return (
              <div
                key={kpi.label}
                className="rounded-xl border border-border bg-card p-4 shadow-card"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted-foreground">{kpi.label}</span>
                  <Icon className={cn('size-4', kpi.tone)} aria-hidden="true" />
                </div>
                <p className="mt-2 text-2xl font-extrabold tabular-nums text-foreground">
                  {kpi.value === null ? '—' : kpi.value.toLocaleString('fa-IR')}
                </p>
                <p className="mt-1 truncate text-[10.5px] text-muted-foreground">{kpi.sub}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Operational shortcuts ───────────────────────────────────── */}
      <nav
        aria-label="میان‌برهای مکاتبات"
        className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4"
      >
        {WORKSPACE_SHORTCUTS.map((shortcut) => {
          const Icon = shortcut.icon;
          return (
            <Link
              key={shortcut.href}
              href={shortcut.href}
              className="group flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4 transition hover:border-primary/40 hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="grid size-9 place-items-center rounded-lg border border-border bg-secondary/60 transition group-hover:border-primary/40">
                <Icon
                  className="size-4 text-muted-foreground transition group-hover:text-primary"
                  aria-hidden="true"
                />
              </span>
              <span className="text-sm font-semibold text-foreground">{shortcut.label}</span>
              <span className="text-[11px] leading-4 text-muted-foreground">{shortcut.hint}</span>
              <span className="mt-auto inline-flex items-center gap-1 text-[10.5px] text-muted-foreground transition group-hover:text-primary">
                {shortcut.cta}
                <ArrowLeft className="size-3" aria-hidden="true" />
              </span>
            </Link>
          );
        })}
      </nav>

      {/* ── Unified cartable ────────────────────────────────────────── */}
      <section
        aria-label="کارتابل"
        className="overflow-hidden rounded-xl border border-border bg-card shadow-card"
      >
        <div className="border-b border-border px-4 pb-0 pt-4 sm:px-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-bold text-foreground">
              کارتابل نامه‌های ورودی و در دست اقدام
            </h2>
            <p className="text-[10.5px] text-muted-foreground">
              مدیریت چرخهٔ ابلاغ، ارجاع سازمانی و ثبت وضعیت‌ها و پیوست‌ها
            </p>
          </div>

          <div role="tablist" aria-label="نوع صندوق" className="mt-3 flex gap-1">
            {(
              [
                { key: 'letters', label: 'نامه‌های دریافتی' },
                { key: 'referrals', label: 'ارجاع‌های دریافتی' },
              ] as const
            ).map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={tab === entry.key}
                className={cn(
                  'inline-flex h-9 items-center rounded-t-lg border-b-2 px-4 text-xs font-medium transition',
                  tab === entry.key
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
                onClick={() => setTab(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>

        {/* Filter bar — every control is a real server-side filter. */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-secondary/20 px-4 py-3 sm:px-5">
          <div className="relative min-w-48 flex-1">
            <Search
              className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={filters.q ?? ''}
              onChange={(event) => onFiltersChange({ ...filters, q: event.target.value })}
              placeholder="جستجو در موضوع یا شمارهٔ نامه…"
              aria-label="جستجوی کارتابل"
              className={cn(INPUT_CLS, 'w-full pr-8')}
            />
          </div>
          <select
            value={filters.urgency ?? ''}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                urgency: (event.target.value || undefined) as CartableQuery['urgency'],
              })
            }
            aria-label="فیلتر فوریت"
            className={SELECT_CLS}
          >
            <option value="">فوریت: همهٔ موارد</option>
            {Object.entries(URGENCY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={filters.classification ?? ''}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                classification: (event.target.value ||
                  undefined) as CartableQuery['classification'],
              })
            }
            aria-label="فیلتر طبقه‌بندی"
            className={SELECT_CLS}
          >
            <option value="">طبقه‌بندی: همه</option>
            {Object.entries(CLASSIFICATION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={filters.state ?? ''}
            onChange={(event) =>
              onFiltersChange({
                ...filters,
                state: (event.target.value || undefined) as CartableQuery['state'],
              })
            }
            aria-label="فیلتر وضعیت"
            className={SELECT_CLS}
          >
            {stateOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {actionError && (
          <div
            role="alert"
            className="border-b border-border bg-destructive/5 p-3 text-xs text-destructive"
          >
            {actionError}
          </div>
        )}

        {isLoading && (
          <div
            role="status"
            aria-live="polite"
            className="py-10 text-center text-xs text-muted-foreground"
          >
            در حال بارگذاری…
          </div>
        )}

        {!isLoading && error && (
          <div role="alert" className="m-4 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive">
            {error}
            <button type="button" className="mr-2 underline" onClick={onRetry}>
              تلاش دوباره
            </button>
          </div>
        )}

        {!isLoading && !error && items.length === 0 && (
          <div className="px-4 py-16 text-center">
            <div className="flex flex-col items-center gap-3 text-muted-foreground">
              <span className="grid size-14 place-items-center rounded-2xl bg-secondary/60">
                <InboxIcon className="size-6" aria-hidden="true" />
              </span>
              <p className="text-sm">
                {tab === 'letters' ? 'نامه دریافتی یافت نشد' : 'ارجاع دریافتی یافت نشد'}
              </p>
            </div>
          </div>
        )}

        {!isLoading && !error && items.length > 0 && (
          <ul className="divide-y divide-border">
            {items.map((item) => (
              <InboxRow
                key={`${item.source}-${item.itemId}`}
                item={item}
                onViewed={() => onViewed(item)}
                onActed={() => onActed(item)}
                onRemove={() => onRemove(item)}
              />
            ))}
          </ul>
        )}
      </section>

      {/* ── Static lifecycle note (informational, real vocabulary) ──── */}
      <section
        aria-label="گردش کار نامه"
        className="mt-6 rounded-xl border border-border bg-card p-4 shadow-card"
      >
        <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <FileText className="size-4 text-muted-foreground" aria-hidden="true" />
          چرخهٔ نامه در سامانه
        </h3>
        <ol className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[11px] text-muted-foreground">
          {LETTER_FLOW.map((step, index) => (
            <li key={step} className="flex items-center gap-2">
              {index > 0 && <ArrowLeft className="size-3 text-border" aria-hidden="true" />}
              <span className="rounded-full border border-border bg-secondary/50 px-2.5 py-1">
                {step}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

export function InboxRow({
  item,
  onViewed,
  onActed,
  onRemove,
}: {
  item: InboxItem;
  onViewed: () => void;
  onActed: () => void;
  onRemove: () => void;
}) {
  return <InboxStamp item={item} onViewed={onViewed} onActed={onActed} onRemove={onRemove} />;
}
