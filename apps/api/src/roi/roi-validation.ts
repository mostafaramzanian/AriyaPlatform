import {
  MONTHS_PER_YEAR,
  ROI_ACTIVITY_GROUPS,
  ROI_ASSUMPTIONS,
  ROI_COST_CATEGORIES,
  ROI_DEFAULT_EVALUATION_YEARS,
  ROI_INPUT_CONFIDENCE,
  ROI_LIMITS,
  type RoiActivityGroup,
  type RoiAssumption,
  type RoiCostCategory,
  type RoiInputConfidence,
} from './roi-constants';
import {
  ROI_OTHER_BENEFIT_BASES,
  type RoiCostBasisSource,
  type RoiImplementationCostInput,
  type RoiInput,
  type RoiLaborProcess,
  type RoiOrganizationProfile,
  type RoiOtherBenefit,
  type RoiOtherBenefitBasis,
  type RoiPricingSelection,
  type RoiRecurringCosts,
  type RoiReworkInput,
  type RoiSystemCost,
} from './roi-input';
import {
  ONE,
  ROI_CURRENCY_PATTERN,
  ZERO,
  assertCurrencyScale,
  sumAmounts,
  toHours,
  toMoney,
  toQuantity,
  toRate,
  type RoiMoney,
} from './roi-money';
import { RoiError, type RoiErrorCode } from './roi.errors';
import { resolveScenarioMultipliers, type ResolvedScenarioMultiplier } from './roi-scenarios';

/**
 * PHASE 8.3 §4/§7: validation that a SCHEMA CANNOT EXPRESS.
 *
 * The DTO in `dto/roi-estimate.dto.ts` already refuses a wrong shape (`whitelist: true` and
 * `forbidNonWhitelisted: true` in the bootstrap), a negative amount, a rate of `1.5`, an unknown
 * activity group and an oversized array. This file adds the rules that need to see the WHOLE
 * request at once:
 *
 *   - two processes may not share a `code`;
 *   - two processes in one `activityGroup` need the caller's explicit acknowledgement;
 *   - an avoided-cost line and a rework line may not describe the same system, because retiring a
 *     system and still paying its errors cannot both be true;
 *   - the rework basis must be exactly one of the two accepted forms;
 *   - a monthly and an annual figure for the SAME recurring cost may not both appear;
 *   - a request with no benefit it can calculate is refused rather than answered with zeroes.
 *
 * IT DOES NOT READ THE DATABASE, THE ENVIRONMENT OR THE CLOCK. Packages are passed in and varied
 * by tests, exactly as PHASE 8.2's engine does.
 */

/** A rate that names a percentage, as a fraction. `> 1` is refused: 120% of a month is not a month. */
function readRate(value: string, field: string, code: RoiErrorCode = 'ROI_RATE_OUT_OF_RANGE'): RoiMoney {
  const rate = toRate(value, field);
  if (rate.lessThan(ZERO) || rate.greaterThan(ONE)) {
    throw new RoiError(code, `${field} must be a fraction between 0 and 1`, { field, value });
  }
  return rate;
}

/** An amount that may be zero but never negative. */
function readAmount(value: string, field: string): RoiMoney {
  const amount = toMoney(value, field);
  if (amount.lessThan(ZERO)) {
    throw new RoiError('ROI_AMOUNT_NEGATIVE', `${field} must not be negative`, { field });
  }
  return amount;
}

/** A whole count inside its declared bound. */
function readCount(value: unknown, field: string, max: number, min = 0): number {
  const count = toQuantity(value, field);
  if (count < min || count > max) {
    throw new RoiError('ROI_QUANTITY_OUT_OF_RANGE', `${field} must be between ${min} and ${max}`, {
      field,
      min,
      max,
    });
  }
  return count;
}

/**
 * §5A — THE labour formula's only input produced from the request:
 *
 *     monthlyHoursSaved = peopleInvolved x hoursPerPersonPerMonth x realizableSavingsRate
 *     annualLaborSavings = monthlyHoursSaved x loadedHourlyCost x 12
 *
 * The MULTIPLICATION ORDER is fixed here rather than left to the caller, because `x` is exact only
 * for the order it is performed in once rounding is involved: hours are multiplied and scaled
 * first, the money is applied last, and the result is rounded exactly once, by the caller, at the
 * currency's scale. Nothing rounds a rate.
 */
export interface NormalizedLaborProcess {
  code: string;
  label?: string;
  activityGroup: RoiActivityGroup;
  confidence: RoiInputConfidence;
  peopleInvolved: number;
  hoursPerPersonPerMonth: RoiMoney;
  realizableSavingsRate: RoiMoney;
  loadedHourlyCost: RoiMoney;
  /** Exact (unrounded) annual saving for THIS process at the rate the customer entered. */
  annualSavingsAtCustomerRate: RoiMoney;
}

