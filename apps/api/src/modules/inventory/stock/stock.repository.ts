import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/inventory-client';
import type {
  StockBalance,
  StockCount,
  StockIssue,
  StockAdjustment,
  StockMovement,
  StockTransfer,
} from '../../../generated/inventory-client';
import { InventoryPrismaService } from '../database/inventory-prisma.service';
import type { InventoryTransactionHandle } from '../database/inventory-transaction';
import { unwrapInventoryTransaction } from '../database/inventory-transaction';

/**
 * THE ROW `listCounts` ANSWERS WITH: the count header plus how many lines it
 * holds — and `Omit<StockCount, 'lines'>` is the point of the type, not an
 * accident. A count holds one line per counted cell and nothing bounds that, so
 * the list read carries `lineCount` and `findCount` stays the ONLY read that
 * includes `lines`. The web client mirrors the split with two interfaces, so a
 * list row can never reach code that reads `lines`.
 */
export type StockCountListRow = Omit<StockCount, 'lines'> & {
  lineCount: number;
  /** Lines whose `countedQty` was entered — 0 while the session is still fresh. */
  countedLines: number;
  /** Counted lines whose `variance` is non-zero — the «نرخ مغایرت» numerator. */
  varianceLines: number;
};

/**
 * ONE SLICE OF THE WAREHOUSE DISTRIBUTION: the warehouse's master identity plus
 * Σ onHand over its POSITIVE balance cells, in base units. `onHand` is a STRING
 * here because this file never leaves the `Decimal(18,4)` domain (see
 * `ledgerSums`); the wire number the dashboard divides with and the `share` ratio
 * are the service's business, not a statement this file issues.
 */
export interface StockStatsWarehouseCell {
  warehouseId: string;
  code: string;
  name: string;
  onHand: string;
}

/**
 * WHAT `stats` CAN ANSWER ON ITS OWN: the layer counts and the one alert figure
 * that is a predicate rather than an accounting question. `alerts.driftedCells`
 * is deliberately ABSENT — drift is the reconciliation read's answer, reused by
 * the service instead of being re-derived here (see `stats` below).
 */
export interface StockStatsProjection {
  warehouses: { total: number; active: number };
  locations: { total: number; occupied: number };
  items: { total: number; active: number; stocked: number };
  movements: { total: number; postedToday: number };
  transfers: { total: number; inTransit: number; draft: number };
  counts: { open: number; posted: number };
  alerts: { stockedItemsWithoutStock: number };
  distribution: StockStatsWarehouseCell[];
}

/**
 * THE STOCK SCREEN'S KPI STRIP — `GET /inventory/stock/overview`.
 *
 * WHY THIS IS NOT `stats`. `stats` is the DASHBOARD's read: tenant-wide by design, and its
 * own contract refuses query parameters ("a filterable dashboard aggregate is a report, not
 * a dashboard"). The stock screen's strip is exactly that report: it describes THE VIEW the
 * table below it is showing, so it takes the same `warehouseId`/`search` pair the table
 * takes, and answers with the four figures the redesign prints plus the two captions they
 * carry.
 *
 * THE QUANTITY FIGURES ARE STRINGS HERE and numbers on the wire — this file never leaves
 * `Decimal(18,4)`; the service owns the conversion, exactly as it does for the donut's
 * slices. `available` IS NOT STORED and is not computed here either: it is the service's
 * `onHand − reserved − blocked` rule, the same one `listBalances` applies per row, so the
 * strip and the rows can never disagree about what "available" means.
 *
 * `items.*` IS TENANT-WIDE ON PURPOSE, and the strip's captions say so («کل اقلام
 * ثبت‌شده»): the item master is not a property of a warehouse filter, and a "total items"
 * that shrank when a warehouse was picked would be a different, smaller claim than the one
 * printed. `items.registeredToday` is the count created since the start of the CURRENT UTC
 * day — the same boundary `stats.movements.postedToday` uses, so two screens cannot mean
 * two different "today"s.
 *
 * `cells.shortage` counts the cells in scope whose on-hand is zero or negative: a cell row
 * exists only because a movement created it, so a zero cell is a DEPLETED cell — the
 * warning band the fourth KPI card prints («محدوده اخطار و کسری»), not a rounding artefact.
 */
export interface StockOverviewProjection {
  items: { total: number; active: number; stocked: number; registeredToday: number };
  cells: { total: number; holding: number; shortage: number };
  quantities: { onHand: string; reserved: string; blocked: string };
  /** Issue slips in scope — the caption under the reserved figure. */
  issues: { total: number };
}

/**
 * THE TRANSFERS SCREEN'S KPI STRIP — `GET /inventory/stock/transfers/overview`.
 *
 * EVERY FIGURE IS A COUNT, and that is the whole shape: no `Decimal(18,4)` leaves the datastore
 * here, so unlike `StockOverviewProjection` there is no string a caller could mistake for a
 * quantity and no conversion the service has to own.
 *
 * `thisMonth` / `lastMonth` are the current and previous UTC calendar months measured against
 * ONE clock reading; `draft` / `inTransit` / `received` / `cancelled` are the four lifecycle
 * statuses and therefore partition `total`. The screen decides which of them it prints and how;
 * this projection only promises each of them means exactly what its `status` says.
 */
export interface TransfersOverviewProjection {
  total: number;
  thisMonth: number;
  lastMonth: number;
  draft: number;
  inTransit: number;
  received: number;
  cancelled: number;
}

/**
 * THE LEDGER SCREEN'S KPI STRIP — `GET /inventory/stock/movements/overview`.
 *
 * TWO WINDOWS IN ONE PAYLOAD, and the split is the point: `today.*` describes the CURRENT UTC
 * day (with `yesterday` as the first card's trend baseline), while `ledger.*` describes the whole
 * append-only ledger. A card may therefore print «کل تراکنش‌های امروز» and the closing card may
 * state the ledger's own net without either re-deriving the other's window.
 *
 * THE QUANTITIES ARE STRINGS HERE and numbers on the wire: this file never leaves
 * `Decimal(18,4)`, so the service owns the one conversion. Every other figure is a COUNT and is
 * passed through untouched.
 */
export interface MovementsOverviewProjection {
  today: {
    total: number;
    yesterday: number;
    inboundQuantity: string;
    outboundQuantity: string;
    corrections: number;
    sourceWarehouses: number;
  };
  ledger: { entries: number; netQuantity: string };
}

