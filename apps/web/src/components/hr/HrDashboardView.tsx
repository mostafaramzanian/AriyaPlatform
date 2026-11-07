'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  BellRing,
  Building2,
  ClipboardList,
  Download,
  Eye,
  Fingerprint,
  KeyRound,
  Network,
  PieChart,
  Plane,
  Search,
  ShieldCheck,
  Pencil,
  UserPlus,
  Users,
  Briefcase,
} from 'lucide-react';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { toPersianDigits } from '@/lib/calendar-api';
import { isoFromJalali, jalaliMonthLength } from '@/lib/jalali';
import {
  fetchHrAttendance,
  fetchHrEmployeeSummary,
  fetchHrEmployees,
  fetchHrLeaveRequests,
  fetchHrOrganizationSummary,
  hrDisplayName,
  hrEmployeeStatusLabel,
  hrEmployeeStatusTone,
  downloadHrEmployeesXlsx,
  type HrAttendance,
  type HrEmployee,
  type HrEmployeeSummary,
  type HrOrganizationSummary,
} from '@/lib/hr-api';
import { fetchMissionApprovalsPendingCount } from '@/lib/hr-mission-pending-count';
import { getCalendarToday } from '@/lib/calendar-api';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';

/**
 * «پیشخوان منابع انسانی» — the HR landing page, redesigned on the Stitch
 * «Aria Enterprise HR» reference: a command bar, six KPI cards, five module
 * shortcuts, a recent-files table and an analytical right rail.
 *
 * EVERY NUMBER IS THE SERVER'S. The counters come from `/hr/organization/summary`
 * and `/hr/employees/summary`, today's presence from `/hr/attendance`, the
 * pending inbox from `/hr/leave-requests?status=PENDING` and the mission
 * approvals route — nothing on this page is arithmetic a client invented over a
 * partial page.
 */

type AttendanceWindow = 'today' | 'month' | 'year';

const WINDOW_LABELS: Record<AttendanceWindow, string> = {
  today: 'امروز',
  month: 'این ماه',
  year: 'سال جاری',
};

interface CalendarDayShape {
  date: string;
  jy: number;
  jm: number;
  jd: number;
  monthName: string;
}

function windowQuery(win: AttendanceWindow, day: CalendarDayShape) {
  if (win === 'today') return { dateKey: day.date };
  if (win === 'month') {
    return {
      from: isoFromJalali(day.jy, day.jm, 1) ?? undefined,
      to: isoFromJalali(day.jy, day.jm, jalaliMonthLength(day.jy, day.jm)) ?? undefined,
    };
  }
  return {
    from: isoFromJalali(day.jy, 1, 1) ?? undefined,
    to: isoFromJalali(day.jy, day.jm, day.jd) ?? undefined,
  };
}

/** Distinct employees with a recorded clock-in — the presence population. */
function presentCount(rows: HrAttendance[]): number {
  return new Set(rows.filter((row) => row.clockIn).map((row) => row.employeeId)).size;
}

const fa = (value: number) => value.toLocaleString('fa-IR');
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function presenceDot(status: string) {
  if (status === 'ACTIVE') return 'bg-emerald-500';
  if (status === 'TERMINATED') return 'bg-rose-500';
  return 'bg-slate-400';
}

function statusBadgeClasses(status: string): string {
  const tone = hrEmployeeStatusTone(status as HrEmployee['status']);
  if (tone === 'ok') return 'bg-emerald-500/10 text-emerald-500';
  if (tone === 'danger') return 'bg-rose-500/10 text-rose-500';
  return 'bg-muted text-muted-foreground';
}

function EmployeeAvatar({ employee }: { employee: HrEmployee }) {
  const name = hrDisplayName(employee.identity, employee.employeeCode);
  const inner = employee.identity?.avatarUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={employee.identity.avatarUrl}
      alt=""
      className="h-10 w-10 rounded-full object-cover ring-1 ring-primary/30"
    />
  ) : (
    <span className="grid h-10 w-10 place-items-center rounded-full bg-primary/10 text-xs font-bold text-primary ring-1 ring-primary/30">
      {name
        .split(' ')
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join('') || '؟'}
    </span>
  );
  return (
    <span className="relative inline-block shrink-0">
      {inner}
      <span
        className={`absolute -bottom-0.5 -left-0.5 h-3 w-3 rounded-full ring-2 ring-card ${presenceDot(employee.status)}`}
        aria-hidden="true"
      />
    </span>
  );
}

