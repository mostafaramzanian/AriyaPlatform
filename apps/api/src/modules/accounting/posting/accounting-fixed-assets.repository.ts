/**
 * PHASE 7B — FIXED ASSETS DATA ACCESS (FL-033).
 *
 * Same rules as the AP/treasury/tax repositories: every delegate call carries
 * `tenantId`; document rows mutate only through guarded `updateMany`
 * transitions; computed depreciation lines are insert-only — a line written at
 * calculate is never rewritten, so the posted journal derives from stored fact.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

export interface AssetBookRow {
  readonly id: string;
  readonly assetId: string;
  readonly bookId: string;
  readonly status: string;
  readonly assetAccountId: string;
  readonly accumDepAccountId: string;
  readonly depExpenseAccountId: string;
  readonly clearingAccountId: string;
  readonly sourceApInvoiceId: string | null;
  readonly acquisitionCost: Prisma.Decimal;
  readonly residualValue: Prisma.Decimal;
  readonly usefulLifeMonths: number;
  readonly method: 'STRAIGHT_LINE' | 'DECLINING_BALANCE';
  readonly decliningFactor: Prisma.Decimal;
  readonly inServiceDate: Date;
  readonly accumulatedDepreciation: Prisma.Decimal;
  readonly impairmentTotal: Prisma.Decimal;
  readonly revaluationTotal: Prisma.Decimal;
  readonly acquisitionEntryId: string | null;
  readonly disposedAt: Date | null;
}

export interface AssetRow {
  readonly id: string;
  readonly assetNumber: string;
  readonly name: string;
  readonly categoryId: string | null;
  readonly costCenterValueId: string | null;
  readonly status: string;
  readonly inServiceDate: Date | null;
  readonly books: readonly AssetBookRow[];
}

export interface EventRow {
  readonly id: string;
  readonly assetId: string;
  readonly bookId: string | null;
  readonly assetBookId: string | null;
  readonly kind: string;
  readonly status: string;
  readonly payload: Prisma.JsonValue;
  readonly idempotencyKey: string | null;
  readonly postedEntryId: string | null;
  readonly preparedBy: string;
  readonly approvedBy: string | null;
}

export interface RunRow {
  readonly id: string;
  readonly bookId: string;
  readonly periodId: string;
  readonly businessDate: Date;
  readonly status: string;
  readonly totalAmount: Prisma.Decimal;
  readonly idempotencyKey: string | null;
  readonly journalId: string | null;
  readonly postedEntryId: string | null;
  readonly calculatedBy: string | null;
  readonly approvedBy: string | null;
  readonly createdBy: string;
  readonly lines: readonly RunLineRow[];
}

export interface RunLineRow {
  readonly id: string;
  readonly assetBookId: string;
  readonly assetNumber: string;
  readonly method: string;
  readonly amount: Prisma.Decimal;
  readonly accumAfter: Prisma.Decimal;
  readonly remainingAfter: Prisma.Decimal;
}

type Client = ReturnType<typeof unwrapAccountingTransaction>;

@Injectable()
export class AccountingFixedAssetsRepository {
  prisma(h: AccountingTransactionHandle): Client {
    return unwrapAccountingTransaction(h);
  }

  /** Book-scoped account reference: resolves only inside the book's accepted chart. */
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
    return row
      ? { code: row.code, normalBalance: row.normal_balance, isPostingCapable: row.is_posting_capable }
      : null;
  }

  async findJournalByCode(h: AccountingTransactionHandle, tenantId: string, bookId: string, code: string) {
    return this.prisma(h).journal.findFirst({ where: { tenantId, bookId, code } });
  }

  async findPeriodById(h: AccountingTransactionHandle, tenantId: string, bookId: string, periodId: string) {
    return this.prisma(h).accountingPeriod.findFirst({ where: { tenantId, bookId, id: periodId } });
  }

  /* ------------------------------------------------------------ categories */

  async createCategory(h: AccountingTransactionHandle, tenantId: string, input: { code: string; title: string }) {
    return this.prisma(h).fixedAssetCategory.create({ data: { tenantId, ...input } });
  }

  async listCategories(h: AccountingTransactionHandle, tenantId: string) {
    return this.prisma(h).fixedAssetCategory.findMany({ where: { tenantId }, orderBy: { code: 'asc' } });
  }

  /* --------------------------------------------------------------- assets */

  async createAsset(h: AccountingTransactionHandle, tenantId: string, data: Prisma.FixedAssetUncheckedCreateInput) {
    return this.prisma(h).fixedAsset.create({ data });
  }

  async findAsset(h: AccountingTransactionHandle, tenantId: string, assetId: string): Promise<AssetRow | null> {
    return this.prisma(h).fixedAsset.findFirst({
      where: { tenantId, id: assetId },
      include: { books: { orderBy: { bookId: 'asc' } } },
    }) as Promise<AssetRow | null>;
  }

  async findAssetByNumber(h: AccountingTransactionHandle, tenantId: string, assetNumber: string) {
    return this.prisma(h).fixedAsset.findFirst({ where: { tenantId, assetNumber } });
  }

  async listAssets(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    filter: { status?: string }
  ) {
    return this.prisma(h).fixedAsset.findMany({
      // Master register is tenant-wide; the per-book valuation rides on the
      // `books` include. A freshly registered asset has no valuation in any
      // book yet and must still be listed so it can be acquired into a book.
      where: { tenantId, ...(filter.status ? { status: filter.status as never } : {}) },
      include: { books: { where: { bookId } }, category: true },
      orderBy: { assetNumber: 'asc' },
    });
  }

  /** Lock an asset row FOR UPDATE inside the caller's transaction. */
  async lockAsset(h: AccountingTransactionHandle, tenantId: string, assetId: string) {
    const rows = await this.prisma(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_fixed_asset
      WHERE tenant_id = ${tenantId} AND id = ${assetId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  async updateAsset(
    h: AccountingTransactionHandle,
    tenantId: string,
    assetId: string,
    data: Prisma.FixedAssetUncheckedUpdateInput
  ) {
    return this.prisma(h).fixedAsset.updateMany({ where: { tenantId, id: assetId }, data });
  }

  /* -------------------------------------------------------------- books */

  async createAssetBook(h: AccountingTransactionHandle, tenantId: string, data: Prisma.FixedAssetBookUncheckedCreateInput) {
    return this.prisma(h).fixedAssetBook.create({ data });
  }

  async findAssetBook(h: AccountingTransactionHandle, tenantId: string, bookId: string, assetBookId: string) {
    return this.prisma(h).fixedAssetBook.findFirst({ where: { tenantId, id: assetBookId, bookId } });
  }

  async findAssetBookByAsset(h: AccountingTransactionHandle, tenantId: string, bookId: string, assetId: string) {
    return this.prisma(h).fixedAssetBook.findFirst({ where: { tenantId, bookId, assetId } });
  }

  /** Lock a book valuation row FOR UPDATE inside the caller's transaction. */
  async lockAssetBook(h: AccountingTransactionHandle, tenantId: string, assetBookId: string): Promise<AssetBookRow | null> {
    const rows = await this.prisma(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_fixed_asset_book
      WHERE tenant_id = ${tenantId} AND id = ${assetBookId}::uuid
      FOR UPDATE`;
    if (!rows[0]) return null;
    return this.prisma(h).fixedAssetBook.findUnique({ where: { id: assetBookId } }) as Promise<AssetBookRow | null>;
  }

  /** Depreciation-eligible book rows: capitalized/depreciating, in service by `asOf`. */
  async eligibleBooks(h: AccountingTransactionHandle, tenantId: string, bookId: string, asOf: Date): Promise<AssetBookRow[]> {
    return this.prisma(h).fixedAssetBook.findMany({
      where: {
        tenantId,
        bookId,
        status: { in: ['CAPITALIZED', 'DEPRECIATING'] },
        inServiceDate: { lte: asOf },
        OR: [{ disposedAt: null }, { disposedAt: { gte: asOf } }],
      },
      orderBy: { id: 'asc' },
    }) as Promise<AssetBookRow[]>;
  }

  /** Guarded book mutation — every lifecycle write goes through this. */
  async transitionAssetBook(
    h: AccountingTransactionHandle,
    tenantId: string,
    assetBookId: string,
    from: readonly string[],
    data: Prisma.FixedAssetBookUncheckedUpdateManyInput
  ) {
    const res = await this.prisma(h).fixedAssetBook.updateMany({
      where: { tenantId, id: assetBookId, status: { in: from as never[] } },
      data,
    });
    return res.count === 1;
  }

  async adjustAccumulated(
    h: AccountingTransactionHandle,
    tenantId: string,
    assetBookId: string,
    delta: Prisma.Decimal
  ) {
    return this.prisma(h).$executeRaw`
      UPDATE accounting_fixed_asset_book
      SET accumulated_depreciation = accumulated_depreciation + ${delta}
      WHERE tenant_id = ${tenantId} AND id = ${assetBookId}::uuid`;
  }

  /* -------------------------------------------------------------- events */

  async createEvent(h: AccountingTransactionHandle, tenantId: string, data: Prisma.FixedAssetEventUncheckedCreateInput) {
    return this.prisma(h).fixedAssetEvent.create({ data });
  }

  async findEvent(h: AccountingTransactionHandle, tenantId: string, eventId: string): Promise<EventRow | null> {
    return this.prisma(h).fixedAssetEvent.findFirst({ where: { tenantId, id: eventId } }) as Promise<EventRow | null>;
  }

  async lockEvent(h: AccountingTransactionHandle, tenantId: string, eventId: string): Promise<EventRow | null> {
    const rows = await this.prisma(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_fixed_asset_event
      WHERE tenant_id = ${tenantId} AND id = ${eventId}::uuid
      FOR UPDATE`;
    if (!rows[0]) return null;
    return this.findEvent(h, tenantId, eventId);
  }

  async transitionEvent(
    h: AccountingTransactionHandle,
    tenantId: string,
    eventId: string,
    from: readonly string[],
    data: Prisma.FixedAssetEventUncheckedUpdateManyInput
  ) {
    const res = await this.prisma(h).fixedAssetEvent.updateMany({
      where: { tenantId, id: eventId, status: { in: from as never[] } },
      data,
    });
    return res.count === 1;
  }

  async listEvents(h: AccountingTransactionHandle, tenantId: string, assetId: string) {
    return this.prisma(h).fixedAssetEvent.findMany({
      where: { tenantId, assetId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /* ---------------------------------------------------------------- runs */

  async createRun(h: AccountingTransactionHandle, tenantId: string, data: Prisma.FixedAssetDepreciationRunUncheckedCreateInput) {
    return this.prisma(h).fixedAssetDepreciationRun.create({ data });
  }

  async findRun(h: AccountingTransactionHandle, tenantId: string, runId: string): Promise<RunRow | null> {
    return this.prisma(h).fixedAssetDepreciationRun.findFirst({
      where: { tenantId, id: runId },
      include: { lines: { orderBy: { assetNumber: 'asc' } } },
    }) as Promise<RunRow | null>;
  }

  async findRunForBookPeriod(h: AccountingTransactionHandle, tenantId: string, bookId: string, periodId: string) {
    return this.prisma(h).fixedAssetDepreciationRun.findFirst({ where: { tenantId, bookId, periodId } });
  }

  async lockRun(h: AccountingTransactionHandle, tenantId: string, runId: string) {
    const rows = await this.prisma(h).$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status FROM accounting_fixed_asset_depreciation_run
      WHERE tenant_id = ${tenantId} AND id = ${runId}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  async transitionRun(
    h: AccountingTransactionHandle,
    tenantId: string,
    runId: string,
    from: readonly string[],
    data: Prisma.FixedAssetDepreciationRunUncheckedUpdateManyInput
  ) {
    const res = await this.prisma(h).fixedAssetDepreciationRun.updateMany({
      where: { tenantId, id: runId, status: { in: from as never[] } },
      data,
    });
    return res.count === 1;
  }

  async insertRunLines(h: AccountingTransactionHandle, tenantId: string, runId: string, lines: Array<Omit<Prisma.FixedAssetDepreciationLineUncheckedCreateInput, 'tenantId' | 'runId'>>) {
    return this.prisma(h).fixedAssetDepreciationLine.createMany({ data: lines.map((l) => ({ ...l, tenantId, runId })) });
  }

  async runLines(h: AccountingTransactionHandle, tenantId: string, runId: string) {
    return this.prisma(h).fixedAssetDepreciationLine.findMany({ where: { tenantId, runId }, orderBy: { assetNumber: 'asc' } });
  }

  async listRuns(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return this.prisma(h).fixedAssetDepreciationRun.findMany({
      where: { tenantId, bookId },
      include: { _count: { select: { lines: true } } },
      orderBy: { businessDate: 'desc' },
    });
  }

  /* ------------------------------------------------- reconciliation views */

  /** Per-book GL balances for the account identities the asset books name. */
  async glBalances(h: AccountingTransactionHandle, tenantId: string, bookId: string, accountIds: string[]) {
    if (accountIds.length === 0) return [];
    return this.prisma(h).$queryRaw<{ account_identity_id: string; balance: Prisma.Decimal }[]>`
      SELECT l.account_identity_id, SUM(l.debit_total - l.credit_total) AS balance
      FROM accounting_ledger_balance_projection l
      WHERE l.tenant_id = ${tenantId} AND l.book_id = ${bookId}::uuid
        AND l.account_identity_id = ANY(${accountIds}::uuid[])
      GROUP BY l.account_identity_id`;
  }

  async postedApInvoiceExists(h: AccountingTransactionHandle, tenantId: string, bookId: string, invoiceId: string) {
    const inv = await this.prisma(h).apInvoice.findFirst({
      where: { tenantId, bookId, id: invoiceId, status: 'POSTED' },
      select: { id: true },
    });
    return !!inv;
  }
}
