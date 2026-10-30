import {
  MONTHS_PER_YEAR,
  ROI_ASSUMPTIONS,
  ROI_COST_BASIS_REASONS,
  ROI_ENGINE_VERSION,
  ROI_FORMULA_VERSION,
  ROI_LIMITATIONS,
  type RoiAssumption,
  type RoiCostBasisReason,
  type RoiDataQuality,
  type RoiLimitation,
  type RoiScenario,
  type RoiScenarioProvenance,
} from './roi-constants';
import type { NormalizedRoiInput } from './roi-validation';
import { applyScenarioToRate, type ResolvedScenarioMultiplier } from './roi-scenarios';
import {
  ONE,
  ZERO,
  amountString,
  assertCurrencyScale,
  percentString,
  rateString,
  roundAmount,
  toMoney,
  toRate,
  type RoiMoney,
} from './roi-money';
import { ROI_ROUNDING_MODE } from './roi-money';

/**
 * PHASE 8.3 §5: THE CALCULATION. Pure, deterministic, and the only place a benefit is computed.
 *
 * WHAT IT NEVER DOES, and each of these is a test:
 *
 *   - it never reads the database, the environment, the clock or a request object;
 *   - it never invents a cost: an unavailable commercial cost is published as UNAVAILABLE and
 *     withholds the ROI, the payback and the net-benefit figures (§7);
 *   - it never turns a MISSING input into a zero. `recurringCosts: null` means the caller did not
 *     declare them, and every figure that would need a number there is `null`, not `0`;
 *   - it never adds a one-time cost to a recurring one without saying which period the sum covers
 *     (`firstYear.totalCosts` counts one-time + TWELVE MONTHS, and the result says so);
 *   - it never uses a JavaScript number for money;
 *   - it never rounds twice: each LINE is rounded once to the reporting scale, and a total is the
 *     exact sum of already-rounded lines, so the arithmetic a reader does on screen matches the
 *     number shown (the same rule PHASE 8.2's engine states for a price);
 *   - it never converts a currency. A quote in another currency is refused, not converted;
 *   - it never mutates its input.
 *
 * IT DOES NOT KNOW WHAT A PRICE IS. The one commercial figure it may consume arrives as an already
 * resolved `RoiCostQuote` — produced by `roi-pricing.adapter.ts` from PHASE 8.2's published price
 * list, or stated by the customer about itself — so "how much does Aria cost" and "what might this
 * be worth" stay two different calculations (§3).
 */

export type RoiResultStatus = 'FULL_ROI' | 'OPERATIONAL_SAVINGS_ONLY';

export type RoiCostBasisState = 'AVAILABLE' | 'UNAVAILABLE';

/**
 * WHERE THE COMMERCIAL COST CAME FROM, as the result publishes it.
 *
 * `VERIFIED_COMMERCIAL_PRICE` is the ONLY label that may be read as "this is Aria's price", and it
 * can be produced only by the pricing adapter reading the published price list. A number the
 * customer typed about Aria's cost is `CUSTOMER_ESTIMATE` and is labelled that way everywhere it
 * appears (§5E, §7). `UNAVAILABLE` carries a reason and NO amount field is ever populated.
 */
export interface RoiCostQuote {
  state: RoiCostBasisState;
  source: 'VERIFIED_COMMERCIAL_PRICE' | 'CUSTOMER_ESTIMATE' | 'UNAVAILABLE';
  /** Present when `state` is `UNAVAILABLE`: why, in the vocabulary the result publishes. */
  reason?: RoiCostBasisReason;
  currencyCode: string;
  /** From the price list when the quote came from one. It governs the reporting scale when it does. */
  currencyScale?: number;
  /** One-time implementation cost. Absent for an unavailable quote; `"0"` is a real zero. */
  oneTimeAmount?: string;
  /** Recurring cost per YEAR. Absent for an unavailable quote; `"0"` is a real zero. */
  annualRecurringAmount?: string;
  /** Where the figure came from inside the pricing domain, so a reader can trace it (§8). */
  pricingReference?: {
    estimateId: string;
    catalogCode: string;
    catalogVersion: number;
    engineVersion: string;
    formulaVersion: string;
  };
}

