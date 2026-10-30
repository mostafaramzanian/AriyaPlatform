import { Prisma } from '../generated/core-client';
import { PricingError, type PricingErrorCode } from './pricing.errors';

/**
 * PHASE 8.2: the ONLY way money enters, leaves or moves inside the pricing engine.
 *
 * THE RULE THIS FILE ENFORCES: a monetary value is never a JavaScript number.
 * `0.1 + 0.2` is `0.30000000000000004`, and an invoice is not a place to discover
 * that. So amounts cross this boundary as exact decimal strings — or as the
 * `Decimal` a database read produced — and a `number` is refused with
 * `PRICING_PRECISION_VIOLATION`, because it is the case a caller writes by
 * accident and the only case where the exact value is already gone.
 */
export type Money = Prisma.Decimal;

/**
 * The scale of every money column in core_db (`Decimal(18, 4)`). A currency
 * quoted in more decimals than this cannot be stored exactly, so it is refused
 * (`PRICING_CURRENCY_UNSUPPORTED`) rather than silently truncated.
 */
export const MONEY_SCALE = 4;
export const MAX_CURRENCY_SCALE = MONEY_SCALE;

/** 14 integral digits (the column is `Decimal(18, 4)`) and at most 4 decimals. */
const MONEY_PATTERN = /^-?\d{1,14}(\.\d{1,4})?$/;
/** A rate is not money: a fraction with up to 6 decimals, e.g. `0.09`. */
const RATE_PATTERN = /^-?\d{1,2}(\.\d{1,6})?$/;

export const ROUNDING_MODES = ['HALF_UP', 'HALF_EVEN', 'DOWN', 'UP'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

/**
 * decimal.js's own rounding union, taken from the method that consumes it rather
 * than re-declared, so these constants cannot drift from what `toDecimalPlaces`
 * accepts.
 */
type DecimalRounding = NonNullable<Parameters<Money['toDecimalPlaces']>[1]>;

const ROUNDING_CONSTANTS: Record<RoundingMode, DecimalRounding> = {
  HALF_UP: Prisma.Decimal.ROUND_HALF_UP,
  HALF_EVEN: Prisma.Decimal.ROUND_HALF_EVEN,
  DOWN: Prisma.Decimal.ROUND_DOWN,
  UP: Prisma.Decimal.ROUND_UP,
};

export function isRoundingMode(value: unknown): value is RoundingMode {
  return typeof value === 'string' && (ROUNDING_MODES as readonly string[]).includes(value);
}

/**
 * The constant `toDecimalPlaces` wants, or a refusal.
 *
 * An unknown mode is refused rather than defaulted: a snapshot records the mode it
 * was computed with, and "it silently meant HALF_UP" would make that record a lie.
 */
export function roundingConstant(mode: string): DecimalRounding {
  if (!isRoundingMode(mode)) {
    throw new PricingError('PRICING_ROUNDING_UNSUPPORTED', `Unsupported rounding mode: ${mode}`, {
      supported: [...ROUNDING_MODES],
    });
  }
  return ROUNDING_CONSTANTS[mode];
}

function isDecimalLike(value: unknown): value is { toString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { toFixed?: unknown }).toFixed === 'function' &&
    typeof (value as { toString?: unknown }).toString === 'function'
  );
}

/**
 * Read a monetary value from configuration or a request, exactly.
 *
 * ACCEPTS: an exact decimal string, or a `Decimal` (what a Prisma read returns).
 * REFUSES: a `number`, deliberately — see the file comment.
 */
export function toMoney(
  value: unknown,
  field: string,
  code: PricingErrorCode = 'PRICING_PRECISION_VIOLATION',
): Money {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!MONEY_PATTERN.test(trimmed)) {
      throw new PricingError(code, `${field} is not an exact decimal amount`, { field });
    }
    return new Prisma.Decimal(trimmed);
  }
  if (value instanceof Prisma.Decimal || isDecimalLike(value)) {
    return new Prisma.Decimal(value.toString());
  }
  throw new PricingError(
    code,
    `${field} must be an exact decimal string, never a JavaScript number (received ${typeof value})`,
    { field, receivedType: typeof value },
  );
}

/** Read a RATE (a fraction, not an amount) with up to 6 decimals. */
export function toRate(value: unknown, field: string, code: PricingErrorCode = 'PRICING_TAX_INVALID'): Money {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!RATE_PATTERN.test(trimmed)) {
      throw new PricingError(code, `${field} is not an exact fraction`, { field });
    }
    return new Prisma.Decimal(trimmed);
  }
  if (value instanceof Prisma.Decimal || isDecimalLike(value)) {
    return new Prisma.Decimal(value.toString());
  }
  throw new PricingError(code, `${field} must be an exact decimal fraction, never a JavaScript number`, {
    field,
    receivedType: typeof value,
  });
}

/** A whole quantity (users, months). A fractional quantity is refused, not rounded. */
export function toIntegerQuantity(value: unknown, field: string, code: PricingErrorCode): number {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isSafeInteger(numeric)) {
    throw new PricingError(code, `${field} must be a whole number`, { field });
  }
  return numeric;
}

/** Round an amount to a currency's scale. THE only place a total gets its decimals. */
export function roundAmount(value: Money, scale: number, mode: RoundingMode): Money {
  return value.toDecimalPlaces(scale, roundingConstant(mode));
}

/**
 * An amount as the API and the snapshot publish it: a STRING at the currency's
 * scale — `"1200.00"`, or `"1200000"` for a currency with no minor unit.
 *
 * Strings and not numbers, because JSON has one number type and it is binary: a
 * total of `1234.35` sent as a number arrives as `1234.3499999999999` in enough
 * clients to matter. `"1234.35"` arrives as what it says.
 */
export function amountString(value: Money, scale: number): string {
  return value.toFixed(scale, Prisma.Decimal.ROUND_HALF_UP);
}

export const ZERO = new Prisma.Decimal(0);

export function sumAmounts(values: readonly Money[]): Money {
  return values.reduce((total, value) => total.plus(value), ZERO);
}

export function multiply(unitPrice: Money, quantity: number): Money {
  return unitPrice.times(quantity);
}

/**
 * The scale a currency declares must fit the money columns. A currency whose minor
 * unit needs five decimals cannot be stored exactly in `Decimal(18, 4)`, and
 * rounding a third decimal place away at write time is the silent precision loss
 * this phase exists to refuse.
 */
export function assertCurrencyScale(scale: unknown, currencyCode: string): number {
  const numeric = typeof scale === 'number' ? scale : NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric > MAX_CURRENCY_SCALE) {
    throw new PricingError(
      'PRICING_CURRENCY_UNSUPPORTED',
      `Currency ${currencyCode} declares ${String(scale)} decimal places; this deployment stores ${MAX_CURRENCY_SCALE}.`,
      { currencyCode, maxScale: MAX_CURRENCY_SCALE },
    );
  }
  return numeric;
}