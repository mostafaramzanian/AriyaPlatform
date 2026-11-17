/**
 * WP-05 STEP C — PARTY & AR DATA ACCESS (`FL-027`).
 *
 * Identical discipline to `accounting-ap.repository.ts`: every delegate call
 * carries `tenantId`, locks name table and scope, no journal-row write exists
 * here. Subledger documents are mutable through their own status transitions.
 *
 * UNAPPLIED RECEIPTS (`AC-AR-02`): a receipt may exceed its allocations. The
 * remainder is derived — `amount − Σ(its allocations)` — never stored; adding an
 * allocation to a POSTED receipt is a write on THIS file's allocation table only
 * (the journal entry already settled the full amount), under per-invoice locks.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import type { PartyRow } from './accounting-ap.repository';

export interface ArInvoiceRow {
  readonly id: string;
  readonly bookId: string;
  readonly partyId: string;
  readonly journalId: string | null;
  readonly invoiceNumber: string;
  readonly customerRef: string | null;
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

export interface ArReceiptRow {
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
export class AccountingArRepository {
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

  /** Party lookup stays on the AP-owned repository's shape; this one delegates to the same table. */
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

  // --------------------------------------------------------------- invoices

  async createInvoice(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ArInvoiceUncheckedCreateInput,
    lines: readonly Omit<Prisma.ArInvoiceLineUncheckedCreateInput, 'invoiceId' | 'tenantId'>[]
  ): Promise<string> {
    const client = unwrapAccountingTransaction(handle);
    try {
      const row = await client.arInvoice.create({
        data: {
          ...data,
          tenantId,
          lines: { create: lines.map((line) => ({ ...line, tenantId })) },
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.AR_INVOICE_DUPLICATE,
          'An invoice with this number already exists for this customer in this book.',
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
  ): Promise<ArInvoiceRow | null> {
    return unwrapAccountingTransaction(handle).arInvoice.findFirst({
      where: { tenantId, bookId, id: invoiceId },
    });
  }

  /** P7 — the raw line set the tax engine snapshots at submit. */
  async invoiceLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    invoiceId: string
  ) {
    return unwrapAccountingTransaction(handle).arInvoiceLine.findMany({
      where: { tenantId, invoiceId },
      orderBy: { lineNo: 'asc' },
    });
  }

  async findInvoiceWithLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ) {
    return unwrapAccountingTransaction(handle).arInvoice.findFirst({
      where: { tenantId, bookId, id: invoiceId },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
  }

  async listInvoices(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    params: { readonly partyId?: string; readonly status?: string }
  ): Promise<readonly ArInvoiceRow[]> {
    return unwrapAccountingTransaction(handle).arInvoice.findMany({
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
  ): Promise<ArInvoiceRow | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<ArInvoiceRow[]>`
      SELECT * FROM "accounting_ar_invoice"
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
    data: Prisma.ArInvoiceUncheckedUpdateInput
  ): Promise<boolean> {
    const result = await unwrapAccountingTransaction(handle).arInvoice.updateMany({
      where: { tenantId, id: invoiceId, status: { in: [...from] as never[] } },
      data,
    });
    return result.count === 1;
  }

  // --------------------------------------------------------------- receipts

  async createReceipt(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ArReceiptUncheckedCreateInput,
    allocations: readonly { invoiceId: string; amount: string }[]
  ): Promise<string> {
    const client = unwrapAccountingTransaction(handle);
    const row = await client.arReceipt.create({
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

  async findReceipt(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptId: string
  ): Promise<ArReceiptRow | null> {
    return unwrapAccountingTransaction(handle).arReceipt.findFirst({
      where: { tenantId, bookId, id: receiptId },
    });
  }

  async lockReceipt(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptId: string
  ): Promise<ArReceiptRow | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<ArReceiptRow[]>`
      SELECT * FROM "accounting_ar_receipt"
      WHERE "tenant_id" = ${tenantId}
        AND "book_id" = ${bookId}::uuid
        AND "id" = ${receiptId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  async listReceipts(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    params: { readonly partyId?: string; readonly status?: string }
  ): Promise<readonly ArReceiptRow[]> {
    return unwrapAccountingTransaction(handle).arReceipt.findMany({
      where: {
        tenantId,
        bookId,
        ...(params.partyId ? { partyId: params.partyId } : {}),
        ...(params.status ? { status: params.status as never } : {}),
      },
      orderBy: { businessDate: 'asc' },
    });
  }

  async listReceiptAllocations(
    handle: AccountingTransactionHandle,
    tenantId: string,
    receiptId: string
  ) {
    return unwrapAccountingTransaction(handle).arAllocation.findMany({
      where: { tenantId, receiptId },
      select: { invoiceId: true, amount: true },
    });
  }

  async transitionReceipt(
    handle: AccountingTransactionHandle,
    tenantId: string,
    receiptId: string,
    from: readonly string[],
    data: Prisma.ArReceiptUncheckedUpdateInput
  ): Promise<boolean> {
    const result = await unwrapAccountingTransaction(handle).arReceipt.updateMany({
      where: { tenantId, id: receiptId, status: { in: [...from] as never[] } },
      data,
    });
    return result.count === 1;
  }

  // ------------------------------------------------------------- allocations

  /**
   * Outstanding per invoice: `total − Σ(allocations belonging to POSTED receipts)`.
   * Computed — the same INV-27 rule AP applies.
   */
  async invoiceOutstanding(
    handle: AccountingTransactionHandle,
    tenantId: string,
    invoiceId: string
  ): Promise<Prisma.Decimal> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      { outstanding: Prisma.Decimal }[]
    >`
      SELECT i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE r."status" = 'POSTED'), 0) AS outstanding
      FROM "accounting_ar_invoice" i
      LEFT JOIN "accounting_ar_allocation" a
        ON a."invoice_id" = i."id" AND a."tenant_id" = i."tenant_id"
      LEFT JOIN "accounting_ar_receipt" r
        ON r."id" = a."receipt_id" AND r."tenant_id" = a."tenant_id"
      WHERE i."tenant_id" = ${tenantId} AND i."id" = ${invoiceId}::uuid
      GROUP BY i."id", i."total_amount"`;
    return rows[0]?.outstanding ?? new Prisma.Decimal('0');
  }

  /**
   * Unapplied remainder of a receipt: `amount − Σ(its allocations)`.
   * This IS the customer advance / unapplied receipt — derived, never stored.
   */
  async receiptUnapplied(
    handle: AccountingTransactionHandle,
    tenantId: string,
    receiptId: string
  ): Promise<Prisma.Decimal> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      { unapplied: Prisma.Decimal }[]
    >`
      SELECT r."amount" - COALESCE(SUM(a."amount"), 0) AS unapplied
      FROM "accounting_ar_receipt" r
      LEFT JOIN "accounting_ar_allocation" a
        ON a."receipt_id" = r."id" AND a."tenant_id" = r."tenant_id"
      WHERE r."tenant_id" = ${tenantId} AND r."id" = ${receiptId}::uuid
      GROUP BY r."id", r."amount"`;
    return rows[0]?.unapplied ?? new Prisma.Decimal('0');
  }

  /** Add an allocation to an EXISTING receipt (the unapplied-remainder application, AC-AR-02). */
  async addAllocation(
    handle: AccountingTransactionHandle,
    tenantId: string,
    receiptId: string,
    invoiceId: string,
    amount: Prisma.Decimal
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).arAllocation.create({
      data: { tenantId, receiptId, invoiceId, amount },
    });
  }

  /** AR aging: posted-state invoices (POSTED or PARTIALLY_PAID) with their outstanding. */
  async listOpenInvoices(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId?: string
  ): Promise<readonly (ArInvoiceRow & { outstanding: Prisma.Decimal })[]> {
    return unwrapAccountingTransaction(handle).$queryRaw<
      (ArInvoiceRow & { outstanding: Prisma.Decimal })[]
    >`
      SELECT i.*, i."due_date" AS "dueDate", i."business_date" AS "businessDate",
        i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE r."status" = 'POSTED'), 0) AS outstanding
      FROM "accounting_ar_invoice" i
      LEFT JOIN "accounting_ar_allocation" a
        ON a."invoice_id" = i."id" AND a."tenant_id" = i."tenant_id"
      LEFT JOIN "accounting_ar_receipt" r
        ON r."id" = a."receipt_id" AND r."tenant_id" = a."tenant_id"
      WHERE i."tenant_id" = ${tenantId}
        AND i."book_id" = ${bookId}::uuid
        AND i."status" IN ('POSTED', 'PARTIALLY_PAID')
        AND (${partyId ?? ''} = '' OR i."party_id" = ${partyId ?? '00000000-0000-0000-0000-000000000000'}::uuid)
      GROUP BY i."id", i."total_amount"
      HAVING i."total_amount" - COALESCE(SUM(a."amount") FILTER (WHERE r."status" = 'POSTED'), 0) > 0
      ORDER BY i."due_date" NULLS LAST, i."business_date"`;
  }

  /** Posted receipts whose unapplied remainder is positive — the advance/unapplied list. */
  async listUnappliedReceipts(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    partyId?: string
  ): Promise<readonly (ArReceiptRow & { unapplied: Prisma.Decimal })[]> {
    return unwrapAccountingTransaction(handle).$queryRaw<
      (ArReceiptRow & { unapplied: Prisma.Decimal })[]
    >`
      SELECT r.*, r."business_date" AS "businessDate",
        r."amount" - COALESCE(SUM(a."amount"), 0) AS unapplied
      FROM "accounting_ar_receipt" r
      LEFT JOIN "accounting_ar_allocation" a
        ON a."receipt_id" = r."id" AND a."tenant_id" = r."tenant_id"
      WHERE r."tenant_id" = ${tenantId}
        AND r."book_id" = ${bookId}::uuid
        AND r."status" = 'POSTED'
        AND (${partyId ?? ''} = '' OR r."party_id" = ${partyId ?? '00000000-0000-0000-0000-000000000000'}::uuid)
      GROUP BY r."id"
      HAVING r."amount" - COALESCE(SUM(a."amount"), 0) > 0
      ORDER BY r."business_date"`;
  }

  /** Approved-but-unposted documents whose idempotency key already has an ACCEPTED result (FL-028 recovery). */
  async listApprovedInvoicesWithKey(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<readonly ArInvoiceRow[]> {
    return unwrapAccountingTransaction(handle).arInvoice.findMany({
      where: { tenantId, bookId, status: 'APPROVED', idempotencyKey: { not: null } },
    });
  }

  async listApprovedReceiptsWithKey(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<readonly ArReceiptRow[]> {
    return unwrapAccountingTransaction(handle).arReceipt.findMany({
      where: { tenantId, bookId, status: 'APPROVED', idempotencyKey: { not: null } },
    });
  }
}
