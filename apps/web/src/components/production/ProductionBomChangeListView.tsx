'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  CircleOff,
  Clock,
  Download,
  Eye,
  Filter,
  FolderOpen,
  GitCompare,
  PenTool,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreApiError } from '@/lib/core-http';
import { csvCell } from '@/lib/csv';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  PRODUCTION_DEFAULT_PAGE_SIZE,
  PRODUCTION_MAX_PAGE_SIZE,
  fetchProductionBomChangeRequests,
  fetchProductionBomChangeSummary,
  type ProductionBomChange,
  type ProductionBomChangePage,
  type ProductionBomChangeSummary,
  type ProductionBomStatus,
} from '@/lib/production-api';
import {
  PRODUCTION_BOM_STATUSES,
  productionBomStatusLabel,
  productionDateLabel,
} from '@/lib/production-labels';
import {
  ProductionCard,
  ProductionEmptyState,
  ProductionPagination,
} from './production-ui';

/**
 * Phase PRODUCTION-CHANGES-REDESIGN: the change-request register —
 * `/admin/production/changes`, rebuilt to the Stitch reference anatomy.
 *
 * THE FILTERS ARE EXACTLY THE ROUTE'S. `GET /production/bom-change-requests` takes
 * `page`, `pageSize`, `search` (title), `status`, `projectRef` and `bomId`; the filter
 * console offers those and nothing else.
 *
 * THE KPI STRIP AND THE STATUS PILLS ARE `GET /production/bom-change-requests/summary`.
 * No count on this screen is computed client-side — a summary that fails renders «—»
 * rather than a fabricated figure, and the pill counts name the UNFILTERED register.
 *
 * ROWS OPEN THE DETAIL. «مشاهده تغییرات» and «جزئیات و گردش کار» both land on
 * `/admin/production/changes/[id]`, where the diff rows, the approval actions and the
 * timeline live — no invented panel.
 *
 * «خروجی اکسل» exports a REAL CSV walked page by page from the server with the applied
 * filters — never just the rendered page.
 */

const PILL_DOT: Record<ProductionBomStatus, string> = {
  DRAFT: 'bg-muted-foreground',
  SUBMITTED: 'bg-sky-500',
  APPROVED: 'bg-emerald-500',
  REJECTED: 'bg-destructive',
};

const PILL_CLASSES: Record<ProductionBomStatus, string> = {
  DRAFT: 'bg-muted text-muted-foreground',
  SUBMITTED: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  APPROVED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  REJECTED: 'bg-destructive/15 text-destructive',
};

