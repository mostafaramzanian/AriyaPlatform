/**
 * STAGE 8 — GENERAL LEDGER CORE: the DRAFT lifecycle, and the ONE way a draft becomes a posting.
 *
 * WHAT THIS SERVICE OWNS, AND WHAT IT DELIBERATELY DOES NOT. It owns the draft acts — create, edit (header and
 * lines), submit, approve, void, read — and it POSTS by calling `AccountingPostingWriter` and doing nothing else.
 * No statement here writes a journal row, no rule here decides whether an entry may be posted, and no path here
 * can move a `POSTED` entry. That is `AC-GL-01` and `INV-L5` expressed as a file boundary rather than as a
 * convention, and `accounting-posting-writer.spec.ts` measures it: the only file whose code writes a
 * journal-family row is the writer's own repository.
 *
 * WHY A DRAFT DOES NOT LOCK THE PERIOD. A draft is not a promise: it neither reserves a fiscal period nor
 * guarantees the numbers it carries. The period is therefore READ to place the draft and not LOCKED — locking on
 * every keystroke of a draft would serialise an accounting department on one row to protect a liability that does
 * not exist yet. The lock is taken where DR-04 requires it, in the posting transaction, and the POST re-validates
 * everything the draft asserted.
 *
 * THE IMMUTABILITY BOUNDARY. Every edit and every transition below is a compare-and-set behind a `status`
 * predicate, executed after the entry row is locked. A `POSTED` entry therefore has no edit path here — not a
 * checked one, an absent one — and `voidEntry` refuses a posted entry with `ACCOUNTING_POSTED_IMMUTABLE`, because
 * the correction of posted history is a reversal (`INV-L3`).
 */
import { Injectable } from '@nestjs/common';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingBudgetService } from './accounting-budget.service';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import { assertBalanced, validateLines } from './accounting-entry-rules';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor, PostingLineInput, PostingOutcome } from './accounting-posting.types';

/** What a draft answers: ids, a document number as a STRING, a status and counts. No amount is re-derived. */
export interface DraftEntryView {
  readonly entryId: string;
  readonly bookId: string;
  readonly periodId: string;
  readonly journalId: string;
  readonly entryNumber: string;
  readonly status: string;
  readonly lineCount: number;
}

