/**
 * PHASE 8B — LANDED COST DATA ACCESS (AC-COST-01).
 *
 * Same rules as the inventory repository: every delegate call carries
 * `tenantId`; document rows mutate only through guarded `updateMany`
 * transitions so a concurrent approve/post cannot interleave; allocation and
 * reversal rows are insert-only provenance — a posted allocation is never
 * rewritten, corrections are new reversal rows.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

const client = (h: AccountingTransactionHandle) => unwrapAccountingTransaction(h);

export interface LandedCostPolicyRow {
  readonly id: string;
  readonly bookId: string;
  readonly versionNumber: number;
  readonly status: string;
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
  readonly clearingAccountId: string;
  readonly cogsAdjustmentAccountId: string | null;
}

@Injectable()
export class AccountingLandedCostRepository {
  /* --------------------------------------------------------- categories */

  listCategories(h: AccountingTransactionHandle, tenantId: string) {
    return client(h).accountingLandedCostCategory.findMany({
      where: { tenantId },
      orderBy: { code: 'asc' },
    });
  }

  findCategory(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingLandedCostCategory.findFirst({ where: { tenantId, id } });
  }

  createCategory(
    h: AccountingTransactionHandle,
    tenantId: string,
    data: {
      code: string;
      title: string;
      capitalizable: boolean;
      defaultMethod: string;
      expenseAccountId: string | null;
      taxTreatment: string;
      createdBy: string;
    }
  ) {
    return client(h).accountingLandedCostCategory.create({ data: { tenantId, ...data } as never });
  }

  /* ----------------------------------------------------------- policies */

  listPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingLandedCostPolicy.findMany({
      where: { tenantId, bookId },
      orderBy: { versionNumber: 'desc' },
    });
  }

  createPolicy(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).accountingLandedCostPolicy.create({ data: { tenantId, ...data } as never });
  }

  findPolicy(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return client(h).accountingLandedCostPolicy.findFirst({ where: { tenantId, bookId, id } });
  }

  /** The PUBLISHED version in force — highest version wins. */
  findPublishedPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<LandedCostPolicyRow | null> {
    return client(h).accountingLandedCostPolicy.findFirst({
      where: { tenantId, bookId, status: 'PUBLISHED' },
      orderBy: { versionNumber: 'desc' },
    }) as Promise<LandedCostPolicyRow | null>;
  }

  /** Guarded lifecycle transition — no-op unless the row is in `from`. */
  transitionPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: string[],
    data: Record<string, unknown>
  ) {
    return client(h).accountingLandedCostPolicy.updateMany({
      where: { tenantId, id, status: { in: from } as never },
      data,
    });
  }

  /** Publishing archives every other PUBLISHED version — one in force per book. */
  archivePublishedPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingLandedCostPolicy.updateMany({
      where: { tenantId, bookId, status: 'PUBLISHED' },
      data: { status: 'ARCHIVED' as never },
    });
  }

  /* ---------------------------------------------------------- documents */

  listDocuments(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    status?: string
  ) {
    return client(h).accountingLandedCostDocument.findMany({
      where: { tenantId, bookId, ...(status ? { status: status as never } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  findDocument(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return client(h).accountingLandedCostDocument.findFirst({ where: { tenantId, bookId, id } });
  }

  /** Serialize same-document operations — the SELECT FOR UPDATE claim. */
  async lockDocument(h: AccountingTransactionHandle, tenantId: string, id: string) {
    const rows = await client(h).$queryRaw<{ id: string }[]>`
      SELECT "id" FROM accounting_landed_cost_document
      WHERE "tenantId" = ${tenantId} AND "id" = ${id}::uuid
      FOR UPDATE`;
    return rows.length === 1;
  }

  createDocument(h: AccountingTransactionHandle, tenantId: string, data: Record<string, unknown>) {
    return client(h).accountingLandedCostDocument.create({ data: { tenantId, ...data } as never });
  }

  transitionDocument(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: string[],
    data: Record<string, unknown>
  ) {
    return client(h).accountingLandedCostDocument.updateMany({
      where: { tenantId, id, status: { in: from } as never },
      data,
    });
  }

  replaceLines(
    h: AccountingTransactionHandle,
    tenantId: string,
    documentId: string,
    lines: Record<string, unknown>[]
  ) {
    return client(h).accountingLandedCostLine.createMany({
      data: lines.map((l) => ({ tenantId, documentId, ...l })) as never,
    });
  }

  listLines(h: AccountingTransactionHandle, tenantId: string, documentId: string) {
    return client(h).accountingLandedCostLine.findMany({
      where: { tenantId, documentId },
      orderBy: { id: 'asc' },
    });
  }

  deleteAllocations(h: AccountingTransactionHandle, tenantId: string, documentId: string) {
    return client(h).accountingLandedCostAllocation.deleteMany({ where: { tenantId, documentId } });
  }

  /* --------------------------------------------------------- allocation */

  createAllocations(
    h: AccountingTransactionHandle,
    rows: Record<string, unknown>[]
  ) {
    return client(h).accountingLandedCostAllocation.createMany({ data: rows as never });
  }

  listAllocations(h: AccountingTransactionHandle, tenantId: string, documentId: string) {
    return client(h).accountingLandedCostAllocation.findMany({
      where: { tenantId, documentId },
      orderBy: [{ lineId: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Allocations against one receipt movement — purchase-return provenance. */
  listAllocationsForReceipt(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptMovementId: string
  ) {
    return client(h).accountingLandedCostAllocation.findMany({
      where: { tenantId, bookId, receiptMovementId },
    });
  }

  /** Pre-post split correction — the as-posted consumed share under lock. */
  updateAllocationSplit(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    inventoryAmount: Prisma.Decimal,
    cogsAmount: Prisma.Decimal
  ) {
    return client(h).accountingLandedCostAllocation.updateMany({
      where: { tenantId, id },
      data: { inventoryAmount, cogsAmount },
    });
  }

  markAllocationJournal(
    h: AccountingTransactionHandle,
    tenantId: string,
    ids: string[],
    journalEntryId: string
  ) {
    return client(h).accountingLandedCostAllocation.updateMany({
      where: { tenantId, id: { in: ids } },
      data: { journalEntryId },
    });
  }

  addReversedAmount(
    h: AccountingTransactionHandle,
    tenantId: string,
    allocationId: string,
    amount: Prisma.Decimal
  ) {
    return client(h).accountingLandedCostAllocation.updateMany({
      where: { tenantId, id: allocationId },
      data: { reversedAmount: { increment: amount } },
    });
  }

  createReversal(h: AccountingTransactionHandle, data: Record<string, unknown>) {
    return client(h).accountingLandedCostReversal.create({ data: data as never });
  }

  findReversalByReturn(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    returnMovementId: string
  ) {
    return client(h).accountingLandedCostReversal.findMany({
      where: { tenantId, bookId, returnMovementId },
    });
  }

  listReversals(h: AccountingTransactionHandle, tenantId: string, documentId: string) {
    return client(h).accountingLandedCostReversal.findMany({
      where: { tenantId, documentId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /* -------------------------------------------------- valuation effects */

  /** Claim the receipt's cost layer FOR UPDATE — the split source of truth. */
  async lockLayerByMovement(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    receiptMovementId: string
  ) {
    const rows = await client(h).$queryRaw<{ id: string }[]>`
      SELECT "id" FROM accounting_inventory_cost_layer
      WHERE "tenantId" = ${tenantId} AND "bookId" = ${bookId}::uuid
        AND "sourceMovementId" = ${receiptMovementId}::uuid
      FOR UPDATE`;
    if (!rows[0]) return null;
    return client(h).inventoryCostLayer.findFirst({
      where: { tenantId, id: rows[0].id },
    });
  }

  /**
   * FIFO layer capitalization: the remaining quantity absorbs the inventory
   * share, so the layer's unit basis rises — consumed draws already posted at
   * the old cost are never rewritten.
   */
  adjustLayerUnitCost(
    h: AccountingTransactionHandle,
    tenantId: string,
    layerId: string,
    unitCost: Prisma.Decimal
  ) {
    return client(h).inventoryCostLayer.updateMany({
      where: { tenantId, id: layerId },
      data: { unitCost },
    });
  }
}
