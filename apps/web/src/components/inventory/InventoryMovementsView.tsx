'use client';

import * as React from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  History,
  ListFilter,
  Lock,
  PackageMinus,
  PackagePlus,
  Printer,
  RefreshCw,
  Scale,
  Search,
  SearchX,
  ShieldCheck,
  Store,
  Table2,
  TrendingDown,
  TrendingUp,
  Undo2,
  X
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  fetchMovements,
  fetchMovementsOverview,
  reverseMovement,
  INVENTORY_MOVEMENT_KINDS,
  type InventoryItem,
  type InventoryMovement,
  type InventoryMovementKind,
  type InventoryMovementsOverview,
  type InventoryWarehouse
} from '@/lib/inventory-api';
import {
  inventoryDateLabel,
  inventoryMovementKindLabel,
  inventoryQuantityLabel,
  inventoryQuantityWithUnit,
  inventorySourceLabel,
  inventoryTimeLabel
} from '@/lib/inventory-labels';
import { InventoryConfirmDialog, useInventoryLookups, WarehousePicker } from './inventory-shared';
import {
  ST_FIELD,
  ST_LABEL,
  ST_LEDGER_TABLE,
  ST_MONO,
  ST_PAGE_BTN,
  ST_PANEL,
  ST_PILL_LIVE,
  ST_PILL_MUTED,
  ST_SELECT_TRIGGER,
  ST_SHELL,
  ST_TABLE_CARD,
  ST_TABLE_SCROLL,
  ST_TBODY,
  ST_THEAD_ROW,
  ST_TOOL_BTN,
  ST_TR,
  ST_TYPE
} from './inventory-stock-theme';

/**
 * Phase W1-UI (second generation): the stock ledger — `/home/inventory/movements`, re-cut to the
 * zip's `stitch_(11)` export («دفتر گردش کالا» / «Immutable Ledger v4»).
 *
 * THE LEDGER IS APPEND-ONLY ON SCREEN AS IT IS IN THE DATABASE: there is no edit and no delete
 * anywhere — the one corrective act is «برگشت ثبت», which the server turns into a REVERSAL row
 * (its own audit), at most once per movement (a second ask answers 409, surfaced as a fact).
 *
 * WHAT CAME OVER FROM THE ZIP, ELEMENT BY ELEMENT: the title card (accent bar, h1, the ledger's
 * badge, the shield line under it, and three quick tools — «تازه‌سازی», «خروجی CSV», print), the
 * four-card pulse, the filter bar (نوع گردش | بازه زمانی | انبار | جستجو | counter), the
 * eight-column table (نوع گردش | کالا و مشخصات | انبار / محل | مقدار | مقدار پایه | منبع گردش /
 * سند | زمان ثبت (جلالی) | عملیات سند) with its dotted kind pills and two-line date cell, the
 * footer («نمایش ردیف x تا y از N گردش ثبت‌شده» plus the pager), the three closing cards, the
 * reversal modal with its consequences box, and the toast — the layout, the surfaces, the
 * typescale and the tokens of `inventory-stock-theme.ts`, the sheet this screen shares with the
 * stock and transfer screens.
 *
 * LETTERED ICONS ARE THE ONE DEVIATION, documented in that token file: the zip renders Material
 * Symbols, which this bundle does not load (`lucide-react` is the platform's set). Each icon is
 * chosen by MEANING — the history glyph for a ledger, the store for a warehouse, the undo arrow
 * for the one corrective act.
 *
 * WHAT THE ZIP COULD NOT HAVE, AND THEREFORE WHAT I DECIDED — because a screen may not print a
 * figure or a promise it did not read:
 *   - its strip was four hard-coded numbers (۱۸۴ / ۹۲ / ۷۶- / ۳) with invented deltas; here every
 *     figure is `GET /inventory/stock/movements/overview` — a DIFFERENT read from the page of rows
 *     under it, which the spec proves with a one-row ledger standing under a strip that reports the
 *     day;
 *   - its «بازه زمانی: امروز» chip was decoration; here it is the filter the SERVER applies
 *     (`from`, computed against the same UTC day the API's own «امروز» uses) and the chip prints
 *     the Jalali date of the window that was actually asked for;
 *   - its search box filtered nothing (the zip's table is six hard-coded rows); here it is the
 *     server's `search` predicate over the item's SKU/name and the opaque source pair;
 *   - its «خروجی اکسل» button produced no file. This one builds a real CSV of the rows on screen
 *     (UTF-8 BOM, so Excel reads the Persian headers as Persian) and its title says exactly what it
 *     exports rather than naming a spreadsheet format this platform cannot write;
 *   - its «پایگاه داده رمز‌نگاری‌شده بلاکچین انبار» and «آخرین پینگ: ۴ ثانیه پیش» are claims this
 *     platform cannot make — there is no chain and no device ping. The footer states what is true
 *     (the ledger is append-only) and the closing card prints the ledger's own Σ, the one
 *     invariant the datastore genuinely keeps.
 *
 * RESPONSIVE: the strip, the closing cards and every interior of this screen are grids that
 * collapse 4→2→1, and the table keeps its eight columns while scrolling INSIDE its own card
 * (`ST_LEDGER_TABLE`'s minimum) — which is what leaves the page free of horizontal overflow at
 * 390px.
 */

const PAGE_SIZE = 25;
/** The stock screen's debounce contract: the filter is the server's, submitted on a pause. */
const SEARCH_DEBOUNCE_MS = 350;
const EXPORT_BOM = '\uFEFF';

type LedgerPeriod = 'today' | '7d' | '30d' | 'all';

