import { Test } from '@nestjs/testing';
import { UnprocessableEntityException } from '@nestjs/common';
import { RoiEstimateService } from './roi-estimate.service';
import { RoiPricingAdapter } from './roi-pricing.adapter';
import { ROI_IMPLEMENTATION_COST_PORT, type RoiImplementationCostPort } from './roi-pricing.port';
import { PricingEstimateService } from '../pricing/pricing-estimate.service';
import { PricingError } from '../pricing/pricing.errors';
import type { RoiInput } from './roi-input';
import type { RoiCostQuote } from './roi-calculator';


/**
 * PHASE 8.3 §8/§14 — the application layer, and the ONE boundary between ROI and pricing.
 *
 * The service is tested with a STUB PORT — "what happens when no price could be read" is a question
 * about a deployment state, and it can be asked without a database, a price list or a request. The
 * adapter is tested against a fake `PricingEstimateService`, where a refusal becomes an unavailable
 * cost basis.
 */
const request = (overrides: Partial<RoiInput> = {}): RoiInput => ({
  currencyCode: 'USD',
  evaluationPeriodYears: 3,
  implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '300000', annualRecurringAmount: '60000' },
  recurringCosts: {},
  laborProcesses: [
    {
      code: 'manual-entry',
      activityGroup: 'MANUAL_DATA_ENTRY',
      peopleInvolved: 10,
      hoursPerPersonPerMonth: '20',
      realizableSavingsRate: '0.3',
      loadedHourlyCost: '100',
      confidence: 'CUSTOMER_PROVIDED',
    },
  ],
  ...overrides,
});

/** A port that records how it was called. Its answer is the state a deployment produces. */
function stubPort(quote: RoiCostQuote) {
  const calls: { selection: unknown; currencyCode: string }[] = [];

  const port: RoiImplementationCostPort = {
    quote: async (input) => {
      calls.push(input as never);
      return quote;
    },
  };

  return { port, calls };
}

/** The quote a deployment with `PUBLIC_PRICING_ENABLED=false` produces — this phase's shipped state. */
const pricingOff: RoiCostQuote = {
  state: 'UNAVAILABLE',
  source: 'UNAVAILABLE',
  reason: 'PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF',
  currencyCode: 'USD',
};

const verifiedSelection = { packageCode: 'core', moduleCodes: ['hr'], serviceCodes: [], licensedUsers: 30 };

const verifiedRequest = () =>
  request({ implementationCost: { source: 'VERIFIED_PRICE', pricingSelection: verifiedSelection } });

