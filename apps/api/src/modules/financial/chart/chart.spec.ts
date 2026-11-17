import { BadRequestException, ConflictException } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  FINANCIAL_CHART_ERROR,
  FINANCIAL_CHART_ERROR_CODES,
  FINANCIAL_CHART_SCOPE,
  FINANCIAL_MAX_ACCOUNT_CODE_LENGTH,
  FINANCIAL_MAX_ACCOUNT_CODE_PATH_LENGTH,
  FINANCIAL_MAX_ACCOUNT_TIERS,
  assertAccountOperationAllowed,
  assertChartLadder,
  assertChartStructure,
  assertCloneIdentityMapping,
  assertDeactivationAllowed,
  assertDimensionCompatible,
  assertPinWritable,
  assertReparentAllowed,
  assertTierRemovalAllowed,
  buildCodePath,
  checkAccountCode,
  checkAccountPlacement,
  checkAggregateAndPosting,
  checkChartLadder,
  checkCodeUniqueness,
  checkControlAccount,
  checkDimensionPin,
  checkIdentityUniqueness,
  checkNatureInheritance,
  collectDescendants,
  countActiveDescendants,
  countRequiredDimensionRules,
  evaluateChartStructure,
  foldDigitsToAscii,
  isAccountCode,
  ladderCodePathLength,
  normalizeAccountCode,
  orderAccounts,
  orderTiers,
  removedTierOrdinals,
  resolveAccountChain,
  tierAt,
} from './chart';
import type {
  FinancialChartAccountInput,
  FinancialChartPinInput,
  FinancialChartStructureInput,
  FinancialChartTierInput,
  FinancialChartViolation,
} from './chart';

/**
 * FS-2A — THE CHART OF ACCOUNTS DOMAIN, PROVED WITHOUT A DATABASE.
 *
 * WHAT THIS SPEC IS FOR, AND WHY IT IS LONGER THAN THE FILE IT TESTS
 * ------------------------------------------------------------------
 * Every rule in `chart.ts` is a refusal a user will meet as a Persian sentence, and each one has
 * two ways to be wrong: refusing something legitimate (which blocks real accounting work) or
 * accepting something corrupt (which reaches history). So each rule is tested from BOTH sides —
 * a counter-case that must pass and a case that must be refused — and the counter-cases are the
 * reason the fixtures below look like a real chart (a group, a kol, a moin) rather than like
 * minimal objects.
 *
 * THREE PROPERTIES ARE TESTED STRUCTURALLY RATHER THAN ONE RULE AT A TIME:
 *
 *   1. the vocabulary is COMPLETE — exactly twenty codes, asserted by name, so a code that is
 *      added to the plan and forgotten here fails the suite instead of shipping as a silent gap;
 *   2. the report is DETERMINISTIC — the same version supplied in a different order produces a
 *      byte-identical report, because `validate` and the UI's blocker panel read the same list;
 *   3. the domain is PURE — the source file is read from disk and asserted to import nothing but
 *      `@nestjs/common` (for its two exception classes) and a TYPE-ONLY settings import.
 *
 * No database, no Nest module, no HTTP client and no filesystem access happens in the DOMAIN; the
 * only `readFileSync` in this file is the last test, which reads the domain's own source to prove
 * that sentence.
 */

const TENANT = 'tenant-a';

/** The response body of a refusal, whatever its class — `getResponse()` is the contract. */
function refusal(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (error) {
    if (error instanceof BadRequestException || error instanceof ConflictException) {
      return error.getResponse() as Record<string, unknown>;
    }
    throw error;
  }
  throw new Error('expected the domain to refuse, and it did not');
}

/** The HTTP status of a refusal — the difference between a malformed value and a conflict. */
function refusalStatus(fn: () => unknown): number {
  try {
    fn();
  } catch (error) {
    if (error instanceof BadRequestException || error instanceof ConflictException) {
      return error.getStatus();
    }
    throw error;
  }
  throw new Error('expected the domain to refuse, and it did not');
}

/** The codes of a report's blocking list, in order — the assertion form used throughout. */
function codes(violations: readonly FinancialChartViolation[]): string[] {
  return violations.map((violation) => violation.code);
}

/* ------------------------------------------------------------------------------------------------
 * Fixtures — a chart that is genuinely consistent, and the pin that makes it certifiable
 * ---------------------------------------------------------------------------------------------- */

/**
 * A 1-2-2 ladder: one digit for the group (گروه), three cumulative digits for the kol (کل), five
 * for the moin (معین). Cumulative lengths, not per-segment lengths: tier 3's `codeLength` is 5, and
 * `10101` is five digits long. Posting is possible at tier 2 and 3, impossible at tier 1 — which is
 * what makes `isPostingCapable` a statement the domain can test.
 */
const LADDER: FinancialChartTierInput[] = [
  { id: 'tier-1', ordinal: 1, code: 'G', codeLength: 1, isPostingCapable: false },
  { id: 'tier-2', ordinal: 2, code: 'K', codeLength: 3, isPostingCapable: true },
  { id: 'tier-3', ordinal: 3, code: 'M', codeLength: 5, isPostingCapable: true },
];

function account(
  input: Partial<FinancialChartAccountInput> & {
    stableId: string;
    code: string;
    tierOrdinal: number;
  }
): FinancialChartAccountInput {
  return {
    accountId: `row-${input.stableId}`,
    parentStableId: null,
    nature: 'DEBIT',
    isPosting: false,
    isControl: false,
    isAggregate: false,
    isActive: true,
    requiredDimensionRules: 0,
    ...input,
  };
}

/** گروه داراییها → کل موجودی نقد → معین بانک: aggregate, aggregate, posting leaf. */
const ACCOUNTS: FinancialChartAccountInput[] = [
  account({ stableId: 'acc-group', code: '1', tierOrdinal: 1, isAggregate: true }),
  account({
    stableId: 'acc-kol',
    code: '101',
    tierOrdinal: 2,
    parentStableId: 'acc-group',
    isAggregate: true,
  }),
  account({
    stableId: 'acc-moin',
    code: '10101',
    tierOrdinal: 3,
    parentStableId: 'acc-kol',
    isPosting: true,
  }),
];

/** A dimension version a chart MAY be certified against: same tenant, right scope, payload, PUBLISHED. */
const PUBLISHED_PIN: FinancialChartPinInput = {
  versionId: 'dim-1',
  tenantId: TENANT,
  scope: 'ANALYTICAL_DIMENSIONS',
  status: 'PUBLISHED',
  hasDimensionPayload: true,
};

function chart(over: Partial<FinancialChartStructureInput> = {}): FinancialChartStructureInput {
  return {
    versionNumber: 7,
    tenantId: TENANT,
    tierCount: LADDER.length,
    tiers: LADDER,
    accounts: ACCOUNTS,
    dimensionVersionId: PUBLISHED_PIN.versionId,
    dimensionPin: PUBLISHED_PIN,
    ...over,
  };
}

