'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Boxes,
  CheckCircle2,
  XCircle,
  Clock,
  Download,
  Eye,
  FileEdit,
  Filter,
  GitBranch,
  History,
  Layers,
  ListChecks,
  Pencil,
  Trash2,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { deleteProductionBom } from '@/lib/production-api';
import { CoreApiError } from '@/lib/core-http';
import { csvCell } from '@/lib/csv';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  PRODUCTION_DEFAULT_PAGE_SIZE,
  PRODUCTION_MAX_PAGE_SIZE,
  fetchProductionBomSummary,
  fetchProductionBoms,
  type ProductionBom,
  type ProductionBomPage,
  type ProductionBomStatus,
  type ProductionBomSummary,
} from '@/lib/production-api';
import {
  PRODUCTION_BOM_STATUSES,
  productionBomStatusLabel,
  productionBomStatusTone,
  productionDateLabel,
} from '@/lib/production-labels';
import {
  ProductionBomStatusBadge,
  ProductionCard,
  ProductionEmptyState,
  ProductionPagination,
} from './production-ui';

/**
 * Phase PRODUCTION-REGISTER-REDESIGN: the BOM register — `/home/production`.
 *
 * THE FILTERS ARE EXACTLY THE ROUTE'S. `GET /production/boms` takes `page`, `pageSize`,
 * `search` (omni: title + the two opaque refs) and `status`, plus `projectRef` (exact
 * match); the UI offers those and nothing else. A client-side filter over one page
 * would silently describe a subset while looking like the whole register.
 *
 * THE KPI STRIP IS `GET /production/boms/summary`. No number on the cards is computed
 * client-side — a summary that fails renders «—» rather than a fabricated figure.
 *
 * ROWS OPEN THE DETAIL; the edit pencil (DRAFT only, `production.bom.manage`) opens the
 * real edit route `/home/production/[id]/edit`. «گزارش دگرگونی‌ها» opens the real
 * change-request register at `/home/production/changes` — no invented panel.
 *
 * «خروجی اکسل» exports a REAL CSV: the selected rows when a selection exists, else the
 * full filter-matching register walked page by page from the server — never just the
 * rendered page.
 */

const ROW_ICONS: Record<ProductionBomStatus, typeof Layers> = {
  APPROVED: GitBranch,
  SUBMITTED: ListChecks,
  DRAFT: FileEdit,
  REJECTED: XCircle,
};

const ROW_ICON_CLASSES: Record<ProductionBomStatus, string> = {
  APPROVED: 'text-primary group-hover:bg-primary group-hover:text-primary-foreground',
  SUBMITTED: 'text-sky-600 group-hover:bg-sky-500 group-hover:text-white dark:text-sky-300',
  DRAFT: 'text-muted-foreground group-hover:bg-muted group-hover:text-foreground',
  REJECTED:
    'text-destructive group-hover:bg-destructive/80 group-hover:text-destructive-foreground',
};

function dateTimeLabel(iso: string): { date: string; time: string } {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return { date: '—', time: '' };
  return {
    date: parsed.toLocaleDateString('fa-IR'),
    time: parsed.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
  };
}

