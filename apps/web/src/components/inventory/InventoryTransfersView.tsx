'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  BadgeCheck,
  Ban,
  Check,
  CheckCheck,
  FileText,
  Info,
  PackagePlus,
  RefreshCw,
  SearchX,
  Send,
  Table2,
  Trash2,
  TrendingDown,
  TrendingUp,
  Truck,
  X,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { Button } from '@/components/ui/button';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  cancelTransfer,
  deleteTransfer,
  createTransfer,
  dispatchTransfer,
  fetchTransfers,
  fetchTransfersOverview,
  receiveTransfer,
  type InventoryTransfer,
  type InventoryTransferStatus,
  type InventoryTransfersOverview,
} from '@/lib/inventory-api';
import {
  inventoryInstantLabel,
  inventoryQuantityLabel,
  inventoryQuantityWithUnit,
  inventoryTransferStatusLabel,
} from '@/lib/inventory-labels';
import {
  InventoryConfirmDialog,
  InventoryDialog,
  InventoryField,
  INVENTORY_INPUT_CLASS,
  ItemPicker,
  LocationPicker,
  unitsForItem,
  useInventoryLookups,
  useWarehouseLocations,
  WarehousePicker,
} from './inventory-shared';
import {
  ST_BANNER,
  ST_MONO,
  ST_PAGE_BTN,
  ST_PANEL,
  ST_PILL_LIVE,
  ST_PILL_MUTED,
  ST_PRIMARY_BTN,
  ST_SHELL,
  ST_TABLE_CARD,
  ST_TABLE_SCROLL,
  ST_TBODY,
  ST_THEAD_ROW,
  ST_TOOL_BTN,
  ST_TR,
  ST_TRANSFER_TABLE,
  ST_TYPE,
} from './inventory-stock-theme';

/**
 * Phase W1-UI (second generation): the transfer workspace — `/home/inventory/transfers`,
 * re-cut to the zip's `stitch_/_5/code.html` («انتقال بین انبار‌ها»).
 *
 * WHAT CAME OVER FROM THE ZIP, ELEMENT BY ELEMENT: the title block (accent bar, h1, the
 * «حواله جابه‌جایی موجودی» badge, the description that explains where «در راه» stock lives), the
 * two quick actions («تازه‌سازی» + the gradient «+ انتقال جدید»), the transient sync notice, the
 * four-card KPI strip, the register card with its «فهرست تراکنش‌های جابه‌جایی انبار» header, its
 * record-count chip and its four status chips, the six-column table (کالا و مشخصات فنی | مقدار |
 * مسیر تردد | وضعیت حواله | زمان ایجاد | عملیات) with its two-line route cell, the empty block,
 * the «نمایش ردیف x تا y از مجموع N» footer with its pager, and the closing «سازوکار کسر و اضافه
 * خودکار موجودی انبار‌ها» explainer — the layout, the surfaces, the typescale and the tokens of
 * `inventory-stock-theme.ts`, which is the sheet this screen and the stock screen share.
 *
 * LETTERED ICONS ARE THE ONE DEVIATION, documented in that token file: the zip renders Material
 * Symbols, which this bundle does not load (`lucide-react` is the platform's set). Each icon is
 * chosen by MEANING from the design's intent — swap-horiz for a draft's route, the truck for a
 * shipment in transit, the arrow for a delivered one, close for a cancelled one.
 *
 * WHAT THE ZIP COULD NOT HAVE, AND THEREFORE WHAT I DECIDED — because a register may not print a
 * figure it did not read:
 *   - its table is six hand-written rows with hard-coded SKUs; here every row is a server
 *     transfer, every product name resolves through the item master, and the row's ACTION
 *     BUTTONS are exactly the transitions its status permits (a «دریافت» on a DRAFT is not merely
 *     hidden — it is an act the server would refuse with 409);
 *   - its KPI strip reads ۱۴۸ / ۲۷ / ۴ / ۱۱۷ and captions them with invented deltas
 *     («۱۲٪ افزایش تراکنش», «میانگین ترخیص: ۴ ساعت», «۱۰۰٪ انطباق بارنامه»). This screen prints
 *     `GET /inventory/stock/transfers/overview` — a NEW read added for this screen — and every
 *     caption is a real fact about those counts: the trend is this month measured against LAST
 *     month and is omitted when there is no baseline, the in-transit caption states what the row
 *     is waiting for, and the delivered card divides by the register's own total;
 *   - its chips filter the DOM as you click; here they are the server's `status` filter, so the
 *     count above the table describes the whole filtered register, never the page on screen;
 *   - its completed rows carry a «سند رسید» link. This module has no receipt document to open —
 *     the receipt IS the ledger posting the receive step wrote — so the cell says what is true
 *     («ثبت‌شده در دفتر کل») instead of offering a door that leads nowhere;
 *   - its dialogs are its own modal markup. The three dialogs here stay on the module's shared
 *     `inventory-shared.tsx` primitives (`InventoryDialog` / `InventoryConfirmDialog`), the same
 *     decision the stock port made: they carry the platform's a11y contract (Escape and
 *     empty-backdrop dismissal, inert while a request is in flight) that a hand-rolled sheet
 *     would have to re-implement to match.
 *
 * THE LIFECYCLE IS STILL THE SCREEN: DRAFT → (dispatch | cancel) → DISPATCHED → receive →
 * RECEIVED, each transition its own POST, and the KPI strip re-reads after every one of them so
 * the figures above the table cannot describe the register as it was before the action.
 */
const PAGE_SIZE = 20;

