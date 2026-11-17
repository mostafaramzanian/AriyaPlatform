/**
 * WP-05 STEP B — PARTY & AP DATA ACCESS (`FL-024`).
 *
 * The same rules as `accounting-posting.repository.ts`: EVERY delegate call carries
 * `tenantId` (a query that cannot cross a tenant cannot be written wrong), the raw-SQL
 * locks name the table and the scope, and there is no update or delete of a posted
 * journal row here — this file never touches one. Subledger documents (invoices,
 * payments, allocations) ARE mutable through their own status transitions; the ledger
 * is not.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';

export interface PartyRow {
  readonly id: string;
  readonly bookId: string;
  readonly kind: string;
  readonly name: string;
  readonly status: string;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly controlAccountIdentityId: string;
  readonly currencyCode: string | null;
  readonly paymentTerms: string | null;
  readonly creditLimit: Prisma.Decimal | null;
}

export interface ApInvoiceRow {
  readonly id: string;
  readonly bookId: string;
  readonly partyId: string;
  readonly journalId: string | null;
  readonly invoiceNumber: string;
  readonly supplierRef: string | null;
  readonly businessDate: Date;
  readonly dueDate: Date | null;
  readonly currencyCode: string;
  readonly status: string;
  readonly totalAmount: Prisma.Decimal;
  readonly pricesIncludeTax: boolean;
  readonly taxTotal: Prisma.Decimal;
  readonly partyNameSnapshot: string;
  readonly partyRefSnapshot: string;
  readonly createdByUserId: string;
  readonly approvedByUserId: string | null;
  readonly postedEntryId: string | null;
  readonly idempotencyKey: string | null;
}

export interface ApPaymentRow {
  readonly id: string;
  readonly bookId: string;
  readonly partyId: string;
  readonly journalId: string | null;
  readonly method: string;
  readonly businessDate: Date;
  readonly amount: Prisma.Decimal;
  readonly currencyCode: string;
  readonly counterAccountIdentityId: string;
  readonly reference: string | null;
  readonly status: string;
  readonly partyNameSnapshot: string;
  readonly partyRefSnapshot: string;
  readonly createdByUserId: string;
  readonly approvedByUserId: string | null;
  readonly postedEntryId: string | null;
  readonly idempotencyKey: string | null;
}

@Injectable()
export class AccountingApRepository {
  // --------------------------------------------------------------- parties

  async createParty(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.AccountingPartyUncheckedCreateInput
  ): Promise<string> {
    const row = await unwrapAccountingTransaction(handle).accountingParty.create({
      data: { ...data, tenantId },
      select: { id: true },
    });
    return row.id;
  }

  async findParty(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId: string
  ): Promise<PartyRow | null> {
    return unwrapAccountingTransaction(handle).accountingParty.findFirst({
      where: { tenantId, bookId, id: partyId },
    });
  }

  async listParties(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    kind?: string
  ): Promise<readonly PartyRow[]> {
    return unwrapAccountingTransaction(handle).accountingParty.findMany({
      where: { tenantId, bookId, ...(kind ? { kind: kind as never } : {}) },
      orderBy: { name: 'asc' },
    });
  }

  async transitionPartyStatus(
    handle: AccountingTransactionHandle,
    tenantId: string,
    partyId: string,
    status: 'ACTIVE' | 'INACTIVE'
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).accountingParty.update({
      where: { id: partyId, tenantId },
      data: { status },
    });
  }

  // --------------------------------------------------------------- registers

  /** The named register of THIS book, resolved by code — never a fallback to another book. */
  async findJournalByCode(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    code: string
  ): Promise<{ id: string; code: string } | null> {
    return unwrapAccountingTransaction(handle).journal.findFirst({
      where: { tenantId, bookId, code },
      select: { id: true, code: true },
    });
  }

  // --------------------------------------------------------------- invoices

  async createInvoice(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ApInvoiceUncheckedCreateInput,
    lines: readonly Omit<Prisma.ApInvoiceLineUncheckedCreateInput, 'invoiceId' | 'tenantId'>[]
  ): Promise<string> {
    const client = unwrapAccountingTransaction(handle);
    try {
      const row = await client.apInvoice.create({
        data: {
          ...data,
          tenantId,
          lines: {
            create: lines.map((line) => ({ ...line, tenantId })),
          },
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AP_INVOICE_DUPLICATE,
          'An invoice with this number already exists for this supplier in this book.',
          {}
        );
      }
      throw error;
    }
  }

  async findInvoice(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ): Promise<ApInvoiceRow | null> {
    return unwrapAccountingTransaction(handle).apInvoice.findFirst({
      where: { tenantId, bookId, id: invoiceId },
    });
  }

  async findInvoiceWithLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ) {
    return unwrapAccountingTransaction(handle).apInvoice.findFirst({
      where: { tenantId, bookId, id: invoiceId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
  }

  /** P7 — the raw line set the tax engine snapshots at submit. */
  async invoiceLines(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    return unwrapAccountingTransaction(h).apInvoiceLine.findMany({
      where: { tenantId, invoiceId },
      orderBy: { lineNo: 'asc' },
    });
  }

  async listInvoices(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    params: { readonly partyId?: string; readonly status?: string }
  ): Promise<readonly ApInvoiceRow[]> {
    return unwrapAccountingTransaction(handle).apInvoice.findMany({
      where: {
        tenantId,
        bookId,
        ...(params.partyId ? { partyId: params.partyId } : {}),
        ...(params.status ? { status: params.status as never } : {}),
      },
      orderBy: { businessDate: 'asc' },
    });
  }

  /** Lock the invoice row FOR UPDATE inside the caller's transaction (INV-29's guard). */
  async lockInvoice(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ): Promise<ApInvoiceRow | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<ApInvoiceRow[]>`
      SELECT * FROM "accounting_ap_invoice"
      WHERE "tenant_id" = ${tenantId}
        AND "book_id" = ${bookId}::uuid
        AND "id" = ${invoiceId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  async transitionInvoice(
    handle: AccountingTransactionHandle,
    tenantId: string,
    invoiceId: string,
    from: readonly string[],
    data: Prisma.ApInvoiceUncheckedUpdateInput
  ): Promise<boolean> {
    const result = await unwrapAccountingTransaction(handle).apInvoice.updateMany({
      where: { tenantId, id: invoiceId, status: { in: [...from] as never[] } },
      data,
    });
    return result.count === 1;
  }

  async replaceDraftInvoiceLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    invoiceId: string,
    lines: readonly Omit<Prisma.ApInvoiceLineUncheckedCreateInput, 'invoiceId' | 'tenantId'>[]
  ): Promise<void> {
    const client = unwrapAccountingTransaction(handle);
    await client.apInvoiceLine.deleteMany({ where: { tenantId, invoiceId } });
    await client.apInvoiceLine.createMany({
      data: lines.map((line) => ({ ...line, tenantId, invoiceId })),
    });
  }

  // --------------------------------------------------------------- payments

  async createPayment(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ApPaymentUncheckedCreateInput,
    allocations: readonly { invoiceId: string; amount: string }[]
  ): Promise<string> {
    const client = unwrapAccountingTransaction(handle);
    const row = await client.apPayment.create({
      data: {
        ...data,
        tenantId,
        allocations: {
          create: allocations.map((allocation) => ({
            tenantId,
            invoiceId: allocation.invoiceId,
            amount: new Prisma.Decimal(allocation.amount),
          })),
        },
      },
      select: { id: true },
    });
    return row.id;
  }

  async findPayment(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    paymentId: string
  ): Promise<ApPaymentRow | null> {
    return unwrapAccountingTransaction(handle).apPayment.findFirst({
      where: { tenantId, bookId, id: paymentId },
    });
  }

  async listPayments(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    params: { readonly partyId?: string; readonly status?: string }
  ): Promise<readonly ApPaymentRow[]> {
    return unwrapAccountingTransaction(handle).apPayment.findMany({
      where: {
        tenantId,
        bookId,
        ...(params.partyId ? { partyId: params.partyId } : {}),
        ...(params.status ? { status: params.status as never } : {}),
      },
      orderBy: { businessDate: 'asc' },
    });
  }

  async listPaymentAllocations(
    handle: AccountingTransactionHandle,
    tenantId: string,
    paymentId: string
  ) {
    return unwrapAccountingTransaction(handle).apAllocation.findMany({
      where: { tenantId, paymentId },
      select: { invoiceId: true, amount: true },
    });
  }

  async lockPayment(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    paymentId: string
  ): Promise<ApPaymentRow | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<ApPaymentRow[]>`
      SELECT * FROM "accounting_ap_payment"
      WHERE "tenant_id" = ${tenantId}
        AND "book_id" = ${bookId}::uuid
        AND "id" = ${paymentId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  /**
   * WP-05 STEP C (`FL-027`, closes the Step-B supplier-advance gap symmetric to
   * `AC-AR-02`): a payment's unallocated remainder is `amount − Σ(allocations)` —
   * derived, never stored — and `addAllocation` lets a POSTED payment surrender
   * part of it to a posted invoice under locks.
   */
  async paymentUnapplied(
    handle: AccountingTransactionHandle,
    tenantId: string,
    paymentId: string
  ): Promise<Prisma.Decimal> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      { unapplied: Prisma.Decimal }[]
    >`
      SELECT p."amount" - COALESCE(SUM(a."amount"), 0) AS unapplied
      FROM "accounting_ap_payment" p
      LEFT JOIN "accounting_ap_allocation" a
        ON a."payment_id" = p."id" AND a."tenant_id" = p."tenant_id"
      WHERE p."tenant_id" = ${tenantId} AND p."id" = ${paymentId}::uuid
      GROUP BY p."id", p."amount"`;
    return rows[0]?.unapplied ?? new Prisma.Decimal('0');
  }

  async addAllocation(
    handle: AccountingTransactionHandle,
    tenantId: string,
    paymentId: string,
    invoiceId: string,
    amount: Prisma.Decimal
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).apAllocation.create({
      data: { tenantId, paymentId, invoiceId, amount },
    });
  }

  /** Posted payments carrying a positive unallocated remainder — the advance list. */
  async listUnappliedPayments(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId?: string
  ): Promise<readonly (ApPaymentRow & { unapplied: Prisma.Decimal })[]> {
    return unwrapAccountingTransaction(handle).$queryRaw<
      (ApPaymentRow & { unapplied: Prisma.Decimal })[]
    >`
      SELECT p.*, p."business_date" AS "businessDate",
        p."amount" - COALESCE(SUM(a."amount"), 0) AS unapplied
      FROM "accounting_ap_payment" p
      LEFT JOIN "accounting_ap_allocation" a
        ON a."payment_id" = p."id" AND a."tenant_id" = p."tenant_id"
      WHERE p."tenant_id" = ${tenantId}
        AND p."book_id" = ${bookId}::uuid
        AND p."status" = 'POSTED'
        AND (${partyId ?? ''} = '' OR p."party_id" = ${partyId ?? '00000000-0000-0000-0000-000000000000'}::uuid)
      GROUP BY p."id"
      HAVING p."amount" - COALESCE(SUM(a."amount"), 0) > 0
      ORDER BY p."business_date"`;
  }

  async transitionPayment(
    handle: AccountingTransactionHandle,
    tenantId: string,
    paymentId: string,
    from: readonly string[],
    data: Prisma.ApPaymentUncheckedUpdateInput
  ): Promise<boolean> {
    const result = await unwrapAccountingTransaction(handle).apPayment.updateMany({
      where: { tenantId, id: paymentId, status: { in: [...from] as never[] } },
      data,
    });
    return result.count === 1;
  }

  /**
   * Outstanding per invoice: `total − Σ(allocations belonging to POSTED payments)`.
   * Computed — INV-27's rule applied one level down: a stored paid_amount would be a
   * balance that can drift.
   */
  async invoiceOutstanding(
    handle: AccountingTransactionHandle,
    tenantId: string,
    invoiceId: string
  ): Promise<Prisma.Decimal> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      { outstanding: Prisma.Decimal }[]
    >`
      SELECT i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE p."status" = 'POSTED'), 0) AS outstanding
      FROM "accounting_ap_invoice" i
      LEFT JOIN "accounting_ap_allocation" a
        ON a."invoice_id" = i."id" AND a."tenant_id" = i."tenant_id"
      LEFT JOIN "accounting_ap_payment" p
        ON p."id" = a."payment_id" AND p."tenant_id" = a."tenant_id"
      WHERE i."tenant_id" = ${tenantId} AND i."id" = ${invoiceId}::uuid
      GROUP BY i."id", i."total_amount"`;
    return rows[0]?.outstanding ?? new Prisma.Decimal('0');
  }

  /** AP aging: posted-state invoices (POSTED or PARTIALLY_PAID) with their outstanding. */
  async listOpenInvoices(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId?: string
  ): Promise<readonly (ApInvoiceRow & { outstanding: Prisma.Decimal })[]> {
    return unwrapAccountingTransaction(handle).$queryRaw<
      (ApInvoiceRow & { outstanding: Prisma.Decimal })[]
    >`
      SELECT i.*, i."due_date" AS "dueDate", i."business_date" AS "businessDate",
        i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE p."status" = 'POSTED'), 0) AS outstanding
      FROM "accounting_ap_invoice" i
      LEFT JOIN "accounting_ap_allocation" a
        ON a."invoice_id" = i."id" AND a."tenant_id" = i."tenant_id"
      LEFT JOIN "accounting_ap_payment" p
        ON p."id" = a."payment_id" AND p."tenant_id" = a."tenant_id"
      WHERE i."tenant_id" = ${tenantId}
        AND i."book_id" = ${bookId}::uuid
        AND i."status" IN ('POSTED', 'PARTIALLY_PAID')
        AND (${partyId ?? ''} = '' OR i."party_id" = ${partyId ?? '00000000-0000-0000-0000-000000000000'}::uuid)
      GROUP BY i."id", i."total_amount"
      HAVING i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE p."status" = 'POSTED'), 0) > 0
      ORDER BY i."due_date" NULLS LAST, i."business_date"`;
  }

  /** Approved-but-unposted documents whose idempotency key already has an ACCEPTED result (FL-025 recovery). */
  async listApprovedInvoicesWithKey(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<readonly ApInvoiceRow[]> {
    return unwrapAccountingTransaction(handle).apInvoice.findMany({
      where: { tenantId, bookId, status: 'APPROVED', idempotencyKey: { not: null } },
    });
  }

  async listApprovedPaymentsWithKey(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<readonly ApPaymentRow[]> {
    return unwrapAccountingTransaction(handle).apPayment.findMany({
      where: { tenantId, bookId, status: 'APPROVED', idempotencyKey: { not: null } },
    });
  }
}
