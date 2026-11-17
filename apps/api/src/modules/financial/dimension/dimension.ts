import { BadRequestException, ConflictException } from '@nestjs/common';
import type { FinancialConfigurationScope } from '../settings/settings';

/**
 * FS-2B — ANALYTICAL DIMENSIONS (تفصیلی شناور): the PURE domain half.
 *
 * WHY THIS FILE HAS NO PRISMA, NO REPOSITORY AND NO HTTP TYPE
 * -----------------------------------------------------------
 * Every function below is a decision about VALUES the caller already holds: is this ladder contiguous,
 * does this level declare one hierarchy or two, may a clone keep this identity, is this value's parent
 * the level its version declares. Keeping the rules free of the database is what lets them run in the
 * service AND in a table-driven spec — one implementation, not a wire copy and a storage copy that drift.
 * `dimension.repository.ts` is the only file that talks to `finance_db`; the request's shape belongs to
 * `dimension.dto.ts`.
 *
 * WHAT IT DOES *NOT* DECIDE, STATED SO THE BOUNDARY IS VISIBLE
 * -----------------------------------------------------------
 *   * the lifecycle: `DRAFT -> VALIDATED -> PUBLISHED` is FS-1's, and this file never reads a status;
 *   * whether a VALIDATED/PUBLISHED dimension version may be edited: `assertDraft` in the service is the
 *     only place that question is answered — and it is what makes one §5.4 rule unreachable rather than
 *     unenforced (see `checkLevelInUse`);
 *   * the CHART's rules: `FINANCIAL_CHART_CONTROL_NEEDS_DIMENSION` belongs to C1's `chart.ts`, and the pin
 *     belongs to `checkDimensionPin` there. This file supplies the DIMENSION side of the two facts a chart
 *     rule reads — `requiredDimensionRules` counts rows this module owns, and `assertDimensionCompatible`
 *     compares level identities this module owns — and never restates a chart rule.
 *
 * THE REFUSAL TRANSPORT IS C1'S, DELIBERATELY. The pure `check*` functions return violation objects and
 * throw nothing; only the `assert*` wrappers throw, using the same `ConflictException` shape
 * `refuseChartRule` does, so one client branches on one vocabulary across both phases. A second error
 * transport for the same feature would be a second contract.
 */

/* ------------------------------------------------------------------------------------------------
 * The vocabulary
 * ---------------------------------------------------------------------------------------------- */

/** The scope whose payload this file describes. Typed against FS-1's list so a rename cannot drift. */
export const FINANCIAL_DIMENSION_SCOPE: FinancialConfigurationScope = 'ANALYTICAL_DIMENSIONS';

/**
 * `levelCeiling` IS DATA, NOT A CONSTANT (§5.2): the ceiling is per-version configuration and 6 is only
 * the product's maximum. **0 IS A LEGAL CEILING** — §5.8's own row says "a tenant with no analytical needs
 * pins a dimension version whose ladder is empty", so an empty ladder must be expressible without
 * inventing a level to make the number look right.
 */
export const FINANCIAL_MIN_DIMENSION_LEVEL_CEILING = 0;
export const FINANCIAL_MAX_DIMENSION_LEVEL_CEILING = 6;

/** Column widths, mirrored so a refusal names the bound instead of a driver error naming a column. */
export const FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH = 32;
export const FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH = 100;
export const FINANCIAL_MAX_DIMENSION_VALUE_CODE_LENGTH = 32;
export const FINANCIAL_MAX_DIMENSION_VALUE_TITLE_LENGTH = 100;
export const FINANCIAL_MAX_DIMENSION_EXTERNAL_REF_LENGTH = 200;

/**
 * «نوع مقدار سطح» — the five kinds revision 2.4 names (§5.2: `FREE`, `PERSON`, `BANK`, `PROJECT`,
 * `COST_CENTER`, `...`). The ellipsis is NOT a licence to invent members: the column is a closed enum, and
 * a sixth kind is a migration.
 *
 * `FREE` is the generic kind. The other four name a registry FS-3 will reach through a value's
 * `externalRef` (§10 open question 4), and FS-2 validates NOTHING across modules.
 */
export const FINANCIAL_DIMENSION_VALUE_KINDS = [
  'FREE',
  'PERSON',
  'BANK',
  'PROJECT',
  'COST_CENTER',
] as const;
export type FinancialDimensionValueKind = (typeof FINANCIAL_DIMENSION_VALUE_KINDS)[number];

/**
 * §5.7's three verdicts. `FORBIDDEN` is what an ABSENT rule row means (§5.3), which is why the matrix is
 * complete-by-omission and why the editor still renders every level the ladder defines.
 */
export const FINANCIAL_DIMENSION_REQUIREMENTS = ['REQUIRED', 'OPTIONAL', 'FORBIDDEN'] as const;
export type FinancialDimensionRequirement = (typeof FINANCIAL_DIMENSION_REQUIREMENTS)[number];

/**
 * The failure codes a refused dimension act reports — the ELEVEN §5.4/§5.6 names that belong to the
 * dimension domain, and not one more.
 *
 * `FINANCIAL_CHART_CONTROL_NEEDS_DIMENSION` is deliberately ABSENT: §4.3 row 8 is a CHART rule and lives in
 * `chart.ts`, where `requiredDimensionRules` counts these rows without owning them. A code belongs to the
 * layer that decides it; duplicating it here would give one refusal two owners.
 */
