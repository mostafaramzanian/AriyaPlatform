/**
 * STAGE 8 — GENERAL LEDGER CORE: the pure rules an entry must satisfy to be postable.
 *
 * WHY THESE ARE PURE FUNCTIONS AND NOT REPOSITORY CHECKS. Every rule here is decidable from the entry's own
 * data, so every rule here is testable without a database, and each one names the code it raises rather than
 * returning a boolean a caller may forget to check. The rules that need the database (account references,
 * dimension references, the period lock) stay in the writer, where the transaction is; the split is the
 * `chart.ts` / `chart.repository.ts` precedent this module already follows.
 *
 * THE RULES, AND THE CONTRACT EACH ONE CARRIES
 * -------------------------------------------
 *   * `INV-16` / `CD-16` — `debit >= 0`, `credit >= 0`, never both non-zero. A line with BOTH zero is refused
 *     too: the contract's balance rule is about the entry, and a zero line is a line the caller did not mean.
 *   * `INV-01` / `INV-L1` — Σ debit = Σ credit **exactly**, with no rounding step anywhere between the lines
 *     and the comparison. `assertBalanced` returns the totals so the caller can persist the *same* figures it
 *     validated, rather than recomputing them and hoping.
 *   * `INV-15` / `R-A` — every line's `book_id` and `period_id` equal the parent entry's. R-A made the column
 *     NOT NULL precisely so this assertion has something to compare; the equality is a service-level write
 *     assertion (a PostgreSQL `CHECK` cannot read another row, and `19` §P§13.6 refuses a trigger).
 *   * `INV-L7` — provenance is complete for every entry whose type is not `MANUAL`.
 *   * `INV-20` — reversal lines mirror the original line for line, by `lineNo`, with debit and credit swapped.
 */
import { Prisma } from '../../../generated/accounting-client';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { parseAmount, parseRate, sumDecimals } from './accounting-decimal';
import type { PostingDimensionInput, PostingLineInput } from './accounting-posting.types';

/** A line after parsing: the wire's strings are gone and only exact values remain. */
export interface ValidatedLine {
  readonly lineNo: number;
  readonly accountIdentityId: string;
  readonly debit: Prisma.Decimal;
  readonly credit: Prisma.Decimal;
  readonly currencyCode: string | null;
  readonly foreignAmount: Prisma.Decimal | null;
  readonly rate: Prisma.Decimal | null;
  readonly partyRef: string | null;
  readonly dimensions: readonly PostingDimensionInput[];
}

/** The two totals EVERY downstream step must agree on. Returned, never recomputed. */
export interface BalanceTotals {
  readonly totalDebit: Prisma.Decimal;
  readonly totalCredit: Prisma.Decimal;
}

/**
 * The canonical, order-independent serialisation of a line's dimension assignments.
 *
 * ONE FUNCTION, TWO CALLERS — and that is the point. The writer stamps the projection's `dimension_key` with
 * it, and the rebuild recomputes the same key from the same lines; if the two derived the key differently the
 * rebuild would "disagree with the ledger" for a reason that has nothing to do with the ledger. The form is
 * `<levelIdentityId>:<valueId>` joined by `|`, ordered by `levelOrdinal` and then by the pair itself, so the
 * caller's array order cannot matter. A line with no dimensions has the empty key — a value, not a NULL, so
 * the unique key `U-17` still applies to it.
 */
export function buildDimensionKey(dimensions: readonly PostingDimensionInput[]): string {
  return [...dimensions]
    .map((dimension) => ({
      ordinal: dimension.levelOrdinal,
      token: `${dimension.levelIdentityId}:${dimension.valueId}`,
    }))
    .sort((left, right) => left.ordinal - right.ordinal || left.token.localeCompare(right.token))
    .map((entry) => entry.token)
    .join('|');
}
/**
 * Parse and validate the lines of one command.
 *
 * `lineNo` is assigned from the caller's order when the caller states none, and a caller-stated number is
 * honoured — `U-10` makes line order part of the ledger's identity, so the writer must not silently renumber
 * a reversal's lines into a different order (`INV-20` would then compare the wrong pairs).
 */
