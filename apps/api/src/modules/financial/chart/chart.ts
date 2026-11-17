import { BadRequestException, ConflictException } from '@nestjs/common';
import type {
  FinancialConfigurationScope,
  FinancialConfigurationStatus,
} from '../settings/settings';

/**
 * FS-2A — CHART OF ACCOUNTS: the structural rules of plan §4.3, as pure decisions.
 *
 * WHAT THIS FILE IS
 * -----------------
 * Every rule that decides whether a chart of accounts is internally consistent: the ladder's
 * shape, an account's place in it, its code, its nature, its posting/aggregate flags, its
 * control-account obligation, the rules that guard the dimension pin, and the acts that are
 * REFUSED rather than performed (deactivating a parent that still has active descendants,
 * re-pointing an identity posted rows exist for, removing a tier that still holds accounts,
 * re-pointing the pin of a version that is no longer a draft).
 *
 * WHAT IT DELIBERATELY IS NOT
 * ---------------------------
 * No `PrismaClient`, no repository, no transaction, no HTTP handler, no `@Injectable`, no
 * filesystem, no network. FS-1's reason, unchanged: the same function must run in the service
 * AND in the spec, so there is one implementation rather than a wire copy and a storage copy
 * that drift apart. A rule that needed a database to be *expressed* is a rule PostgreSQL
 * already enforces, and those are named as such below instead of being re-implemented.
 *
 * TENANT IDENTITY IS NEVER AN INPUT TO A DECISION. `tenantId` appears exactly once — on the
 * pin check — and only to COMPARE the resolved dimension version's tenant with the actor's.
 * It is supplied by the service from `resolveFinancialActor`, never from a request body, and
 * it never selects, filters or scopes anything here: scoping a query belongs to the
 * repository. What this file may not do is what would make a cross-tenant read possible: it
 * cannot be told who owns a row by the caller of an HTTP route.
 *
 * RULES THE DATABASE ENFORCES, NAMED RATHER THAN DUPLICATED
 * ---------------------------------------------------------
 * The domain mirrors most of these deliberately — a driver error surfaces to the client as a
 * 500 in this platform's filter, not as a Persian sentence — and each mirror is a service
 * promise that the DB backs up if the promise is ever broken:
 *
 *   * `(tenant, chart_configuration_id, code)` unique → `FINANCIAL_CHART_CODE_DUPLICATE` mirrored
 *   * `(tenant, chart_configuration_id, account_identity_id)` unique → `..._ACCOUNT_DUPLICATE`
 *   * `tierId` / `parentAccountId` prove "same version" → not re-checked; unrepresentable
 *   * identity / tier `ON DELETE RESTRICT` → `FINANCIAL_CHART_IDENTITY_REQUIRED` is about
 *     MAPPING a clone onto existing identities, not about deletion
 *   * `code` / `code_path` column widths → mirrored as refusals, so the message names digits
 *
 * ONE CORRECTION, STATED HERE RATHER THAN DISCOVERED LATER
 * --------------------------------------------------------
 * The FS-2A database report's §17 calls these "the fourteen §4.3 refusal codes". §4.3's table
 * actually enumerates SIXTEEN `FINANCIAL_CHART_*` codes (the seventeenth row,
 * `FINANCIAL_DIMENSION_LEVEL_NOT_IN_VERSION`, belongs to FS-2B's rule matrix and is
 * deliberately NOT implemented here), and the plan names four more chart codes outside §4.3:
 * `..._DIMENSION_PIN_REQUIRED` (§4.4.2, §5.8), `..._TIER_IN_USE` (§4.4.1),
 * `..._DIMENSION_VERSION_ARCHIVED` (§5.8) and `..._DIMENSION_INCOMPATIBLE` (§4.7 step 2).
 * Twenty in total, and `docs/reports/FS-2A-C1-DOMAIN-RULES-REPORT.md` maps each one to its
 * plan location, its function and its test.
 *
 * TWO RULES THE PLAN STATES AS PROSE BUT GIVES NO CODE, AND WHAT WAS DONE
 * ----------------------------------------------------------------------
 *   * `FinancialAccountTier.isPostingCapable` — the schema's own comment says it is "the
 *     LADDER's rule … `FinancialAccount.isPosting` is the per-account decision", and the plan
 *     assigns no code to the pair. Refusing an account that posts at a tier the ladder marks
 *     non-posting is reported with `FINANCIAL_CHART_TIER_MISMATCH`, the code that already
 *     owns "this account and its tier disagree", rather than minting a twenty-first code the
 *     plan never names.
 *   * `tierCount` — the payload owns it and §4.3 gives contiguity to the domain, while a
 *     `CHECK` cannot count rows. A payload whose `tierCount` disagrees with its ladder is
 *     therefore refused with the ladder's own code (`FINANCIAL_CHART_TIER_INVALID`) when the
 *     caller supplies `tierCount`; the plan names no separate code for it.
 */

/* ------------------------------------------------------------------------------------------------
 * The vocabulary — every member of it is a decision the plan already made
 * ---------------------------------------------------------------------------------------------- */

/** The scope whose payload this file describes. Typed against FS-1's list so a rename cannot drift. */
export const FINANCIAL_CHART_SCOPE: FinancialConfigurationScope = 'CHART_OF_ACCOUNTS';

/** 1..6 — a product ceiling (the deepest ladder the UI renders), not a database limit. */
export const FINANCIAL_MIN_ACCOUNT_TIERS = 1;
export const FINANCIAL_MAX_ACCOUNT_TIERS = 6;

/** `FinancialAccount.code` is `VarChar(32)`: a ladder may not demand more digits than fit. */
export const FINANCIAL_MAX_ACCOUNT_CODE_LENGTH = 32;

/** `FinancialAccountTier.code` is `VarChar(32)`. */
export const FINANCIAL_MAX_TIER_CODE_LENGTH = 32;

/** `FinancialAccount.codePath` is `VarChar(255)`. No ladder can overflow it: six rungs have six
 *  STRICTLY INCREASING widths of at most 32 digits, so the widest possible path is 32+31+30+29+28+27
 *  digits plus 6 dots = 183 characters. There is therefore no `code_path` refusal — the bound is
 *  PROVEN by the other two bounds rather than re-checked at validation time, and the spec asserts
 *  the arithmetic instead of pretending a refusal exists. */
export const FINANCIAL_MAX_ACCOUNT_CODE_PATH_LENGTH = 255;

/**
 * Account codes are ASCII DIGITS. §7.6 states the rule this constant exists for: codes are
 * "accepted in either form and normalised" — Persian and Arabic-Indic digits are folded to
 * ASCII by `normalizeAccountCode`, and anything that is not a digit is refused rather than
 * repaired.
 */
export const FINANCIAL_ACCOUNT_CODE_PATTERN = /^[0-9]+$/;

/**
 * What separates code segments when a code is DISPLAYED: `.`, `-`, or nothing. `codePath` is
 * dot-separated REGARDLESS, because it is an address (`1.11.1101.`) rather than a label.
 */
export const FINANCIAL_CHART_SEPARATORS = ['.', '-', ''] as const;

/** «ماهیت» — the side of the ledger the balance sits on. Set at tier 1, inherited below. */
export const FINANCIAL_CHART_NATURES = ['DEBIT', 'CREDIT'] as const;
export type FinancialChartNature = (typeof FINANCIAL_CHART_NATURES)[number];

/**
 * §5.7's rule-matrix vocabulary, declared as a TYPE ONLY — no table, no row, no storage, and
 * nothing in this file creates one. It is here because §4.3's control-account rule reads it
 * («an `isControl` account must have ≥ 1 `REQUIRED` dimension rule») and a rule that counts
 * something must be able to name what it counts. FS-2B owns the matrix itself.
 */