export interface NormalizedSystemCost {
  code: string;
  label?: string;
  category: RoiCostCategory;
  confidence: RoiInputConfidence;
  annualAmount: RoiMoney;
  avoidableRate: RoiMoney;
  /** The share of the cost the customer says will actually disappear. */
  annualAvoidableAmount: RoiMoney;
  /** The share the customer says will REMAIN — reported, never spent as a benefit. */
  annualRetainedAmount: RoiMoney;
}

export interface NormalizedRework {
  systemCode?: string;
  confidence: RoiInputConfidence;
  annualReworkCost: RoiMoney;
  avoidableReworkRate: RoiMoney;
  annualAvoidableAmount: RoiMoney;
  /** Which of the two accepted bases produced `annualReworkCost`. */
  basis: 'CUSTOMER_DECLARED_ANNUAL_REWORK_COST' | 'ERROR_COUNT_X_AVERAGE_IMPACT';
}

export interface NormalizedOtherBenefit {
  code: string;
  label?: string;
  basis: RoiOtherBenefitBasis;
  confidence: RoiInputConfidence;
  annualAmount: RoiMoney;
}

export interface NormalizedRecurringCosts {
  /** Exact, unrounded annual total of everything the customer says it will keep paying. */
  annualTotal: RoiMoney;
  /** Per line, so the UI can show what makes up the total. */
  lines: { field: string; annualAmount: RoiMoney; normalisedFromMonthly: boolean }[];
  monthlyNormalised: boolean;
}

/**
 * §5/§11 — the scale reported amounts are rounded to, and WHY IT IS NOT A PRICE SCALE.
 *
 * A price list declares its own scale (`PricingCurrency.scale`, seeded IRR/IRT `0` and
 * USD/EUR/AED `2` by PHASE 8.2's migration), and when a verified price is in the answer that scale
 * governs the whole result — the two figures are shown side by side, so they must be the same kind
 * of number. When there is no verified price the answer is an operational estimate, and quoting it
 * to four decimals would be the "artificially precise result" §6 forbids; so the display scale
 * falls back to `2`, and to `0` for the two currencies the platform's own table declares as having
 * no minor unit. This is a DISPLAY CONVENTION, and the result says so through
 * `AMOUNTS_ROUNDED_TO_A_DECLARED_DISPLAY_SCALE_NOT_A_PRICE_SCALE`.
 */
export const ROI_DEFAULT_REPORTING_SCALE = 2;
export const ROI_ZERO_DECIMAL_CURRENCIES = ['IRR', 'IRT'] as const;

export function resolveReportingScale(currencyCode: string, authoritativeScale?: number): number {
  if (authoritativeScale !== undefined) {
    return assertCurrencyScale(authoritativeScale, currencyCode);
  }
  return (ROI_ZERO_DECIMAL_CURRENCIES as readonly string[]).includes(currencyCode) ? 0 : ROI_DEFAULT_REPORTING_SCALE;
}

export interface NormalizedOrganization {
  companySize?: string;
  departments: number;
  systemsUnderEvaluation: number;
  modules: readonly string[];
  annualTransactionVolume?: number;
}

/**
 * The request, resolved into exact decimals and checked for internal consistency. Every field the
 * calculator reads is here; nothing it reads is raw wire text.
 */
export interface NormalizedRoiInput {
  currencyCode: string;
  currencyScale: number;
  evaluationPeriodYears: number;
  organization: NormalizedOrganization;
  labor: NormalizedLaborProcess[];
  systemCosts: NormalizedSystemCost[];
  /** `null` means NOT DECLARED — a missing input, never a zero benefit. */
  rework: NormalizedRework | null;
  otherBenefits: NormalizedOtherBenefit[];
  /** `null` means NOT DECLARED — a missing input that withholds the full ROI (§4F). */
  recurringCosts: NormalizedRecurringCosts | null;
  costBasisSource: RoiCostBasisSource;
  /** Present only for `CUSTOMER_ESTIMATE`, and labelled as such everywhere it is published. */
  customerEstimate: { oneTime: RoiMoney; annualRecurring: RoiMoney } | null;
  /** Present only for `VERIFIED_PRICE`. The adapter turns it into a quote from the price list. */
  pricingSelection: RoiPricingSelection | null;
  scenarios: ResolvedScenarioMultiplier[];
  /** The qualifiers this request earned, accumulated as it was normalized. */
  assumptions: RoiAssumption[];
  /** Fields the calculation WANTED and did not get. Each one is reported; none becomes a zero. */
  missingInputs: string[];
  overlappingLaborAcknowledged: boolean;
}

function assertSlug(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ROI_LIMITS.refCodePattern.test(value.trim())) {
    throw new RoiError('ROI_INPUT_INVALID', `${field} must be a slug-shaped reference code`, { field });
  }
  return value.trim();
}

function assertConfidence(value: unknown, field: string): RoiInputConfidence {
  if (typeof value !== 'string' || !(ROI_INPUT_CONFIDENCE as readonly string[]).includes(value)) {
    throw new RoiError('ROI_INPUT_INVALID', `${field} must be one of the declared confidence classes`, {
      field,
      supported: [...ROI_INPUT_CONFIDENCE],
    });
  }
  return value as RoiInputConfidence;
}

