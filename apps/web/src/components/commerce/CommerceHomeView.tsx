'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Banknote,
  ChevronLeft,
  ClipboardCheck,
  Eye,
  FileEdit,
  Hourglass,
  LayoutList,
  Pencil,
  Plus,
  RotateCw,
  Search,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreApiError } from '@/lib/core-http';
import {
  fetchCommercePurchaseDocuments,
  fetchCommercePurchaseSummary,
  type CommercePurchaseDocument,
  type CommercePurchaseSummary,
} from '@/lib/commerce-api';
import { commerceDisplayName, commerceInstantLabel } from '@/lib/commerce-labels';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  CommerceDocumentStatusBadge,
  CommerceEmptyState,
  CommercePagination,
} from './commerce-ui';

/**
 * PHASE UI-1 (Stitch corporate redesign): the module home — `/admin/commerce`.
 *
 * WHAT THIS SCREEN MAY CLAIM. `all`/`submitted` and the spend figures come from
 * `GET /commerce/purchase-documents/summary` — server aggregation, never
 * arithmetic over a returned page. `myDrafts` is the server `total` of the
 * requester-scoped DRAFT read; `null` when no user id is known, never rendered
 * as 0. The spend KPI is the sum the summary route computed over the current
 * Jalali month (Tehran) with CANCELLED excluded — the lying-dashboard rule from
 * UI-0 §7.3 survives this redesign unchanged.
 *
 * THE TABLE IS LIVE, NOT A PREVIEW. The register window below pages and
 * searches against `GET /commerce/purchase-documents` itself (`search` matches
 * `documentNumber`, the only predicate the backend states), so the footer count
 * and the pager describe the server's filter result, not the rows on screen.
 *
 * THE PERMISSION CHECK IS PRESENTATION ONLY. It decides whether a request is
 * WORTH sending and what is rendered; the backend remains the authority on
 * every route.
 */

const TABLE_PAGE_SIZE = 5;

interface CommerceHomeData {
  /** Server aggregates: register totals + Jalali-month spend. */
  summary: CommercePurchaseSummary;
  /** The caller's own drafts; `null` when no user id is known — never rendered as 0. */
  myDrafts: number | null;
}

/** A Decimal string as a grouped Persian numeral; `null` → the em-dash the register uses. */
function moneyLabel(value: string | null): string {
  if (value === null) return '—';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return numeric.toLocaleString('fa-IR');
}

/** Honest month-over-month spend change, or `null` when no baseline exists. */
function spendTrend(summary: CommercePurchaseSummary): number | null {
  const prev = Number(summary.previousMonthTotal);
  const current = Number(summary.monthTotal);
  if (!Number.isFinite(prev) || !Number.isFinite(current) || prev <= 0) return null;
  return Math.round(((current - prev) / prev) * 100);
}

/**
 * The KPI card's 30-point spend series as an SVG stroke — pure rendering over
 * the server's `daily` array; the path is decorative (`aria-hidden`) since the
 * number it summarizes is printed beside it.
 */
