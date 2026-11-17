import { BadRequestException, ConflictException } from '@nestjs/common';
import { MAX_JALALI_YEAR, MIN_JALALI_YEAR, jalaliMonthLength } from '../../../calendar/jalali.util';

/**
 * FS-1 — FINANCIAL SETTINGS: the domain half of the Financial configuration surface.
 *
 * WHY THIS FILE HAS NO PRISMA, NO NEST PROVIDER AND NO HTTP TYPES
 * ---------------------------------------------------------------
 * Everything here is a PURE decision about a value: which scopes exist, which lifecycle
 * transitions are legal, what a valid currency list is, and whether «۳۱ اردیبهشت» exists in
 * 1404. Keeping it free of the database lets the same rules run in the service and in the
 * tests — one implementation, not a wire copy and a storage copy that drift.
 *
 * The Jalali arithmetic is NOT re-implemented here: `jalaliMonthLength` from
 * `src/calendar/jalali.util.ts` is the platform's answer to "how long is this month", and a
 * second answer inside the financial module would eventually disagree with the calendar the
 * user actually sees.
 */

/**
 * The configuration SCOPES Financial owns today. A closed list; a new scope is a migration.
 *
 * FS-2A (migration T1) extends it with the two FS-2 scopes, in the migration's own order:
 * `CHART_OF_ACCOUNTS`, then `ANALYTICAL_DIMENSIONS`. This list and PostgreSQL's
 * `FinancialConfigurationScope` enum state the same fact, and they must agree — the generated
 * Prisma client is the bridge, so widening the enum without widening this list makes
 * `version.scope` untypeable here. That is how this mismatch was FOUND (a suite failed to compile)
 * rather than shipped as a runtime surprise.
 *
 * `ANALYTICAL_DIMENSIONS` is a scope a version may CARRY (the chart payload's pin names it) before
 * it has a table of its own: FS-2B creates the dimension tables in T3. Declaring the scope is not
 * a placeholder — it is the value the pin's `CHECK` carrier must be able to name.
 */
export const FINANCIAL_CONFIGURATION_SCOPES = [
  'ENTITY_SETTINGS',
  'FISCAL_CALENDAR',
  'CHART_OF_ACCOUNTS',
  'ANALYTICAL_DIMENSIONS',
  /**
   * ADR-0007 `§P§17-A` — «قواعد حسابداری رویدادمحور», added to the database enum by
   * `20261115120000_add_accounting_rules_scope` and declared HERE in the same change set.
   *
   * THIS LINE IS THE ONE THE PARAGRAPH ABOVE PREDICTED. Widening the Prisma enum without widening this
   * list does not compile: `version.scope` becomes untypeable here, and the failure is a compile error
   * rather than a runtime surprise — which is the outcome the note asked for. It was not theoretical:
   * declaring the enum member and running `tsc --noEmit` produced exactly six errors, at the six places
   * that read a scope off a version (`chart.repository` pin, `chart.service` pin, `settings.service`
   * `findOpenPublished` and `toVersionView`, `financial-policy.service` descriptors).
   *
   * WHAT IT DOES NOT MEAN: that this module can already CREATE, VALIDATE or PUBLISH an `ACCOUNTING_RULES`
   * payload. The list is the vocabulary of scopes the database can hold; the payload tables, the
   * lifecycle and the editor are separate deliverables, and none of them is claimed here.
   */
  'ACCOUNTING_RULES',
] as const;
export type FinancialConfigurationScope = (typeof FINANCIAL_CONFIGURATION_SCOPES)[number];

/**
 * The lifecycle — `DRAFT -> VALIDATED -> APPROVED -> PUBLISHED -> ARCHIVED`.
 *
 * FIVE STATES SINCE MIGRATION C (`20261116120000_add_approved_version_status`), and the fifth is
 * deliberate. The repository's other version vocabularies (`WorkflowDefinitionVersionStatus`,
 * `LeavePolicyVersionStatus`) have four; Financial adds `APPROVED` because ADR-0007 requires that the
 * author of a version must NOT approve that same version, and that rule needs a state meaning
 * "validated, signed off by somebody other than its author, and not yet in force". Without it an
 * approver could only re-validate and the four-eyes rule would leave no stored evidence.
 *
 * The order here is the enum's order, which is also the order PostgreSQL compares with `<` and
 * `ORDER BY` after `ADD VALUE 'APPROVED' AFTER 'VALIDATED'`.
 *
 * NO `SUPERSEDED` MEMBER, deliberately: being replaced is not a state a row is IN. A
 * superseded version stays PUBLISHED and is identified as historical by its `effective_to`
 * date plus the successor's `supersededById` pointer, so "what governs today" is answered by
 * data rather than by whoever remembered to move a status.
 */