export type FinancialChartDimensionRequirement = 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN';

/* ------------------------------------------------------------------------------------------------
 * The refusal codes — twenty, each traceable to a sentence of the plan
 * ---------------------------------------------------------------------------------------------- */

/**
 * The failure codes a refused chart act reports, so a client can branch on them and the UI can
 * render a Persian sentence per code (§7.6). Grouped as one object, like FS-1's
 * `FINANCIAL_SETTINGS_ERROR`, so a spec can assert the COMPLETE set rather than a count.
 */
export const FINANCIAL_CHART_ERROR = {
  /* §4.3 row 1 — tier ordinals contiguous from 1, `codeLength` strictly increasing */
  TIER_INVALID: 'FINANCIAL_CHART_TIER_INVALID',
  /* §4.3 row 2 — an account's tier = parent's tier + 1; a tier-1 account has no parent */
  TIER_MISMATCH: 'FINANCIAL_CHART_TIER_MISMATCH',
  /* §4.3 row 3 — `code` length = its tier's `codeLength`; `code` starts with its parent's code */
  CODE_FORMAT: 'FINANCIAL_CHART_CODE_FORMAT',
  /* §4.3 row 4 — `(version, code)` unique */
  CODE_DUPLICATE: 'FINANCIAL_CHART_CODE_DUPLICATE',
  /* §4.3 row 5 — an account with children is aggregate and cannot post */
  AGGREGATE_CONFLICT: 'FINANCIAL_CHART_AGGREGATE_CONFLICT',
  /* §4.3 row 6 — posting requires a leaf */
  POSTING_NEEDS_LEAF: 'FINANCIAL_CHART_POSTING_NEEDS_LEAF',
  /* §4.3 row 7 — nature is set at the tier-1 ancestor and inherited below */
  NATURE_CONFLICT: 'FINANCIAL_CHART_NATURE_CONFLICT',
  /* §4.3 row 8 — a control account needs ≥ 1 `REQUIRED` dimension rule */
  CONTROL_NEEDS_DIMENSION: 'FINANCIAL_CHART_CONTROL_NEEDS_DIMENSION',
  /* §4.3 row 9 — reparenting may not create a cycle or cross tiers */
  CYCLE: 'FINANCIAL_CHART_CYCLE',
  /* §4.3 row 10 — deactivation requires zero ACTIVE descendants; deletion is never offered */
  HAS_CHILDREN: 'FINANCIAL_CHART_HAS_CHILDREN',
  /* §4.3 row 11 — an account with posted ledger rows may be deactivated, never re-pointed */
  ACCOUNT_IN_USE: 'FINANCIAL_CHART_ACCOUNT_IN_USE',
  /* §4.3 row 12 — a clone maps every account onto its EXISTING identity */
  IDENTITY_REQUIRED: 'FINANCIAL_CHART_IDENTITY_REQUIRED',
  /* §4.3 row 13 — one identity appears at most once per version */
  ACCOUNT_DUPLICATE: 'FINANCIAL_CHART_ACCOUNT_DUPLICATE',
  /* §4.3 row 14 — the pin must name a same-tenant `ANALYTICAL_DIMENSIONS` version with a payload */
  DIMENSION_VERSION_INVALID: 'FINANCIAL_CHART_DIMENSION_VERSION_INVALID',
  /* §4.3 row 15 — a version that is no longer a draft can never be re-pinned */
  DIMENSION_PIN_IMMUTABLE: 'FINANCIAL_CHART_DIMENSION_PIN_IMMUTABLE',
  /* §4.3 row 16 — at validate/publish the pinned version must itself be `PUBLISHED` */
  DIMENSION_VERSION_NOT_PUBLISHED: 'FINANCIAL_CHART_DIMENSION_VERSION_NOT_PUBLISHED',
  /* §4.4.2 + §5.8 — a pin is REQUIRED to certify or publish a chart */
  DIMENSION_PIN_REQUIRED: 'FINANCIAL_CHART_DIMENSION_PIN_REQUIRED',
  /* §5.8 — the pinned version must exist and must not be `ARCHIVED` */
  DIMENSION_VERSION_ARCHIVED: 'FINANCIAL_CHART_DIMENSION_VERSION_ARCHIVED',
  /* §4.7 step 2 — a re-pin that loses a level a non-`FORBIDDEN` rule still references */
  DIMENSION_INCOMPATIBLE: 'FINANCIAL_CHART_DIMENSION_INCOMPATIBLE',
  /* §4.4.1 — a tier may not be removed while any account references it */
  TIER_IN_USE: 'FINANCIAL_CHART_TIER_IN_USE',
} as const;

export type FinancialChartErrorCode =
  (typeof FINANCIAL_CHART_ERROR)[keyof typeof FINANCIAL_CHART_ERROR];

/** The complete set, in declaration order — the spec asserts it is exactly these twenty. */
export const FINANCIAL_CHART_ERROR_CODES: readonly FinancialChartErrorCode[] =
  Object.values(FINANCIAL_CHART_ERROR);

/* ------------------------------------------------------------------------------------------------
 * The shapes this domain decides about — projections, not Prisma models
 * ---------------------------------------------------------------------------------------------- */

/**
 * One rung of a version's ladder, as the domain reads it. `id` is the tier ROW's id (the value
 * `FinancialAccount.tierId` holds); `ordinal` is 1-based and contiguous; `codeLength` is the
 * CUMULATIVE number of digits an account at this tier carries, which is what makes an account's
 * tier derivable from its code length alone.
 */
export interface FinancialChartTierInput {
  id: string;
  ordinal: number;
  code: string;
  codeLength: number;
  isPostingCapable: boolean;
}

/**
 * One account of one chart version. `stableId` is `FinancialAccountIdentity.id` — the identity
 * the API, the URLs and the future ledger use — and `accountId` is the version-scoped row's own
 * id (`FinancialAccount.id`, which a child's parent pointer names).
 */
export interface FinancialChartAccountInput {
  stableId: string;
  accountId: string;
  code: string;
  tierOrdinal: number;
  parentStableId: string | null;
  nature: FinancialChartNature;
  isPosting: boolean;
  isControl: boolean;
  isAggregate: boolean;
  isActive: boolean;
  /**
   * How many `REQUIRED` dimension rules this account carries (§5.7). Supplied by the caller so
   * the control-account rule can be evaluated without this file knowing what a rule row is.
   *
   * FS-2A passed 0 for every account, because no table could hold a rule. The matrix EXISTS now
   * (FS-2B / T3), but revision 2.4 authorizes no route that writes one (D1), so a tenant's count is
   * 0 by FACT and every `isControl` account is flagged. A control account with no mandatory detailed
   * dimension is exactly what §4.3 refuses — the flag is the phase's honest state, not a false
   * positive — and it is moot for `validate`, which the pin already refuses first (§6.1's capability
   * matrix).
   */
  requiredDimensionRules: number;
}

/**
 * The pinned dimension version, RESOLVED. §5.8: same tenant, an `ANALYTICAL_DIMENSIONS` version,
 * carrying a dimension payload, and — to be certified against — `PUBLISHED`.
 */
export interface FinancialChartPinInput {
  versionId: string;
  tenantId: string;
  scope: FinancialConfigurationScope;
  status: FinancialConfigurationStatus;
  hasDimensionPayload: boolean;
}

/**
 * One blocking refusal, in the report shape of §6.1: `{ code, stableId?, levelCode?, message }`.
 * Optional keys are OMITTED rather than set to `undefined`, so a client — and a spec using
 * `toStrictEqual` — sees exactly the fields that apply.
 */