function downloadCsv(filename: string, header: string[], rows: string[][]) {
  // FL-3: the shared CSV boundary (`@/lib/csv`) owns quoting AND the formula-marker
  // neutralisation, so a BOM title beginning with `=` or `@` cannot become a formula
  // in the operator's spreadsheet.
  const body = [header, ...rows].map((cols) => cols.map(csvCell).join(',')).join('\n');
  const blob = new Blob(['﻿' + body], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function bomRowCells(bom: ProductionBom): string[] {
  return [
    bom.title,
    bom.projectRef,
    bom.productTreeRef,
    productionBomStatusLabel(bom.status),
    productionDateLabel(bom.updatedAt),
  ];
}

export function ProductionBomListView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('production.bom.read');
  const canManage = enforcePermissions && rbac.permissions.includes('production.bom.manage');
  const [trashTarget, setTrashTarget] = React.useState<{ id: string; title: string } | null>(null);
  const [trashPending, setTrashPending] = React.useState(false);
  const [trashError, setTrashError] = React.useState<string | null>(null);
  const confirmTrash = async () => {
    if (!trashTarget) return;
    setTrashPending(true);
    setTrashError(null);
    try {
      await deleteProductionBom(trashTarget.id);
      setTrashTarget(null);
      reload();
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : 'حذف سند ناموفق بود.');
    } finally {
      setTrashPending(false);
    }
  };

  const [statusFilter, setStatusFilter] = React.useState<ProductionBomStatus | ''>('');
  const [projectFilter, setProjectFilter] = React.useState('');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(PRODUCTION_DEFAULT_PAGE_SIZE);
  const [pageJump, setPageJump] = React.useState('');
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [exporting, setExporting] = React.useState(false);

  const [data, setData] = React.useState<ProductionBomPage | null>(null);
  const [summary, setSummary] = React.useState<ProductionBomSummary | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [httpStatus, setHttpStatus] = React.useState<number | null>(null);
  // Re-arms loading/cleared in every retry/filter handler (same commit as the
  // token bump), so the fetch effect below needs no in-effect setter resets.
  const { token: reloadToken, reload } = useReloadToken(setLoading, (value: null) => {
    setError(value);
    setHttpStatus(value);
  });
  // Live invalidation: a `request.status_changed` frame on the inbox channel means
  // this register's rows may have moved; re-running the authorized fetch is the refresh.
  const inboxVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    // No request before the grants are known, and none without the read the route demands;
    // retrying a 403 cannot succeed.
    if (!isAuthenticated || rbac.isLoading || !canRead) return;

    let active = true;

    fetchProductionBoms({
      page,
      pageSize,
      search: appliedSearch,
      status: statusFilter === '' ? undefined : statusFilter,
      projectRef: projectFilter === '' ? undefined : projectFilter,
    })
      .then((result) => {
        if (!active) return;
        setData(result);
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
    projectFilter,
    appliedSearch,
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

    fetchProductionBomSummary()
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

  const hasActiveFilters = statusFilter !== '' || appliedSearch !== '' || projectFilter !== '';
  const gateSettled = isAuthenticated && !rbac.isLoading && canRead;
  const busy = isLoading || (gateSettled && data === null && error === null);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setAppliedSearch(searchInput.trim());
    setPage(1);
    // Unconditional bump: re-submitting the same query must still ask again.
    reload();
  };

  const clearFilters = () => {
    setStatusFilter('');
    setProjectFilter('');
    setSearchInput('');
    setAppliedSearch('');
    setPage(1);
    reload();
  };

  const jumpToPage = () => {
    const parsed = Number(pageJump);
    const totalPages = data ? Math.ceil(data.total / (data.pageSize || pageSize)) : 0;
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= totalPages) setPage(parsed);
    setPageJump('');
  };

  const exportCsv = async (onlySelected: boolean) => {
    setExporting(true);
    try {
      let rows: ProductionBom[];
      if (onlySelected && selectedIds.length > 0) {
        rows = (data?.items ?? []).filter((bom) => selectedIds.includes(bom.id));
      } else {
        // Walk the WHOLE filtered register, page by page — exporting the rendered page
        // alone would hand the user a partial file that looks complete.
        rows = [];
        const collected: ProductionBom[] = [];
        let cursor = 1;
        for (;;) {
          const chunk = await fetchProductionBoms({
            page: cursor,
            pageSize: PRODUCTION_MAX_PAGE_SIZE,
            search: appliedSearch,
            status: statusFilter === '' ? undefined : statusFilter,
            projectRef: projectFilter === '' ? undefined : projectFilter,
          });
          collected.push(...chunk.items);
          if (collected.length >= chunk.total || chunk.items.length === 0) break;
          cursor += 1;
        }
        rows = collected;
      }
      downloadCsv(
        'bom-register.csv',
        ['عنوان', 'پروژه مبنا', 'درخت محصول', 'وضعیت', 'آخرین ویرایش'],
        rows.map(bomRowCells)
      );
    } catch {
      setError('دریافت خروجی با خطا مواجه شد.');
    } finally {
      setExporting(false);
    }
  };

  if (rbac.isLoading) return <CoreLoading lines={5} />;

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ فهرست BOM به مجوز production.bom.read نیاز دارید." />
    );
  }

  // A server-side 403 replaces the WHOLE surface (platform rule: no access → no partial UI).
  if (error !== null && httpStatus === 403) {
    return <CoreForbidden message={error} />;
  }

  const showInitialLoading = busy && data === null;
  const boms = data?.items ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / (data?.pageSize ?? pageSize)));
  const emptyMessage = hasActiveFilters
    ? 'BOM‌ای با این فیلتر‌ها یافت نشد.'
    : 'هنوز فهرست مواد و قطعاتی ثبت نشده است.';

  const kpis: {
    key: string;
    label: string;
    value: string;
    unit: string;
    icon: typeof Layers;
    iconClass: string;
    foot: React.ReactNode;
  }[] = [
    {
      key: 'items',
      label: 'کل اقلام فعال BOM',
      value: summary ? toPersianDigits(summary.activeItems.toLocaleString('fa-IR')) : '—',
      unit: 'قلم قطعه',
      icon: Boxes,
      iconClass: 'bg-primary/10 text-primary',
      foot: (
        <span className="flex items-center gap-1.5 text-muted-foreground">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          {summary
            ? `${toPersianDigits(String(summary.statusCounts.APPROVED))} فرمول مصوب`
            : 'در انتظار دریافت'}
        </span>
      ),
    },
    {
      key: 'pending',
      label: 'در انتظار باز‌بینی و تأیید',
      value: summary ? toPersianDigits(String(summary.statusCounts.SUBMITTED)) : '—',
      unit: 'فرمول ارجاع‌شده',
      icon: Clock,
      iconClass: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
      foot: (
        <span className="flex items-center gap-1.5 text-sky-600 dark:text-sky-300">
          <span className="h-2 w-2 animate-pulse rounded-full bg-sky-500" aria-hidden="true" />
          {summary && summary.statusCounts.SUBMITTED > 0
            ? 'نیازمند اقدام تأییدکننده'
            : 'صف تأیید خالی است'}
        </span>
      ),
    },
    {
      key: 'changes',
      label: 'تغییرات در جریان',
      value: summary ? toPersianDigits(String(summary.inFlightChanges)) : '—',
      unit: 'درخواست دگرگونی',
      icon: History,
      iconClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
      foot: (
        <Link
          href="/home/production/changes"
          data-testid="production-kpi-changes-link"
          className="flex items-center gap-1 text-emerald-600 underline-offset-4 hover:underline dark:text-emerald-300"
        >
          مشاهدهٔ دفتر دگرگونی‌ها
        </Link>
      ),
    },
    {
      key: 'total',
      label: 'کل فرمول‌های ثبت‌شده',
      value: summary ? toPersianDigits(String(summary.total)) : '—',
      unit: 'ساختار BOM',
      icon: Layers,
      iconClass: 'bg-muted text-muted-foreground',
      foot: (
        <span className="text-muted-foreground">
          {summary
            ? `${toPersianDigits(String(summary.statusCounts.DRAFT))} پیش‌نویس باز`
            : 'در انتظار دریافت'}
        </span>
      ),
    },
  ];

  return (
    <div data-testid="production-bom-list" className="flex flex-col gap-6">
      {/* Hero — title + the honest actions the routes support */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              فهرست مواد و قطعات (BOM)
            </h1>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-primary">
              {toPersianDigits(String(total))} فرمول ثبت‌شده
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            مدیریت و پایش ساختار شکست محصول، فرمول ساخت و درخت قطعات سازمانی با کنترل تغییرات زنده
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="production-export-xlsx"
            disabled={busy || exporting || boms.length === 0}
            onClick={() => void exportCsv(false)}
            className="flex items-center gap-2 rounded-lg bg-muted px-3.5 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download
              className="h-4 w-4 text-emerald-600 dark:text-emerald-300"
              aria-hidden="true"
            />
            خروجی اکسل
          </button>
          <Link
            href="/home/production/changes"
            data-testid="production-changes-report-link"
            className="flex items-center gap-2 rounded-lg bg-muted px-3.5 py-2 text-sm font-medium text-foreground shadow-sm transition hover:bg-muted/70"
          >
            <History className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            گزارش دگرگونی‌ها
          </Link>
          {canManage && (
            <Link
              href="/home/production/new"
              data-testid="production-bom-create-cta"
              className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-md transition hover:bg-primary/90"
            >
              <PlusCircle className="h-5 w-5" aria-hidden="true" />
              ایجاد BOM جدید
            </Link>
          )}
        </div>
      </div>

      {/* KPI strip — every figure is the server summary's */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.key}
            data-testid={`production-kpi-${kpi.key}`}
            className="flex flex-col justify-between rounded-xl border border-border bg-card p-4 shadow-sm transition hover:bg-muted/30"
          >
            <div className="flex items-start justify-between">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{kpi.label}</span>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-bold tracking-tight text-foreground">
                    {kpi.value}
                  </span>
                  <span className="text-xs text-muted-foreground">{kpi.unit}</span>
                </div>
              </div>
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-lg ${kpi.iconClass}`}
              >
                <kpi.icon className="h-5 w-5" aria-hidden="true" />
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-border/60 pt-2 text-xs">
              {kpi.foot}
            </div>
          </div>
        ))}
      </div>

      {/* Filter matrix */}
      <ProductionCard testId="production-bom-filters" className="flex flex-col gap-4">
        <form onSubmit={submitSearch}>
          <div className="grid grid-cols-1 items-end gap-4 md:grid-cols-2 lg:grid-cols-12">
            <div className="flex flex-col gap-1.5 lg:col-span-5">
              <label
                htmlFor="production-search"
                className="flex items-center justify-between text-xs text-muted-foreground"
              >
                <span>جست‌وجو بر اساس عنوان یا شناسه</span>
                <span className="text-[11px] text-muted-foreground/70">BOM Code / Project</span>
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  id="production-search"
                  name="search"
                  type="search"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="مثلاً اقلام پروژه یا proj-…"
                  className="w-full rounded-lg bg-muted/60 py-2.5 pl-4 pr-11 text-sm text-foreground shadow-inner outline-none transition placeholder:text-muted-foreground focus:bg-muted/80"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1.5 lg:col-span-3">
              <label
                id="production-status-label"
                htmlFor="production-status"
                className="text-xs text-muted-foreground"
              >
                وضعیت مصوبه
              </label>
              <CoreSelect
                id="production-status"
                ariaLabelledBy="production-status-label"

                name="status"
                value={statusFilter}
                onChange={(next) => {
                  setStatusFilter(next as ProductionBomStatus | '');
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'همه وضعیت‌ها' },
                  ...PRODUCTION_BOM_STATUSES.map((status) => ({
                    value: status,
                    label: productionBomStatusLabel(status),
                  })),
                ]}
                triggerClassName="flex w-full items-center justify-between gap-2 rounded-lg bg-muted/60 px-4 py-2.5 text-sm text-foreground shadow-inner outline-none transition focus:bg-muted/80"
              />
            </div>

            <div className="flex flex-col gap-1.5 lg:col-span-2">
              <label
                id="production-project-label"
                htmlFor="production-project"
                className="text-xs text-muted-foreground"
              >
                درخت محصول / پروژه
              </label>
              <CoreSelect
                id="production-project"
                ariaLabelledBy="production-project-label"

                name="projectRef"
                value={projectFilter}
                onChange={(next) => {
                  setProjectFilter(next);
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'همه پروژه‌ها' },
                  ...(summary?.projectRefs ?? []).map((ref) => ({ value: ref, label: ref })),
                ]}
                triggerClassName="flex w-full items-center justify-between gap-2 rounded-lg bg-muted/60 px-4 py-2.5 text-sm text-foreground shadow-inner outline-none transition focus:bg-muted/80"
              />
            </div>

            <div className="flex items-center gap-2 lg:col-span-2">
              <button
                type="submit"
                data-testid="production-search-submit"
                className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90"
              >
                <Filter className="h-4 w-4" aria-hidden="true" />
                جست‌وجو
              </button>
              <button
                type="button"
                data-testid="production-search-reset"
                title="باز‌نشانی فیلتر‌ها"
                aria-label="باز‌نشانی فیلتر‌ها"
                onClick={clearFilters}
                className="flex h-11 w-11 items-center justify-center rounded-lg bg-muted text-muted-foreground transition hover:bg-muted/70 hover:text-foreground"
              >
                <RotateCcw className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </form>

        {hasActiveFilters && (
          <div
            data-testid="production-active-filters"
            className="flex flex-wrap items-center gap-2 pt-2"
          >
            <span className="text-xs text-muted-foreground">فیلتر‌های اعمال‌شده:</span>
            {appliedSearch !== '' && (
              <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-foreground">
                جستجو: <strong className="text-primary">{appliedSearch}</strong>
                <button
                  type="button"
                  aria-label="حذف فیلتر جستجو"
                  onClick={() => {
                    setAppliedSearch('');
                    setSearchInput('');
                    setPage(1);
                  }}
                  className="text-muted-foreground transition hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            )}
            {statusFilter !== '' && (
              <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-foreground">
                وضعیت:{' '}
                <strong className="text-primary">{productionBomStatusLabel(statusFilter)}</strong>
                <button
                  type="button"
                  aria-label="حذف فیلتر وضعیت"
                  onClick={() => {
                    setStatusFilter('');
                    setPage(1);
                  }}
                  className="text-muted-foreground transition hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            )}
            {projectFilter !== '' && (
              <span className="flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs text-foreground">
                پروژه: <strong className="text-sky-600 dark:text-sky-300">{projectFilter}</strong>
                <button
                  type="button"
                  aria-label="حذف فیلتر پروژه"
                  onClick={() => {
                    setProjectFilter('');
                    setPage(1);
                  }}
                  className="text-muted-foreground transition hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </span>
            )}
            <button
              type="button"
              data-testid="production-clear-all-filters"
              onClick={clearFilters}
              className="px-2 text-xs text-primary underline-offset-4 hover:underline"
            >
              پاک کردن همه
            </button>
          </div>
        )}
      </ProductionCard>

      {error && (
        <div data-testid="production-bom-list-error">
          <CoreError message={error} onRetry={reload} />
        </div>
      )}

      {showInitialLoading ? (
        <CoreLoading lines={5} />
      ) : boms.length === 0 && !error ? (
        <ProductionEmptyState message={emptyMessage} testId="production-bom-list-empty" />
      ) : (
        <ProductionCard testId="production-bom-list-table" className="overflow-hidden p-0">
          {/* Table status topbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Layers className="h-4 w-4 text-primary" aria-hidden="true" />
                رکورد‌های ساختار قطعات
              </span>
              <span className="rounded bg-muted px-2 py-0.5 text-sky-600 dark:text-sky-300">
                نمایش {toPersianDigits(String(boms.length))} ردیف از{' '}
                {toPersianDigits(String(total))} رکورد
              </span>
            </div>
            <div className="flex items-center gap-2">
              <label
                id="production-page-size-label"
                htmlFor="production-page-size"
                className="text-xs text-muted-foreground"
              >
                تعداد در صفحه:
              </label>
              <CoreSelect
                id="production-page-size"
                ariaLabelledBy="production-page-size-label"

                name="pageSize"
                value={String(pageSize)}
                onChange={(next) => {
                  setPageSize(Number(next));
                  setPage(1);
                }}
                options={[PRODUCTION_DEFAULT_PAGE_SIZE, 50, PRODUCTION_MAX_PAGE_SIZE].map(
                  (size) => ({ value: String(size), label: toPersianDigits(String(size)) })
                )}
                triggerClassName="flex w-full items-center justify-between gap-1.5 rounded bg-muted px-2 py-1 text-xs text-foreground outline-none"
              />
              <div className="h-4 w-px bg-border" aria-hidden="true" />
              <button
                type="button"
                title="تازه‌سازی"
                aria-label="تازه‌سازی فهرست"
                onClick={reload}
                className="rounded p-1 text-muted-foreground transition hover:bg-muted hover:text-foreground"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Desktop table — hidden on narrow screens, where cards take over */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-right text-sm">
              <thead>
                <tr className="select-none bg-muted/30 text-xs text-muted-foreground">
                  <th className="w-12 px-4 py-3.5 text-center">
                    <input
                      type="checkbox"
                      aria-label="انتخاب همهٔ ردیف‌ها"
                      data-testid="production-select-all"
                      checked={boms.length > 0 && boms.every((bom) => selectedIds.includes(bom.id))}
                      onChange={(event) =>
                        setSelectedIds(event.target.checked ? boms.map((bom) => bom.id) : [])
                      }
                      className="cursor-pointer rounded accent-primary"
                    />
                  </th>
                  <th className="px-4 py-3.5 font-semibold">عنوان BOM و شناسه فنی</th>
                  <th className="px-4 py-3.5 font-semibold">پروژه مبنا</th>
                  <th className="px-4 py-3.5 font-semibold">درخت محصول (Product Tree)</th>
                  <th className="px-4 py-3.5 text-center font-semibold">وضعیت مصوبه</th>
                  <th className="px-4 py-3.5 text-center font-semibold">آخرین ویرایش</th>
                  <th className="px-4 py-3.5 text-left font-semibold">عملیات و جزئیات</th>
                </tr>
              </thead>
              <tbody aria-busy={busy} className="divide-y divide-border/60">
                {boms.map((bom) => {
                  const RowIcon = ROW_ICONS[bom.status];
                  const stamp = dateTimeLabel(bom.updatedAt);
                  return (
                    <tr
                      key={bom.id}
                      data-testid="production-bom-row"
                      className="group transition-colors hover:bg-muted/40"
                    >
                      <td className="px-4 py-4 text-center">
                        <input
                          type="checkbox"
                          aria-label={`انتخاب ${bom.title}`}
                          checked={selectedIds.includes(bom.id)}
                          onChange={(event) =>
                            setSelectedIds((prev) =>
                              event.target.checked
                                ? [...prev, bom.id]
                                : prev.filter((id) => id !== bom.id)
                            )
                          }
                          className="cursor-pointer rounded accent-primary"
                        />
                      </td>
                      <td className="px-4 py-4">
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex h-8 w-8 items-center justify-center rounded-lg bg-muted transition-all ${ROW_ICON_CLASSES[bom.status]}`}
                          >
                            <RowIcon className="h-4 w-4" aria-hidden="true" />
                          </div>
                          <div className="flex flex-col">
                            <Link
                              href={`/home/production/${bom.id}`}
                              data-testid={`production-bom-link-${bom.id}`}
                              className="font-bold tracking-tight text-foreground underline-offset-4 hover:underline"
                            >
                              {bom.title}
                            </Link>
                            {bom.comments && (
                              <span className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                                {bom.comments}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className="block text-left text-[13px] text-muted-foreground"
                          dir="ltr"
                        >
                          {bom.projectRef}
                        </span>
                      </td>
                      <td className="px-4 py-4">
                        <span
                          className="block text-left text-xs text-muted-foreground/80"
                          dir="ltr"
                        >
                          {bom.productTreeRef}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-center">
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                            productionBomStatusTone(bom.status) === 'ok'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : productionBomStatusTone(bom.status) === 'info'
                                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : productionBomStatusTone(bom.status) === 'danger'
                                  ? 'bg-destructive/15 text-destructive'
                                  : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              productionBomStatusTone(bom.status) === 'ok'
                                ? 'bg-emerald-500'
                                : productionBomStatusTone(bom.status) === 'info'
                                  ? 'bg-sky-500'
                                  : productionBomStatusTone(bom.status) === 'danger'
                                    ? 'bg-destructive'
                                    : 'bg-muted-foreground'
                            }`}
                            aria-hidden="true"
                          />
                          <span data-testid={`production-bom-status-${bom.status}`}>
                            {productionBomStatusLabel(bom.status)}
                          </span>
                        </span>
                      </td>
                      <td className="px-4 py-4 text-center">
                        <div className="flex flex-col items-center">
                          <span className="text-[13px] text-foreground">{stamp.date}</span>
                          {stamp.time !== '' && (
                            <span className="text-[11px] text-muted-foreground">{stamp.time}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-4 text-left">
                        <div className="flex items-center justify-end gap-1.5 opacity-90 group-hover:opacity-100">
                          <Link
                            href={`/home/production/${bom.id}`}
                            title="مشاهده درخت BOM"
                            aria-label={`مشاهده ${bom.title}`}
                            className="rounded-lg bg-muted p-1.5 text-foreground transition hover:bg-muted/70 hover:text-primary"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          {canManage && bom.status === 'DRAFT' && (
                            <Link
                              href={`/home/production/${bom.id}/edit`}
                              title="ویرایش فرمول"
                              aria-label={`ویرایش ${bom.title}`}
                              className="rounded-lg bg-muted p-1.5 text-foreground transition hover:bg-muted/70 hover:text-sky-600"
                            >
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          )}
                          {canManage && bom.status === 'DRAFT' && (
                            <button
                              type="button"
                              title="حذف پیش‌نویس"
                              aria-label={`حذف ${bom.title}`}
                              data-testid={`production-bom-trash-${bom.id}`}
                              onClick={() => setTrashTarget({ id: bom.id, title: bom.title })}
                              className="rounded-lg bg-muted p-1.5 text-foreground transition hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards — stacked, never a squashed table */}
          <div className="flex flex-col gap-3 p-3 md:hidden">
            {boms.map((bom) => {
              const stamp = dateTimeLabel(bom.updatedAt);
              return (
                <div
                  key={bom.id}
                  data-testid="production-bom-card"
                  className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={`/home/production/${bom.id}`}
                      data-testid={`production-bom-card-link-${bom.id}`}
                      className="font-bold text-foreground underline-offset-4 hover:underline"
                    >
                      {bom.title}
                    </Link>
                    <ProductionBomStatusBadge status={bom.status} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">پروژه مبنا</span>
                      <span className="text-foreground" dir="ltr">
                        {bom.projectRef}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-muted-foreground">درخت محصول</span>
                      <span className="text-foreground" dir="ltr">
                        {bom.productTreeRef}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      آخرین ویرایش: {stamp.date} {stamp.time}
                    </span>
                    {canManage && bom.status === 'DRAFT' && (
                      <Link
                        href={`/home/production/${bom.id}/edit`}
                        aria-label={`ویرایش ${bom.title}`}
                        className="flex items-center gap-1 text-sky-600 dark:text-sky-300"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        ویرایش
                      </Link>
                    )}
                    {canManage && bom.status === 'DRAFT' && (
                      <button
                        type="button"
                        aria-label={`حذف ${bom.title}`}
                        data-testid={`production-bom-trash-${bom.id}`}
                        onClick={() => setTrashTarget({ id: bom.id, title: bom.title })}
                        className="flex items-center gap-1 text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        حذف
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Footer matrix — counter + pager + quick jump (controls hide on one page) */}
          <div className="flex flex-col items-center justify-between gap-3 border-t border-border bg-muted/40 p-4 sm:flex-row">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              نمایش ردیف {toPersianDigits(String((data?.page ?? 1) * pageSize - pageSize + 1))} تا{' '}
              {toPersianDigits(String(Math.min((data?.page ?? 1) * pageSize, total)))} از کل{' '}
              <span className="font-bold text-foreground">{toPersianDigits(String(total))}</span>{' '}
              رکورد ثبتی
              {selectedIds.length > 0 && (
                <span data-testid="production-selected-count" className="text-primary">
                  • انتخاب‌شده: {toPersianDigits(String(selectedIds.length))}
                </span>
              )}
            </p>
            {totalPages > 1 && (
              <div className="flex flex-wrap items-center gap-3">
                <ProductionPagination
                  page={data?.page ?? 1}
                  pageSize={data?.pageSize ?? pageSize}
                  total={total}
                  onPageChange={setPage}
                  disabled={busy}
                />
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <label htmlFor="production-page-jump">پرش به صفحه:</label>
                  <input
                    id="production-page-jump"
                    data-testid="production-page-jump"
                    value={pageJump}
                    onChange={(event) => setPageJump(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        jumpToPage();
                      }
                    }}
                    onBlur={jumpToPage}
                    className="h-7 w-10 rounded bg-muted text-center text-foreground outline-none focus:ring-1 focus:ring-primary"
                  />
                  <span>از {toPersianDigits(String(totalPages))}</span>
                </div>
              </div>
            )}
          </div>
        </ProductionCard>
      )}

      {/* Bottom context panels — each states a REAL surface or link */}
      <div className="mb-2 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-300">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-foreground">صحت‌سنجی خودکار درخت BOM</span>
            <p className="text-xs leading-5 text-muted-foreground">
              در هر ثبت یا ویرایش قلم، ساختار درخت در سرور اعتبار‌سنجی می‌شود و ارسال فرمولِ بدون
              قلم به‌صورت اتمیک رد می‌شود — چرخهٔ بازگشتی هرگز وارد ثبت نمی‌شود.
            </p>
          </div>
        </div>
        <Link
          href="/home/production/changes"
          data-testid="production-panel-changes"
          className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-sm transition hover:bg-muted/40"
        >
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-300">
            <History className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-foreground">دفتر درخواست‌های دگرگونی</span>
            <p className="text-xs leading-5 text-muted-foreground">
              {summary
                ? `${toPersianDigits(String(summary.inFlightChanges))} درخواست تغییر در جریان است — هر دگرگونی پیش از اعمال، مسیر تایید خودش را می‌پیماید.`
                : 'هر دگرگونی پیش از اعمال، مسیر تایید خودش را می‌پیماید.'}
            </p>
          </div>
        </Link>
        <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-foreground">عملیات دسته‌ای سریع</span>
            <CheckCircle2 className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              data-testid="production-export-selected"
              disabled={exporting || selectedIds.length === 0}
              onClick={() => void exportCsv(true)}
              className="flex-1 rounded-lg bg-muted px-2 py-1.5 text-center text-xs font-medium text-foreground transition hover:bg-muted/70 disabled:cursor-not-allowed disabled:opacity-50"
            >
              خروجی اکسل انتخاب‌شده‌ها ({toPersianDigits(String(selectedIds.length))})
            </button>
          </div>
        </div>
      </div>
      {trashTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          data-testid="production-bom-trash-dialog"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-background p-5 shadow-xl">
            <h2 className="text-base font-bold text-foreground">انتقال پیش‌نویس به سطل زباله</h2>
            <p className="mt-2 text-sm leading-7 text-muted-foreground">
              پیش‌نویس «{trashTarget.title}» به سطل زباله منتقل می‌شود و از فهرست خارج می‌گردد؛
              بازیابی آن از «سطل زباله» ممکن است.
            </p>
            {trashError && (
              <p className="mt-2 text-sm text-destructive" role="alert">
                {trashError}
              </p>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setTrashTarget(null);
                  setTrashError(null);
                }}
                disabled={trashPending}
                className="rounded-xl border border-border px-4 py-2 text-sm text-foreground hover:bg-secondary"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={() => void confirmTrash()}
                disabled={trashPending}
                data-testid="production-bom-trash-confirm"
                className="rounded-xl bg-destructive px-4 py-2 text-sm font-semibold text-destructive-foreground hover:opacity-90 disabled:opacity-50"
              >
                {trashPending ? 'در حال انتقال...' : 'انتقال به سطل زباله'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
