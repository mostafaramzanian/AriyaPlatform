/**
 * STAGE 8 — GENERAL LEDGER CORE: **THE** authoritative posting writer (`AC-GL-01`, `AC-ARCH-05`).
 *
 * There is exactly one code path in this repository that moves a journal into `POSTED`, and this is it. Every
 * entry point — the journal lifecycle service's `post`, the correction paths' reversal and adjustment, the
 * consumer-side adapter — calls `AccountingPostingWriter`. Nothing else writes a journal-family row:
 * `accounting-posting-writer.spec.ts` measures the call-site files against a declaration whose only member is
 * `accounting-posting.repository.ts`, the file this writer owns the statements of.
 *
 * THE PIPELINE IS `10` §C.1 and it is executed IN ORDER, in ONE `accounting_db` transaction:
 *
 *   1  tenant + book scope, from the server-side actor (never from the command's own payload)
 *   2  book exists, is `ACTIVE`, and its legal entity is `ACTIVE`
 *   3  the named register exists in this tenant and book
 *   4  a period covers the effective business date — PRELIMINARY, produces the friendly 404
 *   5  **the period row is LOCKED `FOR UPDATE`, then its status and date range are re-asserted** — the DR-04
 *      gate, and the only reading that can be trusted, because a concurrent close commits between any read
 *      taken before the transaction and the write inside it
 *   6  every account resolves in the local projection, is posting-capable, and belongs to the book's pinned
 *      chart version — an account this database cannot resolve is REFUSED, never guessed (`C7`)
 *   7  every dimension assignment resolves (level and value); the rule-matrix evaluation is a recorded
 *      dependency, not a guess
 *   8  currency exponent resolution, and a rate snapshot when the transaction currency differs from the book's
 *   9  Decimal arithmetic only — every amount is a `Prisma.Decimal`, no JavaScript `number` touches money
 *   10 no rounding of a posting amount: a difference is refused, never absorbed
 *   11 Σ debit = Σ credit EXACTLY, compared as `Decimal`s
 *   12 the idempotency row is CLAIMED on `U-09` with `INSERT … ON CONFLICT DO NOTHING`, so a collision never
 *      aborts the transaction and this call returns the FIRST outcome rather than creating a second journal
 *   13 the entry header, with its document number allocated in THIS transaction (`CD-18`, `U-07`)
 *   14 the lines and their dimensions, with `book_id`/`period_id` copied from the parent (`INV-15`, `R-A`)
 *   15 the audit outbox row, written INSIDE the transaction (the `chart.repository.ts` pattern — never the
 *      after-commit best-effort `record()` that finding F-005 recorded as lossy)
 *   16 the posting result becomes `ACCEPTED` with the document id (`C3`)
 *   17 the derived balance projection is incremented in the same transaction (`INV-L9`)
 *   18 post-conditions are re-read and asserted before the commit, so a defect refuses instead of committing
 *
 * WHAT THE WRITER DOES NOT DO, DELIBERATELY: it performs no network call (nothing awaits an HTTP client while
 * the period lock is held), it opens no second database, it registers no outbox for money (`CD-19`: the audit
 * payload carries ids and counts, never an amount), and it never deletes or updates a POSTED row. A correction
 * is a NEW entry — `reverse` and `adjust` below construct one and push it through this same pipeline.
 */
import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork, AccountingTransactionHandle } from '../database/accounting-transaction';
import {
  AccountingPostingRepository,
  BookRow,
  EntryPostingRow,
  LockedPeriod,
  PostingResultRow,
} from './accounting-posting.repository';
import {
  ACCOUNTING_POSTING_ERROR,
  postingError,
  prismaErrorCodeOf,
  PRISMA_UNIQUE_VIOLATION,
} from './accounting-posting.errors';
import {
  BalanceTotals,
  ValidatedLine,
  assertBalanced,
  assertLineScales,
  assertParentConsistency,
  assertProvenance,
  assertRateSnapshots,
  buildDimensionKey,
  groupLinesForProjection,
  validateLines,
} from './accounting-entry-rules';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import {
  ROUNDING_POLICY_LINE,
  ROUNDING_POLICY_NONE,
  applyDocumentResidual,
  assertCurrencyExponent,
  resolveRoundingPolicy,
  type RoundingPolicy,
} from './accounting-rounding';
import { AccountingReferenceRuleRegistry } from './accounting-reference-rules';
import type {
  AccountingActor,
  PostingCommand,
  PostingLineInput,
  PostingOutcome,
} from './accounting-posting.types';

/** Everything steps 2–8 resolve, gathered once so no step re-reads what an earlier step already answered. */
interface PostingContext {
  readonly book: BookRow;
  readonly register: { readonly id: string; readonly code: string };
  readonly period: LockedPeriod;
  readonly yearLabel: string;
}

/** What the writer resolved about the entry it is about to post, whichever arm produced it. */
interface PreparedEntry {
  readonly lines: readonly ValidatedLine[];
  readonly totals: BalanceTotals;
  /** The LOCKED existing row, or `null` when this transaction creates the header at step 13. */
  readonly existing: EntryPostingRow | null;
}

/** The outcome of step 12: either the key is ours, or the key already owns a posting (a replay). */
type IdempotencyClaim =
  | { readonly replay: true; readonly outcome: PostingOutcome }
  | { readonly replay: false; readonly result: PostingResultRow };

