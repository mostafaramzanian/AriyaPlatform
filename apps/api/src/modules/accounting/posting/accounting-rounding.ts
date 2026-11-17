/**
 * STAGE 8 — GENERAL LEDGER CORE: the `§D.5` DOCUMENT-RESIDUAL path — the only rounding the ledger performs, and
 * the reason it is a separate function rather than a step inside `assertBalanced`.
 *
 * WHY ROUNDING EXISTS HERE AT ALL, GIVEN THAT `parseAmount` REFUSES A HALF-RIAL. Two facts have to hold at once:
 *   * an amount a CALLER states must be representable in its currency (`10` `§D.3` vector 3: `1000000.5` IRR is a
 *     refusal, never a rounding); and
 *   * an amount CONVERTED from a foreign document need not be: `100.00` USD at `1234.5678` is `123456.7800` in the
 *     functional currency, and the owner's rule is to carry the functional amount at the currency's exponent and
 *     park the residue in the book's rounding-difference account.
 * This file implements the second fact ONLY. It never runs for the first one, because `parseAmount` has already
 * refused it, and nothing here weakens that refusal.
 *
 * THE THREE PROPERTIES THAT MAKE THIS PATH SAFE TO HAVE
 * ----------------------------------------------------
 *   1. **`assertBalanced` IS NOT TOUCHED AND NOT WEAKENED.** Every entry returned here has been put through the
 *      SAME strict equality assertion, on the ROUNDED lines PLUS the residual line (`INV-01`/`INV-L1`: no rounding
 *      away of a difference). This function cannot return an entry whose totals disagree, because it asks the one
 *      function that owns that rule instead of re-implementing it.
 *   2. **ROUNDING EXPLAINS A BOUNDED RESIDUE AND NOTHING ELSE.** Rounding `n` lines can move one side by at most
 *      `n × ½ × 10⁻ᵉ`, so a difference LARGER than that bound is not a residue — it is an unbalanced document, and
 *      it is refused (`ACCOUNTING_ENTRY_UNBALANCED`) rather than parked in the rounding-difference account. Without
 *      this bound the residual line would be a way to post any imbalance, which is the exact defect `INV-L1`
 *      exists to prevent.
 *   3. **THE RESIDUE IS RETURNED, SO IT CANNOT BE HIDDEN.** `roundedResidual` is part of the result rather than a
 *      log line: the caller persists the residual line a reader will see, and a nonzero value is a fact of the entry.
 *
 * THE POLICY COMES FROM THE BOOK AND IS VALIDATED HERE. `accounting_book.rounding_policy` is `TEXT NOT NULL` with no
 * `CHECK`, so the schema declares NO value domain and this module has to. It recognises exactly two values, and both
 * are values this repository already carries rather than names invented here:
 *
 *   * `NONE`  — the book does not round. A line amount finer than the currency exponent is REFUSED, which is exactly
 *               what the live pipeline does today and what the real-PostgreSQL fixture's book carries.
 *   * `LINE`  — `10` §D.4's stage: every line is rounded half-away-from-zero to the currency exponent, and the
 *               difference the rounding created is posted as exactly one residual line (`§D.5`) — the semantics the
 *               owner ratified for G-6 in `19` §P§16.1.
 *
 * ANY OTHER VALUE IS REFUSED with `ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED`. Refusing is the safe direction in both
 * senses: nothing is silently rounded under a policy this core does not implement, and nothing is silently NOT
 * rounded either (a book whose policy is unrecognised stops posting loudly instead of drifting into strict mode and
 * refusing documents for a reason its operator cannot see).
 */
import { Prisma } from '../../../generated/accounting-client';
import { MONEY_SCALE, ZERO, sumDecimals } from './accounting-decimal';
import { assertBalanced, type BalanceTotals, type ValidatedLine } from './accounting-entry-rules';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import type { PostingDimensionInput } from './accounting-posting.types';

/** The two `rounding_policy` values this core recognises. Both are observed in this repository; neither is invented. */
export const ROUNDING_POLICIES = ['NONE', 'LINE'] as const;

/** A recognised policy: `NONE` refuses a finer amount, `LINE` rounds and carries one residual line. */
export type RoundingPolicy = (typeof ROUNDING_POLICIES)[number];

/** The policy that does not round. Named, because a bare `'NONE'` in a condition is a string nobody can search for. */
export const ROUNDING_POLICY_NONE: RoundingPolicy = 'NONE';

/** The ratified `§D.4`/`§D.5` policy: line-level `ROUND_HALF_UP` plus one document residual line (`19` §P§16.1). */
export const ROUNDING_POLICY_LINE: RoundingPolicy = 'LINE';

/** The one policy `applyDocumentResidual` is the implementation OF: the residual path belongs to `LINE` and no other. */
export const IMPLEMENTED_ROUNDING_POLICIES = [ROUNDING_POLICY_LINE] as const;