export const FINANCIAL_CONFIGURATION_STATUSES = [
  'DRAFT',
  'VALIDATED',
  'APPROVED',
  'PUBLISHED',
  'ARCHIVED',
] as const;

export type FinancialConfigurationStatus = (typeof FINANCIAL_CONFIGURATION_STATUSES)[number];

export const FINANCIAL_CURRENCY_DISPLAY_POLICIES = ['BASE_UNIT', 'DISPLAY_UNIT'] as const;
export type FinancialCurrencyDisplayPolicy = (typeof FINANCIAL_CURRENCY_DISPLAY_POLICIES)[number];

export const FINANCIAL_NUMBER_FORMATS = ['PERSIAN_DIGITS', 'LATIN_DIGITS'] as const;
export type FinancialNumberFormat = (typeof FINANCIAL_NUMBER_FORMATS)[number];

/**
 * The calendar the books are kept in. ONE member today, and that is the honest report of the
 * platform: `src/calendar/jalali.util.ts` is Jalali-only, so offering `GREGORIAN` here would
 * be a setting that changes nothing. Typed and stored anyway, so FS-2 extends the enum
 * (`ALTER TYPE ... ADD VALUE`) without rewriting existing rows.
 */
export const FINANCIAL_CALENDAR_SYSTEMS = ['JALALI'] as const;
export type FinancialCalendarSystem = (typeof FINANCIAL_CALENDAR_SYSTEMS)[number];

/**
 * How an exchange rate gets into the system. ONE member today — `MANUAL` — because no rate
 * provider is integrated. Same reasoning as the calendar.
 */
export const FINANCIAL_EXCHANGE_RATE_ENTRY_MODES = ['MANUAL'] as const;
export type FinancialExchangeRateEntryMode = (typeof FINANCIAL_EXCHANGE_RATE_ENTRY_MODES)[number];

/**
 * How many accounting periods a fiscal year may be divided into: quarterly, monthly, and
 * monthly plus the adjustment period. A closed list, because `periodCount` is not a free
 * number — seven periods is not a calendar anybody keeps, and an open integer would store it.
 */
export const FINANCIAL_FISCAL_PERIOD_COUNTS = [4, 12, 13] as const;

/** The period count that REQUIRES the adjustment period, and that the flag forces. */
export const FINANCIAL_PERIOD_COUNT_WITH_ADJUSTMENT = 13;

/** A bounded currency list — a dozen working currencies is already unusual. */
export const FINANCIAL_MAX_CURRENCIES = 12;

/** «تعداد اعشار» bounds. 0 (ریال) to 6 covers every real accounting precision. */
export const FINANCIAL_MAX_DECIMAL_PRECISION = 6;

/** ISO 4217 alphabetic shape. `IRR`/`IRT` are both real answers; neither is assumed. */
export const FINANCIAL_CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

