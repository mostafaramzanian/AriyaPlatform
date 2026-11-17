import {
  FINANCIAL_DIMENSION_ERROR,
  FINANCIAL_DIMENSION_ERROR_CODES,
  FINANCIAL_DIMENSION_REQUIREMENTS,
  FINANCIAL_DIMENSION_SCOPE,
  FINANCIAL_DIMENSION_VALUE_KINDS,
  FINANCIAL_MAX_DIMENSION_LEVEL_CEILING,
  assertDimensionPayload,
  assertDimensionVersion,
  checkChain,
  checkHierarchy,
  checkKindContinuity,
  checkLadder,
  checkLevelCeiling,
  checkLevelInUse,
  checkRuleLevelMembership,
  checkValueDeactivation,
  checkValueDuplicate,
  checkValueOrphans,
  checkValueParents,
  checkWriteHierarchy,
  deepestOrdinalFrom,
  evaluateDimensionVersion,
  orderLevels,
  type FinancialAccountDimensionRuleInput,
  type FinancialDimensionLevelInput,
  type FinancialDimensionLevelWriteInput,
  type FinancialDimensionValueInput,
  type FinancialDimensionViolation,
} from './dimension';

/**
 * FS-2B — THE DIMENSION DOMAIN, TABLE-DRIVEN.
 *
 * WHAT THIS SPEC IS FOR
 * ---------------------
 * §8 of the plan asks the domain layer to pin EVERY rule of §5.4 — one case per refusal code plus the accept
 * path. That is what the tables below are: each row states the input and the exact codes it must produce.
 * Nothing here touches a database, a service or a controller; a rule that needed one of those to be true would
 * not be a domain rule and would not belong in `dimension.ts`.
 *
 * THE CODES ARE ASSERTED EXACTLY, never as "an exception was thrown": a rule that refuses the right thing for
 * the wrong reason is a rule that will refuse the wrong thing for the right reason later.
 */

/** A level of a stored version, with every field stated so a case can vary exactly one of them. */
function level(
  overrides: Partial<FinancialDimensionLevelInput> = {}
): FinancialDimensionLevelInput {
  return {
    id: 'level-1',
    levelIdentityId: 'identity-1',
    ordinal: 1,
    code: '1',
    title: 'سطح یک',
    valueKind: 'FREE',
    parentLevelId: null,
    selfHierarchical: false,
    isActive: true,
    ...overrides,
  };
}

/** A level as a DRAFT WRITE states it (ordinals, not ids). */
function writeLevel(
  overrides: Partial<FinancialDimensionLevelWriteInput> = {}
): FinancialDimensionLevelWriteInput {
  return {
    ordinal: 1,
    code: '1',
    title: 'سطح یک',
    valueKind: 'FREE',
    ...overrides,
  };
}

function codesOf(violations: readonly FinancialDimensionViolation[]): string[] {
  return violations.map((violation) => violation.code);
}

describe('FS-2B dimension domain — the vocabulary', () => {
  it('declares exactly the eleven codes of §5.4 and §5.6, and no twelfth', () => {
    expect([...FINANCIAL_DIMENSION_ERROR_CODES]).toStrictEqual([
      'FINANCIAL_DIMENSION_LEVEL_INVALID',
      'FINANCIAL_DIMENSION_LEVEL_DUPLICATE',
      'FINANCIAL_DIMENSION_HIERARCHY_CONFLICT',
      'FINANCIAL_DIMENSION_LEVEL_KIND_CONFLICT',
      'FINANCIAL_DIMENSION_CHAIN_BROKEN',
      'FINANCIAL_DIMENSION_LEVEL_IN_USE',
      'FINANCIAL_DIMENSION_LEVEL_NOT_IN_VERSION',
      'FINANCIAL_DIMENSION_VALUE_DUPLICATE',
      'FINANCIAL_DIMENSION_VALUE_PARENT_MISMATCH',
      'FINANCIAL_DIMENSION_VALUE_HAS_CHILDREN',
      'FINANCIAL_DIMENSION_VALUE_ORPHANED',
    ]);
  });

  it('carries no chart code: the control-account rule belongs to `chart.ts` and stays there', () => {
    for (const code of FINANCIAL_DIMENSION_ERROR_CODES) {
      expect(code.startsWith('FINANCIAL_DIMENSION_')).toBe(true);
      expect(code.includes('FINANCIAL_CHART')).toBe(false);
    }
  });

  it('names the scope and the members revision 2.4 names, with no invented one', () => {
    expect(FINANCIAL_DIMENSION_SCOPE).toBe('ANALYTICAL_DIMENSIONS');
    expect([...FINANCIAL_DIMENSION_VALUE_KINDS]).toStrictEqual([
      'FREE',
      'PERSON',
      'BANK',
      'PROJECT',
      'COST_CENTER',
    ]);
    expect([...FINANCIAL_DIMENSION_REQUIREMENTS]).toStrictEqual([
      'REQUIRED',
      'OPTIONAL',
      'FORBIDDEN',
    ]);
  });
});