export const FINANCIAL_DIMENSION_ERROR = {
  /* §5.4 row 1 + D5 — `ordinal` contiguous from 1, ≤ 6, unique per version; `levelCeiling` 0..6 and ≥ max(ordinal) */
  LEVEL_INVALID: 'FINANCIAL_DIMENSION_LEVEL_INVALID',
  /* §5.4 row 8, §4.5 — one identity at most once per version (DB-enforced, mirrored as a refusal) */
  LEVEL_DUPLICATE: 'FINANCIAL_DIMENSION_LEVEL_DUPLICATE',
  /* §5.4 row 2 — a level declares `parentLevelId` OR `selfHierarchical`, never both */
  HIERARCHY_CONFLICT: 'FINANCIAL_DIMENSION_HIERARCHY_CONFLICT',
  /* §5.6 — keeping an identity while changing its `valueKind` is refused */
  LEVEL_KIND_CONFLICT: 'FINANCIAL_DIMENSION_LEVEL_KIND_CONFLICT',
  /* §5.4 row 3 — a REQUIRED level whose parent level is FORBIDDEN for the same account */
  CHAIN_BROKEN: 'FINANCIAL_DIMENSION_CHAIN_BROKEN',
  /* §5.4 rows 7 and 10 — deactivating a level a published chart requires; removing one it references */
  LEVEL_IN_USE: 'FINANCIAL_DIMENSION_LEVEL_IN_USE',
  /* §5.4 row 9, §5.7 — a rule's level must belong to the chart's PINNED dimension version */
  LEVEL_NOT_IN_VERSION: 'FINANCIAL_DIMENSION_LEVEL_NOT_IN_VERSION',
  /* §5.4 row 5 — `(levelIdentityId, code)` unique ACROSS VERSIONS, because values are not versioned */
  VALUE_DUPLICATE: 'FINANCIAL_DIMENSION_VALUE_DUPLICATE',
  /* §5.4 row 4, §4.6 rule 2 — the parent value must belong to the DECLARED parent level */
  VALUE_PARENT_MISMATCH: 'FINANCIAL_DIMENSION_VALUE_PARENT_MISMATCH',
  /* §5.4 row 5 — deactivation must not orphan active children */
  VALUE_HAS_CHILDREN: 'FINANCIAL_DIMENSION_VALUE_HAS_CHILDREN',
  /* §5.4 row 11 — a value whose level identity is absent from the version: a WARNING, BLOCKING only when a pinned chart REQUIRES that level */
  VALUE_ORPHANED: 'FINANCIAL_DIMENSION_VALUE_ORPHANED',
} as const;

export type FinancialDimensionErrorCode =
  (typeof FINANCIAL_DIMENSION_ERROR)[keyof typeof FINANCIAL_DIMENSION_ERROR];

/** The complete set, in declaration order — the spec asserts it is exactly these eleven. */
export const FINANCIAL_DIMENSION_ERROR_CODES: readonly FinancialDimensionErrorCode[] =
  Object.values(FINANCIAL_DIMENSION_ERROR);

/* ------------------------------------------------------------------------------------------------
 * The shapes this domain decides about — projections, not Prisma models
 * ---------------------------------------------------------------------------------------------- */

/**
 * One level of one dimension version, as the domain reads it.
 *
 * `levelIdentityId` is the PERMANENT identity (§5.2/§5.6) and is the only stable name a level has; `id` is
 * this version's row and is `null` for a level the caller is about to create, because at that moment the row
 * does not exist and the caller cannot know its id. Keeping `null` here — rather than inventing a
 * placeholder — is what lets the SAME functions judge a stored version and a prospective one.
 */
export interface FinancialDimensionLevelInput {
  id: string | null;
  levelIdentityId: string | null;
  ordinal: number;
  code: string;
  title: string;
  valueKind: FinancialDimensionValueKind;
  /** The PARENT LEVEL within this version, by level id — `null` for a top level. */
  parentLevelId: string | null;
  selfHierarchical: boolean;
  isActive: boolean;
}

/** One level, exactly as a DRAFT WRITE states it — the wire's shape, addressed by ORDINAL (decision D8). */
export interface FinancialDimensionLevelWriteInput {
  /** An EXISTING identity to keep (§5.6's clone question); absent or `null` mints a new one. */
  levelIdentityId?: string | null;
  ordinal: number;
  code: string;
  title: string;
  valueKind: FinancialDimensionValueKind;
  /** The parent level, by the ORDINAL of another level in the SAME payload — see `dimension.dto.ts`. */
  parentOrdinal?: number | null;
  selfHierarchical?: boolean;
  isActive?: boolean;
}

/** The `ANALYTICAL_DIMENSIONS` payload, as a draft write states it (decision D1). */
export interface FinancialDimensionPayloadInput {
  levelCeiling: number;
  notes?: string | null;
  /**
   * The ladder, REPLACED WHOLESALE — exactly as FS-1 replaces an entity-settings currency list.
   *
   * `null` IS ACCEPTED AND IS NOT OMISSION (F-S5-1). The DTO's `@IsOptional()` lets a stated `null` through, and
   * this file has always normalized it to `[]` — the empty ladder §5.8 allows. «Not stated» has one spelling, and
   * it is `undefined`; the service reads the BODY for that distinction rather than this normalized value, which
   * is why the two are declared as two here.
   */
  levels?: readonly FinancialDimensionLevelWriteInput[] | null;
}

/** One row of §5.7's rule matrix, as the domain reads it. */
export interface FinancialAccountDimensionRuleInput {
  accountStableId: string;
  levelIdentityId: string | null;
  levelId: string;
  requirement: FinancialDimensionRequirement;
}

/** One value of one level identity, as the domain reads it (§5.2, §5.6). */
export interface FinancialDimensionValueInput {
  id: string;
  levelIdentityId: string;
  code: string;
  title: string;
  parentValueId: string | null;
  isActive: boolean;
}

/**
 * A level identity that a PUBLISHED chart — one pinned to the version under consideration — still
 * references, with the verdict it holds there. `checkLevelInUse` reads this list and nothing else about
 * charts, which is why the rule stays a pure set relation.
 */
export interface FinancialPublishedChartReference {
  levelIdentityId: string;
  requirement: FinancialDimensionRequirement;
}

/**
 * One blocking refusal, in the shape §6.1 gives a chart report — `{ code, message }` plus the two optional
 * keys that name what is wrong. Optional keys are OMITTED rather than set to `undefined`, so a client and a
 * `toStrictEqual` spec see exactly the fields that apply.
 */
export interface FinancialDimensionViolation {
  code: FinancialDimensionErrorCode;
  message: string;
  levelCode?: string;
  levelIdentityId?: string;
}

