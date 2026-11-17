/**
 * PHASE 8B — INVENTORY VALUATION ENGINE (FL-034).
 *
 * OWNERSHIP. Inventory (the stock context) owns PHYSICAL quantities; this
 * engine owns MONEY: per-book FIFO cost layers, weighted-average balances,
 * GRNI accruals and every journal they imply. Movement facts arrive as
 * opaque refs (`movementId`/`itemId`/`warehouseId` are UUIDs minted by the
 * inventory context — never foreign keys); every financial consequence goes
 * through `AccountingPostingWriter` (AC-ARCH-05). No warehouse quantity is
 * ever mutated here.
 *
 * METHODS. The PUBLISHED `AccountingInventoryPolicy` of a book picks FIFO or
 * WEIGHTED_AVERAGE. FIFO consumes `FOR UPDATE`-locked layers oldest-first
 * with a guarded decrement (a layer can never go negative; two concurrent
 * issues can never draw the same quantity twice). WA issues at
 * `value ÷ quantity` of the locked balance row, exact Decimal, round-4.
 * Posted costs are never recomputed — a correction is a new journal.
 *
 * GRNI (AC-INT-10). A priced receipt accrues Dr Inventory / Cr GRNI plus a
 * `GrniAccrual` row keyed on (book, receiptLineId). Clearing matches the
 * POSTED AP invoice whose line names the same `purchaseLineId`: Dr GRNI /
 * Cr the invoice's own liability account; a price difference rides the
 * policy's purchase-variance account — when the difference is nonzero and
 * no variance account is configured the refusal is
 * ACCOUNTING_CONFIGURATION_REQUIRED, never a silent plug.
 *
 * RUNS. A valuation run is a periodic snapshot + reconciliation: balances
 * total vs the posted GL balance of the policy's inventory account. The
 * variance posts one adjusting journal at POST — never rewriting history.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingUnitOfWork,
  AccountingTransactionHandle,
} from '../database/accounting-transaction';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import { AccountingBudgetService } from './accounting-budget.service';
import { AccountingInventoryRepository, type PolicyRow } from './accounting-inventory.repository';
import { AccountingLandedCostService } from './accounting-landed-cost.service';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const round4 = (d: Prisma.Decimal) => d.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);

export interface PolicyInput {
  readonly method: 'FIFO' | 'WEIGHTED_AVERAGE';
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly inventoryAccountId: string;
  readonly grniAccountId: string;
  readonly cogsAccountId: string;
  readonly writeOffAccountId: string;
  readonly purchaseVarianceAccountId?: string | null;
  readonly supplierClaimAccountId?: string | null;
  readonly changeReason?: string | null;
}

export interface ReceiptInput {
  readonly movementId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly quantity: string;
  readonly unitCost: string;
  readonly businessDate: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  readonly receiptLineId?: string | null;
  readonly purchaseLineId?: string | null;
  readonly purchaseDocumentId?: string | null;
}

export interface IssueInput {
  readonly movementId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly quantity: string;
  readonly businessDate: string;
  readonly sourceType?: string;
  readonly sourceId?: string;
  /** COGS for sales issues; WRITE_OFF for scrap/expired. */
  readonly expense?: 'COGS' | 'WRITE_OFF';
}

export interface GrniClearInput {
  readonly apInvoiceId: string;
  readonly apInvoiceLineId: string;
  readonly invoiceAmount: string;
}

export interface GrniMatchInput {
  readonly apInvoiceId: string;
  readonly apInvoiceLineId: string;
  readonly quantity: string;
  readonly invoiceAmount: string;
}

export interface PurchaseReturnInput {
  /** The SUPPLIER_RETURN movement — the financial-effect idempotency key. */
  readonly movementId: string;
  readonly itemId: string;
  readonly warehouseId: string;
  readonly quantity: string;
  readonly businessDate: string;
  /** The original RECEIPT movement — FIFO layer provenance. */
  readonly receiptMovementId: string;
  readonly receiptLineId?: string | null;
  readonly purchaseLineId?: string | null;
  readonly purchaseDocumentId?: string | null;
  readonly purchaseReturnId?: string | null;
  readonly apInvoiceId?: string | null;
  readonly apInvoiceLineId?: string | null;
  readonly supplierRef?: string | null;
}

export interface ApCreditNoteInput {
  /** The invoiced return (accounting-side id or its return movement id). */
  readonly purchaseReturnId?: string;
  readonly returnMovementId?: string;
  readonly apInvoiceId: string;
  readonly apInvoiceLineId: string;
  readonly amount: string;
  readonly supplierRef?: string | null;
  readonly businessDate: string;
}

