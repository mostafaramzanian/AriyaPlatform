import { Prisma } from '../generated/core-client';
import {
  MONEY_SCALE,
  amountString as pricingAmountString,
  roundAmount as pricingRoundAmount,
  toMoney as pricingToMoney,
} from '../pricing/pricing-money';
import {
  ROI_MONEY_SCALE,
  ZERO,
  amountString,
  assertCurrencyScale,
  percentString,
  rateString,
  roundAmount,
  toHours,
  toMoney,
  toQuantity,
  toRate,
} from './roi-money';
import { RoiError } from './roi.errors';

/**
 * PHASE 8.3 §5: the money rules, asserted rather than described.
 *
 * The last block is the interesting one. ROI has its OWN money module — so its refusals are `ROI_*`
 * rather than `PRICING_*` — and two money modules that rounded differently would produce a total that
 * depends on which side of the module boundary it was computed on. So that parity is not asserted in
 * a comment: the same values are pushed through both implementations and the results, and the
 * refusals, must match.
 */
describe('PHASE 8.3 ROI money', () => {
  describe('a monetary value is never a JavaScript number', () => {
    it('refuses a number, because the exact value is already gone by then', () => {
      for (const value of [12.5, 0, 1e9, Number.NaN]) {
        expect(() => toMoney(value, 'amount')).toThrow(RoiError);
      }

      expect(() => toMoney(12.5, 'amount')).toThrow(/never a JavaScript number/);
    });

    it('answers with ROI_PRECISION_VIOLATION, not a pricing code', () => {
      try {
        toMoney(12.5, 'loadedHourlyCost');
        throw new Error('expected a refusal');
      } catch (error) {
        expect(error).toBeInstanceOf(RoiError);
        expect((error as RoiError).code).toBe('ROI_PRECISION_VIOLATION');
        expect((error as RoiError).details).toEqual({ field: 'loadedHourlyCost', receivedType: 'number' });
      }
    });

    it('accepts an exact decimal string and a Decimal, and preserves the value exactly', () => {
      expect(toMoney('1234.35', 'amount').toString()).toBe('1234.35');
      expect(toMoney(new Prisma.Decimal('0.1'), 'amount').toString()).toBe('0.1');
      // The case the whole module exists for.
      expect(toMoney('0.1', 'a').plus(toMoney('0.2', 'b')).toString()).toBe('0.3');
    });

    it('refuses a shape that is not an exact amount, and names the field', () => {
      for (const bad of ['', 'abc', '1e9', '1,000', '1.23456', '.5', '12.']) {
        expect(() => toMoney(bad, 'annualAmount')).toThrow(/annualAmount/);
      }
      expect(() => toMoney('123456789012345', 'annualAmount')).toThrow(RoiError);
    });
  });

  describe('rates, hours and counts', () => {
    it('reads a rate as an exact fraction of at most six decimals', () => {
      expect(toRate('0.25', 'rate').toString()).toBe('0.25');
      expect(toRate('1', 'rate').toString()).toBe('1');
      expect(() => toRate('0.1234567', 'rate')).toThrow(/rate/);
      expect(() => toRate(0.25, 'rate')).toThrow(/never a JavaScript number/);
    });

    it('reads hours with at most two decimals and refuses a negative month', () => {
      expect(toHours('18.25', 'h').toString()).toBe('18.25');
      expect(toHours('0', 'h').toString()).toBe('0');
      for (const bad of ['18.256', '-1', '18,5', 18]) {
        expect(() => toHours(bad, 'hoursPerPersonPerMonth')).toThrow(
          /hoursPerPersonPerMonth|never a JavaScript number/,
        );
      }
    });

    it('refuses a fractional count instead of rounding it', () => {
      expect(toQuantity('12', 'people')).toBe(12);
      expect(toQuantity(12, 'people')).toBe(12);
      expect(() => toQuantity('2.5', 'people')).toThrow(RoiError);
      expect(() => toQuantity(2.5, 'people')).toThrow(RoiError);
      expect(() => toQuantity('-3', 'people')).toThrow(RoiError);
      expect(() => toQuantity({}, 'people')).toThrow(RoiError);
    });
  });

  describe('rounding and publication', () => {
    it('rounds HALF_UP at the declared scale, once', () => {
      expect(amountString(roundAmount(new Prisma.Decimal('1234.345'), 2), 2)).toBe('1234.35');
      expect(amountString(roundAmount(new Prisma.Decimal('1234.344'), 2), 2)).toBe('1234.34');
      expect(amountString(roundAmount(new Prisma.Decimal('1234.5'), 0), 0)).toBe('1235');
    });

    it('publishes a rate at four decimals and a percentage at two', () => {
      expect(rateString(new Prisma.Decimal('0.25'))).toBe('0.2500');
      expect(rateString(new Prisma.Decimal('0.123456'), 6)).toBe('0.123456');
      expect(percentString(new Prisma.Decimal('0.25'))).toBe('25.00');
      expect(percentString(new Prisma.Decimal('-0.0625'))).toBe('-6.25');
      // A missing percentage is `null`, never "0.00".
      expect(percentString(null)).toBeNull();
    });

    it('refuses an unsupported rounding mode rather than defaulting to one', () => {
      expect(() => roundAmount(new Prisma.Decimal('1.005'), 2, 'BANKERS' as never)).toThrow(
        /Unsupported rounding mode/,
      );
    });

    it('refuses a currency scale the money columns cannot hold', () => {
      expect(assertCurrencyScale(2, 'USD')).toBe(2);
      expect(assertCurrencyScale(0, 'IRR')).toBe(0);
      expect(() => assertCurrencyScale(5, 'USD')).toThrow(/stores 4/);
      expect(() => assertCurrencyScale(-1, 'USD')).toThrow(RoiError);
      expect(() => assertCurrencyScale('2', 'USD')).toThrow(RoiError);
    });

    it('has a zero that is a Decimal, so arithmetic on it stays exact', () => {
      expect(ZERO.plus(ZERO).toString()).toBe('0');
      expect(ZERO.isZero()).toBe(true);
    });
  });

  /**
   * THE DRIFT GUARD. ROI and pricing each own their money helpers; if the two ever disagreed about a
   * value, the same figure would mean different things on the two sides of the integration boundary.
   */
  describe('parity with PHASE 8.2 pricing money', () => {
    const values = ['0', '0.1', '0.2', '1234.345', '999999.9999', '-7.5', '10000000000000'];
    const oddities = ['1e9', '1.23456', '', ' 12 ', '-0.5', 'abc'];

    it('declares the same scale as the pricing engine', () => {
      expect(ROI_MONEY_SCALE).toBe(MONEY_SCALE);
    });

    it.each(values)('rounds %s to the same string as the pricing engine', (value) => {
      const roi = amountString(roundAmount(new Prisma.Decimal(value), 2), 2);
      const pricing = pricingAmountString(pricingRoundAmount(pricingToMoney(value, 'v'), 2, 'HALF_UP'), 2);

      expect(roi).toBe(pricing);
    });

    it.each([...values, ...oddities])('accepts or refuses %s exactly as the pricing engine does', (value) => {
      expect(tryRead(() => toMoney(value, 'v'))).toBe(tryRead(() => pricingToMoney(value, 'v')));
    });

    it.each([12.5, 0, 1234 as unknown])('refuses the number %s exactly as the pricing engine does', (value) => {
      expect(tryRead(() => toMoney(value, 'v'))).toBe(tryRead(() => pricingToMoney(value, 'v')));
    });
  });
});

function tryRead(read: () => unknown): string {
  try {
    read();
    return 'accepted';
  } catch {
    return 'refused';
  }
}