/**
 * THE REGISTER'S OWN SPACING. The shared sheet (`inventory-stock-theme.ts`) carries a
 * NINE-COLUMN balance ledger's rhythm; this register is six columns wide, and the zip gives it
 * a roomier grid: `px-space-lg` (20px) on its three wide columns, `px-space-md` (12px) on the
 * narrow ones, `py-space-lg` (20px) of row height. These tokens live HERE, not in the shared
 * sheet, so the stock ledger cannot inherit this register's rhythm — and vice versa.
 */
const TR_TH_WIDE = 'whitespace-nowrap px-5 py-3 font-medium';
const TR_TH = 'whitespace-nowrap px-3 py-3 font-medium';
const TR_TD_WIDE = 'px-5 py-5 align-middle text-[var(--im-fg3)]';
const TR_TD = 'px-3 py-5 align-middle text-[var(--im-fg3)]';

/**
 * The status chips: the zip's `px-space-md py-1.5 rounded-lg` on `label-md`. The ACTIVE chip
 * keeps the platform's solid fill so the server filter's current state stays unmistakable.
 */
const TR_CHIP_BASE =
  'rounded-lg px-3 py-1.5 text-[0.75rem] leading-[1rem] font-medium transition-colors';
const TR_CHIP_ON = `${TR_CHIP_BASE} bg-[var(--im-pri)] font-semibold text-[var(--im-onpri)]`;
const TR_CHIP_OFF = `${TR_CHIP_BASE} bg-[var(--im-s3d)] text-[var(--im-fg3)] hover:bg-[var(--im-elev)] hover:text-[var(--im-fgd)]`;

/** The design's four chips, in its order, each bound to the lifecycle status it names. */
const STATUS_CHIPS: ReadonlyArray<{
  key: string;
  label: string;
  status?: InventoryTransferStatus;
  testId: string;
}> = [
  { key: 'all', label: 'همه وضعیت‌ها', testId: 'inventory-transfer-filter-all' },
  { key: 'draft', label: 'پیش‌نویس', status: 'DRAFT', testId: 'inventory-transfer-filter-draft' },
  {
    key: 'transit',
    label: 'در راه',
    status: 'DISPATCHED',
    testId: 'inventory-transfer-filter-transit',
  },
  {
    key: 'received',
    label: 'تکمیل‌شده',
    status: 'RECEIVED',
    testId: 'inventory-transfer-filter-received',
  },
];

