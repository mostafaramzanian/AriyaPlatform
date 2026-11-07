import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { InventoryPageQueryDto } from '../inventory.dto';

/**
 * Phase W1: the payload boundaries of every stock route.
 *
 * NEVER ON ANY DTO: `tenantId`, `warehouseId`/`locationId` validation results
 * (the server checks tenancy, never trusts them), `status` fields a lifecycle
 * owns, `baseQuantity` (the server converts), `onHand`/`reserved`/`blocked`
 * (balances are derived, never writable), `executed`/`executedAt` facts, and a
 * movement `kind` a caller could use to lie about what an operation was.
 */

const MAX_QTY = 999999999999; // Decimal(18,4) headroom.

class TrackingFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  lotNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  serialNumber?: string;

  @IsOptional()
  @IsDateString()
  expiryDate?: string;
}

export class PostReceiptDto extends TrackingFieldsDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  warehouseId!: string;

  /** StorageLocation id, or omitted for warehouse-level stock. */
  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(MAX_QTY)
  quantity!: number;

  /** The unit the operator counted in; must be the base unit or a declared ItemUnit. */
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  unit!: string;

  /** What posted this — e.g. `commerce.receipt`, `manual.intake`. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceType!: string;

  /** The originating operation's id — idempotency key with sourceType + kind. */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  sourceId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateIssueDto extends TrackingFieldsDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  warehouseId!: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(MAX_QTY)
  quantity!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  unit!: string;

  /** The internal consumer (person/unit label — an opaque reference). */
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  issuedTo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateAdjustmentDto extends TrackingFieldsDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  warehouseId!: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;

  /** Signed: positive adds, negative removes. Never zero. */
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(-MAX_QTY)
  @Max(MAX_QTY)
  quantity!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  unit!: string;

  @IsIn(['DAMAGE', 'EXPIRY', 'LOSS', 'FOUND', 'CORRECTION', 'OPENING_BALANCE'])
  reason!: 'DAMAGE' | 'EXPIRY' | 'LOSS' | 'FOUND' | 'CORRECTION' | 'OPENING_BALANCE';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateTransferDto extends TrackingFieldsDto {
  @IsUUID()
  itemId!: string;

  @IsUUID()
  fromWarehouseId!: string;

  @IsOptional()
  @IsUUID()
  fromLocationId?: string;

  @IsUUID()
  toWarehouseId!: string;

  @IsOptional()
  @IsUUID()
  toLocationId?: string;

  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(MAX_QTY)
  quantity!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  unit!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReverseMovementDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class CreateStockCountDto {
  @IsUUID()
  warehouseId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CountLineDto)
  lines!: CountLineDto[];
}

class CountLineDto {
  @IsUUID()
  itemId!: string;

  @IsOptional()
  @IsUUID()
  locationId?: string;
}

export class EnterCountLineDto {
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(MAX_QTY)
  countedQty!: number;
}

export class ListMovementsQueryDto extends InventoryPageQueryDto {
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsIn([
    'RECEIPT',
    'ISSUE',
    'TRANSFER_OUT',
    'TRANSFER_IN',
    'RETURN_TO_STOCK',
    'SUPPLIER_RETURN',
    'ADJUSTMENT',
    'COUNT_VARIANCE',
    'REVERSAL',
  ])
  kind?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceId?: string;

  /**
   * THE LEDGER SCREEN'S SEARCH BOX. A movement has no searchable text column of its own — a row
   * is a `kind`, a signed quantity and the opaque `sourceType`/`sourceId` pair — so the predicate
   * is the ITEM relation's (`sku` / `name`) plus that pair, and the datastore decides what
   * matches. Bounded like the identifiers it searches, never a free-form query language.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  search?: string;

  /**
   * THE PERIOD CHIP'S WINDOW — inclusive instants over `postedAt`, the column the ledger orders
   * by. Validated as INSTANTS (`IsDateString`) rather than as free text: a range a datastore has
   * to guess at is a range that silently means something else. `from` alone is the open-ended
   * window the chip's «امروز / ۷ روز / ۳۰ روز» options actually ask for («از این لحظه تا اکنون»).
   */
  @IsOptional()
  @IsDateString()
  from?: string;

  @IsOptional()
  @IsDateString()
  to?: string;
}

export class ListBalancesQueryDto extends InventoryPageQueryDto {
  @IsOptional()
  @IsUUID()
  itemId?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  search?: string;
}

/**
 * The stock screen's KPI strip (`GET /inventory/stock/overview`).
 *
 * THE SAME TWO FILTERS THE BALANCES TABLE TAKES, and no paging: the strip describes the
 * whole filtered view, not one page of it. `page`/`pageSize` are deliberately ABSENT — a
 * total that depended on the page you are standing on would be the exact bug the module's
 * `stats` contract was written to prevent.
 */
export class StockOverviewQueryDto {
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  search?: string;
}

/**
 * THE TRANSFERS TABLE'S FILTER (`GET /inventory/transfers`).
 *
 * The design puts four chips above that table — «همه وضعیت‌ها», «پیشنویس», «در راه», «تکمیل‌شده»
 * — and the predicate the datastore already knows how to apply is the transfer's own lifecycle
 * `status`, so that is the ONE parameter, validated against the same four values the lifecycle
 * writes. It is deliberately not a free-text field: the register has no searchable column yet,
 * and a search box wired to nothing is a control that lies about itself.
 *
 * `page`/`pageSize` come from `InventoryPageQueryDto`, so the filter and the paging of one
 * request are validated in one place.
 */
export class ListTransfersQueryDto extends InventoryPageQueryDto {
  @IsOptional()
  @IsIn(['DRAFT', 'DISPATCHED', 'RECEIVED', 'CANCELLED'])
  status?: string;
}

/**
 * THE COUNTS TABLE'S FILTERS (`GET /inventory/stock-counts`).
 *
 * The design's filter bar above the sessions table asks for three things — a status
 * («همه وضعیت‌ها / در حال شمارش / ثبت‌شده»), a warehouse («همه انبار‌ها») and a free-text
 * search («نام انبار، شناسه جلسه یا مجری»). All three are applied by the DATABASE, so
 * the row count and the pagination the table prints always describe the filtered
 * register rather than the page it happens to be standing on.
 *
 * `search` is bounded like every other searchable string on this controller: it is
 * matched against the count's own `note`, its `id` prefix and the warehouse relation's
 * `code`/`name` — a count has no wider text surface than that.
 */
export class ListCountsQueryDto extends InventoryPageQueryDto {
  @IsOptional()
  @IsIn(['OPEN', 'POSTED', 'CANCELLED'])
  status?: string;

  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  search?: string;
}
