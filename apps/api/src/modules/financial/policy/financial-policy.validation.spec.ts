import type { FinancialReferenceSnapshot } from '../../../bridges/financial-reference/financial-reference.contract';
import {
  FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
  FINANCIAL_POLICY_ERROR,
} from './financial-policy';
import {
  POLICY_UNVERIFIABLE,
  addDecimal,
  compareDecimal,
  eventAccountMappingContextFromSnapshot,
  isDecimalString,
  isZeroDecimal,
  negateDecimal,
  simulateEventAccountMapping,
  validateEventAccountMapping,
  type EventAccountMappingCandidate,
  type EventAccountMappingContext,
} from './financial-policy.validation';

/**
 * THE VALIDATION ENGINE (`§11`), rule by rule, with no database.
 *
 * WHY FIXTURES INSTEAD OF A PUBLISHED CHART. The engine's contract is "given these published
 * facts and this candidate, here is every refusal". A fixture states the facts exactly, so each
 * test proves ONE rule rather than a sequence of them, and a failure names the rule that broke.
 * The one test that goes through `eventAccountMappingContextFromSnapshot` proves the ADAPTER —
 * that the snapshot's maps are built the way the rest of this file assumes.
 */
const BANK = '11111111-1111-4111-8111-111111111111'; // posting, active, DEBIT nature
const PAYABLE = '22222222-2222-4222-8222-222222222222'; // posting, active, CREDIT nature
const DORMANT = '33333333-3333-4333-8333-333333333333'; // inactive
const SUMMARY = '44444444-4444-4444-8444-444444444444'; // not a posting account
const LEVEL_COST = '55555555-5555-4555-8555-555555555555';
const LEVEL_PROJECT = '66666666-6666-4666-8666-666666666666';
const VALUE_COST = '77777777-7777-4777-8777-777777777777';
const VALUE_PROJECT = '88888888-8888-4888-8888-888888888888';
const JOURNAL = '99999999-9999-4999-8999-999999999999';

function fixtureContext(
  overrides: Partial<EventAccountMappingContext> = {}
): EventAccountMappingContext {
  return {
    tenantId: 'tenant-1',
    chartVersionId: 'chart-version-1',
    chartVersionNumber: 3,
    dimensionVersionId: 'dimension-version-1',
    accounts: new Map([
      [
        BANK,
        {
          code: '1101',
          title: 'بانک',
          nature: 'DEBIT' as const,
          isPosting: true,
          isActive: true,
          tierIsPostingCapable: true,
        },
      ],
      [
        PAYABLE,
        {
          code: '2101',
          title: 'حساب‌های پرداختنی',
          nature: 'CREDIT' as const,
          isPosting: true,
          isActive: true,
          tierIsPostingCapable: true,
        },
      ],
      [
        DORMANT,
        {
          code: '1102',
          title: 'بانک مسدود',
          nature: 'DEBIT' as const,
          isPosting: true,
          isActive: false,
          tierIsPostingCapable: true,
        },
      ],
      [
        SUMMARY,
        {
          code: '11',
          title: 'گروه دارایی‌ها',
          nature: 'DEBIT' as const,
          isPosting: false,
          isActive: true,
          tierIsPostingCapable: true,
        },
      ],
    ]),
    levels: new Map([
      [LEVEL_COST, { ordinal: 1, isActive: true }],
      [LEVEL_PROJECT, { ordinal: 2, isActive: true }],
    ]),
    activeValueLevel: new Map([
      [VALUE_COST, LEVEL_COST],
      [VALUE_PROJECT, LEVEL_PROJECT],
    ]),
    // The matrix says: the bank line must state the cost centre; the payable line may state a
    // project. Any pair NOT listed below is FORBIDDEN — absence is not permission.
    rules: new Map<string, ReadonlyMap<string, 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN'>>([
      [BANK, new Map<string, 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN'>([[LEVEL_COST, 'REQUIRED']])],
      [
        PAYABLE,
        new Map<string, 'REQUIRED' | 'OPTIONAL' | 'FORBIDDEN'>([[LEVEL_PROJECT, 'OPTIONAL']]),
      ],
    ]),
    baseCurrencyCode: 'IRR',
    ...overrides,
  };
}

