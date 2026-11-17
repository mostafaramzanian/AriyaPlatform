/**
 * PHASE 7A — TAX DATA ACCESS (FL-032).
 *
 * Same rules as the AP/treasury repositories: every delegate call carries
 * `tenantId`; policy rows mutate only through guarded `updateMany` transitions;
 * computed snapshots are insert-only — a snapshot written at submit is never
 * rewritten, so the posted journal always derives from the stored fact.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

export interface TaxCodeRow {
  readonly id: string;
  readonly code: string;
  readonly side: 'INPUT' | 'OUTPUT' | 'BOTH';
  readonly kind: 'STANDARD' | 'REDUCED' | 'ZERO_RATED' | 'EXEMPT' | 'OUTSIDE_SCOPE' | 'WITHHOLDING';
  readonly rate: Prisma.Decimal;
  readonly recoverable: boolean;
  readonly accountIdentityId: string | null;
  readonly withholdingAccountId: string | null;
  readonly reportingClass: string;
}

export interface TaxPolicyRow {
  readonly id: string;
  readonly version: number;
  readonly status: string;
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
  readonly jurisdiction: string | null;
  readonly codes: readonly TaxCodeRow[];
}

export interface LineTaxWrite {
  readonly invoiceId: string;
  readonly lineId: string;
  readonly taxCode: string;
  readonly kind: string;
  readonly rateApplied: Prisma.Decimal;
  readonly baseAmount: Prisma.Decimal;
  readonly taxAmount: Prisma.Decimal;
  readonly pricesInclusive: boolean;
  readonly recoverable: boolean;
  readonly accountIdentityId: string | null;
  readonly withholdingAccountId: string | null;
  readonly reportingClass: string;
  readonly policyVersionId: string;
}

type Client = ReturnType<typeof unwrapAccountingTransaction>;

@Injectable()
export class AccountingTaxRepository {
  prisma(h: AccountingTransactionHandle): Client {
    return unwrapAccountingTransaction(h);
  }

  /** Book-scoped account reference: posts only if the account is in the book's accepted chart. */
  async accountIdentity(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<{ code: string; normalBalance: string; isPostingCapable: boolean } | null> {
    const rows = await this.prisma(h).$queryRaw<{ code: string; normal_balance: string; is_posting_capable: boolean }[]>`
      SELECT r.code, r.normal_balance, r.is_posting_capable
      FROM accounting_account_reference r
      JOIN accounting_book b ON b.tenant_id = r.tenant_id AND b.chart_version_id = r.chart_version_id
      WHERE r.tenant_id = ${tenantId} AND r.account_identity_id = ${accountIdentityId}::uuid
        AND b.id = ${bookId}::uuid`;
    const row = rows[0];
    return row
      ? { code: row.code, normalBalance: row.normal_balance, isPostingCapable: row.is_posting_capable }
      : null;
  }

  // ------------------------------------------------------------- policy CRUD

  async createPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    input: {
      effectiveFrom: Date;
      effectiveTo: Date | null;
      jurisdiction: string | null;
      notes: string | null;
      createdBy: string;
      codes: readonly Record<string, unknown>[];
    }
  ) {
    const max = await this.prisma(h).taxPolicy.aggregate({
      where: { tenantId, bookId },
      _max: { version: true },
    });
    return this.prisma(h).taxPolicy.create({
      data: {
        tenantId,
        bookId,
        version: (max._max.version ?? 0) + 1,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo,
        jurisdiction: input.jurisdiction,
        notes: input.notes,
        createdBy: input.createdBy,
        codes: { create: input.codes as never },
      },
      include: { codes: true },
    });
  }

  async findPolicy(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return this.prisma(h).taxPolicy.findFirst({
      where: { tenantId, bookId, id },
      include: { codes: { orderBy: { lineNo: 'asc' } } },
    });
  }

  async listPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).taxPolicy.findMany({
      where: { tenantId, bookId },
      orderBy: { version: 'desc' },
      include: { codes: { orderBy: { lineNo: 'asc' } } },
    });
  }

  /** Guarded lifecycle transition — refuses when the row left `from`. */
  async transitionPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: readonly string[],
    data: Record<string, unknown>
  ): Promise<boolean> {
    const res = await this.prisma(h).taxPolicy.updateMany({
      where: { tenantId, id, status: { in: from as never } },
      data: data as never,
    });
    return res.count === 1;
  }

  /** The PUBLISHED policy governing `businessDate`: greatest effectiveFrom ≤ date. */
  async effectivePolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    businessDate: Date
  ): Promise<TaxPolicyRow | null> {
    return this.prisma(h).taxPolicy.findFirst({
      where: {
        tenantId,
        bookId,
        status: 'PUBLISHED',
        effectiveFrom: { lte: businessDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: businessDate } }],
      },
      orderBy: { effectiveFrom: 'desc' },
      include: { codes: { orderBy: { lineNo: 'asc' } } },
    });
  }

  // ------------------------------------------------------------- snapshots

  async writeApLineTaxes(
    h: AccountingTransactionHandle,
    tenantId: string,
    rows: readonly LineTaxWrite[]
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma(h).apInvoiceLineTax.createMany({
      data: rows.map((r) => ({ ...r, tenantId })) as never,
    });
  }

  async writeArLineTaxes(
    h: AccountingTransactionHandle,
    tenantId: string,
    rows: readonly LineTaxWrite[]
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.prisma(h).arInvoiceLineTax.createMany({
      data: rows.map((r) => ({ ...r, tenantId })) as never,
    });
  }

  async apLineTaxes(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    return this.prisma(h).apInvoiceLineTax.findMany({ where: { tenantId, invoiceId } });
  }

  async arLineTaxes(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    return this.prisma(h).arInvoiceLineTax.findMany({ where: { tenantId, invoiceId } });
  }

  /** Draft-only reset — submitting recomputes and replaces the draft snapshot set. */
  async clearApLineTaxes(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    await this.prisma(h).apInvoiceLineTax.deleteMany({ where: { tenantId, invoiceId } });
  }

  async clearArLineTaxes(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    await this.prisma(h).arInvoiceLineTax.deleteMany({ where: { tenantId, invoiceId } });
  }

  /** Reporting: snapshot totals per reporting class for POSTED invoices in a window. */
  async apTaxTotals(h: AccountingTransactionHandle, tenantId: string, bookId: string, from: Date, to: Date) {
    return this.prisma(h).$queryRaw<{ reporting_class: string; base: Prisma.Decimal; tax: Prisma.Decimal; n: number }[]>`
      SELECT t.reporting_class, SUM(t.base_amount) AS base, SUM(t.tax_amount) AS tax, COUNT(*)::int AS n
      FROM accounting_ap_invoice_line_tax t
      JOIN accounting_ap_invoice i ON i.id = t.invoice_id AND i.tenant_id = t.tenant_id
      WHERE t.tenant_id = ${tenantId} AND i.book_id = ${bookId}::uuid
        AND i.status IN ('POSTED','PARTIALLY_PAID','PAID')
        AND i.business_date >= ${from}::date AND i.business_date <= ${to}::date
      GROUP BY t.reporting_class`;
  }

  async arTaxTotals(h: AccountingTransactionHandle, tenantId: string, bookId: string, from: Date, to: Date) {
    return this.prisma(h).$queryRaw<{ reporting_class: string; base: Prisma.Decimal; tax: Prisma.Decimal; n: number }[]>`
      SELECT t.reporting_class, SUM(t.base_amount) AS base, SUM(t.tax_amount) AS tax, COUNT(*)::int AS n
      FROM accounting_ar_invoice_line_tax t
      JOIN accounting_ar_invoice i ON i.id = t.invoice_id AND i.tenant_id = t.tenant_id
      WHERE t.tenant_id = ${tenantId} AND i.book_id = ${bookId}::uuid
        AND i.status IN ('POSTED','PAID')
        AND i.business_date >= ${from}::date AND i.business_date <= ${to}::date
      GROUP BY t.reporting_class`;
  }
}
