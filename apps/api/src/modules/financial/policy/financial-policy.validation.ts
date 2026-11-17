import type { FinancialReferenceSnapshot } from '../../../bridges/financial-reference/financial-reference.contract';
import {
  FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
  FINANCIAL_POLICY_ERROR,
  FINANCIAL_ROUNDING_POLICIES,
  findFinancialPolicyArea,
  findFinancialSourceEvent,
  findFinancialSourceEventsOfType,
  type FinancialAmountSource,
  type FinancialPolicyErrorCode,
} from './financial-policy';
import { dayOf } from './financial-policy.resolution';

/**
 * THE VALIDATION ENGINE (`§11`) AND THE DRY-RUN SIMULATOR (`§A.4`).
 *
 * WHAT THIS FILE IS: every check a candidate event→account mapping must pass before it could be
 * published, expressed as a PURE function over facts the caller supplies. It reads no database,
 * opens no transaction, posts no journal, consumes no document number, and writes nothing.
 *
 * WHY THE CONTEXT IS A SEPARATE ARGUMENT. The facts it validates against — the published chart,
 * the pinned dimension version, the rule matrix, the tenant's base currency — are OWNED by
 * Financial and already have exactly one reader (`FinancialReferenceReaderService`, the WP-D
 * source port over `financial-reference/v1`). Passing them in means this engine cannot invent a
 * second way to read them, and a test can drive it with a fixture instead of a database. The same
 * function therefore runs in three places with no second copy of any rule: the settings preview
 * route, the future publish gate, and the unit suite.
 *
 * WHAT IT REFUSES TO CHECK, AND SAYS SO
 * ------------------------------------
 * `§B` asks that the Journal Register be verified as existing, active and belonging to the
 * selected Book. Financial cannot read `accounting_journal` — `DR-03` forbids it — and the table
 * has NO status column at all, so "the register is active" is not a fact anybody can assert
 * (`§P§17-C`). Rather than skip the check silently (which would look like a pass) or fake it
 * (which would be a lie), every run returns an `unverifiable` list naming what could not be
 * proven. A reviewer reading a simulation knows which of its sentences are earned.
 */

/** One posting line a mapping proposes. Amounts are decimal STRINGS: never a JS number (`§D.2`). */
export interface EventAccountMappingLine {
  /** `DEBIT` or `CREDIT` — the side the amount lands on, never inferred from the account nature. */
  readonly role: 'DEBIT' | 'CREDIT';
  readonly accountIdentityId: string;
  readonly dimensions?: readonly {
    readonly levelIdentityId: string;
    readonly valueId: string;
    /** Optional because the published level already states the ordinal; refused when it contradicts. */
    readonly levelOrdinal?: number;
  }[];
}

/**
 * THE CANDIDATE MAPPING (`§A.1`) — a typed, allowlisted structure.
 *
 * There is no expression language, no SQL, no field path and no `eval`: §A.2's prohibition is
 * enforced by the SHAPE of this interface, because a mapping that can only name an account id,
 * an amount source from a closed enum and a dimension triple cannot express arbitrary code.
 */
export interface EventAccountMappingCandidate {
  readonly schemaVersion: string;
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceState: string;
  /** The register the posting enters. Never defaulted, never `GENERAL` by convention (`§B`). */
  readonly journalId: string;
  /** The published rule version the mapping was derived from. Never defaulted (`S8-DEF-1`). */
  readonly ruleVersion: string;
  readonly amountSource: FinancialAmountSource;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
  readonly rounding: {
    readonly policy: string;
    readonly currencyCode: string;
    readonly differenceAccountIdentityId?: string | null;
  } | null;
  readonly lines: readonly EventAccountMappingLine[];
}

/** One account, as the published chart states it. A subset of `FinancialReferenceAccount`. */
export interface PolicyAccountFact {
  readonly code: string;
  readonly title: string;
  readonly nature: 'DEBIT' | 'CREDIT';
  readonly isPosting: boolean;
  readonly isActive: boolean;
  readonly tierIsPostingCapable: boolean;
}

/**
 * The facts a validation may read — built from ONE `financial-reference/v1` snapshot plus the
 * published `ENTITY_SETTINGS` payload. Nothing here is derived from `accounting_db`.
 */
