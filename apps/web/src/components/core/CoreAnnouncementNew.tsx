'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarClock, Check, ChevronLeft, Eye, EyeOff, Save, Send, Users, X } from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useAuth } from '@/components/providers/AuthProvider';
import { useCorePermissions } from './useCorePermissions';
import { CoreForbidden, CoreLoading } from './CoreStates';
import {
  createAnnouncement,
  transitionAnnouncement,
  type AudienceMode,
} from '@/lib/announcements-api';
import { fetchDirectory, type DirectoryMember } from '@/lib/directory-api';
import {
  getCalendarToday,
  JALALI_MONTHS,
  parseDateKey,
  toPersianDigits,
  type CalendarDay,
} from '@/lib/calendar-api';
import { CoreJalaliDatePicker } from './CoreJalaliDatePicker';
import { cn } from '@/lib/utils';

/**
 * «ثبت اطلاعیه جدید» — standalone creation page (Stitch reference), backed by
 * the real announcements contract: title, body, startsAt/endsAt and
 * audienceMode ALL|USERS. GROUPS is omitted on purpose — the backend stores it
 * fail-closed (nobody resolves), so offering it would be a dead control.
 * «ذخیره خودکار» persists the in-progress draft to localStorage until it is
 * submitted or cleared.
 */

const DRAFT_KEY = 'aria-announcement-new-draft';
const MAX_TITLE = 180;
const MAX_BODY = 10000;

const faNum = (n: number) => n.toLocaleString('fa-IR');