/** The wire shape of an effective date: an ISO calendar date. */
const EFFECTIVE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The failure codes a refused settings act reports, so a client can branch on them. */
export const FINANCIAL_SETTINGS_ERROR = {
  INVALID: 'FINANCIAL_SETTINGS_INVALID',
  TRANSITION: 'FINANCIAL_SETTINGS_TRANSITION_REFUSED',
  EFFECTIVE_DATE: 'FINANCIAL_SETTINGS_EFFECTIVE_DATE_INVALID',
  DRAFT_EXISTS: 'FINANCIAL_SETTINGS_DRAFT_EXISTS',
  NOT_EDITABLE: 'FINANCIAL_SETTINGS_NOT_EDITABLE',
  IN_FORCE: 'FINANCIAL_SETTINGS_IN_FORCE',
  /**
   * FS-2A (§6.3) — the ONE member this phase adds to the family, and the plan names it: two operators
   * editing one draft must not silently overwrite each other, so a write that presents a stale
   * `updatedAt` is refused with this code. It is a member of THIS record rather than of
   * `chart.ts`'s twenty `FINANCIAL_CHART_*` codes because it is not a rule about a chart's structure —
   * it is the lifecycle's answer to "the version moved while you were typing", and it applies to every
   * scope that gains a compare-and-set, not only to the chart.
   */
  VERSION_CONFLICT: 'FINANCIAL_SETTINGS_VERSION_CONFLICT',
  /**
   * WP-03 / ADR-0007 §7 — approval is an act only an identifiable person may take, and never on a
   * version that person created. `APPROVER_REQUIRED` answers a machine actor (no `userId` to record
   * as `approved_by_user_id`, which `approved_evidence_check` would refuse anyway); `SELF_APPROVAL`
   * answers the four-eyes refusal `approved_four_eyes_check` enforces again at the write.
   */
  APPROVER_REQUIRED: 'FINANCIAL_SETTINGS_APPROVER_REQUIRED',
  SELF_APPROVAL: 'FINANCIAL_SETTINGS_SELF_APPROVAL',
  /** FL-015 — two published overrides of one Book would make "which governs?" ambiguous. */
  BOOK_OVERRIDE_OVERLAP: 'FINANCIAL_SETTINGS_BOOK_OVERRIDE_OVERLAP',
  /** FL-015 — a scope/area that the catalogue does not allow to be stated at Book level. */
  BOOK_SCOPE_NOT_ALLOWED: 'FINANCIAL_SETTINGS_BOOK_SCOPE_NOT_ALLOWED',
  /** FL-015 — the Accounting Book could not be resolved for this caller (absent, foreign, no access). */
  BOOK_NOT_FOUND: 'FINANCIAL_SETTINGS_BOOK_NOT_FOUND',
  /** FL-015 — the Accounting Book exists but its identity or chart is not configured. */
  BOOK_REQUIRES_CONFIGURATION: 'FINANCIAL_SETTINGS_BOOK_REQUIRES_CONFIGURATION',
  /** FL-015 — the accounting rule payload failed validation against the pinned chart. */
  ACCOUNTING_RULES_INVALID: 'FINANCIAL_SETTINGS_ACCOUNTING_RULES_INVALID',
  /** FL-015 — the Book identity directory is not composed in this runtime. */
  BOOK_DIRECTORY_UNAVAILABLE: 'FINANCIAL_SETTINGS_BOOK_DIRECTORY_UNAVAILABLE',
} as const;

/** One field-level refusal, in the shape the global exception filter renders. */
export function invalid(field: string, message: string): never {
  throw new BadRequestException({
    statusCode: 400,
    code: FINANCIAL_SETTINGS_ERROR.INVALID,
    field,
    message,
  });
}

/**
 * THE LEGAL TRANSITIONS, as data rather than as `if`s spread over five methods.
 *
 * FORWARD-ONLY: `DRAFT -> VALIDATED -> APPROVED -> PUBLISHED` never goes backwards. A validated
 * payload is what approval then publish makes immutable, so "back to draft" would mean editing a
 * payload somebody already certified. A correction after VALIDATED is a NEW version — the discipline
 * Commerce's workflow versions and HR's policy versions use.
 *
 * `APPROVED -> PUBLISHED` exists so that publication has a state it may only be reached FROM.
 * `... -> ARCHIVED` exists for retiring a version that never governed (DRAFT, VALIDATED, APPROVED)
 * or one that has been superseded; the service refuses `PUBLISHED -> ARCHIVED` for the version
 * currently in force, because archiving that one would leave the tenant with nothing governing
 * today. The way to retire it is to publish its successor.
 *
 * THE PROVISIONAL `VALIDATED -> PUBLISHED` EDGE IS REMOVED (WP-03 step 5): while no approve
 * operation existed it was the publish path's only source state, and deleting it earlier would have
 * made every tenant unable to publish at all. `POST /financial/settings/versions/:id/approve` now
 * exists, so the publish act can only be reached through an approval somebody other than the
 * author recorded — the four-eyes rule ADR-0007 §7 requires, enforced a second time by
 * `FinancialConfigurationVersion_approved_four_eyes_check` at the write.
 */