describe('FS-2B dimension domain — the ladder (§5.4 row 1, decision D5)', () => {
  it('accepts a contiguous 1..n ladder, and the empty ladder beside ceiling 0', () => {
    expect(
      checkLadder(
        [
          level({ id: 'a', levelIdentityId: 'ia', ordinal: 1, code: '1' }),
          level({ id: 'b', levelIdentityId: 'ib', ordinal: 2, code: '2' }),
        ],
        2
      )
    ).toStrictEqual([]);
    expect(checkLadder([], 0)).toStrictEqual([]);
  });

  it('refuses a gap in the ordinals with LEVEL_INVALID', () => {
    const blocking = checkLadder(
      [
        level({ id: 'a', levelIdentityId: 'ia', ordinal: 1, code: '1' }),
        level({ id: 'c', levelIdentityId: 'ic', ordinal: 3, code: '3' }),
      ],
      3
    );
    expect(codesOf(blocking)).toContain(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);
  });

  it('refuses a ladder that does not start at 1, and an ordinal above six', () => {
    expect(codesOf(checkLadder([level({ ordinal: 2, code: '2' })], 2))).toContain(
      FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID
    );
    expect(codesOf(checkLadder([level({ ordinal: 7, code: '7' })], 7))).toContain(
      FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID
    );
  });

  it('refuses a duplicate ordinal and a duplicate code with the ladder’s own code', () => {
    const duplicateOrdinal = checkLadder(
      [
        level({ id: 'a', levelIdentityId: 'ia', ordinal: 1, code: '1' }),
        level({ id: 'b', levelIdentityId: 'ib', ordinal: 1, code: '2' }),
      ],
      1
    );
    expect(codesOf(duplicateOrdinal)).toContain(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);

    const duplicateCode = checkLadder(
      [
        level({ id: 'a', levelIdentityId: 'ia', ordinal: 1, code: 'X' }),
        level({ id: 'b', levelIdentityId: 'ib', ordinal: 2, code: 'X' }),
      ],
      2
    );
    expect(codesOf(duplicateCode)).toContain(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);
  });

  it('refuses one identity twice in a version with LEVEL_DUPLICATE (§4.5’s constraint, mirrored)', () => {
    const blocking = checkLadder(
      [
        level({ id: 'a', levelIdentityId: 'same', ordinal: 1, code: '1' }),
        level({ id: 'b', levelIdentityId: 'same', ordinal: 2, code: '2' }),
      ],
      2
    );
    expect(codesOf(blocking)).toContain(FINANCIAL_DIMENSION_ERROR.LEVEL_DUPLICATE);
  });

  it('refuses a ceiling outside 0..6, and one shallower than the ladder (D5)', () => {
    expect(codesOf(checkLevelCeiling(7))).toStrictEqual([FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID]);
    expect(codesOf(checkLevelCeiling(-1))).toStrictEqual([FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID]);
    expect(codesOf(checkLadder([level({ ordinal: 3, code: '3' })], 2))).toContain(
      FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID
    );
    expect(FINANCIAL_MAX_DIMENSION_LEVEL_CEILING).toBe(6);
  });

  it('orders a ladder by ordinal without mutating the caller’s array', () => {
    const input = [level({ ordinal: 2, code: '2' }), level({ ordinal: 1, code: '1' })];
    expect(orderLevels(input).map((row) => row.ordinal)).toStrictEqual([1, 2]);
    expect(input.map((row) => row.ordinal)).toStrictEqual([2, 1]);
    expect(deepestOrdinalFrom(input)).toBe(2);
  });
});