export interface EventAccountMappingContext {
  readonly tenantId: string;
  readonly chartVersionId: string;
  readonly chartVersionNumber: number;
  readonly dimensionVersionId: string;
  readonly accounts: ReadonlyMap<string, PolicyAccountFact>;
  /** `levelIdentityId` → its published ordinal and active state. */
  readonly levels: ReadonlyMap<string, { ordinal: number; isActive: boolean }>;
  /** `valueId` → the `levelIdentityId` it belongs to, for ACTIVE values only. */
  readonly activeValueLevel: ReadonlyMap<string, string>;
  /** `accountIdentityId` → (`levelIdentityId` → verdict). An unlisted pair means `FORBIDDEN`. */
  readonly rules: ReadonlyMap<string, ReadonlyMap<string, 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN'>>;
  /** The tenant's base currency, from the published `ENTITY_SETTINGS` version. */
  readonly baseCurrencyCode: string;
}
/** Build the validation context from a published snapshot. The ONLY constructor of it. */
export function eventAccountMappingContextFromSnapshot(
  snapshot: FinancialReferenceSnapshot,
  baseCurrencyCode: string
): EventAccountMappingContext {
  const accounts = new Map<string, PolicyAccountFact>();
  for (const account of snapshot.accounts) {
    accounts.set(account.accountIdentityId, {
      code: account.code,
      title: account.title,
      nature: account.nature,
      isPosting: account.isPosting,
      isActive: account.isActive,
      tierIsPostingCapable: account.tierIsPostingCapable,
    });
  }

  const levels = new Map<string, { ordinal: number; isActive: boolean }>();
  for (const level of snapshot.levels) {
    levels.set(level.levelIdentityId, { ordinal: level.ordinal, isActive: level.isActive });
  }

  const activeValueLevel = new Map<string, string>();
  for (const value of snapshot.values) {
    if (value.isActive) activeValueLevel.set(value.valueId, value.levelIdentityId);
  }

  const rules = new Map<string, Map<string, 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN'>>();
  for (const rule of snapshot.rules) {
    const byLevel = rules.get(rule.accountIdentityId) ?? new Map();
    byLevel.set(rule.levelIdentityId, rule.requirement);
    rules.set(rule.accountIdentityId, byLevel);
  }

  return {
    tenantId: snapshot.tenantId,
    chartVersionId: snapshot.chartVersionId,
    chartVersionNumber: snapshot.chartVersionNumber,
    dimensionVersionId: snapshot.dimensionVersionId,
    accounts,
    levels,
    activeValueLevel,
    rules,
    baseCurrencyCode,
  };
}

/** One typed finding. `field` names the candidate member at fault, or `null` for the whole rule. */
export interface PolicyFinding {
  readonly code: FinancialPolicyErrorCode;
  readonly field: string | null;
  readonly message: string;
}

/**
 * A check that COULD NOT RUN, named so it can never be read as a check that passed.
 *
 * The set is small and closed: each member is a fact the Financial context structurally cannot
 * see. A new member is a new sentence in the report — not a silenced catch block.
 */
export interface PolicyUnverifiableCheck {
  readonly code: string;
  readonly message: string;
}

export const POLICY_UNVERIFIABLE = {
  /** `DR-03`: Financial does not read `accounting_db`, so the register cannot be inspected. */
  JOURNAL_NOT_READABLE: 'POLICY_JOURNAL_NOT_READABLE',
  /** `§P§17-C`: the register table has no lifecycle column, so "active" has no representation. */
  JOURNAL_ACTIVE_STATE_ABSENT: 'POLICY_JOURNAL_ACTIVE_STATE_ABSENT',
  /** The book's functional currency is an Accounting column; only the tenant base is readable. */
  BOOK_FUNCTIONAL_CURRENCY_NOT_READABLE: 'POLICY_BOOK_FUNCTIONAL_CURRENCY_NOT_READABLE',
  /** The Writers' rounding runs at post time; this engine only validates the DECLARED policy. */
  ROUNDING_APPLIED_BY_WRITER: 'POLICY_ROUNDING_APPLIED_BY_WRITER',
} as const;

/** The outcome of one validation. `ok` is true iff `errors` is empty. */
export interface PolicyValidationResult {
  readonly ok: boolean;
  readonly errors: readonly PolicyFinding[];
  readonly warnings: readonly PolicyFinding[];
  readonly unverifiable: readonly PolicyUnverifiableCheck[];
}
/**
 * EXACT DECIMAL ARITHMETIC, on strings, without a float and without a dependency.
 *
 * WHY NOT `Number`. `10` §F§7 and `§D.2` both forbid converting money to a JS number: `0.1 + 0.2`
 * is not `0.3`, and a rule that says "debit equals credit" must be decided exactly or not at
 * all. WHY NOT `Prisma.Decimal`: this file is deliberately DB-free so it can be unit-tested and
 * so importing a generated client into a policy module would make the module depend on a
 * datasource it never touches. `BigInt` on the unscaled digits is exact, small, and has no
 * rounding behaviour to reason about.
 */