/** §6.1's report shape, kept identical to the chart's so one screen renders both. */
export interface FinancialDimensionReport {
  scope: FinancialConfigurationScope;
  versionNumber: number;
  blocking: FinancialDimensionViolation[];
  warnings: FinancialDimensionViolation[];
}

/**
 * Everything the §5.4 ladder rules read. `tenantId` is the ACTOR's tenant, taken by the service from
 * `resolveFinancialActor`; it is never client-supplied and is used here only inside messages.
 */
export interface FinancialDimensionLadderInput {
  tenantId: string;
  versionNumber: number;
  levelCeiling: number;
  levels: readonly FinancialDimensionLevelInput[];
  /**
   * The `valueKind` each identity carried in the version this one was cloned FROM, when the caller knows
   * it. §5.6: keeping an identity is offered as the default **only while the level's `valueKind` is
   * unchanged**; switching it "forces the new identity option". An absent map means "no predecessor
   * information", which is the honest input for a version created from nothing.
   */
  previousKindByIdentityId?: ReadonlyMap<string, FinancialDimensionValueKind>;
}

/* ------------------------------------------------------------------------------------------------
 * Violations, and the two ways to refuse
 * ---------------------------------------------------------------------------------------------- */

/** One violation, with the optional keys OMITTED when they do not apply (the chart's own rule). */
export function violation(
  code: FinancialDimensionErrorCode,
  message: string,
  ref: { levelCode?: string; levelIdentityId?: string } = {}
): FinancialDimensionViolation {
  const out: FinancialDimensionViolation = { code, message };
  if (ref.levelCode !== undefined) out.levelCode = ref.levelCode;
  if (ref.levelIdentityId !== undefined) out.levelIdentityId = ref.levelIdentityId;
  return out;
}

/**
 * Refuses a dimension act — HTTP 409, because every code below describes a CONFLICT between the request and
 * the version as it actually is, not a malformed request. FS-1 draws the same line and C1 followed it: a
 * value's SHAPE is a 400 (`invalidDimensionField`), a wrong turn or a broken structure is a 409.
 */
export function refuseDimensionRule(
  refusal: FinancialDimensionViolation,
  context: Record<string, unknown> = {}
): never {
  throw new ConflictException({ statusCode: 409, ...refusal, ...context });
}

/** A MALFORMED payload field — the value itself is wrong, so the request is, too (400). */
export function invalidDimensionField(field: string, message: string): never {
  throw new BadRequestException({
    statusCode: 400,
    code: FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
    field,
    message,
  });
}

/* ------------------------------------------------------------------------------------------------
 * The ladder: ordinals, the ceiling, the codes, and the one hierarchy a level may declare
 * ---------------------------------------------------------------------------------------------- */

/** Levels in `ordinal` order, without mutating the caller's array. */
export function orderLevels(
  levels: readonly FinancialDimensionLevelInput[]
): FinancialDimensionLevelInput[] {
  return [...levels].sort((left, right) => left.ordinal - right.ordinal);
}

/** The deepest ordinal a ladder states — `0` for an empty ladder, which is a legal configuration. */
export function deepestOrdinalFrom(levels: readonly FinancialDimensionLevelInput[]): number {
  return levels.reduce((max, level) => (level.ordinal > max ? level.ordinal : max), 0);
}

/**
 * §5.2 + decision D5: `levelCeiling` is `0..6` — the RANGE only. The relation to the ladder
 * (`levelCeiling >= max(ordinal)`) is decided in `checkLadder`, because it needs the ladder.
 *
 * THE CEILING'S FAILURE SHARES THE LADDER'S OWN CODE, which is C1's decision repeated rather than a new one:
 * §5.4 gives the ladder one code (`FINANCIAL_DIMENSION_LEVEL_INVALID`) and the plan names no separate code for
 * "the payload's ceiling disagrees with its ladder", exactly as it named none for the chart's `tierCount`.
 * Minting a twelfth code would put a refusal in the vocabulary revision 2.4 never wrote.
 */
export function checkLevelCeiling(levelCeiling: number): FinancialDimensionViolation[] {
  if (
    !Number.isInteger(levelCeiling) ||
    levelCeiling < FINANCIAL_MIN_DIMENSION_LEVEL_CEILING ||
    levelCeiling > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING
  ) {
    return [
      violation(
        FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
        `A dimension version's level ceiling must be an integer between ${FINANCIAL_MIN_DIMENSION_LEVEL_CEILING} and ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING}; ${String(levelCeiling)} is not.`
      ),
    ];
  }
  return [];
}

/**
 * §5.4 row 1 — "`ordinal` contiguous from 1, ≤ 6, unique per version" — plus the widths the columns carry,
 * §4.5's `(tenant, dimensionConfigurationId, levelIdentityId)` uniqueness, and (decision D5) the ceiling's
 * own relation to the ladder: `levelCeiling >= max(ordinal)`.
 *
 * A LADDER IS JUDGED AS A WHOLE, which is why this rule takes the LIST and not one level: "contiguous from 1"
 * is a statement about the set, and a per-row check could never make it. An EMPTY LADDER IS VALID — §5.8's
 * row about a tenant with no analytical needs — and so is `levelCeiling = 0` beside it.
 */