export interface RoiPublishedCostBasis {
  state: RoiCostBasisState;
  /**
   * `NONE` is a fourth value here even though `RoiCostQuote` has three: the quote describes what
   * came BACK, while this describes what the RESULT rests on — and "the caller put no commercial
   * cost in scope" is a published fact, distinct from "a cost was asked for and could not be read".
   */
  source: RoiCostQuote['source'] | 'NONE';
  reason?: RoiCostBasisReason;
  currencyCode: string;
  oneTimeAmount: string | null;
  annualRecurringAmount: string | null;
  firstYearAmount: string | null;
  pricingReference?: RoiCostQuote['pricingReference'];
}

export type RoiPublishedLineCategory = 'LABOR' | 'AVOIDED_SYSTEM_COST' | 'REWORK' | 'OTHER_BENEFIT';

/** One published money line. `quality` travels with it so the UI can mark what is unverified. */
export interface RoiPublishedLine {
  code: string;
  label: string | null;
  category: RoiPublishedLineCategory;
  annualAmount: string;
  quality: RoiDataQuality;
  /** For a labour line: the rate the scenario actually applied, and whether it hit the ceiling. */
  effectiveRate?: string;
  capped?: boolean;
  /** For an avoided system cost: the share that is expected to REMAIN. */
  retainedAmount?: string;
  /** For an avoided system cost: whether the customer declared the whole cost avoidable. */
  fullyRetired?: boolean;
}

export interface RoiPublishedAnnual {
  laborSavings: string;
  avoidedSystemCosts: string;
  reworkSavings: string;
  otherBenefits: string;
  grossBenefits: string;
  /** `null` when the caller did not declare recurring costs. NEVER `"0"` in that case. */
  recurringCosts: string | null;
  /** `null` for the same reason: a net benefit needs a cost stream that is known. */
  netOperatingBenefit: string | null;
  /** What the customer says it will KEEP paying on systems retired only in part. Never a benefit. */
  retainedSystemCosts: string;
}

export interface RoiPublishedFirstYear {
  grossBenefits: string;
  oneTimeCosts: string | null;
  recurringCosts: string | null;
  /** One-time + twelve months of recurring, from the SAME period. Never one without the other. */
  totalCosts: string | null;
  netBenefit: string | null;
}

export interface RoiPublishedYear {
  year: number;
  oneTimeCosts: string | null;
  recurringCosts: string | null;
  grossBenefits: string;
  netCashFlow: string | null;
  cumulativeNetCashFlow: string | null;
}

export interface RoiPublishedRoi {
  status: 'AVAILABLE' | 'NOT_APPLICABLE';
  percent: string | null;
  evaluationPeriodYears: number;
  cumulativeBenefits: string | null;
  cumulativeCosts: string | null;
  reason: string | null;
}

export interface RoiPublishedPayback {
  status: 'AVAILABLE' | 'NOT_REACHED_WITHIN_EVALUATION_PERIOD' | 'NOT_APPLICABLE';
  /** WHOLE months, rounded UP: "eight months" is a claim four decimal places cannot support. */
  months: number | null;
  method: 'CUMULATIVE_CASH_FLOW_MONTHLY_INTERPOLATION';
  reason: string | null;
}

export interface RoiScenarioResult {
  scenario: RoiScenario;
  laborSavingsRateMultiplier: string;
  multiplierProvenance: RoiScenarioProvenance;
  lines: RoiPublishedLine[];
  annual: RoiPublishedAnnual;
  firstYear: RoiPublishedFirstYear;
  evaluationPeriod: RoiPublishedYear[];
  roi: RoiPublishedRoi;
  payback: RoiPublishedPayback;
  /** Scenario-level remarks: which lines were capped, and which inputs were absent. */
  notes: string[];
}

/**
 * THE ENTRY POINT. Deterministic: the same `input` and `quote` always produce a byte-identical
 * result, whatever the process, the clock or the deployment says.
 */
