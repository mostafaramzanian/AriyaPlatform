import type { RoiActivityGroup, RoiCostCategory, RoiInputConfidence } from './roi-constants';

/**
 * PHASE 8.3 §4: the ROI INPUT MODEL, as types.
 *
 * THE WIRE FORM OF EVERY FIELD IS A STRING OR A WHOLE NUMBER, NEVER A FLOAT, and the name of
 * every amount says WHICH PERIOD it covers (`...AnnualAmount`, `...MonthlyAmount`,
 * `...OneTimeAmount`). That naming IS the period-normalisation rule, enforced by construction:
 * there is no `amount` field anywhere whose period a reader has to guess, so monthly and annual
 * figures cannot be mixed silently (§4F, §5).
 *
 * `undefined` AND `'0'` ARE DIFFERENT ANSWERS, and these types keep them apart on purpose. An
 * absent optional amount is a MISSING input — reported as missing and excluded from the totals —
 * while the string `'0'` is the customer stating a true zero. Nothing in this file converts one
 * into the other (§7: "A missing value and a genuine zero value must have different semantics").
 */

/**
 * §4A — who is asking. None of this prices anything: `EMPLOYEE_COUNT_IS_NOT_A_PRICE_DRIVER`.
 *
 * EVERY FIELD IS OPTIONAL BECAUSE NONE OF THEM ENTERS AN ARITHMETIC EXPRESSION. The organization
 * profile is CONTEXT — it is echoed back in the result so a reader sees which organization the
 * estimate describes — and a required field that no formula reads would only create a way to fail
 * validation for no reason. `systemsUnderEvaluation` in particular is a statement of intent, not a
 * count of retirements: the retirement is `RoiSystemCost.avoidableRate` (§4C).
 */
export interface RoiOrganizationProfile {
  /** The band the public form already asks for (`PUBLIC_LEAD_COMPANY_SIZES`). */
  companySize?: string;
  /** Business units, sites or departments in scope. A COUNT, not a headcount. */
  departments?: number;
  /** How many current systems are being evaluated for replacement or consolidation. */
  systemsUnderEvaluation?: number;
  /** Module slugs the customer is considering. Declared, never used to price anything here. */
  modules?: readonly string[];
  /** Transactions a year, when the customer knows it. Optional: not every process needs it. */
  annualTransactionVolume?: number;
}

/**
 * §4B — one business process, as the CUSTOMER describes it.
 *
 * THE MODEL IS PER-PERSON, AND ONLY PER-PERSON. §5A warns that a customer who enters an
 * already-totaled hours figure must not have it multiplied by a headcount again; rather than
 * guess which of the two a number is, this model declares one meaning: the hours are PER PERSON
 * PER MONTH. A customer who knows only the total states it with `peopleInvolved: 1`, which the
 * result publishes as `PER_PERSON_HOURS_MODEL_USE_ONE_PERSON_FOR_A_TOTAL` — an unambiguous model
 * instead of a context-dependent one.
 */
export interface RoiLaborProcess {
  /** Slug, unique within the request. Two processes may not share one. */
  code: string;
  /** The customer's own words, for display only. Never parsed, never compared. */
  label?: string;
  /** The closed vocabulary the overlap rule compares (§4B). */
  activityGroup: RoiActivityGroup;
  peopleInvolved: number;
  /** Decimal string. Per person, per month. */
  hoursPerPersonPerMonth: string;
  /** Decimal string, a fraction in [0, 1]: the share of those hours the customer believes realisable. */
  realizableSavingsRate: string;
  /** Decimal string. A LOADED hourly cost: salary plus employer costs, not gross pay. */
  loadedHourlyCost: string;
  /** §7 — where the customer's numbers came from. Never promoted to `VERIFIED_*`. */
  confidence: RoiInputConfidence;
}

/**
 * §4C — one existing system cost.
 *
 * `avoidableRate` IS THE WHOLE POINT OF THIS TYPE. `1` says "we intend to stop paying this", `0`
 * says "we will keep paying it", and `0.4` says "we expect to keep 60% of it". Nothing in this
 * engine may decide that for the customer: a system is retired only when the customer says so,
 * because an avoided cost that was never actually avoided is the commonest way an ERP business
 * case is overstated (§4C).
 */
export interface RoiSystemCost {
  code: string;
  label?: string;
  category: RoiCostCategory;
  annualAmount: string;
  avoidableRate: string;
  confidence: RoiInputConfidence;
}

/**
 * §4D — rework and operational errors.
 *
 * THE COST BASIS IS ONE OF TWO, NEVER BOTH. A customer either knows what rework costs
 * (`currentAnnualReworkCost`) or knows the two figures that produce it
 * (`currentAnnualErrorCount x averageImpactPerError`). Accepting both and adding them would count
 * the same money twice; accepting neither and defaulting to zero would report a benefit nobody
 * measured. Both cases are refusals (§4D: "Use conservative validation rules").
 */
export interface RoiReworkInput {
  /** Which system's errors these are. Used ONLY by the overlap rule. */
  systemCode?: string;
  currentAnnualReworkCost?: string;
  currentAnnualErrorCount?: number;
  averageImpactPerError?: string;
  /** Decimal string, a fraction in [0, 1]. Required: there is no default reduction. */
  avoidableReworkRate: string;
  confidence: RoiInputConfidence;
}

/**
 * §4F — the costs the customer expects to keep paying once Aria is running.
 *
 * EVERY FIELD IS OPTIONAL AND EVERY NAME CARRIES ITS PERIOD. Two representations of the SAME
 * cost (`subscriptionMonthlyAmount` and `subscriptionAnnualAmount`) may not both be present: that
 * is `ROI_PERIOD_AMBIGUOUS`, because the engine would otherwise have to choose which one the
 * customer meant. A monthly figure is normalised to annual by exactly one multiplication,
 * published as `MONTHLY_RECURRING_AMOUNTS_NORMALISED_TO_ANNUAL_12X`.
 */