/** The implemented policy, as a type: a caller cannot pass a policy the residual service does not implement. */
export type ImplementedRoundingPolicy = (typeof IMPLEMENTED_ROUNDING_POLICIES)[number];


/** What the book says about how its documents round: the policy, the residual account, and the currency exponent. */
export interface RoundingTarget {
  /** `accounting_book.rounding_policy` — opaque in the schema, validated here. */
  readonly roundingPolicy: string;
  /** `accounting_book.rounding_difference_account_id` — where the residue is posted. */
  readonly roundingDifferenceAccountId: string;
  /** The functional currency's exponent: `0` for IRR, `2` for USD/EUR. Data, never a constant. */
  readonly currencyExponent: number;
  /** Optional dimension assignments for the residual line; omitted means "none". */
  readonly residualDimensions?: readonly PostingDimensionInput[];
  /** Optional party reference for the residual line. */
  readonly residualPartyRef?: string | null;
}

/** The rounded entry, the residual line it carries, and the residue that line absorbs. */
export interface RoundedEntry {
  /** The rounded lines, plus the residual line when one was needed — in the order the ledger stores them. */
  readonly lines: readonly ValidatedLine[];
  /** The residual line, or `null` when rounding left the entry exactly balanced. */
  readonly residual: ValidatedLine | null;
  /** The totals `assertBalanced` returned for `lines`. Returned, never recomputed. */
  readonly totals: BalanceTotals;
  /** The residue the residual line absorbs (`>= 0`, exact). Zero when `residual` is `null`. */
  readonly roundedResidual: Prisma.Decimal;
}

/**
 * Refuse a rounding policy this core does not implement, and name the one it got.
 *
 * Called BEFORE any arithmetic, so an unimplemented policy cannot produce a rounded entry at all: fail-closed means
 * the caller receives a refusal instead of a result it would have to remember to distrust.
 */
/**
 * Resolve the book's `rounding_policy` to one of the two values this core recognises, or refuse it by name.
 *
 * This is the gate the WRITER opens before it decides whether an amount may be finer than its currency: an
 * unrecognised policy is refused (`ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED`, 422) rather than defaulted, so a typo in
 * a book's policy can never quietly become a material accounting decision (`10` §D.4's "choosing a material rounding
 * policy silently"). Called BEFORE any arithmetic, so no rounded entry can exist for a target this core refuses.
 */
export function resolveRoundingPolicy(policy: unknown): RoundingPolicy {
  const recognised = ROUNDING_POLICIES.find((candidate) => candidate === policy);
  if (recognised === undefined) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ROUNDING_POLICY_UNSUPPORTED,
      `The book's rounding policy is not one this core recognises (${ROUNDING_POLICIES.join(', ')}).`,
      { policy: typeof policy === 'string' ? policy : null }
    );
  }
  return recognised;
}

/**
 * Assert that a policy is the one the residual path implements — `LINE` and nothing else.
 *
 * `NONE` is a RECOGNISED policy that this service is deliberately not the implementation of: a book that does not
 * round refuses a finer amount (the strict `INV-L1` behaviour) instead of calling this function. Passing `NONE` here
 * is therefore a caller defect, and it is refused with the same code so the defect is loud rather than a silent
 * rounding of a document the book's owner asked not to round.
 */
export function assertImplementedPolicy(policy: unknown): ImplementedRoundingPolicy {
  const recognised = resolveRoundingPolicy(policy);
  const implemented = IMPLEMENTED_ROUNDING_POLICIES.find((candidate) => candidate === recognised);
  if (implemented === undefined) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ROUNDING_POLICY_UNSUPPORTED,
      `The document-residual path implements ${IMPLEMENTED_ROUNDING_POLICIES.join(', ')}; a "${recognised}" book must refuse a finer amount instead of rounding it.`,
      { policy: recognised }
    );
  }
  return implemented;
}


/**
 * A currency exponent is DATA (`14` `§F§7.2`), so it is validated rather than assumed: an integer the money scale
 * can hold. A fractional or negative exponent would silently make `toDecimalPlaces` do something other than what
 * the caller's currency means.
 */
export function assertCurrencyExponent(exponent: unknown): number {
  if (
    typeof exponent !== 'number' ||
    !Number.isInteger(exponent) ||
    exponent < 0 ||
    exponent > MONEY_SCALE
  ) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID,
      `A currency exponent must be an integer between 0 and ${MONEY_SCALE}.`,
      { exponent: typeof exponent === 'number' ? exponent : null }
    );
  }
  return exponent;
}

/**
 * `ROUND_HALF_UP`, on the value's own decimal representation.
 *
 * Half-away-from-zero is the owner's policy, and it is applied by `Decimal` itself rather than by a hand-written
 * `+ 0.5`: `1.005 + 0.5` is not `1.505` in binary floating point, and a rounding rule computed in floats is a rule
 * that changes the ledger's totals on some inputs and not others.
 */
