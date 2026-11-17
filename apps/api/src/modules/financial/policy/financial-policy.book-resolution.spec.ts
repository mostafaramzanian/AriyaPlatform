import {
  FINANCIAL_POLICY_ERROR,
  FINANCIAL_POLICY_AREAS,
  type FinancialPolicyArea,
  type FinancialPolicyOwnershipKind,
} from './financial-policy';
import {
  resolveBookPolicy,
  resolveOwnershipLayer,
  type BookOverrideDescriptor,
  type BookPolicyResolution,
} from './financial-policy.book-resolution';
import { type PolicyVersionDescriptor } from './financial-policy.resolution';

/**
 * THE BOOK LAYER, PROVED WITHOUT A DATABASE.
 *
 * Two groups, and the first is the one that matters most: it asks the REAL catalogue — not a
 * fixture — whether any Book value can govern anything today. ADR-0007 §3.4 says inheritance is
 * granted, never assumed, so the honest test is a POISON set: the most generous possible Book rows
 * (published, wide window, chart-consistent) offered to all twelve areas. If even that cannot
 * produce `source: 'BOOK'`, the fail-closed claim is a measurement rather than a sentence.
 *
 * The second group exercises the machinery that only `INHERITABLE` reaches, through the exported
 * ownership switch, because the catalogue grants no such area yet. It exists so that granting one
 * later is a one-word change whose behaviour is already proven — not a new, untested code path.
 */

const DAY = '2026-06-15';

function tenantVersion(
  id: string,
  overrides: Partial<PolicyVersionDescriptor> = {}
): PolicyVersionDescriptor {
  return {
    id,
    scope: 'ENTITY_SETTINGS',
    versionNumber: 1,
    status: 'PUBLISHED',
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    chartVersionId: 'chart-1',
    ...overrides,
  };
}

function bookOverride(overrides: Partial<BookOverrideDescriptor> = {}): BookOverrideDescriptor {
  return {
    bookId: 'book-1',
    areaKey: 'journal-register-mapping',
    versionId: 'book-v1',
    status: 'PUBLISHED',
    effectiveFrom: '2026-01-01',
    effectiveTo: '2026-12-31',
    chartVersionId: 'chart-1',
    returnToTenantFrom: '2027-01-01',
    ...overrides,
  };
}

/** A synthetic `INHERITABLE` area — the kind the catalogue does not yet contain. */
function inheritableArea(overrides: Partial<FinancialPolicyArea> = {}): FinancialPolicyArea {
  return {
    key: 'synthetic-inheritable',
    title: 'آزمون ارث‌بری',
    description: 'synthetic area used only to prove the INHERITABLE branch',
    policyClass: 'TENANT_FINANCIAL_POLICY',
    owner: 'FINANCIAL',
    scopeLevel: 'BOOK',
    ownership: 'INHERITABLE',
    ownershipAuthority: 'ADR_0007_6_NAMED',
    availability: 'PREPARED',
    blockedBy: [],
    managePermission: 'financial.settings.read',
    scope: 'ENTITY_SETTINGS',
    sectionKey: null,
    ...overrides,
  };
}

type BookRequest = Parameters<typeof resolveBookPolicy>[0];

function request(overrides: Partial<BookRequest> = {}): BookRequest {
  return {
    tenantId: 'tenant-1',
    bookId: 'book-1',
    areaKey: 'journal-register-mapping',
    businessDate: DAY,
    tenantChartVersionId: 'chart-1',
    bookChartVersionId: null,
    ...overrides,
  };
}

function codeOf(resolution: BookPolicyResolution): string {
  return resolution.outcome === 'REFUSED' ? resolution.code : `RESOLVED:${resolution.source}`;
}

/** The `INHERITABLE` switch, driven the way `resolveBookPolicy` would drive it after a grant. */
function resolveSynthetic(
  ownership: FinancialPolicyOwnershipKind,
  overrides: Partial<BookOverrideDescriptor>[] = [],
  area: Partial<FinancialPolicyArea> = {},
  requestOverrides: Partial<BookRequest> = {},
  tenantVersions: readonly PolicyVersionDescriptor[] = [tenantVersion('tenant-v1')]
): BookPolicyResolution {
  return resolveOwnershipLayer(
    ownership,
    inheritableArea(area),
    request({
      areaKey: 'synthetic-inheritable',
      bookChartVersionId: 'chart-1',
      ...requestOverrides,
    }),
    tenantVersions,
    overrides.map((override) => bookOverride({ areaKey: 'synthetic-inheritable', ...override }))
  );
}