function statusPill(status: ProductionBomStatus) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${PILL_CLASSES[status]}`}
      data-testid={`production-bom-status-${status}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${PILL_DOT[status]}`} aria-hidden="true" />
      {productionBomStatusLabel(status)}
    </span>
  );
}

function initialsOf(id: string): string {
  const compact = id.replace(/[^a-zA-Z]/g, '');
  return (compact.slice(0, 2) || 'کاربر').toUpperCase();
}

export function ProductionBomChangeListView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('production.bom.read');
  const canManage = enforcePermissions && rbac.permissions.includes('production.bom.manage');

  const [statusFilter, setStatusFilter] = React.useState<string>('');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [projectInput, setProjectInput] = React.useState('');
  const [appliedProject, setAppliedProject] = React.useState('');
  const [bomInput, setBomInput] = React.useState('');
  const [appliedBom, setAppliedBom] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(PRODUCTION_DEFAULT_PAGE_SIZE);
  const [exporting, setExporting] = React.useState(false);

  const [data, setData] = React.useState<ProductionBomChangePage | null>(null);
  const [summary, setSummary] = React.useState<ProductionBomChangeSummary | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [httpStatus, setHttpStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared in the retry handler (same commit as the token
  // bump), so the fetch effect below needs no in-effect setter resets.
  const { token: reloadToken, reload } = useReloadToken(setLoading, (value: null) => { setError(value); setHttpStatus(value); });
  // Live invalidation: a `request.status_changed` frame on the inbox channel means
  // this register's rows may have moved; re-running the authorized fetch is the refresh.
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    // No request before the grants are known, and none without the read the route demands;
    // retrying a 403 cannot succeed.
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;

    fetchProductionBomChangeRequests({
      page,
      pageSize,
      search: appliedSearch,
      status: statusFilter === '' ? undefined : statusFilter,
      projectRef: appliedProject,
      bomId: appliedBom,
    })
      .then((result) => {
        if (!active) return;
        setData(result);
        setPageSize(result.pageSize);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setHttpStatus(err instanceof CoreApiError ? err.status : null);
        setError(err instanceof Error ? err.message : 'دریافت اطلاعات با خطا مواجه شد.');
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    isAuthenticated,
    rbac.isLoading,
    canRead,
    statusFilter,
    appliedSearch,
    appliedProject,
    appliedBom,
    page,
    pageSize,
    reloadToken,
    inboxVersion,
  ]);

  React.useEffect(() => {
    // The KPI strip is independent of the register page: a summary outage must not
    // blank the list, so this read settles into its own state and degrades to «—».
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;

    fetchProductionBomChangeSummary()
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch(() => {
        if (active) setSummary(null);
      });

    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, reloadToken, inboxVersion]);

  if (!enforcePermissions && rbac.isLoading) return <CoreLoading lines={5} />;
  if (enforcePermissions && !canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ درخواست‌های تغییر BOM به مجوز production.bom.read نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && httpStatus === 403) {
    return <CoreForbidden message={error} />;
  }

  const rows = data?.items ?? [];
  const total = data?.total ?? 0;
  const gateSettled = isAuthenticated && !rbac.isLoading && canRead;
  const busy = isLoading || (gateSettled && data === null && error === null);
  const showInitialLoading = busy && data === null;
  const hasActiveFilters =
    appliedSearch.length > 0 ||
    appliedProject.length > 0 ||
    appliedBom.length > 0 ||
    statusFilter !== '';
  const emptyMessage = hasActiveFilters
    ? 'درخواست تغییری با این فیلترها یافت نشد.'
    : 'هنوز درخواست تغییری ثبت نشده است.';

  const applyFilters = (event: React.FormEvent) => {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput);
    setAppliedProject(projectInput);
    setAppliedBom(bomInput);
    reload();
  };

  const clearFilters = () => {
    setSearchInput('');
    setProjectInput('');
    setBomInput('');
    setStatusFilter('');
    setPage(1);
    setAppliedSearch('');
    setAppliedProject('');
    setAppliedBom('');
    reload();
  };

  const selectStatus = (status: string) => {
    setStatusFilter(status);
    setPage(1);
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      // Walk the WHOLE filtered register, page by page — exporting the rendered page
      // alone would hand the user a partial file that looks complete.
      const collected: ProductionBomChange[] = [];
      let cursor = 1;
      for (;;) {
        const chunk = await fetchProductionBomChangeRequests({
          page: cursor,
          pageSize: PRODUCTION_MAX_PAGE_SIZE,
          search: appliedSearch,
          status: statusFilter === '' ? undefined : statusFilter,
          projectRef: appliedProject,
          bomId: appliedBom,
        });
        collected.push(...chunk.items);
        if (collected.length >= chunk.total || chunk.items.length === 0) break;
        cursor += 1;
      }
      const body = [
        ['عنوان', 'پروژه مرتبط', 'شناسه BOM', 'درخواست‌کننده', 'تاییدکننده', 'وضعیت', 'تاریخ ثبت'],
        ...collected.map((change) => [
          change.title,
          change.projectRef,
          change.bomId,
          change.requesterUserId,
          change.approverUserId ?? '',
          productionBomStatusLabel(change.status as ProductionBomStatus),
          productionDateLabel(change.requestDate),
        ]),
      ]
        .map((cols) => cols.map(csvCell).join(','))
        .join('\n');
      const blob = new Blob(['﻿' + body], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'bom-change-requests.csv';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setError('دریافت خروجی با خطا مواجه شد.');
    } finally {
      setExporting(false);
    }
  };

  const kpis = [
    {
      key: 'pending',
      label: 'در انتظار تأیید مهندسی',
      value: summary ? toPersianDigits(String(summary.statusCounts.SUBMITTED)) : '—',
      unit: 'مورد فعال',
      icon: Clock,
      valueClass: 'text-sky-600 dark:text-sky-300',
      iconClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
      foot: <span className="flex items-center gap-1 text-sky-600 dark:text-sky-300"><Clock className="h-3.5 w-3.5" aria-hidden="true" />در صف تصمیم‌گیری</span>,
    },
    {
      key: 'approved',
      label: 'تصویب‌شده در ۳۰ روز اخیر',
      value: summary ? toPersianDigits(String(summary.approvedLast30Days)) : '—',
      unit: 'مورد تایید',
      icon: CheckCircle2,
      valueClass: 'text-emerald-600 dark:text-emerald-300',
      iconClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
      foot: <span className="text-muted-foreground">بر مبنای تاریخ تصمیم (decidedAt)</span>,
    },
    {
      key: 'rework',
      label: 'رد شده یا نیازمند بازنگری',
      value: summary ? toPersianDigits(String(summary.rework)) : '—',
      unit: 'مورد اصلاحی',
      icon: CircleOff,
      valueClass: 'text-destructive',
      iconClass: 'bg-destructive/10 text-destructive',
      foot: <span className="text-muted-foreground">رد نهایی + برگشت برای اصلاح</span>,
    },
    {
      key: 'drafts',
      label: 'پیش‌نویس‌ها و آماده ارسال',
      value: summary ? toPersianDigits(String(summary.statusCounts.DRAFT)) : '—',
      unit: 'در حال ویرایش',
      icon: PenTool,
      valueClass: 'text-primary',
      iconClass: 'bg-primary/10 text-primary',
      foot: <span className="text-muted-foreground">{summary ? `از مجموع ${toPersianDigits(String(summary.total))} درخواست` : 'در انتظار دریافت'}</span>,
    },
  ];

  const inputClass =
    'w-full rounded-lg bg-muted/60 py-2.5 pl-3 pr-10 text-sm text-foreground shadow-inner outline-none transition placeholder:text-muted-foreground focus:bg-muted/80 focus:ring-1 focus:ring-primary';

  return (
    <div data-testid="production-change-list" className="flex flex-col gap-6">
      {/* Hero */}
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
        <div className="flex items-center gap-3">
          <span className="flex items-center justify-center rounded-lg bg-primary/15 p-2 text-primary shadow-sm">
            <GitCompare className="h-6 w-6" aria-hidden="true" />
          </span>
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-foreground">
                درخواست‌های تغییر BOM
              </h1>
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-300">
                ECO Hub
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              ثبت، پیگیری و تصمیم‌گیری روی فرآیند تغییر اقلام، مهندسی مجدد و اصلاحات درخت محصول
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="production-change-export-xlsx"
            disabled={busy || exporting || rows.length === 0}
            onClick={() => void exportCsv()}
            className="flex items-center gap-2 rounded-lg bg-muted px-4 py-2.5 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted/70 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            خروجی اکسل
          </button>
          {canManage && (
            <Link
              href="/admin/production/changes/new"
              data-testid="production-change-create-cta"
              className="flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-md transition hover:bg-primary/90 active:scale-95"
            >
              <PlusCircle className="h-5 w-5" aria-hidden="true" />
              ثبت درخواست تغییر
            </Link>
          )}
        </div>
      </div>

      {/* KPI strip — every figure is the server summary's */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.key}
            data-testid={`production-change-kpi-${kpi.key}`}
            className="relative flex items-center justify-between overflow-hidden rounded-xl border border-border bg-card p-4 shadow-sm transition hover:bg-muted/30"
          >
            <div className="z-10 flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">{kpi.label}</span>
              <div className="flex items-baseline gap-2">
                <span className={`text-3xl font-extrabold ${kpi.valueClass}`}>{kpi.value}</span>
                <span className="text-xs text-muted-foreground">{kpi.unit}</span>
              </div>
              <div className="text-[11px]">{kpi.foot}</div>
            </div>
            <div className={`flex h-12 w-12 items-center justify-center rounded-xl shadow-sm ${kpi.iconClass}`}>
              <kpi.icon className="h-6 w-6" aria-hidden="true" />
            </div>
          </div>
        ))}
      </div>

      {/* Filter console */}
      <ProductionCard testId="production-change-filters" className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Filter className="h-4 w-4 text-primary" aria-hidden="true" />
            فیلتر و پایش پیشرفته درخواست‌ها
          </span>
          <button
            type="button"
            data-testid="production-change-search-clear"
            onClick={clearFilters}
            className="flex items-center gap-1 text-xs text-muted-foreground transition hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            بازنشانی فیلترها
          </button>
        </div>

        <form
          onSubmit={applyFilters}
          className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-12"
        >
          <div className="flex flex-col gap-1.5 lg:col-span-4">
            <label htmlFor="production-change-search" className="text-xs text-muted-foreground">
              جستجو بر اساس عنوان
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                id="production-change-search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="مثال: تغییر آلیاژ…"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 lg:col-span-3">
            <label htmlFor="production-change-project" className="text-xs text-muted-foreground">
              پروژه
            </label>
            <div className="relative">
              <FolderOpen className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                id="production-change-project"
                value={projectInput}
                onChange={(event) => setProjectInput(event.target.value)}
                placeholder="مثال: proj-chg-…"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 lg:col-span-2">
            <label htmlFor="production-change-bom" className="text-xs text-muted-foreground">
              شناسه BOM
            </label>
            <div className="relative">
              <GitCompare className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                id="production-change-bom"
                value={bomInput}
                onChange={(event) => setBomInput(event.target.value)}
                placeholder="کد ساختار مواد…"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 lg:col-span-2">
            <label id="production-change-status-label" htmlFor="production-change-status" className="text-xs text-muted-foreground">
              وضعیت
            </label>
            <CoreSelect
              id="production-change-status"
              ariaLabelledBy="production-change-status-label"
              value={statusFilter}
              onChange={(next) => {
                setStatusFilter(next);
                setPage(1);
              }}
              options={[
                { value: '', label: 'همه وضعیت‌ها' },
                ...PRODUCTION_BOM_STATUSES.map((status) => ({
                  value: status,
                  label: productionBomStatusLabel(status),
                })),
              ]}
              triggerClassName="flex w-full items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2.5 pr-8 text-sm text-foreground shadow-inner outline-none transition focus:bg-muted/80 focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="lg:col-span-1">
            <button
              type="submit"
              data-testid="production-change-search-submit"
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90 active:scale-95"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              جستجو
            </button>
          </div>
        </form>
      </ProductionCard>

      {error && (
        <div data-testid="production-change-list-error">
          <CoreError message={error} onRetry={reload} />
        </div>
      )}

      {showInitialLoading ? (
        <CoreLoading lines={5} />
      ) : rows.length === 0 && !error ? (
        <ProductionEmptyState message={emptyMessage} testId="production-change-list-empty" />
      ) : (
        <ProductionCard testId="production-change-list-table" className="overflow-hidden p-0">
          {/* Status pill strip — counts are the UNFILTERED register's, from the summary */}
          <div className="flex flex-col items-start justify-between gap-3 bg-muted/40 p-4 sm:flex-row sm:items-center">
            <div className="flex w-full items-center gap-2 overflow-x-auto pb-1 sm:w-auto sm:pb-0" role="group" aria-label="فیلتر سریع وضعیت">
              <button
                type="button"
                data-testid="production-pill-all"
                onClick={() => selectStatus('')}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium shadow-sm transition ${
                  statusFilter === ''
                    ? 'bg-muted text-primary'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                }`}
              >
                همه درخواست‌ها
                <span className="rounded-md bg-background px-1.5 text-xs">
                  {summary ? toPersianDigits(String(summary.total)) : toPersianDigits(String(total))}
                </span>
              </button>
              {PRODUCTION_BOM_STATUSES.map((status) => (
                <button
                  key={status}
                  type="button"
                  data-testid={`production-pill-${status}`}
                  onClick={() => selectStatus(status)}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    statusFilter === status
                      ? 'bg-muted text-primary'
                      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${PILL_DOT[status]}`} aria-hidden="true" />
                  {productionBomStatusLabel(status)}
                  <span className="text-xs text-muted-foreground">
                    {summary ? toPersianDigits(String(summary.statusCounts[status])) : '—'}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={reload}
              className="flex items-center gap-1.5 self-end text-xs text-muted-foreground transition hover:text-foreground sm:self-auto"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              همگام‌سازی با پایگاه مهندسی
            </button>
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full border-collapse text-right text-sm">
              <thead>
                <tr className="bg-muted/30 text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="px-4 py-3.5 font-medium">عنوان و کد درخواست</th>
                  <th className="px-4 py-3.5 font-medium">پروژه مرتبط</th>
                  <th className="px-4 py-3.5 font-medium">شناسه BOM</th>
                  <th className="px-4 py-3.5 font-medium">درخواست‌کننده</th>
                  <th className="px-4 py-3.5 font-medium">تاییدکننده نهایی</th>
                  <th className="px-4 py-3.5 text-center font-medium">وضعیت</th>
                  <th className="px-4 py-3.5 font-medium">تاریخ ثبت</th>
                  <th className="px-4 py-3.5 text-center font-medium">عملیات</th>
                </tr>
              </thead>
              <tbody aria-busy={busy} className="divide-y divide-border/40">
                {rows.map((change) => (
                  <tr
                    key={change.id}
                    data-testid="production-change-row"
                    className="group transition-colors hover:bg-muted/40"
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex flex-col">
                        <Link
                          href={`/admin/production/changes/${change.id}`}
                          data-testid={`production-change-link-${change.id}`}
                          className="leading-snug tracking-tight text-primary underline-offset-4 hover:underline"
                        >
                          {change.title}
                        </Link>
                        {change.notes && (
                          <span className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                            {change.notes}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className="block text-left text-xs text-muted-foreground" dir="ltr">
                        {change.projectRef}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className="block max-w-[140px] truncate rounded bg-muted px-2 py-0.5 text-left text-xs text-sky-700 dark:text-sky-300"
                        dir="ltr"
                        title={change.bomId}
                      >
                        {change.bomId.slice(0, 13)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1.5">
                        <div className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-[10px] text-primary">
                          {initialsOf(change.requesterUserId)}
                        </div>
                        <span className="text-xs text-foreground" dir="ltr">
                          {change.requesterUserId}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className="block max-w-[150px] truncate text-left text-[11px] text-muted-foreground"
                        dir="ltr"
                        title={change.approverUserId ?? undefined}
                      >
                        {change.approverUserId ?? '—'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-center">
                      {statusPill(change.status as ProductionBomStatus)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <span className="text-xs text-muted-foreground">
                        {productionDateLabel(change.requestDate)}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 text-center">
                      <div className="flex items-center justify-center gap-1">
                        <Link
                          href={`/admin/production/changes/${change.id}`}
                          title="مشاهده تغییرات (Diff Tree)"
                          aria-label={`مشاهده تغییرات ${change.title}`}
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-primary"
                        >
                          <GitCompare className="h-4 w-4" aria-hidden="true" />
                        </Link>
                        <Link
                          href={`/admin/production/changes/${change.id}`}
                          title="جزئیات و گردش کار"
                          aria-label={`جزئیات ${change.title}`}
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground"
                        >
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards — stacked, never a squashed table */}
          <div className="flex flex-col gap-3 p-3 lg:hidden">
            {rows.map((change) => (
              <div
                key={change.id}
                data-testid="production-change-card"
                className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <Link
                    href={`/admin/production/changes/${change.id}`}
                    className="font-semibold text-foreground underline-offset-4 hover:underline"
                  >
                    {change.title}
                  </Link>
                  {statusPill(change.status as ProductionBomStatus)}
                </div>
                {change.notes && (
                  <p className="line-clamp-2 text-xs text-muted-foreground">{change.notes}</p>
                )}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex flex-col">
                    <span className="text-muted-foreground">پروژه مرتبط</span>
                    <span className="text-foreground" dir="ltr">{change.projectRef}</span>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-muted-foreground">شناسه BOM</span>
                    <span className="truncate text-foreground" dir="ltr" title={change.bomId}>
                      {change.bomId.slice(0, 13)}…
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    {change.requesterUserId} • {productionDateLabel(change.requestDate)}
                  </span>
                  <Link
                    href={`/admin/production/changes/${change.id}`}
                    aria-label={`جزئیات ${change.title}`}
                    className="flex items-center gap-1 text-primary"
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    جزئیات
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {/* Footer matrix */}
          <div className="flex flex-col items-center justify-between gap-3 border-t border-border bg-muted/40 p-4 sm:flex-row">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>نمایش سطرها:</span>
              <CoreSelect
                ariaLabel="تعداد در صفحه"
                value={String(pageSize)}
                onChange={(next) => {
                  setPageSize(Number(next));
                  setPage(1);
                }}
                options={[PRODUCTION_DEFAULT_PAGE_SIZE, 50, PRODUCTION_MAX_PAGE_SIZE].map(
                  (size) => ({ value: String(size), label: `${toPersianDigits(String(size))} مورد` })
                )}
                triggerClassName="flex w-full items-center justify-between gap-1.5 rounded bg-muted px-2 py-1 text-xs text-foreground outline-none"
              />
              <span>
                | نمایش {toPersianDigits(String(rows.length))} از کل{' '}
                {toPersianDigits(String(total))} مورد ثبت‌شده
              </span>
            </div>
            <ProductionPagination
              page={data?.page ?? 1}
              pageSize={data?.pageSize ?? pageSize}
              total={total}
              onPageChange={setPage}
              disabled={busy}
            />
          </div>
        </ProductionCard>
      )}
    </div>
  );
}