export function checkLadder(
  levels: readonly FinancialDimensionLevelInput[],
  levelCeiling: number
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = checkLevelCeiling(levelCeiling);
  const seenOrdinals = new Set<number>();
  const seenCodes = new Set<string>();
  const seenIdentities = new Set<string>();

  for (const level of orderLevels(levels)) {
    if (
      !Number.isInteger(level.ordinal) ||
      level.ordinal < 1 ||
      level.ordinal > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING
    ) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `A level's ordinal must be an integer between 1 and ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING}; ${String(level.ordinal)} is not.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    if (seenOrdinals.has(level.ordinal)) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `Two levels of one dimension version claim ordinal ${level.ordinal}; a ladder's rungs are numbered once each.`,
          { levelCode: level.code }
        )
      );
    }
    seenOrdinals.add(level.ordinal);

    const code = level.code.trim();
    if (code.length === 0 || code.length > FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `A level's code must be 1..${FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH} characters; "${code}" is not.`,
          { levelCode: level.code }
        )
      );
    } else if (seenCodes.has(code)) {
      // The plan names no separate code for a duplicate LEVEL code; the database refuses it with the
      // `(tenant, dimension_configuration_id, code)` unique. The ladder's own code is the honest report.
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `Two levels of one dimension version share the code "${code}"; within a version a level code is unique.`,
          { levelCode: code }
        )
      );
    }
    seenCodes.add(code);

    const title = level.title.trim();
    if (title.length === 0 || title.length > FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `A level's title must be 1..${FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH} characters.`,
          { levelCode: level.code }
        )
      );
    }

    if (level.levelIdentityId !== null) {
      if (seenIdentities.has(level.levelIdentityId)) {
        blocking.push(
          violation(
            FINANCIAL_DIMENSION_ERROR.LEVEL_DUPLICATE,
            `The level identity ${level.levelIdentityId} appears twice in one version; §4.5 makes "one identity at most once per version" a constraint, because a level is ONE statement about ONE identity.`,
            { levelCode: level.code, levelIdentityId: level.levelIdentityId }
          )
        );
      }
      seenIdentities.add(level.levelIdentityId);
    }
  }

  const ordinals = [...seenOrdinals].sort((left, right) => left - right);
  for (let index = 0; index < ordinals.length; index += 1) {
    if (ordinals[index] !== index + 1) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
          `A dimension version's ordinals must be contiguous from 1; this ladder jumps to ${ordinals[index]} where ${index + 1} was expected.`,
          { levelCode: String(ordinals[index]) }
        )
      );
      break;
    }
  }

  const deepest = deepestOrdinalFrom(levels);
  if (Number.isInteger(levelCeiling) && levelCeiling < deepest) {
    blocking.push(
      violation(
        FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID,
        `The level ceiling (${levelCeiling}) is shallower than the ladder, which uses ordinal ${deepest}; a ceiling below its own ladder would hide a level the version defines.`,
        { levelCode: String(deepest) }
      )
    );
  }
  return blocking;
}

/**
 * §5.4 row 2 + §5.3 — "a level declares `parentLevelId` **or** `selfHierarchical`, never both", and the two
 * hierarchies the plan shows are LEGAL: a chain BETWEEN levels (بانک → شعبه → حساب بانکی) and a tree INSIDE
 * one level (مرکز هزینه: ستاد → مالی → حقوق).
 *
 * Three further facts are decided here, each because the database can state only part of it:
 *   * a `parentLevelId` that names no level of this version is a broken statement, not a missing value
 *     (the 3-column self-FK refuses it too — this rule is the message, the FK is the guarantee);
 *   * a parent must sit at a LOWER ordinal than its child: a chain goes downward, and a parent at an equal or
 *     higher ordinal would describe a cycle the tree walk would have to defend against;
 *   * a level cannot be its own parent.
 */
export function checkHierarchy(
  levels: readonly FinancialDimensionLevelInput[]
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = [];
  const ordinalById = new Map<string, number>();
  for (const level of levels) {
    if (level.id !== null) ordinalById.set(level.id, level.ordinal);
  }

  for (const level of orderLevels(levels)) {
    if (level.parentLevelId !== null && level.selfHierarchical) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" declares a parent level AND is self-hierarchical; §5.4 allows one or the other, never both.`,
          { levelCode: level.code, levelIdentityId: level.levelIdentityId ?? undefined }
        )
      );
      continue;
    }
    if (level.parentLevelId === null) continue;

    if (level.id !== null && level.parentLevelId === level.id) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" names itself as its parent level.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    const parentOrdinal = ordinalById.get(level.parentLevelId);
    if (parentOrdinal === undefined) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" declares parent level ${level.parentLevelId}, which is not a level of this dimension version.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    if (parentOrdinal >= level.ordinal) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" sits at ordinal ${level.ordinal} but names a parent level at ordinal ${parentOrdinal}; a chain between levels runs downward.`,
          { levelCode: level.code }
        )
      );
    }
  }
  return blocking;
}

/**
 * §5.6 — "Keeping an identity is offered as the default **only while the level's `valueKind` is unchanged**;
 * switching `FREE → BANK → PERSON` (or either reverse) forces the 'new identity' option ... and relabelling
 * one as the other is how an accounting system starts telling lies."
 *
 * The rule is refused as `FINANCIAL_DIMENSION_LEVEL_KIND_CONFLICT` when the caller supplies what the previous
 * version said about the identity. An ABSENT map is not "no rule" — it is "no predecessor information", and
 * the honest answer then is no violation, because inventing a predecessor would be inventing data.
 */
export function checkKindContinuity(
  levels: readonly FinancialDimensionLevelInput[],
  previousKindByIdentityId?: ReadonlyMap<string, FinancialDimensionValueKind>
): FinancialDimensionViolation[] {
  if (previousKindByIdentityId === undefined) return [];
  const blocking: FinancialDimensionViolation[] = [];
  for (const level of orderLevels(levels)) {
    if (level.levelIdentityId === null) continue;
    const previous = previousKindByIdentityId.get(level.levelIdentityId);
    if (previous === undefined || previous === level.valueKind) continue;
    blocking.push(
      violation(
        FINANCIAL_DIMENSION_ERROR.LEVEL_KIND_CONFLICT,
        `Level "${level.code}" keeps the identity ${level.levelIdentityId} while changing its kind from ${previous} to ${level.valueKind}. A list of bank branches is not a list of employees: repurposing a level's meaning must be a NEW identity.`,
        { levelCode: level.code, levelIdentityId: level.levelIdentityId }
      )
    );
  }
  return blocking;
}