/** Codes are the keys a report groups by, so a duplicate is refused rather than merged. */
function assertUniqueCodes(codes: readonly string[], field: string): void {
  const seen = new Set<string>();
  for (const code of codes) {
    if (seen.has(code)) {
      throw new RoiError('ROI_DUPLICATE_BENEFIT_CODE', `${field} contains the code ${code} twice`, {
        field,
        code,
      });
    }
    seen.add(code);
  }
}

/**
 * Turn a request into exact decimals, or refuse it. THE calculator's only entry point for input.
 *
 * IT ADDS NO NUMBER THAT WAS NOT SUPPLIED. The one value it produces that no field contains is
 * each labour line's annual saving, and that is the FORMULA (§5A) applied to the customer's own
 * four inputs. There is no default rate, no default cost, no default hours and no default
 * recurring charge anywhere in this function — the only defaults are the evaluation period and the
 * display scale, both declared constants that the result publishes.
 *
 * IT DOES NOT KNOW WHAT A PRICE IS EITHER. `currencyScale` starts as the display convention and
 * `roi-calculator.ts` replaces it with the price list's scale when a verified price is part of the
 * answer — the one place that can know whether that happened.
 */
export function normalizeRoiInput(input: RoiInput): NormalizedRoiInput {
  const assumptions = new Set<RoiAssumption>();
  const missingInputs: string[] = [];

  const currencyCode = String(input?.currencyCode ?? '')
    .trim()
    .toUpperCase();

  if (!ROI_CURRENCY_PATTERN.test(currencyCode)) {
    throw new RoiError('ROI_CURRENCY_UNSUPPORTED', 'currencyCode must be a three-letter currency code', {
      field: 'currencyCode',
    });
  }

  const currencyScale = resolveReportingScale(currencyCode);

  const evaluationPeriodYears =
    input.evaluationPeriodYears === undefined
      ? ROI_DEFAULT_EVALUATION_YEARS
      : readCount(
          input.evaluationPeriodYears,
          'evaluationPeriodYears',
          ROI_LIMITS.maxEvaluationPeriodYears,
          ROI_LIMITS.minEvaluationPeriodYears,
        );

  // The qualifiers that are true of EVERY result this engine produces, added once.
  assumptions.add(ROI_ASSUMPTIONS.estimateOnly);
  assumptions.add(ROI_ASSUMPTIONS.noAriaBenchmark);
  assumptions.add(ROI_ASSUMPTIONS.periodsAreLabelled);
  assumptions.add(ROI_ASSUMPTIONS.noCurrencyConversion);
  assumptions.add(ROI_ASSUMPTIONS.oneTimeAndRecurringSeparate);
  assumptions.add(ROI_ASSUMPTIONS.firstYearPeriod);
  assumptions.add(ROI_ASSUMPTIONS.benefitImmediatelyRealised);
  assumptions.add(ROI_ASSUMPTIONS.noDiscountRate);
  assumptions.add(ROI_ASSUMPTIONS.scenarioSpread);

  const organization = normalizeOrganization(input.organization);

  const laborEntries = assertBoundedArray(
    input.laborProcesses ?? [],
    'laborProcesses',
    ROI_LIMITS.maxLaborProcesses,
  ) as readonly RoiLaborProcess[];

  const labor = laborEntries.map((entry, index) =>
    normalizeLaborProcess(entry, `laborProcesses[${index}]`, assumptions),
  );
  assertUniqueCodes(
    labor.map((line) => line.code),
    'laborProcesses',
  );

  /*
   * §4B — THE OVERLAP RULE. Two processes in the same declared activity group, both claiming a
   * realisable saving, are the same activity described twice until the caller says otherwise. The
   * refusal is the DEFAULT and the acknowledgement is explicit, because the failure mode this
   * prevents (a doubled benefit) is invisible in the result: it produces a plausible number.
   */
  const acknowledged = input.overlappingLaborAcknowledged === true;
  const claimedGroups = new Map<string, number>();

  for (const line of labor) {
    if (line.annualSavingsAtCustomerRate.greaterThan(ZERO)) {
      claimedGroups.set(line.activityGroup, (claimedGroups.get(line.activityGroup) ?? 0) + 1);
    }
  }

  const overlappingGroups = [...claimedGroups.entries()].filter(([, count]) => count > 1).map(([group]) => group);

  if (overlappingGroups.length > 0) {
    if (!acknowledged) {
      throw new RoiError(
        'ROI_LABOR_OVERLAP_UNACKNOWLEDGED',
        'Two labour processes claim savings in the same activity group. Merge them, or acknowledge that both are counted.',
        { activityGroups: overlappingGroups },
      );
    }
    assumptions.add(ROI_ASSUMPTIONS.overlappingLaborAcknowledged);
  }

  const systemCostEntries = assertBoundedArray(
    input.systemCosts ?? [],
    'systemCosts',
    ROI_LIMITS.maxSystemCosts,
  ) as readonly RoiSystemCost[];

  const systemCosts = systemCostEntries.map((entry, index) =>
    normalizeSystemCost(entry, `systemCosts[${index}]`, assumptions),
  );
  assertUniqueCodes(
    systemCosts.map((line) => line.code),
    'systemCosts',
  );

  // §7: an absent collection and an empty one are different statements — one is missing, the
  // other is a declaration that there is nothing to declare.
  if (input.systemCosts === undefined) {
    missingInputs.push('systemCosts');
  }
  if (input.laborProcesses === undefined) {
    missingInputs.push('laborProcesses');
  }

  const rework =
    input.rework === undefined
      ? null
      : normalizeRework(input.rework, 'rework', systemCosts);

  if (rework === null) {
    missingInputs.push('rework');
    assumptions.add(ROI_ASSUMPTIONS.noReworkDeclared);
  }

  const otherEntries = assertBoundedArray(
    input.otherAnnualBenefits ?? [],
    'otherAnnualBenefits',
    ROI_LIMITS.maxLaborProcesses,
  ) as readonly RoiOtherBenefit[];

  const otherBenefits = otherEntries.map((entry, index) =>
    normalizeOtherBenefit(entry, `otherAnnualBenefits[${index}]`),
  );
  assertUniqueCodes(
    otherBenefits.map((line) => line.code),
    'otherAnnualBenefits',
  );

  const recurringCosts = normalizeRecurringCosts(input.recurringCosts, 'recurringCosts', assumptions);
  if (recurringCosts === null) {
    /*
     * §4F — THE MISSING INPUT THAT WITHHOLDS THE FULL ROI. Every other absent input makes the
     * estimate narrower; an absent recurring-cost declaration makes it WRONG in the customer's
     * favour, because the net benefit would be computed as if Aria cost nothing to keep running.
     * So it is reported here, and `roi-estimate.service.ts` refuses to publish a full ROI while it
     * is present (the caller still gets the operational savings, clearly labelled).
     */
    missingInputs.push('recurringCosts');
  }

  const implementationCost = normalizeImplementationCost(
    input.implementationCost,
    'implementationCost',
    assumptions,
  );

  const hasCalculableBenefit =
    labor.some((line) => line.annualSavingsAtCustomerRate.greaterThan(ZERO)) ||
    systemCosts.some((line) => line.annualAvoidableAmount.greaterThan(ZERO)) ||
    otherBenefits.some((line) => line.annualAmount.greaterThan(ZERO)) ||
    (rework !== null && rework.annualAvoidableAmount.greaterThan(ZERO));

  if (!hasCalculableBenefit) {
    throw new RoiError(
      'ROI_NO_BENEFIT_INPUT',
      'No benefit in this request has a value the engine can calculate. Enter at least one labour saving, avoidable cost, rework saving or declared benefit.',
      { missingInputs: [...missingInputs] },
    );
  }

  if (missingInputs.length > 0) {
    assumptions.add(ROI_ASSUMPTIONS.missingExcludedNotZero);
  }

  return {
    currencyCode,
    currencyScale,
    evaluationPeriodYears,
    organization,
    labor,
    systemCosts,
    rework,
    otherBenefits,
    recurringCosts,
    costBasisSource: implementationCost.source,
    customerEstimate: implementationCost.customerEstimate,
    pricingSelection: implementationCost.pricingSelection,
    scenarios: resolveScenarioMultipliers(input.scenarioOverrides),
    assumptions: [...assumptions],
    missingInputs,
    overlappingLaborAcknowledged: acknowledged,
  };
}