const DECIMAL_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;

interface DecimalParts {
  readonly negative: boolean;
  readonly digits: bigint;
  readonly scale: number;
}

function parseDecimal(value: string): DecimalParts | null {
  const match = DECIMAL_PATTERN.exec(value.trim());
  if (!match) return null;
  const fraction = match[3] ?? '';
  const digits = BigInt(`${match[2]}${fraction}`);
  return { negative: match[1] === '-', digits, scale: fraction.length };
}

function formatDecimal(parts: DecimalParts): string {
  const text = parts.digits.toString().padStart(parts.scale + 1, '0');
  const whole = parts.scale === 0 ? text : text.slice(0, text.length - parts.scale);
  const fraction = parts.scale === 0 ? '' : `.${text.slice(text.length - parts.scale)}`;
  const zero = parts.digits === BigInt(0);
  return `${parts.negative && !zero ? '-' : ''}${whole}${fraction}`;
}

/** The exact sum of two decimal strings, or `null` when either is not a decimal. */
export function addDecimal(left: string, right: string): string | null {
  const a = parseDecimal(left);
  const b = parseDecimal(right);
  if (!a || !b) return null;
  const scale = Math.max(a.scale, b.scale);
  const scaledA = a.digits * BigInt(10) ** BigInt(scale - a.scale) * (a.negative ? -BigInt(1) : BigInt(1));
  const scaledB = b.digits * BigInt(10) ** BigInt(scale - b.scale) * (b.negative ? -BigInt(1) : BigInt(1));
  const sum = scaledA + scaledB;
  return formatDecimal({ negative: sum < BigInt(0), digits: sum < BigInt(0) ? -sum : sum, scale });
}

/** -1 / 0 / 1, or `null` when either side is not a decimal. */
export function compareDecimal(left: string, right: string): number | null {
  const negated = negateDecimal(right);
  if (negated === null) return null;
  const difference = addDecimal(left, negated);
  if (difference === null) return null;
  const parts = parseDecimal(difference)!;
  if (parts.digits === BigInt(0)) return 0;
  return parts.negative ? -1 : 1;
}

/** `-x` for a decimal string (toggling, not prefixing — `--5` must not be produced), else `null`. */
export function negateDecimal(value: string): string | null {
  const parts = parseDecimal(value);
  if (!parts) return null;
  return formatDecimal({ ...parts, negative: !parts.negative });
}

/** True for a decimal string that is exactly zero (and `false` for a non-decimal). */
export function isZeroDecimal(value: string): boolean {
  const parts = parseDecimal(value);
  return parts !== null && parts.digits === BigInt(0);
}

/** True when the string is a well-formed decimal this engine will accept as money. */
export function isDecimalString(value: string): boolean {
  return parseDecimal(value) !== null;
}
/** A uuid, in the only shape a register id may arrive in. `accounting_journal.id` is `@db.Uuid`. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * THE VALIDATION (`§11`), run over a candidate and the published facts.
 *
 * EVERY CHECK IS ORDERED SO THE FIRST REFUSAL IS THE MOST INFORMATIVE ONE: the event, then the
 * amount source, then the rule version, then the register, then dates, then accounts and
 * dimensions, then rounding. A caller that fixes the first finding and re-runs sees the next,
 * which is how a form with one message area behaves — and `simulateEventAccountMapping` returns
 * the whole list at once for a form that shows every error.
 *
 * `businessDate` is OPTIONAL here and REQUIRED by the simulator: a publish-time validation asks
 * "is this rule well formed", while a simulation asks "does this rule apply on this day".
 */
