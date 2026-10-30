/**
 * PHASE 8.3: the ROI calculator's constants, and the vocabulary that keeps its
 * claims and PHASE 8.2's numbers apart.
 *
 * THE ONE THING THIS FILE MUST NEVER CONTAIN: a productivity claim. There is no
 * `DEFAULT_SAVINGS_RATE = 30` here, and there is no `AVERAGE_IMPLEMENTATION_MONTHS`.
 * Aria has not measured either, so a default would be an invented fact printed in a
 * table that a CFO might read as a forecast. Every savings percentage this engine
 * applies is the CUSTOMER'S OWN rate, or the customer's rate scaled by one of the
 * three SPREAD factors declared below — and each spread is published in the result
 * as an assumption, with its provenance, so a reader can see exactly which number
 * came from where (§6).
 */

/**
 * The version of the CALCULATION, not of the API. It is written into every result so
 * that a figure produced by an older engine stays explicable after the engine changes
 * — the same rule PHASE 8.2's `PRICING_ENGINE_VERSION` follows, and why both exist.
 */
export const ROI_ENGINE_VERSION = '8.3.0';

/**
 * The formula this engine implements, in one line, recorded per result:
 *
 *   gross benefits = labour + avoided system costs + rework + other
 *   net operating  = gross benefits - recurring costs
 *   first-year net = first-year gross benefits - (one-time + 12 months recurring)
 *   ROI            = (cumulative benefits - cumulative costs) / cumulative costs
 *
 * It is a DIFFERENT calculation from `PRICING_FORMULA_VERSION`
 * (`ONE_TIME_PLUS_12X_RECURRING`), deliberately: a price is what Aria charges, a net
 * benefit is what the customer might keep, and a phase that later changes one must not
 * have silently changed the other (§3).
 */
export const ROI_FORMULA_VERSION = 'BENEFITS_MINUS_COSTS_CUMULATIVE';

/** `ANNUAL = MONTHLY x 12`, the only period conversion this engine performs. */
export const MONTHS_PER_YEAR = 12;
/** The evaluation period a caller gets when it does not choose one. Stated, never assumed. */
export const ROI_DEFAULT_EVALUATION_YEARS = 3;

/**
 * Bounds on the request. They exist so a hostile body cannot build a million-line
 * benefit table (`maxLaborProcesses`), claim more hours than a month contains
 * (`maxHoursPerPersonPerMonth`), or push a total past the 14 integral digits the money
 * helpers accept. Every one of them is enforced before a single line is calculated.
 */
export const ROI_LIMITS = {
  maxLaborProcesses: 40,
  maxSystemCosts: 40,
  maxModules: 50,
  maxDepartments: 1000,
  maxPeoplePerProcess: 100_000,
  /** Hours in a 31-day month. A process cannot consume more hours than exist. */
  maxHoursPerPersonPerMonth: '744',
  /** Hours may be fractional (2.5 h/month is a real answer), to two decimals. */
  maxHourDecimals: 2,
  maxRateDecimals: 6,
  minEvaluationPeriodYears: 1,
  maxEvaluationPeriodYears: 10,
  /** The money pattern's own ceiling: 14 integral digits, matching `Decimal(18, 4)`. */
  maxMoneyIntegralDigits: 14,
  maxErrorCount: 1_000_000_000,
  /** `code` shape, identical to PHASE 8.2's `refCodePattern`: a slug, never free text. */
  refCodePattern: /^[a-z0-9][a-z0-9._-]{1,63}$/,
} as const;

/**
 * The activity groups a labour-saving process may name.
 *
 * WHY AN ALLOW-LIST AND NOT A LABEL. Two processes that describe the same manual
 * re-typing are the classic double count: "ورود اطلاعات در انبار" and "ورود دستی
 * اطلاعات انبار" are one activity written twice. A free-text label cannot be compared
 * reliably, so the overlap rule needs a closed vocabulary to compare (§4B: "Prevent
 * double-counting when multiple processes describe overlapping activities"). The
 * customer's own label still travels alongside, for display.
 */
export const ROI_ACTIVITY_GROUPS = [
  'MANUAL_DATA_ENTRY',
  'DUPLICATE_ENTRY_ACROSS_SYSTEMS',
  'SPREADSHEET_RECONCILIATION',
  'REPORT_PREPARATION',
  'APPROVAL_FOLLOW_UP',
  'INVENTORY_RECONCILIATION',
  'PROCUREMENT_ADMINISTRATION',
  'FINANCIAL_CLOSING',
  'DATA_CORRECTION',
  'DOCUMENT_PROCESSING',
] as const;