@Injectable()
export class AccountingPostingWriter {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    /**
     * WP-D — the ACCEPTED reference rule state, when the composition root provides one.
     *
     * WHY OPTIONAL, AND WHY THAT IS NOT A WEAKENING. The rule matrix is Financial-owned and the approved Accounting
     * schema has no column in which to store it (`accounting-reference-rules.ts` records the mechanism and the
     * limitation). A runtime that composes `AccountingModule` injects the registry, so the matrix IS enforced there;
     * a harness that constructs this writer directly keeps today's behaviour, which is why the existing suites
     * (including §34's real-PostgreSQL one) are unaffected. When the state is ABSENT for the book's pinned chart
     * version, the reference checks are exactly the ones the projections can express — and
     * `RULE_MATRIX_NOT_ACCEPTED` is what makes that absence visible instead of silent.
     */
    private readonly referenceRules?: AccountingReferenceRuleRegistry
  ) {}

  /**
   * THE posting entry point. `AC-GL-01`: every posting path resolves to this method or to `reverse`/`adjust`
   * below, which construct a command and push it through the SAME pipeline.
   *
   * Scope is asserted BEFORE the transaction opens, so an actor that names no book — or a book it does not
   * hold — never causes a connection to be taken.
   */
  async post(command: PostingCommand, handle?: AccountingTransactionHandle): Promise<PostingOutcome> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    if (!command.idempotencyKey) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'A posting without an idempotency key cannot be made idempotent, so it is refused.',
        {}
      );
    }
    return handle
      ? this.postWithin(handle, actor, command)
      : this.unitOfWork.run((tx) => this.postWithin(tx, actor, command));
  }

  /**
   * Steps 2–5, plus the two lookups steps 6–8 need — all INSIDE the caller's transaction.
   *
   * The order is not interchangeable: the period row is LOCKED before anything that depends on it is validated,
   * and the entry row is locked before its lines are read, so a concurrent close or a concurrent draft edit
   * either happens entirely before this pipeline or waits for it. Lock order — period, then entry — is fixed
   * here and nowhere else, which is what stops two posting paths deadlocking by taking them in opposite orders.
   */
  private async resolveContext(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    params: { readonly bookId: string; readonly journalId: string | null; readonly businessDate: Date }
  ): Promise<PostingContext> {
    const tenantId = actor.tenantId;
    const book = await this.repository.findBook(handle, tenantId, params.bookId);
    if (!book) {
      throw postingError(ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND, 'That book does not exist.', {
        bookId: params.bookId,
      });
    }
    if (book.status !== 'ACTIVE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BOOK_NOT_ACTIVE,
        'This book does not accept postings in its current state.',
        { bookId: book.id, bookStatus: book.status }
      );
    }
    const entityStatus = await this.repository.findLegalEntityStatus(
      handle,
      tenantId,
      book.legalEntityId
    );
    if (entityStatus === null) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LEGAL_ENTITY_NOT_FOUND,
        'The legal entity of this book does not exist in this tenant.',
        {}
      );
    }
    if (entityStatus !== 'ACTIVE') {
      // `11` §I.3 enumerates a code for a MISSING entity and none for an INACTIVE one. The refusal belongs to the
      // book — "this book does not accept postings" — and the entity's own status travels in the details, so an
      // operator sees why without the caller being handed a second vocabulary.
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BOOK_NOT_ACTIVE,
        'The legal entity of this book is not ACTIVE, so this book does not accept postings.',
        { bookId: book.id, legalEntityStatus: entityStatus }
      );
    }

    if (params.journalId === null) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
        'A posting must name the journal register it belongs to.',
        {}
      );
    }
    const register = await this.repository.findJournalRegister(
      handle,
      tenantId,
      book.id,
      params.journalId
    );
    if (!register) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
        'That journal register does not exist in this book.',
        { journalId: params.journalId }
      );
    }

    const candidate = await this.repository.findPeriodForDate(
      handle,
      tenantId,
      book.id,
      params.businessDate
    );
    if (!candidate) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
        'No fiscal period covers that business date.',
        {}
      );
    }
    const period = await this.repository.lockPeriod(handle, tenantId, book.id, candidate.id);
    if (!period) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
        'No fiscal period covers that business date.',
        {}
      );
    }
    if (period.status !== 'OPEN') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
        'The fiscal period for that business date is not open for posting.',
        { periodStatus: period.status }
      );
    }
    if (params.businessDate < period.startDate || params.businessDate > period.endDate) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
        'The locked fiscal period does not cover that business date.',
        { periodStatus: period.status }
      );
    }

    const yearLabel = await this.repository.findFiscalYearLabel(
      handle,
      tenantId,
      book.id,
      period.fiscalYearId
    );
    if (!yearLabel) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.NUMBER_ALLOCATION_FAILED,
        'The fiscal year of the locked period could not be read, so no document number can be allocated.',
        {}
      );
    }

    return { book, register, period, yearLabel };
  }

  /**
   * THE PIPELINE (steps 1–18 of `10` §C.1), executed in ONE transaction. Never called directly: `post`,
   * `reverse` and `adjust` are the three entry points, and each opens exactly one transaction around it.
   *
   * THE TWO ARMS OF STEP 13 ARE NOT TWO PIPELINES. `existing` posts a row a human drafted — the entry's own
   * `business_date` and `period_id` are the truth and the command's lines are IGNORED in favour of the lines the
   * database already holds, because posting a draft posts what the draft says. `new` writes the header inside
   * this transaction and allocates its number here. Both then run the identical validation, balance, idempotency
   * and persistence steps below, which is what makes `AC-GL-01` a property of the code rather than a promise.
   */
  private async postWithin(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    command: PostingCommand
  ): Promise<PostingOutcome> {
    const context =
      command.entry.kind === 'existing'
        ? await this.contextForExistingEntry(handle, actor, command)
        : await this.resolveContext(handle, actor, {
            bookId: command.bookId,
            journalId: command.entry.journalId,
            businessDate: command.businessDate,
          });

    const requested = await this.prepareEntry(handle, actor, command, context);
    await this.assertReferences(handle, actor, context, requested.lines);
    /**
     * Steps 8–11 in ONE call, because they are one decision: the exponent decides whether an amount is
     * representable, the book's policy decides whether a finer amount is refused or rounded, and the seal on the
     * result is `assertBalanced` run again over the lines that will actually be written (`WP-E`).
     */
    const prepared = await this.assertCurrency(
      handle,
      actor,
      context,
      requested,
      requested.existing?.businessDate ?? command.businessDate
    );

    const claim = await this.claimIdempotency(handle, actor, context, command, prepared);
    if (claim.replay) return claim.outcome;

    return this.persistPosting(handle, actor, command, context, prepared, claim.result);
  }

  /**
   * Steps 8–11 — currency, exponent, rate, ROUNDING and the balance the ledger will actually store, inside the
   * transaction. One method for four steps because they are one decision: the exponent decides whether an amount is
   * representable, and the book's policy decides whether an amount finer than the exponent is refused or rounded.
   *
   * STEP 8, unchanged in substance. The exponent is data (`14` §F§7.2); a currency this tenant's catalogue does not
   * know is refused; and a line whose currency differs from the book's functional currency must carry a positive rate
   * snapshot AND have a rate row in force on the business date — `INV-L8`'s "there is no default rate", where a
   * silent factor of `1` would be a wrong amount that looks typed. `G-5` stays fail-closed: this method never derives
   * an amount from a rate, so no FX policy is invented here.
   *
   * STEPS 9–11 (`WP-E`, `10` §D.3–§D.5, ratified for `G-6` in `19` §P§16.1). The book's `rounding_policy` chooses:
   *
   *   * `NONE` — no rounding: every line amount must be representable in its currency and a finer one is REFUSED
   *     (`AMOUNT_PRECISION_INVALID`). This is the behaviour every posting in this repository has had so far.
   *   * `LINE` — `§D.4`'s stage: the lines are rounded `ROUND_HALF_UP` to the functional currency's exponent and the
   *     difference that rounding created is posted as exactly ONE line to the book's
   *     `rounding_difference_account_id` (see `applyRoundedLines`).
   *   * ANYTHING ELSE — refused (`ROUNDING_POLICY_UNSUPPORTED`, 422) BEFORE any arithmetic, because the schema
   *     declares no value domain and an unrecognised policy must never be treated as either of the two it does.
   *
   * WHY THE BALANCE IS RE-ASSERTED HERE RATHER THAN TRUSTED FROM ABOVE. Rounding adds a line, so the totals computed
   * before it describe a DIFFERENT entry. `assertBalanced` runs again on the lines this method returns, so what is
   * written is what was proven to balance — and that function is unchanged (`INV-L1`: no rounding away of a
   * difference).
   */
  private async assertCurrency(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    context: PostingContext,
    prepared: PreparedEntry,
    businessDate: Date
  ): Promise<PreparedEntry> {
    const lines = prepared.lines;
    const functional = context.book.functionalCurrencyCode;
    /** Resolved FIRST, before any lookup: a book defect must not surface halfway through a pipeline of reads. */
    const policy = resolveRoundingPolicy(context.book.roundingPolicy);
    /** The functional currency is ALWAYS in the set, even if every line names a foreign one: rounding needs its exponent. */
    const codes = [...new Set([...lines.map((line) => line.currencyCode ?? functional), functional])];
    const exponents = new Map<string, number>();
    for (const code of codes) {
      const currency = await this.repository.findCurrency(handle, actor.tenantId, code);
      if (!currency || !currency.isActive) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.CURRENCY_UNKNOWN,
          'A currency on this entry is not available in this tenant.',
          { currencyCode: code, isActive: currency?.isActive ?? null }
        );
      }
      exponents.set(code, currency.exponent);
    }
    const scaled =
      policy === ROUNDING_POLICY_NONE
        ? { lines, totals: prepared.totals, residual: null }
        : await this.applyRoundedLines(handle, actor, context, lines, policy, exponents, functional);
    assertRateSnapshots(scaled.lines, functional);
    for (const code of codes) {
      if (code === functional) continue;
      const rate = await this.repository.findRate(
        handle,
        actor.tenantId,
        context.book.id,
        code,
        functional,
        businessDate
      );
      if (!rate) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.RATE_MISSING,
          'No exchange rate is in force for a foreign-currency line on its business date.',
          { currencyCode: code, functionalCurrencyCode: functional }
        );
      }
    }
    return scaled.lines === lines ? prepared : { ...prepared, lines: scaled.lines, totals: scaled.totals };
  }

  /**
   * Steps 9–11 for a book whose policy rounds: the exponent's representability rule, the single document residual,
   * and the balance of what will actually be stored.
   *
   * THE ORDER IS THE CONTRACT, and it is `§D.4`'s. Rounding happens BEFORE the representability check for a rounding
   * book, because the lines of a CONVERTED document are expected to arrive finer than the exponent — that is what
   * `§D.5` exists for, and checking first would refuse the very input the path was built for. The residual line is
   * then left out of that check, which is `§D.3`'s single stated exception, excluded here by construction rather than
   * by a flag a later caller could pass wrongly. The residual's own account is validated as a REAL reference through
   * the same `assertReferences` the caller's lines went through, so a book whose rounding-difference account does not
   * resolve in its chart pin is refused by this domain and not by a foreign key at the insert.
   *
   * The returned lines are a NEW list — `[...rounded, residual]` — so the comparison in `assertCurrency` can tell
   * "nothing was added" from "a line was added" without a second flag.
   */
  private async applyRoundedLines(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    context: PostingContext,
    lines: readonly ValidatedLine[],
    policy: RoundingPolicy,
    exponents: ReadonlyMap<string, number>,
    functional: string
  ): Promise<{
    readonly lines: readonly ValidatedLine[];
    readonly totals: BalanceTotals;
    readonly residual: ValidatedLine | null;
  }> {
    /**
     * The functional exponent is validated rather than assumed. `accounting_currency.exponent` is data a tenant
     * configures, so an exponent that is not an integer inside the money scale is refused here — rounding money at a
     * nonsense exponent would be a silent defect in every amount of the entry.
     */
    const exponent = assertCurrencyExponent(exponents.get(functional));
    const rounded = applyDocumentResidual(lines, {
      roundingPolicy: policy,
      roundingDifferenceAccountId: context.book.roundingDifferenceAccountId,
      currencyExponent: exponent,
    });
    if (rounded.residual !== null) {
      await this.assertReferences(handle, actor, context, [rounded.residual]);
      assertLineScales(
        rounded.lines.filter((line) => line !== rounded.residual),
        exponents,
        functional
      );
    }
    return { lines: rounded.lines, totals: rounded.totals, residual: rounded.residual };
  }

  /**
   * Step 12 — the idempotency CLAIM. The unique index answers; this method never asks it a question first.
   *
   * `S8-DEF-2` IS THE REASON THIS METHOD LOOKS THE WAY IT DOES. The claim used to be a delegate `create` whose
   * `P2002` this method caught and treated as "the protocol working" — but PostgreSQL had already ABORTED the
   * transaction by then, so the replay resolution below could only fail with `25P02`. The claim is now
   * conflict-safe: `claimPostingResult` returns a ROW when this transaction owns the key and `NULL` when the key
   * already owns a result, and NOTHING is raised. A `null` therefore leaves this transaction healthy and the
   * replay's reads are ordinary reads of the winner's COMMITTED row (PostgreSQL `READ COMMITTED` re-snapshots per
   * statement).
   *
   * A conflict that turns out to have NO posting result for this key is NOT a replay: it is a collision of some
   * other constraint, or a state the schema does not admit, and answering "accepted" would tell a caller that a
   * posting they never made had succeeded. It fails closed as an integrity failure instead.
   */
  private async claimIdempotency(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    context: PostingContext,
    command: PostingCommand,
    prepared: PreparedEntry
  ): Promise<IdempotencyClaim> {
    const claimed = await this.repository.claimPostingResult(handle, actor.tenantId, {
      tenantId: actor.tenantId,
      bookId: context.book.id,
      idempotencyKey: command.idempotencyKey,
      status: 'PENDING',
      entryId: null,
      errorCode: null,
      attempts: 1,
      lastAttemptAt: new Date(),
      sourceContext: sourceContextOf(command),
      sourceDocumentId: sourceDocumentIdOf(command),
    });
    if (claimed) return { replay: false, result: claimed };
    const existing = await this.repository.findPostingResult(
      handle,
      actor.tenantId,
      context.book.id,
      command.idempotencyKey
    );
    if (!existing) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The idempotency key could not be claimed and no posting result exists for it, so the conflict does not belong to this key.',
        {}
      );
    }
    return {
      replay: true,
      outcome: await this.resolveReplay(handle, actor, context, command, prepared, existing),
    };
  }

  /**
   * The replay of a key that already owns a posting: the FIRST outcome, or a refusal.
   *
   * Two distinct cases, and confusing them is the failure this method exists to prevent:
   *   * the SAME command retried (`C2`'s mandatory-idempotency case) ⇒ the original outcome, marked `replayed`;
   *   * a DIFFERENT command reusing the key ⇒ `ACCOUNTING_IDEMPOTENCY_CONFLICT`, because answering "accepted"
   *     would tell a caller that a posting they never made had succeeded.
   *
   * The comparison is a DIGEST of the facts the key owns — book, register, business date, entry type and the
   * canonical line set — computed from rows already in the database. It therefore needs no payload column the
   * approved schema does not have, and it trusts nothing the caller claims about its first attempt.
   */
  private async resolveReplay(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    context: PostingContext,
    command: PostingCommand,
    prepared: PreparedEntry,
    existing: PostingResultRow
  ): Promise<PostingOutcome> {
    // THE ROW IS PASSED IN, AND `S8-DEF-2` IS WHY. It was read by `claimIdempotency` AFTER the conflict-safe
    // claim, so a replay no longer depends on a second read of a table the transaction can no longer touch (the
    // pre-remediation code re-read here, inside a transaction PostgreSQL had already aborted).
    if (!existing.entryId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'This idempotency key owns a posting result that records no entry, so no outcome can be replayed.',
        {}
      );
    }
    const previousEntry = await this.repository.findEntryForRead(
      handle,
      actor.tenantId,
      context.book.id,
      existing.entryId
    );
    if (!previousEntry) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'This idempotency key names an entry that no longer exists in this book.',
        { entryId: existing.entryId }
      );
    }
    if (command.entry.kind === 'existing' && command.entry.entryId !== previousEntry.id) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.IDEMPOTENCY_CONFLICT,
        'That idempotency key belongs to a different journal entry.',
        {}
      );
    }
    const previousLines = await this.repository.listEntryLines(
      handle,
      actor.tenantId,
      context.book.id,
      previousEntry.id
    );
    const previousDigest = digestOfEntry({
      bookId: context.book.id,
      journalId: previousEntry.journalId,
      businessDate: previousEntry.businessDate,
      entryType: previousEntry.entryType,
      lines: previousLines,
    });
    const incomingDigest =
      command.entry.kind === 'new'
        ? digestOfEntry({
            bookId: context.book.id,
            journalId: context.register.id,
            businessDate: command.businessDate,
            entryType: command.entry.entryType,
            lines: prepared.lines,
          })
        : digestOfEntry({
            bookId: context.book.id,
            journalId: previousEntry.journalId,
            businessDate: previousEntry.businessDate,
            entryType: previousEntry.entryType,
            lines: prepared.lines,
          });
    if (previousDigest !== incomingDigest) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.IDEMPOTENCY_CONFLICT,
        'That idempotency key was already used by a different posting command.',
        {}
      );
    }
    return {
      entryId: previousEntry.id,
      bookId: context.book.id,
      periodId: previousEntry.periodId,
      journalId: previousEntry.journalId,
      entryNumber: previousEntry.entryNumber.toString(),
      entryType: previousEntry.entryType,
      status: 'POSTED',
      idempotencyKey: command.idempotencyKey,
      replayed: true,
      lineCount: previousLines.length,
      projectedKeys: 0,
    };
  }

  /**
   * Steps 13–14 for a header this transaction has to write: allocate the number, write the header as `DRAFT`,
   * write the lines with the parent's `book_id`/`period_id` (`INV-15`), and hand the row back for the transition.
   *
   * The number is allocated HERE — after the idempotency claim — so a replayed key neither creates a second entry
   * nor consumes a document number: `CD-18`'s series stays what an auditor expects, with every number belonging
   * to a row that exists.
   */
  private async createHeader(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    command: PostingCommand,
    context: PostingContext,
    prepared: PreparedEntry
  ): Promise<EntryPostingRow> {
    if (command.entry.kind !== 'new') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'A header was requested for a command that already names its entry.',
        {}
      );
    }
    const entryNumber = await this.repository.allocateEntryNumber(
      handle,
      actor.tenantId,
      context.book.id,
      context.register.id,
      context.yearLabel
    );
    const created = await this.repository.createEntry(handle, actor.tenantId, {
      tenantId: actor.tenantId,
      bookId: context.book.id,
      journalId: context.register.id,
      periodId: context.period.id,
      batchId: null,
      entryNumber,
      idempotencyKey: command.idempotencyKey,
      entryType: command.entry.entryType,
      status: 'DRAFT',
      businessDate: command.businessDate,
      description: command.entry.description ?? null,
      createdByUserId: command.entry.createdByUserId,
      sourceContext: command.entry.sourceContext ?? null,
      sourceType: command.entry.sourceType ?? null,
      sourceId: command.entry.sourceId ?? null,
      sourceState: command.entry.sourceState ?? null,
      ruleVersion: command.entry.ruleVersion ?? null,
    });
    await this.repository.createEntryLines(handle, {
      tenantId: actor.tenantId,
      bookId: context.book.id,
      entryId: created.id,
      periodId: context.period.id,
      lines: prepared.lines,
    });
    return created;
  }

  /**
   * Steps 15–18 — the audit row, the transition, the posting result, the projection, and the post-conditions.
   *
   * ORDER INSIDE THE TRANSACTION IS THE CONTRACT: the audit outbox row is written in this transaction (`CD-19`,
   * the F-005 remedy) and carries **no amount**; the transition to `POSTED` is a compare-and-set over
   * `DRAFT|SUBMITTED|APPROVED`, so two concurrent postings of one entry cannot both succeed and a POSTED entry
   * has no update path at all; the result row is accepted only while it is `PENDING`, because an already-terminal
   * result means two transactions claimed one key — a defect to refuse, not to overwrite; the projection is
   * incremented here, so a committed posting and its derived balance cannot disagree about whether it happened;
   * and the entry is RE-READ before the commit, so an entry that is not `POSTED`, or does not carry the locked
   * period, refuses the whole transaction instead of committing something that looks like a posting.
   */
  private async persistPosting(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    command: PostingCommand,
    context: PostingContext,
    prepared: PreparedEntry,
    result: PostingResultRow,
    preCreated?: EntryPostingRow
  ): Promise<PostingOutcome> {
    const tenantId = actor.tenantId;
    const bookId = context.book.id;
    const entry =
      preCreated ??
      prepared.existing ??
      (await this.createHeader(handle, actor, command, context, prepared));

    await this.repository.createOutboxRow(handle, tenantId, {
      tenantId,
      bookId,
      auditId: randomUUID(),
      payload: {
        action: 'accounting.entry.posted',
        entryId: entry.id,
        journalId: entry.journalId,
        periodId: context.period.id,
        entryNumber: entry.entryNumber.toString(),
        entryType: entry.entryType,
        lineCount: prepared.lines.length,
        actorUserId: actor.userId,
      },
      attempts: 0,
      nextAt: null,
    });

    const moved = await this.repository.transitionEntryStatus(handle, {
      tenantId,
      bookId,
      entryId: entry.id,
      from: ['DRAFT', 'SUBMITTED', 'APPROVED'],
      to: 'POSTED',
      expectedUpdatedAt:
        command.entry.kind === 'existing' ? command.entry.expectedUpdatedAt : undefined,
      data: { postedByUserId: actor.userId, postedAt: new Date() },
    });
    if (moved !== 1) {
      const stale = command.entry.kind === 'existing' && command.entry.expectedUpdatedAt !== undefined;
      throw postingError(
        stale
          ? ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT
          : ACCOUNTING_POSTING_ERROR.ENTRY_ALREADY_POSTED,
        stale
          ? 'The entry changed since it was read; re-read it and try again.'
          : 'That journal entry has already been posted.',
        {}
      );
    }

    const accepted = await this.repository.acceptPostingResult(handle, {
      tenantId,
      bookId,
      resultId: result.id,
      entryId: entry.id,
      attempts: 1,
    });
    if (accepted !== 1) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The posting result was not in a state this transaction could accept.',
        {}
      );
    }

    const projected = groupLinesForProjection(prepared.lines, context.period.id);
    await this.repository.applyProjectionIncrements(handle, { tenantId, bookId, rows: projected });

    const committed = await this.repository.findEntryForRead(handle, tenantId, bookId, entry.id);
    if (!committed || committed.status !== 'POSTED') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The posting did not reach POSTED inside its own transaction.',
        {}
      );
    }
    if (committed.periodId !== context.period.id) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_BOOK_PERIOD_MISMATCH,
        'The posted entry does not carry the period this transaction locked.',
        { periodId: context.period.id }
      );
    }

    return {
      entryId: committed.id,
      bookId,
      periodId: committed.periodId,
      journalId: committed.journalId,
      entryNumber: committed.entryNumber.toString(),
      entryType: committed.entryType,
      status: 'POSTED',
      idempotencyKey: command.idempotencyKey,
      replayed: false,
      lineCount: prepared.lines.length,
      projectedKeys: projected.length,
    };
  }

  /**
   * THE REVERSAL — `INV-L3`, `INV-14`, `C6`: a correction is a NEW accounting event, never a mutation.
   *
   * The original is untouched except for its own status (`POSTED → REVERSED`, the one transition a posted entry
   * may receive), its amounts are mirrored line for line by `lineNo` (`INV-20`), and the reversal obeys the same
   * pipeline as any other posting — which is why it goes through it rather than through a compensating shortcut.
   *
   * FIVE REFUSALS THIS METHOD OWNS, each one a mistake real systems make:
   *   * reversing an entry that is not `POSTED` (`ACCOUNTING_REVERSAL_NOT_POSTED`) — reversing a draft is a
   *     correction to something that never happened;
   *   * a SECOND reversal of one entry (`ACCOUNTING_ALREADY_REVERSED`) — `U-12` is the guarantee and this method
   *     maps its violation to the typed code;
   *   * a reversal with no reason (`ACCOUNTING_REASON_REQUIRED`);
   *   * a reversal dated into a CLOSED period — the ordinary period gate applies to the REVERSAL's own date, so a
   *     closed original period never becomes a licence to write into that period;
   *   * a reversal whose original entry carries NO recoverable `rule_version` (`ACCOUNTING_PROVENANCE_MISSING`,
   *     the `S8-DEF-1` remediation) — the reversal inherits the original's rule set or it does not happen.
   */
  async reverse(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly businessDate: Date;
    readonly reason: string;
    readonly idempotencyKey: string;
    readonly journalId?: string;
  }): Promise<PostingOutcome> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    if (!command.reason || command.reason.trim().length === 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REASON_REQUIRED,
        'A reversal must state why the original entry is being reversed.',
        {}
      );
    }
    if (!command.idempotencyKey) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'A reversal without an idempotency key cannot be made idempotent, so it is refused.',
        {}
      );
    }
    return this.unitOfWork.run(async (handle) => {
      const original = await this.repository.findEntryMeta(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!original) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'That journal entry does not exist in this book.',
          {}
        );
      }
      if (original.status === 'REVERSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ALREADY_REVERSED,
          'That journal entry has already been reversed.',
          {}
        );
      }
      if (original.status !== 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REVERSAL_NOT_POSTED,
          'Only a posted entry can be reversed; a correction of an unposted entry is an edit.',
          { entryStatus: original.status }
        );
      }
      /**
       * S8-DEF-1 — THE REVERSAL'S RULE VERSION COMES FROM THE ORIGINAL, OR THE REVERSAL IS REFUSED.
       *
       * The five-field provenance rule (`INV-L7`) applies to the reversal itself, and `rule_version` is the one
       * field a reversal cannot state about itself: it is a property of the rule set that produced the entry being
       * reversed. It is therefore READ from that entry's persisted provenance, and this read happens BEFORE the
       * period is locked and before any write at all — so a refusal leaves nothing behind, not even a lock.
       *
       * NO FALLBACK. A `1`, a `v1`, the application's own version or a hard-coded default would each satisfy the
       * database CHECK while stating something false about how the original entry was produced, which is the one
       * thing provenance exists to prevent. An original with no recoverable rule version makes the reversal
       * impossible in principle, and it is refused in those words.
       */
      const originalProvenance = await this.repository.findEntryProvenance(
        handle,
        actor.tenantId,
        command.bookId,
        original.id
      );
      const reversalRuleVersion = originalProvenance?.ruleVersion ?? null;
      if (!reversalRuleVersion) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PROVENANCE_MISSING,
          'The entry being reversed carries no persisted rule_version, so the reversal cannot state which rule set produced it; the reversal is refused rather than given an invented version.',
          { entryId: original.id, entryType: original.entryType }
        );
      }
      const context = await this.resolveContext(handle, actor, {
        bookId: command.bookId,
        journalId: command.journalId ?? original.journalId,
        businessDate: command.businessDate,
      });
      const locked = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        original.id
      );
      if (!locked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'That journal entry does not exist in this book.',
          {}
        );
      }
      if (locked.status !== 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ALREADY_REVERSED,
          'That journal entry is no longer in a reversible state.',
          { entryStatus: locked.status }
        );
      }
      const originalLines = await this.repository.listEntryLines(
        handle,
        actor.tenantId,
        command.bookId,
        locked.id
      );
      assertParentConsistency({ bookId: command.bookId, periodId: locked.periodId }, originalLines);
      if (originalLines.length < 2) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_EMPTY,
          'The entry being reversed carries fewer than two lines, so it cannot be mirrored exactly.',
          {}
        );
      }
      const mirrored = validateLines(
        originalLines.map((line, index) => ({
          lineNo: line.lineNo || index + 1,
          accountIdentityId: line.accountIdentityId,
          debit: line.credit.toFixed(),
          credit: line.debit.toFixed(),
          currencyCode: line.currencyCode,
          foreignAmount: line.foreignAmount === null ? null : line.foreignAmount.toFixed(),
          rate: line.rate === null ? null : line.rate.toFixed(),
          partyRef: line.partyRef,
          dimensions: line.dimensions,
        }))
      );
      const mirroredEntry: PreparedEntry = {
        lines: mirrored,
        totals: assertBalanced(mirrored),
        existing: null,
      };
      await this.assertReferences(handle, actor, context, mirroredEntry.lines);
      /**
       * The mirror runs through the SAME steps 8–11, which is what makes a reversal of a rounded document correct:
       * the stored lines are already at the exponent, so rounding is the identity on them, and the residual line is
       * mirrored with its sign reversed like every other line — a reversal that dropped the residue would not
       * reverse the entry.
       */
      const prepared = await this.assertCurrency(
        handle,
        actor,
        context,
        mirroredEntry,
        command.businessDate
      );

      const reversalCommand: PostingCommand = {
        actor,
        bookId: command.bookId,
        businessDate: command.businessDate,
        idempotencyKey: command.idempotencyKey,
        entry: {
          kind: 'new',
          journalId: context.register.id,
          entryType: 'REVERSAL',
          createdByUserId: actor.userId,
          description: command.reason,
          sourceContext: 'accounting',
          sourceType: 'REVERSAL',
          sourceId: locked.id,
          sourceState: locked.status,
          ruleVersion: reversalRuleVersion,
        },
        lines: [],
      };
      /**
       * The reversal states four of the five fields about ITSELF — it is a reversal of `locked.id`, which was in
       * `locked.status` — and takes the fifth from the original entry. `assertProvenance` re-checks all five here,
       * so an incomplete provenance is this domain's refusal rather than the database's raw `23514`, and the check
       * runs BEFORE the idempotency claim, which is this path's first write (`S8-DEF-1`).
       */
      assertProvenance('REVERSAL', {
        sourceContext: 'accounting',
        sourceType: 'REVERSAL',
        sourceId: locked.id,
        sourceState: locked.status,
        ruleVersion: reversalRuleVersion,
      });
      const claim = await this.claimIdempotency(handle, actor, context, reversalCommand, prepared);
      if (claim.replay) return claim.outcome;
      const reversalEntry = await this.createHeader(handle, actor, reversalCommand, context, prepared);
      const outcome = await this.persistPosting(
        handle,
        actor,
        reversalCommand,
        context,
        prepared,
        claim.result,
        reversalEntry
      );

      const marked = await this.repository.markEntryReversed(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: locked.id,
      });
      if (marked !== 1) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ALREADY_REVERSED,
          'That journal entry was reversed by another transaction first.',
          {}
        );
      }
      try {
        await this.repository.createReversalLink(handle, actor.tenantId, {
          tenantId: actor.tenantId,
          bookId: command.bookId,
          reversedEntryId: locked.id,
          reversalEntryId: reversalEntry.id,
          reason: command.reason,
          reversedByUserId: actor.userId,
          reversedAt: new Date(),
        });
      } catch (error) {
        if (prismaErrorCodeOf(error) === PRISMA_UNIQUE_VIOLATION) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.ALREADY_REVERSED,
            'That journal entry has already been reversed.',
            {}
          );
        }
        throw error;
      }
      return outcome;
    });
  }

  /**
   * THE ADJUSTMENT — a NEW entry with explicit provenance; the subject is never modified (`INV-L3`, `U-13`).
   *
   * An adjustment is not a "partial reversal": it is an ordinary balanced journal in an OPEN period whose
   * `Adjustment` row records which posted entry it corrects and at which `seq`. The subject is read only to prove
   * it exists and to record its provenance; its own status and amounts are left exactly as they were — including
   * when it has already been reversed, because a reversed entry is still posted history.
   *
   * THE MAKER-CHECKER BOUNDARY, STATED EXACTLY — AND ENFORCED AGAINST A PERSISTED FACT (Stage 9 / WP-C).
   * `accounting_approval` exists and its database `CHECK` makes `prepared_by_user_id = approver_user_id` impossible
   * (`SOD-01`). Under the ratified owner rule, an `ADJUSTMENT` may not reach `POSTED` at all without an approval by
   * a user other than its preparer, so the approval is **REQUIRED and INDEPENDENT** rather than merely supported:
   *
   *   1. the approval is required, and its absence is `ACCOUNTING_APPROVAL_REQUIRED` (403) — refused before any
   *      journal row is written, so there is no path through which an unapproved adjustment is persisted;
   *   2. **the approval is a REFERENCE to a pre-existing `accounting_approval` row, not a claim in the payload.**
   *      The command carries `approval.approvalId` and nothing else about it; the row is read INSIDE the posting
   *      transaction and every fact below is established from the ROW. A caller therefore cannot name an approver,
   *      choose a decision time, or state that a consent exists that does not;
   *   3. **the PREPARER is not a command field at all**: it is `actor.userId`, the authenticated actor making the
   *      posting, and the referenced row must carry it as `prepared_by_user_id`. A caller can neither name somebody
   *      else as the preparer nor point at another user's approval;
   *   4. the row's approver must differ from that preparer, so the poster cannot approve their own adjustment
   *      (`ACCOUNTING_SELF_APPROVAL_FORBIDDEN`, 403);
   *   5. the row must be an APPROVING decision about THIS adjustment of THIS subject entry — a `REJECTED` decision,
   *      another subject type or another subject id is `ACCOUNTING_APPROVAL_REQUIRED` (403);
   *   6. the row's `decided_at` must not be in the future (`ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE`, 409). There is
   *      **no freshness window**: an earlier revision enforced a seven-day age limit that no ratified owner document
   *      states, and it was removed rather than documented.
   *
   * All six checks run INSIDE the posting transaction, before the header is written, so the concurrency story is
   * the transaction's own and no caller can slip an approval past a preliminary read.
   *
   * THE WRITER NEVER CREATES THE APPROVAL IT CONSUMES. `repository.createApproval` still exists — it is the ONE
   * write path for the row, owned by the approval surface — and this service deliberately does not call it, which
   * `accounting-posting.guards.spec.ts` asserts on the file's own code. A writer that both records and honours a
   * consent is a writer that can authorise itself, which is the defect this gate exists to close. The consequence
   * is stated rather than hidden: with no authenticated approval-creation surface implemented yet, an adjustment can
   * only be posted against an approval row that already exists, and the absence of that surface is recorded as
   * `WP_C_PARTIAL_TRUSTED_APPROVER_SURFACE_REQUIRED` in the work package's report.
   *
   * `S8-DEF-1`: the adjustment's `rule_version` is the caller's explicit value when it states one, and otherwise
   * the SUBJECT entry's persisted value; when neither exists the adjustment is refused before any write, because a
   * default would satisfy `accounting_journal_entry_provenance_check` while stating a falsehood.
   */
  async adjust(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly businessDate: Date;
    readonly reason: string;
    readonly idempotencyKey: string;
    readonly description?: string | null;
    readonly journalId?: string;
    readonly lines: readonly PostingLineInput[];
    /**
     * `S8-DEF-1` — the rule set this adjustment is made under, when the CALLER knows it. Optional on the type and
     * REQUIRED IN EFFECT: when it is absent the writer reads the subject entry's own persisted `rule_version`, and
     * when neither exists the adjustment is refused. There is no default, because a default would be an invented
     * accounting rule version (`INV-L7`).
     */
    readonly ruleVersion?: string;
    /**
     * `SOD-01` / WP-C — the independent approval, as a REFERENCE to a persisted `accounting_approval` row.
     * **REQUIRED, not optional**: this is the field the ratified rule makes mandatory, and making it optional on the
     * type was what allowed an adjustment to post with `approval_id = NULL`.
     *
     * WHY AN ID AND NOT `{approverUserId, decidedAt}`. The earlier shape let the caller state both facts, so the
     * writer recorded whatever consent it was told about and then honoured its own record. An id is a reference: the
     * row it names is read inside the posting transaction, and WHO approved, WHEN, for WHICH subject and with which
     * decision are read FROM THE ROW. Nothing about the approval is taken from the command.
     *
     * THE PREPARER IS DELIBERATELY ABSENT. It is `actor.userId`, and the referenced row must carry it — so a caller
     * can point only at an approval prepared by the posting actor itself, never at another user's.
     */
    readonly approval: {
      /** The persisted `accounting_approval` row that authorises this adjustment. */
      readonly approvalId: string;
    };
  }): Promise<PostingOutcome> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    if (!command.reason || command.reason.trim().length === 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REASON_REQUIRED,
        'An adjustment must state why the subject entry is being corrected.',
        {}
      );
    }
    if (!command.idempotencyKey) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'An adjustment without an idempotency key cannot be made idempotent, so it is refused.',
        {}
      );
    }
    return this.unitOfWork.run(async (handle) => {
      /**
       * WP-C / `SOD-01` — THE APPROVAL GATE, FIRST THING INSIDE THE TRANSACTION.
       *
       * It is here, and not in a controller or a preliminary read, because `§7.5` requires the maker-checker fact to
       * be established in the ACTUAL posting transaction: a check made outside it can be stale by the time the
       * header is written — or be raced by the withdrawal of the very approval it validated — and a check made in a
       * route guard is not made at all for the port, the sweeper or any other service-level caller. Being first also
       * means an unapproved adjustment never causes an entry-number allocation, a period lock or a row write — there
       * is nothing to roll back but the gate's own read.
       *
       * What the caller supplies is an ID. Everything the gate decides on is read from the row that ID names, which
       * is what makes the approver identity AUTHENTICATED rather than asserted.
       */
      const approval = await this.assertIndependentApproval(
        handle,
        actor,
        command.entryId,
        command.approval
      );
      const subject = await this.repository.findEntryMeta(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!subject) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'That journal entry does not exist in this book.',
          {}
        );
      }
      if (subject.status !== 'POSTED' && subject.status !== 'REVERSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.POSTED_IMMUTABLE,
          'Only posted history can be adjusted; a draft is edited, not adjusted.',
          { entryStatus: subject.status }
        );
      }
      const context = await this.resolveContext(handle, actor, {
        bookId: command.bookId,
        journalId: command.journalId ?? subject.journalId,
        businessDate: command.businessDate,
      });
      const lockedSubject = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        subject.id
      );
      if (!lockedSubject || lockedSubject.status !== subject.status) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
          'The subject entry changed while the adjustment was being prepared.',
          {}
        );
      }

      const lines = validateLines(command.lines);
      const requested: PreparedEntry = { lines, totals: assertBalanced(lines), existing: null };
      await this.assertReferences(handle, actor, context, requested.lines);
      const prepared = await this.assertCurrency(
        handle,
        actor,
        context,
        requested,
        command.businessDate
      );

      /**
       * S8-DEF-1 — WHERE THE ADJUSTMENT'S RULE VERSION COMES FROM, IN THAT ORDER:
       *   1. the caller's explicit `ruleVersion` (the command contract's own answer, for an independently
       *      initiated adjustment whose rule set the caller holds);
       *   2. otherwise the SUBJECT entry's persisted `rule_version` — the adjustment corrects that entry, so the
       *      rule set that produced it is the authoritative one for the correction;
       *   3. otherwise NOTHING, and the adjustment is refused. A default here would satisfy the CHECK while
       *      stating a falsehood about which rule set produced the correction.
       */
      const subjectProvenance = await this.repository.findEntryProvenance(
        handle,
        actor.tenantId,
        command.bookId,
        lockedSubject.id
      );
      const adjustmentRuleVersion = command.ruleVersion ?? subjectProvenance?.ruleVersion ?? null;
      if (!adjustmentRuleVersion) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PROVENANCE_MISSING,
          'The adjustment states no rule_version and the subject entry carries none either, so the adjustment is refused rather than given an invented version.',
          { entryId: lockedSubject.id, entryType: lockedSubject.entryType }
        );
      }

      /**
       * WP-C: NO APPROVAL ROW IS WRITTEN HERE — the gate above validated one that already exists.
       *
       * The previous revision took the next `seq` and INSERTED the approval from the caller's own
       * `{approverUserId, decidedAt}` pair, so the writer recorded a consent it had not authenticated and then
       * honoured its own record. The write belongs to the approval surface (`repository.createApproval`), where a
       * reviewer's authenticated action is what creates the row. Here the validated reference is simply used, so the
       * maker-checker fact in this transaction is a FOREIGN KEY to somebody else's authenticated decision rather than
       * a projection of the request body. `accounting-posting.guards.spec.ts` measures that absence on this file.
       */
      const persistedApprovalId = approval.approvalId;

      const adjustmentCommand: PostingCommand = {
        actor,
        bookId: command.bookId,
        businessDate: command.businessDate,
        idempotencyKey: command.idempotencyKey,
        entry: {
          kind: 'new',
          journalId: context.register.id,
          entryType: 'ADJUSTMENT',
          createdByUserId: actor.userId,
          description: command.description ?? command.reason,
          sourceContext: 'accounting',
          sourceType: 'ADJUSTMENT',
          sourceId: lockedSubject.id,
          sourceState: lockedSubject.status,
          ruleVersion: adjustmentRuleVersion,
        },
        lines: command.lines,
      };
      // The same pre-write provenance check the reversal performs, for the same reason: `U-13`'s provenance is
      // refused by this domain BEFORE the claim, not by the database afterwards (`S8-DEF-1`).
      assertProvenance('ADJUSTMENT', {
        sourceContext: 'accounting',
        sourceType: 'ADJUSTMENT',
        sourceId: lockedSubject.id,
        sourceState: lockedSubject.status,
        ruleVersion: adjustmentRuleVersion,
      });
      const claim = await this.claimIdempotency(handle, actor, context, adjustmentCommand, prepared);
      if (claim.replay) return claim.outcome;
      const adjustmentEntry = await this.createHeader(
        handle,
        actor,
        adjustmentCommand,
        context,
        prepared
      );
      const outcome = await this.persistPosting(
        handle,
        actor,
        adjustmentCommand,
        context,
        prepared,
        claim.result,
        adjustmentEntry
      );

      const seq =
        (await this.repository.countAdjustments(
          handle,
          actor.tenantId,
          command.bookId,
          lockedSubject.id
        )) + 1;
      try {
        await this.repository.createAdjustmentLink(handle, actor.tenantId, {
          tenantId: actor.tenantId,
          bookId: command.bookId,
          subjectEntryId: lockedSubject.id,
          adjustmentEntryId: adjustmentEntry.id,
          seq,
          reason: command.reason,
          approvalId: persistedApprovalId,
        });
      } catch (error) {
        if (prismaErrorCodeOf(error) === PRISMA_UNIQUE_VIOLATION) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
            "Another adjustment took this position in the subject entry's adjustment history.",
            {}
          );
        }
        throw error;
      }
      return outcome;
    });
  }
  /**
   * WP-C / `SOD-01` — THE MAKER-CHECKER GATE for an `ADJUSTMENT`, decided on the PERSISTED approval row.
   *
   * WHY THIS READS THE DATABASE NOW, WHEN THE PREVIOUS REVISION DELIBERATELY DID NOT. The old gate trusted the
   * caller's `{approverUserId, decidedAt}` pair, INSERTED that pair as a row and then honoured the row it had just
   * written from the same unverified input. That is not separation of duties: it is a signature attesting to itself,
   * and it is why the WP-C approver identity could not be independently authenticated. The row is the INPUT now — the
   * caller supplies an id, and every fact below is read.
   *
   * IT IS STILL INSIDE THE POSTING TRANSACTION, AND STILL FIRST. `§7.5` requires the maker-checker fact to hold in
   * the ACTUAL posting transaction: a read taken outside it can be raced by a withdrawal of the approval, and a check
   * in a route guard is not made at all for the port, the sweeper or any other service-level caller. Being first also
   * means a refused adjustment never causes an entry-number allocation, a period lock or a row write.
   *
   * WHY ONE PRIVATE METHOD AND NOT SEVERAL CALL-SITE CHECKS. There is exactly one adjustment path (`AC-GL-01`), so
   * there is exactly one place this policy can be stated; a second statement would be a second policy the day one of
   * them changes. The method returns the validated reference, so the caller cannot persist a different one.
   *
   * THE ORDER OF THE REFUSALS IS PART OF THE CONTRACT. Existence first, because "no approval" and "a bad approval" are
   * different answers with different codes and an operator needs to be told which one they hit. Then the structural
   * facts — this actor's own preparation, this subject, an approving decision — because those are properties of the
   * record rather than of the clock. Independence follows, so a self-approval is a 403 rather than being masked by a
   * later 409. The clock check is last: it is the only one with a clock in it, so it is evaluated as late as possible
   * and never decides the shape of a refusal that was already invalid for a structural reason.
   */
  private async assertIndependentApproval(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    subjectEntryId: string,
    approval: { readonly approvalId: string } | undefined | null
  ): Promise<{ readonly approvalId: string }> {
    if (!approval || !approval.approvalId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.APPROVAL_REQUIRED,
        'An adjustment cannot be posted without an independent approval: name the persisted approval that authorises it.',
        { entryType: 'ADJUSTMENT' }
      );
    }
    // EXISTENCE, read inside the caller's transaction so the row validated is the row the posting commits against. A
    // row that does not resolve — absent, or another tenant's — is `APPROVAL_REQUIRED` rather than a "not found": from
    // the domain's point of view an unresolvable approval IS the absence of consent, and answering differently would
    // turn this endpoint into an existence oracle for other tenants' approvals.
    const row = await this.repository.findApprovalById(handle, actor.tenantId, approval.approvalId);
    if (!row) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.APPROVAL_REQUIRED,
        'No approval in this tenant matches that reference, so this adjustment has no independent consent.',
        { entryType: 'ADJUSTMENT' }
      );
    }
    // SUBJECT AND DECISION. The row must be an APPROVING decision about THIS adjustment of THIS subject entry. A
    // `REJECTED` row is a decision AGAINST the correction, and another subject's approval is consent given for
    // something else entirely; neither authorises this posting, so both answer `APPROVAL_REQUIRED` — the same code as
    // no approval at all, because that is what they are for this subject.
    if (
      row.subjectType !== 'ADJUSTMENT' ||
      row.subjectId !== subjectEntryId ||
      row.decision !== 'APPROVED'
    ) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.APPROVAL_REQUIRED,
        'That approval does not authorise this adjustment: it must be an approving decision about this subject entry.',
        {
          entryType: 'ADJUSTMENT',
          subjectType: row.subjectType,
          subjectIdMatches: row.subjectId === subjectEntryId,
          decision: row.decision,
        }
      );
    }
    // THE PREPARER IS THE ACTOR. `actor.userId` IS the preparer of this adjustment — it is the identity the entry is
    // created under — so the row must carry it. An approval prepared by somebody else is another user's review of
    // another user's work, and honouring it would let one user spend another user's consent.
    if (row.preparedByUserId !== actor.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.APPROVAL_REQUIRED,
        'That approval was prepared by a different user, so it is not consent for this adjustment.',
        { entryType: 'ADJUSTMENT' }
      );
    }
    // INDEPENDENCE. Refused as a 403 rather than left to `accounting_approval_separation_of_duties_check`, so the
    // caller gets the domain code instead of a raw `23514`. The database CHECK remains the backstop — and it can only
    // be a backstop now, because the row this reads was written by another surface under another transaction.
    if (row.approverUserId === actor.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
        'The preparer of an adjustment cannot approve it: that approval names the poster as its approver.',
        {}
      );
    }
    // THE CLOCK, LAST. A future `decided_at` is consent to work that did not exist yet — a logical impossibility,
    // not a policy preference. THERE IS NO AGE LIMIT: the seven-day window the previous revision enforced was a policy
    // no ratified owner document states, so it was REMOVED rather than documented, and the code it raised was renamed
    // to say only what survives.
    const decidedAtMs = row.decidedAt instanceof Date ? row.decidedAt.getTime() : Number.NaN;
    if (!Number.isFinite(decidedAtMs) || decidedAtMs > Date.now()) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.APPROVAL_DECIDED_IN_FUTURE,
        'That approval is decided in the future, so it cannot authorise a posting being made now.',
        {
          decidedAt: Number.isFinite(decidedAtMs)
            ? new Date(decidedAtMs).toISOString()
            : String(row.decidedAt),
        }
      );
    }
    return { approvalId: row.id };
  }

  /**
   * The `existing` arm's context: the entry is read WITHOUT a lock to learn which period to take first.
   *
   * The lock ORDER is the reason for the extra read. `C.2` fixes period-then-entry, and taking the entry first
   * would invert it for exactly the path a human is most likely to run concurrently with itself. Everything the
   * unlocked read reported is re-asserted after the entry lock is held, so the read optimises the order and is
   * never a gate.
   */
  private async contextForExistingEntry(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    command: PostingCommand
  ): Promise<PostingContext> {
    if (command.entry.kind !== 'existing') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The pipeline was handed an entry source it cannot resolve.',
        {}
      );
    }
    const identity = await this.repository.findEntryMeta(
      handle,
      actor.tenantId,
      command.bookId,
      command.entry.entryId
    );
    if (!identity) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
        'That journal entry does not exist in this book.',
        {}
      );
    }
    if (identity.status === 'POSTED' || identity.status === 'REVERSED') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.ENTRY_ALREADY_POSTED,
        'That journal entry has already been posted.',
        { entryStatus: identity.status }
      );
    }
    if (identity.status === 'VOID') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTED_IMMUTABLE,
        'A voided journal entry is not postable; the correction is a new entry.',
        { entryStatus: identity.status }
      );
    }
    const context = await this.resolveContext(handle, actor, {
      bookId: command.bookId,
      journalId: identity.journalId,
      businessDate: identity.businessDate,
    });
    if (context.period.id !== identity.periodId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The entry claims a period that does not cover its business date; the ledger refuses to guess which is right.',
        { entryStatus: identity.status }
      );
    }
    return context;
  }

  /**
   * Steps 13–14, and the R-A assertion — the point at which the two arms become one.
   *
   * `new` allocates its document number IN THIS TRANSACTION (`CD-18`) and writes the header as `DRAFT`, then the
   * SAME compare-and-set in `persistPosting` moves it to `POSTED`: the draft status is not a fiction, it is the
   * state the transition is asserted from, which is why both arms post through one statement.
   */
  private async prepareEntry(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    command: PostingCommand,
    context: PostingContext
  ): Promise<PreparedEntry> {
    if (command.entry.kind === 'new') {
      /**
       * NO WRITE YET, and that is the whole reason this method exists separately from the persistence below.
       * The idempotency row is claimed (step 12) BEFORE the header is written (step 13), so a replayed key
       * creates no second entry AND no stray draft, and the document counter of `CD-18` is not advanced by a
       * call that will not post. Validation happens first so a caller is told what is wrong with the entry
       * rather than that a key was taken.
       */
      assertProvenance(command.entry.entryType, {
        sourceContext: command.entry.sourceContext ?? null,
        sourceType: command.entry.sourceType ?? null,
        sourceId: command.entry.sourceId ?? null,
        sourceState: command.entry.sourceState ?? null,
        ruleVersion: command.entry.ruleVersion ?? null,
      });
      const lines = validateLines(command.lines);
      const totals = assertBalanced(lines);
      return { lines, totals, existing: null };
    }

    /**
     * The `existing` arm posts WHAT THE DRAFT SAYS: the stored lines are re-read, proved to belong to the parent
     * entry (`INV-15` — R-A's assertion, with query-checkable drift), and pushed through the SAME `validateLines`
     * the `new` arm uses. The command's own lines are ignored, deliberately: posting a draft is not an opportunity
     * to change it, and a caller that wants different lines edits the draft first.
     */
    const locked = await this.repository.lockEntry(
      handle,
      actor.tenantId,
      command.bookId,
      command.entry.entryId
    );
    if (!locked) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
        'That journal entry does not exist in this book.',
        {}
      );
    }
    if (locked.periodId !== context.period.id) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.POSTING_INTEGRITY_FAILURE,
        'The entry moved to another period while it was being posted; the posting is refused rather than misdated.',
        { entryStatus: locked.status }
      );
    }
    const stored = await this.repository.listEntryLines(
      handle,
      actor.tenantId,
      command.bookId,
      locked.id
    );
    assertParentConsistency({ bookId: command.bookId, periodId: context.period.id }, stored);
    const lines = validateLines(
      stored.map((line, index) => ({
        lineNo: line.lineNo || index + 1,
        accountIdentityId: line.accountIdentityId,
        debit: line.debit.toFixed(),
        credit: line.credit.toFixed(),
        currencyCode: line.currencyCode,
        foreignAmount: line.foreignAmount === null ? null : line.foreignAmount.toFixed(),
        rate: line.rate === null ? null : line.rate.toFixed(),
        partyRef: line.partyRef,
        dimensions: line.dimensions,
      }))
    );
    const totals = assertBalanced(lines);
    return { lines, totals, existing: locked };
  }

  /**
   * Steps 6–7 — the reference projections, validated INSIDE the transaction.
   *
   * Two fail-closed rules. An account the projection cannot resolve is REFUSED rather than guessed (`C7`), and an
   * account from a chart version other than the book's PIN is the same refusal, because the pin is what makes a
   * historical report reproducible. A dimension assignment whose value or level the projection does not know is
   * refused, and two values for one level on one line is refused here as well as by `U-11`, so the caller gets
   * the typed code rather than a constraint violation.
   *
   * The rule MATRIX of `INV-19` is deliberately not evaluated: the projection carries no rule matrix, and
   * inventing one in Accounting would be a second copy of a Financial decision. The unresolved half is reported.
   */
  private async assertReferences(
    handle: AccountingTransactionHandle,
    actor: AccountingActor,
    context: PostingContext,
    lines: readonly ValidatedLine[]
  ): Promise<void> {
    // WP-D · §11.10 — THE WP-E RESIDUAL ACCOUNT IS VALIDATED THROUGH THE SAME BOUNDARY.
    //
    // The residual line `10` §D.5 posts is a LEDGER LINE like any other, and its account comes from the BOOK
    // (`rounding_difference_account_id`) rather than from the command. Validating only the command's lines would
    // leave one account able to bypass the reference boundary — an account that is not posting-capable, or that
    // belongs to another chart version, could still receive money. So under a `LINE` policy the book's residual
    // account is added to the set this step resolves, and it is refused exactly like any other account. The check is
    // skipped for `NONE`, where no residual line can be produced at all.
    const accountIds = [
      ...new Set([
        ...lines.map((line) => line.accountIdentityId),
        ...(context.book.roundingPolicy === ROUNDING_POLICY_LINE
          ? [context.book.roundingDifferenceAccountId]
          : []),
      ]),
    ];
    const references = await this.repository.findAccountReferences(
      handle,
      actor.tenantId,
      accountIds
    );
    const byId = new Map(references.map((reference) => [reference.accountIdentityId, reference]));
    for (const accountId of accountIds) {
      const reference = byId.get(accountId);
      if (!reference || reference.chartVersionId !== context.book.chartVersionId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ACCOUNT_UNRESOLVED,
          'An account on this entry does not resolve in the account projection for this book, so it is refused rather than guessed.',
          {}
        );
      }
      if (!reference.isPostingCapable) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ACCOUNT_NOT_POSTABLE,
          'An account on this entry is not posting-capable.',
          {}
        );
      }
      // WP-D — the nature the projection stores must be one this ledger can interpret. `normal_balance` is written
      // by the refresh from `FinancialAccount.nature`, whose domain is exactly DEBIT/CREDIT, so a third value is a
      // PROJECTION DEFECT and is refused as its own code rather than folded into "unknown account".
      if (reference.normalBalance !== 'DEBIT' && reference.normalBalance !== 'CREDIT') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ACCOUNT_NATURE_INVALID,
          'An account on this entry carries a nature this ledger cannot interpret.',
          {}
        );
      }
    }

    // WP-D — THIS BLOCK IS CONDITIONAL, AND THE `return` THAT USED TO BE HERE IS GONE.
    //
    // The former `if (valueIds.length === 0) return;` was correct while this method only validated RESOLVABILITY:
    // nothing to resolve, nothing to check. It stops being correct the moment a rule matrix exists, because a line
    // that supplies NO dimension is EXACTLY the line a `REQUIRED` rule refuses — the early return would have skipped
    // the one check whose subject is an ABSENCE. The resolvability work is therefore skipped when there is nothing
    // to resolve, and the rule evaluation below runs either way.
    const valueIds = [...new Set(lines.flatMap((line) => line.dimensions.map((d) => d.valueId)))];
    if (valueIds.length > 0) {
      const known = await this.repository.findDimensionReferences(handle, actor.tenantId, valueIds);
      const byValue = new Map(known.map((reference) => [reference.dimensionValueId, reference]));
      for (const line of lines) {
        const levels = new Set<number>();
        for (const assignment of line.dimensions) {
          const reference = byValue.get(assignment.valueId);
          if (
            !reference ||
            reference.levelIdentityId !== assignment.levelIdentityId ||
            reference.levelOrdinal !== assignment.levelOrdinal
          ) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.DIMENSION_INVALID,
              `A dimension assignment on line ${line.lineNo} does not resolve in the dimension projection.`,
              { lineNo: line.lineNo }
            );
          }
          if (levels.has(assignment.levelOrdinal)) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.DIMENSION_INVALID,
              `Line ${line.lineNo} assigns two values to one dimension level.`,
              { lineNo: line.lineNo }
            );
          }
          levels.add(assignment.levelOrdinal);
        }
      }
    }

    this.assertAcceptedRules(actor, context, lines);
  }

  /**
   * WP-D — THE PUBLISHED RULE MATRIX, ENFORCED WHEN THIS PROCESS HOLDS AN ACCEPTED STATE FOR THE BOOK'S PIN.
   *
   * THREE REFUSALS, AND ALL THREE COME FROM THE PUBLISHED VERSION AND NOT FROM A HEURISTIC:
   *   * a value the published version no longer offers (deactivated in the source, or absent from it entirely) —
   *     `ACCOUNTING_DIMENSION_RULE_FORBIDDEN`;
   *   * a level that is `FORBIDDEN` for the account, INCLUDING an unlisted level (Financial's own semantics: an
   *     absent rule row means `FORBIDDEN`) — the same code, because from the caller's side it is one fact;
   *   * a level the matrix marks `REQUIRED` that the line does not carry — `ACCOUNTING_DIMENSION_REQUIRED_MISSING`.
   *
   * AND THE ABSENCE IS EXPLICIT: when no accepted state exists for the pinned chart version, this method returns
   * without pretending the matrix was evaluated. The reference checks that DO run are the projection's own
   * (existence, pin, eligibility, nature, level/value resolvability), and the gap is reported by the drift
   * detector as `RULE_MATRIX_NOT_ACCEPTED` rather than being described as enforcement.
   */
  private assertAcceptedRules(
    actor: AccountingActor,
    context: PostingContext,
    lines: readonly ValidatedLine[]
  ): void {
    const accepted = this.referenceRules?.rulesFor(actor.tenantId, context.book.chartVersionId) ?? null;
    if (!accepted) return;
    for (const line of lines) {
      const accountRules = accepted.rulesByAccount.get(line.accountIdentityId);
      const supplied = new Set(line.dimensions.map((assignment) => assignment.levelIdentityId));
      for (const assignment of line.dimensions) {
        if (!accepted.activeValueIds.has(assignment.valueId)) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.DIMENSION_RULE_FORBIDDEN,
            `A dimension value on line ${line.lineNo} is not offered by the published version this book is pinned to.`,
            { lineNo: line.lineNo }
          );
        }
        const requirement = accountRules?.get(assignment.levelIdentityId);
        if (requirement !== 'REQUIRED' && requirement !== 'OPTIONAL') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.DIMENSION_RULE_FORBIDDEN,
            `A dimension on line ${line.lineNo} is not permitted for its account by the published rule matrix.`,
            { lineNo: line.lineNo }
          );
        }
      }
      for (const [levelIdentityId, requirement] of accountRules ?? []) {
        if (requirement === 'REQUIRED' && !supplied.has(levelIdentityId)) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.DIMENSION_REQUIRED_MISSING,
            `Line ${line.lineNo} omits a dimension the published rule matrix requires for its account.`,
            { lineNo: line.lineNo }
          );
        }
      }
    }
  }
}