/**
 * THE KINDS THIS LEDGER COUNTS AS A CORRECTION — one definition, read by the strip's fourth card
 * («اصلاحات و برگشت ثبت»). A reversal compensates a posted row; an adjustment and a count
 * variance are deliberate corrections of the count. All three change what the ledger already
 * claimed, which is exactly what that card measures. The kinds that merely record a flow
 * (receipts, issues, both transfer legs) are not corrections and are deliberately absent.
 */
const CORRECTION_KINDS: StockMovement['kind'][] = ['REVERSAL', 'ADJUSTMENT', 'COUNT_VARIANCE'];

/**
 * Phase W1: the ONLY file that may issue Prisma statements for the stock
 * ledger, balances, transfers, issues, adjustments and counts.
 *
 * THE TWO ATOMIC SHAPES EVERY POSTER USES
 * ---------------------------------------
 *   Decrement: `updateMany({ where: { ...key, onHand: { gte: qty } } })` — the
 *     guard is INSIDE the predicate, so a concurrent decrement that already
 *     consumed the quantity leaves `count === 0` and the service answers 409.
 *     There is no read-then-write race for an over-issue to slip through.
 *   Increment: `upsert` the balance cell (create-on-miss, add-on-hit) — the
 *     first posting into a cell and a concurrent posting cannot produce two
 *     rows because the cell's composite key is the primary key.
 *
 * Every writer takes an `InventoryTransactionHandle` minted by
 * `InventoryUnitOfWork` — a movement and its balance effect commit together or
 * not at all. The ledger (`inventory_stock_movements`) is INSERT-ONLY: no
 * `update`/`delete` method for it exists in this file by design, and a
 * correction is a REVERSAL row plus the opposite balance delta.
 */
@Injectable()
export class StockRepository {
  constructor(private readonly prisma: InventoryPrismaService) {}

  private client(tx?: InventoryTransactionHandle) {
    return tx ? unwrapInventoryTransaction(tx) : this.prisma;
  }

  // -------------------------------------------------------------------------
  // READS
  // -------------------------------------------------------------------------

  findMovement(tenantId: string, id: string, tx?: InventoryTransactionHandle) {
    return this.client(tx).stockMovement.findFirst({ where: { tenantId, id } });
  }

