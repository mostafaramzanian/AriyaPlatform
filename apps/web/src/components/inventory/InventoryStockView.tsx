'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  type LucideIcon,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpFromLine,
  BadgeCheck,
  Boxes,
  CheckCircle2,
  Clock,
  Download,
  Factory,
  Filter,
  Layers,
  Lock,
  Package,
  Printer,
  RefreshCw,
  ScanLine,
  ScrollText,
  SearchX,
  SlidersHorizontal,
  Table2,
  Warehouse,
  X,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  fetchBalances,
  fetchReconciliation,
  fetchStockOverview,
  fetchWarehouseLocations,
  type InventoryBalance,
  type InventoryItem,
  type InventoryLocation,
  type InventoryReconciliationReport,
  type InventoryStockOverview,
} from '@/lib/inventory-api';
import {
  inventoryInstantLabel,
  inventoryItemTypeLabel,
  inventoryQuantityLabel,
} from '@/lib/inventory-labels';
import { PostingDialog, type PostingKind } from './inventory-posting-dialog';
import { useInventoryLookups } from './inventory-shared';
import {
  ST_BANNER,
  ST_CHIP_OFF,
  ST_CHIP_ON,
  ST_FIELD,
  ST_GLOW_BLOB,
  ST_ICON_BTN,
  ST_LABEL,
  ST_MONO,
  ST_PAGE_BTN,
  ST_PANEL,
  ST_PILL_AVAILABLE,
  ST_PILL_LIVE,
  ST_PILL_MUTED,
  ST_PRIMARY_BTN,
  ST_SELECT_TRIGGER,
  ST_SHELL,
  ST_TABLE,
  ST_TABLE_CARD,
  ST_TABLE_SCROLL,
  ST_TBODY,
  ST_TD,
  ST_TH,
  ST_THEAD_ROW,
  ST_TOOL_BTN,
  ST_TR,
  ST_TYPE,
} from './inventory-stock-theme';

/**
 * Phase W1-UI (second generation): the live stock surface — `/home/inventory/stock`,
 * re-cut to the zip's `stitch_/aria_enterprise_wms/_1/code.html`.
 *
 * WHAT CAME OVER FROM THE ZIP, EXACTLY: the title block with its «داده زنده Real-time» badge
 * and four quick actions, the reconciliation banner, the four-card KPI pulse strip, the
 * filter panel (warehouse select + smart search + preset chips), the nine-column ledger card
 * with its header tools, empty state and footer pagination — the layout, the surfaces, the
 * typescale and the tokens of `inventory-stock-theme.ts`. Lettered icons are the ONE
 * deviation, documented in that file: the zip's Material Symbols font is not in this bundle.
 *
 * WHAT THE ZIP COULD NOT HAVE, AND THEREFORE WHAT I DECIDED:
 *   - its table is seven hand-written rows and its chips are hard-coded SKUs; here every row
 *     is a server balance cell, every chip names a real item of the master, and the KPI strip
 *     is `GET /inventory/stock/overview` — a NEW read added for this screen, whose scope is
 *     the SAME `warehouseId`/`search` predicate the table's own list uses, so the strip can
 *     never describe a different view than the rows under it;
 *   - its search filters the DOM as you type; here the filter is the server's, debounced
 *     (`SEARCH_DEBOUNCE_MS`) and also submitted on Enter, which is the contract the browser
 *     harness proves in both directions (a miss needle must empty the table, clearing must
 *     bring the row back);
 *   - its footer claims every row carries a cryptographic hash. This app does not encrypt
 *     the ledger, so the footer states what IS true here: balances are derived from the
 *     movement register and no direct edit exists.
 *
 * BALANCES ARE STILL DERIVED, NEVER EDITED: `onHand`/`reserved`/`blocked`/`available` are
 * rendered exactly as the server returned them, and the only way to change one is a posting
 * through `PostingDialog` — the dialog module the redesign left untouched.
 */

const PAGE_SIZE = 25;

/** The zip filters as you type; this app asks the server, so a keystroke is not a request. */
const SEARCH_DEBOUNCE_MS = 350;