export const FINANCIAL_CONFIGURATION_TRANSITIONS: Readonly<
  Record<FinancialConfigurationStatus, readonly FinancialConfigurationStatus[]>
> = {
  DRAFT: ['VALIDATED', 'ARCHIVED'],
  VALIDATED: ['APPROVED', 'ARCHIVED'],
  APPROVED: ['PUBLISHED', 'ARCHIVED'],
  PUBLISHED: ['ARCHIVED'],
  ARCHIVED: [],
};


/**
 * Refuses a transition the lifecycle does not allow.
 *
 * A CONFLICT (409), not a 400: the request is well-formed and the version simply is not in a
 * state where that act makes sense — the same distinction the check-request state machine
 * draws between "malformed" and "wrong turn".
 */
export function assertConfigurationTransition(
  from: FinancialConfigurationStatus,
  to: FinancialConfigurationStatus
): void {
  if (!FINANCIAL_CONFIGURATION_TRANSITIONS[from].includes(to)) {
    throw new ConflictException({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.TRANSITION,
      from,
      to,
      message: `A ${from} configuration version cannot become ${to}.`,
    });
  }
}

/** True when the transition is legal — for the client's affordance and for the specs. */
export function canTransition(
  from: FinancialConfigurationStatus,
  to: FinancialConfigurationStatus
): boolean {
  return FINANCIAL_CONFIGURATION_TRANSITIONS[from].includes(to);
}

/**
 * Parses the wire's effective date into the `DATE` column value.
 *
 * UTC MIDNIGHT, ON PURPOSE. The column is `DATE`, so the stored value must be the day the
 * client stated in every timezone. Tehran is UTC+03:30, so a LOCAL-midnight `Date` would
 * serialise to the previous UTC day and every "in force since" question would be a day out.
 * The round-trip check refuses `2026-02-30`, which `Date` would otherwise roll forward to
 * March 2 without complaint.
 */
export function parseEffectiveDate(value: string, field = 'effectiveFrom'): Date {
  if (typeof value !== 'string' || !EFFECTIVE_DATE_PATTERN.test(value)) {
    throw new BadRequestException({
      statusCode: 400,
      code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
      field,
      message: 'An effective date must be stated as YYYY-MM-DD.',
    });
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException({
      statusCode: 400,
      code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
      field,
      message: 'That calendar date does not exist.',
    });
  }
  return parsed;
}

/** The wire shape of a stored `DATE` value — the exact ISO day, never a locale string. */
export function formatEffectiveDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

/**
 * The Jalali year/month/day a fiscal calendar describes, validated against the platform's own
 * calendar window and month arithmetic.
 *
 * `startDay` is checked against `jalaliMonthLength(fiscalYear, startMonth)` — the ONLY honest
 * way to answer "does Esfand have 30 days this year", because it depends on the leap year and
 * a literal 29/30/31 in the code would be wrong half the time.
 */
export function assertFiscalYearStart(
  fiscalYear: number,
  startMonth: number,
  startDay: number
): void {
  if (
    !Number.isInteger(fiscalYear) ||
    fiscalYear < MIN_JALALI_YEAR ||
    fiscalYear > MAX_JALALI_YEAR
  ) {
    invalid(
      'fiscalYear',
      `A fiscal year must be a Jalali year between ${MIN_JALALI_YEAR} and ${MAX_JALALI_YEAR}.`
    );
  }
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    invalid('startMonth', 'A fiscal year starts in month 1..12.');
  }
  const length = jalaliMonthLength(fiscalYear, startMonth);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > length) {
    invalid('startDay', `Month ${startMonth} of ${fiscalYear} has ${length} days.`);
  }
}

/** The normalized currency row a settings version stores. */
export interface FinancialCurrencyPayload {
  code: string;
  label: string;
  isBase: boolean;
}

