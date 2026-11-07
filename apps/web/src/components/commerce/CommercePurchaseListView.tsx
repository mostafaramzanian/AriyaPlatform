'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Ban,
  Download,
  Eye,
  FilePlus2,
  Hourglass,
  ListFilter,
  Pencil,
  Trash2,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  Settings2,
} from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useReloadToken } from '@/hooks/use-reload-token';
import { CoreApiError } from '@/lib/core-http';
import { csvCell } from '@/lib/csv';
import { Button } from '@/components/ui/button';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  COMMERCE_DEFAULT_PAGE_SIZE,
  COMMERCE_DOCUMENT_STATUSES,
  COMMERCE_MAX_PAGE_SIZE,
  fetchCommercePurchaseDocuments,
  trashCommercePurchaseDocument,
  fetchCommercePurchaseSummary,
  type CommerceDocumentStatus,
  type CommercePurchaseDocument,
  type CommercePurchasePage,
  type CommercePurchaseSummary,
} from '@/lib/commerce-api';
import {
  commerceDisplayName,
  commerceDocumentStatusLabel,
  commerceInstantLabel,
  commerceMoneyLabel,
} from '@/lib/commerce-labels';
import { CommerceConfirmDialog } from './CommerceConfirmDialog';
import {
  CommerceCard,
  CommerceDocumentStatusBadge,
  CommerceEmptyState,
  CommercePagination,
} from './commerce-ui';

/**
 * PHASE UI-1 (Stitch corporate redesign): the purchase register — `/home/commerce/purchases`.
 *
 * EVERY CONTROL IS A REAL CONTRACT. `GET /commerce/purchase-documents` takes `page`,
 * `pageSize`, `search` (the document NUMBER), `status` and `costCenter`; the register's
 * stat strip and «واحد سازمانی» options come from the SAME `GET …/summary` aggregate the
 * home KPIs use — `statusCounts`, `inCirculationTotal` and the tenant's DISTINCT stored
 * cost centers. Nothing client-side composes what the server can answer.
 *
 * SELECTION IS REAL. The checkboxes select rows on the loaded page and feed the footer's
 * «انتخاب شده» count and the CSV export — exporting with a selection writes exactly the
 * selected rows, otherwise every row matching the CURRENT filters (paged through the
 * server window, never the visible slice). «چاپ» prints what is on screen.
 *
 * REFETCH KEEPS THE CONTEXT. Filters and the page live in state across failures, an
 * in-place refetch keeps the previous rows visible (with `aria-busy`) instead of blanking
 * the table, and the retry button re-runs the same request rather than resetting anything.
 */

const PAGE_SIZE_OPTIONS = [COMMERCE_DEFAULT_PAGE_SIZE, 50, COMMERCE_MAX_PAGE_SIZE];

/** The four stat cards — each maps to the lifecycle statuses it honestly counts. */
const STAT_CARDS: Array<{
  key: string;
  label: string;
  statuses: CommerceDocumentStatus[];
  /** Which server filter the card applies when clicked — undefined ⇒ display only. */
  applies?: CommerceDocumentStatus;
  icon: React.ElementType;
  tone: string;
}> = [
  {
    key: 'drafts',
    label: 'پیش‌نویس بازرگانی',
    statuses: ['DRAFT'],
    applies: 'DRAFT',
    icon: FilePlus2,
    tone: 'bg-slate-500/10 text-slate-400',
  },
  {
    key: 'review',
    label: 'در حال بررسی فنی/مالی',
    statuses: ['SUBMITTED'],
    applies: 'SUBMITTED',
    icon: Hourglass,
    tone: 'bg-blue-500/10 text-blue-400',
  },
  {
    key: 'approved',
    label: 'تأیید نهایی شده',
    statuses: ['APPROVED'],
    applies: 'APPROVED',
    icon: Settings2,
    tone: 'bg-emerald-500/10 text-emerald-400',
  },
  {
    key: 'rejected',
    label: 'رد شده یا عودت',
    statuses: ['REJECTED', 'CANCELLED'],
    icon: Ban,
    tone: 'bg-rose-500/10 text-rose-400',
  },
];

/** Initials for the requester avatar chip — from the resolved profile, or «؟». */
function requesterInitials(document: CommercePurchaseDocument): string {
  const profile = document.requester.profile;
  const first = (profile?.firstName ?? '').trim();
  const last = (profile?.lastName ?? '').trim();
  const initials = `${first[0] ?? ''}${last[0] ?? ''}`;
  return initials || '؟';
}

