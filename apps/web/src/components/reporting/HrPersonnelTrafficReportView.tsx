'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ChevronLeft,
  ChevronRight,
  Filter,
  Fingerprint,
  LogIn,
  LogOut,
  PenLine,
  Search,
  User,
  UserX,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreJalaliDatePicker } from '@/components/core/CoreJalaliDatePicker';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  getCalendarToday,
  parseDateKey,
  toPersianDigits,
  type CalendarDay,
} from '@/lib/calendar-api';
import {
  HR_ATTENDANCE_SOURCES,
  HR_PERSONNEL_TRAFFIC_PAGE_SIZE,
  fetchHrPersonnelTrafficReport,
  hrPersonnelTrafficReportExportPath,
  type HrAttendanceSource,
  type ReportingPersonnelTrafficPage,
  type ReportingPersonnelTrafficQuery,
} from '@/lib/hr-personnel-traffic-report-api';
import {
  hrAttendanceDayLabel,
  hrAttendanceSourceLabel,
  hrAttendanceSourceTone,
  hrInstantTimeLabel,
  hrWeekdayLabel,
  type HrTone,
} from '@/lib/hr-api';
import { ReportingEmptyState } from './ReportingEmptyState';
import { ReportExportButtons } from './ReportExportButtons';
import { ReportSummaryChart } from './ReportSummaryChart';
import { buildReportChartBuckets } from '@/lib/report-chart';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';

/**
 * «گزارش تردد پرسنل» — `/home/reporting/hr/personnel-traffic`, redesigned to the
 * Stitch enterprise layout: header with window chip + Excel/Word/print actions,
 * a two-column workspace (advanced filters card + the Jalali day widget), a four-
 * card KPI strip, the source-share stacked bar, and the full register table with
 * personnel cell, punch window, net presence and a details action per row.
 *
 * WHAT THE FIGURES ARE: `summary.total`, `summary.bySource` and `summary.openCount`
 * all come from the API's aggregation over the SAME authorized filter — the
 * component never counts rows itself. The open-window card reads a stored fact
 * (`clockOut IS NULL`), and the per-row "کارکرد خالص" is arithmetic on the two
 * instants of ONE row — no fabricated status, lateness or worked-hours verdict.
 * A row with no clock-out is shown «در جریان», exactly like the self-service page.
 *
 * LIVE REFRESH (Phase 6.9): a committed punch publishes `request.status_changed`
 * with `kind: 'attendance'` to the employee's CURRENT direct manager
 * (`AttendanceService.fanout`, RT-4.0) — and that manager may be sitting on THIS
 * screen. The frame is a hint and nothing more: it carries an id and a status,
 * never the punch itself. The `inbox` channel version it bumps is therefore
 * listed in the fetch effect's deps, and the whole answer is re-read through the
 * same authorized window this screen already asked with — Postgres stays the only
 * source of a row, and a punch no longer needs a manual page reload to appear.
 */

const TONE_CLASSES: Record<HrTone, string> = {
  ok: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  muted: 'border-border bg-muted text-muted-foreground',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
};