export interface RoiRecurringCosts {
  /**
   * Subscription and support are DELIBERATELY ABSENT here.
   *
   * They are the platform's own recurring charge, they are stated once in `implementationCost`, and a
   * second field for them would be a second way to subtract the same money. Making that impossible in
   * the TYPE is stronger than a check that refuses it later: the double count cannot be expressed.
   * The remaining fields are the customer's OTHER operating costs, which nothing else in the request
   * describes.
   */
  hostingMonthlyAmount?: string;
  hostingAnnualAmount?: string;
  operationalAdminMonthlyAmount?: string;
  operationalAdminAnnualAmount?: string;
  otherAnnualAmount?: string;
}

/** §4E — where the commercial cost comes from. The caller CHOOSES; the server does not guess. */
export type RoiCostBasisSource = 'CUSTOMER_ESTIMATE' | 'VERIFIED_PRICE' | 'NONE';

export interface RoiImplementationCostInput {
  source: RoiCostBasisSource;
  /** Permitted only for CUSTOMER_ESTIMATE. One-time implementation cost. */
  oneTimeAmount?: string;
  /**
   * The platform's recurring charge, annual OR monthly — NEVER BOTH.
   *
   * A supplier that bills monthly is the common case, so the monthly form exists here rather than in
   * `recurringCosts`: this is where the platform's own recurring figure belongs, and stating it in
   * both shapes is `ROI_PERIOD_AMBIGUOUS` rather than a guess about which one was meant.
   */
  annualRecurringAmount?: string;
  monthlyRecurringAmount?: string;
  /** Required for VERIFIED_PRICE; forbidden for CUSTOMER_ESTIMATE. */
  pricingSelection?: RoiPricingSelection;
}

/**
 * What Aria is asked to price. Deliberately the SAME shape PHASE 8.2's public estimate takes and
 * deliberately WITHOUT a catalogue code: the price list is server configuration, so a caller
 * cannot name one (`PRICING_DISABLED` / `PRICING_NOT_CONFIGURED` are the deployment's answers,
 * not the caller's choices).
 */
export interface RoiPricingSelection {
  packageCode: string;
  moduleCodes: readonly string[];
  serviceCodes: readonly string[];
  supportCode?: string;
  licensedUsers: number;
  contractMonths?: number;
}

/** One scenario's own rate, when a caller has a better number than the spread factor. */
export interface RoiScenarioOverride {
  /** Decimal string, a fraction in [0, 1]. Applied INSTEAD of the spread, and recorded as such. */
  laborSavingsRateMultiplier?: string;
}

/** A benefit that is neither labour, an avoided licence, nor rework — declared on its own terms. */
export interface RoiOtherBenefit {
  code: string;
  label?: string;
  annualAmount: string;
  /** What this money is NOT, so a reader can check it against the benefit lines above. */
  basis: RoiOtherBenefitBasis;
  confidence: RoiInputConfidence;
}

export const ROI_OTHER_BENEFIT_BASES = [
  'ADDITIONAL_REVENUE',
  'AVOIDED_PENALTY',
  'AVOIDED_INVENTORY_CARRYING_COST',
  'AVOIDED_AUDIT_OR_COMPLIANCE_COST',
  'OTHER_DECLARED',
] as const;

export type RoiOtherBenefitBasis = (typeof ROI_OTHER_BENEFIT_BASES)[number];

/**
 * §5I — the whole request, as the service hands it to the calculator.
 *
 * NOTHING HERE IS A PRICE. The only commercial figures that may enter the calculation are the
 * ones the pricing adapter obtained from the published price list (`VERIFIED_PRICE`) or the ones
 * the customer declared about itself (`CUSTOMER_ESTIMATE`), and the two never share a label (§7).
 */
export interface RoiInput {
  currencyCode: string;
  /** Defaults to `ROI_DEFAULT_EVALUATION_YEARS`, and the default is published as an assumption. */
  evaluationPeriodYears?: number;
  organization?: RoiOrganizationProfile;
  laborProcesses?: readonly RoiLaborProcess[];
  systemCosts?: readonly RoiSystemCost[];
  rework?: RoiReworkInput;
  /** §5D — "other independently defined benefits", each with its own declared basis. */
  otherAnnualBenefits?: readonly RoiOtherBenefit[];
  implementationCost: RoiImplementationCostInput;
  /**
   * §4F — OPTIONAL ON PURPOSE, AND ITS ABSENCE IS NOT A ZERO.
   *
   * `undefined` means the caller did not declare recurring costs at all: the result then reports
   * `missingInputs: ['recurringCosts']` and refuses to publish a full ROI, because a net benefit
   * computed as if a cost stream did not exist is the exact overstatement §4F and §7 forbid.
   * `{}` — an empty object — means the caller DID declare them and states there are none, which is
   * a different, legitimate answer published as `NO_OTHER_RECURRING_COSTS_DECLARED`.
   */
  recurringCosts?: RoiRecurringCosts;
  scenarioOverrides?: Partial<Record<RoiScenarioKey, RoiScenarioOverride>>;
  /**
   * §4B — an explicit acknowledgement, from the caller, that two processes in the same activity
   * group are BOTH being counted. Without it the request is refused, because the honest default
   * for two descriptions of one activity is that it is one activity.
   */
  overlappingLaborAcknowledged?: boolean;
}

/** Re-declared here so `roi-input.ts` does not import the constants module for a name only. */
export type RoiScenarioKey = 'CONSERVATIVE' | 'EXPECTED' | 'OPTIMISTIC';

