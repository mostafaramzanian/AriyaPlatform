/**
 * WP-05 STEP B — AP READ SURFACE (`FL-024`): balances, aging, statements.
 *
 * EVERYTHING HERE IS DERIVED. `INV-27` forbids a stored party balance, and the same
 * rule applies to invoices: outstanding is `total − Σ(POSTED allocations)`, computed
 * per read inside the caller's transaction. Aging buckets are a read-time grouping of
 * the same derivation — no bucket is stored, so no bucket can drift.
 *
 * All money is `Prisma.Decimal`; the HTTP boundary renders it as string. Read-only:
 * this file writes nothing, including no audit row (`11` §I.6 query rule).
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingApRepository } from './accounting-ap.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { partyRefOf } from './accounting-party.service';
import { ZERO } from './accounting-decimal';
import type { AccountingActor } from './accounting-posting.types';
import { unwrapAccountingTransaction } from '../database/accounting-transaction';

export interface ApInvoiceView {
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

export interface ApAgingBucket {
  readonly bucket: 'CURRENT' | 'DAYS_1_30' | 'DAYS_31_60' | 'DAYS_61_90' | 'OVER_90';
  readonly count: number;
  readonly amount: string;
}

@Injectable()
export class AccountingApQueryService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly ap: AccountingApRepository
  ) {}

  async getInvoice(actor: AccountingActor, bookId: string, invoiceId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const invoice = await this.ap.findInvoiceWithLines(h, a.tenantId, bookId, invoiceId);
      if (!invoice) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_INVOICE_NOT_FOUND,
          'That supplier invoice does not exist.',
          { invoiceId }
        );
      }
      const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoiceId);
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
  ): Promise<readonly ApInvoiceView[]> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const invoices = await this.ap.listInvoices(h, a.tenantId, bookId, params);
      const views: ApInvoiceView[] = [];
      for (const invoice of invoices) {
        const outstanding = await this.ap.invoiceOutstanding(h, a.tenantId, invoice.id);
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

  async getPayment(actor: AccountingActor, bookId: string, paymentId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const payment = await this.ap.findPayment(h, a.tenantId, bookId, paymentId);
      if (!payment) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_PAYMENT_NOT_FOUND,
          'That supplier payment does not exist.',
          { paymentId }
        );
      }
      const allocations = await this.ap.listPaymentAllocations(h, a.tenantId, paymentId);
      const unapplied = await this.ap.paymentUnapplied(h, a.tenantId, paymentId);
      return {
        ...payment,
        amount: payment.amount.toFixed(),
        unapplied: unapplied.toFixed(),
        allocations: allocations.map((allocation) => ({
          invoiceId: allocation.invoiceId,
          amount: allocation.amount.toFixed(),
        })),
      };
    });
  }

  async listPayments(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string; status?: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const payments = await this.ap.listPayments(h, a.tenantId, bookId, params);
      return payments.map((payment) => ({ ...payment, amount: payment.amount.toFixed() }));
    });
  }

  /**
   * WP-05 STEP C (`FL-027`): posted payments carrying a positive unallocated
   * remainder — the explicit supplier-advance list, symmetric to AR's
   * `listUnappliedReceipts`. Never hidden inside aging or a balance total.
   */
  async listUnappliedPayments(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const rows = await this.ap.listUnappliedPayments(h, a.tenantId, bookId, params.partyId);
      return rows.map((payment) => ({
        paymentId: payment.id,
        partyId: payment.partyId,
        partyName: payment.partyNameSnapshot,
        businessDate: payment.businessDate.toISOString().slice(0, 10),
        amount: payment.amount.toFixed(),
        unapplied: payment.unapplied.toFixed(),
        method: payment.method,
        reference: payment.reference,
      }));
    });
  }

  /**
   * The party's ledger balance on its control account — the sum of POSTED journal
   * lines carrying this party's `party:<id>` reference (`INV-27`, verbatim).
   */
  async partyBalance(
    actor: AccountingActor,
    bookId: string,
    partyId: string
  ): Promise<{ debit: string; credit: string; balance: string }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const party = await this.ap.findParty(h, a.tenantId, bookId, partyId);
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
   * AP aging (`AC-AP-03`): open invoices bucketed by days overdue from their due date
   * (or business date when none), as of `asOf` — Decimal arithmetic throughout.
   */
  async aging(
    actor: AccountingActor,
    bookId: string,
    params: { partyId?: string; asOf?: string }
  ): Promise<readonly ApAgingBucket[]> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const asOf = params.asOf ? new Date(params.asOf) : new Date();
    const buckets: Record<ApAgingBucket['bucket'], { count: number; amount: Prisma.Decimal }> = {
      CURRENT: { count: 0, amount: ZERO },
      DAYS_1_30: { count: 0, amount: ZERO },
      DAYS_31_60: { count: 0, amount: ZERO },
      DAYS_61_90: { count: 0, amount: ZERO },
      OVER_90: { count: 0, amount: ZERO },
    };
    await this.unitOfWork.run(async (h) => {
      for (const invoice of await this.ap.listOpenInvoices(h, a.tenantId, bookId, params.partyId)) {
        const basis = invoice.dueDate ?? invoice.businessDate;
        const days = Math.trunc((asOf.getTime() - basis.getTime()) / 86_400_000);
        const key =
          days <= 0 ? 'CURRENT' : days <= 30 ? 'DAYS_1_30' : days <= 60 ? 'DAYS_31_60' : days <= 90 ? 'DAYS_61_90' : 'OVER_90';
        buckets[key].count += 1;
        buckets[key].amount = buckets[key].amount.plus(invoice.outstanding);
      }
    });
    return (Object.keys(buckets) as ApAgingBucket['bucket'][]).map((bucket) => ({
      bucket,
      count: buckets[bucket].count,
      amount: buckets[bucket].amount.toFixed(),
    }));
  }

  /**
   * Supplier statement: posted invoices + posted payments in business-date order with
   * the running outstanding — the AP-side counterpart of the GL account statement.
   */
  async statement(
    actor: AccountingActor,
    bookId: string,
    partyId: string
  ): Promise<
    readonly {
      date: string;
      kind: 'INVOICE' | 'PAYMENT';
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
        kind: 'INVOICE' | 'PAYMENT';
        documentId: string;
        reference: string;
        debit: Prisma.Decimal;
        credit: Prisma.Decimal;
      }[] = [];
      for (const invoice of await this.ap.listInvoices(h, a.tenantId, bookId, { partyId })) {
        if (!['POSTED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status)) continue;
        events.push({
          date: invoice.businessDate.toISOString().slice(0, 10),
          kind: 'INVOICE',
          documentId: invoice.id,
          reference: invoice.invoiceNumber,
          debit: ZERO,
          credit: invoice.totalAmount,
        });
      }
      for (const payment of await this.ap.listPayments(h, a.tenantId, bookId, {
        partyId,
        status: 'POSTED',
      })) {
        events.push({
          date: payment.businessDate.toISOString().slice(0, 10),
          kind: 'PAYMENT',
          documentId: payment.id,
          reference: payment.reference ?? payment.id,
          debit: payment.amount,
          credit: ZERO,
        });
      }
      events.sort((left, right) => left.date.localeCompare(right.date));
      let running = ZERO;
      return events.map((event) => {
        running = running.plus(event.credit).minus(event.debit);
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
}


