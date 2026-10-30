import {
  calculatePricingEstimate,
  type EngineDiscount,
  type EngineItem,
  type EngineTax,
  type EngineVersion,
} from './pricing-engine';
import { PricingError } from './pricing.errors';

/**
 * PHASE 8.2: the calculation's own tests.
 *
 * EVERY RULE THE PHASE CLAIMS LIVES HERE AS AN EXECUTED ASSERTION rather than as a sentence in a
 * report: one-time and recurring stay in their buckets, a subscription totals in one period,
 * quantities come from the licensed-user count and nothing else, discounts do not compound, tax is
 * computed on the discounted base, rounding happens once at the currency's scale, and the same
 * inputs always produce the same document.
 */

const priced = (over: Partial<EngineItem> & Pick<EngineItem, 'refCode' | 'kind'>): EngineItem => ({
  displayName: over.refCode,
  chargeModel: 'ONE_TIME',
  recurrence: 'NONE',
  quantityBasis: 'FLAT',
  unitPrice: '0.0000',
  includedUsers: 0,
  minUsers: null,
  maxUsers: null,
  unitLabel: null,
  requiresRefs: [],
  sortOrder: 0,
  ...over,
});

const discount = (over: Partial<EngineDiscount> & Pick<EngineDiscount, 'code'>): EngineDiscount => ({
  displayName: over.code,
  kind: 'PERCENT',
  value: '0.0000',
  appliesTo: 'ALL',
  minUsers: null,
  appliesToRefs: [],
  ...over,
});

const tax = (over: Partial<EngineTax> & Pick<EngineTax, 'code'>): EngineTax => ({
  displayName: over.code,
  rate: '0.000000',
  appliesTo: 'ALL',
  ...over,
});

const version = (over: Partial<EngineVersion> = {}): EngineVersion => ({
  id: 'version-1',
  catalogCode: 'aria-erp-standard',
  version: 1,
  currencyCode: 'USD',
  currencyScale: 2,
  roundingMode: 'HALF_UP',
  items: [],
  discounts: [],
  taxes: [],
  ...over,
});

const selection = (over: Partial<Parameters<typeof calculatePricingEstimate>[1]> = {}) => ({
  packageCode: 'core',
  moduleCodes: [] as string[],
  serviceCodes: [] as string[],
  licensedUsers: 10,
  contractMonths: 12,
  ...over,
});

/** The refusal a case expects, with its code and details. */
const refusal = (run: () => unknown): PricingError => {
  try {
    run();
  } catch (error) {
    if (error instanceof PricingError) return error;
    throw error;
  }
  throw new Error('expected a PricingError, but the call returned');
};

