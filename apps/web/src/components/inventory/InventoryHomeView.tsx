'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowLeftRight,
  BellRing,
  Boxes,
  Building2,
  ClipboardCheck,
  History,
  LayoutGrid,
  Package,
  PackageOpen,
  PieChart,
  Plus,
  RefreshCw,
  Warehouse,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  fetchInventoryStats,
  fetchMovements,
  type InventoryMovement,
  type InventoryStats,
} from '@/lib/inventory-api';
import { inventoryQuantityWithUnit, type InventoryTone } from '@/lib/inventory-labels';

import {
  InventoryAlertCard,
  InventoryButton,
  InventoryCell,
  InventoryDonut,
  InventoryKpiCard,
  InventoryModuleTile,
  InventoryPageHero,
  InventoryPanel,
  InventoryPanelHeader,
  InventoryShell,
  InventoryTable,
  InventoryTableBody,
  InventoryTableHead,
  InventoryTableRow,
  InventoryTableScroll,
  InventoryTableStateRow,
  InventoryTrack,
  InventoryValuePill,
  type InventoryDonutSlice,
} from './inventory-kit';
import { useInventoryLookups } from './inventory-shared';
import {
  IM_ACCENT,
  IM_BTN,
  IM_CHART_STOPS,
  IM_TYPE,
  type InventoryAccent,
} from './inventory-theme';
import { InventoryChip, InventoryMovementKindChip } from './inventory-ui';

/**
 * Phase W1-UI (Stitch port): the inventory dashboard — `/admin/inventory`, screen _1
 * of the warehouse design.
 *
 * ONE REQUEST, ONE TRUTH: every figure on this page comes from `GET /inventory/stats`
 * (the server's own aggregates) plus the most recent ledger rows, and the only
 * client-side arithmetic is presentation — grouping digits, turning a share into a
 * percentage. The dashboard therefore cannot disagree with the register screens; the
 * alternative (counting rows inside paged register slices and calling those totals)
 * is the bug this endpoint exists to prevent.
 *
 * TWO PLACES WHERE THE DESIGN AND THE DOMAIN DIFFER, ON PURPOSE:
 *   - the design's distribution donut is «بر حسب ارزش ریالی»; this domain stores
 *     quantities, not cost, so the donut and its caption say «بر حسب واحد پایه».
 *     A chart labelled with a currency we do not have would be a lie.
 *   - the design's tiles advertise facts we do not track (GPS tracking, GS1 coding),
 *     so each tile footer prints the server counts that actually exist.
 */

/** Recent-ledger row count on the dashboard. */
const RECENT_MOVEMENT_LIMIT = 6;

/** Counted figures: Persian digits, grouped, `...` until the server answers. */
const formatCount = (value: number | null | undefined): string =>
  value === null || value === undefined
    ? '...'
    : toPersianDigits(new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 }).format(value));

/** A 0..1 fraction as «۸۷.۵٪». */
const formatPercent = (fraction: number | null | undefined): string =>
  fraction === null || fraction === undefined
    ? '...'
    : `${toPersianDigits(Number((fraction * 100).toFixed(1)))}٪`;

/** The six operational modules the dashboard routes into. */
interface InventoryTileDefinition {
  /** The route's last segment — also the `data-testid` suffix. */
  key: string;
  href: string;
  icon: LucideIcon;
  accent: InventoryAccent;
  title: string;
  description: string;
  /** The tile's footer pair, derived from the server's own counts. */
  footnote: (stats: InventoryStats | null) => { left: string; right: string };
}