describe('FS-2B dimension domain — hierarchy (§5.4 row 2, §5.3)', () => {
  it('accepts both hierarchies the plan shows: a chain BETWEEN levels, and a tree INSIDE one level', () => {
    const chain = [
      level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'BANK' }),
      level({
        id: 'l2',
        levelIdentityId: 'i2',
        ordinal: 2,
        code: 'BRANCH',
        parentLevelId: 'l1',
        valueKind: 'BANK',
      }),
    ];
    expect(checkHierarchy(chain)).toStrictEqual([]);

    const tree = [
      level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'CC', selfHierarchical: true }),
    ];
    expect(checkHierarchy(tree)).toStrictEqual([]);
  });

  it('refuses BOTH parentLevelId and selfHierarchical with HIERARCHY_CONFLICT', () => {
    const blocking = checkHierarchy([
      level({ id: 'l1', ordinal: 1, code: 'A' }),
      level({ id: 'l2', ordinal: 2, code: 'B', parentLevelId: 'l1', selfHierarchical: true }),
    ]);
    expect(codesOf(blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
  });

  it('refuses a parent that is not a level of this version, a self-parent, and an upward chain', () => {
    expect(
      codesOf(checkHierarchy([level({ id: 'l1', ordinal: 1, parentLevelId: 'absent' })]))
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
    expect(
      codesOf(checkHierarchy([level({ id: 'l1', ordinal: 1, code: 'A', parentLevelId: 'l1' })]))
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
    expect(
      codesOf(
        checkHierarchy([
          level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'A', parentLevelId: 'l2' }),
          level({ id: 'l2', levelIdentityId: 'i2', ordinal: 2, code: 'B' }),
        ])
      )
    ).toContain(FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT);
  });

  it('refuses the write shape’s hierarchy conflicts with the SAME code as the stored shape', () => {
    expect(
      codesOf(checkWriteHierarchy([writeLevel({ ordinal: 1, parentOrdinal: 1, code: 'A' })]))
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
    expect(
      codesOf(
        checkWriteHierarchy([
          writeLevel({ ordinal: 1, code: 'A' }),
          writeLevel({ ordinal: 2, code: 'B', parentOrdinal: 1, selfHierarchical: true }),
        ])
      )
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
    expect(
      codesOf(checkWriteHierarchy([writeLevel({ ordinal: 2, code: 'B', parentOrdinal: 5 })]))
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.HIERARCHY_CONFLICT]);
    expect(
      checkWriteHierarchy([
        writeLevel({ ordinal: 1 }),
        writeLevel({ ordinal: 2, parentOrdinal: 1 }),
      ])
    ).toStrictEqual([]);
  });
});

describe('FS-2B dimension domain — identity continuity (§5.6)', () => {
  it('refuses keeping an identity while changing its valueKind', () => {
    const blocking = checkKindContinuity(
      [level({ levelIdentityId: 'i3', ordinal: 1, code: '3', valueKind: 'BANK' })],
      new Map([['i3', 'PROJECT' as const]])
    );
    expect(codesOf(blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.LEVEL_KIND_CONFLICT]);
  });

  it('allows the same kind, and says nothing when there is no predecessor information', () => {
    expect(
      checkKindContinuity(
        [level({ levelIdentityId: 'i3', valueKind: 'BANK' })],
        new Map([['i3', 'BANK' as const]])
      )
    ).toStrictEqual([]);
    expect(
      checkKindContinuity([level({ levelIdentityId: 'i3', valueKind: 'BANK' })])
    ).toStrictEqual([]);
  });

  it('does not judge a level about to MINT an identity — there is nothing to be inconsistent with', () => {
    expect(
      checkKindContinuity(
        [level({ levelIdentityId: null, valueKind: 'PERSON' })],
        new Map([['i3', 'BANK' as const]])
      )
    ).toStrictEqual([]);
  });
});

describe('FS-2B dimension domain — the broken chain (§5.4 row 3)', () => {
  const levels = [
    level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'BANK', valueKind: 'BANK' }),
    level({
      id: 'l2',
      levelIdentityId: 'i2',
      ordinal: 2,
      code: 'BRANCH',
      parentLevelId: 'l1',
      valueKind: 'BANK',
    }),
  ];

  it('refuses a REQUIRED level whose parent level is FORBIDDEN — including when it is simply unlisted', () => {
    const rules: FinancialAccountDimensionRuleInput[] = [
      { accountStableId: 'acc-1', levelIdentityId: 'i2', levelId: 'l2', requirement: 'REQUIRED' },
    ];
    expect(codesOf(checkChain(levels, rules))).toStrictEqual([
      FINANCIAL_DIMENSION_ERROR.CHAIN_BROKEN,
    ]);
  });

  it('accepts REQUIRED beside an OPTIONAL or REQUIRED parent', () => {
    const optionalParent: FinancialAccountDimensionRuleInput[] = [
      { accountStableId: 'acc-1', levelIdentityId: 'i1', levelId: 'l1', requirement: 'OPTIONAL' },
      { accountStableId: 'acc-1', levelIdentityId: 'i2', levelId: 'l2', requirement: 'REQUIRED' },
    ];
    expect(checkChain(levels, optionalParent)).toStrictEqual([]);

    const requiredParent: FinancialAccountDimensionRuleInput[] = [
      { accountStableId: 'acc-1', levelIdentityId: 'i1', levelId: 'l1', requirement: 'REQUIRED' },
      { accountStableId: 'acc-1', levelIdentityId: 'i2', levelId: 'l2', requirement: 'REQUIRED' },
    ];
    expect(checkChain(levels, requiredParent)).toStrictEqual([]);
  });

  it('judges each account on its own matrix', () => {
    const rules: FinancialAccountDimensionRuleInput[] = [
      { accountStableId: 'acc-1', levelIdentityId: 'i1', levelId: 'l1', requirement: 'REQUIRED' },
      { accountStableId: 'acc-1', levelIdentityId: 'i2', levelId: 'l2', requirement: 'REQUIRED' },
      { accountStableId: 'acc-2', levelIdentityId: 'i2', levelId: 'l2', requirement: 'REQUIRED' },
    ];
    const blocking = checkChain(levels, rules);
    expect(blocking).toHaveLength(1);
    expect(blocking[0].message).toContain('acc-2');
  });
});