function candidate(
  overrides: Partial<EventAccountMappingCandidate> = {}
): EventAccountMappingCandidate {
  return {
    schemaVersion: FINANCIAL_EVENT_ACCOUNT_MAPPING_SCHEMA_VERSION,
    sourceContext: 'financial',
    sourceType: 'CHECK_ISSUE',
    sourceState: 'ISSUED',
    journalId: JOURNAL,
    ruleVersion: 'chart-version-1',
    amountSource: 'PERSISTED_ALLOCATION_AMOUNT',
    effectiveFrom: '2025-01-01',
    effectiveTo: null,
    rounding: null,
    lines: [
      {
        role: 'DEBIT',
        accountIdentityId: BANK,
        dimensions: [{ levelIdentityId: LEVEL_COST, valueId: VALUE_COST }],
      },
      { role: 'CREDIT', accountIdentityId: PAYABLE },
    ],
    ...overrides,
  };
}

/** The codes a run refused with, so a test asserts the CODE and never a sentence. */
function codesOf(result: ReturnType<typeof validateEventAccountMapping>): string[] {
  return result.errors.map((finding) => finding.code);
}
describe('financial policy validation — exact money', () => {
  it('adds decimals exactly, where a JS number would not', () => {
    // The whole reason the engine does not use `Number`: 0.1 + 0.2 is 0.30000000000000004.
    expect(addDecimal('0.1', '0.2')).toBe('0.3');
    expect(addDecimal('1.005', '0.005')).toBe('1.010');
    expect(addDecimal('1000', '0')).toBe('1000');
    expect(addDecimal('1000', '-1000')).toBe('0');
    expect(addDecimal('bad', '1')).toBeNull();
  });

  it('compares and negates without losing the sign of zero', () => {
    expect(compareDecimal('1.10', '1.1')).toBe(0);
    expect(compareDecimal('1', '2')).toBe(-1);
    expect(compareDecimal('2', '1')).toBe(1);
    expect(isZeroDecimal('0.000')).toBe(true);
    expect(isZeroDecimal('0.001')).toBe(false);
    expect(isZeroDecimal('nope')).toBe(false);
    expect(isDecimalString('12.5')).toBe(true);
    expect(isDecimalString('12,5')).toBe(false);
    // Negating a NEGATIVE must not produce `--5`.
    expect(negateDecimal('-5')).toBe('5');
    expect(negateDecimal('5')).toBe('-5');
    expect(negateDecimal('x')).toBeNull();
  });
});

