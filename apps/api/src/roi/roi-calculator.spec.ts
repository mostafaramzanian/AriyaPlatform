import { ROI_ASSUMPTIONS, ROI_SCENARIO_SPREAD } from './roi-constants';
import { calculateRoi, type RoiCalculationResult, type RoiCostQuote } from './roi-calculator';
import { normalizeRoiInput, type NormalizedRoiInput } from './roi-validation';
import type { RoiInput, RoiLaborProcess, RoiSystemCost } from './roi-input';

/**
 * PHASE 8.3 §14 — THE CORE CALCULATION TESTS.
 *
 * These are the tests that decide whether this feature may be shown to a CFO. Each corresponds to
 * something the phase says must be true: a formula, a period, a sign, a rounding rule, a refusal — or
 * a number that must NOT appear.
 */
const process = (overrides: Partial<RoiLaborProcess> = {}): RoiLaborProcess => ({
  code: 'manual-entry',
  activityGroup: 'MANUAL_DATA_ENTRY',
  peopleInvolved: 10,
  hoursPerPersonPerMonth: '20',
  realizableSavingsRate: '0.3',
  loadedHourlyCost: '100',
  confidence: 'CUSTOMER_PROVIDED',
  ...overrides,
});

const systemCost = (overrides: Partial<RoiSystemCost> = {}): RoiSystemCost => ({
  code: 'legacy-erp',
  category: 'OVERLAPPING_SYSTEM',
  annualAmount: '120000',
  avoidableRate: '1',
  confidence: 'CUSTOMER_PROVIDED',
  ...overrides,
});

/** A request whose arithmetic is simple enough to check by hand at every step. */
const request = (overrides: Partial<RoiInput> = {}): RoiInput => ({
  currencyCode: 'USD',
  evaluationPeriodYears: 3,
  implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '300000', annualRecurringAmount: '60000' },
  recurringCosts: {},
  laborProcesses: [process()],
  ...overrides,
});

const normalized = (overrides: Partial<RoiInput> = {}): NormalizedRoiInput => normalizeRoiInput(request(overrides));

/** A verified quote, as the pricing adapter would produce one. */
const verifiedQuote = (overrides: Partial<RoiCostQuote> = {}): RoiCostQuote => ({
  state: 'AVAILABLE',
  source: 'VERIFIED_COMMERCIAL_PRICE',
  currencyCode: 'USD',
  currencyScale: 2,
  oneTimeAmount: '1500000.00',
  annualRecurringAmount: '180000.00',
  pricingReference: {
    estimateId: 'est-1',
    catalogCode: 'aria-erp-standard',
    catalogVersion: 4,
    engineVersion: '8.2.0',
    formulaVersion: 'ONE_TIME_PLUS_12X_RECURRING',
  },
  ...overrides,
});

/** The placeholder the service passes when no price was asked for: `resolveCostBasis` ignores it. */
const unavailableQuote = (): RoiCostQuote => ({
  state: 'UNAVAILABLE',
  source: 'UNAVAILABLE',
  currencyCode: 'USD',
});

const scenario = (result: RoiCalculationResult, name: 'CONSERVATIVE' | 'EXPECTED' | 'OPTIMISTIC') =>
  result.scenarios.find((entry) => entry.scenario === name)!;

