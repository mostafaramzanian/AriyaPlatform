/**
 * WP-05 / `FL-022` — READ-ONLY GL QUERY SERVICE: the inquiry surface behind the GL HTTP routes.
 *
 * WHAT THIS FILE OWNS, AND WHAT IT DELIBERATELY DOES NOT. It answers questions — books, registers,
 * fiscal years, periods, entries (list + detail), trial balance, account statement, posting-result
 * status — by READING `accounting_db` inside the module's own unit of work. It writes nothing, it
 * opens no second transaction, it emits no audit row: an inquiry endpoint that produces write
 * side-effects is a hidden mutation path, not a report. Every write the surface offers is owned
 * elsewhere (`AccountingJournalService`, `AccountingPostingWriter`, the period-admin and opening
 * services).
 *
 * MONEY IS NEVER A NUMBER. Debit/credit arrive as `Decimal` and leave as STRINGS — the same
 * transport contract the posting path applies (§D.3). `Decimal` arithmetic here is summation only;
 * no rounding policy is applied because none is needed — the stored minor-unit values are already
 * exact, and a trial balance that re-rounded would disagree with the lines it summarises.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { ZERO } from './accounting-decimal';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

export interface EntryListFilter {
  readonly status?: string;
  readonly periodId?: string;
  readonly journalId?: string;
  readonly fromDate?: Date;
  readonly toDate?: Date;
  readonly beforeEntryNumber?: bigint;
  readonly limit: number;
}

@Injectable()
export class AccountingGlQueryService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  private scoped(actor: AccountingActor | undefined | null, bookId: string): AccountingActor {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return a;
  }

  async listBooks(actor: AccountingActor) {
    const a = requireTenant(actor);
    return this.unitOfWork.run((h) => this.repository.listBooksForTenant(h, a.tenantId));
  }

  async listRegisters(actor: AccountingActor, bookId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run((h) => this.repository.listJournalRegisters(h, a.tenantId, bookId));
  }

  /**
   * WP-05 STEP D — the book's posting-capable accounts, projected from its OWN
   * pinned chart. The HTTP surface's line pickers (journal lines, party control
   * accounts, invoice lines, receipt counters) cannot name an account without
   * this read — offering anything else would let a form name an account the
   * writer would refuse. This is the documented Step-A dependency: a READ on
   * data the projection already holds, not a new write path.
   */
  async listAccounts(actor: AccountingActor, bookId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const book = await this.repository.findBook(h, a.tenantId, bookId);
      if (!book) {
        return [];
      }
      const rows = await this.repository.listAccountReferences(h, a.tenantId);
      return rows
        .filter((row) => row.chartVersionId === book.chartVersionId && row.isPostingCapable)
        .map((row) => ({
          accountIdentityId: row.accountIdentityId,
          code: row.code,
          title: row.title,
          isControl: row.isControl,
          normalBalance: row.normalBalance,
        }));
    });
  }

  async listFiscalYears(actor: AccountingActor, bookId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run((h) => this.repository.listFiscalYears(h, a.tenantId, bookId));
  }

  async listPeriods(actor: AccountingActor, bookId: string, fiscalYearId?: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run((h) =>
      this.repository.listPeriods(h, a.tenantId, bookId, fiscalYearId)
    );
  }

  async listEntries(actor: AccountingActor, bookId: string, filter: EntryListFilter) {
    const a = this.scoped(actor, bookId);
    const rows = await this.unitOfWork.run((h) =>
      this.repository.listEntries(h, a.tenantId, bookId, filter)
    );
    return rows.map((r) => ({ ...r, entryNumber: r.entryNumber.toString() }));
  }

  async getEntry(actor: AccountingActor, bookId: string, entryId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const entry = await this.repository.findEntryForRead(h, a.tenantId, bookId, entryId);
      if (!entry) {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {
          entryId,
        });
      }
      const lines = await this.repository.listEntryLines(h, a.tenantId, bookId, entry.id);
      return {
        entry: { ...entry, entryNumber: entry.entryNumber.toString() },
        lines: lines.map((l) => ({
          ...l,
          debit: l.debit.toString(),
          credit: l.credit.toString(),
          foreignAmount: l.foreignAmount === null ? null : l.foreignAmount.toString(),
          rate: l.rate === null ? null : l.rate.toString(),
        })),
      };
    });
  }

  async getPostingResult(actor: AccountingActor, bookId: string, idempotencyKey: string) {
    const a = this.scoped(actor, bookId);
    const result = await this.unitOfWork.run((h) =>
      this.repository.findPostingResult(h, a.tenantId, bookId, idempotencyKey)
    );
    if (!result) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
        'No posting result exists for that idempotency key.',
        { idempotencyKey }
      );
    }
    return result;
  }

  async listPostingResults(actor: AccountingActor, bookId: string, limit: number) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run((h) => this.repository.listPostingResults(h, a.tenantId, bookId, limit));
  }

  /**
   * TRIAL BALANCE — posted lines only, grouped by account. The two totals are computed over the
   * same row set the report lists, so a balanced book always closes to zero difference; anything
   * else is a data-integrity finding, not a display quirk.
   */
  async trialBalance(actor: AccountingActor, bookId: string, periodId: string) {
    const a = this.scoped(actor, bookId);
    const rows = await this.unitOfWork.run((h) =>
      this.repository.trialBalance(h, a.tenantId, bookId, periodId)
    );
    let totalDebit = ZERO;
    let totalCredit = ZERO;
    const items = rows.map((r) => {
      totalDebit = totalDebit.add(r.debit);
      totalCredit = totalCredit.add(r.credit);
      return {
        accountIdentityId: r.accountIdentityId,
        debit: r.debit.toString(),
        credit: r.credit.toString(),
        balance: r.debit.sub(r.credit).toString(),
      };
    });
    return {
      bookId,
      periodId,
      items,
      totalDebit: totalDebit.toString(),
      totalCredit: totalCredit.toString(),
      difference: totalDebit.sub(totalCredit).toString(),
    };
  }

  /**
   * ACCOUNT STATEMENT — the posted lines of one account in date/entry order with a running balance.
   * The running column is a read projection over the SAME rows returned; it is never stored and
   * never derived from the balance cache, so a statement can only disagree with the ledger when the
   * ledger itself is inconsistent.
   */
  async accountStatement(
    actor: AccountingActor,
    bookId: string,
    accountIdentityId: string,
    periodId?: string
  ) {
    const a = this.scoped(actor, bookId);
    const rows = await this.unitOfWork.run((h) =>
      this.repository.listPostedAccountLines(h, a.tenantId, bookId, accountIdentityId, periodId)
    );
    let running = ZERO;
    return {
      bookId,
      accountIdentityId,
      periodId: periodId ?? null,
      items: rows.map((r) => {
        running = running.add(r.debit).sub(r.credit);
        return {
          entryId: r.entryId,
          entryNumber: r.entryNumber.toString(),
          businessDate: r.businessDate,
          description: r.description,
          lineNo: r.lineNo,
          debit: r.debit.toString(),
          credit: r.credit.toString(),
          runningBalance: running.toString(),
        };
      }),
      closingBalance: running.toString(),
    };
  }
}