describe('FS-2B dimension domain — a level a published chart still uses (§5.4 rows 7 and 10)', () => {
  it('refuses removing a level identity a published chart holds a non-FORBIDDEN rule on', () => {
    const blocking = checkLevelInUse({
      removedLevelIdentityIds: ['i2'],
      publishedChartReferences: [{ levelIdentityId: 'i2', requirement: 'REQUIRED' }],
    });
    expect(codesOf(blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE]);
  });

  it('refuses deactivating it, and allows a FORBIDDEN reference to disappear', () => {
    expect(
      codesOf(
        checkLevelInUse({
          deactivatedLevelIdentityIds: ['i2'],
          publishedChartReferences: [{ levelIdentityId: 'i2', requirement: 'OPTIONAL' }],
        })
      )
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.LEVEL_IN_USE]);

    expect(
      checkLevelInUse({
        removedLevelIdentityIds: ['i2'],
        deactivatedLevelIdentityIds: ['i2'],
        publishedChartReferences: [{ levelIdentityId: 'i2', requirement: 'FORBIDDEN' }],
      })
    ).toStrictEqual([]);
  });

  it('says nothing when no published chart references the level at all', () => {
    expect(
      checkLevelInUse({
        removedLevelIdentityIds: ['i9'],
        publishedChartReferences: [{ levelIdentityId: 'i2', requirement: 'REQUIRED' }],
      })
    ).toStrictEqual([]);
  });

  it('cannot fire for a version a chart pins, BECAUSE such a version rejects every structural write', () => {
    // The rule's own premise: a chart pins a PUBLISHED version (§5.8), and a PUBLISHED version is not
    // writable. The refusal that makes the rule unreachable is asserted where it lives — the service's
    // `assertDraft`, whose code is `FINANCIAL_SETTINGS_NOT_EDITABLE` (see the service spec). What this
    // assertion pins is the DOMAIN's part: with no references, the rule is silent, so the unreachability is
    // structural rather than accidental.
    expect(
      checkLevelInUse({
        removedLevelIdentityIds: ['i1', 'i2'],
        deactivatedLevelIdentityIds: ['i1'],
        publishedChartReferences: [],
      })
    ).toStrictEqual([]);
  });
});