export function calculateRoi(input: NormalizedRoiInput, quote: RoiCostQuote): RoiCalculationResult {
  const costBasis = resolveCostBasis(input, quote);

  /*
   * ONE SCALE FOR THE WHOLE ANSWER. When a price list supplied the cost, its scale governs every
   * figure in the response — a verified price and an estimate cannot sit in one table quoted to
   * different precisions. When there is no price list figure, the declared display convention
   * governs. The result says which of the two applied.
   */
  const usesPriceListScale =
    costBasis.state === 'AVAILABLE' &&
    costBasis.source === 'VERIFIED_COMMERCIAL_PRICE' &&
    quote.currencyCode === input.currencyCode &&
    quote.currencyScale !== undefined;

  const currencyScale = usesPriceListScale
    ? assertCurrencyScale(quote.currencyScale, quote.currencyCode)
    : input.currencyScale;

  const scenarios = input.scenarios.map((scenario) =>
    calculateScenario(input, costBasis, scenario, currencyScale),
  );

  const anyUnverifiedInput =
    input.labor.some((line) => line.confidence !== 'CUSTOMER_PROVIDED') ||
    input.systemCosts.some((line) => line.confidence !== 'CUSTOMER_PROVIDED') ||
    (input.rework !== null && input.rework.confidence !== 'CUSTOMER_PROVIDED');

  const verifiedPricePresent = costBasis.source === 'VERIFIED_COMMERCIAL_PRICE';

  const status: RoiResultStatus =
    costBasis.state === 'AVAILABLE' &&
    input.recurringCosts !== null &&
    scenarios.length > 0 &&
    scenarios.every((scenario) => scenario.roi.status === 'AVAILABLE')
      ? 'FULL_ROI'
      : 'OPERATIONAL_SAVINGS_ONLY';

  return {
    status,
    engineVersion: ROI_ENGINE_VERSION,
    formulaVersion: ROI_FORMULA_VERSION,
    currencyCode: input.currencyCode,
    currencyScale,
    reportingScaleBasis: usesPriceListScale ? 'PRICE_LIST_SCALE' : 'DISPLAY_CONVENTION',
    roundingMode: ROI_ROUNDING_MODE,
    evaluationPeriodYears: input.evaluationPeriodYears,
    firstYearMonths: MONTHS_PER_YEAR,
    costBasis,
    scenarios,
    comparison: scenarios.map((scenario) => ({
      scenario: scenario.scenario,
      annualGrossBenefits: scenario.annual.grossBenefits,
      annualNetOperatingBenefit: scenario.annual.netOperatingBenefit,
      firstYearNetBenefit: scenario.firstYear.netBenefit,
      roiPercent: scenario.roi.percent,
      paybackMonths: scenario.payback.months,
    })),
    dataQuality: {
      missingInputs: [...input.missingInputs],
      unverifiedInputPresent: anyUnverifiedInput,
      verifiedCommercialPricePresent: verifiedPricePresent,
      statement: dataQualityStatement(anyUnverifiedInput, verifiedPricePresent, input.missingInputs.length > 0),
    },
    laborCapacity: laborCapacity(input),
    assumptions: [
      ...input.assumptions,
      // The scale's provenance is decided HERE, because only this function knows whether a price
      // list governed the figures. Publishing the display-convention assumption unconditionally
      // would be a claim about a decision that had not been made yet.
      ...(usesPriceListScale ? [] : [ROI_ASSUMPTIONS.reportingScale]),
    ],
    limitations: [...ROI_LIMITATIONS],
  };
}

/**
 * THE RESULT, as the service returns it. Every monetary field is a STRING at `currencyScale` or
 * `null` — never a number, and never a zero standing in for an unknown.
 */
export interface RoiCalculationResult {
  status: RoiResultStatus;
  engineVersion: string;
  formulaVersion: string;
  currencyCode: string;
  currencyScale: number;
  /** Where the reporting scale came from: a price list's scale, or a declared display convention. */
  reportingScaleBasis: 'PRICE_LIST_SCALE' | 'DISPLAY_CONVENTION';
  roundingMode: string;
  evaluationPeriodYears: number;
  firstYearMonths: number;
  costBasis: RoiPublishedCostBasis;
  scenarios: RoiScenarioResult[];
  /** The three scenarios side by side, ready for the comparison table §11 asks for. */
  comparison: {
    scenario: RoiScenario;
    annualGrossBenefits: string;
    annualNetOperatingBenefit: string | null;
    firstYearNetBenefit: string | null;
    roiPercent: string | null;
    paybackMonths: number | null;
  }[];
  /** §7 — what the reader is entitled to know about how reliable the numbers are. */
  dataQuality: {
    missingInputs: string[];
    unverifiedInputPresent: boolean;
    verifiedCommercialPricePresent: boolean;
    statement: string;
  };
  /** The declared-hours audit: what the customer said exists, and what the engine actually counted. */
  laborCapacity: {
    declaredMonthlyHours: string;
    claimedMonthlyHours: string;
    claimedShare: string;
    statement: string;
  };
  assumptions: RoiAssumption[];
  limitations: RoiLimitation[];
}

