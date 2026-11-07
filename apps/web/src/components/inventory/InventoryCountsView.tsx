'use client';

import * as React from 'react';
import {
  BadgeCheck,
  BookOpen,
  CalendarRange,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Eye,
  FileDown,
  Printer,
  RefreshCw,
  Scale,
  Search,
  Sparkles,
  StopCircle,
  Trash2,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { Button } from '@/components/ui/button';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  cancelCount,
  createCount,
  trashCount,
  enterCountLine,
  fetchCount,
  fetchCounts,
  fetchCountsOverview,
  postCount,
  type InventoryCount,
  type InventoryCountLine,
  type InventoryCountsOverview,
  type InventoryCountStatus,
  type InventoryCountSummary,
} from '@/lib/inventory-api';
import {
  inventoryCountStatusLabel,
  inventoryDateLabel,
  inventoryInstantLabel,
  inventoryQuantityLabel,
  inventoryTimeLabel,
} from '@/lib/inventory-labels';
import {
  InventoryButton,
  InventoryCell,
  InventoryKpiCard,
  InventoryShell,
  InventoryStatusPill,
  InventoryTable,
  InventoryTableBody,
  InventoryTableRow,
  InventoryTableScroll,
  InventoryTableStateRow,
  InventoryTrack,
} from './inventory-kit';
import { IM_BTN, IM_FIELD, IM_GLOW, IM_SELECT_TRIGGER, IM_TYPE } from './inventory-theme';
import { InventoryBadge, InventoryFeedback } from './inventory-ui';
import {
  InventoryConfirmDialog,
  InventoryDialog,
  InventoryField,
  INVENTORY_INPUT_CLASS,
  fetchAllInventoryPages,
  ItemPicker,
  LocationPicker,
  useInventoryLookups,
  useWarehouseLocations,
  WarehousePicker,
} from './inventory-shared';

/**
 * Phase W1-UI (Stitch port): the stock-count workspace — `/home/inventory/counts`.
 *
 * THE TWO-ACTOR RULE IS VISIBLE: entering counts needs `inventory.manage`
 * (data entry), but posting the variances — the act that writes ledger rows
 * with balance effects — needs `inventory.approve`. A caller holding only
 * manage can open a count and enter figures; the «ثبت نهایی» control is
 * absent for them, exactly as the server would refuse it.
 */

const PAGE_SIZE_OPTIONS = [10, 25, 50] as const;

const COUNT_STATUS_FILTERS: Array<{ value: '' | InventoryCountStatus; label: string }> = [
  { value: '', label: 'همه وضعیت‌ها' },
  { value: 'OPEN', label: 'در حال شمارش' },
  { value: 'POSTED', label: 'ثبت‌شده' },
  { value: 'CANCELLED', label: 'لغو‌شده' },
];