export function validateEventAccountMapping(
  candidate: EventAccountMappingCandidate,
  context: EventAccountMappingContext,
  options: { readonly businessDate?: string | null } = {}
): PolicyValidationResult {
  const errors: PolicyFinding[] = [];
  const warnings: PolicyFinding[] = [];
  const unverifiable: PolicyUnverifiableCheck[] = [
    {
      code: POLICY_UNVERIFIABLE.JOURNAL_NOT_READABLE,
      message:
        'دفتر روزنامه در accounting_db است و Financial آن را نمی‌خواند (DR-03)؛ وجود و تعلق آن به دفتر بررسی نشد.',
    },
    {
      code: POLICY_UNVERIFIABLE.JOURNAL_ACTIVE_STATE_ABSENT,
      message:
        'جدول accounting_journal ستون وضعیت ندارد، بنابراین «فعال بودن» دفتر روزنامه قابل اثبات نیست (§P§17-C).',
    },
    {
      code: POLICY_UNVERIFIABLE.BOOK_FUNCTIONAL_CURRENCY_NOT_READABLE,
      message:
        'ارز کارکردی دفتر در accounting_book است؛ فقط ارز پایهٔ منتشرشدهٔ همین مستأجر خوانده شد.',
    },
  ];

  const fail = (code: FinancialPolicyErrorCode, field: string | null, message: string): void => {
    errors.push({ code, field, message });
  };

  // 1 — CONTRACT VERSION. An unreadable schema is refused before anything else is interpreted.
  if (candidate.schemaVersion !== FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION) {
    fail(
      FINANCIAL_POLICY_ERROR.SCHEMA_VERSION_UNSUPPORTED,
      'schemaVersion',
      `This runtime implements ${FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION} and refuses ${String(
        candidate.schemaVersion
      )}.`
    );
  }

  // 2 — THE EVENT. Unknown is not the same refusal as "wrong state": one is a typo, the other is
  // a mapping for a state that never posts, and a reviewer needs to know which.
  const event = findFinancialSourceEvent(
    candidate.sourceContext,
    candidate.sourceType,
    candidate.sourceState
  );
  if (!event) {
    const sameType = findFinancialSourceEventsOfType(candidate.sourceContext, candidate.sourceType);
    if (sameType.length > 0) {
      fail(
        FINANCIAL_POLICY_ERROR.SOURCE_STATE_NOT_ELIGIBLE,
        'sourceState',
        `${candidate.sourceType} posts from ${sameType
          .map((entry) => entry.sourceState)
          .join(', ')} and not from ${String(candidate.sourceState)}.`
      );
    } else {
      fail(
        FINANCIAL_POLICY_ERROR.SOURCE_EVENT_UNKNOWN,
        'sourceType',
        `${String(candidate.sourceContext)}/${String(candidate.sourceType)} is not a registered Financial source event.`
      );
    }
  }

  // 3 — THE AMOUNT SOURCE. §A.3: a mapping must name an authority the source actually has.
  if (event && candidate.amountSource !== event.amountSource) {
    fail(
      FINANCIAL_POLICY_ERROR.AMOUNT_SOURCE_UNAVAILABLE,
      'amountSource',
      `${event.sourceType} supplies ${event.amountSource} (${event.amountOwner}); the mapping states ${String(
        candidate.amountSource
      )}.`
    );
  }

  // 4 — THE RULE VERSION. `S8-DEF-1` measured that an entry without provenance is refused by the
  // Accounting CHECK; a mapping that states none would produce exactly that refusal.
  if ((candidate.ruleVersion ?? '').trim().length === 0) {
    fail(
      FINANCIAL_POLICY_ERROR.RULE_VERSION_MISSING,
      'ruleVersion',
      'A mapping must state the published rule version it was derived from; it is never defaulted.'
    );
  }

  // 5 — THE REGISTER. Required and explicit: §B forbids an implicit default, so an absent
  // register is a refusal rather than a reason to look one up.
  if (!UUID_PATTERN.test(candidate.journalId ?? '')) {
    fail(
      FINANCIAL_POLICY_ERROR.JOURNAL_REQUIRED,
      'journalId',
      'The mapping must name the journal register (uuid) the posting enters; no default register exists.'
    );
  }
  // 6 — EFFECTIVE DATES. A window with no start, or one that ends before it starts, cannot be
  // resolved by anyone; and a business date outside the window is a DATED refusal, not "missing".
  const fromDay = dayOf(candidate.effectiveFrom ?? null);
  const toDay = candidate.effectiveTo === null ? null : dayOf(candidate.effectiveTo);
  if (fromDay === null) {
    fail(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      'effectiveFrom',
      `effectiveFrom must be a calendar day (YYYY-MM-DD); it is ${String(candidate.effectiveFrom)}.`
    );
  }
  if (candidate.effectiveTo !== null && toDay === null) {
    fail(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      'effectiveTo',
      `effectiveTo must be a calendar day (YYYY-MM-DD) or null; it is ${String(candidate.effectiveTo)}.`
    );
  }
  if (fromDay !== null && toDay !== null && toDay <= fromDay) {
    fail(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
      'effectiveTo',
      'effectiveTo must be strictly after effectiveFrom: the interval is half-open and must not be empty.'
    );
  }
  if (options.businessDate) {
    const businessDay = dayOf(options.businessDate);
    if (businessDay === null) {
      fail(
        FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID,
        'businessDate',
        `businessDate must be a calendar day (YYYY-MM-DD); it is ${String(options.businessDate)}.`
      );
    } else if (fromDay !== null && businessDay < fromDay) {
      fail(
        FINANCIAL_POLICY_ERROR.NOT_YET_EFFECTIVE,
        'effectiveFrom',
        `The mapping takes effect on ${String(candidate.effectiveFrom)}, after the business date ${options.businessDate}.`
      );
    } else if (toDay !== null && businessDay >= toDay) {
      fail(
        FINANCIAL_POLICY_ERROR.MAPPING_EXPIRED,
        'effectiveTo',
        `The mapping stopped applying on ${String(candidate.effectiveTo)}, before the business date ${options.businessDate}.`
      );
    }
  }

  // 7 — THE LINES. A rule needs at least one side; a rule that names only debits does not balance.
  const lines = Array.isArray(candidate.lines) ? candidate.lines : [];
  if (!lines.some((line) => line.role === 'DEBIT') || !lines.some((line) => line.role === 'CREDIT')) {
    fail(
      FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED,
      'lines',
      'A mapping must name at least one DEBIT line and one CREDIT line; a one-sided rule cannot balance.'
    );
  }

  for (const [index, line] of lines.entries()) {
    if (line.role !== 'DEBIT' && line.role !== 'CREDIT') {
      fail(
        FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED,
        `lines[${index}].role`,
        `A line states DEBIT or CREDIT; it states ${String(line.role)}.`
      );
      continue;
    }
    checkAccount(`lines[${index}].accountIdentityId`, line.accountIdentityId, context, fail);
    checkDimensions(`lines[${index}].dimensions`, line, context, fail);
  }

  // 8 — ROUNDING (§D). The engine validates the DECLARED policy; the Writer applies it.
  if (candidate.rounding) {
    unverifiable.push({
      code: POLICY_UNVERIFIABLE.ROUNDING_APPLIED_BY_WRITER,
      message:
        'اعمال گردکردن در Accounting Posting Writer انجام می‌شود؛ این اعتبارسنجی فقط سیاست اعلام‌شده را بررسی کرد.',
    });
    const policy = String(candidate.rounding.policy ?? '');
    if (!(FINANCIAL_ROUNDING_POLICIES as readonly string[]).includes(policy)) {
      fail(
        FINANCIAL_POLICY_ERROR.ROUNDING_POLICY_UNSUPPORTED,
        'rounding.policy',
        `The Writer implements ${FINANCIAL_ROUNDING_POLICIES.join(' and ')} and refuses ${policy}.`
      );
    } else if (policy === 'LINE') {
      // `LINE` rounding posts a residual, so the residual account must be a real posting account.
      const differenceAccount = candidate.rounding.differenceAccountIdentityId ?? null;
      if (differenceAccount === null) {
        fail(
          FINANCIAL_POLICY_ERROR.ROUNDING_ACCOUNT_INVALID,
          'rounding.differenceAccountIdentityId',
          'LINE rounding posts a residual and requires the rounding-difference account.'
        );
      } else {
        checkAccount('rounding.differenceAccountIdentityId', differenceAccount, context, fail);
      }
    }
    // A rounding currency other than the tenant's base is a FOREIGN-CURRENCY path, and `G-5` has
    // not chosen an authority for it. The candidate is not wrong; the platform is not ready —
    // so it is a warning here and a refusal in the simulator (which knows the document currency).
    if (candidate.rounding.currencyCode !== context.baseCurrencyCode) {
      warnings.push({
        code: FINANCIAL_POLICY_ERROR.FX_AUTHORITY_UNAVAILABLE,
        field: 'rounding.currencyCode',
        message: `گردکردن در ${String(
          candidate.rounding.currencyCode
        )} انجام می‌شود در حالی که ارز پایه ${context.baseCurrencyCode} است؛ اجرای واقعی به مرجع رسمی نرخ ارز نیاز دارد (G-5).`,
      });
    }
  }

  return { ok: errors.length === 0, errors, warnings, unverifiable };
}
/**
 * ONE ACCOUNT, CHECKED AGAINST THE PUBLISHED CHART.
 *
 * WHAT IS CHECKED: existence, active state, and posting capability — both the account's own flag
 * and its tier's, because the chart states those as two different facts and a posting account on
 * a non-posting tier is a configuration defect a reader would otherwise only discover at post
 * time.
 *
 * WHAT IS DELIBERATELY NOT CHECKED: the account's NATURE against the line's ROLE.
 * "A DEBIT line must point at a DEBIT-nature account" is not an accounting rule — crediting a
 * bank account (an asset) is exactly what paying by cheque does. §11 lists "correct
 * nature/classification" as a check, and the honest form of it is that the nature must be
 * PRESENT and known, which the published chart guarantees; asserting direction from nature would
 * refuse legitimate entries, so it is not done and the report says so.
 */