/**
 * §5.4 row 3 — "a `REQUIRED` level whose parent level is `FORBIDDEN` for the same account → broken chain".
 *
 * `FORBIDDEN` is the verdict of an ABSENT row (§5.3), so an account that requires «شعبه» but says nothing about
 * «بانک» has a broken chain — not a missing setting, a contradiction: a branch cannot be chosen without the bank
 * it belongs to. `OPTIONAL` is NOT broken: the parent may legitimately be absent on a line, and
 * `VALUE_PARENT_MISMATCH` is what decides whether the pair is consistent when both are present.
 *
 * FS-2B CANNOT REACH THIS RULE THROUGH THE API, because revision 2.4 documents no route for the rule matrix
 * (decisions D1/D5). It is implemented and tested anyway, for the reason C1 gives about its own deferred call: a
 * rule whose checking site does not exist yet is a rule nobody remembers to add.
 */
export function checkChain(
  levels: readonly FinancialDimensionLevelInput[],
  rules: readonly FinancialAccountDimensionRuleInput[]
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = [];
  const levelById = new Map<string, FinancialDimensionLevelInput>();
  const identityByLevelId = new Map<string, string | null>();
  for (const level of levels) {
    if (level.id !== null) {
      levelById.set(level.id, level);
      identityByLevelId.set(level.id, level.levelIdentityId);
    }
  }

  const byAccount = new Map<string, FinancialAccountDimensionRuleInput[]>();
  for (const rule of rules) {
    const rows = byAccount.get(rule.accountStableId);
    if (rows === undefined) byAccount.set(rule.accountStableId, [rule]);
    else rows.push(rule);
  }

  for (const [accountStableId, accountRules] of byAccount) {
    const verdictByIdentity = new Map<string, FinancialDimensionRequirement>();
    for (const rule of accountRules) {
      const identityId = rule.levelIdentityId ?? identityByLevelId.get(rule.levelId) ?? null;
      if (identityId !== null) verdictByIdentity.set(identityId, rule.requirement);
    }

    for (const rule of accountRules) {
      if (rule.requirement !== 'REQUIRED') continue;
      const level = levelById.get(rule.levelId);
      if (level === undefined || level.parentLevelId === null) continue;
      const parentIdentityId = identityByLevelId.get(level.parentLevelId) ?? null;
      if (parentIdentityId === null) continue;
      const parentVerdict = verdictByIdentity.get(parentIdentityId) ?? 'FORBIDDEN';
      if (parentVerdict === 'FORBIDDEN') {
        blocking.push(
          violation(
            FINANCIAL_DIMENSION_ERROR.CHAIN_BROKEN,
            `Account ${accountStableId} requires level "${level.code}" while its parent level is FORBIDDEN for the same account; a level that needs a parent cannot be required without it.`,
            {
              levelCode: level.code,
              ...(level.levelIdentityId === null ? {} : { levelIdentityId: level.levelIdentityId }),
            }
          )
        );
      }
    }
  }
  return blocking;
}

/**
 * §5.4 rows 7 and 10 — "deactivating a level that a published chart still requires", and "a level may not be
 * removed from a version while a `PUBLISHED` chart pinned to that version holds a non-`FORBIDDEN` rule on it".
 *
 * THE SECOND HALF IS UNREACHABLE BY CONSTRUCTION, and that is recorded rather than papered over: a chart pins a
 * version that is already `PUBLISHED` (§5.8), and a `PUBLISHED` version refuses every structural write — so the
 * ladder of a version a published chart pins cannot change at all. The rule is implemented with its real inputs,
 * and the spec asserts WHY it cannot fire (the write is refused earlier with `FINANCIAL_SETTINGS_NOT_EDITABLE`)
 * instead of pretending to reach it. §9.1 of this report promises exactly that kind of honesty.
 */
export function checkLevelInUse(input: {
  removedLevelIdentityIds?: readonly string[];
  deactivatedLevelIdentityIds?: readonly string[];
  publishedChartReferences: readonly FinancialPublishedChartReference[];
}): FinancialDimensionViolation[] {
  const removed = new Set(input.removedLevelIdentityIds ?? []);
  const deactivated = new Set(input.deactivatedLevelIdentityIds ?? []);
  const blocking: FinancialDimensionViolation[] = [];

  for (const reference of input.publishedChartReferences) {
    if (reference.requirement === 'FORBIDDEN') continue;
    if (removed.has(reference.levelIdentityId)) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE,
          `The level identity ${reference.levelIdentityId} is removed from this version while a PUBLISHED chart pinned to it holds a ${reference.requirement} rule on that level.`,
          { levelIdentityId: reference.levelIdentityId }
        )
      );
      continue;
    }
    if (deactivated.has(reference.levelIdentityId)) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE,
          `The level identity ${reference.levelIdentityId} is deactivated while a PUBLISHED chart still requires it (${reference.requirement}); a level a published chart depends on cannot be switched off.`,
          { levelIdentityId: reference.levelIdentityId }
        )
      );
    }
  }
  return blocking;
}

/**
 * §5.4 row 9 + §5.7 — "a rule's level must belong to the chart's pinned dimension version", which the database
 * makes UNREPRESENTABLE through the 3-column level FK. This rule is the readable report for a row that arrived
 * by some other road (a repair script, a future import), and the constraint proof is what shows the API cannot
 * produce the shape at all.
 */
export function checkRuleLevelMembership(
  rules: readonly FinancialAccountDimensionRuleInput[],
  availableLevelIds: readonly string[]
): FinancialDimensionViolation[] {
  const available = new Set(availableLevelIds);
  const blocking: FinancialDimensionViolation[] = [];
  for (const rule of rules) {
    if (available.has(rule.levelId)) continue;
    blocking.push(
      violation(
        FINANCIAL_DIMENSION_ERROR.LEVEL_NOT_IN_VERSION,
        `Account ${rule.accountStableId} holds a rule on level ${rule.levelId}, which is not a level of the pinned dimension version; rules cannot mix levels from unrelated configuration versions.`,
        rule.levelIdentityId === null ? {} : { levelIdentityId: rule.levelIdentityId }
      )
    );
  }
  return blocking;
}

/* ------------------------------------------------------------------------------------------------
 * Values — live master data, and the four §5.4 rules that guard it (rows 4, 5, 11)
 * ---------------------------------------------------------------------------------------------- */

