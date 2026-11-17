import { FINANCIAL_POLICY_ERROR } from './financial-policy';
import {
  FinancialPolicyResolutionError,
  dayOf,
  isPolicyDay,
  resolveApplicablePolicyVersion,
  resolveEventAccountMapping,
  type PolicyMappingDescriptor,
  type PolicyVersionDescriptor,
} from './financial-policy.resolution';

/**
 * THE RESOLVER (`§4.1`, `§7.2`): six outcomes, each proved separately.
 *
 * WHY A UNIT TEST CAN PROVE THE OVERLAP CASE AT ALL. A real database cannot easily produce two
 * OPEN published versions of one scope — the partial unique index
 * `FinancialConfigurationVersion_in_force_key` refuses it. But an overlap between a CLOSED
 * interval and a successor that starts too early is entirely possible, and it is exactly the
 * state in which "first row wins" would silently pick somebody's books. The resolver refuses it,
 * and this suite is where that refusal is exercised.
 */
function version(
  overrides: Partial<PolicyVersionDescriptor> & Pick<PolicyVersionDescriptor, 'id'>
): PolicyVersionDescriptor {
  return {
    scope: 'CHART_OF_ACCOUNTS',
    versionNumber: 1,
    status: 'PUBLISHED',
    effectiveFrom: '2025-01-01',
    effectiveTo: null,
    ...overrides,
  };
}

function refusalOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FinancialPolicyResolutionError) return error.code;
    throw error;
  }
  throw new Error('expected a FinancialPolicyResolutionError, but the call returned');
}

