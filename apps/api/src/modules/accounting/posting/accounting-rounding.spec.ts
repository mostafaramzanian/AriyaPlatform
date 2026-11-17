import { Prisma } from '../../../generated/accounting-client';
import { parseAmount } from './accounting-decimal';
import {
  assertBalanced,
  assertLineScales,
  validateLines,
  type ValidatedLine,
} from './accounting-entry-rules';
import {
  ACCOUNTING_POSTING_ERROR,
  AccountingPostingError,
  httpStatusFor,
} from './accounting-posting.errors';
import {
  IMPLEMENTED_ROUNDING_POLICIES,
  ROUNDING_POLICIES,
  ROUNDING_POLICY_LINE,
  ROUNDING_POLICY_NONE,
  applyDocumentResidual,
  assertCurrencyExponent,
  assertImplementedPolicy,
  residualBound,
  resolveRoundingPolicy,
  roundToExponent,
  type RoundingTarget,
} from './accounting-rounding';

/**
 * UNIT EVIDENCE for WP-E, the `§D.5` document-residual path: `ROUND_HALF_UP` line rounding, exactly ONE residual
 * line to the book's rounding-difference account, and an exactly balanced final entry — with the strict
 * `assertBalanced` UNCHANGED.
 *
 * WHAT THESE TESTS ARE FOR, STATED AS THE RULE THEY PIN. The interesting claim is not that `0.005` rounds to
 * `0.01`. It is that a rounding residue and an unbalanced document are DIFFERENT THINGS, and that this path carries
 * the first while refusing the second: a difference inside what rounding can explain becomes one visible residual
 * line, and a difference outside it is `ACCOUNTING_ENTRY_UNBALANCED`. Remove that bound and the residual account
 * becomes a place to post any imbalance.
 *
 * WHAT THEY CANNOT PROVE, stated so the boundary is visible: nothing here touches PostgreSQL. That the residual
 * line is storable at the currency's scale, that the writer accepts the returned lines inside its transaction, and
 * that a rounded document's `NUMERIC(19,4)` round-trip is exact are facts of the database and belong to the
 * real-PostgreSQL suite — not to a fake.
 */
/** One already-parsed line, built directly so a vector states only what it is about. */
function line(
  lineNo: number,
  debit: string,
  credit: string,
  currencyCode: string | null = null
): ValidatedLine {
  return {
    lineNo,
    accountIdentityId: `acct-${lineNo}`,
    debit: new Prisma.Decimal(debit),
    credit: new Prisma.Decimal(credit),
    currencyCode,
    foreignAmount: null,
    rate: null,
    partyRef: null,
    dimensions: [],
  };
}

