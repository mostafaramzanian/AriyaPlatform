import { isEffectiveAt, selectEffectiveVersion, type VersionCandidate } from './pricing-version-selection';
import { PricingError } from './pricing.errors';

/**
 * PHASE 8.2: WHICH VERSION PRICES A REQUEST, tested as the pure decision it is.
 *
 * The cases below are the ones a commercial system gets wrong in production: a future price list
 * quietly used early, an expired one used late, an archived one still applied, a draft treated as a
 * price, and — the worst — two applicable versions resolved by picking the latest. Each of those is
 * a refusal here, and the refusal names what is wrong.
 */

const candidate = (over: Partial<VersionCandidate> = {}): VersionCandidate => ({
  id: 'version-1',
  version: 1,
  status: 'PUBLISHED',
  currencyCode: 'USD',
  effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
  effectiveTo: null,
  roundingMode: 'HALF_UP',
  ...over,
});

const query = (over: Partial<{ catalogCode: string; currencyCode: string; at: Date }> = {}) => ({
  catalogCode: 'aria-erp-standard',
  currencyCode: 'USD',
  at: new Date('2026-06-01T00:00:00.000Z'),
  ...over,
});

const refusal = (run: () => unknown): PricingError => {
  try {
    run();
  } catch (error) {
    if (error instanceof PricingError) return error;
    throw error;
  }
  throw new Error('expected a PricingError, but the call returned');
};

describe('PHASE 8.2 effective-version selection', () => {
  it('selects the single published version effective at the instant asked about', () => {
    const selected = selectEffectiveVersion([candidate({ version: 3 })], query());
    expect(selected.version).toBe(3);
  });

  it('treats the window as half-open: [effectiveFrom, effectiveTo)', () => {
    const version = candidate({
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      effectiveTo: new Date('2026-06-01T00:00:00.000Z'),
    });

    expect(isEffectiveAt(version, new Date('2026-01-01T00:00:00.000Z'))).toBe(true);
    expect(isEffectiveAt(version, new Date('2026-05-31T23:59:59.999Z'))).toBe(true);
    // The instant the window ends is the instant it stops applying.
    expect(isEffectiveAt(version, new Date('2026-06-01T00:00:00.000Z'))).toBe(false);
  });

  it('never selects a draft, even when a draft would otherwise be effective', () => {
    const selected = selectEffectiveVersion(
      [candidate({ id: 'draft', version: 2, status: 'DRAFT' }), candidate({ id: 'published', version: 1 })],
      query(),
    );
    expect(selected.id).toBe('published');
  });

  it('refuses when the only version is not published, and says whether it was archived', () => {
    expect(refusal(() => selectEffectiveVersion([candidate({ status: 'DRAFT' })], query())).code).toBe(
      'PRICING_VERSION_NOT_PUBLISHED',
    );
    expect(refusal(() => selectEffectiveVersion([candidate({ status: 'ARCHIVED' })], query())).code).toBe(
      'PRICING_VERSION_ARCHIVED',
    );
    // A draft AND an archived version still means nothing is published, and the archived one is the
    // more specific answer.
    expect(
      refusal(() => selectEffectiveVersion([candidate({ status: 'DRAFT' }), candidate({ status: 'ARCHIVED' })], query()))
        .code,
    ).toBe('PRICING_VERSION_ARCHIVED');
  });

  it('tells a caller that a published version exists but has not started yet', () => {
    const future = candidate({ version: 4, effectiveFrom: new Date('2026-09-01T00:00:00.000Z') });
    const error = refusal(() => selectEffectiveVersion([future], query()));
    expect(error.code).toBe('PRICING_VERSION_NOT_EFFECTIVE');
    expect(error.details).toEqual({
      catalogCode: 'aria-erp-standard',
      currencyCode: 'USD',
      nextEffectiveFrom: '2026-09-01T00:00:00.000Z',
    });
  });

  it('distinguishes an expired price list from one that has not started, including when both exist', () => {
    const expired = candidate({ version: 1, effectiveTo: new Date('2026-03-01T00:00:00.000Z') });
    expect(refusal(() => selectEffectiveVersion([expired], query())).code).toBe('PRICING_VERSION_EXPIRED');

    const future = candidate({ version: 5, effectiveFrom: new Date('2027-01-01T00:00:00.000Z') });
    // A gap with a version that WILL apply is not "expired": the caller may simply be early.
    expect(refusal(() => selectEffectiveVersion([expired, future], query())).code).toBe('PRICING_VERSION_NOT_EFFECTIVE');
  });

  it('refuses two published versions that both apply instead of choosing the latest', () => {
    const error = refusal(() =>
      selectEffectiveVersion(
        [
          candidate({ id: 'a', version: 2, effectiveFrom: new Date('2026-01-01T00:00:00.000Z') }),
          candidate({ id: 'b', version: 3, effectiveFrom: new Date('2026-02-01T00:00:00.000Z') }),
        ],
        query(),
      ),
    );
    expect(error.code).toBe('PRICING_VERSION_AMBIGUOUS');
    expect(error.details).toEqual({ catalogCode: 'aria-erp-standard', currencyCode: 'USD', versions: [2, 3] });
  });

  it('refuses a price list that does not exist', () => {
    expect(refusal(() => selectEffectiveVersion([], query())).code).toBe('PRICING_CATALOG_NOT_FOUND');
  });

  it('refuses a currency mismatch and names the currencies that DO exist — without converting', () => {
    const error = refusal(() =>
      selectEffectiveVersion(
        [candidate({ currencyCode: 'EUR' }), candidate({ id: 'x', currencyCode: 'USD' })],
        query({ currencyCode: 'GBP' }),
      ),
    );
    expect(error.code).toBe('PRICING_CURRENCY_MISMATCH');
    expect(error.details).toEqual({
      catalogCode: 'aria-erp-standard',
      requestedCurrency: 'GBP',
      availableCurrencies: ['EUR', 'USD'],
    });
  });
});
