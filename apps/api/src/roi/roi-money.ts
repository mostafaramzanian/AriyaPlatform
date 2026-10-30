import { Prisma } from '../generated/core-client';
import { RoiError, type RoiErrorCode } from './roi.errors';

/**
 * PHASE 8.3: the ONLY way money, rates and quantities enter, leave or move inside the ROI
 * engine — the same contract `pricing/pricing-money.ts` declares for the pricing engine, and
 * deliberately a SEPARATE file rather than a re-export of that one.
 *
 * WHY NOT IMPORT `pricing-money`? Because its refusals are `PRICING_*` codes. A caller whose own
 * savings estimate is malformed must be told `ROI_AMOUNT_INVALID`, not
 * `PRICING_PRECISION_VIOLATION` — that code means "Aria's price list is wrong", and a public
 * route that never touches a price list has no business saying it (§3, §13). The RULES are
 * identical (they must be: two money modules that rounded differently would make a total that
 * depends on which side of the module boundary it was computed on), and `roi-money.spec.ts`
 * asserts the parity directly by running the same values through both implementations.
 *
 * THE RULE THIS FILE ENFORCES: a monetary value is never a JavaScript number. `0.1 + 0.2` is
 * `0.30000000000000004`, and a payback period is not a place to discover that. Amounts cross this
 * boundary as exact decimal strings, and a `number` is refused with `ROI_PRECISION_VIOLATION`.
 */
export type RoiMoney = Prisma.Decimal;

/**
 * The scale of every money column in `core_db` (`Decimal(18, 4)`), and therefore the scale a
 * result is reported at. Identical to PHASE 8.2's `MONEY_SCALE` — recorded here as a value with
 * a test that pins the two together, rather than by importing a constant across the domain
 * boundary and calling that agreement.
 */
export const ROI_MONEY_SCALE = 4;
export const MAX_CURRENCY_SCALE = 4;

/** 14 integral digits (the column is `Decimal(18, 4)`) and at most 4 decimals. */
const MONEY_PATTERN = /^-?\d{1,14}(\.\d{1,4})?$/;
/** A rate is not money: a fraction with up to 6 decimals, e.g. `0.09`. */
const RATE_PATTERN = /^-?\d{1,2}(\.\d{1,6})?$/;
/** Hours per person per month: up to 3 integral digits (a month has 744) and 2 decimals. */
const HOURS_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;
/** A whole count: people, errors, departments, years. Never a fraction. */
const QUANTITY_PATTERN = /^\d{1,10}$/;

export const ROI_ROUNDING_MODES = ['HALF_UP', 'HALF_EVEN', 'DOWN', 'UP'] as const;
export type RoiRoundingMode = (typeof ROI_ROUNDING_MODES)[number];

/**
 * The rounding mode this engine reports with. `HALF_UP` for the same reason PHASE 8.2 chose it:
 * it is the convention invoices — and commercial estimates — are written in. It is a constant
 * rather than configuration because an ROI result carries no legal weight; a price does, which
 * is why `pricing` stores its mode per version and this module does not.
 */
export const ROI_ROUNDING_MODE: RoiRoundingMode = 'HALF_UP';

type DecimalRounding = NonNullable<Parameters<RoiMoney['toDecimalPlaces']>[1]>;

const ROUNDING_CONSTANTS: Record<RoiRoundingMode, DecimalRounding> = {
  HALF_UP: Prisma.Decimal.ROUND_HALF_UP,
  HALF_EVEN: Prisma.Decimal.ROUND_HALF_EVEN,
  DOWN: Prisma.Decimal.ROUND_DOWN,
  UP: Prisma.Decimal.ROUND_UP,
};

export function isRoiRoundingMode(value: unknown): value is RoiRoundingMode {
  return typeof value === 'string' && (ROI_ROUNDING_MODES as readonly string[]).includes(value);
}

