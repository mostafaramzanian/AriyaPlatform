/**
 * PHASE 8B — INVENTORY VALUATION DATA ACCESS (FL-034).
 *
 * Same rules as the FA/tax repositories: every delegate call carries
 * `tenantId`; document rows mutate only through guarded `updateMany`
 * transitions; cost-layer consumption rows are insert-only — a consumption
 * written at issue is never rewritten, so the COGS journal derives from
 * stored fact. Layer quantities mutate under `SELECT ... FOR UPDATE`, so two
 * concurrent issues can never consume the same remaining quantity twice.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

const client = (h: AccountingTransactionHandle) => unwrapAccountingTransaction(h);

export interface PolicyRow {
  readonly id: string;
  readonly bookId: string;
  readonly versionNumber: number;
  readonly status: string;
  readonly method: 'FIFO' | 'WEIGHTED_AVERAGE';
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
  readonly inventoryAccountId: string;
  readonly grniAccountId: string;
  readonly cogsAccountId: string;
  readonly writeOffAccountId: string;
  readonly purchaseVarianceAccountId: string | null;
  readonly supplierClaimAccountId: string | null;
  readonly createdBy: string;
  readonly changeReason: string | null;
}

export interface LayerRow {
  readonly id: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly sourceMovementId: string;
  readonly businessDate: Date;
  readonly quantityReceived: Prisma.Decimal;
  readonly quantityRemaining: Prisma.Decimal;
  readonly unitCost: Prisma.Decimal;
}

export interface BalanceRow {
  readonly tenantId: string;
  readonly bookId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly quantity: Prisma.Decimal;
  readonly value: Prisma.Decimal;
}

export interface RunRow {
  readonly id: string;
  readonly bookId: string;
  readonly periodId: string;
  readonly businessDate: Date;
  readonly status: string;
  readonly journalId: string | null;
  readonly postedEntryId: string | null;
  readonly reversalEntryId: string | null;
  readonly idempotencyKey: string | null;
  readonly movementCount: number;
  readonly totalValue: Prisma.Decimal;
  readonly createdBy: string;
}

export interface GrniRow {
  readonly id: string;
  readonly bookId: string;
  readonly status: string;
  readonly receiptLineId: string;
  readonly purchaseLineId: string;
  readonly purchaseDocumentId: string;
  readonly itemId: string;
  readonly warehouseId: string | null;
  readonly quantity: Prisma.Decimal;
  readonly unitCost: Prisma.Decimal;
  readonly accruedAmount: Prisma.Decimal;
  readonly matchedQuantity: Prisma.Decimal;
  readonly matchedInvoiceAmount: Prisma.Decimal;
  readonly returnedQuantity: Prisma.Decimal;
  readonly returnedAmount: Prisma.Decimal;
  readonly accrualEntryId: string | null;
  readonly clearedByInvoiceId: string | null;
  readonly clearedByInvoiceLineId: string | null;
  readonly clearedAmount: Prisma.Decimal | null;
  readonly priceVarianceAmount: Prisma.Decimal | null;
}

@Injectable()
export class AccountingInventoryRepository {
  /* --------------------------------------------------------------- policy */

  createPolicy(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).accountingInventoryPolicy.create({ data: { ...data, tenantId } as never });
  }

  findPolicy(h: AccountingTransactionHandle, tenantId: string, policyId: string) {
    return client(h).accountingInventoryPolicy.findFirst({
      where: { id: policyId, tenantId },
    }) as Promise<PolicyRow | null>;
  }

  /** The PUBLISHED policy governing `bookId` — the valuation authority. */
  findPublishedPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<PolicyRow | null> {
    return client(h).accountingInventoryPolicy.findFirst({
      where: { tenantId, bookId, status: 'PUBLISHED' },
      orderBy: [{ effectiveFrom: 'desc' }, { versionNumber: 'desc' }],
    }) as Promise<PolicyRow | null>;
  }

  lockPolicy(h: AccountingTransactionHandle, tenantId: string, policyId: string) {
    return client(h).accountingInventoryPolicy.findFirst({
      where: { id: policyId, tenantId },
    }) as Promise<PolicyRow | null>;
  }

  transitionPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    policyId: string,
    from: readonly string[],
    data: Record<string, unknown>
  ) {
    return client(h)
      .accountingInventoryPolicy.updateMany({
        where: { id: policyId, tenantId, status: { in: [...from] as never } },
        data: data as never,
      })
      .then((r) => r.count > 0);
  }

  listPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingInventoryPolicy.findMany({
      where: { tenantId, bookId },
      orderBy: [{ versionNumber: 'desc' }],
    });
  }

  /** Effective-window overlap guard for PUBLISHED versions of one book. */
  publishedOverlap(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    from: Date,
    to: Date | null,
    excludeId?: string,
    excludePriorId?: string
  ) {
    return client(h).accountingInventoryPolicy.findFirst({
      where: {
        tenantId,
        bookId,
        status: 'PUBLISHED',
        ...(excludeId || excludePriorId
          ? { id: { notIn: [excludeId, excludePriorId].filter(Boolean) as string[] } }
          : {}),
        effectiveFrom: { lte: to ?? new Date('9999-12-31') },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: from } }],
      },
    });
  }

  async lockValuationBook(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    exclusive = false
  ) {
    const key = JSON.stringify(['inventory-valuation-book', tenantId, bookId]);
    if (exclusive) {
      await client(h)
        .$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    } else {
      await client(h)
        .$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`;
    }
  }

  findPostedRunEntry(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    runId: string
  ) {
    return client(h).journalEntry.findFirst({
      where: {
        tenantId,
        bookId,
        sourceContext: 'INVENTORY',
        sourceType: 'INV_VALUATION_RUN',
        sourceId: runId,
        status: 'POSTED',
      },
      select: { id: true, journalId: true, createdByUserId: true },
    });
  }

  async lockMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    movementId: string
  ) {
    const key = JSON.stringify(['inventory-movement', tenantId, bookId, movementId]);
    await client(h)
      .$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  async lockStockKey(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    itemId: string,
    warehouseId: string
  ) {
    const key = JSON.stringify(['inventory-balance', tenantId, bookId, itemId, warehouseId]);
    await client(h)
      .$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }

  findPostedMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    movementId: string
  ) {
    return client(h).journalEntry.findFirst({
      where: {
        tenantId,
        bookId,
        sourceContext: 'INVENTORY',
        sourceId: movementId,
        sourceType: { in: ['INV_RECEIPT', 'INV_ISSUE', 'INV_WRITE_OFF'] },
        status: 'POSTED',
      },
      include: { lines: true },
    });
  }

  /* ------------------------------------------------------------ balances */

  async lockBalance(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    itemId: string,
    warehouseId: string
  ): Promise<BalanceRow | null> {
    const rows = await client(h).$queryRaw<{ itemId: string }[]>`
      SELECT "itemId" FROM accounting_inventory_valuation_balance
      WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId}::uuid
        AND "itemId" = ${itemId}::uuid AND "warehouseId" = ${warehouseId}::uuid
      FOR UPDATE`;
    if (!rows[0]) return null;
    return client(h).inventoryValuationBalance.findFirst({
      where: { tenantId, bookId, itemId, warehouseId },
    }) as Promise<BalanceRow | null>;
  }

  upsertBalance(
    h: AccountingTransactionHandle,
    tenantId: string,
    key: { bookId: string; itemId: string; warehouseId: string },
    quantity: Prisma.Decimal,
    value: Prisma.Decimal
  ) {
    return client(h).inventoryValuationBalance.upsert({
      where: {
        tenantId_bookId_itemId_warehouseId: {
          tenantId,
          bookId: key.bookId,
          itemId: key.itemId,
          warehouseId: key.warehouseId,
        },
      },
      create: {
        tenantId,
        bookId: key.bookId,
        itemId: key.itemId,
        warehouseId: key.warehouseId,
        quantity,
        value,
      },
      update: { quantity, value },
    });
  }

  listBalances(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).inventoryValuationBalance.findMany({
      where: { tenantId, bookId },
      orderBy: [{ itemId: 'asc' }, { warehouseId: 'asc' }],
    }) as Promise<BalanceRow[]>;
  }

  /** Total valued inventory for one book — the register side of reconciliation. */
  async totalBookValue(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<Prisma.Decimal> {
    const rows = await client(h).$queryRaw<{ v: Prisma.Decimal | null }[]>`
      SELECT COALESCE(SUM(value), 0) AS v
      FROM accounting_inventory_valuation_balance
      WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId}::uuid`;
    return rows[0]?.v ?? new Prisma.Decimal('0');
  }

  /* --------------------------------------------------------------- layers */

  createLayer(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).inventoryCostLayer.create({ data: { ...data, tenantId } as never });
  }

  /** FIFO order: oldest open layers first, locked for the consumption. */
  async lockOpenLayers(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    itemId: string,
    warehouseId: string
  ): Promise<LayerRow[]> {
    const ids = await client(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_inventory_cost_layer
      WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId}::uuid
        AND "itemId" = ${itemId}::uuid AND "warehouseId" = ${warehouseId}::uuid
        AND "quantityRemaining" > 0
      ORDER BY "businessDate" ASC, "createdAt" ASC, id ASC
      FOR UPDATE`;
    if (!ids.length) return [];
    return client(h).inventoryCostLayer.findMany({
      where: { id: { in: ids.map((r) => r.id) }, tenantId },
      orderBy: [{ businessDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }) as Promise<LayerRow[]>;
  }

  /** Guarded decrement — a layer can never go negative, atomically. */
  consumeLayer(
    h: AccountingTransactionHandle,
    tenantId: string,
    layerId: string,
    quantity: Prisma.Decimal
  ) {
    return client(h)
      .inventoryCostLayer.updateMany({
        where: { id: layerId, tenantId, quantityRemaining: { gte: quantity } },
        data: { quantityRemaining: { decrement: quantity } },
      })
      .then((r) => r.count > 0);
  }

  /** Most recent layer for a stock key in one book — the last-known-cost
   * basis a positive count variance is valued at (never an invented figure). */
  findLatestLayer(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    itemId: string,
    warehouseId: string
  ) {
    return client(h).inventoryCostLayer.findFirst({
      where: { tenantId, bookId, itemId, warehouseId },
      orderBy: [{ businessDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  findLayerByMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    sourceMovementId: string
  ) {
    return client(h).inventoryCostLayer.findFirst({
      where: { tenantId, bookId, sourceMovementId },
    });
  }

  listLayers(h: AccountingTransactionHandle, tenantId: string, bookId: string, itemId?: string) {
    return client(h).inventoryCostLayer.findMany({
      where: { tenantId, bookId, ...(itemId ? { itemId } : {}) },
      orderBy: [{ itemId: 'asc' }, { businessDate: 'asc' }, { createdAt: 'asc' }],
    });
  }

  createConsumption(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: Record<string, unknown>
  ) {
    return client(h).inventoryCostLayerConsumption.create({ data: { ...data, tenantId } as never });
  }

  findConsumptionsForIssue(
    h: AccountingTransactionHandle,
    tenantId: string,
    issueMovementId: string
  ) {
    return client(h).inventoryCostLayerConsumption.findMany({
      where: { tenantId, issueMovementId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /* ----------------------------------------------------------------- runs */

  createRun(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).inventoryValuationRun.create({ data: { ...data, tenantId } as never });
  }

  lockRun(h: AccountingTransactionHandle, tenantId: string, runId: string): Promise<RunRow | null> {
    return client(h).inventoryValuationRun.findFirst({
      where: { id: runId, tenantId },
    }) as Promise<RunRow | null>;
  }

  transitionRun(
    h: AccountingTransactionHandle,
    tenantId: string,
    runId: string,
    from: readonly string[],
    data: Record<string, unknown>
  ) {
    return client(h)
      .inventoryValuationRun.updateMany({
        where: { id: runId, tenantId, status: { in: [...from] as never } },
        data: data as never,
      })
      .then((r) => r.count > 0);
  }

  listRuns(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).inventoryValuationRun.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
    });
  }

  createRunLine(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).inventoryValuationRunLine.create({ data: { ...data, tenantId } as never });
  }

  findRunLineByMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    movementId: string
  ) {
    return client(h).inventoryValuationRunLine.findFirst({
      where: { tenantId, bookId, movementId },
    });
  }

  listRunLines(h: AccountingTransactionHandle, tenantId: string, runId: string) {
    return client(h).inventoryValuationRunLine.findMany({
      where: { tenantId, runId },
      orderBy: [{ itemId: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /* ----------------------------------------------------------------- GRNI */

  createGrni(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).grniAccrual.create({ data: { ...data, tenantId } as never });
  }

  async lockGrni(
    h: AccountingTransactionHandle,
    tenantId: string,
    grniId: string
  ): Promise<GrniRow | null> {
    await client(h)
      .$queryRaw`SELECT id FROM accounting_grni_accrual WHERE id = ${grniId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
    return client(h).grniAccrual.findFirst({
      where: { id: grniId, tenantId },
    }) as Promise<GrniRow | null>;
  }

  findGrniByReceiptLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptLineId: string
  ) {
    return client(h).grniAccrual.findFirst({
      where: { tenantId, bookId, receiptLineId },
    }) as Promise<GrniRow | null>;
  }

  findGrniByAccrualEntry(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ) {
    return client(h).grniAccrual.findFirst({
      where: { tenantId, bookId, accrualEntryId: entryId },
    });
  }

  findGrniByPurchaseLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    purchaseLineId: string
  ) {
    return client(h).grniAccrual.findMany({
      where: { tenantId, bookId, purchaseLineId, status: 'ACCRUED' },
    }) as Promise<GrniRow[]>;
  }

  transitionGrni(
    h: AccountingTransactionHandle,
    tenantId: string,
    grniId: string,
    from: readonly string[],
    data: Record<string, unknown>
  ) {
    return client(h)
      .grniAccrual.updateMany({
        where: { id: grniId, tenantId, status: { in: [...from] as never } },
        data: data as never,
      })
      .then((r) => r.count > 0);
  }

  listGrni(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    status?: string,
    purchaseLineId?: string
  ) {
    return client(h).grniAccrual.findMany({
      where: {
        tenantId,
        bookId,
        ...(status ? { status: status as never } : {}),
        ...(purchaseLineId ? { purchaseLineId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /* --------------------------------------------------- GRNI match register */

  createGrniMatch(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).grniMatchAllocation.create({ data: { ...data, tenantId } as never });
  }

  findGrniMatch(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    apInvoiceLineId: string,
    grniAccrualId: string
  ) {
    return client(h).grniMatchAllocation.findFirst({
      where: { tenantId, bookId, apInvoiceLineId, grniAccrualId },
    });
  }

  listGrniMatches(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    filter: { grniAccrualId?: string; apInvoiceId?: string }
  ) {
    return client(h).grniMatchAllocation.findMany({
      where: {
        tenantId,
        bookId,
        ...(filter.grniAccrualId ? { grniAccrualId: filter.grniAccrualId } : {}),
        ...(filter.apInvoiceId ? { apInvoiceId: filter.apInvoiceId } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Invoice-side amount already allocated by one posted invoice line. */
  async sumGrniMatchForLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    apInvoiceLineId: string
  ) {
    const agg = await client(h).grniMatchAllocation.aggregate({
      where: { tenantId, bookId, apInvoiceLineId },
      _sum: { invoiceAmount: true, quantity: true },
    });
    return {
      invoiceAmount: agg._sum.invoiceAmount ?? new Prisma.Decimal('0'),
      quantity: agg._sum.quantity ?? new Prisma.Decimal('0'),
    };
  }

  /** Stored submit-time tax snapshots for one invoice — never recomputed. */
  apInvoiceLineTaxes(h: AccountingTransactionHandle, tenantId: string, invoiceId: string) {
    return client(h).apInvoiceLineTax.findMany({ where: { tenantId, invoiceId } });
  }

  /* ----------------------------------------------------------- GL lookups */

  findJournalByCode(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    code: string
  ) {
    return client(h).journal.findFirst({ where: { tenantId, bookId, code } });
  }

  /** Book-scoped account reference: resolves only inside the book's accepted chart. */
  async accountExists(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ) {
    const rows = await client(h).$queryRaw<{ is_posting_capable: boolean }[]>`
      SELECT r.is_posting_capable
      FROM accounting_account_reference r
      JOIN accounting_book b ON b.tenant_id = r.tenant_id AND b.chart_version_id = r.chart_version_id
      WHERE r.tenant_id = ${tenantId} AND r.account_identity_id = ${accountIdentityId}::uuid
        AND b.id = ${bookId}::uuid`;
    return rows[0] ? rows[0].is_posting_capable : false;
  }

  periodExists(h: AccountingTransactionHandle, tenantId: string, bookId: string, periodId: string) {
    return client(h).accountingPeriod.findFirst({ where: { id: periodId, tenantId, bookId } });
  }

  async matchingPostedApLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string,
    lineId: string,
    purchaseLineId: string,
    accountIdentityId: string
  ) {
    await client(h)
      .$queryRaw`SELECT id FROM accounting_ap_invoice_line WHERE id = ${lineId}::uuid AND tenant_id = ${tenantId} FOR UPDATE`;
    return client(h).apInvoiceLine.findFirst({
      where: {
        id: lineId,
        tenantId,
        invoiceId,
        purchaseLineId,
        accountIdentityId,
        invoice: {
          tenantId,
          bookId,
          status: 'POSTED',
          postedEntry: { tenantId, bookId, status: 'POSTED' },
        },
      },
      include: {
        invoice: {
          select: {
            currencyCode: true,
            pricesIncludeTax: true,
            postedEntryId: true,
            businessDate: true,
          },
        },
      },
    });
  }

  /**
   * WP-09E — a credit note's persisted link into the budget mirror: the
   * invoice line's own `purchaseLineId` plus the original invoice's posted
   * entry id. Read-only; the callers' row lock on the invoice line is already
   * taken by `matchingPostedApLine` where the full match is required.
   */
  invoiceLineForCreditNote(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string,
    lineId: string
  ) {
    return client(h).apInvoiceLine.findFirst({
      where: {
        id: lineId,
        tenantId,
        invoiceId,
        invoice: { tenantId, bookId, status: 'POSTED' },
      },
      select: {
        purchaseLineId: true,
        invoice: { select: { postedEntryId: true } },
      },
    });
  }

  grniClaimForInvoiceLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    lineId: string,
    exceptGrniId: string
  ) {
    return client(h).grniAccrual.findFirst({
      where: { tenantId, bookId, clearedByInvoiceLineId: lineId, id: { not: exceptGrniId } },
    });
  }

  bookCurrency(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingBook.findFirst({
      where: { tenantId, id: bookId },
      select: { functionalCurrencyCode: true },
    });
  }

  postedGrniLeg(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string,
    accountIdentityId: string,
    amount: Prisma.Decimal,
    side: 'debit' | 'credit'
  ) {
    return client(h).journalLine.findFirst({
      where: {
        tenantId,
        bookId,
        entryId,
        accountIdentityId,
        [side]: { gte: amount },
        entry: { tenantId, bookId, status: 'POSTED' },
      },
    });
  }

  /* ---------------------------------------------------- purchase returns */

  /** The replay anchor: this return movement's financial effect, if posted. */
  findPurchaseReturnByMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    sourceMovementId: string
  ) {
    return client(h).accountingPurchaseReturn.findFirst({
      where: { tenantId, bookId, sourceMovementId },
    });
  }

  findPurchaseReturnById(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    return client(h).accountingPurchaseReturn.findFirst({
      where: { id, tenantId, bookId },
    });
  }

  createPurchaseReturn(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).accountingPurchaseReturn.create({ data: { ...data, tenantId } as never });
  }

  /** Guarded status transition — a settle racing a replay loses with 0. */
  async transitionPurchaseReturn(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: string[],
    data: Record<string, unknown>
  ): Promise<boolean> {
    const result = await client(h).accountingPurchaseReturn.updateMany({
      where: { id, tenantId, status: { in: from } },
      data: data as never,
    });
    return result.count > 0;
  }

  listPurchaseReturns(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    filter: { grniAccrualId?: string; apInvoiceId?: string; status?: string }
  ) {
    return client(h).accountingPurchaseReturn.findMany({
      where: {
        tenantId,
        bookId,
        ...(filter.grniAccrualId ? { grniAccrualId: filter.grniAccrualId } : {}),
        ...(filter.apInvoiceId ? { apInvoiceId: filter.apInvoiceId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  createApCreditNote(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).apCreditNote.create({ data: { ...data, tenantId } as never });
  }

  findApCreditNoteByMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    returnMovementId: string
  ) {
    return client(h).apCreditNote.findFirst({
      where: { tenantId, bookId, returnMovementId },
    });
  }

  /**
   * The AP-side credit account a POSTED supplier invoice used — the account
   * a credit note debits. Derived from the posted journal itself, never
   * assumed: the credit line of the invoice's own posted entry.
   */
  async postedInvoiceApAccount(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    invoiceId: string
  ): Promise<{ postedEntryId: string; accountIdentityId: string } | null> {
    const invoice = await client(h).apInvoice.findFirst({
      where: { id: invoiceId, tenantId, bookId, status: 'POSTED' },
      select: { postedEntryId: true },
    });
    if (!invoice?.postedEntryId) return null;
    const creditLine = await client(h).journalLine.findFirst({
      where: {
        tenantId,
        bookId,
        entryId: invoice.postedEntryId,
        credit: { gt: 0 },
        entry: { tenantId, bookId, status: 'POSTED' },
      },
      orderBy: { credit: 'desc' },
    });
    if (!creditLine) return null;
    return { postedEntryId: invoice.postedEntryId, accountIdentityId: creditLine.accountIdentityId };
  }

  /** The most recent allocation of an accrual — the invoice context an
   * invoiced return settles against when the event carries no explicit ref. */
  latestGrniMatch(h: AccountingTransactionHandle, tenantId: string, bookId: string, grniAccrualId: string) {
    return client(h).grniMatchAllocation.findFirst({
      where: { tenantId, bookId, grniAccrualId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Posted GL balance (debit−credit) of one account identity in one book. */
  async glAccountBalance(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string
  ): Promise<Prisma.Decimal> {
    const rows = await client(h).$queryRaw<{ bal: Prisma.Decimal | null }[]>`
      SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS bal
      FROM accounting_journal_line jl
      JOIN accounting_journal_entry je ON je.id = jl.entry_id
      WHERE jl.tenant_id = ${tenantId}
        AND je.tenant_id = ${tenantId}
        AND je.book_id = ${bookId}::uuid
        AND jl.account_identity_id = ${accountIdentityId}::uuid
        AND je.status = 'POSTED'`;
    return rows[0]?.bal ?? new Prisma.Decimal('0');
  }
}