function normalizeOrganization(profile: RoiOrganizationProfile | undefined): NormalizedOrganization {
  const modules = (profile?.modules ?? []).map((module, index) =>
    assertSlug(module, `organization.modules[${index}]`),
  );

  if (modules.length > ROI_LIMITS.maxModules) {
    throw new RoiError('ROI_LIMIT_EXCEEDED', `organization.modules may not contain more than ${ROI_LIMITS.maxModules} entries`, {
      field: 'organization.modules',
      max: ROI_LIMITS.maxModules,
    });
  }

  const organization: NormalizedOrganization = {
    departments: readCount(profile?.departments ?? 0, 'organization.departments', ROI_LIMITS.maxDepartments),
    systemsUnderEvaluation: readCount(
      profile?.systemsUnderEvaluation ?? 0,
      'organization.systemsUnderEvaluation',
      ROI_LIMITS.maxSystemCosts,
    ),
    modules,
  };

  if (profile?.companySize !== undefined) {
    organization.companySize = profile.companySize;
  }

  if (profile?.annualTransactionVolume !== undefined) {
    organization.annualTransactionVolume = readCount(
      profile.annualTransactionVolume,
      'organization.annualTransactionVolume',
      ROI_LIMITS.maxErrorCount,
    );
  }

  return organization;
}