const TILES: readonly InventoryTileDefinition[] = [
  {
    key: 'stock',
    href: '/admin/inventory/stock',
    icon: Package,
    accent: 'primary',
    title: 'موجودی انبار',
    description:
      'مشاهده موجودی جاری به تفکیک انبار، ثبت ورود، صدور حواله خروج و تعدیل فیزیکی کالا',
    footnote: (stats) => ({
      left: `سلول‌های دارای موجودی: ${formatCount(stats?.locations.occupied ?? null)}`,
      right: 'به‌روزرسانی: با درخواست جدید',
    }),
  },
  {
    key: 'counts',
    href: '/admin/inventory/counts',
    icon: ClipboardCheck,
    accent: 'secondary',
    title: 'شمارش موجودی',
    description: 'انبارگردانی دورهای، ثبت شمارش، محاسبه کسری یا مازاد و تأیید اسناد تسویه',
    footnote: (stats) => ({
      left: `سرفصل‌های شمارش باز: ${formatCount(stats?.counts.open ?? null)}`,
      right: `ثبت‌شده: ${formatCount(stats?.counts.posted ?? null)}`,
    }),
  },
  {
    key: 'movements',
    href: '/admin/inventory/movements',
    icon: History,
    accent: 'tertiary',
    title: 'دفتر گردش کالا',
    description: 'تاریخچه تراکنش‌های انبار، پیگیری اسناد صادر‌شده، کاردکس کالا و امکان برگشت ثبت‌ها',
    footnote: (stats) => ({
      left: `تراکنش‌های امروز: ${formatCount(stats?.movements.postedToday ?? null)} سند`,
      right: `کل اسناد: ${formatCount(stats?.movements.total ?? null)}`,
    }),
  },
  {
    key: 'warehouses',
    href: '/admin/inventory/warehouses',
    icon: Building2,
    accent: 'primary',
    title: 'انبار‌ها و موقعیت‌ها',
    description: 'پیکربندی ساختار فیزیکی انبار‌ها، راهرو‌ها، قفسه‌بندی و تفکیک سالن‌های نگهداری',
    footnote: (stats) => ({
      left: `موقعیت‌های فیزیکی: ${formatCount(stats?.locations.total ?? null)} بخش`,
      right: `${formatCount(stats?.warehouses.active ?? null)} انبار فعال`,
    }),
  },
  {
    key: 'transfers',
    href: '/admin/inventory/transfers',
    icon: ArrowLeftRight,
    accent: 'secondary',
    title: 'انتقال بین انبار‌ها',
    description: 'مدیریت حواله‌های انتقال درون‌سازمانی، تأیید دوطرفه مبدأ و مقصد و پیگیری بار در مسیر',
    footnote: (stats) => ({
      left: `در حال حمل: ${formatCount(stats?.transfers.inTransit ?? null)} محموله`,
      right: `پیشنویس: ${formatCount(stats?.transfers.draft ?? null)}`,
    }),
  },
  {
    key: 'items',
    href: '/admin/inventory/items',
    icon: PackageOpen,
    accent: 'tertiary',
    title: 'کالا‌ها و واحد‌ها',
    description: 'تعریف اقلام، تعیین شناسه کالا، ضریب تبدیل واحد‌های اندازه‌گیری و ردیابی لات و سریال',
    footnote: (stats) => ({
      left: `کل اقلام پایه: ${formatCount(stats?.items.total ?? null)}`,
      right: `${formatCount(stats?.items.stocked ?? null)} قلم انبارداری`,
    }),
  },
];

/** How many warehouses get their own donut slice before the rest are pooled. */
const DONUT_SLICE_LIMIT = 3;