const PERIOD_OPTIONS: ReadonlyArray<{ value: LedgerPeriod; label: string }> = [
  { value: 'all', label: 'همه بازه‌ها' },
  { value: 'today', label: 'امروز' },
  { value: '7d', label: '۷ روز گذشته' },
  { value: '30d', label: '۳۰ روز گذشته' }
];

/**
 * THE PILL VOCABULARY OF THE KIND COLUMN — the zip's own three-state palette (inbound green,
 * outbound sky, variance amber) plus the neutral indigo it gives a reversal row. Keyed by the
 * module's REAL kinds, so all nine have a look and none falls through to an unstyled default.
 */
const KIND_MARKER: Record<InventoryMovementKind, { pill: string; dot: string }> = {
  RECEIPT: { pill: 'bg-[var(--im-grnda3)] text-[var(--im-grnt)]', dot: 'bg-[var(--im-grnt)]' },
  TRANSFER_IN: { pill: 'bg-[var(--im-grnda3)] text-[var(--im-grnt)]', dot: 'bg-[var(--im-grnt)]' },
  RETURN_TO_STOCK: { pill: 'bg-[var(--im-grnda3)] text-[var(--im-grnt)]', dot: 'bg-[var(--im-grnt)]' },
  ISSUE: { pill: 'bg-[var(--im-cyna2)] text-[var(--im-cynt)]', dot: 'bg-[var(--im-cynt)]' },
  TRANSFER_OUT: { pill: 'bg-[var(--im-cyna2)] text-[var(--im-cynt)]', dot: 'bg-[var(--im-cynt)]' },
  SUPPLIER_RETURN: { pill: 'bg-[var(--im-cyna2)] text-[var(--im-cynt)]', dot: 'bg-[var(--im-cynt)]' },
  ADJUSTMENT: { pill: 'bg-[var(--im-amba15)] text-[var(--im-ambt)]', dot: 'bg-[var(--im-amb)]' },
  COUNT_VARIANCE: { pill: 'bg-[var(--im-amba15)] text-[var(--im-ambt)]', dot: 'bg-[var(--im-amb)]' },
  REVERSAL: { pill: 'bg-[var(--im-prita18)] text-[var(--im-prit)]', dot: 'bg-[var(--im-prit)]' }
};

/**
 * THE CHIP'S WINDOW, COMPUTED ON UTC — the same definition of «امروز» the server's own boundaries
 * use (`stats.movements.postedToday`, the strip's `today.*`). A local-midnight boundary would ask
 * the API for a window starting three and a half hours late, and a card labelled «امروز» would
 * then describe a range the server's own «امروز» disagrees with.
 *
 * `to` is deliberately absent: the chip means «از این مرز تا اکنون», and an open window cannot
 * exclude a row posted between the render and the response.
 */
export function periodWindow(
  period: LedgerPeriod,
  now: Date = new Date()
): { from?: string; to?: string } {
  if (period === 'all') return {};
  const startOfToday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  if (period === 'today') return { from: startOfToday.toISOString() };
  const days = period === '7d' ? 6 : 29;
  return { from: new Date(startOfToday.getTime() - days * 24 * 60 * 60 * 1000).toISOString() };
}

/**
 * THE DESIGN'S PAGER: the first page, the pages around the current one, the last page, and an
 * ellipsis wherever the runs are not adjacent. Bounded at five numbers so the footer never wraps
 * on a phone, and computed from `totalPages` — never from the rows that happen to be on screen.
 */
export function pageWindow(page: number, totalPages: number): Array<number | 'gap'> {
  if (totalPages <= 5) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const wanted = new Set<number>([1, totalPages, page - 1, page, page + 1]);
  const pages = [...wanted].filter((p) => p >= 1 && p <= totalPages).sort((a, b) => a - b);
  const out: Array<number | 'gap'> = [];
  pages.forEach((p, index) => {
    if (index > 0 && p - pages[index - 1] > 1) out.push('gap');
    out.push(p);
  });
  return out;
}

/**
 * THE TOOLBAR'S EXPORT — the rows ON SCREEN, as CSV.
 *
 * WHY CSV AND NOT XLSX: this platform ships no spreadsheet writer, and a button that claims to
 * produce a file it cannot build is a lie. So the button exports what it can honestly produce —
 * this page's rows, in the same vocabulary the table prints — and its title says so. `sourceId`
 * travels in FULL because that is the identifier a reconciliation needs; the table deliberately
 * prints only its first eight characters.
 */
export function movementLedgerCsv(
  rows: InventoryMovement[],
  items: ReadonlyMap<string, InventoryItem>,
  warehouses: ReadonlyMap<string, InventoryWarehouse>
): string {
  const cell = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const header = [
    'نوع گردش',
    'نام کالا',
    'کد کالا',
    'انبار',
    'محل',
    'مقدار',
    'واحد',
    'مقدار پایه',
    'منبع گردش',
    'شناسه سند',
    'تاریخ ثبت',
    'ساعت ثبت'
  ];
  const lines = rows.map((row) => {
    const item = items.get(row.itemId);
    const warehouse = warehouses.get(row.warehouseId);
    return [
      inventoryMovementKindLabel(row.kind),
      item ? item.name : row.itemId,
      item ? item.sku : '',
      warehouse ? warehouse.code : row.warehouseId,
      row.locationId,
      row.quantity,
      row.unit,
      row.baseQuantity,
      row.sourceType,
      row.sourceId,
      inventoryDateLabel(row.postedAt),
      inventoryTimeLabel(row.postedAt)
    ]
      .map(cell)
      .join(',');
  });
  return [header.map(cell).join(','), ...lines].join('\r\n');
}

