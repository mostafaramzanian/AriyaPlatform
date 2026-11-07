'use client';

import * as React from 'react';
import {
  Boxes,
  ChevronLeft,
  ChevronRight,
  FileDown,
  Pause,
  Package,
  Pencil,
  QrCode,
  RefreshCw,
  Ruler,
  Search,
  SearchX,
  Shuffle,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { Button } from '@/components/ui/button';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  addItemUnit,
  createItem,
  fetchItem,
  fetchItems,
  fetchItemsOverview,
  setItemStatus,
  updateItem,
  type InventoryItem,
  type InventoryItemType,
  type InventoryTrackingMode,
  type ItemsOverview,
} from '@/lib/inventory-api';
import {
  inventoryItemTypeLabel,
  inventoryItemTypeTone,
  inventoryTrackingModeLabel,
  inventoryWarehouseStatusLabel,
} from '@/lib/inventory-labels';
import {
  InventoryButton,
  InventoryCell,
  InventoryKpiCard,
  InventoryShell,
  InventoryStatusChip,
  InventoryStatusPill,
  InventoryTable,
  InventoryTableBody,
  InventoryTableRow,
  InventoryTableScroll,
  InventoryTableStateRow,
} from './inventory-kit';
import { IM_BTN, IM_FIELD, IM_GLOW, IM_SELECT_TRIGGER, IM_TYPE } from './inventory-theme';
import { InventoryFeedback, InventoryItemTypeBadge } from './inventory-ui';
import {
  InventoryConfirmDialog,
  InventoryDialog,
  InventoryField,
  INVENTORY_INPUT_CLASS,
  fetchAllInventoryPages,
} from './inventory-shared';

/**
 * Phase W1-UI (Stitch port): the item/SKU register — `/home/inventory/items`.
 *
 * REAL CONTRACTS ONLY: `GET /inventory/items` (search + type + status + page),
 * the strip is `GET …/items/overview`, create/patch, activation POSTs, and
 * `POST …/units` for declared conversion ratios — the unit picker every stock
 * posting resolves against.
 */

const PAGE_SIZE_OPTIONS = [10, 25, 50] as const;

const TYPE_FILTERS: Array<{ value: '' | InventoryItemType; label: string }> = [
  { value: '', label: 'همه انواع کالا' },
  { value: 'STOCKED', label: inventoryItemTypeLabel('STOCKED') },
  { value: 'NON_STOCKED', label: inventoryItemTypeLabel('NON_STOCKED') },
  { value: 'SERVICE', label: inventoryItemTypeLabel('SERVICE') },
];

const STATUS_FILTERS: Array<{ value: '' | 'ACTIVE' | 'INACTIVE'; label: string }> = [
  { value: '', label: 'همه وضعیت‌ها' },
  { value: 'ACTIVE', label: 'فعال' },
  { value: 'INACTIVE', label: 'غیر‌فعال' },
];