export function InventoryTransfersView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');

  const [page, setPage] = React.useState(1);
  const [statusFilter, setStatusFilter] = React.useState<InventoryTransferStatus | undefined>();
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  const [rows, setRows] = React.useState<InventoryTransfer[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<InventoryTransfersOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [action, setAction] = React.useState<{
    transfer: InventoryTransfer;
    verb: 'dispatch' | 'receive' | 'cancel' | 'trash';
  } | null>(null);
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

  /** A chip applies its status SERVER-side and returns to page one — a filter is a new view. */
  const applyStatus = React.useCallback(
    (status: InventoryTransferStatus | undefined) => {
      setPage(1);
      setStatusFilter(status);
      beginRefresh();
    },
    [beginRefresh]
  );

  // ---- reads ---------------------------------------------------------------

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    fetchTransfers({ status: statusFilter, page, pageSize: PAGE_SIZE })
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
  }, [isAuthenticated, rbac.isLoading, canRead, statusFilter, page, reloadToken, sharedVersion]);

  /**
   * THE KPI STRIP'S OWN READ — the register's month/status pulse, deliberately NOT narrowed by
   * the chip: its captions name statuses, and a «پیش‌نویس‌ها: ۰» printed while the table is
   * filtered to «در راه» would be a caption contradicting its own screen. A failed strip is not
   * an error banner either — the four cards fall back to «—» and the register keeps its rows.
   */
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    fetchTransfersOverview()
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

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی..." />;
  if (forbidden || (enforcePermissions && !canRead)) {
    return <CoreForbidden message="دسترسی به انتقالات انبار برای شما فعال نیست." />;
  }

  // ---- lifecycle acts ------------------------------------------------------

  const runAction = async () => {
    if (!action) return;
    setPending(true);
    const { transfer, verb } = action;
    try {
      if (verb === 'dispatch') {
        await dispatchTransfer(transfer.id);
        setFeedback('انتقال ارسال شد — مقدار از انبار مبدأ کسر و در راه است.');
      } else if (verb === 'receive') {
        await receiveTransfer(transfer.id);
        setFeedback('انتقال دریافت شد — مقدار به انبار مقصد اضافه شد.');
      } else if (verb === 'trash') {
        await deleteTransfer(transfer.id);
        setFeedback('پیش‌نویس انتقال به سطل زباله منتقل شد.');
      } else {
        await cancelTransfer(transfer.id);
        setFeedback('انتقال لغو شد.');
      }
      setAction(null);
      reload();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'انجام عملیات ناموفق بود.');
      setAction(null);
    } finally {
      setPending(false);
    }
  };

  // ---- derived -------------------------------------------------------------

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const firstRow = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastRow = Math.min(page * PAGE_SIZE, total);
  const filtered = statusFilter !== undefined;

  /** A warehouse id printed the way the design prints a route: its name, then its code. */
  const warehouseLabel = (id: string): { name: string; code: string } => {
    const warehouse = lookups.warehousesById.get(id);
    return warehouse ? { name: warehouse.name, code: warehouse.code } : { name: id, code: '—' };
  };

  return (
    <div data-testid="inventory-transfers-shell" className={ST_SHELL}>
      {/* ---- 1. Title block: accent bar, h1, the register's badge, and the two quick actions ---- */}
      <div className="flex flex-col justify-between gap-3 xl:flex-row xl:items-center">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className="h-6 w-2.5 rounded-full bg-[var(--im-pri)] shadow-[0_0_12px_var(--im-pria6)]"
            />
            <h1 className={`${ST_TYPE.headlineXl} text-[var(--im-fgd)]`}>انتقال بین انبار‌ها</h1>
            <span data-testid="inventory-transfer-badge" className={ST_PILL_LIVE}>
              حواله جابه‌جایی موجودی
            </span>
          </div>
          <p className={`${ST_TYPE.bodyMd} ms-4 max-w-3xl text-[var(--im-fg3)]`}>
            ارسال کالا بین انبار‌ها؛ موجودی اقلام در وضعیت{' '}
            <span className="font-medium text-[var(--im-cynt)]">«در راه»</span> تا زمان تایید نهایی
            در هیچ انباری منظور نخواهد شد.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={reload}
            disabled={loading || refreshing}
            data-testid="inventory-transfer-refresh"
            className={`${ST_TOOL_BTN} bg-[var(--im-s3d)] text-[var(--im-fg3)] hover:bg-[var(--im-elev)] hover:text-[var(--im-fgd)]`}
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-[18px] w-[18px] text-[var(--im-prit)] ${
                refreshing
                  ? 'animate-spin'
                  : 'transition-transform duration-500 group-hover:rotate-180'
              }`}
            />
            <span>تازه‌سازی</span>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              data-testid="inventory-transfer-create"
              className={ST_PRIMARY_BTN}
            >
              <PackagePlus className="h-5 w-5" aria-hidden="true" />
              <span>+ انتقال جدید</span>
            </button>
          )}
        </div>
      </div>

      {/* ---- 2. The sync notice the design flashes after a refresh ---- */}
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          data-testid="inventory-transfer-feedback"
          className={`${ST_BANNER} mt-4 text-[var(--im-grnt)]`}
        >
          <span className="relative z-10 flex items-center gap-2">
            <BadgeCheck className="h-[18px] w-[18px]" aria-hidden="true" />
            <span className={`${ST_TYPE.bodySm}`}>{feedback}</span>
          </span>
        </div>
      )}
      {/* ---- 3. The four-card operational pulse — every figure read from the register ---- */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TransferKpiCard
          testId="inventory-transfer-kpi-month"
          label="کل انتقالات ماه جاری"
          value={overview ? toPersianDigits(overview.thisMonth) : '—'}
          icon={<ArrowLeftRight className="h-6 w-6" aria-hidden="true" />}
          iconClass="bg-[var(--im-elev)] text-[var(--im-prit)]"
          footnote={<MonthTrendFootnote overview={overview} />}
        />
        <TransferKpiCard
          testId="inventory-transfer-kpi-transit"
          label="اقلام در حال ترانزیت (در راه)"
          value={overview ? toPersianDigits(overview.inTransit) : '—'}
          valueClass="text-[var(--im-cynt)]"
          icon={<Truck className="h-6 w-6" aria-hidden="true" />}
          iconClass="bg-[var(--im-cyna2)] text-[var(--im-cynt)]"
          footnote={
            <span className={`${ST_TYPE.bodySm} flex items-center gap-1 text-[var(--im-cynt)]`}>
              <Info className="h-4 w-4" aria-hidden="true" />
              نیازمند تأیید دریافت در مقصد
            </span>
          }
        />
        <TransferKpiCard
          testId="inventory-transfer-kpi-draft"
          label="پیش‌نویس‌های معلق ارسال"
          value={overview ? toPersianDigits(overview.draft) : '—'}
          valueClass="text-[var(--im-prit)]"
          icon={<FileText className="h-6 w-6" aria-hidden="true" />}
          iconClass="bg-[var(--im-pria2)] text-[var(--im-prit)]"
          footnote={
            <span className={`${ST_TYPE.bodySm} flex items-center gap-1 text-[var(--im-mut2)]`}>
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              نیاز به تأیید انباردار مبدأ
            </span>
          }
        />
        <TransferKpiCard
          testId="inventory-transfer-kpi-received"
          label="تحویل موفق (نهایی‌شده)"
          value={overview ? toPersianDigits(overview.received) : '—'}
          valueClass="text-[var(--im-grnt)]"
          icon={<BadgeCheck className="h-6 w-6" aria-hidden="true" />}
          iconClass="bg-[var(--im-grnda2)] text-[var(--im-grnt)]"
          footnote={<DeliveredShareFootnote overview={overview} />}
        />
      </div>

      {/* ---- 4. The register: its header tools, the status chips, the table and its footer ---- */}
      <section data-testid="inventory-transfer-panel" className={`${ST_TABLE_CARD} mt-4`}>
        <div className="flex flex-col items-start justify-between gap-3 bg-[var(--im-eleva6)] px-5 py-3 lg:flex-row lg:items-center">
          <div className="flex flex-wrap items-center gap-2">
            <Table2 className="h-5 w-5 text-[var(--im-cynt)]" aria-hidden="true" />
            <span className={`${ST_TYPE.labelLg} text-[var(--im-fgd)]`}>
              فهرست تراکنش‌های جابه‌جایی انبار
            </span>
            <span className={ST_PILL_MUTED} data-testid="inventory-transfer-row-count">
              {toPersianDigits(total)} مورد ثبت‌شده
            </span>
          </div>
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="پالایش وضعیت حواله"
          >
            {STATUS_CHIPS.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => applyStatus(chip.status)}
                aria-pressed={statusFilter === chip.status}
                data-testid={chip.testId}
                className={statusFilter === chip.status ? TR_CHIP_ON : TR_CHIP_OFF}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <p
            role="alert"
            data-testid="inventory-transfer-error"
            className="mx-5 mt-3 flex items-start gap-2 rounded-xl bg-[var(--im-errta12)] px-3 py-2 text-[0.75rem] leading-[1.25rem] text-[var(--im-errt)]"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        <div className={ST_TABLE_SCROLL} aria-busy={refreshing}>
          <table data-testid="inventory-transfer-table" className={ST_TRANSFER_TABLE}>
            <thead>
              <tr className={ST_THEAD_ROW}>
                <th className={`${TR_TH_WIDE} text-right`}>کالا و مشخصات فنی</th>
                <th className={`${TR_TH} text-center`}>مقدار</th>
                <th className={`${TR_TH_WIDE} text-center`}>مسیر تردد (مبدأ / مقصد)</th>
                <th className={`${TR_TH} text-center`}>وضعیت حواله</th>
                <th className={`${TR_TH} text-center`}>زمان ایجاد</th>
                <th className={`${TR_TH_WIDE} text-left`}>عملیات</th>
              </tr>
            </thead>
            <tbody className={ST_TBODY}>
              {loading && rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    data-testid="inventory-transfer-loading"
                    className="px-3 py-10 text-center text-[0.75rem] text-[var(--im-mut2)]"
                  >
                    در حال دریافت انتقالات...
                  </td>
                </tr>
              ) : (
                rows.map((transfer) => {
                  const item = lookups.itemsById.get(transfer.itemId);
                  const instant = inventoryInstantLabel(transfer.createdAt);
                  return (
                    <tr
                      key={transfer.id}
                      data-testid={`inventory-transfer-${transfer.id}`}
                      className={ST_TR}
                    >
                      <td className={`${TR_TD_WIDE} text-right`}>
                        <div className="flex flex-col">
                          <span
                            className={`${ST_TYPE.labelLg} font-bold text-[var(--im-fgd)] transition-colors group-hover:text-[var(--im-prit)]`}
                          >
                            {item ? item.name : transfer.itemId}
                          </span>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <span
                              className={`${ST_MONO} ${ST_TYPE.labelSm} text-[var(--im-mut2)]`}
                              dir="ltr"
                            >
                              {item?.sku ?? '—'}
                            </span>
                            {transfer.note && (
                              <>
                                <span
                                  aria-hidden="true"
                                  className="h-1 w-1 rounded-full bg-[var(--im-outl)]"
                                />
                                <span
                                  className={`${ST_TYPE.labelSm} max-w-[14rem] truncate text-[var(--im-mut2)]`}
                                  title={transfer.note}
                                >
                                  {transfer.note}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className={`${TR_TD} text-center`}>
                        <div className="inline-flex flex-col items-center">
                          <span
                            className={`${ST_TYPE.headlineMd} font-bold ${quantityTone(transfer.status)}`}
                          >
                            {inventoryQuantityLabel(transfer.quantity)}
                          </span>
                          <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>
                            {transfer.unit}
                          </span>
                        </div>
                      </td>

                      <td className={`${TR_TD_WIDE} text-center`}>
                        <RouteCell
                          from={warehouseLabel(transfer.fromWarehouseId)}
                          to={warehouseLabel(transfer.toWarehouseId)}
                          status={transfer.status}
                        />
                      </td>

                      <td className={`${TR_TD} text-center`}>
                        <TransferStatusPill status={transfer.status} />
                      </td>

                      <td className={`${TR_TD} text-center`}>
                        <div className={`${ST_MONO} ${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>
                          <div>{instant.includes('، ') ? instant.split('، ')[0] : instant}</div>
                          {instant.includes('، ') && (
                            <div className={`${ST_TYPE.labelSm} mt-0.5`}>
                              {instant.split('، ')[1]}
                            </div>
                          )}
                        </div>
                      </td>

                      <td className={`${TR_TD_WIDE} text-left`}>
                        <TransferRowActions
                          transfer={transfer}
                          canManage={canManage}
                          onAct={(verb) => setAction({ transfer, verb })}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Empty state: a filtered miss and an empty register are different facts. */}
        {!loading && rows.length === 0 && (
          <div
            data-testid="inventory-transfer-empty"
            className="flex flex-col items-center justify-center px-5 py-16 text-center"
          >
            <span className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--im-elev)] text-[var(--im-mut2)]">
              <SearchX className="h-7 w-7" aria-hidden="true" />
            </span>
            <span className={`${ST_TYPE.headlineMd} font-bold text-[var(--im-fgd)]`}>
              {filtered ? 'با این وضعیت انتقالی یافت نشد' : 'هنوز انتقالی ثبت نشده است'}
            </span>
            <p className={`${ST_TYPE.bodySm} mt-1 max-w-md text-[var(--im-mut2)]`}>
              {filtered
                ? 'پالایش وضعیت را به «همه وضعیت‌ها» بازگردانید تا سایر جابه‌جایی‌ها را ببینید.'
                : 'هر انتقال یک حواله است: پس از ثبت، مقدار از انبار مبدأ کسر و تا دریافت در مقصد «در راه» می‌ماند.'}
            </p>
            {!filtered && canManage && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                data-testid="inventory-transfer-first"
                className={`${ST_PRIMARY_BTN} mt-4`}
              >
                <PackagePlus className="h-5 w-5" aria-hidden="true" />
                <span>نخستین انتقال</span>
              </button>
            )}
          </div>
        )}

        {/* ---- Footer: what is on screen, then the pager ---- */}
        <div className="flex flex-col items-center justify-between gap-2 bg-[var(--im-dima5)] px-5 py-3.5 text-[0.6875rem] leading-[0.875rem] font-medium text-[var(--im-mut2)] sm:flex-row">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              {total === 0 ? (
                'هیچ جابه‌جایی انباری ثبت نشده است'
              ) : (
                <>
                  نمایش ردیف{' '}
                  <strong className="text-[var(--im-fgd)]" data-testid="inventory-transfer-visible">
                    {toPersianDigits(firstRow)}
                  </strong>{' '}
                  تا <strong className="text-[var(--im-fgd)]">{toPersianDigits(lastRow)}</strong> از
                  مجموع <strong className="text-[var(--im-fgd)]">{toPersianDigits(total)}</strong>{' '}
                  جابه‌جایی انبار ثبت‌شده
                </>
              )}
            </span>
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--im-outl)]" />
            <span className="text-[var(--im-cynt)]">
              موجودی «در راه» در هیچ انباری قابل استفاده نیست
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

      {/* ---- 5. The closing explainer: who is debited, who is charged, and when ---- */}
      <section
        data-testid="inventory-transfer-mechanism"
        className={`${ST_PANEL} mt-4 flex flex-col items-start justify-between gap-4 p-5 lg:flex-row lg:items-center`}
      >
        <div className="flex max-w-2xl items-start gap-3">
          <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--im-cynta12)] text-[var(--im-cynt)]">
            <Info className="h-6 w-6" aria-hidden="true" />
          </span>
          <div className="flex flex-col">
            <span className={`${ST_TYPE.labelLg} font-bold text-[var(--im-fgd)]`}>
              سازوکار کسر و اضافه خودکار موجودی انبار‌ها
            </span>
            <p className={`${ST_TYPE.bodySm} mt-1 leading-relaxed text-[var(--im-fg3)]`}>
              هنگام صدور دستور «ارسال»، کالا بلافاصله از موجودی انبار مبدأ کسر گردیده و به سرفصل
              «موجودی در راه» منتقل می‌شود. با تایید دریافت در مقصد، موجودی انبار مقصد شارژ خواهد شد
              و مغایرتی در دفاتر ایجاد نمی‌شود.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-lg bg-[var(--im-s3d)] px-3 py-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--im-cynt)]" />
            <span className={`${ST_TYPE.labelSm} text-[var(--im-fgd)]`}>انبار مبدأ — کسر</span>
          </div>
          <ArrowLeft className="h-4 w-4 text-[var(--im-mut2)]" aria-hidden="true" />
          <div className="flex items-center gap-2 rounded-lg bg-[var(--im-s3d)] px-3 py-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--im-grnt)]" />
            <span className={`${ST_TYPE.labelSm} text-[var(--im-fgd)]`}>انبار مقصد — شارژ</span>
          </div>
        </div>
      </section>

      {createOpen && (
        <TransferFormDialog
          lookups={lookups}
          onClose={() => setCreateOpen(false)}
          onDone={(message) => {
            setCreateOpen(false);
            setFeedback(message);
            reload();
          }}
        />
      )}

      <InventoryConfirmDialog
        open={action !== null}
        title={
          action?.verb === 'dispatch'
            ? 'تایید ارسال حواله'
            : action?.verb === 'receive'
              ? 'تایید دریافت در مقصد'
              : action?.verb === 'trash'
                ? 'انتقال پیش‌نویس به سطل زباله'
                : 'لغو انتقال بین‌انباری'
        }
        description={
          action && (
            <>
              {inventoryQuantityWithUnit(action.transfer.quantity, action.transfer.unit)} از{' '}
              {warehouseLabel(action.transfer.fromWarehouseId).name} به{' '}
              {warehouseLabel(action.transfer.toWarehouseId).name}
            </>
          )
        }
        consequences={
          action?.verb === 'dispatch'
            ? 'مقدار از موجودی انبار مبدأ کسر می‌شود و تا زمان «دریافت در مقصد» در وضعیت در راه است — در هیچ‌یک از دو انبار قابل استفاده نیست.'
            : action?.verb === 'receive'
              ? 'مقدار به موجودی انبار مقصد اضافه می‌شود و انتقال تکمیل می‌گردد. این عمل قابل واگردانی مستقیم نیست.'
              : action?.verb === 'trash'
                ? 'پیش‌نویس به سطل زباله منتقل می‌شود و از فهرست انتقال‌ها خارج می‌گردد؛ بازیابی آن از «سطل زباله» در تنظیمات سامانه ممکن است.'
                : 'حواله پیش‌نویس لغو می‌شود؛ هیچ گردشی در دفتر ثبت نشده است و پیش‌نویس با وضعیت «لغو‌شده» بایگانی می‌گردد.'
        }
        confirmLabel={
          action?.verb === 'dispatch'
            ? 'تأیید ارسال'
            : action?.verb === 'receive'
              ? 'تأیید دریافت'
              : action?.verb === 'trash'
                ? 'انتقال به سطل زباله'
                : 'تأیید لغو حواله'
        }
        confirmTone={action?.verb === 'cancel' || action?.verb === 'trash' ? 'danger' : 'primary'}
        pending={pending}
        testId="inventory-transfer-action-dialog"
        onCancel={() => setAction(null)}
        onConfirm={() => void runAction()}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// PRESENTATION HELPERS
