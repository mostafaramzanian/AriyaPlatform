/**
 * PHASE 8.2: the constants, and the one switch that decides whether the public
 * website may see a number at all.
 */

/**
 * The version of the CALCULATION, not of the price list. It is written into
 * every snapshot so that a result computed by an older engine stays explicable
 * after the engine changes; it is deliberately independent of the API's version.
 */
export const PRICING_ENGINE_VERSION = '8.2.0';

/**
 * The formula this engine implements, in one line, recorded per snapshot:
 * one-time charges + (recurring charge x 12) = first-year total. A snapshot that
 * cannot say which formula produced it is not reproducible, and 8.3's ROI model
 * (a DIFFERENT calculation, deliberately not this one) will need to read it.
 */
export const PRICING_FORMULA_VERSION = 'ONE_TIME_PLUS_12X_RECURRING';

/** The only `status` this phase can write to `PricingEstimate`. */
export const ESTIMATE_STATUS = 'ESTIMATE' as const;

/**
 * The DEFAULT rounding mode, recorded per version and per snapshot.
 * `HALF_UP` is the convention invoices are written in; the alternative
 * (`HALF_EVEN`) exists for a business that says so, not as a silent default.
 */
export const DEFAULT_ROUNDING_MODE = 'HALF_UP';

/** The recurrence the engine uses to express an annual total. */
export const MONTHS_PER_YEAR = 12;

export const PRICING_LIMITS = {
  /** Bounds on the request, so a hostile body cannot build a million-line estimate. */
  maxModules: 50,
  maxServices: 25,
  maxLicensedUsers: 1_000_000,
  minLicensedUsers: 1,
  maxContractMonths: 120,
  minContractMonths: 1,
  /** `refCode` shape: slug, 2-64 chars, never a free-form string. */
  refCodePattern: /^[a-z0-9][a-z0-9._-]{1,63}$/,
} as const;

/**
 * A repeated PUBLIC estimate is treated as the same estimate inside this window.
 *
 * Same reasoning as the public lead form's window (PHASE 8.1): a public endpoint
 * has no idempotency key, so a double click, a retried request or a reload must
 * not become a second commercial record. INTERNAL estimates are never deduped —
 * an operator re-running a calculation is a deliberate act.
 */
export const PUBLIC_ESTIMATE_DEDUPE_WINDOW_MS = 10 * 60 * 1000;

/**
 * PHASE 8.2 §12: is public numerical pricing switched on?
 *
 * It is OFF unless the environment says `true` — case-insensitively, so an operator who writes
 * `TRUE` gets what they meant while `1`, `yes`, `on` and an empty value all stay off. It stays off
 * while no approved price list exists. This function is the ONLY reader of the switch, and the
 * service reads it BEFORE any database access, so "disabled" cannot depend on whether a price row
 * happens to exist.
 */
export function isPublicPricingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.PUBLIC_PRICING_ENABLED ?? '').trim().toLowerCase() === 'true';
}

/**
 * WHICH price list the public website is priced from.
 *
 * Configuration, never request data — the same rule PHASE 8.1 established for
 * the public lead form's tenant. A caller cannot choose its own price list, so a
 * caller cannot reach an unpublished or tenant-negotiated one (§10). Unset means
 * public estimation is not configured, and the endpoint says so.
 */
export function publicPricingCatalogCode(env: NodeJS.ProcessEnv = process.env): string | null {
  const code = String(env.PUBLIC_PRICING_CATALOG_CODE ?? '').trim();
  return code.length > 0 ? code : null;
}

/**
 * The machine-readable qualifiers attached to every estimate. They exist so a
 * result that omits something says so: an absent tax is not the same claim as a
 * zero tax, and a first-year total is not a total "forever".
 */
export const PRICING_ASSUMPTIONS = {
  estimateOnly: 'ESTIMATE_ONLY_NOT_A_QUOTATION',
  noCurrencyConversion: 'NO_CURRENCY_CONVERSION',
  bucketsNotAdded: 'ONE_TIME_AND_RECURRING_REPORTED_SEPARATELY',
  firstYearPeriod: 'FIRST_YEAR_TOTAL_COVERS_12_MONTHS',
  partialPeriod: 'PARTIAL_CONTRACT_PERIOD_CHARGED_IN_FULL',
  noTaxConfigured: 'NO_TAX_CONFIGURED',
  noDiscountConfigured: 'NO_DISCOUNT_CONFIGURED',
  discountCapped: 'DISCOUNT_TOTAL_CAPPED_AT_SUBTOTAL',
  includedUsersDeducted: 'INCLUDED_USERS_DEDUCTED_FROM_LICENSED_USERS',
  employeeCountNotAPriceDriver: 'EMPLOYEE_COUNT_IS_NOT_A_PRICE_DRIVER',
  publishedVersionOnly: 'PRICES_TAKEN_FROM_THE_PUBLISHED_VERSION_ONLY',
  tenantsOwnPricesOnly: 'TENANT_SCOPED_PRICE_LIST_ONLY_FOR_ITS_OWN_TENANT',
} as const;

export type PricingAssumption = (typeof PRICING_ASSUMPTIONS)[keyof typeof PRICING_ASSUMPTIONS];