/** §5.4 row 5 — `(levelIdentityId, code)` is unique ACROSS VERSIONS, because values are not versioned. */
export function checkValueDuplicate(
  values: readonly FinancialDimensionValueInput[]
): FinancialDimensionViolation[] {
  const seen = new Set<string>();
  const blocking: FinancialDimensionViolation[] = [];
  for (const value of values) {
    const code = value.code.trim();
    const key = `${value.levelIdentityId}\u0000${code}`;
    if (seen.has(key)) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.VALUE_DUPLICATE,
          `Value code "${value.code}" appears twice under the level identity ${value.levelIdentityId}; a value code is unique within its logical level, across every version.`,
          { levelIdentityId: value.levelIdentityId }
        )
      );
      continue;
    }
    seen.add(key);
    if (code.length === 0 || code.length > FINANCIAL_MAX_DIMENSION_VALUE_CODE_LENGTH) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.VALUE_DUPLICATE,
          `A value code must be 1..${FINANCIAL_MAX_DIMENSION_VALUE_CODE_LENGTH} characters; "${code}" is not.`,
          { levelIdentityId: value.levelIdentityId }
        )
      );
    }
    const title = value.title.trim();
    if (title.length === 0 || title.length > FINANCIAL_MAX_DIMENSION_VALUE_TITLE_LENGTH) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.VALUE_DUPLICATE,
          `A value title must be 1..${FINANCIAL_MAX_DIMENSION_VALUE_TITLE_LENGTH} characters.`,
          { levelIdentityId: value.levelIdentityId }
        )
      );
    }
  }
  return blocking;
}

/**
 * §5.4 row 4 + §4.6 rule 2 — "a value's `parentValueId` must belong to the declared parent level (or its own
 * level when self-hierarchical)".
 *
 * WHY IT IS A DOMAIN RULE AND NOT A FOREIGN KEY, in the plan's own words: "the parent level is version-scoped
 * while values are not", so no key can compare them. This function IS that comparison, and it reads only the two
 * lists — which is why it needs no dimension table to be decided.
 */
export function checkValueParents(
  values: readonly FinancialDimensionValueInput[],
  levels: readonly FinancialDimensionLevelInput[]
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = [];
  const valueById = new Map(values.map((value) => [value.id, value]));
  const levelByIdentity = new Map<string, FinancialDimensionLevelInput>();
  const levelById = new Map<string, FinancialDimensionLevelInput>();
  for (const level of levels) {
    if (level.levelIdentityId !== null) levelByIdentity.set(level.levelIdentityId, level);
    if (level.id !== null) levelById.set(level.id, level);
  }

  for (const value of values) {
    if (value.parentValueId === null) continue;
    const parent = valueById.get(value.parentValueId);
    // An absent parent row is the foreign key's business; a value whose OWN level is absent is reported by
    // `checkValueOrphans`. This rule refuses only the case it owns: a parent that belongs to the wrong level.
    if (parent === undefined) continue;
    const ownLevel = levelByIdentity.get(value.levelIdentityId);
    if (ownLevel === undefined) continue;

    const declaredParentIdentityId =
      ownLevel.parentLevelId === null
        ? ownLevel.selfHierarchical
          ? ownLevel.levelIdentityId // a tree INSIDE one level: the parent value is of this same level
          : null
        : (levelById.get(ownLevel.parentLevelId)?.levelIdentityId ?? null);

    if (declaredParentIdentityId === null) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.VALUE_PARENT_MISMATCH,
          `Value "${value.code}" claims a parent value, but its level "${ownLevel.code}" declares no parent level and is not self-hierarchical.`,
          { levelCode: ownLevel.code, levelIdentityId: value.levelIdentityId }
        )
      );
      continue;
    }
    if (parent.levelIdentityId !== declaredParentIdentityId) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.VALUE_PARENT_MISMATCH,
          `Value "${value.code}" names a parent value of level identity ${parent.levelIdentityId}, while level "${ownLevel.code}" declares ${declaredParentIdentityId} as its parent level.`,
          { levelCode: ownLevel.code, levelIdentityId: value.levelIdentityId }
        )
      );
    }
  }
  return blocking;
}

/** §5.4 row 5 — deactivating a value whose ACTIVE children would be orphaned. */
export function checkValueDeactivation(
  values: readonly FinancialDimensionValueInput[]
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = [];
  const activeChildrenOf = new Map<string, number>();
  for (const value of values) {
    if (value.parentValueId === null || !value.isActive) continue;
    activeChildrenOf.set(value.parentValueId, (activeChildrenOf.get(value.parentValueId) ?? 0) + 1);
  }
  for (const value of values) {
    if (value.isActive) continue;
    const children = activeChildrenOf.get(value.id) ?? 0;
    if (children === 0) continue;
    blocking.push(
      violation(
        FINANCIAL_DIMENSION_ERROR.VALUE_HAS_CHILDREN,
        `Value "${value.code}" is deactivated while ${children} active child value(s) still point at it; deactivation must not orphan an active child.`,
        { levelIdentityId: value.levelIdentityId }
      )
    );
  }
  return blocking;
}

/**
 * §5.4 row 11 — "a value whose level identity is absent from the version under validation
 * (`FINANCIAL_DIMENSION_VALUE_ORPHANED` — **warning**, and **blocking** when that level is `REQUIRED` by the
 * pinned chart)".
 *
 * THE TWO SEVERITIES ARE THE PLAN'S, not a convenience: a level a version no longer lists simply stops being
 * offered and its values stay readable (§5.6), so the operator is TOLD. But when a pinned chart still REQUIRES
 * that level the configuration is contradictory — and contradictory data must not be certified.
 */
