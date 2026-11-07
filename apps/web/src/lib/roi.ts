/**
 * PHASE 8.3 — the ROI result, as the website consumes it.
 *
 * THESE TYPES ARE HAND-WRITTEN AGAINST THE API RESPONSE ON PURPOSE, and they are deliberately narrow:
 * they describe what the page may READ, not everything the endpoint can say. A page that cannot see a
 * field cannot print it, and the two figures this feature must never invent — a complete ROI when the
 * cost is unknown, and a saving rate nobody entered — are exactly the fields whose absence from these
 * types is the point.
 *
 * EVERY AMOUNT IS A STRING OR NULL. `null` means "not known" and must render as words, never as `0`:
 * the API keeps those two apart all the way (PHASE 8.3 §7), and a page that collapsed them would undo
 * the guarantee at the last step.
 */

export type RoiScenarioName = 'CONSERVATIVE' | 'EXPECTED' | 'OPTIMISTIC';

export type RoiResultStatus = 'FULL_ROI' | 'OPERATIONAL_SAVINGS_ONLY';

export interface RoiCostBasisView {
  state: 'AVAILABLE' | 'UNAVAILABLE';
  source: 'VERIFIED_COMMERCIAL_PRICE' | 'CUSTOMER_ESTIMATE' | 'UNAVAILABLE' | 'NONE';
  reason?: string;
  currencyCode: string;
  oneTimeAmount: string | null;
  annualRecurringAmount: string | null;
  firstYearAmount: string | null;
  pricingReference?: {
    estimateId: string;
    catalogCode: string;
    catalogVersion: number;
    engineVersion: string;
    formulaVersion: string;
  };
}

export interface RoiAnnualView {
  laborSavings: string;
  avoidedSystemCosts: string;
  reworkSavings: string;
  otherBenefits: string;
  grossBenefits: string;
  recurringCosts: string | null;
  netOperatingBenefit: string | null;
  retainedSystemCosts: string;
}

export interface RoiFirstYearView {
  grossBenefits: string;
  oneTimeCosts: string | null;
  recurringCosts: string | null;
  totalCosts: string | null;
  netBenefit: string | null;
}

export interface RoiYearView {
  year: number;
  oneTimeCosts: string | null;
  recurringCosts: string | null;
  grossBenefits: string;
  netCashFlow: string | null;
  cumulativeNetCashFlow: string | null;
}

export interface RoiScenarioView {
  scenario: RoiScenarioName;
  laborSavingsRateMultiplier: string;
  multiplierProvenance: string;
  annual: RoiAnnualView;
  firstYear: RoiFirstYearView;
  evaluationPeriod: RoiYearView[];
  roi: {
    status: 'AVAILABLE' | 'NOT_APPLICABLE';
    percent: string | null;
    evaluationPeriodYears: number;
    cumulativeBenefits: string | null;
    cumulativeCosts: string | null;
    reason: string | null;
  };
  payback: {
    status: 'AVAILABLE' | 'NOT_REACHED_WITHIN_EVALUATION_PERIOD' | 'NOT_APPLICABLE';
    months: number | null;
    reason: string | null;
  };
  notes: string[];
}

export interface RoiResultView {
  status: RoiResultStatus;
  engineVersion: string;
  formulaVersion: string;
  currencyCode: string;
  currencyScale: number;
  reportingScaleBasis: 'PRICE_LIST_SCALE' | 'DISPLAY_CONVENTION';
  evaluationPeriodYears: number;
  firstYearMonths: number;
  costBasis: RoiCostBasisView;
  scenarios: RoiScenarioView[];
  comparison: {
    scenario: RoiScenarioName;
    annualGrossBenefits: string;
    annualNetOperatingBenefit: string | null;
    firstYearNetBenefit: string | null;
    roiPercent: string | null;
    paybackMonths: number | null;
  }[];
  dataQuality: {
    missingInputs: string[];
    unverifiedInputPresent: boolean;
    verifiedCommercialPricePresent: boolean;
    statement: string;
  };
  laborCapacity: {
    declaredMonthlyHours: string;
    claimedMonthlyHours: string;
    claimedShare: string;
    statement: string;
  };
  assumptions: string[];
  limitations: string[];
}

/**
 * THE ONE PLACE AN AMOUNT BECOMES TEXT.
 *
 * It is given the string the API produced and never a number, so nothing here can round a figure a
 * second time. `null` is answered with the words the business uses for "not known" — never `0`, and
 * never an empty cell a reader fills in mentally as zero.
 */
export const UNKNOWN_AMOUNT = 'مشخص نشده';