export interface FinancialChartViolation {
  code: FinancialChartErrorCode;
  message: string;
  stableId?: string;
  levelCode?: string;
}

/** §6.1's report, verbatim: `{ scope, versionNumber, blocking, warnings }`. */
export interface FinancialChartValidationReport {
  scope: FinancialConfigurationScope;
  versionNumber: number;
  blocking: FinancialChartViolation[];
  warnings: FinancialChartViolation[];
}

/**
 * Everything the structural rules read. `tierCount` is optional and checked only when stated,
 * because a ladder can be evaluated without its payload. `tenantId` is the ACTOR's tenant, taken
 * by the service from `resolveFinancialActor` — it is compared against the pin, and used for
 * nothing else.
 */
export interface FinancialChartStructureInput {
  versionNumber: number;
  tenantId: string;
  tierCount?: number;
  tiers: readonly FinancialChartTierInput[];
  accounts: readonly FinancialChartAccountInput[];
  /** The stored column: `null` when the draft is unpinned. */
  dimensionVersionId: string | null;
  /** The RESOLVED pin row, or `null` when the column is `null` OR the stored id resolves to nothing. */
  dimensionPin: FinancialChartPinInput | null;
}

/* ------------------------------------------------------------------------------------------------
 * Refusal plumbing — one shape for a violation, one shape for the exception that carries it
 * ---------------------------------------------------------------------------------------------- */

interface ViolationRef {
  stableId?: string;
  levelCode?: string;
}

function violation(
  code: FinancialChartErrorCode,
  message: string,
  ref: ViolationRef = {}
): FinancialChartViolation {
  const out: FinancialChartViolation = { code, message };
  if (ref.stableId !== undefined) out.stableId = ref.stableId;
  if (ref.levelCode !== undefined) out.levelCode = ref.levelCode;
  return out;
}

/**
 * Refuses a chart act — HTTP 409, because every one of these codes describes a CONFLICT between
 * the request and the chart as it actually is, not a malformed request. FS-1 draws the same line
 * (`FINANCIAL_SETTINGS_INVALID` = 400 for a value's shape, `..._TRANSITION_REFUSED` = 409 for a
 * wrong turn); the one code with two statuses is `CODE_FORMAT`, and the reason is written on
 * `normalizeAccountCode`.
 */
export function refuseChartRule(
  refusal: FinancialChartViolation,
  context: Record<string, unknown> = {}
): never {
  throw new ConflictException({ statusCode: 409, ...refusal, ...context });
}

/** A MALFORMED account code — the value itself is wrong, so the request is, too (400). */
function badAccountCode(field: string, message: string): never {
  throw new BadRequestException({
    statusCode: 400,
    code: FINANCIAL_CHART_ERROR.CODE_FORMAT,
    field,
    message,
  });
}

/* ------------------------------------------------------------------------------------------------
 * Codes: digits, and the materialised path they build
 * ---------------------------------------------------------------------------------------------- */

/** ۰ U+06F0 — the Persian digits a user's keyboard produces. */
const PERSIAN_DIGIT_ZERO = 0x06f0;
/** ٠ U+0660 — the Arabic-Indic digits some keyboards produce instead. */
const ARABIC_INDIC_DIGIT_ZERO = 0x0660;

/**
 * Folds Persian and Arabic-Indic digits to ASCII, and leaves everything else alone.
 *
 * THIS IS NORMALISATION, NOT DATA REPAIR, and the difference is the whole point: §7.6 says a
 * code is "accepted in either form and normalised", so `۱۱۰۱` and `1101` are the SAME code and
 * storing two of them would create a duplicate nobody typed. A character that is not a digit is
 * NOT folded away — it survives this function and is refused by `normalizeAccountCode`, because
 * silently dropping the «ا» from `1101ا` would store a code the user never entered.
 */
export function foldDigitsToAscii(value: string): string {
  let out = '';
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    if (point >= 0x30 && point <= 0x39) {
      out += char;
    } else if (point >= PERSIAN_DIGIT_ZERO && point <= PERSIAN_DIGIT_ZERO + 9) {
      out += String(point - PERSIAN_DIGIT_ZERO);
    } else if (point >= ARABIC_INDIC_DIGIT_ZERO && point <= ARABIC_INDIC_DIGIT_ZERO + 9) {
      out += String(point - ARABIC_INDIC_DIGIT_ZERO);
    } else {
      out += char;
    }
  }
  return out;
}

/** True when the value IS an account code once folded — the predicate the report uses. */
export function isAccountCode(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const folded = foldDigitsToAscii(value);
  return (
    FINANCIAL_ACCOUNT_CODE_PATTERN.test(folded) &&
    folded.length <= FINANCIAL_MAX_ACCOUNT_CODE_LENGTH
  );
}

/**
 * The wire value of a code → the value the column stores: ASCII digits, or a refusal.
 *
 * WHY THIS ONE THROWS 400 WHILE THE REPORT'S `CODE_FORMAT` IS A 409. Here the VALUE is
 * malformed — a letter, a space, an empty string — and no amount of context makes it a code, so
 * the request is wrong. In the report the value is well-formed but does not match its tier: a
 * conflict with the chart's structure. Same code, because a client branches on the code; two
 * statuses, because the two facts are different.
 */
export function normalizeAccountCode(value: unknown, field = 'code'): string {
  if (typeof value !== 'string') {
    badAccountCode(field, 'An account code must be a string of digits.');
  }
  const folded = foldDigitsToAscii(value);
  if (!FINANCIAL_ACCOUNT_CODE_PATTERN.test(folded)) {
    badAccountCode(
      field,
      'An account code is a string of digits — Latin or Persian — and nothing else.'
    );
  }
  if (folded.length > FINANCIAL_MAX_ACCOUNT_CODE_LENGTH) {
    badAccountCode(
      field,
      `An account code carries at most ${FINANCIAL_MAX_ACCOUNT_CODE_LENGTH} digits; this one carries ${folded.length}.`
    );
  }
  return folded;
}

/**
 * The materialised path of a code chain, root first — `['1','11','1101']` → `'1.11.1101.'`.
 *
 * DOT-SEPARATED REGARDLESS of the payload's display `separator` (§4.2): this is the address a
 * subtree query walks with one `startsWith`, not a label a user reads.
 */
export function buildCodePath(codes: readonly string[]): string {
  return codes.map((code) => `${code}.`).join('');
}

/* ------------------------------------------------------------------------------------------------
 * Rule 1 — the ladder (§4.3 row 1): FINANCIAL_CHART_TIER_INVALID
 * ---------------------------------------------------------------------------------------------- */

/**
 * The ladder in ordinal order. Every later comparison runs over this array, which is why the
 * rules are order-independent: two accounts supplied in a different order produce byte-identical
 * reports, and the spec asserts it.
 */
export function orderTiers(tiers: readonly FinancialChartTierInput[]): FinancialChartTierInput[] {
  return [...tiers].sort((left, right) => left.ordinal - right.ordinal);
}

/** The rung at an ordinal, or `null` — an account may name an ordinal its ladder does not have. */
export function tierAt(
  tiers: readonly FinancialChartTierInput[],
  ordinal: number
): FinancialChartTierInput | null {
  return tiers.find((tier) => tier.ordinal === ordinal) ?? null;
}

/**
 * The length of the deepest materialised path the ladder can produce: every tier's digits, plus
 * one dot between each pair, plus the trailing dot — a 1-2-2 ladder reaches `1.11.1101.` (11).
 */
export function ladderCodePathLength(tiers: readonly FinancialChartTierInput[]): number {
  if (tiers.length === 0) return 0;
  const digits = tiers.reduce((total, tier) => total + tier.codeLength, 0);
  return digits + (tiers.length - 1) + 1;
}

