import { toPersianDigits } from './calendar-api';
import type {
  InventoryAdjustmentReason,
  InventoryCountStatus,
  InventoryItemType,
  InventoryMovementKind,
  InventoryTrackingMode,
  InventoryTransferStatus,
  InventoryWarehouseStatus,
} from './inventory-api';

/**
 * Phase W1-UI: Persian vocabulary, tones and formatting for the Inventory
 * surface — the same shape `commerce-labels.ts` established.
 */

const DISPLAY_TIME_ZONE = 'Asia/Tehran';

export type InventoryTone = 'ok' | 'muted' | 'danger' | 'info' | 'warn';

// ---------------------------------------------------------------------------
// VOCABULARIES
// ---------------------------------------------------------------------------

export function inventoryWarehouseStatusLabel(status: InventoryWarehouseStatus): string {
  return status === 'ACTIVE' ? 'فعال' : 'غیر‌فعال';
}

export function inventoryWarehouseStatusTone(status: InventoryWarehouseStatus): InventoryTone {
  return status === 'ACTIVE' ? 'ok' : 'muted';
}

export function inventoryItemTypeLabel(type: InventoryItemType): string {
  switch (type) {
    case 'STOCKED':
      return 'انبارداری';
    case 'NON_STOCKED':
      return 'غیر‌انبارداری';
    case 'SERVICE':
      return 'خدماتی';
  }
}

export function inventoryItemTypeTone(type: InventoryItemType): InventoryTone {
  return type === 'STOCKED' ? 'info' : 'muted';
}

export function inventoryTrackingModeLabel(mode: InventoryTrackingMode): string {
  switch (mode) {
    case 'NONE':
      return 'بدون ردیابی';
    case 'LOT':
      return 'ردیابی بچ (لات)';
    case 'SERIAL':
      return 'ردیابی سریال';
  }
}

export function inventoryMovementKindLabel(kind: InventoryMovementKind): string {
  switch (kind) {
    case 'RECEIPT':
      return 'ورود کالا';
    case 'ISSUE':
      return 'خروج کالا';
    case 'TRANSFER_OUT':
      return 'خروج انتقال';
    case 'TRANSFER_IN':
      return 'ورود انتقال';
    case 'RETURN_TO_STOCK':
      return 'برگشت به انبار';
    case 'SUPPLIER_RETURN':
      return 'مرجوعی به تأمین‌کننده';
    case 'ADJUSTMENT':
      return 'تعدیل موجودی';
    case 'COUNT_VARIANCE':
      return 'اختلاف شمارش';
    case 'REVERSAL':
      return 'برگشت ثبت';
  }
}

export function inventoryMovementKindTone(kind: InventoryMovementKind): InventoryTone {
  switch (kind) {
    case 'RECEIPT':
    case 'TRANSFER_IN':
    case 'RETURN_TO_STOCK':
      return 'ok';
    case 'ISSUE':
    case 'TRANSFER_OUT':
    case 'SUPPLIER_RETURN':
      return 'info';
    case 'ADJUSTMENT':
    case 'COUNT_VARIANCE':
      return 'warn';
    case 'REVERSAL':
      return 'danger';
  }
}

export function inventoryTransferStatusLabel(status: InventoryTransferStatus): string {
  switch (status) {
    case 'DRAFT':
      return 'پیش‌نویس';
    case 'DISPATCHED':
      return 'در راه';
    case 'RECEIVED':
      return 'دریافت‌شده';
    case 'CANCELLED':
      return 'لغو‌شده';
  }
}

export function inventoryTransferStatusTone(status: InventoryTransferStatus): InventoryTone {
  switch (status) {
    case 'DRAFT':
      return 'muted';
    case 'DISPATCHED':
      return 'info';
    case 'RECEIVED':
      return 'ok';
    case 'CANCELLED':
      return 'danger';
  }
}