/** The source word — never colour alone. */
function SourceBadge({ source }: { source: HrAttendanceSource }) {
  return (
    <span
      data-testid={`hr-personnel-traffic-report-source-${source}`}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[hrAttendanceSourceTone(source)]}`}
    >
      {hrAttendanceSourceLabel(source)}
    </span>
  );
}

/** hh:mm between two instants of the SAME row — fact arithmetic, marked open. */
function netLabel(clockIn: string, clockOut: string | null): { label: string; open: boolean } {
  if (!clockOut) return { label: 'در جریان', open: true };
  const minutes = Math.round(
    (new Date(clockOut).getTime() - new Date(clockIn).getTime()) / 60000
  );
  if (minutes < 0) return { label: '—', open: false };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { label: `${toPersianDigits(h)} ساعت و ${toPersianDigits(m)} دقیقه`, open: false };
}

/** The validation badge a row's own facts support — no invented state. */
function rowVerification(row: { clockOut: string | null; source: HrAttendanceSource }): {
  label: string;
  tone: HrTone;
} {
  if (row.source === 'MANUAL') return { label: 'اصلاح‌شده با دلیل ثبت‌شده', tone: 'muted' };
  if (!row.clockOut) return { label: 'خروج ثبت نشده', tone: 'danger' };
  return { label: 'عادی و معتبر', tone: 'ok' };
}

type DateMode = 'day' | 'range';

interface AppliedFilters {
  dateKey: string;
  from: string;
  to: string;
  source: HrAttendanceSource | '';
  search: string;
}

const EMPTY_FILTERS: AppliedFilters = { dateKey: '', from: '', to: '', source: '', search: '' };

export function HrPersonnelTrafficReportView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  // Presentation-only gate: the SERVER enforces `hr.attendance.read` on all three
  // routes regardless — this only skips a request that cannot succeed.
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('hr.attendance.read');

  const [dateMode, setDateMode] = React.useState<DateMode>('day');
  const [dateKeyInput, setDateKeyInput] = React.useState('');
  const [fromInput, setFromInput] = React.useState('');
  const [toInput, setToInput] = React.useState('');
  const [sourceInput, setSourceInput] = React.useState<HrAttendanceSource | ''>('');
  const [searchInput, setSearchInput] = React.useState('');
  const [applied, setApplied] = React.useState<AppliedFilters>(EMPTY_FILTERS);
  const [page, setPage] = React.useState(1);

  const [data, setData] = React.useState<ReportingPersonnelTrafficPage | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Re-arms loading/cleared in the retry handler (same commit as the token
  // bump), so the fetch effect below needs no in-effect setter resets.
  const { token: reloadToken, reload } = useReloadToken(setLoading, setError);
  // A punch committed by anyone else fans `request.status_changed` out to the
  // employee's direct manager, who may be watching THIS register. The event bumps
  // the `inbox` channel; the version below is what turns that bump into a re-read
  // of the same authorized window — the frame carries no punch, so the register is
  // asked again rather than patched from the socket.
  const inboxVersion = useRealtimeVersion('inbox');
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const seededRef = React.useRef(false);

  // The SERVER's today: the report's default window AND the month the Jalali grid
  // opens on. It is never computed here — a screen that picked the day itself could
  // report on a day the server does not call today.
  React.useEffect(() => {
    let active = true;
    getCalendarToday()
      .then((day) => {
        if (active) setToday(day);
      })
      .catch(() => {
        if (active) setToday(null);
      });
    return () => {
      active = false;
    };
  }, []);

  /** Seed the default window from the server's own today — once. */
  React.useEffect(() => {
    if (seededRef.current || !today) return;
    seededRef.current = true;
    setApplied((prev) =>
      prev.dateKey || prev.from || prev.to ? prev : { ...prev, dateKey: today.date }
    );
    setDateKeyInput((prev) => (prev ? prev : today.date));
  }, [today]);

  const hasWindow = applied.dateKey !== '' || (applied.from !== '' && applied.to !== '');

  // THE query — one object the list fetch, the export path and the chart all derive
  // from: exactly ONE date shape (the two are mutually exclusive by construction, so
  // the API's 400 for sending both cannot be reached from this screen), the source and
  // the code search. Declared BEFORE the effect that reads it, so there is a single
  // unambiguous binding per render — table and file are the same question asked twice.
  // Memoized so the effect below re-runs only when one of the five query inputs
  // actually changes (`react-hooks/immutability`: a fresh object literal would
  // re-trigger on every render) — this also lets the effect depend on the query
  // object itself instead of its spread primitives.
  const reportQuery: ReportingPersonnelTrafficQuery = React.useMemo(
    () => ({
      page,
      pageSize: HR_PERSONNEL_TRAFFIC_PAGE_SIZE,
      ...(applied.dateKey ? { dateKey: applied.dateKey } : { from: applied.from, to: applied.to }),
      source: applied.source === '' ? undefined : applied.source,
      search: applied.search,
    }),
    [page, applied],
  );

  React.useEffect(() => {
    // No request before the grants are known, none without the read the route
    // demands, and NONE without a complete window: a report that rendered «۰ رکورد»
    // for a window nobody chose would be reporting a fact it does not have.
    //
    // `inboxVersion` re-runs this effect WITHOUT arming `isLoading`, so a live
    // punch refreshes the grid silently (it stays on screen and is replaced when
    // the API answers) — the same re-read contract the sibling registers follow.
    if (!isAuthenticated || rbac.isLoading || !canRead || !hasWindow) return;

    let active = true;

    fetchHrPersonnelTrafficReport(reportQuery)
      .then((result) => {
        if (!active) return;
        setData(result);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError('دریافت گزارش با خطا مواجه شد. لطفاً دوباره تلاش کنید.');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, hasWindow, reportQuery, reloadToken, inboxVersion]);

  // Whether a request cycle is meaningfully in flight. `isLoading` covers
  // retries (armed by the hook above, settled by the fetch effect); the
  // derived term covers the FIRST load, where no handler ever arms it: once
  // the gate — including this view's INCOMPLETE-WINDOW condition — has settled
  // and neither data nor error has arrived yet, the view is by definition
  // waiting for its first response. The `hasWindow` term matters: a windowless
  // mount must show the window prompt, never a skeleton (the spec pins that
  // no request is made and no fake «۰ رکورد» is rendered for it). This
  // replaces the previous in-effect `setLoading(true)` reset
  // (`react-hooks/set-state-in-effect`): the effect body now only settles.
  const gateSettled = isAuthenticated && !rbac.isLoading && canRead && hasWindow;
  const busy = isLoading || (gateSettled && data === null && error === null);
  const items = data?.items ?? [];
  const summary = data?.summary;

  const sourceOptions = React.useMemo(
    () => [
      { value: '', label: 'همه منابع' },
      ...HR_ATTENDANCE_SOURCES.map((source) => ({
        value: source,
        label: hrAttendanceSourceLabel(source),
      })),
    ],
    []
  );

  /**
   * Switching the SHAPE of the date slot clears the other shape, because the contract
   * refuses `dateKey` together with `from`/`to`. Request-shape bookkeeping rather than
   * a business rule: the screen is choosing which of the API's two BOUNDED filters it
   * is asking with, and it makes that choice visible instead of hiding it.
   */
  const handleDateMode = (next: DateMode) => {
    setDateMode(next);
    if (next === 'day') {
      setFromInput('');
      setToInput('');
    } else {
      setDateKeyInput('');
    }
  };

  /** The month the Jalali picker opens on: the chosen day, else the SERVER's today. */
  const pickerInitialMonth = React.useMemo(() => {
    if (dateKeyInput) {
      const parsed = parseDateKey(dateKeyInput);
      if (parsed) return { jy: parsed.jy, jm: parsed.jm };
    }
    if (today) return { jy: today.jy, jm: today.jm };
    return { jy: 1405, jm: 1 };
  }, [dateKeyInput, today]);

  /** The bound THIS screen sent — a fact about the request, not a derived metric. */
  const windowLabel = hasWindow
    ? applied.dateKey
      ? `${hrAttendanceDayLabel(applied.dateKey)} (شمسی)`
      : `${applied.from} تا ${applied.to} (میلادی)`
    : '';

  let windowPrompt = 'برای اجرای گزارش یک روز شمسی انتخاب کنید.';
  if (dateMode === 'range') {
    windowPrompt = 'برای اجرای گزارش هر دو تاریخ «از» و «تا» را انتخاب کنید.';
  }

  const deviceCount = summary?.bySource.DEVICE ?? 0;
  const manualCount = summary?.bySource.MANUAL ?? 0;
  const sourceTotal = Math.max(1, deviceCount + manualCount);

  const selectSource = (next: HrAttendanceSource | '') => {
    setSourceInput(next);
    setApplied((prev) => ({ ...prev, source: next }));
    setPage(1);
  };

  if (isAuthenticated && enforcePermissions && !canRead) {
    return (
      <div data-testid="hr-personnel-traffic-report-view">
        <CoreForbidden />
      </div>
    );
  }

  return (
    <div data-testid="hr-personnel-traffic-report-view" className="space-y-5">
      {/* -----------------------------------------------------------------
          HEADER — the report's own identity, its live window chip and the
          export/print actions. The two file actions are the same
          ReportExportButtons the whole reporting section uses.
      ------------------------------------------------------------------ */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xl font-bold text-foreground sm:text-2xl">گزارش تردد پرسنل</h3>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />
              برخط با ثبت‌های حضور و غیاب
            </span>
          </div>
          <p className="max-w-2xl text-sm leading-7 text-muted-foreground">
            فضای کاری گزارش‌های سازمان شما — رکورد‌های ثبت‌شده ورود و خروج پرسنل در دفتر
            حضور و غیاب، همراه با منبع ثبت و وضعیت پنجرهٔ تردد — خواندنی و بدون اثر؛
            هیچ ثبت یا اصلاحی در دفتر ایجاد نمی‌کند.
          </p>
          {hasWindow && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-0.5 text-[11px] font-medium text-primary"
              data-testid="hr-personnel-traffic-report-window"
            >
              بازه پرس‌وجو: {windowLabel}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ReportExportButtons
            testIdPrefix="hr-personnel-traffic-report"
            buildPath={(format) => hrPersonnelTrafficReportExportPath(reportQuery, format)}
          />
        </div>
      </div>

      {/* -----------------------------------------------------------------
          WORKSPACE ROW — the Stitch split: advanced-filters card on the right
          (first in RTL), the Jalali day widget on the left.
      ------------------------------------------------------------------ */}
      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <section
          className="core-card p-4 sm:p-5"
          data-testid="hr-personnel-traffic-report-filters"
        >
          <div className="mb-4 flex items-center gap-2">
            <Filter className="h-4 w-4 text-primary" aria-hidden="true" />
            <h4 className="text-sm font-semibold text-foreground">فیلتر‌های پیشرفته گزارش تردد</h4>
          </div>
          <form
            role="search"
            aria-label="فیلتر‌های گزارش تردد پرسنل"
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              setApplied({
                dateKey: dateMode === 'day' ? dateKeyInput : '',
                from: dateMode === 'range' ? fromInput : '',
                to: dateMode === 'range' ? toInput : '',
                source: sourceInput,
                search: searchInput.trim(),
              });
              setPage(1);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="hr-personnel-traffic-report-date-mode"
                  className="text-xs text-muted-foreground"
                >
                  بازه زمانی گزارش
                </label>
                <select
                  id="hr-personnel-traffic-report-date-mode"
                  data-testid="hr-personnel-traffic-report-date-mode"
                  value={dateMode}
                  disabled={busy}
                  onChange={(event) => handleDateMode(event.target.value as DateMode)}
                  className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                >
                  <option value="day">یک روز خاص (شمسی)</option>
                  <option value="range">بازه میلادی (از/تا)</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="hr-personnel-traffic-report-source"
                  className="text-xs text-muted-foreground"
                >
                  منبع ثبت تردد
                </label>
                <select
                  id="hr-personnel-traffic-report-source"
                  data-testid="hr-personnel-traffic-report-source-filter"
                  value={sourceInput}
                  disabled={busy}
                  onChange={(event) => setSourceInput(event.target.value as HrAttendanceSource | '')}
                  className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                >
                  {sourceOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              {dateMode === 'range' ? (
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="hr-personnel-traffic-report-from"
                    className="text-xs text-muted-foreground"
                  >
                    بازه (از — تا)
                  </label>
                  <div className="flex items-center gap-2">
                    <JalaliDateInput
                      id="hr-personnel-traffic-report-from"
                      data-testid="hr-personnel-traffic-report-from"
                      value={fromInput}
                      disabled={busy}
                      onChange={(event) => setFromInput(event.target.value)}
                      className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                    />
                    <JalaliDateInput
                      id="hr-personnel-traffic-report-to"
                      data-testid="hr-personnel-traffic-report-to"
                      value={toInput}
                      disabled={busy}
                      onChange={(event) => setToInput(event.target.value)}
                      className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground" id="hr-personnel-traffic-report-day">
                    روز انتخاب‌شده (شمسی)
                  </span>
                  <div className="flex h-10 items-center rounded-xl border border-border bg-background px-3">
                    <span
                      className="text-sm tabular-nums text-foreground"
                      data-testid="hr-personnel-traffic-report-day-value"
                    >
                      {dateKeyInput ? hrAttendanceDayLabel(dateKeyInput) : 'از تقویم انتخاب کنید'}
                    </span>
                    <span className="sr-only" data-testid="hr-personnel-traffic-report-day-raw">
                      {dateKeyInput}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                id="hr-personnel-traffic-report-search"
                type="search"
                data-testid="hr-personnel-traffic-report-search-input"
                value={searchInput}
                disabled={busy}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="جستجوی هوشمند در لاگ‌ها: نام کارمند، کد پرسنلی (مثال: E-1001) یا شماره کارت تردد..."
                className="h-11 w-full rounded-xl border border-border bg-background pr-10 pl-3 text-sm text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                data-testid="hr-personnel-traffic-report-apply-filters"
                disabled={busy}
                className="h-10 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
              >
                اعمال فیلتر‌ها
              </button>
              {hasWindow || sourceInput !== '' || searchInput !== '' ? (
                <button
                  type="button"
                  data-testid="hr-personnel-traffic-report-clear-filters"
                  disabled={busy}
                  onClick={() => {
                    setDateKeyInput(today ? today.date : '');
                    setFromInput('');
                    setToInput('');
                    setSourceInput('');
                    setSearchInput('');
                    setDateMode('day');
                    setApplied(today ? { ...EMPTY_FILTERS, dateKey: today.date } : EMPTY_FILTERS);
                    setPage(1);
                  }}
                  className="h-10 rounded-xl border border-border px-4 text-sm text-foreground transition hover:bg-secondary disabled:opacity-50"
                >
                  پاک‌کردن فیلتر‌ها
                </button>
              ) : null}
            </div>
          </form>
        </section>

        {/* The Jalali day widget — the same trusted picker, now visible as its
            own calendar card like the reference. In range mode it is replaced by
            a compact hint since day picking does not apply. */}
        <section className="core-card p-4" data-testid="hr-personnel-traffic-report-day-picker">
          {dateMode === 'day' && today ? (
            <CoreJalaliDatePicker
              value={dateKeyInput || null}
              onSelect={(date) => {
                setDateKeyInput(date);
                setApplied((prev) => ({ ...prev, dateKey: date, from: '', to: '' }));
                setPage(1);
              }}
              initialMonth={pickerInitialMonth}
              todayKey={today.date}
            />
          ) : (
            <div className="flex h-full min-h-40 flex-col items-center justify-center gap-2 text-center">
              <p className="text-sm text-muted-foreground">{windowPrompt}</p>
            </div>
          )}
        </section>
      </div>

      {/* -----------------------------------------------------------------
          KPI STRIP — the Stitch four cards, every figure from `summary`.
      ------------------------------------------------------------------ */}
      {summary ? (
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="شاخص‌های تردد">
          <div className="core-card p-4">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <LogIn className="h-4 w-4 text-primary" aria-hidden="true" />
              کل رکورد‌های تردد
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-foreground">
              {toPersianDigits(summary.total)}
              <span className="mr-1 text-xs font-normal text-muted-foreground">مورد در این بازه</span>
            </div>
          </div>
          <div className="core-card p-4">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <Fingerprint className="h-4 w-4 text-emerald-500" aria-hidden="true" />
              تردد ثبت‌شده از دستگاه
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-foreground">
              {toPersianDigits(deviceCount)}
              <span className="mr-1 text-xs font-normal text-muted-foreground">رکورد</span>
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">ثبت خودکار از درگاه ورود</p>
          </div>
          <div className="core-card p-4">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <PenLine className="h-4 w-4 text-sky-500" aria-hidden="true" />
              اصلاح دستی مسئولان
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-foreground">
              {toPersianDigits(manualCount)}
              <span className="mr-1 text-xs font-normal text-muted-foreground">رکورد</span>
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">ثبت‌شده با دلیل اصلاح</p>
          </div>
          <div className="core-card p-4">
            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <UserX className="h-4 w-4 text-destructive" aria-hidden="true" />
              روز‌های تردد ناتمام
            </div>
            <div className="mt-2 text-2xl font-bold tabular-nums text-destructive">
              {toPersianDigits(summary.openCount)}
              <span className="mr-1 text-xs font-normal text-muted-foreground">رکورد بدون خروج</span>
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">ساعت خروج ثبت نشده است</p>
          </div>
        </section>
      ) : busy ? (
        <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="core-card h-24 animate-pulse p-4" />
          ))}
        </div>
      ) : null}

      {/* SOURCE SHARE — the Stitch stacked bar + the summary chips that ARE the
          source filter. The bar reads the same summary as the chips. */}
      {summary ? (
        <section
          className="core-card p-4 sm:p-5"
          data-testid="hr-personnel-traffic-report-summary"
          aria-label="خلاصه منابع ثبت تردد"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">نسبت منبع ثبت تردد‌ها در روز انتخابی</span>
            <span className="text-muted-foreground tabular-nums">
              {toPersianDigits(deviceCount)} دستگاه / {toPersianDigits(manualCount)} دستی
            </span>
          </div>
          <div className="mb-3 flex h-3 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-3 bg-emerald-500/80 transition-all"
              style={{ width: `${(deviceCount / sourceTotal) * 100}%` }}
              aria-hidden="true"
            />
            <div
              className="h-3 bg-sky-500/70 transition-all"
              style={{ width: `${(manualCount / sourceTotal) * 100}%` }}
              aria-hidden="true"
            />
          </div>
          <ul className="flex flex-wrap gap-2">
            <li>
              <button
                type="button"
                data-testid="hr-personnel-traffic-report-summary-all"
                aria-pressed={applied.source === ''}
                disabled={busy}
                onClick={() => selectSource('')}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition disabled:opacity-60 ${
                  applied.source === ''
                    ? 'border-primary/50 bg-primary/10 font-medium text-primary'
                    : 'border-border bg-background text-foreground hover:bg-secondary'
                }`}
              >
                همه لاگ‌ها
                <span
                  className="tabular-nums"
                  data-testid="hr-personnel-traffic-report-summary-all-count"
                >
                  {toPersianDigits(summary.total)}
                </span>
              </button>
            </li>
            {HR_ATTENDANCE_SOURCES.map((source) => (
              <li key={source}>
                <button
                  type="button"
                  data-testid={`hr-personnel-traffic-report-summary-source-${source}`}
                  aria-pressed={applied.source === source}
                  disabled={busy}
                  onClick={() => selectSource(applied.source === source ? '' : source)}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition disabled:opacity-60 ${
                    applied.source === source
                      ? 'border-primary/50 bg-primary/10 font-medium text-primary'
                      : 'border-border bg-background text-foreground hover:bg-secondary'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${source === 'DEVICE' ? 'bg-emerald-500' : 'bg-sky-500'}`}
                    aria-hidden="true"
                  />
                  {hrAttendanceSourceLabel(source)}
                  <span
                    className="tabular-nums"
                    data-testid={`hr-personnel-traffic-report-summary-count-${source}`}
                  >
                    {toPersianDigits(summary.bySource[source] ?? 0)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : !busy && !hasWindow ? (
        <section className="core-card p-4" data-testid="hr-personnel-traffic-report-summary">
          <p
            className="text-sm text-muted-foreground"
            data-testid="hr-personnel-traffic-report-summary-prompt"
          >
            {windowPrompt}
          </p>
        </section>
      ) : null}

      {summary && summary.total > 0 ? (
        <ReportSummaryChart
          title="توزیع منبع ثبت"
          testId="hr-personnel-traffic-report"
          buckets={buildReportChartBuckets(summary.bySource, HR_ATTENDANCE_SOURCES, (source) =>
            hrAttendanceSourceLabel(source as HrAttendanceSource)
          )}
        />
      ) : null}

      {error && (
        <div data-testid="hr-personnel-traffic-report-error">
          <CoreError message={error} onRetry={reload} />
        </div>
      )}

      {/* -----------------------------------------------------------------
          REGISTER TABLE — the Stitch ledger: personnel cell, day + weekday,
          punch window with arrows, net presence, source, verification and the
          row's details action.
      ------------------------------------------------------------------ */}
      {busy && items.length === 0 && hasWindow ? (
        <section
          className="core-card p-4 sm:p-6"
          data-testid="hr-personnel-traffic-report-loading"
          aria-busy="true"
        >
          <CoreLoading label="در حال بار‌گذاری گزارش…" lines={5} />
        </section>
      ) : !hasWindow && items.length === 0 ? (
        <section
          className="core-card p-4 sm:p-6"
          data-testid="hr-personnel-traffic-report-table-card"
        >
          <ReportingEmptyState message={windowPrompt} testId="hr-personnel-traffic-report-prompt" />
        </section>
      ) : items.length === 0 && !error ? (
        <section
          className="core-card p-4 sm:p-6"
          data-testid="hr-personnel-traffic-report-table-card"
        >
          <ReportingEmptyState
            message="برای این فیلتر‌ها رکوردی پیدا نشد."
            testId="hr-personnel-traffic-report-empty"
          />
        </section>
      ) : items.length > 0 ? (
        <section className="core-card overflow-hidden p-0" data-testid="hr-personnel-traffic-report-table">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div>
              <h4 className="text-sm font-semibold text-foreground">دفتر لاگ رکورد‌های تردد</h4>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                نمایش جزئیات خام و محاسبه‌شده تردد {hasWindow ? `— ${windowLabel}` : ''}
              </p>
            </div>
            <span className="text-[11px] text-muted-foreground">مرتب‌سازی بر اساس: جدیدترین ساعت تردد</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <caption className="sr-only">گزارش تردد پرسنل</caption>
              <thead>
                <tr className="border-b border-border text-right text-xs text-muted-foreground">
                  <th scope="col" className="px-4 py-3 font-medium">پرسنل و مشخصات</th>
                  <th scope="col" className="px-4 py-3 font-medium">تاریخ</th>
                  <th scope="col" className="px-4 py-3 font-medium">ساعت ورود</th>
                  <th scope="col" className="px-4 py-3 font-medium">ساعت خروج</th>
                  <th scope="col" className="hidden px-4 py-3 font-medium lg:table-cell">کارکرد خالص</th>
                  <th scope="col" className="px-4 py-3 font-medium">منبع ثبت</th>
                  <th scope="col" className="hidden px-4 py-3 font-medium md:table-cell">وضعیت اعتبار لات</th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    <span className="sr-only">عملیات</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const net = netLabel(row.clockIn, row.clockOut);
                  const verification = rowVerification(row);
                  return (
                    <tr
                      key={row.id}
                      data-testid={`hr-personnel-traffic-report-row-${row.id}`}
                      className="border-b border-border/60 transition last:border-b-0 hover:bg-secondary/30"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                            <User className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div>
                            <Link
                              href={`/home/reporting/hr/personnel-traffic/${row.id}`}
                              data-testid={`hr-personnel-traffic-report-row-link-${row.id}`}
                              className="block font-medium text-foreground underline-offset-4 hover:underline"
                            >
                              {row.employeeCode}
                            </Link>
                            <span className="text-[10px] text-muted-foreground">کد پرسنلی</span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-foreground">{hrWeekdayLabel(row.workDate)}</div>
                        <div className="text-[11px] tabular-nums text-muted-foreground">
                          {hrAttendanceDayLabel(row.dateKey)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1 tabular-nums text-foreground">
                          <LogIn className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                          {hrInstantTimeLabel(row.clockIn)}
                        </span>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-foreground">
                        {row.clockOut ? (
                          <span className="inline-flex items-center gap-1">
                            <LogOut className="h-3.5 w-3.5 text-sky-500" aria-hidden="true" />
                            {hrInstantTimeLabel(row.clockOut)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">در حال محاسبه در پایان روز کاری</span>
                        )}
                      </td>
                      <td className="hidden px-4 py-3 lg:table-cell">
                        <span
                          className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs tabular-nums ${
                            net.open
                              ? 'bg-amber-500/10 text-amber-600 dark:text-amber-300'
                              : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                          }`}
                        >
                          {net.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <SourceBadge source={row.source} />
                        {row.reason && (
                          <p className="mt-1 max-w-[13rem] text-[11px] text-muted-foreground">
                            {row.reason}
                          </p>
                        )}
                      </td>
                      <td className="hidden px-4 py-3 md:table-cell">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${TONE_CLASSES[verification.tone]}`}
                        >
                          {verification.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <Link
                          href={`/home/reporting/hr/personnel-traffic/${row.id}`}
                          data-testid={`hr-personnel-traffic-report-row-details-${row.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs text-primary transition hover:bg-secondary"
                        >
                          جزئیات و دوپین
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-xs text-muted-foreground">
            {data && (
              <span>
                نمایش {toPersianDigits((data.page - 1) * data.pageSize + 1)} تا{' '}
                {toPersianDigits(Math.min(data.page * data.pageSize, data.total))} از مجموع{' '}
                {toPersianDigits(data.total)} رکورد — تعداد سطر در صفحه: {toPersianDigits(data.pageSize)}
              </span>
            )}
            <nav
              className="flex items-center gap-2"
              data-testid="hr-personnel-traffic-report-pagination"
              aria-label="صفحه‌بندی"
            >
              <button
                type="button"
                data-testid="hr-personnel-traffic-report-pagination-prev"
                disabled={page <= 1 || busy}
                onClick={() => setPage((value) => value - 1)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-foreground transition hover:bg-secondary disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
                قبلی
              </button>
              <span
                className="inline-flex h-8 items-center rounded-lg bg-primary/15 px-3 font-medium tabular-nums text-primary"
                data-testid="hr-personnel-traffic-report-pagination-status"
              >
                صفحه {toPersianDigits(page)} از{' '}
                {toPersianDigits(Math.max(1, Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 1))))}
              </span>
              <button
                type="button"
                data-testid="hr-personnel-traffic-report-pagination-next"
                disabled={!data || page * data.pageSize >= data.total || busy}
                onClick={() => setPage((value) => value + 1)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-foreground transition hover:bg-secondary disabled:opacity-40"
              >
                بعدی
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
            </nav>
          </div>
        </section>
      ) : null}
    </div>
  );
}