/**
 * §4.3 row 1 — "tier ordinals contiguous, `codeLength` strictly increasing".
 *
 * A `CHECK` cannot count rows, which is exactly why the plan hands the ladder's shape to the
 * domain. What is refused here, in order, is every fact that makes a ladder something an account
 * code can actually live in:
 *
 *   1. 1..6 rungs — six is the deepest ladder the product renders;
 *   2. ordinals are exactly `1..n`, each once (a sorted array that is not `1,2,3…` fails at the
 *      first slot that disagrees, which is why this one check also catches gaps and duplicates);
 *   3. `tierCount`, when the payload states it, equals the number of rungs that exist;
 *   4. every `codeLength` is an integer of 1..32 digits — the code column's own width;
 *   5. `codeLength` strictly increases, so a code's LENGTH alone identifies its tier;
 *   6. tier codes are non-empty, ≤ 32 characters, and unique inside the ladder — the domain
 *      mirror of `FinancialAccountTier_tenantId_chartConfigId_code_key`.
 *
 * There is no `code_path` clause because there cannot be one: the widest legal ladder — six strictly
 * increasing widths of at most 32 digits — reaches 183 characters of path against a 255-character
 * column (see `FINANCIAL_MAX_ACCOUNT_CODE_PATH_LENGTH`), and a refusal that can never fire is worse
 * than no refusal at all.
 *
 * It RETURNS violations rather than throwing, because the pre-publication report (§6.1) must
 * show all of them at once; `assertChartLadder` refuses with the first.
 */
export function checkChartLadder(
  tiers: readonly FinancialChartTierInput[],
  tierCount?: number
): FinancialChartViolation[] {
  const out: FinancialChartViolation[] = [];
  const ordered = orderTiers(tiers);

  if (
    ordered.length < FINANCIAL_MIN_ACCOUNT_TIERS ||
    ordered.length > FINANCIAL_MAX_ACCOUNT_TIERS
  ) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_INVALID,
        `A chart ladder has ${FINANCIAL_MIN_ACCOUNT_TIERS}..${FINANCIAL_MAX_ACCOUNT_TIERS} tiers; ${ordered.length} were supplied.`
      )
    );
  }

  if (tierCount !== undefined && tierCount !== ordered.length) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_INVALID,
        `The payload states ${tierCount} tiers and the ladder holds ${ordered.length}.`
      )
    );
  }

  ordered.forEach((tier, index) => {
    if (tier.ordinal !== index + 1) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `Tier ordinals run 1..${ordered.length} without a gap: slot ${index + 1} holds ordinal ${tier.ordinal}.`,
          { levelCode: tier.code }
        )
      );
    }
  });

  let previous: FinancialChartTierInput | null = null;
  for (const tier of ordered) {
    const lengthOk =
      Number.isInteger(tier.codeLength) &&
      tier.codeLength >= 1 &&
      tier.codeLength <= FINANCIAL_MAX_ACCOUNT_CODE_LENGTH;
    if (!lengthOk) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `Tier ${tier.ordinal} states a code length of ${tier.codeLength}; a tier carries 1..${FINANCIAL_MAX_ACCOUNT_CODE_LENGTH} digits.`,
          { levelCode: tier.code }
        )
      );
      continue;
    }
    if (previous !== null && tier.codeLength <= previous.codeLength) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `Code lengths must strictly increase: tier ${tier.ordinal} carries ${tier.codeLength} digits and tier ${previous.ordinal} already carries ${previous.codeLength}.`,
          { levelCode: tier.code }
        )
      );
      continue;
    }
    previous = tier;
  }

  const seenCodes = new Set<string>();
  for (const tier of ordered) {
    const code = typeof tier.code === 'string' ? tier.code : '';
    if (code.length === 0) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `Tier ${tier.ordinal} needs a code — the short segment label this organisation prints for that level.`
        )
      );
      continue;
    }
    if (code.length > FINANCIAL_MAX_TIER_CODE_LENGTH) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `A tier code carries at most ${FINANCIAL_MAX_TIER_CODE_LENGTH} characters; "${code}" carries ${code.length}.`,
          { levelCode: code }
        )
      );
    }
    if (seenCodes.has(code)) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.TIER_INVALID,
          `Tier code "${code}" names two rungs of the same ladder.`,
          { levelCode: code }
        )
      );
    }
    seenCodes.add(code);
  }

  return out;
}

/**
 * The ladder as a refusal: the first violation, carried with the WHOLE blocking list so the
 * client renders the same panel the report route would have returned.
 */
export function assertChartLadder(
  tiers: readonly FinancialChartTierInput[],
  tierCount?: number
): void {
  const blocking = checkChartLadder(tiers, tierCount);
  if (blocking.length > 0) {
    refuseChartRule(blocking[0], { scope: FINANCIAL_CHART_SCOPE, blocking });
  }
}

/* ------------------------------------------------------------------------------------------------
 * Rule 2 — an account's place in the tree (§4.3 row 2): FINANCIAL_CHART_TIER_MISMATCH
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialAccountPlacementInput {
  account: FinancialChartAccountInput;
  ladder: readonly FinancialChartTierInput[];
  /** The resolved parent ROW, or `null` when the account states no parent. */
  parent: FinancialChartAccountInput | null;
  /** `false` when the account names a parent that this version does not contain. */
  parentFound: boolean;
}

/**
 * §4.3 row 2 — "an account's tier = parent's tier + 1; a tier-1 account has no parent".
 *
 * The tier is DERIVED, never chosen (§7.4: «tier is derived and read-only»), so a mismatch is a
 * wrong tree rather than a wrong field. The last clause is the one the plan states in prose and
 * gives no code: an account may only claim to post at a tier whose ladder says posting is
 * possible, because otherwise `FinancialAccountTier.isPostingCapable` would mean nothing.
 */
export function checkAccountPlacement(
  input: FinancialAccountPlacementInput
): FinancialChartViolation[] {
  const out: FinancialChartViolation[] = [];
  const { account } = input;
  const tier = tierAt(input.ladder, account.tierOrdinal);

  if (tier === null) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        `Tier ${account.tierOrdinal} is not a rung of this ladder (1..${input.ladder.length}).`,
        { stableId: account.stableId }
      )
    );
    return out;
  }

  if (account.tierOrdinal === 1 && account.parentStableId !== null) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        'A tier-1 account sits at the top of the tree and cannot have a parent.',
        { stableId: account.stableId }
      )
    );
  }

  if (account.tierOrdinal > 1 && account.parentStableId === null) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        `An account at tier ${account.tierOrdinal} hangs below a tier ${account.tierOrdinal - 1} account and needs one.`,
        { stableId: account.stableId }
      )
    );
  }

  if (account.parentStableId !== null && !input.parentFound) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        `Parent ${account.parentStableId} is not an account of this chart version.`,
        { stableId: account.stableId }
      )
    );
  }

  if (
    account.tierOrdinal > 1 &&
    input.parent !== null &&
    input.parent.tierOrdinal !== account.tierOrdinal - 1
  ) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        `An account at tier ${account.tierOrdinal} hangs directly below tier ${account.tierOrdinal - 1}; its parent sits at tier ${input.parent.tierOrdinal}.`,
        { stableId: account.stableId }
      )
    );
  }

  if (account.isPosting && !tier.isPostingCapable) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.TIER_MISMATCH,
        `Tier ${tier.ordinal} ("${tier.code}") is not posting-capable in this ladder, and this account marks itself as posting.`,
        { stableId: account.stableId, levelCode: tier.code }
      )
    );
  }

  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Rule 3 — the code itself (§4.3 row 3): FINANCIAL_CHART_CODE_FORMAT
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialAccountCodeInput {
  account: FinancialChartAccountInput;
  tier: FinancialChartTierInput;
  /** The parent row's code when a parent resolves, else `null`. */
  parentCode: string | null;
}

