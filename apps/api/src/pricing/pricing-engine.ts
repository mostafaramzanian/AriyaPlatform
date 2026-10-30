import {
  MONEY_SCALE,
  ZERO,
  amountString,
  assertCurrencyScale,
  multiply,
  roundAmount,
  sumAmounts,
  toIntegerQuantity,
  toMoney,
  toRate,
  type Money,
  type RoundingMode,
} from './pricing-money';
import { PricingError, type PricingErrorCode } from './pricing.errors';
import {
  ESTIMATE_STATUS,
  MONTHS_PER_YEAR,
  PRICING_ASSUMPTIONS,
  PRICING_ENGINE_VERSION,
  PRICING_FORMULA_VERSION,
  PRICING_LIMITS,
  type PricingAssumption,
} from './pricing-constants';
import { ROUNDING_MODES, isRoundingMode } from './pricing-money';

/**
 * PHASE 8.2: THE CALCULATION. Pure, deterministic, and the only place a price is
 * computed from trusted data.
 *
 * WHAT IT NEVER DOES, and each of these is a test:
 *   - it never reads an amount from the request: the request names SELECTIONS, and
 *     the prices come from the version rows the caller read from the database;
 *   - it never converts a currency;
 *   - it never adds a one-time amount to a recurring one without naming the period
 *     the sum covers (`firstYearTotal` counts twelve months, and says so);
 *   - it never uses a JavaScript number for money;
 *   - it never rounds twice: each line total is rounded once to the currency's
 *     scale, and a bucket total is the exact sum of already-rounded line totals;
 *   - it never mutates its inputs.
 *
 * IT SEPARATES PRICING FROM ROI ON PURPOSE. 8.3's savings model must be free to
 * change its assumptions without changing a price or an issued document, so nothing
 * here knows what a customer might save.
 */

export type PricingBucket = 'ONE_TIME' | 'RECURRING';
export type PricingChargeModel = 'PERPETUAL' | 'SUBSCRIPTION' | 'ONE_TIME';
export type PricingRecurrence = 'NONE' | 'MONTHLY' | 'ANNUAL';
export type PricingQuantityBasis = 'FLAT' | 'PER_LICENSED_USER';
export type PricingItemKind = 'BASE_PACKAGE' | 'MODULE' | 'SERVICE' | 'SUPPORT';

/** A priced row as read from `PricingItem`. Amounts arrive as exact decimal strings. */
export interface EngineItem {
  refCode: string;
  kind: PricingItemKind;
  displayName: string;
  chargeModel: PricingChargeModel;
  recurrence: PricingRecurrence;
  quantityBasis: PricingQuantityBasis;
  unitPrice: string | Money;
  includedUsers: number;
  minUsers: number | null;
  maxUsers: number | null;
  unitLabel: string | null;
  requiresRefs: readonly string[];
  sortOrder: number;
}

export interface EngineDiscount {
  code: string;
  displayName: string;
  kind: 'PERCENT' | 'FIXED';
  value: string | Money;
  appliesTo: 'ONE_TIME' | 'RECURRING' | 'ALL';
  minUsers: number | null;
  appliesToRefs: readonly string[];
}

export interface EngineTax {
  code: string;
  displayName: string;
  rate: string | Money;
  appliesTo: 'ONE_TIME' | 'RECURRING' | 'ALL';
}

export interface EngineVersion {
  id: string;
  catalogCode: string;
  version: number;
  currencyCode: string;
  currencyScale: number;
  roundingMode: string;
  items: readonly EngineItem[];
  discounts: readonly EngineDiscount[];
  taxes: readonly EngineTax[];
}

/** What a caller may ask for. NOTHING here is an amount. */
export interface EngineSelection {
  packageCode: string;
  moduleCodes: readonly string[];
  serviceCodes: readonly string[];
  supportCode?: string | null;
  licensedUsers: number;
  contractMonths: number;
}

export interface PricedLine {
  refCode: string;
  kind: PricingItemKind;
  displayName: string;
  chargeModel: PricingChargeModel;
  recurrence: PricingRecurrence;
  bucket: PricingBucket;
  quantityBasis: PricingQuantityBasis;
  quantity: number;
  includedUsers: number;
  unitPrice: string;
  unitLabel: string | null;
  lineTotal: string;
}

