'use client';

import * as React from 'react';
import {
  Building2,
  ClipboardCheck,
  FileDown,
  Info,
  MapPin,
  Package2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Warehouse,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { Button } from '@/components/ui/button';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  createLocation,
  createWarehouse,
  fetchWarehouseLocations,
  fetchWarehouses,
  fetchWarehousesOverview,
  setWarehouseStatus,
  updateLocation,
  updateWarehouse,
  type InventoryLocation,
  type InventoryWarehouse,
  type InventoryWarehouseStatus,
  type WarehousesOverview,
} from '@/lib/inventory-api';
import { inventoryDateLabel } from '@/lib/inventory-labels';
import {
  InventoryButton,
  InventoryCell,
  InventoryKpiCard,
  InventoryShell,
  InventoryTable,
  InventoryTableBody,
  InventoryTableRow,
  InventoryTableScroll,
  InventoryTableStateRow,
  InventoryTrack,
} from './inventory-kit';
import { IM_BTN, IM_FIELD, IM_GLOW, IM_SELECT_TRIGGER, IM_TYPE } from './inventory-theme';
import { InventoryFeedback, InventoryWarehouseStatusBadge } from './inventory-ui';
import {
  InventoryConfirmDialog,
  InventoryDialog,
  InventoryField,
  INVENTORY_INPUT_CLASS,
  fetchAllInventoryPages,
} from './inventory-shared';

/**
 * Phase W1-UI (Stitch port): the warehouse register — `/home/inventory/warehouses`.
 *
 * EVERY CONTROL IS A REAL CONTRACT: the list is `GET /inventory/warehouses`
 * (search + status + stocked + page), the strip is `GET …/warehouses/overview`,
 * creation/edition are the POST/PATCH routes, and activation/deactivation are
 * their own POSTs — with the server's real blockers (held stock, open
 * transfers) surfaced as the refusal message rather than hidden by a disabled
 * button the user cannot explain.
 *
 * LOCATIONS LIVE INSIDE THE WAREHOUSE ROW: expanding a row fetches
 * `GET …/locations` and the add/rename/deactivate controls call the location
 * routes under that warehouse — a location is never addressed outside its
 * warehouse, matching the API's scoping exactly.
 *
 * THE DESIGN'S STATIC CELLS, MADE HONEST: the mock painted a shift-manager
 * column, a pallet-capacity column and an audit-date column. The register
 * renders their REAL equivalents — the session creator's directory profile
 * («مسئول»), the share of storage locations holding a non-zero balance
 * («اشغال فیزیکی»), and the most recent POSTED count («آخرین ممیزی»).
 */

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const;

const STATUS_FILTERS: Array<{ value: '' | InventoryWarehouseStatus; label: string }> = [
  { value: '', label: 'وضعیت انبار (همه موارد)' },
  { value: 'ACTIVE', label: 'فعال و در گردش کالا' },
  { value: 'INACTIVE', label: 'غیر‌فعال / خارج از مدار' },
];

const STOCKED_FILTERS: Array<{ value: '' | 'true' | 'false'; label: string }> = [
  { value: '', label: 'اشغال انبار (همه)' },
  { value: 'true', label: 'دارای موجودی / اشغال‌شده' },
  { value: 'false', label: 'خالی از موجودی' },
];

interface LocationEditor {
  warehouse: InventoryWarehouse;
  locations: InventoryLocation[] | null;
  loading: boolean;
  error: string | null;
}

/** The «مسئول» cell's display name — the creator's profile, else a fallback. */
function managerLabel(w: InventoryWarehouse): string {
  const m = w.manager;
  const name = m ? [m.firstName, m.lastName].filter(Boolean).join(' ').trim() : '';
  return name || 'مدیر انبار';
}

/** The «اشغال فیزیکی» percent: occupied cells over defined cells, null when none. */
function occupancyRate(w: InventoryWarehouse): number | null {
  if (!w.locationCount || w.locationCount === 0) return null;
  return ((w.occupiedLocations ?? 0) / w.locationCount) * 100;
}