@Injectable()
export class AccountingJournalService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly budget: AccountingBudgetService
  ) {}

  /**
   * THE ONLY WAY TO POST from this service's side: a narrow pass-through to the authoritative writer.
   *
   * `businessDate` is deliberately meaningless for this arm — the writer uses the ENTRY's own `business_date`,
   * which is what the period gate is applied to. A caller cannot move a draft's date by posting it.
   */
  async post(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly idempotencyKey: string;
    readonly expectedUpdatedAt?: Date;
  }): Promise<PostingOutcome> {
    const actor = requireTenant(command.actor);
    try {
      // PHASE 8D / D8 (WP-09D) — the same single-transaction invariant WP-09C
      // proved for AP: the posted entry and every `EXPENSE_POSTING` settlement
      // commit or roll back as one Accounting fact. A budget refusal can never
      // leave a POSTED manual entry without its settlement decision.
      return await this.unitOfWork.run(async (h) => {
        const outcome = await this.writer.post(
          {
            actor: command.actor,
            bookId: command.bookId,
            businessDate: new Date(0),
            idempotencyKey: command.idempotencyKey,
            entry: {
              kind: 'existing',
              entryId: command.entryId,
              expectedUpdatedAt: command.expectedUpdatedAt,
            },
            lines: [],
          },
          h
        );
        for (const line of await this.repository.listEntryLines(
          h, actor.tenantId, command.bookId, outcome.entryId
        )) {
          await this.budget.settleExpenseJournalLine(h, actor.tenantId, {
            bookId: command.bookId,
            journalLineId: line.id,
            journalEntryId: outcome.entryId,
            accountIdentityId: line.accountIdentityId,
            periodId: line.periodId,
            amount: line.debit.toString(),
            actorUserId: actor.userId,
          });
        }
        return outcome;
      });
    } catch (error) {
      /**
       * RETRY OF A COMMITTED POST. The writer resolves the entry's context BEFORE it consults the
       * idempotency claim, so a retry of a posting that already committed reaches `ENTRY_ALREADY_POSTED`
       * rather than `resolveReplay`. The retry is still the idempotency protocol's own case: if THIS key
       * owns a posting result for THIS entry, the answer is that first outcome marked `replayed` — never a
       * second entry, and never a different command's result smuggled under a reused key.
       */
      if (
        !isAccountingPostingError(error) ||
        error.code !== ACCOUNTING_POSTING_ERROR.ENTRY_ALREADY_POSTED
      ) {
        throw error;
      }
      const actor = requireTenant(command.actor);
      return this.unitOfWork.run(async (handle) => {
        const result = await this.repository.findPostingResult(
          handle,
          actor.tenantId,
          command.bookId,
          command.idempotencyKey
        );
        if (!result || result.entryId !== command.entryId) {
          throw error;
        }
        const entry = await this.repository.findEntryForRead(
          handle,
          actor.tenantId,
          command.bookId,
          result.entryId
        );
        if (!entry) {
          throw error;
        }
        const lines = await this.repository.listEntryLines(
          handle,
          actor.tenantId,
          command.bookId,
          entry.id
        );
        return {
          entryId: entry.id,
          bookId: command.bookId,
          periodId: entry.periodId,
          journalId: entry.journalId,
          entryNumber: entry.entryNumber.toString(),
          entryType: entry.entryType,
          status: 'POSTED',
          idempotencyKey: command.idempotencyKey,
          replayed: true,
          lineCount: lines.length,
          projectedKeys: 0,
        };
      });
    }
  }

  /**
   * CREATE a draft: shape-validated lines, an allocated document number, and a period that covers the date.
   *
   * The lines are validated for SHAPE only. A draft may legitimately be unbalanced while a human is still typing
   * it, and the design's order puts the balance assertion at SUBMIT and again at POST — forcing balance at
   * creation would make the draft state unusable and would move an error the caller cannot yet fix to the moment
   * they start.
   */
  async createDraft(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly journalId: string;
    readonly businessDate: Date;
    readonly description?: string | null;
    readonly idempotencyKey: string;
    readonly lines: readonly PostingLineInput[];
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    return this.unitOfWork.run(async (handle) => {
      const book = await this.repository.findBook(handle, actor.tenantId, command.bookId);
      if (!book) {
        throw postingError(ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND, 'That book does not exist.', {});
      }
      const register = await this.repository.findJournalRegister(
        handle,
        actor.tenantId,
        command.bookId,
        command.journalId
      );
      if (!register) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'That journal register does not exist in this book.',
          {}
        );
      }
      const period = await this.repository.findPeriodForDate(
        handle,
        actor.tenantId,
        command.bookId,
        command.businessDate
      );
      if (!period) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'No fiscal period covers that business date.',
          {}
        );
      }
      const yearLabel = await this.repository.findFiscalYearLabel(
        handle,
        actor.tenantId,
        command.bookId,
        period.fiscalYearId
      );
      if (!yearLabel) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.NUMBER_ALLOCATION_FAILED,
          'The fiscal year of that period could not be read, so no document number can be allocated.',
          {}
        );
      }
      const lines = validateLines(command.lines);
      const entryNumber = await this.repository.allocateEntryNumber(
        handle,
        actor.tenantId,
        command.bookId,
        register.id,
        yearLabel
      );
      const entry = await this.repository.createEntry(handle, actor.tenantId, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        journalId: register.id,
        periodId: period.id,
        batchId: null,
        entryNumber,
        idempotencyKey: command.idempotencyKey,
        entryType: 'MANUAL',
        status: 'DRAFT',
        businessDate: command.businessDate,
        description: command.description ?? null,
        createdByUserId: actor.userId,
      });
      await this.repository.createEntryLines(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: entry.id,
        periodId: period.id,
        lines,
      });
      return {
        entryId: entry.id,
        bookId: command.bookId,
        periodId: period.id,
        journalId: register.id,
        entryNumber: entryNumber.toString(),
        status: 'DRAFT',
        lineCount: lines.length,
      };
    });
  }

  /**
   * EDIT a draft: the header and/or its lines, in one transaction, only while it is `DRAFT`.
   *
   * The entry row is LOCKED first, so a concurrent posting of the same entry and this edit serialise on one row
   * rather than interleaving a line replacement between the posting's read of the lines and its write of them. The
   * `updatedAt` predicate is `F-004`'s remedy: an edit built on a stale read is refused with
   * `ACCOUNTING_VERSION_CONFLICT` instead of silently overwriting another editor.
   */
  async updateDraft(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly expectedUpdatedAt?: Date;
    readonly description?: string | null;
    readonly lines?: readonly PostingLineInput[];
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    return this.unitOfWork.run(async (handle) => {
      const locked = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!locked) {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {});
      }
      if (locked.status !== 'DRAFT') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_EDITABLE,
          'Only a draft may be edited; a posted entry is corrected by a reversal.',
          { entryStatus: locked.status }
        );
      }
      if (command.lines) {
        await this.repository.replaceDraftLines(handle, {
          tenantId: actor.tenantId,
          bookId: command.bookId,
          entryId: locked.id,
          periodId: locked.periodId,
          lines: validateLines(command.lines),
        });
      }
      // A compare-and-set that KEEPS the status: `DRAFT → DRAFT` is still the state predicate that makes this
      // write unreachable from a posted row, and the version predicate is what makes it safe against a second
      // editor.
      const moved = await this.repository.transitionEntryStatus(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: locked.id,
        from: ['DRAFT'],
        to: 'DRAFT',
        expectedUpdatedAt: command.expectedUpdatedAt,
        data: command.description === undefined ? {} : { description: command.description },
      });
      if (moved !== 1) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The draft changed since it was read; re-read it and try again.',
          {}
        );
      }
      return this.view(handle, actor.tenantId, command.bookId, locked.id);
    });
  }

  /**
   * SUBMIT a draft: the balance assertion of the design's step 11, and nothing else.
   *
   * The account, dimension and currency validations are DELIBERATELY not repeated here: they are the posting gate,
   * and the design says so — "validated at submit AND re-validated at post; the second check is the one that
   * counts". A submit that refused an entry the post would accept (or worse, the reverse) would make the two gates
   * disagree, which is how a workflow starts lying about what it checked.
   */
  async submit(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly expectedUpdatedAt?: Date;
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    return this.unitOfWork.run(async (handle) => {
      const locked = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!locked) {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {});
      }
      if (locked.status !== 'DRAFT') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT,
          'Only a draft may be submitted.',
          { entryStatus: locked.status }
        );
      }
      const stored = await this.repository.listEntryLines(
        handle,
        actor.tenantId,
        command.bookId,
        locked.id
      );
      assertBalanced(validateLines(this.lineInputsOf(stored)));
      const moved = await this.repository.transitionEntryStatus(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: locked.id,
        from: ['DRAFT'],
        to: 'SUBMITTED',
        expectedUpdatedAt: command.expectedUpdatedAt,
      });
      if (moved !== 1) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The draft changed since it was read; re-read it and try again.',
          {}
        );
      }
      return this.view(handle, actor.tenantId, command.bookId, locked.id);
    });
  }
  /**
   * APPROVE a submitted entry — and the one refusal that makes separation of duties real (`SOD-01`).
   *
   * The preparer is the `createdByUserId` the row carries; an approver who is the preparer is refused with a
   * **403** before any write, and the database `CHECK` on `accounting_approval` makes the same rule unforgettable
   * for a path that never runs this code.
   */
  async approve(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly expectedUpdatedAt?: Date;
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    return this.unitOfWork.run(async (handle) => {
      const locked = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!locked) {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {});
      }
      if (locked.status !== 'SUBMITTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT,
          'Only a submitted entry may be approved.',
          { entryStatus: locked.status }
        );
      }
      if (locked.createdByUserId === actor.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The preparer of an entry cannot approve it.',
          {}
        );
      }
      const moved = await this.repository.transitionEntryStatus(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: locked.id,
        from: ['SUBMITTED'],
        to: 'APPROVED',
        expectedUpdatedAt: command.expectedUpdatedAt,
      });
      if (moved !== 1) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The entry changed since it was read; re-read it and try again.',
          {}
        );
      }
      return this.view(handle, actor.tenantId, command.bookId, locked.id);
    });
  }

  /**
   * VOID a non-posted entry, with a reason.
   *
   * A `POSTED` entry is NEVER voidable (`ACCOUNTING_POSTED_IMMUTABLE`): there is no unpost, because a system that
   * can unpost has a history that can be edited (`08` §4.2). The voided row KEEPS its document number, which is
   * what makes `CD-18`'s series gapless — every allocated number belongs to a row that exists, even when that row
   * was withdrawn before it posted.
   */
  async voidEntry(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
    readonly reason: string;
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    if (!command.reason || command.reason.trim().length === 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.REASON_REQUIRED, 'Voiding an entry must state why.', {});
    }
    return this.unitOfWork.run(async (handle) => {
      const locked = await this.repository.lockEntry(
        handle,
        actor.tenantId,
        command.bookId,
        command.entryId
      );
      if (!locked) {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {});
      }
      if (locked.status === 'POSTED' || locked.status === 'REVERSED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.POSTED_IMMUTABLE,
          'A posted entry is never voided; it is corrected by a reversal.',
          { entryStatus: locked.status }
        );
      }
      const moved = await this.repository.transitionEntryStatus(handle, {
        tenantId: actor.tenantId,
        bookId: command.bookId,
        entryId: locked.id,
        from: ['DRAFT', 'SUBMITTED', 'APPROVED'],
        to: 'VOID',
        data: { description: command.reason },
      });
      if (moved !== 1) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_EDITABLE,
          'The entry is no longer in a voidable state.',
          { entryStatus: locked.status }
        );
      }
      return this.view(handle, actor.tenantId, command.bookId, locked.id);
    });
  }

  /** READ one entry of one book of one tenant — the tenant and the book are predicates, not filters. */
  async readEntry(command: {
    readonly actor: AccountingActor;
    readonly bookId: string;
    readonly entryId: string;
  }): Promise<DraftEntryView> {
    const actor = requireTenant(command.actor);
    assertBookScope(actor, command.bookId);
    return this.unitOfWork.run((handle) =>
      this.view(handle, actor.tenantId, command.bookId, command.entryId)
    );
  }

  /** The shared read-back after a write: the row, or the not-found every absent and foreign id resolves to. */
  private async view(
    handle: Parameters<Parameters<AccountingUnitOfWork['run']>[0]>[0],
    tenantId: string,
    bookId: string,
    entryId: string
  ): Promise<DraftEntryView> {
    const entry = await this.repository.findEntryForRead(handle, tenantId, bookId, entryId);
    if (!entry) {
      throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, 'That entry does not exist.', {});
    }
    const lines = await this.repository.listEntryLines(handle, tenantId, bookId, entry.id);
    return {
      entryId: entry.id,
      bookId,
      periodId: entry.periodId,
      journalId: entry.journalId,
      entryNumber: entry.entryNumber.toString(),
      status: entry.status,
      lineCount: lines.length,
    };
  }

  /** The stored lines of an entry, shaped for the ONE validator (`validateLines`) every path shares. */
  private lineInputsOf(
    stored: readonly {
      readonly lineNo: number;
      readonly accountIdentityId: string;
      readonly debit: { toFixed(): string };
      readonly credit: { toFixed(): string };
      readonly currencyCode: string | null;
      readonly foreignAmount: { toFixed(): string } | null;
      readonly rate: { toFixed(): string } | null;
      readonly partyRef: string | null;
      readonly dimensions: readonly {
        readonly levelIdentityId: string;
        readonly valueId: string;
        readonly levelOrdinal: number;
      }[];
    }[]
  ): readonly PostingLineInput[] {
    return stored.map((line, index) => ({
      lineNo: line.lineNo || index + 1,
      accountIdentityId: line.accountIdentityId,
      debit: line.debit.toFixed(),
      credit: line.credit.toFixed(),
      currencyCode: line.currencyCode,
      foreignAmount: line.foreignAmount === null ? null : line.foreignAmount.toFixed(),
      rate: line.rate === null ? null : line.rate.toFixed(),
      partyRef: line.partyRef,
      dimensions: line.dimensions,
    }));
  }
}