export function checkValueOrphans(
  values: readonly FinancialDimensionValueInput[],
  levels: readonly FinancialDimensionLevelInput[],
  requiredLevelIdentityIds: readonly string[] = []
): { blocking: FinancialDimensionViolation[]; warnings: FinancialDimensionViolation[] } {
  const present = new Set(
    levels.map((level) => level.levelIdentityId).filter((id): id is string => id !== null)
  );
  const required = new Set(requiredLevelIdentityIds);
  const blocking: FinancialDimensionViolation[] = [];
  const warnings: FinancialDimensionViolation[] = [];
  const reported = new Set<string>();

  for (const value of values) {
    if (present.has(value.levelIdentityId) || reported.has(value.levelIdentityId)) continue;
    reported.add(value.levelIdentityId);
    const isRequired = required.has(value.levelIdentityId);
    const refusal = violation(
      FINANCIAL_DIMENSION_ERROR.VALUE_ORPHANED,
      isRequired
        ? `Level identity ${value.levelIdentityId} is required by the pinned chart but is not a level of this dimension version, while values still name it.`
        : `Level identity ${value.levelIdentityId} is not a level of this dimension version; its values stay readable and become read-only.`,
      { levelIdentityId: value.levelIdentityId }
    );
    if (isRequired) blocking.push(refusal);
    else warnings.push(refusal);
  }
  return { blocking, warnings };
}

/* ------------------------------------------------------------------------------------------------
 * The version as a whole — one report, in §6.1's shape, for the ladder and for everything it guards
 * ---------------------------------------------------------------------------------------------- */

/**
 * Everything the dimension report reads. Every field beyond the ladder is OPTIONAL and its absence means
 * "this caller does not hold that fact", never "assume the empty/valid case":
 *   * `rules` — the matrix rows that qualify this version's levels. FS-2B has no route that writes them
 *     (D1/D5), so the service passes `[]` and the chain rule is exercised by unit tests;
 *   * `values` — the value rows of the identities this version lists. Same reasoning;
 *   * `publishedChartReferences` — what a PUBLISHED chart pinned to THIS version still holds, which is
 *     what §5.4 rows 7 and 10 are about;
 *   * `requiredLevelIdentityIds` — the identities whose level a pinned chart REQUIRES, which is the
 *     blocking severity of `VALUE_ORPHANED`.
 */
export interface FinancialDimensionVersionInput extends FinancialDimensionLadderInput {
  rules?: readonly FinancialAccountDimensionRuleInput[];
  values?: readonly FinancialDimensionValueInput[];
  publishedChartReferences?: readonly FinancialPublishedChartReference[];
  requiredLevelIdentityIds?: readonly string[];
  /**
   * What THIS WRITE would REMOVE or SWITCH OFF, by level identity — the second operand of §5.4 rows 7 and 10.
   *
   * A READ-ONLY report passes nothing, and the rule then reads the ladder's own `isActive` flags (what the
   * version says now). A WRITE passes the difference between the stored ladder and the prospective one, because
   * the question a write must answer is about the CHANGE it is making, not about the state it is replacing.
   */
  levelRemoval?: { removed?: readonly string[]; deactivated?: readonly string[] };
}

/**
 * §6.1's report for a dimension version: the ladder first (nothing else means much if the rungs are wrong),
 * then the hierarchy, then identity continuity, then the three rules whose truth depends on OTHER rows.
 * `warnings` carries `VALUE_ORPHANED` in its non-blocking severity — the one warning revision 2.4 defines.
 */
export function evaluateDimensionVersion(
  input: FinancialDimensionVersionInput
): FinancialDimensionReport {
  const blocking: FinancialDimensionViolation[] = [];
  const warnings: FinancialDimensionViolation[] = [];

  blocking.push(...checkLadder(input.levels, input.levelCeiling));
  blocking.push(
    ...checkHierarchy(input.levels),
    ...checkKindContinuity(input.levels, input.previousKindByIdentityId)
  );

  if (input.rules !== undefined) {
    blocking.push(
      ...checkChain(input.levels, input.rules),
      ...checkRuleLevelMembership(
        input.rules,
        input.levels.map((level) => level.id).filter((id): id is string => id !== null)
      )
    );
  }

  if (input.publishedChartReferences !== undefined) {
    const deactivated =
      input.levelRemoval?.deactivated ??
      input.levels
        .filter((level) => !level.isActive && level.levelIdentityId !== null)
        .map((level) => level.levelIdentityId as string);
    blocking.push(
      ...checkLevelInUse({
        removedLevelIdentityIds: input.levelRemoval?.removed ?? [],
        deactivatedLevelIdentityIds: deactivated,
        publishedChartReferences: input.publishedChartReferences,
      })
    );
  }

  if (input.values !== undefined) {
    blocking.push(
      ...checkValueDuplicate(input.values),
      ...checkValueParents(input.values, input.levels),
      ...checkValueDeactivation(input.values)
    );
    const orphans = checkValueOrphans(
      input.values,
      input.levels,
      input.requiredLevelIdentityIds ?? []
    );
    blocking.push(...orphans.blocking);
    warnings.push(...orphans.warnings);
  }

  return {
    scope: FINANCIAL_DIMENSION_SCOPE,
    versionNumber: input.versionNumber,
    blocking,
    warnings,
  };
}

/**
 * The report AS A REFUSAL: the first blocking violation, with the COMPLETE report attached, so a client that
 * asked a mutation to proceed receives the same payload the read route returns. Nothing is written when this
 * throws — the service runs it BEFORE its first write, exactly as C2 does for a chart.
 */
export function assertDimensionVersion(input: FinancialDimensionVersionInput): void {
  const report = evaluateDimensionVersion(input);
  if (report.blocking.length === 0) return;
  refuseDimensionRule(report.blocking[0], {
    scope: report.scope,
    versionNumber: report.versionNumber,
    blocking: report.blocking,
    warnings: report.warnings,
  });
}

/* ------------------------------------------------------------------------------------------------
 * A DRAFT WRITE's payload: hierarchy (409), shape (400), then the ladder it will persist
 * ---------------------------------------------------------------------------------------------- */

/** The payload a write will persist, normalized — the shape the repository materialises into rows. */
export interface FinancialDimensionPayloadWrite {
  levelCeiling: number;
  notes: string | null;
  levels: readonly FinancialDimensionLevelWriteInput[];
}

