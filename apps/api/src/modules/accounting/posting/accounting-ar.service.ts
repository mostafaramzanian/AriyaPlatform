/**
 * WP-05 STEP C — ACCOUNTS RECEIVABLE LIFECYCLE (`FL-027`, `FL-028`, `03` A11,
 * `AC-INT-12`: v1 AR documents originate inside Accounting — no upstream Sales
 * invoice exists to feed them).
 *
 * THE TWO TRANSACTIONS are the AP pair verbatim: the deterministic key
 * `ar:<kind>:<docId>:posted:v1` lands on the APPROVED document BEFORE the writer
 * call, the writer commits the balanced SYSTEM entry, and a second transaction
 * finalizes the document under its own lock. `reconcilePostingStates` is the
 * same-database recovery sweep.
 *
 * POSTING DIRECTION (receivable, the mirror of payable):
 *   invoice → debit the customer's receivable CONTROL account (with `party:<id>`
 *             ref); credit each revenue/tax line. Register `SALES`.
 *   receipt → debit the counter (cash/bank) account; credit the control account
 *             for the FULL receipt amount. Register `CASH` for method CASH,
 *             else `BANK`. Fail-closed `JOURNAL_NOT_FOUND`, never a fallback.
 *
 * UNAPPLIED RECEIPTS (`AC-AR-02`): a receipt's remainder `amount − Σallocations`
 * is the customer advance — derived, never stored, listed by
 * `listUnappliedReceipts`. `applyReceiptAllocation` assigns part of a POSTED
 * receipt's remainder to a posted invoice under per-invoice locks; the GL entry
 * is untouched (it already settled the full amount) — allocation is a
 * subledger fact, not a second posting.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import {
  AccountingArRepository,
  ArInvoiceRow,
  ArReceiptRow,
} from './accounting-ar.repository';
import { AccountingApRepository, PartyRow } from './accounting-ap.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import {
  ACCOUNTING_POSTING_ERROR,
  AccountingPostingErrorCode,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { partyRefOf } from './accounting-party.service';
import { ZERO } from './accounting-decimal';
import { AccountingTaxService } from './accounting-tax.service';
import { AccountingTaxRepository } from './accounting-tax.repository';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const KEY = (kind: 'ar-invoice' | 'ar-receipt', id: string): string =>
  `ar:${kind}:${id}:posted:v1`;

export interface ArInvoiceLineInput {
  readonly accountIdentityId: string;
  readonly description?: string | null;
  readonly amount: string;
  readonly quantity?: string | null;
  readonly unitPrice?: string | null;
  readonly taxCode?: string | null;
  readonly dimensions?: readonly {
    readonly levelIdentityId: string;
    readonly valueId: string;
    readonly levelOrdinal: number;
  }[];
}

export interface ArInvoiceInput {
  readonly partyId: string;
  readonly invoiceNumber: string;
  readonly customerRef?: string | null;
  readonly businessDate: string;
  readonly dueDate?: string | null;
  readonly currencyCode: string;
  readonly pricesIncludeTax?: boolean;
  readonly lines: readonly ArInvoiceLineInput[];
}

export interface ArReceiptInput {
  readonly partyId: string;
  readonly method: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
  readonly businessDate: string;
  readonly amount: string;
  readonly currencyCode: string;
  readonly counterAccountIdentityId: string;
  readonly reference?: string | null;
  readonly allocations?: readonly { readonly invoiceId: string; readonly amount: string }[];
}

@Injectable()
export class AccountingArService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly ar: AccountingArRepository,
    private readonly ap: AccountingApRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService,
    private readonly tax: AccountingTaxService,
    private readonly taxRepo: AccountingTaxRepository
  ) {}

  // =============================================================== invoices

  async createInvoice(
    actor: AccountingActor,
    bookId: string,
    input: ArInvoiceInput
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.lines.length) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AR_INVOICE_INVALID,
        'A customer invoice must carry at least one line.',
        {}
      );
    }
    let total = ZERO;
    input.lines.forEach((line, index) => {
      const amount = new Prisma.Decimal(line.amount);
      if (amount.comparedTo(ZERO) <= 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_INVALID,
          'Every invoice line must carry a positive amount.',
          { lineNo: index + 1 }
        );
      }
      total = total.plus(amount);
    });
    return this.unitOfWork.run(async (h) => {
      const party = await this.requireActiveParty(h, a.tenantId, bookId, input.partyId, 'CUSTOMER');
      return this.ar.createInvoice(
        h,
        a.tenantId,
        {
          tenantId: a.tenantId,
          bookId,
          partyId: party.id,
          invoiceNumber: input.invoiceNumber,
          customerRef: input.customerRef ?? null,
          businessDate: new Date(input.businessDate),
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          currencyCode: input.currencyCode,
          pricesIncludeTax: input.pricesIncludeTax ?? false,
          status: 'DRAFT',
          totalAmount: total,
          partyNameSnapshot: party.name,
          partyRefSnapshot: partyRefOf(party.id),
          createdByUserId: a.userId,
        },
        input.lines.map((line, index) => ({
          lineNo: index + 1,
          accountIdentityId: line.accountIdentityId,
          description: line.description ?? null,
          amount: new Prisma.Decimal(line.amount),
          quantity: line.quantity ? new Prisma.Decimal(line.quantity) : null,
          unitPrice: line.unitPrice ? new Prisma.Decimal(line.unitPrice) : null,
          taxCode: line.taxCode ?? null,
          dimensions: line.dimensions ? (line.dimensions as unknown as Prisma.JsonArray) : Prisma.JsonNull,
        }))
      );
    });
  }

  async submitInvoice(actor: AccountingActor, bookId: string, invoiceId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const invoice = await this.requireInvoice(h, a.tenantId, bookId, invoiceId);
      this.assertState(invoice.status, ['DRAFT'], 'submit', ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
      // P7 — the OUTPUT-side tax snapshot, same submit-time rule as AP.
      const lines = await this.ar.invoiceLines(h, a.tenantId, invoiceId);
      const { rows, policyVersionId } = await this.tax.computeLineTaxes(
        h, a.tenantId, bookId, invoice.businessDate, 'OUTPUT',
        invoice.pricesIncludeTax,
        lines.map((l) => ({ lineId: l.id, taxCode: l.taxCode, amount: l.amount }))
      );
      await this.taxRepo.clearArLineTaxes(h, a.tenantId, invoiceId);
      await this.taxRepo.writeArLineTaxes(
        h, a.tenantId,
        rows.map((r) => ({
          invoiceId, lineId: r.lineId, taxCode: r.taxCode, kind: r.kind,
          rateApplied: r.rateApplied, baseAmount: r.baseAmount, taxAmount: r.taxAmount,
          pricesInclusive: invoice.pricesIncludeTax, recoverable: r.recoverable,
          accountIdentityId: r.accountIdentityId, withholdingAccountId: r.withholdingAccountId,
          reportingClass: r.reportingClass, policyVersionId: policyVersionId as string,
        }))
      );
      const taxTotal = rows.reduce((acc, r) => acc.plus(r.taxAmount), ZERO);
      const ok = await this.ar.transitionInvoice(h, a.tenantId, invoiceId, ['DRAFT'], {
        status: 'SUBMITTED',
        taxTotal,
      });
      if (!ok) this.throwState('submit', invoiceId, ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
    });
  }

  /** Maker-checker (`SOD-01`): the approver is THIS actor and cannot be the creator. */
  async approveInvoice(
    actor: AccountingActor,
    bookId: string,
    invoiceId: string,
    reason: string | null
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const invoice = await this.requireInvoice(h, a.tenantId, bookId, invoiceId);
      this.assertState(invoice.status, ['SUBMITTED'], 'approve', ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
      if (invoice.createdByUserId === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a customer invoice cannot be its creator.',
          { invoiceId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'AR_INVOICE',
        invoiceId,
        invoice.createdByUserId,
        reason
      );
      const ok = await this.ar.transitionInvoice(h, a.tenantId, invoiceId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      if (!ok) this.throwState('approve', invoiceId, ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
    });
  }

  async voidInvoice(actor: AccountingActor, bookId: string, invoiceId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const invoice = await this.requireInvoice(h, a.tenantId, bookId, invoiceId);
      this.assertState(invoice.status, ['DRAFT', 'SUBMITTED'], 'void', ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
      const ok = await this.ar.transitionInvoice(
        h,
        a.tenantId,
        invoiceId,
        ['DRAFT', 'SUBMITTED'],
        { status: 'VOID' }
      );
      if (!ok) this.throwState('void', invoiceId, ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
    });
  }

  /**
   * APPROVED → POSTED through the sole writer. The entry is a `SYSTEM` entry in the
   * book's `SALES` register: the customer's control account debits the total with
   * `party:<id>` ref; revenue/tax lines credit.
   */
  async postInvoice(actor: AccountingActor, bookId: string, invoiceId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = KEY('ar-invoice', invoiceId);

    const settled = await this.unitOfWork.run(async (h) => {
      const invoice = await this.ar.findInvoiceWithLines(h, a.tenantId, bookId, invoiceId);
      if (!invoice) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_NOT_FOUND,
          'That customer invoice does not exist.',
          { invoiceId }
        );
      }
      if (invoice.status === 'POSTED' && invoice.idempotencyKey === key) {
        return null;
      }
      this.assertState(invoice.status, ['APPROVED'], 'post', ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
      const journal = await this.ar.findJournalByCode(h, a.tenantId, bookId, 'SALES');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no SALES register; customer invoices cannot post.',
          {}
        );
      }
      const claimed = await this.ar.transitionInvoice(
        h,
        a.tenantId,
        invoiceId,
        ['APPROVED'],
        { idempotencyKey: key, journalId: journal.id, postedByUserId: a.userId }
      );
      if (!claimed) this.throwState('post', invoiceId, ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID);
      const party = await this.requireParty(h, a.tenantId, bookId, invoice.partyId);
      return {
        party,
        lines: invoice.lines,
        journalId: journal.id,
        businessDate: invoice.businessDate,
      } as const;
    });
    if (!settled) return;

    // P7 — the OUTPUT journal derives from the stored tax snapshots.
    const taxRows = await this.unitOfWork.run((h) =>
      this.taxRepo.arLineTaxes(h, a.tenantId, invoiceId)
    );
    const shape = this.tax.shapePosting(
      'OUTPUT',
      settled.lines.map((l) => ({ lineId: l.id, accountIdentityId: l.accountIdentityId, amount: l.amount })),
      taxRows.map((t) => ({ ...t, lineId: t.lineId }))
    );
    let lineNo = 0;
    const postingLines: PostingLineInput[] = [
      {
        accountIdentityId: settled.party.controlAccountIdentityId,
        debit: shape.controlAmount.toFixed(),
        credit: '0',
        lineNo: ++lineNo,
        partyRef: partyRefOf(settled.party.id),
      },
      ...settled.lines.map((line) => ({
        accountIdentityId: line.accountIdentityId,
        debit: '0',
        credit: (shape.lineAmounts.get(line.id) ?? line.amount).toFixed(),
        lineNo: ++lineNo,
        dimensions: Array.isArray(line.dimensions)
          ? (line.dimensions as unknown as PostingLineInput['dimensions'])
          : undefined,
      })),
      ...shape.taxLines.map((t) => ({
        accountIdentityId: t.accountIdentityId,
        debit: t.debit.toFixed(),
        credit: t.credit.toFixed(),
        lineNo: ++lineNo,
      })),
    ];

    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: settled.businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId: settled.journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `AR invoice ${invoiceId}`,
          sourceContext: 'AR',
          sourceType: 'AR_INVOICE',
          sourceId: invoiceId,
          sourceState: 'POSTED',
          ruleVersion: 'ar-invoice-v1',
        },
        lines: postingLines,
      });

      await this.unitOfWork.run(async (h) => {
        const locked = await this.ar.lockInvoice(h, a.tenantId, bookId, invoiceId);
        if (!locked || locked.status !== 'APPROVED') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID,
            'The invoice changed state while posting; the idempotency key preserves the entry.',
            { invoiceId }
          );
        }
        await this.ar.transitionInvoice(h, a.tenantId, invoiceId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
      });
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.ar.transitionInvoice(h, a.tenantId, invoiceId, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  // =============================================================== receipts

  async createReceipt(
    actor: AccountingActor,
    bookId: string,
    input: ArReceiptInput
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AR_INVOICE_INVALID,
        'A receipt must carry a positive amount.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const party = await this.requireActiveParty(h, a.tenantId, bookId, input.partyId, 'CUSTOMER');
      const allocations = input.allocations ?? [];
      let allocated = ZERO;
      for (const allocation of allocations) {
        const value = new Prisma.Decimal(allocation.amount);
        if (value.comparedTo(ZERO) <= 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
            'An allocation must carry a positive amount.',
            {}
          );
        }
        allocated = allocated.plus(value);
        const invoice = await this.requireInvoice(h, a.tenantId, bookId, allocation.invoiceId);
        if (invoice.partyId !== party.id) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
            'An allocation may only name an invoice of this customer.',
            { invoiceId: allocation.invoiceId }
          );
        }
        if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID,
            'Allocations may only name a posted invoice.',
            { invoiceId: allocation.invoiceId }
          );
        }
        const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
        if (value.comparedTo(outstanding) > 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
            'An allocation exceeds the invoice’s outstanding amount.',
            { invoiceId: invoice.id }
          );
        }
      }
      if (allocated.comparedTo(amount) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_TOTAL_MISMATCH,
          'A receipt’s allocations cannot exceed its amount.',
          {}
        );
      }
      // The remainder (amount − Σallocations), if positive, is the unapplied
      // receipt / customer advance — derived and trackable (AC-AR-02).
      return this.ar.createReceipt(
        h,
        a.tenantId,
        {
          tenantId: a.tenantId,
          bookId,
          partyId: party.id,
          method: input.method,
          businessDate: new Date(input.businessDate),
          amount,
          currencyCode: input.currencyCode,
          counterAccountIdentityId: input.counterAccountIdentityId,
          reference: input.reference ?? null,
          status: 'DRAFT',
          partyNameSnapshot: party.name,
          partyRefSnapshot: partyRefOf(party.id),
          createdByUserId: a.userId,
        },
        allocations
      );
    });
  }

  async submitReceipt(actor: AccountingActor, bookId: string, receiptId: string): Promise<void> {
    await this.transitionReceipt(actor, bookId, receiptId, ['DRAFT'], { status: 'SUBMITTED' }, 'submit');
  }

  async approveReceipt(
    actor: AccountingActor,
    bookId: string,
    receiptId: string,
    reason: string | null
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const receipt = await this.requireReceipt(h, a.tenantId, bookId, receiptId);
      this.assertState(receipt.status, ['SUBMITTED'], 'approve', ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
      if (receipt.createdByUserId === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a receipt cannot be its creator.',
          { receiptId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'AR_RECEIPT',
        receiptId,
        receipt.createdByUserId,
        reason
      );
      const ok = await this.ar.transitionReceipt(h, a.tenantId, receiptId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      if (!ok) this.throwState('approve', receiptId, ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
    });
  }

  async voidReceipt(actor: AccountingActor, bookId: string, receiptId: string): Promise<void> {
    await this.transitionReceipt(actor, bookId, receiptId, ['DRAFT', 'SUBMITTED'], { status: 'VOID' }, 'void');
  }

  /**
   * APPROVED → POSTED. The entry debits the counter (cash/bank) account and
   * credits the receivable control for the FULL amount — allocated or advance.
   * Allocations are re-validated under per-invoice locks BEFORE the receipt
   * flips to POSTED, then each invoice derives PAID/PARTIALLY_PAID.
   */
  async postReceipt(actor: AccountingActor, bookId: string, receiptId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = KEY('ar-receipt', receiptId);

    const settled = await this.unitOfWork.run(async (h) => {
      const receipt = await this.requireReceipt(h, a.tenantId, bookId, receiptId);
      if (receipt.status === 'POSTED' && receipt.idempotencyKey === key) {
        return { already: true } as const;
      }
      this.assertState(receipt.status, ['APPROVED'], 'post', ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
      const journalCode = receipt.method === 'CASH' ? 'CASH' : 'BANK';
      const journal = await this.ar.findJournalByCode(h, a.tenantId, bookId, journalCode);
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          `This book has no ${journalCode} register; this receipt method cannot post.`,
          {}
        );
      }
      const claimed = await this.ar.transitionReceipt(
        h,
        a.tenantId,
        receiptId,
        ['APPROVED'],
        { idempotencyKey: key, journalId: journal.id, postedByUserId: a.userId }
      );
      if (!claimed) this.throwState('post', receiptId, ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
      const party = await this.requireParty(h, a.tenantId, bookId, receipt.partyId);
      const allocations = await this.ar.listReceiptAllocations(h, a.tenantId, receiptId);
      return { receipt, party, allocations, journalId: journal.id } as const;
    });

    if ('already' in settled) return;
    const { receipt, party, allocations, journalId } = settled;

    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: receipt.businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `AR receipt ${receiptId}`,
          sourceContext: 'AR',
          sourceType: 'AR_RECEIPT',
          sourceId: receiptId,
          sourceState: 'POSTED',
          ruleVersion: 'ar-receipt-v1',
        },
        lines: [
          {
            accountIdentityId: receipt.counterAccountIdentityId,
            debit: receipt.amount.toFixed(),
            credit: '0',
            lineNo: 1,
          },
          {
            accountIdentityId: party.controlAccountIdentityId,
            debit: '0',
            credit: receipt.amount.toFixed(),
            lineNo: 2,
            partyRef: partyRefOf(party.id),
          },
        ],
      });

      await this.unitOfWork.run(async (h) => {
        const lockedInvoices: ArInvoiceRow[] = [];
        for (const allocation of allocations) {
          const invoice = await this.ar.lockInvoice(h, a.tenantId, bookId, allocation.invoiceId);
          if (!invoice) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AR_INVOICE_NOT_FOUND,
              'An allocated invoice no longer resolves.',
              { invoiceId: allocation.invoiceId }
            );
          }
          if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID,
              'An allocation names an invoice that is no longer posted.',
              { invoiceId: invoice.id }
            );
          }
          const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
          if (allocation.amount.comparedTo(outstanding) > 0) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
              'An allocation exceeds the invoice’s outstanding amount.',
              { invoiceId: invoice.id }
            );
          }
          lockedInvoices.push(invoice);
        }
        const posted = await this.ar.transitionReceipt(h, a.tenantId, receiptId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
        if (!posted) this.throwState('post', receiptId, ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
        for (const invoice of lockedInvoices) {
          const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
          const next = outstanding.comparedTo(ZERO) === 0 ? 'PAID' : 'PARTIALLY_PAID';
          await this.ar.transitionInvoice(h, a.tenantId, invoice.id, ['POSTED', 'PARTIALLY_PAID'], {
            status: next,
          });
        }
      });
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.ar.transitionReceipt(h, a.tenantId, receiptId, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  /**
   * `AC-AR-02` — apply part of a POSTED receipt's unapplied remainder to a posted
   * invoice of the same party. Subledger-only: no journal row, no entry — the
   * GL fact already settled when the receipt posted.
   */
  async applyReceiptAllocation(
    actor: AccountingActor,
    bookId: string,
    receiptId: string,
    invoiceId: string,
    amount: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const value = new Prisma.Decimal(amount);
    if (value.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
        'An allocation must carry a positive amount.',
        {}
      );
    }
    await this.unitOfWork.run(async (h) => {
      const receipt = await this.ar.lockReceipt(h, a.tenantId, bookId, receiptId);
      if (!receipt) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_RECEIPT_NOT_FOUND,
          'That receipt does not exist.',
          { receiptId }
        );
      }
      if (receipt.status !== 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID,
          'Only a posted receipt can surrender its unapplied remainder.',
          { receiptId }
        );
      }
      const invoice = await this.ar.lockInvoice(h, a.tenantId, bookId, invoiceId);
      if (!invoice) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_NOT_FOUND,
          'That invoice does not exist.',
          { invoiceId }
        );
      }
      if (invoice.partyId !== receipt.partyId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
          'An allocation may only name an invoice of this customer.',
          { invoiceId }
        );
      }
      if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_STATE_INVALID,
          'Allocations may only name a posted invoice.',
          { invoiceId }
        );
      }
      const unapplied = await this.ar.receiptUnapplied(h, a.tenantId, receiptId);
      if (value.comparedTo(unapplied) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
          'The allocation exceeds the receipt’s unapplied remainder.',
          { receiptId }
        );
      }
      const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
      if (value.comparedTo(outstanding) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_ALLOCATION_EXCEEDS,
          'The allocation exceeds the invoice’s outstanding amount.',
          { invoiceId }
        );
      }
      await this.ar.addAllocation(h, a.tenantId, receiptId, invoiceId, value);
      const after = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
      const next = after.comparedTo(ZERO) === 0 ? 'PAID' : 'PARTIALLY_PAID';
      await this.ar.transitionInvoice(h, a.tenantId, invoice.id, ['POSTED', 'PARTIALLY_PAID'], {
        status: next,
      });
    });
  }

  /** `FL-028` recovery — same-database sweep, the AP pair verbatim. */
  async reconcilePostingStates(
    actor: AccountingActor,
    bookId: string
  ): Promise<{ invoicesFinalized: number; receiptsFinalized: number }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    let invoicesFinalized = 0;
    let receiptsFinalized = 0;
    await this.unitOfWork.run(async (h) => {
      for (const invoice of await this.ar.listApprovedInvoicesWithKey(h, a.tenantId, bookId)) {
        const result = await this.repository.findPostingResult(
          h,
          a.tenantId,
          bookId,
          invoice.idempotencyKey as string
        );
        if (result?.status !== 'ACCEPTED' || !result.entryId) continue;
        const ok = await this.ar.transitionInvoice(h, a.tenantId, invoice.id, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: result.entryId,
        });
        if (ok) invoicesFinalized++;
      }
      for (const receipt of await this.ar.listApprovedReceiptsWithKey(h, a.tenantId, bookId)) {
        const result = await this.repository.findPostingResult(
          h,
          a.tenantId,
          bookId,
          receipt.idempotencyKey as string
        );
        if (result?.status !== 'ACCEPTED' || !result.entryId) continue;
        const ok = await this.ar.transitionReceipt(h, a.tenantId, receipt.id, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: result.entryId,
        });
        if (ok) receiptsFinalized++;
      }
    });
    return { invoicesFinalized, receiptsFinalized };
  }

  // =============================================================== internals

  private async transitionReceipt(
    actor: AccountingActor,
    bookId: string,
    receiptId: string,
    from: readonly string[],
    data: Prisma.ArReceiptUncheckedUpdateInput,
    action: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const receipt = await this.requireReceipt(h, a.tenantId, bookId, receiptId);
      this.assertState(receipt.status, from, action, ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
      const ok = await this.ar.transitionReceipt(h, a.tenantId, receiptId, from, data);
      if (!ok) this.throwState(action, receiptId, ACCOUNTING_POSTING_ERROR.AR_RECEIPT_STATE_INVALID);
    });
  }

  private async requireParty(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId: string
  ): Promise<PartyRow> {
    const party = await this.ar.findParty(h, tenantId, bookId, partyId);
    if (!party) {
      throw postingError(ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND, 'That party does not exist.', {
        partyId,
      });
    }
    return party;
  }

  private async requireActiveParty(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId: string,
    kind: 'CUSTOMER' | 'SUPPLIER'
  ): Promise<PartyRow> {
    const party = await this.requireParty(h, tenantId, bookId, partyId);
    if (party.kind !== kind) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PARTY_NOT_ACTIVE,
        `A receivable document requires a ${kind} party.`,
        { partyId }
      );
    }
    if (party.status !== 'ACTIVE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.PARTY_NOT_ACTIVE,
        'A document cannot be raised against an inactive party.',
        { partyId }
      );
    }
    return party;
  }

  private async requireInvoice(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ): Promise<ArInvoiceRow> {
    const invoice = await this.ar.findInvoice(h, tenantId, bookId, invoiceId);
    if (!invoice) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AR_INVOICE_NOT_FOUND,
        'That customer invoice does not exist.',
        { invoiceId }
      );
    }
    return invoice;
  }

  private async requireReceipt(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptId: string
  ): Promise<ArReceiptRow> {
    const receipt = await this.ar.findReceipt(h, tenantId, bookId, receiptId);
    if (!receipt) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AR_RECEIPT_NOT_FOUND,
        'That customer receipt does not exist.',
        { receiptId }
      );
    }
    return receipt;
  }

  private assertState(
    status: string,
    allowed: readonly string[],
    action: string,
    code: AccountingPostingErrorCode
  ): void {
    if (!allowed.includes(status)) {
      throw postingError(code, `Cannot ${action} a document in state ${status}.`, { status });
    }
  }

  private throwState(action: string, id: string, code: AccountingPostingErrorCode): never {
    throw postingError(code, `Cannot ${action}: the document changed state concurrently.`, { id });
  }
}