export function InventoryWarehousesView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');

  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState<number>(10);
  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<InventoryWarehouseStatus | ''>('');
  const [stockedFilter, setStockedFilter] = React.useState<'' | 'true' | 'false'>('');
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  const [rows, setRows] = React.useState<InventoryWarehouse[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<WarehousesOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [exporting, setExporting] = React.useState(false);

  const [expanded, setExpanded] = React.useState<LocationEditor | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [editTarget, setEditTarget] = React.useState<InventoryWarehouse | null>(null);
  const [statusTarget, setStatusTarget] = React.useState<{ warehouse: InventoryWarehouse; active: boolean } | null>(null);
  const [pending, setPending] = React.useState(false);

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
      fetchWarehouses({
        search: search || undefined,
        status: statusFilter || undefined,
        stocked: stockedFilter || undefined,
        page,
        pageSize,
      }),
      // The strip is a second read and never a blocker: a failed overview leaves
      // the table standing with «—» cards, not a dead page.
      Promise.resolve()
        .then(() => fetchWarehousesOverview())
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
  }, [isAuthenticated, rbac.isLoading, canRead, search, statusFilter, stockedFilter, page, pageSize, reloadToken, sharedVersion]);

  const openLocations = async (warehouse: InventoryWarehouse) => {
    if (expanded?.warehouse.id === warehouse.id) {
      setExpanded(null);
      return;
    }
    setExpanded({ warehouse, locations: null, loading: true, error: null });
    try {
      const locations = await fetchWarehouseLocations(warehouse.id);
      setExpanded({ warehouse, locations, loading: false, error: null });
    } catch (err) {
      setExpanded({
        warehouse,
        locations: null,
        loading: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت محل‌ها',
      });
    }
  };

  /** «خروجی نقشه و اکسل»: the COMPLETE filtered register as CSV — every matching page. */
  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const result = await fetchAllInventoryPages((page, pageSize) =>
        fetchWarehouses({
          search: search || undefined,
          status: statusFilter || undefined,
          stocked: stockedFilter || undefined,
          page,
          pageSize,
        })
      );
      const header = ['کد انبار', 'نام انبار', 'وضعیت', 'تعداد محل', 'محل اشغال‌شده', 'آخرین ممیزی', 'ایجادکننده', 'نشانی'];
      const lines = result.items.map((w) =>
        [
          w.code,
          w.name,
          w.status === 'ACTIVE' ? 'فعال' : 'غیر‌فعال',
          String(w.locationCount ?? 0),
          String(w.occupiedLocations ?? 0),
          w.lastAuditAt ?? '',
          managerLabel(w),
          w.address ?? '',
        ]
          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
          .join(',')
      );
      const blob = new Blob([`﻿${header.join(',')}\n${lines.join('\n')}`], {
        type: 'text/csv;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'warehouses.csv';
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
    return <CoreForbidden message="دسترسی به ماژول انبار برای شما فعال نیست." />;
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const rangeStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const rangeEnd = Math.min(total, page * pageSize);
  const occupancy =
    overview && overview.locations.total > 0
      ? (overview.locations.occupied / overview.locations.total) * 100
      : null;

  return (
    <InventoryShell testId="inventory-warehouses-shell">
      {/* HERO BANNER — breadcrumb pill, title, description and the action toolbar. */}
      <section className="relative overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-5 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:p-6">
        <div aria-hidden="true" className={`${IM_GLOW} -left-16 -top-16 h-80 w-80 bg-[var(--im-pria1)]`} />
        <div aria-hidden="true" className={`${IM_GLOW} -bottom-16 end-1/4 h-64 w-64 bg-[var(--im-inda12)]`} />
        <div className="relative z-10 flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
          <div className="flex max-w-2xl flex-col gap-1">
            <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[var(--im-pria2)] bg-[var(--im-inda1)] px-3 py-1 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-prit)]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--im-grn)]" />
              انبار و زنجیره تأمین
              <span className="text-[var(--im-faint)]">/</span>
              پیکر‌بندی فیزیکی و جانمایی اقلام
            </span>
            <h1 className={`${IM_TYPE.headlineXl} mt-1 text-[var(--im-fg)]`}>انبار‌ها و محل‌های نگهداری</h1>
            <p className={`${IM_TYPE.bodyMd} leading-relaxed text-[var(--im-mut)]`}>
              مدیریت یکپارچه انبار‌ها، قفسه‌بندی چندسطحی (Rack / Bin)، تفکیک انبار‌های قرنطینه و بررسی کیفیت، و
              هدایت هوشمند راهرو‌های تخلیه و بار‌گیری.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canManage && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                data-testid="inventory-wh-create"
                className="inline-flex items-center gap-2 rounded-[0.75rem] bg-gradient-to-l from-[var(--im-pri)] to-[var(--im-pri4)] px-5 py-2.5 text-[0.875rem] leading-[1.25rem] font-bold text-white shadow-[0_4px_16px_var(--im-pria35)] transition-all hover:scale-[1.01] hover:shadow-[0_4px_22px_var(--im-pria55)] active:scale-[0.99]"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                انبار جدید
              </button>
            )}
            <button
              type="button"
              onClick={reload}
              disabled={loading || refreshing}
              data-testid="inventory-wh-refresh"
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
              data-testid="inventory-wh-export"
              className={`${IM_BTN.tool}`}
              title="خروجی CSV از انبار‌ها"
            >
              <FileDown className="h-4 w-4 text-[var(--im-grn)]" aria-hidden="true" />
              {exporting ? 'در حال خروجی…' : 'خروجی نقشه و اکسل'}
            </button>
          </div>
        </div>
      </section>

      {/* KPI METRICS GRID — 4 → 2 → 1 columns. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 xl:grid-cols-4">
        <InventoryKpiCard
          testId="inventory-wh-kpi-warehouses"
          label="انبار‌های فعال سازمانی"
          value={overview ? `${toPersianDigits(overview.warehouses.active)} انبار` : '—'}
          icon={<Warehouse className="h-5 w-5" aria-hidden="true" />}
          accent="primary"
          valuePill={
            overview && overview.warehouses.total > 0 ? (
              <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-grn)]`}>
                {toPersianDigits(round1((overview.warehouses.active / overview.warehouses.total) * 100))}٪ برخط
              </span>
            ) : undefined
          }
          footnote={
            <>
              <span>{overview ? `${toPersianDigits(overview.warehouses.total)} انبار ثبت‌شده` : '—'}</span>
              <span>{overview ? `${toPersianDigits(overview.warehouses.inactive)} غیر‌فعال` : '—'}</span>
            </>
          }
        />
        <InventoryKpiCard
          testId="inventory-wh-kpi-capacity"
          label="ظرفیت فیزیکی کل"
          value={occupancy !== null ? `${toPersianDigits(round1(occupancy))}٪` : '—'}
          icon={<Package2 className="h-5 w-5" aria-hidden="true" />}
          accent="secondary"
          valuePill={
            overview ? (
              <span className={`${IM_TYPE.labelSm} font-mono text-[var(--im-mut)]`}>
                {`${toPersianDigits(overview.locations.occupied)} / ${toPersianDigits(overview.locations.total)} محل`}
              </span>
            ) : undefined
          }
          extra={
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <InventoryTrack percent={occupancy ?? 0} accent="secondary" />
              </div>
            </div>
          }
          footnote={
            <span>
              {overview
                ? `${toPersianDigits(overview.locations.total - overview.locations.occupied)} محل آزاد`
                : '—'}
            </span>
          }
        />
        <InventoryKpiCard
          testId="inventory-wh-kpi-locations"
          label="محل‌های نگهداری و قفسه‌بندی"
          value={overview ? `${toPersianDigits(overview.locations.total)} محل` : '—'}
          icon={<ShieldCheck className="h-5 w-5" aria-hidden="true" />}
          accent="tertiary"
          valuePill={
            overview ? (
              <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-grn)]`}>
                {`${toPersianDigits(overview.locations.active)} فعال`}
              </span>
            ) : undefined
          }
          footnote={
            <>
              <span>{overview ? `${toPersianDigits(overview.locations.occupied)} اشغال‌شده` : '—'}</span>
              <span>{overview ? `${toPersianDigits(overview.locations.inactive)} غیر‌فعال` : '—'}</span>
            </>
          }
        />
        <InventoryKpiCard
          testId="inventory-wh-kpi-audit"
          label="آخرین ممیزی تکمیل‌شده"
          value={overview?.lastAudit?.postedAt ? inventoryDateLabel(overview.lastAudit.postedAt) : '—'}
          icon={<ClipboardCheck className="h-5 w-5" aria-hidden="true" />}
          accent="secondary"
          footnote={
            <>
              <span className="text-[var(--im-mut)]">
                {overview?.lastAudit
                  ? overview.lastAudit.warehouseName ?? overview.lastAudit.warehouseCode ?? '—'
                  : 'هنوز ممیزی نهایی نشده'}
              </span>
              {overview?.lastAudit && (
                <span className="rounded-full bg-[var(--im-elev2)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-semibold text-[var(--im-grn)]">
                  بایگانی قطعی
                </span>
              )}
            </>
          }
        />
      </div>

      {/* FILTER BAR — search + status + occupancy + warehouse count, server-applied. */}
      <div
        data-testid="inventory-wh-filters"
        className="flex flex-col items-stretch justify-between gap-3 rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-3 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:flex-row md:items-center md:p-4"
      >
        <div className="relative w-full max-w-md flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--im-faint)]"
          />
          <input
            id="wh-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="جستجو در کد یا نام انبار..."
            aria-label="جستجو در انبار‌ها"
            data-testid="inventory-wh-search"
            className={`${IM_FIELD} h-10 py-0 ps-10`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CoreSelect
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value as InventoryWarehouseStatus | '');
              setPage(1);
            }}
            ariaLabel="فیلتر وضعیت"
            testId="inventory-wh-status-filter"
            options={STATUS_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
            className="w-48"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <CoreSelect
            value={stockedFilter}
            onChange={(value) => {
              setStockedFilter(value as '' | 'true' | 'false');
              setPage(1);
            }}
            ariaLabel="فیلتر اشغال"
            testId="inventory-wh-stocked-filter"
            options={STOCKED_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
            className="w-48"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <span className="inline-flex items-center gap-1.5 rounded-[0.75rem] bg-[var(--im-inda15)] px-3 py-2 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-prit)] shadow-sm">
            <Warehouse className="h-4 w-4" aria-hidden="true" />
            {toPersianDigits(total)} انبار
          </span>
        </div>
      </div>

      {/* WAREHOUSES TABLE — the live register. */}
      <section
        data-testid="inventory-wh-panel"
        className="overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] shadow-[0_8px_24px_-4px_var(--im-sha45)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-[0.75rem] border border-[var(--im-pria2)] bg-[var(--im-inda1)] text-[var(--im-prit)]">
              <Warehouse className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="flex flex-col">
              <h2 className={`${IM_TYPE.headlineMd} flex items-center gap-2 text-[var(--im-fg)]`}>
                فهرست تفصیلی انبار‌ها و فضا‌های نگهداری
                <span className={`${IM_TYPE.labelSm} rounded-full bg-[var(--im-elev2)] px-2 py-0.5 font-mono text-[var(--im-mut)]`}>
                  صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)}
                </span>
              </h2>
              <p className={`${IM_TYPE.labelSm} text-[var(--im-mut)]`}>
                امکان مشاهده چیدمان قفسه‌ها (Rack Layout)، راک‌ها و طبقات به همراه ثبت تراکنش
              </p>
            </div>
          </div>
        </div>

        {(error || feedback) && (
          <div className="px-5">
            {error && <InventoryFeedback message={error} tone="danger" testId="inventory-wh-error" />}
            {feedback && <InventoryFeedback message={feedback} testId="inventory-wh-feedback" />}
          </div>
        )}

        <InventoryTableScroll ariaBusy={refreshing}>
          <InventoryTable testId="inventory-wh-table">
            <thead>
              <tr className="bg-[var(--im-s0)]/70 text-[0.6875rem] leading-[0.875rem] font-semibold uppercase tracking-wider text-[var(--im-faint)]">
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-right">کد انبار</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-right">نام و کاربری انبار</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-right">ایجادکننده</th>
                <th scope="col" className="min-w-[160px] whitespace-nowrap px-3 py-3.5 text-right">ظرفیت و اشغال فیزیکی</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">تاریخ آخرین ممیزی</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">وضعیت</th>
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-center">عملیات مدیریت</th>
              </tr>
            </thead>
            <InventoryTableBody>
              {loading && rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-wh-loading">
                  در حال دریافت انبار‌ها...
                </InventoryTableStateRow>
              ) : rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-wh-empty">
                  <span className="flex flex-col items-center gap-3">
                    {search || statusFilter || stockedFilter
                      ? 'انباری با این فیلتر‌ها یافت نشد.'
                      : 'هنوز انباری تعریف نشده است.'}
                    {canManage && (
                      <InventoryButton variant="primary" onClick={() => setCreateOpen(true)}>
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        نخستین انبار را بسازید
                      </InventoryButton>
                    )}
                  </span>
                </InventoryTableStateRow>
              ) : (
                rows.map((w) => {
                  const rate = occupancyRate(w);
                  const name = managerLabel(w);
                  const isOpen = expanded?.warehouse.id === w.id;
                  return (
                    <React.Fragment key={w.id}>
                      <InventoryTableRow testId={`inventory-wh-row-${w.code}`} className="group">
                        <InventoryCell className="whitespace-nowrap">
                          <span
                            dir="ltr"
                            className="inline-block rounded border border-[var(--im-pria2)] bg-[var(--im-inda1)] px-2 py-1 font-mono text-[0.6875rem] font-semibold text-[var(--im-prit)]"
                          >
                            {w.code}
                          </span>
                        </InventoryCell>
                        <InventoryCell variant="strong">
                          <div className="flex flex-col gap-1">
                            <span className="font-bold text-[var(--im-fg)] transition-colors group-hover:text-[var(--im-prit)]">
                              {w.name}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className={`${IM_TYPE.labelSm} rounded bg-[var(--im-elev)] px-1.5 py-0.5 text-[var(--im-mut)]`}>
                                {w.locationCount ? `${toPersianDigits(w.locationCount)} محل` : 'بدون محل'}
                              </span>
                              {w.description && (
                                <>
                                  <span className="text-[var(--im-faint)]">•</span>
                                  <span className={`${IM_TYPE.labelSm} text-[var(--im-mut)]`}>{w.description}</span>
                                </>
                              )}
                            </div>
                          </div>
                        </InventoryCell>
                        <InventoryCell className="whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--im-elev2)] text-[0.625rem] font-bold text-[var(--im-mut)]"
                            >
                              {name.trim().slice(0, 2) || '؟'}
                            </span>
                            <div className="flex flex-col">
                              <span className={`${IM_TYPE.labelMd} font-medium text-[var(--im-fg)]`}>{name}</span>
                              <span className={`${IM_TYPE.labelSm} font-mono text-[var(--im-faint)]`}>ایجادکننده</span>
                            </div>
                          </div>
                        </InventoryCell>
                        <InventoryCell className="min-w-[160px]">
                          {rate === null ? (
                            <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>محلی تعریف نشده</span>
                          ) : (
                            <div className="flex flex-col gap-1">
                              <div className="flex justify-between text-[0.6875rem] leading-[0.875rem]">
                                <span className={rate >= 90 ? 'text-[var(--im-amb)]' : 'text-[var(--im-mut)]'}>
                                  {toPersianDigits(Math.round(rate))}٪ پر
                                  {rate >= 90 ? ' (هشدار)' : ''}
                                </span>
                                <span className="font-mono text-[var(--im-mut)]">
                                  {toPersianDigits(w.occupiedLocations ?? 0)} / {toPersianDigits(w.locationCount ?? 0)}
                                </span>
                              </div>
                              {rate >= 90 ? (
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--im-bg)]">
                                  <div className="h-full rounded-full bg-[var(--im-amb)]" style={{ width: `${Math.min(100, Math.max(0, rate))}%` }} />
                                </div>
                              ) : (
                                <InventoryTrack percent={rate} accent="primary" />
                              )}
                            </div>
                          )}
                        </InventoryCell>
                        <InventoryCell variant="muted" className="whitespace-nowrap text-center font-mono">
                          {w.lastAuditAt ? inventoryDateLabel(w.lastAuditAt) : '—'}
                        </InventoryCell>
                        <InventoryCell className="whitespace-nowrap text-center">
                          <InventoryWarehouseStatusBadge status={w.status} />
                        </InventoryCell>
                        <InventoryCell className="whitespace-nowrap text-center">
                          <span className="inline-flex items-center gap-1.5">
                            <InventoryButton
                              variant="toolSm"
                              onClick={() => void openLocations(w)}
                              data-testid={`inventory-wh-locations-${w.code}`}
                              aria-expanded={isOpen}
                            >
                              <MapPin className="h-3.5 w-3.5 text-[var(--im-prit)]" aria-hidden="true" />
                              محل‌ها
                            </InventoryButton>
                            {canManage && (
                              <>
                                <InventoryButton
                                  variant="toolSm"
                                  onClick={() => setEditTarget(w)}
                                  data-testid={`inventory-wh-edit-${w.code}`}
                                >
                                  ویرایش
                                </InventoryButton>
                                <InventoryButton
                                  variant={w.status === 'ACTIVE' ? 'danger' : 'toolSm'}
                                  onClick={() => setStatusTarget({ warehouse: w, active: w.status !== 'ACTIVE' })}
                                  data-testid={`inventory-wh-toggle-${w.code}`}
                                >
                                  {w.status === 'ACTIVE' ? 'غیر‌فعال‌سازی' : 'فعال‌سازی'}
                                </InventoryButton>
                              </>
                            )}
                          </span>
                        </InventoryCell>
                      </InventoryTableRow>
                      {isOpen && (
                        <InventoryTableRow>
                          <InventoryCell colSpan={7} className="bg-[var(--im-s2h)]">
                            <LocationPanel
                              editor={expanded}
                              canManage={canManage}
                              onChanged={async () => {
                                const locations = await fetchWarehouseLocations(w.id);
                                setExpanded({ warehouse: w, locations, loading: false, error: null });
                              }}
                            />
                          </InventoryCell>
                        </InventoryTableRow>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </InventoryTableBody>
          </InventoryTable>
        </InventoryTableScroll>

        {/* PAGINATION FOOTER — range text, page-size, page buttons. */}
        <div className="flex flex-col items-center justify-between gap-3 bg-[var(--im-s0)]/80 px-5 py-4 sm:flex-row">
          <div className="flex items-center gap-3 text-[0.75rem] leading-[1.25rem] text-[var(--im-mut)]">
            <span data-testid="inventory-wh-range">
              نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{' '}
              <span className="font-bold text-[var(--im-prit)]">{toPersianDigits(total)}</span> انبار ثبت‌شده در سامانه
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
                testId="inventory-wh-pagesize"
                options={PAGE_SIZE_OPTIONS.map((size) => ({ value: String(size), label: toPersianDigits(size) }))}
                triggerClassName="flex h-7 items-center justify-between gap-1.5 rounded-lg bg-[var(--im-elev)] px-2 text-[0.6875rem] leading-[0.875rem] text-[var(--im-fg)] outline-none"
                listClassName="scrollbar-hide"
              />
            </span>
          </div>
          <nav aria-label="صفحه‌بندی" className="flex items-center gap-1" data-testid="inventory-pagination">
            <button
              type="button"
              aria-label="صفحه قبلی"
              data-testid="inventory-page-prev"
              disabled={page <= 1 || refreshing}
              onClick={() => {
                setPage((p) => Math.max(1, p - 1));
                beginRefresh();
              }}
              className="flex h-8 items-center justify-center rounded-lg bg-[var(--im-elev)] px-2.5 text-[0.6875rem] text-[var(--im-faint)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              قبلی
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
              className="flex h-8 items-center justify-center rounded-lg bg-[var(--im-elev)] px-2.5 text-[0.6875rem] text-[var(--im-fg)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              بعدی
            </button>
          </nav>
        </div>
      </section>

      {/* HIERARCHY GUIDE — the 5-level coding structure note. */}
      <section className="relative flex flex-col items-start justify-between gap-3 overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] p-5 shadow-lg md:flex-row md:items-center">
        <div
          aria-hidden="true"
          className="absolute inset-y-0 end-0 w-1.5 bg-gradient-to-b from-[var(--im-pri3)] via-[var(--im-cyn)] to-[var(--im-grn)]"
        />
        <div className="flex items-start gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[0.75rem] bg-[var(--im-elev)] text-[var(--im-prit)] shadow-inner">
            <Info className="h-7 w-7" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <span className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>
              راهنمای ساختار سلسله‌مراتبی و کدگذاری فضا‌های انبار
            </span>
            <p className={`${IM_TYPE.bodySm} max-w-4xl leading-relaxed text-[var(--im-mut)]`}>
              سیستم انبارداری بر پایه ساختار درختی عمل می‌کند:{' '}
              <span className="font-semibold text-[var(--im-fg)]">
                «انبار کل (Warehouse) ← سوله فیزیکی ← راهرو (Aisle) ← قفسه و راک (Rack) ← سلول و جایگاه پالت (Bin
                Location)»
              </span>
              . محل‌های نگهداری هر انبار را می‌توانید از ستون «عملیات مدیریت» باز کنید؛ این ساختار مبنای جانمایی
              اقلام و هدایت مسیر در گردش‌های کالاست.
            </p>
          </div>
        </div>
        <span className={`${IM_BTN.tool} shrink-0 cursor-default`}>
          <Building2 className="h-4 w-4 text-[var(--im-prit)]" aria-hidden="true" />
          محل‌ها در ردیف هر انبار
        </span>
      </section>

      {createOpen && <WarehouseFormDialog
        warehouse={null}
        pending={pending}
        onClose={() => setCreateOpen(false)}
        onSubmit={async (input) => {
          setPending(true);
          try {
            await createWarehouse(input);
            setCreateOpen(false);
            setFeedback(`انبار «${input.name}» با کد ${input.code} ایجاد شد.`);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'ایجاد انبار ناموفق بود.');
          } finally {
            setPending(false);
          }
        }}
      />}

      {editTarget && <WarehouseFormDialog
        warehouse={editTarget}
        pending={pending}
        onClose={() => setEditTarget(null)}
        onSubmit={async (input) => {
          if (!editTarget) return;
          setPending(true);
          try {
            await updateWarehouse(editTarget.id, { name: input.name, description: input.description, address: input.address });
            setEditTarget(null);
            setFeedback(`انبار «${input.name}» به‌روزرسانی شد.`);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'به‌روزرسانی انبار ناموفق بود.');
          } finally {
            setPending(false);
          }
        }}
      />}

      <InventoryConfirmDialog
        open={statusTarget !== null}
        title={statusTarget?.active ? 'فعال‌سازی انبار' : 'غیر‌فعال‌سازی انبار'}
        description={
          statusTarget && !statusTarget.active
            ? `انبار «${statusTarget.warehouse.name}» (${statusTarget.warehouse.code}) غیر‌فعال می‌شود.`
            : statusTarget
              ? `انبار «${statusTarget.warehouse.name}» (${statusTarget.warehouse.code}) فعال می‌شود.`
              : undefined
        }
        consequences={
          statusTarget && !statusTarget.active
            ? 'اگر در این انبار موجودی یا انتقال باز وجود داشته باشد، سرور غیر‌فعال‌سازی را رد می‌کند. پس از غیر‌فعال‌سازی، ثبت گردش جدید در این انبار ممکن نیست.'
            : undefined
        }
        confirmLabel={statusTarget?.active ? 'فعال‌سازی' : 'غیر‌فعال‌سازی'}
        confirmTone={statusTarget?.active ? 'primary' : 'danger'}
        pending={pending}
        testId="inventory-wh-status-dialog"
        onCancel={() => setStatusTarget(null)}
        onConfirm={async () => {
          if (!statusTarget) return;
          setPending(true);
          try {
            await setWarehouseStatus(statusTarget.warehouse.id, statusTarget.active);
            setFeedback(
              statusTarget.active
                ? `انبار «${statusTarget.warehouse.name}» فعال شد.`
                : `انبار «${statusTarget.warehouse.name}» غیر‌فعال شد.`
            );
            setStatusTarget(null);
            reload();
          } catch (err) {
            setFeedback(err instanceof Error ? err.message : 'تغییر وضعیت ناموفق بود.');
            setStatusTarget(null);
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

/** 1..N clamped to at most five page buttons centred on the current page. */
function pageNumbers(page: number, totalPages: number): number[] {
  const count = Math.min(totalPages, 5);
  let start = Math.max(1, Math.min(page - 2, totalPages - count + 1));
  return Array.from({ length: count }, () => start++);
}

// ---------------------------------------------------------------------------
// LOCATION PANEL — the locations of one expanded warehouse row
// ---------------------------------------------------------------------------

function LocationPanel({
  editor,
  canManage,
  onChanged
}: {
  editor: LocationEditor;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim() || pending) return;
    setPending(true);
    setError(null);
    try {
      await createLocation(editor.warehouse.id, { code: code.trim(), name: name.trim() || undefined });
      setCode('');
      setName('');
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ایجاد محل ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  const toggle = async (location: InventoryLocation) => {
    setPending(true);
    setError(null);
    try {
      await updateLocation(editor.warehouse.id, location.id, { active: location.status !== 'ACTIVE' });
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تغییر وضعیت محل ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  return (
    <div data-testid={`inventory-loc-panel-${editor.warehouse.code}`}>
      <h4 className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
        <Building2 className="h-3.5 w-3.5" aria-hidden="true" />
        محل‌های نگهداری {editor.warehouse.name}
      </h4>
      {editor.error && <InventoryFeedback message={editor.error} tone="danger" />}
      {editor.loading ? (
        <CoreLoading label="در حال دریافت محل‌ها…" />
      ) : editor.locations && editor.locations.length > 0 ? (
        <ul className="mb-3 space-y-1.5">
          {editor.locations.map((l) => (
            <li
              key={l.id}
              className="flex items-center justify-between rounded-xl border border-border bg-card px-3 py-2 text-sm"
              data-testid={`inventory-loc-${l.code}`}
            >
              <span className="text-foreground">
                <span className="font-medium" dir="ltr">{l.code}</span>
                {l.name && <span className="text-muted-foreground"> — {l.name}</span>}
              </span>
              <span className="flex items-center gap-2">
                <InventoryWarehouseStatusBadge status={l.status} />
                {canManage && (
                  <button
                    type="button"
                    onClick={() => void toggle(l)}
                    disabled={pending}
                    className="rounded-lg border border-border px-2 py-0.5 text-xs text-foreground hover:bg-accent disabled:opacity-50"
                    data-testid={`inventory-loc-toggle-${l.code}`}
                  >
                    {l.status === 'ACTIVE' ? 'غیر‌فعال' : 'فعال'}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-xs text-muted-foreground">برای این انبار محلی تعریف نشده است.</p>
      )}
      {error && <InventoryFeedback message={error} tone="danger" />}
      {canManage && (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
          <div className="w-32">
            <label htmlFor="loc-code" className="mb-1 block text-[11px] text-muted-foreground">کد محل *</label>
            <input
              id="loc-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-loc-code"
              required
              maxLength={64}
            />
          </div>
          <div className="min-w-40 flex-1">
            <label htmlFor="loc-name" className="mb-1 block text-[11px] text-muted-foreground">نام</label>
            <input
              id="loc-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-loc-name"
              maxLength={256}
            />
          </div>
          <Button
            type="submit"
            disabled={pending || !code.trim()}
            className="bg-primary text-primary-foreground"
            data-testid="inventory-loc-add"
          >
            {pending ? '…' : 'افزودن محل'}
          </Button>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// WAREHOUSE FORM DIALOG — create + edit share one shape (code is create-only)
// ---------------------------------------------------------------------------

function WarehouseFormDialog({
  warehouse,
  pending,
  onClose,
  onSubmit
}: {
  warehouse: InventoryWarehouse | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: { code: string; name: string; description?: string; address?: string }) => Promise<void>;
}) {
  // Mounted only while open — the state IS the form, initialized from the row.
  const [code, setCode] = React.useState(warehouse?.code ?? '');
  const [name, setName] = React.useState(warehouse?.name ?? '');
  const [description, setDescription] = React.useState(warehouse?.description ?? '');
  const [address, setAddress] = React.useState(warehouse?.address ?? '');
  const [invalid, setInvalid] = React.useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!warehouse && !code.trim()) {
      setInvalid('کد انبار الزامی است.');
      return;
    }
    if (!name.trim()) {
      setInvalid('نام انبار الزامی است.');
      return;
    }
    setInvalid(null);
    void onSubmit({
      code: code.trim(),
      name: name.trim(),
      description: description.trim() || undefined,
      address: address.trim() || undefined
});
  };

  return (
    <InventoryDialog
      open
      title={warehouse ? `ویرایش انبار ${warehouse.code}` : 'انبار جدید'}
      onClose={onClose}
      pending={pending}
      testId="inventory-wh-form-dialog"
      footer={
        <>
          <Button type="button" onClick={onClose} disabled={pending} className="border border-border bg-background text-foreground hover:bg-secondary">
            انصراف
          </Button>
          <Button
            type="submit"
            form="inventory-wh-form"
            disabled={pending}
            aria-busy={pending}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
            data-testid="inventory-wh-form-submit"
          >
            {pending ? 'در حال ذخیره…' : warehouse ? 'ذخیره تغییرات' : 'ایجاد انبار'}
          </Button>
        </>
      }
    >
      <form id="inventory-wh-form" onSubmit={submit}>
        {!warehouse && (
          <InventoryField label="کد انبار" htmlFor="wh-code" required hint="یکتا در سازمان؛ قابل تغییر نیست.">
            <input
              id="wh-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-wh-form-code"
              maxLength={32}
              dir="ltr"
              required
            />
          </InventoryField>
        )}
        <InventoryField label="نام انبار" htmlFor="wh-name" required>
          <input
            id="wh-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={INVENTORY_INPUT_CLASS}
            data-testid="inventory-wh-form-name"
            maxLength={256}
            required
          />
        </InventoryField>
        <InventoryField label="توضیح" htmlFor="wh-description">
          <input
            id="wh-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={INVENTORY_INPUT_CLASS}
            maxLength={1000}
          />
        </InventoryField>
        <InventoryField label="نشانی" htmlFor="wh-address">
          <input
            id="wh-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className={INVENTORY_INPUT_CLASS}
            maxLength={500}
          />
        </InventoryField>
        {invalid && (
          <p className="mt-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert" data-testid="inventory-wh-form-invalid">
            {invalid}
          </p>
        )}
      </form>
    </InventoryDialog>
  );
}