describe('financial policy resolution — the version', () => {
  it('resolves the one published version that covers the day', () => {
    const resolved = resolveApplicablePolicyVersion(
      { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
      [version({ id: 'v1' })]
    );
    expect(resolved).toEqual({
      versionId: 'v1',
      scope: 'CHART_OF_ACCOUNTS',
      versionNumber: 1,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      resolvedForBusinessDate: '2025-06-01',
    });
  });

  it('never lets a newer DRAFT govern, and never lets it shadow the published one', () => {
    // §4.1: "A newer Draft must never override an existing Published version."
    const resolved = resolveApplicablePolicyVersion(
      { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
      [
        version({ id: 'published', versionNumber: 1 }),
        version({ id: 'draft', versionNumber: 2, status: 'DRAFT', effectiveFrom: '2025-05-01' }),
      ]
    );
    expect(resolved.versionId).toBe('published');
  });

  it('refuses a scope that only ever held drafts, and says WHICH state it is in', () => {
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
          [version({ id: 'd1', status: 'DRAFT', effectiveFrom: null })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.VERSION_NOT_PUBLISHED);
  });

  it('lets NONE of the three un-published states govern — DRAFT, VALIDATED and APPROVED alike', () => {
    for (const status of ['DRAFT', 'VALIDATED', 'APPROVED'] as const) {
      expect(
        refusalOf(() =>
          resolveApplicablePolicyVersion(
            { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
            [version({ id: `${status}-only`, status, effectiveFrom: null })]
          )
        )
      ).toBe(FINANCIAL_POLICY_ERROR.VERSION_NOT_PUBLISHED);
    }
  });

  it('never lets an APPROVED version shadow the published one, and resolves the published one instead', () => {
    // `APPROVED` is the fifth state (`20261116120000_add_approved_version_status`). Approval is a
    // sign-off, not an act of publication: a version that has passed it is invisible to this resolver
    // exactly as a draft is, so the version in force stays the PUBLISHED one.
    const resolved = resolveApplicablePolicyVersion(
      { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
      [
        version({ id: 'published', versionNumber: 1 }),
        version({
          id: 'approved',
          versionNumber: 2,
          status: 'APPROVED',
          effectiveFrom: '2025-05-01',
        }),
      ]
    );
    expect(resolved.versionId).toBe('published');
  });

  it('refuses a tenant that holds no version of the scope at all', () => {
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { tenantId: 't1', scope: 'FISCAL_CALENDAR', businessDate: '2025-06-01' },
          [version({ id: 'v1' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.NO_APPLICABLE_VERSION);
  });

  it('treats effectiveTo as EXCLUSIVE: the successor governs its own first day', () => {
    const candidates = [
      version({ id: 'v1', versionNumber: 1, effectiveTo: '2025-06-01' }),
      version({ id: 'v2', versionNumber: 2, effectiveFrom: '2025-06-01' }),
    ];
    const request = { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS' as const };
    expect(
      resolveApplicablePolicyVersion({ ...request, businessDate: '2025-05-31' }, candidates).versionId
    ).toBe('v1');
    expect(
      resolveApplicablePolicyVersion({ ...request, businessDate: '2025-06-01' }, candidates).versionId
    ).toBe('v2');
  });
  it('refuses an overlap instead of picking the first row', () => {
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
          [
            version({ id: 'v1', versionNumber: 1, effectiveFrom: '2025-01-01' }),
            version({ id: 'v2', versionNumber: 2, effectiveFrom: '2025-05-01' }),
          ]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.AMBIGUOUS_VERSION);
  });

  it('refuses a published interval that cannot be interpreted, even when another row matches', () => {
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-06-01' },
          [
            version({ id: 'good', versionNumber: 1 }),
            version({
              id: 'bad',
              versionNumber: 2,
              effectiveFrom: '2025-08-01',
              effectiveTo: '2025-07-01',
            }),
          ]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID);
  });

  it('distinguishes "not yet effective" from "closed without a successor"', () => {
    const request = { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS' as const };
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { ...request, businessDate: '2024-12-31' },
          [version({ id: 'v1', effectiveFrom: '2025-01-01' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.NOT_YET_EFFECTIVE);

    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          { ...request, businessDate: '2026-01-01' },
          [version({ id: 'v1', effectiveFrom: '2025-01-01', effectiveTo: '2025-12-31' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.NO_APPLICABLE_VERSION);
  });

  it('refuses a business date that is not a day', () => {
    expect(
      refusalOf(() =>
        resolveApplicablePolicyVersion(
          // 2025-02-30 does not exist: a policy may not be dated on a day somebody mistyped.
          { tenantId: 't1', scope: 'CHART_OF_ACCOUNTS', businessDate: '2025-02-30' },
          [version({ id: 'v1' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID);
  });

  it('parses only real days, so the comparisons above are meaningful', () => {
    expect(dayOf('2025-01-01')).toBe(dayOf('2025-01-01'));
    expect(dayOf('2025-02-30')).toBeNull();
    expect(dayOf('01-01-2025')).toBeNull();
    expect(isPolicyDay('2025-12-31')).toBe(true);
    expect(isPolicyDay(null)).toBe(false);
  });
});

/**
 * THE MAPPING RESOLVER — the same three refusals, one rung down.
 *
 * A mapping lives INSIDE a published version, so it can expire while the version is still in
 * force: a tenant may retire one event's rule mid-interval. "No mapping" and "an expired
 * mapping" are therefore different facts, and the codes say which.
 */
describe('financial policy resolution — the mapping', () => {
  const request = {
    sourceContext: 'financial',
    sourceType: 'CHECK_ISSUE',
    sourceState: 'ISSUED',
  };

  function mapping(
    overrides: Partial<PolicyMappingDescriptor> & Pick<PolicyMappingDescriptor, 'id'>
  ): PolicyMappingDescriptor {
    return {
      versionId: 'version-1',
      ...request,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      ...overrides,
    };
  }

  it('resolves the one mapping that covers the day, carrying its version', () => {
    const resolved = resolveEventAccountMapping(
      { ...request, businessDate: '2025-06-01' },
      [mapping({ id: 'm1' })]
    );
    expect(resolved).toEqual({
      mappingId: 'm1',
      versionId: 'version-1',
      ...request,
      effectiveFrom: '2025-01-01',
      effectiveTo: null,
      resolvedForBusinessDate: '2025-06-01',
    });
  });

  it('refuses an event nobody configured, an expired one, and an ambiguous one', () => {
    expect(
      refusalOf(() =>
        resolveEventAccountMapping({ ...request, sourceType: 'CHECK_REQUEST', businessDate: '2025-06-01' }, [
          mapping({ id: 'm1' }),
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.NO_APPLICABLE_MAPPING);

    expect(
      refusalOf(() =>
        resolveEventAccountMapping({ ...request, businessDate: '2026-01-01' }, [
          mapping({ id: 'm1', effectiveTo: '2025-12-31' }),
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.MAPPING_EXPIRED);

    expect(
      refusalOf(() =>
        resolveEventAccountMapping({ ...request, businessDate: '2025-06-01' }, [
          mapping({ id: 'm1' }),
          mapping({ id: 'm2', effectiveFrom: '2025-03-01' }),
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.AMBIGUOUS_MAPPING);
  });
});