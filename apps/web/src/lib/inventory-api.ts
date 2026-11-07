import { coreDelete, coreGet, corePatch, corePost } from './core-http';

/**
 * Phase W1-UI: the Inventory (انبار) client for apps/web.
 *
 * MIRRORS THE BACKEND CONTRACT EXACTLY — each method was verified against its
 * controller, DTO and service under `apps/api/src/modules/inventory/` before it
 * was written:
 *
 *   WAREHOUSES  (warehouse.controller.ts)
 *     GET   /inventory/warehouses?search&status&page&pageSize
 *     POST  /inventory/warehouses
 *     GET   /inventory/warehouses/:id
 *     PATCH /inventory/warehouses/:id
 *     POST  /inventory/warehouses/:id/{activate,deactivate}
 *     GET   /inventory/warehouses/:id/locations
 *     POST  /inventory/warehouses/:id/locations
 *     PATCH /inventory/warehouses/:warehouseId/locations/:id
 *
 *   ITEMS       (item.controller.ts)
 *     GET   /inventory/items?search&itemType&activeOnly&page&pageSize
 *     POST  /inventory/items
 *     GET   /inventory/items/:id
 *     PATCH /inventory/items/:id
 *     POST  /inventory/items/:id/{activate,deactivate}
 *     POST  /inventory/items/:id/units
 *
 *   STOCK       (stock.controller.ts)
 *     GET   /inventory/stats
 *     GET   /inventory/stock/balances?itemId&warehouseId&search&page&pageSize
 *     GET   /inventory/stock/movements?itemId&warehouseId&kind&sourceType&sourceId&page&pageSize
 *     GET   /inventory/stock/reconciliation?warehouseId
 *     POST  /inventory/stock/receipts
 *     GET/POST /inventory/stock/issues
 *     GET/POST /inventory/stock/adjustments
 *     POST  /inventory/stock/movements/:id/reverse
 *
 *   TRANSFERS
 *     GET/POST /inventory/transfers
 *     GET   /inventory/transfers/:id
 *     POST  /inventory/transfers/:id/{dispatch,receive,cancel}
 *
 *   COUNTS
 *     GET/POST /inventory/stock-counts
 *     GET   /inventory/stock-counts/:id
 *     POST  /inventory/stock-counts/:id/lines/:lineId/count
 *     POST  /inventory/stock-counts/:id/post
 *
 * WHAT IS DELIBERATELY ABSENT, AND WHY
 * ------------------------------------
 *  * NO `tenantId` ANYWHERE — `resolveInventoryActor` derives it server-side and
 *    the global ValidationPipe refuses one (`forbidNonWhitelisted`).
 *  * NO PATCH/PUT/DELETE on the ledger — movements are append-only and
 *    compensation is its own POST (`movements/:id/reverse`).
 *  * NO balance write — `onHand`/`reserved`/`blocked` are server-derived; the
 *    only inputs are postings and counts.
 */

export const INVENTORY_DEFAULT_PAGE_SIZE = 50;
export const INVENTORY_MAX_PAGE_SIZE = 200;

// ---------------------------------------------------------------------------
// TYPES — verbatim mirrors of the schema enums and row shapes the API returns
// ---------------------------------------------------------------------------

export type InventoryWarehouseStatus = 'ACTIVE' | 'INACTIVE';
export type InventoryItemType = 'STOCKED' | 'NON_STOCKED' | 'SERVICE';
export type InventoryTrackingMode = 'NONE' | 'LOT' | 'SERIAL';
export type InventoryMovementKind =
  | 'RECEIPT'
  | 'ISSUE'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'RETURN_TO_STOCK'
  | 'SUPPLIER_RETURN'
  | 'ADJUSTMENT'
  | 'COUNT_VARIANCE'
  | 'REVERSAL';
export type InventoryTransferStatus = 'DRAFT' | 'DISPATCHED' | 'RECEIVED' | 'CANCELLED';
export type InventoryAdjustmentReason =
  'DAMAGE' | 'EXPIRY' | 'LOSS' | 'FOUND' | 'CORRECTION' | 'OPENING_BALANCE';
export type InventoryCountStatus = 'OPEN' | 'POSTED' | 'CANCELLED';