/** The typed payload of an `ENTITY_SETTINGS` version, normalized. */
export interface FinancialEntitySettingsPayload {
  legalName: string;
  baseCurrency: string;
  displayCurrency: string;
  currencyDisplayPolicy: FinancialCurrencyDisplayPolicy;
  decimalPrecision: number;
  numberFormat: FinancialNumberFormat;
  calendarSystem: FinancialCalendarSystem;
  exchangeRateEntryMode: FinancialExchangeRateEntryMode;
  activeBranchName: string | null;
  currencies: FinancialCurrencyPayload[];
}

/** The caller's (wire-validated) input, before normalization. */
export interface FinancialEntitySettingsInput {
  legalName: string;
  baseCurrency: string;
  displayCurrency: string;
  currencyDisplayPolicy: FinancialCurrencyDisplayPolicy;
  decimalPrecision: number;
  numberFormat: FinancialNumberFormat;
  calendarSystem: FinancialCalendarSystem;
  exchangeRateEntryMode: FinancialExchangeRateEntryMode;
  activeBranchName?: string | null;
  currencies?: { code: string; label: string; isBase?: boolean }[];
}

/** The typed payload of a `FISCAL_CALENDAR` version, normalized. */
export interface FinancialFiscalCalendarPayload {
  fiscalYear: number;
  startMonth: number;
  startDay: number;
  periodCount: number;
  hasAdjustmentPeriod: boolean;
}

/** The caller's (wire-validated) fiscal-calendar input, before normalization. */
export interface FinancialFiscalCalendarInput {
  fiscalYear: number;
  startMonth: number;
  startDay: number;
  periodCount: number;
  hasAdjustmentPeriod?: boolean;
}

/**
 * Normalizes and cross-checks an `ENTITY_SETTINGS` payload.
 *
 * WHY THE CROSS-FIELD RULES LIVE HERE AND NOT IN THE DTO
 * -----------------------------------------------------
 * `class-validator` sees one property at a time; "exactly one currency row is the base AND it
 * is the one `baseCurrency` names" is a statement about the payload as a whole. Stating it in
 * the DTO would mean a custom validator nobody can read; stating it here means the SAME rule
 * guards the create route, the update route and any future import, and the spec can call it
 * directly.
 *
 * WHEN NO CURRENCY LIST IS STATED: the base currency alone is recorded. That is not a guess —
 * a base currency IS a currency the entity works with, and the label falls back to its code
 * (the code is the one name the ISO standard guarantees). A list, once stated, is held to the
 * full rule: unique codes, exactly one base, base == `baseCurrency`, `displayCurrency`
 * present.
 */