/** §4B/§5A — one labour line, resolved to the exact annual saving the customer's numbers imply. */
function normalizeLaborProcess(
  entry: RoiLaborProcess,
  field: string,
  assumptions: Set<RoiAssumption>,
): NormalizedLaborProcess {
  const code = assertSlug(entry?.code, `${field}.code`);

  if (!(ROI_ACTIVITY_GROUPS as readonly string[]).includes(String(entry?.activityGroup))) {
    throw new RoiError('ROI_INPUT_INVALID', `${field}.activityGroup must be a declared activity group`, {
      field: `${field}.activityGroup`,
      supported: [...ROI_ACTIVITY_GROUPS],
    });
  }

  const peopleInvolved = readCount(entry.peopleInvolved, `${field}.peopleInvolved`, ROI_LIMITS.maxPeoplePerProcess);
  const hoursPerPersonPerMonth = toHours(entry.hoursPerPersonPerMonth, `${field}.hoursPerPersonPerMonth`);
  const ceiling = toHours(ROI_LIMITS.maxHoursPerPersonPerMonth, `${field}.hoursPerPersonPerMonth`);

  if (hoursPerPersonPerMonth.greaterThan(ceiling)) {
    throw new RoiError(
      'ROI_HOURS_OUT_OF_RANGE',
      `${field}.hoursPerPersonPerMonth may not exceed ${ROI_LIMITS.maxHoursPerPersonPerMonth} hours, the length of a month`,
      { field: `${field}.hoursPerPersonPerMonth`, max: ROI_LIMITS.maxHoursPerPersonPerMonth },
    );
  }

  const realizableSavingsRate = readRate(entry.realizableSavingsRate, `${field}.realizableSavingsRate`);
  const loadedHourlyCost = readAmount(entry.loadedHourlyCost, `${field}.loadedHourlyCost`);
  const confidence = assertConfidence(entry.confidence, `${field}.confidence`);

  // §5A, in this order and no other: hours first, the rate second, the money last.
  const annualSavingsAtCustomerRate = hoursPerPersonPerMonth
    .times(peopleInvolved)
    .times(realizableSavingsRate)
    .times(loadedHourlyCost)
    .times(MONTHS_PER_YEAR);

  if (annualSavingsAtCustomerRate.greaterThan(ZERO)) {
    assumptions.add(ROI_ASSUMPTIONS.laborRateIsCustomerClaim);
  }

  const line: NormalizedLaborProcess = {
    code,
    activityGroup: entry.activityGroup,
    confidence,
    peopleInvolved,
    hoursPerPersonPerMonth,
    realizableSavingsRate,
    loadedHourlyCost,
    annualSavingsAtCustomerRate,
  };

  if (entry.label !== undefined) {
    line.label = entry.label;
  }

  return line;
}

/** §4C — one existing system cost, split into the share that goes and the share that stays. */
function normalizeSystemCost(
  entry: RoiSystemCost,
  field: string,
  assumptions: Set<RoiAssumption>,
): NormalizedSystemCost {
  const code = assertSlug(entry?.code, `${field}.code`);

  if (!(ROI_COST_CATEGORIES as readonly string[]).includes(String(entry?.category))) {
    throw new RoiError('ROI_INPUT_INVALID', `${field}.category must be a declared cost category`, {
      field: `${field}.category`,
      supported: [...ROI_COST_CATEGORIES],
    });
  }

  const annualAmount = readAmount(entry.annualAmount, `${field}.annualAmount`);
  const avoidableRate = readRate(entry.avoidableRate, `${field}.avoidableRate`);
  const confidence = assertConfidence(entry.confidence, `${field}.confidence`);

  const annualAvoidableAmount = annualAmount.times(avoidableRate);
  const annualRetainedAmount = annualAmount.minus(annualAvoidableAmount);

  if (avoidableRate.greaterThan(ZERO)) {
    assumptions.add(ROI_ASSUMPTIONS.avoidedCostsRequireRetirement);
  }
  if (avoidableRate.greaterThan(ZERO) && avoidableRate.lessThan(1)) {
    assumptions.add(ROI_ASSUMPTIONS.partialAvoidableShare);
  }

  const line: NormalizedSystemCost = {
    code,
    category: entry.category,
    confidence,
    annualAmount,
    avoidableRate,
    annualAvoidableAmount,
    annualRetainedAmount,
  };

  if (entry.label !== undefined) {
    line.label = entry.label;
  }

  return line;
}

/**
 * §4D — one rework line, with the two overlap guards that make it safe to add to a total.
 *
 *   1. EXACTLY ONE COST BASIS. Both, or neither, is refused rather than resolved.
 *   2. A RETIRED SYSTEM CANNOT ALSO HAVE ERROR COSTS. If the customer says a system's cost is
 *      100% avoidable, its errors are expected to disappear WITH the system: claiming both is
 *      counting the same benefit twice, once as a licence and once as its consequences.
 */