export const INVENTORY_MOVEMENT_KINDS: readonly InventoryMovementKind[] = [
  'RECEIPT',
  'ISSUE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'RETURN_TO_STOCK',
  'SUPPLIER_RETURN',
  'ADJUSTMENT',
  'COUNT_VARIANCE',
  'REVERSAL',
];

export const INVENTORY_ITEM_TYPES: readonly InventoryItemType[] = [
  'STOCKED',
  'NON_STOCKED',
  'SERVICE',
];

export const INVENTORY_ADJUSTMENT_REASONS: readonly InventoryAdjustmentReason[] = [
  'DAMAGE',
  'EXPIRY',
  'LOSS',
  'FOUND',
  'CORRECTION',
  'OPENING_BALANCE',
];

export interface InventoryWarehouse {
  id: string;
  code: string;
  name: string;
  description: string | null;
  address: string | null;
  status: InventoryWarehouseStatus;
  createdAt: string;
  updatedAt: string;
  /**
   * LIST-ONLY CELLS the register renders — present on `GET /inventory/warehouses`
   * rows, absent on create/update/detail responses:
   * `locationCount` its storage cells; `occupiedLocations` how many hold a
   * non-zero balance («اشغال فیزیکی»); `lastAuditAt` its most recent POSTED
   * count («آخرین ممیزی»); `manager` the session creator's directory profile.
   */
  locationCount?: number;
  occupiedLocations?: number;
  lastAuditAt?: string | null;
  manager?: { id: string; firstName: string | null; lastName: string | null } | null;
}

export interface InventoryLocation {
  id: string;
  warehouseId: string;
  code: string;
  name: string | null;
  status: InventoryWarehouseStatus;
  createdAt: string;
}

export interface InventoryItemUnit {
  id: string;
  itemId: string;
  unit: string;
  ratioToBase: string;
}

export interface InventoryItem {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  itemType: InventoryItemType;
  baseUnit: string;
  trackingMode: InventoryTrackingMode;
  expiryTracked: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  units?: InventoryItemUnit[];
  createdAt: string;
  updatedAt: string;
}

export interface InventoryBalance {
  tenantId: string;
  itemId: string;
  warehouseId: string;
  locationId: string;
  onHand: string;
  reserved: string;
  blocked: string;
  /** Server-computed: onHand − reserved − blocked. */
  available: string;
  updatedAt: string;
}

export interface InventoryMovement {
  id: string;
  kind: InventoryMovementKind;
  itemId: string;
  warehouseId: string;
  locationId: string;
  quantity: string;
  unit: string;
  baseQuantity: string;
  lotNumber: string | null;
  serialNumber: string | null;
  expiryDate: string | null;
  sourceType: string;
  sourceId: string;
  reversesMovementId: string | null;
  note: string | null;
  postedAt: string;
  createdAt: string;
}