/** The refusal a call produces, so a vector can assert the code, the status and the message together. */
function refusalOf(run: () => unknown): AccountingPostingError {
  try {
    run();
  } catch (error) {
    if (error instanceof AccountingPostingError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, but the call returned a value.');
}

const RESIDUAL_ACCOUNT = '00000000-0000-4000-8000-0000000000ff';

/** A valid target: the ratified `LINE` policy, a named residual account, and the functional currency's exponent. */
function target(overrides: Partial<RoundingTarget> = {}): RoundingTarget {
  return {
    roundingPolicy: ROUNDING_POLICY_LINE,
    roundingDifferenceAccountId: RESIDUAL_ACCOUNT,
    currencyExponent: 2,
    ...overrides,
  };
}

describe('Accounting rounding policy (WP-E, 08 §D.5)', () => {
  it('recognises exactly two policies, both observed in this repository, and refuses any other by name', () => {
    expect(ROUNDING_POLICIES).toEqual(['NONE', 'LINE']);
    expect(resolveRoundingPolicy(ROUNDING_POLICY_NONE)).toBe('NONE');
    expect(resolveRoundingPolicy(ROUNDING_POLICY_LINE)).toBe('LINE');
    // The residual path is the implementation of `LINE` alone: `NONE` is recognised and deliberately not this
    // service's, so asking this service to round a `NONE` book is a caller defect rather than a default.
    expect(IMPLEMENTED_ROUNDING_POLICIES).toEqual(['LINE']);
    expect(assertImplementedPolicy(ROUNDING_POLICY_LINE)).toBe('LINE');
  });

  it('refuses an unrecognised policy instead of defaulting to the recognised ones', () => {
    for (const policy of ['ROUND_HALF_UP', 'ROUND_HALF_EVEN', 'DOCUMENT', 'none', '', null]) {
      const refusal = refusalOf(() => resolveRoundingPolicy(policy));
      expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ROUNDING_POLICY_UNSUPPORTED);
      expect(refusal.code).toBe('ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED');
      expect(refusal.httpStatus).toBe(422);
      expect(httpStatusFor(refusal.code)).toBe(422);
      expect(refusal.message).toMatch(/not one this core recognises/);
      // The policy it was given is reported as data, so a reader can see which configuration to fix.
      expect(refusal.details.policy).toBe(typeof policy === 'string' ? policy : null);
    }
  });

  it('refuses a recognised policy that is not the one the residual path implements', () => {
    const refusal = refusalOf(() => assertImplementedPolicy(ROUNDING_POLICY_NONE));
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ROUNDING_POLICY_UNSUPPORTED);
    expect(refusal.httpStatus).toBe(422);
    expect(refusal.details.policy).toBe('NONE');
    expect(refusal.message).toMatch(/must refuse a finer amount instead of rounding it/);
  });

  it('refuses an exponent that is not an integer the money scale holds', () => {
    for (const exponent of [2.5, -1, 5, Number.NaN, '2', null]) {
      const refusal = refusalOf(() => assertCurrencyExponent(exponent));
      expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID);
      expect(refusal.httpStatus).toBe(422);
    }
    expect(assertCurrencyExponent(0)).toBe(0);
    expect(assertCurrencyExponent(4)).toBe(4);
  });

  it('rounds half AWAY FROM ZERO at the exponent, on the decimal value and never on a float', () => {
    expect(roundToExponent(new Prisma.Decimal('0.005'), 2).toFixed()).toBe('0.01');
    // `toFixed()` with no argument STRIPS trailing zeros (`'0.00'` renders as `'0'`), so an exponent-2 vector
    // renders at the exponent explicitly: the scale is part of what this test is about.
    expect(roundToExponent(new Prisma.Decimal('0.0049999'), 2).toFixed(2)).toBe('0.00');
    expect(roundToExponent(new Prisma.Decimal('1.005'), 2).toFixed()).toBe('1.01');
    expect(roundToExponent(new Prisma.Decimal('2.5'), 0).toFixed()).toBe('3');
    // The naive FLOAT route to the same rule, for contrast: in binary floating point `1.005` is
    // `1.00499999999999989...`, so multiplying by 100 and adding a half gives `100.99999999999999`, and truncating
    // that yields `100`. A hand-written float rounding would therefore answer `1.00` where the decimal rule answers
    // `1.01` — one minor unit, invented by the arithmetic rather than by the document.
    expect((1.005 * 100 + 0.5) | 0).toBe(100);
    expect(new Prisma.Decimal('0.1').plus('0.2').toFixed()).toBe('0.3');
    expect(roundToExponent(new Prisma.Decimal('0.1').plus('0.2'), 2).toFixed()).toBe('0.3');
  });

  it('rounds a half-rial on the CONVERTED path while the CALLER path still refuses it (10 §D.3 vector 3)', () => {
    // The one place a half-rial is allowed to become a whole one: the functional amount of a converted document.
    expect(roundToExponent(new Prisma.Decimal('1000000.5'), 0).toFixed()).toBe('1000001');
    // The caller path is untouched: an amount a caller STATES is still refused, never rounded.
    expect(() => parseAmount('1000000.5', 'debit', 0)).toThrow(/more fractional digits/);
  });

  it('computes the bound of what rounding can explain, exactly', () => {
    expect(residualBound(2, 2).toFixed()).toBe('0.01');
    expect(residualBound(3, 2).toFixed()).toBe('0.015');
    expect(residualBound(2, 0).toFixed()).toBe('1');
    expect(residualBound(1, 4).toFixed()).toBe('0.00005');
  });
});