describe('FS-2B dimension domain — a rule’s level must belong to the version (§5.4 row 9, §5.7)', () => {
  it('reports a rule whose level is not a level of the pinned version', () => {
    const rules: FinancialAccountDimensionRuleInput[] = [
      {
        accountStableId: 'acc-1',
        levelIdentityId: 'i9',
        levelId: 'other-version-level',
        requirement: 'REQUIRED',
      },
    ];
    expect(codesOf(checkRuleLevelMembership(rules, ['l1', 'l2']))).toStrictEqual([
      FINANCIAL_DIMENSION_ERROR.LEVEL_NOT_IN_VERSION,
    ]);
  });

  it('accepts every rule whose level IS in the version, and reports one violation per foreign rule', () => {
    const rules: FinancialAccountDimensionRuleInput[] = [
      { accountStableId: 'acc-1', levelIdentityId: 'i1', levelId: 'l1', requirement: 'REQUIRED' },
      { accountStableId: 'acc-2', levelIdentityId: 'i9', levelId: 'x', requirement: 'OPTIONAL' },
      { accountStableId: 'acc-3', levelIdentityId: null, levelId: 'y', requirement: 'OPTIONAL' },
    ];
    const blocking = checkRuleLevelMembership(rules, ['l1', 'l2']);
    expect(blocking).toHaveLength(2);
    expect(codesOf(blocking)).toStrictEqual([
      FINANCIAL_DIMENSION_ERROR.LEVEL_NOT_IN_VERSION,
      FINANCIAL_DIMENSION_ERROR.LEVEL_NOT_IN_VERSION,
    ]);
  });
});

describe('FS-2B dimension domain — values (§5.4 rows 4, 5, 11)', () => {
  const bankLevels = [
    level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'BANK', valueKind: 'BANK' }),
    level({
      id: 'l2',
      levelIdentityId: 'i2',
      ordinal: 2,
      code: 'BRANCH',
      parentLevelId: 'l1',
      valueKind: 'BANK',
    }),
  ];
  const value = (
    overrides: Partial<FinancialDimensionValueInput> = {}
  ): FinancialDimensionValueInput => ({
    id: 'v1',
    levelIdentityId: 'i2',
    code: 'B-01',
    title: 'شعبه مرکزی',
    parentValueId: null,
    isActive: true,
    ...overrides,
  });

  it('refuses a duplicate code under one identity, with VALUE_DUPLICATE', () => {
    const blocking = checkValueDuplicate([
      value({ id: 'v1', code: 'B-01' }),
      value({ id: 'v2', code: 'B-01' }),
    ]);
    expect(codesOf(blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_DUPLICATE]);
  });

  it('allows the same code under TWO different identities — uniqueness is per logical level', () => {
    expect(
      checkValueDuplicate([
        value({ id: 'v1', levelIdentityId: 'i1', code: 'B-01' }),
        value({ id: 'v2', levelIdentityId: 'i2', code: 'B-01' }),
      ])
    ).toStrictEqual([]);
  });

  it('accepts a parent of the DECLARED parent level, and refuses a parent of any other level', () => {
    const good = checkValueParents(
      [
        value({ id: 'parent', levelIdentityId: 'i1', code: 'B' }),
        value({ id: 'child', levelIdentityId: 'i2', code: 'B-01', parentValueId: 'parent' }),
      ],
      bankLevels
    );
    expect(good).toStrictEqual([]);

    const wrong = checkValueParents(
      [
        value({ id: 'other', levelIdentityId: 'i9', code: 'X' }),
        value({ id: 'child', levelIdentityId: 'i2', code: 'B-01', parentValueId: 'other' }),
      ],
      bankLevels
    );
    expect(codesOf(wrong)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_PARENT_MISMATCH]);
  });

  it('accepts a self-hierarchical value’s parent inside its OWN level, and refuses one outside it', () => {
    const levels = [
      level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'CC', selfHierarchical: true }),
    ];
    expect(
      checkValueParents(
        [
          value({ id: 'root', levelIdentityId: 'i1', code: 'HQ' }),
          value({ id: 'leaf', levelIdentityId: 'i1', code: 'FIN', parentValueId: 'root' }),
        ],
        levels
      )
    ).toStrictEqual([]);
    expect(
      codesOf(
        checkValueParents(
          [
            value({ id: 'other', levelIdentityId: 'i2', code: 'X' }),
            value({ id: 'leaf', levelIdentityId: 'i1', code: 'FIN', parentValueId: 'other' }),
          ],
          levels
        )
      )
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_PARENT_MISMATCH]);
  });

  it('refuses a parent value on a level that declares no parent and is not self-hierarchical', () => {
    const blocking = checkValueParents(
      [
        value({ id: 'parent', levelIdentityId: 'i1', code: 'B' }),
        value({ id: 'child', levelIdentityId: 'i1', code: 'B-01', parentValueId: 'parent' }),
      ],
      [level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: 'BANK' })]
    );
    expect(codesOf(blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_PARENT_MISMATCH]);
  });

  it('refuses deactivating a value with ACTIVE children, and allows it once they are inactive', () => {
    const children = [value({ id: 'child', isActive: true, parentValueId: 'parent' })];
    expect(
      codesOf(checkValueDeactivation([value({ id: 'parent', isActive: false }), ...children]))
    ).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_HAS_CHILDREN]);

    expect(
      checkValueDeactivation([
        value({ id: 'parent', isActive: false }),
        value({ id: 'child', isActive: false, parentValueId: 'parent' }),
      ])
    ).toStrictEqual([]);
  });

  it('reports an orphaned value as a WARNING, and as BLOCKING when a pinned chart requires its level', () => {
    // `i9` is deliberately NOT one of `bankLevels`: the rule is about a value whose level identity the version
    // under validation does not list, so a value that IS listed must produce nothing at all.
    const orphan = [value({ id: 'v1', levelIdentityId: 'i9' })];
    expect(
      checkValueOrphans([value({ id: 'v2', levelIdentityId: 'i2' })], bankLevels)
    ).toStrictEqual({
      blocking: [],
      warnings: [],
    });

    const orphaned = checkValueOrphans(orphan, bankLevels);
    expect(orphaned.blocking).toStrictEqual([]);
    expect(codesOf(orphaned.warnings)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_ORPHANED]);

    const required = checkValueOrphans(orphan, bankLevels, ['i9']);
    expect(required.warnings).toStrictEqual([]);
    expect(codesOf(required.blocking)).toStrictEqual([FINANCIAL_DIMENSION_ERROR.VALUE_ORPHANED]);
  });
});

