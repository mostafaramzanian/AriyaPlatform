import {
  amountString,
  isRoundingMode,
  roundAmount,
  sumAmounts,
  toMoney,
  type Money,
  type RoundingMode,
} from './pricing-money';
import { DEFAULT_ROUNDING_MODE, ESTIMATE_STATUS, MONTHS_PER_YEAR } from './pricing-constants';
import type {
  AppliedAdjustment,
  BucketTotals,
  EngineResult,
  PricedLine,
  PricingBucket,
  PricingRecurrence,
} from './pricing-engine';

/**
 * PHASE 8.2: reading a SNAPSHOT back into an estimate — from the snapshot ALONE.
 *
 * WHY THIS IS A SEPARATE, PURE FILE. The claim the phase makes is that a stored estimate
 * can be reproduced "years later without the price list that produced it still existing".
 * That claim is only true if nothing in the reconstruction touches the price list, so this
 * file reads ONE row and nothing else — and because it is pure, the spec can assert the
 * strongest form of the property: reconstructing a freshly calculated estimate returns
 * EXACTLY what was calculated.
 *
 * `contractTotal` IS NOT A COLUMN, and does not need to be: it is the one-time total plus
 * the recurring total multiplied by the periods the CONTRACT covers, and every input to
 * that (the buckets, the recurrence, `contractMonths`, the rounding mode) is in the
 * snapshot. Storing it too would create a second copy that could disagree with the first.
 */

/** A row of `PricingEstimate`, as read — or the same shape with plain strings, for specs. */
export interface StoredEstimateRow {
  id: string;
  source: 'PUBLIC' | 'INTERNAL';
  catalogCode: string;
  catalogVersion: number;
  catalogVersionId: string | null;
  currencyCode: string;
  currencyScale: number;
  roundingMode: string;
  engineVersion: string;
  formulaVersion: string;
  input: unknown;
  lines: unknown;
  adjustments: unknown;
  assumptions: string[];
  /** Decimal columns. `toMoney` accepts a Prisma `Decimal` and an exact string alike. */
  subtotalAmount: unknown;
  discountAmount: unknown;
  taxAmount: unknown;
  oneTimeTotal: unknown;
  recurringMonthlyTotal: unknown;
  recurringAnnualTotal: unknown;
  firstYearTotal: unknown;
  createdAt: Date;
}

interface StoredSelection {
  packageCode: string;
  moduleCodes: string[];
  serviceCodes: string[];
  supportCode: string | null;
  licensedUsers: number;
  contractMonths: number;
  currencyCode: string;
}

/** The recurring period a set of lines implies. `NONE` when nothing recurs. */
export function recurrenceFromLines(lines: readonly PricedLine[]): PricingRecurrence {
  const subscription = lines.find((line) => line.chargeModel === 'SUBSCRIPTION');
  if (!subscription) return 'NONE';
  return subscription.recurrence;
}

/** A stored rounding mode, or the engine default when a row names one it does not know. */
export function modeOf(roundingMode: string): RoundingMode {
  return isRoundingMode(roundingMode) ? roundingMode : DEFAULT_ROUNDING_MODE;
}

/**
 * The per-bucket totals, rebuilt from the stored lines and adjustments.
 *
 * THE RECONSTRUCTION IS EXACT, not approximate: every stored amount is already at the
 * currency's scale, and adding scaled decimals needs no rounding.
 */
export function bucketsFromSnapshot(
  lines: readonly PricedLine[],
  adjustments: readonly AppliedAdjustment[],
  scale: number,
): { oneTime: BucketTotals; recurring: BucketTotals } {
  const build = (bucket: PricingBucket): BucketTotals => {
    const subtotal = sumAmounts(
      lines.filter((line) => line.bucket === bucket).map((line) => toMoney(line.lineTotal, 'lineTotal')),
    );
    const applied = adjustments.filter((adjustment) => adjustment.bucket === bucket && adjustment.applied);
    const discountTotal = sumAmounts(
      applied
        .filter((adjustment) => adjustment.kind === 'DISCOUNT')
        .map((adjustment) => toMoney(adjustment.amount, 'amount')),
    );
    const taxTotal = sumAmounts(
      applied.filter((adjustment) => adjustment.kind === 'TAX').map((adjustment) => toMoney(adjustment.amount, 'amount')),
    );

    return {
      bucket,
      subtotal: amountString(subtotal, scale),
      discountTotal: amountString(discountTotal, scale),
      taxTotal: amountString(taxTotal, scale),
      total: amountString(subtotal.minus(discountTotal).plus(taxTotal), scale),
    };
  };

  return { oneTime: build('ONE_TIME'), recurring: build('RECURRING') };
}