export function roundToExponent(value: Prisma.Decimal, exponent: number): Prisma.Decimal {
  return value.toDecimalPlaces(exponent, Prisma.Decimal.ROUND_HALF_UP);
}

/** The most a rounding of `lineCount` lines can move one side of the entry: `n × ½ × 10⁻ᵉ`, exactly. */
export function residualBound(lineCount: number, exponent: number): Prisma.Decimal {
  // `'10'` as a STRING, never `10`: `G-1` forbids constructing a `Decimal` from a `number`, and the detector in
  // `accounting-posting.guards.spec.ts` flags exactly this call. It is right to: the door stays closed even for a
  // constant that happens to be exact today.
  return new Prisma.Decimal('10').pow(-exponent).times(lineCount).div(2);
}

/**
 * The `§D.5` residual path: round every line to the functional currency's exponent, and carry the residue the
 * rounding created to the book's rounding-difference account as ONE extra line — then assert balance with the
 * unchanged strict assertion.
 *
 * THE ORDER OF THE REFUSALS IS PART OF THE CONTRACT: policy and exponent first (a book this core cannot round is
 * refused before any arithmetic), then the empty-document case, then the residual account, then the magnitude of
 * the difference. A caller therefore cannot observe a rounded entry produced from a target this core would refuse.
 *
 * WHAT THE RESIDUAL LINE DOES AND DOES NOT CLAIM. It claims exactly the difference the rounding introduced, on
 * whichever side is SHORT (`debit > credit` means the credit side is short, so the residue is a credit). It names no
 * transaction currency, carries no foreign amount and snaps no rate, because it is not a converted amount: it is the
 * artefact of converting one, and it exists only in the functional currency.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. It does not choose the residual account (`accounting_book` owns it), it does not
 * decide the exponent (`accounting_currency` owns it), it does not renumber the caller's lines (`max(lineNo) + 1`),
 * and it does not persist. The caller writes the returned lines through the one authoritative writer, in the one
 * transaction, exactly as it writes any other line.
 *
 * THE RESIDUAL LINE AND STEP 9. `10` §D.3 requires every line amount to be representable in its currency, "the only
 * exception being the line posted to the book's roundingDifferenceAccountId". That exception is implemented WITHOUT
 * touching `assertLineScales`: the caller runs that function over the ROUNDED lines and leaves the residual out of the
 * list it passes. The strict function stays exactly as it was — no new parameter, no flag a later caller could forget
 * — and the exempt line is exempt by construction.
 */
export function applyDocumentResidual(
  lines: readonly ValidatedLine[],
  target: RoundingTarget
): RoundedEntry {
  assertImplementedPolicy(target.roundingPolicy);
  const exponent = assertCurrencyExponent(target.currencyExponent);
  if (lines.length === 0) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_EMPTY,
      'A document with no lines has nothing to round.'
    );
  }
  const residualAccountIdentityId = target.roundingDifferenceAccountId;
  if (typeof residualAccountIdentityId !== 'string' || residualAccountIdentityId === '') {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ACCOUNT_UNRESOLVED,
      'The book names no rounding-difference account, so a residue would have nowhere to go.'
    );
  }
  const rounded = lines.map((line) => ({
    ...line,
    debit: roundToExponent(line.debit, exponent),
    credit: roundToExponent(line.credit, exponent),
  }));
  const difference = sumDecimals(rounded.map((line) => line.debit)).minus(
    sumDecimals(rounded.map((line) => line.credit))
  );
  const bound = residualBound(lines.length, exponent);
  if (difference.abs().greaterThan(bound)) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED,
      'The entry does not balance by more than rounding can explain: the difference is not a residue, so it is refused rather than carried to the rounding-difference account.',
      { lineCount: lines.length, difference: difference.toFixed(), bound: bound.toFixed() }
    );
  }
  if (difference.isZero()) {
    // No residual line at all: a document that balances after rounding must not gain a zero-value line, because a
    // zero line is refused by `INV-16` and would be a line the caller never meant.
    return { lines: rounded, residual: null, totals: assertBalanced(rounded), roundedResidual: ZERO };
  }
  const residual: ValidatedLine = {
    lineNo: rounded.reduce((highest, line) => Math.max(highest, line.lineNo), 0) + 1,
    accountIdentityId: residualAccountIdentityId,
    debit: difference.isNegative() ? difference.abs() : ZERO,
    credit: difference.isPositive() ? difference : ZERO,
    currencyCode: null,
    foreignAmount: null,
    rate: null,
    partyRef: target.residualPartyRef ?? null,
    dimensions: target.residualDimensions ?? [],
  };
  const complete = [...rounded, residual];
  return {
    lines: complete,
    residual,
    totals: assertBalanced(complete),
    roundedResidual: difference.abs(),
  };
}