/** A pin with one attribute replaced — the shape every pin test needs and none should repeat. */
function pin(over: Partial<FinancialChartPinInput> = {}): FinancialChartPinInput {
  return { ...PUBLISHED_PIN, ...over };
}

function byStableId(
  accounts: readonly FinancialChartAccountInput[]
): Map<string, FinancialChartAccountInput> {
  return new Map(accounts.map((row) => [row.stableId, row]));
}

/* ------------------------------------------------------------------------------------------------
 * Two completeness helpers — every refusal is recorded, so the last test can prove none is missing
 * ---------------------------------------------------------------------------------------------- */

const REFUSED_CODES = new Set<string>();

/** Asserts a refusal's CODE and records it for the completeness check at the end of the file. */
function refusalOf(fn: () => unknown, expectedCode: string): Record<string, unknown> {
  const body = refusal(fn);
  expect(body.code).toBe(expectedCode);
  REFUSED_CODES.add(expectedCode);
  return body;
}

/** Asserts a report's blocking codes exactly, and records them all. */
function expectCodes(violations: readonly FinancialChartViolation[], expected: string[]): void {
  expect(codes(violations)).toStrictEqual(expected);
  for (const violation of violations) REFUSED_CODES.add(violation.code);
}

describe('FS-2A chart — the refusal vocabulary', () => {
  it('is exactly the twenty codes the plan names, in one place', () => {
    expect([...FINANCIAL_CHART_ERROR_CODES]).toStrictEqual([
      'FINANCIAL_CHART_TIER_INVALID',
      'FINANCIAL_CHART_TIER_MISMATCH',
      'FINANCIAL_CHART_CODE_FORMAT',
      'FINANCIAL_CHART_CODE_DUPLICATE',
      'FINANCIAL_CHART_AGGREGATE_CONFLICT',
      'FINANCIAL_CHART_POSTING_NEEDS_LEAF',
      'FINANCIAL_CHART_NATURE_CONFLICT',
      'FINANCIAL_CHART_CONTROL_NEEDS_DIMENSION',
      'FINANCIAL_CHART_CYCLE',
      'FINANCIAL_CHART_HAS_CHILDREN',
      'FINANCIAL_CHART_ACCOUNT_IN_USE',
      'FINANCIAL_CHART_IDENTITY_REQUIRED',
      'FINANCIAL_CHART_ACCOUNT_DUPLICATE',
      'FINANCIAL_CHART_DIMENSION_VERSION_INVALID',
      'FINANCIAL_CHART_DIMENSION_PIN_IMMUTABLE',
      'FINANCIAL_CHART_DIMENSION_VERSION_NOT_PUBLISHED',
      'FINANCIAL_CHART_DIMENSION_PIN_REQUIRED',
      'FINANCIAL_CHART_DIMENSION_VERSION_ARCHIVED',
      'FINANCIAL_CHART_DIMENSION_INCOMPATIBLE',
      'FINANCIAL_CHART_TIER_IN_USE',
    ]);
  });

  it('keeps every code namespaced, and the scope is the one FS-1 declares', () => {
    for (const code of FINANCIAL_CHART_ERROR_CODES) {
      expect(code.startsWith('FINANCIAL_CHART_')).toBe(true);
      // Nothing from FS-2B may appear here: `FINANCIAL_DIMENSION_*` codes belong to the rule
      // matrix's own phase, and a chart-side file minting one would blur the boundary the plan
      // draws between §4.3 and §5.4.
      expect(code.includes('FINANCIAL_DIMENSION')).toBe(false);
    }
    expect(new Set(FINANCIAL_CHART_ERROR_CODES).size).toBe(FINANCIAL_CHART_ERROR_CODES.length);
    expect(FINANCIAL_CHART_SCOPE).toBe('CHART_OF_ACCOUNTS');
  });
});

describe('FS-2A chart — codes are digits, normalised and never repaired', () => {
  it('folds Persian and Arabic-Indic digits to ASCII', () => {
    // The literal glyphs, on purpose: this is the assertion that would fail if the file's encoding
    // were ever mangled, and §7.6's "accepted in either form and normalised" is the rule it guards.
    expect(foldDigitsToAscii('۱۱۰۱')).toBe('1101');
    expect(foldDigitsToAscii('١١٠١')).toBe('1101');
    expect(foldDigitsToAscii('1۱۰1')).toBe('1101');
    expect(foldDigitsToAscii('1101')).toBe('1101');
    expect(normalizeAccountCode('۱۱۰۱')).toBe('1101');
    expect(normalizeAccountCode('١١٠١')).toBe('1101');
  });

  it('is idempotent, so a code read back from the column normalises to itself', () => {
    const stored = normalizeAccountCode('۱۰۱۰۱');
    expect(stored).toBe('10101');
    expect(normalizeAccountCode(stored)).toBe(stored);
  });

  it('refuses anything that is not a digit, rather than dropping it (400, CODE_FORMAT)', () => {
    for (const value of ['1101a', '1101 ', ' 1101', '11-01', '1101.', '۱۱۰۱a']) {
      const body = refusalOf(() => normalizeAccountCode(value), FINANCIAL_CHART_ERROR.CODE_FORMAT);
      expect(body.statusCode).toBe(400);
      expect(refusalStatus(() => normalizeAccountCode(value))).toBe(400);
    }
  });

  it('refuses an empty or non-string value, which no request body can turn into a code', () => {
    refusalOf(() => normalizeAccountCode(''), FINANCIAL_CHART_ERROR.CODE_FORMAT);
    refusalOf(() => normalizeAccountCode(undefined), FINANCIAL_CHART_ERROR.CODE_FORMAT);
    refusalOf(() => normalizeAccountCode(null), FINANCIAL_CHART_ERROR.CODE_FORMAT);
    refusalOf(() => normalizeAccountCode(1101), FINANCIAL_CHART_ERROR.CODE_FORMAT);
  });

  it('accepts exactly the column width and refuses one more (the boundary)', () => {
    const widest = '1'.repeat(FINANCIAL_MAX_ACCOUNT_CODE_LENGTH);
    expect(normalizeAccountCode(widest)).toBe(widest);
    expect(isAccountCode(widest)).toBe(true);
    refusalOf(() => normalizeAccountCode(`${widest}1`), FINANCIAL_CHART_ERROR.CODE_FORMAT);
    expect(isAccountCode(`${widest}1`)).toBe(false);
  });

  it('names the field it refused, so the client can point at the input', () => {
    const body = refusalOf(
      () => normalizeAccountCode('1101x', 'accountCode'),
      FINANCIAL_CHART_ERROR.CODE_FORMAT
    );
    expect(body.field).toBe('accountCode');
    expect(
      refusalOf(() => normalizeAccountCode('1101x'), FINANCIAL_CHART_ERROR.CODE_FORMAT).field
    ).toBe('code');
  });

  it('answers the predicate for values that are not strings at all', () => {
    expect(isAccountCode('1101')).toBe(true);
    expect(isAccountCode('۱۱۰۱')).toBe(true);
    expect(isAccountCode('')).toBe(false);
    expect(isAccountCode('1a')).toBe(false);
    expect(isAccountCode(undefined)).toBe(false);
    expect(isAccountCode(1101)).toBe(false);
  });

  it('builds the materialised path with a trailing dot, and nothing from an empty chain', () => {
    expect(buildCodePath(['1', '101', '10101'])).toBe('1.101.10101.');
    expect(buildCodePath([])).toBe('');
    expect(buildCodePath(['1'])).toBe('1.');
  });
});