export interface AppliedAdjustment {
  kind: 'DISCOUNT' | 'TAX';
  code: string;
  displayName: string;
  bucket: PricingBucket;
  rule: 'PERCENT' | 'FIXED' | 'RATE';
  ruleValue: string;
  baseAmount: string;
  amount: string;
  applied: boolean;
  reason?: string;
}

export interface BucketTotals {
  bucket: PricingBucket;
  subtotal: string;
  discountTotal: string;
  taxTotal: string;
  total: string;
}

export interface EngineResult {
  estimateStatus: typeof ESTIMATE_STATUS;
  engineVersion: string;
  formulaVersion: string;
  catalogCode: string;
  catalogVersion: number;
  catalogVersionId: string;
  currencyCode: string;
  currencyScale: number;
  roundingMode: string;
  selection: {
    packageCode: string;
    moduleCodes: string[];
    serviceCodes: string[];
    supportCode: string | null;
    licensedUsers: number;
    contractMonths: number;
    recurrence: PricingRecurrence;
  };
  lines: PricedLine[];
  adjustments: AppliedAdjustment[];
  buckets: { oneTime: BucketTotals; recurring: BucketTotals };
  totals: {
    subtotalAmount: string;
    discountTotal: string;
    taxTotal: string;
    oneTimeTotal: string;
    monthlyRecurringTotal: string;
    annualRecurringTotal: string;
    firstYearTotal: string;
    contractTotal: string;
  };
  assumptions: PricingAssumption[];
}

/** The two buckets an amount can live in. One-time and recurring never merge. */
export const BUCKETS: readonly PricingBucket[] = ['ONE_TIME', 'RECURRING'];

export function bucketFor(chargeModel: PricingChargeModel): PricingBucket {
  return chargeModel === 'SUBSCRIPTION' ? 'RECURRING' : 'ONE_TIME';
}

/** A `refCode` the database would also accept (`PricingItem_ref_code_format`). */
function assertRefCodeShape(refCode: unknown, field: string, code: PricingErrorCode): string {
  const trimmed = typeof refCode === 'string' ? refCode.trim() : '';
  if (!PRICING_LIMITS.refCodePattern.test(trimmed)) {
    throw new PricingError(code, `${field} is not a valid reference code.`, { field });
  }
  return trimmed;
}

function resolveItem(
  version: EngineVersion,
  refCode: string,
  kind: PricingItemKind,
  code: PricingErrorCode,
  field: string,
): EngineItem {
  const item = version.items.find((candidate) => candidate.refCode === refCode);
  if (!item) {
    throw new PricingError(code, `This price list prices no ${field} called "${refCode}".`, {
      [field]: refCode,
      catalogVersion: version.version,
    });
  }
  if (item.kind !== kind) {
    // The reference exists but is not what the request claimed it was. Saying so is
    // a refusal, not a disclosure: the caller already knew the code.
    throw new PricingError('PRICING_ITEM_KIND_MISMATCH', `"${refCode}" is a ${item.kind}, not a ${kind}.`, {
      refCode,
      expectedKind: kind,
      actualKind: item.kind,
    });
  }
  return item;
}

interface ResolvedSelection {
  items: EngineItem[];
  licensedUsers: number;
  contractMonths: number;
}

/**
 * EVERYTHING THAT CAN BE REFUSED BEFORE A NUMBER IS COMPUTED.
 *
 * The order is deliberate: the request's own shape, then the references it names,
 * then the dependencies between them, then the quantities. A caller that fixes the
 * first refusal it receives is never led further than it had to come, and each code
 * names one thing to fix.
 */