  listMovements(
    tenantId: string,
    filters: {
      itemId?: string;
      warehouseId?: string;
      kind?: string;
      sourceType?: string;
      sourceId?: string;
      search?: string;
      from?: string;
      to?: string;
    },
    page: number,
    pageSize: number
  ): Promise<{ items: StockMovement[]; total: number }> {
    const where: Prisma.StockMovementWhereInput = {
      tenantId,
      ...(filters.itemId ? { itemId: filters.itemId } : {}),
      ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
      ...(filters.kind ? { kind: filters.kind as StockMovement['kind'] } : {}),
      ...(filters.sourceType ? { sourceType: filters.sourceType } : {}),
      ...(filters.sourceId ? { sourceId: filters.sourceId } : {}),
      // The screen's search box. A movement has no text column of its own, so the predicate is
      // the ITEM relation's (`sku`/`name`) plus the opaque source pair — the same shape the
      // balance view's `balanceWhere` uses, applied to the other ledger.
      ...(filters.search
        ? {
            OR: [
              { sourceType: { contains: filters.search, mode: 'insensitive' } },
              { sourceId: { contains: filters.search, mode: 'insensitive' } },
              {
                item: {
                  OR: [
                    { sku: { contains: filters.search, mode: 'insensitive' } },
                    { name: { contains: filters.search, mode: 'insensitive' } },
                  ],
                },
              },
            ],
          }
        : {}),
      // The period chip. `postedAt` — never `createdAt` — because that is the column the ledger
      // orders by and the instant the row claims to have taken effect at.
      ...(filters.from || filters.to
        ? {
            postedAt: {
              ...(filters.from ? { gte: new Date(filters.from) } : {}),
              ...(filters.to ? { lte: new Date(filters.to) } : {}),
            },
          }
        : {}),
    };
    return Promise.all([
      this.prisma.stockMovement.findMany({
        where,
        orderBy: [{ postedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.stockMovement.count({ where }),
    ]).then(([items, total]) => ({ items, total }));
  }

  /**
   * THE BALANCE VIEW'S SCOPE, WRITTEN ONCE — `listBalances` (the table) and `overview`
   * (the KPI strip above it) both read it, so a strip can never report a different scope
   * than the rows under it. The `search` predicate is the RELATION's (`item.sku` / `item.name`),
   * so the database decides what matches and this process never loads items to filter them.
   */
  private balanceWhere(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string; search?: string }
  ): Prisma.StockBalanceWhereInput {
    return {
      tenantId,
      ...(filters.itemId ? { itemId: filters.itemId } : {}),
      ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
      ...(filters.search
        ? {
            item: {
              OR: [
                { sku: { contains: filters.search, mode: 'insensitive' } },
                { name: { contains: filters.search, mode: 'insensitive' } },
              ],
            },
          }
        : {}),
    };
  }

  listBalances(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string; search?: string },
    page: number,
    pageSize: number
  ): Promise<{ items: StockBalance[]; total: number }> {
    const where = this.balanceWhere(tenantId, filters);
    return Promise.all([
      this.prisma.stockBalance.findMany({
        where,
        orderBy: [{ warehouseId: 'asc' }, { itemId: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.stockBalance.count({ where }),
    ]).then(([items, total]) => ({ items, total }));
  }

  findBalance(
    tenantId: string,
    itemId: string,
    warehouseId: string,
    locationId: string,
    tx?: InventoryTransactionHandle
  ) {
    return this.client(tx).stockBalance.findUnique({
      where: {
        tenantId_itemId_warehouseId_locationId: {
          tenantId,
          itemId,
          warehouseId,
          locationId,
        },
      },
    });
  }

  /** Reconciliation: Σ ledger baseQuantity per balance cell, computed fresh. */
  async ledgerSums(
    tenantId: string,
    warehouseId?: string
  ): Promise<Array<{ itemId: string; warehouseId: string; locationId: string; sum: string }>> {
    const rows = await this.prisma.stockMovement.groupBy({
      by: ['itemId', 'warehouseId', 'locationId'],
      where: { tenantId, ...(warehouseId ? { warehouseId } : {}) },
      _sum: { baseQuantity: true },
    });
    return rows.map((r) => ({
      itemId: r.itemId,
      warehouseId: r.warehouseId,
      locationId: r.locationId,
      sum: r._sum.baseQuantity?.toString() ?? '0',
    }));
  }

  listAllBalances(tenantId: string, warehouseId?: string): Promise<StockBalance[]> {
    return this.prisma.stockBalance.findMany({
      where: { tenantId, ...(warehouseId ? { warehouseId } : {}) },
    });
  }

  // -------------------------------------------------------------------------
  // THE WAREHOUSE DASHBOARD AGGREGATE
  // -------------------------------------------------------------------------

  /**
   * THE DASHBOARD'S ONE READ — `GET /inventory/stats`, and the reason it exists.
   *
   * The redesigned warehouse dashboard renders six KPI cards, a distribution
   * donut and an alert card. Before this method it asked for six paginated LISTS
   * (warehouses, locations, items, movements, transfers, counts) and did the
   * arithmetic in the browser over whatever pages it had fetched — a page per
   * card, and a total only as true as its pagination. Every figure here is a
   * `count`, a `groupBy` or an aggregate the database answers over this tenant's
   * rows, so NO list is materialised and none is paged.
   *
   * WHAT EACH FIGURE COUNTS, STATED ONCE SO IT CANNOT DRIFT
   * ------------------------------------------------------
   *   warehouses.total / .active  Master rows, and the `ACTIVE` ones — the status
   *                               the warehouse service already refuses writes on.
   *   locations.total             Every storage-location row, all statuses.
   *   locations.occupied          The DISTINCT `locationId`s among balance cells
   *                               with `onHand > 0`. THE BLANK SENTINEL IS
   *                               INCLUDED ON PURPOSE: `locationId` is `""` for
   *                               warehouse-level stock (the schema's sentinel,
   *                               not NULL), that stock really is held somewhere,
   *                               and dropping the sentinel here would make this
   *                               KPI disagree with the reconciliation read, which
   *                               treats `""` as a cell of its own. The honest
   *                               consequence: `occupied` can EXCEED
   *                               `locations.total` for a tenant holding stock
   *                               with no location at all — that is the truth, not
   *                               a bug to paper over.
   *   items.total / .active        Master rows / `ACTIVE` master rows.
   *   items.stocked                `ACTIVE` AND `itemType = STOCKED` — exactly the
   *                               combination the service's `stockedItem` guard
   *                               lets onto a movement.
   *   movements.total              Every ledger row of the tenant, REVERSALS
   *                               INCLUDED: the ledger is the history, and hiding
   *                               compensating rows would make the count lie.
   *   movements.postedToday        `postedAt >= the start of the current UTC day`,
   *                               computed below. `postedAt` is the BUSINESS time
   *                               (the column the ledger reads order by), never
   *                               `createdAt`, and "today" means today in UTC —
   *                               the one definition the API and its clients can
   *                               both agree on.
   *   transfers.total/.inTransit   All / `DISPATCHED`. DISPATCHED is in transit by
   *     /.draft                    the schema's own definition: the source was
   *                                decremented and the destination is not yet
   *                                incremented. `RECEIVED` and `CANCELLED` are
   *                                terminal and in neither figure.
   *   counts.open / .posted        `OPEN` / `POSTED`. `CANCELLED` is in neither: it
   *                               is not outstanding work and not a result.
   *   alerts.stockedItemsWithoutStock
   *                               `ACTIVE` + `STOCKED` items with NO balance cell
   *                               holding anything. The `balances: { none: … }`
   *                               filter is the relation, so the item master is
   *                               the only table walked — no balance list is
   *                               pulled into memory to answer it.
   *   alerts.driftedCells          NOT ANSWERED HERE. Drift is Σ ledger versus the
   *                               stored projection, and re-deriving it would be a
   *                               second implementation of a rule the service
   *                               already owns: the service calls `reconcile` and
   *                               takes its `drifted.length`, so the alert card
   *                               and the reconciliation screen can never
   *                               disagree.
   *
   * The tenant predicate is the ONLY scope: this method takes the actor's
   * `tenantId` and never a caller-supplied filter, so its scope cannot be widened,
   * and every statement below carries it.
   */
  async stats(tenantId: string): Promise<StockStatsProjection> {
    // The boundary comes from the clock read in UTC, not from the server's local
    // midnight: an API whose "today" depends on where it is hosted is not a
    // definition. Computed once, so every figure below is measured against the
    // same instant.
    const now = new Date();
    const startOfUtcDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );

    const [
      warehousesTotal,
      warehousesActive,
      locationsTotal,
      occupiedLocations,
      itemsTotal,
      itemsActive,
      itemsStocked,
      stockedItemsWithoutStock,
      movementsTotal,
      movementsPostedToday,
      transfersTotal,
      transfersInTransit,
      transfersDraft,
      countsOpen,
      countsPosted,
      distribution,
    ] = await Promise.all([
      this.prisma.warehouse.count({ where: { tenantId } }),
      this.prisma.warehouse.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.storageLocation.count({ where: { tenantId } }),
      // Distinct `locationId`s that hold something, as ONE grouped statement —
      // the number of rows IS the answer, and nothing is read per cell.
      this.prisma.stockBalance.groupBy({
        by: ['locationId'],
        where: { tenantId, onHand: { gt: new Prisma.Decimal(0) } },
      }),
      this.prisma.inventoryItem.count({ where: { tenantId } }),
      this.prisma.inventoryItem.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.inventoryItem.count({
        where: { tenantId, status: 'ACTIVE', itemType: 'STOCKED' },
      }),
      this.prisma.inventoryItem.count({
        where: {
          tenantId,
          status: 'ACTIVE',
          itemType: 'STOCKED',
          // "No cell holds anything" is the RELATION's predicate, so the database
          // decides it; this process never pulls balances to filter them itself.
          balances: { none: { tenantId, onHand: { gt: new Prisma.Decimal(0) } } },
        },
      }),
      this.prisma.stockMovement.count({ where: { tenantId } }),
      this.prisma.stockMovement.count({
        where: { tenantId, postedAt: { gte: startOfUtcDay } },
      }),
      this.prisma.stockTransfer.count({ where: { tenantId, deletedAt: null } }),
      this.prisma.stockTransfer.count({
        where: { tenantId, status: 'DISPATCHED', deletedAt: null },
      }),
      this.prisma.stockTransfer.count({ where: { tenantId, status: 'DRAFT', deletedAt: null } }),
      this.prisma.stockCount.count({ where: { tenantId, status: 'OPEN', deletedAt: null } }),
      this.prisma.stockCount.count({ where: { tenantId, status: 'POSTED', deletedAt: null } }),
      this.distributionByWarehouse(tenantId),
    ]);
    return {
      warehouses: { total: warehousesTotal, active: warehousesActive },
      locations: { total: locationsTotal, occupied: occupiedLocations.length },
      items: { total: itemsTotal, active: itemsActive, stocked: itemsStocked },
      movements: { total: movementsTotal, postedToday: movementsPostedToday },
      transfers: {
        total: transfersTotal,
        inTransit: transfersInTransit,
        draft: transfersDraft,
      },
      counts: { open: countsOpen, posted: countsPosted },
      alerts: { stockedItemsWithoutStock },
      distribution,
    };
  }

  /**
   * THE STOCK SCREEN'S KPI STRIP — `GET /inventory/stock/overview`.
   *
   * ONE `Promise.all`, and every statement is a `count`, an `aggregate` or a `groupBy` —
   * nothing is read per cell, and no page of balances is pulled into memory to be added up
   * here or in the browser. The scope is `balanceWhere`, the SAME predicate `listBalances`
   * uses, so the four figures and the rows below them describe one view; `items.*` is the
   * tenant's item master and is deliberately NOT narrowed (see the projection's contract).
   *
   * `_sum` over an empty set answers `null`, not `0`: a tenant whose view holds no cell at
   * all gets the honest zero the caller prints, never a `NaN` on its way to a stylesheet.
   */
  async overview(
    tenantId: string,
    filters: { warehouseId?: string; search?: string }
  ): Promise<StockOverviewProjection> {
    const where = this.balanceWhere(tenantId, filters);
    // The boundary comes from the clock read in UTC — the one definition of "today" this
    // API has, the same one `stats` measures `movements.postedToday` against.
    const now = new Date();
    const startOfUtcDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );

    const [
      aggregate,
      holding,
      shortage,
      itemsTotal,
      itemsActive,
      itemsStocked,
      itemsRegisteredToday,
      issuesTotal,
    ] = await Promise.all([
      this.prisma.stockBalance.aggregate({
        where,
        _count: { _all: true },
        _sum: { onHand: true, reserved: true, blocked: true },
      }),
      this.prisma.stockBalance.count({
        // `where` already carries the tenant (`balanceWhere`), and the tenant is repeated
        // LITERALLY beside it: the isolation guard reads predicates for `tenantId` in the
        // clause itself, and a scope that only lives inside a spread is a scope a future
        // edit can drop without the guard noticing.
        where: { ...where, tenantId, onHand: { gt: new Prisma.Decimal(0) } },
      }),
      this.prisma.stockBalance.count({
        where: { ...where, tenantId, onHand: { lte: new Prisma.Decimal(0) } },
      }),
      this.prisma.inventoryItem.count({ where: { tenantId } }),
      this.prisma.inventoryItem.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.inventoryItem.count({
        where: { tenantId, status: 'ACTIVE', itemType: 'STOCKED' },
      }),
      this.prisma.inventoryItem.count({ where: { tenantId, createdAt: { gte: startOfUtcDay } } }),
      this.prisma.stockIssue.count({
        where: {
          tenantId,
          ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
        },
      }),
    ]);

    return {
      items: {
        total: itemsTotal,
        active: itemsActive,
        stocked: itemsStocked,
        registeredToday: itemsRegisteredToday,
      },
      cells: { total: aggregate._count._all, holding, shortage },
      quantities: {
        onHand: aggregate._sum.onHand?.toString() ?? '0',
        reserved: aggregate._sum.reserved?.toString() ?? '0',
        blocked: aggregate._sum.blocked?.toString() ?? '0',
      },
      issues: { total: issuesTotal },
    };
  }

  /**
   * THE LEDGER SCREEN'S KPI STRIP — `GET /inventory/stock/movements/overview`.
   *
   * FOUR FIGURES, ONE CLOCK READING. `today.*` is the CURRENT UTC day — the same boundary
   * `stats.movements.postedToday` and `overview.items.registeredToday` use, so three screens
   * cannot mean three different «امروز»s — and `yesterday` is the window immediately before it,
   * which is what the first card's trend is measured against (a trend with no baseline is a
   * claim the screen is not allowed to print).
   *
   * INBOUND AND OUTBOUND ARE TWO AGGREGATES OVER ONE COLUMN, not a grouping per kind: the ledger
   * stores SIGNED base quantities, so «چقدر وارد شد» is `_sum` over the positive rows and
   * «چقدر خارج شد» is `_sum` over the negative ones. `_sum` over an empty set answers `null`,
   * not `0` — the honest zero the caller prints, never a NaN on its way to a stylesheet.
   *
   * `corrections` counts the day's CORRECTION_KINDS rows; the fourth card divides it by
   * `today.total` from THIS SAME payload, so the «نرخ خطا» the screen prints is a ratio of two
   * server figures rather than an estimate. `sourceWarehouses` is a `groupBy` on the warehouse
   * key over the day's outbound rows — one bounded statement that answers how many warehouses
   * SENT something, never a page of rows pulled in to be counted here.
   *
   * `ledger.*` is the WHOLE ledger with no window: its entry count and its net Σ `baseQuantity`.
   * The net is the invariant this screen can genuinely check — the balance projection is the
   * ledger's own Σ — which is why the closing card is allowed to print it.
   */
  async movementsOverview(tenantId: string): Promise<MovementsOverviewProjection> {
    const now = new Date();
    const startOfToday = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    );
    const startOfYesterday = new Date(startOfToday.getTime() - 24 * 60 * 60 * 1000);
    const zero = new Prisma.Decimal(0);

    const [total, yesterday, inbound, outbound, corrections, outboundByWarehouse, entries, net] =
      await Promise.all([
        this.prisma.stockMovement.count({
          where: { tenantId, postedAt: { gte: startOfToday } },
        }),
        this.prisma.stockMovement.count({
          where: { tenantId, postedAt: { gte: startOfYesterday, lt: startOfToday } },
        }),
        this.prisma.stockMovement.aggregate({
          where: { tenantId, postedAt: { gte: startOfToday }, baseQuantity: { gt: zero } },
          _sum: { baseQuantity: true },
        }),
        this.prisma.stockMovement.aggregate({
          where: { tenantId, postedAt: { gte: startOfToday }, baseQuantity: { lt: zero } },
          _sum: { baseQuantity: true },
        }),
        this.prisma.stockMovement.count({
          where: { tenantId, postedAt: { gte: startOfToday }, kind: { in: CORRECTION_KINDS } },
        }),
        this.prisma.stockMovement.groupBy({
          by: ['warehouseId'],
          where: { tenantId, postedAt: { gte: startOfToday }, baseQuantity: { lt: zero } },
        }),
        this.prisma.stockMovement.count({ where: { tenantId } }),
        this.prisma.stockMovement.aggregate({ where: { tenantId }, _sum: { baseQuantity: true } }),
      ]);

    return {
      today: {
        total,
        yesterday,
        inboundQuantity: inbound._sum.baseQuantity?.toString() ?? '0',
        outboundQuantity: outbound._sum.baseQuantity?.toString() ?? '0',
        corrections,
        sourceWarehouses: outboundByWarehouse.length,
      },
      ledger: {
        entries,
        netQuantity: net._sum.baseQuantity?.toString() ?? '0',
      },
    };
  }

  /**
   * Σ onHand PER WAREHOUSE over POSITIVE cells only — the donut's slices. Two
   * statements, and both are bounded: the grouping answers at most one row per
   * warehouse, and the master read asks for exactly the warehouses that grouping
   * named, never the whole table. A warehouse all of whose cells are zero or
   * negative contributes no slice (it holds nothing to be a share OF), and the
   * ordering by `onHand` plus the `share` ratio belong to the service.
   */
  private async distributionByWarehouse(tenantId: string): Promise<StockStatsWarehouseCell[]> {
    const sums = await this.prisma.stockBalance.groupBy({
      by: ['warehouseId'],
      where: { tenantId, onHand: { gt: new Prisma.Decimal(0) } },
      _sum: { onHand: true },
    });
    // Nothing holds anything: answer with no slices rather than issuing a read
    // whose `id: { in: [] }` predicate could only return nothing.
    if (sums.length === 0) return [];

    const warehouses = await this.prisma.warehouse.findMany({
      where: { tenantId, id: { in: sums.map((row) => row.warehouseId) } },
      select: { id: true, code: true, name: true },
    });
    const byId = new Map(warehouses.map((warehouse) => [warehouse.id, warehouse]));

    return (
      sums
        .map((row) => {
          const warehouse = byId.get(row.warehouseId);
          // The composite `(tenantId, warehouseId)` foreign key makes a missing
          // master row impossible; a group without one is DROPPED rather than given
          // an invented code, because "$warehouseId holds this much" is a claim this
          // read cannot support.
          if (!warehouse) return null;
          return {
            warehouseId: row.warehouseId,
            code: warehouse.code,
            name: warehouse.name,
            onHand: row._sum.onHand?.toString() ?? '0',
          };
        })
        .filter((cell): cell is StockStatsWarehouseCell => cell !== null)
        // Deterministic by id; the service re-orders by weight for the donut.
        .sort((left, right) => left.warehouseId.localeCompare(right.warehouseId))
    );
  }

  // -------------------------------------------------------------------------
  // THE LEDGER — insert-only
  // -------------------------------------------------------------------------

  /**
   * Appends ONE ledger row. The `(tenantId, sourceType, sourceId, kind)` unique
   * index makes a retried post a P2002 the service translates to 409 — the
   * second identical call can never produce a second movement.
   */
  appendMovement(
    tx: InventoryTransactionHandle | undefined,
    data: {
      tenantId: string;
      kind: StockMovement['kind'];
      itemId: string;
      warehouseId: string;
      locationId: string;
      quantity: string;
      unit: string;
      baseQuantity: string;
      lotNumber?: string | null;
      serialNumber?: string | null;
      expiryDate?: Date | null;
      sourceType: string;
      sourceId: string;
      reversesMovementId?: string | null;
      note?: string | null;
      recordedByUserId: string | null;
    }
  ): Promise<StockMovement> {
    return this.client(tx).stockMovement.create({
      data: {
        tenantId: data.tenantId,
        kind: data.kind,
        itemId: data.itemId,
        warehouseId: data.warehouseId,
        locationId: data.locationId,
        quantity: data.quantity,
        unit: data.unit,
        baseQuantity: data.baseQuantity,
        lotNumber: data.lotNumber ?? null,
        serialNumber: data.serialNumber ?? null,
        expiryDate: data.expiryDate ?? null,
        sourceType: data.sourceType,
        sourceId: data.sourceId,
        reversesMovementId: data.reversesMovementId ?? null,
        note: data.note ?? null,
        recordedByUserId: data.recordedByUserId ?? 'system',
      },
    });
  }

  /** +delta baseQuantity onto a balance cell (upsert). Inside tx. */
  addToBalance(
    tx: InventoryTransactionHandle,
    cell: { tenantId: string; itemId: string; warehouseId: string; locationId: string },
    delta: string
  ): Promise<StockBalance> {
    return this.client(tx).stockBalance.upsert({
      where: {
        tenantId_itemId_warehouseId_locationId: cell,
      },
      create: {
        ...cell,
        onHand: delta,
        reserved: '0',
        blocked: '0',
      },
      update: { onHand: { increment: new Prisma.Decimal(delta) } },
    });
  }

  /**
   * −delta from a balance cell, GUARDED: `onHand >= delta` lives inside the
   * update predicate. Returns the number of rows updated — `0` means the
   * available stock was not there (or a concurrent decrement won) and the
   * caller must refuse with 409.
   */
  subtractFromBalance(
    tx: InventoryTransactionHandle,
    cell: { tenantId: string; itemId: string; warehouseId: string; locationId: string },
    delta: string
  ) {
    return this.client(tx).stockBalance.updateMany({
      where: {
        tenantId: cell.tenantId,
        itemId: cell.itemId,
        warehouseId: cell.warehouseId,
        locationId: cell.locationId,
        onHand: { gte: new Prisma.Decimal(delta) },
      },
      data: { onHand: { decrement: new Prisma.Decimal(delta) } },
    });
  }

  /** −delta from a balance cell's BLOCKED quantity, guarded the same way. */
  subtractBlockedFromBalance(
    tx: InventoryTransactionHandle,
    cell: { tenantId: string; itemId: string; warehouseId: string; locationId: string },
    delta: string
  ) {
    return this.client(tx).stockBalance.updateMany({
      where: {
        tenantId: cell.tenantId,
        itemId: cell.itemId,
        warehouseId: cell.warehouseId,
        locationId: cell.locationId,
        blocked: { gte: new Prisma.Decimal(delta) },
      },
      data: { blocked: { decrement: new Prisma.Decimal(delta) } },
    });
  }

  // -------------------------------------------------------------------------
  // TRANSFERS
  // -------------------------------------------------------------------------

  createTransfer(
    tenantId: string,
    data: {
      itemId: string;
      quantity: string;
      unit: string;
      baseQuantity: string;
      lotNumber?: string | null;
      serialNumber?: string | null;
      fromWarehouseId: string;
      fromLocationId: string;
      toWarehouseId: string;
      toLocationId: string;
      note?: string | null;
      createdByUserId: string | null;
    }
  ): Promise<StockTransfer> {
    return this.prisma.stockTransfer.create({
      data: {
        tenantId,
        itemId: data.itemId,
        quantity: data.quantity,
        unit: data.unit,
        baseQuantity: data.baseQuantity,
        lotNumber: data.lotNumber ?? null,
        serialNumber: data.serialNumber ?? null,
        fromWarehouseId: data.fromWarehouseId,
        fromLocationId: data.fromLocationId,
        toWarehouseId: data.toWarehouseId,
        toLocationId: data.toLocationId,
        note: data.note ?? null,
        createdByUserId: data.createdByUserId ?? 'system',
      },
    });
  }

  findTransfer(tenantId: string, id: string, tx?: InventoryTransactionHandle) {
    return this.client(tx).stockTransfer.findFirst({
      where: { tenantId, id, deletedAt: null },
    });
  }

  listTransfers(
    tenantId: string,
    filters: { status?: string; warehouseId?: string },
    page: number,
    pageSize: number
  ): Promise<{ items: StockTransfer[]; total: number }> {
    const where: Prisma.StockTransferWhereInput = {
      tenantId,
      deletedAt: null,
      ...(filters.status ? { status: filters.status as StockTransfer['status'] } : {}),
      ...(filters.warehouseId
        ? {
            OR: [{ fromWarehouseId: filters.warehouseId }, { toWarehouseId: filters.warehouseId }],
          }
        : {}),
    };
    return Promise.all([
      this.prisma.stockTransfer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.stockTransfer.count({ where }),
    ]).then(([items, total]) => ({ items, total }));
  }

  softDeleteTransfer(tenantId: string, id: string, deletedByUserId: string | null) {
    return this.prisma.stockTransfer.updateMany({
      where: { tenantId, id, status: 'DRAFT', deletedAt: null },
      data: { deletedAt: new Date(), deletedByUserId },
    });
  }

  /**
   * Orphan scan for the central-Trash reconciliation sweep: every still-trashed
   * DRAFT row the module owns. The caller diffs against TrashItem and
   * re-registers whatever the original cross-database write lost.
   */
  listTrashedTransfers(limit: number) {
    return this.prisma.stockTransfer.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: 'asc' },
      take: limit,
      select: {
        id: true,
        tenantId: true,
        deletedByUserId: true,
        itemId: true,
        item: { select: { name: true } },
      },
    });
  }