export function InventoryMovementsView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');

  const [page, setPage] = React.useState(1);
  const [kindFilter, setKindFilter] = React.useState<InventoryMovementKind | ''>('');
  const [warehouseFilter, setWarehouseFilter] = React.useState('');
  const [period, setPeriod] = React.useState<LedgerPeriod>('all');
  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  const [rows, setRows] = React.useState<InventoryMovement[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<InventoryMovementsOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [lastReadAt, setLastReadAt] = React.useState<Date | null>(null);

  const [reverseTarget, setReverseTarget] = React.useState<InventoryMovement | null>(null);
  const [pending, setPending] = React.useState(false);

  const lookups = useInventoryLookups(isAuthenticated && canRead);

  const beginRefresh = React.useCallback(() => {
    setRefreshing(true);
    setError(null);
  }, []);
  const reload = React.useCallback(() => {
    setReloadToken((token) => token + 1);
    setRefreshing(true);
    setError(null);
  }, []);

  // ---- reads ---------------------------------------------------------------

  /**
   * THE TABLE'S READ — one page of the ledger under every filter the screen offers. The period chip
   * travels as the SERVER's `from`, so «امروز» narrows the QUERY instead of hiding rows in the DOM:
   * a DOM filter would leave the footer counting rows the user cannot see.
   */
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    const range = periodWindow(period);
    fetchMovements({
      kind: kindFilter || undefined,
      warehouseId: warehouseFilter || undefined,
      search: appliedSearch || undefined,
      from: range.from,
      to: range.to,
      page,
      pageSize: PAGE_SIZE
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
        // The card that says the ledger is read says WHEN it was read — a claim it can support.
        setLastReadAt(new Date());
      });
    return () => {
      cancelled = true;
    };
  }, [
    isAuthenticated,
    rbac.isLoading,
    canRead,
    kindFilter,
    warehouseFilter,
    appliedSearch,
    period,
    page,
    reloadToken
  ]);

  /**
   * THE STRIP'S OWN READ — today's pulse and the ledger's own Σ, never narrowed by the filters
   * above: its captions name today and the ledger, so a strip that followed the search box would
   * print «کل تراکنش‌های امروز: ۰» over a table full of rows. A failed strip is not an error banner
   * either — the four cards fall back to «—» and the ledger keeps its rows.
   */
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    fetchMovementsOverview()
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {
        if (!cancelled) setOverview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, reloadToken, sharedVersion]);

  /** The search box is the SERVER's filter, debounced — and any filter returns to page one. */
  React.useEffect(() => {
    if (searchInput === appliedSearch) return;
    const timer = setTimeout(() => {
      setPage(1);
      setAppliedSearch(searchInput.trim());
      beginRefresh();
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput, appliedSearch, beginRefresh]);

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی..." />;
  if (forbidden || (enforcePermissions && !canRead)) {
    return <CoreForbidden message="دسترسی به دفتر گردش برای شما فعال نیست." />;
  }

  // ---- acts ----------------------------------------------------------------

  /** Every filter is a NEW view of the ledger: it applies server-side and starts at page one. */
  const applyFilter = (apply: () => void) => {
    setPage(1);
    apply();
    beginRefresh();
  };

  const runReverse = async () => {
    if (!reverseTarget) return;
    setPending(true);
    try {
      await reverseMovement(reverseTarget.id);
      setFeedback(
        `گردش «${inventoryMovementKindLabel(reverseTarget.kind)}» برگشت داده شد — ردیف معکوس در دفتر درج گردید.`
      );
      setReverseTarget(null);
      reload();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'برگشت ثبت ناموفق بود.');
      setReverseTarget(null);
    } finally {
      setPending(false);
    }
  };

  const exportCurrentPage = () => {
    if (rows.length === 0) {
      setFeedback('ردیفی برای خروجی گرفتن روی این صفحه وجود ندارد.');
      return;
    }
    const csv = movementLedgerCsv(rows, lookups.itemsById, lookups.warehousesById);
    const blob = new Blob([`${EXPORT_BOM}${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `inventory-ledger-page-${page}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback(`خروجی CSV از ${toPersianDigits(rows.length)} ردیف همین صفحه ساخته شد.`);
  };

  // ---- derived -------------------------------------------------------------

  const located = periodWindow(period);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstRow = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastRow = Math.min(page * PAGE_SIZE, total);
  const filtered = Boolean(appliedSearch || warehouseFilter || kindFilter || period !== 'all');
  const periodLabel = rangeLabel(period, located.from);

  return (
    <div data-testid="inventory-movements-shell" className={ST_SHELL}>
      {/* ---- 1. Title card: accent bar, h1, the ledger's badge, the shield line, three tools ---- */}
      <section
        className={`${ST_PANEL} flex flex-col justify-between gap-3 p-5 xl:flex-row xl:items-center`}
      >
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className="h-6 w-2.5 rounded-full bg-[var(--im-pri)] shadow-[0_0_12px_var(--im-pria6)]"
            />
            <h1 className={`${ST_TYPE.headlineXl} text-[var(--im-fgd)]`}>دفتر گردش کالا</h1>
            <span data-testid="inventory-mov-badge" className={ST_PILL_LIVE}>
              دفتر تغییر‌ناپذیر موجودی
            </span>
          </div>
          <p className={`${ST_TYPE.bodyMd} ms-4 flex max-w-3xl items-center gap-1.5 text-[var(--im-fg3)]`}>
            <ShieldCheck className="h-[18px] w-[18px] shrink-0 text-[var(--im-grnt)]" aria-hidden="true" />
            <span>
              ثبت‌های تغییر‌ناپذیر موجودی — هر اصلاح یک «برگشت ثبت» جدید است، نه ویرایش یا حذف
              مستقیم
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={reload}
            disabled={loading || refreshing}
            data-testid="inventory-mov-refresh"
            className={`${ST_TOOL_BTN} bg-[var(--im-pri)] text-[var(--im-onpri)] hover:bg-[var(--im-pri4)] hover:text-white`}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-[18px] w-[18px] ${
                refreshing ? 'animate-spin' : 'transition-transform duration-500 group-hover:rotate-180'
              }`}
            />
            <span>تازه‌سازی</span>
          </button>
          <button
            type="button"
            onClick={exportCurrentPage}
            disabled={rows.length === 0}
            title="خروجی CSV از ردیف‌های همین صفحه — قابل باز شدن در Excel"
            data-testid="inventory-mov-export"
            className={`${ST_TOOL_BTN} bg-[var(--im-s3d)] text-[var(--im-fgd)] hover:bg-[var(--im-elev)]`}
          >
            <Table2 className="h-[18px] w-[18px] text-[var(--im-grnt)]" aria-hidden="true" />
            <span>خروجی CSV</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            title="چاپ دفتر روزنامه انبار"
            data-testid="inventory-mov-print"
            className="flex items-center justify-center rounded-xl bg-[var(--im-s3d)] p-2.5 text-[var(--im-fg3)] transition-colors hover:bg-[var(--im-elev)] hover:text-[var(--im-fgd)]"
          >
            <Printer className="h-5 w-5" aria-hidden="true" />
            <span className="sr-only">چاپ دفتر گردش کالا</span>
          </button>
        </div>
      </section>

      {/* ---- 2. The four-card pulse — every figure is the strip's own read, not a count of rows ---- */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <LedgerKpiCard
          testId="inventory-mov-kpi-today"
          label="کل تراکنش‌های امروز"
          value={overview ? toPersianDigits(overview.today.total) : '—'}
          icon={<History className="h-[18px] w-[18px]" aria-hidden="true" />}
          iconClass="bg-[var(--im-elev)] text-[var(--im-prit)]"
          pill={<DayTrendPill overview={overview} />}
        />
        <LedgerKpiCard
          testId="inventory-mov-kpi-inbound"
          label="حجم ورودی و انتقالات"
          value={overview ? toPersianDigits(overview.today.inboundQuantity) : '—'}
          valueClass="text-[var(--im-grnt)]"
          icon={<PackagePlus className="h-[18px] w-[18px]" aria-hidden="true" />}
          iconClass="bg-[var(--im-grnda2)] text-[var(--im-grnt)]"
          pill={<span data-testid="inventory-mov-day-balance" className={ST_PILL_MUTED}>{dayBalanceLabel(overview)}</span>}
          footnote="Σ مقدار پایه در روز جاری"
        />
        <LedgerKpiCard
          testId="inventory-mov-kpi-outbound"
          label="حجم خروجی انبار‌ها"
          value={overview ? toPersianDigits(overview.today.outboundQuantity) : '—'}
          valueClass="text-[var(--im-cynt)]"
          icon={<PackageMinus className="h-[18px] w-[18px]" aria-hidden="true" />}
          iconClass="bg-[var(--im-cyna2)] text-[var(--im-cynt)]"
          pill={
            <span
              data-testid="inventory-mov-source-warehouses"
              className="inline-flex items-center rounded-full bg-[var(--im-cyna2)] px-2.5 py-0.5 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-cynt)]"
            >
              {overview ? `${toPersianDigits(overview.today.sourceWarehouses)} انبار مبدأ` : '—'}
            </span>
          }
          footnote="Σ مقدار پایه خروجی روز جاری"
        />
        <LedgerKpiCard
          testId="inventory-mov-kpi-corrections"
          label="اصلاحات و برگشت ثبت"
          value={overview ? toPersianDigits(overview.today.corrections) : '—'}
          icon={<Undo2 className="h-[18px] w-[18px]" aria-hidden="true" />}
          iconClass="bg-[var(--im-pria2)] text-[var(--im-prit)]"
          pill={<ErrorRatePill overview={overview} />}
        />
      </div>

      {/* ---- 3. Filter bar: kind, period, warehouse, search, counter ---- */}
      <section
        data-testid="inventory-mov-filters"
        className={`${ST_PANEL} mt-4 flex flex-col gap-3 p-3 lg:flex-row lg:items-end lg:justify-between`}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:w-auto lg:grid-cols-3">
          <div className="lg:w-60">
            <span id="inventory-mov-kind-label" className={ST_LABEL}>
              نوع گردش
            </span>
            <div className="relative">
              <ListFilter
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-3 h-5 w-5 text-[var(--im-mut2)]"
              />
              <CoreSelect
                id="inventory-mov-kind"
                testId="inventory-mov-kind"
                value={kindFilter}
                onChange={(next) =>
                  applyFilter(() => setKindFilter(next as InventoryMovementKind | ''))
                }
                options={[
                  { value: '', label: 'همه انواع گردش' },
                  ...INVENTORY_MOVEMENT_KINDS.map((kind) => ({
                    value: kind,
                    label: inventoryMovementKindLabel(kind)
                  }))
                ]}
                ariaLabel="فیلتر نوع گردش"
                ariaLabelledBy="inventory-mov-kind-label"
                triggerClassName={ST_SELECT_TRIGGER}
              />
            </div>
          </div>

          <div className="lg:w-52">
            <span id="inventory-mov-period-label" className={ST_LABEL}>
              بازه زمانی
            </span>
            <div className="relative">
              <CalendarDays
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-3 h-5 w-5 text-[var(--im-mut2)]"
              />
              <CoreSelect
                id="inventory-mov-period"
                testId="inventory-mov-period"
                value={period}
                onChange={(next) => applyFilter(() => setPeriod(next as LedgerPeriod))}
                options={PERIOD_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label
                }))}
                ariaLabel="بازه زمانی دفتر"
                ariaLabelledBy="inventory-mov-period-label"
                triggerClassName={ST_SELECT_TRIGGER}
              />
            </div>
          </div>

          <div className="lg:w-60">
            <span id="inventory-mov-warehouse-label" className={ST_LABEL}>
              انبار
            </span>
            <div className="relative">
              <Store
                aria-hidden="true"
                className="pointer-events-none absolute start-3 top-3 h-5 w-5 text-[var(--im-mut2)]"
              />
              <WarehousePicker
                id="inventory-mov-warehouse"
                testId="inventory-mov-warehouse"
                value={warehouseFilter}
                onChange={(next) => applyFilter(() => setWarehouseFilter(next))}
                warehouses={lookups.warehouses}
                includeInactive
              />
            </div>
          </div>
        </div>

        <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-end lg:w-auto">
          <div className="sm:w-72">
            <label className={ST_LABEL} htmlFor="inventory-mov-search">
              جستجوی کد تراکنش یا کالا
            </label>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                applyFilter(() => setAppliedSearch(searchInput.trim()));
              }}
              className="relative flex items-center"
            >
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute start-3 h-5 w-5 text-[var(--im-mut2)]"
              />
              <input
                id="inventory-mov-search"
                data-testid="inventory-mov-search"
                type="text"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="کد گردش/سند، SKU یا نام کالا..."
                aria-label="جستجوی دفتر گردش"
                className={`${ST_FIELD} pe-24 ps-11`}
              />
              {searchInput.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    applyFilter(() => setAppliedSearch(''));
                  }}
                  data-testid="inventory-mov-search-clear"
                  className="absolute end-2.5 flex items-center gap-1 rounded-lg bg-[var(--im-elev2)] px-2 py-1 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-fg3)] transition-colors hover:text-[var(--im-fgd)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>پاک‌سازی</span>
                </button>
              )}
            </form>
          </div>

          <div className="flex flex-col gap-1">
            <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>بازه فعال</span>
            <span data-testid="inventory-mov-range" className={`${ST_PILL_MUTED} whitespace-nowrap`}>
              {periodLabel}
            </span>
          </div>

          <div className="hidden flex-col gap-1 xl:flex">
            <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>تراکنش‌ها</span>
            <span data-testid="inventory-mov-visible-count" className={ST_PILL_MUTED}>
              {toPersianDigits(total)} مورد نمایش داده شده
            </span>
          </div>
        </div>
      </section>

      {/* ---- 4. The ledger: eight columns, one card, horizontal scroll inside it ---- */}
      <section data-testid="inventory-mov-panel" className={`${ST_TABLE_CARD} mt-4`}>
        {error && (
          <p
            role="alert"
            data-testid="inventory-mov-error"
            className="mx-5 mt-4 flex items-start gap-2 rounded-xl bg-[var(--im-errta12)] px-3 py-2 text-[0.75rem] leading-[1.25rem] text-[var(--im-errt)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <div className={ST_TABLE_SCROLL} aria-busy={refreshing}>
          <table data-testid="inventory-mov-table" className={ST_LEDGER_TABLE}>
            <thead>
              <tr className={ST_THEAD_ROW}>
                <th className={`${MOV_TH} text-right`}>نوع گردش</th>
                <th className={`${MOV_TH} text-right`}>کالا و مشخصات</th>
                <th className={`${MOV_TH} text-right`}>انبار / محل</th>
                <th className={`${MOV_TH} text-center`}>مقدار</th>
                <th className={`${MOV_TH} text-center`}>مقدار پایه</th>
                <th className={`${MOV_TH} text-right`}>منبع گردش / سند</th>
                <th className={`${MOV_TH} text-right`}>زمان ثبت (جلالی)</th>
                <th className={`${MOV_TH} text-left`}>عملیات سند</th>
              </tr>
            </thead>
            <tbody className={ST_TBODY}>
              {loading && rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    data-testid="inventory-mov-loading"
                    className="px-3 py-10 text-center text-[0.75rem] text-[var(--im-mut2)]"
                  >
                    در حال دریافت دفتر گردش...
                  </td>
                </tr>
              ) : (
                rows.map((movement) => {
                  const item = lookups.itemsById.get(movement.itemId);
                  const warehouse = lookups.warehousesById.get(movement.warehouseId);
                  const outbound = movement.baseQuantity.startsWith('-');
                  return (
                    <tr
                      key={movement.id}
                      data-testid={`inventory-mov-row-${movement.id}`}
                      className={ST_TR}
                    >
                      <td className={`${MOV_TD} text-right`}>
                        <MovementKindPill kind={movement.kind} />
                      </td>

                      <td className={`${MOV_TD} text-right`}>
                        <div className="flex flex-col">
                          <span
                            className={`${ST_TYPE.labelLg} font-bold text-[var(--im-fgd)] transition-colors group-hover:text-[var(--im-prit)]`}
                          >
                            {item ? item.name : movement.itemId}
                          </span>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span
                              className={`${ST_MONO} ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
                              dir="ltr"
                            >
                              {item ? item.sku : '—'}
                            </span>
                            {movement.note && (
                              <>
                                <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--im-outl)]" />
                                <span
                                  className={`${ST_TYPE.labelSm} max-w-[14rem] truncate text-[var(--im-mut2)]`}
                                  title={movement.note}
                                >
                                  {movement.note}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className={`${MOV_TD} text-right`}>
                        <div
                          className={`${ST_MONO} ${ST_TYPE.bodySm} flex items-center gap-1.5 text-[var(--im-fg3)]`}
                        >
                          <Store className="h-4 w-4 shrink-0 text-[var(--im-mut2)]" aria-hidden="true" />
                          <span dir="ltr">{warehouse ? warehouse.code : movement.warehouseId}</span>
                          {movement.locationId && (
                            <span className="text-[var(--im-mut2)]">/ {movement.locationId}</span>
                          )}
                        </div>
                      </td>

                      <td className={`${MOV_TD} text-center`}>
                        <span
                          className={`${ST_TYPE.labelLg} font-bold ${
                            outbound ? 'text-[var(--im-cynt)]' : 'text-[var(--im-grnt)]'
                          }`}
                        >
                          {inventoryQuantityWithUnit(movement.quantity, movement.unit)}
                        </span>
                      </td>

                      <td className={`${MOV_TD} text-center`}>
                        <span
                          className={`${ST_MONO} ${ST_TYPE.bodySm} text-[var(--im-mut2)]`}
                          dir="ltr"
                        >
                          {inventoryQuantityLabel(movement.baseQuantity)}
                        </span>
                      </td>

                      <td className={`${MOV_TD} text-right`}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`${ST_TYPE.bodySm} text-[var(--im-fg3)]`}>
                            {inventorySourceLabel(movement.sourceType, movement.sourceId)}
                          </span>
                          {movement.reversesMovementId && (
                            <span
                              data-testid={`inventory-mov-reversal-${movement.id}`}
                              className="inline-flex items-center rounded-full bg-[var(--im-errta12)] px-2 py-0.5 text-[0.625rem] leading-[0.875rem] text-[var(--im-errt)]"
                            >
                              برگشت
                            </span>
                          )}
                        </div>
                      </td>

                      <td className={`${MOV_TD} text-right`}>
                        <div className={`${ST_MONO} ${ST_TYPE.bodySm} flex flex-col text-[var(--im-fg3)]`}>
                          <span>{inventoryDateLabel(movement.postedAt)}</span>
                          <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
                            {inventoryTimeLabel(movement.postedAt)}
                          </span>
                        </div>
                      </td>

                      <td className={`${MOV_TD} text-left`}>
                        {!canManage ? (
                          <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>—</span>
                        ) : movement.kind === 'REVERSAL' ? (
                          <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
                            ردیف معکوس — خودش برگشت‌پذیر نیست
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setReverseTarget(movement)}
                            data-testid={`inventory-mov-reverse-${movement.id}`}
                            className={`${MOV_ACTION} bg-[var(--im-elev)] text-[var(--im-fgd)] hover:bg-[var(--im-elev2)]`}
                          >
                            <Undo2 className="h-4 w-4 text-[var(--im-prit)]" aria-hidden="true" />
                            <span>برگشت ثبت</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* ---- 5. Empty state: a filtered miss and an empty ledger are different facts ---- */}
        {!loading && rows.length === 0 && (
          <div
            data-testid="inventory-mov-empty"
            className="flex flex-col items-center justify-center px-5 py-16 text-center"
          >
            <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--im-elev)] text-[var(--im-mut2)]">
              <SearchX className="h-7 w-7" aria-hidden="true" />
            </span>
            <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
              {filtered ? 'گردشی با این فیلتر‌ها یافت نشد' : 'هنوز گردشی در دفتر ثبت نشده است'}
            </span>
            <p className={`${ST_TYPE.bodySm} mt-1 max-w-md text-[var(--im-mut2)]`}>
              {filtered
                ? 'پالایش‌ها را به حالت اولیه بازگردانید تا سایر گردش‌ها را ببینید.'
                : 'دفتر فقط-افزودنی است: نخستین رسید انبار یا انتقال، نخستین ردیف این دفتر را می‌سازد.'}
            </p>
          </div>
        )}

        {/* ---- 6. Footer: what is on screen, the honest caption, then the pager ---- */}
        <div className="flex flex-col items-center justify-between gap-3 bg-[var(--im-dima5)] px-5 py-3.5 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-mut2)] sm:flex-row">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              {total === 0 ? (
                'هیچ گردشی در دفتر ثبت نشده است'
              ) : (
                <>
                  نمایش ردیف{' '}
                  <strong className="text-[var(--im-fgd)]" data-testid="inventory-mov-visible">
                    {toPersianDigits(firstRow)}
                  </strong>{' '}
                  تا <strong className="text-[var(--im-fgd)]">{toPersianDigits(lastRow)}</strong> از{' '}
                  <strong className="text-[var(--im-fgd)]">{toPersianDigits(total)}</strong> گردش ثبت‌شده
                </>
              )}
            </span>
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--im-outl)]" />
            <span className="text-[var(--im-cynt)]">
              دفتر فقط-افزودنی است — ردیفی حذف یا ویرایش نمی‌شود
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
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
            {pageWindow(page, totalPages).map((entry, index) =>
              entry === 'gap' ? (
                <span key={`gap-${index}`} className="px-1 text-[var(--im-mut2)]">
                  ...
                </span>
              ) : entry === page ? (
                <span
                  key={entry}
                  aria-current="page"
                  data-testid="inventory-page-current"
                  className={`${ST_MONO} rounded-lg bg-[var(--im-pri)] px-3 py-1 font-bold text-[var(--im-onpri)]`}
                >
                  {toPersianDigits(entry)}
                </span>
              ) : (
                <button
                  key={entry}
                  type="button"
                  data-testid={`inventory-page-${entry}`}
                  aria-label={`صفحه ${toPersianDigits(entry)}`}
                  disabled={refreshing}
                  onClick={() => {
                    setPage(entry);
                    beginRefresh();
                  }}
                  className={ST_PAGE_BTN}
                >
                  {toPersianDigits(entry)}
                </button>
              )
            )}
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
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          </nav>
        </div>
      </section>

      {/* ---- 7. The three closing cards: what this ledger guarantees, and how ---- */}
      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <section
          data-testid="inventory-mov-integrity"
          className={`${ST_PANEL} flex items-start gap-3 p-4`}
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--im-pria2)] text-[var(--im-prit)]">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
              تضمین عدم دستکاری
            </span>
            <p className={`${ST_TYPE.bodySm} leading-relaxed text-[var(--im-fg3)]`}>
              هیچ کاربری — حتی مدیر کل سامانه — امکان حذف یا ویرایش یک ردیف دفتر را ندارد؛ API روی
              دفتر هیچ مسیر ویرایش یا حذفی ندارد. هر مغایرت فقط با درج ردیف معکوس موازنه می‌شود.
            </p>
          </div>
        </section>

        <section
          data-testid="inventory-mov-sync"
          className={`${ST_PANEL} flex items-start gap-3 p-4`}
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--im-grnda2)] text-[var(--im-grnt)]">
            <RefreshCw className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
                همگام‌سازی لحظه‌ای انبار‌ها
              </span>
              <span
                aria-hidden="true"
                className="h-2 w-2 animate-pulse rounded-full bg-[var(--im-grnt)]"
              />
            </div>
            <p className={`${ST_TYPE.bodySm} leading-relaxed text-[var(--im-fg3)]`}>
              هر ثبت، دفتر را بی‌درنگ در سرور می‌نویسد و این صفحه آن را باز‌خوانی می‌کند.{' '}
              {lastReadAt
                ? `آخرین باز‌خوانی موفق: ${inventoryTimeLabel(lastReadAt.toISOString())}.`
                : 'در حال نخستین باز‌خوانی...'}
            </p>
          </div>
        </section>

        <section
          data-testid="inventory-mov-ledger-balance"
          className={`${ST_PANEL} flex items-start gap-3 p-4`}
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--im-cyna2)] text-[var(--im-cynt)]">
            <Scale className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex flex-col gap-1">
            <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
              تراز وزنی موجودی کالا
            </span>
            <p className={`${ST_TYPE.bodySm} leading-relaxed text-[var(--im-fg3)]`}>
              {overview ? (
                <>
                  Σ کل دفتر روی {toPersianDigits(overview.ledger.entries)} ردیف ثبت‌شده:{' '}
                  <strong className="text-[var(--im-fgd)]">
                    {toPersianDigits(overview.ledger.netQuantity)}
                  </strong>{' '}
                  — همان عددی که موجودی انبار‌ها از آن ساخته می‌شود.
                </>
              ) : (
                'در حال خواندن Σ دفتر...'
              )}
            </p>
          </div>
        </section>
      </div>

      {/* ---- 8. The toast: the design's transient confirmation, held until the next act ---- */}
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          data-testid="inventory-mov-feedback"
          className="fixed bottom-6 end-6 z-50 flex max-w-[min(28rem,calc(100vw-3rem))] items-start gap-2 rounded-xl bg-[var(--im-grnd)] px-4 py-3 text-[0.875rem] leading-[1.25rem] font-semibold text-[var(--im-ongrn)] shadow-2xl"
        >
          <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {/* ---- 9. The one corrective act, behind its own confirmation ---- */}
      <InventoryConfirmDialog
        open={reverseTarget !== null}
        title="برگشت ثبت گردش"
        description={
          reverseTarget && (
            <>
              گردش «{inventoryMovementKindLabel(reverseTarget.kind)}» به مقدار{' '}
              {inventoryQuantityWithUnit(reverseTarget.quantity, reverseTarget.unit)}
              {itemName(reverseTarget, lookups.itemsById)} برگشت داده می‌شود.
              <span
                data-testid="inventory-mov-target-id"
                className={`${ST_MONO} ${ST_TYPE.labelSm} mt-2 block text-[var(--im-mut2)]`}
                dir="ltr"
              >
                شناسه سند هدف: {reverseTarget.sourceId}
              </span>
            </>
          )
        }
        consequences="یک ردیف «برگشت ثبت» با مقدار معکوس به دفتر اضافه می‌شود و موجودی انبار فوراً اصلاح می‌گردد. ردیف اصلی دستنخورده در تاریخچه باقی می‌ماند و هر گردش فقط یک‌بار قابل برگشت است — درخواست دوم پاسخ 409 می‌گیرد."
        confirmLabel="ثبت برگشت"
        confirmTone="danger"
        pending={pending}
        testId="inventory-reverse-dialog"
        onCancel={() => setReverseTarget(null)}
        onConfirm={() => void runReverse()}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// PRESENTATION HELPERS