export function inventoryAdjustmentReasonLabel(reason: InventoryAdjustmentReason): string {
  switch (reason) {
    case 'DAMAGE':
      return 'خرابی';
    case 'EXPIRY':
      return 'انقضا';
    case 'LOSS':
      return 'مفقودی';
    case 'FOUND':
      return 'یافته';
    case 'CORRECTION':
      return 'اصلاحیه';
    case 'OPENING_BALANCE':
      return 'موجودی اولیه';
  }
}

export function inventoryCountStatusLabel(status: InventoryCountStatus): string {
  switch (status) {
    case 'OPEN':
      return 'در حال شمارش';
    case 'POSTED':
      return 'ثبت‌شده';
    case 'CANCELLED':
      return 'لغو‌شده';
  }
}

export function inventoryCountStatusTone(status: InventoryCountStatus): InventoryTone {
  switch (status) {
    case 'OPEN':
      return 'info';
    case 'POSTED':
      return 'ok';
    case 'CANCELLED':
      return 'danger';
  }
}

// ---------------------------------------------------------------------------
// FORMATTING
// ---------------------------------------------------------------------------

const QUANTITY_FORMAT = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 4 });

/**
 * A quantity for display: exact Decimal text → Persian digits, grouping, at
 * most four fractional digits. A negative shows its sign (ledger semantics).
 */
export function inventoryQuantityLabel(quantity: string | number | null | undefined): string {
  if (quantity === null || quantity === undefined || quantity === '') return '—';
  const value = typeof quantity === 'number' ? quantity : Number(quantity);
  if (!Number.isFinite(value)) return String(quantity);
  return QUANTITY_FORMAT.format(value);
}

/** Quantity + unit in one label — «۲۴ عدد». */
export function inventoryQuantityWithUnit(quantity: string | number, unit: string | null | undefined): string {
  const q = inventoryQuantityLabel(quantity);
  return unit ? `${q} ${unit}` : q;
}

/** A Jalali date for an instant, `—` when there is none. */
export function inventoryDateLabel(iso: string | null | undefined): string {
  if (!iso) return '—';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  return new Intl.DateTimeFormat('fa-IR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: DISPLAY_TIME_ZONE,
  }).format(instant);
}

/**
 * A Jalali date AND 24-hour time — «۱۴۰۵/۰۷/۲۶، ۱۳:۴۵».
 *
 * COMPOSED FROM THE TWO HALVES on purpose: the redesigned ledger prints them on two lines (the
 * design stacks the date over the clock inside the «زمان ثبت» cell), and two formatters that each
 * existed twice would eventually disagree about the zone. One implementation, two callers.
 */
export function inventoryInstantLabel(iso: string | null | undefined): string {
  if (!iso) return '—';
  if (Number.isNaN(new Date(iso).getTime())) return iso;
  return `${inventoryDateLabel(iso)}، ${inventoryTimeLabel(iso)}`;
}

/** The clock half of an instant — «۰۲:۲۸» in the module's display zone, «—» when there is none. */
export function inventoryTimeLabel(iso: string | null | undefined): string {
  if (!iso) return '—';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  return toPersianDigits(
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: DISPLAY_TIME_ZONE,
    }).format(instant)
  );
}

/** Movement source for display — the opaque sourceType/id, humanised. */
export function inventorySourceLabel(sourceType: string, sourceId: string): string {
  const type =
    sourceType === 'commerce.receipt'
      ? 'رسید خرید'
      : sourceType === 'inventory.issue'
        ? 'حواله انبار'
        : sourceType === 'inventory.adjustment'
          ? 'تعدیل'
          : sourceType === 'inventory.transfer'
            ? 'انتقال'
            : sourceType === 'inventory.count'
              ? 'شمارش موجودی'
              : sourceType === 'inventory.reversal'
                ? 'برگشت ثبت'
                : sourceType;
  return `${type} · ${sourceId.slice(0, 8)}`;
}