/** The source context a command came from, when it has one. `null` for a draft being posted. */
function sourceContextOf(command: PostingCommand): string | null {
  return command.entry.kind === 'new' ? command.entry.sourceContext ?? null : null;
}

/** The source document id a command came from, when it has one. `null` for a draft being posted. */
function sourceDocumentIdOf(command: PostingCommand): string | null {
  return command.entry.kind === 'new' ? command.entry.sourceId ?? null : null;
}

/**
 * The canonical digest of the accounting facts one idempotency key owns.
 *
 * WHY A DIGEST AND NOT A STORED PAYLOAD. The approved schema has no request-payload column, and adding one would
 * be a schema change outside Stage 8's authorization. A digest answers the only question the protocol asks —
 * *"is this the same command?"* — from facts both sides already store, and it is compared with a constant-time
 * equality on hex strings a caller cannot influence except by sending a different command.
 *
 * The canonicalisation matters as much as the hash: amounts are rendered by `Decimal.toString()`, which normalises
 * `100.0000` and `100` to the same string, so the comparison is about money and not about scale. `JSON.stringify`
 * over an ARRAY of positional fields is used rather than over an object, so key order cannot change the digest.
 */
function digestOfEntry(input: {
  readonly bookId: string;
  readonly journalId: string;
  readonly businessDate: Date;
  readonly entryType: string;
  readonly lines: readonly {
    readonly lineNo: number;
    readonly accountIdentityId: string;
    readonly debit: string | Prisma.Decimal;
    readonly credit: string | Prisma.Decimal;
    readonly currencyCode?: string | null;
    readonly foreignAmount?: string | Prisma.Decimal | null;
    readonly rate?: string | Prisma.Decimal | null;
    readonly partyRef?: string | null;
    readonly dimensions?: readonly { levelIdentityId: string; valueId: string; levelOrdinal: number }[];
  }[];
}): string {
  const canonical = JSON.stringify([
    input.bookId,
    input.journalId,
    input.businessDate.toISOString().slice(0, 10),
    input.entryType,
    input.lines.map((line) => [
      line.lineNo,
      line.accountIdentityId,
      line.debit.toString(),
      line.credit.toString(),
      line.currencyCode ?? '',
      line.foreignAmount?.toString() ?? '',
      line.rate?.toString() ?? '',
      line.partyRef ?? '',
      buildDimensionKey(line.dimensions ?? []),
    ]),
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}
// @APPEND
