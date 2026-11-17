/**
 * WP-05 STEP C — AR READ SURFACE (`FL-027`): customer balances, aging, statements,
 * unapplied-receipt listing, and subledger-to-GL reconciliation.
 *
 * EVERYTHING HERE IS DERIVED (`INV-27`, verbatim): outstanding is
 * `total − Σ(POSTED allocations)`, the unapplied remainder is
 * `amount − Σ(its allocations)` — computed per read. AR runs debit-normal: an
 * invoice INCREASES the customer's balance, a receipt DECREASES it.
 *
 * All money is `Prisma.Decimal`; the HTTP boundary renders it as string. Read-only:
 * this file writes nothing.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingArRepository } from './accounting-ar.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { partyRefOf } from './accounting-party.service';
import { ZERO } from './accounting-decimal';
import type { AccountingActor } from './accounting-posting.types';
import { unwrapAccountingTransaction } from '../database/accounting-transaction';

export interface ArInvoiceView {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly invoiceNumber: string;
  readonly businessDate: string;
  readonly dueDate: string | null;
  readonly currencyCode: string;
  readonly status: string;
  readonly totalAmount: string;
  readonly outstanding: string;
  readonly postedEntryId: string | null;
}

export interface ArAgingBucket {
  readonly bucket: 'CURRENT' | 'DAYS_1_30' | 'DAYS_31_60' | 'DAYS_61_90' | 'OVER_90';
  readonly count: number;
  readonly amount: string;
}

@Injectable()
export class AccountingArQueryService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly ar: AccountingArRepository
  ) {}

  async getInvoice(actor: AccountingActor, bookId: string, invoiceId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const invoice = await this.ar.findInvoiceWithLines(h, a.tenantId, bookId, invoiceId);
      if (!invoice) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_NOT_FOUND,
          'That customer invoice does not exist.',
          { invoiceId }
        );
      }
      const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoiceId);
      return {
        ...invoice,
        totalAmount: invoice.totalAmount.toFixed(),
        outstanding: outstanding.toFixed(),
        lines: invoice.lines.map((line) => ({
          ...line,
          amount: line.amount.toFixed(),
          quantity: line.quantity?.toFixed() ?? null,
          unitPrice: line.unitPrice?.toFixed() ?? null,
        })),
      };
    });
  }

  async listInvoices(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string; status?: string }
  ): Promise<readonly ArInvoiceView[]> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const invoices = await this.ar.listInvoices(h, a.tenantId, bookId, params);
      const views: ArInvoiceView[] = [];
      for (const invoice of invoices) {
        const outstanding = await this.ar.invoiceOutstanding(h, a.tenantId, invoice.id);
        views.push({
          id: invoice.id,
          partyId: invoice.partyId,
          partyName: invoice.partyNameSnapshot,
          invoiceNumber: invoice.invoiceNumber,
          businessDate: invoice.businessDate.toISOString().slice(0, 10),
          dueDate: invoice.dueDate ? invoice.dueDate.toISOString().slice(0, 10) : null,
          currencyCode: invoice.currencyCode,
          status: invoice.status,
          totalAmount: invoice.totalAmount.toFixed(),
          outstanding: outstanding.toFixed(),
          postedEntryId: invoice.postedEntryId,
        });
      }
      return views;
    });
  }

  async getReceipt(actor: AccountingActor, bookId: string, receiptId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const receipt = await this.ar.findReceipt(h, a.tenantId, bookId, receiptId);
      if (!receipt) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_RECEIPT_NOT_FOUND,
          'That customer receipt does not exist.',
          { receiptId }
        );
      }
      const allocations = await this.ar.listReceiptAllocations(h, a.tenantId, receiptId);
      const unapplied = await this.ar.receiptUnapplied(h, a.tenantId, receiptId);
      return {
        ...receipt,
        amount: receipt.amount.toFixed(),
        unapplied: unapplied.toFixed(),
        allocations: allocations.map((allocation) => ({
          invoiceId: allocation.invoiceId,
          amount: allocation.amount.toFixed(),
        })),
      };
    });
  }

  async listReceipts(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string; status?: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const receipts = await this.ar.listReceipts(h, a.tenantId, bookId, params);
      const views: Record<string, unknown>[] = [];
      for (const receipt of receipts) {
        const unapplied = await this.ar.receiptUnapplied(h, a.tenantId, receipt.id);
        views.push({ ...receipt, amount: receipt.amount.toFixed(), unapplied: unapplied.toFixed() });
      }
      return views;
    });
  }

  /**
   * Posted receipts carrying a positive unapplied remainder — the explicit,
   * trackable customer-advance list `AC-AR-02` mandates. Never hidden inside
   * aging or a balance total.
   */
  async listUnappliedReceipts(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const rows = await this.ar.listUnappliedReceipts(h, a.tenantId, bookId, params.partyId);
      return rows.map((receipt) => ({
        receiptId: receipt.id,
        partyId: receipt.partyId,
        partyName: receipt.partyNameSnapshot,
        businessDate: receipt.businessDate.toISOString().slice(0, 10),
        amount: receipt.amount.toFixed(),
        unapplied: receipt.unapplied.toFixed(),
        method: receipt.method,
        reference: receipt.reference,
      }));
    });
  }

  /**
   * The party's receivable balance on its control account — the sum of POSTED
   * journal lines carrying this party's `party:<id>` reference, debit-normal:
   * balance = debit − credit (invoices debit, receipts credit).
   */
  async partyBalance(
    actor: AccountingActor,
    bookId: string,
    partyId: string
  ): Promise<{ debit: string; credit: string; balance: string }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const party = await this.ar.findParty(h, a.tenantId, bookId, partyId);
      if (!party) {
        throw postingError(ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND, 'That party does not exist.', {
          partyId,
        });
      }
      const rows = await unwrapAccountingTransaction(h).$queryRaw<
        { debit: Prisma.Decimal; credit: Prisma.Decimal }[]
      >`
        SELECT COALESCE(SUM(l."debit"), 0) AS debit, COALESCE(SUM(l."credit"), 0) AS credit
        FROM "accounting_journal_line" l
        JOIN "accounting_journal_entry" e ON e."id" = l."entry_id" AND e."tenant_id" = l."tenant_id"
        WHERE l."tenant_id" = ${a.tenantId}
          AND l."book_id" = ${bookId}::uuid
          AND l."account_identity_id" = ${party.controlAccountIdentityId}::uuid
          AND l."party_ref" = ${partyRefOf(party.id)}
          AND e."status" = 'POSTED'`;
      const debit = rows[0]?.debit ?? ZERO;
      const credit = rows[0]?.credit ?? ZERO;
      return {
        debit: debit.toFixed(),
        credit: credit.toFixed(),
        balance: debit.minus(credit).toFixed(),
      };
    });
  }

  /**
   * AR aging (`AC-AR-03`): open invoices bucketed by days overdue from their due
   * date (or business date when none), as of `asOf`. Unapplied receipts are NOT
   * in this list — they are the separate `listUnappliedReceipts` surface.
   */
  async aging(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string; asOf?: string }
  ): Promise<readonly ArAgingBucket[]> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const asOf = params.asOf ? new Date(params.asOf) : new Date();
    const buckets: Record<ArAgingBucket['bucket'], { count: number; amount: Prisma.Decimal }> = {
      CURRENT: { count: 0, amount: ZERO },
      DAYS_1_30: { count: 0, amount: ZERO },
      DAYS_31_60: { count: 0, amount: ZERO },
      DAYS_61_90: { count: 0, amount: ZERO },
      OVER_90: { count: 0, amount: ZERO },
    };
    await this.unitOfWork.run(async (h) => {
      for (const invoice of await this.ar.listOpenInvoices(h, a.tenantId, bookId, params.partyId)) {
        const basis = invoice.dueDate ?? invoice.businessDate;
        const days = Math.trunc((asOf.getTime() - basis.getTime()) / 86_400_000);
        const key =
          days <= 0 ? 'CURRENT' : days <= 30 ? 'DAYS_1_30' : days <= 60 ? 'DAYS_31_60' : days <= 90 ? 'DAYS_61_90' : 'OVER_90';
        buckets[key].count += 1;
        buckets[key].amount = buckets[key].amount.plus(invoice.outstanding);
      }
    });
    return (Object.keys(buckets) as ArAgingBucket['bucket'][]).map((bucket) => ({
      bucket,
      count: buckets[bucket].count,
      amount: buckets[bucket].amount.toFixed(),
    }));
  }

  /**
   * Customer statement: posted invoices DEBIT the running balance, posted
   * receipts CREDIT it — debit-normal, the receivable direction.
   */
  async statement(
    actor: AccountingActor,
    bookId: string,
    partyId: string
  ): Promise<
    readonly {
      date: string;
      kind: 'INVOICE' | 'RECEIPT';
      documentId: string;
      reference: string;
      debit: string;
      credit: string;
      runningBalance: string;
    }[]
  > {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const events: {
        date: string;
        kind: 'INVOICE' | 'RECEIPT';
        documentId: string;
        reference: string;
        debit: Prisma.Decimal;
        credit: Prisma.Decimal;
      }[] = [];
      for (const invoice of await this.ar.listInvoices(h, a.tenantId, bookId, { partyId })) {
        if (!['POSTED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status)) continue;
        events.push({
          date: invoice.businessDate.toISOString().slice(0, 10),
          kind: 'INVOICE',
          documentId: invoice.id,
          reference: invoice.invoiceNumber,
          debit: invoice.totalAmount,
          credit: ZERO,
        });
      }
      for (const receipt of await this.ar.listReceipts(h, a.tenantId, bookId, {
        partyId,
        status: 'POSTED',
      })) {
        events.push({
          date: receipt.businessDate.toISOString().slice(0, 10),
          kind: 'RECEIPT',
          documentId: receipt.id,
          reference: receipt.reference ?? receipt.id,
          debit: ZERO,
          credit: receipt.amount,
        });
      }
      events.sort((left, right) => left.date.localeCompare(right.date));
      let running = ZERO;
      return events.map((event) => {
        running = running.plus(event.debit).minus(event.credit);
        return {
          date: event.date,
          kind: event.kind,
          documentId: event.documentId,
          reference: event.reference,
          debit: event.debit.toFixed(),
          credit: event.credit.toFixed(),
          runningBalance: running.toFixed(),
        };
      });
    });
  }

  /**
   * `AC-AR-04` — subledger-to-GL reconciliation for ONE party: the derived
   * subledger balance (posted-invoice totals − posted-receipt amounts) must
   * equal the party-ref GL control-account balance. The difference must be ZERO.
   */
  async reconcileParty(
    actor: AccountingActor,
    bookId: string,
    partyId: string
  ): Promise<{ subledger: string; glBalance: string; difference: string; reconciled: boolean }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const party = await this.ar.findParty(h, a.tenantId, bookId, partyId);
      if (!party) {
        throw postingError(ACCOUNTING_POSTING_ERROR.PARTY_NOT_FOUND, 'That party does not exist.', {
          partyId,
        });
      }
      let invoiced = ZERO;
      for (const invoice of await this.ar.listInvoices(h, a.tenantId, bookId, { partyId })) {
        if (['POSTED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status)) {
          invoiced = invoiced.plus(invoice.totalAmount);
        }
      }
      let received = ZERO;
      for (const receipt of await this.ar.listReceipts(h, a.tenantId, bookId, {
        partyId,
        status: 'POSTED',
      })) {
        received = received.plus(receipt.amount);
      }
      const subledger = invoiced.minus(received);
      const glRows = await unwrapAccountingTransaction(h).$queryRaw<
        { debit: Prisma.Decimal; credit: Prisma.Decimal }[]
      >`
        SELECT COALESCE(SUM(l."debit"), 0) AS debit, COALESCE(SUM(l."credit"), 0) AS credit
        FROM "accounting_journal_line" l
        JOIN "accounting_journal_entry" e ON e."id" = l."entry_id" AND e."tenant_id" = l."tenant_id"
        WHERE l."tenant_id" = ${a.tenantId}
          AND l."book_id" = ${bookId}::uuid
          AND l."account_identity_id" = ${party.controlAccountIdentityId}::uuid
          AND l."party_ref" = ${partyRefOf(party.id)}
          AND e."status" = 'POSTED'`;
      const glBalance = (glRows[0]?.debit ?? ZERO).minus(glRows[0]?.credit ?? ZERO);
      const difference = subledger.minus(glBalance);
      return {
        subledger: subledger.toFixed(),
        glBalance: glBalance.toFixed(),
        difference: difference.toFixed(),
        reconciled: difference.comparedTo(ZERO) === 0,
      };
    });
  }
}