describe('PHASE 8.3 ROI calculator', () => {
  describe('§5A — annual labour savings', () => {
    it('follows the formula, and each scenario scales the RATE rather than the total', () => {
      // 10 people x 20 h x 0.3 x 100 x 12 = 72000 at the customer's own rate.
      const result = calculateRoi(normalized(), unavailableQuote());

      expect(scenario(result, 'EXPECTED').annual.laborSavings).toBe('72000.00');
      expect(scenario(result, 'CONSERVATIVE').annual.laborSavings).toBe('36000.00');
      expect(scenario(result, 'OPTIMISTIC').annual.laborSavings).toBe('90000.00');

      expect(scenario(result, 'EXPECTED').laborSavingsRateMultiplier).toBe(ROI_SCENARIO_SPREAD.EXPECTED);
      expect(scenario(result, 'EXPECTED').lines[0].effectiveRate).toBe('0.3000');
      expect(scenario(result, 'CONSERVATIVE').lines[0].effectiveRate).toBe('0.1500');
      expect(scenario(result, 'OPTIMISTIC').lines[0].effectiveRate).toBe('0.3750');
    });

    it('caps a scenario rate at the hours the customer declared, and records the cap', () => {
      const result = calculateRoi(
        normalized({ laborProcesses: [process({ realizableSavingsRate: '0.9' })] }),
        unavailableQuote(),
      );
      const optimistic = scenario(result, 'OPTIMISTIC');

      expect(optimistic.lines[0].effectiveRate).toBe('1.0000');
      expect(optimistic.lines[0].capped).toBe(true);
      expect(optimistic.notes.join('|')).toContain('LABOUR_RATE_CAPPED');
      // 10 x 20 x 1 x 100 x 12 = 240000: the declared hours, never 125% of them.
      expect(optimistic.annual.laborSavings).toBe('240000.00');
    });

    it('reports the declared-hours audit so a reader can check the claim', () => {
      const result = calculateRoi(normalized(), unavailableQuote());

      expect(result.laborCapacity.declaredMonthlyHours).toBe('200.00');
      expect(result.laborCapacity.claimedMonthlyHours).toBe('60.00');
      expect(result.laborCapacity.claimedShare).toBe('0.3000');
    });
  });

  describe('§5B/§5C/§5D — the other benefit lines', () => {
    it('counts only the declared avoidable share of a system cost, and publishes the rest', () => {
      const result = calculateRoi(
        normalized({ systemCosts: [systemCost({ annualAmount: '100000', avoidableRate: '0.4' })] }),
        unavailableQuote(),
      );
      const expected = scenario(result, 'EXPECTED');

      expect(expected.annual.avoidedSystemCosts).toBe('40000.00');
      expect(expected.annual.retainedSystemCosts).toBe('60000.00');
      expect(expected.lines.find((line) => line.category === 'AVOIDED_SYSTEM_COST')?.fullyRetired).toBe(false);
    });

    it('adds rework savings that were declared, and nothing that was not', () => {
      const result = calculateRoi(
        normalized({
          rework: { avoidableReworkRate: '0.5', currentAnnualReworkCost: '40000', confidence: 'CUSTOMER_ESTIMATE' },
        }),
        unavailableQuote(),
      );

      expect(scenario(result, 'EXPECTED').annual.reworkSavings).toBe('20000.00');
      expect(scenario(result, 'EXPECTED').annual.grossBenefits).toBe('92000.00'); // 72000 + 20000
    });

    it('reports no rework line at all when the customer declared none', () => {
      const result = calculateRoi(normalized(), unavailableQuote());

      expect(scenario(result, 'EXPECTED').annual.reworkSavings).toBe('0.00');
      expect(scenario(result, 'EXPECTED').lines.some((line) => line.category === 'REWORK')).toBe(false);
      expect(result.dataQuality.missingInputs).toContain('rework');
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.noReworkDeclared);
    });

    it('includes separately declared benefits, and the gross total is the sum of the lines', () => {
      const result = calculateRoi(
        normalized({
          otherAnnualBenefits: [
            { code: 'penalty', basis: 'AVOIDED_PENALTY', annualAmount: '5000', confidence: 'CUSTOMER_ESTIMATE' },
          ],
        }),
        unavailableQuote(),
      );
      const expected = scenario(result, 'EXPECTED');
      const lineSum = expected.lines.reduce((total, line) => total + Number(line.annualAmount), 0);

      expect(expected.annual.otherBenefits).toBe('5000.00');
      expect(expected.annual.grossBenefits).toBe('77000.00');
      // The published total equals the sum of the published lines, so a reader checking the table by
      // hand gets the same number the engine reports.
      expect(lineSum.toFixed(2)).toBe(expected.annual.grossBenefits);
    });
  });

  describe('§4F — recurring costs, normalised once, and never invented', () => {
    it('subtracts the platform recurring charge AND the other declared costs from the benefit', () => {
      const result = calculateRoi(
        normalized({ recurringCosts: { hostingAnnualAmount: '12000', operationalAdminAnnualAmount: '8000' } }),
        unavailableQuote(),
      );
      const expected = scenario(result, 'EXPECTED');

      // 60000 (platform) + 12000 + 8000 = 80000 of recurring cost per year.
      expect(expected.annual.recurringCosts).toBe('80000.00');
      expect(expected.annual.netOperatingBenefit).toBe('-8000.00'); // 72000 - 80000
    });

    it('normalises a monthly figure to annual exactly once, and says that it did', () => {
      const result = calculateRoi(
        normalized({ recurringCosts: { hostingMonthlyAmount: '1000' } }),
        unavailableQuote(),
      );

      expect(scenario(result, 'EXPECTED').annual.recurringCosts).toBe('72000.00'); // 60000 + 12000
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.monthlyNormalised);
    });

    it('publishes null — not zero — for every figure that needs an UNDECLARED cost stream', () => {
      const result = calculateRoi(normalized({ recurringCosts: undefined }), unavailableQuote());
      const expected = scenario(result, 'EXPECTED');

      expect(result.dataQuality.missingInputs).toContain('recurringCosts');
      expect(expected.annual.recurringCosts).toBeNull();
      expect(expected.annual.netOperatingBenefit).toBeNull();
      expect(expected.firstYear.totalCosts).toBeNull();
      expect(expected.firstYear.netBenefit).toBeNull();
      expect(expected.roi.status).toBe('NOT_APPLICABLE');
      expect(expected.payback.status).toBe('NOT_APPLICABLE');
      // The savings themselves are still reported: they do not depend on the cost stream.
      expect(expected.annual.grossBenefits).toBe('72000.00');
      expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    });

    it('treats an EMPTY declaration as the customer stating there are no other recurring costs', () => {
      const result = calculateRoi(normalized({ recurringCosts: {} }), unavailableQuote());

      expect(result.dataQuality.missingInputs).not.toContain('recurringCosts');
      expect(result.assumptions).toContain(ROI_ASSUMPTIONS.noOtherRecurringDeclared);
      expect(scenario(result, 'EXPECTED').annual.recurringCosts).toBe('60000.00');
    });
  });

  describe('§5G — the ROI percentage', () => {
    const profitable = () =>
      calculateRoi(normalized({ systemCosts: [systemCost({ annualAmount: '120000' })] }), unavailableQuote());

    it('computes (cumulative benefits - cumulative costs) / cumulative costs over the period', () => {
      const roi = scenario(profitable(), 'EXPECTED').roi;

      // benefits 192000 x 3 = 576000; costs 300000 + 60000 x 3 = 480000; (96000 / 480000) = 20%.
      expect(roi.status).toBe('AVAILABLE');
      expect(roi.percent).toBe('20.00');
      expect(roi.evaluationPeriodYears).toBe(3);
      expect(roi.cumulativeBenefits).toBe('576000.00');
      expect(roi.cumulativeCosts).toBe('480000.00');
    });

    it('reports a NEGATIVE return rather than hiding it', () => {
      const roi = scenario(calculateRoi(normalized(), unavailableQuote()), 'EXPECTED').roi;

      // benefits 72000 x 3 = 216000; costs 300000 + 180000 = 480000.
      expect(roi.percent).toBe('-55.00');
      expect(roi.status).toBe('AVAILABLE');
      // A negative return is still a FULL ROI: the arithmetic is complete, the answer is just bad.
      expect(calculateRoi(normalized(), unavailableQuote()).status).toBe('FULL_ROI');
    });

    it('withholds the percentage when the total cost is ZERO, instead of dividing by it', () => {
      const result = calculateRoi(
        normalized({
          implementationCost: { source: 'CUSTOMER_ESTIMATE', oneTimeAmount: '0', annualRecurringAmount: '0' },
        }),
        unavailableQuote(),
      );
      const roi = scenario(result, 'EXPECTED').roi;

      expect(roi.status).toBe('NOT_APPLICABLE');
      expect(roi.percent).toBeNull();
      expect(roi.reason).toBe('TOTAL_COSTS_ARE_ZERO_OR_UNAVAILABLE');
      expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    });

    it('withholds it when the caller puts no commercial cost in scope', () => {
      const result = calculateRoi(normalized({ implementationCost: { source: 'NONE' } }), unavailableQuote());
      const expected = scenario(result, 'EXPECTED');

      expect(result.costBasis.state).toBe('UNAVAILABLE');
      expect(result.costBasis.source).toBe('NONE');
      expect(result.costBasis.oneTimeAmount).toBeNull();
      expect(expected.roi.status).toBe('NOT_APPLICABLE');
      // The platform recurring charge is out of scope — a decision the CALLER made, published as such
      // — so the operational arithmetic is still there while the ROI is not.
      expect(expected.notes).toContain('NO_PLATFORM_RECURRING_COST_IS_IN_SCOPE');
      expect(expected.annual.netOperatingBenefit).toBe('72000.00');
      expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    });
  });

  describe('§5H — payback, by cumulative cash flow', () => {
    it('interpolates inside the crossing year and rounds UP to whole months', () => {
      const payback = scenario(
        calculateRoi(normalized({ systemCosts: [systemCost({ annualAmount: '120000' })] }), unavailableQuote()),
        'EXPECTED',
      ).payback;

      // Year 2 ends at -36000; year 3 runs at 132000/12 = 11000 a month, so 36000 / 11000 = 3.27
      // months into year 3 — reported as 4, because "three and a quarter months" is not a claim this
      // input data supports.
      expect(payback.status).toBe('AVAILABLE');
      expect(payback.months).toBe(28);
      expect(payback.method).toBe('CUMULATIVE_CASH_FLOW_MONTHLY_INTERPOLATION');
      expect(payback.reason).toBeNull();
    });

    it('reports NOT_REACHED when the cash flow never recovers the investment', () => {
      const payback = scenario(calculateRoi(normalized(), unavailableQuote()), 'EXPECTED').payback;

      expect(payback.status).toBe('NOT_REACHED_WITHIN_EVALUATION_PERIOD');
      expect(payback.months).toBeNull();
      expect(payback.reason).toBe('CUMULATIVE_NET_CASH_FLOW_IS_STILL_NEGATIVE_AT_THE_END_OF_THE_PERIOD');
    });

    it('never reports a payback period for a non-positive net benefit', () => {
      for (const result of [
        calculateRoi(normalized(), unavailableQuote()),
        calculateRoi(normalized({ recurringCosts: undefined }), unavailableQuote()),
        calculateRoi(normalized({ implementationCost: { source: 'NONE' } }), unavailableQuote()),
      ]) {
        expect(scenario(result, 'EXPECTED').payback.months).toBeNull();
      }
    });
  });

  describe('§5F/§5I — first-year and multi-year periods', () => {
    const profitable = () =>
      calculateRoi(normalized({ systemCosts: [systemCost({ annualAmount: '120000' })] }), unavailableQuote());

    it('counts one-time costs in YEAR ONE only, and recurring costs in every year', () => {
      const result = profitable();
      const [first, second, third] = scenario(result, 'EXPECTED').evaluationPeriod;

      expect(first.oneTimeCosts).toBe('300000.00');
      expect(first.recurringCosts).toBe('60000.00');
      expect(second.oneTimeCosts).toBe('0.00');
      expect(third.recurringCosts).toBe('60000.00');
    });

    it('sums the first year from the SAME period: one-time plus twelve months of recurring', () => {
      const firstYear = scenario(profitable(), 'EXPECTED').firstYear;

      expect(firstYear.grossBenefits).toBe('192000.00');
      expect(firstYear.oneTimeCosts).toBe('300000.00');
      expect(firstYear.recurringCosts).toBe('60000.00');
      expect(firstYear.totalCosts).toBe('360000.00');
      expect(firstYear.netBenefit).toBe('-168000.00'); // 192000 - 360000
    });

    it('accumulates the net cash flow year by year, and it turns positive in year three', () => {
      const period = scenario(profitable(), 'EXPECTED').evaluationPeriod;

      expect(period.map((year) => year.netCashFlow)).toEqual(['-168000.00', '132000.00', '132000.00']);
      expect(period.map((year) => year.cumulativeNetCashFlow)).toEqual(['-168000.00', '-36000.00', '96000.00']);
    });
  });

  describe('§5E/§7 — the cost basis', () => {
    const verifiedRequest = () =>
      normalized({
        implementationCost: {
          source: 'VERIFIED_PRICE',
          pricingSelection: { packageCode: 'core', moduleCodes: ['hr'], serviceCodes: [], licensedUsers: 40 },
        },
      });

    it('labels a verified price as such, traces it, and takes the price list scale for the answer', () => {
      const result = calculateRoi(verifiedRequest(), verifiedQuote());
      const expected = scenario(result, 'EXPECTED');

      expect(result.costBasis.state).toBe('AVAILABLE');
      expect(result.costBasis.source).toBe('VERIFIED_COMMERCIAL_PRICE');
      expect(result.costBasis.pricingReference).toEqual(verifiedQuote().pricingReference);
      expect(result.reportingScaleBasis).toBe('PRICE_LIST_SCALE');
      expect(result.assumptions).not.toContain(ROI_ASSUMPTIONS.reportingScale);
      expect(result.dataQuality.verifiedCommercialPricePresent).toBe(true);

      // costs 1500000 + 180000 = 1680000 in year one; benefits 72000 x 3 vs costs 2040000 over three.
      expect(expected.firstYear.totalCosts).toBe('1680000.00');
      expect(expected.roi.percent).toBe('-89.41');
    });

    it('refuses a quote in another currency instead of converting it', () => {
      const result = calculateRoi(
        verifiedRequest(),
        verifiedQuote({ currencyCode: 'EUR', oneTimeAmount: '100', annualRecurringAmount: '10' }),
      );

      expect(result.costBasis.state).toBe('UNAVAILABLE');
      expect(result.costBasis.reason).toBe('THE_PRICE_LIST_QUOTES_A_DIFFERENT_CURRENCY');
      expect(result.costBasis.oneTimeAmount).toBeNull();
      expect(scenario(result, 'EXPECTED').roi.percent).toBeNull();
      expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    });

    it('refuses to publish a cost figure for an unavailable quote, and keeps the savings', () => {
      const result = calculateRoi(verifiedRequest(), {
        state: 'UNAVAILABLE',
        source: 'UNAVAILABLE',
        reason: 'PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF',
        currencyCode: 'USD',
      });
      const expected = scenario(result, 'EXPECTED');

      expect(result.costBasis.reason).toBe('PUBLIC_NUMERICAL_PRICING_IS_SWITCHED_OFF');
      expect(expected.annual.grossBenefits).toBe('72000.00');
      expect(expected.firstYear.totalCosts).toBeNull();
      expect(expected.roi.status).toBe('NOT_APPLICABLE');
      expect(expected.roi.reason).toBe('COSTS_ARE_NOT_FULLY_KNOWN_SO_NO_RETURN_IS_REPORTED');
      expect(result.status).toBe('OPERATIONAL_SAVINGS_ONLY');
    });
  });

  describe('§7 — data quality travels with the numbers', () => {
    it('says when the inputs are estimates rather than measurements', () => {
      const result = calculateRoi(
        normalized({ laborProcesses: [process({ confidence: 'CUSTOMER_ESTIMATE' })] }),
        unavailableQuote(),
      );

      expect(result.dataQuality.unverifiedInputPresent).toBe(true);
      expect(result.dataQuality.statement).toContain('SOME_INPUTS_ARE_CUSTOMER_ESTIMATES_NOT_MEASUREMENTS');
      expect(result.dataQuality.statement).toContain('NO_VERIFIED_ARIA_PRICE_IS_INCLUDED');
      expect(result.dataQuality.missingInputs.length).toBeGreaterThan(0);
      expect(result.dataQuality.statement).toContain('SOME_FIGURES_ARE_WITHHELD_BECAUSE_AN_INPUT_IS_MISSING');
    });

    it('distinguishes an estimated input from a customer-provided fact', () => {
      const asFact = calculateRoi(normalized(), unavailableQuote());
      const asEstimate = calculateRoi(
        normalized({ laborProcesses: [process({ confidence: 'CUSTOMER_ESTIMATE' })] }),
        unavailableQuote(),
      );

      expect(asFact.dataQuality.unverifiedInputPresent).toBe(false);
      expect(asFact.dataQuality.statement).toContain('ALL_INPUTS_ARE_CUSTOMER_PROVIDED');
      expect(asEstimate.dataQuality.unverifiedInputPresent).toBe(true);
      // The numbers are identical: only the CLAIM about them differs, which is what §7 asks for.
      expect(scenario(asEstimate, 'EXPECTED').annual.grossBenefits).toBe(
        scenario(asFact, 'EXPECTED').annual.grossBenefits,
      );
    });

    it('always carries its limitations, whatever the numbers say', () => {
      const result = calculateRoi(normalized(), unavailableQuote());

      expect(result.limitations).toEqual(expect.arrayContaining(['NOT_A_QUOTATION_AND_NOT_A_PROPOSAL']));
      expect(result.limitations.join('|')).toContain('ESTIMATE_ONLY_NOT_A_GUARANTEE');
    });
  });

  describe('determinism', () => {
    it('produces an identical result for identical input, with no timestamp to differ', () => {
      const first = calculateRoi(normalized(), verifiedQuote());
      const second = calculateRoi(normalized(), verifiedQuote());

      expect(JSON.stringify(first)).toBe(JSON.stringify(second));
      expect(JSON.stringify(first)).not.toContain('computedAt');
    });

    it('does not mutate the request it was given', () => {
      const input = normalized();
      const before = JSON.stringify(input);

      calculateRoi(input, verifiedQuote());

      expect(JSON.stringify(input)).toBe(before);
    });
  });
});