function checkAccount(
  field: string,
  accountIdentityId: string,
  context: EventAccountMappingContext,
  fail: (code: FinancialPolicyErrorCode, field: string | null, message: string) => void
): void {
  const account = context.accounts.get(accountIdentityId);
  if (!account) {
    fail(
      FINANCIAL_POLICY_ERROR.ACCOUNT_UNKNOWN,
      field,
      `${String(
        accountIdentityId
      )} is not an account of published chart revision ${context.chartVersionNumber}.`
    );
    return;
  }
  if (!account.isActive) {
    fail(
      FINANCIAL_POLICY_ERROR.ACCOUNT_INACTIVE,
      field,
      `Account ${account.code} «${account.title}» is inactive in the published chart.`
    );
  }
  if (!account.isPosting) {
    fail(
      FINANCIAL_POLICY_ERROR.ACCOUNT_NOT_POSTING,
      field,
      `Account ${account.code} «${account.title}» is not a posting account.`
    );
  } else if (!account.tierIsPostingCapable) {
    fail(
      FINANCIAL_POLICY_ERROR.ACCOUNT_NOT_POSTING,
      field,
      `Account ${account.code} sits on a tier the published chart does not mark posting-capable.`
    );
  }
}

/**
 * ONE LINE'S DIMENSIONS, CHECKED AGAINST THE PUBLISHED RULE MATRIX.
 *
 * THE MATRIX'S OWN SEMANTICS ARE PRESERVED EXACTLY, because a second interpretation of it here
 * would be a second source of truth for the same rule:
 *   * an UNLISTED (account, level) pair means `FORBIDDEN` — absence is not permission;
 *   * `REQUIRED` must be PRESENT on the line;
 *   * `FORBIDDEN` must be ABSENT;
 *   * a value must belong to the level it is stated under, and must still be ACTIVE.
 */