export interface InventoryTransfer {
  id: string;
  itemId: string;
  quantity: string;
  unit: string;
  baseQuantity: string;
  lotNumber: string | null;
  serialNumber: string | null;
  fromWarehouseId: string;
  fromLocationId: string;
  toWarehouseId: string;
  toLocationId: string;
  status: InventoryTransferStatus;
  note: string | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

export interface InventoryCountLine {
  id: string;
  countId: string;
  itemId: string;
  locationId: string;
  expectedQty: string;
  countedQty: string | null;
  variance: string | null;
  movementId: string | null;
  item?: InventoryItem;
}

/**
 * THE LIST ROW IS NOT A COUNT — IT IS A COUNT HEADER.
 *
 * `GET /inventory/stock-counts` returns rows WITHOUT `lines` (the repository's
 * `listCounts` deliberately omits the heavy include and adds Prisma's
 * `_count.lines` → `lineCount` instead), while `GET /inventory/stock-counts/:id`
 * is the only read that carries the lines. Two shapes, so two types: a list row
 * cannot be handed to code that reads `lines`, because the compiler now refuses
 * it. That is exactly the crash this split was made for — the list row used to
 * be typed as `InventoryCount` and blew up the page with
 * `can't access property "filter", local.lines is undefined`.
 */
export interface InventoryCountSummary {
  id: string;
  warehouseId: string;
  status: InventoryCountStatus;
  note: string | null;
  lineCount: number;
  /** Lines whose count was entered — the «نرخ مغایرت» denominator, server-computed. */
  countedLines: number;
  /** Counted lines with a non-zero variance — the «نرخ مغایرت» numerator. */
  varianceLines: number;
  /** The «مسئول شمارش» column: the session's creator, resolved server-side. */
  counter: { id: string; firstName: string | null; lastName: string | null } | null;
  createdByUserId: string;
  postedByUserId: string | null;
  postedAt: string | null;
  createdAt: string;
}

export interface InventoryCount {
  id: string;
  warehouseId: string;
  status: InventoryCountStatus;
  note: string | null;
  lines: InventoryCountLine[];
  postedAt: string | null;
  createdAt: string;
}

export interface InventoryIssue {
  id: string;
  itemId: string;
  warehouseId: string;
  locationId: string;
  quantity: string;
  unit: string;
  baseQuantity: string;
  issuedTo: string;
  movementId: string | null;
  createdAt: string;
}

export interface InventoryAdjustment {
  id: string;
  itemId: string;
  warehouseId: string;
  locationId: string;
  quantity: string;
  unit: string;
  baseQuantity: string;
  reason: InventoryAdjustmentReason;
  movementId: string | null;
  createdAt: string;
}

export interface InventoryPage<T> {
  items: T[];
  total: number;
}

export interface InventoryReconciliationCell {
  itemId: string;
  warehouseId: string;
  locationId: string;
  ledger: string;
  stored: string;
  drift: string;
  balanced: boolean;
}

export interface InventoryReconciliationReport {
  checked: number;
  balanced: number;
  drifted: InventoryReconciliationCell[];
}

// ---------------------------------------------------------------------------
// WAREHOUSES
// ---------------------------------------------------------------------------

export interface WarehouseListQuery {
  search?: string;
  status?: InventoryWarehouseStatus;
  /** «اشغال انبار»: 'true' keeps only warehouses holding stock, 'false' only empty. */
  stocked?: 'true' | 'false';
  page?: number;
  pageSize?: number;
}

export function fetchWarehouses(
  query: WarehouseListQuery = {}
): Promise<InventoryPage<InventoryWarehouse>> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.status) params.set('status', query.status);
  /** «اشغال انبار»: 'true' keeps only warehouses holding stock, 'false' only empty. */
  if (query.stocked) params.set('stocked', query.stocked);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/warehouses?${params}`);
}

export function createWarehouse(input: {
  code: string;
  name: string;
  description?: string;
  address?: string;
}): Promise<InventoryWarehouse> {
  return corePost('/inventory/warehouses', input);
}

export function updateWarehouse(
  id: string,
  input: { name?: string; description?: string; address?: string }
): Promise<InventoryWarehouse> {
  return corePatch(`/inventory/warehouses/${id}`, input);
}

export function setWarehouseStatus(id: string, active: boolean): Promise<InventoryWarehouse> {
  return corePost(`/inventory/warehouses/${id}/${active ? 'activate' : 'deactivate'}`);
}

export function fetchWarehouseLocations(warehouseId: string): Promise<InventoryLocation[]> {
  return coreGet(`/inventory/warehouses/${warehouseId}/locations`);
}

/**
 * `GET /inventory/warehouses/overview` — the KPI strip's server aggregate:
 * warehouses by status, storage locations by status plus how many hold a
 * non-zero balance («اشغال فیزیکی»), and the most recent completed stock-take.
 */
export interface WarehousesOverview {
  warehouses: { total: number; active: number; inactive: number };
  locations: { total: number; active: number; inactive: number; occupied: number };
  lastAudit: {
    postedAt: string | null;
    warehouseId: string;
    warehouseCode: string | null;
    warehouseName: string | null;
  } | null;
}

export function fetchWarehousesOverview(): Promise<WarehousesOverview> {
  return coreGet('/inventory/warehouses/overview');
}

export function createLocation(
  warehouseId: string,
  input: { code: string; name?: string }
): Promise<InventoryLocation> {
  return corePost(`/inventory/warehouses/${warehouseId}/locations`, input);
}

export function updateLocation(
  warehouseId: string,
  id: string,
  input: { name?: string; active?: boolean }
): Promise<InventoryLocation> {
  return corePatch(`/inventory/warehouses/${warehouseId}/locations/${id}`, input);
}

// ---------------------------------------------------------------------------
// ITEMS
// ---------------------------------------------------------------------------

export interface ItemListQuery {
  search?: string;
  itemType?: InventoryItemType;
  activeOnly?: boolean;
  /** The «وضعیت» filter — set it and `activeOnly` no longer applies. */
  status?: 'ACTIVE' | 'INACTIVE';
  page?: number;
  pageSize?: number;
}

export function fetchItems(query: ItemListQuery = {}): Promise<InventoryPage<InventoryItem>> {
  const params = new URLSearchParams();
  if (query.search) params.set('search', query.search);
  if (query.itemType) params.set('itemType', query.itemType);
  if (query.activeOnly !== undefined) params.set('activeOnly', String(query.activeOnly));
  if (query.status) params.set('status', query.status);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/items?${params}`);
}