describe('PHASE 8.2 pricing engine', () => {
  describe('commercial models', () => {
    it('prices a PERPETUAL licence per licensed user as one-time only', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'PERPETUAL',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '100.0000',
            }),
          ],
        }),
        selection({ licensedUsers: 25 }),
      );

      expect(result.lines).toHaveLength(1);
      expect(result.lines[0]).toMatchObject({
        refCode: 'core',
        quantity: 25,
        unitPrice: '100.00',
        lineTotal: '2500.00',
        bucket: 'ONE_TIME',
      });
      expect(result.totals.oneTimeTotal).toBe('2500.00');
      expect(result.totals.monthlyRecurringTotal).toBe('0.00');
      expect(result.totals.annualRecurringTotal).toBe('0.00');
      expect(result.totals.firstYearTotal).toBe('2500.00');
      expect(result.selection.recurrence).toBe('NONE');
    });

    it('prices a MONTHLY subscription as monthly and projects the year it names', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '100.0000',
            }),
          ],
        }),
        selection({ licensedUsers: 10, contractMonths: 24 }),
      );

      expect(result.totals.oneTimeTotal).toBe('0.00');
      expect(result.totals.monthlyRecurringTotal).toBe('1000.00');
      expect(result.totals.annualRecurringTotal).toBe('12000.00');
      expect(result.totals.firstYearTotal).toBe('12000.00');
      expect(result.totals.contractTotal).toBe('24000.00');
      expect(result.assumptions).toContain('FIRST_YEAR_TOTAL_COVERS_12_MONTHS');
      expect(result.assumptions).toContain('ONE_TIME_AND_RECURRING_REPORTED_SEPARATELY');
    });

    it('prices an ANNUAL subscription in its own period and derives the monthly equivalent', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'ANNUAL',
              unitPrice: '1200.0000',
            }),
          ],
        }),
        selection({ licensedUsers: 3, contractMonths: 36 }),
      );

      expect(result.totals.monthlyRecurringTotal).toBe('100.00');
      expect(result.totals.annualRecurringTotal).toBe('1200.00');
      // 36 months of an annual charge is three periods, each charged in full.
      expect(result.totals.contractTotal).toBe('3600.00');
      expect(result.assumptions).not.toContain('PARTIAL_CONTRACT_PERIOD_CHARGED_IN_FULL');
    });

    it('reports a partial contract period as charged in full', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'ANNUAL',
              unitPrice: '1200.0000',
            }),
          ],
        }),
        selection({ contractMonths: 30 }),
      );

      expect(result.totals.contractTotal).toBe('3600.00');
      expect(result.assumptions).toContain('PARTIAL_CONTRACT_PERIOD_CHARGED_IN_FULL');
    });

    it('prices modules, services and support, and keeps one-time and recurring apart', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'PERPETUAL',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '100.0000',
              includedUsers: 5,
            }),
            priced({
              refCode: 'hr',
              kind: 'MODULE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '10.0000',
              requiresRefs: ['core'],
            }),
            priced({
              refCode: 'finance',
              kind: 'MODULE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '12.5000',
              requiresRefs: ['core'],
            }),
            priced({ refCode: 'implementation', kind: 'SERVICE', chargeModel: 'ONE_TIME', unitPrice: '25000.0000' }),
            priced({
              refCode: 'standard-support',
              kind: 'SUPPORT',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              unitPrice: '500.0000',
            }),
          ],
        }),
        selection({
          moduleCodes: ['hr', 'finance'],
          serviceCodes: ['implementation'],
          supportCode: 'standard-support',
          licensedUsers: 25,
        }),
      );

      // The base package includes five users, so twenty of the twenty-five are chargeable.
      expect(result.lines.find((line) => line.refCode === 'core')).toMatchObject({ quantity: 20, lineTotal: '2000.00' });
      expect(result.lines.find((line) => line.refCode === 'hr')).toMatchObject({ quantity: 25, lineTotal: '250.00' });
      expect(result.lines.find((line) => line.refCode === 'implementation')).toMatchObject({
        quantity: 1,
        lineTotal: '25000.00',
      });

      expect(result.buckets.oneTime.subtotal).toBe('27000.00');
      expect(result.buckets.recurring.subtotal).toBe('1062.50');
      expect(result.totals.oneTimeTotal).toBe('27000.00');
      expect(result.totals.monthlyRecurringTotal).toBe('1062.50');
      expect(result.totals.annualRecurringTotal).toBe('12750.00');
      expect(result.totals.firstYearTotal).toBe('39750.00');
      expect(result.assumptions).toContain('INCLUDED_USERS_DEDUCTED_FROM_LICENSED_USERS');
      expect(result.assumptions).toContain('EMPLOYEE_COUNT_IS_NOT_A_PRICE_DRIVER');
    });

    it('prices a line whose quantity is zero at zero rather than dropping it', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({ refCode: 'core', kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', unitPrice: '0.0000' }),
            priced({
              refCode: 'hr',
              kind: 'MODULE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '10.0000',
              includedUsers: 20,
            }),
          ],
        }),
        selection({ moduleCodes: ['hr'], licensedUsers: 5 }),
      );

      expect(result.lines.find((line) => line.refCode === 'hr')).toMatchObject({ quantity: 0, lineTotal: '0.00' });
      expect(result.totals.monthlyRecurringTotal).toBe('0.00');
      expect(result.lines).toHaveLength(2);
    });

    it('formats every amount at the CURRENCY scale, including a currency with no minor unit', () => {
      const result = calculatePricingEstimate(
        version({
          currencyCode: 'IRT',
          currencyScale: 0,
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'PERPETUAL',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '1250000.0000',
            }),
          ],
        }),
        selection({ licensedUsers: 8 }),
      );

      expect(result.currencyScale).toBe(0);
      expect(result.lines[0].unitPrice).toBe('1250000');
      expect(result.lines[0].lineTotal).toBe('10000000');
      expect(result.totals.oneTimeTotal).toBe('10000000');
      expect(result.totals.firstYearTotal).toBe('10000000');
    });

    it('refuses a currency whose scale the money columns cannot hold', () => {
      const error = refusal(() =>
        calculatePricingEstimate(version({ currencyCode: 'XYZ', currencyScale: 5 }), selection()),
      );
      expect(error.code).toBe('PRICING_CURRENCY_UNSUPPORTED');
      expect(error.details).toEqual({ currencyCode: 'XYZ', maxScale: 4 });
    });

    it('is deterministic: the same selection in a different order is the same document', () => {
      const items = [
        priced({
          refCode: 'core',
          kind: 'BASE_PACKAGE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '10.0000',
        }),
        priced({
          refCode: 'hr',
          kind: 'MODULE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '10.0000',
          sortOrder: 2,
        }),
        priced({
          refCode: 'finance',
          kind: 'MODULE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '10.0000',
          sortOrder: 1,
        }),
      ];

      const first = calculatePricingEstimate(version({ items }), selection({ moduleCodes: ['hr', 'finance'] }));
      const second = calculatePricingEstimate(version({ items }), selection({ moduleCodes: ['finance', 'hr'] }));

      expect(second).toEqual(first);
      expect(first.lines.map((line) => line.refCode)).toEqual(['core', 'finance', 'hr']);
    });

    it('rounds HALF_UP by default and honours a version that asks for HALF_EVEN', () => {
      const halfUp = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'ONE_TIME',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '0.1250',
            }),
          ],
        }),
        selection({ licensedUsers: 1 }),
      );
      expect(halfUp.totals.oneTimeTotal).toBe('0.13');

      const halfEven = calculatePricingEstimate(
        version({
          roundingMode: 'HALF_EVEN',
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'ONE_TIME',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '0.1250',
            }),
          ],
        }),
        selection({ licensedUsers: 1 }),
      );
      expect(halfEven.totals.oneTimeTotal).toBe('0.12');
      expect(halfEven.roundingMode).toBe('HALF_EVEN');
    });

    it('rounds the unit price BEFORE it multiplies, so the published numbers multiply out', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'ONE_TIME',
              quantityBasis: 'PER_LICENSED_USER',
              unitPrice: '100.0050',
            }),
          ],
        }),
        selection({ licensedUsers: 3 }),
      );

      // 100.0050 rounds to 100.01 at two decimals; three of those is 300.03, and that is what the
      // estimate shows for both numbers.
      expect(result.lines[0].unitPrice).toBe('100.01');
      expect(result.lines[0].lineTotal).toBe('300.03');
      expect(result.totals.oneTimeTotal).toBe('300.03');
    });
  });

  describe('discounts and taxes', () => {
    /** A monthly subscription of 1,000.00, so a discount or tax is easy to check by eye. */
    const subscription = (over: Partial<EngineVersion> = {}) =>
      version({
        items: [
          priced({
            refCode: 'core',
            kind: 'BASE_PACKAGE',
            chargeModel: 'SUBSCRIPTION',
            recurrence: 'MONTHLY',
            quantityBasis: 'PER_LICENSED_USER',
            unitPrice: '100.0000',
          }),
        ],
        ...over,
      });

    it('computes tax on the DISCOUNTED base and records the discount that was applied', () => {
      const result = calculatePricingEstimate(
        subscription({
          discounts: [discount({ code: 'partner', kind: 'PERCENT', value: '0.1250', appliesTo: 'RECURRING' })],
          taxes: [tax({ code: 'vat', rate: '0.090000', appliesTo: 'RECURRING' })],
        }),
        selection({ licensedUsers: 10 }),
      );

      expect(result.buckets.recurring.subtotal).toBe('1000.00');
      expect(result.buckets.recurring.discountTotal).toBe('125.00');
      expect(result.buckets.recurring.taxTotal).toBe('78.75');
      expect(result.buckets.recurring.total).toBe('953.75');
      expect(result.totals.monthlyRecurringTotal).toBe('953.75');
      expect(result.totals.annualRecurringTotal).toBe('11445.00');

      expect(result.adjustments).toEqual([
        expect.objectContaining({
          kind: 'DISCOUNT',
          code: 'partner',
          applied: true,
          baseAmount: '1000.00',
          amount: '125.00',
        }),
        expect.objectContaining({ kind: 'TAX', code: 'vat', applied: true, baseAmount: '875.00', amount: '78.75' }),
      ]);
    });

    it('applies a FIXED discount to one bucket only', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({ refCode: 'core', kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', unitPrice: '5000.0000' }),
            priced({
              refCode: 'hr',
              kind: 'MODULE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              unitPrice: '500.0000',
            }),
          ],
          discounts: [discount({ code: 'launch', kind: 'FIXED', value: '250.0000', appliesTo: 'ONE_TIME' })],
        }),
        selection({ moduleCodes: ['hr'] }),
      );

      expect(result.buckets.oneTime.discountTotal).toBe('250.00');
      expect(result.buckets.oneTime.total).toBe('4750.00');
      expect(result.buckets.recurring.discountTotal).toBe('0.00');
      expect(result.buckets.recurring.total).toBe('500.00');
    });

    it('records a discount whose minUsers was not met as NOT applied, and changes nothing', () => {
      const result = calculatePricingEstimate(
        subscription({ discounts: [discount({ code: 'volume', kind: 'PERCENT', value: '0.1000', minUsers: 50 })] }),
        selection({ licensedUsers: 10 }),
      );

      // ALL means "the same rule, applied to each bucket separately" — so a rule the customer did
      // not qualify for is recorded once per bucket, with the bucket named and the amount zero.
      expect(result.adjustments).toEqual([
        expect.objectContaining({
          kind: 'DISCOUNT',
          code: 'volume',
          bucket: 'ONE_TIME',
          applied: false,
          reason: 'MIN_USERS_NOT_MET',
          baseAmount: '0.00',
          amount: '0.00',
        }),
        expect.objectContaining({
          kind: 'DISCOUNT',
          code: 'volume',
          bucket: 'RECURRING',
          applied: false,
          reason: 'MIN_USERS_NOT_MET',
          baseAmount: '1000.00',
          amount: '0.00',
        }),
      ]);
      expect(result.buckets.recurring.discountTotal).toBe('0.00');
      expect(result.totals.monthlyRecurringTotal).toBe('1000.00');
    });

    it('does NOT compound two discounts: each is computed on the original subtotal', () => {
      const result = calculatePricingEstimate(
        subscription({
          discounts: [
            discount({ code: 'first', kind: 'PERCENT', value: '0.1000' }),
            discount({ code: 'second', kind: 'PERCENT', value: '0.1000' }),
          ],
        }),
        selection({ licensedUsers: 10 }),
      );

      // 100 + 100 = 200, not 100 + 90. Compounding would make the price depend on the order the
      // rows happened to be read in.
      expect(result.buckets.recurring.discountTotal).toBe('200.00');
      expect(result.buckets.recurring.total).toBe('800.00');
    });

    it('caps the discount total at the subtotal and says that it did', () => {
      const result = calculatePricingEstimate(
        subscription({
          discounts: [
            discount({ code: 'a', kind: 'PERCENT', value: '0.8000' }),
            discount({ code: 'b', kind: 'PERCENT', value: '0.8000' }),
          ],
        }),
        selection({ licensedUsers: 10 }),
      );

      expect(result.buckets.recurring.discountTotal).toBe('1000.00');
      expect(result.buckets.recurring.total).toBe('0.00');
      expect(result.assumptions).toContain('DISCOUNT_TOTAL_CAPPED_AT_SUBTOTAL');
    });

    it('restricts a discount to the reference codes it names', () => {
      const result = calculatePricingEstimate(
        version({
          items: [
            priced({
              refCode: 'core',
              kind: 'BASE_PACKAGE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              unitPrice: '1000.0000',
            }),
            priced({
              refCode: 'hr',
              kind: 'MODULE',
              chargeModel: 'SUBSCRIPTION',
              recurrence: 'MONTHLY',
              unitPrice: '1000.0000',
            }),
          ],
          discounts: [discount({ code: 'hr-only', kind: 'PERCENT', value: '0.5000', appliesToRefs: ['hr'] })],
        }),
        selection({ moduleCodes: ['hr'] }),
      );

      // Half of the hr line only: 500 of the 2000 subtotal.
      expect(result.buckets.recurring.discountTotal).toBe('500.00');
      expect(result.buckets.recurring.total).toBe('1500.00');
    });

    it('states that no tax and no discount are configured instead of implying a zero rate', () => {
      const result = calculatePricingEstimate(subscription(), selection());
      expect(result.totals.taxTotal).toBe('0.00');
      expect(result.assumptions).toContain('NO_TAX_CONFIGURED');
      expect(result.assumptions).toContain('NO_DISCOUNT_CONFIGURED');
    });

    it('refuses a negative discount, a percentage above 1 and a tax rate of 1 or more', () => {
      expect(
        refusal(() =>
          calculatePricingEstimate(
            subscription({ discounts: [discount({ code: 'bad', kind: 'FIXED', value: '-1.0000' })] }),
            selection(),
          ),
        ).code,
      ).toBe('PRICING_DISCOUNT_INVALID');

      expect(
        refusal(() =>
          calculatePricingEstimate(
            subscription({ discounts: [discount({ code: 'bad', kind: 'PERCENT', value: '12.5000' })] }),
            selection(),
          ),
        ).code,
      ).toBe('PRICING_DISCOUNT_INVALID');

      expect(
        refusal(() =>
          calculatePricingEstimate(subscription({ taxes: [tax({ code: 'bad', rate: '1.000000' })] }), selection()),
        ).code,
      ).toBe('PRICING_TAX_INVALID');
    });
  });

  describe('the refusal surface', () => {
    const standardVersion = () =>
      version({
        items: [
          priced({ refCode: 'core', kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', unitPrice: '1.0000' }),
          priced({
            refCode: 'hr',
            kind: 'MODULE',
            chargeModel: 'SUBSCRIPTION',
            recurrence: 'MONTHLY',
            unitPrice: '1.0000',
            requiresRefs: ['core'],
            minUsers: 5,
            maxUsers: 50,
          }),
          priced({ refCode: 'implementation', kind: 'SERVICE', chargeModel: 'ONE_TIME', unitPrice: '1.0000' }),
          priced({
            refCode: 'standard-support',
            kind: 'SUPPORT',
            chargeModel: 'SUBSCRIPTION',
            recurrence: 'MONTHLY',
            unitPrice: '1.0000',
          }),
        ],
      });

    it('refuses an unknown package, module, service and support level, each with its own code', () => {
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ packageCode: 'nope' }))).code).toBe(
        'PRICING_PACKAGE_NOT_FOUND',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['nope'] }))).code).toBe(
        'PRICING_MODULE_NOT_FOUND',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ serviceCodes: ['nope'] }))).code).toBe(
        'PRICING_SERVICE_NOT_FOUND',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ supportCode: 'nope' }))).code).toBe(
        'PRICING_SUPPORT_NOT_FOUND',
      );
    });

    it('refuses a reference used as the wrong kind, and says which two things it could be', () => {
      const error = refusal(() =>
        calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['implementation'] })),
      );
      expect(error.code).toBe('PRICING_ITEM_KIND_MISMATCH');
      expect(error.details).toEqual({ refCode: 'implementation', expectedKind: 'MODULE', actualKind: 'SERVICE' });
    });

    it('refuses a dependency the VERSION states and the selection omits', () => {
      // `hr` requires `finance`, which this version prices and this selection does not include.
      const items = [
        priced({ refCode: 'core', kind: 'BASE_PACKAGE', chargeModel: 'ONE_TIME', unitPrice: '1.0000' }),
        priced({
          refCode: 'hr',
          kind: 'MODULE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '1.0000',
          requiresRefs: ['finance'],
        }),
        priced({
          refCode: 'finance',
          kind: 'MODULE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '1.0000',
        }),
      ];
      const error = refusal(() => calculatePricingEstimate(version({ items }), selection({ moduleCodes: ['hr'] })));
      expect(error.code).toBe('PRICING_DEPENDENCY_UNSATISFIED');
      expect(error.details).toMatchObject({ refCode: 'hr', requiresRef: 'finance' });

      // The same version with the dependency selected is accepted.
      expect(
        calculatePricingEstimate(version({ items }), selection({ moduleCodes: ['hr', 'finance'] })).lines,
      ).toHaveLength(3);
    });

    it('refuses a user count outside a row\u2019s stated bounds, and accepts the bound itself', () => {
      expect(
        refusal(() => calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['hr'], licensedUsers: 4 }))).code,
      ).toBe('PRICING_USER_COUNT_OUT_OF_RANGE');
      expect(
        refusal(() => calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['hr'], licensedUsers: 51 }))).code,
      ).toBe('PRICING_USER_COUNT_OUT_OF_RANGE');
      expect(
        calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['hr'], licensedUsers: 50 })).lines,
      ).toHaveLength(2);
    });

    it('refuses a duplicate reference, a fractional count and an out-of-range term', () => {
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ moduleCodes: ['hr', 'hr'] }))).code).toBe(
        'PRICING_DUPLICATE_SELECTION',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ licensedUsers: 0 }))).code).toBe(
        'PRICING_USER_COUNT_INVALID',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ licensedUsers: 2.5 }))).code).toBe(
        'PRICING_USER_COUNT_INVALID',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ contractMonths: 0 }))).code).toBe(
        'PRICING_CONTRACT_TERM_INVALID',
      );
      expect(refusal(() => calculatePricingEstimate(standardVersion(), selection({ contractMonths: 121 }))).code).toBe(
        'PRICING_CONTRACT_TERM_INVALID',
      );
    });

    it('refuses more selections than one estimate may carry', () => {
      const error = refusal(() =>
        calculatePricingEstimate(
          standardVersion(),
          selection({ moduleCodes: Array.from({ length: 51 }, (_, index) => `m${index}`) }),
        ),
      );
      expect(error.code).toBe('PRICING_SELECTION_LIMIT_EXCEEDED');
    });

    it('refuses a price list that mixes monthly and annual subscriptions', () => {
      const items = [
        priced({
          refCode: 'core',
          kind: 'BASE_PACKAGE',
          chargeModel: 'SUBSCRIPTION',
          recurrence: 'MONTHLY',
          unitPrice: '1.0000',
        }),
        priced({ refCode: 'hr', kind: 'MODULE', chargeModel: 'SUBSCRIPTION', recurrence: 'ANNUAL', unitPrice: '1.0000' }),
      ];
      const error = refusal(() => calculatePricingEstimate(version({ items }), selection({ moduleCodes: ['hr'] })));
      expect(error.code).toBe('PRICING_MIXED_RECURRENCE');
    });

    it('refuses a negative price, a price that is not an exact decimal, and an unknown rounding mode', () => {
      const negative = version({ items: [priced({ refCode: 'core', kind: 'BASE_PACKAGE', unitPrice: '-1.0000' })] });
      expect(refusal(() => calculatePricingEstimate(negative, selection())).code).toBe('PRICING_AMOUNT_INVALID');

      const floatPrice = version({
        items: [priced({ refCode: 'core', kind: 'BASE_PACKAGE', unitPrice: 0.1 as unknown as string })],
      });
      expect(refusal(() => calculatePricingEstimate(floatPrice, selection())).code).toBe('PRICING_PRECISION_VIOLATION');

      const badRounding = version({ roundingMode: 'HALF_SOMETHING' });
      expect(refusal(() => calculatePricingEstimate(badRounding, selection())).code).toBe('PRICING_ROUNDING_UNSUPPORTED');
    });
  });
});