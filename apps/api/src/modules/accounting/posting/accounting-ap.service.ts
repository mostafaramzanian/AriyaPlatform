/**
 * WP-05 STEP B — ACCOUNTS PAYABLE LIFECYCLE (`FL-024`, `FL-025`, `03` A10).
 *
 * THE TWO TRANSACTIONS, STATED SO THEY ARE NOT MISTAKEN FOR ONE. A posting crosses
 * two commits and the seam is recoverable by construction:
 *
 *   tx-1  the idempotency key `ap:<kind>:<docId>:posted:v1` is written to the
 *         APPROVED document — BEFORE the writer call, so a crash between the two
 *         leaves a durable pair (`doc APPROVED + key` ↔ `posting_result ACCEPTED`).
 *   writer  `AccountingPostingWriter.post` — the sole pipeline. It commits the
 *           balanced `SYSTEM` entry, its result row and the projection increment.
 *   tx-2  the document is locked `FOR UPDATE`, asserted still `APPROVED`, and moved
 *           to `POSTED` with `posted_entry_id`. For a payment, the SAME transaction
 *           writes nothing new (allocations exist since draft) — it validates each
 *           allocation under a per-invoice lock (`INV-29`) and derives the invoice's
 *           `PAID`/`PARTIALLY_PAID` state.
 *
 * `reconcilePostingStates` is the in-database answer to WP-04's relay: an APPROVED
 * document whose key holds an ACCEPTED result is finalized. There is no second
 * database to relay across, so the durable intent IS `accounting_posting_result`.
 *
 * REGISTERS BY CODE, NEVER BY FALLBACK: invoice → `PURCHASES`; payment → `CASH`
 * for method `CASH`, else `BANK`. A book without the register is refused
 * `JOURNAL_NOT_FOUND` — no tenant-level or other-book fallback.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import {
  AccountingApRepository,
  ApInvoiceRow,
  ApPaymentRow,
  PartyRow,
} from './accounting-ap.repository';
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
import { AccountingTaxService, type ComputedLineTax } from './accounting-tax.service';
import { AccountingBudgetService } from './accounting-budget.service';
import { AccountingTaxRepository } from './accounting-tax.repository';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const KEY = (kind: 'ap-invoice' | 'ap-payment', id: string): string =>
  `ap:${kind}:${id}:posted:v1`;

export interface ApInvoiceLineInput {
  readonly accountIdentityId: string;
  readonly purchaseLineId?: string | null;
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

export interface ApInvoiceInput {
  readonly partyId: string;
  readonly invoiceNumber: string;
  readonly supplierRef?: string | null;
  readonly businessDate: string;
  readonly dueDate?: string | null;
  readonly currencyCode: string;
  readonly pricesIncludeTax?: boolean;
  readonly lines: readonly ApInvoiceLineInput[];
}

export interface ApPaymentInput {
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
export class AccountingApService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly ap: AccountingApRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService,
    private readonly tax: AccountingTaxService,
    private readonly taxRepo: AccountingTaxRepository,
    private readonly budget: AccountingBudgetService
  ) {}

  // =============================================================== invoices

  async createInvoice(
    actor: AccountingActor,
    bookId: string,
    input: ApInvoiceInput
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.lines.length) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_INVOICE_INVALID,
        'A supplier invoice must carry at least one line.',
        {}
      );
    }
    let total = ZERO;
    input.lines.forEach((line, index) => {
      const amount = new Prisma.Decimal(line.amount);
      if (amount.comparedTo(ZERO) <= 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_INVOICE_INVALID,
          'Every invoice line must carry a positive amount.',
          { lineNo: index + 1 }
        );
      }
      total = total.plus(amount);
    });
    return this.unitOfWork.run(async (h) => {
      const party = await this.requireActiveParty(h, a.tenantId, bookId, input.partyId);
      return this.ap.createInvoice(
        h,
        a.tenantId,
        {
          tenantId: a.tenantId,
          bookId,
          partyId: party.id,
          invoiceNumber: input.invoiceNumber,
          supplierRef: input.supplierRef ?? null,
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
          purchaseLineId: line.purchaseLineId ?? null,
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
      this.assertState(invoice.status, ['DRAFT'], 'submit', ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
      // P7 — the tax snapshot is part of the submit fact: computed from the
      // governing published policy, persisted before the transition commits,
      // and immutable from here on (posting reads THIS set, never recomputes).
      const lines = await this.ap.invoiceLines(h, a.tenantId, invoiceId);
      const { rows, policyVersionId } = await this.tax.computeLineTaxes(
        h, a.tenantId, bookId, invoice.businessDate, 'INPUT',
        invoice.pricesIncludeTax,
        lines.map((l) => ({ lineId: l.id, taxCode: l.taxCode, amount: l.amount }))
      );
      await this.taxRepo.clearApLineTaxes(h, a.tenantId, invoiceId);
      await this.taxRepo.writeApLineTaxes(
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
      const ok = await this.ap.transitionInvoice(h, a.tenantId, invoiceId, ['DRAFT'], {
        status: 'SUBMITTED',
        taxTotal,
      });
      if (!ok) this.throwState('submit', invoiceId, ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
    });
  }

  /**
   * Maker-checker (`SOD-01`): the approver is THIS actor and cannot be the creator —
   * the service refuses early AND the approval row's own `CHECK` is the backstop.
   */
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
      this.assertState(invoice.status, ['SUBMITTED'], 'approve', ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
      if (invoice.createdByUserId === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a supplier invoice cannot be its creator.',
          { invoiceId }
        );
      }
      // The consent and the transition are ONE commit: an APPROVED invoice without its
      // approval row, or a row without the transition, is a fact the audit must not see.
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'AP_INVOICE',
        invoiceId,
        invoice.createdByUserId,
        reason
      );
      const ok = await this.ap.transitionInvoice(h, a.tenantId, invoiceId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      if (!ok) this.throwState('approve', invoiceId, ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
    });
  }

  async voidInvoice(actor: AccountingActor, bookId: string, invoiceId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const invoice = await this.requireInvoice(h, a.tenantId, bookId, invoiceId);
      this.assertState(invoice.status, ['DRAFT', 'SUBMITTED'], 'void', ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
      const ok = await this.ap.transitionInvoice(
        h,
        a.tenantId,
        invoiceId,
        ['DRAFT', 'SUBMITTED'],
        { status: 'VOID' }
      );
      if (!ok) this.throwState('void', invoiceId, ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
    });
  }

  /**
   * APPROVED → POSTED through the sole writer. The entry is a `SYSTEM` entry in the
   * book's `PURCHASES` register: expense lines debit, the party's control account
   * credits the total with the opaque `party:<id>` reference.
   */
  async postInvoice(actor: AccountingActor, bookId: string, invoiceId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = KEY('ap-invoice', invoiceId);

    // tx-1 — write the durable key on the APPROVED document BEFORE the writer call.
    const settled = await this.unitOfWork.run(async (h) => {
      const invoice = await this.requireInvoiceWithLines(h, a.tenantId, bookId, invoiceId);
      if (invoice.status === 'POSTED' && invoice.idempotencyKey === key) {
        return null;
      }
      this.assertState(invoice.status, ['APPROVED'], 'post', ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
      const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, 'PURCHASES');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no PURCHASES register; supplier invoices cannot post.',
          {}
        );
      }
      const claimed = await this.ap.transitionInvoice(
        h,
        a.tenantId,
        invoiceId,
        ['APPROVED'],
        { idempotencyKey: key, journalId: journal.id, postedByUserId: a.userId }
      );
      if (!claimed) this.throwState('post', invoiceId, ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID);
      const party = await this.requireParty(h, a.tenantId, bookId, invoice.partyId);
      return {
        party,
        lines: invoice.lines,
        journalId: journal.id,
        businessDate: invoice.businessDate,
      } as const;
    });
    if (!settled) return;

    // P7 — the posted lines derive from the STORED tax snapshots, never a
    // recomputation: the journal IS the submit-time calculation.
    const taxRows = await this.unitOfWork.run((h) =>
      this.taxRepo.apLineTaxes(h, a.tenantId, invoiceId)
    );
    const shape = this.tax.shapePosting(
      'INPUT',
      settled.lines.map((l) => ({ lineId: l.id, accountIdentityId: l.accountIdentityId, amount: l.amount })),
      taxRows.map((t) => ({ ...t, lineId: t.lineId }))
    );
    let lineNo = 0;
    const postingLines: PostingLineInput[] = [
      ...settled.lines.map((line) => ({
        accountIdentityId: line.accountIdentityId,
        debit: (shape.lineAmounts.get(line.id) ?? line.amount).toFixed(),
        credit: '0',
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
      {
        accountIdentityId: settled.party.controlAccountIdentityId,
        debit: '0',
        credit: shape.controlAmount.toFixed(),
        lineNo: ++lineNo,
        partyRef: settled.party ? partyRefOf(settled.party.id) : null,
      },
    ];

    try {
      // PHASE 8D / D8 (WP-09C) — ONE Accounting transaction, not two: the
      // balanced entry, the invoice's POSTED transition and every CONSUMED
      // event commit or roll back as one fact. A settlement refusal can never
      // leave a posted journal without its matching consumption, and the
      // reconciler can never finalize an invoice without its settle — the
      // durable intent pair (APPROVED + key) is unchanged for the claim seam.
      await this.unitOfWork.run(async (h) => {
        const locked = await this.ap.lockInvoice(h, a.tenantId, bookId, invoiceId);
        if (!locked || locked.status !== 'APPROVED') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID,
            'The invoice changed state while posting; the idempotency key preserves the entry.',
            { invoiceId }
          );
        }
        const outcome = await this.writer.post(
          {
            actor: a,
            bookId,
            businessDate: settled.businessDate,
            idempotencyKey: key,
            entry: {
              kind: 'new',
              journalId: settled.journalId,
              entryType: 'SYSTEM',
              createdByUserId: a.userId,
              description: `AP invoice ${invoiceId}`,
              sourceContext: 'AP',
              sourceType: 'AP_INVOICE',
              sourceId: invoiceId,
              sourceState: 'POSTED',
              ruleVersion: 'ap-invoice-v1',
            },
            lines: postingLines,
          },
          h
        );
        await this.ap.transitionInvoice(h, a.tenantId, invoiceId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
        for (const line of settled.lines) {
          if (line.purchaseLineId) {
            await this.budget.settleForPostedLine(
              h, a.tenantId, line.purchaseLineId, line.amount.toString(), outcome.entryId
            );
          }
        }
      });
    } catch (error) {
      // A business refusal leaves the document APPROVED with its key cleared so a
      // corrected retry derives the same key deterministically. An infrastructure
      // failure keeps the key — that is the recoverable pair the reconciler reads.
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.ap.transitionInvoice(h, a.tenantId, invoiceId, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  // =============================================================== payments

  async createPayment(
    actor: AccountingActor,
    bookId: string,
    input: ApPaymentInput
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_INVOICE_INVALID,
        'A payment must carry a positive amount.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const party = await this.requireActiveParty(h, a.tenantId, bookId, input.partyId);
      const allocations = input.allocations ?? [];
      let allocated = ZERO;
      for (const allocation of allocations) {
        const value = new Prisma.Decimal(allocation.amount);
        if (value.comparedTo(ZERO) <= 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
            'An allocation must carry a positive amount.',
            {}
          );
        }
        allocated = allocated.plus(value);
        const invoice = await this.requireInvoice(h, a.tenantId, bookId, allocation.invoiceId);
        if (invoice.partyId !== party.id) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
            'An allocation may only name an invoice of this supplier.',
            { invoiceId: allocation.invoiceId }
          );
        }
        if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID,
            'Allocations may only name a posted invoice.',
            { invoiceId: allocation.invoiceId }
          );
        }
        const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
        if (value.comparedTo(outstanding) > 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
            'An allocation exceeds the invoice’s outstanding amount.',
            { invoiceId: invoice.id }
          );
        }
      }
      if (allocated.comparedTo(amount) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_TOTAL_MISMATCH,
          'A payment’s allocations cannot exceed its amount.',
          {}
        );
      }
      return this.ap.createPayment(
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

  async submitPayment(actor: AccountingActor, bookId: string, paymentId: string): Promise<void> {
    await this.transitionPayment(actor, bookId, paymentId, ['DRAFT'], { status: 'SUBMITTED' }, 'submit');
  }

  async approvePayment(
    actor: AccountingActor,
    bookId: string,
    paymentId: string,
    reason: string | null
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const payment = await this.requirePayment(h, a.tenantId, bookId, paymentId);
      this.assertState(payment.status, ['SUBMITTED'], 'approve', ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
      if (payment.createdByUserId === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a payment cannot be its creator.',
          { paymentId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'AP_PAYMENT',
        paymentId,
        payment.createdByUserId,
        reason
      );
      const ok = await this.ap.transitionPayment(h, a.tenantId, paymentId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      if (!ok) this.throwState('approve', paymentId, ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
    });
  }

  async voidPayment(actor: AccountingActor, bookId: string, paymentId: string): Promise<void> {
    await this.transitionPayment(actor, bookId, paymentId, ['DRAFT', 'SUBMITTED'], { status: 'VOID' }, 'void');
  }

  /**
   * APPROVED → POSTED. The entry debits the party's control account for the payment's
   * full amount (allocated or advance — `AC-AP-02` reconciles through allocations) and
   * credits the counter (cash/bank) account. Register: `CASH` for cash, else `BANK`.
   */
  async postPayment(actor: AccountingActor, bookId: string, paymentId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = KEY('ap-payment', paymentId);

    const settled = await this.unitOfWork.run(async (h) => {
      const payment = await this.requirePayment(h, a.tenantId, bookId, paymentId);
      if (payment.status === 'POSTED' && payment.idempotencyKey === key) {
        return { already: true } as const;
      }
      this.assertState(payment.status, ['APPROVED'], 'post', ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
      const journalCode = payment.method === 'CASH' ? 'CASH' : 'BANK';
      const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, journalCode);
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          `This book has no ${journalCode} register; this payment method cannot post.`,
          {}
        );
      }
      const claimed = await this.ap.transitionPayment(
        h,
        a.tenantId,
        paymentId,
        ['APPROVED'],
        { idempotencyKey: key, journalId: journal.id, postedByUserId: a.userId }
      );
      if (!claimed) this.throwState('post', paymentId, ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
      const party = await this.requireParty(h, a.tenantId, bookId, payment.partyId);
      const allocations = await this.ap.listPaymentAllocations(h, a.tenantId, paymentId);
      return { payment, party, allocations, journalId: journal.id } as const;
    });

    if ('already' in settled) return;
    const { payment, party, allocations, journalId } = settled;

    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: payment.businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `AP payment ${paymentId}`,
          sourceContext: 'AP',
          sourceType: 'AP_PAYMENT',
          sourceId: paymentId,
          sourceState: 'POSTED',
          ruleVersion: 'ap-payment-v1',
        },
        lines: [
          {
            accountIdentityId: party.controlAccountIdentityId,
            debit: payment.amount.toFixed(),
            credit: '0',
            lineNo: 1,
            partyRef: partyRefOf(party.id),
          },
          {
            accountIdentityId: payment.counterAccountIdentityId,
            debit: '0',
            credit: payment.amount.toFixed(),
            lineNo: 2,
          },
        ],
      });

      // tx-2 — INV-29: allocations are re-validated under per-invoice locks BEFORE the
      // payment flips to POSTED (so its own allocations are excluded from outstanding),
      // then each invoice derives its PAID/PARTIALLY_PAID state.
      await this.unitOfWork.run(async (h) => {
        const lockedInvoices: ApInvoiceRow[] = [];
        for (const allocation of allocations) {
          const invoice = await this.ap.lockInvoice(h, a.tenantId, bookId, allocation.invoiceId);
          if (!invoice) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AP_INVOICE_NOT_FOUND,
              'An allocated invoice no longer resolves.',
              { invoiceId: allocation.invoiceId }
            );
          }
          if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID,
              'An allocation names an invoice that is no longer posted.',
              { invoiceId: invoice.id }
            );
          }
          const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
          if (allocation.amount.comparedTo(outstanding) > 0) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
              'An allocation exceeds the invoice’s outstanding amount.',
              { invoiceId: invoice.id }
            );
          }
          lockedInvoices.push(invoice);
        }
        const posted = await this.ap.transitionPayment(h, a.tenantId, paymentId, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: outcome.entryId,
        });
        if (!posted) this.throwState('post', paymentId, ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
        for (const invoice of lockedInvoices) {
          // The payment is POSTED now, so outstanding already nets THIS payment's
          // allocations — subtracting them again would double-count.
          const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
          const next = outstanding.comparedTo(ZERO) === 0 ? 'PAID' : 'PARTIALLY_PAID';
          await this.ap.transitionInvoice(h, a.tenantId, invoice.id, ['POSTED', 'PARTIALLY_PAID'], {
            status: next,
          });
        }
      });
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.ap.transitionPayment(h, a.tenantId, paymentId, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  /**
   * `FL-025` recovery — the same-database sweep: an APPROVED document whose stored key
   * holds an ACCEPTED `posting_result` is finalized exactly as `post*` would have.
   */
  async reconcilePostingStates(
    actor: AccountingActor,
    bookId: string
  ): Promise<{ invoicesFinalized: number; paymentsFinalized: number }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    let invoicesFinalized = 0;
    let paymentsFinalized = 0;
    await this.unitOfWork.run(async (h) => {
      for (const invoice of await this.ap.listApprovedInvoicesWithKey(h, a.tenantId, bookId)) {
        const result = await this.repository.findPostingResult(
          h,
          a.tenantId,
          bookId,
          invoice.idempotencyKey as string
        );
        if (result?.status !== 'ACCEPTED' || !result.entryId) continue;
        const ok = await this.ap.transitionInvoice(h, a.tenantId, invoice.id, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: result.entryId,
        });
        if (ok) invoicesFinalized++;
      }
      for (const payment of await this.ap.listApprovedPaymentsWithKey(h, a.tenantId, bookId)) {
        const result = await this.repository.findPostingResult(
          h,
          a.tenantId,
          bookId,
          payment.idempotencyKey as string
        );
        if (result?.status !== 'ACCEPTED' || !result.entryId) continue;
        const ok = await this.ap.transitionPayment(h, a.tenantId, payment.id, ['APPROVED'], {
          status: 'POSTED',
          postedEntryId: result.entryId,
        });
        if (ok) paymentsFinalized++;
      }
    });
    return { invoicesFinalized, paymentsFinalized };
  }

  /**
   * WP-05 STEP C (`FL-027`) — the supplier-advance close-out, symmetric to
   * `AC-AR-02`: apply part of a POSTED payment's unallocated remainder to a
   * posted invoice of the same party. Subledger-only: no journal row, no
   * entry — the GL fact already settled when the payment posted.
   */
  async applyPaymentAllocation(
    actor: AccountingActor,
    bookId: string,
    paymentId: string,
    invoiceId: string,
    amount: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const value = new Prisma.Decimal(amount);
    if (value.comparedTo(ZERO) <= 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
        'An allocation must carry a positive amount.',
        {}
      );
    }
    await this.unitOfWork.run(async (h) => {
      const payment = await this.ap.lockPayment(h, a.tenantId, bookId, paymentId);
      if (!payment) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_PAYMENT_NOT_FOUND,
          'That payment does not exist.',
          { paymentId }
        );
      }
      if (payment.status !== 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID,
          'Only a posted payment can surrender its unallocated remainder.',
          { paymentId }
        );
      }
      const invoice = await this.ap.lockInvoice(h, a.tenantId, bookId, invoiceId);
      if (!invoice) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_INVOICE_NOT_FOUND,
          'That invoice does not exist.',
          { invoiceId }
        );
      }
      if (invoice.partyId !== payment.partyId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
          'An allocation may only name an invoice of this supplier.',
          { invoiceId }
        );
      }
      if (invoice.status !== 'POSTED' && invoice.status !== 'PARTIALLY_PAID') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_INVOICE_STATE_INVALID,
          'Allocations may only name a posted invoice.',
          { invoiceId }
        );
      }
      const unapplied = await this.ap.paymentUnapplied(h, a.tenantId, paymentId);
      if (value.comparedTo(unapplied) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
          'The allocation exceeds the payment’s unallocated remainder.',
          { paymentId }
        );
      }
      const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
      if (value.comparedTo(outstanding) > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_ALLOCATION_EXCEEDS,
          'The allocation exceeds the invoice’s outstanding amount.',
          { invoiceId }
        );
      }
      await this.ap.addAllocation(h, a.tenantId, paymentId, invoiceId, value);
      const after = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
      const next = after.comparedTo(ZERO) === 0 ? 'PAID' : 'PARTIALLY_PAID';
      await this.ap.transitionInvoice(h, a.tenantId, invoice.id, ['POSTED', 'PARTIALLY_PAID'], {
        status: next,
      });
    });
  }

  // =============================================================== internals

  private async transitionPayment(
    actor: AccountingActor,
    bookId: string,
    paymentId: string,
    from: readonly string[],
    data: Prisma.ApPaymentUncheckedUpdateInput,
    action: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const payment = await this.requirePayment(h, a.tenantId, bookId, paymentId);
      this.assertState(payment.status, from, action, ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
      const ok = await this.ap.transitionPayment(h, a.tenantId, paymentId, from, data);
      if (!ok) this.throwState(action, paymentId, ACCOUNTING_POSTING_ERROR.AP_PAYMENT_STATE_INVALID);
    });
  }

  private async requireParty(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId: string
  ): Promise<PartyRow> {
    const party = await this.ap.findParty(h, tenantId, bookId, partyId);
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
    partyId: string
  ): Promise<PartyRow> {
    const party = await this.requireParty(h, tenantId, bookId, partyId);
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
  ): Promise<ApInvoiceRow> {
    const invoice = await this.ap.findInvoice(h, tenantId, bookId, invoiceId);
    if (!invoice) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_INVOICE_NOT_FOUND,
        'That supplier invoice does not exist.',
        { invoiceId }
      );
    }
    return invoice;
  }

  private async requireInvoiceWithLines(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ) {
    const invoice = await this.ap.findInvoiceWithLines(h, tenantId, bookId, invoiceId);
    if (!invoice) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_INVOICE_NOT_FOUND,
        'That supplier invoice does not exist.',
        { invoiceId }
      );
    }
    return invoice;
  }

  private async requirePayment(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    paymentId: string
  ): Promise<ApPaymentRow> {
    const payment = await this.ap.findPayment(h, tenantId, bookId, paymentId);
    if (!payment) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.AP_PAYMENT_NOT_FOUND,
        'That supplier payment does not exist.',
        { paymentId }
      );
    }
    return payment;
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