export function fetchItem(id: string): Promise<InventoryItem> {
  return coreGet(`/inventory/items/${id}`);
}

/**
 * `GET /inventory/items/overview` — the KPI strip's server aggregate: items by
 * lifecycle, items by type, and how many carry a declared conversion ratio
 * («دارای چندواحدی تبدیل خودکار»).
 */
export interface ItemsOverview {
  items: { total: number; active: number; inactive: number };
  types: Array<{ itemType: InventoryItemType; count: number }>;
  multiUnit: number;
}

export function fetchItemsOverview(): Promise<ItemsOverview> {
  return coreGet('/inventory/items/overview');
}

export function createItem(input: {
  sku: string;
  name: string;
  description?: string;
  itemType: InventoryItemType;
  baseUnit: string;
  trackingMode?: InventoryTrackingMode;
  expiryTracked?: boolean;
}): Promise<InventoryItem> {
  return corePost('/inventory/items', input);
}

export function updateItem(
  id: string,
  input: {
    name?: string;
    description?: string;
    trackingMode?: InventoryTrackingMode;
    expiryTracked?: boolean;
  }
): Promise<InventoryItem> {
  return corePatch(`/inventory/items/${id}`, input);
}

export function setItemStatus(id: string, active: boolean): Promise<InventoryItem> {
  return corePost(`/inventory/items/${id}/${active ? 'activate' : 'deactivate'}`);
}

export function addItemUnit(
  id: string,
  input: { unit: string; ratioToBase: number }
): Promise<InventoryItemUnit> {
  return corePost(`/inventory/items/${id}/units`, input);
}

// ---------------------------------------------------------------------------
// STOCK — balances, movements, postings
// ---------------------------------------------------------------------------

export interface BalanceListQuery {
  itemId?: string;
  warehouseId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

export function fetchBalances(
  query: BalanceListQuery = {}
): Promise<InventoryPage<InventoryBalance>> {
  const params = new URLSearchParams();
  if (query.itemId) params.set('itemId', query.itemId);
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  if (query.search) params.set('search', query.search);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/stock/balances?${params}`);
}

/**
 * `GET /inventory/stock/overview` — the KPI strip above the balances table.
 *
 * EVERY FIGURE IS THE SERVER'S OWN AGGREGATE over the WHOLE filtered view, never a sum the
 * browser did over one page: `cells.total` counts the cells in scope, `quantities.*` are Σ
 * over them in base units, and `items.*` is the tenant's item master (which is why «کل اقلام
 * ثبت‌شده» does not shrink when a warehouse is picked — the item master is not a property of
 * a warehouse filter). `available` is the server's `onHand − reserved − blocked`, the same
 * rule `InventoryBalance.available` applies per row.
 */
export interface InventoryStockOverview {
  items: { total: number; active: number; stocked: number; registeredToday: number };
  cells: { total: number; holding: number; shortage: number };
  quantities: { onHand: number; reserved: number; blocked: number; available: number };
  /** Issue slips in scope — the caption under the reserved figure. */
  issues: { total: number };
}

/** The strip takes the table's own two filters, and nothing else (no paging). */
export interface StockOverviewQuery {
  warehouseId?: string;
  search?: string;
}

export function fetchStockOverview(
  query: StockOverviewQuery = {}
): Promise<InventoryStockOverview> {
  const params = new URLSearchParams();
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  if (query.search) params.set('search', query.search);
  return coreGet(`/inventory/stock/overview${params.size ? `?${params}` : ''}`);
}

export interface MovementListQuery {
  itemId?: string;
  warehouseId?: string;
  kind?: InventoryMovementKind;
  sourceType?: string;
  sourceId?: string;
  /**
   * The ledger's search box: the server matches it against the item's `sku`/`name` and against
   * the opaque `sourceType`/`sourceId` pair — a movement has no searchable text column of its own.
   */
  search?: string;
  /** Inclusive window on `postedAt` (ISO instants) — the period chip's «از / تا». */
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export function fetchMovements(
  query: MovementListQuery = {}
): Promise<InventoryPage<InventoryMovement>> {
  const params = new URLSearchParams();
  if (query.itemId) params.set('itemId', query.itemId);
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  if (query.kind) params.set('kind', query.kind);
  if (query.sourceType) params.set('sourceType', query.sourceType);
  if (query.sourceId) params.set('sourceId', query.sourceId);
  if (query.search) params.set('search', query.search);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/stock/movements?${params}`);
}