describe('FS-2B dimension domain — the version report and its refusal (§6.1’s shape)', () => {
  it('reports the scope reduced to ANALYTICAL_DIMENSIONS, the version number, and both lists', () => {
    const report = evaluateDimensionVersion({
      tenantId: 'tenant-a',
      versionNumber: 3,
      levelCeiling: 2,
      levels: [
        level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: '1' }),
        level({ id: 'l2', levelIdentityId: 'i2', ordinal: 2, code: '2', parentLevelId: 'l1' }),
      ],
    });
    expect(report).toStrictEqual({
      scope: 'ANALYTICAL_DIMENSIONS',
      versionNumber: 3,
      blocking: [],
      warnings: [],
    });
  });

  it('accepts the EMPTY ladder with ceiling 0 — §5.8’s tenant with no analytical needs', () => {
    expect(
      evaluateDimensionVersion({
        tenantId: 'tenant-a',
        versionNumber: 1,
        levelCeiling: 0,
        levels: [],
      })
    ).toStrictEqual({
      scope: 'ANALYTICAL_DIMENSIONS',
      versionNumber: 1,
      blocking: [],
      warnings: [],
    });
  });

  it('throws a 409 whose body is the FIRST violation plus the COMPLETE report', () => {
    let caught: unknown;
    try {
      assertDimensionVersion({
        tenantId: 'tenant-a',
        versionNumber: 4,
        levelCeiling: 1,
        levels: [
          level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: '1' }),
          level({ id: 'l3', levelIdentityId: 'i3', ordinal: 3, code: '3' }),
        ],
      });
    } catch (error) {
      caught = error;
    }
    const response = (caught as { getResponse: () => Record<string, unknown> }).getResponse();
    expect(response.statusCode).toBe(409);
    expect(response.code).toBe(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);
    expect(response.scope).toBe('ANALYTICAL_DIMENSIONS');
    expect(response.versionNumber).toBe(4);
    expect((response.blocking as unknown[]).length).toBeGreaterThan(1);
  });

  it('says nothing when every rule passes — the accept path of the whole report', () => {
    expect(() =>
      assertDimensionVersion({
        tenantId: 'tenant-a',
        versionNumber: 2,
        levelCeiling: 1,
        levels: [level({ id: 'l1', levelIdentityId: 'i1', ordinal: 1, code: '1' })],
        rules: [],
        values: [],
        publishedChartReferences: [],
        requiredLevelIdentityIds: [],
      })
    ).not.toThrow();
  });
});