function checkDimensions(
  field: string,
  line: EventAccountMappingLine,
  context: EventAccountMappingContext,
  fail: (code: FinancialPolicyErrorCode, field: string | null, message: string) => void
): void {
  const stated = line.dimensions ?? [];
  const accountRules = context.rules.get(line.accountIdentityId);

  for (const [index, dimension] of stated.entries()) {
    const levelField = `${field}[${index}].levelIdentityId`;
    const level = context.levels.get(dimension.levelIdentityId);
    if (!level) {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_LEVEL_UNKNOWN,
        levelField,
        `${String(dimension.levelIdentityId)} is not a level of the published dimension version.`
      );
      continue;
    }
    if (!level.isActive) {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_LEVEL_UNKNOWN,
        levelField,
        `Level ${String(dimension.levelIdentityId)} is inactive in the published dimension version.`
      );
    }
    if (dimension.levelOrdinal !== undefined && dimension.levelOrdinal !== level.ordinal) {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_LEVEL_UNKNOWN,
        `${field}[${index}].levelOrdinal`,
        `The line states ordinal ${dimension.levelOrdinal} for a level the published version places at ${level.ordinal}.`
      );
    }
    const valueLevel = context.activeValueLevel.get(dimension.valueId);
    if (valueLevel !== dimension.levelIdentityId) {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_VALUE_UNKNOWN,
        `${field}[${index}].valueId`,
        `${String(dimension.valueId)} is not an active value of level ${String(
          dimension.levelIdentityId
        )}.`
      );
    }
    const verdict = accountRules?.get(dimension.levelIdentityId) ?? 'FORBIDDEN';
    if (verdict === 'FORBIDDEN') {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_FORBIDDEN,
        `${field}[${index}].levelIdentityId`,
        `The rule matrix forbids level ${String(dimension.levelIdentityId)} for this account (an unlisted pair is FORBIDDEN).`
      );
    }
  }

  for (const [levelIdentityId, verdict] of accountRules ?? []) {
    if (verdict !== 'REQUIRED') continue;
    if (!stated.some((dimension) => dimension.levelIdentityId === levelIdentityId)) {
      fail(
        FINANCIAL_POLICY_ERROR.DIMENSION_REQUIRED_MISSING,
        field,
        `The rule matrix requires level ${levelIdentityId} on this account and the line omits it.`
      );
    }
  }
}
/**
 * THE DRY RUN (`§A.4`) — what a mapping WOULD post, and every reason it would not.
 *
 * WHAT IT MUST NEVER DO, and cannot: post a journal, consume a document number, write a row.
 * `persisted` is the literal `false` rather than a boolean a caller could set, and the
 * `persistence` block names the schema change that would be needed to store the mapping at all.
 * A simulation is therefore not a "pre-published" configuration, and no screen may render it as
 * one (`§A.4`: "Do not represent a simulation as an accepted real Posting").
 *
 * THE AMOUNT IS NOT SPLIT. The mapping DSL names lines but no proportions, so a rule with two
 * debit lines cannot be satisfied by one document amount without inventing an allocation — which
 * §A.3 forbids in the same words it forbids inventing a header amount. Such a rule is refused
 * here and stays refused until the contract carries proportions.
 */