export type RoiActivityGroup = (typeof ROI_ACTIVITY_GROUPS)[number];

/**
 * The categories an existing system cost may declare. `OVERLAPPING_SYSTEM` is the one
 * that matters commercially: it is the licence a customer pays for a system Aria
 * replaces only in part, and it must be declared rather than inferred (§4C).
 */
export const ROI_COST_CATEGORIES = [
  'SOFTWARE_SUBSCRIPTION',
  'SUPPORT_MAINTENANCE',
  'INFRASTRUCTURE',
  'THIRD_PARTY_INTEGRATION',
  'OVERLAPPING_SYSTEM',
  'OTHER_RECURRING',
] as const;

export type RoiCostCategory = (typeof ROI_COST_CATEGORIES)[number];

/**
 * §7: how good is one input?
 *
 * `CUSTOMER_PROVIDED` and `CUSTOMER_ESTIMATE` are different claims — "we pay this
 * invoice" is not "we think manual entry costs us about this much" — and
 * `VERIFIED_COMMERCIAL_PRICE` is the only class that may be called an Aria price.
 * `UNAVAILABLE` is the class that must NEVER be rendered as a zero: a missing cost and
 * a genuine zero cost are different facts, and this engine treats them differently
 * (§7, and §"Missing-data behaviour" of the report).
 */
export const ROI_DATA_QUALITY = [
  'CUSTOMER_PROVIDED',
  'CUSTOMER_ESTIMATE',
  'EXTERNAL_BENCHMARK',
  'VERIFIED_COMMERCIAL_PRICE',
  'ADMIN_CONFIGURED',
  'UNAVAILABLE',
] as const;

export type RoiDataQuality = (typeof ROI_DATA_QUALITY)[number];

/** The quality classes a customer may claim for its OWN input. Nothing here is verified. */
export const ROI_INPUT_CONFIDENCE = ['CUSTOMER_PROVIDED', 'CUSTOMER_ESTIMATE', 'EXTERNAL_BENCHMARK'] as const;

export type RoiInputConfidence = (typeof ROI_INPUT_CONFIDENCE)[number];

export const ROI_SCENARIOS = ['CONSERVATIVE', 'EXPECTED', 'OPTIMISTIC'] as const;

export type RoiScenario = (typeof ROI_SCENARIOS)[number];

/**
 * THE THREE SCENARIOS ARE A SENSITIVITY ANALYSIS OF THE CUSTOMER'S OWN RATE, NOT AN ARIA
 * BENCHMARK.
 *
 * `EXPECTED` applies exactly the rate the customer entered. `CONSERVATIVE` and `OPTIMISTIC`
 * scale that rate by the factors below. They are deliberately set around 1 rather than at some
 * published "industry uplift": the purpose is to show how much a conclusion depends on the
 * assumption, and §6 forbids presenting a savings percentage as a measured Aria outcome. A
 * caller may override any factor, and the response records which rate each scenario actually
 * used and where it came from.
 *
 * `OPTIMISTIC` IS NOT A PROMISE. Its name says what it is: the upper end of the CUSTOMER'S own
 * assumption, still capped at 100% of the hours the customer declared.
 */
export const ROI_SCENARIO_SPREAD: Record<RoiScenario, string> = {
  CONSERVATIVE: '0.5',
  EXPECTED: '1',
  OPTIMISTIC: '1.25',
};

/** Where a scenario's effective rate came from. Published per scenario, never implied. */
export const ROI_SCENARIO_PROVENANCE = {
  customerRate: 'CUSTOMER_RATE_APPLIED_UNCHANGED',
  spreadApplied: 'CUSTOMER_RATE_SCALED_BY_CONFIGURED_SPREAD',
  callerOverride: 'CALLER_SUPPLIED_SCENARIO_RATE',
} as const;

export type RoiScenarioProvenance = (typeof ROI_SCENARIO_PROVENANCE)[keyof typeof ROI_SCENARIO_PROVENANCE];

/**
 * The machine-readable qualifiers attached to a result. They exist so a figure that rests on
 * an assumption says so, the same way PHASE 8.2's `PRICING_ASSUMPTIONS` do.
 */