export function validateLines(
  lines: readonly PostingLineInput[],
  exponent?: number
): readonly ValidatedLine[] {
  if (lines.length < 2) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_EMPTY,
      'A journal eligible for posting must carry at least two lines.',
      { lineCount: lines.length }
    );
  }
  return lines.map((line, index) => {
    const lineNo = line.lineNo ?? index + 1;
    if (!Number.isInteger(lineNo) || lineNo < 1) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        `Line ${lineNo} does not carry a positive integer line number.`,
        { lineNo }
      );
    }
    const debit = parseAmount(line.debit, `lines[${index}].debit`, exponent);
    const credit = parseAmount(line.credit, `lines[${index}].credit`, exponent);
    if (debit.isNegative() || credit.isNegative()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        `Line ${lineNo} carries a negative amount; a debit or a credit is never a negative number.`,
        { lineNo }
      );
    }
    if (!debit.isZero() && !credit.isZero()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        `Line ${lineNo} carries both a debit and a credit.`,
        { lineNo }
      );
    }
    if (debit.isZero() && credit.isZero()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        `Line ${lineNo} carries neither a debit nor a credit.`,
        { lineNo }
      );
    }
    return {
      lineNo,
      accountIdentityId: line.accountIdentityId,
      debit,
      credit,
      currencyCode: line.currencyCode ?? null,
      foreignAmount:
        line.foreignAmount == null
          ? null
          : parseAmount(line.foreignAmount, `lines[${index}].foreignAmount`),
      rate: line.rate == null ? null : parseRate(line.rate, `lines[${index}].rate`),
      partyRef: line.partyRef ?? null,
      dimensions: line.dimensions ?? [],
    } satisfies ValidatedLine;
  });
}
/**
 * `INV-01` / `INV-L1` — the balance assertion, and the one sentence it exists to make true: **a difference is
 * never rounded away.** The comparison is `Decimal.equals`, so a one-minor-unit difference (`100.0000` vs
 * `99.9999`) is a refusal and not a rounding (`10` §D.8 vector 7).
 *
 * The totals are RETURNED so the caller persists the figures it validated. Recomputing them downstream would
 * be a second implementation of the same sum, which is precisely how two totals that should be equal become
 * two different numbers.
 */
export function assertBalanced(lines: readonly ValidatedLine[]): BalanceTotals {
  const totalDebit = sumDecimals(lines.map((line) => line.debit));
  const totalCredit = sumDecimals(lines.map((line) => line.credit));
  if (!totalDebit.equals(totalCredit)) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED,
      'The entry does not balance: total debit must equal total credit exactly.',
      { lineCount: lines.length, totalDebit: totalDebit.toFixed(), totalCredit: totalCredit.toFixed() }
    );
  }
  if (totalDebit.isZero()) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED,
      'The entry balances at zero, which is not a posting.',
      { lineCount: lines.length }
    );
  }
  return { totalDebit, totalCredit };
}

/**
 * `INV-15` / `R-A` — the parent-consistency assertion for lines READ BACK from the database.
 *
 * On the write path the invariant holds by construction (the repository copies `book_id` and `period_id` from
 * the entry row it was handed). It cannot hold *by construction* for rows that already exist, and R-A made the
 * column NOT NULL exactly so that this check has something to compare: a line that drifted from its parent is
 * a refusal (`ACCOUNTING_LINE_BOOK_PERIOD_MISMATCH`), not a warning, because a reversed line whose period
 * differs from its original's is a reversal that lands somewhere else.
 */
export function assertParentConsistency(
  entry: { readonly bookId: string; readonly periodId: string },
  lines: readonly {
    readonly lineNo: number;
    readonly bookId: string;
    readonly periodId: string;
  }[]
): void {
  for (const line of lines) {
    if (line.bookId !== entry.bookId || line.periodId !== entry.periodId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_BOOK_PERIOD_MISMATCH,
        `Line ${line.lineNo} does not belong to its parent entry's book and period.`,
        { lineNo: line.lineNo }
      );
    }
  }
}

/**
 * `INV-L7` — provenance is complete for every entry whose type is not `MANUAL`.
 *
 * The database enforces this too (the `provenance_check` class of `14` §F§5.1), and that is deliberate: this
 * function raises the *typed* refusal with a message a caller can act on, and the `CHECK` makes the rule
 * unforgettable for a path — a migration, a repair script — that never ran this code.
 */
export function assertProvenance(
  entryType: string,
  provenance: {
    readonly sourceContext?: string | null;
    readonly sourceType?: string | null;
    readonly sourceId?: string | null;
    readonly sourceState?: string | null;
    readonly ruleVersion?: string | null;
  }
): void {
  if (entryType === 'MANUAL') return;
  /**
   * FIVE FIELDS, BECAUSE THE DATABASE REQUIRES FIVE (S8-DEF-1).
   *
   * The list here used to hold four, and `rule_version` was the one it omitted — so a REVERSAL or an ADJUSTMENT
   * whose construction forgot it passed this check and died at `accounting_journal_entry_provenance_check` with
   * a raw `23514`. An application check that is WEAKER than the constraint it mirrors is not a check; it is a
   * deferral. The refusal is now the domain's own, with a code and a status, and it happens before any write.
   */
  const required = [
    'sourceContext',
    'sourceType',
    'sourceId',
    'sourceState',
    'ruleVersion',
  ] as const;
  const missing = required.filter((field) => {
    const value = provenance[field];
    return value === null || value === undefined || value === '';
  });
  if (missing.length > 0) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.PROVENANCE_MISSING,
      `A ${entryType} entry must carry complete provenance; ${missing.join(', ')} was not supplied.`,
      { entryType, missing: missing.join(',') }
    );
  }
}

