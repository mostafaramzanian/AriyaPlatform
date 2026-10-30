import { buildRoiRequest, normalizeDigitString, percentToRate } from '@/lib/roi-request';
import { roiCalculatorSchema } from '@/lib/validation';

/**
 * PHASE 8.3 §14 — the form → request translation, tested where it can silently lose a digit.
 *
 * `percentToRate` IS THE INTERESTING ONE. The obvious implementation is `percent / 100`, and in
 * binary floating point that is not always the fraction the visitor typed. This one moves the decimal
 * point in string form, so `30` is `0.30` and `7.5` is `0.75` — exactly, and testably.
 */
describe('PHASE 8.3 ROI form translation', () => {
  describe('percentToRate', () => {
    it.each([
      [0, '0.00'],
      [30, '0.30'],
      [100, '1.00'],
      [7.5, '0.075'],
      ['33.33', '0.3333'],
      ['0.5', '0.005'], // half of one percent, exactly
      ['۱۲', '0.12'], // Persian digits are read, not rejected
      ['30%', '0.30'], // a trailing sign is tolerated and stripped
    ])('turns %s into %s', (input, expected) => {
      expect(percentToRate(input)).toBe(expected);
    });

    it('refuses something that is not a percentage instead of guessing', () => {
      for (const bad of ['', 'abc', '1e3', '-5', '1000', {}]) {
        expect(() => percentToRate(bad as never)).toThrow();
      }
    });

    it('never produces a value the API would refuse as a rate', () => {
      for (const percent of [0, 1, 25, 50, 99, 100, 33.33]) {
        const rate = percentToRate(percent);

        expect(rate).toMatch(/^(0\.[0-9]{2,6}|1\.00)$/);
        expect(Number(rate)).toBeLessThanOrEqual(1);
      }
    });

    it('keeps the value it was given: 30 percent is exactly three tenths, not 0.30000000000000004', () => {
      expect(percentToRate(30)).toBe('0.30');
      expect(Number(percentToRate(30))).toBe(0.3);
      expect(percentToRate('10') + '').toBe('0.10');
    });
  });

  describe('normalizeDigitString', () => {
    it('accepts separators, spaces and Persian digits and returns the exact figure', () => {
      expect(normalizeDigitString('1,250,000')).toBe('1250000');
      expect(normalizeDigitString(' 900 ')).toBe('900');
      expect(normalizeDigitString('۱۲۳')).toBe('123');
      expect(normalizeDigitString('1200.50')).toBe('1200.50');
    });
  });

  describe('buildRoiRequest', () => {
    const form = roiCalculatorSchema.parse({
      currencyCode: 'IRR',
      evaluationPeriodYears: '3',
      departments: '4',
      licensedUsers: '25',
      processes: [
        {
          activityGroup: 'MANUAL_DATA_ENTRY',
          peopleInvolved: '5',
          hoursPerPersonPerMonth: '12.5',
          savingsPercent: '40',
          loadedHourlyCost: '1,000,000',
          confidence: 'CUSTOMER_ESTIMATE',
        },
      ],
      systemAnnualAmount: '900,000,000',
      systemAvoidablePercent: '100',
      reworkAnnualCost: '120,000,000',
      reworkAvoidablePercent: '50',
      hostingMonthlyAmount: '20,000,000',
      implementationSource: 'CUSTOMER_ESTIMATE',
      oneTimeAmount: '5,000,000,000',
      monthlyRecurringAmount: '',
      overlappingLaborAcknowledged: false,
    });

    it('sends fractions, exact digit strings, and no float anywhere', () => {
      const body = buildRoiRequest(form) as {
        laborProcesses: Record<string, unknown>[];
        systemCosts: Record<string, unknown>[];
        implementationCost: Record<string, unknown>;
      };

      expect(body.laborProcesses[0]).toMatchObject({
        code: 'process-1',
        activityGroup: 'MANUAL_DATA_ENTRY',
        peopleInvolved: 5,
        hoursPerPersonPerMonth: '12.5',
        realizableSavingsRate: '0.40',
        loadedHourlyCost: '1000000',
      });

      expect(body.systemCosts[0]).toMatchObject({ annualAmount: '900000000', avoidableRate: '1.00' });
      expect(body.implementationCost).toEqual({
        source: 'CUSTOMER_ESTIMATE',
        oneTimeAmount: '5000000000',
        monthlyRecurringAmount: undefined,
      });
    });

    it('omits what the visitor left empty, so an absent input stays ABSENT rather than becoming zero', () => {
      const withoutOptional = roiCalculatorSchema.parse({
        currencyCode: 'IRR',
        licensedUsers: '10',
        implementationSource: 'CUSTOMER_ESTIMATE',
        oneTimeAmount: '1000',
        processes: [
          {
            activityGroup: 'FINANCIAL_CLOSING',
            peopleInvolved: '2',
            hoursPerPersonPerMonth: '5',
            savingsPercent: '20',
            loadedHourlyCost: '500',
            confidence: 'CUSTOMER_PROVIDED',
          },
        ],
      });

      const body = buildRoiRequest(withoutOptional) as Record<string, unknown>;

      expect(body.recurringCosts).toBeUndefined();
      expect(body.systemCosts).toEqual([]);
      expect(body.rework).toBeUndefined();
    });

    it('never sends a price-list code, because a caller cannot choose what prices it', () => {
      const serialized = JSON.stringify(buildRoiRequest(form));

      expect(serialized).not.toContain('catalogCode');
      expect(serialized).not.toContain('pricingSelection');
      expect(serialized).not.toContain('packageCode');
    });

    it('declares the platform cost once, and the other recurring costs separately', () => {
      const body = buildRoiRequest(form) as { recurringCosts: Record<string, unknown> };

      expect(body.recurringCosts).toEqual({ hostingMonthlyAmount: '20000000' });
      expect(JSON.stringify(body.recurringCosts)).not.toContain('subscription');
    });
  });
});
