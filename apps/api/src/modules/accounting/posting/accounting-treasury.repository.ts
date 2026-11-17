/**
 * PHASE 6 — TREASURY DATA ACCESS (domain §2.4, A11–A14).
 *
 * The same rules as `accounting-ap.repository.ts`: every delegate call carries
 * `tenantId`; document rows mutate only through guarded `updateMany` transitions;
 * the ledger itself is never touched here — all GL effects go through the writer.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';

export interface TreasuryAccountRow {
  readonly id: string;
  readonly bookId: string;
  readonly kind: 'CASH' | 'BANK';
  readonly name: string;
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly currency: string;
  readonly glAccountIdentityId: string;
  readonly overdraftLimit: Prisma.Decimal;
}

type Client = ReturnType<typeof unwrapAccountingTransaction>;

@Injectable()
export class AccountingTreasuryRepository {
  prisma(h: AccountingTransactionHandle): Client {
    return unwrapAccountingTransaction(h);
  }

  // ------------------------------------------------------------- accounts

  async createAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).treasuryAccount.create({
      data: { ...data, tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async findAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<TreasuryAccountRow | null> {
    return this.prisma(h).treasuryAccount.findFirst({ where: { tenantId, bookId, id } });
  }

  async listAccounts(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    kind?: 'CASH' | 'BANK'
  ): Promise<readonly TreasuryAccountRow[]> {
    return this.prisma(h).treasuryAccount.findMany({
      where: { tenantId, bookId, ...(kind ? { kind } : {}) },
      orderBy: { name: 'asc' },
    });
  }

  async setAccountStatus(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    status: 'ACTIVE' | 'INACTIVE'
  ): Promise<void> {
    await this.prisma(h).treasuryAccount.updateMany({
      where: { tenantId, bookId, id },
      data: { status },
    });
  }

  /** Derived GL balance of one treasury account: sum(debit - credit) on its posted lines. */
  async glBalance(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<Prisma.Decimal> {
    const rows = await this.prisma(h).$queryRaw<[{ total: Prisma.Decimal | null }]>`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS total
      FROM accounting_journal_line l
      JOIN accounting_journal_entry e ON e.id = l.entry_id
      WHERE l.tenant_id = ${tenantId} AND l.book_id = ${bookId}::uuid
        AND l.account_identity_id = ${accountIdentityId}::uuid
        AND e.status = 'POSTED'`;
    return rows[0].total ?? new Prisma.Decimal('0');
  }

  /** The chart reference for an account inside THIS book's pinned chart version. */
  async accountIdentity(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<{ code: string; normalBalance: string; isPostingCapable: boolean } | null> {
    const rows = await this.prisma(h).$queryRaw<
      { code: string; normal_balance: string; is_posting_capable: boolean }[]
    >`
      SELECT r.code, r.normal_balance, r.is_posting_capable
      FROM accounting_account_reference r
      JOIN accounting_book b ON b.tenant_id = r.tenant_id AND b.chart_version_id = r.chart_version_id
      WHERE r.tenant_id = ${tenantId} AND r.account_identity_id = ${accountIdentityId}::uuid
        AND b.id = ${bookId}::uuid`;
    const row = rows[0];
    if (!row) return null;
    return {
      code: row.code,
      normalBalance: row.normal_balance,
      isPostingCapable: row.is_posting_capable,
    };
  }

  // ------------------------------------------------------------- documents

  async createDoc(
    h: AccountingTransactionHandle,
    tenantId: string,
    table: 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer',
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await (
      this.prisma(h) as never as Record<string, { create: (a: never) => Promise<{ id: string }> }>
    )[table].create({
      data: { ...(data as object), tenantId },
    } as never);
    return row.id;
  }

  async findDoc<T = Record<string, unknown>>(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    table: 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer',
    id: string
  ): Promise<T | null> {
    return (
      this.prisma(h) as never as Record<string, { findFirst: (a: never) => Promise<T | null> }>
    )[table].findFirst({ where: { tenantId, bookId, id } } as never);
  }

  async listDocs(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    table: 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer'
  ): Promise<readonly Record<string, unknown>[]> {
    return (
      this.prisma(h) as never as Record<
        string,
        { findMany: (a: never) => Promise<Record<string, unknown>[]> }
      >
    )[table].findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    } as never);
  }

  /** Guarded transition — false means the precondition failed (state raced or actor wrong). */
  async transitionDoc(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    table: 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer',
    id: string,
    from: readonly string[],
    data: Record<string, unknown>
  ): Promise<boolean> {
    const count = await (
      this.prisma(h) as never as Record<
        string,
        { updateMany: (a: never) => Promise<{ count: number }> }
      >
    )[table].updateMany({
      where: { tenantId, bookId, id, status: { in: [...from] } },
      data,
    } as never);
    return count.count === 1;
  }

  // ------------------------------------------------------------- cheques

  async createCheck(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).treasuryCheck.create({
      data: { ...(data as object), tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async findCheck(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<{
    id: string;
    status: string;
    treasuryAccountId: string;
    amount: Prisma.Decimal;
    direction: string;
    number: string;
  } | null> {
    return this.prisma(h).treasuryCheck.findFirst({ where: { tenantId, bookId, id } });
  }

  async listChecks(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).treasuryCheck.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async lockCheck(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<{
    id: string;
    status: string;
    treasuryAccountId: string;
    amount: Prisma.Decimal;
    direction: string;
    number: string;
  } | null> {
    const rows = await this.prisma(h).$queryRaw<
      [
        {
          id: string;
          status: string;
          treasury_account_id: string;
          amount: Prisma.Decimal;
          direction: string;
          number: string;
        },
      ]
    >`
      SELECT id, status, treasury_account_id, amount, direction, number
      FROM accounting_treasury_check WHERE tenant_id = ${tenantId} AND book_id = ${bookId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
    const r = rows[0];
    return r
      ? {
          id: r.id,
          status: r.status,
          treasuryAccountId: r.treasury_account_id,
          amount: r.amount,
          direction: r.direction,
          number: r.number,
        }
      : null;
  }

  async checkSequence(h: AccountingTransactionHandle, checkId: string): Promise<number> {
    const rows = await this.prisma(h).$queryRaw<[{ n: number }]>`
      SELECT COALESCE(MAX(sequence), 0) AS n FROM accounting_treasury_check_event WHERE check_id = ${checkId}::uuid`;
    return rows[0].n;
  }

  async appendCheckEvent(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await this.prisma(h).treasuryCheckEvent.create({
      data: { ...(data as object), tenantId } as never,
    });
  }

  async transitionCheck(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    from: readonly string[],
    status: string
  ): Promise<boolean> {
    const count = await this.prisma(h).treasuryCheck.updateMany({
      where: { tenantId, bookId, id, status: { in: [...from] } as never },
      data: { status: status as never },
    });
    return count.count === 1;
  }

  // ------------------------------------------------------------- statements

  async createStatement(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).bankStatement.create({
      data: { ...(data as object), tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async createStatementLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.prisma(h).bankStatementLine.create({
        data: { ...(data as object), tenantId } as never,
      });
    } catch (error) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_STATEMENT_DUPLICATE,
        'A bank statement row with this dedup key already exists for this account.',
        { dedupKey: String(data['dedupKey'] ?? '') }
      );
    }
  }

  async findStatement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    return this.prisma(h).bankStatement.findFirst({
      where: { tenantId, bookId, id },
      include: { lines: { orderBy: { rowNo: 'asc' } } },
    });
  }

  async listStatements(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).bankStatement.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async updateStatementLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await this.prisma(h).bankStatementLine.updateMany({ where: { tenantId, bookId, id }, data });
  }

  /** Posted GL lines on this account, for matching (debit positive, credit negative by caller). */
  async ledgerLines(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<
    readonly {
      id: string;
      debit: Prisma.Decimal;
      credit: Prisma.Decimal;
      businessDate: Date;
      description: string | null;
    }[]
  > {
    return this.prisma(h).$queryRaw<
      {
        id: string;
        debit: Prisma.Decimal;
        credit: Prisma.Decimal;
        business_date: Date;
        description: string | null;
      }[]
    >`
      SELECT l.id, l.debit, l.credit, e.business_date, e.description
      FROM accounting_journal_line l
      JOIN accounting_journal_entry e ON e.id = l.entry_id
      WHERE l.tenant_id = ${tenantId} AND l.book_id = ${bookId}::uuid
        AND l.account_identity_id = ${accountIdentityId}::uuid AND e.status = 'POSTED'`.then(
      (rows) =>
        rows.map((r) => ({
          id: r.id,
          debit: r.debit,
          credit: r.credit,
          businessDate: r.business_date,
          description: r.description,
        }))
    );
  }

  async linesByState(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    statementId: string,
    state?: string
  ) {
    return this.prisma(h).bankStatementLine.findMany({
      where: { tenantId, bookId, statementId, ...(state ? { state: state as never } : {}) },
    });
  }

  // ------------------------------------------------------------- reconciliation

  async createReconciliation(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).bankReconciliation.create({
      data: { ...(data as object), tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async findReconciliation(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    return this.prisma(h).bankReconciliation.findFirst({ where: { tenantId, bookId, id } });
  }

  /** P6.1 — serialize every match/mutation of one reconciliation on its row. */
  async lockReconciliation(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ): Promise<void> {
    await this.prisma(h).$queryRaw`
      SELECT id FROM accounting_bank_reconciliation
      WHERE tenant_id = ${tenantId} AND book_id = ${bookId}::uuid AND id = ${id}::uuid
      FOR UPDATE`;
  }

  /** Atomic UNMATCHED→MATCHED claim — refuses if the row is no longer unmatched. */
  async claimLineMatch(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    lineId: string,
    journalLineId: string
  ): Promise<boolean> {
    const res = await this.prisma(h).bankStatementLine.updateMany({
      where: { tenantId, bookId, id: lineId, state: 'UNMATCHED' },
      data: { state: 'MATCHED', matchedJournalLineId: journalLineId },
    });
    return res.count === 1;
  }

  async listReconciliations(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).bankReconciliation.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async transitionReconciliation(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    from: readonly string[],
    data: Record<string, unknown>
  ): Promise<boolean> {
    const count = await this.prisma(h).bankReconciliation.updateMany({
      where: { tenantId, bookId, id, status: { in: [...from] } as never },
      data,
    });
    return count.count === 1;
  }

  // ------------------------------------------------------------- petty cash

  async createFund(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).pettyFund.create({
      data: { ...(data as object), tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async findFund(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return this.prisma(h).pettyFund.findFirst({ where: { tenantId, bookId, id } });
  }

  async listFunds(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).pettyFund.findMany({
      where: { tenantId, bookId },
      orderBy: { name: 'asc' },
    });
  }

  async setFundFloat(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    floatAmount: Prisma.Decimal
  ): Promise<void> {
    await this.prisma(h).pettyFund.updateMany({
      where: { tenantId, bookId, id },
      data: { floatAmount },
    });
  }

  async createVoucher(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ): Promise<string> {
    const row = await this.prisma(h).pettyVoucher.create({
      data: { ...(data as object), tenantId } as never,
      select: { id: true },
    });
    return row.id;
  }

  async findVoucher(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return this.prisma(h).pettyVoucher.findFirst({ where: { tenantId, bookId, id } });
  }

  async listVouchers(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    fundId?: string
  ) {
    return this.prisma(h).pettyVoucher.findMany({
      where: { tenantId, bookId, ...(fundId ? { fundId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async transitionVoucher(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string,
    from: readonly string[],
    data: Record<string, unknown>
  ): Promise<boolean> {
    const count = await this.prisma(h).pettyVoucher.updateMany({
      where: { tenantId, bookId, id, status: { in: [...from] } as never },
      data,
    });
    return count.count === 1;
  }
}