function normalizeRework(
  entry: RoiReworkInput,
  field: string,
  systemCosts: readonly NormalizedSystemCost[],
): NormalizedRework {
  const confidence = assertConfidence(entry?.confidence, `${field}.confidence`);
  const avoidableReworkRate = readRate(entry?.avoidableReworkRate, `${field}.avoidableReworkRate`);

  const hasDeclaredCost = entry?.currentAnnualReworkCost !== undefined;
  const hasErrorCount = entry?.currentAnnualErrorCount !== undefined;
  const hasAverageImpact = entry?.averageImpactPerError !== undefined;

  if (hasDeclaredCost && (hasErrorCount || hasAverageImpact)) {
    throw new RoiError(
      'ROI_REWORK_BASIS_AMBIGUOUS',
      `${field} declares both a total annual rework cost and the error figures that produce it; state one`,
      { field },
    );
  }

  if (!hasDeclaredCost && !(hasErrorCount && hasAverageImpact)) {
    throw new RoiError(
      'ROI_REWORK_BASIS_REQUIRED',
      `${field} must state either currentAnnualReworkCost or both currentAnnualErrorCount and averageImpactPerError`,
      { field },
    );
  }

  let annualReworkCost: RoiMoney;
  let basis: NormalizedRework['basis'];

  if (hasDeclaredCost) {
    annualReworkCost = readAmount(entry.currentAnnualReworkCost as string, `${field}.currentAnnualReworkCost`);
    basis = 'CUSTOMER_DECLARED_ANNUAL_REWORK_COST';
  } else {
    const errorCount = readCount(entry.currentAnnualErrorCount, `${field}.currentAnnualErrorCount`, ROI_LIMITS.maxErrorCount);
    const averageImpact = readAmount(entry.averageImpactPerError as string, `${field}.averageImpactPerError`);
    annualReworkCost = averageImpact.times(errorCount);
    basis = 'ERROR_COUNT_X_AVERAGE_IMPACT';
  }

  const rework: NormalizedRework = {
    confidence,
    annualReworkCost,
    avoidableReworkRate,
    annualAvoidableAmount: annualReworkCost.times(avoidableReworkRate),
    basis,
  };

  if (entry.systemCode !== undefined) {
    const systemCode = assertSlug(entry.systemCode, `${field}.systemCode`);
    const system = systemCosts.find((candidate) => candidate.code === systemCode);

    if (!system) {
      throw new RoiError('ROI_INPUT_INVALID', `${field}.systemCode must name a declared system cost`, {
        field: `${field}.systemCode`,
        code: systemCode,
      });
    }

    if (system.avoidableRate.equals(ONE)) {
      throw new RoiError(
        'ROI_BENEFIT_OVERLAP',
        `${field} claims error savings on the system "${systemCode}", whose cost is declared 100% avoidable. Retiring a system and still paying its errors cannot both be true.`,
        { field: `${field}.systemCode`, code: systemCode },
      );
    }

    rework.systemCode = systemCode;
  }

  return rework;
}

/** §5D — a benefit declared on its own terms, so it cannot be a second copy of one already above. */
function normalizeOtherBenefit(entry: RoiOtherBenefit, field: string): NormalizedOtherBenefit {
  const code = assertSlug(entry?.code, `${field}.code`);

  if (!(ROI_OTHER_BENEFIT_BASES as readonly string[]).includes(String(entry?.basis))) {
    throw new RoiError('ROI_INPUT_INVALID', `${field}.basis must be a declared benefit basis`, {
      field: `${field}.basis`,
      supported: [...ROI_OTHER_BENEFIT_BASES],
    });
  }

  const benefit: NormalizedOtherBenefit = {
    code,
    basis: entry.basis as RoiOtherBenefitBasis,
    confidence: assertConfidence(entry.confidence, `${field}.confidence`),
    annualAmount: readAmount(entry.annualAmount, `${field}.annualAmount`),
  };

  if (entry.label !== undefined) {
    benefit.label = entry.label;
  }

  return benefit;
}

/**
 * §4F — recurring costs, normalised to ONE period (a year) exactly once.
 *
 * A monthly figure is multiplied by 12 here and nowhere else, and the result says
 * `MONTHLY_RECURRING_AMOUNTS_NORMALISED_TO_ANNUAL_12X`; an annual figure is taken as it stands.
 * Nothing downstream ever compares two periods, because after this function there is only one.
 *
 * An empty block returns a total of zero AND earns `NO_OTHER_RECURRING_COSTS_DECLARED` — a
 * statement the CUSTOMER made. A missing block returns `null` — the missing input the service
 * refuses to compute a full ROI over.
 */
const PLATFORM_RECURRING_FIELDS = ['subscriptionAnnualAmount', 'subscriptionMonthlyAmount', 'supportAnnualAmount'] as const;

const DECLARED_RECURRING_FIELDS = [
  'hostingMonthlyAmount',
  'hostingAnnualAmount',
  'operationalAdminMonthlyAmount',
  'operationalAdminAnnualAmount',
  'otherAnnualAmount',
] as const;