export interface EventAccountMappingSimulationInput {
  readonly candidate: EventAccountMappingCandidate;
  /** The day the document would post on — the resolver's `businessDate`. */
  readonly businessDate: string;
  /** The source's amount, as an exact decimal string. Never a JS number. */
  readonly amount: string;
  /** The DOCUMENT's currency, which is what makes the FX refusal (`G-5`) decidable. */
  readonly documentCurrencyCode: string;
}

export interface SimulatedPostingLine {
  readonly role: 'DEBIT' | 'CREDIT';
  readonly accountIdentityId: string;
  readonly accountCode: string;
  readonly accountTitle: string;
  readonly debit: string;
  readonly credit: string;
  readonly dimensions: readonly {
    readonly levelIdentityId: string;
    readonly levelOrdinal: number;
    readonly valueId: string;
  }[];
}

export interface EventAccountMappingSimulation {
  /** Literal `false`: a simulation stores nothing, and the type says so. */
  readonly persisted: false;
  readonly schemaVersion: string;
  readonly configuration: {
    readonly versionId: string;
    readonly versionNumber: number;
    readonly dimensionVersionId: string;
    readonly baseCurrencyCode: string;
  };
  readonly ruleVersion: string;
  readonly event: {
    readonly key: string;
    readonly title: string;
    readonly sourceContext: string;
    readonly sourceType: string;
    readonly sourceState: string;
    readonly amountSource: FinancialAmountSource;
    readonly amountOwner: string;
  } | null;
  readonly amountProvenance: {
    readonly source: FinancialAmountSource;
    readonly owner: string;
    readonly value: string;
    readonly currencyCode: string;
  } | null;
  readonly lines: readonly SimulatedPostingLine[];
  readonly totals: { readonly debit: string; readonly credit: string; readonly balanced: boolean };
  readonly validation: PolicyValidationResult;
  /** Why the mapping cannot be STORED. Not a candidate error: a schema fact (`§P§17-A`). */
  readonly persistence: {
    readonly available: false;
    readonly code: FinancialPolicyErrorCode;
    readonly blockedBy: readonly string[];
  };
}
export function simulateEventAccountMapping(
  input: EventAccountMappingSimulationInput,
  context: EventAccountMappingContext
): EventAccountMappingSimulation {
  const validation = validateEventAccountMapping(input.candidate, context, {
    businessDate: input.businessDate,
  });
  const errors: PolicyFinding[] = [...validation.errors];
  const fail = (code: FinancialPolicyErrorCode, field: string | null, message: string): void => {
    errors.push({ code, field, message });
  };

  const candidate = input.candidate;
  const event = findFinancialSourceEvent(
    candidate.sourceContext,
    candidate.sourceType,
    candidate.sourceState
  );

  // THE AMOUNT. §A.3: no amount, no simulation — and never an invented one.
  const amountValid = isDecimalString(input.amount);
  if (!amountValid) {
    fail(
      FINANCIAL_POLICY_ERROR.AMOUNT_MISSING,
      'amount',
      `The simulation needs the document amount as an exact decimal; it received ${String(input.amount)}.`
    );
  } else if (isZeroDecimal(input.amount)) {
    fail(
      FINANCIAL_POLICY_ERROR.AMOUNT_MISSING,
      'amount',
      'A posting of exactly zero is not a posting; the document states no amount.'
    );
  }

  // THE FX AUTHORITY. `G-5`: a document in another currency has no authoritative rate, so the
  // simulation refuses rather than converting at a rate nobody approved (`§E.1`).
  if (input.documentCurrencyCode !== context.baseCurrencyCode) {
    fail(
      FINANCIAL_POLICY_ERROR.FX_AUTHORITY_UNAVAILABLE,
      'documentCurrencyCode',
      `The document is stated in ${String(
        input.documentCurrencyCode
      )} and the tenant's base currency is ${context.baseCurrencyCode}; no authoritative rate source exists (G-5), so the posting is refused.`
    );
  }

  const stated = Array.isArray(candidate.lines) ? candidate.lines : [];
  const debitLines = stated.filter((line) => line.role === 'DEBIT');
  const creditLines = stated.filter((line) => line.role === 'CREDIT');
  const derivable = debitLines.length === 1 && creditLines.length === 1;
  if (!derivable) {
    fail(
      FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED,
      'lines',
      `The mapping states ${debitLines.length} debit and ${creditLines.length} credit line(s); one document amount cannot be split without proportions the contract does not carry.`
    );
  }

  const lines: SimulatedPostingLine[] = [];
  if (derivable && amountValid) {
    const sides: readonly [EventAccountMappingLine, 'DEBIT' | 'CREDIT'][] = [
      [debitLines[0], 'DEBIT'],
      [creditLines[0], 'CREDIT'],
    ];
    for (const [line, side] of sides) {
      const account = context.accounts.get(line.accountIdentityId);
      lines.push({
        role: side,
        accountIdentityId: line.accountIdentityId,
        accountCode: account?.code ?? '',
        accountTitle: account?.title ?? '',
        debit: side === 'DEBIT' ? input.amount : '0',
        credit: side === 'CREDIT' ? input.amount : '0',
        dimensions: (line.dimensions ?? []).map((dimension) => ({
          levelIdentityId: dimension.levelIdentityId,
          levelOrdinal:
            dimension.levelOrdinal ?? context.levels.get(dimension.levelIdentityId)?.ordinal ?? 0,
          valueId: dimension.valueId,
        })),
      });
    }
  }

  const debitTotal = lines.reduce<string>((sum, line) => addDecimal(sum, line.debit) ?? sum, '0');
  const creditTotal = lines.reduce<string>((sum, line) => addDecimal(sum, line.credit) ?? sum, '0');
  const balanced =
    lines.length > 0 && compareDecimal(debitTotal, creditTotal) === 0 && !isZeroDecimal(debitTotal);
  if (lines.length > 0 && !balanced) {
    fail(
      FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED,
      'lines',
      `The derived lines post ${debitTotal} debit against ${creditTotal} credit.`
    );
  }

  const area = findFinancialPolicyArea('event-account-mapping');

  return {
    persisted: false,
    schemaVersion: candidate.schemaVersion,
    configuration: {
      versionId: context.chartVersionId,
      versionNumber: context.chartVersionNumber,
      dimensionVersionId: context.dimensionVersionId,
      baseCurrencyCode: context.baseCurrencyCode,
    },
    ruleVersion: candidate.ruleVersion,
    event: event
      ? {
          key: event.key,
          title: event.title,
          sourceContext: event.sourceContext,
          sourceType: event.sourceType,
          sourceState: event.sourceState,
          amountSource: event.amountSource,
          amountOwner: event.amountOwner,
        }
      : null,
    amountProvenance: event
      ? {
          source: event.amountSource,
          owner: event.amountOwner,
          value: input.amount,
          currencyCode: input.documentCurrencyCode,
        }
      : null,
    lines,
    totals: { debit: debitTotal, credit: creditTotal, balanced },
    validation: {
      ok: errors.length === 0,
      errors,
      warnings: validation.warnings,
      unverifiable: validation.unverifiable,
    },
    persistence: {
      available: false,
      code: FINANCIAL_POLICY_ERROR.PERSISTENCE_UNAVAILABLE,
      blockedBy: (area?.blockedBy ?? []).slice(),
    },
  };
}