describe('FS-2A chart — the ladder (§4.3 row 1)', () => {
  const ladderOf = (
    lengths: number[],
    over: Partial<FinancialChartTierInput> = {}
  ): FinancialChartTierInput[] =>
    lengths.map((codeLength, index) => ({
      id: `tier-${index + 1}`,
      ordinal: index + 1,
      code: `T${index + 1}`,
      codeLength,
      isPostingCapable: true,
      ...over,
    }));

  it('accepts a real 1-2-2 ladder, the single-rung ladder, and the six-rung ceiling', () => {
    expect(checkChartLadder(LADDER)).toStrictEqual([]);
    expect(checkChartLadder(ladderOf([4]))).toStrictEqual([]);
    expect(checkChartLadder(ladderOf([1, 2, 3, 4, 5, 6]))).toStrictEqual([]);
    expect(checkChartLadder(LADDER, LADDER.length)).toStrictEqual([]);
  });

  it('refuses an empty ladder and one rung deeper than the product allows', () => {
    expectCodes(checkChartLadder([]), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expectCodes(checkChartLadder(ladderOf([1, 2, 3, 4, 5, 6, 7])), [
      FINANCIAL_CHART_ERROR.TIER_INVALID,
    ]);
    expect(FINANCIAL_MAX_ACCOUNT_TIERS).toBe(6);
  });

  it('refuses ordinals that do not run 1..n without a gap', () => {
    const gap = ladderOf([1, 2, 3]).map((tier, index) =>
      index === 1 ? { ...tier, ordinal: 3 } : tier
    );
    expectCodes(checkChartLadder(gap), [FINANCIAL_CHART_ERROR.TIER_INVALID]);

    const duplicate = ladderOf([1, 2, 3]).map((tier, index) =>
      index === 2 ? { ...tier, ordinal: 1 } : tier
    );
    // Ordinals 1,2,1 sort to 1,1,2 (stable, so the third rung keeps its width of 3): two slots
    // disagree with their position, AND the reordering leaves 1,3,2 — which no longer increases.
    // Three violations, all true, all the ladder's own code.
    expectCodes(checkChartLadder(duplicate), [
      FINANCIAL_CHART_ERROR.TIER_INVALID,
      FINANCIAL_CHART_ERROR.TIER_INVALID,
      FINANCIAL_CHART_ERROR.TIER_INVALID,
    ]);

    const fromZero = ladderOf([1, 2, 3]).map((tier, index) =>
      index === 0 ? { ...tier, ordinal: 0 } : tier
    );
    expectCodes(checkChartLadder(fromZero), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
  });

  it('refuses code lengths that do not strictly increase', () => {
    expectCodes(checkChartLadder(ladderOf([1, 3, 3])), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expectCodes(checkChartLadder(ladderOf([1, 5, 3])), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
  });

  it('refuses code lengths no account code could satisfy', () => {
    expectCodes(checkChartLadder(ladderOf([0, 3])), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expectCodes(checkChartLadder(ladderOf([1, 33])), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expectCodes(checkChartLadder(ladderOf([1, 2, 2.5])), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
  });

  it('refuses a tier code that is empty, too long, or reused inside the ladder', () => {
    const empty = ladderOf([1, 2]).map((tier, index) =>
      index === 1 ? { ...tier, code: '' } : tier
    );
    expectCodes(checkChartLadder(empty), [FINANCIAL_CHART_ERROR.TIER_INVALID]);

    const tooLong = ladderOf([1, 2]).map((tier, index) =>
      index === 1 ? { ...tier, code: 'K'.repeat(33) } : tier
    );
    expectCodes(checkChartLadder(tooLong), [FINANCIAL_CHART_ERROR.TIER_INVALID]);

    const reused = ladderOf([1, 2]).map((tier) => ({ ...tier, code: 'K' }));
    expectCodes(checkChartLadder(reused), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
  });

  it('holds the payload to the ladder it describes (tierCount)', () => {
    expectCodes(checkChartLadder(LADDER, 2), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expectCodes(checkChartLadder(LADDER, 4), [FINANCIAL_CHART_ERROR.TIER_INVALID]);
    expect(checkChartLadder(LADDER, 3)).toStrictEqual([]);
    // A ladder can be evaluated without its payload — `tierCount` is optional, not guessed.
    expect(checkChartLadder(LADDER)).toStrictEqual([]);
  });

  it('reports the deepest path, and proves the widest legal ladder still fits the column', () => {
    // 1 + 101 + 10101 = 9 digits, two dots between them, one trailing dot.
    expect(ladderCodePathLength(LADDER)).toBe(12);
    expect(ladderCodePathLength([])).toBe(0);

    const widest = ladderOf([27, 28, 29, 30, 31, 32]);
    expect(checkChartLadder(widest)).toStrictEqual([]);
    // THIS is why no `code_path` refusal exists: six strictly increasing widths of at most 32 digits
    // reach 177 digits plus 6 dots = 183 characters, and the column holds 255.
    expect(ladderCodePathLength(widest)).toBe(183);
    expect(ladderCodePathLength(widest)).toBeLessThanOrEqual(
      FINANCIAL_MAX_ACCOUNT_CODE_PATH_LENGTH
    );
  });

  it('refuses the ladder as a 409 that carries the whole blocking list', () => {
    const body = refusalOf(
      () => assertChartLadder(ladderOf([1, 3, 3])),
      FINANCIAL_CHART_ERROR.TIER_INVALID
    );
    expect(body.statusCode).toBe(409);
    expect(body.scope).toBe(FINANCIAL_CHART_SCOPE);
    expect(Array.isArray(body.blocking)).toBe(true);
    expect((body.blocking as FinancialChartViolation[]).length).toBe(1);
    REFUSED_CODES.add(FINANCIAL_CHART_ERROR.TIER_INVALID);
  });

  it('does not refuse a ladder that is merely unusual (1-2-4-6-8, the reviewer’s own example)', () => {
    expect(checkChartLadder(ladderOf([1, 3, 7, 13, 21]))).toStrictEqual([]);
  });

  it('orders the ladder by ordinal and finds a rung by ordinal', () => {
    const shuffled = [LADDER[2], LADDER[0], LADDER[1]];
    expect(orderTiers(shuffled).map((tier) => tier.ordinal)).toStrictEqual([1, 2, 3]);
    expect(tierAt(LADDER, 2)?.code).toBe('K');
    expect(tierAt(LADDER, 4)).toBeNull();
  });
});

describe('FS-2A chart — an account’s place in the tree (§4.3 row 2)', () => {
  const placement = (
    target: FinancialChartAccountInput,
    ladder: FinancialChartTierInput[] = LADDER,
    accounts: FinancialChartAccountInput[] = ACCOUNTS
  ) => {
    const lookup = byStableId(accounts);
    const parent =
      target.parentStableId === null ? null : (lookup.get(target.parentStableId) ?? null);
    return checkAccountPlacement({ account: target, ladder, parent, parentFound: parent !== null });
  };

  it('accepts the group, the kol and the moin of a consistent tree', () => {
    for (const target of ACCOUNTS) {
      expect(placement(target)).toStrictEqual([]);
    }
  });

  it('refuses a tier the ladder does not have', () => {
    const target = account({ stableId: 'acc-x', code: '1010101', tierOrdinal: 4 });
    expectCodes(placement(target), [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
  });

  it('refuses a tier-1 account that claims a parent', () => {
    const target = account({
      stableId: 'acc-x',
      code: '2',
      tierOrdinal: 1,
      parentStableId: 'acc-group',
      isAggregate: true,
    });
    expectCodes(placement(target), [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
  });

  it('refuses an account below tier 1 that has no parent', () => {
    const target = account({ stableId: 'acc-x', code: '102', tierOrdinal: 2 });
    expectCodes(placement(target), [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
  });

  it('refuses a parent that is not an account of this version', () => {
    const target = account({
      stableId: 'acc-x',
      code: '102',
      tierOrdinal: 2,
      parentStableId: 'acc-from-another-version',
    });
    expectCodes(placement(target), [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
  });

  it('refuses a parent that sits at the wrong tier — the tier is derived, never chosen', () => {
    const target = account({
      stableId: 'acc-x',
      code: '10102',
      tierOrdinal: 3,
      parentStableId: 'acc-group',
    });
    const violations = placement(target);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
    expect(violations[0].stableId).toBe('acc-x');
  });

  it('refuses posting at a tier the ladder says cannot post', () => {
    const target = account({
      stableId: 'acc-x',
      code: '2',
      tierOrdinal: 1,
      isPosting: true,
      isAggregate: false,
    });
    const violations = placement(target);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.TIER_MISMATCH]);
    expect(violations[0].levelCode).toBe('G');
  });

  it('accepts posting at a tier the ladder says can post', () => {
    const target = account({
      stableId: 'acc-x',
      code: '102',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
      isPosting: true,
    });
    expect(placement(target)).toStrictEqual([]);
  });
});

describe('FS-2A chart — the code itself (§4.3 row 3)', () => {
  const codeOf = (target: FinancialChartAccountInput, parentCode: string | null = null) =>
    checkAccountCode({
      account: target,
      tier: tierAt(LADDER, target.tierOrdinal) as FinancialChartTierInput,
      parentCode,
    });

  it('accepts codes whose length equals the tier and whose prefix is the parent’s', () => {
    expect(codeOf(ACCOUNTS[0])).toStrictEqual([]);
    expect(codeOf(ACCOUNTS[1], '1')).toStrictEqual([]);
    expect(codeOf(ACCOUNTS[2], '101')).toStrictEqual([]);
  });

  it('refuses a code whose length is not its tier’s codeLength', () => {
    const short = account({ stableId: 'acc-x', code: '10', tierOrdinal: 2 });
    const long = account({ stableId: 'acc-y', code: '1010', tierOrdinal: 2 });
    expectCodes(codeOf(short), [FINANCIAL_CHART_ERROR.CODE_FORMAT]);
    expectCodes(codeOf(long), [FINANCIAL_CHART_ERROR.CODE_FORMAT]);
  });

  it('refuses a code that does not begin with its parent’s code', () => {
    const stranger = account({ stableId: 'acc-x', code: '201', tierOrdinal: 2 });
    const violations = codeOf(stranger, '1');
    expectCodes(violations, [FINANCIAL_CHART_ERROR.CODE_FORMAT]);
    expect(violations[0].stableId).toBe('acc-x');
  });

  it('refuses a stored value that is not a digit string', () => {
    const stored = account({ stableId: 'acc-x', code: '10a', tierOrdinal: 2 });
    expectCodes(codeOf(stored, '1'), [FINANCIAL_CHART_ERROR.CODE_FORMAT]);
  });

  it('stops at the first refusal: a non-code is not then measured against its tier', () => {
    const nonsense = account({ stableId: 'acc-x', code: 'x', tierOrdinal: 3 });
    expect(codeOf(nonsense, '101')).toHaveLength(1);
  });
});

describe('FS-2A chart — one code and one identity per version (§4.3 rows 4 and 13)', () => {
  it('accepts distinct codes and distinct identities', () => {
    expect(checkCodeUniqueness(ACCOUNTS)).toStrictEqual([]);
    expect(checkIdentityUniqueness(ACCOUNTS)).toStrictEqual([]);
  });

  it('refuses a code used twice, once per duplicated code rather than once per account', () => {
    const collision = [
      ...ACCOUNTS,
      account({ stableId: 'acc-twin', code: '101', tierOrdinal: 2, parentStableId: 'acc-group' }),
    ];
    const violations = checkCodeUniqueness(collision);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.CODE_DUPLICATE]);
    // The first carrier in reporting order (code, then stableId) is named, deterministically.
    expect(violations[0].stableId).toBe('acc-kol');
  });

  it('refuses the same identity appearing twice in one version', () => {
    const twice = [
      ...ACCOUNTS,
      account({ stableId: 'acc-moin', code: '10102', tierOrdinal: 3, parentStableId: 'acc-kol' }),
    ];
    const violations = checkIdentityUniqueness(twice);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.ACCOUNT_DUPLICATE]);
    expect(violations[0].stableId).toBe('acc-moin');
  });

  it('orders accounts by code, then identity — the order every report relies on', () => {
    expect(
      orderAccounts([ACCOUNTS[2], ACCOUNTS[0], ACCOUNTS[1]]).map((row) => row.code)
    ).toStrictEqual(['1', '101', '10101']);
  });
});

describe('FS-2A chart — aggregate and posting (§4.3 rows 5 and 6)', () => {
  it('accepts an aggregate header and a posting leaf', () => {
    const header = account({ stableId: 'acc-h', code: '1', tierOrdinal: 1, isAggregate: true });
    const leaf = account({ stableId: 'acc-l', code: '10101', tierOrdinal: 3, isPosting: true });
    expect(checkAggregateAndPosting(header, 1)).toStrictEqual([]);
    expect(checkAggregateAndPosting(leaf, 0)).toStrictEqual([]);
  });

  it('refuses a header with children that does not call itself aggregate', () => {
    const header = account({ stableId: 'acc-h', code: '1', tierOrdinal: 1 });
    const violations = checkAggregateAndPosting(header, 2);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT]);
    expect(violations[0].stableId).toBe('acc-h');
  });

  it('refuses an account that is both aggregate and posting', () => {
    const confused = account({
      stableId: 'acc-c',
      code: '1',
      tierOrdinal: 1,
      isAggregate: true,
      isPosting: true,
    });
    expectCodes(checkAggregateAndPosting(confused, 0), [FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT]);
  });

  it('refuses posting on a non-leaf, and says both things when both are true', () => {
    const parentThatPosts = account({
      stableId: 'acc-p',
      code: '101',
      tierOrdinal: 2,
      isPosting: true,
    });
    // Not aggregate AND posting-with-children: two facts, two codes, in the documented order.
    expectCodes(checkAggregateAndPosting(parentThatPosts, 1), [
      FINANCIAL_CHART_ERROR.AGGREGATE_CONFLICT,
      FINANCIAL_CHART_ERROR.POSTING_NEEDS_LEAF,
    ]);
  });

  it('allows an aggregate leaf, because accounts are created top-down', () => {
    const draftHeader = account({
      stableId: 'acc-h',
      code: '1',
      tierOrdinal: 1,
      isAggregate: true,
    });
    expect(checkAggregateAndPosting(draftHeader, 0)).toStrictEqual([]);
  });
});

describe('FS-2A chart — nature is inherited (§4.3 row 7)', () => {
  it('accepts an account whose nature matches its tier-1 ancestor', () => {
    for (const target of ACCOUNTS) {
      expect(checkNatureInheritance({ account: target, rootNature: 'DEBIT' })).toStrictEqual([]);
    }
  });

  it('refuses an override below tier 1', () => {
    const override = account({
      stableId: 'acc-x',
      code: '102',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
      nature: 'CREDIT',
    });
    const violations = checkNatureInheritance({ account: override, rootNature: 'DEBIT' });
    expectCodes(violations, [FINANCIAL_CHART_ERROR.NATURE_CONFLICT]);
    expect(violations[0].stableId).toBe('acc-x');
  });

  it('treats tier 1 as the authority: it cannot conflict with itself', () => {
    expect(checkNatureInheritance({ account: ACCOUNTS[0], rootNature: 'CREDIT' })).toStrictEqual(
      []
    );
    const creditRoot = account({
      stableId: 'acc-group',
      code: '1',
      tierOrdinal: 1,
      nature: 'CREDIT',
      isAggregate: true,
    });
    expect(checkNatureInheritance({ account: creditRoot, rootNature: 'CREDIT' })).toStrictEqual([]);
  });

  it('says nothing when the ancestry cannot be resolved — the link is reported elsewhere', () => {
    const orphan = account({
      stableId: 'acc-x',
      code: '102',
      tierOrdinal: 2,
      parentStableId: 'missing',
      nature: 'CREDIT',
    });
    expect(checkNatureInheritance({ account: orphan, rootNature: null })).toStrictEqual([]);
  });
});

describe('FS-2A chart — the control-account obligation (§4.3 row 8)', () => {
  it('refuses a control account with no mandatory detailed dimension', () => {
    const control = account({ stableId: 'acc-c', code: '101', tierOrdinal: 2, isControl: true });
    const violations = checkControlAccount(control);
    expectCodes(violations, [FINANCIAL_CHART_ERROR.CONTROL_NEEDS_DIMENSION]);
    // The matrix EXISTS now (FS-2B / T3), but no route writes a rule (D1 and D5) — so a tenant with
    // no REQUIRED rules still meets this refusal on EVERY control account.
    expect(violations[0].stableId).toBe('acc-c');
  });

  it('accepts a control account that carries one REQUIRED rule', () => {
    const control = account({
      stableId: 'acc-c',
      code: '101',
      tierOrdinal: 2,
      isControl: true,
      requiredDimensionRules: 1,
    });
    expect(checkControlAccount(control)).toStrictEqual([]);
  });

  it('asks nothing of an account that is not a control account', () => {
    expect(checkControlAccount(ACCOUNTS[2])).toStrictEqual([]);
  });

  it('counts only the rules that are REQUIRED', () => {
    expect(
      countRequiredDimensionRules([
        { requirement: 'REQUIRED' },
        { requirement: 'OPTIONAL' },
        { requirement: 'FORBIDDEN' },
      ])
    ).toBe(1);
    expect(countRequiredDimensionRules([])).toBe(0);
  });
});

describe('FS-2A chart — walking the tree', () => {
  it('collects every descendant, and never the account itself', () => {
    expect([...collectDescendants(ACCOUNTS, 'acc-group')].sort()).toStrictEqual([
      'acc-kol',
      'acc-moin',
    ]);
    expect(collectDescendants(ACCOUNTS, 'acc-moin').size).toBe(0);
    expect(collectDescendants([], 'acc-group').size).toBe(0);
  });

  it('counts ACTIVE descendants only, because deactivation must not strand live accounts', () => {
    expect(countActiveDescendants(ACCOUNTS, 'acc-group')).toBe(2);
    const withInactiveLeaf = ACCOUNTS.map((row) =>
      row.stableId === 'acc-moin' ? { ...row, isActive: false } : row
    );
    expect(countActiveDescendants(withInactiveLeaf, 'acc-group')).toBe(1);
    const allInactive = ACCOUNTS.map((row) => ({ ...row, isActive: false }));
    expect(countActiveDescendants(allInactive, 'acc-group')).toBe(0);
  });

  it('resolves the chain root-first, with the nature the root states', () => {
    const chain = resolveAccountChain(byStableId(ACCOUNTS), ACCOUNTS[2]);
    expect(chain).toStrictEqual({
      codes: ['1', '101', '10101'],
      rootNature: 'DEBIT',
      resolved: true,
    });
    expect(buildCodePath(chain.codes)).toBe('1.101.10101.');
  });

  it('reports an unresolvable chain instead of guessing', () => {
    const orphan = { ...ACCOUNTS[2], parentStableId: 'missing' };
    const chain = resolveAccountChain(byStableId([...ACCOUNTS, orphan]), orphan);
    expect(chain.resolved).toBe(false);
    expect(chain.rootNature).toBeNull();
  });

  it('survives a cycle in stored data rather than looping forever', () => {
    const a = account({ stableId: 'a', code: '1', tierOrdinal: 1, parentStableId: 'b' });
    const b = account({ stableId: 'b', code: '101', tierOrdinal: 2, parentStableId: 'a' });
    expect(resolveAccountChain(byStableId([a, b]), a).resolved).toBe(false);
    expect([...collectDescendants([a, b], 'a')].sort()).toStrictEqual(['a', 'b']);
  });
});

describe('FS-2A chart — reparenting may not build a loop or cross tiers (§4.3 row 9)', () => {
  const descendantsOf = (stableId: string) => collectDescendants(ACCOUNTS, stableId);

  it('allows a move that keeps the tree a tree', () => {
    const secondKol = account({
      stableId: 'acc-kol-2',
      code: '102',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
      isAggregate: true,
    });
    const accounts = [...ACCOUNTS, secondKol];
    expect(() =>
      assertReparentAllowed({
        stableId: 'acc-moin',
        tierOrdinal: 3,
        nextParentStableId: 'acc-kol-2',
        nextParentTierOrdinal: 2,
        descendants: collectDescendants(accounts, 'acc-moin'),
      })
    ).not.toThrow();
  });

  it('refuses an account as its own parent', () => {
    refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-kol',
          tierOrdinal: 2,
          nextParentStableId: 'acc-kol',
          nextParentTierOrdinal: 2,
          descendants: descendantsOf('acc-kol'),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
  });

  it('refuses a parent that sits below the account', () => {
    // acc-moin is a DESCENDANT of acc-kol: re-parenting kol under its own child closes a loop. The
    // descendant branch is the one under test here, so the account itself is not tier 1.
    const body = refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-kol',
          tierOrdinal: 2,
          nextParentStableId: 'acc-moin',
          nextParentTierOrdinal: 3,
          descendants: descendantsOf('acc-kol'),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
    expect(body.statusCode).toBe(409);
    expect(String(body.message)).toContain('acc-moin');
  });

  it('refuses a move that crosses tiers, in both directions', () => {
    // A tier-3 account dragged under a tier-1 account.
    refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-moin',
          tierOrdinal: 3,
          nextParentStableId: 'acc-group',
          nextParentTierOrdinal: 1,
          descendants: new Set(),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
    // A tier-2 account pushed to a tier-2 parent (its own depth, not depth - 1).
    refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-kol',
          tierOrdinal: 2,
          nextParentStableId: 'acc-kol-2',
          nextParentTierOrdinal: 2,
          descendants: new Set(),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
  });

  it('refuses giving a tier-1 account a parent, and moving a deeper account to the root', () => {
    refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-group',
          tierOrdinal: 1,
          nextParentStableId: 'acc-kol',
          nextParentTierOrdinal: 2,
          descendants: descendantsOf('acc-group'),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
    refusalOf(
      () =>
        assertReparentAllowed({
          stableId: 'acc-kol',
          tierOrdinal: 2,
          nextParentStableId: null,
          nextParentTierOrdinal: null,
          descendants: descendantsOf('acc-kol'),
        }),
      FINANCIAL_CHART_ERROR.CYCLE
    );
  });
});

describe('FS-2A chart — deactivation, and an identity history already uses (§4.3 rows 10 and 11)', () => {
  it('allows deactivating a leaf, and a header whose descendants are all inactive', () => {
    expect(() =>
      assertDeactivationAllowed({ stableId: 'acc-moin', activeDescendantCount: 0 })
    ).not.toThrow();
    expect(() =>
      assertDeactivationAllowed({ stableId: 'acc-group', activeDescendantCount: 0 })
    ).not.toThrow();
  });

  it('refuses deactivating an account that still has active descendants', () => {
    const active = countActiveDescendants(ACCOUNTS, 'acc-group');
    const body = refusalOf(
      () => assertDeactivationAllowed({ stableId: 'acc-group', activeDescendantCount: active }),
      FINANCIAL_CHART_ERROR.HAS_CHILDREN
    );
    expect(body.statusCode).toBe(409);
    expect(body.stableId).toBe('acc-group');
    expect(body.activeDescendantCount).toBe(2);
  });

  it('allows deactivation of an account history already uses, and only that', () => {
    expect(() =>
      assertAccountOperationAllowed({
        stableId: 'acc-moin',
        operation: 'DEACTIVATE',
        postedEntryCount: 12,
      })
    ).not.toThrow();
  });

  it('refuses re-pointing an identity that posted ledger rows exist for', () => {
    const body = refusalOf(
      () =>
        assertAccountOperationAllowed({
          stableId: 'acc-moin',
          operation: 'REPOINT',
          postedEntryCount: 2,
        }),
      FINANCIAL_CHART_ERROR.ACCOUNT_IN_USE
    );
    expect(body.operation).toBe('REPOINT');
    expect(body.postedEntryCount).toBe(2);
  });

  it('allows re-pointing an identity no posting has ever referenced', () => {
    expect(() =>
      assertAccountOperationAllowed({
        stableId: 'acc-moin',
        operation: 'REPOINT',
        postedEntryCount: 0,
      })
    ).not.toThrow();
  });
});

describe('FS-2A chart — a clone maps onto existing identities (§4.3 row 12)', () => {
  const source = ACCOUNTS.map((row) => row.stableId);

  it('accepts a clone that carries every identity over and mints none', () => {
    expect(() =>
      assertCloneIdentityMapping({
        sourceStableIds: source,
        clonedStableIds: [...source],
        mintedIdentityCount: 0,
      })
    ).not.toThrow();
    // An empty source clones into an empty clone — the first chart version of a tenant.
    expect(() =>
      assertCloneIdentityMapping({
        sourceStableIds: [],
        clonedStableIds: [],
        mintedIdentityCount: 0,
      })
    ).not.toThrow();
  });

  it('refuses a clone that minted an identity', () => {
    const body = refusalOf(
      () =>
        assertCloneIdentityMapping({
          sourceStableIds: source,
          clonedStableIds: [...source, 'brand-new'],
          mintedIdentityCount: 1,
        }),
      FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED
    );
    expect(body.statusCode).toBe(409);
    expect(body.mintedIdentityCount).toBe(1);
  });

  it('refuses a clone that dropped an account of the source', () => {
    const body = refusalOf(
      () =>
        assertCloneIdentityMapping({
          sourceStableIds: source,
          clonedStableIds: ['acc-group', 'acc-kol'],
          mintedIdentityCount: 0,
        }),
      FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED
    );
    expect(body.stableId).toBe('acc-moin');
  });

  it('refuses a clone that holds an account the source never had', () => {
    const body = refusalOf(
      () =>
        assertCloneIdentityMapping({
          sourceStableIds: source,
          clonedStableIds: ['acc-group', 'acc-kol', 'acc-moin', 'acc-ghost'],
          mintedIdentityCount: 0,
        }),
      FINANCIAL_CHART_ERROR.IDENTITY_REQUIRED
    );
    expect(body.stableId).toBe('acc-ghost');
  });
});

describe('FS-2A chart — a tier is removed only when nothing references it (§4.4.1)', () => {
  it('names the ordinals a new ladder drops', () => {
    expect(removedTierOrdinals(LADDER, [{ ordinal: 1 }, { ordinal: 2 }])).toStrictEqual([3]);
    expect(removedTierOrdinals(LADDER, LADDER)).toStrictEqual([]);
    expect(removedTierOrdinals(LADDER, [])).toStrictEqual([1, 2, 3]);
  });

  it('allows retiring a rung no account sits on', () => {
    const shorten = [LADDER[0], LADDER[1]];
    expect(() =>
      assertTierRemovalAllowed({ current: LADDER, next: shorten, ordinalsInUse: [1, 2] })
    ).not.toThrow();
  });

  it('refuses retiring a rung that still holds accounts', () => {
    const body = refusalOf(
      () =>
        assertTierRemovalAllowed({
          current: LADDER,
          next: [LADDER[0], LADDER[1]],
          ordinalsInUse: [1, 2, 3],
        }),
      FINANCIAL_CHART_ERROR.TIER_IN_USE
    );
    expect(body.ordinal).toBe(3);
    expect(body.levelCode).toBe('M');
  });
});

describe('FS-2A chart — the pin (§4.3 rows 14–16, §4.4.2, §5.8)', () => {
  const check = (over: {
    dimensionVersionId?: string | null;
    dimensionPin?: FinancialChartPinInput | null;
  }) =>
    checkDimensionPin({
      tenantId: TENANT,
      dimensionVersionId: over.dimensionVersionId === undefined ? 'dim-1' : over.dimensionVersionId,
      dimensionPin: over.dimensionPin === undefined ? PUBLISHED_PIN : over.dimensionPin,
    });

  it('refuses a version with no pin — FS-2A’s normal state, and its honest acceptance fact', () => {
    expectCodes(check({ dimensionVersionId: null, dimensionPin: null }), [
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
    ]);
  });

  it('refuses a stored pin that resolves to nothing, which is a defect rather than a policy', () => {
    expectCodes(check({ dimensionVersionId: 'dim-ghost', dimensionPin: null }), [
      FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
    ]);
  });

  it('refuses another tenant’s version', () => {
    expectCodes(check({ dimensionPin: pin({ tenantId: 'tenant-b' }) }), [
      FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
    ]);
  });

  it('refuses a version of another scope', () => {
    expectCodes(check({ dimensionPin: pin({ scope: 'ENTITY_SETTINGS' }) }), [
      FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
    ]);
  });

  it('refuses a version that carries no dimension payload — there is no structure to freeze', () => {
    expectCodes(check({ dimensionPin: pin({ hasDimensionPayload: false }) }), [
      FINANCIAL_CHART_ERROR.DIMENSION_VERSION_INVALID,
    ]);
  });

  it('refuses an archived pin', () => {
    expectCodes(check({ dimensionPin: pin({ status: 'ARCHIVED' }) }), [
      FINANCIAL_CHART_ERROR.DIMENSION_VERSION_ARCHIVED,
    ]);
  });

  it('refuses a pin that is not PUBLISHED — at validate AND at publish, with the same code', () => {
    for (const status of ['DRAFT', 'VALIDATED'] as const) {
      expectCodes(check({ dimensionPin: pin({ status }) }), [
        FINANCIAL_CHART_ERROR.DIMENSION_VERSION_NOT_PUBLISHED,
      ]);
    }
  });

  it('accepts exactly the pin a chart may be certified against', () => {
    expect(check({})).toStrictEqual([]);
    // And one fact yields one code: the most specific true statement, never a pile of them.
    for (const status of ['DRAFT', 'VALIDATED', 'ARCHIVED'] as const) {
      expect(check({ dimensionPin: pin({ status }) })).toHaveLength(1);
    }
  });

  it('writes the pin inside a draft and never afterwards', () => {
    expect(() =>
      assertPinWritable({
        versionId: 'chart-v1',
        versionStatus: 'DRAFT',
        currentDimensionVersionId: null,
        nextDimensionVersionId: 'dim-1',
      })
    ).not.toThrow();

    const body = refusalOf(
      () =>
        assertPinWritable({
          versionId: 'chart-v1',
          versionStatus: 'PUBLISHED',
          currentDimensionVersionId: 'dim-1',
          nextDimensionVersionId: 'dim-2',
        }),
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_IMMUTABLE
    );
    expect(body.versionStatus).toBe('PUBLISHED');

    // Only DRAFT writes the pin (§4.4.1), so VALIDATED is as immutable as PUBLISHED.
    refusalOf(
      () =>
        assertPinWritable({
          versionId: 'chart-v1',
          versionStatus: 'VALIDATED',
          currentDimensionVersionId: 'dim-1',
          nextDimensionVersionId: 'dim-2',
        }),
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_IMMUTABLE
    );

    // Writing the SAME value is not a re-pin; dropping it IS one.
    expect(() =>
      assertPinWritable({
        versionId: 'chart-v1',
        versionStatus: 'PUBLISHED',
        currentDimensionVersionId: 'dim-1',
        nextDimensionVersionId: 'dim-1',
      })
    ).not.toThrow();
    refusalOf(
      () =>
        assertPinWritable({
          versionId: 'chart-v1',
          versionStatus: 'ARCHIVED',
          currentDimensionVersionId: 'dim-1',
          nextDimensionVersionId: null,
        }),
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_IMMUTABLE
    );
  });

  it('re-pins a clone only onto a version that still holds every referenced level (§4.7 step 2)', () => {
    expect(() =>
      assertDimensionCompatible({
        dimensionVersionId: 'dim-2',
        referencedLevelIdentityIds: ['level-1', 'level-2'],
        availableLevelIdentityIds: ['level-1', 'level-2', 'level-3'],
      })
    ).not.toThrow();

    const body = refusalOf(
      () =>
        assertDimensionCompatible({
          dimensionVersionId: 'dim-2',
          referencedLevelIdentityIds: ['level-2', 'level-1', 'level-2'],
          availableLevelIdentityIds: ['level-1'],
        }),
      FINANCIAL_CHART_ERROR.DIMENSION_INCOMPATIBLE
    );
    // Deduplicated and sorted, so the client renders one sentence and the list is stable.
    expect(body.missingLevelIdentityIds).toStrictEqual(['level-2']);

    // A chart with no rules references no level, so every pin is compatible with it.
    expect(() =>
      assertDimensionCompatible({
        dimensionVersionId: 'dim-2',
        referencedLevelIdentityIds: [],
        availableLevelIdentityIds: [],
      })
    ).not.toThrow();
  });
});

describe('FS-2A chart — the structural report (§6.1)', () => {
  it('reports a consistent, certifiable chart as empty — the counter-case for every rule', () => {
    expect(evaluateChartStructure(chart())).toStrictEqual({
      scope: FINANCIAL_CHART_SCOPE,
      versionNumber: 7,
      blocking: [],
      warnings: [],
    });
  });

  it('reports an FS-2A draft as exactly one blocker: the missing pin', () => {
    const report = evaluateChartStructure(chart({ dimensionVersionId: null, dimensionPin: null }));
    expectCodes(report.blocking, [FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED]);
    expect(report.warnings).toStrictEqual([]);
    expect(report.versionNumber).toBe(7);
    expect(report.scope).toBe(FINANCIAL_CHART_SCOPE);
  });

  it('is deterministic: the same version supplied in another order is another-equal report', () => {
    const forward = evaluateChartStructure(chart());
    const reversed = evaluateChartStructure(
      chart({ tiers: [...LADDER].reverse(), accounts: [...ACCOUNTS].reverse() })
    );
    expect(reversed).toStrictEqual(forward);

    // With real violations too — determinism that only holds for an empty list proves nothing.
    const broken = account({
      stableId: 'acc-bad',
      code: '999',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
    });
    const oneWay = evaluateChartStructure(chart({ accounts: [...ACCOUNTS, broken] }));
    const otherWay = evaluateChartStructure(
      chart({ accounts: [broken, ...[...ACCOUNTS].reverse()] })
    );
    expect(otherWay).toStrictEqual(oneWay);
    expect(oneWay.blocking.length).toBeGreaterThan(0);
  });

  it('reports the ladder first, then the accounts by code', () => {
    const broken = account({
      stableId: 'acc-bad',
      code: '999',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
    });
    const report = evaluateChartStructure(chart({ tierCount: 2, accounts: [...ACCOUNTS, broken] }));
    expectCodes(report.blocking, [
      FINANCIAL_CHART_ERROR.TIER_INVALID,
      FINANCIAL_CHART_ERROR.CODE_FORMAT,
    ]);
  });

  it('accumulates every fact about one account, in the documented order', () => {
    const broken = account({
      stableId: 'acc-x',
      code: '1024',
      tierOrdinal: 2,
      parentStableId: 'acc-group',
      nature: 'CREDIT',
    });
    const report = evaluateChartStructure(chart({ accounts: [...ACCOUNTS, broken] }));
    expectCodes(report.blocking, [
      FINANCIAL_CHART_ERROR.CODE_FORMAT,
      FINANCIAL_CHART_ERROR.NATURE_CONFLICT,
    ]);
    expect(report.blocking.map((violation) => violation.stableId)).toStrictEqual([
      'acc-x',
      'acc-x',
    ]);
  });

  it('flags a control account, because FS-2A has no rule matrix to satisfy it', () => {
    const accounts = ACCOUNTS.map((row) =>
      row.stableId === 'acc-moin' ? { ...row, isControl: true } : row
    );
    expectCodes(evaluateChartStructure(chart({ accounts })).blocking, [
      FINANCIAL_CHART_ERROR.CONTROL_NEEDS_DIMENSION,
    ]);
  });

  it('handles an empty version without pretending it is valid', () => {
    expectCodes(evaluateChartStructure(chart({ tiers: [], accounts: [], tierCount: 0 })).blocking, [
      FINANCIAL_CHART_ERROR.TIER_INVALID,
    ]);
    expectCodes(
      evaluateChartStructure(
        chart({
          tiers: [],
          accounts: [],
          tierCount: 0,
          dimensionVersionId: null,
          dimensionPin: null,
        })
      ).blocking,
      [FINANCIAL_CHART_ERROR.TIER_INVALID, FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED]
    );
    expect(evaluateChartStructure(chart({ accounts: [] })).blocking).toStrictEqual([]);
  });

  it('refuses the chart with a 409 that carries the whole report', () => {
    const body = refusalOf(
      () => assertChartStructure(chart({ dimensionVersionId: null, dimensionPin: null })),
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED
    );
    expect(body.statusCode).toBe(409);
    expect(body.scope).toBe(FINANCIAL_CHART_SCOPE);
    expect(body.versionNumber).toBe(7);
    expect((body.blocking as FinancialChartViolation[]).map((row) => row.code)).toStrictEqual([
      FINANCIAL_CHART_ERROR.DIMENSION_PIN_REQUIRED,
    ]);
  });

  it('is silent when the structure is consistent, which is what a mutation path relies on', () => {
    expect(() => assertChartStructure(chart())).not.toThrow();
  });
});

describe('FS-2A chart — the domain reaches nothing outside itself', () => {
  /** The source, with its comments removed: prose may NAME a thing the code must not use. */
  const source = readFileSync(join(__dirname, 'chart.ts'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

  it('imports exactly two modules, and the second one only as a type', () => {
    const imported = [...code.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    expect(imported).toStrictEqual(['@nestjs/common', '../settings/settings']);
    // A VALUE import of `settings.ts` would drag Nest's exception classes and the Jalali calendar
    // into every consumer of the chart rules; `import type` keeps this file a leaf.
    expect(code).toContain('import type {');
  });

  it('has no database, no provider, no controller, no repository and no configuration in it', () => {
    for (const forbidden of [
      'Prisma',
      '@Injectable',
      '@Controller',
      '@Module',
      'Repository',
      'queryRaw',
      'executeRaw',
      'readFileSync',
      'require(',
      'process.env',
      'fetch(',
    ]) {
      expect({ forbidden, present: code.includes(forbidden) }).toStrictEqual({
        forbidden,
        present: false,
      });
    }
  });

  it('scopes nothing: the only `tenantId` it reads is compared, never used to select', () => {
    // The word appears in the pin interfaces and in one comparison; there is no query in this file
    // to scope, and the check below fails if one ever appears.
    for (const queryWord of ['findMany', 'findFirst', 'findUnique', 'select(', 'ORDER BY']) {
      expect(code.includes(queryWord)).toBe(false);
    }
    expect(code).toContain('pin.tenantId !== input.tenantId');
  });
});

describe('FS-2A chart — nothing declared is left untested', () => {
  /**
   * LAST ON PURPOSE. Every refusal above records its code in `REFUSED_CODES`, so this test fails if
   * a code is added to the vocabulary and, by oversight, never exercised — which is exactly the
   * failure mode a "fourteen codes, all tested" claim would otherwise hide.
   */
  it('exercises every code in the vocabulary', () => {
    expect([...REFUSED_CODES].sort()).toStrictEqual([...FINANCIAL_CHART_ERROR_CODES].sort());
  });

  it('records a code for each of the twenty, so the guard above cannot pass vacuously', () => {
    expect(REFUSED_CODES.size).toBe(20);
  });
});