export function CoreAnnouncementNew() {
  const { isAuthenticated } = useAuth();
  const permissions = useCorePermissions(isAuthenticated);
  const router = useRouter();
  const [title, setTitle] = React.useState('');
  const [body, setBody] = React.useState('');
  // Jalali window: {date: 'YYYY/MM/DD'|null, time: 'HH:mm'} — the API derives
  // the instant; the client never does calendar math.
  const [startDate, setStartDate] = React.useState<string | null>(null);
  const [startTime, setStartTime] = React.useState('00:00');
  const [endDate, setEndDate] = React.useState<string | null>(null);
  const [endTime, setEndTime] = React.useState('23:59');
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const [audienceMode, setAudienceMode] = React.useState<AudienceMode>('ALL');
  const [recipients, setRecipients] = React.useState<DirectoryMember[]>([]);
  const [query, setQuery] = React.useState('');
  const [results, setResults] = React.useState<DirectoryMember[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState(false);
  const [restored, setRestored] = React.useState(false);

  // Restore the autosaved draft once on mount.
  React.useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw) as {
          title?: string;
          body?: string;
          startDate?: string;
          startTime?: string;
          endDate?: string;
          endTime?: string;
        };
        if (d.title) setTitle(d.title);
        if (d.body) setBody(d.body);
        if (d.startDate) setStartDate(d.startDate);
        if (d.startTime) setStartTime(d.startTime);
        if (d.endDate) setEndDate(d.endDate);
        if (d.endTime) setEndTime(d.endTime);
        if (d.title || d.body) setRestored(true);
      }
    } catch {
      /* a malformed draft is simply ignored */
    }
  }, []);

  // Autosave the draft — debounced, honest local persistence (badge + footer hint).
  React.useEffect(() => {
    const handle = setTimeout(() => {
      try {
        if (title || body || startDate || endDate) {
          localStorage.setItem(
            DRAFT_KEY,
            JSON.stringify({ title, body, startDate, startTime, endDate, endTime })
          );
        }
      } catch {
        /* storage unavailable — autosave silently off */
      }
    }, 600);
    return () => clearTimeout(handle);
  }, [title, body, startDate, startTime, endDate, endTime]);

  // Today arrives once — the Jalali pickers need a server-derived todayKey.
  React.useEffect(() => {
    let cancelled = false;
    getCalendarToday()
      .then((day) => {
        if (!cancelled) setToday(day);
      })
      .catch(() => {
        /* picker stays disabled until today arrives */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    if (audienceMode !== 'USERS' || query.trim().length < 2) {
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) setResults([]);
      });
      return () => {
        cancelled = true;
      };
    }
    const timer = setTimeout(() => {
      setSearching(true);
      fetchDirectory({ q: query.trim(), limit: 8 })
        .then((r) => setResults(r.items))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, audienceMode]);

  const wordCount = React.useMemo(() => body.trim().split(/\s+/).filter(Boolean).length, [body]);
  // Lexicographic compare is safe: both are zero-padded YYYY/MM/DD + HH:mm.
  const invalidWindow = Boolean(
    startDate && endDate && (endDate < startDate || (endDate === startDate && endTime <= startTime))
  );
  const needsRecipients = audienceMode === 'USERS' && recipients.length === 0;
  const valid =
    title.trim().length > 0 && body.trim().length > 0 && !invalidWindow && !needsRecipients;

  if (permissions.isLoading) return <CoreLoading label="در حال بررسی دسترسی‌ها..." />;
  if (!permissions.permissions.includes('announcements.manage')) {
    return <CoreForbidden message="مجوز مدیریت اطلاعیه‌ها را ندارید." />;
  }

  const memberName = (m: DirectoryMember) =>
    [m.firstName, m.lastName].filter(Boolean).join(' ').trim() || m.email;

  async function submit(publish: boolean) {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await createAnnouncement({
        title: title.trim(),
        body: body.trim(),
        startsAtJalali: startDate,
        startsAtTime: startDate ? startTime : null,
        endsAtJalali: endDate,
        endsAtTime: endDate ? endTime : null,
        audienceMode,
        audienceUserIds: audienceMode === 'USERS' ? recipients.map((m) => m.id) : [],
      });
      if (publish) {
        await transitionAnnouncement(created.id, 'PUBLISHED', created.version);
      }
      try {
        localStorage.removeItem(DRAFT_KEY);
      } catch {
        /* ignore */
      }
      router.push('/home/announcements?management=1');
    } catch (failure) {
      setError(failure instanceof CoreApiError ? failure.message : 'ثبت اطلاعیه با خطا مواجه شد.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb + draft state */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="راهنما" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Link href="/home" className="transition hover:text-primary">
            پرتال سازمانی
          </Link>
          <ChevronLeft className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
          <Link href="/home/announcements?management=1" className="transition hover:text-primary">
            مدیریت ارتباطات
          </Link>
          <ChevronLeft className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
          <span className="font-medium text-foreground">ثبت اطلاعیه جدید</span>
        </nav>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-600 dark:text-amber-400">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
          پیش‌نویس ذخیره نشده
        </span>
      </div>

      {/* Page header */}
      <header className="flex flex-col justify-between gap-4 border-b border-border/70 pb-5 md:flex-row md:items-start">
        <div className="space-y-2">
          <span className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
            فرم اطلاع‌رسانی شرکتی
          </span>
          <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            ارسال اطلاعیه جدید به پرسنل
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            اطلاعیه‌های منتشرشده در پیشخوان اصلی کارکنان و کارتابل اعضا با اولویت تعیین‌شده نمایش
            داده خواهند شد.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setPreview((v) => !v)}
            aria-pressed={preview}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground shadow-sm transition hover:bg-secondary sm:text-sm"
          >
            {preview ? (
              <EyeOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Eye className="h-4 w-4" aria-hidden="true" />
            )}
            {preview ? 'بستن پیش‌نمایش' : 'پیش‌نمایش زنده'}
          </button>
        </div>
      </header>

      {/* Live preview — renders exactly what the form holds, nothing fabricated */}
      {preview && (
        <section
          aria-label="پیش‌نمایش اطلاعیه"
          className="core-card rounded-2xl border border-primary/30 bg-primary/5 p-5"
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-bold text-emerald-600 dark:text-emerald-400">
              منتشرشده
            </span>
            <span className="rounded-md border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
              مخاطب: {audienceMode === 'ALL' ? 'همهٔ کارکنان' : `${faNum(recipients.length)} نفر`}
            </span>
          </div>
          <h2 className="mt-3 break-words text-base font-bold text-foreground">
            {title || 'بدون عنوان'}
          </h2>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-foreground/80">
            {body || 'متن اطلاعیه این‌جا نمایش داده می‌شود.'}
          </p>
        </section>
      )}

      {/* Main form card */}
      <section className="core-card space-y-5 rounded-2xl border border-border p-4 sm:p-6">
        {/* Title */}
        <label className="block space-y-2">
          <span className="flex items-center justify-between text-sm">
            <span className="font-semibold text-foreground">
              عنوان اطلاعیه <span className="text-destructive">*</span>
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {faNum(title.length)} / {faNum(MAX_TITLE)} حرف
            </span>
          </span>
          <input
            type="text"
            value={title}
            maxLength={MAX_TITLE}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="مثال: تغییر ساعات کاری در روزهای پنجشنبه و شرایط حضور کارکنان..."
            className="w-full rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-foreground transition placeholder:text-muted-foreground/70 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </label>

        {/* Body */}
        <div className="space-y-2">
          <span className="block text-sm font-semibold text-foreground">
            متن اطلاعیه <span className="text-destructive">*</span>
          </span>
          <div className="overflow-hidden rounded-xl border border-border">
            <textarea
              required
              maxLength={MAX_BODY}
              rows={7}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="متن کامل بخشنامه یا اطلاعیه را با جزئیات وارد فرمایید..."
              className="w-full resize-y bg-card px-4 py-3 text-sm leading-relaxed text-foreground transition placeholder:text-muted-foreground/70 focus:outline-none"
            />
            <div className="flex items-center justify-between border-t border-border/60 bg-secondary/30 px-4 py-2 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                ذخیره‌سازی خودکار در پیش‌نویس فعال است
                {restored && ' — پیش‌نویس قبلی بازیابی شد'}
              </span>
              <span>تعداد واژه‌ها: {faNum(wordCount)}</span>
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Audience card */}
        <section className="core-card space-y-4 rounded-2xl border border-border p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
              <Users className="h-4 w-4 text-primary" aria-hidden="true" />
              مخاطبان اطلاعیه
            </h3>
            <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
              تعیین دامنهٔ دسترسی پیام
            </span>
          </div>
          <div className="flex gap-2" role="radiogroup" aria-label="انتخاب مخاطب">
            {(
              [
                { value: 'ALL', label: 'کل سازمان' },
                { value: 'USERS', label: 'افراد مشخص' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setAudienceMode(option.value)}
                aria-pressed={audienceMode === option.value}
                className={cn(
                  'flex-1 rounded-xl border px-4 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  audienceMode === option.value
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground'
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          {audienceMode === 'ALL' && (
            <p className="rounded-xl border border-dashed border-border bg-secondary/30 px-4 py-3 text-xs text-muted-foreground">
              اطلاعیه برای همهٔ پرسنل سازمان منتشر می‌شود.
            </p>
          )}
          {audienceMode === 'USERS' && (
            <div className="space-y-3">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="جست‌وجوی نام یا ایمیل کارمند..."
                aria-label="جست‌وجوی کارمند"
                className="w-full rounded-xl border border-border bg-card px-4 py-2 text-xs text-foreground transition placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              />
              {searching && <p className="text-xs text-muted-foreground">در حال جست‌وجو...</p>}
              {results.length > 0 && (
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {results.map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        onClick={() => {
                          if (!recipients.some((s) => s.id === m.id))
                            setRecipients([...recipients, m]);
                          setQuery('');
                          setResults([]);
                        }}
                        className="flex w-full items-center justify-between px-3 py-2 text-xs transition hover:bg-secondary"
                      >
                        <span className="font-medium text-foreground">{memberName(m)}</span>
                        <span className="text-muted-foreground">{m.email}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {recipients.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {recipients.map((m) => (
                    <span
                      key={m.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs text-primary"
                    >
                      {memberName(m)}
                      <button
                        type="button"
                        onClick={() => setRecipients(recipients.filter((s) => s.id !== m.id))}
                        aria-label={`حذف ${memberName(m)}`}
                        className="rounded-full p-0.5 transition hover:bg-primary/20"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {needsRecipients && (
                <p role="alert" className="text-xs text-destructive">
                  حداقل یک مخاطب انتخاب کنید.
                </p>
              )}
            </div>
          )}
        </section>

        {/* Time window card */}
        <section className="core-card space-y-4 rounded-2xl border border-border p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
              <CalendarClock className="h-4 w-4 text-primary" aria-hidden="true" />
              بازهٔ زمانی نمایش اطلاعیه
            </h3>
            <span className="rounded-md bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">
              اختیاری
            </span>
          </div>
          <JalaliDateTimeField
            label="شروع نمایش (اختیاری، زمان محلی ایران)"
            today={today}
            date={startDate}
            time={startTime}
            onDate={setStartDate}
            onTime={setStartTime}
            testId="announcement-start-field"
          />
          <JalaliDateTimeField
            label="پایان نمایش (اختیاری، زمان محلی ایران)"
            today={today}
            date={endDate}
            time={endTime}
            onDate={setEndDate}
            onTime={setEndTime}
            testId="announcement-end-field"
          />
          {invalidWindow && (
            <p role="alert" className="text-xs text-destructive">
              پایان نمایش باید بعد از شروع باشد.
            </p>
          )}
          <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden="true" />
            در صورت خالی گذاشتن، اطلاعیه تا غیرفعال‌سازی دستی در کارتابل خواهد ماند.
          </p>
        </section>
      </div>

      {/* Footer actions */}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <footer className="flex flex-col items-center justify-between gap-4 border-t border-border/60 pt-5 sm:flex-row">
        <p className="order-2 flex items-center gap-1.5 text-[11px] text-muted-foreground sm:order-1">
          <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          آمادهٔ انتشار سراسری پس از تأیید نهایی
        </p>
        <div className="order-1 flex flex-wrap items-center gap-2.5 sm:order-2">
          <button
            type="button"
            onClick={() => router.push('/home/announcements?management=1')}
            disabled={busy}
            className="rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground transition hover:bg-secondary disabled:opacity-50 sm:text-sm"
          >
            انصراف
          </button>
          <button
            type="button"
            onClick={() => void submit(false)}
            disabled={!valid || busy}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-4 py-2 text-xs font-semibold text-foreground transition hover:bg-secondary/70 disabled:pointer-events-none disabled:opacity-50 sm:text-sm"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            ذخیره پیش‌نویس
          </button>
          <button
            type="button"
            onClick={() => void submit(true)}
            disabled={!valid || busy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-md transition hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 sm:text-sm"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            {busy ? 'در حال ثبت...' : 'انتشار رسمی اطلاعیه'}
          </button>
        </div>
      </footer>
    </div>
  );
}

/** Display label for a Jalali date key: «۱۸ آبان ۱۴۰۵». */
function jalaliLabel(date: string): string {
  const parts = parseDateKey(date);
  if (!parts) return date;
  return `${toPersianDigits(parts.jd)} ${JALALI_MONTHS[parts.jm - 1]} ${toPersianDigits(parts.jy)}`;
}

/**
 * Jalali date + Tehran wall-time field: a trigger button that opens the shared
 * CoreJalaliDatePicker (server-derived month grid) plus hour/minute selects.
 * Time defaults come from the parent ('00:00' start / '23:59' end).
 */
function JalaliDateTimeField({
  label,
  today,
  date,
  time,
  onDate,
  onTime,
  testId,
}: {
  label: string;
  today: CalendarDay | null;
  date: string | null;
  time: string;
  onDate: (date: string | null) => void;
  onTime: (time: string) => void;
  testId: string;
}) {
  const [open, setOpen] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const todayParts = today ? parseDateKey(today.date) : null;
  const selectedParts = date ? parseDateKey(date) : null;
  const initialMonth = selectedParts
    ? { jy: selectedParts.jy, jm: selectedParts.jm }
    : todayParts
      ? { jy: todayParts.jy, jm: todayParts.jm }
      : null;
  const [hour, minute] = time.split(':');

  return (
    <div className="space-y-2" ref={wrapRef}>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={!today}
          aria-expanded={open}
          data-testid={testId}
          className="flex w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-2 text-sm text-foreground transition focus:border-primary focus:outline-none disabled:opacity-60"
        >
          <span className={cn(!date && 'text-muted-foreground')}>
            {date ? `${jalaliLabel(date)} — ساعت ${toPersianDigits(time)}` : 'انتخاب تاریخ...'}
          </span>
          <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
        {open && todayParts && initialMonth && today && (
          <div className="absolute end-0 top-full z-40 mt-2 w-[min(20rem,calc(100vw-3rem))] rounded-2xl border border-border bg-popover shadow-elevated">
            <CoreJalaliDatePicker
              value={date}
              onSelect={(picked) => {
                onDate(picked);
              }}
              initialMonth={initialMonth}
              todayKey={today.date}
            />
            <div className="flex items-center gap-2 border-t border-border/60 px-3 pb-3 pt-1">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                ساعت
                <select
                  dir="ltr"
                  value={hour}
                  onChange={(e) => onTime(`${e.target.value}:${minute}`)}
                  aria-label="ساعت"
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground"
                >
                  {Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')).map((h) => (
                    <option key={h} value={h}>
                      {toPersianDigits(h)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                دقیقه
                <select
                  dir="ltr"
                  value={minute}
                  onChange={(e) => onTime(`${hour}:${e.target.value}`)}
                  aria-label="دقیقه"
                  className="rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground"
                >
                  {['00', '15', '30', '45'].map((m) => (
                    <option key={m} value={m}>
                      {toPersianDigits(m)}
                    </option>
                  ))}
                  {['00', '15', '30', '45'].includes(minute) ? null : (
                    <option value={minute}>{toPersianDigits(minute)}</option>
                  )}
                </select>
              </label>
              {date && (
                <button
                  type="button"
                  onClick={() => {
                    onDate(null);
                    setOpen(false);
                  }}
                  className="ms-auto rounded-lg px-2 py-1 text-xs text-destructive transition hover:bg-destructive/10"
                >
                  پاک کردن
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className={cn(
                  'rounded-lg bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground',
                  !date && 'ms-auto'
                )}
              >
                تأیید
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