/**
 * Step 8c, the part that needs the currency catalogue: an amount may not be FINER than its currency can
 * represent (`14` §F§7.2, `10` §D.3).
 *
 * The exponent is per CURRENCY and is data, so this is checked per line, against the exponent of the currency
 * that line names (or the book's functional currency when it names none). `10` §D.8 vector 3 is the case this
 * exists for: `1000000.5` IRR — a half-rial — is refused, never rounded, because rounding it would invent a
 * value the source never stated.
 */
export function assertLineScales(
  lines: readonly ValidatedLine[],
  exponentByCode: ReadonlyMap<string, number>,
  functionalCurrencyCode: string
): void {
  for (const line of lines) {
    const code = line.currencyCode ?? functionalCurrencyCode;
    const exponent = exponentByCode.get(code);
    if (exponent === undefined) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.CURRENCY_UNKNOWN,
        `The currency "${code}" is not in this tenant's currency catalogue.`,
        { currencyCode: code }
      );
    }
    for (const [field, value] of [
      ['debit', line.debit],
      ['credit', line.credit],
      ['foreignAmount', line.foreignAmount],
    ] as const) {
      if (value !== null && value.decimalPlaces() > exponent) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AMOUNT_PRECISION_INVALID,
          `Line ${line.lineNo} carries a ${field} finer than the currency "${code}" can represent.`,
          { lineNo: line.lineNo, currencyCode: code, exponent, decimalPlaces: value.decimalPlaces() }
        );
      }
    }
  }
}

/**
 * `INV-L8` — a line whose currency differs from the book's functional currency MUST carry a rate snapshot.
 *
 * `10` §D.7 states the other half of the rule: there is no default rate. A missing rate is a refusal, never a
 * `1`, because a silent factor of one is a wrong amount that looks like a typed amount.
 *
 * The comparison is by currency CODE, which is what the schema stores; whether the supplied snapshot must also
 * agree with the newest `accounting_exchange_rate` row is recorded as an unresolved decision rather than
 * invented here (see `findRate`'s own note in the repository).
 */
export function assertRateSnapshots(
  lines: readonly ValidatedLine[],
  functionalCurrencyCode: string
): void {
  for (const line of lines) {
    const code = line.currencyCode ?? functionalCurrencyCode;
    if (code !== functionalCurrencyCode && line.rate === null) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.RATE_MISSING,
        `Line ${line.lineNo} is in "${code}" and this book's functional currency is "${functionalCurrencyCode}", so a rate snapshot is mandatory.`,
        { lineNo: line.lineNo, currencyCode: code }
      );
    }
  }
}

/**
 * The projection rows one posting contributes, grouped by `(period, account, canonical dimension key)`.
 *
 * It is PURE and it is the writer's only source of projection arithmetic, so the incremental write and the
 * rebuild cannot disagree about what a group is. `lineCount` counts LINES, not amounts: it is what makes a
 * projection row's `line_count` a reconciliation fact rather than a figure nobody can check.
 */
export function groupLinesForProjection(
  lines: readonly ValidatedLine[],
  periodId: string
): readonly {
  readonly periodId: string;
  readonly accountIdentityId: string;
  readonly dimensionKey: string;
  readonly debitTotal: Prisma.Decimal;
  readonly creditTotal: Prisma.Decimal;
  readonly lineCount: number;
}[] {
  const groups = new Map<
    string,
    {
      periodId: string;
      accountIdentityId: string;
      dimensionKey: string;
      debitTotal: Prisma.Decimal;
      creditTotal: Prisma.Decimal;
      lineCount: number;
    }
  >();
  for (const line of lines) {
    const dimensionKey = buildDimensionKey(line.dimensions);
    const key = `${line.accountIdentityId}::${dimensionKey}`;
    const previous = groups.get(key);
    groups.set(key, {
      periodId,
      accountIdentityId: line.accountIdentityId,
      dimensionKey,
      debitTotal: previous ? previous.debitTotal.plus(line.debit) : line.debit,
      creditTotal: previous ? previous.creditTotal.plus(line.credit) : line.credit,
      lineCount: (previous?.lineCount ?? 0) + 1,
    });
  }
  return [...groups.values()];
}
// @APPEND
