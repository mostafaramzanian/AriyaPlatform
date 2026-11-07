'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Calendar,
  CheckSquare,
  ChevronDown,
  Download,
  FileText,
  Filter,
  Loader2,
  Paperclip,
  RotateCcw,
  Search,
  Square,
  User,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import { CoreJalaliDatePicker } from '@/components/core/CoreJalaliDatePicker';
import { useDismissableOverlay } from '@/hooks/use-dismissable-overlay';
import {
  getCalendarToday,
  parseDateKey,
  toPersianDigits,
  type CalendarDay,
} from '@/lib/calendar-api';
import { fetchDirectory, directoryFullName, type DirectoryMember } from '@/lib/directory-api';
import {
  CLASSIFICATION_LABELS,
  LETTER_CATEGORIES,
  STATUS_LABELS,
  URGENCY_LABELS,
  corrUserName,
  fetchSearchStats,
  formatCorrDate,
  searchLetters,
  type CorrSearchItem,
  type CorrSearchQuery,
  type CorrSearchStats,
  type LetterClassification,
  type LetterStatus,
  type LetterUrgency,
} from '@/lib/correspondence-api';
import { ClassificationBadge, LetterStatusBadge, UrgencyBadge } from './CorrBadges';

const RECENT_KEY = 'corr-search-recent';
const PRESETS_KEY = 'corr-search-presets';

interface SearchForm {
  q: string;
  letterNumber: string;
  subject: string;
  category: string;
  status: '' | LetterStatus;
  urgency: '' | LetterUrgency;
  classification: '' | LetterClassification;
  fromKey: string | null;
  toKey: string | null;
  /**
   * PHASE SEARCH-CORRESPONDENCE-13 (§6.1): the party filter is kept as its ID plus a display
   * label, NOT as a `DirectoryMember` object. A saved preset can then round-trip it — the
   * Phase 12 form stored the member object, which never serialized back through a preset.
   */
  partyId: string | null;
  partyLabel: string | null;
  onlyAttachments: boolean;
  onlySigned: boolean;
  order: 'relevant' | 'newest' | 'oldest';
}

const EMPTY_FORM: SearchForm = {
  q: '',
  letterNumber: '',
  subject: '',
  category: '',
  status: '',
  urgency: '',
  classification: '',
  fromKey: null,
  toKey: null,
  partyId: null,
  partyLabel: null,
  onlyAttachments: false,
  onlySigned: false,
  order: 'relevant',
};