export function formatAmount(value: string | null): string {
  if (value === null) return UNKNOWN_AMOUNT;

  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return UNKNOWN_AMOUNT;

  const decimals = value.includes('.') ? value.split('.')[1].length : 0;
  const fractionDigits = Math.min(decimals, 2);

  return new Intl.NumberFormat('fa-IR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(numeric);
}

/** A percentage the API already computed, published verbatim — including a negative one. */
export function formatPercent(value: string | null): string {
  return value === null ? UNKNOWN_AMOUNT : `${value}%`;
}

/** Payback in whole months, the range of months it falls in, or the reason it is not reported. */
export function formatPayback(scenario: RoiScenarioView): string {
  if (scenario.payback.months !== null) return `${scenario.payback.months} ماه`;

  return scenario.payback.status === 'NOT_REACHED_WITHIN_EVALUATION_PERIOD'
    ? 'در دورهٔ ارزیابی جبران نمی‌شود'
    : UNKNOWN_AMOUNT;
}

export const SCENARIO_LABELS: Record<RoiScenarioName, string> = {
  CONSERVATIVE: 'بدبینانه',
  EXPECTED: 'انتظاری',
  OPTIMISTIC: 'خوشبینانه',
};

/**
 * WHAT THE PAGE MUST SAY ABOUT EACH SCENARIO, in words that cannot be read as a promise. The
 * optimistic column is the one that would be read as a guarantee if the page let it be, so the page
 * says what it is: the visitor's own assumption, raised by a factor the visitor can change.
 */
export const SCENARIO_NOTES: Record<RoiScenarioName, string> = {
  CONSERVATIVE: 'نصف نرخی که خودتان وارد کرده‌اید.',
  EXPECTED: 'دقیقاً همان نرخی که خودتان وارد کرده‌اید.',
  OPTIMISTIC: 'نرخ خودتان با ضریب بیشتر؛ سقف آن، ساعت‌هایی است که خودتان اعلام کرده‌اید.',
};

/** The words the page prints above every result. Not decoration: a condition of showing a figure. */
export const RESULT_DISCLAIMERS = [
  'این محاسبه یک برآورد است، نه تضمین بازگشت سرمایه.',
  'نتیجه فقط بر اساس اعداد و فرض‌هایی است که خودتان وارد کرده‌اید.',
  'آریا هیچ نرخ صرفه‌جویی از پیش تعیین‌شده‌ای اعمال نمی‌کند و هیچ نتیجهٔ اندازه‌گیری‌شده‌ای برای سازمان شما در اختیار ندارد.',
];

/** Why a commercial cost is unavailable, in the visitor's words rather than in a code. */
const COST_BASIS_REASONS: Record<string, string> = {
  PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF:
    'فهرست قیمت منتشر‌شده در این نسخه فعال نیست، بنابراین هزینهٔ پیاده‌سازی نامشخص است.',
  NO_PUBLIC_PRICE_LIST_IS_CONFIGURED: 'هیچ فهرست قیمت منتشر‌شده‌ای برای این سامانه تنظیم نشده است.',
  NO_APPROVED_PRICE_COULD_BE_READ: 'برای این ترکیب، قیمت مصوبی وجود ندارد.',
  THE_PRICE_LIST_QUOTES_A_DIFFERENT_CURRENCY: 'فهرست قیمت به ارز دیگری است و ما ارز‌ها را تبدیل نمی‌کنیم.',
  CUSTOMER_DECLARED_NO_IMPLEMENTATION_COST: 'هزینهٔ پیاده‌سازی در این محاسبه لحاظ نشده است.',
  THE_CALLER_DID_NOT_DECLARE_RECURRING_COSTS: 'هزینه‌های تکرارشونده اعلام نشده‌اند.',
  THE_PRICING_SERVICE_COULD_NOT_BE_REACHED: 'سامانهٔ قیمت‌گذاری در دسترس نبود.',
};

export function describeCostBasisReason(reason?: string): string {
  const fallback = 'هزینهٔ تجاری نامشخص است؛ بنابراین بازگشت سرمایه محاسبه نمی‌شود.';

  return reason === undefined ? fallback : (COST_BASIS_REASONS[reason] ?? fallback);
}

/**
 * THE ONE LABEL THAT MAY SAY "ARIA'S PRICE".
 *
 * A customer-entered figure is labelled as the customer's, and an unavailable figure is labelled as
 * unknown. `VERIFIED_COMMERCIAL_PRICE` is the only source the page may present as a price Aria
 * published, and the API can produce it only by reading the price list (§5E/§7).
 */
export function describeCostBasisSource(source: RoiCostBasisView['source']): string {
  switch (source) {
    case 'VERIFIED_COMMERCIAL_PRICE':
      return 'قیمت منتشر‌شدهٔ آریا (فهرست قیمت مصوب)';
    case 'CUSTOMER_ESTIMATE':
      return 'برآورد وارد‌شده توسط خودتان (نه قیمت آریا)';
    case 'NONE':
      return 'هزینهٔ پیاده‌سازی در این محاسبه لحاظ نشده است';
    default:
      return 'هزینه در دسترس نیست';
  }
}