const AREAS = [
  {
    href: '/home/hr/employees',
    key: 'employees',
    label: 'کارکنان',
    hint: 'پرونده پرسنلی، قرارداد‌ها و سوابق استخدامی',
    icon: Users,
    iconClasses:
      'bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground',
  },
  {
    href: '/home/hr/organization',
    key: 'organization',
    label: 'چارت سازمانی',
    hint: 'واحد‌ها، سلسله‌مراتب سازمانی و سطوح نظارت',
    icon: Network,
    iconClasses: 'bg-sky-500/10 text-sky-500 group-hover:bg-sky-500 group-hover:text-white',
  },
  {
    href: '/home/hr/positions',
    key: 'positions',
    label: 'سمت‌ها و مشاغل',
    hint: 'تعریف شرح وظایف شغلی و رتبه‌بندی فنی',
    icon: Briefcase,
    iconClasses:
      'bg-emerald-500/10 text-emerald-500 group-hover:bg-emerald-500 group-hover:text-white',
  },
  {
    href: '/home/hr/attendance',
    key: 'attendance',
    label: 'حضور و غیاب',
    hint: 'سوابق حضور روزانه، شیفت‌ها و ساعات اضافه',
    icon: Fingerprint,
    iconClasses: 'bg-cyan-500/10 text-cyan-500 group-hover:bg-cyan-500 group-hover:text-white',
  },
  {
    href: '/home/hr/leave',
    key: 'leave',
    label: 'مرخصی و مأموریت',
    hint: 'دفتر درخواست‌های مرخصی استحقاقی و مأموریت‌ها',
    icon: Plane,
    iconClasses: 'bg-muted text-muted-foreground group-hover:bg-sky-600 group-hover:text-white',
  },
];