/** The constant `toDecimalPlaces` wants, or a refusal. An unknown mode never silently defaults. */
export function roundingConstant(mode: string): DecimalRounding {
  if (!isRoiRoundingMode(mode)) {
    throw new RoiError('ROI_ROUNDING_UNSUPPORTED', `Unsupported rounding mode: ${mode}`, {
      supported: [...ROI_ROUNDING_MODES],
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

function readExact(
  value: unknown,
  field: string,
  pattern: RegExp,
  shape: string,
  code: RoiErrorCode,
): RoiMoney {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!pattern.test(trimmed)) {
      throw new RoiError(code, `${field} is not ${shape}`, { field });
    }
    return new Prisma.Decimal(trimmed);
  }
  if (value instanceof Prisma.Decimal || isDecimalLike(value)) {
    return new Prisma.Decimal(value.toString());
  }
  throw new RoiError(
    'ROI_PRECISION_VIOLATION',
    `${field} must be an exact decimal string, never a JavaScript number (received ${typeof value})`,
    { field, receivedType: typeof value },
  );
}

/** Read a monetary amount: an exact decimal string, or a `Decimal`. A `number` is refused. */
export function toMoney(value: unknown, field: string): RoiMoney {
  return readExact(value, field, MONEY_PATTERN, 'an exact decimal amount', 'ROI_AMOUNT_INVALID');
}

/**
 * Read a RATE — a fraction, not an amount — with up to 6 decimals. `0.2` means 20%.
 *
 * The wire contract uses FRACTIONS rather than percentages so that nothing has to be divided by
 * 100 to be understood, because a division is exactly where a rounding decision hides.
 */
export function toRate(value: unknown, field: string): RoiMoney {
  return readExact(value, field, RATE_PATTERN, 'an exact decimal fraction', 'ROI_RATE_INVALID');
}

/** Hours per person per month. Non-negative by pattern: a negative month does not exist. */
export function toHours(value: unknown, field: string): RoiMoney {
  return readExact(
    value,
    field,
    HOURS_PATTERN,
    'a non-negative number of hours with up to 2 decimals',
    'ROI_HOURS_INVALID',
  );
}

/**
 * A whole count. A fractional quantity is refused rather than rounded: "2.5 people" is a typo or
 * a misunderstanding of the model, and flooring it silently would report a number the customer
 * never entered.
 */
export function toQuantity(value: unknown, field: string): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new RoiError('ROI_QUANTITY_INVALID', `${field} must be a whole number`, { field });
    }
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!QUANTITY_PATTERN.test(trimmed)) {
      throw new RoiError('ROI_QUANTITY_INVALID', `${field} must be a whole number`, { field });
    }
    return Number(trimmed);
  }
  throw new RoiError('ROI_QUANTITY_INVALID', `${field} must be a whole number`, {
    field,
    receivedType: typeof value,
  });
}

/** Round an amount to a currency's scale. THE only place a reported total gets its decimals. */
export function roundAmount(value: RoiMoney, scale: number, mode: RoiRoundingMode = ROI_ROUNDING_MODE): RoiMoney {
  return value.toDecimalPlaces(scale, roundingConstant(mode));
}

/**
 * An amount as this API publishes it: a STRING at the currency's scale — `"1200.00"`, or
 * `"1200000"` for a currency with no minor unit. Strings and not numbers, because JSON has one
 * number type and it is binary: a net benefit of `1234.35` sent as a number arrives as
 * `1234.3499999999999` in enough clients to matter.
 */
export function amountString(value: RoiMoney, scale: number): string {
  return value.toFixed(scale, Prisma.Decimal.ROUND_HALF_UP);
}

export const ZERO = new Prisma.Decimal(0);
export const ONE = new Prisma.Decimal(1);
export const HUNDRED = new Prisma.Decimal(100);

export function sumAmounts(values: readonly RoiMoney[]): RoiMoney {
  return values.reduce((total, value) => total.plus(value), ZERO);
}

/** `amount x quantity`, where the quantity is a count, a decimal, or itself a rate. */
export function multiply(amount: RoiMoney, quantity: RoiMoney | number): RoiMoney {
  return amount.times(quantity as never);
}

/**
 * The scale a currency declares must fit the money columns, for the same reason PHASE 8.2 refuses
 * anything wider: a currency whose minor unit needs five decimals cannot be represented exactly
 * here, and rounding that away is the silent precision loss both phases exist to refuse.
 */
export function assertCurrencyScale(scale: unknown, currencyCode: string): number {
  const numeric = typeof scale === 'number' ? scale : NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 0 || numeric > MAX_CURRENCY_SCALE) {
    throw new RoiError(
      'ROI_CURRENCY_UNSUPPORTED',
      `Currency ${currencyCode} declares ${String(scale)} decimal places; this deployment stores ${MAX_CURRENCY_SCALE}.`,
      { currencyCode, maxScale: MAX_CURRENCY_SCALE },
    );
  }
  return numeric;
}

/** The wire shape of a currency code. Whether the code EXISTS is a database fact (PHASE 8.2). */
export const ROI_CURRENCY_PATTERN = /^[A-Z]{3}$/;

/**
 * A RATE or a SHARE, published as a fixed-precision string: `"0.2500"` for a quarter.
 *
 * Rates are published at four decimals and NOT at the currency scale: a fraction has no minor unit,
 * and printing `0.25` as `"0.2500"` is what lets a table's columns line up without anyone having to
 * remember how many decimals this month's currency has.
 */
export function rateString(value: RoiMoney, decimals = 4): string {
  return value.toFixed(decimals);
}

/** A PERCENTAGE (`0.25` -> `"25.00"`), at two decimals, or `null` when the input is `null`. */
export function percentString(value: RoiMoney | null, decimals = 2): string | null {
  return value === null ? null : value.times(HUNDRED).toFixed(decimals);
}

/** Used by the DTO's own `@Matches` and by the specs, so the shape is declared in one place. */
export const ROI_MONEY_PATTERN = MONEY_PATTERN;
export const ROI_RATE_PATTERN = RATE_PATTERN;
export const ROI_HOURS_PATTERN = HOURS_PATTERN;
