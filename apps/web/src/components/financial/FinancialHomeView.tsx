'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ArrowLeftRight,
  BarChart3,
  BookOpen,
  Building2,
  CheckCircle2,
  Clock3,
  FilePlus2,
  Landmark,
  PenLine,
  Percent,
  Send,
  TrendingUp,
  UserCheck,
  Wallet,
} from 'lucide-react';

import { useAuth } from '@/components/providers/AuthProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useReloadToken } from '@/hooks/use-reload-token';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { CoreApiError } from '@/lib/core-http';
import {
  fetchFinancialCheckRegisterSummary,
  fetchFinancialCheckRequests,
  type FinancialCheckRequest,
  type FinancialCheckRegisterSummary,
} from '@/lib/financial-api';
import { fetchCheckRequestReport } from '@/lib/reporting-api';
import { financialDateLabel, financialStatusLabel } from '@/lib/financial-labels';
import { toPersianDigits } from '@/lib/calendar-api';

/**
 * «پیشخوان مالی» — the Financial MODULE command center (Stitch reference
 * `stitch_corporate_ui_ux_redesign(2)`).
 *
 * STRUCTURE MIRRORS THE REFERENCE, SCOPE STAYS HONEST:
 *  1. Module header + quick actions.
 *  2. A KPI pulse strip — every figure comes from the register summary
 *     (`GET /financial/check-requests/summary`), including the one money
 *     figure the domain actually owns (`readyAmount`).
 *  3. A sub-module grid. «خزانه‌داری و گردش صدور چک» is the only IMPLEMENTED
 *     sub-module — it is the live, highlighted card with real stage counters
 *     and real links. The other tiles name the roadmap surface from the
 *     reference as «در برنامهٔ توسعه»: no data, no links, no dead endpoints.
 *  4. An action queue (real — status-2 requests awaiting the manager decision)
 *     beside a lifecycle-health card fed by the report's server summary.
 *
 * Nothing on this page claims a ledger, AR/AP, cash-flow, asset or budget
 * capability the backend does not serve.
 */

const REGISTER = '/home/financial/check-requests';
const REPORT = '/home/reporting';
const AWAITING_MANAGER = 2;
const QUEUE_SIZE = 4;

const money = (value: string) => {
  const n = Number(value);
  return Number.isFinite(n) ? toPersianDigits(n.toLocaleString('en-US')) : '—';
};
const count = (value: number | undefined) => (value === undefined ? '…' : toPersianDigits(value));

interface RoadmapTile {
  key: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

/** The reference's other sub-modules — roadmap labels, deliberately link-free. */
const ROADMAP_TILES: RoadmapTile[] = [
  {
    key: 'ledger',
    title: 'اسناد حسابداری و دفاتر کل',
    description: 'سند حسابداری، معین، تفصیلی و بستن حساب‌ها',
    icon: BookOpen,
  },
  {
    key: 'ar-ap',
    title: 'دریافتنی‌ها و پرداختنی‌ها',
    description: 'مدیریت بدهکاران، بستانکاران و تعهدات نقدی',
    icon: ArrowLeftRight,
  },
  {
    key: 'cash-flow',
    title: 'پیش‌بینی جریان وجوه نقد',
    description: 'تحلیل روندهای ورودی و خروجی وجوه',
    icon: TrendingUp,
  },
  {
    key: 'assets',
    title: 'اموال و دارایی‌های ثابت',
    description: 'پلاک‌کوبی، استهلاک انباشته و ارزش دفتری',
    icon: Building2,
  },
  {
    key: 'budget',
    title: 'بودجه‌بندی و پایش مراکز هزینه',
    description: 'تخصیص سرفصل‌ها و پایش انحرافات',
    icon: Percent,
  },
];

export function FinancialHomeView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  // Presentation-only gate: the SERVER enforces `financial.check.read` on every
  // contract regardless — this only skips a request that cannot succeed.
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('financial.check.read');
  const canManage = rbac.permissions.includes('financial.check.manage');

