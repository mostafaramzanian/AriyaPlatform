/**
 * STAGE 8 — GENERAL LEDGER CORE: the balance projection's lifecycle — incremental write, rebuild, reconcile.
 *
 * THE ONE RULE (`INV-L9`): **there is no stored balance that is the truth.** `accounting_ledger_balance_
 * projection` is a REBUILDABLE CACHE derived from posted `accounting_journal_line` rows, and its disagreement
 * with those rows is a TEST FAILURE, not a rounding difference (`14` §F§14). Everything this file does follows
 * from that: the writer increments it inside the posting transaction, `rebuild` re-derives it from the lines
 * alone, and `reconcile` compares the two and refuses to be quiet about a difference.
 *
 * WHICH LINES COUNT AS POSTED HISTORY — the accounting judgement this file states explicitly, because getting
 * it wrong silently halves or doubles a balance: a line counts when its entry's status is `POSTED` **or**
 * `REVERSED`. A reversed entry's lines remain part of posted history — the reversal is a *new* entry with
 * mirrored lines, and it is that new entry which cancels the original. Excluding `REVERSED` rows would make a
 * reversal cancel nothing; including `VOID` rows would count an entry that was never posted.
 *
 * WHY THE REBUILD IS DETERMINISTIC AND IDEMPOTENT: it reads only posted history, groups by
 * `(period, account, canonical dimension key)` using the *same* key builder the writer uses, and REPLACES the
 * scope's projection rows with the derived totals. Running it twice produces the same rows; running it while
 * nothing changed produces identical numbers; and it never writes a journal row, so a rebuild cannot alter
 * posted history (`AC-GL-12`).
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { buildDimensionKey } from './accounting-entry-rules';
import { ZERO } from './accounting-decimal';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

/** The rebuild's scope: one book, optionally one period. Book scope is not optional and never inferred. */
export interface ProjectionScope {
  readonly bookId: string;
  readonly periodId?: string;
}

/** Derived totals for one `(period, account, dimension key)` — the ledger's own answer, not the cache's. */
export interface DerivedBalance {
  readonly periodId: string;
  readonly accountIdentityId: string;
  readonly dimensionKey: string;
  readonly debitTotal: Prisma.Decimal;
  readonly creditTotal: Prisma.Decimal;
  readonly lineCount: number;
}

export interface ProjectionRebuildReport {
  readonly periods: number;
  readonly lines: number;
  readonly keys: number;
  readonly written: number;
  readonly removed: number;
}

export interface ProjectionReconciliationRow extends DerivedBalance {
  readonly projectedDebit: string | null;
  readonly projectedCredit: string | null;
  readonly agrees: boolean;
}

export interface ProjectionReconciliationReport {
  readonly keys: number;
  readonly mismatches: readonly ProjectionReconciliationRow[];
  readonly agrees: boolean;
}
/**
 * The service, and the two operations that make the projection a cache rather than a second ledger.
 */
