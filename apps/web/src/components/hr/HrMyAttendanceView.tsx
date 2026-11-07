'use client';

import * as React from 'react';
import {
  BarChart3,
  CalendarClock,
  Clock3,
  Paperclip,
  Download,
  FileText,
  LayoutDashboard,
  Link2Off,
  PenLine,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';
import { Button } from '@/components/ui/button';
import { Select, type SelectOption } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { csvCell } from '@/lib/csv';
import { getCalendarToday, toPersianDigits, type CalendarDay } from '@/lib/calendar-api';
import { isoFromJalali, jalaliMonthLength, todayJalali } from '@/lib/jalali';
import {
  HR_ATTENDANCE_SOURCES,
  HR_DEFAULT_PAGE_SIZE,
  fetchMyHrAttendance,
  fetchMyHrLeaveBalance,
  fetchMyHrLeaveRequests,
  submitMyHrLeaveRequest,
  uploadHrLeaveAttachment,
  hrAttendanceDayLabel,
  hrAttendanceSourceLabel,
  hrAttendanceSourceTone,
  hrInstantTimeLabel,
  hrLeavePeriodLabel,
  hrLeaveRequestStatusLabel,
  hrLeaveRequestStatusTone,
  hrWeekdayLabel,
  type HrAttendance,
  type HrAttendanceSource,
  type HrLeaveRequest,
  type HrLeaveRequestStatus,
  type HrTone,
  type HrMyAttendancePage,
  type HrMyLeaveBalance,
} from '@/lib/hr-api';
import { fetchMyMissions, type HrMissionRequest } from '@/lib/hr-mission-api';
import { HrBadge, HrCard, HrPageHeading } from './hr-ui';

/**
 * Personal attendance — `/home/hr/my-attendance`, the SELF-SERVICE surface.
 *
 * Attendance-only overview and analytics, both from `GET /hr/attendance/me`.
 * The exported HrSelfRequestsView below reuses the former self-service sections
 * in the leave/mission workspaces; it is never mounted by attendance.
 *
 * WHAT IS RENDERED — ONLY THE FACTS THE BACKEND STATES. `Attendance` keeps the
 * punch window, the Jalali day, the source and the correction reason; it stores no
 * present/late/absent verdict, and no figure on this screen invents one. The only
 * derived numbers are arithmetic on instants the same row carries (an elapsed
 * duration, a live "open until now" reading) — marked as such.
 *
 * THE SELF GRANTS, NOT THE REGISTERS. `hr.attendance.read.self`, `hr.leave.read.self`
 * and `hr.mission.read.self` are distinct entitlements; a tab whose grant the
 * account lacks renders a forbidden state rather than the tenant register.
 */

const ATTENDANCE_SELF_READ = 'hr.attendance.read.self';
const LEAVE_SELF_READ = 'hr.leave.read.self';
const MISSION_SELF_READ = 'hr.mission.read.self';

type Tab = 'overview' | 'analytics';

const TABS: Array<{ key: Tab; label: string; icon: React.ElementType }> = [
  { key: 'overview', label: 'نمای کلی و تردد روزانه', icon: LayoutDashboard },
  { key: 'analytics', label: 'تحلیل کارکرد و شاخص‌های آماری', icon: BarChart3 },
];

type Preset = 'current' | 'previous' | 'last3' | 'year' | 'all';

const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: 'current', label: 'ماه جاری' },
  { key: 'previous', label: 'ماه قبل' },
  { key: 'last3', label: 'سه ماه اخیر' },
  { key: 'year', label: 'سال جاری' },
  { key: 'all', label: 'همه' },
];

const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function jalaliMonthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('/');
  const index = Number(month) - 1;
  return index >= 0 && index < 12
    ? `${JALALI_MONTH_NAMES[index]} ${toPersianDigits(year)}`
    : monthKey;
}

interface Filters {
  from: string;
  to: string;
  source: HrAttendanceSource | '';
}

/** Gregorian bounds for a Jalali preset, via the shared calendar (never guessed here). */
function presetRange(key: Preset): { from: string; to: string } {
  const today = todayJalali();
  const todayIso = isoFromJalali(today.jy, today.jm, today.jd) ?? '';
  const bound = (jy: number, jm: number, jd: number) => isoFromJalali(jy, jm, jd) ?? '';

  switch (key) {
    case 'current':
      return { from: bound(today.jy, today.jm, 1), to: todayIso };
    case 'previous': {
      const jm = today.jm === 1 ? 12 : today.jm - 1;
      const jy = today.jm === 1 ? today.jy - 1 : today.jy;
      return { from: bound(jy, jm, 1), to: bound(jy, jm, jalaliMonthLength(jy, jm)) };
    }
    case 'last3': {
      let jm = today.jm - 2;
      let jy = today.jy;
      while (jm <= 0) {
        jm += 12;
        jy -= 1;
      }
      return { from: bound(jy, jm, 1), to: todayIso };
    }
    case 'year':
      return { from: bound(today.jy, 1, 1), to: todayIso };
    default:
      return { from: '', to: '' };
  }
}