// ---------------------------------------------------------------------------

/**
 * ONE CARD OF THE DESIGN'S PULSE — caption and icon badge on the first row, the oversized figure
 * and its pill on the second. The anatomy the zip repeats four times on this screen (it is the
 * vertical twin of the transfer strip's horizontal card, and the two deliberately share the
 * typescale rather than the layout).
 */
function LedgerKpiCard({
  testId,
  label,
  value,
  icon,
  iconClass,
  valueClass = 'text-[var(--im-fgd)]',
  pill,
  footnote
}: {
  testId: string;
  label: string;
  value: string;
  icon: React.ReactNode;
  iconClass: string;
  valueClass?: string;
  pill?: React.ReactNode;
  footnote?: string;
}) {
  return (
    <div data-testid={testId} className={`${ST_PANEL} flex flex-col justify-between p-4`}>
      <div className="flex items-center justify-between gap-2">
        <span className={`${ST_TYPE.labelMd} text-[var(--im-fg3)]`}>{label}</span>
        <span
          aria-hidden="true"
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${iconClass}`}
        >
          {icon}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
        <span className={`${ST_TYPE.kpi} ${valueClass}`}>{value}</span>
        {pill}
      </div>
      {footnote && (
        <span className={`${ST_TYPE.labelSm} mt-2 text-[var(--im-mut2)]`} data-testid={`${testId}-hint`}>
          {footnote}
        </span>
      )}
    </div>
  );
}

/** The kind column's pill: the dot and the label of the ledger's own vocabulary, in one look. */
function MovementKindPill({ kind }: { kind: InventoryMovementKind }) {
  const marker = KIND_MARKER[kind];
  return (
    <span
      data-testid={`inventory-kind-${kind}`}
      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 ${
        marker.pill
      } ${ST_TYPE.labelSm} font-semibold`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${marker.dot}`} />
      {inventoryMovementKindLabel(kind)}
    </span>
  );
}

/**
 * «۱۲٪+ نسبت به دیروز» — the design's trend line, computed from the TWO server counts this read
 * exists for (`today.total`, `today.yesterday`) and never estimated in the browser. With no
 * previous day there is no baseline, so the pill says exactly that rather than dividing by zero.
 */
function DayTrendPill({ overview }: { overview: InventoryMovementsOverview | null }) {
  if (!overview) {
    return (
      <span data-testid="inventory-mov-today-trend" className={ST_PILL_MUTED}>
        —
      </span>
    );
  }
  if (overview.today.yesterday === 0) {
    return (
      <span data-testid="inventory-mov-today-trend" className={ST_PILL_MUTED}>
        بدون روز گذشته برای مقایسه
      </span>
    );
  }
  const delta = overview.today.total - overview.today.yesterday;
  if (delta === 0) {
    return (
      <span data-testid="inventory-mov-today-trend" className={ST_PILL_MUTED}>
        بدون تغییر نسبت به دیروز
      </span>
    );
  }
  const rising = delta > 0;
  const percent = toPersianDigits(
    Math.round((Math.abs(delta) / overview.today.yesterday) * 100)
  );
  return (
    <span
      data-testid="inventory-mov-today-trend"
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-medium ${
        rising ? 'bg-[var(--im-grnda2)] text-[var(--im-grnt)]' : 'bg-[var(--im-errta12)] text-[var(--im-errt)]'
      }`}
    >
      {rising ? (
        <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <TrendingDown className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      {percent}٪ {rising ? 'افزایش' : 'کاهش'} نسبت به دیروز
    </span>
  );
}

/**
 * «۱.۶٪ نرخ خطا» — corrections over the day's own total, two counts from ONE payload. An empty
 * day has no denominator, so the pill says so instead of printing «NaN٪».
 */
function ErrorRatePill({ overview }: { overview: InventoryMovementsOverview | null }) {
  if (!overview) {
    return (
      <span data-testid="inventory-mov-error-rate" className={ST_PILL_MUTED}>
        —
      </span>
    );
  }
  if (overview.today.total === 0) {
    return (
      <span data-testid="inventory-mov-error-rate" className={ST_PILL_MUTED}>
        بدون گردش امروز
      </span>
    );
  }
  const percent = (overview.today.corrections / overview.today.total) * 100;
  return (
    <span
      data-testid="inventory-mov-error-rate"
      className="inline-flex items-center rounded-full bg-[var(--im-elev)] px-2.5 py-0.5 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-prit)]"
    >
      {toPersianDigits(Number(percent.toFixed(1)))}٪ نرخ اصلاح
    </span>
  );
}

/**
 * THE SECOND CARD'S CAPTION. The zip prints «تراز نرمال» as decoration; here the words have to be
 * EARNED: Σ ورودی + Σ خروجی for the day IS its net, so the card says «تراز نرمال» only when the
 * day really balances and prints the net when it does not. A static 「normal」 over a day that
 * ended ۷۶ negative is exactly the kind of caption this module refuses to ship.
 */
function dayBalanceLabel(overview: InventoryMovementsOverview | null): string {
  if (!overview) return '—';
  const net = overview.today.inboundQuantity + overview.today.outboundQuantity;
  if (net === 0) return 'تراز نرمال';
  return `تراز روز: ${toPersianDigits(net)}`;
}

/** «امروز (۱۴۰۵/۰۷/۲۹)» — the chip's label, built from the window it actually asked for. */
function rangeLabel(period: LedgerPeriod, from?: string): string {
  const name = PERIOD_OPTIONS.find((option) => option.value === period)?.label ?? '';
  if (!from) return `${name} · بدون محدودیت تاریخ`;
  return `${name} (${inventoryDateLabel(from)})`;
}

/** « برای «کالای آزمون QA — الف»» — or nothing at all when the item master has not answered yet. */
function itemName(
  movement: InventoryMovement,
  items: ReadonlyMap<string, InventoryItem>
): string {
  const item = items.get(movement.itemId);
  return item ? ` برای «${item.name}»` : '';
}

// ---------------------------------------------------------------------------
// THE LEDGER'S OWN DENSITY — the zip's `py-4 px-4` cells, named once
// ---------------------------------------------------------------------------

const MOV_TH = 'whitespace-nowrap px-4 py-3.5 text-[0.6875rem] leading-[0.875rem] font-semibold';
const MOV_TD = 'whitespace-nowrap px-4 py-4 align-middle';
const MOV_ACTION =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-[0.75rem] leading-[1rem] font-medium shadow-sm transition-all active:scale-95 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50';