function normalizeRecurringCosts(
  block: RoiRecurringCosts | undefined,
  field: string,
  assumptions: Set<RoiAssumption>,
): NormalizedRecurringCosts | null {
  if (block === undefined) {
    return null;
  }

  if (block.hostingMonthlyAmount !== undefined && block.hostingAnnualAmount !== undefined) {
    throw new RoiError(
      'ROI_PERIOD_AMBIGUOUS',
      `${field} declares the hosting cost both monthly and annually; state one period`,
      { field: `${field}.hostingAnnualAmount` },
    );
  }

  if (block.operationalAdminMonthlyAmount !== undefined && block.operationalAdminAnnualAmount !== undefined) {
    throw new RoiError(
      'ROI_PERIOD_AMBIGUOUS',
      `${field} declares the administration cost both monthly and annually; state one period`,
      { field: `${field}.operationalAdminAnnualAmount` },
    );
  }
  /*
   * §4F — AN UNDECLARED FIELD IS REFUSED, NOT IGNORED, AND A PLATFORM COST STATED HERE IS REFUSED
   * BECAUSE IT IS STATED ELSEWHERE.
   *
   * The bootstrap's pipe already refuses an unknown field over HTTP (`forbidNonWhitelisted`), so this
   * is the same rule for a caller that reaches the service directly. The two refusals differ on
   * purpose: one says "this is not part of the contract", the other says "this IS the platform's cost,
   * and it belongs in implementationCost".
   */
  for (const key of Object.keys(block)) {
    if ((PLATFORM_RECURRING_FIELDS as readonly string[]).includes(key)) {
      throw new RoiError(
        'ROI_COST_OVERLAP',
        `${field}.${key} duplicates the platform cost stated in implementationCost; state it once, there`,
        { field: `${field}.${key}` },
      );
    }

    if (!(DECLARED_RECURRING_FIELDS as readonly string[]).includes(key)) {
      throw new RoiError('ROI_INPUT_INVALID', `${field}.${key} is not a declared recurring cost field`, {
        field: `${field}.${key}`,
      });
    }
  }

  const annualFields: [keyof RoiRecurringCosts, string][] = [
    ['hostingAnnualAmount', `${field}.hostingAnnualAmount`],
    ['operationalAdminAnnualAmount', `${field}.operationalAdminAnnualAmount`],
    ['otherAnnualAmount', `${field}.otherAnnualAmount`],
  ];

  const lines: NormalizedRecurringCosts['lines'] = [];

  for (const [key, label] of annualFields) {
    const value = block[key];
    if (value === undefined) {
      continue;
    }
    lines.push({ field: label, annualAmount: readAmount(value, label), normalisedFromMonthly: false });
  }

  const monthlyFields: [keyof RoiRecurringCosts, string][] = [
    ['hostingMonthlyAmount', `${field}.hostingMonthlyAmount`],
    ['operationalAdminMonthlyAmount', `${field}.operationalAdminMonthlyAmount`],
  ];

  for (const [key, label] of monthlyFields) {
    const value = block[key];
    if (value === undefined) {
      continue;
    }
    // THE period conversion, and the ONLY one: a monthly figure becomes annual exactly here, and the
    // result says that it happened.
    lines.push({
      field: label,
      annualAmount: readAmount(value, label).times(MONTHS_PER_YEAR),
      normalisedFromMonthly: true,
    });
    assumptions.add(ROI_ASSUMPTIONS.monthlyNormalised);
  }

  if (lines.length === 0) {
    assumptions.add(ROI_ASSUMPTIONS.noOtherRecurringDeclared);
  }

  return {
    annualTotal: sumAmounts(lines.map((line) => line.annualAmount)),
    lines,
    monthlyNormalised: lines.some((line) => line.normalisedFromMonthly),
  };
}