/**
 * `GET /inventory/stock/movements/overview` — the KPI strip above the ledger.
 *
 * TWO WINDOWS THE SERVER MEASURED, and the split is what lets the cards be honest: `today.*` is
 * the CURRENT UTC day (with `yesterday` as the trend's baseline — a trend with no baseline is a
 * claim the screen may not print), while `ledger.*` describes the whole append-only ledger.
 * `inboundQuantity`/`outboundQuantity` are Σ signed base quantities, so the second and third
 * cards print the day's flow rather than a count of rows; `corrections` is the day's
 * reversal/adjustment/count-variance rows and `sourceWarehouses` the distinct warehouses that
 * posted an OUTBOUND row — the denominator and the ratio the fourth and third cards print come
 * from this SAME payload, never from a count of what happens to be on screen.
 *
 * The strip takes NO filters on purpose: its captions name today and the ledger, so a
 * «کل تراکنش‌های امروز» that shrank when the search box was filled would be a caption
 * contradicting its own screen.
 */
export interface InventoryMovementsOverview {
  today: {
    total: number;
    yesterday: number;
    inboundQuantity: number;
    outboundQuantity: number;
    corrections: number;
    sourceWarehouses: number;
  };
  ledger: { entries: number; netQuantity: number };
}

export function fetchMovementsOverview(): Promise<InventoryMovementsOverview> {
  return coreGet('/inventory/stock/movements/overview');
}

export function fetchReconciliation(warehouseId?: string): Promise<InventoryReconciliationReport> {
  const params = new URLSearchParams();
  if (warehouseId) params.set('warehouseId', warehouseId);
  return coreGet(`/inventory/stock/reconciliation${params.size ? `?${params}` : ''}`);
}

// ---------------------------------------------------------------------------
// DASHBOARD AGGREGATE
// ---------------------------------------------------------------------------

/**
 * ONE WAREHOUSE'S SLICE OF THE DISTRIBUTION — Σ onHand over that warehouse's
 * positive cells, in BASE units, plus its fraction of the tenant's total.
 *
 * NO CURRENCY HERE, AND THAT IS NOT AN OMISSION: this domain stores quantities,
 * not cost, so the dashboard's donut is captioned «بر حسب واحد پایه». A slice
 * labelled with a rial figure the module cannot compute would be a lie.
 */
export interface InventoryStatsDistributionSlice {
  warehouseId: string;
  code: string;
  name: string;
  /** Σ onHand in base units — a NUMBER on the wire; the Decimal stayed server-side. */
  onHand: number;
  /** `onHand / Σ onHand`, 0..1. Computed by the service; the client never re-derives it. */
  share: number;
}

/**
 * `GET /inventory/stats` — the dashboard's ONE read, and the reason it exists.
 *
 * EVERY FIGURE IS THE SERVER'S OWN AGGREGATE: a `count`, a `groupBy`, or the
 * reconciliation rule — never a total counted in the browser over one page of rows.
 * That is what makes the dashboard unable to disagree with the register screens; the
 * alternative, summing whatever `fetchBalances` happened to return, is the bug this
 * contract exists to prevent. The endpoint takes no parameters: the scope is the
 * caller's tenant, derived server-side, exactly as it is for every other method here.
 *
 * THE TWO ALERT FIGURES ARE DIFFERENT KINDS OF QUESTION, and both are answered where
 * their rule lives: `driftedCells` is the length of the reconciliation read's own
 * `drifted` list, and `stockedItemsWithoutStock` counts active STOCKED items whose
 * holding cells are all empty. Together they decide the dashboard's drift KPI and its
 * alert card.
 */