/**
 * §5.4's ladder hierarchy AS A DRAFT WRITE STATES IT — the same three rules `checkHierarchy` applies to stored
 * rows, translated to the wire's ordinals: one hierarchy per level, a parent that EXISTS in the same payload,
 * and a parent that sits strictly above its child.
 *
 * IT IS SEPARATE FROM `checkHierarchy` BECAUSE THE INPUT IS DIFFERENT, not because the rule is: a write states
 * `parentOrdinal`, a stored row carries `parentLevelId`. Both are refused with the SAME code, so a client cannot
 * tell which side of the boundary it hit — and does not need to.
 */
export function checkWriteHierarchy(
  levels: readonly FinancialDimensionLevelWriteInput[]
): FinancialDimensionViolation[] {
  const blocking: FinancialDimensionViolation[] = [];
  const ordinals = new Set(levels.map((level) => level.ordinal));

  for (const level of levels) {
    const parentOrdinal = level.parentOrdinal ?? null;
    if (parentOrdinal !== null && level.selfHierarchical === true) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" declares a parent ordinal AND is self-hierarchical; §5.4 allows one or the other, never both.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    if (parentOrdinal === null) continue;
    if (parentOrdinal === level.ordinal) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" names its own ordinal ${level.ordinal} as its parent.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    if (!ordinals.has(parentOrdinal)) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" names parent ordinal ${parentOrdinal}, which no level in this payload states.`,
          { levelCode: level.code }
        )
      );
      continue;
    }
    if (parentOrdinal > level.ordinal) {
      blocking.push(
        violation(
          FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT,
          `Level "${level.code}" sits at ordinal ${level.ordinal} but names parent ordinal ${parentOrdinal}; a chain between levels runs downward.`,
          { levelCode: level.code }
        )
      );
    }
  }
  return blocking;
}

/** Trims a stated string and refuses an empty or over-wide one as a SHAPE problem (400). */
function requiredShape(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') invalidDimensionField(field, `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    invalidDimensionField(field, `${field} must be 1..${maxLength} characters.`);
  }
  return trimmed;
}

/** `null` for an absent or empty optional string, refuse otherwise — never a silently dropped value. */
function optionalShape(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalidDimensionField(field, `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLength) {
    invalidDimensionField(field, `${field} may not exceed ${maxLength} characters.`);
  }
  return trimmed;
}

/**
 * The `ANALYTICAL_DIMENSIONS` payload of a DRAFT write, normalized — decision D1 puts the LADDER inside this
 * payload, so this is the one place its shape is decided.
 *
 * WHAT IT REFUSES AS A 400, because the value itself is wrong: a non-integer ceiling, a ceiling outside `0..6`,
 * a note over 500 characters, more than six levels, a missing or over-wide code/title, an unknown `valueKind`,
 * or a `parentOrdinal` that is not an integer or names an impossible rung.
 *
 * WHAT IT DELIBERATELY DOES NOT REFUSE: anything about the SET — contiguity, duplicates, the ceiling against the
 * ladder's depth, a parent that no rung of this payload states. Those are CONFLICTS, reported by `checkLadder`
 * and `checkWriteHierarchy` as 409s, so the two layers never disagree about which kind of refusal a caller gets.
 */
export function assertDimensionPayload(
  input: FinancialDimensionPayloadInput
): FinancialDimensionPayloadWrite {
  const levelCeiling = input.levelCeiling;
  if (
    !Number.isInteger(levelCeiling) ||
    levelCeiling < FINANCIAL_MIN_DIMENSION_LEVEL_CEILING ||
    levelCeiling > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING
  ) {
    invalidDimensionField(
      'levelCeiling',
      `A dimension version's level ceiling must be an integer between ${FINANCIAL_MIN_DIMENSION_LEVEL_CEILING} and ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING}; ${String(levelCeiling)} is not.`
    );
  }

  const stated = input.levels ?? [];
  if (stated.length > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING) {
    invalidDimensionField(
      'levels',
      `A dimension version defines at most ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING} levels.`
    );
  }

  const levels: FinancialDimensionLevelWriteInput[] = stated.map((level, index) => {
    const where = `levels[${index}]`;
    if (
      !Number.isInteger(level.ordinal) ||
      level.ordinal < 1 ||
      level.ordinal > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING
    ) {
      invalidDimensionField(
        `${where}.ordinal`,
        `An ordinal must be an integer between 1 and ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING}.`
      );
    }
    if (!FINANCIAL_DIMENSION_VALUE_KINDS.includes(level.valueKind)) {
      invalidDimensionField(
        `${where}.valueKind`,
        `valueKind must be one of ${FINANCIAL_DIMENSION_VALUE_KINDS.join(', ')}.`
      );
    }
    const parentOrdinal = level.parentOrdinal ?? null;
    if (
      parentOrdinal !== null &&
      (!Number.isInteger(parentOrdinal) ||
        parentOrdinal < 1 ||
        parentOrdinal > FINANCIAL_MAX_DIMENSION_LEVEL_CEILING)
    ) {
      invalidDimensionField(
        `${where}.parentOrdinal`,
        `A parent ordinal must be an integer between 1 and ${FINANCIAL_MAX_DIMENSION_LEVEL_CEILING}.`
      );
    }
    const identity = level.levelIdentityId ?? null;
    if (identity !== null && typeof identity !== 'string') {
      invalidDimensionField(`${where}.levelIdentityId`, 'levelIdentityId must be a UUID or null.');
    }

    return {
      ...(identity === null ? {} : { levelIdentityId: identity }),
      ordinal: level.ordinal,
      code: requiredShape(level.code, `${where}.code`, FINANCIAL_MAX_DIMENSION_LEVEL_CODE_LENGTH),
      title: requiredShape(
        level.title,
        `${where}.title`,
        FINANCIAL_MAX_DIMENSION_LEVEL_TITLE_LENGTH
      ),
      valueKind: level.valueKind,
      ...(parentOrdinal === null ? {} : { parentOrdinal }),
      selfHierarchical: level.selfHierarchical === true,
      isActive: level.isActive !== false,
    };
  });

  return {
    levelCeiling,
    notes: optionalShape(input.notes, 'notes', 500),
    levels,
  };
}