/** The three answers a caller may give about the commercial cost, and which fields each one permits. */
function normalizeImplementationCost(
  block: RoiImplementationCostInput,
  field: string,
  assumptions: Set<RoiAssumption>,
): {
  source: RoiCostBasisSource;
  customerEstimate: { oneTime: RoiMoney; annualRecurring: RoiMoney } | null;
  pricingSelection: RoiPricingSelection | null;
} {
  const source = block?.source;
  if (source !== 'NONE' && source !== 'CUSTOMER_ESTIMATE' && source !== 'VERIFIED_PRICE') {
    throw new RoiError(
      'ROI_COST_BASIS_INVALID',
      `${field}.source must be one of NONE, CUSTOMER_ESTIMATE, VERIFIED_PRICE`,
      { field: `${field}.source`, supported: ['NONE', 'CUSTOMER_ESTIMATE', 'VERIFIED_PRICE'] },
    );
  }

  if (source === 'NONE') {
    if (
      block.oneTimeAmount !== undefined ||
      block.annualRecurringAmount !== undefined ||
      block.pricingSelection !== undefined
    ) {
      throw new RoiError('ROI_COST_BASIS_INVALID', `${field} declares source NONE but carries cost fields`, {
        field,
      });
    }
    return { source, customerEstimate: null, pricingSelection: null };
  }

  if (source === 'CUSTOMER_ESTIMATE') {
    if (block.pricingSelection !== undefined) {
      throw new RoiError(
        'ROI_COST_BASIS_INVALID',
        `${field} declares a customer estimate but carries a pricing selection; those are different claims`,
        { field: `${field}.pricingSelection` },
      );
    }

    if (
      block.oneTimeAmount === undefined &&
      block.annualRecurringAmount === undefined &&
      block.monthlyRecurringAmount === undefined
    ) {
      throw new RoiError(
        'ROI_COST_BASIS_INVALID',
        `${field} declares a customer estimate but states no amount, so there is nothing to calculate`,
        { field },
      );
    }

    if (block.annualRecurringAmount !== undefined && block.monthlyRecurringAmount !== undefined) {
      throw new RoiError(
        'ROI_PERIOD_AMBIGUOUS',
        `${field} states the recurring platform cost both monthly and annually; state one period`,
        { field: `${field}.annualRecurringAmount` },
      );
    }

    assumptions.add(ROI_ASSUMPTIONS.costIsCustomerEstimate);

    let annualRecurring = ZERO;

    if (block.annualRecurringAmount !== undefined) {
      annualRecurring = readAmount(block.annualRecurringAmount, `${field}.annualRecurringAmount`);
    } else if (block.monthlyRecurringAmount !== undefined) {
      annualRecurring = readAmount(block.monthlyRecurringAmount, `${field}.monthlyRecurringAmount`).times(
        MONTHS_PER_YEAR,
      );
      assumptions.add(ROI_ASSUMPTIONS.monthlyNormalised);
    } else {
      // A one-time figure and no recurring one is a DECLARATION that the platform has no recurring
      // charge here — recorded, so a reader is not left to guess whether it was zero or forgotten (§7).
      assumptions.add(ROI_ASSUMPTIONS.platformRecurringDeclaredZero);
    }

    return {
      source,
      customerEstimate: {
        oneTime:
          block.oneTimeAmount === undefined ? ZERO : readAmount(block.oneTimeAmount, `${field}.oneTimeAmount`),
        annualRecurring,
      },
      pricingSelection: null,
    };
  }

  /*
   * VERIFIED_PRICE — THE ANTI-FORGERY RULE. A caller that asks Aria to price its configuration may
   * not ALSO send an amount: the money comes from the published price list through
   * `roi-pricing.adapter.ts`, and a field that could carry a total would be a field a caller could
   * use to overwrite it. The refusal is structural, not a check that could be reordered.
   */
  if (
    block.oneTimeAmount !== undefined ||
    block.annualRecurringAmount !== undefined ||
    block.monthlyRecurringAmount !== undefined
  ) {
    throw new RoiError(
      'ROI_COST_BASIS_INVALID',
      `${field} asks for a verified price and also states an amount; the price comes from the published price list`,
      { field },
    );
  }

  return {
    source,
    customerEstimate: null,
    pricingSelection: normalizePricingSelection(block.pricingSelection, `${field}.pricingSelection`),
  };
}

/**
 * What Aria is asked to price. The price list's own bounds and its catalogue code are applied by
 * PHASE 8.2's engine, which owns them; this function checks only what the ROI contract itself must
 * guarantee. A selection the price list refuses becomes an UNAVAILABLE cost basis carrying the
 * price list's own reason — never an invented figure.
 */
function normalizePricingSelection(block: RoiPricingSelection | undefined, field: string): RoiPricingSelection {
  if (block === undefined || block === null) {
    throw new RoiError('ROI_COST_BASIS_INVALID', `${field} is required when the cost basis is VERIFIED_PRICE`, {
      field,
    });
  }

  const selection: RoiPricingSelection = {
    packageCode: assertSlug(block.packageCode, `${field}.packageCode`),
    moduleCodes: (
      assertBoundedArray(block.moduleCodes ?? [], `${field}.moduleCodes`, ROI_LIMITS.maxModules) as readonly string[]
    ).map((code, index) => assertSlug(code, `${field}.moduleCodes[${index}]`)),
    serviceCodes: (
      assertBoundedArray(block.serviceCodes ?? [], `${field}.serviceCodes`, ROI_LIMITS.maxModules) as readonly string[]
    ).map((code, index) => assertSlug(code, `${field}.serviceCodes[${index}]`)),
    licensedUsers: readCount(block.licensedUsers, `${field}.licensedUsers`, ROI_LIMITS.maxPeoplePerProcess, 1),
  };

  if (block.supportCode !== undefined) {
    selection.supportCode = assertSlug(block.supportCode, `${field}.supportCode`);
  }

  if (block.contractMonths !== undefined) {
    selection.contractMonths = readCount(
      block.contractMonths,
      `${field}.contractMonths`,
      ROI_LIMITS.maxEvaluationPeriodYears * MONTHS_PER_YEAR,
      1,
    );
  }

  return selection;
}

function assertBoundedArray(value: unknown, field: string, max: number): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new RoiError('ROI_INPUT_INVALID', `${field} must be an array`, { field });
  }
  if (value.length > max) {
    throw new RoiError('ROI_LIMIT_EXCEEDED', `${field} may not contain more than ${max} entries`, {
      field,
      max,
      received: value.length,
    });
  }
  return value;
}