/**
 * A sentence a page can print verbatim, built from the same facts the machine-readable fields
 * carry. It exists so the UI does not have to re-derive the honesty rules — and so a page that
 * ignores the structured fields still cannot claim more than the data supports.
 */
function dataQualityStatement(
  unverified: boolean,
  verifiedPrice: boolean,
  hasMissing: boolean,
): string {
  const parts: string[] = [];
  parts.push('ESTIMATE_BASED_ON_THE_CALLER_ENTERED_ASSUMPTIONS');
  parts.push(unverified ? 'SOME_INPUTS_ARE_CUSTOMER_ESTIMATES_NOT_MEASUREMENTS' : 'ALL_INPUTS_ARE_CUSTOMER_PROVIDED');
  parts.push(
    verifiedPrice
      ? 'THE_COMMERCIAL_COST_IS_A_VERIFIED_PUBLISHED_PRICE'
      : 'NO_VERIFIED_ARIA_PRICE_IS_INCLUDED',
  );
  if (hasMissing) {
    parts.push('SOME_FIGURES_ARE_WITHHELD_BECAUSE_AN_INPUT_IS_MISSING');
  }
  return parts.join('|');
}

/**
 * §4E/§7 — THE COST BASIS: the one place where "we do not know the price" stops being a number.
 *
 * THREE THINGS IT REFUSES TO DO.
 *
 *   1. It never converts a currency. A price list that quotes USD while the estimate is in EUR
 *      produces an UNAVAILABLE basis with `THE_PRICE_LIST_QUOTES_A_DIFFERENT_CURRENCY`, because a
 *      converted figure would be a figure nobody published.
 *   2. It never substitutes the customer's estimate for a verified price, or the other way round.
 *      The label a figure carries is decided here and travels with it.
 *   3. It never publishes a zero for an unavailable figure. `null` and `"0"` remain different
 *      answers all the way to the response (§7).
 */
function resolveCostBasis(input: NormalizedRoiInput, quote: RoiCostQuote): RoiPublishedCostBasis {
  const quoteScaleIsUsable =
    quote.state === 'AVAILABLE' &&
    quote.currencyCode === input.currencyCode &&
    quote.currencyScale !== undefined;

  const scale = quoteScaleIsUsable ? assertCurrencyScale(quote.currencyScale, quote.currencyCode) : input.currencyScale;

  const unavailable = (reason: RoiCostBasisReason): RoiPublishedCostBasis => ({
    state: 'UNAVAILABLE',
    source: 'UNAVAILABLE',
    reason,
    currencyCode: input.currencyCode,
    oneTimeAmount: null,
    annualRecurringAmount: null,
    firstYearAmount: null,
  });

  if (input.costBasisSource === 'NONE') {
    /*
     * `NONE` IS NOT `UNAVAILABLE`, AND THE DIFFERENCE IS PUBLISHED.
     *
     * Both states mean "this result rests on no commercial figure", but for opposite reasons:
     * `UNAVAILABLE` is a figure that was ASKED FOR and could not be read, while `NONE` is a caller
     * who chose to leave the platform's cost out of scope. The first is a gap in the answer; the
     * second is a decision by the person who asked. So the state and the reason are shared with the
     * other unavailable cases, and the SOURCE is not: it says `NONE`.
     */
    return { ...unavailable(ROI_COST_BASIS_REASONS.none), source: 'NONE' };
  }

  if (input.costBasisSource === 'CUSTOMER_ESTIMATE') {
    if (input.customerEstimate === null) {
      return unavailable(ROI_COST_BASIS_REASONS.none);
    }

    const oneTime = roundAmount(input.customerEstimate.oneTime, scale);
    const annualRecurring = roundAmount(input.customerEstimate.annualRecurring, scale);

    return {
      state: 'AVAILABLE',
      source: 'CUSTOMER_ESTIMATE',
      currencyCode: input.currencyCode,
      oneTimeAmount: amountString(oneTime, scale),
      annualRecurringAmount: amountString(annualRecurring, scale),
      firstYearAmount: amountString(oneTime.plus(annualRecurring), scale),
    };
  }

  if (quote.state !== 'AVAILABLE') {
    return unavailable(quote.reason ?? ROI_COST_BASIS_REASONS.pricingUnavailable);
  }

  if (quote.currencyCode !== input.currencyCode) {
    return unavailable(ROI_COST_BASIS_REASONS.currencyNotConverted);
  }

  const oneTime = roundAmount(toMoney(quote.oneTimeAmount ?? '0', 'costBasis.oneTimeAmount'), scale);
  const annualRecurring = roundAmount(
    toMoney(quote.annualRecurringAmount ?? '0', 'costBasis.annualRecurringAmount'),
    scale,
  );

  const basis: RoiPublishedCostBasis = {
    state: 'AVAILABLE',
    source: 'VERIFIED_COMMERCIAL_PRICE',
    currencyCode: input.currencyCode,
    oneTimeAmount: amountString(oneTime, scale),
    annualRecurringAmount: amountString(annualRecurring, scale),
    firstYearAmount: amountString(oneTime.plus(annualRecurring), scale),
  };

  if (quote.pricingReference !== undefined) {
    basis.pricingReference = quote.pricingReference;
  }

  return basis;
}