/**
 * §4.3 row 3 — "`code` length = its tier's `codeLength`; `code` starts with its parent's code".
 *
 * The prefix rule is what makes the tree navigable by code alone, and the length rule is what makes
 * a tier derivable from a length. Both are decided from the parent's OWN code rather than from the
 * materialised path, so a break higher up the tree cannot hide a wrong code lower down.
 */
export function checkAccountCode(input: FinancialAccountCodeInput): FinancialChartViolation[] {
  const out: FinancialChartViolation[] = [];
  const { account, tier } = input;

  if (!isAccountCode(account.code)) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.CODE_FORMAT,
        'An account code is a string of digits (Latin or Persian) of at most 32 characters.',
        { stableId: account.stableId }
      )
    );
    return out;
  }

  if (account.code.length !== tier.codeLength) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.CODE_FORMAT,
        `A code at tier ${tier.ordinal} carries ${tier.codeLength} digits; "${account.code}" carries ${account.code.length}.`,
        { stableId: account.stableId, levelCode: tier.code }
      )
    );
  }

  if (input.parentCode !== null && !account.code.startsWith(input.parentCode)) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.CODE_FORMAT,
        `A code below "${input.parentCode}" begins with it; "${account.code}" does not.`,
        { stableId: account.stableId, levelCode: tier.code }
      )
    );
  }

  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Rules 4, 5 and 6 — one code per version, and the aggregate/posting flags
 * ---------------------------------------------------------------------------------------------- */

/**
 * The reporting order for accounts: by CODE, then by `stableId`.
 *
 * Determinism is the reason this exists rather than "whatever order the caller sent". Two callers
 * that load the same version with different `ORDER BY` clauses must produce the same report, and a
 * user reading the tree sees siblings in code order — which, inside one tier, is also numeric
 * order, because every account at a tier carries the same number of digits.
 */
export function orderAccounts(
  accounts: readonly FinancialChartAccountInput[]
): FinancialChartAccountInput[] {
  return [...accounts].sort((left, right) => {
    if (left.code !== right.code) return left.code < right.code ? -1 : 1;
    if (left.stableId !== right.stableId) return left.stableId < right.stableId ? -1 : 1;
    return 0;
  });
}

/**
 * §4.3 row 4 — "`(version, code)` unique".
 *
 * ONE violation per duplicated code, naming the first account that carries it, rather than one per
 * participating account: it is one fact, and a report that repeated it `n` times would make a
 * two-account collision look like two mistakes.
 */
export function checkCodeUniqueness(
  accounts: readonly FinancialChartAccountInput[]
): FinancialChartViolation[] {
  const grouped = new Map<string, FinancialChartAccountInput[]>();
  for (const account of orderAccounts(accounts)) {
    const group = grouped.get(account.code);
    if (group === undefined) grouped.set(account.code, [account]);
    else group.push(account);
  }
  const out: FinancialChartViolation[] = [];
  for (const [code, group] of grouped) {
    if (group.length > 1) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.CODE_DUPLICATE,
          `Code "${code}" is used by ${group.length} accounts of this version.`,
          { stableId: group[0].stableId }
        )
      );
    }
  }
  return out;
}

/**
 * §4.3 row 13 — one identity appears at most once per version. The database enforces this with
 * `FinancialAccount_tenantId_chartConfigId_accountIdentityId_key`; the domain mirrors it so the
 * refusal is a named code rather than a driver error.
 */
export function checkIdentityUniqueness(
  accounts: readonly FinancialChartAccountInput[]
): FinancialChartViolation[] {
  const seen = new Map<string, number>();
  for (const account of orderAccounts(accounts)) {
    seen.set(account.stableId, (seen.get(account.stableId) ?? 0) + 1);
  }
  const out: FinancialChartViolation[] = [];
  for (const [stableId, count] of seen) {
    if (count > 1) {
      out.push(
        violation(
          FINANCIAL_CHART_ERROR.ACCOUNT_DUPLICATE,
          `Account ${stableId} appears ${count} times in this version; one identity appears at most once per version.`,
          { stableId }
        )
      );
    }
  }
  return out;
}

/**
 * §4.3 rows 5 and 6 — "an account with children is `isAggregate` and **cannot** be `isPosting`",
 * and "a posting account must have **no** children".
 *
 * TWO CODES FOR TWO FACTS, and an account can earn both: having children without being aggregate
 * is one mistake (the header lies about what it is), and marking a parent as posting is another
 * (the ledger would be invited to post to something that is only a subtotal). `isPosting` with
 * `isAggregate` is refused under the aggregate code, because that is the pair the plan names.
 *
 * AN AGGREGATE LEAF IS LEGAL, deliberately: accounts are created top-down, so a header exists
 * before its first child does. The flag becomes a statement about the tree the moment a child
 * arrives, and the rule above then holds it to it.
 */