function resolveSelection(version: EngineVersion, selection: EngineSelection): ResolvedSelection {
  const licensedUsers = toIntegerQuantity(selection.licensedUsers, 'licensedUsers', 'PRICING_USER_COUNT_INVALID');
  if (licensedUsers < PRICING_LIMITS.minLicensedUsers || licensedUsers > PRICING_LIMITS.maxLicensedUsers) {
    throw new PricingError('PRICING_USER_COUNT_INVALID', 'licensedUsers is outside the range this deployment quotes for.', {
      min: PRICING_LIMITS.minLicensedUsers,
      max: PRICING_LIMITS.maxLicensedUsers,
    });
  }

  const contractMonths = toIntegerQuantity(
    selection.contractMonths ?? MONTHS_PER_YEAR,
    'contractMonths',
    'PRICING_CONTRACT_TERM_INVALID',
  );
  if (contractMonths < PRICING_LIMITS.minContractMonths || contractMonths > PRICING_LIMITS.maxContractMonths) {
    throw new PricingError('PRICING_CONTRACT_TERM_INVALID', 'contractMonths is outside the range this deployment quotes for.', {
      min: PRICING_LIMITS.minContractMonths,
      max: PRICING_LIMITS.maxContractMonths,
    });
  }

  const moduleCodes = [...(selection.moduleCodes ?? [])];
  const serviceCodes = [...(selection.serviceCodes ?? [])];
  if (moduleCodes.length > PRICING_LIMITS.maxModules || serviceCodes.length > PRICING_LIMITS.maxServices) {
    throw new PricingError('PRICING_SELECTION_LIMIT_EXCEEDED', 'The selection names more lines than one estimate may carry.', {
      maxModules: PRICING_LIMITS.maxModules,
      maxServices: PRICING_LIMITS.maxServices,
    });
  }
  if (new Set(moduleCodes).size !== moduleCodes.length || new Set(serviceCodes).size !== serviceCodes.length) {
    // A duplicate is refused rather than collapsed: the caller's intent is ambiguous
    // (twice the quantity? a copy-and-paste?), and guessing would price one of the two
    // readings without saying which.
    throw new PricingError('PRICING_DUPLICATE_SELECTION', 'The selection names the same reference more than once.', {});
  }

  const packageCode = assertRefCodeShape(selection.packageCode, 'packageCode', 'PRICING_PACKAGE_NOT_FOUND');
  const items: EngineItem[] = [
    resolveItem(version, packageCode, 'BASE_PACKAGE', 'PRICING_PACKAGE_NOT_FOUND', 'packageCode'),
  ];

  for (const raw of moduleCodes) {
    const code = assertRefCodeShape(raw, 'moduleCodes', 'PRICING_MODULE_NOT_FOUND');
    items.push(resolveItem(version, code, 'MODULE', 'PRICING_MODULE_NOT_FOUND', 'moduleCode'));
  }
  for (const raw of serviceCodes) {
    const code = assertRefCodeShape(raw, 'serviceCodes', 'PRICING_SERVICE_NOT_FOUND');
    items.push(resolveItem(version, code, 'SERVICE', 'PRICING_SERVICE_NOT_FOUND', 'serviceCode'));
  }
  if (selection.supportCode) {
    const code = assertRefCodeShape(selection.supportCode, 'supportCode', 'PRICING_SUPPORT_NOT_FOUND');
    items.push(resolveItem(version, code, 'SUPPORT', 'PRICING_SUPPORT_NOT_FOUND', 'supportCode'));
  }

  const selectedRefs = new Set(items.map((item) => item.refCode));
  for (const item of items) {
    for (const required of item.requiresRefs ?? []) {
      if (!selectedRefs.has(required)) {
        throw new PricingError(
          'PRICING_DEPENDENCY_UNSATISFIED',
          `"${item.refCode}" requires "${required}", which this selection does not include.`,
          { refCode: item.refCode, requiresRef: required, catalogVersion: version.version },
        );
      }
    }
  }

  for (const item of items) {
    if (item.minUsers !== null && item.minUsers !== undefined && licensedUsers < item.minUsers) {
      throw new PricingError('PRICING_USER_COUNT_OUT_OF_RANGE', `"${item.refCode}" is sold from ${item.minUsers} licensed users.`, {
        refCode: item.refCode,
        minUsers: item.minUsers,
        licensedUsers,
      });
    }
    if (item.maxUsers !== null && item.maxUsers !== undefined && licensedUsers > item.maxUsers) {
      throw new PricingError('PRICING_USER_COUNT_OUT_OF_RANGE', `"${item.refCode}" is sold up to ${item.maxUsers} licensed users.`, {
        refCode: item.refCode,
        maxUsers: item.maxUsers,
        licensedUsers,
      });
    }
  }

  return { items, licensedUsers, contractMonths };
}

function appliesToBucket(scope: 'ONE_TIME' | 'RECURRING' | 'ALL', bucket: PricingBucket): boolean {
  return scope === 'ALL' || scope === bucket;
}

/** The subtotal a discount is computed against: the lines it names, or the bucket. */
function discountBase(discount: EngineDiscount, bucketLines: readonly PricedLine[], subtotal: Money): Money {
  if (discount.appliesToRefs.length === 0) return subtotal;
  const named = new Set(discount.appliesToRefs);
  return sumAmounts(
    bucketLines.filter((line) => named.has(line.refCode)).map((line) => toMoney(line.lineTotal, 'lineTotal')),
  );
}

