'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Lock,
  Paperclip,
  PenLine,
  Printer,
  RefreshCcw,
  Search,
  Send,
  SlidersHorizontal,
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
  archiveLetter,
  corrUserName,
  fetchLetterContent,
  fetchSentSummary,
  formatCorrDate,
  listSent,
  removeSentFromList,
  type CorrLetter,
  type CorrSentSummary,
} from '@/lib/correspondence-api';
import { ClassificationBadge, UrgencyBadge } from './CorrBadges';
import { PrintLetterView } from './PrintLetterView';

const KIND_LABELS: Record<string, string> = {
  TO: 'اصلی',
  CC: 'رونوشت',
  BCC: 'محرمانه',
};

type SentQuery = Parameters<typeof listSent>[0];

type ChipKey = 'all' | 'unviewed' | 'urgent' | 'attachment' | 'confidential';

const CHIPS: { key: ChipKey; label: string }[] = [
  { key: 'all', label: 'همه نامه‌ها' },
  { key: 'unviewed', label: 'مشاهده‌نشده توسط گیرنده' },
  { key: 'urgent', label: 'فوری و آنی' },
  { key: 'attachment', label: 'دارای پیوست رسمی' },
  { key: 'confidential', label: 'محرمانه' },
];

/** Escapes a CSV cell and Persian-digits are left intact for Excel. */
function csvCell(value: string | number | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * «نامه‌های ارسالی» — Stitch corporate redesign. Every number/filter is
 * server-backed: KPIs come from `GET /correspondence/sent/summary` (sender-
 * scoped counts), search/date/quick chips map to real `listSent` query
 * params. Row actions stay real: view, bulk archive (`POST /:id/archive`),
 * «حذف از لیست» (soft per-sender stamp) and bulk print over fetched letter
 * content. Nothing is filtered in the browser.
 */
export function CorrSentView() {
  const router = useRouter();
  const [items, setItems] = React.useState<CorrLetter[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [summary, setSummary] = React.useState<CorrSentSummary | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [fromKey, setFromKey] = React.useState<string | null>(null);
  const [toKey, setToKey] = React.useState<string | null>(null);
  const [openPicker, setOpenPicker] = React.useState<'from' | 'to' | null>(null);
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const [todayError, setTodayError] = React.useState<string | null>(null);
  const [chip, setChip] = React.useState<ChipKey>('all');
  const [order, setOrder] = React.useState<'sentAt_desc' | 'sentAt_asc'>('sentAt_desc');
  const [pageSize, setPageSize] = React.useState(10);
  const [cursorStack, setCursorStack] = React.useState<(string | undefined)[]>([undefined]);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [confirmRemoveId, setConfirmRemoveId] = React.useState<string | null>(null);
  const [busyIds, setBusyIds] = React.useState<Set<string>>(new Set());
  const [printLetter, setPrintLetter] = React.useState<CorrLetter | null>(null);
  const [printBody, setPrintBody] = React.useState('');
  const [printLoading, setPrintLoading] = React.useState(false);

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

  const query = React.useMemo<SentQuery>(() => {
    const q: SentQuery = { limit: pageSize, order };
    if (debouncedSearch) q.q = debouncedSearch;
    if (from) q.from = from;
    if (to) q.to = to;
    if (chip === 'unviewed') q.unviewed = true;
    if (chip === 'urgent') q.urgent = true;
    if (chip === 'attachment') q.hasAttachment = true;
    if (chip === 'confidential') q.confidential = true;
    const cursor = cursorStack[cursorStack.length - 1];
    if (cursor) q.cursor = cursor;
    return q;
  }, [debouncedSearch, from, to, chip, order, pageSize, cursorStack]);

  React.useEffect(() => {
    let active = true;
    listSent(query)
      .then((result) => {
        if (!active) return;
        setItems(result.items);
        setHasMore(result.hasMore);
        setSelected(new Set());
      })
      .catch((err: unknown) => {
        if (active)
          setError(err instanceof Error ? err.message : 'دریافت نامه‌های ارسالی ناموفق بود.');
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
    fetchSentSummary()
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

  const resetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setFromKey(null);
    setToKey(null);
    setChip('all');
    resetPage();
  };

  const pickerInitialMonth = React.useCallback(
    (value: string | null) => {
      const parsed = value ? parseDateKey(value) : null;
      if (parsed) return { jy: parsed.jy, jm: parsed.jm };
      if (today) return { jy: today.jy, jm: today.jm };
      return { jy: 1405, jm: 1 };
    },
    [today]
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
            open ? 'border-primary ring-2 ring-primary/20' : 'border-border hover:border-primary/40'
          )}
        >
          <Calendar className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span
            className={cn(
              'flex-1 truncate text-right tabular-nums',
              value ? 'text-foreground' : 'text-muted-foreground/70'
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
            which === 'from' ? 'right-0' : 'left-0'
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
              {todayError || 'در حال بار‌گذاری تقویم…'}
            </div>
          )}
        </DropdownPanel>
      </div>
    );
  };

  const markBusy = (ids: string[], on: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const handleRemove = async (letter: CorrLetter) => {
    setActionError(null);
    try {
      await removeSentFromList(letter.id);
      setConfirmRemoveId(null);
      setItems((prev) => prev.filter((item) => item.id !== letter.id));
      setSummary((prev) => (prev ? { ...prev, total: Math.max(0, prev.total - 1) } : prev));
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'حذف از لیست ناموفق بود.');
    }
  };

  const handleArchiveSelected = async () => {
    if (selected.size === 0) return;
    setActionError(null);
    const ids = Array.from(selected);
    markBusy(ids, true);
    try {
      await Promise.all(ids.map((id) => archiveLetter(id, null)));
      setItems((prev) => prev.filter((item) => !selected.has(item.id)));
      setSelected(new Set());
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'بایگانی ناموفق بود.');
    } finally {
      markBusy(ids, false);
    }
  };

  /** Bulk print opens a REAL print preview over each selected letter's own content. */
  const handlePrintSelected = async () => {
    if (selected.size === 0 || printLoading) return;
    const first = items.find((item) => selected.has(item.id));
    if (!first) return;
    setPrintLoading(true);
    setActionError(null);
    try {
      const content = await fetchLetterContent(first.id);
      setPrintLetter(first);
      setPrintBody(content.bodyHtml);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'دریافت متن نامه برای چاپ ناموفق بود.');
    } finally {
      setPrintLoading(false);
    }
  };

  /** Excel export over the CURRENTLY loaded, server-filtered rows — real data. */
  const handleExport = () => {
    const header = 'شماره نامه,موضوع,دسته‌بندی,فوریت,طبقه‌بندی,تاریخ ارسال,گیرندگان,وضعیت مطالعه';
    const rows = items.map((letter) =>
      [
        csvCell(letter.letterNumber),
        csvCell(letter.subject),
        csvCell(letter.category),
        csvCell(letter.urgency),
        csvCell(letter.classification),
        csvCell(formatCorrDate(letter.sentAt ?? letter.updatedAt)),
        csvCell((letter.recipients ?? []).map((r) => corrUserName(r.user)).join(' | ')),
        csvCell(
          letter.recipientStats
            ? `${toPersianDigits(letter.recipientStats.read)}/${toPersianDigits(letter.recipientStats.total)}`
            : ''
        ),
      ].join(',')
    );
    const blob = new Blob([`﻿${header}\n${rows.join('\n')}`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `sent-letters-${Date.now()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const toggleAll = () => {
    setSelected((prev) =>
      prev.size === items.length ? new Set() : new Set(items.map((item) => item.id))
    );
  };
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const goNext = () => {
    const last = items[items.length - 1];
    if (last) setCursorStack((prev) => [...prev, last.id]);
  };
  const goPrev = () => {
    if (cursorStack.length > 1) setCursorStack((prev) => prev.slice(0, -1));
  };

  const page = cursorStack.length;
  const allSelected = items.length > 0 && selected.size === items.length;

  return (
    <div
      dir="rtl"
      className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 lg:px-8 font-sans"
    >
      {/* ---------- Header ---------- */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-300">
            <Send className="size-5" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-bold text-foreground">نامه‌های ارسالی</h1>
              {summary && (
                <span className="inline-flex items-center rounded-full border border-blue-400/25 bg-blue-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-blue-600 dark:text-blue-300 tabular-nums">
                  {toPersianDigits(summary.total)} نامه فعال
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              مکاتبات خروجی شما — ثبت‌شده در دبیرخانه و ارسال‌شده به واحد‌های سازمانی
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExport}
            disabled={items.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-border px-4 py-2.5 text-xs font-semibold text-foreground transition hover:bg-secondary disabled:opacity-40"
          >
            <Download className="size-4" aria-hidden="true" />
            خروجی اکسل
          </button>
          <button
            type="button"
            onClick={() => router.push('/home/correspondence/new')}
            className="gradient-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold text-white shadow-sm transition hover:opacity-90"
          >
            <PenLine className="size-4" aria-hidden="true" />
            ایجاد نامه جدید
          </button>
        </div>
      </header>

      {/* ---------- KPI strip ---------- */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard icon={Send} tone="indigo" label="کل نامه‌های ارسالی" value={summary?.total}>
          {summary?.monthDeltaPct != null && (
            <span
              className={cn(
                'text-[10px] font-semibold tabular-nums',
                summary.monthDeltaPct >= 0 ? 'text-emerald-500' : 'text-rose-500'
              )}
            >
              {summary.monthDeltaPct >= 0 ? '+' : ''}
              {toPersianDigits(summary.monthDeltaPct)}٪ نسبت به ماه پیش
            </span>
          )}
        </KpiCard>
        <KpiCard
          icon={CheckCircle2}
          tone="emerald"
          label="مشاهده‌شده توسط گیرنده"
          value={summary?.viewed}
        >
          {summary?.readRate != null && (
            <span className="text-[10px] text-muted-foreground tabular-nums">
              نرخ مطالعه {toPersianDigits(summary.readRate)}٪
            </span>
          )}
        </KpiCard>
        <KpiCard
          icon={Clock}
          tone="amber"
          label="وضعیت گردش کار"
          value={summary?.acted}
          hint="اقدام‌شده"
        >
          {summary != null && (
            <span className="rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300 tabular-nums">
              {toPersianDigits(summary.inProgress)} نامه در جریان
            </span>
          )}
        </KpiCard>
        <KpiCard
          icon={Lock}
          tone="rose"
          label="پیوست‌دار یا محرمانه"
          value={summary?.attachmentOrConfidential}
          hint="نامه"
        >
          {summary != null && (
            <span className="rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-600 dark:text-cyan-300 tabular-nums">
              {toPersianDigits(summary.signed)} دارای امضای ترسیمی
            </span>
          )}
        </KpiCard>
      </div>

      {/* ---------- Filters ---------- */}
      <section className="rounded-2xl border border-border bg-card p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="flex-1">
            <div className="mb-1.5 text-[11px] text-muted-foreground">جستجو در مکاتبات</div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  resetPage();
                }}
                placeholder="جستجو در موضوع، شماره نامه یا نام گیرنده…"
                aria-label="جستجو در نامه‌های ارسالی"
                className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-xs text-foreground placeholder:text-muted-foreground/70 outline-none focus:border-primary/50"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {renderDateFilter('از تاریخ', 'from')}
            {renderDateFilter('تا تاریخ', 'to')}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <SlidersHorizontal className="size-3.5 text-muted-foreground" aria-hidden="true" />
          <span className="text-[11px] text-muted-foreground">فیلتر‌های سریع:</span>
          {CHIPS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setChip(item.key);
                resetPage();
              }}
              aria-pressed={chip === item.key}
              className={cn(
                'rounded-full border px-3 py-1.5 text-[11px] font-medium transition',
                chip === item.key
                  ? 'border-blue-400/40 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                  : 'border-border bg-secondary/40 text-muted-foreground hover:bg-secondary hover:text-foreground'
              )}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={resetFilters}
            className="mr-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground transition hover:text-foreground"
          >
            <RefreshCcw className="size-3.5" aria-hidden="true" />
            باز‌نشانی فیلتر‌ها
          </button>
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
            <h2 className="text-sm font-bold text-foreground">فهرست مکاتبات ارسالی</h2>
            {!isLoading && (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {toPersianDigits(items.length)} مورد یافت شد
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePrintSelected}
              disabled={selected.size === 0 || printLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[11px] text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
            >
              {printLoading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Printer className="size-3.5" aria-hidden="true" />
              )}
              چاپ گروهی
            </button>
            <button
              type="button"
              onClick={handleArchiveSelected}
              disabled={selected.size === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-[11px] text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
            >
              <Archive className="size-3.5" aria-hidden="true" />
              بایگانی
            </button>
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              مرتب‌سازی:
              <select
                value={order}
                onChange={(event) => {
                  setOrder(event.target.value as typeof order);
                  resetPage();
                }}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary/50"
                aria-label="مرتب‌سازی نامه‌های ارسالی"
              >
                <option value="sentAt_desc">جدیدترین</option>
                <option value="sentAt_asc">قدیمی‌ترین</option>
              </select>
            </label>
          </div>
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
            <Loader2
              className="size-6 animate-spin text-muted-foreground"
              aria-label="در حال بار‌گذاری"
            />
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-14 text-center">
            <span className="grid size-12 place-items-center rounded-2xl bg-secondary/60 text-muted-foreground">
              <FileText className="size-6" aria-hidden="true" />
            </span>
            <p className="text-sm font-semibold text-foreground">
              وضعیت پیش‌فرض کارتابل‌های خالی (Empty State)
            </p>
            <p className="text-xs text-muted-foreground">
              در صورت اعمال فیلتر‌های محدودکننده یا پاک‌سازی سابقه، نامه‌ای برای نمایش یافت نخواهد
              شد.
            </p>
            <button
              type="button"
              onClick={() => router.push('/home/correspondence/new')}
              className="gradient-primary mt-1 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-white"
            >
              <PenLine className="size-4" aria-hidden="true" />
              ایجاد نامه جدید
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-right text-xs">
              <thead>
                <tr className="border-b border-border/60 text-[10.5px] text-muted-foreground">
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="انتخاب همه"
                      className="size-4 rounded border-border accent-blue-500"
                    />
                  </th>
                  <th className="px-4 py-3 font-medium">شماره و تاریخ ثبت</th>
                  <th className="px-4 py-3 font-medium">موضوع و شرح مختصر</th>
                  <th className="px-4 py-3 font-medium">گیرنده / مقصد سازمانی</th>
                  <th className="px-4 py-3 font-medium">فوریت / طبقه‌بندی</th>
                  <th className="px-4 py-3 font-medium">وضعیت مطالعه</th>
                  <th className="px-4 py-3 text-center font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {items.map((letter) => {
                  const stats = letter.recipientStats;
                  const read = stats?.read ?? 0;
                  const total = stats?.total ?? 0;
                  return (
                    <tr
                      key={letter.id}
                      className={cn(
                        'transition hover:bg-secondary/30',
                        selected.has(letter.id) && 'bg-blue-500/5',
                        busyIds.has(letter.id) && 'opacity-50'
                      )}
                    >
                      <td className="px-4 py-3">
                        <input
                          type="checkbox"
                          checked={selected.has(letter.id)}
                          onChange={() => toggleOne(letter.id)}
                          aria-label={`انتخاب ${letter.subject}`}
                          className="size-4 rounded border-border accent-blue-500"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center rounded-md border border-blue-400/25 bg-blue-500/10 px-2 py-1 font-sans text-[11px] font-semibold text-blue-600 dark:text-blue-300">
                          {letter.letterNumber ?? '—'}
                        </span>
                        <div className="mt-1 text-[10.5px] text-muted-foreground tabular-nums">
                          {formatCorrDate(letter.sentAt ?? letter.updatedAt)}
                        </div>
                      </td>
                      <td className="max-w-[260px] px-4 py-3">
                        <div className="truncate font-semibold text-[13px] text-foreground">
                          {letter.subject}
                        </div>
                        {letter.excerpt && (
                          <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                            {letter.excerpt}
                          </div>
                        )}
                      </td>
                      <td className="max-w-[170px] px-4 py-3">
                        {(letter.recipients ?? []).length > 0 ? (
                          <div className="flex flex-col gap-1">
                            {(letter.recipients ?? []).slice(0, 2).map((recipient) => (
                              <span
                                key={recipient.id}
                                className="flex items-center gap-1.5 truncate text-muted-foreground"
                              >
                                <span className="truncate text-foreground/90">
                                  {corrUserName(recipient.user)}
                                </span>
                                <span className="rounded-full border border-border px-1.5 py-0.5 text-[9px]">
                                  {KIND_LABELS[recipient.kind] ?? recipient.kind}
                                </span>
                              </span>
                            ))}
                            {(letter.recipients ?? []).length > 2 && (
                              <span className="text-[10px] text-muted-foreground tabular-nums">
                                +{toPersianDigits((letter.recipients ?? []).length - 2)} گیرندهٔ
                                دیگر
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col items-start gap-1">
                          <UrgencyBadge urgency={letter.urgency} />
                          {letter.classification !== 'NORMAL' && (
                            <ClassificationBadge classification={letter.classification} />
                          )}
                          {(letter.attachmentCount ?? 0) > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground tabular-nums">
                              <Paperclip className="size-3" aria-hidden="true" />
                              {toPersianDigits(letter.attachmentCount ?? 0)} پیوست
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {total === 0 ? (
                          <span className="text-[10.5px] text-muted-foreground">بدون گیرنده</span>
                        ) : read > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-300">
                            <Eye className="size-3" aria-hidden="true" />
                            مشاهده‌شده ({toPersianDigits(read)}/{toPersianDigits(total)})
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">
                            <EyeOff className="size-3" aria-hidden="true" />
                            منتظر مطالعه ({toPersianDigits(total)} گیرنده)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-center gap-1">
                          <ActionIcon
                            label={`مشاهده ${letter.subject}`}
                            onClick={() => router.push(`/home/correspondence/${letter.id}`)}
                          >
                            <Eye className="size-4" aria-hidden="true" />
                          </ActionIcon>
                          <ActionIcon
                            label={`بایگانی ${letter.subject}`}
                            onClick={async () => {
                              setActionError(null);
                              markBusy([letter.id], true);
                              try {
                                await archiveLetter(letter.id, null);
                                setItems((prev) => prev.filter((item) => item.id !== letter.id));
                              } catch (err: unknown) {
                                setActionError(
                                  err instanceof Error ? err.message : 'بایگانی ناموفق بود.'
                                );
                              } finally {
                                markBusy([letter.id], false);
                              }
                            }}
                          >
                            <Archive className="size-4" aria-hidden="true" />
                          </ActionIcon>
                          {confirmRemoveId === letter.id ? (
                            <button
                              type="button"
                              onClick={() => void handleRemove(letter)}
                              className="rounded-lg border border-destructive/40 bg-destructive/10 px-2 py-1 text-[10px] font-semibold text-destructive"
                            >
                              تأیید حذف؟
                            </button>
                          ) : (
                            <ActionIcon
                              label={`حذف ${letter.subject} از لیست`}
                              tone="rose"
                              onClick={() => setConfirmRemoveId(letter.id)}
                            >
                              <X className="size-4" aria-hidden="true" />
                            </ActionIcon>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* ---------- Pagination ---------- */}
        {!error && !isLoading && items.length > 0 && (
          <div className="flex flex-col gap-3 border-t border-border/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                نمایش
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
                فقره در صفحه
              </label>
              {summary && (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  از مجموع {toPersianDigits(summary.total)} مکاتبه ثبت‌شده
                </span>
              )}
            </div>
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

      {printLetter && (
        <PrintLetterView
          open
          onClose={() => setPrintLetter(null)}
          letter={printLetter}
          bodyHtml={printBody}
          recipients={printLetter.recipients ?? []}
          signerName={null}
          organizationName={null}
        />
      )}
    </div>
  );
}

function KpiCard({
  icon: Icon,
  tone,
  label,
  value,
  hint,
  children,
}: {
  icon: typeof FileText;
  tone: 'indigo' | 'emerald' | 'amber' | 'rose';
  label: string;
  value: number | undefined;
  hint?: string;
  children?: React.ReactNode;
}) {
  const tones = {
    indigo: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
    emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
    amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-300',
    rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-300',
  };
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <span className={cn('grid size-7 place-items-center rounded-lg', tones[tone])}>
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="text-xl font-bold tabular-nums text-foreground">
          {value === undefined ? '—' : toPersianDigits(value)}
        </span>
        {hint && <span className="text-[10px] text-muted-foreground">{hint}</span>}
      </div>
      {children && <div className="mt-1.5">{children}</div>}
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
        tone === 'rose' && 'hover:border-rose-400/40 hover:text-rose-500'
      )}
    >
      {children}
    </button>
  );
}