export function checkAggregateAndPosting(
  account: FinancialChartAccountInput,
  childCount: number
): FinancialChartViolation[] {
  const out: FinancialChartViolation[] = [];
  if (childCount > 0 && !account.isAggregate) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT,
        `This account has ${childCount} sub-accounts, so it is aggregate (تجمیعی) and stands for their total.`,
        { stableId: account.stableId }
      )
    );
  }
  if (account.isAggregate && account.isPosting) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT,
        'An aggregate account shows the sum of its sub-accounts and cannot also be a posting account.',
        { stableId: account.stableId }
      )
    );
  }
  if (account.isPosting && childCount > 0) {
    out.push(
      violation(
        FINANCIAL_CHART_ERROR.POSTING_NEEDS_LEAF,
        `A posting account has no sub-accounts; this one has ${childCount}.`,
        { stableId: account.stableId }
      )
    );
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------
 * Rules 7 and 8 — inherited nature, and the control-account obligation
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialAccountNatureInput {
  account: FinancialChartAccountInput;
  /** The nature of the tier-1 ancestor, or `null` when the chain cannot be resolved. */
  rootNature: FinancialChartNature | null;
}

/**
 * §4.3 row 7 — "`nature` is set on the tier-1 ancestor and inherited; overriding it below is
 * refused".
 *
 * The nature is STORED on every row (the schema says why: a single-row read must never need the
 * tree to answer «which side is this account on»), so the stored value is checked against the
 * ancestor's rather than trusted. A tier-1 account is the authority and cannot conflict with
 * itself; an unresolvable chain produces no nature violation, because the broken link is already
 * reported once by the rule that owns it.
 */
export function checkNatureInheritance(
  input: FinancialAccountNatureInput
): FinancialChartViolation[] {
  const { account, rootNature } = input;
  if (account.tierOrdinal === 1 || rootNature === null) return [];
  if (account.nature === rootNature) return [];
  return [
    violation(
      FINANCIAL_CHART_ERROR.NATURE_CONFLICT,
      `This account states nature ${account.nature} while its tier-1 ancestor states ${rootNature}; the nature is inherited (از حساب کل ارث میبرد) and cannot be overridden below it.`,
      { stableId: account.stableId }
    ),
  ];
}

/** How many of the supplied rules are `REQUIRED` — §5.7's matrix, read without owning it. */
export function countRequiredDimensionRules(
  rules: readonly { requirement: FinancialChartDimensionRequirement }[]
): number {
  return rules.filter((rule) => rule.requirement === 'REQUIRED').length;
}

/**
 * §4.3 row 8 — "an `isControl` account (کنترلی) must have ≥ 1 `REQUIRED` dimension rule".
 *
 * `requiredDimensionRules` is 0 for every account this phase — the matrix exists (FS-2B / T3), but
 * no route writes a rule (D1 and D5) — so every control account is flagged; see the note on
 * `FinancialChartAccountInput`. The refusal is still the rule the plan states: posting to a control
 * account with no mandatory detailed dimension is exactly what a control account exists to prevent.
 */
export function checkControlAccount(
  account: FinancialChartAccountInput
): FinancialChartViolation[] {
  if (!account.isControl || account.requiredDimensionRules >= 1) return [];
  return [
    violation(
      FINANCIAL_CHART_ERROR.CONTROL_NEEDS_DIMENSION,
      'A control account (کنترلی) requires at least one mandatory (REQUIRED) detailed dimension.',
      { stableId: account.stableId }
    ),
  ];
}

/* ------------------------------------------------------------------------------------------------
 * The tree — descendants, and the chain a codePath is built from
 * ---------------------------------------------------------------------------------------------- */

/** Every account below `stableId`, at any depth. The account itself is never a descendant. */
export function collectDescendants(
  accounts: readonly FinancialChartAccountInput[],
  stableId: string
): Set<string> {
  const childrenOf = new Map<string, string[]>();
  for (const account of accounts) {
    if (account.parentStableId === null) continue;
    const siblings = childrenOf.get(account.parentStableId);
    if (siblings === undefined) childrenOf.set(account.parentStableId, [account.stableId]);
    else siblings.push(account.stableId);
  }

  const found = new Set<string>();
  const queue: string[] = [stableId];
  // A cursor rather than `shift()`: a queue that is only appended to is easier to reason about, and
  // stored data that somehow contained a cycle stops at `found` instead of looping forever.
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    for (const child of childrenOf.get(current) ?? []) {
      if (found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  return found;
}

/**
 * §4.3 row 10's count: how many descendants are still ACTIVE. Deactivating an account whose only
 * descendants are already inactive is allowed — the rule refuses leaving live accounts behind, not
 * leaving rows behind.
 */
export function countActiveDescendants(
  accounts: readonly FinancialChartAccountInput[],
  stableId: string
): number {
  const byStableId = new Map(accounts.map((account) => [account.stableId, account]));
  let active = 0;
  for (const descendant of collectDescendants(accounts, stableId)) {
    if (byStableId.get(descendant)?.isActive === true) active += 1;
  }
  return active;
}

/** A resolved ancestry: the codes from the root down to the account, and the root's nature. */
export interface FinancialAccountChain {
  /** Root first — `['1','11','1101']` for a tier-3 account. */
  codes: string[];
  rootNature: FinancialChartNature | null;
  /** `false` when a parent link is missing from the set, or a cycle was met. */
  resolved: boolean;
}

/**
 * Walks up to the root, which is the only way to answer the two questions this file must answer:
 * what is this account's `codePath`, and what nature does it inherit.
 *
 * An unresolvable chain is REPORTED AS SUCH rather than guessed at — the caller skips the prefix
 * rule and the inheritance rule, and the placement rule has already named the broken link.
 */
export function resolveAccountChain(
  lookup: ReadonlyMap<string, FinancialChartAccountInput>,
  account: FinancialChartAccountInput
): FinancialAccountChain {
  const chain: FinancialChartAccountInput[] = [account];
  const seen = new Set<string>([account.stableId]);
  let cursor = account;

  while (cursor.parentStableId !== null) {
    if (seen.has(cursor.parentStableId)) {
      return { codes: chain.map((row) => row.code), rootNature: null, resolved: false };
    }
    const parent = lookup.get(cursor.parentStableId);
    if (parent === undefined) {
      return { codes: chain.map((row) => row.code), rootNature: null, resolved: false };
    }
    seen.add(parent.stableId);
    chain.push(parent);
    cursor = parent;
  }

  const ordered = chain.slice().reverse();
  const root = ordered.length > 0 ? ordered[0] : null;
  return {
    codes: ordered.map((row) => row.code),
    rootNature: root === null ? null : root.nature,
    resolved: true,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Rules 9, 10 and 11 — reparenting, deactivation, and an identity that posted rows exist for
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialReparentInput {
  stableId: string;
  /** The tier the account sits at NOW; a reparent may not move it across tiers. */
  tierOrdinal: number;
  nextParentStableId: string | null;
  /** The tier the new parent sits at, or `null` when the account is being moved to the root. */
  nextParentTierOrdinal: number | null;
  /** Every account below this one — `collectDescendants` answers exactly this. */
  descendants: ReadonlySet<string>;
}

/**
 * §4.3 row 9 — "reparenting must not create a cycle or cross tiers".
 *
 * One code for both, because both are the same mistake seen from two sides: the tree stops being a
 * tree. A cycle would make `codePath` meaningless and a subtree query unbounded; crossing tiers
 * would make a code's LENGTH identify two different depths, which is what the whole ladder exists
 * to prevent. Deeper chains are covered by the descendant set rather than by a depth limit: if the
 * new parent is anywhere below this account, the tree closes on itself somewhere.
 */
export function assertReparentAllowed(input: FinancialReparentInput): void {
  const ref = { stableId: input.stableId };

  if (input.nextParentStableId !== null && input.nextParentStableId === input.stableId) {
    refuseChartRule(
      violation(FINANCIAL_CHART_ERROR.CYCLE, 'An account cannot become its own parent.', ref)
    );
  }

  if (input.tierOrdinal === 1 && input.nextParentStableId !== null) {
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.CYCLE,
        'A tier-1 account sits at the top of the tree and cannot take a parent.',
        ref
      )
    );
  }

  if (input.nextParentStableId !== null && input.descendants.has(input.nextParentStableId)) {
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.CYCLE,
        `Account ${input.nextParentStableId} sits below this account; re-parenting it here would close a loop.`,
        ref
      )
    );
  }

  if (input.nextParentStableId === null) {
    if (input.tierOrdinal !== 1) {
      refuseChartRule(
        violation(
          FINANCIAL_CHART_ERROR.CYCLE,
          `This account sits at tier ${input.tierOrdinal}; re-parenting may not move it to the top of the tree.`,
          ref
        )
      );
    }
    return;
  }

  if (input.nextParentTierOrdinal !== input.tierOrdinal - 1) {
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.CYCLE,
        `An account at tier ${input.tierOrdinal} hangs below tier ${input.tierOrdinal - 1}; the chosen parent sits at tier ${input.nextParentTierOrdinal}.`,
        ref
      )
    );
  }
}

/**
 * §4.3 row 10 — "deactivation requires zero active descendants; **deletion is never offered**".
 *
 * The refusal is the same one §7.4's editor states before the click: «این حساب زیرمجموعه دارد و
 * فقط جمع آنها را نشان میدهد». Deletion itself needs no refusal here, because this domain has no
 * delete operation at all — an account is deactivated, and its row and its identity stay.
 */
export function assertDeactivationAllowed(input: {
  stableId: string;
  activeDescendantCount: number;
}): void {
  if (input.activeDescendantCount > 0) {
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.HAS_CHILDREN,
        `This account still has ${input.activeDescendantCount} active sub-accounts; deactivate them first — deletion is never offered.`,
        { stableId: input.stableId }
      ),
      { activeDescendantCount: input.activeDescendantCount }
    );
  }
}

/** The two acts the plan offers on an account. Deletion is not one of them (§4.3 row 10). */
export type FinancialChartAccountOperation = 'DEACTIVATE' | 'REPOINT';