/** The «مسئول شمارش» cell's display name — profile, else a system fallback. */
function counterLabel(count: InventoryCountSummary): string {
  const profile = count.counter;
  const name = profile
    ? [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim()
    : '';
  if (name) return name;
  return count.createdByUserId === 'system' ? 'سیستم' : 'کاربر سامانه';
}

/** The «نرخ مغایرت» cell: the share of counted lines whose variance is non-zero. */
function varianceRate(count: InventoryCountSummary): number | null {
  if (count.status !== 'POSTED' || count.countedLines === 0) return null;
  return (count.varianceLines / count.countedLines) * 100;
}

export function InventoryCountsView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');
  const canApprove = rbac.permissions.includes('inventory.approve');

  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState<number>(10);
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  // THE FILTER BAR — the design's own three controls, applied by the SERVER.
  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<'' | InventoryCountStatus>('');
  const [warehouseFilter, setWarehouseFilter] = React.useState('');

  // THE LIST ROWS ARE NOT COUNTS: the list endpoint ships count headers
  // (`lineCount`), never `lines` — only `fetchCount` brings the lines.
  const [rows, setRows] = React.useState<InventoryCountSummary[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<InventoryCountsOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  // The dialog is seeded with the FETCHED detail, never with the row — see openDetail.
  const [detail, setDetail] = React.useState<InventoryCount | null>(null);
  const [openingId, setOpeningId] = React.useState<string | null>(null);
  const [postTarget, setPostTarget] = React.useState<InventoryCount | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<InventoryCountSummary | null>(null);
  const [trashTarget, setTrashTarget] = React.useState<InventoryCountSummary | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [pending, setPending] = React.useState(false);

  const lookups = useInventoryLookups(isAuthenticated && canRead);
  const beginRefresh = React.useCallback(() => {
    setRefreshing(true);
    setError(null);
  }, []);
  const reload = React.useCallback(() => {
    setReloadToken((t) => t + 1);
    setRefreshing(true);
    setError(null);
  }, []);

  // The search box debounces into `search` — typing never fires a request per key.
  React.useEffect(() => {
    const handle = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(handle);
  }, [searchInput]);

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    Promise.all([
      fetchCounts({
        page,
        pageSize,
        status: statusFilter || undefined,
        warehouseId: warehouseFilter || undefined,
        search: search || undefined,
      }),
      // The strip is a SECOND read and never a blocker: a failed overview leaves the
      // table standing with «—» cards, not a dead page.
      Promise.resolve()
        .then(() => fetchCountsOverview())
        .catch(() => null),
    ])
      .then(([result, strip]) => {
        if (cancelled) return;
        setRows(result.items);
        setTotal(result.total);
        setOverview(strip);
        setForbidden(false);
      })
      .catch((err: Error & { status?: number }) => {
        if (cancelled) return;
        if (err.status === 403) setForbidden(true);
        else setError(err.message);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    rbac.isLoading,
    canRead,
    page,
    pageSize,
    statusFilter,
    warehouseFilter,
    search,
    reloadToken,
    sharedVersion,
  ]);

  /**
   * THE DETAIL IS FETCHED BEFORE THE DIALOG OPENS — it is not seeded with the
   * row. A list row is a count HEADER (`InventoryCountSummary`: it has
   * `lineCount` and no `lines`), so mounting `CountDetailDialog` with one is
   * `local.lines === undefined` on the first render and the whole page dies with
   * `can't access property "filter", local.lines is undefined`. The list stays
   * on screen with the pressed row marked busy until the detail lands.
   */
  const openDetail = async (count: InventoryCountSummary) => {
    setOpeningId(count.id);
    setError(null);
    try {
      setDetail(await fetchCount(count.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'دریافت جزئیات شمارش ناموفق بود.');
    } finally {
      setOpeningId(null);
    }
  };

  /** «چاپ صورتجلسه»: the fetched detail rendered as a printable minute sheet. */
  const printCount = async (count: InventoryCountSummary) => {
    setOpeningId(count.id);
    setError(null);
    try {
      const full = await fetchCount(count.id);
      const wh = lookups.warehousesById.get(full.warehouseId);
      printCountSheet(full, wh ? `${wh.code} — ${wh.name}` : full.warehouseId, counterLabel(count));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'دریافت صورتجلسه ناموفق بود.');
    } finally {
      setOpeningId(null);
    }
  };

  /** «خروجی و فرم خام»: the COMPLETE filtered register as CSV — every matching page. */
  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const result = await fetchAllInventoryPages((page, pageSize) =>
        fetchCounts({
          page,
          pageSize,
          status: statusFilter || undefined,
          warehouseId: warehouseFilter || undefined,
          search: search || undefined,
        })
      );
      const header = [
        'شناسه جلسه',
        'کد انبار',
        'نام انبار',
        'وضعیت',
        'تعداد ردیف',
        'ردیف مغایر',
        'مسئول شمارش',
        'تاریخ ثبت',
      ];
      const lines = result.items.map((c) => {
        const wh = lookups.warehousesById.get(c.warehouseId);
        return [
          c.id,
          wh?.code ?? '',
          wh?.name ?? '',
          inventoryCountStatusLabel(c.status),
          String(c.lineCount),
          String(c.varianceLines),
          counterLabel(c),
          new Date(c.createdAt).toISOString(),
        ]
          .map((cell) => `"${cell.replace(/"/g, '""')}"`)
          .join(',');
      });
      const blob = new Blob([`﻿${header.join(',')}\n${lines.join('\n')}`], {
        type: 'text/csv;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'stock-counts.csv';
      anchor.click();
      URL.revokeObjectURL(url);
      if (result.truncated) {
        setFeedback(
          `خروجی شامل ${toPersianDigits(result.items.length)} ردیف از ${toPersianDigits(result.total)} ردیف یافت‌شده شد؛ برای خروجی کامل فیلتر‌ها را محدودتر کنید.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'دریافت خروجی ناموفق بود.');
    } finally {
      setExporting(false);
    }
  };

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی…" />;
  if (forbidden || (enforcePermissions && !canRead)) {
    return <CoreForbidden message="دسترسی به شمارش موجودی برای شما فعال نیست." />;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(total, page * pageSize);
  const accuracyPercent = overview?.accuracy.percent ?? null;
  const varianceNet = overview?.variance.net ?? 0;

  return (
    <InventoryShell testId="inventory-counts-shell">
      {/* HERO BANNER — status pill, title, description and the action toolbar. */}
      <section className="relative overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-5 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:p-6">
        <div
          aria-hidden="true"
          className={`${IM_GLOW} -left-16 -top-16 h-80 w-80 bg-[var(--im-pria1)]`}
        />
        <div
          aria-hidden="true"
          className={`${IM_GLOW} -bottom-16 end-1/4 h-64 w-64 bg-[var(--im-grna12)]`}
        />
        <div className="relative z-10 flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
          <div className="flex max-w-2xl flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--im-grna25)] bg-[var(--im-grna12)] px-2.5 py-1 text-[0.6875rem] leading-[0.875rem] font-semibold text-[var(--im-grn)]">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--im-grn)]" />
                انبار و موجودی • فعال
              </span>
              <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>
                سامانه ردیابی موجودی زنده و موازنه کاردکس
              </span>
            </div>
            <h1 className={`${IM_TYPE.headlineXl} mt-1 text-[var(--im-fg)]`}>
              شمارش موجودی و انبارگردانی
            </h1>
            <p className={`${IM_TYPE.bodyMd} leading-relaxed text-[var(--im-mut)]`}>
              شمارش فیزیکی، ثبت ادواری و اعمال خودکار مابه‌التفاوت‌ها به‌عنوان سند رسمی{' '}
              <span className="font-semibold text-[var(--im-pri2)]">«اختلاف شمارش»</span> در دفتر
              گردش کالا با اعتبار‌سنجی دو مرحله‌ای.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canManage && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                data-testid="inventory-count-create"
                className="inline-flex items-center gap-2 rounded-[0.75rem] bg-gradient-to-l from-[var(--im-pri)] to-[var(--im-pri4)] px-5 py-2.5 text-[0.875rem] leading-[1.25rem] font-bold text-white shadow-[0_4px_16px_var(--im-pria35)] transition-all hover:scale-[1.01] hover:shadow-[0_4px_22px_var(--im-pria55)] active:scale-[0.99]"
              >
                <ClipboardList className="h-5 w-5" aria-hidden="true" />
                شمارش جدید
              </button>
            )}
            <button
              type="button"
              onClick={reload}
              disabled={loading || refreshing}
              data-testid="inventory-count-refresh"
              className={`${IM_BTN.tool}`}
              title="به‌روزرسانی داده‌ها"
            >
              <RefreshCw
                className={`h-4 w-4 text-[var(--im-cyn)] ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">تازه‌سازی</span>
            </button>
            <button
              type="button"
              onClick={() => void exportCsv()}
              disabled={exporting}
              data-testid="inventory-count-export"
              className={`${IM_BTN.tool}`}
              title="خروجی CSV از جلسه‌ها"
            >
              <FileDown className="h-4 w-4 text-[var(--im-mut)]" aria-hidden="true" />
              {exporting ? 'در حال خروجی…' : 'خروجی و فرم خام'}
            </button>
          </div>
        </div>
      </section>

      {/* KPI METRICS GRID — 4 → 2 → 1 columns. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 xl:grid-cols-4">
        <InventoryKpiCard
          testId="inventory-count-kpi-sessions"
          label="جلسات شمارش انبار"
          value={overview ? toPersianDigits(overview.sessions.total) : '—'}
          icon={<ClipboardList className="h-5 w-5" aria-hidden="true" />}
          accent="primary"
          valuePill={
            <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-faint)]`}>
              جلسه ثبت‌شده
            </span>
          }
          footnote={
            <>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--im-grn)]" />
                {overview ? `${toPersianDigits(overview.sessions.posted)} نهایی‌شده` : '—'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--im-cyn)]" />
                {overview ? `${toPersianDigits(overview.sessions.open)} در حال شمارش` : '—'}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-[var(--im-err)]" />
                {overview ? `${toPersianDigits(overview.sessions.cancelled)} لغو‌شده` : '—'}
              </span>
            </>
          }
        />
        <InventoryKpiCard
          testId="inventory-count-kpi-accuracy"
          label="شاخص تطابق و دقت انبار"
          value={accuracyPercent !== null ? `${toPersianDigits(round1(accuracyPercent))}٪` : '—'}
          icon={<BadgeCheck className="h-5 w-5" aria-hidden="true" />}
          accent="tertiary"
          valuePill={
            overview && (
              <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-grn)]`}>
                {`${toPersianDigits(overview.accuracy.matchedLines)} ردیف منطبق`}
              </span>
            )
          }
          extra={
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <InventoryTrack percent={accuracyPercent ?? 0} accent="tertiary" />
              </div>
              <span className={`${IM_TYPE.labelSm} shrink-0 text-[var(--im-faint)]`}>
                استاندارد ISO
              </span>
            </div>
          }
        />
        <InventoryKpiCard
          testId="inventory-count-kpi-variance"
          label="تراز مغایرت (کسری / فزونی)"
          value={overview ? signedPersian(varianceNet) : '—'}
          icon={<Scale className="h-5 w-5" aria-hidden="true" />}
          accent="secondary"
          valuePill={
            <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-faint)]`}>
              در واحد پایه
            </span>
          }
          footnote={
            <>
              <span className="text-[var(--im-grn)]">
                {overview ? `+${toPersianDigits(overview.variance.surplusLines)} قلم مازاد` : '—'}
              </span>
              <span className="text-[var(--im-faint)]">/</span>
              <span className="text-[var(--im-err)]">
                {overview ? `${toPersianDigits(overview.variance.shortageLines)}- قلم کسری` : '—'}
              </span>
              <span className="rounded bg-[var(--im-elev)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] text-[var(--im-pri2)]">
                تعدیل خودکار
              </span>
            </>
          }
        />
        <InventoryKpiCard
          testId="inventory-count-kpi-last"
          label="آخرین دور کامل انبارگردانی"
          value={
            overview?.lastPosted?.postedAt ? inventoryDateLabel(overview.lastPosted.postedAt) : '—'
          }
          icon={<CalendarRange className="h-5 w-5" aria-hidden="true" />}
          accent="secondary"
          footnote={
            <>
              <span className="text-[var(--im-mut)]">
                {overview?.lastPosted
                  ? (overview.lastPosted.warehouseName ?? overview.lastPosted.warehouseCode ?? '—')
                  : 'هنوز دوره‌ای نهایی نشده'}
              </span>
              {overview?.lastPosted && (
                <span className="rounded-full bg-[var(--im-elev2)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-semibold text-[var(--im-grn)]">
                  بایگانی قطعی
                </span>
              )}
            </>
          }
        />
      </div>

      {/* FILTER BAR — search + status + warehouse + session count, server-applied. */}
      <div className="flex flex-col items-stretch justify-between gap-3 rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-3 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:flex-row md:items-center md:p-4">
        <div className="relative w-full max-w-md flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--im-faint)]"
          />
          <input
            id="count-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="جستجو در شناسه جلسه، یادداشت یا کد/نام انبار..."
            aria-label="فیلتر جلسه‌های شمارش"
            data-testid="inventory-count-search"
            className={`${IM_FIELD} h-10 py-0 ps-10`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/*
            THE FILTER DROPDOWNS ARE `CoreSelect`, NOT `<select>` — a native select's
            popup is OS-drawn and fires no close event (picking the already-selected
            option never even fires `change`), so a focus-tracked chevron can stick
            rotated. `CoreSelect` owns its open state and animates both directions —
            the same motion every other platform dropdown already has.
          */}
          <CoreSelect
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value as '' | InventoryCountStatus);
              setPage(1);
            }}
            ariaLabel="فیلتر وضعیت"
            testId="inventory-count-status-filter"
            options={COUNT_STATUS_FILTERS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
            className="w-40"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <CoreSelect
            value={warehouseFilter}
            onChange={(value) => {
              setWarehouseFilter(value);
              setPage(1);
            }}
            ariaLabel="فیلتر انبار"
            testId="inventory-count-warehouse-filter"
            options={[
              { value: '', label: 'همه انبار‌ها' },
              ...lookups.warehouses.map((wh) => ({
                value: wh.id,
                label: `${wh.code} (${wh.name})`,
              })),
            ]}
            className="w-56"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <span className="inline-flex items-center gap-1.5 rounded-[0.75rem] bg-[var(--im-elev)] px-3 py-2 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-pri2)] shadow-sm">
            <ClipboardList className="h-4 w-4" aria-hidden="true" />
            {toPersianDigits(total)} جلسه
          </span>
        </div>
      </div>

      {/* SESSIONS TABLE — the live register. */}
      <section
        data-testid="inventory-count-panel"
        className="overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] shadow-[0_8px_24px_-4px_var(--im-sha45)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--im-pri)]" />
            <h2 className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>جلسه‌های شمارش فیزیکی</h2>
            <span className="rounded-full bg-[var(--im-pria2)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-semibold text-[var(--im-prit)]">
              پایگاه داده زنده
            </span>
          </div>
        </div>

        {(error || feedback) && (
          <div className="px-5">
            {error && (
              <InventoryFeedback message={error} tone="danger" testId="inventory-count-error" />
            )}
            {feedback && <InventoryFeedback message={feedback} testId="inventory-count-feedback" />}
          </div>
        )}

        <InventoryTableScroll ariaBusy={refreshing}>
          <InventoryTable testId="inventory-count-table">
            <thead>
              <tr className="bg-[var(--im-s0)]/70 text-[0.6875rem] leading-[0.875rem] font-semibold uppercase tracking-wider text-[var(--im-faint)]">
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-right">
                  نام و کد انبار
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  تعداد ردیف
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  وضعیت جلسه
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-right">
                  زمان و تاریخ ثبت
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-right">
                  مسئول شمارش
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  نرخ مغایرت
                </th>
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-left">
                  عملیات مدیریت
                </th>
              </tr>
            </thead>
            <InventoryTableBody>
              {loading && rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-count-loading">
                  در حال دریافت شمارش‌ها...
                </InventoryTableStateRow>
              ) : rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-count-empty">
                  <span className="flex flex-col items-center gap-3">
                    هنوز جلسه شمارشی ثبت نشده است.
                    {canManage && (
                      <InventoryButton variant="primary" onClick={() => setCreateOpen(true)}>
                        <ClipboardList className="h-4 w-4" aria-hidden="true" />
                        نخستین شمارش
                      </InventoryButton>
                    )}
                  </span>
                </InventoryTableStateRow>
              ) : (
                rows.map((c) => {
                  const wh = lookups.warehousesById.get(c.warehouseId);
                  const rate = varianceRate(c);
                  const name = counterLabel(c);
                  return (
                    <InventoryTableRow
                      key={c.id}
                      testId={`inventory-count-${c.id}`}
                      className={c.status === 'OPEN' ? 'bg-[var(--im-wha02)]' : ''}
                    >
                      <InventoryCell variant="strong">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              c.status === 'OPEN'
                                ? 'animate-ping bg-[var(--im-cyn)]'
                                : c.status === 'CANCELLED'
                                  ? 'bg-[var(--im-err)]'
                                  : 'bg-[var(--im-outl)]'
                            }`}
                          />
                          <div className="flex flex-col">
                            <span
                              className={`${IM_TYPE.labelLg} font-bold tracking-tight text-[var(--im-fg)]`}
                            >
                              {wh?.code ?? c.warehouseId}
                            </span>
                            <span className={`${IM_TYPE.labelSm} text-[var(--im-mut)]`}>
                              {wh?.name ?? ''}
                            </span>
                          </div>
                        </div>
                      </InventoryCell>
                      <InventoryCell className="text-center">
                        <span
                          className={`rounded-[0.5rem] bg-[var(--im-elev)] px-2.5 py-1 ${IM_TYPE.labelMd} font-bold ${
                            c.status === 'OPEN' ? 'text-[var(--im-cyn)]' : 'text-[var(--im-fg)]'
                          }`}
                        >
                          {toPersianDigits(c.lineCount)} ردیف
                        </span>
                      </InventoryCell>
                      <InventoryCell className="text-center">
                        {c.status === 'OPEN' ? (
                          <InventoryStatusPill
                            tone="info"
                            testId={`inventory-count-status-${c.status}`}
                            className="shadow-[0_0_12px_var(--im-cyn2a25)]"
                          >
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--im-cyn)]" />
                            در حال شمارش
                          </InventoryStatusPill>
                        ) : (
                          <InventoryStatusPill
                            tone={c.status === 'POSTED' ? 'ok' : 'danger'}
                            testId={`inventory-count-status-${c.status}`}
                          >
                            {c.status === 'POSTED' ? (
                              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <StopCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {inventoryCountStatusLabel(c.status)}
                          </InventoryStatusPill>
                        )}
                      </InventoryCell>
                      <InventoryCell variant="muted">
                        <div className="flex items-center justify-end gap-1.5 tabular-nums">
                          <span>{inventoryTimeLabel(c.createdAt)}</span>
                          <span className="text-[var(--im-faint)]">،</span>
                          <span>{inventoryDateLabel(c.createdAt)}</span>
                          <Clock className="h-4 w-4 text-[var(--im-faint)]" aria-hidden="true" />
                        </div>
                      </InventoryCell>
                      <InventoryCell variant="muted">
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden="true"
                            className={`flex h-6 w-6 items-center justify-center rounded-full text-[0.6875rem] font-bold ${
                              c.status === 'OPEN'
                                ? 'bg-[var(--im-pri)] text-[var(--im-onpri)]'
                                : 'bg-[var(--im-elev2)] text-[var(--im-mut)]'
                            }`}
                          >
                            {name.trim().charAt(0) || '؟'}
                          </span>
                          <span>{name}</span>
                        </div>
                      </InventoryCell>
                      <InventoryCell className="text-center">
                        {c.status === 'OPEN' ? (
                          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>
                            {c.countedLines > 0
                              ? `${toPersianDigits(c.countedLines)} از ${toPersianDigits(c.lineCount)} ردیف`
                              : 'در انتظار ورود داده'}
                          </span>
                        ) : c.status === 'CANCELLED' ? (
                          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>—</span>
                        ) : rate !== null && rate > 0 ? (
                          <span className="inline-flex items-center rounded-full bg-[var(--im-erra18)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-err)]">
                            {toPersianDigits(round1(rate))}٪ مغایرت
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-[var(--im-grna18)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-grn)]">
                            ۰٪ منطبق
                          </span>
                        )}
                      </InventoryCell>
                      <InventoryCell>
                        <div className="flex items-center justify-end gap-2">
                          {c.status === 'OPEN' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void openDetail(c)}
                                disabled={openingId === c.id}
                                aria-busy={openingId === c.id}
                                data-testid={`inventory-count-open-${c.id}`}
                                className="inline-flex items-center gap-1.5 rounded-[0.75rem] bg-[var(--im-cyna25)] px-3.5 py-1.5 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-cynt)] shadow-[0_0_12px_var(--im-cyna3)] transition-colors hover:bg-[var(--im-cyna4)] disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
                                {openingId === c.id ? 'در حال دریافت...' : 'ورود شمارش'}
                              </button>
                              {canManage && (
                                <button
                                  type="button"
                                  onClick={() => setCancelTarget(c)}
                                  title="توقف جلسه"
                                  data-testid={`inventory-count-stop-${c.id}`}
                                  className="rounded-lg bg-[var(--im-elev)] p-1.5 text-[var(--im-mut)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-err)]"
                                >
                                  <StopCircle className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                              {canManage && (
                                <button
                                  type="button"
                                  onClick={() => setTrashTarget(c)}
                                  title="حذف جلسه"
                                  data-testid={`inventory-count-trash-${c.id}`}
                                  className="rounded-lg bg-[var(--im-elev)] p-1.5 text-[var(--im-mut)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-err)]"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void openDetail(c)}
                                disabled={openingId === c.id}
                                aria-busy={openingId === c.id}
                                data-testid={`inventory-count-open-${c.id}`}
                                className={`${IM_BTN.toolSm}`}
                              >
                                <Eye className="h-4 w-4 text-[var(--im-cyn)]" aria-hidden="true" />
                                {openingId === c.id ? 'در حال دریافت...' : 'مشاهده'}
                              </button>
                              {c.status === 'POSTED' && (
                                <button
                                  type="button"
                                  onClick={() => void printCount(c)}
                                  disabled={openingId === c.id}
                                  title="چاپ صورتجلسه"
                                  data-testid={`inventory-count-print-${c.id}`}
                                  className="rounded-lg p-1.5 text-[var(--im-faint)] transition-colors hover:bg-[var(--im-elev)] hover:text-[var(--im-fg)] disabled:opacity-50"
                                >
                                  <Printer className="h-4 w-4" aria-hidden="true" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </InventoryCell>
                    </InventoryTableRow>
                  );
                })
              )}
            </InventoryTableBody>
          </InventoryTable>
        </InventoryTableScroll>

        {/* PAGINATION FOOTER — range text, page-size, page buttons. */}
        <div className="flex flex-col items-center justify-between gap-3 bg-[var(--im-s0)]/80 px-5 py-4 sm:flex-row">
          <div className="flex items-center gap-3 text-[0.75rem] leading-[1.25rem] text-[var(--im-mut)]">
            <span data-testid="inventory-count-range">
              نمایش ردیف {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{' '}
              {toPersianDigits(total)} جلسه انبارگردانی
            </span>
            <span className="h-4 w-px bg-[var(--im-elev2)]" />
            <span className="flex items-center gap-2">
              <span>ردیف در صفحه:</span>
              <CoreSelect
                value={String(pageSize)}
                onChange={(value) => {
                  setPageSize(Number(value));
                  setPage(1);
                }}
                ariaLabel="ردیف در صفحه"
                testId="inventory-count-pagesize"
                options={PAGE_SIZE_OPTIONS.map((size) => ({
                  value: String(size),
                  label: toPersianDigits(size),
                }))}
                triggerClassName="flex h-7 items-center justify-between gap-1.5 rounded-lg bg-[var(--im-elev)] px-2 text-[0.6875rem] leading-[0.875rem] text-[var(--im-fg)] outline-none"
                listClassName="scrollbar-hide"
              />
            </span>
          </div>
          <nav
            aria-label="صفحه‌بندی"
            className="flex items-center gap-1"
            data-testid="inventory-pagination"
          >
            <button
              type="button"
              aria-label="صفحه قبلی"
              data-testid="inventory-page-prev"
              disabled={page <= 1 || refreshing}
              onClick={() => {
                setPage((p) => Math.max(1, p - 1));
                beginRefresh();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--im-elev)] text-[var(--im-faint)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
            {pageNumbers(page, totalPages).map((p) => (
              <button
                key={p}
                type="button"
                aria-current={p === page ? 'page' : undefined}
                data-testid={`inventory-page-${p}`}
                disabled={refreshing}
                onClick={() => {
                  setPage(p);
                  beginRefresh();
                }}
                className={`flex h-8 w-8 items-center justify-center rounded-lg text-[0.6875rem] leading-[0.875rem] transition-colors disabled:cursor-not-allowed ${
                  p === page
                    ? 'bg-[var(--im-pri)] font-bold text-[var(--im-onpri)] shadow-sm'
                    : 'bg-[var(--im-elev)] text-[var(--im-mut)] hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)]'
                }`}
              >
                {toPersianDigits(p)}
              </button>
            ))}
            <button
              type="button"
              aria-label="صفحه بعدی"
              data-testid="inventory-page-next"
              disabled={page >= totalPages || refreshing}
              onClick={() => {
                setPage((p) => Math.min(totalPages, p + 1));
                beginRefresh();
              }}
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--im-elev)] text-[var(--im-faint)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          </nav>
        </div>
      </section>

      {/* POLICY BANNER — the automated variance-settlement note. */}
      <section className="relative flex flex-col items-start justify-between gap-3 overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] p-5 shadow-lg md:flex-row md:items-center">
        <div
          aria-hidden="true"
          className="absolute inset-y-0 end-0 w-1.5 bg-gradient-to-b from-[var(--im-pri3)] via-[var(--im-cyn)] to-[var(--im-grn)]"
        />
        <div className="flex items-start gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[0.75rem] bg-[var(--im-elev)] text-[var(--im-cyn)] shadow-inner">
            <Sparkles className="h-7 w-7" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <span className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>
              فرآیند هوشمند تسویه و ثبت مغایرت‌ها
            </span>
            <p className={`${IM_TYPE.bodySm} max-w-4xl leading-relaxed text-[var(--im-mut)]`}>
              پس از بستن هر جلسه شمارش توسط سرپرست انبار، سیستم به شکل مکانیزه کاردکس تعدادی و ریالی
              را با مقادیر فیزیکی مقایسه کرده و در صورت کشف هرگونه مغایرت، سند اصلاحی{' '}
              <span className="font-bold text-[var(--im-pri2)]">«اختلاف شمارش انبار»</span> را به
              عنوان رکورد حسابداری قطعی صادر و در دفتر گردش کالا درج می‌کند.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`${IM_BTN.tool} cursor-default`}>
            <BookOpen className="h-4 w-4 text-[var(--im-pri2)]" aria-hidden="true" />
            شیوه‌نامه: ثبت نهایی با مجوز «تأیید اختلاف انبار»
          </span>
        </div>
      </section>

      {createOpen && (
        <CountFormDialog
          lookups={lookups}
          onClose={() => setCreateOpen(false)}
          onDone={(message) => {
            setCreateOpen(false);
            setFeedback(message);
            reload();
          }}
        />
      )}

      {detail && (
        <CountDetailDialog
          key={detail.id}
          count={detail}
          lookups={lookups}
          canManage={canManage}
          canApprove={canApprove}
          onClose={() => setDetail(null)}
          onRequestPost={() => setPostTarget(detail)}
        />
      )}

      {/*
        THE POST GUARD. «ثبت نهایی» is the one irreversible action on this screen — it
        appends «اختلاف شمارش» movements and rewrites on-hand — so it must pass a
        confirmation layer, exactly like status changes, movement reversals and transfer
        transitions. The detail dialog only RAISES this layer (`postTarget`); the request
        goes out from here, and the detail dialog closes on BOTH outcomes — on failure so
        the message is not buried behind the sheet, on success because its own copy of the
        session would otherwise keep reading OPEN.
      */}
      <InventoryConfirmDialog
        open={postTarget !== null}
        title="ثبت نهایی شمارش"
        description="اختلاف‌های محاسبه‌شده به‌صورت گردش «اختلاف شمارش» در دفتر ثبت می‌شوند و موجودی اصلاح می‌گردد."
        consequences="این عمل غیر‌قابل واگردانی مستقیم است؛ برای اصلاح باید شمارش جدید یا برگشت ثبت جداگانه انجام شود."
        confirmLabel="ثبت نهایی"
        pending={pending}
        testId="inventory-count-post-dialog"
        onCancel={() => setPostTarget(null)}
        onConfirm={async () => {
          if (!postTarget) return;
          setPending(true);
          try {
            await postCount(postTarget.id);
            setFeedback('شمارش ثبت و اختلاف‌ها در دفتر منعکس شد.');
            setDetail(null);
            setPostTarget(null);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'ثبت نهایی ناموفق بود.');
            setDetail(null);
            setPostTarget(null);
          } finally {
            setPending(false);
          }
        }}
      />

      {/* THE STOP GUARD — «توقف جلسه» forfeits the session's entered figures. */}
      <InventoryConfirmDialog
        open={cancelTarget !== null}
        title="توقف جلسه شمارش"
        description="جلسه در وضعیت «لغو‌شده» بسته می‌شود و هیچ گردشی در دفتر ثبت نمی‌گردد؛ مقادیر وارد‌شده از بین می‌روند."
        consequences="برای ادامه باید جلسه شمارش جدیدی ایجاد شود."
        confirmLabel="توقف جلسه"
        pending={pending}
        testId="inventory-count-cancel-dialog"
        onCancel={() => setCancelTarget(null)}
        onConfirm={async () => {
          if (!cancelTarget) return;
          setPending(true);
          try {
            await cancelCount(cancelTarget.id);
            setFeedback('جلسه شمارش متوقف و لغو شد.');
            setCancelTarget(null);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'توقف جلسه ناموفق بود.');
            setCancelTarget(null);
          } finally {
            setPending(false);
          }
        }}
      />

      {/* THE TRASH GUARD — the OPEN session moves to Central Trash; lines and
          the snapshot stay stored and the card carries the restore path. */}
      <InventoryConfirmDialog
        open={trashTarget !== null}
        title="انتقال جلسه شمارش به سطل زباله"
        description="جلسه از فهرست شمارش‌ها خارج می‌شود؛ خطوط و Snapshot آن حفظ می‌مانند و بازیابی از «سطل زباله» ممکن است."
        confirmLabel="انتقال به سطل زباله"
        pending={pending}
        testId="inventory-count-trash-dialog"
        onCancel={() => setTrashTarget(null)}
        onConfirm={async () => {
          if (!trashTarget) return;
          setPending(true);
          try {
            await trashCount(trashTarget.id);
            setFeedback('جلسه شمارش به سطل زباله منتقل شد.');
            setTrashTarget(null);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'حذف جلسه ناموفق بود.');
            setTrashTarget(null);
          } finally {
            setPending(false);
          }
        }}
      />
    </InventoryShell>
  );
}

// ---------------------------------------------------------------------------
// HELPERS
// ---------------------------------------------------------------------------

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** A signed Persian quantity — «۲۴-» for a deficit, «+۱۲» for a surplus. */
function signedPersian(net: number): string {
  if (net === 0) return '۰';
  const digits = toPersianDigits(Math.abs(Math.round(net * 10) / 10));
  return net < 0 ? `${digits}-` : `${digits}+`;
}

/** 1..N clamped to at most five page buttons centred on the current page. */
function pageNumbers(page: number, totalPages: number): number[] {
  const count = Math.min(totalPages, 5);
  let start = Math.max(1, Math.min(page - 2, totalPages - count + 1));
  return Array.from({ length: count }, () => start++);
}

/**
 * «چاپ صورتجلسه» — a self-contained printable minute sheet. Built in a popup window
 * because the app shell (sidebar, RTL chrome) must not reach the paper copy.
 */
function printCountSheet(count: InventoryCount, warehouseLabel: string, counterName: string) {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) return;
  const rows = count.lines
    .map(
      (line) => `<tr>
        <td>${escapeHtml(line.item?.sku ?? line.itemId)}</td>
        <td>${escapeHtml(line.item?.name ?? '')}</td>
        <td>${escapeHtml(line.locationId || '—')}</td>
        <td>${escapeHtml(inventoryQuantityLabel(line.expectedQty))}</td>
        <td>${escapeHtml(line.countedQty !== null ? inventoryQuantityLabel(line.countedQty) : '—')}</td>
        <td>${escapeHtml(line.variance !== null ? inventoryQuantityLabel(line.variance) : '—')}</td>
      </tr>`
    )
    .join('');
  win.document.write(`<!DOCTYPE html><html dir="rtl" lang="fa"><head><meta charset="utf-8"/>
    <title>صورتجلسه شمارش ${escapeHtml(count.id.slice(0, 8))}</title>
    <style>
      body { font-family: Vazirmatn, Tahoma, sans-serif; margin: 32px; color: #111; }
      h1 { font-size: 18px; } table { width: 100%; border-collapse: collapse; margin-top: 16px; font-size: 12px; }
      th, td { border: 1px solid #999; padding: 6px 8px; text-align: right; }
      th { background: #eee; } .meta { margin: 8px 0; font-size: 13px; }
      .sign { margin-top: 48px; display: flex; justify-content: space-between; font-size: 13px; }
    </style></head><body>
    <h1>صورتجلسه شمارش موجودی و انبارگردانی</h1>
    <p class="meta">انبار: ${escapeHtml(warehouseLabel)} — وضعیت: ${escapeHtml(inventoryCountStatusLabel(count.status))}</p>
    <p class="meta">مسئول شمارش: ${escapeHtml(counterName)} — تاریخ ثبت: ${escapeHtml(inventoryInstantLabel(count.createdAt))}${
      count.postedAt ? ` — تاریخ نهایی: ${escapeHtml(inventoryInstantLabel(count.postedAt))}` : ''
    }</p>
    <table><thead><tr><th>کد کالا</th><th>نام کالا</th><th>محل</th><th>انتظار</th><th>شمارش</th><th>اختلاف</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <div class="sign"><span>امضای مسئول شمارش</span><span>امضای تأییدکننده</span></div>
    </body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// CREATE COUNT — pick warehouse + the cells to count
// ---------------------------------------------------------------------------

function CountFormDialog({
  lookups,
  onClose,
  onDone,
}: {
  lookups: ReturnType<typeof useInventoryLookups>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [warehouseId, setWarehouseId] = React.useState('');
  const [note, setNote] = React.useState('');
  const [lines, setLines] = React.useState<Array<{ itemId: string; locationId: string }>>([
    { itemId: '', locationId: '' },
  ]);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const { locations } = useWarehouseLocations(warehouseId || null);

  const setLine = (index: number, patch: Partial<{ itemId: string; locationId: string }>) => {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!warehouseId || lines.some((l) => !l.itemId)) {
      setError('انبار و کالای هر ردیف الزامی است.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await createCount({
        warehouseId,
        note: note.trim() || undefined,
        lines: lines.map((l) => ({ itemId: l.itemId, locationId: l.locationId || undefined })),
      });
      onDone(
        `جلسه شمارش با ${toPersianDigits(lines.length)} ردیف ایجاد شد — اکنون مقادیر را وارد کنید.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ایجاد شمارش ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  return (
    <InventoryDialog
      open
      title="جلسه شمارش جدید"
      onClose={onClose}
      pending={pending}
      wide
      testId="inventory-count-form-dialog"
      footer={
        <>
          <Button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="border border-border bg-background text-foreground hover:bg-secondary"
          >
            انصراف
          </Button>
          <Button
            type="submit"
            form="inventory-count-form"
            disabled={pending}
            aria-busy={pending}
            className="bg-primary text-primary-foreground"
            data-testid="inventory-count-form-submit"
          >
            {pending ? 'در حال ایجاد…' : 'ایجاد شمارش'}
          </Button>
        </>
      }
    >
      <form id="inventory-count-form" onSubmit={submit}>
        <InventoryField label="انبار" htmlFor="count-wh" required>
          <WarehousePicker
            id="count-wh"
            value={warehouseId}
            onChange={setWarehouseId}
            warehouses={lookups.warehouses}
            disabled={pending}
          />
        </InventoryField>

        <p className="mb-2 text-xs font-medium text-foreground">ردیف‌های شمارش</p>
        {lines.map((line, index) => (
          <div key={index} className="mb-2 flex items-end gap-2">
            <div className="flex-1">
              <ItemPicker
                id={`count-line-item-${index}`}
                value={line.itemId}
                onChange={(v) => setLine(index, { itemId: v })}
                items={lookups.items}
                stockedOnly
                disabled={pending}
              />
            </div>
            <div className="w-40">
              <LocationPicker
                id={`count-line-loc-${index}`}
                value={line.locationId}
                onChange={(v) => setLine(index, { locationId: v })}
                locations={locations}
                disabled={pending || !warehouseId}
              />
            </div>
            {lines.length > 1 && (
              <button
                type="button"
                onClick={() => setLines((prev) => prev.filter((_, i) => i !== index))}
                className="mb-1 rounded-lg border border-border px-2 py-1.5 text-xs text-destructive hover:bg-destructive/10"
                data-testid={`inventory-count-line-remove-${index}`}
              >
                حذف
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => setLines((prev) => [...prev, { itemId: '', locationId: '' }])}
          className="mb-3 rounded-lg border border-dashed border-border px-3 py-1.5 text-xs text-foreground hover:bg-accent"
          data-testid="inventory-count-line-add"
        >
          + افزودن ردیف
        </button>

        <InventoryField label="یادداشت" htmlFor="count-note">
          <input
            id="count-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={INVENTORY_INPUT_CLASS}
            maxLength={500}
          />
        </InventoryField>
        {error && (
          <p
            className="mt-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
          >
            {error}
          </p>
        )}
      </form>
    </InventoryDialog>
  );
}

// ---------------------------------------------------------------------------
// COUNT DETAIL — enter figures, see variances, post (approve)
// ---------------------------------------------------------------------------

function CountDetailDialog({
  count,
  lookups,
  canManage,
  canApprove,
  onClose,
  onRequestPost,
}: {
  count: InventoryCount;
  lookups: ReturnType<typeof useInventoryLookups>;
  canManage: boolean;
  canApprove: boolean;
  onClose: () => void;
  /**
   * THE POST IS NOT SENT FROM HERE. «ثبت نهایی» is the only irreversible action on this
   * surface — it appends «اختلاف شمارش» movements and rewrites on-hand — so the button
   * only ASKS the parent for the confirmation layer (`postTarget`), and the request goes
   * out from that layer's own confirm. This dialog used to call `postCount` straight from
   * the click handler while the parent's `InventoryConfirmDialog` sat unreachable behind
   * `setPostTarget(null)`, i.e. a ledger correction with no confirmation step.
   */
  onRequestPost: () => void;
}) {
  const [inputs, setInputs] = React.useState<Record<string, string>>({});
  const [pendingLine, setPendingLine] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  // Keyed by count id at the mount site — the prop IS the seed.
  const [local, setLocal] = React.useState<InventoryCount>(count);
  const open = local.status === 'OPEN';
  const uncounted = local.lines.filter((l) => l.countedQty === null).length;

  const enter = async (line: InventoryCountLine) => {
    const raw = (inputs[line.id] ?? '').trim();
    const qty = Number(raw);
    if (!raw || !Number.isFinite(qty) || qty < 0) {
      setError(`مقدار شمارش «${line.item?.name ?? line.itemId}» باید عددی غیر‌منفی باشد.`);
      return;
    }
    setPendingLine(line.id);
    setError(null);
    try {
      await enterCountLine(local.id, line.id, qty);
      setLocal(await fetchCount(local.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ورود شمارش ناموفق بود.');
    } finally {
      setPendingLine(null);
    }
  };

  return (
    <InventoryDialog
      open
      title={`شمارش — ${inventoryCountStatusLabel(local.status)}`}
      onClose={onClose}
      wide
      testId="inventory-count-detail-dialog"
      footer={
        <>
          <Button
            type="button"
            onClick={onClose}
            className="border border-border bg-background text-foreground hover:bg-secondary"
          >
            بستن
          </Button>
          {open && canApprove && (
            <Button
              type="button"
              onClick={onRequestPost}
              disabled={uncounted > 0}
              className="bg-primary text-primary-foreground"
              data-testid="inventory-count-post"
            >
              {uncounted > 0
                ? `ثبت نهایی (${toPersianDigits(uncounted)} ردیف باقی)`
                : 'ثبت نهایی اختلاف‌ها'}
            </Button>
          )}
          {open && !canApprove && (
            <span
              className="text-xs text-muted-foreground"
              data-testid="inventory-count-approve-denied"
            >
              ثبت نهایی نیازمند مجوز «تأیید اختلاف انبار» است.
            </span>
          )}
        </>
      }
    >
      {error && <InventoryFeedback message={error} tone="danger" />}
      <div className="overflow-x-auto scrollbar-hide">
        <table className="w-full min-w-[560px] text-sm" data-testid="inventory-count-lines">
          <thead>
            <tr className="border-b border-[var(--im-wha06)] bg-[var(--im-s2b)] text-[0.6875rem] leading-[1rem] tracking-wide text-[var(--im-mut)]">
              <th className="px-3 py-2.5 text-start font-medium">کالا</th>
              <th className="px-3 py-2.5 text-start font-medium">محل</th>
              <th className="px-3 py-2.5 text-end font-medium">انتظار</th>
              <th className="px-3 py-2.5 text-end font-medium">شمارش</th>
              <th className="px-3 py-2.5 text-end font-medium">اختلاف</th>
              {open && canManage && <th className="px-3 py-2.5 text-start font-medium">ورود</th>}
            </tr>
          </thead>
          <tbody>
            {local.lines.map((line) => {
              const item = line.item ?? lookups.itemsById.get(line.itemId);
              const negative = line.variance?.startsWith('-');
              const positive =
                line.variance && !line.variance.startsWith('-') && Number(line.variance) !== 0;
              return (
                <tr
                  key={line.id}
                  className="border-b border-border/60"
                  data-testid={`inventory-count-line-${line.id}`}
                >
                  <td className="px-2 py-2 text-foreground">
                    {item ? `${item.sku} — ${item.name}` : line.itemId}
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">{line.locationId || '—'}</td>
                  <td className="px-2 py-2 text-end text-foreground">
                    {inventoryQuantityLabel(line.expectedQty)}
                  </td>
                  <td className="px-2 py-2 text-end text-foreground">
                    {line.countedQty !== null ? inventoryQuantityLabel(line.countedQty) : '—'}
                  </td>
                  <td
                    className={`px-2 py-2 text-end font-semibold ${negative ? 'text-destructive' : positive ? 'text-emerald-600' : 'text-muted-foreground'}`}
                  >
                    {line.variance !== null ? inventoryQuantityLabel(line.variance) : '—'}
                  </td>
                  {open && canManage && (
                    <td className="px-2 py-2">
                      {line.countedQty === null ? (
                        <span className="flex items-center gap-1.5">
                          <input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            min="0"
                            value={inputs[line.id] ?? ''}
                            onChange={(e) =>
                              setInputs((prev) => ({ ...prev, [line.id]: e.target.value }))
                            }
                            className="w-24 rounded-lg border border-border bg-background px-2 py-1 text-sm"
                            dir="ltr"
                            data-testid={`inventory-count-input-${line.id}`}
                            aria-label={`مقدار شمارش ${item?.name ?? line.itemId}`}
                          />
                          <Button
                            type="button"
                            onClick={() => void enter(line)}
                            disabled={pendingLine === line.id}
                            className="bg-primary px-2 py-1 text-xs text-primary-foreground"
                            data-testid={`inventory-count-enter-${line.id}`}
                          >
                            {pendingLine === line.id ? '…' : 'ثبت'}
                          </Button>
                        </span>
                      ) : (
                        <InventoryBadge tone="ok">ثبت‌شده</InventoryBadge>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open && (
        <p className="mt-3 text-xs text-muted-foreground">
          ردیف‌های بدون اختلاف هیچ گردشی ایجاد نمی‌کنند؛ فقط اختلاف‌های غیر‌صفر در دفتر ثبت می‌شوند.
        </p>
      )}
    </InventoryDialog>
  );
}
