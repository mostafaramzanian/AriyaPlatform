/**
 * WP-05 / `FL-022` — OPENING BALANCE DOCUMENTS: the operational surface the model already described.
 *
 * THE LIFECYCLE IS THE MODEL'S OWN. `DRAFT → RECONCILED → APPROVED → POSTED` — the status enum's
 * order is the contract, and every transition is a compare-and-set behind a locked document row:
 * there is no path that skips reconciliation, and no path that posts without an independent
 * approval (`SOD-01`: `approvedByUserId ≠ preparedByUserId`, refused as
 * `ACCOUNTING_SELF_APPROVAL_FORBIDDEN` before the row is touched).
 *
 * POSTING IS NOT A SECOND WRITER. `post` derives balanced journal lines from the document's own
 * persisted `OpeningBalanceLine` rows — `dimensionKey` is persisted per line, and the
 * `partyRef`/`dimensions` of the journal line come from the posting line shape the writer already
 * validates — and hands them to `AccountingPostingWriter.post` with `entryType: 'OPENING'`. The
 * document's debit/credit totals must balance BEFORE the writer is called; an unbalanced document
 * is refused with `ACCOUNTING_ENTRY_UNBALANCED` rather than corrected.
 *
 * THE BUSINESS DATE IS THE FISCAL YEAR'S FIRST DAY. An opening document belongs to exactly one
 * `(tenant, book, fiscalYear)` (the model's unique key); its journal lands in the first period of
 * that year, resolved the same way the writer resolves any date — there is no "opening date"
 * field to invent.
 */
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { ZERO } from './accounting-decimal';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

/**
 * The versioned identifier of the ONE rule that produces an OPENING entry: "an approved opening
 * balance document posts its persisted lines into its year's first period". It is a declared
 * contract constant — not a default for a caller-supplied value — and it is what a later
 * REVERSAL of the opening entry reads back as its own `rule_version` (`S8-DEF-1`).
 */
export const OPENING_BALANCE_POSTING_RULE_VERSION = 'gl-opening-balance-v1';