// ---------------------------------------------------------------------------

/**
 * One card of the design's operational pulse: a HORIZONTAL strip — the caption, the oversized
 * figure and the trend line stacked in one column on the START side, the tinted icon tile
 * standing alone on the END side, both vertically centred on the Level-2 surface the panels
 * use. The anatomy the zip repeats four times.
 */
function TransferKpiCard({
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
      className="flex items-center justify-between rounded-xl bg-[var(--im-s3)] p-5 shadow-sm"
    >
      <div className="flex flex-col">
        <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>{label}</span>
        <span className={`${ST_TYPE.kpi} mt-1 ${valueClass}`}>{value}</span>
        <div className="mt-1 flex items-center gap-1">{footnote}</div>
      </div>
      <span
        aria-hidden="true"
        className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${iconClass}`}
      >
        {icon}
      </span>
    </div>
  );
}

/** The figure's own colour, straight from the design's ramp: transit is sky, delivered green. */
function quantityTone(status: InventoryTransferStatus): string {
  switch (status) {
    case 'DISPATCHED':
      return 'text-[var(--im-cynt)]';
    case 'RECEIVED':
      return 'text-[var(--im-grnt)]';
    case 'CANCELLED':
      return 'text-[var(--im-fg3)]';
    case 'DRAFT':
      return 'text-[var(--im-fgd)]';
  }
}

/**
 * «۱۲٪ نسبت به ماه گذشته» — the design's trend line, computed from the TWO server counts this
 * read is the whole reason for (`thisMonth`, `lastMonth`), never estimated in the browser. With
 * no previous month there is no baseline, so the card says exactly that instead of dividing by
 * zero and printing an infinity.
 */
function MonthTrendFootnote({ overview }: { overview: InventoryTransfersOverview | null }) {
  if (!overview) return <span className={`${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>—</span>;
  if (overview.lastMonth === 0) {
    return (
      <span className={`${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>بدون ماه گذشته برای مقایسه</span>
    );
  }
  const delta = overview.thisMonth - overview.lastMonth;
  if (delta === 0) {
    return (
      <span className={`${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>
        بدون تغییر نسبت به ماه گذشته
      </span>
    );
  }
  const rising = delta > 0;
  return (
    <span
      className={`${ST_TYPE.bodySm} flex items-center gap-1 ${
        rising ? 'text-[var(--im-grnt)]' : 'text-[var(--im-errt)]'
      }`}
    >
      {rising ? (
        <TrendingUp className="h-4 w-4" aria-hidden="true" />
      ) : (
        <TrendingDown className="h-4 w-4" aria-hidden="true" />
      )}
      {toPersianDigits(Math.round((Math.abs(delta) / overview.lastMonth) * 100))}٪ نسبت به ماه گذشته
    </span>
  );
}

/**
 * «۴۵٪ از ۱۳ انتقال ثبت‌شده» — a ratio of two counts from the SAME payload, which is the only
 * way this screen is allowed to state a percentage: the numerator and the denominator are the
 * server's own figures, and the register with no rows at all says so instead of showing ۰٪.
 */
function DeliveredShareFootnote({ overview }: { overview: InventoryTransfersOverview | null }) {
  if (!overview) return <span className={`${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>—</span>;
  if (overview.total === 0) {
    return <span className={`${ST_TYPE.bodySm} text-[var(--im-mut2)]`}>بدون انتقال ثبت‌شده</span>;
  }
  return (
    <span
      className={`${ST_TYPE.bodySm} flex items-center gap-1 text-[var(--im-grnt)]`}
      data-testid="inventory-transfer-delivered-share"
    >
      <BadgeCheck className="h-4 w-4" aria-hidden="true" />
      {toPersianDigits(Math.round((overview.received / overview.total) * 100))}٪ از{' '}
      {toPersianDigits(overview.total)} انتقال ثبت‌شده
    </span>
  );
}

/**
 * The design's status pill: one look per lifecycle state. The in-transit state carries the zip's
 * pulsing dot and the delivered state its check — the two states where a glance should be enough —
 * and the label comes from the module's single vocabulary (`inventoryTransferStatusLabel`), with
 * the zip's «(ترانزیت)» qualifier kept for DISPATCHED so the word on screen matches the design
 * without inventing a second label helper.
 */
function TransferStatusPill({ status }: { status: InventoryTransferStatus }) {
  const look: Record<
    InventoryTransferStatus,
    { className: string; pulse?: boolean; icon?: React.ReactNode }
  > = {
    DRAFT: { className: 'bg-[var(--im-elev2)] text-[var(--im-fg3)]' },
    DISPATCHED: { className: 'bg-[var(--im-cyna2)] text-[var(--im-cynt)]', pulse: true },
    RECEIVED: {
      className: 'bg-[var(--im-grnda2)] text-[var(--im-grnt)]',
      icon: <Check className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    CANCELLED: { className: 'bg-[var(--im-errda3)] text-[var(--im-errt)]' },
  };
  const { className, pulse, icon } = look[status];
  return (
    <span
      data-testid={`inventory-transfer-status-${status}`}
      className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[0.75rem] leading-[1rem] font-medium ${className}`}
    >
      {pulse && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 animate-ping rounded-full bg-[var(--im-cynt)]"
        />
      )}
      {icon}
      {status === 'DISPATCHED'
        ? `${inventoryTransferStatusLabel(status)} (ترانزیت)`
        : inventoryTransferStatusLabel(status)}
    </span>
  );
}

/**
 * The design's route cell: where the goods are, the means of travel between the two, and where they
 * are going — source first, because that is the order the lifecycle acts in. A cancelled row keeps
 * the same geometry struck through, which is how the design says "this route never happened"
 * without a second layout.
 */
function RouteCell({
  from,
  to,
  status,
}: {
  from: { name: string; code: string };
  to: { name: string; code: string };
  status: InventoryTransferStatus;
}) {
  const marker: Record<InventoryTransferStatus, { Icon: typeof Truck; tile: string }> = {
    DRAFT: { Icon: ArrowLeftRight, tile: 'bg-[var(--im-pria2)] text-[var(--im-prit)]' },
    DISPATCHED: { Icon: Truck, tile: 'bg-[var(--im-cyna2)] text-[var(--im-cynt)]' },
    RECEIVED: { Icon: ArrowLeft, tile: 'bg-[var(--im-grnda3)] text-[var(--im-grnt)]' },
    CANCELLED: { Icon: X, tile: 'bg-[var(--im-elev)] text-[var(--im-mut2)]' },
  };
  const { Icon, tile } = marker[status];
  const cancelled = status === 'CANCELLED';

  return (
    <div
      className={`mx-auto flex max-w-md items-center justify-center gap-2 rounded-lg px-3 py-2 ${
        cancelled
          ? 'bg-[var(--im-dima3)] text-[var(--im-mut2)] line-through'
          : 'bg-[var(--im-dima5)]'
      }`}
    >
      <span className={`${ST_TYPE.bodySm} min-w-0 truncate font-medium text-[var(--im-fg3)]`}>
        {from.name}
      </span>
      <span
        className={`${ST_MONO} ${ST_TYPE.labelSm} min-w-0 truncate text-[var(--im-mut2)]`}
        dir="ltr"
      >
        ({from.code})
      </span>
      <span
        aria-hidden="true"
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${tile}`}
      >
        <Icon className="h-4 w-4" />
      </span>
      <span className={`${ST_TYPE.bodySm} min-w-0 truncate font-medium text-[var(--im-fg3)]`}>
        {to.name}
      </span>
      <span
        className={`${ST_MONO} ${ST_TYPE.labelSm} min-w-0 truncate text-[var(--im-mut2)]`}
        dir="ltr"
      >
        ({to.code})
      </span>
    </div>
  );
}

/**
 * THE ROW'S ACTS. Every button offered is a transition the SERVER accepts for that status — a
 * «دریافت» on a DRAFT is not hidden here, it is an act the API would refuse with 409, so the cell
 * never offers it. A status with nothing left to do says what happened (the ledger holds the
 * posting, or an operator closed the draft) instead of rendering a control that does nothing.
 */
function TransferRowActions({
  transfer,
  canManage,
  onAct,
}: {
  transfer: InventoryTransfer;
  canManage: boolean;
  onAct: (verb: 'dispatch' | 'receive' | 'cancel' | 'trash') => void;
}) {
  const dense = `${ST_TOOL_BTN} px-3 py-1.5 text-[0.75rem] leading-[1rem]`;

  if (transfer.status === 'DRAFT') {
    if (!canManage) {
      return (
        <span className={`${ST_TYPE.labelSm} text-[var(--im-mut2)]`}>در انتظار اقدام انباردار</span>
      );
    }
    return (
      <span className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onAct('dispatch')}
          data-testid={`inventory-transfer-dispatch-${transfer.id}`}
          className={`${dense} bg-[var(--im-pria2)] text-[var(--im-prit)] hover:bg-[var(--im-pri)] hover:text-[var(--im-onpri)]`}
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          ارسال
        </button>
        <button
          type="button"
          onClick={() => onAct('cancel')}
          data-testid={`inventory-transfer-cancel-${transfer.id}`}
          className={`${dense} bg-[var(--im-errda2)] text-[var(--im-errt)] hover:bg-[var(--im-errbg)] hover:text-[var(--im-onerr)]`}
        >
          <Ban className="h-4 w-4" aria-hidden="true" />
          لغو
        </button>
        <button
          type="button"
          onClick={() => onAct('trash')}
          data-testid={`inventory-transfer-trash-${transfer.id}`}
          className={`${dense} bg-[var(--im-errda2)] text-[var(--im-errt)] hover:bg-[var(--im-errbg)] hover:text-[var(--im-onerr)]`}
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          حذف
        </button>
      </span>
    );
  }

  if (transfer.status === 'DISPATCHED') {
    if (!canManage) {
      return (
        <span className={`${ST_TYPE.labelSm} text-[var(--im-cynt)]`}>
          در راه — در انتظار دریافت
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onAct('receive')}
        data-testid={`inventory-transfer-receive-${transfer.id}`}
        className={`${dense} bg-[var(--im-grnda3)] text-[var(--im-grnt)] hover:bg-[var(--im-grnd)] hover:text-white`}
      >
        <CheckCheck className="h-4 w-4" aria-hidden="true" />
        دریافت در مقصد
      </button>
    );
  }

  if (transfer.status === 'RECEIVED') {
    return (
      <span
        data-testid={`inventory-transfer-settled-${transfer.id}`}
        className="flex items-center justify-end gap-1 text-[var(--im-mut2)]"
      >
        <BadgeCheck className="h-4 w-4" aria-hidden="true" />
        <span className={ST_TYPE.labelSm}>ثبت‌شده در دفتر کل</span>
      </span>
    );
  }

  return (
    <span
      data-testid={`inventory-transfer-closed-${transfer.id}`}
      className="flex items-center justify-end gap-1 text-[var(--im-mut2)]"
    >
      <X className="h-4 w-4" aria-hidden="true" />
      <span className={ST_TYPE.labelSm}>بسته شده توسط اپراتور</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// CREATE TRANSFER DIALOG
// ---------------------------------------------------------------------------

/**
 * The design's create-transfer sheet: کالا, the two warehouses, their storage locations, مقدار and
 * واحد, and the note («یادداشت و شماره درخواست انتقال»). It keeps every id the browser harness
 * drives (`#tr-item`, `#tr-from`, `#tr-to`, `#tr-unit`, `inventory-transfer-qty`,
 * `inventory-transfer-form-submit`) and its client-side gate — the zip's own sentence: «کالا، انبار
 * مبدأ و مقصد، مقدار مثبت و واحد الزامی است.» — while the surface itself stays on the module's
 * shared dialog primitives, which is where the Escape / backdrop / in-flight contract lives.
 */
function TransferFormDialog({
  lookups,
  onClose,
  onDone,
}: {
  lookups: ReturnType<typeof useInventoryLookups>;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [itemId, setItemId] = React.useState('');
  const [fromWh, setFromWh] = React.useState('');
  const [fromLoc, setFromLoc] = React.useState('');
  const [toWh, setToWh] = React.useState('');
  const [toLoc, setToLoc] = React.useState('');
  const [quantity, setQuantity] = React.useState('');
  const [unit, setUnit] = React.useState('');
  const [note, setNote] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const item = lookups.itemsById.get(itemId);
  const unitOptions = unitsForItem(item);
  const { locations: fromLocs } = useWarehouseLocations(fromWh || null);
  const { locations: toLocs } = useWarehouseLocations(toWh || null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const qty = Number(quantity);
    if (!itemId || !fromWh || !toWh || !unit || !Number.isFinite(qty) || qty <= 0) {
      setError('کالا، انبار مبدأ و مقصد، مقدار مثبت و واحد الزامی است.');
      return;
    }
    if (fromWh === toWh && (fromLoc || '') === (toLoc || '')) {
      setError('مبدأ و مقصد نمی‌توانند یک سلول انبار باشند.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await createTransfer({
        itemId,
        fromWarehouseId: fromWh,
        fromLocationId: fromLoc || undefined,
        toWarehouseId: toWh,
        toLocationId: toLoc || undefined,
        quantity: qty,
        unit,
        note: note.trim() || undefined,
      });
      onDone(
        `انتقال ${quantity} ${unit} به‌صورت پیش‌نویس ثبت شد — برای ارسال، دکمه «ارسال» را بزنید.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ایجاد انتقال ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  return (
    <InventoryDialog
      open
      wide
      title="انتقال جدید بین انبار‌ها"
      onClose={onClose}
      pending={pending}
      testId="inventory-transfer-form-dialog"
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
            form="inventory-transfer-form"
            disabled={pending}
            aria-busy={pending}
            className="bg-primary text-primary-foreground"
            data-testid="inventory-transfer-form-submit"
          >
            {pending ? 'در حال ثبت...' : 'ثبت انتقال'}
          </Button>
        </>
      }
    >
      <form id="inventory-transfer-form" onSubmit={submit}>
        <InventoryField label="کالا" htmlFor="tr-item" required>
          <ItemPicker
            id="tr-item"
            testId="inventory-transfer-form-item"
            value={itemId}
            onChange={(value) => {
              setItemId(value);
              setUnit('');
            }}
            items={lookups.items}
            stockedOnly
            disabled={pending}
          />
        </InventoryField>

        <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
          <InventoryField label="انبار مبدأ" htmlFor="tr-from" required>
            <WarehousePicker
              id="tr-from"
              testId="inventory-transfer-form-from"
              value={fromWh}
              onChange={(value) => {
                setFromWh(value);
                setFromLoc('');
              }}
              warehouses={lookups.warehouses}
              disabled={pending}
            />
          </InventoryField>
          <InventoryField label="انبار مقصد" htmlFor="tr-to" required>
            <WarehousePicker
              id="tr-to"
              testId="inventory-transfer-form-to"
              value={toWh}
              onChange={(value) => {
                setToWh(value);
                setToLoc('');
              }}
              warehouses={lookups.warehouses}
              disabled={pending}
            />
          </InventoryField>
        </div>

        <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
          <InventoryField label="محل مبدأ (اختیاری)" htmlFor="tr-from-loc">
            <LocationPicker
              id="tr-from-loc"
              testId="inventory-transfer-form-from-loc"
              value={fromLoc}
              onChange={setFromLoc}
              locations={fromLocs}
              disabled={pending || !fromWh}
            />
          </InventoryField>
          <InventoryField label="محل مقصد (اختیاری)" htmlFor="tr-to-loc">
            <LocationPicker
              id="tr-to-loc"
              testId="inventory-transfer-form-to-loc"
              value={toLoc}
              onChange={setToLoc}
              locations={toLocs}
              disabled={pending || !toWh}
            />
          </InventoryField>
        </div>

        <div className="grid gap-0 sm:grid-cols-2 sm:gap-3">
          <InventoryField label="مقدار" htmlFor="tr-qty" required>
            <input
              id="tr-qty"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-transfer-qty"
              dir="ltr"
              required
            />
          </InventoryField>
          <InventoryField
            label="واحد"
            htmlFor="tr-unit"
            required
            hint={item ? `واحد پایه: ${item.baseUnit}` : 'ابتدا کالا را انتخاب کنید.'}
          >
            <CoreSelect
              id="tr-unit"
              testId="inventory-transfer-form-unit"
              value={unit}
              onChange={setUnit}
              disabled={!item}
              options={[{ value: '', label: 'انتخاب واحد...' }, ...unitOptions]}
            />
          </InventoryField>
        </div>

        <InventoryField
          label="یادداشت و شماره درخواست انتقال"
          htmlFor="tr-note"
          hint="مثال: حواله صادره پیرو تاییدیه فنی خط مونتاژ ۳"
        >
          <input
            id="tr-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            className={INVENTORY_INPUT_CLASS}
            data-testid="inventory-transfer-form-note"
            maxLength={500}
          />
        </InventoryField>

        {error && (
          <p
            role="alert"
            data-testid="inventory-transfer-form-error"
            className="mt-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {error}
          </p>
        )}
      </form>
    </InventoryDialog>
  );
}