describe('PHASE 8.3 ROI estimate service', () => {
  it('does not call the pricing port at all when the caller states its own cost', async () => {
    const { port, calls } = stubPort(pricingOff);

    const result = await new RoiEstimateService(port).calculate(request());

    expect(calls).toHaveLength(0);
    expect(result.costBasis.source).toBe('CUSTOMER_ESTIMATE');
    expect(result.status).toBe('FULL_ROI');
  });

  it('does not call the pricing port when the caller puts no commercial cost in scope', async () => {
    const { port, calls } = stubPort(pricingOff);

    const result = await new RoiEstimateService(port).calculate(
      request({ implementationCost: { source: 'NONE' } }),
    );

    expect(calls).toHaveLength(0);
    expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    expect(result.costBasis.source).toBe('NONE');
  });

  it('asks the price list EXACTLY once when a verified price is requested', async () => {
    const { port, calls } = stubPort({
      state: 'AVAILABLE',
      source: 'VERIFIED_COMMERCIAL_PRICE',
      currencyCode: 'USD',
      currencyScale: 2,
      oneTimeAmount: '1000000.00',
      annualRecurringAmount: '240000.00',
    });

    const result = await new RoiEstimateService(port).calculate(verifiedRequest());

    expect(calls).toHaveLength(1);
    expect(calls[0].currencyCode).toBe('USD');
    expect(calls[0].selection).toEqual(verifiedSelection);
    expect(result.costBasis.source).toBe('VERIFIED_COMMERCIAL_PRICE');
    expect(result.status).toBe('FULL_ROI');
  });

  /**
   * THE ACCEPTANCE CRITERION, AS A TEST: with public pricing switched off, an ROI request that asked
   * for a price gets its savings and NO full ROI — never a zero-cost ROI, never a guessed price.
   */
  it('returns operational savings only when the price list says the switch is off', async () => {
    const { port } = stubPort(pricingOff);

    const result = await new RoiEstimateService(port).calculate(verifiedRequest());

    expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    expect(result.costBasis.reason).toBe('PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF');
    expect(result.costBasis.oneTimeAmount).toBeNull();

    for (const scenario of result.scenarios) {
      expect(scenario.roi.percent).toBeNull();
      expect(scenario.payback.months).toBeNull();
      expect(scenario.firstYear.totalCosts).toBeNull();
      // …while the operational saving is still reported: it does not depend on a price.
      expect(typeof scenario.annual.grossBenefits).toBe('string');
      expect(scenario.annual.netOperatingBenefit).toBeNull();
    }

    // The EXPECTED scenario's own arithmetic is untouched by the missing cost.
    expect(result.scenarios.find((entry) => entry.scenario === 'EXPECTED')?.annual.grossBenefits).toBe(
      '72000.00',
    );
  });

  it('refuses an invalid request with a mapped HTTP status, not a 500', async () => {
    await expect(
      new RoiEstimateService(stubPort(pricingOff).port).calculate(request({ laborProcesses: [] })),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('keeps the domain error code through the HTTP mapping', async () => {
    try {
      await new RoiEstimateService(stubPort(pricingOff).port).calculate(request({ currencyCode: 'nope!' }));
      throw new Error('expected a refusal');
    } catch (error) {
      expect((error as UnprocessableEntityException).getResponse()).toMatchObject({
        code: 'ROI_CURRENCY_UNSUPPORTED',
      });
    }
  });

  it('is deterministic through the service, and stamps nothing with a time', async () => {
    const service = new RoiEstimateService(stubPort(pricingOff).port);

    const first = await service.calculate(request());
    const second = await service.calculate(request());

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

describe('PHASE 8.3 ROI pricing adapter', () => {
  const adapter = (impl: () => Promise<unknown>) =>
    new RoiPricingAdapter({ estimatePublic: jest.fn(impl) } as never);

  const ask = (target: RoiPricingAdapter) =>
    target.quote({
      selection: { packageCode: 'core', moduleCodes: [], serviceCodes: [], licensedUsers: 10 },
      currencyCode: 'USD',
    });

  it('maps a published price into a one-time cost and an annual recurring cost, changing nothing', async () => {
    const quote = await ask(
      adapter(async () => ({
        estimateId: 'est-9',
        catalogCode: 'aria-erp-standard',
        catalogVersion: 7,
        currencyCode: 'USD',
        currencyScale: 2,
        engineVersion: '8.2.0',
        formulaVersion: 'ONE_TIME_PLUS_12X_RECURRING',
        totals: { oneTimeTotal: '2500000.00', annualRecurringTotal: '480000.00' },
      })),
    );

    expect(quote).toEqual({
      state: 'AVAILABLE',
      source: 'VERIFIED_COMMERCIAL_PRICE',
      currencyCode: 'USD',
      currencyScale: 2,
      oneTimeAmount: '2500000.00',
      annualRecurringAmount: '480000.00',
      pricingReference: {
        estimateId: 'est-9',
        catalogCode: 'aria-erp-standard',
        catalogVersion: 7,
        engineVersion: '8.2.0',
        formulaVersion: 'ONE_TIME_PLUS_12X_RECURRING',
      },
    });
  });

  it('turns a pricing refusal into an unavailable cost basis rather than an error', async () => {
    const cases: [string, string][] = [
      ['PRICING_DISABLED', 'PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF'],
      ['PRICING_NOT_CONFIGURED', 'NO_PUBLIC_PRICE_LIST_IS_CONFIGURED'],
      ['PRICING_CURRENCY_MISMATCH', 'THE_PRICE_LIST_QUOTES_A_DIFFERENT_CURRENCY'],
      ['PRICING_VERSION_NOT_EFFECTIVE', 'NO_APPROVED_PRICE_COULD_BE_READ'],
      ['PRICING_ITEM_NOT_FOUND', 'NO_APPROVED_PRICE_COULD_BE_READ'],
    ];

    for (const [code, reason] of cases) {
      const quote = await ask(
        adapter(async () => {
          throw new PricingError(code as never, 'refused');
        }),
      );

      expect(quote.state).toBe('UNAVAILABLE');
      expect(quote.source).toBe('UNAVAILABLE');
      expect(quote.reason).toBe(reason);
      // Nothing that could be mistaken for a figure is published with an unavailable quote.
      expect(quote.oneTimeAmount).toBeUndefined();
      expect(quote.annualRecurringAmount).toBeUndefined();
    }
  });

  it('rethrows anything that is not a pricing refusal, so a defect is not disguised as a price', async () => {
    await expect(
      ask(
        adapter(async () => {
          throw new TypeError('undefined is not a function');
        }),
      ),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('PHASE 8.3 ROI module wiring', () => {
  it('binds the cost port to the pricing adapter, so the domain receives what it declares', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        RoiEstimateService,
        { provide: ROI_IMPLEMENTATION_COST_PORT, useClass: RoiPricingAdapter },
        { provide: PricingEstimateService, useValue: { estimatePublic: jest.fn() } },
      ],
    }).compile();

    expect(moduleRef.get(RoiEstimateService)).toBeInstanceOf(RoiEstimateService);
    expect(moduleRef.get(ROI_IMPLEMENTATION_COST_PORT)).toBeInstanceOf(RoiPricingAdapter);
  });
});