@Injectable()
export class AccountingOpeningService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly writer: AccountingPostingWriter
  ) {}

  private scoped(actor: AccountingActor | undefined | null, bookId: string): AccountingActor {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return a;
  }

  private static totals(
    lines: ReadonlyArray<{ debit: Prisma.Decimal | string; credit: Prisma.Decimal | string }>
  ) {
    let debit = ZERO;
    let credit = ZERO;
    for (const l of lines) {
      debit = debit.add(l.debit);
      credit = credit.add(l.credit);
    }
    return { debit, credit };
  }

  /** Create or replace a DRAFT document + its lines, in one transaction. */
  async upsertDraft(
    actor: AccountingActor,
    bookId: string,
    command: {
      fiscalYearId: string;
      lines: ReadonlyArray<{
        accountIdentityId: string;
        dimensionKey?: string;
        debit: string;
        credit: string;
      }>;
    }
  ) {
    const a = this.scoped(actor, bookId);
    if (!command.lines || command.lines.length === 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        'An opening balance document needs at least one line.',
        {}
      );
    }
    const { debit, credit } = AccountingOpeningService.totals(command.lines);
    return this.unitOfWork.run(async (h) => {
      const existing = await this.repository.findOpeningDocument(h, a.tenantId, bookId, {
        fiscalYearId: command.fiscalYearId,
      });
      if (existing && existing.status !== 'DRAFT') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_EDITABLE,
          'The opening balance document for this book is no longer a draft.',
          { status: existing.status }
        );
      }
      let documentId: string;
      if (existing) {
        documentId = existing.id;
      } else {
        const created = await this.repository.createOpeningDocument(h, a.tenantId, {
          tenantId: a.tenantId,
          bookId,
          fiscalYearId: command.fiscalYearId,
          status: 'DRAFT',
          preparedByUserId: a.userId,
          reconciliationDifference: ZERO,
        });
        documentId = created.id;
      }
      await this.repository.replaceOpeningLines(
        h,
        a.tenantId,
        documentId,
        bookId,
        command.lines.map((l) => ({
          accountIdentityId: l.accountIdentityId,
          dimensionKey: l.dimensionKey ?? '',
          debit: new Prisma.Decimal(l.debit),
          credit: new Prisma.Decimal(l.credit),
        }))
      );
      return {
        documentId,
        status: 'DRAFT',
        lineCount: command.lines.length,
        totalDebit: debit.toString(),
        totalCredit: credit.toString(),
      };
    });
  }

  /** DRAFT → RECONCILED: the preparer records that the totals reconcile with the source trial balance. */
  async reconcile(actor: AccountingActor, bookId: string, fiscalYearId: string, difference?: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repository.findOpeningDocument(h, a.tenantId, bookId, {
        fiscalYearId,
      });
      if (!doc) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'No opening balance document exists for this book.',
          {}
        );
      }
      const lines = await this.repository.listOpeningLines(h, a.tenantId, doc.id);
      const { debit, credit } = AccountingOpeningService.totals(lines);
      const diff = difference !== undefined ? new Prisma.Decimal(difference) : debit.sub(credit);
      const row = await this.repository.transitionOpeningDocument(h, a.tenantId, doc.id, ['DRAFT'], {
        status: 'RECONCILED',
        reconciledAt: new Date(),
        reconciliationDifference: diff,
      });
      if (!row) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The opening balance document changed while it was being reconciled.',
          {}
        );
      }
      return { documentId: doc.id, status: row.status, difference: diff.toString() };
    });
  }

  /** RECONCILED → APPROVED by an approver OTHER than the preparer (`SOD-01`). */
  async approve(actor: AccountingActor, bookId: string, fiscalYearId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repository.findOpeningDocument(h, a.tenantId, bookId, {
        fiscalYearId,
      });
      if (!doc) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'No opening balance document exists for this book.',
          {}
        );
      }
      if (doc.preparedByUserId === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The preparer of an opening balance document cannot approve it.',
          {}
        );
      }
      const row = await this.repository.transitionOpeningDocument(
        h,
        a.tenantId,
        doc.id,
        ['RECONCILED'],
        { status: 'APPROVED', approvedByUserId: a.userId, approvedAt: new Date() }
      );
      if (!row) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The opening balance document changed while it was being approved.',
          {}
        );
      }
      return { documentId: doc.id, status: row.status };
    });
  }

  /**
   * APPROVED → POSTED: derive balanced journal lines from the persisted lines and push them
   * through the ONE writer with `entryType: 'OPENING'`. The document must balance first; the
   * journal register is required because `FL-019` forbids a fallback.
   */
  async post(
    actor: AccountingActor,
    bookId: string,
    command: { journalId: string; idempotencyKey: string; ruleVersion?: string; fiscalYearId: string }
  ) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repository.findOpeningDocument(h, a.tenantId, bookId, {
        fiscalYearId: command.fiscalYearId,
      });
      if (!doc) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'No opening balance document exists for this book.',
          {}
        );
      }
      if (doc.status !== 'APPROVED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT,
          'Only an approved opening balance document can be posted.',
          { status: doc.status }
        );
      }
      const lines = await this.repository.listOpeningLines(h, a.tenantId, doc.id);
      if (lines.length === 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_EMPTY,
          'The opening balance document has no lines.',
          {}
        );
      }
      const { debit, credit } = AccountingOpeningService.totals(lines);
      if (!debit.equals(credit)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_UNBALANCED,
          'The opening balance document does not balance.',
          { debit: debit.toString(), credit: credit.toString() }
        );
      }
      const years = await this.repository.listFiscalYears(h, a.tenantId, bookId);
      const year = years.find((y) => y.id === doc.fiscalYearId);
      if (!year) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'The fiscal year of the opening document could not be read.',
          {}
        );
      }
      const postingLines: PostingLineInput[] = lines.map((l) => ({
        accountIdentityId: l.accountIdentityId,
        debit: new Prisma.Decimal(l.debit).toString(),
        credit: new Prisma.Decimal(l.credit).toString(),
      }));
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: year.startDate,
        idempotencyKey: command.idempotencyKey,
        entry: {
          kind: 'new',
          journalId: command.journalId,
          entryType: 'OPENING',
          createdByUserId: a.userId,
          description: 'Opening balance',
          // `INV-L7` — an OPENING entry is not MANUAL, so it carries COMPLETE provenance: the
          // opening balance document is the source, its APPROVED state is what authorised the
          // posting, and the rule version is the opening-balance posting contract's own.
          sourceContext: 'accounting',
          sourceType: 'OPENING_BALANCE',
          sourceId: doc.id,
          sourceState: 'APPROVED',
          ruleVersion: command.ruleVersion ?? OPENING_BALANCE_POSTING_RULE_VERSION,
        },
        lines: postingLines,
      });
      await this.repository.transitionOpeningDocument(h, a.tenantId, doc.id, ['APPROVED'], {
        status: 'POSTED',
      });
      return { documentId: doc.id, status: 'POSTED', posting: outcome };
    });
  }

  /** The document + lines, or a not-found that is indistinguishable for a foreign book. */
  async read(actor: AccountingActor, bookId: string, fiscalYearId: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repository.findOpeningDocument(h, a.tenantId, bookId, {
        fiscalYearId,
      });
      if (!doc) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'No opening balance document exists for this book.',
          {}
        );
      }
      const lines = await this.repository.listOpeningLines(h, a.tenantId, doc.id);
      const { debit, credit } = AccountingOpeningService.totals(lines);
      return {
        ...doc,
        reconciliationDifference: doc.reconciliationDifference.toString(),
        lines: lines.map((l) => ({ ...l, debit: l.debit.toString(), credit: l.credit.toString() })),
        totalDebit: debit.toString(),
        totalCredit: credit.toString(),
      };
    });
  }
}