describe('financial policy validation — the candidate', () => {
  it('accepts a mapping the published chart and matrix support', () => {
    const result = validateEventAccountMapping(candidate(), fixtureContext(), {
      businessDate: '2025-06-01',
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    // The three checks the engine CANNOT run are always named, so a pass is never read as more
    // than it is (§B: the register lives in accounting_db and has no lifecycle column).
    expect(result.unverifiable.map((check) => check.code)).toEqual([
      POLICY_UNVERIFIABLE.JOURNAL_NOT_READABLE,
      POLICY_UNVERIFIABLE.JOURNAL_ACTIVE_STATE_ABSENT,
      POLICY_UNVERIFIABLE.BOOK_FUNCTIONAL_CURRENCY_NOT_READABLE,
    ]);
  });

  it('refuses a contract version this runtime does not implement', () => {
    expect(
      codesOf(
        validateEventAccountMapping(
          candidate({ schemaVersion: 'financial-event-account-mapping/v0' }),
          fixtureContext()
        )
      )
    ).toEqual([FINANCIAL_POLICY_ERROR.SCHEMA_VERSION_UNSUPPORTED]);
  });

  it('separates an unknown event from an ineligible state', () => {
    expect(
      codesOf(
        validateEventAccountMapping(candidate({ sourceType: 'PURCHASE_INVOICE' }), fixtureContext())
      )
    ).toContain(FINANCIAL_POLICY_ERROR.SOURCE_EVENT_UNKNOWN);

    const wrongState = validateEventAccountMapping(
      candidate({ sourceState: 'DRAFT' }),
      fixtureContext()
    );
    expect(codesOf(wrongState)).toContain(FINANCIAL_POLICY_ERROR.SOURCE_STATE_NOT_ELIGIBLE);
    expect(codesOf(wrongState)).not.toContain(FINANCIAL_POLICY_ERROR.SOURCE_EVENT_UNKNOWN);
  });

  it('refuses an amount source the source does not have — the G-3 refusal, as a code', () => {
    // `CheckRequest` carries no header amount; a mapping that claims one would post an invented
    // figure. This assertion is the executable form of that finding.
    expect(
      codesOf(
        validateEventAccountMapping(
          candidate({ amountSource: 'DOCUMENT_HEADER_AMOUNT' }),
          fixtureContext()
        )
      )
    ).toContain(FINANCIAL_POLICY_ERROR.AMOUNT_SOURCE_UNAVAILABLE);
  });

  it('refuses a mapping with no rule version and one with no register', () => {
    const noRule = validateEventAccountMapping(candidate({ ruleVersion: '  ' }), fixtureContext());
    expect(codesOf(noRule)).toEqual([FINANCIAL_POLICY_ERROR.RULE_VERSION_MISSING]);

    const noRegister = validateEventAccountMapping(
      candidate({ journalId: 'GENERAL' }),
      fixtureContext()
    );
    expect(codesOf(noRegister)).toEqual([FINANCIAL_POLICY_ERROR.JOURNAL_REQUIRED]);
  });

  it('refuses an unknown, an inactive and a non-posting account — separately', () => {
    const unknown = validateEventAccountMapping(
      candidate({
        lines: [
          { role: 'DEBIT', accountIdentityId: '00000000-0000-4000-8000-000000000000' },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    expect(codesOf(unknown)).toContain(FINANCIAL_POLICY_ERROR.ACCOUNT_UNKNOWN);

    const inactive = validateEventAccountMapping(
      candidate({
        lines: [
          { role: 'DEBIT', accountIdentityId: DORMANT },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    expect(codesOf(inactive)).toContain(FINANCIAL_POLICY_ERROR.ACCOUNT_INACTIVE);

    const notPosting = validateEventAccountMapping(
      candidate({
        lines: [
          { role: 'DEBIT', accountIdentityId: SUMMARY },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    expect(codesOf(notPosting)).toContain(FINANCIAL_POLICY_ERROR.ACCOUNT_NOT_POSTING);
  });
  it('enforces the rule matrix in BOTH directions, including "unlisted means forbidden"', () => {
    // REQUIRED and omitted → refused.
    const missingRequired = validateEventAccountMapping(
      candidate({
        lines: [
          { role: 'DEBIT', accountIdentityId: BANK },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    expect(codesOf(missingRequired)).toContain(
      FINANCIAL_POLICY_ERROR.DIMENSION_REQUIRED_MISSING
    );

    // FORBIDDEN because the pair is not in the matrix at all.
    const forbidden = validateEventAccountMapping(
      candidate({
        lines: [
          {
            role: 'DEBIT',
            accountIdentityId: BANK,
            dimensions: [
              { levelIdentityId: LEVEL_COST, valueId: VALUE_COST },
              { levelIdentityId: LEVEL_PROJECT, valueId: VALUE_PROJECT },
            ],
          },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    expect(codesOf(forbidden)).toContain(FINANCIAL_POLICY_ERROR.DIMENSION_FORBIDDEN);
  });

  it('refuses a value that does not belong to the level it is stated under', () => {
    const crossed = validateEventAccountMapping(
      candidate({
        lines: [
          {
            role: 'DEBIT',
            accountIdentityId: BANK,
            dimensions: [{ levelIdentityId: LEVEL_COST, valueId: VALUE_PROJECT }],
          },
          { role: 'CREDIT', accountIdentityId: PAYABLE },
        ],
      }),
      fixtureContext()
    );
    // Exactly one finding: the value belongs to another level. The REQUIRED check is about the
    // LEVEL being stated at all, and it is — so the run reports the real defect once instead of
    // piling a second, misleading one on top of it.
    expect(codesOf(crossed)).toEqual([FINANCIAL_POLICY_ERROR.DIMENSION_VALUE_UNKNOWN]);
  });

  it('refuses a rounding policy the Writer does not implement, and LINE without its account', () => {
    const unsupported = validateEventAccountMapping(
      candidate({
        rounding: { policy: 'BANKERS', currencyCode: 'IRR', differenceAccountIdentityId: null },
      }),
      fixtureContext()
    );
    expect(codesOf(unsupported)).toEqual(
      expect.arrayContaining([FINANCIAL_POLICY_ERROR.ROUNDING_POLICY_UNSUPPORTED])
    );

    const lineWithoutAccount = validateEventAccountMapping(
      candidate({
        rounding: { policy: 'LINE', currencyCode: 'IRR', differenceAccountIdentityId: null },
      }),
      fixtureContext()
    );
    expect(codesOf(lineWithoutAccount)).toEqual(
      expect.arrayContaining([FINANCIAL_POLICY_ERROR.ROUNDING_ACCOUNT_INVALID])
    );

    // …and it accepts a valid LINE configuration whose residual account is a real posting account.
    const valid = validateEventAccountMapping(
      candidate({
        rounding: { policy: 'LINE', currencyCode: 'IRR', differenceAccountIdentityId: BANK },
      }),
      fixtureContext()
    );
    expect(codesOf(valid)).toEqual([]);
  });

  it('warns, without refusing, when rounding is declared in another currency', () => {
    const result = validateEventAccountMapping(
      candidate({
        rounding: { policy: 'NONE', currencyCode: 'USD', differenceAccountIdentityId: null },
      }),
      fixtureContext()
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.map((finding) => finding.code)).toEqual([
      FINANCIAL_POLICY_ERROR.FX_AUTHORITY_UNAVAILABLE,
    ]);
  });

  it('refuses a one-sided rule and an empty effective window', () => {
    expect(
      codesOf(
        validateEventAccountMapping(
          candidate({ lines: [{ role: 'DEBIT', accountIdentityId: BANK }] }),
          fixtureContext()
        )
      )
    ).toContain(FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED);

    expect(
      codesOf(
        validateEventAccountMapping(
          candidate({ effectiveFrom: '2025-06-01', effectiveTo: '2025-06-01' }),
          fixtureContext()
        )
      )
    ).toContain(FINANCIAL_POLICY_ERROR.EFFECTIVE_INTERVAL_INVALID);
  });

  it('dates the refusal: not yet effective, and expired', () => {
    expect(
      codesOf(
        validateEventAccountMapping(candidate({ effectiveFrom: '2025-07-01' }), fixtureContext(), {
          businessDate: '2025-06-01',
        })
      )
    ).toContain(FINANCIAL_POLICY_ERROR.NOT_YET_EFFECTIVE);

    expect(
      codesOf(
        validateEventAccountMapping(
          candidate({ effectiveFrom: '2025-01-01', effectiveTo: '2025-05-01' }),
          fixtureContext(),
          { businessDate: '2025-06-01' }
        )
      )
    ).toContain(FINANCIAL_POLICY_ERROR.MAPPING_EXPIRED);
  });
  });

/**
 * THE DRY RUN (`§A.4`) — the part a reviewer will actually read, and the part that must never be
 * mistaken for a posting.
 */
describe('financial policy validation — the dry run', () => {
  it('derives the two lines, proves the balance, and states that it stored nothing', () => {
    const simulation = simulateEventAccountMapping(
      {
        candidate: candidate(),
        businessDate: '2025-06-01',
        amount: '1250000',
        documentCurrencyCode: 'IRR',
      },
      fixtureContext()
    );

    expect(simulation.persisted).toBe(false);
    expect(simulation.validation.ok).toBe(true);
    expect(simulation.totals).toEqual({ debit: '1250000', credit: '1250000', balanced: true });
    expect(simulation.lines.map((line) => [line.role, line.debit, line.credit])).toEqual([
      ['DEBIT', '1250000', '0'],
      ['CREDIT', '0', '1250000'],
    ]);
    // Provenance is quoted from the REGISTRY, not from the candidate: a candidate cannot improve
    // its own claim about where the amount came from.
    expect(simulation.amountProvenance).toEqual({
      source: 'PERSISTED_ALLOCATION_AMOUNT',
      owner: 'CheckAllocation.checkAmount',
      value: '1250000',
      currencyCode: 'IRR',
    });
    expect(simulation.configuration.versionId).toBe('chart-version-1');
    expect(simulation.ruleVersion).toBe('chart-version-1');
  });

  it('stores nothing itself, and names only the posting blockers that remain after FL-015', () => {
    const simulation = simulateEventAccountMapping(
      {
        candidate: candidate(),
        businessDate: '2025-06-01',
        amount: '10',
        documentCurrencyCode: 'IRR',
      },
      fixtureContext()
    );
    // The DRY RUN still persists nothing (`available: false` is about this call). Since FL-015 the
    // mapping is stored through the versioned accounting-rules routes, so the schema blockers are gone
    // and only the posting dependencies remain listed.
    expect(simulation.persistence).toEqual({
      available: false,
      code: FINANCIAL_POLICY_ERROR.PERSISTENCE_UNAVAILABLE,
      blockedBy: ['GENUINE_SOURCE_ABSENT', 'P17_C_JOURNAL_LIFECYCLE'],
    });
  });

  it('refuses a foreign-currency document while G-5 has chosen no authority', () => {
    const simulation = simulateEventAccountMapping(
      {
        candidate: candidate(),
        businessDate: '2025-06-01',
        amount: '100',
        documentCurrencyCode: 'USD',
      },
      fixtureContext()
    );
    expect(simulation.validation.ok).toBe(false);
    expect(simulation.validation.errors.map((finding) => finding.code)).toContain(
      FINANCIAL_POLICY_ERROR.FX_AUTHORITY_UNAVAILABLE
    );
  });
  it('refuses to split one amount across two lines it cannot proportion', () => {
    const simulation = simulateEventAccountMapping(
      {
        candidate: candidate({
          lines: [
            {
              role: 'DEBIT',
              accountIdentityId: BANK,
              dimensions: [{ levelIdentityId: LEVEL_COST, valueId: VALUE_COST }],
            },
            {
              role: 'DEBIT',
              accountIdentityId: BANK,
              dimensions: [{ levelIdentityId: LEVEL_COST, valueId: VALUE_COST }],
            },
            { role: 'CREDIT', accountIdentityId: PAYABLE },
          ],
        }),
        businessDate: '2025-06-01',
        amount: '100',
        documentCurrencyCode: 'IRR',
      },
      fixtureContext()
    );
    // No lines are derived at all: half a derivation would be an invented allocation.
    expect(simulation.lines).toEqual([]);
    expect(simulation.validation.errors.map((finding) => finding.code)).toContain(
      FINANCIAL_POLICY_ERROR.DEBIT_CREDIT_UNBALANCED
    );
  });

  it('refuses a zero or unparseable amount instead of posting nothing silently', () => {
    for (const amount of ['0', '0.00', 'twelve']) {
      const simulation = simulateEventAccountMapping(
        {
          candidate: candidate(),
          businessDate: '2025-06-01',
          amount,
          documentCurrencyCode: 'IRR',
        },
        fixtureContext()
      );
      expect({ amount, ok: simulation.validation.ok }).toEqual({ amount, ok: false });
      expect(simulation.validation.errors.map((finding) => finding.code)).toContain(
        FINANCIAL_POLICY_ERROR.AMOUNT_MISSING
      );
    }
  });
});

/** The adapter that turns a WP-D snapshot into the context, proved once so nothing is assumed. */
describe('financial policy validation — the context adapter', () => {
  it('builds the account, level, value and rule maps from a published snapshot', () => {
    const snapshot: FinancialReferenceSnapshot = {
      contractVersion: 'financial-reference/v1',
      tenantId: 'tenant-1',
      chartVersionId: 'chart-version-1',
      chartVersionStatus: 'PUBLISHED',
      chartVersionNumber: 3,
      chartPublishedAt: '2025-01-01T00:00:00.000Z',
      dimensionVersionId: 'dimension-version-1',
      dimensionVersionStatus: 'PUBLISHED',
      dimensionVersionNumber: 2,
      accounts: [
        {
          accountIdentityId: BANK,
          code: '1101',
          title: 'بانک',
          tierOrdinal: 4,
          nature: 'DEBIT',
          isPosting: true,
          isActive: true,
          isControl: false,
          tierIsPostingCapable: true,
        },
      ],
      levels: [
        {
          levelIdentityId: LEVEL_COST,
          ordinal: 1,
          code: '1',
          title: 'مرکز هزینه',
          valueKind: 'FREE',
          isActive: true,
        },
      ],
      values: [
        {
          valueId: VALUE_COST,
          levelIdentityId: LEVEL_COST,
          code: '01',
          title: 'ستاد',
          isActive: true,
          parentValueId: null,
        },
        {
          valueId: VALUE_PROJECT,
          levelIdentityId: LEVEL_PROJECT,
          code: '02',
          title: 'غیرفعال',
          isActive: false,
          parentValueId: null,
        },
      ],
      rules: [{ accountIdentityId: BANK, levelIdentityId: LEVEL_COST, requirement: 'REQUIRED' }],
    };

    const context = eventAccountMappingContextFromSnapshot(snapshot, 'IRR');

    expect(context.chartVersionId).toBe('chart-version-1');
    expect(context.accounts.get(BANK)?.code).toBe('1101');
    expect(context.levels.get(LEVEL_COST)).toEqual({ ordinal: 1, isActive: true });
    // An INACTIVE value is not in the map at all: a retired value cannot be posted, and "absent"
    // is how the validator refuses it.
    expect(context.activeValueLevel.has(VALUE_PROJECT)).toBe(false);
    expect(context.rules.get(BANK)?.get(LEVEL_COST)).toBe('REQUIRED');
    expect(context.baseCurrencyCode).toBe('IRR');
  });
});