/** UTF-8 BOM so Excel reads the Persian columns, one row per document. */
function documentsToCsv(rows: CommercePurchaseDocument[]): string {
  const header = [
    'documentNumber',
    'status',
    'requester',
    'lines',
    'totalAmount',
    'currency',
    'costCenter',
    'updatedAt',
  ].join(',');
  // FL-3: every DATA cell goes through the shared CSV boundary (`@/lib/csv`), which
  // quotes it and neutralises any value a spreadsheet would otherwise evaluate as a
  // formula. The requester name and the cost center are user-written text; the other
  // columns are quoted too, so the rule stays "all cells, one boundary" rather than a
  // per-column judgement the next column silently misses.
  const body = rows.map((document) =>
    [
      csvCell(document.documentNumber),
      csvCell(document.status),
      csvCell(commerceDisplayName(document.requester.profile, '')),
      csvCell(document.lines.length),
      csvCell(document.totalAmount ?? ''),
      csvCell(document.currency ?? ''),
      csvCell(document.costCenter ?? ''),
      csvCell(document.updatedAt),
    ].join(',')
  );
  return `﻿${[header, ...body].join('\r\n')}`;
}

export function CommercePurchaseListView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canManage = rbac.permissions.includes('commerce.manage');
  const [trashTarget, setTrashTarget] = React.useState<CommercePurchaseDocument | null>(null);
  const [trashPending, setTrashPending] = React.useState(false);
  const [trashError, setTrashError] = React.useState<string | null>(null);
  const confirmTrash = async () => {
    if (!trashTarget) return;
    setTrashPending(true);
    setTrashError(null);
    try {
      await trashCommercePurchaseDocument(trashTarget.id);
      setTrashTarget(null);
      reload();
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : 'حذف سند ناموفق بود.');
    } finally {
      setTrashPending(false);
    }
  };

  const [statusFilter, setStatusFilter] = React.useState<CommerceDocumentStatus | ''>('');
  const [costCenterFilter, setCostCenterFilter] = React.useState('');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(COMMERCE_DEFAULT_PAGE_SIZE);

  const [data, setData] = React.useState<{ page: CommercePurchasePage } | null>(null);
  const [summary, setSummary] = React.useState<CommercePurchaseSummary | null>(null);
  const [isLoading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [httpStatus, setHttpStatus] = React.useState<number | null>(null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [exporting, setExporting] = React.useState(false);
  const { token: reloadToken, reload } = useReloadToken(setLoading, (value: null) => {
    setError(value);
    setHttpStatus(value);
  });

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let active = true;
    fetchCommercePurchaseDocuments({
      page,
      pageSize,
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(costCenterFilter ? { costCenter: costCenterFilter } : {}),
      ...(appliedSearch ? { search: appliedSearch } : {}),
    })
      .then((result) => {
        if (!active) return;
        setData({ page: result });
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
    costCenterFilter,
    appliedSearch,
    page,
    pageSize,
    reloadToken,
  ]);

  // The stat strip + unit options ride the register's own aggregate; its failure
  // is NOT the page's failure (the table still stands on the list route).
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let active = true;
    fetchCommercePurchaseSummary()
      .then((result) => {
        if (active) setSummary(result);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, reloadToken]);

  const hasActiveFilters = statusFilter !== '' || appliedSearch !== '' || costCenterFilter !== '';
  const gateSettled = isAuthenticated && !rbac.isLoading && canRead;
  const busy = isLoading || (gateSettled && data === null && error === null);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setAppliedSearch(searchInput.trim());
    setPage(1);
    reload();
  };

  const applyStatus = (status: CommerceDocumentStatus | '') => {
    setStatusFilter(status);
    setPage(1);
  };

  const clearFilters = () => {
    setStatusFilter('');
    setCostCenterFilter('');
    setSearchInput('');
    setAppliedSearch('');
    setPage(1);
    reload();
  };

  const documents = data?.page.items ?? [];
  // Selection is page-scoped: a refetched page intersects it rather than carrying
  // stale ids from a page that is no longer on screen. Derived, never synced state.
  const effectiveSelected = new Set(
    documents.map((document) => document.id).filter((id) => selected.has(id))
  );
  const allSelected =
    documents.length > 0 && documents.every((document) => effectiveSelected.has(document.id));
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(documents.map((document) => document.id)));
  };
  const toggleOne = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /**
   * The export the reference promises: a real CSV of the CURRENT filter set.
   * With a selection it writes exactly the selected rows; without one it pages
   * the server until the register's own total is reached — never the visible slice.
   */
  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows =
        effectiveSelected.size > 0
          ? documents.filter((document) => effectiveSelected.has(document.id))
          : await (async () => {
              const all: CommercePurchaseDocument[] = [];
              let cursor = 1;
              for (;;) {
                const pageResult = await fetchCommercePurchaseDocuments({
                  page: cursor,
                  pageSize: COMMERCE_MAX_PAGE_SIZE,
                  ...(statusFilter ? { status: statusFilter } : {}),
                  ...(costCenterFilter ? { costCenter: costCenterFilter } : {}),
                  ...(appliedSearch ? { search: appliedSearch } : {}),
                });
                all.push(...pageResult.items);
                if (all.length >= pageResult.total || pageResult.items.length === 0) break;
                cursor += 1;
              }
              return all;
            })();
      const blob = new Blob([documentsToCsv(rows)], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement('a');
      anchor.href = url;
      anchor.download = `purchase-documents-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  if (rbac.isLoading) {
    return <CoreLoading lines={5} />;
  }

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ درخواست‌های خرید به مجوز commerce.read نیاز دارید." />
    );
  }

  if (error !== null && httpStatus === 403) {
    return <CoreForbidden message={error} />;
  }

  const showInitialLoading = busy && data === null;
  const emptyMessage = hasActiveFilters
    ? 'درخواستی با این فیلتر‌ها یافت نشد.'
    : 'هنوز درخواست خریدی ثبت نشده است.';
  const pageTotal = data?.page.total ?? null;
  const rangeStart =
    data && documents.length > 0 ? (data.page.page - 1) * data.page.pageSize + 1 : 0;
  const rangeEnd = data && documents.length > 0 ? rangeStart + documents.length - 1 : 0;
  const circulationMoney = summary ? commerceMoneyLabel(summary.inCirculationTotal, 'IRR') : null;

  return (
    <div data-testid="commerce-purchase-list">
      {/* Hero — عنوان + آمار زنده + CTA */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center gap-4">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Receipt className="h-6 w-6" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold text-foreground sm:text-2xl">درخواست‌های خرید</h1>
              {pageTotal !== null && (
                <span className="rounded-full bg-emerald-500/10 px-3 py-0.5 text-xs font-medium text-emerald-500">
                  {toPersianDigits(pageTotal)} سند فعال
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground sm:text-sm">
              فهرست، رهگیری وضعیت و سوابق کلیه درخواست‌های خرید در زنجیره تأمین سازمان
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {circulationMoney && (
            <span className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-secondary px-3 py-2 text-xs text-muted-foreground">
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
              مجموع در گردش:
              <span className="font-semibold text-foreground" dir="ltr">
                {circulationMoney}
              </span>
            </span>
          )}
          {canManage && (
            <Link
              href="/home/commerce/purchases/new"
              data-testid="commerce-purchase-create-cta"
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:bg-primary/90"
            >
              <FilePlus2 className="h-4 w-4" aria-hidden="true" />
              درخواست خرید جدید
            </Link>
          )}
        </div>
      </div>

      {/* Stat strip — four lifecycle cohorts from the summary aggregate */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {STAT_CARDS.map((card) => {
          const count = summary
            ? card.statuses.reduce((acc, status) => acc + (summary.statusCounts[status] ?? 0), 0)
            : null;
          const Icon = card.icon;
          const clickable = card.applies !== undefined;
          return (
            <button
              key={card.key}
              type="button"
              disabled={!clickable}
              onClick={() => clickable && applyStatus(card.applies as CommerceDocumentStatus)}
              aria-pressed={clickable && statusFilter === card.applies}
              className={`flex items-center justify-between gap-3 rounded-2xl border p-4 text-start transition ${
                clickable && statusFilter === card.applies
                  ? 'border-primary bg-primary/5'
                  : 'border-border bg-card hover:border-primary/40'
              } ${clickable ? '' : 'cursor-default'}`}
            >
              <span className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">{card.label}</span>
                <span className="text-xl font-bold text-foreground">
                  {count !== null ? toPersianDigits(count) : '—'}
                </span>
              </span>
              <span
                className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${card.tone}`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
            </button>
          );
        })}
      </div>

      {/* Filter bar — the route's own predicates only */}
      <CommerceCard className="mb-4" testId="commerce-purchase-filters">
        <form onSubmit={submitSearch} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[2fr_1fr_1fr]">
            <div className="flex flex-col gap-1">
              <label htmlFor="commerce-search" className="text-xs text-muted-foreground">
                جستجو بر اساس شمارهٔ سند
              </label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <input
                  id="commerce-search"
                  name="search"
                  type="search"
                  value={searchInput}
                  onChange={(event) => setSearchInput(event.target.value)}
                  placeholder="مثلاً PR-1405-00052 یا مدیریت مالی..."
                  className="h-10 w-full rounded-xl border border-border bg-background pe-3 ps-9 text-sm text-foreground outline-none transition focus:border-ring"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label
                id="commerce-status-label"
                htmlFor="commerce-status"
                className="text-xs text-muted-foreground"
              >
                وضعیت سند
              </label>
              <CoreSelect
                id="commerce-status"
                ariaLabelledBy="commerce-status-label"

                name="status"
                value={statusFilter}
                onChange={(next) => {
                  setStatusFilter(next as CommerceDocumentStatus | '');
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'همهٔ وضعیت‌ها' },
                  ...COMMERCE_DOCUMENT_STATUSES.map((status) => ({
                    value: status,
                    label: commerceDocumentStatusLabel(status),
                  })),
                ]}
                triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                id="commerce-cost-center-label"
                htmlFor="commerce-cost-center"
                className="text-xs text-muted-foreground"
              >
                واحد سازمانی
              </label>
              <CoreSelect
                id="commerce-cost-center"
                ariaLabelledBy="commerce-cost-center-label"

                name="costCenter"
                value={costCenterFilter}
                onChange={(next) => {
                  setCostCenterFilter(next);
                  setPage(1);
                }}
                options={[
                  { value: '', label: 'تمامی واحد‌ها' },
                  ...(summary?.costCenters ?? []).map((center) => ({
                    value: center,
                    label: center,
                  })),
                ]}
                triggerClassName="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy} aria-label="جستجو" className="gap-2 text-sm">
                <ListFilter className="h-4 w-4" aria-hidden="true" />
                {busy ? 'در حال جستجو…' : 'اعمال فیلتر'}
              </Button>
              <button
                type="button"
                onClick={reload}
                disabled={busy}
                aria-label="به‌روزرسانی"
                className="grid h-10 w-10 place-items-center rounded-xl border border-border text-muted-foreground transition hover:bg-secondary hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  data-testid="commerce-clear-filters"
                  className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  حذف فیلتر‌ها
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">
                {pageTotal !== null && documents.length > 0
                  ? `نمایش ${toPersianDigits(rangeStart)} تا ${toPersianDigits(rangeEnd)} از ${toPersianDigits(pageTotal)} مورد`
                  : ''}
              </span>
              <label id="commerce-page-size-label" htmlFor="commerce-page-size" className="sr-only">
                تعداد سطر
              </label>
              <CoreSelect
                id="commerce-page-size"
                ariaLabelledBy="commerce-page-size-label"

                name="pageSize"
                value={String(pageSize)}
                onChange={(next) => {
                  setPageSize(Number(next));
                  setPage(1);
                }}
                options={PAGE_SIZE_OPTIONS.map((size) => ({
                  value: String(size),
                  label: `تعداد سطر: ${toPersianDigits(size)}`,
                }))}
                triggerClassName="flex h-9 w-full items-center justify-between gap-1.5 rounded-xl border border-border bg-background px-2 text-xs text-foreground outline-none transition focus:border-ring"
              />
              <button
                type="button"
                onClick={exportCsv}
                disabled={busy || exporting || documents.length === 0}
                title={
                  effectiveSelected.size > 0
                    ? `خروجی ${toPersianDigits(effectiveSelected.size)} ردیف انتخاب‌شده`
                    : 'خروجی اکسل همهٔ ردیف‌های مطابق فیلتر'
                }
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-3 text-xs text-foreground transition hover:bg-secondary disabled:opacity-50"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                اکسل (XLSX)
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border px-3 text-xs text-foreground transition hover:bg-secondary"
              >
                <Printer className="h-4 w-4" aria-hidden="true" />
                چاپ
              </button>
            </div>
          </div>
        </form>
      </CommerceCard>

      {showInitialLoading ? (
        <CoreLoading lines={6} />
      ) : error && data === null ? (
        <CoreError message={error} onRetry={reload} />
      ) : (
        <CommerceCard testId="commerce-purchase-results">
          {error && (
            <div className="mb-4">
              <CoreError message={error} onRetry={reload} />
            </div>
          )}

          {documents.length === 0 ? (
            <CommerceEmptyState
              testId="commerce-purchase-empty"
              message={emptyMessage}
              action={
                hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="text-sm text-primary underline-offset-4 hover:underline"
                  >
                    حذف فیلتر‌ها
                  </button>
                ) : undefined
              }
            />
          ) : (
            <div aria-busy={busy}>
              {/* Desktop: a real table with real headers (sticky identities, aligned numbers). */}
              <table className="hidden w-full border-collapse text-sm md:table">
                <caption className="sr-only">فهرست درخواست‌های خرید</caption>
                <thead>
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    <th scope="col" className="w-10 py-3 pe-2 text-start font-medium">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleAll}
                        aria-label="انتخاب همهٔ ردیف‌های این صفحه"
                        className="h-4 w-4 rounded border-border accent-primary"
                      />
                    </th>
                    <th scope="col" className="py-3 pe-3 text-start font-medium">
                      شمارهٔ سند
                    </th>
                    <th scope="col" className="py-3 pe-3 text-start font-medium">
                      وضعیت
                    </th>
                    <th scope="col" className="py-3 pe-3 text-start font-medium">
                      درخواست‌کننده
                    </th>
                    <th scope="col" className="py-3 pe-3 text-end font-medium">
                      تعداد ردیف
                    </th>
                    <th scope="col" className="py-3 pe-3 text-end font-medium">
                      جمع کل (ریال)
                    </th>
                    <th scope="col" className="py-3 pe-3 text-start font-medium">
                      آخرین بهروز‌رسانی
                    </th>
                    <th scope="col" className="py-3 text-end font-medium">
                      عملیات
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((document) => (
                    <tr
                      key={document.id}
                      data-testid={`commerce-purchase-row-${document.documentNumber}`}
                      className={`border-b border-border transition last:border-0 ${
                        effectiveSelected.has(document.id) ? 'bg-primary/5' : ''
                      }`}
                    >
                      <td className="py-3 pe-2">
                        <input
                          type="checkbox"
                          checked={effectiveSelected.has(document.id)}
                          onChange={() => toggleOne(document.id)}
                          aria-label={`انتخاب سند ${document.documentNumber}`}
                          className="h-4 w-4 rounded border-border accent-primary"
                        />
                      </td>
                      <td className="py-3 pe-3">
                        <Link
                          href={`/home/commerce/purchases/${document.id}`}
                          data-testid={`commerce-purchase-open-${document.documentNumber}`}
                          aria-label={`مشاهدهٔ سند ${document.documentNumber}`}
                          dir="ltr"
                          className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-primary underline-offset-4 hover:underline"
                        >
                          {document.documentNumber}
                        </Link>
                      </td>
                      <td className="py-3 pe-3">
                        <CommerceDocumentStatusBadge status={document.status} />
                      </td>
                      <td className="py-3 pe-3">
                        <span className="inline-flex max-w-[14rem] items-center gap-2 text-foreground">
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-secondary text-[10px] font-semibold text-muted-foreground">
                            {requesterInitials(document)}
                          </span>
                          <span className="truncate">
                            {commerceDisplayName(document.requester.profile, '—')}
                          </span>
                        </span>
                      </td>
                      <td className="py-3 pe-3 text-end text-foreground">
                        {toPersianDigits(document.lines.length)}
                      </td>
                      <td className="py-3 pe-3 text-end font-semibold text-foreground" dir="ltr">
                        {commerceMoneyLabel(document.totalAmount, document.currency)}
                      </td>
                      <td className="py-3 pe-3 text-muted-foreground">
                        <span title={document.updatedAt} dir="ltr" className="text-xs">
                          {commerceInstantLabel(document.updatedAt)}
                        </span>
                      </td>
                      <td className="py-3 text-end">
                        <span className="inline-flex items-center gap-1">
                          <Link
                            href={`/home/commerce/purchases/${document.id}`}
                            aria-label={`باز کردن سند ${document.documentNumber}`}
                            className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                          >
                            <Eye className="h-4 w-4" aria-hidden="true" />
                          </Link>
                          {canManage && document.status === 'DRAFT' && (
                            <Link
                              href={`/home/commerce/purchases/new?edit=${document.id}`}
                              aria-label={`ویرایش سند ${document.documentNumber}`}
                              className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground"
                            >
                              <Pencil className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          )}
                          {canManage && document.status === 'DRAFT' && (
                            <button
                              type="button"
                              title="حذف پیش‌نویس"
                              aria-label={`حذف سند ${document.documentNumber}`}
                              data-testid={`commerce-purchase-trash-${document.documentNumber}`}
                              onClick={() => {
                                setTrashError(null);
                                setTrashTarget(document);
                              }}
                              className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Mobile: the same rows as stacked definition cards — never a squashed table. */}
              <ul className="divide-y divide-border md:hidden">
                {documents.map((document) => (
                  <li
                    key={document.id}
                    data-testid={`commerce-purchase-card-${document.documentNumber}`}
                    className="flex flex-col gap-2 py-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        href={`/home/commerce/purchases/${document.id}`}
                        aria-label={`مشاهدهٔ سند ${document.documentNumber}`}
                        dir="ltr"
                        className="rounded-md bg-muted px-2 py-0.5 text-xs text-primary underline-offset-4 hover:underline"
                      >
                        {document.documentNumber}
                      </Link>
                      <CommerceDocumentStatusBadge status={document.status} />
                      {canManage && document.status === 'DRAFT' && (
                        <button
                          type="button"
                          aria-label={`حذف سند ${document.documentNumber}`}
                          data-testid={`commerce-purchase-trash-${document.documentNumber}`}
                          onClick={() => {
                            setTrashError(null);
                            setTrashTarget(document);
                          }}
                          className="rounded-lg p-1.5 text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <dl className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <dt className="text-muted-foreground">درخواست‌کننده</dt>
                        <dd className="truncate text-foreground">
                          {commerceDisplayName(document.requester.profile, '—')}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">تعداد ردیف</dt>
                        <dd className="text-foreground">
                          {toPersianDigits(document.lines.length)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">جمع کل</dt>
                        <dd className="text-foreground">
                          {commerceMoneyLabel(document.totalAmount, document.currency)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">آخرین به‌روزرسانی</dt>
                        <dd className="text-foreground" title={document.updatedAt}>
                          {commerceInstantLabel(document.updatedAt)}
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>

              {/* Footer — the window's own arithmetic + the selection count. */}
              {data && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                  <span className="text-xs text-muted-foreground">
                    نمایش ردیف‌های {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{' '}
                    {toPersianDigits(pageTotal ?? 0)} مورد
                    {' • '}
                    انتخاب‌شده: {toPersianDigits(effectiveSelected.size)} مورد
                  </span>
                  <CommercePagination
                    page={data.page.page}
                    pageSize={data.page.pageSize}
                    total={data.page.total}
                    onPageChange={setPage}
                    disabled={busy}
                  />
                </div>
              )}
            </div>
          )}
        </CommerceCard>
      )}

      <CommerceConfirmDialog
        open={trashTarget !== null}
        title="انتقال پیش‌نویس خرید به سطل زباله"
        description={`پیش‌نویس سند «${trashTarget?.documentNumber ?? ''}» به سطل زباله منتقل می‌شود و از فهرست اسناد خرید خارج می‌گردد.`}
        consequences="رکورد حذف فیزیکی نمی‌شود؛ بازیابی آن از «سطل زباله» ممکن است."
        confirmLabel="انتقال به سطل زباله"
        confirmTone="danger"
        pending={trashPending}
        testId="commerce-purchase-trash-dialog"
        onCancel={() => {
          setTrashTarget(null);
          setTrashError(null);
        }}
        onConfirm={() => void confirmTrash()}
      />
      {trashError && (
        <p
          className="mt-2 text-sm text-destructive"
          role="alert"
          data-testid="commerce-purchase-trash-error"
        >
          {trashError}
        </p>
      )}
    </div>
  );
}
