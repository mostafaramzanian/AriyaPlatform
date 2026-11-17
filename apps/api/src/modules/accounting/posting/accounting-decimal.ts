/**
 * STAGE 8 — GENERAL LEDGER CORE: the ONE place money becomes arithmetic.
 *
 * WHY THIS FILE EXISTS AT ALL. `10` §D and `14` §F§7 fix one rule: every authoritative money value is a
 * PostgreSQL `NUMERIC` read as `Prisma.Decimal`, and **no JavaScript `number` ever touches a monetary value**.
 * `0.1 + 0.2` is `0.30000000000000004` in JavaScript, and a ledger built on that is a ledger whose trial
 * balance is a coincidence. `assertBalanced` therefore compares `Decimal`s, and `parseAmount` refuses a
 * `number` outright rather than coercing it: a JSON number means the *client* chose the precision of an
 * accounting amount (§D.6).
 *
 * THE REFUSALS, AND WHY EACH IS A REFUSAL RATHER THAN A ROUNDING
 * -------------------------------------------------------------
 *   1. **Not a decimal string** → `ACCOUNTING_AMOUNT_NOT_STRING` (422). `"1e3"`, `" 12"`, `"1,234.5"` and a
 *      JSON number are the same defect: the wire format is a plain decimal string and nothing else.
 *   2. **Finer than the currency exponent** → `ACCOUNTING_AMOUNT_PRECISION_INVALID` (422). An IRR amount with
 *      a fractional part would be *silently halved* by a rounding, so it is refused (§D.3 vector 3).
 *
 * WHAT THIS FILE DELIBERATELY DOES NOT DO: it does not round a posting amount to make an entry balance. That
 * is the one act that turns a detected imbalance into a hidden one (`INV-L1`: "no rounding away of a
 * difference"); the document-residual path of §D.5 is a separate function with its own caller, and Stage 8
 * does not implement it because rounding a *posting* is not part of the v1 posting contract.
 */
import { Prisma } from '../../../generated/accounting-client';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';

/** Money scale and rate scale as the schema declares them (`14` §F§7.2). Named, never spelled twice. */
export const MONEY_SCALE = 4;
export const RATE_SCALE = 10;

/** A decimal string: an optional sign, digits, and an optional fractional part. No exponent, no separator. */
const DECIMAL_STRING = /^-?\d{1,16}(\.\d{1,20})?$/;

/** Is this value a decimal string this core will accept? Exported so a DTO layer can share the grammar. */
export function isDecimalString(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_STRING.test(value);
}

/**
 * THE float door, closed at construction.
 *
 * `new Prisma.Decimal(0.1)` silently produces a Decimal of the float's *approximation*, which is why `10`
 * §D.8 vector 10 names it as a vector the guard must reject. Nothing in this module may construct a Decimal
 * from a `number`; this function is the assertion that enforces it, and every public parser calls it first.
 */
export function assertNotNumber(value: unknown, field: string): void {
  if (typeof value === 'number') {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID,
      `A monetary value must be a decimal string; a JSON number was received for "${field}".`,
      { field }
    );
  }
  if (typeof value === 'bigint' || typeof value === 'boolean') {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_NOT_STRING,
      `A monetary value must be a decimal string; "${field}" was not a string.`,
      { field }
    );
  }
}

/**
 * Parse one monetary value from the wire.
 *
 * `exponent` is the CURRENCY's exponent, and it is DATA (`0` for IRR, `2` for USD/EUR — `14` §F§7.2). The
 * check it enables is exact in both directions: an amount with MORE fractional digits than the currency can
 * represent is refused (never rounded), and an amount with fewer is accepted as-is — the `Decimal` keeps its
 * own scale, and PostgreSQL's `NUMERIC(20,4)` is the storage truth.
 */
export function parseAmount(value: unknown, field: string, exponent?: number): Prisma.Decimal {
  assertNotNumber(value, field);
  if (value === null || value === undefined || value === '') {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_NOT_STRING,
      `A monetary value must be a decimal string; "${field}" was empty.`,
      { field }
    );
  }
  if (!isDecimalString(value)) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_NOT_STRING,
      `"${field}" is not a decimal string (expected a plain decimal, not an exponent or a separator).`,
      { field }
    );
  }
  const decimal = new Prisma.Decimal(value);
  if (typeof exponent === 'number' && decimal.decimalPlaces() > exponent) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID,
      `"${field}" carries more fractional digits than the currency's exponent (${exponent}) can represent.`,
      { field, exponent, decimalPlaces: decimal.decimalPlaces() }
    );
  }
  return decimal;
}
/**
 * Parse one exchange rate. Rates are `NUMERIC(20,10)` and are never rounded to a currency exponent: a rate of
 * `0.0000238` must stay `0.0000238` (`10` §D.8 vector 8), because rounding it to two decimals would make the
 * converted amount wrong by orders of magnitude.
 *
 * A rate must be strictly positive: `0` and a negative rate are refused here, not later, because a zero rate
 * silently zeroes every converted amount and a negative one silently inverts a debit and a credit.
 */
export function parseRate(value: unknown, field: string): Prisma.Decimal {
  assertNotNumber(value, field);
  if (!isDecimalString(value)) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_NOT_STRING,
      `"${field}" is not a decimal string.`,
      { field }
    );
  }
  const rate = new Prisma.Decimal(value);
  if (rate.decimalPlaces() > RATE_SCALE) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID,
      `"${field}" carries more than ${RATE_SCALE} decimals, which the rate contract does not represent.`,
      { field, decimalPlaces: rate.decimalPlaces() }
    );
  }
  // `isPositive()` is TRUE FOR ZERO in this Decimal implementation (it tests the sign bit, and the sign of zero is
  // `+`), which is the defect the unit vector for `parseRate('0')` caught: a zero rate would have been accepted and
  // would have silently zeroed every converted amount. The refusal is therefore stated as the two facts that
  // actually mean "not a rate": it is zero, or it is negative.
  if (rate.isZero() || rate.isNegative()) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.RATE_MISSING,
      `"${field}" must be a rate greater than zero.`,
      { field }
    );
  }
  return rate;
}

/** The zero of the money domain, made once so no call site writes `new Prisma.Decimal(0)`. */
export const ZERO = new Prisma.Decimal('0');

/**
 * Exact sum over `Decimal`s.
 *
 * `reduce` with an explicit Decimal zero rather than `+`: the accumulator is a `Decimal` from its first
 * moment, so there is no intermediate JavaScript number for a large ledger's total to pass through.
 */
export function sumDecimals(values: readonly Prisma.Decimal[]): Prisma.Decimal {
  return values.reduce<Prisma.Decimal>((total, value) => total.plus(value), ZERO);
}

/** Exact zero test at the value's own scale. `Decimal('0.0000').isZero()` is `true`; `0 === -0` is not safe. */
export function isZero(value: Prisma.Decimal): boolean {
  return value.isZero();
}

/**
 * The canonical two-decimal-less rendering for LOGS AND IDS ONLY — never for storage, never for comparison.
 *
 * It exists because a diagnostic line has to print something, and `String(decimal)` is the Decimal's exact
 * `toString`, which is what a log should carry. Named so that a reviewer can see no call site is tempted to
 * parse its result back into arithmetic.
 */
export function describeDecimal(value: Prisma.Decimal): string {
  return value.toFixed();
}
