import type {
  StockRepository,
  MovementsOverviewProjection,
  StockOverviewProjection,
  StockStatsProjection,
  StockStatsWarehouseCell,
  TransfersOverviewProjection,
} from './stock.repository';
import type { ItemRepository } from '../item/item.repository';

/**
 * Phase W1: the row types the service speaks, DERIVED from the repository
 * method signatures rather than re-declared — a mirror can never drift from
 * the generated client when it is computed from the repository's own return
 * types, and the service still never imports the generated client.
 */

export type StockMovement = NonNullable<Awaited<ReturnType<StockRepository['findMovement']>>>;
export type StockTransfer = NonNullable<Awaited<ReturnType<StockRepository['findTransfer']>>>;
export type StockIssue = Awaited<ReturnType<StockRepository['listIssues']>>['items'][number];
export type StockAdjustment = Awaited<ReturnType<StockRepository['listAdjustments']>>['items'][number];
export type StockCount = NonNullable<Awaited<ReturnType<StockRepository['findCount']>>>;
export type InventoryItem = NonNullable<Awaited<ReturnType<ItemRepository['findById']>>>;

/**
 * THE DASHBOARD'S WIRE SHAPE — what `GET /inventory/stats` answers.
 *
 * DERIVED from the repository's projection rather than re-declared, the same rule
 * as every alias above: a mirror written by hand drifts from the query it mirrors.
 * The two differences are DELIBERATE and are exactly the two figures the service,
 * not the datastore, is the owner of:
 *
 *   alerts.driftedCells
 *     ADDED. The repository cannot answer drift — Σ ledger versus the stored
 *     projection is `reconcile`'s rule, and the service reuses that one
 *     implementation instead of standing up a second one.
 *   distribution[].onHand / .share
 *     REPLACED. The repository speaks `Decimal(18,4)` strings because that is what
 *     the column holds; the wire speaks numbers because that is what a chart
 *     computes with, and `share` — this slice's fraction of Σ — is arithmetic the
 *     service performs on the way out, never a stored ratio.
 */
export type StockStats = Omit<StockStatsProjection, 'alerts' | 'distribution'> & {
  alerts: StockStatsProjection['alerts'] & { driftedCells: number };
  distribution: Array<
    Omit<StockStatsWarehouseCell, 'onHand'> & { onHand: number; share: number }
  >;
};

/**
 * THE STOCK SCREEN'S KPI STRIP — what `GET /inventory/stock/overview` answers.
 *
 * DERIVED from the repository's projection, the same rule as every alias above, with ONE
 * deliberate difference: `quantities` leaves this boundary as NUMBERS. The repository reads
 * `Decimal(18,4)` columns and says so in strings; a chart, a formatter and a percentage
 * cannot compute with a string, and a client that parsed one would be re-implementing the
 * storage format. `available` is ADDED — it is not a column and not a stored projection; it
 * is the service's `onHand − reserved − blocked` rule, computed with the same helpers the
 * per-row contract uses so the strip and the table cannot define it twice.
 */
export type StockOverview = Omit<StockOverviewProjection, 'quantities'> & {
  quantities: { onHand: number; reserved: number; blocked: number; available: number };
};

/**
 * THE TRANSFERS SCREEN'S KPI STRIP — what `GET /inventory/stock/transfers/overview` answers.
 *
 * DERIVED from the repository's projection, the same rule as every alias above. Unlike
 * `StockOverview` there is NOTHING TO REPLACE on the way out: every figure is a count, so the
 * datastore's answer IS the wire's answer and the service merely passes it through. Writing a
 * second identical shape here would be a mirror that can only ever drift.
 */
export type TransfersOverview = TransfersOverviewProjection;

/**
 * THE LEDGER SCREEN'S KPI STRIP — what `GET /inventory/stock/movements/overview` answers.
 *
 * DERIVED from the repository's projection, the same rule as every alias above, with ONE
 * deliberate difference: the three Σ figures (`today.inboundQuantity`, `today.outboundQuantity`,
 * `ledger.netQuantity`) leave this boundary as NUMBERS. The repository reads `Decimal(18,4)`
 * columns and says so in strings; a formatter and a percentage cannot compute with a string, and
 * a client that parsed one would be re-implementing the storage format. Every remaining figure is
 * a count the datastore took, passed through untouched.
 */
export type MovementsOverview = Omit<MovementsOverviewProjection, 'today' | 'ledger'> & {
  today: Omit<
    MovementsOverviewProjection['today'],
    'inboundQuantity' | 'outboundQuantity'
  > & { inboundQuantity: number; outboundQuantity: number };
  ledger: Omit<MovementsOverviewProjection['ledger'], 'netQuantity'> & {
    netQuantity: number;
  };
};