/**
 * §4.3 row 11 — "an account used by any posted ledger row may be deactivated, never deleted or
 * re-pointed". The ledger lands in FS-4; the RULE and its refusal are defined here, as the plan
 * requires, and FS-4 supplies the count.
 *
 * WHY DEACTIVATION SURVIVES IT: history resolves an identity, and an inactive account still
 * resolves. Re-pointing an identity onto another account's code is the act that would put the
 * account's meaning in question — hence the explicit confirmation §4.7 describes («این حساب، کد
 * حساب دیگری را میگیرد») and this refusal when real postings exist.
 */
export function assertAccountOperationAllowed(input: {
  stableId: string;
  operation: FinancialChartAccountOperation;
  postedEntryCount: number;
}): void {
  if (input.operation !== 'REPOINT' || input.postedEntryCount === 0) return;
  refuseChartRule(
    violation(
      FINANCIAL_CHART_ERROR.ACCOUNT_IN_USE,
      `This account is used by ${input.postedEntryCount} posted ledger rows; it may be deactivated, never re-pointed onto another account's code.`,
      { stableId: input.stableId }
    ),
    { operation: input.operation, postedEntryCount: input.postedEntryCount }
  );
}

/* ------------------------------------------------------------------------------------------------
 * Rule 12 — a clone maps onto EXISTING identities (§4.3 row 12): FINANCIAL_CHART_IDENTITY_REQUIRED
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialCloneIdentityInput {
  /** Every `stableId` the SOURCE version holds. */
  sourceStableIds: readonly string[];
  /** Every `stableId` the freshly written clone holds. */
  clonedStableIds: readonly string[];
  /** How many `FinancialAccountIdentity` rows the clone created — the plan's answer is zero. */
  mintedIdentityCount: number;
}

/**
 * §4.3 row 12 — "a clone maps every account onto its **existing** identity; no second identity is
 * minted for an account that already had one", and §4.7 step 5's "`accountIdentityId` carried over
 * **verbatim** and **no identity insert**".
 *
 * This is the rule that makes the whole identity design hold, so it is checked as a SET RELATION
 * rather than a count: the source's identities and the clone's must be the same set, one row each.
 * A count alone would pass a clone that re-pointed two accounts at each other's identities, and a
 * spot check would pass a clone that dropped the last account. Every refusal names the account it
 * is about, because "the clone is wrong" is not actionable and "account 4f… has no row in the
 * clone" is.
 */
export function assertCloneIdentityMapping(input: FinancialCloneIdentityInput): void {
  if (input.mintedIdentityCount !== 0) {
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED,
        `A clone creates no account identities and this one minted ${input.mintedIdentityCount}; every account maps onto the identity it already has.`
      ),
      { mintedIdentityCount: input.mintedIdentityCount }
    );
  }

  const source = new Set(input.sourceStableIds);
  const cloned = new Set(input.clonedStableIds);

  for (const stableId of [...source].sort()) {
    if (!cloned.has(stableId)) {
      refuseChartRule(
        violation(
          FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED,
          `Account ${stableId} of the source version has no row in the clone; a clone copies every account.`,
          { stableId }
        )
      );
    }
  }

  for (const stableId of [...cloned].sort()) {
    if (!source.has(stableId)) {
      refuseChartRule(
        violation(
          FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED,
          `The clone holds account ${stableId}, which is not an account of the source version — a clone mints no identity.`,
          { stableId }
        )
      );
    }
  }
}

/* ------------------------------------------------------------------------------------------------
 * Rule 18 — retiring a rung of the ladder (§4.4.1): FINANCIAL_CHART_TIER_IN_USE
 * ---------------------------------------------------------------------------------------------- */

/**
 * The ordinals a new ladder drops. `PUT .../tiers` updates by ordinal, inserts new rungs, and may
 * DELETE only the ones no account references (`tierId` is `ON DELETE RESTRICT`, so the database
 * would refuse it anyway — this is what makes the refusal a Persian sentence instead of a driver
 * error).
 */
export function removedTierOrdinals(
  current: readonly FinancialChartTierInput[],
  next: readonly { ordinal: number }[]
): number[] {
  const kept = new Set(next.map((tier) => tier.ordinal));
  return current
    .filter((tier) => !kept.has(tier.ordinal))
    .map((tier) => tier.ordinal)
    .sort((left, right) => left - right);
}

export interface FinancialTierRemovalInput {
  current: readonly FinancialChartTierInput[];
  /** The ladder the request wants, by ordinal — its shape is checked by `checkChartLadder`. */
  next: readonly { ordinal: number }[];
  /** The ordinals that still hold at least one account of this version. */
  ordinalsInUse: readonly number[];
}

/**
 * §4.4.1 — "delete only tiers **no account references** (`FINANCIAL_CHART_TIER_IN_USE`
 * otherwise)".
 *
 * Changing a tier's `codeLength` while accounts still sit on it is NOT refused here, deliberately:
 * those accounts' codes become the wrong length, and the structure report says so, account by
 * account, with `FINANCIAL_CHART_CODE_FORMAT`. Inventing a second refusal for the same fact would
 * tell the user two different things about one edit.
 */
export function assertTierRemovalAllowed(input: FinancialTierRemovalInput): void {
  const inUse = new Set(input.ordinalsInUse);
  for (const ordinal of removedTierOrdinals(input.current, input.next)) {
    if (!inUse.has(ordinal)) continue;
    const tier = tierAt(input.current, ordinal);
    refuseChartRule(
      violation(
        FINANCIAL_CHART_ERROR.TIER_IN_USE,
        `Tier ${ordinal}${tier === null ? '' : ` ("${tier.code}")`} still holds accounts of this version; a tier is removed only when nothing references it.`,
        tier === null ? {} : { levelCode: tier.code }
      ),
      { ordinal, scope: FINANCIAL_CHART_SCOPE }
    );
  }
}

/* ------------------------------------------------------------------------------------------------
 * The pin (§4.3 rows 14–16, §4.4.2, §4.7 step 2, §5.8) — the chart's statement about which
 * dimension version it was validated against
 * ---------------------------------------------------------------------------------------------- */

export interface FinancialPinCheckInput {
  /** The ACTOR's tenant, from `resolveFinancialActor` — never a value a request body can set. */
  tenantId: string;
  /** `FinancialChartOfAccountsConfiguration.dimensionVersionId` exactly as stored. */
  dimensionVersionId: string | null;
  /** The resolved version row, or `null` when the stored id resolves to nothing. */
  dimensionPin: FinancialChartPinInput | null;
}

/**
 * §4.3 rows 14–16 with §4.4.2 and §5.8: is this pin one a chart may be CERTIFIED against?
 *
 * ONE FACT, ONE CODE, in the order that makes each refusal the most specific true statement:
 *
 *   1. no pin at all → `..._DIMENSION_PIN_REQUIRED`. FS-2A's normal state, and the refusal that
 *      makes its capability matrix honest: the draft is complete and uncertifiable (§6.1);
 *   2. a pin that resolves to nothing → `..._DIMENSION_VERSION_INVALID` — distinct from "no pin",
 *      because a dangling pointer is a defect and an absent one is a policy;
 *   3. another tenant's version, another scope's version, or a version with no dimension payload →
 *      `..._DIMENSION_VERSION_INVALID`. The database proves the first two with a composite FK and a
 *      `CHECK`; a version that merely EXISTS as `ANALYTICAL_DIMENSIONS` but carries no payload is
 *      not a structure to freeze (§6.1: "a version without a dimension payload is refused with
 *      `FINANCIAL_CHART_DIMENSION_VERSION_INVALID`");
 *   4. `ARCHIVED` → `..._DIMENSION_VERSION_ARCHIVED` (a retired structure is not a target);
 *   5. anything that is not `PUBLISHED` → `..._DIMENSION_VERSION_NOT_PUBLISHED` — a chart may not
 *      freeze an unpublished structure (§5.8).
 *
 * The same list answers both `validate` and `publish`, which is not a shortcut but §4.4.2's
 * design: publish RE-ASSERTS the pin inside FS-1's transaction, with the same two codes.
 */