  restoreTrashedTransfer(tenantId: string, id: string) {
    return this.prisma.stockTransfer.updateMany({
      where: { tenantId, id, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
  }

  findTrashedTransfer(tenantId: string, id: string) {
    return this.prisma.stockTransfer.findFirst({
      where: { tenantId, id, deletedAt: { not: null } },
      include: {
        item: { select: { name: true } },
        fromWarehouse: { select: { name: true } },
        toWarehouse: { select: { name: true } },
      },
    });
  }

  /**
   * THE TRANSFERS SCREEN'S KPI STRIP — `GET /inventory/stock/transfers/overview`.
   *
   * WHY A SECOND TRANSFER AGGREGATE INSTEAD OF REUSING `stats`. `stats` does count transfers,
   * but its contract is the DASHBOARD's: three tenant-wide figures, no filters, and no room to
   * grow a caption per screen. This read answers the FOUR captions the transfer screen prints
   * («کل انتقالات ماه جاری», «اقلام در حال ترانزیت», «پیشنویس‌های معلق ارسال», «تحویل موفق»)
   * from the SAME table with the SAME predicate shape (`tenantId` + `status`), so the dashboard
   * and the transfers screen cannot come to disagree about what «در راه» counts.
   *
   * THE FOUR STATUS FIGURES ARE A PARTITION OF `total` — DRAFT + DISPATCHED + RECEIVED +
   * CANCELLED — which is what makes the strip's captions checkable against each other instead
   * of four independent opinions that could silently stop adding up.
   *
   * THE MONTH BOUNDARIES ARE UTC, for the reason `stats` documents: a month that begins at the
   * host's midnight is not a definition. `thisMonth` and `lastMonth` are two windows of ONE
   * calendar, computed from ONE clock reading, so a request that arrives near a month boundary
   * cannot count a row in both windows or in neither. `lastMonth` is not decoration: it is what
   * the first card's trend caption is measured against, and a trend with no baseline is a claim
   * the screen is not allowed to print.
   */
  async transfersOverview(tenantId: string): Promise<TransfersOverviewProjection> {
    const now = new Date();
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const startOfPreviousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));

    const [total, thisMonth, lastMonth, draft, inTransit, received, cancelled] = await Promise.all([
      this.prisma.stockTransfer.count({ where: { tenantId, deletedAt: null } }),
      this.prisma.stockTransfer.count({
        where: { tenantId, deletedAt: null, createdAt: { gte: startOfMonth } },
      }),
      this.prisma.stockTransfer.count({
        where: {
          tenantId,
          deletedAt: null,
          createdAt: { gte: startOfPreviousMonth, lt: startOfMonth },
        },
      }),
      this.prisma.stockTransfer.count({ where: { tenantId, status: 'DRAFT', deletedAt: null } }),
      this.prisma.stockTransfer.count({
        where: { tenantId, status: 'DISPATCHED', deletedAt: null },
      }),
      this.prisma.stockTransfer.count({
        where: { tenantId, status: 'RECEIVED', deletedAt: null },
      }),
      this.prisma.stockTransfer.count({
        where: { tenantId, status: 'CANCELLED', deletedAt: null },
      }),
    ]);

    return { total, thisMonth, lastMonth, draft, inTransit, received, cancelled };
  }

  /** A lifecycle write is guarded: `status` in the predicate makes the
   * transition atomic — a stale/duplicate act sees `count === 0`, not a flip. */
  setTransferStatus(
    tx: InventoryTransactionHandle,
    tenantId: string,
    id: string,
    expected: StockTransfer['status'],
    data: {
      status: StockTransfer['status'];
      dispatchedByUserId?: string | null;
      dispatchedAt?: Date;
      receivedByUserId?: string | null;
      receivedAt?: Date;
      cancelledAt?: Date;
    }
  ) {
    return this.client(tx).stockTransfer.updateMany({
      where: { tenantId, id, status: expected },
      data,
    });
  }

  // -------------------------------------------------------------------------
  // ISSUES / ADJUSTMENTS
  // -------------------------------------------------------------------------

  createIssue(
    tenantId: string,
    data: {
      itemId: string;
      warehouseId: string;
      locationId: string;
      quantity: string;
      unit: string;
      baseQuantity: string;
      issuedTo: string;
      lotNumber?: string | null;
      serialNumber?: string | null;
      note?: string | null;
      movementId?: string | null;
      createdByUserId: string | null;
    },
    tx?: InventoryTransactionHandle
  ): Promise<StockIssue> {
    return this.client(tx).stockIssue.create({
      data: {
        tenantId,
        itemId: data.itemId,
        warehouseId: data.warehouseId,
        locationId: data.locationId,
        quantity: data.quantity,
        unit: data.unit,
        baseQuantity: data.baseQuantity,
        issuedTo: data.issuedTo,
        lotNumber: data.lotNumber ?? null,
        serialNumber: data.serialNumber ?? null,
        note: data.note ?? null,
        movementId: data.movementId ?? null,
        createdByUserId: data.createdByUserId ?? 'system',
      },
    });
  }

  /** The issue row's link back to its ledger row, inside the same tx. */
  linkIssueMovement(
    tx: InventoryTransactionHandle | undefined,
    tenantId: string,
    issueId: string,
    movementId: string
  ) {
    return this.client(tx).stockIssue.updateMany({
      where: { tenantId, id: issueId },
      data: { movementId },
    });
  }

  linkAdjustmentMovement(
    tx: InventoryTransactionHandle | undefined,
    tenantId: string,
    adjustmentId: string,
    movementId: string
  ) {
    return this.client(tx).stockAdjustment.updateMany({
      where: { tenantId, id: adjustmentId },
      data: { movementId },
    });
  }

  listIssues(
    tenantId: string,
    filters: { warehouseId?: string },
    page: number,
    pageSize: number
  ): Promise<{ items: StockIssue[]; total: number }> {
    const where: Prisma.StockIssueWhereInput = {
      tenantId,
      ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
    };
    return Promise.all([
      this.prisma.stockIssue.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.stockIssue.count({ where }),
    ]).then(([items, total]) => ({ items, total }));
  }

  createAdjustment(
    tenantId: string,
    data: {
      itemId: string;
      warehouseId: string;
      locationId: string;
      quantity: string;
      unit: string;
      baseQuantity: string;
      reason: StockAdjustment['reason'];
      note?: string | null;
      lotNumber?: string | null;
      serialNumber?: string | null;
      movementId?: string | null;
      createdByUserId: string | null;
    },
    tx?: InventoryTransactionHandle
  ): Promise<StockAdjustment> {
    return this.client(tx).stockAdjustment.create({
      data: {
        tenantId,
        itemId: data.itemId,
        warehouseId: data.warehouseId,
        locationId: data.locationId,
        quantity: data.quantity,
        unit: data.unit,
        baseQuantity: data.baseQuantity,
        reason: data.reason,
        note: data.note ?? null,
        lotNumber: data.lotNumber ?? null,
        serialNumber: data.serialNumber ?? null,
        movementId: data.movementId ?? null,
        createdByUserId: data.createdByUserId ?? 'system',
      },
    });
  }

  listAdjustments(
    tenantId: string,
    filters: { warehouseId?: string },
    page: number,
    pageSize: number
  ): Promise<{ items: StockAdjustment[]; total: number }> {
    const where: Prisma.StockAdjustmentWhereInput = {
      tenantId,
      ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
    };
    return Promise.all([
      this.prisma.stockAdjustment.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.stockAdjustment.count({ where }),
    ]).then(([items, total]) => ({ items, total }));
  }

  // -------------------------------------------------------------------------
  // STOCK COUNTS
  // -------------------------------------------------------------------------

  createCount(
    tenantId: string,
    data: {
      warehouseId: string;
      note?: string | null;
      createdByUserId: string | null;
      lines: Array<{
        itemId: string;
        locationId: string;
        expectedQty: string;
      }>;
    }
  ) {
    return this.prisma.stockCount.create({
      data: {
        tenantId,
        warehouseId: data.warehouseId,
        note: data.note ?? null,
        createdByUserId: data.createdByUserId ?? 'system',
        lines: {
          create: data.lines.map((line) => ({
            // tenantId comes from the parent relation, not the nested payload —
            // the same rule the payment-plan repository hit earlier.
            itemId: line.itemId,
            locationId: line.locationId,
            expectedQty: line.expectedQty,
          })),
        },
      },
      include: { lines: { include: { item: true } } },
    });
  }

  findCount(tenantId: string, id: string, tx?: InventoryTransactionHandle) {
    return this.client(tx).stockCount.findFirst({
      where: { tenantId, id, deletedAt: null },
      include: { lines: { include: { item: true } } },
    });
  }

  softDeleteCount(tenantId: string, id: string, deletedByUserId: string | null) {
    return this.prisma.stockCount.updateMany({
      where: { tenantId, id, status: 'OPEN', deletedAt: null },
      data: { deletedAt: new Date(), deletedByUserId },
    });
  }

  restoreTrashedCount(tenantId: string, id: string) {
    return this.prisma.stockCount.updateMany({
      where: { tenantId, id, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
  }

  findTrashedCount(tenantId: string, id: string) {
    return this.prisma.stockCount.findFirst({
      where: { tenantId, id, deletedAt: { not: null } },
      include: {
        warehouse: { select: { name: true } },
        _count: { select: { lines: true } },
      },
    });
  }

  /** Orphan scan for the central-Trash reconcile sweep (still-trashed rows only). */
  listTrashedCounts(limit: number) {
    return this.prisma.stockCount.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: 'asc' },
      take: limit,
      select: {
        id: true,
        tenantId: true,
        deletedByUserId: true,
        warehouse: { select: { name: true } },
      },
    });
  }

  /**
   * A LIST ROW IS A COUNT HEADER, NOT A COUNT — see `StockCountListRow`.
   */
  listCounts(
    tenantId: string,
    filters: { warehouseId?: string; status?: string; search?: string },
    page: number,
    pageSize: number
  ): Promise<{ items: StockCountListRow[]; total: number }> {
    const search = filters.search?.trim();
    const where: Prisma.StockCountWhereInput = {
      tenantId,
      deletedAt: null,
      ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
      ...(filters.status ? { status: filters.status as StockCount['status'] } : {}),
      // THE SEARCH BOX'S SURFACE: the session id, its note, and the warehouse's
      // code/name — the same columns the table renders, so a term that matches
      // nothing visible can never match a row either.
      ...(search
        ? {
            OR: [
              { id: { contains: search, mode: 'insensitive' } },
              { note: { contains: search, mode: 'insensitive' } },
              { warehouse: { code: { contains: search, mode: 'insensitive' } } },
              { warehouse: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    return Promise.all([
      this.prisma.stockCount.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        // THE LIST SHIPS HEADERS, NOT LINES. A count holds one line per counted
        // cell and nothing bounds that, so the page carries the line COUNT
        // (`_count.lines` → `lineCount`) and `findCount` stays the ONLY read
        // that includes the lines themselves. The web client mirrors the split:
        // its list interface (`InventoryCountSummary`) has `lineCount`, its
        // detail interface has `lines`, and a list row can never reach code
        // that reads `lines`.
        //
        // THE ONE DELIBERATE EXCEPTION: two scalar flags per line — `countedQty`
        // and `variance`, never the line row itself — so the «نرخ مغایرت» column
        // can be computed for the whole page without N+1 detail reads. The
        // projection is stripped before the row leaves this method; what the
        // caller receives is still a header plus three integers.
        include: {
          _count: { select: { lines: true } },
          lines: { select: { countedQty: true, variance: true } },
        },
      }),
      this.prisma.stockCount.count({ where }),
    ]).then(([rows, total]) => ({
      items: rows.map(({ _count, lines, ...count }) => ({
        ...count,
        lineCount: _count.lines,
        countedLines: lines.filter((l) => l.countedQty !== null).length,
        varianceLines: lines.filter((l) => l.variance !== null && !l.variance.isZero()).length,
      })),
      total,
    }));
  }

  /**
   * THE COUNTS SCREEN'S KPI STRIP — the raw projections behind
   * `GET /inventory/stock/stock-counts/overview`.
   *
   * EVERY FIGURE IS THE DATASTORE'S OWN ANSWER: `grouped` is a `groupBy` over the
   * session lifecycle (its four counts always partition `total`, so the strip
   * stays checkable against itself); the three variance counts and the Σ are
   * `count`/`aggregate` statements scoped to lines of POSTED sessions — an OPEN
   * session's pending entries are not yet facts the strip may claim. `lastPosted`
   * carries its warehouse because the «آخرین دور کامل انبارگردانی» card prints
   * the place, not just the date.
   */
  async countsOverview(tenantId: string) {
    const [grouped, matched, surplus, shortage, sum, lastPosted] = await Promise.all([
      this.prisma.stockCount.groupBy({
        by: ['status'],
        where: { tenantId, deletedAt: null },
        _count: { _all: true },
      }),
      this.prisma.stockCountLine.count({
        where: { tenantId, count: { status: 'POSTED' }, variance: 0 },
      }),
      this.prisma.stockCountLine.count({
        where: { tenantId, count: { status: 'POSTED' }, variance: { gt: 0 } },
      }),
      this.prisma.stockCountLine.count({
        where: { tenantId, count: { status: 'POSTED' }, variance: { lt: 0 } },
      }),
      this.prisma.stockCountLine.aggregate({
        where: { tenantId, count: { status: 'POSTED' } },
        _sum: { variance: true },
      }),
      this.prisma.stockCount.findFirst({
        where: { tenantId, status: 'POSTED', deletedAt: null },
        orderBy: { postedAt: 'desc' },
        include: { warehouse: { select: { id: true, code: true, name: true } } },
      }),
    ]);
    return { grouped, matched, surplus, shortage, netVariance: sum._sum.variance, lastPosted };
  }

  enterCounted(
    tx: InventoryTransactionHandle | undefined,
    tenantId: string,
    countId: string,
    lineId: string,
    countedQty: string,
    variance: string
  ) {
    return this.client(tx).stockCountLine.updateMany({
      where: { tenantId, countId, id: lineId, countedQty: null },
      data: { countedQty, variance },
    });
  }

  markCountLinePosted(
    tx: InventoryTransactionHandle,
    tenantId: string,
    lineId: string,
    movementId: string | null
  ) {
    return this.client(tx).stockCountLine.updateMany({
      where: { tenantId, id: lineId },
      data: { movementId },
    });
  }

  setCountStatus(
    tx: InventoryTransactionHandle | undefined,
    tenantId: string,
    id: string,
    expected: StockCount['status'],
    data: { status: StockCount['status']; postedByUserId?: string | null; postedAt?: Date }
  ) {
    return this.client(tx).stockCount.updateMany({
      where: { tenantId, id, status: expected },
      data,
    });
  }
}