export interface InventoryStats {
  warehouses: { total: number; active: number };
  /**
   * `occupied` counts DISTINCT holding cells — the `""` sentinel for warehouse-level
   * stock included — so it may EXCEED `total` for a tenant that holds stock with no
   * location row at all. That is the honest number, not a rounding artefact.
   */
  locations: { total: number; occupied: number };
  items: { total: number; active: number; stocked: number };
  movements: { total: number; postedToday: number };
  transfers: { total: number; inTransit: number; draft: number };
  counts: { open: number; posted: number };
  alerts: { driftedCells: number; stockedItemsWithoutStock: number };
  /** Heaviest warehouse first, as the chart wants it. */
  distribution: InventoryStatsDistributionSlice[];
}

export function fetchInventoryStats(): Promise<InventoryStats> {
  return coreGet('/inventory/stats');
}

export function postReceipt(input: {
  itemId: string;
  warehouseId: string;
  locationId?: string;
  quantity: number;
  unit: string;
  sourceType: string;
  sourceId: string;
  lotNumber?: string;
  serialNumber?: string;
  expiryDate?: string;
  note?: string;
}): Promise<InventoryMovement> {
  return corePost('/inventory/stock/receipts', input);
}

export function createIssue(input: {
  itemId: string;
  warehouseId: string;
  locationId?: string;
  quantity: number;
  unit: string;
  issuedTo: string;
  lotNumber?: string;
  serialNumber?: string;
  note?: string;
}): Promise<InventoryIssue> {
  return corePost('/inventory/stock/issues', input);
}

export function createAdjustment(input: {
  itemId: string;
  warehouseId: string;
  locationId?: string;
  quantity: number;
  unit: string;
  reason: InventoryAdjustmentReason;
  lotNumber?: string;
  serialNumber?: string;
  note?: string;
}): Promise<InventoryAdjustment> {
  return corePost('/inventory/stock/adjustments', input);
}

export function reverseMovement(id: string, note?: string): Promise<InventoryMovement> {
  return corePost(`/inventory/stock/movements/${id}/reverse`, note ? { note } : {});
}

// ---------------------------------------------------------------------------
// TRANSFERS
// ---------------------------------------------------------------------------

/**
 * THE TRANSFER REGISTER'S QUERY. `status` is the design's filter vocabulary — the four chips
 * above the table — and the SERVER applies it, so the row count the table prints always
 * describes the filtered register rather than the page it happens to be standing on.
 */
export interface TransferListQuery {
  status?: InventoryTransferStatus;
  page?: number;
  pageSize?: number;
}