export function normalizeEntitySettingsInput(
  input: FinancialEntitySettingsInput
): FinancialEntitySettingsPayload {
  const legalName = (input.legalName ?? '').trim();
  if (legalName.length === 0 || legalName.length > 200) {
    invalid('legalName', 'A legal name is required and may not exceed 200 characters.');
  }
  if (!FINANCIAL_CURRENCY_CODE_PATTERN.test(input.baseCurrency ?? '')) {
    invalid('baseCurrency', 'A base currency is a three-letter ISO 4217 code.');
  }
  if (!FINANCIAL_CURRENCY_CODE_PATTERN.test(input.displayCurrency ?? '')) {
    invalid('displayCurrency', 'A display currency is a three-letter ISO 4217 code.');
  }
  if (!FINANCIAL_CURRENCY_DISPLAY_POLICIES.includes(input.currencyDisplayPolicy)) {
    invalid('currencyDisplayPolicy', 'Unknown currency display policy.');
  }
  if (
    !Number.isInteger(input.decimalPrecision) ||
    input.decimalPrecision < 0 ||
    input.decimalPrecision > FINANCIAL_MAX_DECIMAL_PRECISION
  ) {
    invalid(
      'decimalPrecision',
      `Decimals must be an integer between 0 and ${FINANCIAL_MAX_DECIMAL_PRECISION}.`
    );
  }
  if (!FINANCIAL_NUMBER_FORMATS.includes(input.numberFormat)) {
    invalid('numberFormat', 'Unknown number format.');
  }
  if (!FINANCIAL_CALENDAR_SYSTEMS.includes(input.calendarSystem)) {
    invalid('calendarSystem', 'Unknown calendar system.');
  }
  if (!FINANCIAL_EXCHANGE_RATE_ENTRY_MODES.includes(input.exchangeRateEntryMode)) {
    invalid('exchangeRateEntryMode', 'Unknown exchange-rate entry mode.');
  }

  const branch = (input.activeBranchName ?? '').trim();
  if (branch.length > 200) {
    invalid('activeBranchName', 'An operating unit may not exceed 200 characters.');
  }

  const stated = input.currencies ?? [];
  if (stated.length > FINANCIAL_MAX_CURRENCIES) {
    invalid('currencies', `At most ${FINANCIAL_MAX_CURRENCIES} currencies may be configured.`);
  }

  let currencies: FinancialCurrencyPayload[];
  if (stated.length === 0) {
    currencies = [{ code: input.baseCurrency, label: input.baseCurrency, isBase: true }];
  } else {
    const seen = new Set<string>();
    currencies = stated.map((row) => {
      const code = row.code ?? '';
      if (!FINANCIAL_CURRENCY_CODE_PATTERN.test(code)) {
        invalid('currencies', `"${code}" is not a three-letter ISO 4217 code.`);
      }
      if (seen.has(code)) invalid('currencies', `Currency ${code} is listed twice.`);
      seen.add(code);
      const label = (row.label ?? '').trim();
      if (label.length === 0 || label.length > 100) {
        invalid('currencies', `Currency ${code} needs a label of 1..100 characters.`);
      }
      return { code, label, isBase: row.isBase === true };
    });

    const bases = currencies.filter((row) => row.isBase);
    if (bases.length !== 1) {
      invalid('currencies', 'Exactly one currency must be marked as the base currency.');
    }
    if (bases[0].code !== input.baseCurrency) {
      invalid('currencies', 'The base currency row must name the configured base currency.');
    }
    if (!seen.has(input.displayCurrency)) {
      invalid('currencies', 'The display currency must appear in the currency list.');
    }
  }

  return {
    legalName,
    baseCurrency: input.baseCurrency,
    displayCurrency: input.displayCurrency,
    currencyDisplayPolicy: input.currencyDisplayPolicy,
    decimalPrecision: input.decimalPrecision,
    numberFormat: input.numberFormat,
    calendarSystem: input.calendarSystem,
    exchangeRateEntryMode: input.exchangeRateEntryMode,
    activeBranchName: branch.length === 0 ? null : branch,
    currencies,
  };
}

/**
 * Normalizes and cross-checks a `FISCAL_CALENDAR` payload.
 *
 * THE ADJUSTMENT FLAG AND THE PERIOD COUNT ARE ONE FACT. `hasAdjustmentPeriod: true` with
 * `periodCount: 12` would state two contradicting things about the same year, and every reader
 * that trusted one of them would be wrong half the time — so both directions are refused
 * rather than one being silently corrected into the other.
 */
export function normalizeFiscalCalendarInput(
  input: FinancialFiscalCalendarInput
): FinancialFiscalCalendarPayload {
  assertFiscalYearStart(input.fiscalYear, input.startMonth, input.startDay);

  if (!(FINANCIAL_FISCAL_PERIOD_COUNTS as readonly number[]).includes(input.periodCount)) {
    invalid(
      'periodCount',
      `A fiscal year divides into ${FINANCIAL_FISCAL_PERIOD_COUNTS.join(', ')} periods.`
    );
  }

  const hasAdjustmentPeriod = input.hasAdjustmentPeriod === true;
  const adjusted = input.periodCount === FINANCIAL_PERIOD_COUNT_WITH_ADJUSTMENT;
  if (hasAdjustmentPeriod !== adjusted) {
    invalid(
      'hasAdjustmentPeriod',
      `The adjustment period is the ${FINANCIAL_PERIOD_COUNT_WITH_ADJUSTMENT}th period: it is required with ${FINANCIAL_PERIOD_COUNT_WITH_ADJUSTMENT} periods and not allowed with ${input.periodCount}.`
    );
  }

  return {
    fiscalYear: input.fiscalYear,
    startMonth: input.startMonth,
    startDay: input.startDay,
    periodCount: input.periodCount,
    hasAdjustmentPeriod,
  };
}
