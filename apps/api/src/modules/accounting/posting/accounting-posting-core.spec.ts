import { Prisma } from '../../../generated/accounting-client';
import {
  MONEY_SCALE,
  RATE_SCALE,
  ZERO,
  assertNotNumber,
  isDecimalString,
  parseAmount,
  parseRate,
  sumDecimals,
} from './accounting-decimal';
import {
  assertBalanced,
  assertLineScales,
  assertParentConsistency,
  assertProvenance,
  assertRateSnapshots,
  buildDimensionKey,
  groupLinesForProjection,
  validateLines,
} from './accounting-entry-rules';
import {
  ACCOUNTING_POSTING_ERROR,
  AccountingPostingError,
  httpStatusFor,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';

/**
 * STAGE 8 — THE PURE CORE: money, shape, balance, scope and the error vocabulary.
 *
 * These tests are the UNIT evidence for `AC-GL-02`, `AC-GL-03`, `AC-GL-05` and the error-mapping half of
 * `AC-GL-10`. They are the vectors `10` §D.8 names, written as executable assertions rather than as a design
 * table, plus the shape rules `INV-16` states and the canonicalisation the projection depends on.
 *
 * WHAT THEY CANNOT PROVE, stated so the boundary is visible: nothing here touches PostgreSQL. The `NUMERIC`
 * round-trip, the unique keys, the row lock and the rollback behaviour are facts of the database and are
 * measured in the (authorization-gated) real-PostgreSQL suite — not asserted against a fake.
 */
describe('Accounting decimal policy (10 §D.8 vectors)', () => {
  it('does not reproduce the JavaScript float that started this whole design (vector 1)', () => {
    expect(0.1 + 0.2).not.toBe(0.3);
    expect(new Prisma.Decimal('0.1').plus('0.2').equals('0.3')).toBe(true);
    expect(new Prisma.Decimal('0.1').plus('0.2').toFixed()).toBe('0.3');
  });

  it('refuses a half-rial rather than rounding it (vector 3)', () => {
    expect(ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID).toBe(
      'ACCOUNTING_AMOUNT_PRECISION_INVALID'
    );
    expect(() => parseAmount('1000000.5', 'debit', 0)).toThrow(AccountingPostingError);
    expect(() => parseAmount('1000000.5', 'debit', 0)).toThrow(/more fractional digits/);
    expect(parseAmount('1000000', 'debit', 0).toFixed()).toBe('1000000');
  });

  it('accepts a representable USD amount and refuses one that is finer than the exponent', () => {
    expect(parseAmount('33.34', 'debit', 2).toFixed()).toBe('33.34');
    expect(() => parseAmount('33.335', 'debit', 2)).toThrow(/more fractional digits/);
  });

  it('preserves a fourteen-millionth rate to ten decimals, and never uses exponent notation (vector 8)', () => {
    const rate = parseRate('0.0000238', 'rate');
    expect(rate.toFixed()).toBe('0.0000238');
    expect(rate.toFixed()).not.toContain('e');
    expect(RATE_SCALE).toBe(10);
    expect(MONEY_SCALE).toBe(4);
    expect(() => parseRate('0.00002380000001', 'rate')).toThrow(/more than 10 decimals/);
  });

  it('refuses a zero or negative rate, because a silent factor of one is a wrong amount', () => {
    expect(() => parseRate('0', 'rate')).toThrow(/greater than zero/);
    expect(() => parseRate('-1.5', 'rate')).toThrow(/greater than zero/);
  });

  it('closes the float door at construction: a JSON number is never a monetary value', () => {
    expect(() => parseAmount(1234.5678, 'debit', 4)).toThrow(/decimal string/);
    expect(() => assertNotNumber(0.1, 'debit')).toThrow(AccountingPostingError);
    expect(isDecimalString('1e3')).toBe(false);
    expect(isDecimalString(' 12')).toBe(false);
    expect(isDecimalString('1,234.5')).toBe(false);
    expect(isDecimalString('1234.5678')).toBe(true);
    // The vector the design calls out by name: a Decimal built from a float is refused, while the same value as a
    // string is exact.
    expect(() => parseAmount(String(0.1 + 0.2), 'debit', 4)).toThrow(/more fractional digits|decimal string/);
    expect(new Prisma.Decimal('0.1').plus('0.2').equals(new Prisma.Decimal('0.3'))).toBe(true);
  });

  it('accumulates exactly over ten thousand lines (vector 9)', () => {
    const lines = Array.from({ length: 10_000 }, () => new Prisma.Decimal('0.0001'));
    expect(sumDecimals(lines).equals(new Prisma.Decimal('1'))).toBe(true);
    expect(sumDecimals(lines).toFixed()).toBe('1');
    expect(sumDecimals([]).equals(ZERO)).toBe(true);
  });
});
describe('Accounting entry shape and balance (INV-16, INV-01)', () => {
  const balanced = [
    { accountIdentityId: 'a', debit: '100.0000', credit: '0' },
    { accountIdentityId: 'b', debit: '0', credit: '100.0000' },
  ];

  it('refuses an entry with fewer than two lines, without touching money at all', () => {
    expect(() => validateLines([{ accountIdentityId: 'a', debit: '1', credit: '0' }])).toThrow(
      /at least two lines/
    );
  });

  it('refuses a negative amount, a line with both sides and a line with neither', () => {
    expect(() =>
      validateLines([
        { accountIdentityId: 'a', debit: '-1', credit: '0' },
        { accountIdentityId: 'b', debit: '0', credit: '-1' },
      ])
    ).toThrow(/negative amount/);
    expect(() =>
      validateLines([
        { accountIdentityId: 'a', debit: '1', credit: '1' },
        { accountIdentityId: 'b', debit: '1', credit: '0' },
      ])
    ).toThrow(/both a debit and a credit/);
    expect(() =>
      validateLines([
        { accountIdentityId: 'a', debit: '0', credit: '0' },
        { accountIdentityId: 'b', debit: '1', credit: '0' },
      ])
    ).toThrow(/neither a debit nor a credit/);
  });

  it('balances exactly, keeps the caller’s line order, and refuses a one-minor-unit difference', () => {
    const lines = validateLines(balanced);
    expect(lines.map((line) => line.lineNo)).toEqual([1, 2]);
    const totals = assertBalanced(lines);
    expect(totals.totalDebit.toFixed()).toBe('100');
    expect(totals.totalCredit.toFixed()).toBe('100');
    const off = validateLines([
      { accountIdentityId: 'a', debit: '100.0000', credit: '0' },
      { accountIdentityId: 'b', debit: '0', credit: '99.9999' },
    ]);
    expect(() => assertBalanced(off)).toThrow(/does not balance/);
    const zero = validateLines([
      { accountIdentityId: 'a', debit: '0.0001', credit: '0' },
      { accountIdentityId: 'b', debit: '0', credit: '0.0001' },
    ]);
    expect(assertBalanced(zero).totalDebit.toFixed()).toBe('0.0001');
  });

  it('enforces each line’s currency exponent and the mandatory rate snapshot (INV-L8)', () => {
    const exponents = new Map([
      ['IRR', 0],
      ['USD', 2],
    ]);
    expect(() => assertLineScales(validateLines(balanced), exponents, 'IRR')).not.toThrow();
    const fractionalInIrr = validateLines([
      { accountIdentityId: 'a', debit: '1.5', credit: '0', currencyCode: 'IRR' },
      { accountIdentityId: 'b', debit: '0', credit: '1.5', currencyCode: 'IRR' },
    ]);
    expect(() => assertLineScales(fractionalInIrr, exponents, 'IRR')).toThrow(
      /finer than the currency/
    );
    const foreignWithoutRate = validateLines([
      { accountIdentityId: 'a', debit: '1.00', credit: '0', currencyCode: 'USD' },
      { accountIdentityId: 'b', debit: '0', credit: '1.00', currencyCode: 'USD' },
    ]);
    expect(() => assertRateSnapshots(foreignWithoutRate, 'IRR')).toThrow(/rate snapshot is mandatory/);
    const foreignWithRate = validateLines([
      { accountIdentityId: 'a', debit: '1.00', credit: '0', currencyCode: 'USD', rate: '52000' },
      { accountIdentityId: 'b', debit: '0', credit: '1.00', currencyCode: 'USD', rate: '52000' },
    ]);
    expect(() => assertRateSnapshots(foreignWithRate, 'IRR')).not.toThrow();
  });

  it('asserts the parent book and period of stored lines (INV-15 / R-A) and provenance (INV-L7)', () => {
    expect(() =>
      assertParentConsistency(
        { bookId: 'book-1', periodId: 'period-1' },
        [{ lineNo: 1, bookId: 'book-1', periodId: 'period-1' }]
      )
    ).not.toThrow();
    expect(() =>
      assertParentConsistency(
        { bookId: 'book-1', periodId: 'period-1' },
        [{ lineNo: 1, bookId: 'book-1', periodId: 'period-2' }]
      )
    ).toThrow(/does not belong to its parent entry/);
    expect(() => assertProvenance('MANUAL', {})).not.toThrow();
    expect(() => assertProvenance('SYSTEM', { sourceContext: 'financial' })).toThrow(
      /complete provenance/
    );
    /**
     * S8-DEF-1 — THE FIFTH FIELD. `accounting_journal_entry_provenance_check` requires `rule_version` for every
     * non-`MANUAL` entry, and this function checked only four of the five, so an incomplete provenance travelled
     * to the database and came back as a `23514` the caller could not act on. The corrected contract refuses
     * first, with a code and a status — while a MANUAL entry keeps the one exception the contract permits.
     */
    const refusal = ((): { code?: string; httpStatus?: number } | null => {
      try {
        assertProvenance('REVERSAL', {
          sourceContext: 'accounting',
          sourceType: 'REVERSAL',
          sourceId: 'entry-1',
          sourceState: 'POSTED',
        });
        return null;
      } catch (error) {
        return error as { code?: string; httpStatus?: number };
      }
    })();
    expect(refusal?.code).toBe('ACCOUNTING_PROVENANCE_MISSING');
    expect(refusal?.httpStatus).toBe(422);
    expect(() =>
      assertProvenance('SYSTEM', {
        sourceContext: 'financial',
        sourceType: 'CHECK_ISSUANCE',
        sourceId: 'doc-1',
        sourceState: 'ISSUED',
        ruleVersion: 'v1',
      })
    ).not.toThrow();
  });
});
describe('The canonical grouping the projection depends on', () => {
  it('is order-independent, so the writer and the rebuild cannot derive two different keys', () => {
    const left = buildDimensionKey([
      { levelIdentityId: 'L2', valueId: 'V2', levelOrdinal: 2 },
      { levelIdentityId: 'L1', valueId: 'V1', levelOrdinal: 1 },
    ]);
    const right = buildDimensionKey([
      { levelIdentityId: 'L1', valueId: 'V1', levelOrdinal: 1 },
      { levelIdentityId: 'L2', valueId: 'V2', levelOrdinal: 2 },
    ]);
    expect(left).toBe(right);
    expect(left).toBe('L1:V1|L2:V2');
    expect(buildDimensionKey([])).toBe('');
  });

  it('groups a posting into one row per (account, dimension key) with an exact line count', () => {
    const lines = validateLines([
      { accountIdentityId: 'a', debit: '10.0000', credit: '0' },
      { accountIdentityId: 'a', debit: '0', credit: '2.5000' },
      { accountIdentityId: 'b', debit: '0', credit: '7.5000' },
    ]);
    const rows = groupLinesForProjection(lines, 'period-1');
    expect(rows).toHaveLength(2);
    const accountA = rows.find((row) => row.accountIdentityId === 'a');
    expect(accountA?.debitTotal.toFixed()).toBe('10');
    expect(accountA?.creditTotal.toFixed()).toBe('2.5');
    expect(accountA?.lineCount).toBe(2);
    expect(accountA?.periodId).toBe('period-1');
  });
});

describe('The error vocabulary is closed, typed and safe to return', () => {
  it('maps each code to one HTTP status, with the two authorization refusals as 403', () => {
    expect(httpStatusFor('ACCOUNTING_TENANT_REQUIRED')).toBe(403);
    expect(httpStatusFor('ACCOUNTING_SELF_APPROVAL_FORBIDDEN')).toBe(403);
    expect(httpStatusFor('ACCOUNTING_PERIOD_NOT_OPEN')).toBe(409);
    expect(httpStatusFor('ACCOUNTING_ENTRY_UNBALANCED')).toBe(422);
    expect(httpStatusFor('ACCOUNTING_ENTRY_NOT_FOUND')).toBe(404);
    expect(httpStatusFor('ACCOUNTING_NUMBER_ALLOCATION_FAILED')).toBe(500);
  });

  it('carries a code, a status and safe details — never SQL, a driver error or a secret', () => {
    const error = postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED,
      'The entry does not balance: total debit must equal total credit exactly.',
      { lineCount: 2 }
    );
    expect(isAccountingPostingError(error)).toBe(true);
    expect(error.code).toBe('ACCOUNTING_ENTRY_UNBALANCED');
    expect(error.httpStatus).toBe(422);
    expect(error.details).toEqual({ lineCount: 2 });
    expect(error.message).not.toMatch(/select |postgres|password|prisma\.|\$queryRaw/i);
    expect(isAccountingPostingError(new Error('boom'))).toBe(false);
  });
});