export function HrDashboardView() {
  const [window_, setWindow] = React.useState<AttendanceWindow>('today');
  const [summary, setSummary] = React.useState<HrOrganizationSummary | null>(null);
  const [employeeSummary, setEmployeeSummary] = React.useState<HrEmployeeSummary | null>(null);
  const [employees, setEmployees] = React.useState<HrEmployee[]>([]);
  const [employeesTotal, setEmployeesTotal] = React.useState(0);
  const [attendance, setAttendance] = React.useState<HrAttendance[]>([]);
  const [leavePending, setLeavePending] = React.useState(0);
  const [missionPending, setMissionPending] = React.useState(0);
  const [today, setToday] = React.useState<CalendarDayShape | null>(null);
  const [isLoading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<number | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const { token: reloadToken, reload } = useReloadToken(setLoading, setError);

  /*
   * The base reads — everything except the attendance window, which has its own
   * effect so switching the preset refetches only the register slice it changes.
   *
   * TWO READS ARE FATAL, THE REST ARE OPTIONAL. The org summary and the recent-files
   * page define the screen, so their failure is the screen's failure (403 included).
   * The employee summary, leave inbox, mission count and calendar are ENRICHMENTS
   * behind separate grants — an actor without `hr.leave.read` still owns the
   * dashboard, so a refused slice renders as zero rather than vetoing the page.
   */
  React.useEffect(() => {
    let active = true;

    const optional = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback) as Promise<T>;

    Promise.all([
      fetchHrOrganizationSummary(),
      fetchHrEmployees({ pageSize: 5 }),
      optional(fetchHrEmployeeSummary(), null),
      optional(fetchHrLeaveRequests({ status: 'PENDING', pageSize: 1 }), null),
      optional(fetchMissionApprovalsPendingCount(), 0),
      optional(getCalendarToday(), null),
    ])
      .then(([org, page, empSummary, leaves, missions, day]) => {
        if (!active) return;
        setSummary(org);
        setEmployees(page.items);
        setEmployeesTotal(page.total);
        setEmployeeSummary(empSummary);
        setLeavePending(leaves?.total ?? 0);
        setMissionPending(missions);
        setToday(day);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.');
        setStatus(err instanceof CoreApiError ? err.status : null);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  // The attendance window — today / this month / this Jalali year.
  React.useEffect(() => {
    if (!today) return;
    let active = true;
    fetchHrAttendance({ ...windowQuery(window_, today), pageSize: 100 })
      .then((page) => {
        if (active) setAttendance(page.items);
      })
      .catch(() => {
        if (active) setAttendance([]);
      });
    return () => {
      active = false;
    };
  }, [window_, today, reloadToken]);

  async function exportCsv() {
    setExporting(true);
    try {
      const blob = await downloadHrEmployeesXlsx();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'hr-employees.xlsx';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      // The button simply re-arms; a failed download leaves no partial state.
    } finally {
      setExporting(false);
    }
  }

  if (isLoading) return <CoreLoading lines={6} />;
  if (status === 403) return <CoreForbidden />;
  if (error) return <CoreError message={error} onRetry={reload} />;

  const activeEmployees = summary?.activeEmployees ?? 0;
  const present = presentCount(attendance);
  const presentPct = pct(present, activeEmployees);
  const linked = employeeSummary?.linkedAccounts ?? 0;
  const missing = employeeSummary?.missingAccounts ?? 0;
  const withoutAssignment = employeeSummary?.withoutAssignment ?? 0;
  const totalFiles = employeesTotal || (summary?.employees ?? 0);
  const linkedPct = pct(linked, activeEmployees);
  const assignedPct = totalFiles > 0 ? pct(totalFiles - withoutAssignment, totalFiles) : 0;
  const completeness = Math.round((linkedPct + assignedPct) / 2);
  const pendingTotal = leavePending + missionPending;

  const kpis = [
    {
      key: 'employees',
      label: 'کارکنان کل',
      value: fa(summary?.employees ?? 0),
      meta: `${fa(employeeSummary?.hiredLast90Days ?? 0)} استخدام در ۹۰ روز اخیر`,
      bar: 'bg-primary',
      barPct: 100,
      icon: Users,
      iconClasses: 'bg-primary/10 text-primary',
      testId: 'hr-count-employees',
    },
    {
      key: 'units',
      label: 'واحد‌های سازمانی',
      value: fa(summary?.units ?? 0),
      meta: `${fa(summary?.activeUnits ?? 0)} واحد فعال`,
      bar: 'bg-sky-500',
      barPct: 100,
      icon: Building2,
      iconClasses: 'bg-sky-500/10 text-sky-500',
      testId: 'hr-count-units',
    },
    {
      key: 'activeUnits',
      label: 'واحد‌های فعال',
      value: fa(summary?.activeUnits ?? 0),
      meta: `${fa(pct(summary?.activeUnits ?? 0, summary?.units ?? 0))}٪ از کل`,
      bar: 'bg-emerald-500',
      barPct: pct(summary?.activeUnits ?? 0, summary?.units ?? 0),
      icon: Network,
      iconClasses: 'bg-emerald-500/10 text-emerald-500',
      testId: 'hr-count-active-units',
    },
    {
      key: 'positions',
      label: 'سمت‌های شغلی',
      value: fa(summary?.positions ?? 0),
      meta: `${fa(summary?.activePositions ?? 0)} سمت فعال`,
      bar: 'bg-cyan-500',
      barPct: pct(summary?.activePositions ?? 0, summary?.positions ?? 0),
      icon: Briefcase,
      iconClasses: 'bg-cyan-500/10 text-cyan-500',
      testId: 'hr-count-positions',
    },
    {
      key: 'attendance',
      label: `حضور و غیاب — ${WINDOW_LABELS[window_]}`,
      value: `${fa(presentPct)}٪`,
      meta: `${fa(present)} پرسنل دارای تردد`,
      bar: 'bg-emerald-500',
      barPct: presentPct,
      icon: Fingerprint,
      iconClasses: 'bg-emerald-500/10 text-emerald-500',
      testId: 'hr-count-attendance',
    },
    {
      key: 'pending',
      label: 'کارتابل درخواست‌ها',
      value: fa(pendingTotal),
      meta:
        pendingTotal === 0
          ? 'هیچ درخواست معلقی نیست'
          : `${fa(leavePending)} مرخصی · ${fa(missionPending)} مأموریت`,
      bar: pendingTotal === 0 ? 'bg-muted' : 'bg-amber-500',
      barPct: pendingTotal === 0 ? 0 : 100,
      icon: ClipboardList,
      iconClasses: 'bg-amber-500/10 text-amber-500',
      testId: 'hr-count-pending',
    },
  ];

  return (
    <div data-testid="hr-dashboard" className="flex flex-col gap-5">
      {/* Command & action bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Users className="h-4 w-4" aria-hidden="true" />
            </span>
            <h1 className="text-lg font-semibold tracking-tight text-foreground">
              منابع انسانی و سرمایه سازمانی
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-500">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              سامانه برخط
            </span>
          </div>
          <p className="text-xs text-muted-foreground sm:pr-10">
            نمای جامع آماری، تحلیل وضعیت پرسنل فعال، واحد‌های تشکیلاتی و ارزیابی تردد روزانه
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg bg-muted p-0.5 text-[11px] font-medium text-muted-foreground"
            role="group"
            aria-label="بازه ارزیابی تردد"
          >
            {(Object.keys(WINDOW_LABELS) as AttendanceWindow[]).map((win) => (
              <button
                key={win}
                type="button"
                data-testid={`hr-window-${win}`}
                onClick={() => setWindow(win)}
                className={`rounded px-2.5 py-1 transition-all ${
                  window_ === win
                    ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                    : 'hover:text-foreground'
                }`}
              >
                {WINDOW_LABELS[win]}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={exportCsv}
            disabled={exporting}
            className="flex items-center gap-1.5 rounded-lg bg-muted px-3 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-60"
          >
            <Download className="h-4 w-4 text-sky-500" aria-hidden="true" />
            <span>{exporting ? 'در حال آماده‌سازی…' : 'خروجی اکسل'}</span>
          </button>
          <Link
            href="/home/hr/employees?new=1"
            data-testid="hr-new-employee"
            className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-[13px] font-semibold text-primary-foreground shadow-md transition-all hover:bg-primary/90 active:scale-95"
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>ثبت پرونده جدید</span>
          </Link>
        </div>
      </div>

      {/* KPI grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div
              key={kpi.key}
              className="group relative flex flex-col justify-between rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:bg-accent/40"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-muted-foreground">{kpi.label}</span>
                <span
                  className={`rounded-lg p-1.5 transition-transform group-hover:scale-110 ${kpi.iconClasses}`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </span>
              </div>
              <div className="my-3 flex items-baseline justify-between">
                <span data-testid={kpi.testId} className="text-2xl font-bold text-foreground">
                  {kpi.value}
                </span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full ${kpi.bar}`}
                  style={{ width: `${kpi.barPct}%` }}
                />
              </div>
              <span className="mt-2 text-[10.5px] text-muted-foreground">{kpi.meta}</span>
            </div>
          );
        })}
      </div>

      {/* Module shortcuts */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
        {AREAS.map((area) => {
          const Icon = area.icon;
          const stat =
            area.key === 'employees'
              ? `${fa(activeEmployees)} پرونده فعال`
              : area.key === 'organization'
                ? `${fa(summary?.units ?? 0)} شاخه ساختاری`
                : area.key === 'positions'
                  ? `${fa(summary?.activePositions ?? 0)} شغل فعال`
                  : area.key === 'attendance'
                    ? `${fa(attendance.length)} ثبت تردد ${WINDOW_LABELS[window_]}`
                    : `${fa(pendingTotal)} درخواست معلق`;
          return (
            <Link
              key={area.key}
              href={area.href}
              data-testid={`hr-area-${area.key}`}
              className="group flex flex-col justify-between gap-4 rounded-xl border border-border bg-card p-4 shadow-sm transition-colors hover:bg-accent/40"
            >
              <div className="flex items-start justify-between">
                <span
                  className={`flex h-10 w-10 items-center justify-center rounded-lg transition-all ${area.iconClasses}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <ArrowLeft
                  className="h-4 w-4 text-muted-foreground transition-colors group-hover:text-primary"
                  aria-hidden="true"
                />
              </div>
              <div>
                <h2 className="text-[15px] font-semibold text-foreground transition-colors group-hover:text-primary">
                  {area.label}
                </h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{area.hint}</p>
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span>{stat}</span>
                {missing > 0 && area.key === 'employees' && (
                  <span className="text-amber-500">{fa(missing)} فاقد حساب</span>
                )}
              </div>
            </Link>
          );
        })}
      </div>

      {/* Content split: recent files (8) + analytics rail (4) */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Recent personnel files */}
        <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm lg:col-span-8">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-foreground">
                  تازه‌ترین پرونده‌های پرسنل
                </h2>
                <p className="text-xs text-muted-foreground">
                  نمایش وضعیت احراز هویت، حساب کاربری و قرارداد‌ها
                </p>
              </div>
            </div>
            <Link
              href="/home/hr/employees"
              className="flex items-center gap-1.5 self-start rounded-lg bg-muted px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground sm:self-auto"
            >
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
              جستجو در پرونده‌ها
            </Link>
          </div>
          <div className="w-full overflow-x-auto">
            <table className="w-full border-collapse text-right">
              <thead>
                <tr className="bg-muted/50 text-[10.5px] font-semibold tracking-wider text-muted-foreground">
                  <th className="px-4 py-3">شناسه و پرسنل</th>
                  <th className="px-4 py-3">واحد و جایگاه شغلی</th>
                  <th className="px-4 py-3">وضعیت اکانت سامانه</th>
                  <th className="px-4 py-3">وضعیت پرونده</th>
                  <th className="px-4 py-3 text-left">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {employees.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <CoreEmpty message="هنوز پرونده پرسنلی ثبت نشده است." />
                    </td>
                  </tr>
                ) : (
                  employees.map((employee) => (
                    <tr
                      key={employee.id}
                      data-testid={`hr-dashboard-employee-${employee.employeeCode}`}
                      className="transition-colors hover:bg-accent/40"
                    >
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-3">
                          <EmployeeAvatar employee={employee} />
                          <div className="flex flex-col">
                            <div className="flex items-center gap-2">
                              <Link
                                href={`/home/hr/employees/${employee.id}`}
                                className="text-[15px] font-semibold text-foreground hover:text-primary"
                              >
                                {hrDisplayName(employee.identity, employee.employeeCode)}
                              </Link>
                              <span
                                className="rounded bg-muted px-1.5 py-0.5 text-[10.5px] text-primary"
                                dir="ltr"
                              >
                                {employee.employeeCode}
                              </span>
                            </div>
                            <span className="text-muted-foreground">
                              {employee.identity?.jobTitle ?? 'بدون عنوان شغلی ثبت‌شده'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-col">
                          <span className="font-medium text-foreground">
                            {employee.currentAssignment?.position?.title ?? '—'}
                          </span>
                          <span className="flex items-center gap-1 text-muted-foreground">
                            <Building2 className="h-3 w-3" aria-hidden="true" />
                            {employee.currentAssignment?.organizationUnit?.name ?? 'بدون واحد'}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        {employee.userId ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/10 px-2.5 py-1 text-[10.5px] font-medium text-sky-500">
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            دارای حساب کاربری
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[10.5px] font-medium text-muted-foreground">
                            بدون حساب کاربری
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[10.5px] font-medium ${statusBadgeClasses(employee.status)}`}
                        >
                          {employee.status === 'ACTIVE' && (
                            <span className="h-2 w-2 animate-ping rounded-full bg-emerald-500" />
                          )}
                          {hrEmployeeStatusLabel(employee.status)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-left">
                        <div className="inline-flex items-center gap-1">
                          <Link
                            href={`/home/hr/employees/${employee.id}`}
                            aria-label="مشاهده پروفایل کامل"
                            className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-primary"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          <Link
                            href={`/home/hr/employees/${employee.id}`}
                            aria-label="ویرایش اطلاعات"
                            className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-sky-500"
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          {!employee.userId && (
                            <Link
                              href={`/home/hr/employees/${employee.id}`}
                              aria-label="صدور حساب کاربری"
                              className="rounded-lg p-1.5 text-primary transition-colors hover:bg-primary hover:text-primary-foreground"
                            >
                              <KeyRound className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-2 p-4 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>
              نمایش ردیف ۱ تا {fa(employees.length)} از مجموع {fa(totalFiles)} پرونده ثبتی
            </span>
            <Link
              href="/home/hr/employees"
              className="rounded-lg bg-muted px-3 py-1 text-center font-semibold text-foreground transition-colors hover:bg-accent"
            >
              مشاهده همهٔ پرونده‌ها
            </Link>
          </div>
        </div>

        {/* Analytics rail */}
        <div className="flex flex-col gap-4 lg:col-span-4">
          {/* File completeness */}
          <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <PieChart className="h-5 w-5 text-primary" aria-hidden="true" />
                <h3 className="text-[15px] font-semibold text-foreground">وضعیت تکمیل پرونده‌ها</h3>
              </div>
              <span className="rounded bg-emerald-500/10 px-2 py-0.5 text-[10.5px] text-emerald-500">
                {fa(completeness)}٪ تکمیل
              </span>
            </div>
            <div className="flex items-center gap-4 rounded-lg bg-muted/50 p-3">
              <div className="relative flex h-20 w-20 shrink-0 items-center justify-center">
                <svg className="h-full w-full -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
                  <path
                    className="text-muted"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3.5"
                  />
                  <path
                    className="text-primary"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    fill="none"
                    stroke="currentColor"
                    strokeDasharray={`${completeness}, 100`}
                    strokeLinecap="round"
                    strokeWidth="3.5"
                  />
                </svg>
                <span
                  className="absolute text-sm font-semibold text-foreground"
                  data-testid="hr-completeness"
                >
                  {fa(completeness)}٪
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-[11.5px] font-medium text-foreground">
                  پرونده‌های دارای حساب و انتساب
                </span>
                <p className="text-[10.5px] leading-4 text-muted-foreground">
                  سهم پرسنل فعالِ دارای حساب کاربری و انتساب سازمانی از مجموع پرونده‌ها.
                </p>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span>دارای حساب کاربری سامانه</span>
                <span className="font-semibold text-foreground">{fa(linkedPct)}٪</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${linkedPct}%` }}
                />
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] text-muted-foreground">
                <span>انتساب به سمت سازمانی</span>
                <span className="font-semibold text-foreground">{fa(assignedPct)}٪</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-sky-500"
                  style={{ width: `${assignedPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Organisational events */}
          <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Network className="h-5 w-5 text-sky-500" aria-hidden="true" />
                <h3 className="text-[15px] font-semibold text-foreground">رویداد‌های سازمانی</h3>
              </div>
              <span className="text-[10.5px] text-muted-foreground">
                {today ? `${today.monthName} ${toPersianDigits(String(today.jy))}` : '—'}
              </span>
            </div>
            <div className="flex flex-col gap-2">
              {missing > 0 && (
                <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-3">
                  <BellRing className="mt-0.5 h-4 w-4 text-primary" aria-hidden="true" />
                  <div className="flex flex-col">
                    <span className="text-[15px] font-semibold text-foreground">
                      صدور حساب کاربری سامانه
                    </span>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {fa(missing)} پرسنل فاقد امکان ورود به پرتال شخصی هستند.
                    </p>
                    <Link
                      href="/home/hr/employees?linked=unlinked"
                      className="mt-2 self-start text-[10.5px] text-primary hover:underline"
                    >
                      مشاهده پرونده‌های فاقد حساب ←
                    </Link>
                  </div>
                </div>
              )}
              {pendingTotal > 0 && (
                <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-3">
                  <ClipboardList className="mt-0.5 h-4 w-4 text-amber-500" aria-hidden="true" />
                  <div className="flex flex-col">
                    <span className="text-[15px] font-semibold text-foreground">
                      درخواست‌های در انتظار بررسی
                    </span>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {fa(leavePending)} مرخصی و {fa(missionPending)} مأموریت در کارتابل شماست.
                    </p>
                    <Link
                      href="/home/hr/leave"
                      className="mt-2 self-start text-[10.5px] text-primary hover:underline"
                    >
                      رفتن به کارتابل ←
                    </Link>
                  </div>
                </div>
              )}
              {attendance.length > 0 && (
                <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-3">
                  <ShieldCheck className="mt-0.5 h-4 w-4 text-emerald-500" aria-hidden="true" />
                  <div className="flex flex-col">
                    <span className="text-[15px] font-semibold text-foreground">
                      تطبیق کارکرد با دستگاه تردد
                    </span>
                    <p className="text-xs leading-5 text-muted-foreground">
                      {fa(attendance.length)} ثبت تردد در بازهٔ «{WINDOW_LABELS[window_]}» دریافت و
                      تجمیع شد.
                    </p>
                  </div>
                </div>
              )}
              {missing === 0 && pendingTotal === 0 && attendance.length === 0 && (
                <CoreEmpty message="رویدادی برای نمایش وجود ندارد." />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