/** `hh:mm` between two instants, Persian digits — arithmetic on the row's own facts. */
function minutesLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${toPersianDigits(h)}:${toPersianDigits(String(m).padStart(2, '0'))}`;
}

/**
 * The elapsed window of a CLOSED day — `hh:mm` between the two instants the SAME row
 * carries. An open day has no duration; it is labelled open instead of faked.
 */
function durationLabel(row: HrAttendance): { label: string; open: boolean } {
  if (!row.clockOut) return { label: 'باز', open: true };
  const minutes = Math.round(
    (new Date(row.clockOut).getTime() - new Date(row.clockIn).getTime()) / 60000
  );
  if (minutes < 0) return { label: '—', open: false };
  return { label: minutesLabel(minutes), open: false };
}

/** A row's factual state: open means the device day has no clock-out yet. */
function rowState(row: HrAttendance): { label: string; tone: 'ok' | 'muted' } {
  if (row.source === 'MANUAL') return { label: 'اصلاح‌شده', tone: 'muted' };
  if (!row.clockOut) return { label: 'در جریان', tone: 'muted' };
  return { label: 'ثبت‌شده', tone: 'ok' };
}

const SOURCE_OPTIONS: SelectOption[] = [
  { value: '', label: 'همه منابع' },
  ...HR_ATTENDANCE_SOURCES.map((source) => ({
    value: source,
    label: hrAttendanceSourceLabel(source),
  })),
];

/** The ticking clock of the live status card — client-side, for display only. */
function useNow(enabled: boolean): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

function clockLabel(now: Date): string {
  return toPersianDigits(
    now.toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'Asia/Tehran',
    })
  );
}

export function HrMyAttendanceView() {
  const { permissions, isLoading: isPermissionsLoading } = useCorePermissions(true);
  const canRead = permissions.includes(ATTENDANCE_SELF_READ);

  const [tab, setTab] = React.useState<Tab>('overview');
  const [preset, setPreset] = React.useState<Preset>('current');
  const [filters, setFilters] = React.useState<Filters>(() => ({
    ...presetRange('current'),
    source: '',
  }));
  const [page, setPage] = React.useState(1);

  const [items, setItems] = React.useState<HrAttendance[]>([]);
  const [total, setTotal] = React.useState(0);
  const [linked, setLinked] = React.useState<boolean | null>(null);
  const [employeeCodes, setEmployeeCodes] = React.useState<string[]>([]);
  const [todayBlock, setTodayBlock] = React.useState<HrMyAttendancePage['today']>();
  const [summary, setSummary] = React.useState<HrMyAttendancePage['summary']>();
  const [monthly, setMonthly] = React.useState<NonNullable<HrMyAttendancePage['monthly']>>([]);
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);
  const [today, setToday] = React.useState<CalendarDay | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setLoading, setError);

  /*
   * Live invalidation — Phase 7.1. `AttendanceService.fanout` publishes ONE
   * `request.status_changed` frame per live recipient when a day is recorded, closed or
   * adjusted, and THE SUBJECT'S OWN LOGIN is one of those recipients — the audience this
   * phase added (Phase 7.0's fanout addressed the direct manager only, so this table could
   * not hear anything). This table is that login's surface, so the version is a dependency
   * of the read effect below: a punch made from ANOTHER tab, another device, or by an
   * operator on this employee's behalf re-runs the AUTHORIZED self read instead of leaving
   * the screen on the older answer. The acting session's own response is already the truth,
   * so its redundant re-read of the SAME window is the price of every session converging —
   * not a second source of data, and never a reload.
   */
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    let active = true;
    getCalendarToday()
      .then((day) => {
        if (active) setToday(day);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  React.useEffect(() => {
    if (isPermissionsLoading || !canRead) return;

    let cancelled = false;
    fetchMyHrAttendance({
      from: filters.from || undefined,
      to: filters.to || undefined,
      source: filters.source || undefined,
      page,
      pageSize: HR_DEFAULT_PAGE_SIZE,
    })
      .then((result) => {
        if (cancelled) return;
        setLinked(result.linked);
        setItems(result.items);
        setTotal(result.total);
        setEmployeeCodes(result.employees.map((employee) => employee.employeeCode));
        setTodayBlock(result.today);
        setSummary(result.summary);
        setMonthly(result.monthly ?? []);
        setError(null);
        setStatus(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setError(err instanceof Error ? err.message : 'دریافت تردد با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [canRead, isPermissionsLoading, filters, page, reloadToken, inboxVersion]);

  const applyPreset = (key: Preset) => {
    setPreset(key);
    setFilters((prev) => ({ ...prev, ...presetRange(key) }));
    setPage(1);
    setLoading(true);
    setError(null);
    setStatus(null);
  };

  const applyFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
    setLoading(true);
    setError(null);
    setStatus(null);
  };

  const totalPages = Math.max(1, Math.ceil(total / HR_DEFAULT_PAGE_SIZE));

  const exportCsv = () => {
    const header = [
      'روز هفته',
      'تاریخ (شمسی)',
      'تاریخ (میلادی)',
      'پرونده',
      'ورود',
      'خروج',
      'منبع',
      'دلیل اصلاح',
    ];
    const lines = items.map((row) =>
      [
        hrWeekdayLabel(row.workDate),
        hrAttendanceDayLabel(row.dateKey),
        row.workDate,
        row.employee.employeeCode,
        hrInstantTimeLabel(row.clockIn),
        row.clockOut ? hrInstantTimeLabel(row.clockOut) : 'باز',
        hrAttendanceSourceLabel(row.source),
        row.reason ?? '',
      ]
        .map(csvCell)
        .join(',')
    );
    const blob = new Blob(['﻿' + [header.map(csvCell).join(','), ...lines].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `my-attendance-${filters.from || 'all'}_${filters.to || ''}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  if (!isPermissionsLoading && !canRead) {
    return <CoreForbidden message="دسترسی به حضور و غیاب شخصی برای حساب شما فعال نیست." />;
  }

  const todayRow = todayBlock?.rows.find((row) => row.source === 'DEVICE');
  const todayManual = todayBlock?.rows.find((row) => row.source === 'MANUAL');

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 p-4 sm:p-6" dir="rtl">
      <HrPageHeading
        title="حضور و غیاب من"
        description="پرتال تردد اختصاصی شما — فقط رکورد‌های متصل به حساب کاربری‌تان."
      />

      {/* The three Stitch tabs — same information architecture, real data. */}
      <div
        className="flex flex-wrap gap-1 border-b border-border"
        role="tablist"
        aria-label="بخش‌های حضور و غیاب من"
      >
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => setTab(item.key)}
            data-testid={`hr-my-attendance-tab-${item.key}`}
            className={cn(
              'flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition',
              tab === item.key
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:border-border hover:text-foreground'
            )}
          >
            <item.icon className="h-4 w-4" aria-hidden="true" />
            {item.label}
          </button>
        ))}
      </div>

      {linked && employeeCodes.length > 1 && (
        <p
          className="rounded-xl border border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
          data-testid="hr-my-attendance-multi-link"
        >
          به حساب شما {toPersianDigits(employeeCodes.length)} پرونده پرسنلی متصل است:{' '}
          {employeeCodes.join('، ')}
        </p>
      )}

      {isLoading ? (
        <HrCard>
          <CoreLoading label="در حال دریافت اطلاعات شما..." />
        </HrCard>
      ) : linked === false ? (
        <HrCard>
          <div
            className="flex flex-col items-center gap-3 px-6 py-10 text-center"
            data-testid="hr-my-attendance-unlinked"
          >
            <Link2Off className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">
              هیچ پروندهٔ پرسنلی به حساب کاربری شما متصل نیست.
            </p>
            <p className="max-w-md text-xs leading-6 text-muted-foreground">
              برای مشاهدهٔ تردد و مرخصی، ابتدا باید پروندهٔ منابع انسانی شما به این حساب پیوند شود؛
              با واحد منابع انسانی تماس بگیرید.
            </p>
          </div>
        </HrCard>
      ) : error ? (
        <HrCard>
          {status === 403 ? (
            <CoreForbidden message={error} />
          ) : (
            <CoreError message={error} onRetry={reload} />
          )}
        </HrCard>
      ) : (
        <>
          {tab === 'overview' && (
            <OverviewTab
              items={items}
              total={total}
              totalPages={totalPages}
              page={page}
              setPage={setPage}
              preset={preset}
              filters={filters}
              applyPreset={applyPreset}
              setPreset={setPreset}
              applyFilter={applyFilter}
              exportCsv={exportCsv}
              employeeCodes={employeeCodes}
              todayBlock={todayBlock}
              todayRow={todayRow}
              todayManual={todayManual}
              summary={summary}
              today={today}
            />
          )}
          {tab === 'analytics' && (
            <AnalyticsTab summary={summary} monthly={monthly} items={items} />
          )}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 1 — نمای کلی و تردد روزانه
// ---------------------------------------------------------------------------

function OverviewTab(props: {
  items: HrAttendance[];
  total: number;
  totalPages: number;
  page: number;
  setPage: React.Dispatch<React.SetStateAction<number>>;
  preset: Preset;
  filters: Filters;
  applyPreset: (key: Preset) => void;
  setPreset: React.Dispatch<React.SetStateAction<Preset>>;
  applyFilter: <K extends keyof Filters>(key: K, value: Filters[K]) => void;
  exportCsv: () => void;
  employeeCodes: string[];
  todayBlock: HrMyAttendancePage['today'];
  todayRow?: HrAttendance;
  todayManual?: HrAttendance;
  summary?: HrMyAttendancePage['summary'];
  today: CalendarDay | null;
}) {
  const {
    items,
    total,
    totalPages,
    page,
    setPage,
    preset,
    filters,
    applyPreset,
    setPreset,
    applyFilter,
    exportCsv,
    employeeCodes,
    todayBlock,
    todayRow,
    todayManual,
    summary,
    today,
  } = props;

  const now = useNow(true);
  const dayOpen = Boolean(todayRow && !todayRow.clockOut);
  const elapsedMinutes = todayRow
    ? Math.max(
        0,
        Math.round(
          ((todayRow.clockOut ? new Date(todayRow.clockOut).getTime() : now.getTime()) -
            new Date(todayRow.clockIn).getTime()) /
            60000
        )
      )
    : 0;

  return (
    <>
      {/* Live status card — today's punch, answered by the server. */}
      <HrCard>
        <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-4">
            <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/15 text-primary">
              <Clock3 className="h-6 w-6" aria-hidden="true" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className="font-mono text-2xl font-bold tabular-nums text-foreground"
                  dir="ltr"
                >
                  {clockLabel(now)}
                </span>
                {todayRow ? (
                  dayOpen ? (
                    <HrBadge tone="ok">حاضر — روز باز</HrBadge>
                  ) : (
                    <HrBadge tone="muted">روز بسته شد</HrBadge>
                  )
                ) : (
                  <HrBadge tone="muted">امروز ثبتی ندارد</HrBadge>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {todayBlock?.dateKey
                  ? `امروز ${toPersianDigits(todayBlock.dateKey)}`
                  : today
                    ? `امروز ${toPersianDigits(today.date)}`
                    : ''}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3 text-center sm:gap-6">
            <div>
              <div className="text-xs text-muted-foreground">ورود ثبت‌شده</div>
              <div
                className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-foreground"
                data-testid="hr-my-att-today-in"
              >
                {todayRow ? hrInstantTimeLabel(todayRow.clockIn) : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">خروج ثبت‌شده</div>
              <div
                className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-foreground"
                data-testid="hr-my-att-today-out"
              >
                {todayRow?.clockOut
                  ? hrInstantTimeLabel(todayRow.clockOut)
                  : dayOpen
                    ? 'در جریان'
                    : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-muted-foreground">
                {dayOpen ? 'مدت حضور تا این لحظه' : 'مدت حضور'}
              </div>
              <div
                className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-primary"
                data-testid="hr-my-att-today-elapsed"
              >
                {todayRow ? minutesLabel(elapsedMinutes) : '—'}
              </div>
            </div>
          </div>
        </div>
        {todayManual && (
          <div className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">
            اصلاح دستی امروز: ورود {hrInstantTimeLabel(todayManual.clockIn)}
            {todayManual.clockOut ? `، خروج ${hrInstantTimeLabel(todayManual.clockOut)}` : ''}
            {todayManual.reason ? ` — ${todayManual.reason}` : ''}
          </div>
        )}
      </HrCard>

      {/* KPI strip — the SERVER's summary over the filtered scope, not this page. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <CalendarClock className="h-4 w-4" aria-hidden="true" />
            روز‌های ثبت‌شده (این بازه)
          </div>
          <div className="mt-2 text-2xl font-bold text-foreground" data-testid="hr-my-att-total">
            {toPersianDigits(summary?.recordedDays ?? total)}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <Clock3 className="h-4 w-4" aria-hidden="true" />
            مجموع کارکرد بسته
          </div>
          <div
            className="mt-2 font-mono text-2xl font-bold tabular-nums text-foreground"
            data-testid="hr-my-att-worked"
          >
            {summary ? `${minutesLabel(summary.totalWorkedMinutes)} ساعت` : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <Clock3 className="h-4 w-4 text-amber-500" aria-hidden="true" />
            روز‌های باز (خروج ثبت‌نشده)
          </div>
          <div className="mt-2 text-2xl font-bold text-foreground" data-testid="hr-my-att-open">
            {toPersianDigits(summary?.openDays ?? items.filter((r) => !r.clockOut).length)}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <PenLine className="h-4 w-4" aria-hidden="true" />
            اصلاح دستی (این بازه)
          </div>
          <div className="mt-2 text-2xl font-bold text-foreground" data-testid="hr-my-att-manual">
            {toPersianDigits(
              summary?.manualCorrections ?? items.filter((r) => r.source === 'MANUAL').length
            )}
          </div>
        </div>
      </div>

      {/* Filter bar */}
      <HrCard>
        <div className="flex flex-wrap items-end gap-3 p-4">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => applyPreset(item.key)}
                aria-pressed={preset === item.key}
                data-testid={`hr-my-attendance-preset-${item.key}`}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-medium transition',
                  preset === item.key
                    ? 'bg-primary/15 text-primary'
                    : 'bg-secondary/60 text-muted-foreground hover:text-foreground'
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground" htmlFor="my-att-from">
                از تاریخ
              </label>
              <JalaliDateInput
                id="my-att-from"
                value={filters.from}
                onChange={(event) => {
                  setPreset('all');
                  applyFilter('from', event.target.value);
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] text-muted-foreground" htmlFor="my-att-to">
                تا تاریخ
              </label>
              <JalaliDateInput
                id="my-att-to"
                value={filters.to}
                onChange={(event) => {
                  setPreset('all');
                  applyFilter('to', event.target.value);
                }}
              />
            </div>
            <Select
              id="my-att-source"
              name="source"
              label="منبع ثبت"
              value={filters.source}
              options={SOURCE_OPTIONS}
              onChange={(event) => applyFilter('source', event.target.value as Filters['source'])}
            />
            <Button
              type="button"
              onClick={exportCsv}
              disabled={items.length === 0}
              className="gap-1.5 bg-secondary text-foreground hover:bg-secondary/80"
              data-testid="hr-my-attendance-export"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              خروجی CSV
            </Button>
          </div>
        </div>
      </HrCard>

      {/* Daily register */}
      {items.length === 0 ? (
        <HrCard>
          <CoreEmpty message="در این بازه ترددی برای شما ثبت نشده است." />
        </HrCard>
      ) : (
        <HrCard>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-border text-[11px] text-muted-foreground">
                  <th className="px-4 py-3 text-start font-medium">روز و تاریخ</th>
                  {employeeCodes.length > 1 && (
                    <th className="px-4 py-3 text-start font-medium">پرونده</th>
                  )}
                  <th className="px-4 py-3 text-start font-medium">ساعت ورود</th>
                  <th className="px-4 py-3 text-start font-medium">ساعت خروج</th>
                  <th className="px-4 py-3 text-start font-medium">مدت حضور خالص</th>
                  <th className="px-4 py-3 text-start font-medium">منبع ثبت</th>
                  <th className="px-4 py-3 text-start font-medium">وضعیت</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const duration = durationLabel(row);
                  const state = rowState(row);
                  return (
                    <tr
                      key={row.id}
                      className="border-b border-border last:border-0"
                      data-testid={`hr-my-attendance-row-${row.id}`}
                    >
                      <td className="px-4 py-3">
                        <div className="text-foreground">
                          {hrWeekdayLabel(row.workDate)}، {hrAttendanceDayLabel(row.dateKey)}
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {row.workDate}
                        </div>
                      </td>
                      {employeeCodes.length > 1 && (
                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                          {row.employee.employeeCode}
                        </td>
                      )}
                      <td className="px-4 py-3 tabular-nums text-foreground">
                        <span title={row.clockIn}>{hrInstantTimeLabel(row.clockIn)}</span>
                      </td>
                      <td className="px-4 py-3 tabular-nums text-foreground">
                        {row.clockOut ? (
                          <span title={row.clockOut}>{hrInstantTimeLabel(row.clockOut)}</span>
                        ) : (
                          <HrBadge tone="muted">باز</HrBadge>
                        )}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-muted-foreground">
                        {duration.open ? '—' : duration.label}
                      </td>
                      <td className="px-4 py-3">
                        <HrBadge tone={hrAttendanceSourceTone(row.source)}>
                          {hrAttendanceSourceLabel(row.source)}
                        </HrBadge>
                        {row.reason && (
                          <p className="mt-1 max-w-[14rem] text-[11px] text-muted-foreground">
                            {row.reason}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <HrBadge tone={state.tone}>{state.label}</HrBadge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span>
              {toPersianDigits(total)} رکورد
              {today ? ` — امروز ${toPersianDigits(today.date)}` : ''}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                className="bg-secondary px-3 py-1.5 text-foreground hover:bg-secondary/80"
                disabled={page <= 1}
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              >
                قبلی
              </Button>
              <span>
                صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)}
              </span>
              <Button
                type="button"
                className="bg-secondary px-3 py-1.5 text-foreground hover:bg-secondary/80"
                disabled={page >= totalPages}
                onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              >
                بعدی
              </Button>
            </div>
          </div>
        </HrCard>
      )}

      {/* Context strip — the rules a reader must know, stated as guidance not data. */}
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 text-xs leading-6 text-muted-foreground">
          <p className="mb-1 font-semibold text-foreground">منبع ثبت</p>
          «دستگاه حضور و غیاب» ثبت لحظه‌ای دستگاه است؛ «اصلاح دستی» بیانیهٔ مکتوب واحد منابع انسانی
          برای همان روز است و دلیلش روی رکورد نوشته می‌شود.
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-xs leading-6 text-muted-foreground">
          <p className="mb-1 font-semibold text-foreground">روز باز</p>
          رکوردی که خروج ندارد یعنی روز هنوز بسته نشده است؛ مدت حضور آن تا لحظهٔ مشاهده محاسبه و با
          برچسب «در جریان» نشان داده می‌شود.
        </div>
        <div className="rounded-xl border border-border bg-card p-4 text-xs leading-6 text-muted-foreground">
          <p className="mb-1 font-semibold text-foreground">حریم داده</p>
          این صفحه فقط رکورد‌های متصل به حساب شما را از سرور می‌خواند و هیچ امکان ویرایش ندارد؛
          اصلاح تردد فقط از مسیر ثبت‌کنندهٔ مجاز انجام می‌شود.
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tab 2 — تحلیل کارکرد و شاخص‌های آماری
// ---------------------------------------------------------------------------

function AnalyticsTab(props: {
  summary?: HrMyAttendancePage['summary'];
  monthly: NonNullable<HrMyAttendancePage['monthly']>;
  items: HrAttendance[];
}) {
  const { summary, monthly, items } = props;
  const maxWorked = Math.max(1, ...monthly.map((m) => m.workedMinutes));
  const maxDays = Math.max(1, ...monthly.map((m) => m.days));

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-[11px] text-muted-foreground">
            میانگین حضور روزانه (روز‌های بسته)
          </div>
          <div
            className="mt-2 font-mono text-2xl font-bold tabular-nums text-foreground"
            data-testid="hr-my-att-avg"
          >
            {summary && summary.closedDays > 0
              ? `${minutesLabel(summary.avgWorkedMinutes)} ساعت`
              : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-[11px] text-muted-foreground">مجموع کارکرد این بازه</div>
          <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-primary">
            {summary ? `${minutesLabel(summary.totalWorkedMinutes)} ساعت` : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-[11px] text-muted-foreground">روز‌های بسته / باز</div>
          <div className="mt-2 text-2xl font-bold text-foreground">
            {summary
              ? `${toPersianDigits(summary.closedDays)} / ${toPersianDigits(summary.openDays)}`
              : '—'}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="text-[11px] text-muted-foreground">سهم اصلاح دستی از رکورد‌ها</div>
          <div className="mt-2 text-2xl font-bold text-foreground">
            {summary && summary.recordedDays > 0
              ? `${toPersianDigits(Math.round((summary.manualCorrections / summary.recordedDays) * 100))}٪`
              : '—'}
          </div>
        </div>
      </div>

      <HrCard>
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">روند کارکرد ماهانه</h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            مجموع دقایق حضور بسته در هر ماه شمسی — از همان بازهٔ فیلتر‌شده
          </p>
        </div>
        {monthly.length === 0 ? (
          <CoreEmpty message="در این بازه داده‌ای برای نمودار نیست." />
        ) : (
          <div className="space-y-4 p-4" data-testid="hr-my-att-monthly">
            {monthly.map((bucket) => (
              <div key={bucket.monthKey} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">
                    {jalaliMonthLabel(bucket.monthKey)}
                  </span>
                  <span className="text-muted-foreground">
                    {toPersianDigits(bucket.days)} روز —{' '}
                    <span className="font-mono tabular-nums">
                      {minutesLabel(bucket.workedMinutes)}
                    </span>{' '}
                    ساعت
                  </span>
                </div>
                <div className="flex h-3 gap-1">
                  <div
                    className="h-3 rounded-md bg-primary/80 transition-all"
                    style={{ width: `${Math.max(3, (bucket.workedMinutes / maxWorked) * 100)}%` }}
                    aria-hidden="true"
                  />
                </div>
                <div className="h-1.5 rounded-full bg-secondary">
                  <div
                    className="h-1.5 rounded-full bg-emerald-500/70 transition-all"
                    style={{ width: `${(bucket.days / maxDays) * 100}%` }}
                    aria-hidden="true"
                  />
                </div>
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">
              نوار ایندیگو: کارکرد بسته — نوار سبز نازک: تعداد روز‌های ثبت‌شدهٔ همان ماه.
            </p>
          </div>
        )}
      </HrCard>

      <HrCard>
        <div className="border-b border-border px-4 py-3">
          <h3 className="text-sm font-semibold text-foreground">آخرین تردد‌های این صفحه</h3>
        </div>
        {items.length === 0 ? (
          <CoreEmpty message="رکوردی برای نمایش نیست." />
        ) : (
          <ul className="divide-y divide-border">
            {items.slice(0, 6).map((row) => {
              const duration = durationLabel(row);
              return (
                <li key={row.id} className="flex items-center justify-between px-4 py-3 text-sm">
                  <div>
                    <span className="text-foreground">
                      {hrWeekdayLabel(row.workDate)}، {hrAttendanceDayLabel(row.dateKey)}
                    </span>
                    <span className="ms-3 text-xs text-muted-foreground">
                      {hrAttendanceSourceLabel(row.source)}
                    </span>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-muted-foreground">
                    {hrInstantTimeLabel(row.clockIn)}
                    {' ← '}
                    {row.clockOut ? hrInstantTimeLabel(row.clockOut) : 'باز'}
                    {duration.open ? '' : ` (${duration.label})`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </HrCard>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tab 3 — مدیریت و سهمیه مرخصی‌ها (و مأموریت‌ها)
// ---------------------------------------------------------------------------

// Shared self-service section, mounted only by the active workspace's My tab.
export function HrSelfRequestsView({ domain }: { domain: 'leave' | 'mission' }) {
  const { permissions, isLoading, error, reload } = useCorePermissions(true);
  if (isLoading) return <CoreLoading />;
  if (error) return <CoreError message={error} onRetry={reload} />;
  if (!permissions.includes(domain === 'leave' ? LEAVE_SELF_READ : MISSION_SELF_READ)) {
    return <CoreForbidden />;
  }
  return (
    <SelfRequestsContent
      key={domain}
      canReadLeave={domain === 'leave'}
      canReadMission={domain === 'mission'}
    />
  );
}

function SelfRequestsContent(props: { canReadLeave: boolean; canReadMission: boolean }) {
  const { canReadLeave, canReadMission } = props;
  const [linked, setLinked] = React.useState<boolean | null>(null);
  const [forbidden, setForbidden] = React.useState(false);

  const [missionItems, setMissionItems] = React.useState<HrMissionRequest[]>([]);
  const [missionLoading, setMissionLoading] = React.useState(canReadMission);
  const [missionError, setMissionError] = React.useState<string | null>(null);

  /*
   * Live invalidation — Phase 7.0. The only `request.status_changed` frames THIS section can
   * legitimately be the addressee of are the ones a DECISION publishes: `LeaveApprovalService`
   * and `MissionApprovalService` both resolve their audience from the flow's own rows, which
   * includes the REQUESTER's linked login — and this list is exactly that requester's own
   * surface. The version is therefore a dependency of the mission read below: a decision on my
   * mission re-runs the authorized self-read instead of waiting for a reload. A frame about
   * somebody else's request is never addressed to this login.
   *
   * NOTE what changed in Phase 7.1: the attendance table above DOES subscribe now.
   * `AttendanceService.fanout` was extended to address the SUBJECT'S OWN LOGIN alongside the
   * direct manager, so a punch reaches this employee's own sessions too — the reason the
   * personal punch register above depends on this same version.
   */
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    if (!canReadMission) return;
    let cancelled = false;
    fetchMyMissions({ pageSize: 20 })
      .then((result) => {
        if (cancelled) return;
        setLinked(result.linked);
        setMissionItems(result.items);
        setMissionLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof CoreApiError && err.status === 403) setForbidden(true);
        setMissionError(err instanceof Error ? err.message : 'دریافت مأموریت‌ها با خطا مواجه شد.');
        setMissionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canReadMission, inboxVersion]);

  const handleForbidden = React.useCallback(() => setForbidden(true), []);
  const handleLinked = React.useCallback((value: boolean) => setLinked(value), []);

  if (forbidden) return <CoreForbidden />;
  if (linked === false)
    return (
      <CoreEmpty message="هیچ پروندهٔ پرسنلی به حساب کاربری شما متصل نیست؛ با واحد منابع انسانی تماس بگیرید." />
    );

  return (
    <>
      {canReadLeave && <MyLeaveSection onLinked={handleLinked} onForbidden={handleForbidden} />}
      {canReadMission && (
        <MyMissionSection items={missionItems} loading={missionLoading} error={missionError} />
      )}
    </>
  );
}

/* ============================ مرخصی‌های من — Stitch ============================ */

const LEAVE_STATUS_FILTERS: Array<{ key: HrLeaveRequestStatus | ''; label: string; tone: HrTone }> =
  [
    { key: '', label: 'همه درخواست‌ها', tone: 'muted' },
    { key: 'APPROVED', label: 'تأیید شده', tone: 'ok' },
    { key: 'PENDING', label: 'در انتظار تأیید', tone: 'muted' },
    { key: 'CANCELLED', label: 'انصراف داده شده', tone: 'danger' },
    { key: 'REJECTED', label: 'رد شده', tone: 'danger' },
  ];

/** Deterministic accent per leave type — the Stitch colour ring, driven by the real code. */
const LEAVE_ACCENTS = [
  { dot: 'bg-blue-400', bar: 'bg-blue-500/80', ring: 'border-blue-500/30' },
  { dot: 'bg-emerald-400', bar: 'bg-emerald-500/80', ring: 'border-emerald-500/30' },
  { dot: 'bg-cyan-400', bar: 'bg-cyan-500/80', ring: 'border-cyan-500/30' },
  { dot: 'bg-lime-400', bar: 'bg-lime-500/80', ring: 'border-lime-500/30' },
  { dot: 'bg-amber-400', bar: 'bg-amber-500/80', ring: 'border-amber-500/30' },
  { dot: 'bg-rose-400', bar: 'bg-rose-500/80', ring: 'border-rose-500/30' },
];

function leaveAccent(code: string) {
  let hash = 0;
  for (const ch of code) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return LEAVE_ACCENTS[hash % LEAVE_ACCENTS.length];
}

/** Inclusive whole-day span of a request — arithmetic on its two stored dates. */
function leaveDayCount(startDate: string, endDate: string): number {
  const days =
    Math.round((new Date(endDate).getTime() - new Date(startDate).getTime()) / 86400000) + 1;
  return days > 0 ? days : 0;
}

/** `1835` → `18:35` — digits only, max 4, colon after the second. */
function maskTime(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
}

function MyLeaveSection(props: { onLinked: (linked: boolean) => void; onForbidden: () => void }) {
  const { onLinked, onForbidden } = props;
  const [items, setItems] = React.useState<HrLeaveRequest[]>([]);
  const [total, setTotal] = React.useState(0);
  const [page, setPage] = React.useState(1);
  const [statusFilter, setStatusFilter] = React.useState<HrLeaveRequestStatus | ''>('');
  const [typeFilter, setTypeFilter] = React.useState('');
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [balances, setBalances] = React.useState<HrMyLeaveBalance[]>([]);
  const [balanceLoading, setBalanceLoading] = React.useState(true);
  const [balanceError, setBalanceError] = React.useState<string | null>(null);

  /*
   * Live invalidation — Phase 7.0. A decision on one of MY leave requests is published to the
   * requester's linked login, and BOTH reads below describe that same request: the list (its
   * status) and the balances (what the decision consumed). One frame therefore re-reads both,
   * so the section can never show a fresh status beside a stale quota.
   */
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    let cancelled = false;
    fetchMyHrLeaveBalance()
      .then((result) => {
        if (cancelled) return;
        setBalances(result.balances);
        setBalanceLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof CoreApiError && err.status === 403) onForbidden();
        setBalanceError(err instanceof Error ? err.message : 'دریافت سهمیه با خطا مواجه شد.');
        setBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onForbidden, inboxVersion]);

  const query = React.useMemo(
    () => ({
      page,
      pageSize: 20,
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(typeFilter ? { leaveTypeId: typeFilter } : {}),
    }),
    [page, statusFilter, typeFilter]
  );

  React.useEffect(() => {
    let cancelled = false;
    fetchMyHrLeaveRequests(query)
      .then((result) => {
        if (cancelled) return;
        onLinked(result.linked);
        setItems(result.items);
        setTotal(result.total);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof CoreApiError && err.status === 403) onForbidden();
        setError(err instanceof Error ? err.message : 'دریافت مرخصی‌ها با خطا مواجه شد.');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query, onLinked, onForbidden, inboxVersion]);

  const selectStatus = (next: HrLeaveRequestStatus | '') => {
    setStatusFilter(next);
    setPage(1);
    setLoading(true);
  };
  const selectType = (next: string) => {
    setTypeFilter(next);
    setPage(1);
    setLoading(true);
  };

  const typeOptions = React.useMemo(
    () =>
      balances.map((b) => ({
        id: b.leaveType.id,
        label: b.leaveType.name,
        granularity: b.leaveType.granularity,
      })),
    [balances]
  );

  const [formOpen, setFormOpen] = React.useState(false);
  const [formType, setFormType] = React.useState('');
  const [formFrom, setFormFrom] = React.useState('');
  const [formTo, setFormTo] = React.useState('');
  const [formReason, setFormReason] = React.useState('');
  const [formStartTime, setFormStartTime] = React.useState('');
  const [formEndTime, setFormEndTime] = React.useState('');
  const [formFile, setFormFile] = React.useState<File | null>(null);
  const [formBusy, setFormBusy] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [formSuccess, setFormSuccess] = React.useState(false);

  const submitForm = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!formType || !formFrom || !formTo || !formReason.trim()) return;
    const selectedType = typeOptions.find((t) => t.id === formType);
    const isHourly = selectedType?.granularity === 'HOURLY';
    if (isHourly && (!formStartTime || !formEndTime)) return;
    if (isHourly && formFrom !== formTo) {
      setFormError('مرخصی ساعتی باید در همان روز باشد — تاریخ شروع و پایان یکسان انتخاب کنید.');
      return;
    }
    if (isHourly && formStartTime >= formEndTime) {
      setFormError('ساعت پایان باید بعد از ساعت شروع باشد.');
      return;
    }
    setFormBusy(true);
    setFormError(null);
    try {
      const created = await submitMyHrLeaveRequest({
        leaveTypeId: formType,
        startDate: formFrom,
        endDate: formTo,
        reason: formReason.trim(),
        ...(isHourly ? { startTime: formStartTime, endTime: formEndTime } : {}),
      });
      if (formFile && created?.id) {
        await uploadHrLeaveAttachment(created.id, formFile).catch(() => {
          setFormError('درخواست ثبت شد اما بارگذاری مدارک ناموفق بود؛ می‌توانید دوباره تلاش کنید.');
        });
      }
      setFormOpen(false);
      setFormType('');
      setFormFrom('');
      setFormTo('');
      setFormReason('');
      setFormFile(null);
      setFormStartTime('');
      setFormEndTime('');
      setFormSuccess(true);
      setLoading(true);
      fetchMyHrLeaveRequests(query)
        .then((result) => {
          setItems(result.items);
          setTotal(result.total);
          setLoading(false);
        })
        .catch(() => setLoading(false));
      fetchMyHrLeaveBalance()
        .then((result) => setBalances(result.balances))
        .catch(() => {});
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'ثبت مرخصی با خطا مواجه شد.');
    } finally {
      setFormBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="hr-my-leave-section">
      {/* Stitch header row — the request form sits beside the section title. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-foreground">مرخصی‌های من</h3>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            سهمیه و سوابق درخواست‌های خودتان — همهٔ اعداد از سیاست و دفتر واقعی.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormOpen((v) => !v);
            setFormError(null);
            setFormSuccess(false);
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition hover:opacity-90"
          data-testid="hr-my-leave-new-request-toggle"
        >
          <FileText className="h-4 w-4" aria-hidden="true" />
          {formOpen ? 'بستن فرم' : 'ثبت مرخصی جدید'}
        </button>
      </div>

      {formSuccess ? (
        <p
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-300"
          data-testid="hr-my-leave-form-success"
        >
          درخواست شما ثبت شد و برای تأیید مدیر مستقیمتان ارسال شد.
        </p>
      ) : null}

      {formOpen ? (
        <form
          onSubmit={submitForm}
          className="core-card grid gap-3 p-4 sm:grid-cols-[1fr_1fr_1fr_auto]"
          data-testid="hr-my-leave-new-form"
          aria-label="ثبت مرخصی جدید"
        >
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground" htmlFor="my-leave-type">
              نوع مرخصی
            </label>
            <select
              id="my-leave-type"
              value={formType}
              onChange={(e) => setFormType(e.target.value)}
              required
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              data-testid="hr-my-leave-new-type"
            >
              <option value="">انتخاب نوع مرخصی</option>
              {typeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground" htmlFor="my-leave-from">
              از تاریخ (شمسی)
            </label>
            <JalaliDateInput
              id="my-leave-from"
              value={formFrom}
              onChange={(e) => setFormFrom(e.target.value)}
              required
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              data-testid="hr-my-leave-new-from"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs text-muted-foreground" htmlFor="my-leave-to">
              تا تاریخ (شمسی)
            </label>
            <JalaliDateInput
              id="my-leave-to"
              value={formTo}
              onChange={(e) => setFormTo(e.target.value)}
              required
              className="h-10 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
              data-testid="hr-my-leave-new-to"
            />
          </div>
          {typeOptions.find((t) => t.id === formType)?.granularity === 'HOURLY' ? (
            <div className="sm:col-span-4 space-y-3" data-testid="hr-my-leave-hourly-times">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground" htmlFor="my-leave-start-time">
                    از ساعت <span className="text-destructive">*</span>
                  </label>
                  <div className="relative">
                    <Clock3
                      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
                      aria-hidden="true"
                    />
                    <input
                      id="my-leave-start-time"
                      type="text"
                      inputMode="numeric"
                      pattern="^([01][0-9]|2[0-3]):[0-5][0-9]$"
                      placeholder="08:00"
                      maxLength={5}
                      dir="ltr"
                      value={formStartTime}
                      onChange={(e) => setFormStartTime(maskTime(e.target.value))}
                      required
                      className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-sm text-foreground tabular-nums"
                      data-testid="hr-my-leave-new-start-time"
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-xs text-muted-foreground" htmlFor="my-leave-end-time">
                    تا ساعت <span className="text-destructive">*</span>
                  </label>
                  <div className="relative">
                    <Clock3
                      className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
                      aria-hidden="true"
                    />
                    <input
                      id="my-leave-end-time"
                      type="text"
                      inputMode="numeric"
                      pattern="^([01][0-9]|2[0-3]):[0-5][0-9]$"
                      placeholder="17:00"
                      maxLength={5}
                      dir="ltr"
                      value={formEndTime}
                      onChange={(e) => setFormEndTime(maskTime(e.target.value))}
                      required
                      className="h-10 w-full rounded-xl border border-border bg-background pr-9 pl-3 text-sm text-foreground tabular-nums"
                      data-testid="hr-my-leave-new-end-time"
                    />
                  </div>
                </div>
              </div>
              {formStartTime && formEndTime && formStartTime >= formEndTime ? (
                <div
                  className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5"
                  data-testid="hr-my-leave-hourly-invalid"
                >
                  <p className="text-xs font-medium text-destructive">
                    ساعت پایان باید بعد از ساعت شروع باشد — در حال حاضر مجموع زمان منفی است و
                    درخواست ارسال نمی‌شود.
                  </p>
                </div>
              ) : null}
              {formStartTime && formEndTime && formStartTime < formEndTime ? (
                <div
                  className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5"
                  data-testid="hr-my-leave-hourly-total"
                >
                  <Clock3 className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span className="text-xs font-medium text-foreground">
                    محاسبه مدت زمان درخواست:{' '}
                    <span className="tabular-nums font-bold text-primary">
                      {(() => {
                        const mins =
                          parseInt(formEndTime.slice(0, 2), 10) * 60 +
                          parseInt(formEndTime.slice(3), 10) -
                          (parseInt(formStartTime.slice(0, 2), 10) * 60 +
                            parseInt(formStartTime.slice(3), 10));
                        const h = Math.floor(mins / 60);
                        const m = mins % 60;
                        return m === 0
                          ? `${toPersianDigits(h)} ساعت`
                          : `${toPersianDigits(h)} ساعت و ${toPersianDigits(m)} دقیقه`;
                      })()}
                    </span>
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-1 sm:col-span-4">
            <span className="text-xs text-muted-foreground">پیوست مدارک و ضمائم (اختیاری)</span>
            <label
              htmlFor="my-leave-file"
              className={cn(
                'flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-4 transition',
                formFile
                  ? 'border-emerald-500/40 bg-emerald-500/5'
                  : 'border-border bg-background hover:border-primary/40 hover:bg-primary/5'
              )}
              data-testid="hr-my-leave-new-file-drop"
            >
              <input
                id="my-leave-file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                className="sr-only"
                onChange={(e) => setFormFile(e.target.files?.[0] ?? null)}
                data-testid="hr-my-leave-new-file"
              />
              <div className="flex items-center gap-3">
                <span
                  className={cn(
                    'flex h-10 w-10 items-center justify-center rounded-lg',
                    formFile ? 'bg-emerald-500/15 text-emerald-500' : 'bg-primary/15 text-primary'
                  )}
                >
                  <Paperclip className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-xs font-medium text-foreground">
                    {formFile ? formFile.name : 'کلیک برای انتخاب فایل یا کشیدن مدارک به این ناحیه'}
                  </p>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {formFile
                      ? `${toPersianDigits(Math.round(formFile.size / 1024))} کیلوبایت — برای تعویض کلیک کنید`
                      : 'فرمت‌های مجاز: PDF، JPG، PNG (حداکثر ۵ مگابایت)'}
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-[11px] text-muted-foreground">
                {formFile ? 'تغییر فایل' : 'انتخاب فایل'}
              </span>
            </label>
          </div>
          <div className="flex flex-col gap-1 sm:col-span-4">
            <label className="text-xs text-muted-foreground" htmlFor="my-leave-reason">
              علت و شرح درخواست
            </label>
            <textarea
              id="my-leave-reason"
              value={formReason}
              onChange={(e) => setFormReason(e.target.value)}
              required
              rows={2}
              placeholder="مثال: مرخصی استحقاقی برای سفر خانوادگی..."
              className="rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground"
              data-testid="hr-my-leave-new-reason"
            />
          </div>
          <div className="sm:col-span-4 flex items-center gap-2">
            <button
              type="submit"
              disabled={
                formBusy ||
                !formType ||
                !formFrom ||
                !formTo ||
                !formReason.trim() ||
                (typeOptions.find((t) => t.id === formType)?.granularity === 'HOURLY' &&
                  (!formStartTime || !formEndTime || formStartTime >= formEndTime))
              }
              className="h-10 rounded-xl bg-primary px-5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
              data-testid="hr-my-leave-new-submit"
            >
              {formBusy ? 'در حال ارسال...' : 'ارسال درخواست'}
            </button>
            {formError ? (
              <p className="text-xs text-destructive" data-testid="hr-my-leave-form-error">
                {formError}
              </p>
            ) : null}
          </div>
        </form>
      ) : null}

      {/* Stitch balance cards — one per governed leave kind, each with its quota bar */}
      {balanceLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="core-card h-36 animate-pulse" />
          ))}
        </div>
      ) : balanceError ? (
        <HrCard>
          <CoreError message={balanceError} />
        </HrCard>
      ) : balances.length === 0 ? (
        <HrCard>
          <CoreEmpty message="هیچ نوع مرخصی فعالی در کاتالوگ سازمان تعریف نشده است؛ سهمیه‌ای برای نمایش نیست." />
        </HrCard>
      ) : (
        <div
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
          data-testid="hr-my-leave-balances"
        >
          {balances.map((balance) => {
            const accent = leaveAccent(balance.leaveType.code);
            const dayLimit = balance.limits.find(
              (l) => l.countingBasis === 'DAY_COUNT' && l.decidable
            );
            const consumed = dayLimit?.consumed ?? 0;
            const maximum = dayLimit?.maximum ?? 0;
            const remaining = dayLimit?.remaining ?? 0;
            const pct = maximum > 0 ? Math.min(100, (consumed / maximum) * 100) : 0;
            return (
              <div
                key={`${balance.employeeId}-${balance.leaveType.id}`}
                className={`core-card border p-4 ${accent.ring}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                    {balance.leaveType.code}
                  </span>
                  <span className={`h-2.5 w-2.5 rounded-full ${accent.dot}`} aria-hidden="true" />
                </div>
                <h3 className="mt-2 text-base font-bold text-foreground">
                  {balance.leaveType.name}
                </h3>
                {!balance.governed ? (
                  <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                    سیاست منتشر‌شده‌ای این نوع را امروز پوشش نمی‌دهد — سقفی تعریف نشده است.
                  </p>
                ) : dayLimit ? (
                  <>
                    <div className="mt-3 flex items-baseline gap-1.5">
                      <span className="text-2xl font-extrabold tabular-nums text-foreground">
                        {toPersianDigits(remaining)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">روز مانده</span>
                    </div>
                    <div className={`mt-2 h-1.5 overflow-hidden rounded-full bg-secondary`}>
                      <div
                        className={`h-1.5 rounded-full transition-all ${dayLimit.exceeded ? 'bg-destructive' : accent.bar}`}
                        style={{ width: `${pct}%` }}
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-2 text-[10px] text-muted-foreground">
                      {toPersianDigits(consumed)} از {toPersianDigits(maximum)} روز مصرف شده
                      {dayLimit.exceeded ? ' — از سقف فراتر رفته' : ''}
                    </p>
                  </>
                ) : (
                  <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                    سیاست حاکم برای این نوع سقف روزانه تعریف نکرده است.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Stitch filter strip — chips ARE the server-side status filter + type select */}
      <div
        className="core-card flex flex-wrap items-center gap-2 p-3"
        data-testid="hr-my-leave-filters"
      >
        {LEAVE_STATUS_FILTERS.map((item) => (
          <button
            key={item.key || 'all'}
            type="button"
            aria-pressed={statusFilter === item.key}
            onClick={() => selectStatus(item.key)}
            data-testid={`hr-my-leave-status-${item.key || 'all'}`}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition',
              statusFilter === item.key
                ? 'border-primary/50 bg-primary/10 text-primary'
                : 'border-border bg-background text-muted-foreground hover:bg-secondary hover:text-foreground'
            )}
          >
            {item.tone === 'ok' && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
            {item.tone === 'danger' && <span className="h-1.5 w-1.5 rounded-full bg-destructive" />}
            {item.tone === 'muted' && item.key !== '' && (
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
            )}
            {item.label}
          </button>
        ))}
        <select
          aria-label="نوع مرخصی"
          data-testid="hr-my-leave-type-filter"
          value={typeFilter}
          onChange={(event) => selectType(event.target.value)}
          className="mr-auto h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground"
        >
          <option value="">همه انواع مرخصی</option>
          {typeOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {/* Stitch request table */}
      <HrCard>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <FileText className="h-4 w-4" aria-hidden="true" />
              درخواست‌های ثبت‌شده مرخصی من
            </h3>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              لیست آخرین سوابق و وضعیت گردش‌کار اداری
            </p>
          </div>
          <span className="text-[11px] text-muted-foreground">تعداد ردیف در صفحه: ۲۰</span>
        </div>
        {isLoading ? (
          <CoreLoading label="در حال دریافت درخواست‌ها..." />
        ) : error ? (
          <CoreError message={error} />
        ) : items.length === 0 ? (
          <CoreEmpty message="درخواست مرخصی‌ای با این فیلتر‌ها برای شما ثبت نشده است." />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b border-border text-[11px] text-muted-foreground">
                    <th className="px-4 py-3 text-start font-medium">نوع مرخصی</th>
                    <th className="px-4 py-3 text-start font-medium">بازه زمانی شمسی</th>
                    <th className="px-4 py-3 text-start font-medium">مدت زمان</th>
                    <th className="px-4 py-3 text-start font-medium">علت و شرح درخواست</th>
                    <th className="px-4 py-3 text-start font-medium">وضعیت گردش‌کار</th>
                    <th className="px-4 py-3 text-start font-medium">بررسی‌کننده</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((request) => {
                    const accent = leaveAccent(request.leaveType.code);
                    const days = leaveDayCount(request.startDate, request.endDate);
                    return (
                      <tr
                        key={request.id}
                        className="border-b border-border transition last:border-0 hover:bg-secondary/30"
                        data-testid={`hr-my-leave-row-${request.id}`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className={`h-2 w-2 shrink-0 rounded-full ${accent.dot}`} />
                            <div>
                              <div className="font-medium text-foreground">
                                {request.leaveType.name}
                              </div>
                              <div className="text-[10px] text-muted-foreground">
                                روزانهٔ استحقاقی
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 tabular-nums text-muted-foreground">
                          {hrLeavePeriodLabel(request.startDate, request.endDate)}
                          {request.startTime && request.endTime ? (
                            <div className="mt-0.5 text-[10px]">
                              {request.startTime} تا {request.endTime}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 tabular-nums font-medium text-foreground">
                          {request.startTime && request.endTime
                            ? `${toPersianDigits(Math.round(((new Date(`2000-01-01T${request.endTime}`).getTime() - new Date(`2000-01-01T${request.startTime}`).getTime()) / 60000) * 10) / 10 / 60)} ساعت`
                            : days > 0
                              ? `${toPersianDigits(days)} روز`
                              : '—'}
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          <p className="max-w-[14rem] truncate" title={request.reason}>
                            {request.reason}
                          </p>
                          {request.status === 'CANCELLED' && request.cancelledAt ? (
                            <p className="mt-0.5 text-[10px] text-destructive">
                              انصراف داده‌شده توسط درخواست‌کننده
                            </p>
                          ) : null}
                        </td>
                        <td className="px-4 py-3">
                          <HrBadge tone={hrLeaveRequestStatusTone(request.status)}>
                            {hrLeaveRequestStatusLabel(request.status)}
                          </HrBadge>
                        </td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">
                          {request.status === 'PENDING' ? '—' : 'مدیر مستقیم'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <span>
                نمایش {toPersianDigits(items.length)} از مجموع {toPersianDigits(total)} درخواست
                ثبت‌شده
              </span>
              {total > 20 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1 || isLoading}
                    onClick={() => setPage((v) => v - 1)}
                    className="rounded-lg border border-border px-3 py-1 transition hover:bg-secondary disabled:opacity-40"
                    data-testid="hr-my-leave-page-prev"
                  >
                    قبلی
                  </button>
                  <span className="rounded-lg bg-primary/15 px-3 py-1 font-medium tabular-nums text-primary">
                    {toPersianDigits(page)}
                  </span>
                  <button
                    type="button"
                    disabled={page * 20 >= total || isLoading}
                    onClick={() => setPage((v) => v + 1)}
                    className="rounded-lg border border-border px-3 py-1 transition hover:bg-secondary disabled:opacity-40"
                    data-testid="hr-my-leave-page-next"
                  >
                    بعدی
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </HrCard>
    </div>
  );
}

import { MyMissionSection } from './MyMissionSection';