export function InventoryHomeView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('inventory.read');

  const [stats, setStats] = React.useState<InventoryStats | null>(null);
  const [movements, setMovements] = React.useState<InventoryMovement[]>([]);
  const [movementTotal, setMovementTotal] = React.useState<number | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [reloadToken, setReloadToken] = React.useState(0);
  // Shared-data invalidation: an `inventory.changed` frame bumps this
  // channel; every fetch effect re-runs its authorized read.
  const sharedVersion = useRealtimeVersion('shared');

  /**
   * The ledger rows carry ids only, so the register lookups are what turn `itemId`
   * and `warehouseId` into something an operator can read. Same cached lookup the
   * other screens use — one implementation of "how do we name a warehouse".
   */
  const lookups = useInventoryLookups(isAuthenticated && canRead);

  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let cancelled = false;
    Promise.all([fetchInventoryStats(), fetchMovements({ page: 1, pageSize: RECENT_MOVEMENT_LIMIT })])
      .then(([nextStats, ledger]) => {
        if (cancelled) return;
        setError(null);
        setStats(nextStats);
        setMovements(ledger.items);
        setMovementTotal(ledger.total);
        setForbidden(false);
      })
      .catch((err: Error & { status?: number }) => {
        if (cancelled) return;
        if (err.status === 403) setForbidden(true);
        else setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, reloadToken, sharedVersion]);

  if (rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی..." />;
  if (forbidden || (enforcePermissions && !canRead)) {
    return <CoreForbidden message="دسترسی به ماژول انبار برای شما فعال نیست." />;
  }

  const settled = stats !== null;
  const utilisation =
    settled && stats.locations.total > 0 ? stats.locations.occupied / stats.locations.total : null;
  const activeShare =
    settled && stats.warehouses.total > 0 ? stats.warehouses.active / stats.warehouses.total : null;
  const drifted = stats?.alerts.driftedCells ?? null;
  const withoutStock = stats?.alerts.stockedItemsWithoutStock ?? null;
  const needsAttention = (drifted ?? 0) > 0 || (withoutStock ?? 0) > 0;
  const alertTone: InventoryTone = needsAttention ? 'warn' : 'ok';

  /*
   * Donut: the biggest warehouses keep their own slice, the long tail is pooled into
   * one band — a donut made of eighteen 1% slivers communicates nothing.
   */
  const distribution = stats?.distribution ?? [];
  const tail = distribution.slice(DONUT_SLICE_LIMIT);
  const slices: InventoryDonutSlice[] = [
    ...distribution.slice(0, DONUT_SLICE_LIMIT).map((row, index) => ({
      label: row.name,
      value: row.onHand,
      percent: row.share * 100,
      color: IM_CHART_STOPS[index],
    })),
    ...(tail.length > 0
      ? [
          {
            label: `سایر انبار‌ها (${formatCount(tail.length)} انبار)`,
            value: tail.reduce((sum, row) => sum + row.onHand, 0),
            percent: tail.reduce((sum, row) => sum + row.share, 0) * 100,
            color: IM_CHART_STOPS[3],
          },
        ]
      : []),
  ];
  const totalOnHand = distribution.reduce((sum, row) => sum + row.onHand, 0);
  const inactiveWarehouses = stats ? stats.warehouses.total - stats.warehouses.active : null;
  const nonStockedItems = stats ? stats.items.total - stats.items.stocked : null;

  return (
    <InventoryShell testId="inventory-home">
      <InventoryPageHero
        eyebrow="سامانه پایش هوشمند لجستیک و موجودی"
        title="انبار و موجودی"
        description="مدیریت یکپارچه انبار‌ها، کالا‌ها، ردگیری موجودی و نظارت بر دفتر گردش اسناد رسمی"
        actions={
          <>
            <Link href="/admin/inventory/warehouses" className={IM_BTN.tool}>
              <Wrench className="h-5 w-5 text-[var(--im-cyn)]" aria-hidden="true" />
              پیکربندی انبار‌ها
            </Link>
            <Link href="/admin/inventory/stock" className={IM_BTN.primary}>
              <Plus className="h-5 w-5" aria-hidden="true" />
              سند گردش جدید
            </Link>
          </>
        }
      />

      {error && (
        <InventoryAlertCard
          testId="inventory-home-error"
          tone="danger"
          icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
          title="دریافت شاخص‌های انبار ناموفق بود"
          footerEnd={
            <InventoryButton variant="ghost" onClick={() => setReloadToken((token) => token + 1)}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              تلاش مجدد
            </InventoryButton>
          }
        >
          {error}
        </InventoryAlertCard>
      )}

      {/* KPI strip — the design's four stat cards. */}
      <div
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
        data-testid="inventory-home-metrics"
      >
        <InventoryKpiCard
          testId="inventory-metric-warehouses"
          label="انبار‌های تعریف‌شده"
          value={formatCount(stats?.warehouses.total ?? null)}
          icon={<Warehouse className="h-6 w-6" aria-hidden="true" />}
          accent="secondary"
          valuePill={<InventoryValuePill tone="info">{formatPercent(activeShare)} فعال</InventoryValuePill>}
          footnote={
            <>
              <span className={IM_TYPE.labelSm}>
                {formatCount(stats?.warehouses.active ?? null)} فعال · {formatCount(inactiveWarehouses)} غیر‌فعال
              </span>
              <span className={`${IM_TYPE.labelSm} text-[var(--im-grn)]`}>ساختار سازمانی</span>
            </>
          }
        />

        <InventoryKpiCard
          testId="inventory-metric-items"
          label="کالا‌های ثبت‌شده"
          value={formatCount(stats?.items.total ?? null)}
          icon={<Package className="h-6 w-6" aria-hidden="true" />}
          accent="primary"
          valuePill={
            <InventoryValuePill tone="ok">
              {formatCount(stats?.items.stocked ?? null)} قلم انبارداری
            </InventoryValuePill>
          }
          footnote={
            <>
              <span className={IM_TYPE.labelSm}>
                {formatCount(nonStockedItems)} قلم غیر‌انبارداری و خدماتی
              </span>
              <Link
                href="/admin/inventory/items"
                className={`${IM_TYPE.labelSm} ${IM_ACCENT.primary.text} hover:underline`}
              >
                شناسنامه کالا‌ها
              </Link>
            </>
          }
        />

        <InventoryKpiCard
          testId="inventory-metric-cells"
          label="سلول‌های دارای موجودی"
          value={formatCount(stats?.locations.occupied ?? null)}
          icon={<Boxes className="h-6 w-6" aria-hidden="true" />}
          accent="neutral"
          valuePill={
            <span className={`${IM_TYPE.labelSm} text-[var(--im-cyn)]`}>
              ظرفیت کل: {formatCount(stats?.locations.total ?? null)} سلول
            </span>
          }
          extra={
            <>
              <InventoryTrack percent={(utilisation ?? 0) * 100} accent="secondary" />
              <div className="flex items-center justify-between">
                <span className={`${IM_TYPE.labelSm} text-[var(--im-mut)]`}>ضریب اشغال موقعیت‌ها</span>
                <span className={`${IM_TYPE.labelSm} font-bold text-[var(--im-cyn)]`}>
                  {formatPercent(utilisation)}
                </span>
              </div>
            </>
          }
        />

        <InventoryKpiCard
          testId="inventory-metric-drift"
          label="سلول‌های دارای انحراف"
          value={formatCount(drifted)}
          icon={<AlertTriangle className="h-6 w-6" aria-hidden="true" />}
          accent="tertiary"
          valuePill={
            <InventoryValuePill tone={needsAttention ? 'warn' : 'ok'}>
              {needsAttention ? 'نیازمند بررسی' : 'تطبیق صددرصد'}
            </InventoryValuePill>
          }
          footnote={
            <>
              <span className={IM_TYPE.labelSm}>کالا‌های انبارداری بدون موجودی</span>
              <span className={IM_TYPE.labelSm}>{formatCount(withoutStock)}</span>
            </>
          }
        />
      </div>

      {/* Operational core — the design's six module tiles. */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={`${IM_TYPE.headlineMd} flex items-center gap-2 text-[var(--im-fg)]`}>
            <LayoutGrid className={`h-5 w-5 ${IM_ACCENT.primary.text}`} aria-hidden="true" />
            بخش‌های عملیاتی و فرآیند‌های انبار
          </h2>
          <span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>دسترسی سریع به ماژول‌های سامانه</span>
        </div>
        <div
          className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3"
          data-testid="inventory-home-nav"
        >
          {TILES.map((tile) => {
            const Icon = tile.icon;
            const footer = tile.footnote(stats);
            return (
              <InventoryModuleTile
                key={tile.key}
                testId={`inventory-home-${tile.key}`}
                href={tile.href}
                accent={tile.accent}
                icon={<Icon className="h-6 w-6" aria-hidden="true" />}
                title={tile.title}
                description={tile.description}
                footnoteLeft={footer.left}
                footnoteRight={footer.right}
              />
            );
          })}
        </div>
      </section>

      {/* Deep data — recent ledger, distribution and the alert matrix. */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <InventoryPanel className="lg:col-span-2" testId="inventory-home-ledger">
          <InventoryPanelHeader
            icon={<History className="h-5 w-5" aria-hidden="true" />}
            title="آخرین گردش‌های ثبت‌شده در انبار"
            trailing={
              <Link
                href="/admin/inventory/movements"
                className={`${IM_TYPE.labelSm} ${IM_ACCENT.primary.text} hover:underline`}
              >
                مشاهده کاردکس کامل
              </Link>
            }
          />
          <div className="mt-3">
            <InventoryTableScroll>
              <InventoryTable>
                <InventoryTableHead
                  columns={['شناسه سند', 'نوع عملیات', 'شرح کالا', 'انبار / محل', 'تعداد', 'وضعیت']}
                />
                <InventoryTableBody>
                  {movements.length === 0 ? (
                    <InventoryTableStateRow colSpan={6} testId="inventory-home-ledger-empty">
                      {settled ? 'گردشی ثبت نشده است.' : 'در حال دریافت آخرین گردش‌ها...'}
                    </InventoryTableStateRow>
                  ) : (
                    movements.map((movement) => (
                      <InventoryTableRow
                        key={movement.id}
                        testId={`inventory-home-movement-${movement.id}`}
                      >
                        <InventoryCell variant="id">#{movement.id.slice(0, 8)}</InventoryCell>
                        <InventoryCell>
                          <InventoryMovementKindChip kind={movement.kind} />
                        </InventoryCell>
                        <InventoryCell variant="strong">
                          {lookups.itemsById.get(movement.itemId)?.name ?? movement.itemId.slice(0, 8)}
                        </InventoryCell>
                        <InventoryCell variant="muted">
                          {lookups.warehousesById.get(movement.warehouseId)?.name ??
                            movement.warehouseId.slice(0, 8)}
                          {movement.locationId ? ` · ${movement.locationId.slice(0, 8)}` : ''}
                        </InventoryCell>
                        <InventoryCell variant="strong">
                          {inventoryQuantityWithUnit(movement.quantity, movement.unit)}
                        </InventoryCell>
                        <InventoryCell>
                          <InventoryChip tone={movement.reversesMovementId ? 'info' : 'ok'}>
                            {movement.reversesMovementId ? 'برگشت ثبت' : 'ثبت‌شده'}
                          </InventoryChip>
                        </InventoryCell>
                      </InventoryTableRow>
                    ))
                  )}
                </InventoryTableBody>
              </InventoryTable>
            </InventoryTableScroll>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--im-wha04)] pt-2 text-[var(--im-faint)]">
            <span className={IM_TYPE.labelSm}>
              نمایش {formatCount(movements.length)} سند از مجموع {formatCount(movementTotal)} سند گردش
            </span>
            <Link
              href="/admin/inventory/movements"
              className={`${IM_TYPE.labelSm} inline-flex items-center gap-1 font-semibold ${IM_ACCENT.secondary.text} hover:underline`}
            >
              بارگذاری اسناد بیشتر
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </InventoryPanel>

        <div className="flex flex-col gap-3">
          <InventoryPanel testId="inventory-home-distribution">
            <InventoryPanelHeader
              icon={<PieChart className="h-5 w-5" aria-hidden="true" />}
              title="توزیع موجودی در انبار‌ها"
              trailing={<span className={`${IM_TYPE.labelSm} text-[var(--im-faint)]`}>بر حسب واحد پایه</span>}
            />
            <div className="mt-3">
              {slices.length === 0 ? (
                <p className={`${IM_TYPE.bodySm} py-6 text-center text-[var(--im-faint)]`}>
                  {settled ? 'موجودی مثبتی برای توزیع ثبت نشده است.' : 'در حال محاسبه توزیع...'}
                </p>
              ) : (
                <InventoryDonut
                  testId="inventory-home-distribution-legend"
                  slices={slices}
                  centerValue={formatCount(totalOnHand)}
                  centerCaption="واحد پایه تجمیعی"
                />
              )}
            </div>
          </InventoryPanel>

          <InventoryAlertCard
            testId="inventory-home-alerts"
            tone={alertTone}
            icon={<BellRing className="h-5 w-5" aria-hidden="true" />}
            title="هشدار‌های کنترل کیفیت و موجودی"
            footerStart={
              <>
                <span
                  aria-hidden="true"
                  className="me-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--im-grn)]"
                />
                {needsAttention ? 'نیازمند اقدام کارشناس انبار' : 'سامانه بدون تداخل عملیاتی'}
              </>
            }
            footerEnd={
              <Link href="/admin/inventory/stock" className={`${IM_ACCENT.primary.text} hover:underline`}>
                بررسی آستانه‌ها
              </Link>
            }
          >
            {needsAttention
              ? `${formatCount(drifted)} سلول دارای انحراف در آخرین تطبیق و ${formatCount(withoutStock)} کالای انبارداری بدون موجودی شناسایی شد؛ پیش از ثبت اسناد جدید، وضعیت این اقلام را بررسی کنید.`
              : 'هیچ کالای انبارداری بدون موجودی نیست و دفتر گردش با موجودی ثبت‌شده تطبیق دارد. زنجیره تأمین در وضعیت سبز است.'}
          </InventoryAlertCard>
        </div>
      </div>
    </InventoryShell>
  );
}