function SpendSparkline({ points }: { points: number[] }) {
  const width = 120;
  const height = 36;
  const max = Math.max(...points, 1);
  const step = width / Math.max(points.length - 1, 1);
  const path = points
    .map((point, index) => {
      const x = step * index;
      const y = height - (point / max) * (height - 4) - 2;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      className="mt-3 h-9 w-full text-primary/70"
      preserveAspectRatio="none"
    >
      <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function KpiCard({
  icon,
  label,
  value,
  hint,
  testId,
  chip,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
  testId?: string;
  chip?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div data-testid={testId} className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-start justify-between gap-2">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          {icon}
        </span>
        {chip}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold tracking-tight text-foreground" dir="ltr">
        {value}
      </p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
      {children}
    </div>
  );
}

export function CommerceHomeView() {
  const { user, isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  // Gated links follow the shell's rule: enforce only once RBAC has actually answered, so a
  // transient failure hides nothing (the backend still refuses what it should).
  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canApprove = rbac.permissions.includes('commerce.approve');
  const canManage = rbac.permissions.includes('commerce.manage');

  const userId = user?.userId ?? user?.sub ?? null;

  const [data, setData] = React.useState<CommerceHomeData | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [httpStatus, setHttpStatus] = React.useState<number | null>(null);
  const { token: reloadToken, reload } = useReloadToken(setLoading, (value: null) => {
    setError(value);
    setHttpStatus(value);
  });

  // The register window: its own state, so paging/searching the table never
  // refetches the aggregates above it.
  const [tablePage, setTablePage] = React.useState(1);
  const [tableSearch, setTableSearch] = React.useState('');
  const [table, setTable] = React.useState<{
    items: CommercePurchaseDocument[];
    total: number;
  } | null>(null);
  const [tableError, setTableError] = React.useState<string | null>(null);

  React.useEffect(() => {
    // No request before the grants are known, and none without the read the register route
    // demands; retrying a 403 cannot succeed.
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;

    Promise.all([
      fetchCommercePurchaseSummary(),
      userId
        ? fetchCommercePurchaseDocuments({
            page: 1,
            pageSize: 1,
            status: 'DRAFT',
            requesterId: userId,
          })
        : Promise.resolve(null),
    ])
      .then(([summary, drafts]) => {
        if (!active) return;
        setData({ summary, myDrafts: drafts ? drafts.total : null });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setData(null);
        setHttpStatus(err instanceof CoreApiError ? err.status : null);
        setError(err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, userId, reloadToken]);

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;
    const handle = setTimeout(() => {
      fetchCommercePurchaseDocuments({
        page: tablePage,
        pageSize: TABLE_PAGE_SIZE,
        ...(tableSearch.trim() ? { search: tableSearch.trim() } : {}),
      })
        .then((page) => {
          if (!active) return;
          setTable({ items: page.items, total: page.total });
          setTableError(null);
        })
        .catch((err: unknown) => {
          if (!active) return;
          setTableError(
            err instanceof Error ? err.message : 'دریافت فهرست اسناد با خطا مواجه شد.'
          );
        });
    }, tableSearch ? 300 : 0);

    return () => {
      active = false;
      clearTimeout(handle);
    };
  }, [isAuthenticated, rbac.isLoading, canRead, tablePage, tableSearch, reloadToken]);

  const gateSettled = isAuthenticated && !rbac.isLoading && canRead;
  const busy = isLoading || (gateSettled && data === null && error === null);

  if (rbac.isLoading || (busy && data === null)) {
    return <CoreLoading lines={4} />;
  }

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ ماژول بازرگانی به مجوز commerce.read نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && httpStatus === 403) {
    return <CoreForbidden message={error} />;
  }

  if (error) {
    return <CoreError message={error} onRetry={reload} />;
  }

  const trend = data ? spendTrend(data.summary) : null;
  const tableRows = table?.items ?? [];
  const tableTotal = table?.total ?? 0;
  const rangeStart = tableRows.length === 0 ? 0 : (tablePage - 1) * TABLE_PAGE_SIZE + 1;
  const rangeEnd = (tablePage - 1) * TABLE_PAGE_SIZE + tableRows.length;

  return (
    <div data-testid="commerce-home">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            خانهٔ بازرگانی
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            نمای کلی، جریان عملیات و آمار لحظه‌ای خریدهای بازرگانی سازمان
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin/commerce/purchases"
            data-testid="commerce-home-cta-register"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-card px-4 text-sm font-medium text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-glow"
          >
            <LayoutList className="h-4 w-4" aria-hidden="true" />
            مشاهدهٔ همهٔ درخواست‌ها
          </Link>
          {canManage && (
            <Link
              href="/admin/commerce/purchases/new"
              data-testid="commerce-home-cta-create"
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-glow"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              درخواست خرید جدید
            </Link>
          )}
        </div>
      </div>

      {/* KPI strip */}
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          icon={<ClipboardCheck className="h-5 w-5" aria-hidden="true" />}
          label="همهٔ درخواست‌ها"
          value={toPersianDigits(data?.summary.total ?? 0)}
          hint="کل پرونده‌های فعال سیستم"
          testId="commerce-count-all"
        />
        <KpiCard
          icon={<Hourglass className="h-5 w-5" aria-hidden="true" />}
          label="در حال بررسی"
          value={toPersianDigits(data?.summary.submitted ?? 0)}
          hint="نیازمند تأیید مرحله‌ای"
          testId="commerce-count-submitted"
        />
        {data !== null && data.myDrafts !== null && (
          <KpiCard
            icon={<FileEdit className="h-5 w-5" aria-hidden="true" />}
            label="پیش‌نویس‌های من"
            value={toPersianDigits(data?.myDrafts ?? 0)}
            hint="تکمیل و ارسال؛ آماده با یک کلیک"
            testId="commerce-count-my-drafts"
          />
        )}
        <KpiCard
          icon={<Banknote className="h-5 w-5" aria-hidden="true" />}
          label="گردش ریالی ماه جاری"
          value={`${moneyLabel(data?.summary.monthTotal ?? null)} ریال`}
          hint="تاریخ مهر تا امروز"
          testId="commerce-count-month-spend"
          chip={
            trend !== null ? (
              <span
                data-testid="commerce-spend-trend"
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  trend >= 0
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-destructive/15 text-destructive'
                }`}
              >
                {toPersianDigits(`${trend >= 0 ? '+' : '−'}${Math.abs(trend)}`)}٪
              </span>
            ) : undefined
          }
        >
          <SpendSparkline points={data?.summary.daily ?? []} />
        </KpiCard>
      </div>

      {/* Quick navigation */}
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {canApprove && (
          <Link
            href="/admin/commerce/tasks"
            data-testid="commerce-area-tasks"
            className="group flex items-center gap-3 rounded-2xl border border-border bg-card p-4 transition hover:border-primary/40"
          >
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
              <ClipboardCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                <span className="h-2 w-2 rounded-full bg-primary" aria-hidden="true" />
                نیازمند اقدام من
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                تصمیم‌های بازرگانی و تأییدهای مالی در انتظار اقدام
              </span>
            </span>
            <ChevronLeft
              className="h-4 w-4 shrink-0 text-muted-foreground transition group-hover:text-primary"
              aria-hidden="true"
            />
          </Link>
        )}
        <Link
          href="/admin/commerce/purchases"
          data-testid="commerce-area-purchases"
          className="group flex items-center gap-3 rounded-2xl border border-border bg-card p-4 transition hover:border-primary/40"
        >
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Search className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">درخواست‌های خرید</span>
            <span className="mt-1 block text-xs text-muted-foreground">
              جستجو، پیگیری و دسته‌بندی پروندهٔ پیش‌رفتهٔ کالا
            </span>
          </span>
          <ChevronLeft
            className="h-4 w-4 shrink-0 text-muted-foreground transition group-hover:text-primary"
            aria-hidden="true"
          />
        </Link>
      </div>

      {/* Latest register table */}
      <section
        data-testid="commerce-home-latest"
        className="rounded-2xl border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">آخرین درخواست‌های خرید</h2>
            <span
              data-testid="commerce-home-latest-chip"
              className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
            >
              {toPersianDigits(tableTotal)} سند
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={tableSearch}
                onChange={(event) => {
                  setTablePage(1);
                  setTableSearch(event.target.value);
                }}
                placeholder="فیلتر بر اساس سند…"
                aria-label="فیلتر بر اساس شناسهٔ سند"
                data-testid="commerce-home-latest-search"
                className="h-9 w-48 rounded-xl border border-border bg-background ps-8 pe-3 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-ring"
              />
            </div>
            <button
              type="button"
              onClick={reload}
              aria-label="به‌روزرسانی فهرست"
              data-testid="commerce-home-latest-refresh"
              className="grid h-9 w-9 place-items-center rounded-xl border border-border text-muted-foreground transition hover:bg-secondary hover:text-foreground"
            >
              <RotateCw className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {tableError ? (
          <div className="p-4">
            <CommerceEmptyState message={tableError} />
          </div>
        ) : tableRows.length > 0 ? (
          <>
            <div className="overflow-x-auto" data-testid="commerce-home-latest-list">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-b border-border text-start text-xs text-muted-foreground">
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      شناسهٔ سند
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      درخواست‌کننده
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      مرکز هزینه / دپارتمان
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      تاریخ و زمان ثبت
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      مبلغ برآوردی (ریال)
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      وضعیت فرآیند
                    </th>
                    <th scope="col" className="px-4 py-3 text-start font-medium">
                      عملیات
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {tableRows.map((document) => (
                    <tr
                      key={document.id}
                      data-testid={`commerce-home-latest-${document.documentNumber}`}
                      className="transition hover:bg-secondary/40"
                    >
                      <td className="px-4 py-3">
                        <Link
                          href={`/admin/commerce/purchases/${document.id}`}
                          dir="ltr"
                          aria-label={`مشاهدهٔ سند ${document.documentNumber}`}
                          className="text-xs text-primary underline-offset-4 hover:underline"
                        >
                          {document.documentNumber}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-foreground font-vazirmatn">
                        {commerceDisplayName(document.requester.profile, 'بدون پروفایل')}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground font-vazirmatn">
                        {document.costCenter ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground" title={document.createdAt}>
                        {commerceInstantLabel(document.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-foreground" dir="ltr">
                        {moneyLabel(document.totalAmount)}
                      </td>
                      <td className="px-4 py-3">
                        <CommerceDocumentStatusBadge status={document.status} />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          <Link
                            href={`/admin/commerce/purchases/${document.id}`}
                            aria-label={`مشاهدهٔ سند ${document.documentNumber}`}
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          {document.editable && canManage && (
                            <Link
                              href={`/admin/commerce/purchases/new?edit=${encodeURIComponent(document.id)}`}
                              aria-label={`ویرایش سند ${document.documentNumber}`}
                              className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                            >
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
              <p className="text-xs text-muted-foreground font-vazirmatn" data-testid="commerce-home-latest-range">
                نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{' '}
                {toPersianDigits(tableTotal)} پروندهٔ ثبت‌شده
              </p>
              <CommercePagination
                page={tablePage}
                pageSize={TABLE_PAGE_SIZE}
                total={tableTotal}
                onPageChange={setTablePage}
              />
            </div>
          </>
        ) : (
          <div className="p-4">
            <CommerceEmptyState message="هنوز درخواست خریدی ثبت نشده است." />
          </div>
        )}
      </section>
    </div>
  );
}