describe('FS-2B dimension domain — the payload a DRAFT write states (decision D1)', () => {
  it('normalizes a whole ladder, trimming text and defaulting the two flags', () => {
    expect(
      assertDimensionPayload({
        levelCeiling: 2,
        notes: '  یادداشت  ',
        levels: [
          writeLevel({ ordinal: 1, code: ' 1 ', title: ' سطح ' }),
          writeLevel({ ordinal: 2, code: '2', title: 'زیرسطح', parentOrdinal: 1 }),
        ],
      })
    ).toStrictEqual({
      levelCeiling: 2,
      notes: 'یادداشت',
      levels: [
        {
          ordinal: 1,
          code: '1',
          title: 'سطح',
          valueKind: 'FREE',
          selfHierarchical: false,
          isActive: true,
        },
        {
          ordinal: 2,
          code: '2',
          title: 'زیرسطح',
          valueKind: 'FREE',
          parentOrdinal: 1,
          selfHierarchical: false,
          isActive: true,
        },
      ],
    });
  });

  it('accepts the empty payload — the ladder is optional, and its absence IS an empty ladder', () => {
    expect(assertDimensionPayload({ levelCeiling: 0 })).toStrictEqual({
      levelCeiling: 0,
      notes: null,
      levels: [],
    });
  });

  const refusals: [string, unknown][] = [
    ['a ceiling above six', { levelCeiling: 7 }],
    ['a negative ceiling', { levelCeiling: -1 }],
    ['a non-integer ceiling', { levelCeiling: 2.5 }],
    [
      'more than six levels',
      {
        levelCeiling: 6,
        levels: Array.from({ length: 7 }, (_row, index) =>
          writeLevel({ ordinal: index + 1, code: String(index + 1) })
        ),
      },
    ],
    ['an empty code', { levelCeiling: 1, levels: [writeLevel({ code: '   ' })] }],
    ['an over-wide code', { levelCeiling: 1, levels: [writeLevel({ code: 'x'.repeat(33) })] }],
    ['an empty title', { levelCeiling: 1, levels: [writeLevel({ title: '' })] }],
    [
      'an unknown valueKind',
      { levelCeiling: 1, levels: [writeLevel({ valueKind: 'CAR' as never })] },
    ],
    ['a zero ordinal', { levelCeiling: 1, levels: [writeLevel({ ordinal: 0 })] }],
    [
      'a non-integer parentOrdinal',
      { levelCeiling: 1, levels: [writeLevel({ parentOrdinal: 1.5 })] },
    ],
  ];

  it.each(refusals)('refuses %s as a 400 naming the field', (_label, payload) => {
    let caught: unknown;
    try {
      assertDimensionPayload(payload as never);
    } catch (error) {
      caught = error;
    }
    const response = (caught as { getResponse: () => Record<string, unknown> }).getResponse();
    expect(response.statusCode).toBe(400);
    expect(response.code).toBe(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);
    expect(typeof response.field).toBe('string');
    expect(response.field).not.toHaveLength(0);
  });

  it('does NOT refuse a set-level problem — contiguity belongs to `checkLadder`, as a 409', () => {
    const payload = assertDimensionPayload({
      levelCeiling: 2,
      levels: [writeLevel({ ordinal: 1, code: '1' }), writeLevel({ ordinal: 3, code: '3' })],
    });
    expect(payload.levels.map((row) => row.ordinal)).toStrictEqual([1, 3]);

    const blocking = checkLadder(
      payload.levels.map((row) =>
        level({
          id: `id-${row.ordinal}`,
          levelIdentityId: `identity-${row.ordinal}`,
          ordinal: row.ordinal,
          code: row.code,
          title: row.title,
          valueKind: row.valueKind,
        })
      ),
      payload.levelCeiling
    );
    expect(codesOf(blocking)).toContain(FINANCIAL_DIMENSION_ERROR.LEVEL_INVALID);
  });
});