export function InventoryStockView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');

  const [page, setPage] = React.useState(1);
  const [warehouseFilter, setWarehouseFilter] = React.useState('');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  const [rows, setRows] = React.useState<InventoryBalance[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<InventoryStockOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const [recon, setRecon] = React.useState<InventoryReconciliationReport | null>(null);
  const [reconAt, setReconAt] = React.useState<Date | null>(null);
  const [posting, setPosting] = React.useState<PostingKind | null>(null);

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

  /** Apply a filter pair at once — used by the form submit, the chips and the clear button. */
  const applyFilters = React.useCallback(
    (nextSearch: string, nextWarehouse?: string) => {
      setPage(1);
      setSearchInput(nextSearch);
      setAppliedSearch(nextSearch.trim());
      if (nextWarehouse !== undefined) setWarehouseFilter(nextWarehouse);
      beginRefresh();
    },
    [beginRefresh]
  );

  // ---- reads ---------------------------------------------------------------

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    fetchBalances({
      warehouseId: warehouseFilter || undefined,
      search: appliedSearch || undefined,
      page,
      pageSize: PAGE_SIZE,
    })
      .then((result) => {
        if (cancelled) return;
        setRows(result.items);
        setTotal(result.total);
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
    warehouseFilter,
    appliedSearch,
    page,
    reloadToken,
    sharedVersion,
  ]);

  /**
   * THE KPI STRIP'S OWN READ — the table's two filters, and no paging. A failed strip is NOT
   * an error banner: the four cards fall back to «—» and the register keeps its rows, because
   * a missing aggregate must not be dressed up as a missing register.
   */
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    fetchStockOverview({
      warehouseId: warehouseFilter || undefined,
      search: appliedSearch || undefined,
    })
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {
        if (!cancelled) setOverview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    rbac.isLoading,
    canRead,
    warehouseFilter,
    appliedSearch,
    reloadToken,
    sharedVersion,
  ]);

  /**
   * Reconciliation reruns for the selected warehouse filter. `reconAt` is the BROWSER's clock
   * at the moment the answer arrived, which is what «آخرین اعتبار‌سنجی خودکار» means here —
   * the zip's «۲ دقیقه پیش» would be a claim this screen cannot keep true.
   */
  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let cancelled = false;
    fetchReconciliation(warehouseFilter || undefined)
      .then((report) => {
        if (cancelled) return;
        setRecon(report);
        setReconAt(new Date());
      })
      .catch(() => {
        if (cancelled) return;
        setRecon(null);
        setReconAt(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, canRead, warehouseFilter, reloadToken, sharedVersion]);

  /**
   * TYPE-TO-FILTER, ASK-ONCE: the zip narrows its own DOM per keystroke; this screen waits
   * for the typing to settle and then asks the SERVER once. Enter still applies immediately,
   * which is the path the browser harness drives.
   */
  React.useEffect(() => {
    if (searchInput === appliedSearch) return;
    const timer = setTimeout(() => {
      setPage(1);
      setAppliedSearch(searchInput.trim());
      beginRefresh();
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, appliedSearch, beginRefresh]);

  // ---- derived -------------------------------------------------------------

  const warehouseOptions = React.useMemo(
    () => [
      { value: '', label: 'همه انبار‌ها (سراسری)' },
      ...lookups.warehouses.map((w) => ({
        value: w.id,
        label: w.status === 'ACTIVE' ? `${w.name} (${w.code})` : `${w.name} (${w.code}) — غیر‌فعال`,
      })),
    ],
    [lookups.warehouses]
  );

  /** The zip's preset chips, derived from the real item master instead of hand-written SKUs. */
  const presets = React.useMemo(() => lookups.items.slice(0, 4), [lookups.items]);

  const warehouseIds = React.useMemo(
    () => [...new Set(rows.map((row) => row.warehouseId))],
    [rows]
  );
  const locationCodes = useStockLocationCodes(warehouseIds);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = Boolean(appliedSearch || warehouseFilter);

  /**
   * THE CSV IS THE PAGE ON SCREEN, AND SAYS SO. The zip's export button is decorative; this
   * one writes the rows actually rendered (the server applied the same two filters to them)
   * under the design's own column names.
   */
  const exportCsv = React.useCallback(() => {
    const header = [
      'کالا',
      'SKU',
      'انبار',
      'کد انبار',
      'محل / سلول',
      'کل موجودی',
      'رزرو',
      'مسدود',
      'قابل استفاده',
      'آخرین ثبت دفتر',
    ];
    const body = rows.map((b) => {
      const item = lookups.itemsById.get(b.itemId);
      const wh = lookups.warehousesById.get(b.warehouseId);
      return [
        item?.name ?? b.itemId,
        item?.sku ?? '',
        wh?.name ?? b.warehouseId,
        wh?.code ?? '',
        b.locationId ? (locationCodes.get(b.locationId) ?? b.locationId) : '—',
        b.onHand,
        b.reserved,
        b.blocked,
        b.available,
        inventoryInstantLabel(b.updatedAt),
      ];
    });
    const csv = [header, ...body]
      .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\r\n');
    // The BOM is what makes Excel read Persian headers as UTF-8 instead of mojibake.
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `inventory-stock-page-${page}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback(`خروجی CSV صفحه جاری (${toPersianDigits(rows.length)} ردیف) دریافت شد.`);
  }, [rows, page, locationCodes, lookups.itemsById, lookups.warehousesById]);

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی..." />;
  if (forbidden || (enforcePermissions && !canRead)) {
    return <CoreForbidden message="دسترسی به موجودی انبار برای شما فعال نیست." />;
  }

  return (
    <div data-testid="inventory-stock-shell" className={ST_SHELL}>
      {/* ---- 1. Top operational action bar & title block ---- */}
      <div className="flex flex-col justify-between gap-3 xl:flex-row xl:items-center">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className="h-6 w-2.5 rounded-full bg-[var(--im-prit)] shadow-[0_0_12px_var(--im-prita6)]"
            />
            <h1 className={`${ST_TYPE.headlineXl} text-[var(--im-fgd)]`}>موجودی انبار</h1>
            <span data-testid="inventory-stock-live" className={ST_PILL_LIVE}>
              داده زنده Real-time
            </span>
          </div>
          <p className={`${ST_TYPE.bodyMd} ms-4 max-w-3xl text-[var(--im-fg3)]`}>
            موجودی بر مبنای دفتر گردش — هر تغییر یک ثبت رسمی و غیر‌قابل تغییر در دفتر کل است
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={reload}
            disabled={loading || refreshing}
            data-testid="inventory-stock-refresh"
            className={`${ST_TOOL_BTN} bg-[var(--im-s3d)] text-[var(--im-fgd)] hover:bg-[var(--im-elev)]`}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-[18px] w-[18px] text-[var(--im-cynt)] ${
                refreshing
                  ? 'animate-spin'
                  : 'transition-transform duration-500 group-hover:rotate-180'
              }`}
            />
            <span>تازه‌سازی</span>
          </button>
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => setPosting('adjustment')}
                data-testid="inventory-post-adjustment"
                className={`${ST_TOOL_BTN} bg-[var(--im-elev)] text-[var(--im-fgd)] hover:bg-[var(--im-elev2)]`}
              >
                <SlidersHorizontal
                  className="h-[18px] w-[18px] text-[var(--im-mut2)]"
                  aria-hidden="true"
                />
                <span>تعدیل موجودی</span>
              </button>
              <button
                type="button"
                onClick={() => setPosting('issue')}
                data-testid="inventory-post-issue"
                className={`${ST_TOOL_BTN} bg-[var(--im-elev)] text-[var(--im-cynt)] hover:bg-[var(--im-elev2)]`}
              >
                <ArrowUpFromLine className="h-[18px] w-[18px]" aria-hidden="true" />
                <span>خروج کالا</span>
              </button>
              <button
                type="button"
                onClick={() => setPosting('receipt')}
                data-testid="inventory-post-receipt"
                className={ST_PRIMARY_BTN}
              >
                <ArrowDownToLine className="h-5 w-5" aria-hidden="true" />
                <span>+ ورود کالا</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ---- 2. Realtime reconciliation status banner ---- */}
      {recon && recon.drifted.length > 0 && (
        <section
          role="alert"
          data-testid="inventory-drift-banner"
          className={`${ST_PANEL} mt-4 p-4 shadow-md`}
        >
          <div className="flex items-center gap-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--im-errta12)] text-[var(--im-errt)]">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </span>
            <p className={`${ST_TYPE.labelLg} font-bold text-[var(--im-errt)]`}>
              انحراف دفتر گردش از موجودی ذخیره‌شده در {toPersianDigits(recon.drifted.length)} سلول
            </p>
          </div>
          <ul className="mt-2 space-y-1 ps-11 text-[0.75rem] leading-[1.25rem] text-[var(--im-fg3)]">
            {recon.drifted.map((cell) => {
              const item = lookups.itemsById.get(cell.itemId);
              const wh = lookups.warehousesById.get(cell.warehouseId);
              return (
                <li key={`${cell.itemId}|${cell.warehouseId}|${cell.locationId}`}>
                  {item ? `${item.sku} — ${item.name}` : cell.itemId} در{' '}
                  {wh ? wh.code : cell.warehouseId}
                  {cell.locationId ? ` (${cell.locationId})` : ''}: دفتر{' '}
                  {inventoryQuantityLabel(cell.ledger)}، ذخیره {inventoryQuantityLabel(cell.stored)}
                  ، انحراف {inventoryQuantityLabel(cell.drift)}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {recon && recon.drifted.length === 0 && (
        <section data-testid="inventory-recon-ok" className={`${ST_BANNER} mt-4`}>
          <span
            aria-hidden="true"
            className={`${ST_GLOW_BLOB} -right-16 -top-16 bg-[var(--im-grnta1)]`}
          />
          <div className="relative z-10 flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--im-grnta15)] text-[var(--im-grnt)] shadow-[0_0_12px_var(--im-grnta25)]">
              <BadgeCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
              <span className={`${ST_TYPE.labelLg} font-bold text-[var(--im-grnt)]`}>
                تطابق کامل دفتر و موجودی فیزیکی تأیید شد
              </span>
              <span className={`${ST_TYPE.bodySm} text-[var(--im-fg3)]`}>
                ({toPersianDigits(recon.checked)} سلول انبارگاهی پایش و موازنه گردید)
              </span>
            </div>
          </div>
          <div
            className={`relative z-10 flex items-center gap-2 ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
          >
            <Clock className="h-4 w-4 text-[var(--im-grnt)]" aria-hidden="true" />
            <span title={reconAt ? reconAt.toISOString() : undefined}>
              آخرین اعتبار‌سنجی خودکار: {reconAt ? reconTimeLabel(reconAt) : '—'}
            </span>
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 animate-ping rounded-full bg-[var(--im-grnt)]"
            />
          </div>
        </section>
      )}

      {/* ---- 3. Mini KPI pulse cards ---- */}
      <div
        data-testid="inventory-stock-kpis"
        className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4"
      >
        <StockKpiCard
          testId="inventory-kpi-items"
          label="کل اقلام ثبت‌شده"
          value={overview ? toPersianDigits(overview.items.total) : '—'}
          icon={<Boxes className="h-5 w-5" aria-hidden="true" />}
          iconClass="text-[var(--im-cynt)]"
          footnote={
            overview && overview.items.registeredToday > 0 ? (
              <span
                className={`${ST_TYPE.labelSm} flex items-center gap-0.5 text-[var(--im-grnt)]`}
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                {toPersianDigits(overview.items.registeredToday)} امروز
              </span>
            ) : (
              <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
                {overview ? `${toPersianDigits(overview.items.active)} فعال` : '—'}
              </span>
            )
          }
        />
        <StockKpiCard
          testId="inventory-kpi-available"
          label="موجودی در دسترس"
          value={overview ? toPersianDigits(overview.quantities.available) : '—'}
          valueClass="text-[var(--im-grnt)]"
          icon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
          iconClass="text-[var(--im-grnt)]"
          footnote={
            <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
              {overview ? availableShareLabel(overview) : '—'}
            </span>
          }
        />
        <StockKpiCard
          testId="inventory-kpi-reserved"
          label="رزرو سفارشات"
          value={overview ? toPersianDigits(overview.quantities.reserved) : '—'}
          icon={<Lock className="h-5 w-5" aria-hidden="true" />}
          iconClass="text-[var(--im-prit)]"
          footnote={
            <span className={`${ST_TYPE.labelSm} text-[var(--im-cynt)]`}>
              {overview ? `${toPersianDigits(overview.issues.total)} حواله خروج` : '—'}
            </span>
          }
        />
        <StockKpiCard
          testId="inventory-kpi-shortage"
          label="محدوده اخطار و کسری"
          value={overview ? toPersianDigits(overview.cells.shortage) : '—'}
          icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
          iconClass="text-[var(--im-errt)]"
          footnote={
            <span
              className={`${ST_TYPE.labelSm} ${
                overview && overview.cells.shortage > 0
                  ? 'text-[var(--im-errt)]'
                  : 'text-[var(--im-grnt)]'
              }`}
            >
              {!overview ? '—' : overview.cells.shortage > 0 ? 'نیازمند بازپرس' : 'وضعیت سبز'}
            </span>
          }
        />
      </div>

      {/* ---- 4. Search, filter & quick-filter chips panel ---- */}
      <section
        data-testid="inventory-stock-filters"
        className={`${ST_PANEL} mt-4 flex flex-col gap-3 p-3`}
      >
        <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-12">
          <div className="relative md:col-span-4">
            <span id="stock-warehouse-label" className={ST_LABEL}>
              انتخاب انبار مرجع
            </span>
            <div className="relative">
              <Warehouse
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-3 h-5 w-5 text-[var(--im-mut2)]"
              />
              <CoreSelect
                id="stock-warehouse"
                testId="inventory-stock-warehouse"
                value={warehouseFilter}
                onChange={(next) => applyFilters(searchInput, next)}
                options={warehouseOptions}
                ariaLabel="انتخاب انبار مرجع"
                ariaLabelledBy="stock-warehouse-label"
                triggerClassName={ST_SELECT_TRIGGER}
              />
            </div>
          </div>

          <div className="md:col-span-8">
            <label className={ST_LABEL} htmlFor="inventory-stock-search">
              جستجو در کالا‌ها
            </label>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                applyFilters(searchInput);
              }}
              className="relative flex items-center"
            >
              <ScanLine
                aria-hidden="true"
                className="pointer-events-none absolute start-3.5 h-5 w-5 text-[var(--im-mut2)]"
              />
              <input
                id="inventory-stock-search"
                data-testid="inventory-stock-search"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="جستجو در SKU یا نام کالا..."
                aria-label="جستجوی موجودی"
                className={`${ST_FIELD} pe-28 ps-11`}
                type="text"
              />
              <div className="absolute end-2.5 flex items-center gap-1">
                {searchInput.length > 0 && (
                  <button
                    type="button"
                    onClick={() => applyFilters('')}
                    data-testid="inventory-stock-clear"
                    className="flex items-center gap-1 rounded-lg bg-[var(--im-elev2)] px-2 py-1 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-fg3)] transition-colors hover:text-[var(--im-fgd)]"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>پاک‌سازی</span>
                  </button>
                )}
                <button
                  type="submit"
                  title="اعمال جستجو"
                  data-testid="inventory-stock-apply"
                  className="rounded-lg bg-[var(--im-elev2)] p-1.5 text-[var(--im-prit)] transition-colors hover:bg-[var(--im-pri)] hover:text-[var(--im-onpri)]"
                >
                  <Filter className="h-[18px] w-[18px]" aria-hidden="true" />
                </button>
              </div>
            </form>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 pt-1">
          <button
            type="button"
            onClick={() => applyFilters('')}
            data-testid="inventory-stock-preset-all"
            className={appliedSearch ? ST_CHIP_OFF : ST_CHIP_ON}
          >
            همه اقلام ({toPersianDigits(total)})
          </button>
          {presets.map((item) => (
            <button
              key={item.id}
              type="button"
              title={`${item.sku} — ${item.name}`}
              onClick={() => applyFilters(item.sku)}
              className={appliedSearch === item.sku ? ST_CHIP_ON : ST_CHIP_OFF}
            >
              <span className="inline-block max-w-[12rem] truncate align-middle">
                {item.sku} — {item.name}
              </span>
            </button>
          ))}
        </div>
      </section>

      {/* ---- 5. Primary inventory ledger table ---- */}
      <section data-testid="inventory-stock-panel" className={`${ST_TABLE_CARD} mt-4`}>
        <div className="flex flex-col items-start justify-between gap-2 bg-[var(--im-eleva6)] px-5 py-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2">
            <Table2 className="h-5 w-5 text-[var(--im-cynt)]" aria-hidden="true" />
            <span className={`${ST_TYPE.labelLg} text-[var(--im-fgd)]`}>
              جدول گردش و موجودی تفکیکی سلول‌ها
            </span>
            <span className={ST_PILL_MUTED} data-testid="inventory-stock-row-count">
              {toPersianDigits(total)} ردیف
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={exportCsv}
              disabled={rows.length === 0}
              title="خروجی CSV صفحه جاری"
              data-testid="inventory-stock-export"
              className={ST_ICON_BTN}
            >
              <Download className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              title="چاپ کاردکس صفحه جاری"
              data-testid="inventory-stock-print"
              className={ST_ICON_BTN}
            >
              <Printer className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            data-testid="inventory-stock-error"
            className="mx-5 mt-3 rounded-xl bg-[var(--im-errta12)] px-3 py-2 text-[0.75rem] leading-[1.25rem] text-[var(--im-errt)]"
          >
            {error}
          </p>
        )}
        {feedback && (
          <p
            role="status"
            aria-live="polite"
            data-testid="inventory-stock-feedback"
            className="mx-5 mt-3 rounded-xl bg-[var(--im-grnta12)] px-3 py-2 text-[0.75rem] leading-[1.25rem] text-[var(--im-grnt)]"
          >
            {feedback}
          </p>
        )}

        <div className={ST_TABLE_SCROLL} aria-busy={refreshing}>
          <table data-testid="inventory-stock-table" className={ST_TABLE}>
            <thead>
              <tr className={ST_THEAD_ROW}>
                <th className={`${ST_TH} text-right`}>کالا و شناسه (SKU)</th>
                <th className={`${ST_TH} text-right`}>انبار</th>
                <th className={`${ST_TH} text-center`}>محل / سلول</th>
                <th className={`${ST_TH} text-center`}>کل موجودی</th>
                <th className={`${ST_TH} text-center`}>رزرو</th>
                <th className={`${ST_TH} text-center`}>مسدود</th>
                <th className={`${ST_TH} text-center`}>قابل استفاده</th>
                <th className={`${ST_TH} text-center`}>آخرین ثبت دفتر</th>
                <th className={`${ST_TH} text-left`}>عملیات</th>
              </tr>
            </thead>
            <tbody className={ST_TBODY}>
              {loading && rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    data-testid="inventory-stock-loading"
                    className="px-3 py-10 text-center text-[0.75rem] text-[var(--im-mut2)]"
                  >
                    در حال دریافت موجودی...
                  </td>
                </tr>
              ) : (
                rows.map((balance) => {
                  const item = lookups.itemsById.get(balance.itemId);
                  const warehouse = lookups.warehousesById.get(balance.warehouseId);
                  const locationCode = balance.locationId
                    ? (locationCodes.get(balance.locationId) ?? balance.locationId)
                    : '';
                  const depleted = Number(balance.onHand) === 0;
                  const usable = Number(balance.available);
                  const { Icon, tile } = itemIconFor(item);
                  const instant = inventoryInstantLabel(balance.updatedAt);
                  const [datePart, timePart] = instant.split('، ');
                  return (
                    <tr
                      key={`${balance.itemId}|${balance.warehouseId}|${balance.locationId}`}
                      data-testid={`inventory-balance-${item?.sku ?? balance.itemId}`}
                      className={ST_TR}
                    >
                      <td className={`${ST_TD} text-right`}>
                        <div className="flex items-center gap-2">
                          <span
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${tile}`}
                          >
                            <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                          </span>
                          <div className="flex flex-col">
                            <span
                              className={`${ST_TYPE.labelLg} font-bold text-[var(--im-fgd)] transition-colors group-hover:text-[var(--im-prit)]`}
                            >
                              {item ? item.name : balance.itemId}
                            </span>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span
                                className={`${ST_MONO} ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
                                dir="ltr"
                              >
                                {item?.sku ?? '—'}
                              </span>
                              <span
                                aria-hidden="true"
                                className="h-1 w-1 rounded-full bg-[var(--im-outl)]"
                              />
                              <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
                                {item ? inventoryItemTypeLabel(item.itemType) : 'کالای نامشخص'}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className={`${ST_TD} text-right`}>
                        <div className="flex flex-col">
                          <span className={`${ST_TYPE.labelMd} text-[var(--im-fgd)]`}>
                            {warehouse ? warehouse.name : balance.warehouseId}
                          </span>
                          <span
                            className={`${ST_MONO} ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
                            dir="ltr"
                          >
                            {warehouse?.code ?? '—'}
                          </span>
                        </div>
                      </td>
                      <td className={`${ST_TD} text-center`}>
                        {locationCode ? (
                          <span className={`${ST_MONO} text-[var(--im-mut2)]`} dir="ltr">
                            {locationCode}
                          </span>
                        ) : (
                          <span className="text-[var(--im-mut2)]">—</span>
                        )}
                      </td>
                      <td className={`${ST_TD} text-center`}>
                        <span
                          className={`${ST_TYPE.headlineMd} font-bold ${
                            depleted ? 'text-[var(--im-mut2)]' : 'text-[var(--im-fgd)]'
                          }`}
                        >
                          {inventoryQuantityLabel(balance.onHand)}
                        </span>
                      </td>
                      <td className={`${ST_TD} text-center text-[var(--im-mut2)]`}>
                        {inventoryQuantityLabel(balance.reserved)}
                      </td>
                      <td className={`${ST_TD} text-center text-[var(--im-mut2)]`}>
                        {inventoryQuantityLabel(balance.blocked)}
                      </td>
                      <td className={`${ST_TD} text-center`}>
                        <span className={usable > 0 ? ST_PILL_AVAILABLE : ST_PILL_MUTED}>
                          {inventoryQuantityLabel(balance.available)}
                        </span>
                      </td>
                      <td className={`${ST_TD} text-center`}>
                        <div className="flex flex-col items-center">
                          <span className={`${ST_TYPE.labelMd} text-[var(--im-fgd)]`}>
                            {datePart}
                          </span>
                          {timePart && (
                            <span
                              className={`${ST_MONO} ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
                              dir="ltr"
                            >
                              {timePart}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={`${ST_TD} text-left`}>
                        <div className="flex items-center justify-end gap-1 opacity-70 transition-opacity group-hover:opacity-100">
                          <Link
                            href="/home/inventory/movements"
                            title="دفتر کاردکس کالا"
                            aria-label={`دفتر کاردکس ${item?.sku ?? balance.itemId}`}
                            data-testid={`inventory-balance-ledger-${item?.sku ?? balance.itemId}`}
                            className={ST_ICON_BTN}
                          >
                            <ScrollText className="h-[18px] w-[18px]" aria-hidden="true" />
                          </Link>
                          <Link
                            href="/home/inventory/transfers"
                            title="انتقال بین انبار‌ها"
                            aria-label={`انتقال ${item?.sku ?? balance.itemId} بین انبار‌ها`}
                            data-testid={`inventory-balance-transfer-${item?.sku ?? balance.itemId}`}
                            className={ST_ICON_BTN}
                          >
                            <ArrowLeftRight className="h-[18px] w-[18px]" aria-hidden="true" />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Empty state — the zip's «no match» block, plus the honest "nothing yet" variant. */}
        {!loading && rows.length === 0 && (
          <div
            data-testid="inventory-stock-empty"
            className="flex flex-col items-center justify-center px-5 py-16 text-center"
          >
            <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--im-elev)] text-[var(--im-mut2)]">
              <SearchX className="h-7 w-7" aria-hidden="true" />
            </span>
            <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
              {filtered ? 'کالایی با این مشخصات یافت نشد' : 'هنوز موجودیای ثبت نشده است'}
            </span>
            <p className={`${ST_TYPE.bodySm} mt-1 max-w-sm text-[var(--im-mut2)]`}>
              {filtered
                ? 'عبارت جستجو یا فیلتر انبار را تغییر دهید یا نسبت به ثبت ورودی جدید در دفتر انبار اقدام نمایید.'
                : 'هر ورود کالا یک ردیف دفتر کل می‌سازد و موجودی این جدول از همان دفتر مشتق می‌شود.'}
            </p>
            {!filtered && canManage && (
              <button
                type="button"
                onClick={() => setPosting('receipt')}
                data-testid="inventory-stock-first-receipt"
                className={`${ST_PRIMARY_BTN} mt-4`}
              >
                <ArrowDownToLine className="h-5 w-5" aria-hidden="true" />
                <span>نخستین ورود کالا</span>
              </button>
            )}
          </div>
        )}

        {/* ---- Table footer: what is on screen, and what this register IS ---- */}
        <div className="flex flex-col items-center justify-between gap-2 bg-[var(--im-dima5)] px-5 py-3.5 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-mut2)] sm:flex-row">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              نمایش{' '}
              <strong className="text-[var(--im-fgd)]" data-testid="inventory-stock-visible">
                {toPersianDigits(rows.length)}
              </strong>{' '}
              از {toPersianDigits(total)} اقلام فعال در پایگاه داده
            </span>
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--im-outl)]" />
            <span className="text-[var(--im-grnt)]">
              موجودی از دفتر گردش مشتق می‌شود — ویرایش مستقیم آن ممکن نیست
            </span>
          </div>
          <nav
            aria-label="صفحه‌بندی"
            data-testid="inventory-pagination"
            className="flex items-center gap-1"
          >
            <button
              type="button"
              data-testid="inventory-page-prev"
              aria-label="صفحه قبلی"
              disabled={page <= 1 || refreshing}
              onClick={() => {
                setPage((current) => Math.max(1, current - 1));
                beginRefresh();
              }}
              className={ST_PAGE_BTN}
            >
              قبلی
            </button>
            <span
              className={`${ST_MONO} rounded-lg bg-[var(--im-pri)] px-3 py-1 font-bold text-[var(--im-onpri)]`}
            >
              {toPersianDigits(page)}
            </span>
            <button
              type="button"
              data-testid="inventory-page-next"
              aria-label="صفحه بعدی"
              disabled={page >= totalPages || refreshing}
              onClick={() => {
                setPage((current) => Math.min(totalPages, current + 1));
                beginRefresh();
              }}
              className={ST_PAGE_BTN}
            >
              بعدی
            </button>
          </nav>
        </div>
      </section>

      {posting && (
        <PostingDialog
          kind={posting}
          lookups={lookups}
          onClose={() => setPosting(null)}
          onDone={(message) => {
            setPosting(null);
            setFeedback(message);
            reload();
            lookups.reload();
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PRESENTATION HELPERS
// ---------------------------------------------------------------------------

/**
 * One card of the KPI pulse strip: the caption and its icon on the first line, the oversized
 * figure and a trailing note on the second — the anatomy the zip repeats four times.
 */
function StockKpiCard({
  testId,
  label,
  value,
  icon,
  iconClass,
  valueClass = 'text-[var(--im-fgd)]',
  footnote,
}: {
  testId: string;
  label: string;
  value: string;
  icon: React.ReactNode;
  iconClass: string;
  valueClass?: string;
  footnote: React.ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className={`${ST_PANEL} flex flex-col justify-between overflow-hidden p-3`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={`${ST_TYPE.labelMd} text-[var(--im-mut2)]`}>{label}</span>
        <span className={iconClass}>{icon}</span>
      </div>
      <div className="mt-2 flex items-baseline justify-between gap-2">
        <span className={`${ST_TYPE.kpi} font-black ${valueClass}`}>{value}</span>
        {footnote}
      </div>
    </div>
  );
}

/**
 * «۹۴.۶٪ ظرفیت» — the available figure as a fraction of on-hand, which is the caption the zip
 * prints on that card. Both operands are the SERVER's aggregates, so this is presentation
 * arithmetic on two facts, not a second definition of either.
 */
function availableShareLabel(overview: InventoryStockOverview): string {
  if (overview.quantities.onHand <= 0) return 'بدون موجودی';
  const share = (overview.quantities.available / overview.quantities.onHand) * 100;
  return `${toPersianDigits(share.toFixed(1))}٪ ظرفیت`;
}

/** The browser's clock to the minute — «آخرین اعتبار‌سنجی خودکار: ۱۴:۳۲». */
function reconTimeLabel(at: Date): string {
  return new Intl.DateTimeFormat('fa-IR', { hour: '2-digit', minute: '2-digit' }).format(at);
}

/**
 * The row's icon tile. The zip hand-picks an icon per row; a register cannot, so the choice is
 * DERIVED from the item's own tracking policy — lot, serial, or plain stocked — which keeps
 * two different rows of one class looking the same on every render.
 */
function itemIconFor(item: InventoryItem | undefined): { Icon: LucideIcon; tile: string } {
  if (!item) return { Icon: Package, tile: 'bg-[var(--im-elev)] text-[var(--im-fg3)]' };
  if (item.trackingMode === 'LOT') {
    return { Icon: Layers, tile: 'bg-[var(--im-cynta12)] text-[var(--im-cynt)]' };
  }
  if (item.trackingMode === 'SERIAL') {
    return { Icon: Factory, tile: 'bg-[var(--im-elev)] text-[var(--im-prit)]' };
  }
  return { Icon: Package, tile: 'bg-[var(--im-prita10)] text-[var(--im-prit)]' };
}

/**
 * LOCATION CODES FOR THE CELLS ON SCREEN.
 *
 * `StockBalance.locationId` is an id, and the zip prints a code (`B-12-04`). The platform
 * exposes locations PER WAREHOUSE, so this reads the ones the page actually needs — at most
 * one request per distinct warehouse on the current page, each cached for the view's life,
 * never a request per row and never a request for a warehouse the page is not showing. A
 * location that fails to load falls back to its id in the cell, which is worse-looking but
 * never wrong.
 */
function useStockLocationCodes(warehouseIds: string[]): Map<string, string> {
  const [codes, setCodes] = React.useState<Map<string, string>>(() => new Map());
  const loaded = React.useRef<Set<string>>(new Set());

  React.useEffect(() => {
    const missing = warehouseIds.filter((id) => id.length > 0 && !loaded.current.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    Promise.all(
      missing.map((id) => fetchWarehouseLocations(id).catch(() => [] as InventoryLocation[]))
    ).then((lists) => {
      if (cancelled) return;
      for (const id of missing) loaded.current.add(id);
      setCodes((previous) => {
        const next = new Map(previous);
        for (const list of lists) {
          for (const location of list) next.set(location.id, location.code);
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [warehouseIds]);

  return codes;
}