export function InventoryItemsView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');
  const canManage = rbac.permissions.includes('inventory.manage');

  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState<number>(25);
  const [searchInput, setSearchInput] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [typeFilter, setTypeFilter] = React.useState<InventoryItemType | ''>('');
  const [statusFilter, setStatusFilter] = React.useState<'' | 'ACTIVE' | 'INACTIVE'>('');
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  const [rows, setRows] = React.useState<InventoryItem[]>([]);
  const [total, setTotal] = React.useState(0);
  const [overview, setOverview] = React.useState<ItemsOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [exporting, setExporting] = React.useState(false);

  const [createOpen, setCreateOpen] = React.useState(false);
  const [editTarget, setEditTarget] = React.useState<InventoryItem | null>(null);
  const [detail, setDetail] = React.useState<InventoryItem | null>(null);
  const [statusTarget, setStatusTarget] = React.useState<{
    item: InventoryItem;
    active: boolean;
  } | null>(null);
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
      fetchItems({
        search: search || undefined,
        itemType: typeFilter || undefined,
        status: statusFilter || undefined,
        activeOnly: statusFilter ? undefined : false,
        page,
        pageSize,
      }),
      // The strip is a second read and never a blocker: a failed overview leaves
      // the table standing with «—» cards, not a dead page.
      Promise.resolve()
        .then(() => fetchItemsOverview())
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
    search,
    typeFilter,
    statusFilter,
    page,
    pageSize,
    reloadToken,
    sharedVersion,
  ]);

  const openDetail = async (item: InventoryItem) => {
    setDetail(item);
    try {
      setDetail(await fetchItem(item.id));
    } catch {
      // The row's own data stays on screen — the detail fetch only refreshes units.
    }
  };

  /** «خروجی»: the COMPLETE filtered register as CSV — every matching page. */
  const exportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const result = await fetchAllInventoryPages((page, pageSize) =>
        fetchItems({
          search: search || undefined,
          itemType: typeFilter || undefined,
          status: statusFilter || undefined,
          activeOnly: statusFilter ? undefined : false,
          page,
          pageSize,
        })
      );
      const header = ['SKU', 'نام', 'نوع', 'واحد پایه', 'ردیابی', 'وضعیت'];
      const lines = result.items.map((item) =>
        [
          item.sku,
          item.name,
          inventoryItemTypeLabel(item.itemType),
          item.baseUnit,
          inventoryTrackingModeLabel(item.trackingMode),
          inventoryWarehouseStatusLabel(item.status),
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
      anchor.download = 'items.csv';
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
  const activePercent =
    overview && overview.items.total > 0
      ? (overview.items.active / overview.items.total) * 100
      : null;
  const dominant = overview ? [...overview.types].sort((a, b) => b.count - a.count)[0] : undefined;
  const hasFilters = Boolean(search || typeFilter || statusFilter);

  return (
    <InventoryShell testId="inventory-items-shell">
      {/* HEADER — title, total badge and the action toolbar (as the design). */}
      <section className="relative overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-5 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:p-6">
        <div
          aria-hidden="true"
          className={`${IM_GLOW} -left-16 -top-16 h-80 w-80 bg-[var(--im-pria1)]`}
        />
        <div className="relative z-10 flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className={`${IM_TYPE.headlineXl} text-[var(--im-fg)]`}>کالا‌ها</h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--im-pria2)] bg-[var(--im-inda1)] px-2.5 py-1 text-[0.6875rem] leading-[0.875rem] font-semibold text-[var(--im-prit)]">
                مجموع: {toPersianDigits(total)} قلم
              </span>
            </div>
            <p className={`${IM_TYPE.bodyMd} text-[var(--im-mut)]`}>
              ثبت کالا، واحد پایه و نسبت‌های تبدیل به صورت یکپارچه در انبار
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {canManage && (
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                data-testid="inventory-item-create"
                className="inline-flex items-center gap-2 rounded-[0.75rem] bg-gradient-to-l from-[var(--im-pri)] to-[var(--im-pri4)] px-5 py-2.5 text-[0.875rem] leading-[1.25rem] font-bold text-white shadow-[0_4px_16px_var(--im-pria35)] transition-all hover:scale-[1.01] hover:shadow-[0_4px_22px_var(--im-pria55)] active:scale-[0.99]"
              >
                <Package className="h-4 w-4" aria-hidden="true" />
                کالای جدید
              </button>
            )}
            <button
              type="button"
              onClick={reload}
              disabled={loading || refreshing}
              data-testid="inventory-item-refresh"
              className={`${IM_BTN.tool}`}
              title="به‌روزرسانی داده‌ها"
            >
              <RefreshCw
                className={`h-4 w-4 text-[var(--im-cyn)] ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">تازه‌سازی</span>
            </button>
          </div>
        </div>
      </section>

      {/* KPI METRICS GRID — 4 → 2 → 1 columns. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-4 xl:grid-cols-4">
        <InventoryKpiCard
          testId="inventory-item-kpi-active"
          label="اقلام فعال"
          value={overview ? toPersianDigits(overview.items.active) : '—'}
          icon={<Package className="h-5 w-5" aria-hidden="true" />}
          accent="tertiary"
          valuePill={
            activePercent !== null ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--im-grna18)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-grn)]">
                {toPersianDigits(round1(activePercent))}٪ فعال
              </span>
            ) : undefined
          }
        />
        <InventoryKpiCard
          testId="inventory-item-kpi-multiunit"
          label="دارای چندواحدی تبدیل خودکار"
          value={overview ? toPersianDigits(overview.multiUnit) : '—'}
          icon={<Shuffle className="h-5 w-5" aria-hidden="true" />}
          accent="primary"
          valuePill={
            overview && overview.items.total > 0 ? (
              <span className={`${IM_TYPE.labelSm} font-semibold text-[var(--im-pri2)]`}>
                از {toPersianDigits(overview.items.total)} قلم
              </span>
            ) : undefined
          }
          footnote={<span>واحد‌های اضافه به جز واحد پایه</span>}
        />
        <InventoryKpiCard
          testId="inventory-item-kpi-inactive"
          label="غیر‌فعال / راکد"
          value={overview ? toPersianDigits(overview.items.inactive) : '—'}
          icon={<Pause className="h-5 w-5" aria-hidden="true" />}
          accent="secondary"
          valuePill={
            overview && overview.items.total > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--im-erra15)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] font-bold text-[var(--im-err)]">
                {toPersianDigits(round1((overview.items.inactive / overview.items.total) * 100))}٪
                معلق
              </span>
            ) : undefined
          }
        />
        <InventoryKpiCard
          testId="inventory-item-kpi-type"
          label={
            dominant ? `نوع کالا: ${inventoryItemTypeLabel(dominant.itemType)}` : 'نوع کالای غالب'
          }
          value={
            dominant && overview && overview.items.total > 0
              ? `(${toPersianDigits(round1((dominant.count / overview.items.total) * 100))}٪)`
              : '—'
          }
          icon={<Boxes className="h-5 w-5" aria-hidden="true" />}
          accent="primary"
          valuePill={
            dominant ? (
              <span className="rounded bg-[var(--im-elev)] px-2 py-0.5 text-[0.6875rem] leading-[0.875rem] text-[var(--im-mut)]">
                کلاس استاندارد
              </span>
            ) : undefined
          }
          footnote={
            dominant ? (
              <span>{`${toPersianDigits(dominant.count)} قلم از این نوع`}</span>
            ) : undefined
          }
        />
      </div>

      {/* FILTER BAR — search + type + status + export. */}
      <div
        data-testid="inventory-item-filters"
        className="flex flex-col items-stretch justify-between gap-3 rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s1)] p-3 shadow-[0_8px_24px_-4px_var(--im-sha45)] md:flex-row md:items-center md:p-4"
      >
        <div className="relative w-full max-w-md flex-1">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--im-faint)]"
            aria-hidden="true"
          />
          <input
            id="item-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="جستجو در SKU، کد شناسه یا نام کالا..."
            aria-label="جستجو در کالا‌ها"
            data-testid="inventory-item-search"
            className={`${IM_FIELD} h-10 py-0 ps-10`}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CoreSelect
            value={typeFilter}
            onChange={(value) => {
              setTypeFilter(value as InventoryItemType | '');
              setPage(1);
            }}
            ariaLabel="فیلتر نوع کالا"
            testId="inventory-item-type-filter"
            options={TYPE_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
            className="w-44"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <CoreSelect
            value={statusFilter}
            onChange={(value) => {
              setStatusFilter(value as '' | 'ACTIVE' | 'INACTIVE');
              setPage(1);
            }}
            ariaLabel="فیلتر وضعیت"
            testId="inventory-item-status-filter"
            options={STATUS_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
            className="w-36"
            triggerClassName={`${IM_SELECT_TRIGGER} h-10 py-0 text-[0.875rem]`}
            listClassName="scrollbar-hide"
          />
          <button
            type="button"
            onClick={() => void exportCsv()}
            disabled={exporting}
            data-testid="inventory-item-export"
            title="خروجی CSV"
            className="flex h-10 w-10 items-center justify-center rounded-[0.75rem] bg-[var(--im-elev)] text-[var(--im-mut)] transition-colors hover:bg-[var(--im-hov)] hover:text-[var(--im-fg)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileDown className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* ITEMS TABLE — the live register. */}
      <section
        data-testid="inventory-item-panel"
        className="overflow-hidden rounded-[1rem] border border-[var(--im-wha07)] bg-[var(--im-s2)] shadow-[0_8px_24px_-4px_var(--im-sha45)]"
      >
        {(error || feedback) && (
          <div className="px-5 pt-4">
            {error && (
              <InventoryFeedback message={error} tone="danger" testId="inventory-item-error" />
            )}
            {feedback && <InventoryFeedback message={feedback} testId="inventory-item-feedback" />}
          </div>
        )}

        <InventoryTableScroll ariaBusy={refreshing}>
          <InventoryTable testId="inventory-item-table">
            <thead>
              <tr className="bg-[var(--im-s0)]/70 text-[0.6875rem] leading-[0.875rem] font-semibold uppercase tracking-wider text-[var(--im-faint)]">
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-right">
                  شناسه SKU
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-right">
                  نام و شرح کالا
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  نوع
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  واحد پایه
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  ردیابی
                </th>
                <th scope="col" className="whitespace-nowrap px-3 py-3.5 text-center">
                  وضعیت
                </th>
                <th scope="col" className="whitespace-nowrap px-5 py-3.5 text-left">
                  عملیات
                </th>
              </tr>
            </thead>
            <InventoryTableBody>
              {loading && rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-item-loading">
                  در حال دریافت کالا‌ها...
                </InventoryTableStateRow>
              ) : rows.length === 0 ? (
                <InventoryTableStateRow colSpan={7} testId="inventory-item-empty">
                  <span className="flex flex-col items-center gap-3 py-4">
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--im-elev)] text-[var(--im-faint)]">
                      <SearchX className="h-7 w-7" aria-hidden="true" />
                    </span>
                    <span className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>
                      {hasFilters
                        ? 'هیچ کالایی با این مشخصات یافت نشد'
                        : 'هنوز کالایی تعریف نشده است'}
                    </span>
                    {hasFilters ? (
                      <>
                        <span className={`${IM_TYPE.bodySm} max-w-sm text-[var(--im-mut)]`}>
                          عبارت دیگری را جست‌وجو کرده یا فیلترهای اعمال‌شده را بازنشانی کنید.
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchInput('');
                            setSearch('');
                            setTypeFilter('');
                            setStatusFilter('');
                            setPage(1);
                            // A click with already-empty filters changes no state —
                            // the explicit reload still re-issues the read.
                            setReloadToken((t) => t + 1);
                            beginRefresh();
                          }}
                          data-testid="inventory-item-clear-filters"
                          className="mt-1 rounded-[0.75rem] bg-[var(--im-elev)] px-4 py-1.5 text-[0.875rem] text-[var(--im-prit)] transition-colors hover:bg-[var(--im-hov)]"
                        >
                          پاک کردن فیلتر‌ها
                        </button>
                      </>
                    ) : canManage ? (
                      <InventoryButton variant="primary" onClick={() => setCreateOpen(true)}>
                        نخستین کالا را بسازید
                      </InventoryButton>
                    ) : null}
                  </span>
                </InventoryTableStateRow>
              ) : (
                rows.map((item) => (
                  <InventoryTableRow
                    key={item.id}
                    testId={`inventory-item-row-${item.sku}`}
                    className="group"
                  >
                    <InventoryCell className="whitespace-nowrap font-mono text-[var(--im-mut)]">
                      <span className="flex items-center gap-1.5" dir="ltr">
                        <QrCode
                          className={`h-4 w-4 shrink-0 ${item.status === 'ACTIVE' ? 'text-[var(--im-faint)]' : 'text-[var(--im-err)]'}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.sku}</span>
                      </span>
                    </InventoryCell>
                    <InventoryCell variant="strong">
                      <div className="flex max-w-md flex-col">
                        <span className="truncate font-mono text-[0.875rem] text-[var(--im-fg)] transition-colors group-hover:text-[var(--im-prit)]">
                          {item.name}
                        </span>
                        {item.description && (
                          <span className={`${IM_TYPE.labelSm} truncate text-[var(--im-faint)]`}>
                            {item.description}
                          </span>
                        )}
                      </div>
                    </InventoryCell>
                    <InventoryCell className="text-center">
                      <InventoryStatusChip
                        tone={inventoryItemTypeTone(item.itemType)}
                        testId={`inventory-item-type-${item.itemType}`}
                      >
                        {inventoryItemTypeLabel(item.itemType)}
                      </InventoryStatusChip>
                    </InventoryCell>
                    <InventoryCell
                      variant="muted"
                      className="text-center font-mono font-medium text-[var(--im-fg)]"
                    >
                      {item.baseUnit}
                    </InventoryCell>
                    <InventoryCell variant="muted" className="text-center">
                      {inventoryTrackingModeLabel(item.trackingMode)}
                    </InventoryCell>
                    <InventoryCell className="text-center whitespace-nowrap">
                      <InventoryStatusPill
                        tone={item.status === 'ACTIVE' ? 'ok' : 'danger'}
                        testId={`inventory-item-status-${item.status}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${item.status === 'ACTIVE' ? 'bg-[var(--im-grn)]' : 'bg-[var(--im-err)]'}`}
                        />
                        {inventoryWarehouseStatusLabel(item.status)}
                      </InventoryStatusPill>
                    </InventoryCell>
                    <InventoryCell>
                      <span className="flex items-center justify-end gap-1.5">
                        <InventoryButton
                          variant="toolSm"
                          onClick={() => void openDetail(item)}
                          data-testid={`inventory-item-detail-${item.sku}`}
                        >
                          <Ruler className="h-3.5 w-3.5 text-[var(--im-cyn)]" aria-hidden="true" />
                          جزئیات
                        </InventoryButton>
                        {canManage && (
                          <InventoryButton
                            variant="toolSm"
                            aria-label={`ویرایش ${item.sku}`}
                            onClick={() => setEditTarget(item)}
                            data-testid={`inventory-item-edit-${item.sku}`}
                          >
                            <Pencil
                              className="h-3.5 w-3.5 text-[var(--im-ambt)]"
                              aria-hidden="true"
                            />
                            ویرایش
                          </InventoryButton>
                        )}
                        {canManage && (
                          <InventoryButton
                            variant={item.status === 'ACTIVE' ? 'danger' : 'toolSm'}
                            onClick={() =>
                              setStatusTarget({ item, active: item.status !== 'ACTIVE' })
                            }
                            data-testid={`inventory-item-toggle-${item.sku}`}
                          >
                            {item.status === 'ACTIVE' ? 'غیر‌فعال‌سازی' : 'فعال‌سازی'}
                          </InventoryButton>
                        )}
                      </span>
                    </InventoryCell>
                  </InventoryTableRow>
                ))
              )}
            </InventoryTableBody>
          </InventoryTable>
        </InventoryTableScroll>

        {/* PAGINATION FOOTER — range text, page-size, page buttons. */}
        <div className="flex flex-col items-center justify-between gap-3 bg-[var(--im-s0)]/80 px-5 py-4 sm:flex-row">
          <div className="flex items-center gap-3 text-[0.75rem] leading-[1.25rem] text-[var(--im-mut)]">
            <span data-testid="inventory-item-range">
              نمایش {toPersianDigits(rangeStart)} تا {toPersianDigits(rangeEnd)} از{' '}
              {toPersianDigits(total)} ردیف
            </span>
            <span className="hidden h-4 w-px bg-[var(--im-elev2)] md:block" />
            <span className="hidden items-center gap-2 md:flex">
              <span>تعداد در صفحه:</span>
              <CoreSelect
                value={String(pageSize)}
                onChange={(value) => {
                  setPageSize(Number(value));
                  setPage(1);
                }}
                ariaLabel="تعداد در صفحه"
                testId="inventory-item-pagesize"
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

      {createOpen && (
        <ItemFormDialog
          pending={pending}
          onClose={() => setCreateOpen(false)}
          onSubmit={async (input) => {
            setPending(true);
            try {
              await createItem(input);
              setCreateOpen(false);
              setFeedback(`کالای «${input.name}» با SKU «${input.sku}» ایجاد شد.`);
              reload();
            } catch (err) {
              setFeedback(err instanceof Error ? err.message : 'ایجاد کالا ناموفق بود.');
            } finally {
              setPending(false);
            }
          }}
        />
      )}

      {editTarget && (
        <ItemFormDialog
          item={editTarget}
          pending={pending}
          onClose={() => setEditTarget(null)}
          onSubmit={async (input) => {
            setPending(true);
            try {
              // PATCH /inventory/items/:id — only the DTO's editable fields.
              await updateItem(editTarget.id, {
                name: input.name,
                description: input.description,
                trackingMode: input.trackingMode,
                expiryTracked: input.itemType === 'STOCKED' ? input.expiryTracked : undefined,
              });
              setFeedback(`کالای «${input.name}» به‌روزرسانی شد.`);
              setEditTarget(null);
              reload();
            } catch (err) {
              setFeedback(err instanceof Error ? err.message : 'ویرایش کالا ناموفق بود.');
            } finally {
              setPending(false);
            }
          }}
        />
      )}

      {detail && (
        <ItemDetailDialog
          key={detail.id}
          item={detail}
          canManage={canManage}
          onClose={() => setDetail(null)}
          onChanged={async () => {
            setDetail(await fetchItem(detail.id).catch(() => detail));
            reload();
          }}
        />
      )}

      <InventoryConfirmDialog
        open={statusTarget !== null}
        title={statusTarget?.active ? 'فعال‌سازی کالا' : 'غیر‌فعال‌سازی کالا'}
        description={
          statusTarget
            ? `کالای «${statusTarget.item.name}» (${statusTarget.item.sku}) ${statusTarget.active ? 'فعال' : 'غیر‌فعال'} می‌شود.`
            : undefined
        }
        consequences={
          statusTarget && !statusTarget.active
            ? 'پس از غیر‌فعال‌سازی، ثبت گردش جدید برای این کالا توسط سرور رد می‌شود؛ موجودی‌های فعلی دست‌نخورده می‌مانند.'
            : undefined
        }
        confirmLabel={statusTarget?.active ? 'فعال‌سازی' : 'غیر‌فعال‌سازی'}
        confirmTone={statusTarget?.active ? 'primary' : 'danger'}
        pending={pending}
        testId="inventory-item-status-dialog"
        onCancel={() => setStatusTarget(null)}
        onConfirm={async () => {
          if (!statusTarget) return;
          setPending(true);
          try {
            await setItemStatus(statusTarget.item.id, statusTarget.active);
            setFeedback(
              `کالای «${statusTarget.item.name}» ${statusTarget.active ? 'فعال' : 'غیر‌فعال'} شد.`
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
// ITEM DETAIL — the design's «مدیریت واحد پایه و جدول نسبت‌های تبدیل» sheet
// ---------------------------------------------------------------------------

function ItemDetailDialog({
  item,
  canManage,
  onClose,
  onChanged,
}: {
  item: InventoryItem;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [unit, setUnit] = React.useState('');
  const [ratio, setRatio] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const addUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ratioValue = Number(ratio);
    if (!unit.trim() || !Number.isFinite(ratioValue) || ratioValue <= 0) {
      setError('واحد و نسبت مثبت به واحد پایه الزامی است.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await addItemUnit(item.id, { unit: unit.trim(), ratioToBase: ratioValue });
      setUnit('');
      setRatio('');
      setFeedback(`واحد «${unit.trim()}» با نسبت ${ratio} اضافه شد.`);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'افزودن واحد ناموفق بود.');
    } finally {
      setPending(false);
    }
  };

  return (
    <InventoryDialog
      open
      onClose={onClose}
      title={`کالای ${item.sku}`}
      testId="inventory-item-detail-dialog"
      wide
    >
      {/* QUICK INFO GRID — the design's four-cell summary. */}
      <div className="mb-4 grid grid-cols-2 gap-3 rounded-[0.75rem] bg-[var(--im-s0)] p-4 sm:grid-cols-4">
        <div className="flex flex-col gap-0.5">
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>نام کامل</span>
          <span className={`${IM_TYPE.labelMd} truncate font-medium text-[var(--im-fg)]`}>
            {item.name}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>نوع ردیابی</span>
          <span className={`${IM_TYPE.labelMd} font-medium text-[var(--im-fg)]`}>
            {inventoryTrackingModeLabel(item.trackingMode)}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>دسته‌بندی</span>
          <span>
            <InventoryItemTypeBadge type={item.itemType} />
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>واحد پایه اصلی</span>
          <span className={`${IM_TYPE.headlineMd} font-bold text-[var(--im-prit)]`}>
            {item.baseUnit}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>انقضا</span>
          <span className={`${IM_TYPE.labelMd} text-[var(--im-fg)]`}>
            {item.expiryTracked ? 'دارای تاریخ انقضا' : '—'}
          </span>
        </div>
      </div>

      <div className="mb-2 flex items-center justify-between">
        <h4 className={`${IM_TYPE.headlineMd} text-[var(--im-fg)]`}>واحد‌های تعریف‌شده</h4>
        <span className={`${IM_TYPE.labelSm} text-[var(--im-grn)]`}>
          سیستم چندواحدی خودکار فعال است
        </span>
      </div>
      <ul className="mb-3 space-y-1.5">
        <li className="flex items-center justify-between rounded-[0.75rem] border border-[var(--im-pria2)] bg-[var(--im-inda08)] px-3 py-2.5">
          <span className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--im-pri)]" />
            <span className={`${IM_TYPE.bodyMd} font-bold text-[var(--im-fg)]`}>
              {item.baseUnit}
            </span>
          </span>
          <span
            className={`${IM_TYPE.labelMd} rounded-lg bg-[var(--im-elev)] px-3 py-1 font-mono text-[var(--im-prit)]`}
          >
            واحد پایه — نسبت ۱
          </span>
        </li>
        {(item.units ?? []).map((u) => (
          <li
            key={u.id}
            className="flex items-center justify-between rounded-[0.75rem] bg-[var(--im-s0)] px-3 py-2.5"
            data-testid={`inventory-unit-${u.unit}`}
          >
            <span className="flex items-center gap-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--im-cyn)]" />
              <span className={`${IM_TYPE.bodyMd} font-semibold text-[var(--im-fg)]`}>
                {u.unit}
              </span>
            </span>
            <span className={`${IM_TYPE.labelSm} text-[var(--im-mut)]`}>
              هر {u.unit} = {u.ratioToBase} {item.baseUnit}
            </span>
          </li>
        ))}
      </ul>
      {(item.units ?? []).length === 0 && (
        <p className="mb-3 text-xs text-[var(--im-mut)]">
          تنها واحد پایه «{item.baseUnit}» قابل گردش است.
        </p>
      )}

      {error && <InventoryFeedback message={error} tone="danger" />}
      {feedback && <InventoryFeedback message={feedback} />}

      {canManage && item.itemType === 'STOCKED' && (
        <form
          onSubmit={addUnit}
          className="mt-3 flex flex-wrap items-end gap-2 border-t border-[var(--im-wha07)] pt-3"
        >
          <div className="w-36">
            <label htmlFor="unit-name" className="mb-1 block text-[11px] text-[var(--im-mut)]">
              واحد جدید *
            </label>
            <input
              id="unit-name"
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-unit-name"
              maxLength={32}
            />
          </div>
          <div className="w-36">
            <label htmlFor="unit-ratio" className="mb-1 block text-[11px] text-[var(--im-mut)]">
              نسبت به {item.baseUnit} *
            </label>
            <input
              id="unit-ratio"
              type="number"
              inputMode="decimal"
              step="any"
              min="0"
              value={ratio}
              onChange={(e) => setRatio(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-unit-ratio"
              dir="ltr"
            />
          </div>
          <Button
            type="submit"
            disabled={pending || !unit.trim() || !ratio.trim()}
            className="bg-primary text-primary-foreground"
            data-testid="inventory-unit-add"
          >
            {pending ? '…' : 'افزودن واحد'}
          </Button>
        </form>
      )}
    </InventoryDialog>
  );
}

// ---------------------------------------------------------------------------
// ITEM FORM
// ---------------------------------------------------------------------------

function ItemFormDialog({
  item,
  pending,
  onClose,
  onSubmit,
}: {
  /** Edit mode when set — sku, itemType and baseUnit are immutable server-side. */
  item?: InventoryItem;
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: {
    sku: string;
    name: string;
    description?: string;
    itemType: InventoryItemType;
    baseUnit: string;
    trackingMode?: InventoryTrackingMode;
    expiryTracked?: boolean;
  }) => Promise<void>;
}) {
  const isEdit = item !== undefined;
  const [sku, setSku] = React.useState(item?.sku ?? '');
  const [name, setName] = React.useState(item?.name ?? '');
  const [description, setDescription] = React.useState(item?.description ?? '');
  const [itemType, setItemType] = React.useState<InventoryItemType>(item?.itemType ?? 'STOCKED');
  const [baseUnit, setBaseUnit] = React.useState(item?.baseUnit ?? '');
  const [trackingMode, setTrackingMode] = React.useState<InventoryTrackingMode>(
    item?.trackingMode ?? 'NONE'
  );
  const [expiryTracked, setExpiryTracked] = React.useState(item?.expiryTracked ?? false);
  const [invalid, setInvalid] = React.useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!sku.trim() || !name.trim() || !baseUnit.trim()) {
      setInvalid('SKU، نام و واحد پایه الزامی است.');
      return;
    }
    setInvalid(null);
    void onSubmit({
      sku: sku.trim(),
      name: name.trim(),
      description: description.trim() || undefined,
      itemType,
      baseUnit: baseUnit.trim(),
      trackingMode,
      expiryTracked: itemType === 'STOCKED' ? expiryTracked : undefined,
    });
  };

  return (
    <InventoryDialog
      open
      title={isEdit ? `ویرایش کالای ${item.sku}` : 'کالای جدید'}
      onClose={onClose}
      pending={pending}
      testId="inventory-item-form-dialog"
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
            form="inventory-item-form"
            disabled={pending}
            aria-busy={pending}
            className="bg-primary text-primary-foreground"
            data-testid="inventory-item-form-submit"
          >
            {pending
              ? isEdit
                ? 'در حال ذخیره…'
                : 'در حال ایجاد…'
              : isEdit
                ? 'ذخیره تغییرات'
                : 'ایجاد کالا'}
          </Button>
        </>
      }
    >
      <form id="inventory-item-form" onSubmit={submit}>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <InventoryField
            label="SKU"
            htmlFor="item-sku"
            required
            hint="یکتا در سازمان؛ قابل تغییر نیست."
          >
            <input
              id="item-sku"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-item-form-sku"
              maxLength={64}
              dir="ltr"
              required
              disabled={isEdit}
            />
          </InventoryField>
          <InventoryField label="نام کالا" htmlFor="item-name" required>
            <input
              id="item-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-item-form-name"
              maxLength={256}
              required
            />
          </InventoryField>
        </div>
        <InventoryField label="شرح" htmlFor="item-description">
          <input
            id="item-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className={INVENTORY_INPUT_CLASS}
            data-testid="inventory-item-form-description"
            maxLength={2000}
          />
        </InventoryField>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <InventoryField
            label="نوع کالا"
            htmlFor="item-type"
            required
            hint={isEdit ? 'نوع کالا پس از ایجاد تغییر نمی‌کند.' : undefined}
          >
            <CoreSelect
              id="item-type"
              value={itemType}
              onChange={(v) => setItemType(v as InventoryItemType)}
              options={[
                { value: 'STOCKED', label: inventoryItemTypeLabel('STOCKED') },
                { value: 'NON_STOCKED', label: inventoryItemTypeLabel('NON_STOCKED') },
                { value: 'SERVICE', label: inventoryItemTypeLabel('SERVICE') },
              ]}
              disabled={isEdit}
              testId="inventory-item-form-type"
            />
          </InventoryField>
          <InventoryField
            label="واحد پایه"
            htmlFor="item-baseunit"
            required
            hint={isEdit ? 'واحد پایه پس از ایجاد تغییر نمی‌کند.' : undefined}
          >
            <input
              id="item-baseunit"
              value={baseUnit}
              onChange={(e) => setBaseUnit(e.target.value)}
              className={INVENTORY_INPUT_CLASS}
              data-testid="inventory-item-form-baseunit"
              maxLength={32}
              placeholder="عدد، کیلوگرم، متر…"
              required
              disabled={isEdit}
            />
          </InventoryField>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <InventoryField label="ردیابی" htmlFor="item-tracking">
            <CoreSelect
              id="item-tracking"
              value={trackingMode}
              onChange={(v) => setTrackingMode(v as InventoryTrackingMode)}
              options={[
                { value: 'NONE', label: inventoryTrackingModeLabel('NONE') },
                { value: 'LOT', label: inventoryTrackingModeLabel('LOT') },
                { value: 'SERIAL', label: inventoryTrackingModeLabel('SERIAL') },
              ]}
              testId="inventory-item-form-tracking"
            />
          </InventoryField>
          {itemType === 'STOCKED' && (
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={expiryTracked}
                  onChange={(e) => setExpiryTracked(e.target.checked)}
                  className="h-4 w-4 rounded border-border"
                  data-testid="inventory-item-form-expiry"
                />
                دارای تاریخ انقضا
              </label>
            </div>
          )}
        </div>
        {invalid && (
          <p
            className="mt-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            role="alert"
            data-testid="inventory-item-form-invalid"
          >
            {invalid}
          </p>
        )}
      </form>
    </InventoryDialog>
  );
}