export function checkDimensionPin(input: FinancialPinCheckInput): FinancialChartViolation[] {
  if (input.dimensionVersionId === null) {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
        'This chart version names no analytical dimension version (تفصیلی شناور); a pin is required before the version can be certified or published.'
      ),
    ];
  }

  const pin = input.dimensionPin;
  if (pin === null) {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
        `The pinned dimension version ${input.dimensionVersionId} does not exist for this tenant.`
      ),
    ];
  }

  if (pin.tenantId !== input.tenantId) {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
        'The pinned dimension version belongs to another tenant and is not a pin this chart may hold.'
      ),
    ];
  }

  if (pin.scope !== 'ANALYTICAL_DIMENSIONS') {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
        `The pinned version is a ${pin.scope} version; a chart pins an ANALYTICAL_DIMENSIONS version.`
      ),
    ];
  }

  if (!pin.hasDimensionPayload) {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
        'The pinned dimension version carries no dimension configuration, so there is no structure to validate this chart against.'
      ),
    ];
  }

  if (pin.status === 'ARCHIVED') {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_ARCHIVED,
        'The pinned dimension version is archived; a retired structure is not a valid target.'
      ),
    ];
  }

  if (pin.status !== 'PUBLISHED') {
    return [
      violation(
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_NOT_PUBLISHED,
        `The pinned dimension version is ${pin.status}; a chart may not be certified against a structure that is not PUBLISHED.`
      ),
    ];
  }

  return [];
}

/**
 * §4.3 row 15 — "a `PUBLISHED` chart version's pin can never be re-pointed — a re-pin means a new
 * chart version", sharpened by §4.4.1's "`dimensionVersionId` is written **here and only here**, and
 * only while `DRAFT`".
 *
 * The two sentences differ slightly, and the plan resolves the difference by writing both: the pin
 * is writable only inside a draft, so `VALIDATED` is as immutable as `PUBLISHED`. Writing the SAME
 * value is not a re-pin — that is what an idempotent PUT of unchanged metadata does — and `null` to
 * `null` is likewise no change.
 */
export function assertPinWritable(input: {
  versionId: string;
  versionStatus: FinancialConfigurationStatus;
  currentDimensionVersionId: string | null;
  nextDimensionVersionId: string | null;
}): void {
  if (input.versionStatus === 'DRAFT') return;
  if (input.currentDimensionVersionId === input.nextDimensionVersionId) return;
  refuseChartRule(
    violation(
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_IMMUTABLE,
      `A ${input.versionStatus} chart version's dimension pin cannot be re-pointed; a different structure means a new chart version.`
    ),
    { versionId: input.versionId, versionStatus: input.versionStatus }
  );
}

/**
 * §4.7 step 2 — a clone may re-pin to a LATER dimension version, but only if every level identity a
 * non-`FORBIDDEN` rule references still exists in it; otherwise nothing is written.
 *
 * The decision is a set relation over two lists the caller supplies, which is why it belongs in this
 * file and not in a repository: it needs no dimension table, only the lists. FS-2B owns the data;
 * the rule that decides whether a chart may freeze that data is FS-2A's, per §4.7's own ordering.
 */
export function assertDimensionCompatible(input: {
  dimensionVersionId: string;
  referencedLevelIdentityIds: readonly string[];
  availableLevelIdentityIds: readonly string[];
}): void {
  const available = new Set(input.availableLevelIdentityIds);
  const missing = [...new Set(input.referencedLevelIdentityIds)]
    .filter((identityId) => !available.has(identityId))
    .sort();
  if (missing.length === 0) return;
  refuseChartRule(
    violation(
      FINANCIAL_CHART_ERROR.DIMENSION_INCOMPATIBLE,
      `The selected dimension version is missing ${missing.length} level(s) this chart's rules still reference: ${missing.join(', ')}. The pin is copied unchanged unless every referenced level exists; nothing was written.`
    ),
    { dimensionVersionId: input.dimensionVersionId, missingLevelIdentityIds: missing }
  );
}

/* ------------------------------------------------------------------------------------------------
 * The whole chart, in one report — §6.1's `blocking[]`, produced in a fixed order
 * ---------------------------------------------------------------------------------------------- */

/**
 * The structural report of §6.1: every rule of §4.3 that can be decided from ONE version's rows,
 * evaluated in a fixed order over rows in a fixed order.
 *
 * THE ORDER IS PART OF THE CONTRACT, because `validate` and the UI's «خطاهای ساختاری» panel read the
 * same list: the ladder first (nothing else means much if the rungs are wrong), then the pin (the
 * fact that decides whether certification is even discussable in FS-2A), then each account by code —
 * place, code, nature, flags, control obligation — and finally the two version-wide uniqueness facts.
 *
 * `warnings` is part of §6.1's shape and is EMPTY on purpose: the plan specifies no chart warning,
 * and inventing one would put a sentence in the UI that no rule of §4.3 produced.
 */
export function evaluateChartStructure(
  input: FinancialChartStructureInput
): FinancialChartValidationReport {
  const blocking: FinancialChartViolation[] = [];
  const ladder = orderTiers(input.tiers);
  const accounts = orderAccounts(input.accounts);
  const lookup = new Map(accounts.map((account) => [account.stableId, account]));

  blocking.push(...checkChartLadder(ladder, input.tierCount));
  blocking.push(
    ...checkDimensionPin({
      tenantId: input.tenantId,
      dimensionVersionId: input.dimensionVersionId,
      dimensionPin: input.dimensionPin,
    })
  );

  const childCount = new Map<string, number>();
  for (const account of accounts) {
    if (account.parentStableId === null) continue;
    childCount.set(account.parentStableId, (childCount.get(account.parentStableId) ?? 0) + 1);
  }

  for (const account of accounts) {
    const parent =
      account.parentStableId === null ? null : (lookup.get(account.parentStableId) ?? null);

    blocking.push(
      ...checkAccountPlacement({
        account,
        ladder,
        parent,
        parentFound: account.parentStableId === null || parent !== null,
      })
    );

    const tier = tierAt(ladder, account.tierOrdinal);
    if (tier === null) continue;

    const chain = resolveAccountChain(lookup, account);
    blocking.push(
      ...checkAccountCode({
        account,
        tier,
        parentCode: parent === null ? null : parent.code,
      }),
      ...checkNatureInheritance({
        account,
        rootNature: chain.resolved ? chain.rootNature : null,
      }),
      ...checkAggregateAndPosting(account, childCount.get(account.stableId) ?? 0),
      ...checkControlAccount(account)
    );
  }

  blocking.push(...checkCodeUniqueness(accounts), ...checkIdentityUniqueness(accounts));

  return {
    scope: FINANCIAL_CHART_SCOPE,
    versionNumber: input.versionNumber,
    blocking,
    warnings: [],
  };
}

/**
 * The report as a refusal: the first blocking violation, with the COMPLETE report attached, so a
 * client that asked a mutation to proceed receives the same payload `GET .../validation` returns.
 * Nothing is written when this throws — C2 runs it BEFORE the transaction's first write, and never
 * inside an already-open write.
 */
export function assertChartStructure(input: FinancialChartStructureInput): void {
  const report = evaluateChartStructure(input);
  if (report.blocking.length === 0) return;
  refuseChartRule(report.blocking[0], {
    scope: report.scope,
    versionNumber: report.versionNumber,
    blocking: report.blocking,
    warnings: report.warnings,
  });
}