@Injectable()
export class AccountingInventoryService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repo: AccountingInventoryRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService,
    private readonly landedCost: AccountingLandedCostService,
    private readonly budget: AccountingBudgetService
  ) {}

  /* ====================================================== policy lifecycle */

  async createPolicy(actor: AccountingActor, bookId: string, input: PolicyInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (input.method !== 'FIFO' && input.method !== 'WEIGHTED_AVERAGE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
        `Unknown valuation method "${input.method}".`,
        {}
      );
    }
    const effectiveFrom = this.parseDate(input.effectiveFrom, 'effectiveFrom');
    const effectiveTo = input.effectiveTo ? this.parseDate(input.effectiveTo, 'effectiveTo') : null;
    if (effectiveTo && effectiveTo < effectiveFrom) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
        'effectiveTo cannot precede effectiveFrom.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const latest = await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      const versions = await this.repo.listPolicies(h, a.tenantId, bookId);
      const row = await this.repo.createPolicy(h, a.tenantId, {
        bookId,
        versionNumber: (versions[0]?.versionNumber ?? 0) + 1,
        status: 'DRAFT',
        method: input.method,
        effectiveFrom,
        effectiveTo,
        inventoryAccountId: input.inventoryAccountId,
        grniAccountId: input.grniAccountId,
        cogsAccountId: input.cogsAccountId,
        writeOffAccountId: input.writeOffAccountId,
        purchaseVarianceAccountId: input.purchaseVarianceAccountId ?? null,
        supplierClaimAccountId: input.supplierClaimAccountId ?? null,
        createdBy: a.userId,
        changeReason: input.changeReason ?? null,
      });
      void latest;
      return { policyId: row.id, versionNumber: row.versionNumber };
    });
  }

  listPolicies(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listPolicies(h, a.tenantId, bookId),
    }));
  }

  /** DRAFT → VALIDATED: every chart account must exist posting-capable in this book. */
  async validatePolicy(actor: AccountingActor, bookId: string, policyId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.lockPolicy(h, a.tenantId, policyId);
      if (!p || p.bookId !== bookId) this.throwNotFound('policy', policyId);
      this.assertStatus(p!.status, ['DRAFT'], 'validate', policyId);
      for (const accountId of [
        p!.inventoryAccountId,
        p!.grniAccountId,
        p!.cogsAccountId,
        p!.writeOffAccountId,
        ...(p!.purchaseVarianceAccountId ? [p!.purchaseVarianceAccountId] : []),
        ...(p!.supplierClaimAccountId ? [p!.supplierClaimAccountId] : []),
      ]) {
        const ok = await this.repo.accountExists(h, a.tenantId, bookId, accountId);
        if (!ok) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_CONFIGURATION_REQUIRED,
            `Account ${accountId} is not posting-capable in this book's accepted chart.`,
            { accountId }
          );
        }
      }
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['DRAFT'], {
        status: 'VALIDATED',
        validatedBy: a.userId,
      });
      if (!ok) this.throwState('validate', policyId);
    });
  }

  /** VALIDATED → APPROVED: independent approval, SoD enforced. */
  async approvePolicy(
    actor: AccountingActor,
    bookId: string,
    policyId: string,
    reason?: string | null
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.lockPolicy(h, a.tenantId, policyId);
      if (!p || p.bookId !== bookId) this.throwNotFound('policy', policyId);
      this.assertStatus(p!.status, ['VALIDATED'], 'approve', policyId);
      if (p!.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of an inventory policy cannot be its author.',
          { policyId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'INV_POLICY',
        policyId,
        p!.createdBy,
        reason ?? null
      );
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['VALIDATED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwState('approve', policyId);
    });
  }

  /**
   * APPROVED → PUBLISHED. The window must not overlap another PUBLISHED
   * version of this book; the previous PUBLISHED version is ARCHIVED in the
   * same transaction so a book never has two live methods.
   */
  async publishPolicy(actor: AccountingActor, bookId: string, policyId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.lockPolicy(h, a.tenantId, policyId);
      if (!p || p.bookId !== bookId) this.throwNotFound('policy', policyId);
      this.assertStatus(p!.status, ['APPROVED'], 'publish', policyId);
      const prior = await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      const overlap = await this.repo.publishedOverlap(
        h,
        a.tenantId,
        bookId,
        p!.effectiveFrom,
        p!.effectiveTo,
        policyId,
        prior?.id
      );
      if (overlap) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_STATE_INVALID,
          'Another published policy already covers this effective window.',
          { conflictingPolicyId: overlap.id }
        );
      }
      if (prior) {
        await this.repo.transitionPolicy(h, a.tenantId, prior.id, ['PUBLISHED'], {
          status: 'ARCHIVED',
          effectiveTo: p!.effectiveFrom,
        });
      }
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['APPROVED'], {
        status: 'PUBLISHED',
        publishedBy: a.userId,
        publishedAt: new Date(),
      });
      if (!ok) this.throwState('publish', policyId);
    });
  }

  /* ================================================== receipts (GRNI side) */

  /**
   * A valued goods-receipt fact. Idempotent on `movementId`: the layer's
   * (book, sourceMovementId) uniqueness is the idempotency wall — a replay
   * returns the existing effect, never a second journal. Financial shape:
   * Dr Inventory / Cr GRNI, plus a GrniAccrual when a purchase line is named.
   */
  async postReceipt(actor: AccountingActor, bookId: string, input: ReceiptInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const quantity = this.positive(input.quantity, 'quantity');
    const unitCost = this.nonNegative(input.unitCost, 'unitCost');
    const total = round4(quantity.times(unitCost));
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    const key = `inv:rcpt:${bookId}:${input.movementId}:v2`;

    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId);
      await this.repo.lockMovement(h, a.tenantId, bookId, input.movementId);
      const prior = await this.repo.findPostedMovement(h, a.tenantId, bookId, input.movementId);
      if (prior) {
        const layer = await this.repo.findLayerByMovement(h, a.tenantId, bookId, input.movementId);
        if (
          prior.sourceType !== 'INV_RECEIPT' ||
          !layer ||
          layer.itemId !== input.itemId ||
          layer.warehouseId !== input.warehouseId ||
          !layer.quantityReceived.eq(quantity) ||
          !layer.unitCost.eq(unitCost)
        )
          this.throwState('replay receipt', input.movementId);
        const grni = await this.repo.findGrniByAccrualEntry(h, a.tenantId, bookId, prior.id);
        return { entryId: prior.id, grniId: grni?.id ?? null, layerId: layer!.id };
      }
      await this.repo.lockStockKey(h, a.tenantId, bookId, input.itemId, input.warehouseId);
      const staged = await (async () => {
        const policy = await this.requirePolicy(h, a.tenantId, bookId);
        const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
        if (!journal) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
            'This book has no INVENTORY register; receipts cannot post.',
            {}
          );
        }
        const existing = await this.repo.findLayerByMovement(
          h,
          a.tenantId,
          bookId,
          input.movementId
        );
        if (existing) {
          if (
            existing.itemId !== input.itemId ||
            existing.warehouseId !== input.warehouseId ||
            !existing.quantityReceived.eq(quantity) ||
            !existing.unitCost.eq(unitCost) ||
            existing.businessDate.getTime() !== businessDate.getTime()
          )
            this.throwState('replay receipt', input.movementId);
          const pinnedPolicy = await this.repo.findPolicy(h, a.tenantId, existing.policyVersionId);
          if (!pinnedPolicy || pinnedPolicy.bookId !== bookId)
            this.throwState('replay receipt policy', input.movementId);
          // Durable facts staged already — fall through to the idempotent writer
          // so a retry after a mid-flight failure still lands the journal.
          // Staged facts stay staged on failure: the idempotency key lets a retry
          // land the same journal without double-applying layer/balance effects.
          const grni = input.receiptLineId
            ? await this.repo.findGrniByReceiptLine(h, a.tenantId, bookId, input.receiptLineId)
            : null;
          return {
            policy: pinnedPolicy!,
            journalId: journal.id,
            grniId: grni?.id ?? null,
            layerId: existing.id,
          } as const;
        }
        const layer = await this.repo.createLayer(h, a.tenantId, {
          bookId,
          itemId: input.itemId,
          warehouseId: input.warehouseId,
          sourceMovementId: input.movementId,
          sourceType: input.sourceType ?? 'GOODS_RECEIPT',
          sourceId: input.sourceId ?? input.movementId,
          quantityReceived: quantity,
          quantityRemaining: quantity,
          unitCost,
          businessDate,
          runId: null,
          policyVersionId: policy.id,
        });
        const bal = await this.repo.lockBalance(
          h,
          a.tenantId,
          bookId,
          input.itemId,
          input.warehouseId
        );
        await this.repo.upsertBalance(
          h,
          a.tenantId,
          { bookId, itemId: input.itemId, warehouseId: input.warehouseId },
          (bal?.quantity ?? ZERO).plus(quantity),
          (bal?.value ?? ZERO).plus(total)
        );
        let grni = null;
        if (input.receiptLineId && input.purchaseLineId && input.purchaseDocumentId) {
          grni = await this.repo.createGrni(h, a.tenantId, {
            bookId,
            receiptLineId: input.receiptLineId,
            purchaseLineId: input.purchaseLineId,
            purchaseDocumentId: input.purchaseDocumentId,
            itemId: input.itemId,
            warehouseId: input.warehouseId,
            quantity,
            unitCost,
            accruedAmount: total,
            status: 'ACCRUED',
            accrualRunId: null,
          });
        }
        return {
          policy,
          journalId: journal.id,
          grniId: grni?.id ?? null,
          layerId: layer.id,
        } as const;
      })();

      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate,
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId: staged.journalId,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Inventory receipt ${input.movementId}`,
            sourceContext: 'INVENTORY',
            sourceType: 'INV_RECEIPT',
            sourceId: input.movementId,
            sourceState: 'POSTED',
            ruleVersion: 'inv-receipt-v1',
          },
          lines: [
            {
              accountIdentityId: staged.policy.inventoryAccountId,
              debit: total.toFixed(),
              credit: ZERO.toFixed(),
              lineNo: 1,
            },
            {
              accountIdentityId: staged.policy.grniAccountId,
              debit: ZERO.toFixed(),
              credit: total.toFixed(),
              lineNo: 2,
            },
          ],
        },
        h
      );
      {
        if (staged.grniId) {
          await this.repo.transitionGrni(h, a.tenantId, staged.grniId, ['ACCRUED'], {
            accrualEntryId: outcome.entryId,
          });
        }
      }
      return { entryId: outcome.entryId, grniId: staged.grniId, layerId: staged.layerId };
    });
  }

  /**
   * POSITIVE COUNT VARIANCE — physical stock exceeded book stock. The gain is
   * valued at the most recent accepted cost basis for the stock key (latest
   * layer unit cost; failing that, the running WA balance's implied unit
   * cost). When no cost basis exists the posting refuses with a typed error —
   * an invented unit cost is never a valid answer. Journal: Dr Inventory /
   * Cr configured stock-variance (write-off) account. Idempotent on the count
   * movement id — replay returns the prior journal and layer.
   */
  async postCountGain(actor: AccountingActor, bookId: string, input: {
    movementId: string;
    itemId: string;
    warehouseId: string;
    quantity: string;
    businessDate: string;
    sourceType?: string;
    sourceId?: string;
  }) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const quantity = this.positive(input.quantity, 'quantity');
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    const key = `inv:countgain:${bookId}:${input.movementId}:v1`;

    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId);
      await this.repo.lockMovement(h, a.tenantId, bookId, input.movementId);
      const prior = await this.repo.findPostedMovement(h, a.tenantId, bookId, input.movementId);
      if (prior) {
        const layer = await this.repo.findLayerByMovement(h, a.tenantId, bookId, input.movementId);
        if (
          prior.sourceType !== 'INV_COUNT_GAIN' ||
          !layer ||
          !layer.quantityReceived.eq(quantity)
        )
          this.throwState('replay count gain', input.movementId);
        return { entryId: prior.id, layerId: layer.id };
      }
      await this.repo.lockStockKey(h, a.tenantId, bookId, input.itemId, input.warehouseId);
      const staged = await (async () => {
        const policy = await this.requirePolicy(h, a.tenantId, bookId);
        const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
        if (!journal) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
            'This book has no INVENTORY register; count gains cannot post.',
            {}
          );
        }
        const existing = await this.repo.findLayerByMovement(
          h,
          a.tenantId,
          bookId,
          input.movementId
        );
        if (existing) {
          if (
            existing.itemId !== input.itemId ||
            existing.warehouseId !== input.warehouseId ||
            !existing.quantityReceived.eq(quantity)
          )
            this.throwState('replay count gain', input.movementId);
          return {
            policy: (await this.repo.findPolicy(h, a.tenantId, existing.policyVersionId))!,
            journalId: journal.id,
            layerId: existing.id,
            unitCost: existing.unitCost,
          } as const;
        }
        // Cost basis: latest layer unit cost, else the WA balance's implied
        // unit cost, else refuse — never an invented figure.
        const latest = await this.repo.findLatestLayer(
          h, a.tenantId, bookId, input.itemId, input.warehouseId
        );
        let unitCost = latest?.unitCost ?? null;
        if (!unitCost) {
          const bal = await this.repo.lockBalance(h, a.tenantId, bookId, input.itemId, input.warehouseId);
          if (bal && new Prisma.Decimal(bal.quantity.toString()).gt(ZERO)) {
            unitCost = new Prisma.Decimal(bal.value.toString()).div(bal.quantity.toString());
          }
        }
        if (!unitCost || unitCost.lte(ZERO)) {
          // `UNVALUED:` is the consumer's retryable-classification contract —
          // the delivery waits for a cost basis rather than dead-lettering.
          throw new Error(
            `UNVALUED: count surplus ${input.movementId} has no cost basis in book ${bookId}; a unit cost must come from an accepted layer or the running balance.`
          );
        }
        const layer = await this.repo.createLayer(h, a.tenantId, {
          bookId,
          itemId: input.itemId,
          warehouseId: input.warehouseId,
          sourceMovementId: input.movementId,
          sourceType: input.sourceType ?? 'COUNT_GAIN',
          sourceId: input.sourceId ?? input.movementId,
          quantityReceived: quantity,
          quantityRemaining: quantity,
          unitCost,
          businessDate,
          runId: null,
          policyVersionId: policy.id,
        });
        const bal = await this.repo.lockBalance(h, a.tenantId, bookId, input.itemId, input.warehouseId);
        await this.repo.upsertBalance(
          h,
          a.tenantId,
          { bookId, itemId: input.itemId, warehouseId: input.warehouseId },
          (bal?.quantity ?? ZERO).plus(quantity),
          (bal?.value ?? ZERO).plus(round4(quantity.times(unitCost)))
        );
        return { policy, journalId: journal.id, layerId: layer.id, unitCost } as const;
      })();

      const total = round4(quantity.times(staged.unitCost));
      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate,
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId: staged.journalId,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Inventory count surplus ${input.movementId}`,
            sourceContext: 'INVENTORY',
            sourceType: 'INV_COUNT_GAIN',
            sourceId: input.movementId,
            sourceState: 'POSTED',
            ruleVersion: 'inv-countgain-v1',
          },
          lines: [
            { accountIdentityId: staged.policy.inventoryAccountId, debit: total.toFixed(), credit: ZERO.toFixed(), lineNo: 1 },
            { accountIdentityId: staged.policy.writeOffAccountId, debit: ZERO.toFixed(), credit: total.toFixed(), lineNo: 2 },
          ],
        },
        h
      );
      return { entryId: outcome.entryId, layerId: staged.layerId };
    });
  }

  /* ==================================================== issues (COGS side) */

  /**
   * A goods-issue fact: consumes cost under the book's published method and
   * posts Dr COGS (or write-off) / Cr Inventory. Idempotent on `movementId`
   * via the consumption rows. Negative stock is refused before any journal.
   */
  async postIssue(actor: AccountingActor, bookId: string, input: IssueInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const quantity = this.positive(input.quantity, 'quantity');
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    const expense = input.expense ?? 'COGS';
    const key = `inv:issue:${bookId}:${input.movementId}:v2`;

    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId);
      await this.repo.lockMovement(h, a.tenantId, bookId, input.movementId);
      const prior = await this.repo.findPostedMovement(h, a.tenantId, bookId, input.movementId);
      if (prior) {
        if (prior.sourceType !== (expense === 'WRITE_OFF' ? 'INV_WRITE_OFF' : 'INV_ISSUE'))
          this.throwState('replay issue', input.movementId);
        return {
          replayed: true as const,
          entryId: prior.id,
          cost: prior.lines.reduce((sum, line) => sum.plus(line.debit), ZERO).toFixed(),
        }; // replay
      }
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      await this.repo.lockStockKey(h, a.tenantId, bookId, input.itemId, input.warehouseId);
      const bal = await this.repo.lockBalance(
        h,
        a.tenantId,
        bookId,
        input.itemId,
        input.warehouseId
      );
      if (!bal || bal.quantity.comparedTo(quantity) < 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
          'Issue quantity exceeds the valued on-hand balance; negative stock is refused.',
          { itemId: input.itemId, warehouseId: input.warehouseId }
        );
      }
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register; issues cannot post.',
          {}
        );
      }

      let cogs = ZERO;
      const draws: {
        layerId: string;
        quantity: Prisma.Decimal;
        unitCost: Prisma.Decimal;
        totalCost: Prisma.Decimal;
      }[] = [];
      if (policy.method === 'FIFO') {
        const layers = await this.repo.lockOpenLayers(
          h,
          a.tenantId,
          bookId,
          input.itemId,
          input.warehouseId
        );
        let remaining = quantity;
        for (const layer of layers) {
          if (remaining.comparedTo(ZERO) <= 0) break;
          const draw = Prisma.Decimal.min(remaining, layer.quantityRemaining);
          const ok = await this.repo.consumeLayer(h, a.tenantId, layer.id, draw);
          if (!ok) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
              'Cost-layer consumption raced; retry the issue.',
              { layerId: layer.id }
            );
          }
          draws.push({
            layerId: layer.id,
            quantity: draw,
            unitCost: layer.unitCost,
            totalCost: round4(draw.times(layer.unitCost)),
          });
          remaining = remaining.minus(draw);
        }
        if (remaining.comparedTo(ZERO) > 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
            'Open cost layers do not cover the issue quantity.',
            { itemId: input.itemId }
          );
        }
        cogs = draws.reduce((acc, d) => acc.plus(d.totalCost), ZERO);
      } else {
        const avg = bal.quantity.comparedTo(ZERO) > 0 ? bal.value.dividedBy(bal.quantity) : ZERO;
        cogs = round4(quantity.times(avg));
        // Per-receipt attribution under WAVG: the pool draw is blended, but
        // layer.quantityRemaining must still reflect the consumed share so
        // landed-cost splits and return-capacity checks see honest residue.
        const layers = await this.repo.lockOpenLayers(h, a.tenantId, bookId, input.itemId, input.warehouseId);
        const openQty = layers.reduce((s, l) => s.plus(l.quantityRemaining), ZERO);
        if (openQty.comparedTo(ZERO) > 0) {
          let left = quantity;
          for (let i = 0; i < layers.length && left.comparedTo(ZERO) > 0; i++) {
            const layer = layers[i];
            const share = i === layers.length - 1
              ? layer.quantityRemaining
              : round4(quantity.times(layer.quantityRemaining).div(openQty));
            const draw = Prisma.Decimal.min(share, layer.quantityRemaining, left);
            if (draw.comparedTo(ZERO) <= 0) continue;
            const ok = await this.repo.consumeLayer(h, a.tenantId, layer.id, draw);
            if (!ok) {
              throw postingError(
                ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
                'Cost-layer consumption raced; retry the issue.',
                { layerId: layer.id }
              );
            }
            draws.push({ layerId: layer.id, quantity: draw, unitCost: layer.unitCost, totalCost: round4(draw.times(avg)) });
            left = left.minus(draw);
          }
        }
      }
      const staged = {
        policy,
        journalId: journal.id,
        cogs,
        newQuantity: bal.quantity.minus(quantity),
        newValue: Prisma.Decimal.max(bal.value.minus(cogs), ZERO),
        draws,
      } as const;

      const debitAccount =
        expense === 'WRITE_OFF' ? staged.policy.writeOffAccountId : staged.policy.cogsAccountId;
      try {
        const outcome = await this.writer.post(
          {
            actor: a,
            bookId,
            businessDate,
            idempotencyKey: key,
            entry: {
              kind: 'new',
              journalId: staged.journalId,
              entryType: 'SYSTEM',
              createdByUserId: a.userId,
              description: `Inventory ${expense === 'WRITE_OFF' ? 'write-off' : 'issue'} ${input.movementId}`,
              sourceContext: 'INVENTORY',
              sourceType: expense === 'WRITE_OFF' ? 'INV_WRITE_OFF' : 'INV_ISSUE',
              sourceId: input.movementId,
              sourceState: 'POSTED',
              ruleVersion: 'inv-issue-v1',
            },
            lines: [
              {
                accountIdentityId: debitAccount,
                debit: staged.cogs.toFixed(),
                credit: ZERO.toFixed(),
                lineNo: 1,
              },
              {
                accountIdentityId: staged.policy.inventoryAccountId,
                debit: ZERO.toFixed(),
                credit: staged.cogs.toFixed(),
                lineNo: 2,
              },
            ],
          },
          h
        );
        {
          await this.repo.upsertBalance(
            h,
            a.tenantId,
            { bookId, itemId: input.itemId, warehouseId: input.warehouseId },
            staged.newQuantity,
            staged.newValue
          );
          for (const d of staged.draws) {
            await this.repo.createConsumption(h, a.tenantId, {
              layerId: d.layerId,
              issueMovementId: input.movementId,
              quantity: d.quantity,
              unitCost: d.unitCost,
              totalCost: d.totalCost,
              runId: null,
            });
          }
        }
        return { replayed: false as const, entryId: outcome.entryId, cost: staged.cogs.toFixed() };
      } catch (error) {
        // Return the drawn quantities to their layers so a retry replays cleanly.
        throw error;
      }
    });
  }

  /* ========================================================== GRNI clear */

  /**
   * Clear an accrual against its POSTED AP invoice line: Dr GRNI /
   * Cr the invoice's own credit account for the accrued amount; a nonzero
   * invoice-vs-accrual difference rides the configured variance account —
   * refused (not plugged) when the difference exists and no account is set.
   */
  async clearGrni(actor: AccountingActor, bookId: string, grniId: string, input: GrniClearInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const invoiceAmount = this.nonNegative(input.invoiceAmount, 'invoiceAmount');
    const key = `inv:grni:${grniId}:clear:v1`;

    const staged = await this.unitOfWork.run(async (h) => {
      const g = await this.repo.lockGrni(h, a.tenantId, grniId);
      if (!g || g.bookId !== bookId) this.throwNotFound('grni accrual', grniId);
      if (
        g!.status === 'CLEARED' &&
        g!.clearedByInvoiceId === input.apInvoiceId &&
        g!.clearedByInvoiceLineId === input.apInvoiceLineId &&
        g!.clearedAmount?.eq(invoiceAmount)
      )
        return null;
      this.assertStatus(g!.status, ['ACCRUED'], 'clear', grniId);
      if (
        (g!.clearedByInvoiceId && g!.clearedByInvoiceId !== input.apInvoiceId) ||
        (g!.clearedByInvoiceLineId && g!.clearedByInvoiceLineId !== input.apInvoiceLineId)
      )
        this.throwState('clear', grniId);
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      const line = await this.repo.matchingPostedApLine(
        h,
        a.tenantId,
        bookId,
        input.apInvoiceId,
        input.apInvoiceLineId,
        g!.purchaseLineId,
        policy.grniAccountId
      );
      const currency = await this.repo.bookCurrency(h, a.tenantId, bookId);
      if (
        !line ||
        !line.amount.eq(invoiceAmount) ||
        !line.quantity?.eq(g!.quantity) ||
        line.taxCode ||
        line.invoice.pricesIncludeTax ||
        line.invoice.currencyCode !== currency?.functionalCurrencyCode
      ) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'GRNI clearing requires the exact posted purchase line, full receipt quantity, matching amount and book currency; taxed and partial matches require a separate allocation workflow.',
          { apInvoiceId: input.apInvoiceId }
        );
      }
      const claimedLine = await this.repo.grniClaimForInvoiceLine(
        h,
        a.tenantId,
        bookId,
        input.apInvoiceLineId,
        grniId
      );
      const receiptLeg =
        g!.accrualEntryId &&
        (await this.repo.postedGrniLeg(
          h,
          a.tenantId,
          bookId,
          g!.accrualEntryId,
          policy.grniAccountId,
          g!.accruedAmount,
          'credit'
        ));
      const invoiceLeg =
        line.invoice.postedEntryId &&
        (await this.repo.postedGrniLeg(
          h,
          a.tenantId,
          bookId,
          line.invoice.postedEntryId,
          policy.grniAccountId,
          invoiceAmount,
          'debit'
        ));
      if (claimedLine || !receiptLeg || !invoiceLeg) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The invoice line is already allocated or matching posted GRNI journal evidence is missing.',
          {}
        );
      }
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register.',
          {}
        );
      }
      const variance = invoiceAmount.minus(g!.accruedAmount);
      if (variance.comparedTo(ZERO) !== 0 && !policy.purchaseVarianceAccountId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'Invoice amount differs from the accrual and no purchase-variance account is configured.',
          { variance: variance.toFixed() }
        );
      }
      const claimed = await this.repo.transitionGrni(h, a.tenantId, grniId, ['ACCRUED'], {
        clearedByInvoiceId: input.apInvoiceId,
        clearedByInvoiceLineId: input.apInvoiceLineId,
        clearedAmount: invoiceAmount,
      });
      if (!claimed) this.throwState('clear', grniId);
      return {
        g: g!,
        policy,
        journalId: journal.id,
        variance,
        businessDate: line.invoice.businessDate,
      } as const;
    });
    if (!staged) return { replayed: true as const };

    const { policy, variance } = staged;
    // The AP invoice debited GRNI for `invoiceAmount` when it posted; the
    // receipt credited it for `accruedAmount`. The residual `variance` is
    // purchase-price variance — closed through the configured account, never
    // plugged into inventory silently.
    const amount = variance.abs();
    const lines: PostingLineInput[] =
      variance.comparedTo(ZERO) > 0
        ? [
            {
              accountIdentityId: policy.purchaseVarianceAccountId!,
              debit: amount.toFixed(),
              credit: ZERO.toFixed(),
              lineNo: 1,
            },
            {
              accountIdentityId: policy.grniAccountId,
              debit: ZERO.toFixed(),
              credit: amount.toFixed(),
              lineNo: 2,
            },
          ]
        : [
            {
              accountIdentityId: policy.grniAccountId,
              debit: amount.toFixed(),
              credit: ZERO.toFixed(),
              lineNo: 1,
            },
            {
              accountIdentityId: policy.purchaseVarianceAccountId!,
              debit: ZERO.toFixed(),
              credit: amount.toFixed(),
              lineNo: 2,
            },
          ];

    if (variance.comparedTo(ZERO) === 0) {
      await this.unitOfWork.run((h) =>
        this.repo.transitionGrni(h, a.tenantId, grniId, ['ACCRUED'], {
          status: 'CLEARED',
          clearedByInvoiceId: input.apInvoiceId,
          clearedByInvoiceLineId: input.apInvoiceLineId,
          clearedAt: new Date(),
          clearedAmount: invoiceAmount,
          priceVarianceAmount: ZERO,
        })
      );
      return { replayed: false as const, entryId: null, variance: '0' };
    }

    {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: staged.businessDate,
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId: staged.journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `GRNI clear ${grniId} / invoice ${input.apInvoiceId}`,
          sourceContext: 'INVENTORY',
          sourceType: 'GRNI_CLEAR',
          sourceId: grniId,
          sourceState: 'CLEARED',
          ruleVersion: 'inv-grni-clear-v1',
        },
        lines,
      });
      await this.unitOfWork.run(async (h) => {
        await this.repo.transitionGrni(h, a.tenantId, grniId, ['ACCRUED'], {
          status: 'CLEARED',
          clearedByInvoiceId: input.apInvoiceId,
          clearedByInvoiceLineId: input.apInvoiceLineId,
          clearedEntryId: outcome.entryId,
          clearedAt: new Date(),
          clearedAmount: invoiceAmount,
          priceVarianceAmount: variance,
        });
      });
      return { replayed: false as const, entryId: outcome.entryId, variance: variance.toFixed() };
    }
  }

  listGrni(actor: AccountingActor, bookId: string, status?: string, purchaseLineId?: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listGrni(h, a.tenantId, bookId, status, purchaseLineId),
    }));
  }

  /**
   * PHASE 8A — cumulative GRNI↔AP matching (`AC-INT-10`). One posted AP
   * invoice line claims `quantity` of the accrual for `invoiceAmount` of its
   * net goods value. Everything — the allocation row, the accrual's matched
   * counters and status, and the variance journal through the sole writer —
   * commits in ONE transaction: a crash mid-match can leave no half-state,
   * and a retried call replays on the (invoiceLine, accrual) unique pair.
   *
   * The invoice's posted GRNI debit is the liability-side fact; this call
   * only ALLOCATES it against accruals. Partial receipts, partial invoices
   * and one line spanning several receipts are all the same arithmetic:
   * matched quantity may never exceed the received remainder, allocated
   * amount may never exceed the line's unallocated net, and a nonzero
   * invoice-vs-accrual difference rides the configured variance account —
   * never plugged into inventory and never silently absorbed.
   */
  async matchGrni(actor: AccountingActor, bookId: string, grniId: string, input: GrniMatchInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const quantity = this.positive(input.quantity, 'quantity');
    const invoiceAmount = this.positive(input.invoiceAmount, 'invoiceAmount');
    const key = `inv:grni:${grniId}:match:${input.apInvoiceLineId}:v1`;

    return this.unitOfWork.run(async (h) => {
      const g = await this.repo.lockGrni(h, a.tenantId, grniId);
      if (!g || g.bookId !== bookId) this.throwNotFound('grni accrual', grniId);
      const existing = await this.repo.findGrniMatch(
        h,
        a.tenantId,
        bookId,
        input.apInvoiceLineId,
        grniId
      );
      if (existing) {
        if (
          existing.apInvoiceId === input.apInvoiceId &&
          existing.quantity.eq(quantity) &&
          existing.invoiceAmount.eq(invoiceAmount)
        ) {
          return { replayed: true as const, allocation: existing };
        }
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'This invoice line is already allocated against this accrual with different terms; a correction is a reversal, not a rewrite.',
          { apInvoiceLineId: input.apInvoiceLineId, grniAccrualId: grniId }
        );
      }
      this.assertStatus(g!.status, ['ACCRUED', 'PARTIALLY_MATCHED'], 'match', grniId);
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      const line = await this.repo.matchingPostedApLine(
        h,
        a.tenantId,
        bookId,
        input.apInvoiceId,
        input.apInvoiceLineId,
        g!.purchaseLineId,
        policy.grniAccountId
      );
      const currency = await this.repo.bookCurrency(h, a.tenantId, bookId);
      if (!line || line.invoice.currencyCode !== currency?.functionalCurrencyCode) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'GRNI matching requires a POSTED invoice line on the same purchase line, debiting the GRNI account and invoiced in the book currency.',
          { apInvoiceId: input.apInvoiceId }
        );
      }
      // Net goods value of the posted line: baseAmount plus a non-recoverable
      // input tax folded into cost — the same shape the invoice posted with.
      const taxRows = await this.repo.apInvoiceLineTaxes(h, a.tenantId, input.apInvoiceId);
      const lineTax = taxRows.filter((t) => t.lineId === line.id);
      const net = lineTax.length
        ? lineTax.reduce(
            (acc, t) =>
              acc
                .plus(t.baseAmount)
                .plus(t.kind !== 'WITHHOLDING' && !t.recoverable ? t.taxAmount : ZERO),
            ZERO
          )
        : line.amount;
      const invoiceLeg =
        line.invoice.postedEntryId &&
        (await this.repo.postedGrniLeg(
          h,
          a.tenantId,
          bookId,
          line.invoice.postedEntryId,
          policy.grniAccountId,
          net,
          'debit'
        ));
      if (!invoiceLeg) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The posted invoice journal carries no GRNI debit of the net line amount; matching evidence is missing.',
          { apInvoiceId: input.apInvoiceId }
        );
      }
      const allocated = await this.repo.sumGrniMatchForLine(
        h,
        a.tenantId,
        bookId,
        input.apInvoiceLineId
      );
      if (allocated.invoiceAmount.plus(invoiceAmount).greaterThan(net)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The allocation exceeds the invoice line’s unallocated net amount.',
          { lineId: line.id, net: net.toFixed(), allocated: allocated.invoiceAmount.toFixed() }
        );
      }
      const remainingQty = g!.quantity.minus(g!.matchedQuantity).minus(g!.returnedQuantity);
      if (quantity.greaterThan(remainingQty)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The matched quantity exceeds the accrual’s uninvoiced received quantity.',
          { grniAccrualId: grniId, remaining: remainingQty.toFixed() }
        );
      }
      const accrualAmount = round4(g!.unitCost.times(quantity));
      const variance = invoiceAmount.minus(accrualAmount);
      if (variance.comparedTo(ZERO) !== 0 && !policy.purchaseVarianceAccountId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'Invoice amount differs from the accrual and no purchase-variance account is configured.',
          { variance: variance.toFixed() }
        );
      }
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register.',
          {}
        );
      }
      let varianceEntryId: string | null = null;
      if (variance.comparedTo(ZERO) !== 0) {
        const amount = variance.abs();
        const lines: PostingLineInput[] =
          variance.comparedTo(ZERO) > 0
            ? [
                { accountIdentityId: policy.purchaseVarianceAccountId!, debit: amount.toFixed(), credit: '0', lineNo: 1 },
                { accountIdentityId: policy.grniAccountId, debit: '0', credit: amount.toFixed(), lineNo: 2 },
              ]
            : [
                { accountIdentityId: policy.grniAccountId, debit: amount.toFixed(), credit: '0', lineNo: 1 },
                { accountIdentityId: policy.purchaseVarianceAccountId!, debit: '0', credit: amount.toFixed(), lineNo: 2 },
              ];
        const outcome = await this.writer.post(
          {
            actor: a,
            bookId,
            businessDate: line.invoice.businessDate,
            idempotencyKey: key,
            entry: {
              kind: 'new',
              journalId: journal.id,
              entryType: 'SYSTEM',
              createdByUserId: a.userId,
              description: `GRNI match ${grniId} / invoice line ${input.apInvoiceLineId}`,
              sourceContext: 'INVENTORY',
              sourceType: 'GRNI_MATCH',
              sourceId: grniId,
              sourceState: 'MATCHED',
              ruleVersion: 'inv-grni-match-v1',
            },
            lines,
          },
          h
        );
        varianceEntryId = outcome.entryId;
      }
      // Resolution = invoiced + returned covers the whole received quantity:
      // a partially-returned accrual can still fully clear on the remainder.
      const fullyMatched = g!.matchedQuantity
        .plus(quantity)
        .plus(g!.returnedQuantity)
        .eq(g!.quantity);
      const allocation = await this.repo.createGrniMatch(h, a.tenantId, {
        bookId,
        grniAccrualId: grniId,
        apInvoiceId: input.apInvoiceId,
        apInvoiceLineId: input.apInvoiceLineId,
        quantity,
        invoiceAmount,
        accrualAmount,
        varianceAmount: variance,
        varianceEntryId,
        matchedBy: a.userId,
      });
      const update: Record<string, unknown> = {
        matchedQuantity: g!.matchedQuantity.plus(quantity),
        matchedInvoiceAmount: g!.matchedInvoiceAmount.plus(invoiceAmount),
        priceVarianceAmount: g!.priceVarianceAmount?.plus(variance) ?? variance,
        status: fullyMatched ? 'CLEARED' : 'PARTIALLY_MATCHED',
      };
      if (fullyMatched) {
        update.clearedByInvoiceId = input.apInvoiceId;
        update.clearedByInvoiceLineId = input.apInvoiceLineId;
        update.clearedAt = new Date();
        update.clearedAmount = g!.matchedInvoiceAmount.plus(invoiceAmount);
      }
      const claimed = await this.repo.transitionGrni(
        h,
        a.tenantId,
        grniId,
        ['ACCRUED', 'PARTIALLY_MATCHED'],
        update
      );
      if (!claimed) this.throwState('match', grniId);
      return { replayed: false as const, allocation };
    });
  }

  listGrniMatches(actor: AccountingActor, bookId: string, grniId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listGrniMatches(h, a.tenantId, bookId, { grniAccrualId: grniId }),
    }));
  }

  /* ==================================================== purchase returns */

  /**
   * PHASE 8A — the financial effect of a physically dispatched supplier
   * return (`inventory.movement.purchase-return.v1`). Two legs by origin:
   *
   *   UNBILLED — the returned quantity was never invoiced: Dr GRNI /
   *   Cr Inventory at the receipt's own cost, shrinking the accrual's
   *   eligible remainder (`returnedQuantity`/`returnedAmount` accumulate,
   *   and `matchGrni` already excludes them from matchable capacity).
   *
   *   INVOICED — the quantity was already claimed by a posted AP invoice:
   *   the posted liability is NEVER rewritten. Without a credit note the
   *   goods value moves to the policy's supplier-claim account and the
   *   return stays `INVOICED_PENDING` until `registerApCreditNote` settles
   *   it Dr AP / Cr claim; a missing claim account is a fail-closed
   *   ACCOUNTING_CONFIGURATION_REQUIRED, not a silent plug.
   *
   * Cost provenance: FIFO consumes the ORIGINAL receipt layer (never a
   * blended draw, never rewriting prior consumption); WEIGHTED_AVERAGE
   * credits at the locked balance's running average — the same valuation
   * basis issues use, with historical layer facts untouched.
   *
   * Idempotent on `sourceMovementId` via `accounting_purchase_return`;
   * one transaction holds the journal (sole writer), the accrual update,
   * the layer draw and the register row — exactly one financial effect
   * under at-least-once delivery.
   */
  async postPurchaseReturn(actor: AccountingActor, bookId: string, input: PurchaseReturnInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const quantity = this.positive(input.quantity, 'quantity');
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    const key = `inv:pret:${bookId}:${input.movementId}:v1`;

    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId);
      await this.repo.lockMovement(h, a.tenantId, bookId, input.movementId);
      const prior = await this.repo.findPurchaseReturnByMovement(
        h,
        a.tenantId,
        bookId,
        input.movementId
      );
      if (prior) {
        if (
          prior.itemId !== input.itemId ||
          !prior.quantity.eq(quantity) ||
          prior.receiptMovementId !== input.receiptMovementId
        )
          this.throwState('replay purchase return', input.movementId);
        return {
          replayed: true as const,
          entryId: prior.entryId,
          purchaseReturnId: prior.id,
          status: prior.status,
        };
      }
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register; returns cannot post.',
          {}
        );
      }

      // The accrual is the GRNI-side context. Resolved through the receipt
      // line (commerce provenance) or the accrual's own receipt linkage.
      const grni = input.receiptLineId
        ? await this.repo.findGrniByReceiptLine(h, a.tenantId, bookId, input.receiptLineId)
        : null;
      if (!grni) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The return does not resolve to a GRNI accrual; only returns against priced purchase receipts carry this event.',
          { movementId: input.movementId }
        );
      }
      const g = await this.repo.lockGrni(h, a.tenantId, grni.id);
      if (!g || g.bookId !== bookId) this.throwNotFound('grni accrual', grni.id);

      const unmatched = g!.quantity.minus(g!.matchedQuantity).minus(g!.returnedQuantity);
      const unbilledQty = Prisma.Decimal.min(quantity, Prisma.Decimal.max(unmatched, ZERO));
      const invoicedQty = quantity.minus(unbilledQty);

      // Invoice context for the invoiced leg: explicit event reference or
      // the accrual's own allocation/clearing provenance.
      let apInvoiceId = input.apInvoiceId ?? g!.clearedByInvoiceId;
      let apInvoiceLineId = input.apInvoiceLineId ?? g!.clearedByInvoiceLineId;
      if (invoicedQty.comparedTo(ZERO) > 0 && (!apInvoiceId || !apInvoiceLineId)) {
        const latest = await this.repo.latestGrniMatch(h, a.tenantId, bookId, g!.id);
        apInvoiceId = latest?.apInvoiceId ?? null;
        apInvoiceLineId = latest?.apInvoiceLineId ?? null;
      }
      if (invoicedQty.comparedTo(ZERO) > 0 && (!apInvoiceId || !apInvoiceLineId)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The return dips into invoiced quantity but resolves to no posted AP invoice line.',
          { movementId: input.movementId }
        );
      }

      // ---- cost side: original-layer draw (FIFO) or running average (WA).
      await this.repo.lockStockKey(h, a.tenantId, bookId, input.itemId, input.warehouseId);
      const bal = await this.repo.lockBalance(
        h,
        a.tenantId,
        bookId,
        input.itemId,
        input.warehouseId
      );
      if (!bal || bal.quantity.comparedTo(quantity) < 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
          'Return quantity exceeds the valued on-hand balance.',
          { itemId: input.itemId, warehouseId: input.warehouseId }
        );
      }
      let invCost = ZERO;
      const draws: { layerId: string; quantity: Prisma.Decimal; unitCost: Prisma.Decimal; totalCost: Prisma.Decimal }[] = [];
      if (policy.method === 'FIFO') {
        const layer = await this.repo.findLayerByMovement(
          h,
          a.tenantId,
          bookId,
          input.receiptMovementId
        );
        if (!layer) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
            'The original receipt cost layer is missing; the return has no cost provenance.',
            { receiptMovementId: input.receiptMovementId }
          );
        }
        const ok = await this.repo.consumeLayer(h, a.tenantId, layer.id, quantity);
        if (!ok) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
            'The original cost layer no longer holds the return quantity — the goods were already consumed by issues.',
            { layerId: layer.id }
          );
        }
        draws.push({
          layerId: layer.id,
          quantity,
          unitCost: layer.unitCost,
          totalCost: round4(quantity.times(layer.unitCost)),
        });
        invCost = draws[0].totalCost;
      } else {
        const avg = bal.quantity.comparedTo(ZERO) > 0 ? bal.value.dividedBy(bal.quantity) : ZERO;
        invCost = round4(quantity.times(avg));
        // Same drawdown discipline as issues: WAVG prices the removal from the
        // blended pool, but layer.quantityRemaining must still retire so
        // landed-cost splits and return-capacity checks see honest residue.
        const layers = await this.repo.lockOpenLayers(h, a.tenantId, bookId, input.itemId, input.warehouseId);
        const openQty = layers.reduce((s, l) => s.plus(l.quantityRemaining), ZERO);
        let left = quantity;
        if (openQty.comparedTo(ZERO) > 0) {
          for (let i = 0; i < layers.length && left.comparedTo(ZERO) > 0; i++) {
            const layer = layers[i];
            const share = i === layers.length - 1
              ? layer.quantityRemaining
              : round4(quantity.times(layer.quantityRemaining).div(openQty));
            const draw = Prisma.Decimal.min(share, layer.quantityRemaining, left);
            if (draw.comparedTo(ZERO) <= 0) continue;
            const ok = await this.repo.consumeLayer(h, a.tenantId, layer.id, draw);
            if (!ok) {
              throw postingError(
                ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
                'Cost-layer consumption raced; retry the return.',
                { layerId: layer.id }
              );
            }
            draws.push({ layerId: layer.id, quantity: draw, unitCost: layer.unitCost, totalCost: round4(draw.times(avg)) });
            left = left.minus(draw);
          }
        }
        if (left.comparedTo(ZERO) > 0) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_INSUFFICIENT_STOCK,
            'Open cost layers do not cover the return quantity.',
            { itemId: input.itemId }
          );
        }
      }

      // ---- obligation side legs.
      const grniDebit = round4(unbilledQty.times(g!.unitCost));
      const invoiceUnit =
        g!.matchedQuantity.comparedTo(ZERO) > 0
          ? g!.matchedInvoiceAmount.dividedBy(g!.matchedQuantity)
          : g!.unitCost;
      const invoicedDebit = round4(invoicedQty.times(invoiceUnit));

      const creditNote =
        invoicedQty.comparedTo(ZERO) > 0
          ? await this.repo.findApCreditNoteByMovement(h, a.tenantId, bookId, input.movementId)
          : null;

      let apAccountId: string | null = null;
      if (creditNote) {
        const ap = await this.repo.postedInvoiceApAccount(h, a.tenantId, bookId, apInvoiceId!);
        if (!ap) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
            'The credit note resolves to no posted AP liability account.',
            { apInvoiceId }
          );
        }
        apAccountId = ap.accountIdentityId;
      }
      if (invoicedQty.comparedTo(ZERO) > 0 && !creditNote && !policy.supplierClaimAccountId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'An invoiced return without a supplier credit note needs the policy supplier-claim account; none is configured.',
          { movementId: input.movementId }
        );
      }

      // ---- journal: balanced through the sole writer, never plugged.
      const lines: PostingLineInput[] = [];
      let lineNo = 1;
      if (grniDebit.comparedTo(ZERO) > 0) {
        lines.push({
          accountIdentityId: policy.grniAccountId,
          debit: grniDebit.toFixed(),
          credit: ZERO.toFixed(),
          lineNo: lineNo++,
        });
      }
      if (invoicedDebit.comparedTo(ZERO) > 0) {
        lines.push({
          accountIdentityId: creditNote ? apAccountId! : policy.supplierClaimAccountId!,
          debit: invoicedDebit.toFixed(),
          credit: ZERO.toFixed(),
          lineNo: lineNo++,
        });
      }
      const totalDebit = grniDebit.plus(invoicedDebit);
      const variance = totalDebit.minus(invCost);
      if (variance.comparedTo(ZERO) !== 0 && !policy.purchaseVarianceAccountId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'The return value differs from the removed cost and no purchase-variance account is configured.',
          { variance: variance.toFixed() }
        );
      }
      if (variance.comparedTo(ZERO) > 0) {
        lines.push({
          accountIdentityId: policy.purchaseVarianceAccountId!,
          debit: ZERO.toFixed(),
          credit: variance.toFixed(),
          lineNo: lineNo++,
        });
      } else if (variance.comparedTo(ZERO) < 0) {
        lines.push({
          accountIdentityId: policy.purchaseVarianceAccountId!,
          debit: variance.abs().toFixed(),
          credit: ZERO.toFixed(),
          lineNo: lineNo++,
        });
      }
      lines.push({
        accountIdentityId: policy.inventoryAccountId,
        debit: ZERO.toFixed(),
        credit: invCost.toFixed(),
        lineNo: lineNo,
      });

      const status = creditNote
        ? 'INVOICED_SETTLED'
        : invoicedQty.comparedTo(ZERO) > 0
          ? 'INVOICED_PENDING'
          : 'UNBILLED_REVERSED';

      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate,
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId: journal.id,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Purchase return ${input.movementId}`,
            sourceContext: 'INVENTORY',
            sourceType: 'INV_PURCHASE_RETURN',
            sourceId: input.movementId,
            sourceState: 'POSTED',
            ruleVersion: 'inv-purchase-return-v1',
          },
          lines,
        },
        h
      );

      // ---- durable facts, same commit.
      await this.repo.upsertBalance(
        h,
        a.tenantId,
        { bookId, itemId: input.itemId, warehouseId: input.warehouseId },
        bal.quantity.minus(quantity),
        Prisma.Decimal.max(bal.value.minus(invCost), ZERO)
      );
      for (const d of draws) {
        await this.repo.createConsumption(h, a.tenantId, {
          layerId: d.layerId,
          issueMovementId: input.movementId,
          quantity: d.quantity,
          unitCost: d.unitCost,
          totalCost: d.totalCost,
          runId: null,
        });
      }
      const returned = g!.returnedQuantity.plus(quantity);
      const resolved = g!.matchedQuantity.plus(returned).comparedTo(g!.quantity) >= 0;
      const nextStatus = resolved
        ? g!.matchedQuantity.comparedTo(ZERO) > 0
          ? 'CLEARED'
          : 'RETURNED'
        : g!.status === 'CLEARED'
          ? 'CLEARED'
          : g!.status;
      const claimed = await this.repo.transitionGrni(
        h,
        a.tenantId,
        g!.id,
        ['ACCRUED', 'PARTIALLY_MATCHED', 'CLEARED', 'RETURNED'],
        {
          returnedQuantity: returned,
          returnedAmount: round4(g!.returnedAmount.plus(quantity.times(g!.unitCost))),
          status: nextStatus,
        }
      );
      if (!claimed) this.throwState('return', g!.id);
      const row = await this.repo.createPurchaseReturn(h, a.tenantId, {
        bookId,
        sourceMovementId: input.movementId,
        receiptMovementId: input.receiptMovementId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        quantity,
        unitCost: policy.method === 'FIFO' && draws.length ? draws[0].unitCost : invCost.dividedBy(quantity),
        amount: invCost,
        grniAccrualId: g!.id,
        apInvoiceId: apInvoiceId ?? null,
        apInvoiceLineId: apInvoiceLineId ?? null,
        creditNoteId: creditNote?.id ?? null,
        status,
        entryId: outcome.entryId,
        supplierRef: input.supplierRef ?? null,
      });

      // Landed-cost reversal, same commit: the returned quantity's
      // capitalized share is expensed (the freight is sunk) and the
      // allocation register stamps the reversal against its own provenance.
      // No layer / no variance account → no allocations can exist.
      if (policy.purchaseVarianceAccountId) {
        const receiptLayer = await this.repo.findLayerByMovement(
          h,
          a.tenantId,
          bookId,
          input.receiptMovementId
        );
        if (receiptLayer) {
          await this.landedCost.reverseForReturn(h, a, bookId, {
            receiptMovementId: input.receiptMovementId,
            returnMovementId: input.movementId,
            quantity,
            quantityReceived: receiptLayer.quantityReceived,
            creditAccountId: policy.purchaseVarianceAccountId,
            debitAccountId: policy.cogsAccountId,
            journalId: journal.id,
            businessDate,
            userId: a.userId,
          });
        }
      }
      return {
        replayed: false as const,
        entryId: outcome.entryId,
        purchaseReturnId: row.id,
        status,
      };
    });
  }

  /**
   * Register the supplier's credit note against a PENDING invoiced return:
   * Dr the invoice's own AP account / Cr the supplier-claim account. The
   * original invoice and its journal are never touched — the settlement is
   * a new compensating posting. Idempotent on `returnMovementId`.
   */
  async registerApCreditNote(actor: AccountingActor, bookId: string, input: ApCreditNoteInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = this.positive(input.amount, 'amount');
    const businessDate = this.parseDate(input.businessDate, 'businessDate');

    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId);
      const movementId = input.returnMovementId ?? null;
      if (movementId) {
        const existing = await this.repo.findApCreditNoteByMovement(
          h,
          a.tenantId,
          bookId,
          movementId
        );
        if (existing) {
          if (!existing.amount.eq(amount) || existing.apInvoiceId !== input.apInvoiceId)
            this.throwState('replay credit note', movementId);
          return { replayed: true as const, creditNote: existing };
        }
      }
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      if (!policy.supplierClaimAccountId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REQUIRES_CONFIGURATION,
          'Settling a pending return needs the policy supplier-claim account; none is configured.',
          {}
        );
      }
      const ret = movementId
        ? await this.repo.findPurchaseReturnByMovement(h, a.tenantId, bookId, movementId)
        : input.purchaseReturnId
          ? await this.repo.findPurchaseReturnById(h, a.tenantId, bookId, input.purchaseReturnId)
          : null;
      if (!ret) this.throwNotFound('purchase return', input.purchaseReturnId ?? movementId ?? '');
      if (ret!.status !== 'INVOICED_PENDING') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_STATE_INVALID,
          'Only a return awaiting supplier settlement can take a credit note.',
          { status: ret!.status }
        );
      }
      const ap = await this.repo.postedInvoiceApAccount(h, a.tenantId, bookId, input.apInvoiceId);
      if (!ap) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'The credit note names no POSTED supplier invoice in this book.',
          { apInvoiceId: input.apInvoiceId }
        );
      }
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register.',
          {}
        );
      }
      const key = `inv:pret-cn:${bookId}:${movementId ?? input.purchaseReturnId}:v1`;
      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate,
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId: journal.id,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Supplier credit note for return ${movementId ?? ret!.id}`,
            sourceContext: 'INVENTORY',
            sourceType: 'AP_CREDIT_NOTE',
            sourceId: movementId ?? ret!.id,
            sourceState: 'POSTED',
            ruleVersion: 'inv-ap-credit-note-v1',
          },
          lines: [
            {
              accountIdentityId: ap.accountIdentityId,
              debit: amount.toFixed(),
              credit: ZERO.toFixed(),
              lineNo: 1,
            },
            {
              accountIdentityId: policy.supplierClaimAccountId,
              debit: ZERO.toFixed(),
              credit: amount.toFixed(),
              lineNo: 2,
            },
          ],
        },
        h
      );
      const note = await this.repo.createApCreditNote(h, a.tenantId, {
        bookId,
        apInvoiceId: input.apInvoiceId,
        apInvoiceLineId: input.apInvoiceLineId,
        purchaseReturnId: ret!.id,
        returnMovementId: movementId,
        amount,
        status: 'POSTED',
        postedEntryId: outcome.entryId,
        supplierRef: input.supplierRef ?? ret!.supplierRef,
        receivedBy: a.userId,
      });
      const settled = await this.repo.transitionPurchaseReturn(
        h,
        a.tenantId,
        ret!.id,
        ['INVOICED_PENDING'],
        { status: 'INVOICED_SETTLED', creditNoteId: note.id }
      );
      if (!settled) this.throwState('settle return', ret!.id);
      // WP-09E / D8 mirror — restore commitment authority for the ORIGINAL
      // consumption this note settles, bounded by what the original invoice's
      // entry consumed and nothing else. Same transaction: a mirror refusal
      // rolls back the whole credit-note posting, so a settled claim can
      // never exist without its matching budget mirror.
      const invLine = await this.repo.invoiceLineForCreditNote(
        h, a.tenantId, bookId, input.apInvoiceId, input.apInvoiceLineId
      );
      if (invLine?.purchaseLineId && invLine.invoice?.postedEntryId) {
        await this.budget.reverseConsumedForCreditNote(h, a.tenantId, {
          purchaseLineId: invLine.purchaseLineId,
          originalEntryId: invLine.invoice.postedEntryId,
          amount: amount.toString(),
          journalEntryId: outcome.entryId,
          creditNoteId: note.id,
          actorUserId: a.userId,
        });
      }
      return { replayed: false as const, creditNote: note, entryId: outcome.entryId };
    });
  }

  listPurchaseReturns(
    actor: AccountingActor,
    bookId: string,
    filter: { grniAccrualId?: string; apInvoiceId?: string; status?: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listPurchaseReturns(h, a.tenantId, bookId, filter),
    }));
  }

  /* ======================================================== runs + recon */

  async createRun(
    actor: AccountingActor,
    bookId: string,
    input: { periodId: string; businessDate: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    return this.unitOfWork.run(async (h) => {
      await this.requirePolicy(h, a.tenantId, bookId);
      const period = await this.repo.periodExists(h, a.tenantId, bookId, input.periodId);
      if (!period) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
          'That period does not exist in this book.',
          { periodId: input.periodId }
        );
      }
      const run = await this.repo.createRun(h, a.tenantId, {
        bookId,
        periodId: input.periodId,
        businessDate,
        status: 'DRAFT',
        createdBy: a.userId,
      });
      return { runId: run.id };
    });
  }

  /** DRAFT → CALCULATED: snapshot every balance row; total vs nothing yet. */
  async calculateRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.repo.lockRun(h, a.tenantId, runId);
      if (!run || run.bookId !== bookId) this.throwNotFound('valuation run', runId);
      this.assertStatus(run!.status, ['DRAFT'], 'calculate', runId);
      const balances = await this.repo.listBalances(h, a.tenantId, bookId);
      const total = balances.reduce((acc, b) => acc.plus(b.value), ZERO);
      for (const b of balances) {
        await this.repo.createRunLine(h, a.tenantId, {
          runId,
          bookId,
          movementId: null, // snapshot line keyed on the item — one row per item/warehouse
          kind: 'BALANCE_SNAPSHOT',
          sourceType: 'VALUATION_BALANCE',
          sourceId: b.warehouseId,
          itemId: b.itemId,
          warehouseId: b.warehouseId,
          baseQuantity: b.quantity,
          unitCost: b.quantity.comparedTo(ZERO) > 0 ? round4(b.value.dividedBy(b.quantity)) : ZERO,
          totalCost: b.value,
          costSource: 'RULE_COMPUTED',
          priced: true,
        });
      }
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['DRAFT'], {
        status: 'CALCULATED',
        calculatedBy: a.userId,
        movementCount: balances.length,
        totalValue: total,
      });
      if (!ok) this.throwState('calculate', runId);
    });
  }

  async validateRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.repo.lockRun(h, a.tenantId, runId);
      if (!run || run.bookId !== bookId) this.throwNotFound('valuation run', runId);
      this.assertStatus(run!.status, ['CALCULATED'], 'validate', runId);
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['CALCULATED'], {
        status: 'VALIDATED',
        validatedBy: a.userId,
      });
      if (!ok) this.throwState('validate', runId);
    });
  }

  async approveRun(actor: AccountingActor, bookId: string, runId: string, reason?: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.repo.lockRun(h, a.tenantId, runId);
      if (!run || run.bookId !== bookId) this.throwNotFound('valuation run', runId);
      this.assertStatus(run!.status, ['VALIDATED'], 'approve', runId);
      if (run!.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a valuation run cannot be its creator.',
          { runId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h,
        a,
        bookId,
        'INV_VALUATION_RUN',
        runId,
        run!.createdBy,
        reason ?? null
      );
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['VALIDATED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwState('approve', runId);
    });
  }

  /**
   * APPROVED → POSTED: reconciles the valued total against the posted GL
   * balance of the policy's inventory account. A nonzero variance posts ONE
   * adjusting journal (write-off account as the counterpart) — history is
   * never rewritten.
   */
  async postRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = `inv:run:${runId}:posted:v1`;
    return this.unitOfWork.run(async (h) => {
      await this.repo.lockValuationBook(h, a.tenantId, bookId, true);
      const run = await this.repo.lockRun(h, a.tenantId, runId);
      if (!run || run.bookId !== bookId) this.throwNotFound('valuation run', runId);
      if (run!.status === 'POSTED' && run!.idempotencyKey === key) return;
      this.assertStatus(run!.status, ['APPROVED'], 'post', runId);
      const prior = await this.repo.findPostedRunEntry(h, a.tenantId, bookId, runId);
      if (prior) {
        const linked = await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
          status: 'POSTED',
          idempotencyKey: key,
          journalId: prior.journalId,
          postedEntryId: prior.id,
          postedBy: prior.createdByUserId,
        });
        if (!linked) this.throwState('post', runId);
        return;
      }
      const balances = await this.repo.listBalances(h, a.tenantId, bookId);
      const snapshots = await this.repo.listRunLines(h, a.tenantId, runId);
      const byStock = new Map(
        snapshots.map((line) => [JSON.stringify([line.itemId, line.warehouseId]), line])
      );
      if (
        snapshots.length !== balances.length ||
        !balances.reduce((sum, b) => sum.plus(b.value), ZERO).eq(run!.totalValue) ||
        balances.some((b) => {
          const line = byStock.get(JSON.stringify([b.itemId, b.warehouseId]));
          return (
            !line ||
            line.kind !== 'BALANCE_SNAPSHOT' ||
            !line.baseQuantity.eq(b.quantity) ||
            !line.totalCost.eq(b.value)
          );
        })
      ) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_SNAPSHOT_STALE,
          'Valuation balances changed after calculation; create and independently approve a new run.',
          { runId, bookId }
        );
      }
      const policy = await this.requirePolicy(h, a.tenantId, bookId);
      const journal = await this.repo.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register.',
          {}
        );
      }
      const gl = await this.repo.glAccountBalance(h, a.tenantId, bookId, policy.inventoryAccountId);
      const variance = gl.minus(run!.totalValue);
      let postedEntryId: string | null = null;
      if (variance.comparedTo(ZERO) !== 0) {
        const loss = variance.comparedTo(ZERO) > 0; // GL above valued → write down
        const amount = variance.abs();
        const lines: PostingLineInput[] = loss
          ? [
              {
                accountIdentityId: policy.writeOffAccountId,
                debit: amount.toFixed(),
                credit: ZERO.toFixed(),
                lineNo: 1,
              },
              {
                accountIdentityId: policy.inventoryAccountId,
                debit: ZERO.toFixed(),
                credit: amount.toFixed(),
                lineNo: 2,
              },
            ]
          : [
              {
                accountIdentityId: policy.inventoryAccountId,
                debit: amount.toFixed(),
                credit: ZERO.toFixed(),
                lineNo: 1,
              },
              {
                accountIdentityId: policy.writeOffAccountId,
                debit: ZERO.toFixed(),
                credit: amount.toFixed(),
                lineNo: 2,
              },
            ];
        const outcome = await this.writer.post(
          {
            actor: a,
            bookId,
            businessDate: run!.businessDate,
            idempotencyKey: key,
            entry: {
              kind: 'new',
              journalId: journal.id,
              entryType: 'SYSTEM',
              createdByUserId: a.userId,
              description: `Inventory valuation run ${runId} adjustment`,
              sourceContext: 'INVENTORY',
              sourceType: 'INV_VALUATION_RUN',
              sourceId: runId,
              sourceState: 'POSTED',
              ruleVersion: 'inv-run-v1',
            },
            lines,
          },
          h
        );
        postedEntryId = outcome.entryId;
      }
      const posted = await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
        status: 'POSTED',
        idempotencyKey: key,
        journalId: journal.id,
        postedBy: a.userId,
        postedEntryId,
      });
      if (!posted) this.throwState('post', runId);
    });
  }

  listRuns(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listRuns(h, a.tenantId, bookId),
    }));
  }

  getRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const run = await this.repo.lockRun(h, a.tenantId, runId);
      if (!run || run.bookId !== bookId) this.throwNotFound('valuation run', runId);
      return { run, lines: await this.repo.listRunLines(h, a.tenantId, runId) };
    });
  }

  /** The reconciliation view: valued total vs posted GL, per account. */
  async reconcile(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const policy = await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      if (!policy) return { configured: false as const };
      const valued = await this.repo.totalBookValue(h, a.tenantId, bookId);
      const gl = await this.repo.glAccountBalance(h, a.tenantId, bookId, policy.inventoryAccountId);
      return {
        configured: true as const,
        method: policy.method,
        valuedTotal: valued.toFixed(),
        glBalance: gl.toFixed(),
        variance: gl.minus(valued).toFixed(),
        reconciled: gl.comparedTo(valued) === 0,
      };
    });
  }

  listLayers(actor: AccountingActor, bookId: string, itemId?: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listLayers(h, a.tenantId, bookId, itemId),
    }));
  }

  listBalances(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listBalances(h, a.tenantId, bookId),
    }));
  }

  /* ================================================================ intern */

  private async requirePolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<PolicyRow> {
    const policy = await this.repo.findPublishedPolicy(h, tenantId, bookId);
    if (!policy) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_CONFIGURATION_REQUIRED,
        'This book has no PUBLISHED inventory valuation policy.',
        { bookId }
      );
    }
    return policy;
  }

  private decimal(raw: string, field: string): Prisma.Decimal {
    try {
      return new Prisma.Decimal(raw);
    } catch {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
        `${field} must be a decimal string.`,
        { field, raw }
      );
    }
  }

  private positive(raw: string, field: string): Prisma.Decimal {
    const d = this.decimal(raw, field);
    if (d.comparedTo(ZERO) <= 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID, `${field} must be positive.`, {
        field,
      });
    }
    return d;
  }

  private nonNegative(raw: string, field: string): Prisma.Decimal {
    const d = this.decimal(raw, field);
    if (d.comparedTo(ZERO) < 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
        `${field} cannot be negative.`,
        { field }
      );
    }
    return d;
  }

  private parseDate(raw: string, field: string): Date {
    const d = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_INVALID,
        `${field} must be a YYYY-MM-DD date.`,
        { field, raw }
      );
    }
    return d;
  }

  private assertStatus(actual: string, allowed: readonly string[], action: string, id: string) {
    if (!allowed.includes(actual)) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.INVENTORY_STATE_INVALID,
        `Cannot ${action} a record in status ${actual}.`,
        { id, status: actual }
      );
    }
  }

  private throwNotFound(what: string, id: string): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.INVENTORY_NOT_FOUND,
      `That ${what} does not exist in scope.`,
      { id }
    );
  }

  private throwState(action: string, id: string): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.INVENTORY_STATE_INVALID,
      `Concurrent transition during ${action}.`,
      { id }
    );
  }
}