  const [registerSummary, setRegisterSummary] =
    React.useState<FinancialCheckRegisterSummary | null>(null);
  const [byStatus, setByStatus] = React.useState<Record<string, number> | null>(null);
  const [queue, setQueue] = React.useState<FinancialCheckRequest[] | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setLoadError);
  // `request.status_changed` bumps `inbox`: an open command center re-reads the
  // same authorized summaries instead of waiting for a reload.
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    if (enforcePermissions && !canRead) return;
    let cancelled = false;
    Promise.allSettled([
      fetchFinancialCheckRegisterSummary(),
      fetchCheckRequestReport({ page: 1, pageSize: 1 }),
      fetchFinancialCheckRequests({ page: 1, pageSize: QUEUE_SIZE, status: AWAITING_MANAGER }),
    ])
      .then(([summaryRes, reportRes, queueRes]) => {
        if (cancelled) return;
        const authFailed = [summaryRes, reportRes, queueRes].some(
          (r) =>
            r.status === 'rejected' &&
            r.reason instanceof CoreApiError &&
            (r.reason.status === 401 || r.reason.status === 403)
        );
        if (authFailed) {
          setForbidden(true);
          return;
        }
        if (summaryRes.status === 'fulfilled') setRegisterSummary(summaryRes.value);
        if (reportRes.status === 'fulfilled') setByStatus(reportRes.value.summary.byStatus);
        if (queueRes.status === 'fulfilled') setQueue(queueRes.value.items);
        // A partial failure degrades that card to «—»; a TOTAL failure is the
        // only state worth a retry surface.
        if (summaryRes.status === 'rejected' && reportRes.status === 'rejected') {
          setLoadError('دریافت آمار پیشخوان با خطا مواجه شد.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canRead, enforcePermissions, reloadToken, inboxVersion]);

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی‌ها..." />;
  if (enforcePermissions && (!canRead || forbidden)) {
    return <CoreForbidden message="مجوز مشاهدهٔ بخش مالی را ندارید." />;
  }

  const stageCounts = {
    draft: byStatus?.['0'],
    manager: byStatus?.[String(AWAITING_MANAGER)],
    issue: byStatus?.['6'],
    done: byStatus?.['8'],
  };

  return (
    <div className="space-y-7" data-testid="financial-home">
      {/* ── Module header + executive quick actions ─────────────────────── */}
      <header className="flex flex-col justify-between gap-5 border-b border-border/60 pb-5 lg:flex-row lg:items-center">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-primary/30 bg-primary/10 text-primary">
            <Landmark className="h-6 w-6" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-foreground sm:text-2xl">
              پیشخوان مالی
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              مرکز فرماندهی و اشراف بر قابلیت‌های عملیاتی ماژول مالی سازمان
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {canManage && (
            <Link
              href={`${REGISTER}/new`}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground shadow transition hover:bg-primary/90"
            >
              <FilePlus2 className="h-4 w-4" aria-hidden="true" />
              ثبت درخواست صدور چک جدید
            </Link>
          )}
          <Link
            href={REGISTER}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs font-semibold text-foreground transition hover:bg-secondary"
          >
            <Send className="h-4 w-4 text-primary" aria-hidden="true" />
            گردش صدور چک
          </Link>
          <Link
            href={REPORT}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs font-semibold text-foreground transition hover:bg-secondary"
          >
            <BarChart3 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
            گزارش آماری و تحلیلی
          </Link>
        </div>
      </header>

      {loadError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-foreground"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={reload}
            className="rounded-lg border border-border px-3 py-1.5 font-semibold hover:bg-secondary"
          >
            تلاش دوباره
          </button>
        </div>
      )}

      {/* ── KPI pulse strip — every figure is server-authoritative ──────── */}
      <section
        aria-label="شاخص‌های کلیدی گردش صدور چک"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        aria-busy={isLoading}
      >
        {[
          {
            key: 'total',
            label: 'کل درخواست‌های ثبت‌شده',
            value: registerSummary?.total,
            icon: Wallet,
            tone: 'text-primary bg-primary/10',
            hint: 'از ابتدای راه‌اندازی سامانه',
            href: REGISTER,
          },
          {
            key: 'waiting',
            label: 'در انتظار تصمیم مدیر',
            value: registerSummary?.waitingManager,
            icon: UserCheck,
            tone: 'text-amber-500 bg-amber-500/10',
            hint: 'درخواست نیازمند اقدام',
            href: `${REGISTER}?status=${AWAITING_MANAGER}`,
          },
          {
            key: 'ready',
            label: 'آمادهٔ صدور چک',
            value: registerSummary?.readyToIssue,
            icon: CheckCircle2,
            tone: 'text-emerald-500 bg-emerald-500/10',
            hint: registerSummary ? `مجموع مبلغ: ${money(registerSummary.readyAmount)} ریال` : '…',
            href: `${REGISTER}?status=6`,
          },
          {
            key: 'drafts',
            label: 'پیش‌نویس‌های باز',
            value: registerSummary?.drafts,
            icon: PenLine,
            tone: 'text-muted-foreground bg-secondary',
            hint: 'در دست تکمیل توسط درخواست‌کننده',
            href: `${REGISTER}?status=0`,
          },
        ].map((kpi) => (
          <Link
            key={kpi.key}
            href={kpi.href}
            data-testid={`financial-kpi-${kpi.key}`}
            className="group core-card rounded-2xl border border-border p-4 transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-lg"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">{kpi.label}</span>
              <span className={`rounded-lg p-1.5 ${kpi.tone}`}>
                <kpi.icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <p className="mt-3 text-2xl font-black tabular-nums text-foreground">
              {isLoading ? '…' : count(kpi.value)}
            </p>
            <p className="mt-1.5 truncate text-[11px] text-muted-foreground">{kpi.hint}</p>
          </Link>
        ))}
      </section>

      {/* ── Sub-module command grid ─────────────────────────────────────── */}
      <section aria-label="زیرسامانه‌های ماژول مالی">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-foreground">
            زیرسامانه‌های ماژول مالی{' '}
            <span className="text-xs font-normal text-muted-foreground">
              (اشراف بر تمامی ارکان عملیاتی مالی)
            </span>
          </h2>
        </div>
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {/* The implemented sub-module — live data, real links. */}
          <article
            data-testid="financial-capability-check-requests"
            aria-label="خزانه‌داری و گردش صدور چک"
            className="core-card relative flex flex-col overflow-hidden rounded-2xl border border-primary/30 bg-gradient-to-b from-primary/[0.07] to-card p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/30 bg-primary/15 text-primary">
                  <Send className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-sm font-bold text-foreground">خزانه‌داری و گردش صدور چک</h3>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    ثبت درخواست، بررسی اسناد، تخصیص و تحویل
                  </p>
                </div>
              </div>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                عملیاتی
              </span>
            </div>
            <div className="mt-4 grid grid-cols-4 gap-2 text-center" aria-busy={isLoading}>
              {(
                [
                  ['پیش‌نویس', stageCounts.draft],
                  ['تصمیم مدیر', stageCounts.manager],
                  ['صدور چک', stageCounts.issue],
                  ['پایان گردش', stageCounts.done],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="rounded-xl border border-border/70 bg-secondary/40 p-2">
                  <span className="block text-[10px] text-muted-foreground">{label}</span>
                  <span className="block text-sm font-bold tabular-nums text-foreground">
                    {isLoading ? '…' : count(value)}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-5 flex items-center justify-between border-t border-border/60 pt-4">
              <Link
                href={REGISTER}
                className="group inline-flex items-center gap-1 text-xs font-semibold text-primary transition hover:text-primary/80"
              >
                ورود به سامانهٔ چک و خزانه‌داری
                <ArrowLeft
                  className="h-3.5 w-3.5 transition group-hover:-translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
              {canManage && (
                <Link
                  href={`${REGISTER}/new`}
                  className="rounded-lg bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-primary-foreground transition hover:bg-primary/90"
                >
                  + چک جدید
                </Link>
              )}
            </div>
          </article>

          {/* Roadmap tiles — the reference's remaining sub-modules, honestly
              marked as not yet implemented: no figures, no links. */}
          {ROADMAP_TILES.map((tile) => (
            <article
              key={tile.key}
              data-testid={`financial-roadmap-${tile.key}`}
              aria-label={`${tile.title} — در برنامهٔ توسعه`}
              className="flex flex-col rounded-2xl border border-dashed border-border/80 bg-secondary/20 p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-secondary text-muted-foreground">
                    <tile.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h3 className="text-sm font-bold text-foreground">{tile.title}</h3>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{tile.description}</p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  در برنامهٔ توسعه
                </span>
              </div>
              <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
                این حوزه در نسخهٔ فعلی پیاده‌سازی نشده است و پس از تعریف قراردادهای مالی آن، ورودی
                عملیاتی‌اش همین‌جا فعال می‌شود.
              </p>
            </article>
          ))}
        </div>
      </section>

      {/* ── Action queue + lifecycle health ─────────────────────────────── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section
          aria-label="درخواست‌های نیازمند اقدام"
          className="core-card rounded-2xl border border-border p-5 lg:col-span-2"
        >
          <div className="mb-4 flex items-center justify-between border-b border-border/60 pb-4">
            <div className="flex items-center gap-2.5">
              <span
                className="h-3 w-3 animate-pulse rounded-full bg-amber-500"
                aria-hidden="true"
              />
              <h3 className="text-sm font-bold text-foreground">
                درخواست‌های در انتظار تصمیم مدیر
              </h3>
              {queue && queue.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-bold tabular-nums text-amber-600 dark:text-amber-400">
                  {toPersianDigits(queue.length)} مورد
                </span>
              )}
            </div>
            <Link
              href={`${REGISTER}?status=${AWAITING_MANAGER}`}
              className="text-xs text-primary hover:underline"
            >
              مشاهده همه
            </Link>
          </div>
          <div className="space-y-3" aria-busy={isLoading}>
            {isLoading && (
              <p className="py-6 text-center text-xs text-muted-foreground">
                در حال دریافت درخواست‌ها…
              </p>
            )}
            {!isLoading && queue && queue.length === 0 && (
              <p className="py-6 text-center text-xs text-muted-foreground">
                درخواستی در انتظار تصمیم مدیر نیست.
              </p>
            )}
            {!isLoading &&
              queue?.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-secondary/30 p-3.5 transition hover:border-primary/30 sm:flex-row sm:items-center"
                >
                  <div className="flex items-start gap-3">
                    <span className="shrink-0 rounded-lg bg-primary/10 p-2 text-primary">
                      <Send className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-foreground">{item.title}</span>
                        <span className="rounded bg-primary/15 px-2 py-0.5 text-[10px] text-primary">
                          {financialStatusLabel(item.status)}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] tabular-nums text-muted-foreground">
                        تاریخ درخواست: {financialDateLabel(item.requestDate)}
                        {item.allocationSummary?.checkAmount
                          ? ` • مبلغ: ${money(item.allocationSummary.checkAmount)} ریال`
                          : ''}
                        {item.allocationSummary?.payableTo
                          ? ` • ذینفع: ${item.allocationSummary.payableTo}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <Link
                    href={`${REGISTER}/${item.id}`}
                    className="shrink-0 self-end rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground shadow transition hover:bg-primary/90 sm:self-center"
                  >
                    بررسی و اقدام
                  </Link>
                </div>
              ))}
          </div>
        </section>

        <section
          aria-label="وضعیت سلامت گردش صدور چک"
          className="core-card flex flex-col justify-between rounded-2xl border border-border p-5"
        >
          <div>
            <div className="mb-4 flex items-center justify-between border-b border-border/60 pb-3">
              <h3 className="text-sm font-bold text-foreground">وضعیت گردش صدور چک</h3>
              <span
                className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-sm"
                aria-hidden="true"
              />
            </div>
            <div className="space-y-3.5 text-xs" aria-busy={isLoading}>
              {(
                [
                  [
                    'درخواست‌های در جریان',
                    registerSummary
                      ? registerSummary.total - (byStatus?.['8'] ?? 0) - (byStatus?.['50'] ?? 0)
                      : undefined,
                    'text-primary',
                  ],
                  ['پایان‌یافته (تحویل کامل)', byStatus?.['8'], 'text-emerald-500'],
                  ['خاتمه‌یافته / متوقف', byStatus?.['50'], 'text-rose-500'],
                  ['در انتظار تصمیم مدیر', stageCounts.manager, 'text-amber-500'],
                ] as const
              ).map(([label, value, tone]) => (
                <div key={label} className="rounded-xl border border-border/60 bg-secondary/30 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-muted-foreground">{label}</span>
                    <span className={`font-bold tabular-nums ${tone}`}>
                      {isLoading ? '…' : count(value)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-4 border-t border-border/60 pt-5">
            <Link
              href={REPORT}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-border bg-secondary/60 px-4 py-2.5 text-xs font-semibold text-primary transition hover:bg-secondary"
            >
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
              مشاهده گزارش تحلیلی جامع وضعیت‌ها
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </div>

      {/* ── Module status strip (the reference's bottom bar, honest copy) ── */}
      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-secondary/30 px-5 py-3 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
          ماژول مالی پلتفرم سازمانی آریا • زیرسامانهٔ فعال: گردش صدور چک
        </span>
        <span className="flex items-center gap-1.5">
          <Clock3 className="h-3.5 w-3.5" aria-hidden="true" />
          داده‌های این پیشخوان به‌صورت برخط و رویدادمحور به‌روزرسانی می‌شوند
        </span>
      </footer>
    </div>
  );
}