/**
 * §5A, PUBLISHED AS AN AUDIT. The customer declares a pool of monthly hours
 * (`people x hoursPerPersonPerMonth` summed over the lines) and claims a realisable share of it.
 * Reporting both makes "we only counted the share you declared" checkable rather than promised —
 * and it is the number that shows a scenario's ceiling at work.
 */
function laborCapacity(input: NormalizedRoiInput): RoiCalculationResult['laborCapacity'] {
  const declared = input.labor.reduce(
    (total, line) => total.plus(line.hoursPerPersonPerMonth.times(line.peopleInvolved)),
    ZERO,
  );

  // The arithmetic for `claimed` is done once, at the EXPECTED rate, because the capacity figure is
  // a property of the request and not of a scenario; each scenario's own effective rates appear on
  // its lines.
  const claimed = input.labor.reduce(
    (total, line) =>
      total.plus(line.hoursPerPersonPerMonth.times(line.peopleInvolved).times(line.realizableSavingsRate)),
    ZERO,
  );

  const share = declared.greaterThan(ZERO) ? claimed.dividedBy(declared) : ZERO;

  return {
    declaredMonthlyHours: amountString(declared, 2),
    claimedMonthlyHours: amountString(claimed, 2),
    claimedShare: rateString(share),
    statement: 'DECLARED_HOURS_AND_THE_REALISABLE_SHARE_THE_CALLER_CLAIMED',
  };
}

/**
 * ONE SCENARIO, CALCULATED FROM SCRATCH.
 *
 * The scenario changes exactly one thing — the share of the declared hours each labour line may
 * claim — and then the whole arithmetic runs again. It does NOT scale a total, because scaling a
 * total would scale the rework saving and the avoided licence too, and those are the customer's own
 * figures rather than a percentage of anything (§6).
 */