export function fetchTransfers(
  query: TransferListQuery = {}
): Promise<InventoryPage<InventoryTransfer>> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/transfers?${params}`);
}

/**
 * `GET /inventory/stock/transfers/overview` — the KPI strip above the transfer register.
 *
 * EVERY FIGURE IS A COUNT THE SERVER TAKES, and the four status counts partition `total`, so
 * the strip cannot print a «پیشنویس‌ها» figure that is really a page of drafts. `thisMonth` and
 * `lastMonth` are the current and previous UTC calendar months, which is what the first card's
 * trend caption is measured against — with no previous month there is no baseline, and the card
 * says so instead of inventing a percentage.
 *
 * The strip takes NO filters on purpose: its captions are month/status facts, not properties of
 * the table's filter — a «پیشنویس‌ها: ۰» shown while the table is filtered to «در راه» would be
 * a caption contradicting its own screen.
 */
export interface InventoryTransfersOverview {
  total: number;
  thisMonth: number;
  lastMonth: number;
  draft: number;
  inTransit: number;
  received: number;
  cancelled: number;
}

export function fetchTransfersOverview(): Promise<InventoryTransfersOverview> {
  return coreGet('/inventory/stock/transfers/overview');
}

export function createTransfer(input: {
  itemId: string;
  fromWarehouseId: string;
  fromLocationId?: string;
  toWarehouseId: string;
  toLocationId?: string;
  quantity: number;
  unit: string;
  lotNumber?: string;
  serialNumber?: string;
  note?: string;
}): Promise<InventoryTransfer> {
  return corePost('/inventory/transfers', input);
}

export function dispatchTransfer(id: string): Promise<InventoryTransfer> {
  return corePost(`/inventory/transfers/${id}/dispatch`);
}

export function receiveTransfer(id: string): Promise<InventoryTransfer> {
  return corePost(`/inventory/transfers/${id}/receive`);
}

export function cancelTransfer(id: string): Promise<InventoryTransfer> {
  return corePost(`/inventory/transfers/${id}/cancel`);
}

/**
 * Central-Trash delete — DRAFT rows only, enforced server-side; a 409 here
 * means the register moved on underneath the screen (re-read, don't retry).
 */
export function deleteTransfer(id: string): Promise<void> {
  return coreDelete(`/inventory/transfers/${id}`);
}

// ---------------------------------------------------------------------------
// STOCK COUNTS
// ---------------------------------------------------------------------------

/**
 * THE SESSIONS REGISTER'S QUERY. `status`, `warehouseId` and `search` are the design's
 * own filter bar and the SERVER applies all three — the row count and pagination the
 * table prints always describe the filtered register rather than the page it happens
 * to be standing on.
 */
export interface CountListQuery {
  status?: InventoryCountStatus;
  warehouseId?: string;
  /** Matches the session id, its note and the warehouse's code/name. */
  search?: string;
  page?: number;
  pageSize?: number;
}

export function fetchCounts(
  query: CountListQuery = {}
): Promise<InventoryPage<InventoryCountSummary>> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.warehouseId) params.set('warehouseId', query.warehouseId);
  if (query.search) params.set('search', query.search);
  params.set('page', String(query.page ?? 1));
  params.set('pageSize', String(query.pageSize ?? INVENTORY_DEFAULT_PAGE_SIZE));
  return coreGet(`/inventory/stock-counts?${params}`);
}

/**
 * `GET /inventory/stock/stock-counts/overview` — the KPI strip above the sessions
 * table.
 *
 * EVERY FIGURE IS THE SERVER'S OWN AGGREGATE over the tenant's register, never a sum
 * the browser did over one page: `sessions.*` partition `total` by lifecycle;
 * `accuracy` is the match ratio over POSTED sessions' counted lines (`percent: null`
 * when no posted line exists — a ۱۰۰٪ on an empty denominator would be a lie);
 * `variance` is the Σ and the surplus/shortage line counts over posted variances;
 * `lastPosted` is the most recent POSTED session with its warehouse's identity.
 * The strip takes NO filters on purpose — same rule the other strips document.
 */
export interface InventoryCountsOverview {
  sessions: { total: number; open: number; posted: number; cancelled: number };
  accuracy: { countedLines: number; matchedLines: number; percent: number | null };
  variance: { net: number; surplusLines: number; shortageLines: number };
  lastPosted: {
    postedAt: string | null;
    warehouseId: string;
    warehouseCode: string | null;
    warehouseName: string | null;
  } | null;
}

export function fetchCountsOverview(): Promise<InventoryCountsOverview> {
  return coreGet('/inventory/stock/stock-counts/overview');
}

export function fetchCount(id: string): Promise<InventoryCount> {
  return coreGet(`/inventory/stock-counts/${id}`);
}

export function createCount(input: {
  warehouseId: string;
  note?: string;
  lines: Array<{ itemId: string; locationId?: string }>;
}): Promise<InventoryCount> {
  return corePost('/inventory/stock-counts', input);
}

export function enterCountLine(countId: string, lineId: string, countedQty: number): Promise<void> {
  return corePost(`/inventory/stock-counts/${countId}/lines/${lineId}/count`, { countedQty });
}

export function postCount(id: string): Promise<InventoryCount> {
  return corePost(`/inventory/stock-counts/${id}/post`);
}

/** «توقف جلسه»: closes an OPEN session without writing ledger rows. */
export function cancelCount(id: string): Promise<InventoryCount> {
  return corePost(`/inventory/stock-counts/${id}/cancel`);
}

/** Central-Trash delete — OPEN counts only; a 409 means the count moved on. */
export function trashCount(id: string): Promise<void> {
  return coreDelete(`/inventory/stock-counts/${id}`);
}