/**
 * A stored estimate, back as the engine's result. NO PRICE LIST IS READ HERE — that is the
 * whole point of the record: the version is a reference, not a dependency.
 */
export function reconstructEstimate(row: StoredEstimateRow): EngineResult {
  const scale = row.currencyScale;
  const mode = modeOf(row.roundingMode);
  const lines = (row.lines ?? []) as PricedLine[];
  const adjustments = (row.adjustments ?? []) as AppliedAdjustment[];
  const selection = (row.input ?? {}) as StoredSelection;
  const recurrence = recurrenceFromLines(lines);
  const buckets = bucketsFromSnapshot(lines, adjustments, scale);

  const oneTimeTotal = toMoney(row.oneTimeTotal, 'oneTimeTotal');
  const perPeriod = toMoney(buckets.recurring.total, 'recurringPeriodTotal');
  const contractMonths = Number.isSafeInteger(selection.contractMonths) ? selection.contractMonths : MONTHS_PER_YEAR;
  const periodsInContract =
    recurrence === 'MONTHLY'
      ? contractMonths
      : recurrence === 'ANNUAL'
        ? Math.ceil(contractMonths / MONTHS_PER_YEAR)
        : 0;
  const contractTotal =
    recurrence === 'NONE' ? oneTimeTotal : oneTimeTotal.plus(roundAmount(perPeriod.times(periodsInContract), scale, mode));

  return {
    estimateStatus: ESTIMATE_STATUS,
    engineVersion: row.engineVersion,
    formulaVersion: row.formulaVersion,
    catalogCode: row.catalogCode,
    catalogVersion: row.catalogVersion,
    catalogVersionId: row.catalogVersionId ?? '',
    currencyCode: row.currencyCode,
    currencyScale: scale,
    roundingMode: row.roundingMode,
    selection: {
      // Derived from the LINES rather than trusted from `input`: what was priced is a fact
      // about the calculation, and the stored lines are that fact.
      packageCode: lines.find((line) => line.kind === 'BASE_PACKAGE')?.refCode ?? selection.packageCode,
      moduleCodes: lines.filter((line) => line.kind === 'MODULE').map((line) => line.refCode),
      serviceCodes: lines.filter((line) => line.kind === 'SERVICE').map((line) => line.refCode),
      supportCode: lines.find((line) => line.kind === 'SUPPORT')?.refCode ?? null,
      licensedUsers: selection.licensedUsers,
      contractMonths,
      recurrence,
    },
    lines,
    adjustments,
    buckets,
    totals: {
      subtotalAmount: amountString(toMoney(row.subtotalAmount, 'subtotalAmount'), scale),
      discountTotal: amountString(toMoney(row.discountAmount, 'discountAmount'), scale),
      taxTotal: amountString(toMoney(row.taxAmount, 'taxAmount'), scale),
      oneTimeTotal: amountString(oneTimeTotal, scale),
      monthlyRecurringTotal: amountString(toMoney(row.recurringMonthlyTotal, 'recurringMonthlyTotal'), scale),
      annualRecurringTotal: amountString(toMoney(row.recurringAnnualTotal, 'recurringAnnualTotal'), scale),
      firstYearTotal: amountString(toMoney(row.firstYearTotal, 'firstYearTotal'), scale),
      contractTotal: amountString(contractTotal, scale),
    },
    assumptions: [...(row.assumptions ?? [])] as EngineResult['assumptions'],
  };
}

/** For the specs and the report: an amount at a currency's scale, from an exact string. */
export function amountAtScale(value: string | Money, scale: number): string {
  return amountString(toMoney(value, 'amount'), scale);
}