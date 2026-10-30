'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Flame,
  Loader2,
  PenLine,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import { CoreJalaliDatePicker } from '@/components/core/CoreJalaliDatePicker';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import { isoFromJalali } from '@/lib/jalali';
import {
  getCalendarToday,
  parseDateKey,
  toPersianDigits,
  type CalendarDay,
} from '@/lib/calendar-api';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  corrUserName,
  deleteDraft,
  fetchDraftsSummary,
  formatCorrDate,
  listDrafts,
  newCorrKey,
  sendLetter,
  type CorrDraftsSummary,
  type CorrLetter,
} from '@/lib/correspondence-api';
import { ClassificationBadge, UrgencyBadge } from './CorrBadges';

const KIND_LABELS: Record<string, string> = {
  TO: 'اصلی',
  CC: 'رونوشت',
  BCC: 'محرمانه',
};

type DraftQuery = Parameters<typeof listDrafts>[0];

type ChipKey = 'all' | 'confidential' | 'attachment' | 'recent';

const CHIPS: { key: ChipKey; label: string }[] = [
  { key: 'all', label: 'همهٔ موارد' },
  { key: 'confidential', label: 'فقط محرمانه' },
  { key: 'attachment', label: 'دارای پیوست' },
  { key: 'recent', label: 'ویرایش‌های اخیر' },
];

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const diffMin = Math.max(0, Math.floor((Date.now() - then) / 60_000));
  if (diffMin < 1) return 'همین حالا';
  if (diffMin < 60) return `${toPersianDigits(diffMin)} دقیقه پیش`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${toPersianDigits(diffH)} ساعت پیش`;
  return formatCorrDate(iso);
}

/**
 * «پیش‌نویس‌ها» — Stitch corporate redesign. Every number/filter is
 * server-backed: KPIs come from `GET /drafts/summary` (sender-scoped counts),
 * search/date/quick chips map to real `listDrafts` query params — nothing is
 * filtered in the browser. Actions stay real: open/edit/delete (own drafts
 * only, enforced server-side) and the idempotent send endpoint.
 */
export function CorrDraftsView() {
  const router = useRouter();
  const [items, setItems] = React.useState<CorrLetter[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [summary, setSummary] = React.useState<CorrDraftsSummary | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  // -- Filters (all become real query params) --------------------------------
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  // The pickers hold Jalali keys (`YYYY/MM/DD`, Latin digits); the API query
  // carries the Gregorian `YYYY-MM-DD` equivalent derived below.
  const [fromKey, setFromKey] = React.useState<string | null>(null);
  const [toKey, setToKey] = React.useState<string | null>(null);
  const [openPicker, setOpenPicker] = React.useState<'from' | 'to' | null>(null);
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const [todayError, setTodayError] = React.useState<string | null>(null);
  const [chip, setChip] = React.useState<ChipKey>('all');
  const [order, setOrder] = React.useState<'updatedAt_desc' | 'createdAt_desc'>('updatedAt_desc');
  const [pageSize, setPageSize] = React.useState(10);
  // Cursor stack for «قبلی» navigation — each entry is the cursor that page
  // was fetched with; page 0 has no cursor.
  const [cursorStack, setCursorStack] = React.useState<(string | undefined)[]>([undefined]);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const handle = window.setTimeout(() => setDebouncedSearch(search.trim()), 400);
    return () => window.clearTimeout(handle);
  }, [search]);

  React.useEffect(() => {
    let active = true;
    getCalendarToday()
      .then((day) => {
        if (active) setToday(day);
      })
      .catch(() => {
        if (active) setTodayError('تقویم در دسترس نیست');
      });
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (!openPicker) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('[data-corr-date-picker]')) setOpenPicker(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [openPicker]);

  useDismissableOverlay({ open: openPicker !== null, onDismiss: () => setOpenPicker(null) });

  const from = React.useMemo(() => {
    const parsed = fromKey ? parseDateKey(fromKey) : null;
    return parsed ? isoFromJalali(parsed.jy, parsed.jm, parsed.jd) : null;
  }, [fromKey]);
  const to = React.useMemo(() => {
    const parsed = toKey ? parseDateKey(toKey) : null;
    return parsed ? isoFromJalali(parsed.jy, parsed.jm, parsed.jd) : null;
  }, [toKey]);

  const query = React.useMemo<DraftQuery>(() => {
    const q: DraftQuery = { limit: pageSize, order };
    if (debouncedSearch) q.q = debouncedSearch;
    if (from) q.from = from;
    if (to) q.to = to;
    if (chip === 'confidential') q.classification = 'CONFIDENTIAL';
    if (chip === 'attachment') q.hasAttachment = true;
    if (chip === 'recent') q.recent = true;
    const cursor = cursorStack[cursorStack.length - 1];
    if (cursor) q.cursor = cursor;
    return q;
  }, [debouncedSearch, from, to, chip, order, pageSize, cursorStack]);

  React.useEffect(() => {
    let active = true;
    listDrafts(query)
      .then((result) => {
        if (!active) return;
        setItems(result.items);
        setHasMore(result.hasMore);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'دریافت پیش‌نویس‌ها ناموفق بود.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [query, reloadToken]);

  React.useEffect(() => {
    let active = true;
    fetchDraftsSummary()
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch(() => {
        /* KPI failure must not take the list down. */
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  const resetPage = () => setCursorStack([undefined]);

  const pickerInitialMonth = React.useCallback(
    (value: string | null) => {
      const parsed = value ? parseDateKey(value) : null;
      if (parsed) return { jy: parsed.jy, jm: parsed.jm };
      if (today) return { jy: today.jy, jm: today.jm };
      return { jy: 1405, jm: 1 };
    },
    [today],
  );

  const renderDateFilter = (label: string, which: 'from' | 'to') => {
    const value = which === 'from' ? fromKey : toKey;
    const setValue = which === 'from' ? setFromKey : setToKey;
    const open = openPicker === which;
    return (
      <div className="relative" data-corr-date-picker>
        <div className="mb-1.5 text-[11px] text-muted-foreground">{label}</div>
        <button
          type="button"
          onClick={() => setOpenPicker(open ? null : which)}
          aria-expanded={open}
          aria-label={label}
          className={cn(
            'inline-flex h-9 w-40 items-center gap-2 rounded-lg border bg-background px-3 text-xs outline-none transition',
            open ? 'border-primary ring-2 ring-primary/20' : 'border-border hover:border-primary/40',
          )}
        >
          <Calendar className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span
            className={cn(
              'flex-1 truncate text-right tabular-nums',
              value ? 'text-foreground' : 'text-muted-foreground/70',
            )}
          >
            {value ? toPersianDigits(value) : 'انتخاب تاریخ'}
          </span>
          {value && (
            <X
              className="size-3.5 shrink-0 text-muted-foreground hover:text-foreground"
              aria-label={`پاک کردن ${label}`}
              onClick={(event) => {
                event.stopPropagation();
                setValue(null);
                setOpenPicker(null);
                resetPage();
              }}
            />
          )}
        </button>
        <DropdownPanel
          open={open}
          className={cn(
            'absolute z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-border bg-popover p-3 shadow-elevated',
            // «از تاریخ» sits near the page's right edge → open leftward;
            // «تا تاریخ» sits further left → open rightward so the panel
            // always grows INTO the page, never off-screen.
            which === 'from' ? 'right-0' : 'left-0',
          )}
        >
          {today ? (
            <CoreJalaliDatePicker
              value={value}
              onSelect={(date) => {
                setValue(date);
                setOpenPicker(null);
                resetPage();
              }}
              initialMonth={pickerInitialMonth(value)}
              todayKey={today.date}
              className="w-full"
            />
          ) : (
            <div className="py-6 text-center text-xs text-muted-foreground">
              {todayError || 'در حال بارگذاری تقویم…'}
            </div>
          )}
        </DropdownPanel>
      </div>
    );
  };

  const applyChip = (key: ChipKey) => {
    setChip(key);
    resetPage();
  };

  const handleDelete = async (letter: CorrLetter) => {
    setActionError(null);
    try {
      await deleteDraft(letter.id);
      setConfirmDeleteId(null);
      setItems((prev) => prev.filter((item) => item.id !== letter.id));
      setSummary((prev) => (prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev));
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'حذف پیش‌نویس ناموفق بود.');
    }
  };

  const handleSend = async (letter: CorrLetter) => {
    setActionError(null);
    try {
      await sendLetter(letter.id, newCorrKey());
      setItems((prev) => prev.filter((item) => item.id !== letter.id));
      router.push('/admin/correspondence/sent');
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'ارسال نامه ناموفق بود.');
    }
  };

  const goNext = () => {
    const last = items[items.length - 1];
    if (last) setCursorStack((prev) => [...prev, last.id]);
  };
  const goPrev = () => {
    if (cursorStack.length > 1) setCursorStack((prev) => prev.slice(0, -1));
  };

  const page = cursorStack.length;

  return (
    <div dir="rtl" className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8 font-sans">
      {/* ---------- Header ---------- */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
            <FileText className="size-5" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-foreground">پیش‌نویس‌ها</h1>
              {summary && (
                <span className="inline-flex items-center rounded-full border border-indigo-400/25 bg-indigo-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 tabular-nums">
                  {toPersianDigits(summary.total)} پیش‌نویس فعال
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              نامه‌های در حال تهیه — هر پیش‌نویس فقط برای خودتان نمایان است
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => router.push('/admin/correspondence/new')}
          className="gradient-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-90"
        >
          <PenLine className="size-4" aria-hidden="true" />
          ایجاد پیش‌نویس جدید
        </button>
      </header>

      {/* ---------- KPI strip ---------- */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard icon={FileText} tone="indigo" label="کل پیش‌نویس‌ها" value={summary?.total} />
        <KpiCard icon={Flame} tone="rose" label="فوری و آنی" value={summary?.urgent} />
        <KpiCard icon={Send} tone="emerald" label="آماده ارسال" value={summary?.readyToSend} />
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Clock className="size-4" aria-hidden="true" />
            <span className="text-[11px] font-medium">آخرین ذخیره</span>
          </div>
          <div className="mt-2 text-sm font-bold text-foreground">
            {summary ? relativeTime(summary.lastEditedAt) : '—'}
          </div>
        </div>
      </div>

      {/* ---------- Filters ---------- */}
      <section className="rounded-2xl border border-border bg-card p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                resetPage();
              }}
              placeholder="جستجو در موضوع یا شناسه نامه…"
              aria-label="جستجو در پیش‌نویس‌ها"
              className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-xs text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary/50"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {renderDateFilter('از تاریخ', 'from')}
            {renderDateFilter('تا تاریخ', 'to')}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <SlidersHorizontal className="size-3.5 text-muted-foreground" aria-hidden="true" />
          {CHIPS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => applyChip(item.key)}
              aria-pressed={chip === item.key}
              className={cn(
                'rounded-full border px-3 py-1.5 text-[11px] font-medium transition',
                chip === item.key
                  ? 'border-indigo-400/40 bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                  : 'border-border bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground',
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
        >
          {actionError}
        </div>
      )}

      {/* ---------- Table ---------- */}
      <section className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="flex flex-col gap-3 border-b border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-bold text-foreground">لیست پیش‌نویس‌ها</h2>
            {!isLoading && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {toPersianDigits(items.length)} مورد یافت شد
              </span>
            )}
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            مرتب‌سازی:
            <select
              value={order}
              onChange={(event) => {
                setOrder(event.target.value as typeof order);
                resetPage();
              }}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary/50"
              aria-label="مرتب‌سازی پیش‌نویس‌ها"
            >
              <option value="updatedAt_desc">آخرین ویرایش</option>
              <option value="createdAt_desc">تاریخ ایجاد</option>
            </select>
          </label>
        </div>

        {error ? (
          <div className="p-10 text-center">
            <p className="text-xs text-destructive">{error}</p>
            <button
              type="button"
              onClick={reload}
              className="mt-3 rounded-lg border border-border px-4 py-2 text-xs text-foreground transition hover:bg-secondary"
            >
              تلاش مجدد
            </button>
          </div>
        ) : isLoading ? (
          <div className="grid place-items-center p-14">
            <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="در حال بارگذاری" />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-14 text-center">
            <span className="grid size-12 place-items-center rounded-2xl bg-secondary/60 text-muted-foreground">
              <FileText className="size-6" aria-hidden="true" />
            </span>
            <p className="text-sm font-semibold text-foreground">پیش‌نویسی یافت نشد</p>
            <p className="text-xs text-muted-foreground">
              با تغییر فیلترها دوباره جستجو کنید یا پیش‌نویس تازه‌ای بسازید.
            </p>
            <button
              type="button"
              onClick={() => router.push('/admin/correspondence/new')}
              className="gradient-primary mt-1 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-white"
            >
              <PenLine className="size-4" aria-hidden="true" />
              ایجاد نامه جدید
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-right text-xs">
              <thead>
                <tr className="border-b border-border/60 text-[10.5px] text-muted-foreground">
                  <th className="px-4 py-3 font-medium">شناسه پیش‌نویس</th>
                  <th className="px-4 py-3 font-medium">موضوع</th>
                  <th className="px-4 py-3 font-medium">گیرنده/رونوشت</th>
                  <th className="px-4 py-3 font-medium">دسته‌بندی</th>
                  <th className="px-4 py-3 font-medium">فوریت و طبقه</th>
                  <th className="px-4 py-3 font-medium">آخرین ویرایش</th>
                  <th className="px-4 py-3 text-center font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {items.map((letter) => (
                  <tr key={letter.id} className="transition hover:bg-secondary/30">
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center rounded-md border border-indigo-400/25 bg-indigo-500/10 px-2 py-1 font-sans text-[11px] font-semibold text-indigo-600 dark:text-indigo-300">
                        {letter.letterNumber ?? '—'}
                      </span>
                    </td>
                    <td className="max-w-[240px] px-4 py-3">
                      <div className="truncate font-semibold text-[13px] text-foreground">
                        {letter.subject}
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                        {corrUserName(letter.sender)}
                      </div>
                    </td>
                    <td className="max-w-[170px] px-4 py-3">
                      {(letter.recipients ?? []).length > 0 ? (
                        <div className="flex flex-col gap-1">
                          {(letter.recipients ?? []).slice(0, 2).map((recipient) => (
                            <span key={recipient.id} className="flex items-center gap-1.5 truncate text-muted-foreground">
                              <span className="truncate text-foreground/90">{corrUserName(recipient.user)}</span>
                              <span className="rounded-full border border-border px-1.5 py-0.5 text-[9px]">
                                {KIND_LABELS[recipient.kind] ?? recipient.kind}
                              </span>
                            </span>
                          ))}
                          {(letter.recipients ?? []).length > 2 && (
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              +{toPersianDigits((letter.recipients ?? []).length - 2)} گیرندهٔ دیگر
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{letter.category ?? '—'}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-col items-start gap-1">
                        <UrgencyBadge urgency={letter.urgency} />
                        {letter.classification !== 'NORMAL' && (
                          <ClassificationBadge classification={letter.classification} />
                        )}
                        {letter.status === 'READY_TO_SEND' && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
                            <CheckCircle2 className="size-3" aria-hidden="true" />
                            آماده ارسال
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-muted-foreground">{relativeTime(letter.updatedAt)}</div>
                      <div className="mt-0.5 text-[10px] text-muted-foreground/70 tabular-nums">
                        {formatCorrDate(letter.updatedAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        <ActionIcon
                          label={`مشاهده ${letter.subject}`}
                          onClick={() => router.push(`/admin/correspondence/${letter.id}`)}
                        >
                          <Eye className="size-4" aria-hidden="true" />
                        </ActionIcon>
                        <ActionIcon
                          label={`ویرایش ${letter.subject}`}
                          onClick={() => router.push(`/admin/correspondence/new/${letter.id}`)}
                        >
                          <PenLine className="size-4" aria-hidden="true" />
                        </ActionIcon>
                        <ActionIcon
                          label={`ارسال ${letter.subject}`}
                          tone="emerald"
                          onClick={() => void handleSend(letter)}
                        >
                          <Send className="size-4" aria-hidden="true" />
                        </ActionIcon>
                        {confirmDeleteId === letter.id ? (
                          <button
                            type="button"
                            onClick={() => void handleDelete(letter)}
                            className="rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10px] font-semibold text-destructive"
                          >
                            تأیید حذف؟
                          </button>
                        ) : (
                          <ActionIcon
                            label={`حذف ${letter.subject}`}
                            tone="rose"
                            onClick={() => setConfirmDeleteId(letter.id)}
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </ActionIcon>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ---------- Pagination ---------- */}
        {!error && !isLoading && items.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              نمایش در هر صفحه:
              <select
                value={pageSize}
                onChange={(event) => {
                  setPageSize(Number(event.target.value));
                  resetPage();
                }}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none"
                aria-label="تعداد در هر صفحه"
              >
                {[10, 25, 50].map((size) => (
                  <option key={size} value={size}>
                    {toPersianDigits(size)}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={goPrev}
                disabled={page <= 1}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-[11px] text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
              >
                <ArrowRight className="size-3.5" aria-hidden="true" />
                قبلی
              </button>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                صفحه {toPersianDigits(page)}
              </span>
              <button
                type="button"
                onClick={goNext}
                disabled={!hasMore}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-[11px] text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
              >
                بعدی
                <ArrowLeft className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function KpiCard({
  icon: Icon,
  tone,
  label,
  value,
}: {
  icon: typeof FileText;
  tone: 'indigo' | 'rose' | 'emerald';
  label: string;
  value: number | undefined;
}) {
  const tones = {
    indigo: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
    rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-300',
    emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
  };
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <span className={cn('grid size-7 place-items-center rounded-lg', tones[tone])}>
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="mt-2 text-xl font-bold tabular-nums text-foreground">
        {value === undefined ? '—' : toPersianDigits(value)}
      </div>
    </div>
  );
}

function ActionIcon({
  label,
  tone,
  onClick,
  children,
}: {
  label: string;
  tone?: 'emerald' | 'rose';
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid size-8 place-items-center rounded-lg border border-border/60 bg-secondary/40 text-muted-foreground transition hover:border-primary/40 hover:text-foreground',
        tone === 'emerald' && 'hover:border-emerald-400/40 hover:text-emerald-500',
        tone === 'rose' && 'hover:border-rose-400/40 hover:text-rose-500',
      )}
    >
      {children}
    </button>
  );
}