@Injectable()
export class AccountingProjectionService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  /**
   * Derive the balances of a scope FROM THE LINES. No projection row is read, and nothing is written.
   *
   * This is the query `INV-L9` means by "a balance is a query": it is the independent answer the reconciliation
   * compares the cache against, and it is the only balance figure this module will ever hand to a report.
   */
  async deriveBalances(
    actor: AccountingActor,
    scope: ProjectionScope
  ): Promise<readonly DerivedBalance[]> {
    requireTenant(actor);
    assertBookScope(actor, scope.bookId);
    return this.unitOfWork.run(async (tx) => {
      const periods = await this.resolvedPeriodIds(tx, actor, scope);
      const derived: DerivedBalance[] = [];
      for (const periodId of periods) {
        derived.push(...(await this.deriveForPeriod(tx, actor.tenantId, scope.bookId, periodId)));
      }
      return derived;
    });
  }

  /**
   * REBUILD the scope's projection rows from posted history, deterministically and idempotently.
   *
   * One transaction, so the snapshot the totals are derived from is stable: a posting that commits during a
   * rebuild either lands before it (and is included) or after it (and the next rebuild includes it). Each
   * period's rows are REPLACED rather than merged — a merge would leave a key that no longer has lines, which
   * is exactly the stale cache a rebuild exists to remove.
   *
   * It writes no journal row and reads no journal row as a source of truth other than the lines themselves.
   */
  async rebuild(actor: AccountingActor, scope: ProjectionScope): Promise<ProjectionRebuildReport> {
    requireTenant(actor);
    // THE BOOK SCOPE IS ASSERTED HERE TOO, and this assertion was ADDED because a test caught its absence: a
    // rebuild is a WRITE ('replaceProjectionForPeriod' deletes and re-creates rows), so an actor with no scope over
    // a book could otherwise have rewritten that book's derived balances. `AC-GL-06` is about every write, not
    // only about the posting path.
    assertBookScope(actor, scope.bookId);
    return this.unitOfWork.run(async (tx) => {
      const periods = await this.resolvedPeriodIds(tx, actor, scope);
      let lines = 0;
      let keys = 0;
      let written = 0;
      let removed = 0;
      for (const periodId of periods) {
        const derived = await this.deriveForPeriod(tx, actor.tenantId, scope.bookId, periodId);
        lines += derived.reduce((total, row) => total + row.lineCount, 0);
        keys += derived.length;
        const outcome = await this.repository.replaceProjectionForPeriod(tx, {
          tenantId: actor.tenantId,
          bookId: scope.bookId,
          periodId,
          rows: derived,
        });
        written += outcome.written;
        removed += outcome.removed;
      }
      return { periods: periods.length, lines, keys, written, removed };
    });
  }

  /**
   * Compare the cache with the ledger, key by key, in ONE transaction so both readings describe one moment.
   *
   * `agrees` is about the ROWS, not about their number: a derived key with no projection row is a mismatch (the
   * cache is missing money), and a projection row with no derived key is a mismatch for the same reason in the
   * other direction. Nothing here writes.
   */
  async reconcile(
    actor: AccountingActor,
    scope: ProjectionScope
  ): Promise<ProjectionReconciliationReport> {
    requireTenant(actor);
    assertBookScope(actor, scope.bookId);
    return this.unitOfWork.run(async (tx) => {
      const periods = await this.resolvedPeriodIds(tx, actor, scope);
      const mismatches: ProjectionReconciliationRow[] = [];
      let keys = 0;
      for (const periodId of periods) {
        const derived = await this.deriveForPeriod(tx, actor.tenantId, scope.bookId, periodId);
        const projected = await this.repository.listProjectionRowsInPeriod(tx, {
          tenantId: actor.tenantId,
          bookId: scope.bookId,
          periodId,
        });
        const byKey = new Map(
          projected.map((row) => [
            `${row.accountIdentityId}::${row.dimensionKey}`,
            row,
          ])
        );
        for (const row of derived) {
          keys += 1;
          const cacheRow = byKey.get(`${row.accountIdentityId}::${row.dimensionKey}`);
          byKey.delete(`${row.accountIdentityId}::${row.dimensionKey}`);
          const agrees =
            cacheRow !== undefined &&
            cacheRow.debitTotal.equals(row.debitTotal) &&
            cacheRow.creditTotal.equals(row.creditTotal) &&
            cacheRow.lineCount === row.lineCount;
          if (!agrees) {
            mismatches.push({
              ...row,
              projectedDebit: cacheRow?.debitTotal.toFixed() ?? null,
              projectedCredit: cacheRow?.creditTotal.toFixed() ?? null,
              agrees: false,
            });
          }
        }
        for (const stale of byKey.values()) {
          mismatches.push({
            periodId,
            accountIdentityId: stale.accountIdentityId,
            dimensionKey: stale.dimensionKey,
            debitTotal: ZERO,
            creditTotal: ZERO,
            lineCount: 0,
            projectedDebit: stale.debitTotal.toFixed(),
            projectedCredit: stale.creditTotal.toFixed(),
            agrees: false,
          });
        }
      }
      return { keys, mismatches, agrees: mismatches.length === 0 };
    });
  }

  /**
   * The period ids this scope covers, ascending by period number so a rebuild is deterministic in its order as
   * well as in its arithmetic.
   *
   * A REBUILD IS BOOK-SCOPED (`AC-GL-12`): the scope names one book, and the tenant comes from the actor. There
   * is no "rebuild everything" entry point, because a rebuild that could touch two tenants would be a
   * cross-tenant write dressed as maintenance.
   */
  private async resolvedPeriodIds(
    tx: Parameters<Parameters<AccountingUnitOfWork['run']>[0]>[0],
    actor: AccountingActor,
    scope: ProjectionScope
  ): Promise<readonly string[]> {
    if (scope.periodId) {
      const period = await this.repository.findPeriodById(tx, actor.tenantId, scope.bookId, scope.periodId);
      if (!period) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That period does not exist in this book.',
          { bookId: scope.bookId }
        );
      }
      return [period.id];
    }
    return this.repository.listBookPeriodIds(tx, actor.tenantId, scope.bookId);
  }

  /**
   * The derived totals of one period, from the posted lines alone.
   *
   * The grouping key is `(accountIdentityId, canonical dimension key)` built by the SAME `buildDimensionKey`
   * the writer used, which is what makes "the rebuild agrees with the writer" a structural fact rather than a
   * coincidence of two implementations.
   */
  private async deriveForPeriod(
    tx: Parameters<Parameters<AccountingUnitOfWork['run']>[0]>[0],
    tenantId: string,
    bookId: string,
    periodId: string
  ): Promise<readonly DerivedBalance[]> {
    const lines = await this.repository.listPostedLinesInPeriod(tx, { tenantId, bookId, periodId });
    const byKey = new Map<string, DerivedBalance>();
    for (const line of lines) {
      const dimensionKey = buildDimensionKey(line.dimensions);
      const key = `${line.accountIdentityId}::${dimensionKey}`;
      const previous = byKey.get(key);
      const debitTotal = previous ? previous.debitTotal.plus(line.debit) : line.debit;
      const creditTotal = previous ? previous.creditTotal.plus(line.credit) : line.credit;
      byKey.set(key, {
        periodId,
        accountIdentityId: line.accountIdentityId,
        dimensionKey,
        debitTotal,
        creditTotal,
        lineCount: (previous?.lineCount ?? 0) + 1,
      });
    }
    return [...byKey.values()];
  }
}