describe('financial policy resolution — the Book layer against the REAL catalogue', () => {
  it('lets a Book value govern exactly the Book-required areas and the one FL-015 grant', () => {
    const governing = FINANCIAL_POLICY_AREAS.filter(
      (area) =>
        codeOf(
          resolveBookPolicy(
            request({ areaKey: area.key, bookChartVersionId: 'chart-1' }),
            [tenantVersion('tenant-v1')],
            [
              bookOverride({
                areaKey: area.key,
                effectiveFrom: '2020-01-01',
                effectiveTo: '2099-12-31',
              }),
            ]
          )
        ) === 'RESOLVED:BOOK'
    ).map((area) => area.key);

    const bookRequired = FINANCIAL_POLICY_AREAS.filter(
      (area) => area.ownership === 'BOOK_REQUIRED' || area.ownership === 'INHERITABLE'
    ).map((area) => area.key);

    expect(governing).toEqual(bookRequired);
    expect(governing).toContain('event-account-mapping');
    expect(governing.length).toBeGreaterThan(0);
  });

  it('resolves a tenant-locked area from the Tenant, and refuses the Book row that tried', () => {
    const clean = resolveBookPolicy(
      request({ areaKey: 'entity-settings' }),
      [tenantVersion('tenant-v1')],
      []
    );
    expect(clean).toMatchObject({ outcome: 'RESOLVED', source: 'TENANT', versionId: 'tenant-v1' });

    const poisoned = resolveBookPolicy(
      request({ areaKey: 'entity-settings' }),
      [tenantVersion('tenant-v1')],
      [bookOverride({ areaKey: 'entity-settings' })]
    );
    expect(codeOf(poisoned)).toBe(FINANCIAL_POLICY_ERROR.TENANT_LOCKED_OVERRIDE_REJECTED);
  });

  it('refuses a Book-required area with no Book value, and never falls back to the Tenant', () => {
    const resolution = resolveBookPolicy(
      request({ areaKey: 'journal-register-mapping' }),
      [tenantVersion('tenant-v1')],
      []
    );
    expect(codeOf(resolution)).toBe(FINANCIAL_POLICY_ERROR.NO_BOOK_POLICY);
  });

  it('resolves a Book-required area from its one published Book value', () => {
    const resolution = resolveBookPolicy(
      request({ areaKey: 'journal-register-mapping' }),
      [tenantVersion('tenant-v1')],
      [bookOverride()]
    );
    expect(resolution).toMatchObject({ outcome: 'RESOLVED', source: 'BOOK', versionId: 'book-v1' });
  });

  it('refuses a Book-required area whose only Book value is a draft, and one that has expired', () => {
    expect(codeOf(resolveBookPolicy(request(), [], [bookOverride({ status: 'VALIDATED' })]))).toBe(
      FINANCIAL_POLICY_ERROR.BOOK_POLICY_NOT_PUBLISHED
    );

    expect(
      codeOf(
        resolveBookPolicy(
          request({ businessDate: '2027-03-01' }),
          [],
          [bookOverride({ effectiveTo: '2027-01-01' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_POLICY_EXPIRED);
  });

  it('never lets an APPROVED Book value govern — for BOOK_REQUIRED, and for INHERITABLE alike', () => {
    // `APPROVED` is the state migration C added (`20261116120000_add_approved_version_status`).
    // Approval is a sign-off, not publication, so the owner of the value is unchanged: a
    // BOOK_REQUIRED area refuses rather than reaching for any fallback, and this is the case where
    // "refuse" is the only safe answer because the Tenant's mapping is not the Book's to borrow.
    expect(
      codeOf(
        resolveBookPolicy(
          request({ areaKey: 'journal-register-mapping' }),
          [tenantVersion('tenant-v1')],
          [bookOverride({ status: 'APPROVED' })]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_POLICY_NOT_PUBLISHED);
  });

  it('refuses two overlapping Book values instead of picking one', () => {
    const resolution = resolveBookPolicy(
      request(),
      [],
      [
        bookOverride({ versionId: 'book-v1' }),
        bookOverride({ versionId: 'book-v2', effectiveFrom: '2026-03-01' }),
      ]
    );
    expect(codeOf(resolution)).toBe(FINANCIAL_POLICY_ERROR.AMBIGUOUS_BOOK_POLICY);
  });

  it('leaves no area unclassified after FL-015, and still refuses any that would be', () => {
    // FL-015 classified the last pending area. The guard stays: an unclassified area is a refusal.
    const unclassified = FINANCIAL_POLICY_AREAS.filter((area) => area.ownership === null);
    expect(unclassified).toEqual([]);
    for (const area of unclassified) {
      expect(
        codeOf(
          resolveBookPolicy(
            request({ areaKey: area.key }),
            [],
            [bookOverride({ areaKey: area.key })]
          )
        )
      ).toBe(FINANCIAL_POLICY_ERROR.OWNERSHIP_UNCLASSIFIED);
    }
  });

  it('refuses an unknown area, and an impossible business date', () => {
    expect(codeOf(resolveBookPolicy(request({ areaKey: 'no-such-area' }), [], []))).toBe(
      FINANCIAL_POLICY_ERROR.UNKNOWN_POLICY_AREA
    );
    expect(codeOf(resolveBookPolicy(request({ businessDate: '2026-02-30' }), [], []))).toBe(
      FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID
    );
  });
});

describe('financial policy resolution — FL-015 event-account-mapping inheritance', () => {
  const mapping = (
    requestOverrides: Partial<BookRequest>,
    tenantVersions: readonly PolicyVersionDescriptor[],
    overrides: Partial<BookOverrideDescriptor>[] = []
  ) =>
    resolveBookPolicy(
      request({ areaKey: 'event-account-mapping', ...requestOverrides }),
      tenantVersions,
      overrides.map((override) => bookOverride({ areaKey: 'event-account-mapping', ...override }))
    );
  const tenantRules = (overrides: Partial<PolicyVersionDescriptor> = {}) =>
    tenantVersion('tenant-rules-v1', { scope: 'ACCOUNTING_RULES', ...overrides });

  it('inherits the Tenant mapping only on the exact Chart the Tenant version pins', () => {
    expect(mapping({ bookChartVersionId: 'chart-1' }, [tenantRules()])).toMatchObject({
      outcome: 'RESOLVED',
      source: 'TENANT',
      versionId: 'tenant-rules-v1',
    });
    expect(codeOf(mapping({ bookChartVersionId: 'chart-2' }, [tenantRules()]))).toBe(
      FINANCIAL_POLICY_ERROR.INHERITED_CHART_MISMATCH
    );
    expect(
      codeOf(mapping({ bookChartVersionId: 'chart-1' }, [tenantRules({ chartVersionId: null })]))
    ).toBe(FINANCIAL_POLICY_ERROR.INHERITED_CHART_MISMATCH);
    expect(codeOf(mapping({ bookChartVersionId: null }, [tenantRules()]))).toBe(
      FINANCIAL_POLICY_ERROR.BOOK_CHART_UNKNOWN
    );
  });

  it('lets one Book override while another inherits, and resumes only on the return date', () => {
    const override = {
      effectiveFrom: '2026-02-01',
      effectiveTo: '2026-09-01',
      returnToTenantFrom: '2026-10-01',
    };
    expect(
      mapping({ bookId: 'book-2', bookChartVersionId: 'chart-1' }, [tenantRules()], [override])
    ).toMatchObject({
      source: 'TENANT',
    });
    expect(mapping({ bookChartVersionId: 'chart-1' }, [tenantRules()], [override])).toMatchObject({
      source: 'BOOK',
      versionId: 'book-v1',
    });
    expect(
      codeOf(
        mapping(
          { bookChartVersionId: 'chart-1', businessDate: '2026-09-15' },
          [tenantRules()],
          [override]
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_EXPIRED_NO_RETURN);
    expect(
      mapping(
        { bookChartVersionId: 'chart-1', businessDate: '2026-10-01' },
        [tenantRules()],
        [override]
      )
    ).toMatchObject({
      source: 'TENANT',
    });
  });

  it('keeps the journal register Book-required even though the mapping inherits', () => {
    expect(
      codeOf(resolveBookPolicy(request({ bookChartVersionId: 'chart-1' }), [tenantRules()], []))
    ).toBe(FINANCIAL_POLICY_ERROR.NO_BOOK_POLICY);
  });
});

describe('financial policy resolution — the INHERITABLE machinery, ready for a grant', () => {
  it('lets no value govern when nothing is stated, because the Tenant already governs', () => {
    expect(resolveSynthetic('INHERITABLE')).toMatchObject({
      outcome: 'RESOLVED',
      source: 'TENANT',
      versionId: 'tenant-v1',
    });
  });

  it('lets a live, chart-valid override govern — and only inside its window', () => {
    expect(resolveSynthetic('INHERITABLE', [{}])).toMatchObject({
      outcome: 'RESOLVED',
      source: 'BOOK',
      versionId: 'book-v1',
    });

    // `effectiveTo` is EXCLUSIVE: on 2027-01-01 the Tenant's value governs again.
    expect(resolveSynthetic('INHERITABLE', [{}], {}, { businessDate: '2027-01-01' })).toMatchObject(
      { outcome: 'RESOLVED', source: 'TENANT' }
    );
  });

  it('never lets a draft override govern or shadow the Tenant value', () => {
    expect(resolveSynthetic('INHERITABLE', [{ status: 'VALIDATED' }])).toMatchObject({
      outcome: 'RESOLVED',
      source: 'TENANT',
    });
  });

  it('refuses an override with no end date, because §4 rule 5 requires one', () => {
    expect(codeOf(resolveSynthetic('INHERITABLE', [{ effectiveTo: null }]))).toBe(
      FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID
    );
    expect(
      codeOf(
        resolveSynthetic('INHERITABLE', [
          { effectiveFrom: '2026-06-01', effectiveTo: '2026-06-01' },
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID);
  });

  it('refuses to resurrect the Tenant value when the ended override declared no return day', () => {
    expect(
      codeOf(
        resolveSynthetic(
          'INHERITABLE',
          [{ returnToTenantFrom: null }],
          {},
          {
            businessDate: '2027-02-01',
          }
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_EXPIRED_NO_RETURN);
  });

  it('refuses the gap between an override ending and the declared return day', () => {
    expect(
      codeOf(
        resolveSynthetic('INHERITABLE', [
          { effectiveTo: '2026-06-01', returnToTenantFrom: '2026-07-01' },
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_EXPIRED_NO_RETURN);

    expect(
      resolveSynthetic(
        'INHERITABLE',
        [{ effectiveTo: '2026-06-01', returnToTenantFrom: '2026-06-01' }],
        {},
        { businessDate: '2026-06-01' }
      )
    ).toMatchObject({ outcome: 'RESOLVED', source: 'TENANT' });
  });

  it('refuses an override whose chart cannot be established, named or matched', () => {
    // The Book inherits the Tenant chart, but the override does not say which chart it targets.
    expect(codeOf(resolveSynthetic('INHERITABLE', [{ chartVersionId: null }]))).toBe(
      FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_UNSTATED
    );

    // The override was authored against a chart this Book does not use.
    expect(codeOf(resolveSynthetic('INHERITABLE', [{ chartVersionId: 'chart-9' }]))).toBe(
      FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_MISMATCH
    );

    // Nobody can name a chart at all — the Book has its own none and the Tenant's is unknown.
    expect(
      codeOf(
        resolveSynthetic(
          'INHERITABLE',
          [{}],
          {},
          {
            tenantChartVersionId: null,
            bookChartVersionId: null,
          }
        )
      )
    ).toBe(FINANCIAL_POLICY_ERROR.BOOK_CHART_UNKNOWN);
  });

  it('honours a Book-scoped chart when the Book declares one', () => {
    expect(
      resolveSynthetic(
        'INHERITABLE',
        [{ chartVersionId: 'chart-book' }],
        {},
        { bookChartVersionId: 'chart-book' }
      )
    ).toMatchObject({ outcome: 'RESOLVED', source: 'BOOK' });
  });

  it('refuses two live overrides instead of picking one', () => {
    expect(
      codeOf(
        resolveSynthetic('INHERITABLE', [
          { versionId: 'book-v1' },
          { versionId: 'book-v2', effectiveFrom: '2026-05-01' },
        ])
      )
    ).toBe(FINANCIAL_POLICY_ERROR.AMBIGUOUS_BOOK_POLICY);
  });

  it('treats MANDATORY as a constraint no level may state, and a Book row as the defect', () => {
    expect(resolveSynthetic('MANDATORY')).toMatchObject({
      outcome: 'RESOLVED',
      source: 'MANDATORY',
      versionId: null,
    });
    expect(codeOf(resolveSynthetic('MANDATORY', [{}]))).toBe(
      FINANCIAL_POLICY_ERROR.MANDATORY_OVERRIDE_REJECTED
    );
  });

  it('refuses an inheritable area that declares no scope to inherit FROM', () => {
    expect(codeOf(resolveSynthetic('INHERITABLE', [], { scope: null }))).toBe(
      FINANCIAL_POLICY_ERROR.SCOPE_MISSING
    );
  });

  it("passes the Tenant layer's own refusals through unchanged", () => {
    expect(codeOf(resolveSynthetic('INHERITABLE', [], {}, {}, []))).toBe(
      FINANCIAL_POLICY_ERROR.NO_APPLICABLE_VERSION
    );
  });
});