function readRecent(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

function pushRecent(term: string) {
  const next = [term, ...readRecent().filter((item) => item !== term)].slice(0, 5);
  window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}

function readPresets(): { name: string; form: Partial<SearchForm> }[] {
  if (typeof window === 'undefined') return [];
  try {
    return JSON.parse(window.localStorage.getItem(PRESETS_KEY) ?? '[]') as {
      name: string;
      form: Partial<SearchForm>;
    }[];
  } catch {
    return [];
  }
}

/** Highlights `term` occurrences inside `text` — the design's «…highlight…» marks. */
function highlight(text: string, term: string): React.ReactNode {
  const tokens = [...new Set(term.split(/\s+/).map((part) => part.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (tokens.length === 0) return text;

  // PHASE SEARCH-CORRESPONDENCE-13 (§6.4): mark EVERY occurrence of EVERY word, not just the
  // first hit of the raw query. The Phase 12 build highlighted one `indexOf` of the whole
  // query, so a multi-word query marked nothing and a repeated word was marked once.
  const pattern = tokens
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const matcher = new RegExp(pattern, 'gi');
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = matcher.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    nodes.push(
      <mark key={`${match.index}-${match[0]}`} className="rounded bg-indigo-500/30 px-0.5 text-inherit">
        {match[0]}
      </mark>,
    );
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) matcher.lastIndex += 1;
  }

  if (nodes.length === 0) return text;
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return <>{nodes}</>;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${toPersianDigits((bytes / 1024 / 1024).toFixed(1))} MB`;
  if (bytes >= 1024) return `${toPersianDigits(Math.round(bytes / 1024))} KB`;
  return `${toPersianDigits(bytes)} B`;
}

function fileKind(mime: string): string {
  if (mime.includes('pdf')) return 'PDF';
  if (mime.includes('zip')) return 'ZIP';
  if (mime.includes('sheet') || mime.includes('excel')) return 'XLSX';
  if (mime.includes('word')) return 'DOCX';
  if (mime.startsWith('image/')) return 'IMG';
  return mime.split('/')[1]?.toUpperCase().slice(0, 5) ?? 'FILE';
}

/**
 * «جستجوی پیشرفته مکاتبات اداری» — Stitch corporate redesign. Every filter is a
 * REAL `GET /correspondence/search` param (party → senderId OR recipientId on
 * the server); the banner counts come from `GET /correspondence/search/stats`
 * with the SAME visibility predicate as the results. Recent terms and saved
 * filter presets persist in localStorage — they are the user's own data, not
 * fabricated fixtures.
 */
export function CorrSearchView() {
  const router = useRouter();
  const [form, setForm] = React.useState<SearchForm>(EMPTY_FORM);
  const [applied, setApplied] = React.useState<SearchForm>(EMPTY_FORM);
  const [items, setItems] = React.useState<CorrSearchItem[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [tookMs, setTookMs] = React.useState<number | null>(null);
  /** PHASE SEARCH-CORRESPONDENCE-13 (§6.2): the TRUE match count from the server. */
  const [total, setTotal] = React.useState<number | null>(null);
  const [stats, setStats] = React.useState<CorrSearchStats | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [cursorStack, setCursorStack] = React.useState<(string | undefined)[]>([undefined]);
  const [pageSize, setPageSize] = React.useState(25);
  const [recent, setRecent] = React.useState<string[]>(readRecent);
  const [presets, setPresets] = React.useState(readPresets);
  const [presetName, setPresetName] = React.useState('');

  const [openPicker, setOpenPicker] = React.useState<'from' | 'to' | null>(null);
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const [todayError, setTodayError] = React.useState<string | null>(null);
  const [partyQuery, setPartyQuery] = React.useState('');
  const [partyOptions, setPartyOptions] = React.useState<DirectoryMember[]>([]);
  const [partyOpen, setPartyOpen] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    fetchSearchStats()
      .then((result) => {
        if (active) setStats(result);
      })
      .catch(() => {
        /* banner stats must never block the search itself */
      });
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
    if (!partyOpen) return;
    const handle = window.setTimeout(() => {
      fetchDirectory({ q: partyQuery, limit: 8 })
        .then((result) => setPartyOptions(result.items))
        .catch(() => setPartyOptions([]));
    }, 300);
    return () => window.clearTimeout(handle);
  }, [partyQuery, partyOpen]);

  React.useEffect(() => {
    if (!openPicker && !partyOpen) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('[data-corr-date-picker]')) setOpenPicker(null);
      if (!target.closest('[data-corr-party-picker]')) setPartyOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [openPicker, partyOpen]);

  useDismissableOverlay({
    open: openPicker !== null || partyOpen,
    onDismiss: () => {
      setOpenPicker(null);
      setPartyOpen(false);
    },
  });

  const query = React.useMemo<CorrSearchQuery>(() => {
    const q: CorrSearchQuery = { limit: pageSize, scope: 'visible', order: applied.order };
    if (applied.q.trim()) q.q = applied.q.trim();
    if (applied.letterNumber.trim()) q.letterNumber = applied.letterNumber.trim();
    if (applied.subject.trim()) q.subject = applied.subject.trim();
    if (applied.category) q.category = applied.category;
    if (applied.status) q.status = applied.status;
    if (applied.urgency) q.urgency = applied.urgency;
    if (applied.classification) q.classification = applied.classification;
    if (applied.partyId) q.partyId = applied.partyId;
    if (applied.onlyAttachments) q.hasAttachments = 'yes';
    if (applied.onlySigned) q.signed = 'yes';
    const cursor = cursorStack[cursorStack.length - 1];
    if (cursor) q.cursor = cursor;
    return q;
  }, [applied, pageSize, cursorStack]);

  // The DATE range joins the query separately so opening the picker does not
  // trigger a fetch — only «اعمال فیلترها» does.
  // PHASE SEARCH-CORRESPONDENCE-13 (§2.3): the range is sent as the Jalali date KEYS the
  // picker already produced — the SERVER maps each to a whole Asia/Tehran day of the letter's
  // OFFICIAL date. The Phase 12 build converted them to UTC midnights here, which both
  // mis-bracketed the Tehran-stored date and applied to the wrong column (`createdAt`).
  const fullQuery = React.useMemo<CorrSearchQuery>(() => {
    const q = { ...query };
    if (applied.fromKey) q.dateFrom = applied.fromKey;
    if (applied.toKey) q.dateTo = applied.toKey;
    return q;
  }, [query, applied.fromKey, applied.toKey]);

  React.useEffect(() => {
    let active = true;
    searchLetters(fullQuery)
      .then((result) => {
        if (!active) return;
        setItems(result.items);
        setHasMore(result.hasMore);
        setTookMs(result.tookMs ?? null);
        setTotal(result.total ?? null);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'جستجو ناموفق بود.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fullQuery]);

  const activeFilterCount =
    (applied.letterNumber ? 1 : 0) +
    (applied.subject ? 1 : 0) +
    (applied.category ? 1 : 0) +
    (applied.status ? 1 : 0) +
    (applied.urgency ? 1 : 0) +
    (applied.classification ? 1 : 0) +
    (applied.fromKey || applied.toKey ? 1 : 0) +
    (applied.partyId ? 1 : 0) +
    (applied.onlyAttachments ? 1 : 0) +
    (applied.onlySigned ? 1 : 0);

  const apply = () => {
    setError(null);
    setIsLoading(true);
    if (form.q.trim()) setRecent(pushRecent(form.q.trim()));
    setApplied({ ...form });
    setCursorStack([undefined]);
  };

  const reset = () => {
    setError(null);
    setIsLoading(true);
    setForm(EMPTY_FORM);
    setApplied(EMPTY_FORM);
    setPartyQuery('');
    setCursorStack([undefined]);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    // PHASE SEARCH-CORRESPONDENCE-13 (§6.1): the whole form is saved verbatim. `partyId` and
    // `partyLabel` are plain scalars now, so a preset round-trips the party it captured instead
    // of dropping it (the Phase 12 form stored a `DirectoryMember` object that never came back).
    const next = [
      { name, form: { ...form } as Partial<SearchForm> },
      ...presets.filter((preset) => preset.name !== name),
    ].slice(0, 10);
    window.localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
    setPresets(next);
    setPresetName('');
  };

  const loadPreset = (name: string) => {
    const preset = presets.find((item) => item.name === name);
    if (!preset) return;
    setForm((current) => ({ ...EMPTY_FORM, ...current, ...preset.form }));
  };

  const handleExport = () => {
    const header = 'شماره,موضوع,فرستنده,دسته‌بندی,فوریت,طبقه‌بندی,وضعیت,تاریخ,پیوست‌ها';
    const lines = items.map((row) =>
      [
        row.letterNumber ?? '',
        `"${row.subject.replace(/"/g, '""')}"`,
        corrUserName(row.sender),
        row.category ?? '',
        row.urgency,
        row.classification,
        row.status,
        formatCorrDate(row.letterDate ?? row.sentAt ?? row.createdAt),
        String(row.attachmentCount),
      ].join(',')
    );
    const blob = new Blob([`﻿${header}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `corr-search-${Date.now()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const goNext = () => {
    const last = items[items.length - 1];
    if (last) setCursorStack((prev) => [...prev, last.id]);
  };
  const goPrev = () => {
    if (cursorStack.length > 1) setCursorStack((prev) => prev.slice(0, -1));
  };

  const page = cursorStack.length;

  const pickerInitialMonth = (value: string | null) => {
    const parsed = value ? parseDateKey(value) : null;
    if (parsed) return { jy: parsed.jy, jm: parsed.jm };
    if (today) return { jy: today.jy, jm: today.jm };
    return { jy: 1405, jm: 1 };
  };

  const renderDateField = (which: 'from' | 'to') => {
    const value = which === 'from' ? form.fromKey : form.toKey;
    const open = openPicker === which;
    return (
      <div className="relative" data-corr-date-picker>
        <div className="mb-1.5 text-[11px] text-muted-foreground">
          {which === 'from' ? 'از تاریخ:' : 'تا تاریخ:'}
        </div>
        <button
          type="button"
          onClick={() => setOpenPicker(open ? null : which)}
          aria-expanded={open}
          aria-label={which === 'from' ? 'از تاریخ' : 'تا تاریخ'}
          className={cn(
            'inline-flex h-9 w-full items-center gap-2 rounded-lg border bg-background px-3 text-xs outline-none transition',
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
            {value ? toPersianDigits(value) : '—/——/——'}
          </span>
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
                setForm((current) => ({
                  ...current,
                  [which === 'from' ? 'fromKey' : 'toKey']: date,
                }));
                setOpenPicker(null);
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

  return (
    <div dir="rtl" className="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 sm:px-6 font-sans">
      {/* ---------- Banner ---------- */}
      <header className="rounded-2xl border border-border bg-card p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 grid size-11 shrink-0 place-items-center rounded-xl gradient-primary text-white shadow-glow">
              <Search className="size-5" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl font-bold text-foreground">جستجوی پیشرفته مکاتبات اداری</h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                  <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                  دبیرخانه فعال
                </span>
              </div>
              <p className="mt-1 max-w-xl text-xs leading-5 text-muted-foreground">
                جستجو در متن اسناد، فیلتر‌های ترکیبی، شماره نامه رسمی، ضمایم، و گردش نامه‌های
                بایگانی
              </p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <BannerStat
              label="کل مکاتبات در دسترس"
              value={stats ? `${toPersianDigits(stats.total)} نامه` : '—'}
            />
            <BannerStat
              label="مکاتبات ماه جاری"
              value={stats ? `${toPersianDigits(stats.thisMonth)} فقره` : '—'}
            />
            <BannerStat
              label="میانگین سرعت نمایش"
              value={tookMs !== null ? `${toPersianDigits((tookMs / 1000).toFixed(2))} ثانیه` : '—'}
            />
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* ---------- Results (left) ---------- */}
        <section className="space-y-4 xl:col-span-8">
          <div className="rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={form.q}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, q: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') apply();
                  }}
                  placeholder="سامانه جامع قرارداد‌های نرم‌افزاری و تسویه‌حساب…"
                  aria-label="عبارت جستجو"
                  className="h-11 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-sm text-foreground placeholder:text-muted-foreground/60 outline-none focus:border-primary/50"
                />
              </div>
              <button
                type="button"
                onClick={apply}
                className="gradient-primary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-xs font-semibold text-white"
              >
                جستجو
              </button>
            </div>
            {recent.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted-foreground">جستجو‌های پر‌تکرار:</span>
                {recent.map((term) => (
                  <button
                    key={term}
                    type="button"
                    onClick={() => {
                      setForm((current) => ({ ...current, q: term }));
                      setApplied((current) => ({ ...current, q: term }));
                      setCursorStack([undefined]);
                    }}
                    className="rounded-full border border-border bg-secondary/40 px-3 py-1 text-[11px] text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                  >
                    {term}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-foreground">نتایج جستجو</h2>
              {!isLoading && (
                <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary tabular-nums">
                  {toPersianDigits(total ?? items.length)} مورد یافت شد
                </span>
              )}
              {tookMs !== null && (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  | زمان پردازش: {toPersianDigits((tookMs / 1000).toFixed(2))} ثانیه
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                مرتب‌سازی:
                <select
                  value={applied.order}
                  onChange={(event) => {
                    setForm((c) => ({ ...c, order: event.target.value as SearchForm['order'] }));
                    setApplied((c) => ({ ...c, order: event.target.value as SearchForm['order'] }));
                    setCursorStack([undefined]);
                  }}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none"
                  aria-label="مرتب‌سازی نتایج"
                >
                  <option value="relevant">بیشترین تطابق (مرتبط‌ترین)</option>
                  <option value="newest">جدیدترین</option>
                  <option value="oldest">قدیمی‌ترین</option>
                </select>
              </label>
              <button
                type="button"
                onClick={handleExport}
                disabled={items.length === 0}
                aria-label="خروجی نتایج"
                className="grid size-8 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
              >
                <Download className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-xs text-destructive"
            >
              {error}
              <button type="button" className="mr-2 underline" onClick={apply}>
                تلاش دوباره
              </button>
            </div>
          )}

          {isLoading && (
            <div className="grid place-items-center rounded-2xl border border-border bg-card p-14">
              <Loader2
                className="size-6 animate-spin text-muted-foreground"
                aria-label="در حال بار‌گذاری"
              />
            </div>
          )}

          {!isLoading && !error && items.length === 0 && (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-14 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-secondary/60 text-muted-foreground">
                <Search className="size-6" aria-hidden="true" />
              </span>
              <p className="text-sm font-semibold text-foreground">نتیجه‌ای یافت نشد</p>
              <p className="text-xs text-muted-foreground">
                فیلتر‌ها را تغییر دهید یا با «پاک کردن» همه را باز‌نشانی کنید.
              </p>
            </div>
          )}

          {!isLoading &&
            !error &&
            items.map((row) => {
              const toFirst =
                (row.recipients ?? []).find((r) => r.kind === 'TO') ?? row.recipients?.[0];
              return (
                <article
                  key={row.id}
                  className="rounded-2xl border border-border bg-card p-4 transition hover:border-primary/30"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded-md border border-blue-400/25 bg-blue-500/10 px-2 py-1 font-sans text-[11px] font-semibold text-blue-600 dark:text-blue-300">
                      {row.letterNumber ?? '—'}
                    </span>
                    <UrgencyBadge urgency={row.urgency} />
                    {row.classification !== 'NORMAL' && (
                      <ClassificationBadge classification={row.classification} />
                    )}
                    {row.category && (
                      <span className="rounded-full border border-border bg-secondary/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                        {row.category}
                      </span>
                    )}
                    <LetterStatusBadge status={row.status} />
                    <span className="mr-auto inline-flex items-center gap-1 text-[10.5px] text-muted-foreground tabular-nums">
                      <Calendar className="size-3" aria-hidden="true" />
                      {formatCorrDate(row.sentAt ?? row.createdAt)}
                    </span>
                  </div>
                  <h3 className="mt-3 text-sm font-bold leading-6 text-foreground">
                    {highlight(row.subject, applied.q)}
                  </h3>
                  {row.excerpt && (
                    <p className="mt-1.5 text-[11.5px] leading-6 text-muted-foreground">
                      {highlight(row.excerpt, applied.q)}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <User className="size-3.5" aria-hidden="true" />
                      فرستنده: <span className="text-foreground">{corrUserName(row.sender)}</span>
                    </span>
                    {toFirst && (
                      <span className="inline-flex items-center gap-1.5">
                        <Users className="size-3.5" aria-hidden="true" />
                        گیرنده:{' '}
                        <span className="text-foreground">{corrUserName(toFirst.user)}</span>
                      </span>
                    )}
                    <div className="mr-auto flex flex-wrap items-center gap-2">
                      {row.firstAttachment && (
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-2 py-1 text-[10px] tabular-nums">
                          <Paperclip className="size-3 text-rose-400" aria-hidden="true" />
                          پیوست ({fileKind(row.firstAttachment.mimeType)},{' '}
                          {formatSize(row.firstAttachment.size)})
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => router.push(`/home/correspondence/${row.id}`)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-[11px] font-semibold text-primary transition hover:bg-primary/20"
                      >
                        مشاهده نامه و گردش
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}

          {!isLoading && !error && items.length > 0 && (
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-[11px] text-muted-foreground tabular-nums">
                نمایش صفحه {toPersianDigits(page)} | تعداد در صفحه:
                <select
                  value={pageSize}
                  onChange={(event) => {
                    setPageSize(Number(event.target.value));
                    setCursorStack([undefined]);
                  }}
                  className="mx-1 h-7 rounded-lg border border-border bg-background px-1.5 text-xs text-foreground outline-none"
                  aria-label="تعداد در هر صفحه"
                >
                  {[10, 25, 50].map((size) => (
                    <option key={size} value={size}>
                      {toPersianDigits(size)} مورد
                    </option>
                  ))}
                </select>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={goPrev}
                  disabled={page <= 1}
                  aria-label="صفحه قبلی"
                  className="grid size-8 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
                >
                  <ArrowRight className="size-4" aria-hidden="true" />
                </button>
                <span className="grid size-8 place-items-center rounded-lg bg-primary text-[11px] font-bold text-primary-foreground tabular-nums">
                  {toPersianDigits(page)}
                </span>
                <button
                  type="button"
                  onClick={goNext}
                  disabled={!hasMore}
                  aria-label="صفحه بعدی"
                  className="grid size-8 place-items-center rounded-lg border border-border text-muted-foreground transition hover:bg-secondary disabled:opacity-40"
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </section>

        {/* ---------- Filters (right) ---------- */}
        <aside className="xl:col-span-4">
          <div className="rounded-2xl border border-border bg-card lg:sticky lg:top-4">
            <div className="flex items-center justify-between border-b border-border/60 p-4">
              <div className="flex items-center gap-2">
                <Filter className="size-4 text-primary" aria-hidden="true" />
                <h3 className="text-sm font-bold text-foreground">فیلتر‌های تخصصی</h3>
              </div>
              <div className="flex items-center gap-2">
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary tabular-nums">
                    {toPersianDigits(activeFilterCount)} فیلتر فعال
                  </span>
                )}
                <button
                  type="button"
                  onClick={reset}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  پاک کردن
                </button>
              </div>
            </div>

            <div className="space-y-5 p-4">
              {/* ۱. اطلاعات پایه نامه */}
              <section>
                <h4 className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                  <FileText className="size-3.5" aria-hidden="true" />
                  ۱. اطلاعات پایه نامه
                </h4>
                <div className="space-y-3">
                  <Field label="شماره ثبت دبیرخانه / کد رهگیری">
                    <input
                      type="text"
                      dir="ltr"
                      aria-label="شماره ثبت دبیرخانه / کد رهگیری"
                      value={form.letterNumber}
                      onChange={(e) => setForm((c) => ({ ...c, letterNumber: e.target.value }))}
                      placeholder="AR-1404-"
                      className="h-10 w-full rounded-xl border border-border bg-background px-3 text-xs text-foreground outline-none transition focus:border-primary/50"
                    />
                    <span className="mt-1 block text-left text-[9.5px] text-muted-foreground/70">
                      الزام پیشوند
                    </span>
                  </Field>
                  <Field label="موضوع یا خلاصه نامه">
                    <input
                      type="text"
                      aria-label="موضوع یا خلاصه نامه"
                      value={form.subject}
                      onChange={(e) => setForm((c) => ({ ...c, subject: e.target.value }))}
                      placeholder="قرارداد توسعه نرم‌افزار مالی"
                      className="h-10 w-full rounded-xl border border-border bg-background px-3 text-xs text-foreground outline-none transition focus:border-primary/50"
                    />
                  </Field>
                  <Field label="دسته‌بندی و حوزه موضوعی">
                    <Select
                      aria-label="دسته‌بندی و حوزه موضوعی"
                      value={form.category}
                      onChange={(e) => setForm((c) => ({ ...c, category: e.target.value }))}
                      options={[
                        { label: 'همهٔ دسته‌ها', value: '' },
                        ...LETTER_CATEGORIES.map((c) => ({ label: c, value: c })),
                      ]}
                    />
                  </Field>
                </div>
              </section>

              <div className="h-px bg-border/60" />

              {/* ۲. مشخصات، فوریت و سطح محرمانگی */}
              <section>
                <h4 className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                  <Zap className="size-3.5" aria-hidden="true" />
                  ۲. مشخصات، فوریت و سطح محرمانگی
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="وضعیت نامه">
                    <Select
                      aria-label="وضعیت نامه"
                      value={form.status}
                      onChange={(e) =>
                        setForm((c) => ({ ...c, status: e.target.value as SearchForm['status'] }))
                      }
                      options={[
                        { label: 'اقدام شده (خاتمه)', value: 'SENT' },
                        { label: 'همهٔ وضعیت‌ها', value: '' },
                        ...(Object.keys(STATUS_LABELS) as LetterStatus[])
                          .filter((key) => key !== 'SENT')
                          .map((key) => ({ label: STATUS_LABELS[key], value: key })),
                      ]}
                    />
                  </Field>
                  <Field label="فوریت">
                    <Select
                      aria-label="فوریت"
                      value={form.urgency}
                      onChange={(e) =>
                        setForm((c) => ({ ...c, urgency: e.target.value as SearchForm['urgency'] }))
                      }
                      options={[
                        { label: 'همه', value: '' },
                        ...(Object.keys(URGENCY_LABELS) as LetterUrgency[]).map((key) => ({
                          label: URGENCY_LABELS[key],
                          value: key,
                        })),
                      ]}
                    />
                  </Field>
                </div>
                <div className="mt-3">
                  <Field label="طبقه‌بندی محرمانگی">
                    <Select
                      aria-label="طبقه‌بندی محرمانگی"
                      value={form.classification}
                      onChange={(e) =>
                        setForm((c) => ({
                          ...c,
                          classification: e.target.value as SearchForm['classification'],
                        }))
                      }
                      options={[
                        { label: 'همه', value: '' },
                        ...(Object.keys(CLASSIFICATION_LABELS) as LetterClassification[]).map(
                          (key) => ({
                            label: CLASSIFICATION_LABELS[key],
                            value: key,
                          })
                        ),
                      ]}
                    />
                  </Field>
                </div>
              </section>

              <div className="h-px bg-border/60" />

              {/* ۳. بازه زمانی ثبت و صدور */}
              <section>
                <h4 className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                  <Calendar className="size-3.5" aria-hidden="true" />
                  ۳. بازه زمانی ثبت و صدور
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  {renderDateField('to')}
                  {renderDateField('from')}
                </div>
              </section>

              <div className="h-px bg-border/60" />

              {/* ۴. طرفین مکاتبه و فایل پیوست */}
              <section>
                <h4 className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                  <Users className="size-3.5" aria-hidden="true" />
                  ۴. طرفین مکاتبه و فایل پیوست
                </h4>
                <Field label="فرستنده / گیرنده سازمانی">
                  <div className="relative" data-corr-party-picker>
                    {form.partyId ? (
                      <div className="flex h-10 items-center justify-between rounded-xl border border-primary/40 bg-primary/5 px-3">
                        <span className="text-xs font-medium text-foreground">
                          {form.partyLabel ?? form.partyId}
                        </span>
                        <button
                          type="button"
                          aria-label="پاک کردن طرف مکاتبه"
                          onClick={() => setForm((c) => ({ ...c, partyId: null, partyLabel: null }))}
                        >
                          <X className="size-3.5 text-muted-foreground hover:text-foreground" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <input
                          type="text"
                          value={partyQuery}
                          onFocus={() => setPartyOpen(true)}
                          onChange={(e) => {
                            setPartyQuery(e.target.value);
                            setPartyOpen(true);
                          }}
                          placeholder="نام شخص، اداره کل، یا شرکت طرف قرارداد…"
                          className="h-10 w-full rounded-xl border border-border bg-background px-3 text-xs text-foreground outline-none transition focus:border-primary/50"
                        />
                        <DropdownPanel
                          open={partyOpen && partyOptions.length > 0}
                          className="absolute z-50 mt-1 w-full overflow-hidden rounded-xl border border-border bg-popover py-1 shadow-elevated"
                        >
                          {partyOptions.map((member) => (
                            <button
                              key={member.id}
                              type="button"
                              onClick={() => {
                                setForm((c) => ({
                                  ...c,
                                  partyId: member.id,
                                  partyLabel: directoryFullName(member) ?? member.email,
                                }));
                                setPartyOpen(false);
                                setPartyQuery('');
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-right text-xs text-foreground transition hover:bg-secondary"
                            >
                              <span className="truncate">
                                {directoryFullName(member) ?? member.email}
                              </span>
                              {member.department && (
                                <span className="mr-auto text-[10px] text-muted-foreground">
                                  {member.department}
                                </span>
                              )}
                            </button>
                          ))}
                        </DropdownPanel>
                      </>
                    )}
                  </div>
                </Field>
                <div className="mt-3 space-y-2">
                  <CheckRow
                    label="فقط نامه‌های دارای فایل پیوست (PDF / ZIP)"
                    checked={form.onlyAttachments}
                    onChange={(v) => setForm((c) => ({ ...c, onlyAttachments: v }))}
                  />
                  <CheckRow
                    label="دارای امضای ترسیمی"
                    checked={form.onlySigned}
                    onChange={(v) => setForm((c) => ({ ...c, onlySigned: v }))}
                  />
                </div>
              </section>
            </div>

            <div className="space-y-2.5 border-t border-border/60 p-4">
              <button
                type="button"
                onClick={apply}
                className="gradient-primary flex w-full items-center justify-center gap-2 rounded-xl py-3 text-xs font-bold text-white shadow-glow transition hover:opacity-90"
              >
                <Search className="size-4" aria-hidden="true" />
                اعمال فیلتر‌ها و جستجوی جامع
                <kbd className="rounded-md bg-white/15 px-1.5 py-0.5 text-[9px] font-medium">
                  Enter ↵
                </kbd>
              </button>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  placeholder="نام الگوی فیلتر…"
                  aria-label="نام الگوی فیلتر"
                  className="h-9 flex-1 rounded-lg border border-border bg-background px-3 text-[11px] text-foreground outline-none focus:border-primary/50"
                />
                <button
                  type="button"
                  onClick={savePreset}
                  disabled={!presetName.trim()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-[11px] text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-40"
                >
                  <Bookmark className="size-3.5" aria-hidden="true" />
                  ذخیرهٔ این الگو
                </button>
              </div>
              {presets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((preset) => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => loadPreset(preset.name)}
                      className="rounded-full border border-border bg-secondary/40 px-2.5 py-1 text-[10px] text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

function BannerStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border/70 bg-secondary/30 px-3 py-2.5">
      <div className="text-[10px] text-muted-foreground">{label}:</div>
      <div className="mt-0.5 text-sm font-bold text-emerald-500 tabular-nums">{value}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

function Select({
  value,
  onChange,
  options,
  ...rest
}: {
  value: string;
  onChange: (event: React.ChangeEvent<HTMLSelectElement>) => void;
  options: { label: string; value: string }[];
  'aria-label'?: string;
}) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={onChange}
        {...rest}
        className="h-10 w-full appearance-none rounded-xl border border-border bg-background px-3 pl-8 text-xs text-foreground outline-none transition focus:border-primary/50"
      >
        {options.map((option) => (
          <option key={`${option.value}-${option.label}`} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown
        className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
    </div>
  );
}

function CheckRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex w-full items-center gap-2.5 text-right text-[11.5px] text-foreground/90 transition hover:text-foreground"
    >
      {checked ? (
        <CheckSquare className="size-4 shrink-0 text-blue-400" aria-hidden="true" />
      ) : (
        <Square className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      {label}
    </button>
  );
}