describe('Accounting document residual (WP-E, 08 §D.5)', () => {
  it('carries the residue to the CREDIT side when rounding makes the debit side larger', () => {
    const result = applyDocumentResidual([line(1, '10.005', '0'), line(2, '0', '10.00')], target());
    expect(result.lines).toHaveLength(3);
    expect(result.lines[0].debit.toFixed(2)).toBe('10.01');
    expect(result.lines[1].credit.toFixed(2)).toBe('10.00');
    const residual = result.residual;
    expect(residual).not.toBeNull();
    expect(residual?.lineNo).toBe(3);
    expect(residual?.accountIdentityId).toBe(RESIDUAL_ACCOUNT);
    expect(residual?.debit.toFixed()).toBe('0');
    expect(residual?.credit.toFixed()).toBe('0.01');
    // The residue is FUNCTIONAL-CURRENCY-ONLY: it is the artefact of a conversion, so it names no transaction
    // currency, carries no foreign amount and snaps no rate.
    expect(residual?.currencyCode).toBeNull();
    expect(residual?.foreignAmount).toBeNull();
    expect(residual?.rate).toBeNull();
    expect(result.roundedResidual.toFixed()).toBe('0.01');
    expect(result.totals.totalDebit.toFixed()).toBe('10.01');
    expect(result.totals.totalDebit.equals(result.totals.totalCredit)).toBe(true);
  });

  it('carries the residue to the DEBIT side when rounding makes the credit side larger', () => {
    const result = applyDocumentResidual([line(1, '10.00', '0'), line(2, '0', '10.005')], target());
    expect(result.lines).toHaveLength(3);
    expect(result.lines[1].credit.toFixed()).toBe('10.01');
    expect(result.residual?.debit.toFixed()).toBe('0.01');
    expect(result.residual?.credit.toFixed()).toBe('0');
    expect(result.totals.totalCredit.toFixed()).toBe('10.01');
  });

  it('adds NO line when rounding leaves the entry balanced, and reports a zero residue', () => {
    const result = applyDocumentResidual([line(1, '10.004', '0'), line(2, '0', '10.00')], target());
    expect(result.residual).toBeNull();
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0].debit.toFixed(2)).toBe('10.00');
    expect(result.roundedResidual.isZero()).toBe(true);
    expect(result.totals.totalDebit.toFixed(2)).toBe('10.00');
  });

  it('numbers the residual line after the caller highest line, renumbering nothing', () => {
    const result = applyDocumentResidual([line(1, '10.005', '0'), line(7, '0', '10.00')], target());
    expect(result.lines.map((entry) => entry.lineNo)).toEqual([1, 7, 8]);
    expect(result.residual?.lineNo).toBe(8);
  });

  it('carries a one-minor-unit difference that rounding CREATED, because that is what a residue is', () => {
    // Debit rounds up to 0.01, credit rounds down to 0.00: the difference is 0.01 and the bound is 0.01.
    const result = applyDocumentResidual([line(1, '0.005', '0'), line(2, '0', '0.001')], target());
    expect(result.roundedResidual.toFixed()).toBe('0.01');
    expect(result.residual?.credit.toFixed()).toBe('0.01');
    expect(residualBound(2, 2).equals(result.roundedResidual)).toBe(true);
    expect(result.totals.totalDebit.toFixed()).toBe('0.01');
  });

  it('refuses a difference LARGER than rounding can explain, naming both figures', () => {
    const refusal = refusalOf(() =>
      applyDocumentResidual([line(1, '100.00', '0'), line(2, '0', '90.00')], target())
    );
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED);
    expect(refusal.httpStatus).toBe(422);
    expect(refusal.message).toMatch(/not a residue/);
    expect(refusal.details.difference).toBe('10');
    expect(refusal.details.bound).toBe('0.01');
  });

  it('refuses an unimplemented policy BEFORE any arithmetic, so no rounded entry is produced', () => {
    const refusal = refusalOf(() =>
      applyDocumentResidual([line(1, '10.005', '0'), line(2, '0', '10.00')], {
        ...target(),
        roundingPolicy: 'ROUND_HALF_EVEN',
      })
    );
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ROUNDING_POLICY_UNSUPPORTED);
    expect(refusal.httpStatus).toBe(422);
    expect(refusal.details.policy).toBe('ROUND_HALF_EVEN');
    // And an exponent this core cannot round is refused the same way, before any arithmetic.
    expect(
      refusalOf(() =>
        applyDocumentResidual([line(1, '10.005', '0'), line(2, '0', '10.00')], target({ currencyExponent: 2.5 }))
      ).code
    ).toBe(ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID);
  });

  it('refuses a document with no lines', () => {
    const refusal = refusalOf(() => applyDocumentResidual([], target()));
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ENTRY_EMPTY);
    expect(refusal.httpStatus).toBe(422);
  });

  it('refuses a book that names no rounding-difference account, because a residue would have nowhere to go', () => {
    const refusal = refusalOf(() =>
      applyDocumentResidual([line(1, '10.005', '0'), line(2, '0', '10.00')], target({ roundingDifferenceAccountId: '' }))
    );
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ACCOUNT_UNRESOLVED);
    expect(refusal.httpStatus).toBe(422);
    expect(refusal.message).toMatch(/rounding-difference account/);
  });

  it('lets the STRICT assertion refuse a document that rounds to zero, rather than returning an empty posting', () => {
    const refusal = refusalOf(() =>
      applyDocumentResidual([line(1, '0.001', '0'), line(2, '0', '0.001')], target())
    );
    expect(refusal.code).toBe(ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED);
    expect(refusal.message).toMatch(/balances at zero/);
  });

  it('returns lines that BOTH the strict assertion and the per-currency scale rule accept (caller-path integration)', () => {
    // A converted document: the functional amounts are finer than the currency's exponent, which the CALLER path
    // refuses and this path is allowed to round — the split `08` §D.5 makes.
    const inputs = [
      {
        accountIdentityId: 'acct-1',
        debit: '123456.785',
        credit: '0',
        currencyCode: 'USD',
        foreignAmount: '100.00',
        rate: '1234.5678',
      },
      { accountIdentityId: 'acct-2', debit: '0', credit: '123456.78', currencyCode: 'USD' },
    ];
    expect(() => validateLines(inputs, 2)).toThrow(/more fractional digits/);
    const rounded = applyDocumentResidual(validateLines(inputs), target({ currencyExponent: 2 }));
    expect(rounded.lines).toHaveLength(3);
    expect(rounded.residual?.credit.toFixed()).toBe('0.01');
    expect(rounded.totals.totalDebit.toFixed()).toBe('123456.79');
    // The two independent checks agree with the result: balance is exact, and every line is representable in USD.
    const totals = assertBalanced(rounded.lines);
    expect(totals.totalDebit.equals(totals.totalCredit)).toBe(true);
    assertLineScales(rounded.lines, new Map([['USD', 2]]), 'USD');
  });
});