/**
 * THE CALCULATION.
 *
 * `version` is trusted data (it was read from `core_db`, from a version whose status
 * is PUBLISHED); `selection` is untrusted (it arrived from a browser or an operator)
 * and contributes no amount: it names references, a user count and a term, and
 * everything priced comes from the version.
 */
export function calculatePricingEstimate(version: EngineVersion, selection: EngineSelection): EngineResult {
  const scale = assertCurrencyScale(version.currencyScale, version.currencyCode);
  if (!isRoundingMode(version.roundingMode)) {
    throw new PricingError('PRICING_ROUNDING_UNSUPPORTED', `This price list declares an unsupported rounding mode: ${version.roundingMode}`, {
      supported: [...ROUNDING_MODES],
    });
  }
  const mode: RoundingMode = version.roundingMode;
  const { items, licensedUsers, contractMonths } = resolveSelection(version, selection);

  // THE LINE ORDER IS THE VERSION'S ORDER, NOT THE REQUEST'S. An estimate that re-ordered itself
  // when a browser sent the same modules in another sequence would make one configuration look
  // like two, and the request fingerprint canonicalises the selection lists on exactly this
  // assumption (`PricingEstimateService.fingerprintOf`).
  const ordered = [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.refCode.localeCompare(b.refCode));

  // One recurring period per estimate: monthly and annual totals are different sums,
  // and adding them would be the one arithmetic mistake this phase must not make.
  const recurrences = new Set(
    items.filter((item) => item.chargeModel === 'SUBSCRIPTION').map((item) => item.recurrence),
  );
  if (recurrences.size > 1) {
    throw new PricingError(
      'PRICING_MIXED_RECURRENCE',
      'This price list mixes monthly and annual subscriptions, so no single recurring period can be totalled.',
      { recurrences: [...recurrences].sort() },
    );
  }
  const recurrence: PricingRecurrence = recurrences.size === 1 ? [...recurrences][0] : 'NONE';

  const lines: PricedLine[] = ordered.map((item) => {
    const configured = toMoney(item.unitPrice, `PricingItem(${item.refCode}).unitPrice`);
    if (configured.isNegative()) {
      throw new PricingError('PRICING_AMOUNT_INVALID', `"${item.refCode}" has a negative unit price; a price list is not a credit note.`, {
        refCode: item.refCode,
      });
    }
    // THE ROUNDING RULE, IN ONE PLACE: the unit price is rounded to the CURRENCY's
    // scale BEFORE it multiplies, so the two numbers this estimate publishes multiply
    // to the third. A reader who checks `unitPrice x quantity` against `lineTotal`
    // gets the answer the engine got.
    const unitPrice = roundAmount(configured, scale, mode);
    const includedUsers = Number.isSafeInteger(item.includedUsers) ? Math.max(0, item.includedUsers) : 0;
    const quantity = item.quantityBasis === 'PER_LICENSED_USER' ? Math.max(0, licensedUsers - includedUsers) : 1;
    const lineTotal = roundAmount(multiply(unitPrice, quantity), scale, mode);

    return {
      refCode: item.refCode,
      kind: item.kind,
      displayName: item.displayName,
      chargeModel: item.chargeModel,
      recurrence: item.recurrence,
      bucket: bucketFor(item.chargeModel),
      quantityBasis: item.quantityBasis,
      quantity,
      includedUsers,
      unitPrice: amountString(unitPrice, scale),
      unitLabel: item.unitLabel,
      lineTotal: amountString(lineTotal, scale),
    };
  });

  const subtotals: Record<PricingBucket, Money> = {
    ONE_TIME: sumAmounts(lines.filter((line) => line.bucket === 'ONE_TIME').map((line) => toMoney(line.lineTotal, 'lineTotal'))),
    RECURRING: sumAmounts(lines.filter((line) => line.bucket === 'RECURRING').map((line) => toMoney(line.lineTotal, 'lineTotal'))),
  };

  const adjustments: AppliedAdjustment[] = [];
  const bucketTotals = {} as Record<PricingBucket, BucketTotals>;
  const assumptions = new Set<PricingAssumption>();

  for (const bucket of BUCKETS) {
    const subtotal = subtotals[bucket];
    const bucketLines = lines.filter((line) => line.bucket === bucket);

    // DISCOUNTS: independent of each other (no compounding), applied in `code` order so
    // the result cannot depend on row order, each computed against the ORIGINAL lines it
    // names, and capped in total at the bucket subtotal.
    let discountSum = ZERO;
    for (const discount of [...version.discounts].sort((a, b) => a.code.localeCompare(b.code))) {
      if (!appliesToBucket(discount.appliesTo, bucket)) continue;

      const ruleValue = toMoney(discount.value, `PricingDiscount(${discount.code}).value`, 'PRICING_DISCOUNT_INVALID');
      if (ruleValue.isNegative()) {
        throw new PricingError('PRICING_DISCOUNT_INVALID', `Discount "${discount.code}" is negative; a discount is not a surcharge.`, {
          code: discount.code,
        });
      }
      if (discount.kind === 'PERCENT' && ruleValue.greaterThan(1)) {
        throw new PricingError(
          'PRICING_DISCOUNT_INVALID',
          `Discount "${discount.code}" is a percentage written as a fraction and cannot exceed 1 (100%).`,
          { code: discount.code },
        );
      }

      const base = discountBase(discount, bucketLines, subtotal);
      const minUsers = discount.minUsers ?? null;
      if (minUsers !== null && licensedUsers < minUsers) {
        // Recorded as NOT applied, with the reason: a discount a customer expected and
        // did not receive is exactly the kind of thing a snapshot has to be able to
        // answer for.
        adjustments.push({
          kind: 'DISCOUNT',
          code: discount.code,
          displayName: discount.displayName,
          bucket,
          rule: discount.kind,
          ruleValue: amountString(ruleValue, MONEY_SCALE),
          baseAmount: amountString(base, scale),
          amount: amountString(ZERO, scale),
          applied: false,
          reason: 'MIN_USERS_NOT_MET',
        });
        continue;
      }

      const amount =
        discount.kind === 'PERCENT' ? roundAmount(base.times(ruleValue), scale, mode) : roundAmount(ruleValue, scale, mode);
      discountSum = discountSum.plus(amount);
      adjustments.push({
        kind: 'DISCOUNT',
        code: discount.code,
        displayName: discount.displayName,
        bucket,
        rule: discount.kind,
        ruleValue: amountString(ruleValue, MONEY_SCALE),
        baseAmount: amountString(base, scale),
        amount: amountString(amount, scale),
        applied: true,
      });
    }

    const discountCapped = discountSum.greaterThan(subtotal);
    const discountTotal = discountCapped ? subtotal : discountSum;
    if (discountCapped) assumptions.add(PRICING_ASSUMPTIONS.discountCapped);

    const taxableBase = subtotal.minus(discountTotal);
    let taxSum = ZERO;
    for (const tax of [...version.taxes].sort((a, b) => a.code.localeCompare(b.code))) {
      if (!appliesToBucket(tax.appliesTo, bucket)) continue;

      const rate = toRate(tax.rate, `PricingTax(${tax.code}).rate`);
      if (rate.isNegative() || rate.greaterThanOrEqualTo(1)) {
        throw new PricingError('PRICING_TAX_INVALID', `Tax "${tax.code}" must be a fraction in [0, 1).`, { code: tax.code });
      }
      const amount = roundAmount(taxableBase.times(rate), scale, mode);
      taxSum = taxSum.plus(amount);
      adjustments.push({
        kind: 'TAX',
        code: tax.code,
        displayName: tax.displayName,
        bucket,
        rule: 'RATE',
        ruleValue: rate.toFixed(6),
        baseAmount: amountString(taxableBase, scale),
        amount: amountString(amount, scale),
        applied: true,
      });
    }
    if (version.taxes.length === 0) assumptions.add(PRICING_ASSUMPTIONS.noTaxConfigured);

    bucketTotals[bucket] = {
      bucket,
      subtotal: amountString(subtotal, scale),
      discountTotal: amountString(discountTotal, scale),
      taxTotal: amountString(taxSum, scale),
      total: amountString(taxableBase.plus(taxSum), scale),
    };
  }

  // ---- THE TOTALS, EACH ONE NAMING ITS PERIOD -------------------------------
  const oneTimeTotal = toMoney(bucketTotals.ONE_TIME.total, 'oneTimeTotal');
  const perPeriod = toMoney(bucketTotals.RECURRING.total, 'recurringPeriodTotal');
  const periodsInContract =
    recurrence === 'MONTHLY' ? contractMonths : recurrence === 'ANNUAL' ? Math.ceil(contractMonths / MONTHS_PER_YEAR) : 0;
  const monthsCovered =
    recurrence === 'MONTHLY' ? contractMonths : recurrence === 'ANNUAL' ? periodsInContract * MONTHS_PER_YEAR : 0;

  const monthlyRecurringTotal =
    recurrence === 'MONTHLY'
      ? perPeriod
      : recurrence === 'ANNUAL'
        ? roundAmount(perPeriod.dividedBy(MONTHS_PER_YEAR), scale, mode)
        : ZERO;
  const annualRecurringTotal =
    recurrence === 'ANNUAL'
      ? perPeriod
      : recurrence === 'MONTHLY'
        ? roundAmount(perPeriod.times(MONTHS_PER_YEAR), scale, mode)
        : ZERO;
  const contractRecurringTotal = recurrence === 'NONE' ? ZERO : roundAmount(perPeriod.times(periodsInContract), scale, mode);

  // `firstYearTotal` adds a ONE-TIME total to TWELVE MONTHS of recurring charge, and
  // says so in its name and in the assumptions. It is never presented as "the price".
  const firstYearTotal = oneTimeTotal.plus(annualRecurringTotal);
  const contractTotal = oneTimeTotal.plus(contractRecurringTotal);

  assumptions.add(PRICING_ASSUMPTIONS.estimateOnly);
  assumptions.add(PRICING_ASSUMPTIONS.noCurrencyConversion);
  assumptions.add(PRICING_ASSUMPTIONS.bucketsNotAdded);
  assumptions.add(PRICING_ASSUMPTIONS.firstYearPeriod);
  assumptions.add(PRICING_ASSUMPTIONS.publishedVersionOnly);
  assumptions.add(PRICING_ASSUMPTIONS.employeeCountNotAPriceDriver);
  if (version.discounts.length === 0) assumptions.add(PRICING_ASSUMPTIONS.noDiscountConfigured);
  if (recurrence !== 'NONE' && monthsCovered > contractMonths) assumptions.add(PRICING_ASSUMPTIONS.partialPeriod);
  if (lines.some((line) => line.quantityBasis === 'PER_LICENSED_USER' && line.includedUsers > 0)) {
    assumptions.add(PRICING_ASSUMPTIONS.includedUsersDeducted);
  }

  return {
    estimateStatus: ESTIMATE_STATUS,
    engineVersion: PRICING_ENGINE_VERSION,
    formulaVersion: PRICING_FORMULA_VERSION,
    catalogCode: version.catalogCode,
    catalogVersion: version.version,
    catalogVersionId: version.id,
    currencyCode: version.currencyCode,
    currencyScale: scale,
    roundingMode: version.roundingMode,
    selection: {
      packageCode: items[0].refCode,
      moduleCodes: lines.filter((line) => line.kind === 'MODULE').map((line) => line.refCode),
      serviceCodes: lines.filter((line) => line.kind === 'SERVICE').map((line) => line.refCode),
      supportCode: lines.find((line) => line.kind === 'SUPPORT')?.refCode ?? null,
      licensedUsers,
      contractMonths,
      recurrence,
    },
    lines,
    adjustments,
    buckets: { oneTime: bucketTotals.ONE_TIME, recurring: bucketTotals.RECURRING },
    totals: {
      subtotalAmount: amountString(subtotals.ONE_TIME.plus(subtotals.RECURRING), scale),
      discountTotal: amountString(
        toMoney(bucketTotals.ONE_TIME.discountTotal, 'discountTotal').plus(
          toMoney(bucketTotals.RECURRING.discountTotal, 'discountTotal'),
        ),
        scale,
      ),
      taxTotal: amountString(
        toMoney(bucketTotals.ONE_TIME.taxTotal, 'taxTotal').plus(toMoney(bucketTotals.RECURRING.taxTotal, 'taxTotal')),
        scale,
      ),
      oneTimeTotal: amountString(oneTimeTotal, scale),
      monthlyRecurringTotal: amountString(monthlyRecurringTotal, scale),
      annualRecurringTotal: amountString(annualRecurringTotal, scale),
      firstYearTotal: amountString(firstYearTotal, scale),
      contractTotal: amountString(contractTotal, scale),
    },
    assumptions: [...assumptions],
  };
}