export const ROI_ASSUMPTIONS = {
  estimateOnly: 'ESTIMATE_ONLY_NOT_A_GUARANTEE',
  noAriaBenchmark: 'NO_ARIA_MEASURED_SAVINGS_RATE_IS_APPLIED',
  scenarioSpread: 'SCENARIO_RATES_ARE_CUSTOMER_RATES_SCALED_BY_CONFIGURED_SPREAD',
  missingExcludedNotZero: 'MISSING_INPUTS_ARE_EXCLUDED_AND_REPORTED_NOT_TREATED_AS_ZERO',
  noCurrencyConversion: 'NO_CURRENCY_CONVERSION',
  periodsAreLabelled: 'EVERY_AMOUNT_INPUT_DECLARES_ITS_PERIOD_IN_ITS_NAME',
  monthlyNormalised: 'MONTHLY_RECURRING_AMOUNTS_NORMALISED_TO_ANNUAL_12X',
  oneTimeAndRecurringSeparate: 'ONE_TIME_AND_RECURRING_COSTS_REPORTED_SEPARATELY',
  firstYearPeriod: 'FIRST_YEAR_COVERS_TWELVE_MONTHS',
  benefitImmediatelyRealised: 'BENEFITS_ASSUMED_TO_RUN_FOR_THE_WHOLE_EVALUATION_PERIOD',
  noDiscountRate: 'NO_DISCOUNT_RATE_AND_NO_NPV_APPLIED',
  avoidedCostsRequireRetirement: 'AVOIDED_SYSTEM_COSTS_COUNT_ONLY_THE_DECLARED_AVOIDABLE_SHARE',
  partialAvoidableShare: 'PART_OF_A_SYSTEM_COST_IS_DECLARED_NOT_AVOIDABLE',
  laborRateIsCustomerClaim: 'LABOUR_SAVINGS_RATE_IS_A_CUSTOMER_CLAIM_NOT_A_MEASUREMENT',
  laborRateCapped: 'SCENARIO_RATE_CAPPED_AT_ONE_HUNDRED_PERCENT_OF_DECLARED_HOURS',
  reportingScale: 'AMOUNTS_ROUNDED_TO_A_DECLARED_DISPLAY_SCALE_NOT_A_PRICE_SCALE',
  overlappingLaborAcknowledged: 'OVERLAPPING_LABOUR_GROUPS_ACKNOWLEDGED_BY_THE_CALLER',
  noOtherRecurringDeclared: 'NO_OTHER_RECURRING_COSTS_DECLARED',
  platformRecurringDeclaredZero: 'THE_CALLER_STATED_NO_RECURRING_PLATFORM_COST',
  platformRecurringNotInScope: 'NO_PLATFORM_RECURRING_COST_IS_IN_SCOPE',
  operationalOnly: 'OPERATIONAL_SAVINGS_ONLY_NO_COST_BASIS_AVAILABLE',
  costIsCustomerEstimate: 'COMMERCIAL_COST_IS_A_CUSTOMER_ENTERED_ESTIMATE',
  noReworkDeclared: 'NO_REWORK_SAVINGS_DECLARED',
  aggregatedHoursModel: 'PER_PERSON_HOURS_MODEL_USE_ONE_PERSON_FOR_A_TOTAL',
} as const;

export type RoiAssumption = (typeof ROI_ASSUMPTIONS)[keyof typeof ROI_ASSUMPTIONS];

/**
 * The sentences every result carries. Not assumptions — LIMITS. They travel with the numbers
 * so a result cannot be read as something it is not, and they are part of the RESPONSE rather
 * than of the page, because a page can be replaced and a response cannot be un-read.
 */
export const ROI_LIMITATIONS = [
  'ESTIMATE_ONLY_NOT_A_GUARANTEE',
  'NOT_A_QUOTATION_AND_NOT_A_PROPOSAL',
  'BENEFITS_DEPEND_ON_THE_ASSUMPTIONS_THE_CALLER_ENTERED',
  'ARIA_HAS_NOT_MEASURED_THESE_RESULTS_FOR_THIS_ORGANISATION',
] as const;

export type RoiLimitation = (typeof ROI_LIMITATIONS)[number];

/** Why a commercial cost basis is unavailable. Published so a reader knows what is missing. */
export const ROI_COST_BASIS_REASONS = {
  none: 'CUSTOMER_DECLARED_NO_IMPLEMENTATION_COST',
  pricingDisabled: 'PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF',
  pricingUnconfigured: 'NO_PUBLIC_PRICE_LIST_IS_CONFIGURED',
  pricingUnavailable: 'NO_APPROVED_PRICE_COULD_BE_READ',
  currencyNotConverted: 'THE_PRICE_LIST_QUOTES_A_DIFFERENT_CURRENCY',
  noRecurringCostDeclaration: 'THE_CALLER_DID_NOT_DECLARE_RECURRING_COSTS',
  deploymentError: 'THE_PRICING_SERVICE_COULD_NOT_BE_REACHED',
} as const;

export type RoiCostBasisReason = (typeof ROI_COST_BASIS_REASONS)[keyof typeof ROI_COST_BASIS_REASONS];