function calculateScenario(
  input: NormalizedRoiInput,
  costBasis: RoiPublishedCostBasis,
  scenarioEntry: ResolvedScenarioMultiplier,
  scale: number,
): RoiScenarioResult {
  const notes: string[] = [];
  const multiplier = toRate(scenarioEntry.multiplier, 'scenario.laborSavingsRateMultiplier');
  const lines: RoiPublishedLine[] = [];

  let laborSavings = ZERO;
  let avoidedSystemCosts = ZERO;
  let reworkSavings = ZERO;
  let otherBenefits = ZERO;
  let retainedSystemCosts = ZERO;

  for (const line of input.labor) {
    const { effectiveRate, capped } = applyScenarioToRate(line.realizableSavingsRate, multiplier);

    if (capped) {
      notes.push(`LABOUR_RATE_CAPPED_AT_THE_DECLARED_HOURS:${line.code}`);
    }

    const annualAmount = roundAmount(
      line.hoursPerPersonPerMonth
        .times(line.peopleInvolved)
        .times(effectiveRate)
        .times(line.loadedHourlyCost)
        .times(MONTHS_PER_YEAR),
      scale,
    );

    laborSavings = laborSavings.plus(annualAmount);

    lines.push({
      code: line.code,
      label: line.label ?? null,
      category: 'LABOR',
      annualAmount: amountString(annualAmount, scale),
      quality: line.confidence,
      effectiveRate: rateString(effectiveRate),
      capped,
    });
  }

  for (const cost of input.systemCosts) {
    const avoidable = roundAmount(cost.annualAvoidableAmount, scale);
    const retained = roundAmount(cost.annualRetainedAmount, scale);

    avoidedSystemCosts = avoidedSystemCosts.plus(avoidable);
    retainedSystemCosts = retainedSystemCosts.plus(retained);

    lines.push({
      code: cost.code,
      label: cost.label ?? null,
      category: 'AVOIDED_SYSTEM_COST',
      annualAmount: amountString(avoidable, scale),
      quality: cost.confidence,
      retainedAmount: amountString(retained, scale),
      fullyRetired: cost.avoidableRate.equals(ONE),
    });
  }

  if (input.rework !== null) {
    const annualAmount = roundAmount(input.rework.annualAvoidableAmount, scale);
    reworkSavings = annualAmount;

    lines.push({
      code: input.rework.systemCode === undefined ? 'rework' : `rework.${input.rework.systemCode}`,
      label: input.rework.systemCode ?? null,
      category: 'REWORK',
      annualAmount: amountString(annualAmount, scale),
      quality: input.rework.confidence,
    });
  }

  for (const benefit of input.otherBenefits) {
    const annualAmount = roundAmount(benefit.annualAmount, scale);
    otherBenefits = otherBenefits.plus(annualAmount);

    lines.push({
      code: benefit.code,
      label: benefit.label ?? null,
      category: 'OTHER_BENEFIT',
      annualAmount: amountString(annualAmount, scale),
      quality: benefit.confidence,
    });
  }

  // §5D — "only include benefits that are separately defined and validated": every line above came
  // from its own declaration, and none of them is derived from another.
  const grossBenefits = laborSavings.plus(avoidedSystemCosts).plus(reworkSavings).plus(otherBenefits);

  /*
   * §4F/§5E — THE RECURRING SIDE, AND THE THREE DIFFERENT ANSWERS IT CAN BE.
   *
   *   - an AVAILABLE basis supplies the platform's own recurring charge (a price list's annual
   *     recurring total, or the customer's stated figure);
   *   - `source: NONE` puts the platform charge OUT OF SCOPE, which is a scope decision the CALLER
   *     made and not a zero this engine invented — it is published as a note;
   *   - an UNAVAILABLE basis means nobody knows it, so `platformRecurring` is `null` and every
   *     figure that would need it is withheld. THIS is the difference between "unknown" and "zero".
   */
  let platformRecurring: RoiMoney | null;

  if (costBasis.source === 'UNAVAILABLE') {
    platformRecurring = null;
  } else if (costBasis.source === 'NONE') {
    platformRecurring = ZERO;
    notes.push('NO_PLATFORM_RECURRING_COST_IS_IN_SCOPE');
  } else {
    platformRecurring = roundAmount(
      toMoney(costBasis.annualRecurringAmount as string, 'costBasis.annualRecurringAmount'),
      scale,
    );
  }

  const otherRecurring = input.recurringCosts === null ? null : roundAmount(input.recurringCosts.annualTotal, scale);

  const recurringCosts =
    platformRecurring === null || otherRecurring === null ? null : platformRecurring.plus(otherRecurring);

  const netOperatingBenefit = recurringCosts === null ? null : grossBenefits.minus(recurringCosts);

  const annual: RoiPublishedAnnual = {
    laborSavings: amountString(laborSavings, scale),
    avoidedSystemCosts: amountString(avoidedSystemCosts, scale),
    reworkSavings: amountString(reworkSavings, scale),
    otherBenefits: amountString(otherBenefits, scale),
    grossBenefits: amountString(grossBenefits, scale),
    recurringCosts: recurringCosts === null ? null : amountString(recurringCosts, scale),
    netOperatingBenefit: netOperatingBenefit === null ? null : amountString(netOperatingBenefit, scale),
    retainedSystemCosts: amountString(retainedSystemCosts, scale),
  };

  const oneTimeCosts =
    costBasis.oneTimeAmount === null
      ? null
      : roundAmount(toMoney(costBasis.oneTimeAmount, 'costBasis.oneTimeAmount'), scale);

  return {
    scenario: scenarioEntry.scenario,
    laborSavingsRateMultiplier: scenarioEntry.multiplier,
    multiplierProvenance: scenarioEntry.provenance,
    lines,
    annual,
    ...buildPeriods(grossBenefits, oneTimeCosts, recurringCosts, input.evaluationPeriodYears, scale),
    notes,
  };
}

/**
 * §5F/§5I — THE PERIODS, AND THE ONE SUMMATION THAT IS ALLOWED TO MIX THEM.
 *
 * `firstYear.totalCosts = one-time + twelve months of recurring`, and BOTH halves must be known for
 * the sum to exist: a first-year total built from a known one-time cost and an UNKNOWN recurring one
 * would be the "unknown treated as zero" failure this phase exists to prevent. It is `null` in that
 * case, and so is the net benefit that would have followed from it.
 *
 * The multi-year table uses a CUMULATIVE CASH FLOW, not a constant monthly benefit: the one-time
 * costs land in year 1, which is exactly why a "first-year ROI" and a "three-year ROI" are different
 * questions. There is no discount rate and no NPV here — introducing one would require a rate
 * convention nobody has agreed, so it is left out rather than guessed (§5I). The assumption
 * `NO_DISCOUNT_RATE_AND_NO_NPV_APPLIED` says so in the payload.
 */
function buildPeriods(
  grossBenefits: RoiMoney,
  oneTimeCosts: RoiMoney | null,
  recurringCosts: RoiMoney | null,
  evaluationPeriodYears: number,
  scale: number,
): Pick<RoiScenarioResult, 'firstYear' | 'evaluationPeriod' | 'roi' | 'payback'> {
  const firstYearTotalCosts =
    oneTimeCosts === null || recurringCosts === null ? null : oneTimeCosts.plus(recurringCosts);

  const firstYearNetBenefit = firstYearTotalCosts === null ? null : grossBenefits.minus(firstYearTotalCosts);

  const firstYear: RoiPublishedFirstYear = {
    grossBenefits: amountString(grossBenefits, scale),
    oneTimeCosts: oneTimeCosts === null ? null : amountString(oneTimeCosts, scale),
    recurringCosts: recurringCosts === null ? null : amountString(recurringCosts, scale),
    totalCosts: firstYearTotalCosts === null ? null : amountString(firstYearTotalCosts, scale),
    netBenefit: firstYearNetBenefit === null ? null : amountString(firstYearNetBenefit, scale),
  };

  const evaluationPeriod: RoiPublishedYear[] = [];
  const annualNetOperating = recurringCosts === null ? null : grossBenefits.minus(recurringCosts);
  let cumulative = ZERO;

  for (let year = 1; year <= evaluationPeriodYears; year += 1) {
    // The one-time costs belong to YEAR ONE. Later years carry recurring costs only — the
    // distinction that makes a three-year ROI larger than a one-year ROI for the right reason.
    const yearOneTime = year === 1 ? oneTimeCosts : oneTimeCosts === null ? null : ZERO;
    const netCashFlow =
      annualNetOperating === null || yearOneTime === null ? null : annualNetOperating.minus(yearOneTime);

    if (netCashFlow !== null) {
      cumulative = cumulative.plus(netCashFlow);
    }

    evaluationPeriod.push({
      year,
      oneTimeCosts: yearOneTime === null ? null : amountString(yearOneTime, scale),
      recurringCosts: recurringCosts === null ? null : amountString(recurringCosts, scale),
      grossBenefits: amountString(grossBenefits, scale),
      netCashFlow: netCashFlow === null ? null : amountString(netCashFlow, scale),
      cumulativeNetCashFlow: netCashFlow === null ? null : amountString(cumulative, scale),
    });
  }

  return {
    firstYear,
    evaluationPeriod,
    ...computeRoiAndPayback(
      grossBenefits,
      oneTimeCosts,
      recurringCosts,
      evaluationPeriodYears,
      evaluationPeriod,
      scale,
    ),
  };
}

/**
 * §5G/§5H — ROI AND PAYBACK, OR AN HONEST STATEMENT THAT NEITHER IS AVAILABLE.
 *
 * The reasons a percentage is WITHHELD rather than computed:
 *
 *   - the costs are not fully known (no verified price, no stated estimate, or no declaration of the
 *     recurring side) — a return needs a denominator that exists;
 *   - the cumulative cost is zero — dividing by it is not a large number, it is an undefined one.
 *
 * And the reason a percentage is REPORTED whatever its sign: a NEGATIVE return is a real result and
 * this engine exists to show it, not to make the number look good.
 */
function computeRoiAndPayback(
  grossBenefits: RoiMoney,
  oneTimeCosts: RoiMoney | null,
  recurringCosts: RoiMoney | null,
  evaluationPeriodYears: number,
  evaluationPeriod: readonly RoiPublishedYear[],
  scale: number,
): { roi: RoiPublishedRoi; payback: RoiPublishedPayback } {
  const method = 'CUMULATIVE_CASH_FLOW_MONTHLY_INTERPOLATION' as const;

  const notApplicable = (reason: string): { roi: RoiPublishedRoi; payback: RoiPublishedPayback } => ({
    roi: {
      status: 'NOT_APPLICABLE',
      percent: null,
      evaluationPeriodYears,
      cumulativeBenefits: null,
      cumulativeCosts: null,
      reason,
    },
    payback: { status: 'NOT_APPLICABLE', months: null, method, reason },
  });

  if (oneTimeCosts === null || recurringCosts === null) {
    return notApplicable('COSTS_ARE_NOT_FULLY_KNOWN_SO_NO_RETURN_IS_REPORTED');
  }

  const cumulativeBenefits = grossBenefits.times(evaluationPeriodYears);
  const cumulativeCosts = oneTimeCosts.plus(recurringCosts.times(evaluationPeriodYears));

  if (cumulativeCosts.lessThanOrEqualTo(ZERO)) {
    return notApplicable('TOTAL_COSTS_ARE_ZERO_OR_UNAVAILABLE');
  }

  const percent = cumulativeBenefits.minus(cumulativeCosts).dividedBy(cumulativeCosts);

  return {
    roi: {
      status: 'AVAILABLE',
      percent: percentString(percent),
      evaluationPeriodYears,
      cumulativeBenefits: amountString(cumulativeBenefits, scale),
      cumulativeCosts: amountString(cumulativeCosts, scale),
      reason: null,
    },
    payback: computePayback(evaluationPeriod, method),
  };
}

/**
 * §5H — PAYBACK BY CUMULATIVE CASH FLOW, NEVER BY `initialCost / monthlyNetBenefit`.
 *
 * §5H names that division as something not to use without validating it, and this function refuses
 * to do it at all: it walks the year-by-year cash flow, finds the first year whose END is not
 * negative, and interpolates WITHIN that year at that year's own monthly rate. A year whose net cash
 * flow is zero or negative can never produce a payback (a flat or worsening line does not recover an
 * investment), so it is carried forward rather than divided by.
 *
 * The answer is reported in WHOLE MONTHS, rounded UP: "eight months" is the strongest claim this
 * input data supports, and `7.4` would suggest a precision that a customer's own estimate of "about
 * eighteen hours a month" does not have.
 */
function computePayback(
  evaluationPeriod: readonly RoiPublishedYear[],
  method: RoiPublishedPayback['method'],
): RoiPublishedPayback {
  let cumulative = ZERO;

  for (const year of evaluationPeriod) {
    if (year.netCashFlow === null) {
      return { status: 'NOT_APPLICABLE', months: null, method, reason: 'CASH_FLOW_IS_NOT_FULLY_KNOWN' };
    }

    const flow = toMoney(year.netCashFlow, 'evaluationPeriod.netCashFlow');
    const before = cumulative;
    cumulative = cumulative.plus(flow);

    if (flow.lessThanOrEqualTo(ZERO) || cumulative.lessThan(ZERO)) {
      continue;
    }

    const deficit = before.negated();
    const monthlyFlow = flow.dividedBy(MONTHS_PER_YEAR);
    const monthsIntoYear = deficit.dividedBy(monthlyFlow);
    const months = monthsIntoYear.plus((year.year - 1) * MONTHS_PER_YEAR).ceil();

    return { status: 'AVAILABLE', months: months.toNumber(), method, reason: null };
  }

  return {
    status: 'NOT_REACHED_WITHIN_EVALUATION_PERIOD',
    months: null,
    method,
    reason: 'CUMULATIVE_NET_CASH_FLOW_IS_STILL_NEGATIVE_AT_THE_END_OF_THE_PERIOD',
  };
}
