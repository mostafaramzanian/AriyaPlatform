/**
 * PHASE 8B — LANDED COST ENGINE (AC-COST-01).
 *
 * OWNERSHIP. Inventory owns PHYSICAL quantities; this service owns the MONEY
 * side of acquisition costs: categories, a book-scoped versioned policy,
 * document lifecycle and the deterministic distribution of eligible cost
 * lines onto cost layers / valuation balances. Every journal goes through
 * `AccountingPostingWriter` — no parallel writer, ever.
 *
 * ACCOUNTING SHAPE. The supplier's cost invoice is booked through AP against
 * the clearing account (Dr clearing / Cr AP). Posting a landed-cost document
 * moves it onward, exactly once:
 *
 *   Dr Inventory (remaining-stock share of capitalizable lines)
 *   Dr COGS adjustment (consumed share of capitalizable lines)
 *   Dr category expense account (non-capitalizable lines)
 *   Cr clearing account (the document total)
 *
 * A cost invoice therefore never creates a second AP liability through this
 * path, and an already-consumed unit's share never capitalizes onto the
 * stock that remains.
 *
 * SPLIT RULE (partially consumed receipts — the mandatory control). For each
 * allocation, `inventoryAmount = allocated × quantityRemaining ÷
 * quantityReceived` (round-4), `cogsAmount = allocated − inventoryAmount`.
 * Both are recomputed under a FOR UPDATE layer claim at post time, so a late
 * issue between validate and post moves the share honestly.
 *
 * ROUNDING. Per line: `allocated = round4(amount × basis ÷ denominator)`;
 * the residual (|residual| ≤ 0.0001 per allocation) is assigned to the
 * allocation with the greatest basis — ties break on `receiptMovementId`
 * lexical order, so the rule is reproducible, never arbitrary.
 *
 * BASIS. QUANTITY → layer.quantityReceived; PURCHASE_VALUE → received ×
 * unitCost; WEIGHT / VOLUME / DIRECT_ALLOCATION → the verified `basisValue`
 * the caller supplied at document creation. A missing basis is a typed
 * ACCOUNTING_LANDED_COST_CONFIGURATION_REQUIRED refusal — quantity is never
 * silently substituted for an unavailable weight or volume.
 *
 * RETURNS. `reverseForReturn` runs inside the purchase-return posting
 * transaction: the returned quantity's allocated share is expensed (the
 * freight is sunk — it neither inflates the supplier claim nor stays on the
 * layer) and is capped at the amount originally attributed, per allocation,
 * idempotent on the return movement id.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork, AccountingTransactionHandle } from '../database/accounting-transaction';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import { AccountingInventoryRepository } from './accounting-inventory.repository';
import { AccountingLandedCostRepository } from './accounting-landed-cost.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

const round4 = (d: Prisma.Decimal) => d.toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
const round6 = (d: Prisma.Decimal) => d.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);

const METHODS = ['QUANTITY', 'WEIGHT', 'VOLUME', 'PURCHASE_VALUE', 'DIRECT_ALLOCATION'] as const;
type Method = (typeof METHODS)[number];
const EXPLICIT_BASIS: Method[] = ['WEIGHT', 'VOLUME', 'DIRECT_ALLOCATION'];

export interface CategoryInput {
  code: string;
  title: string;
  capitalizable: boolean;
  defaultMethod: Method;
  expenseAccountId?: string | null;
  taxTreatment?: 'NONE' | 'RECOVERABLE' | 'NON_RECOVERABLE';
}

export interface LandedCostPolicyInput {
  clearingAccountId: string;
  cogsAdjustmentAccountId?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  changeReason?: string | null;
}

export interface LandedCostDocumentInput {
  documentNumber: string;
  supplierRef?: string | null;
  apInvoiceId?: string | null;
  apInvoiceLineId?: string | null;
  purchaseDocumentId?: string | null;
  businessDate: string;
  currencyCode: string;
  lines: {
    categoryId: string;
    amount: string;
    method?: Method;
    description?: string | null;
    expenseAccountId?: string | null;
  }[];
  receipts: { receiptMovementId: string; basisValue?: string | null }[];
}

export interface ComputedAllocation {
  lineId: string;
  receiptMovementId: string;
  layerId: string | null;
  itemId: string;
  warehouseId: string;
  basis: Prisma.Decimal;
  denominator: Prisma.Decimal;
  allocatedAmount: Prisma.Decimal;
  inventoryAmount: Prisma.Decimal;
  cogsAmount: Prisma.Decimal;
  layer?: { quantityReceived: Prisma.Decimal; quantityRemaining: Prisma.Decimal; unitCost: Prisma.Decimal };
}

@Injectable()
export class AccountingLandedCostService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repo: AccountingLandedCostRepository,
    private readonly inv: AccountingInventoryRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService
  ) {}

  /* ========================================================= categories */

  listCategories(actor: AccountingActor) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listCategories(h, a.tenantId),
    }));
  }

  createCategory(actor: AccountingActor, input: CategoryInput) {
    const a = requireTenant(actor);
    if (!METHODS.includes(input.defaultMethod)) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, `Unknown allocation method "${input.defaultMethod}".`, {});
    }
    return this.unitOfWork.run(async (h) => {
      const row = await this.repo.createCategory(h, a.tenantId, {
        code: input.code,
        title: input.title,
        capitalizable: input.capitalizable,
        defaultMethod: input.defaultMethod,
        expenseAccountId: input.expenseAccountId ?? null,
        taxTreatment: input.taxTreatment ?? 'NONE',
        createdBy: a.userId,
      });
      return { categoryId: row.id };
    });
  }

  /* =========================================================== policies */

  listPolicies(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listPolicies(h, a.tenantId, bookId),
    }));
  }

  async createPolicy(actor: AccountingActor, bookId: string, input: LandedCostPolicyInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const effectiveFrom = this.parseDate(input.effectiveFrom, 'effectiveFrom');
    const effectiveTo = input.effectiveTo ? this.parseDate(input.effectiveTo, 'effectiveTo') : null;
    return this.unitOfWork.run(async (h) => {
      const versions = await this.repo.listPolicies(h, a.tenantId, bookId);
      const row = await this.repo.createPolicy(h, a.tenantId, {
        bookId,
        versionNumber: (versions[0]?.versionNumber ?? 0) + 1,
        status: 'DRAFT',
        clearingAccountId: input.clearingAccountId,
        cogsAdjustmentAccountId: input.cogsAdjustmentAccountId ?? null,
        effectiveFrom,
        effectiveTo,
        createdBy: a.userId,
        changeReason: input.changeReason ?? null,
      });
      return { policyId: row.id, versionNumber: row.versionNumber };
    });
  }

  /** DRAFT → VALIDATED: the clearing account must be postable in this book. */
  async validatePolicy(actor: AccountingActor, bookId: string, policyId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.findPolicy(h, a.tenantId, bookId, policyId);
      if (!p) this.throwNotFound('policy', policyId);
      this.assertStatus(p.status, ['DRAFT'], 'validate', policyId);
      for (const accountId of [
        p.clearingAccountId,
        ...(p.cogsAdjustmentAccountId ? [p.cogsAdjustmentAccountId] : []),
      ]) {
        const ok = await this.inv.accountExists(h, a.tenantId, bookId, accountId);
        if (!ok) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
            `Account ${accountId} is not posting-capable in this book's accepted chart.`,
            { accountId }
          );
        }
      }
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['DRAFT'], {
        status: 'VALIDATED',
        validatedBy: a.userId,
      });
      if (!ok.count) this.throwState('validate', policyId);
    });
  }

  /** VALIDATED → APPROVED: independent approval, SoD enforced. */
  async approvePolicy(actor: AccountingActor, bookId: string, policyId: string, reason?: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.findPolicy(h, a.tenantId, bookId, policyId);
      if (!p) this.throwNotFound('policy', policyId);
      this.assertStatus(p.status, ['VALIDATED'], 'approve', policyId);
      if (p.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a landed cost policy cannot be its author.',
          { policyId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'LANDED_COST_POLICY', policyId, p.createdBy, reason ?? null
      );
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['VALIDATED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok.count) this.throwState('approve', policyId);
    });
  }

  /** APPROVED → PUBLISHED: the prior PUBLISHED version archives atomically. */
  async publishPolicy(actor: AccountingActor, bookId: string, policyId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.findPolicy(h, a.tenantId, bookId, policyId);
      if (!p) this.throwNotFound('policy', policyId);
      this.assertStatus(p.status, ['APPROVED'], 'publish', policyId);
      await this.repo.archivePublishedPolicies(h, a.tenantId, bookId);
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['APPROVED'], {
        status: 'PUBLISHED',
        publishedBy: a.userId,
        publishedAt: new Date(),
      });
      if (!ok.count) this.throwState('publish', policyId);
    });
  }

  /* ========================================================== documents */

  listDocuments(actor: AccountingActor, bookId: string, status?: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({
      items: await this.repo.listDocuments(h, a.tenantId, bookId, status),
    }));
  }

  async getDocument(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      return {
        document: doc,
        lines: await this.repo.listLines(h, a.tenantId, id),
        allocations: await this.repo.listAllocations(h, a.tenantId, id),
        reversals: await this.repo.listReversals(h, a.tenantId, id),
      };
    });
  }

  async createDocument(actor: AccountingActor, bookId: string, input: LandedCostDocumentInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const businessDate = this.parseDate(input.businessDate, 'businessDate');
    if (!input.lines.length) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, 'A document needs at least one cost line.', {});
    }
    if (!input.receipts.length) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, 'A document needs at least one receipt target.', {});
    }
    return this.unitOfWork.run(async (h) => {
      let total = ZERO;
      let capitalizable = ZERO;
      let expense = ZERO;
      const lines: Record<string, unknown>[] = [];
      for (const l of input.lines) {
        const amount = this.positive(l.amount, 'amount');
        const category = await this.repo.findCategory(h, a.tenantId, l.categoryId);
        if (!category || !category.active) this.throwNotFound('category', l.categoryId);
        const method = l.method ?? (category.defaultMethod as Method);
        if (!METHODS.includes(method)) {
          throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, `Unknown allocation method "${method}".`, {});
        }
        if (!category.capitalizable && !category.expenseAccountId && !l.expenseAccountId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
            `Category ${category.code} is non-capitalizable but carries no expense account.`,
            { categoryId: category.id }
          );
        }
        total = total.plus(amount);
        if (category.capitalizable) capitalizable = capitalizable.plus(amount);
        else expense = expense.plus(amount);
        lines.push({
          categoryId: category.id,
          categoryCode: category.code,
          description: l.description ?? null,
          amount,
          capitalizable: category.capitalizable,
          method,
          expenseAccountId: l.expenseAccountId ?? category.expenseAccountId,
        });
      }
      const doc = await this.repo.createDocument(h, a.tenantId, {
        bookId,
        documentNumber: input.documentNumber,
        supplierRef: input.supplierRef ?? null,
        apInvoiceId: input.apInvoiceId ?? null,
        apInvoiceLineId: input.apInvoiceLineId ?? null,
        purchaseDocumentId: input.purchaseDocumentId ?? null,
        businessDate,
        currencyCode: input.currencyCode,
        status: 'DRAFT',
        receiptTargets: input.receipts,
        totalAmount: total,
        capitalizableAmount: capitalizable,
        expenseAmount: expense,
        createdBy: a.userId,
      });
      await this.repo.replaceLines(h, a.tenantId, doc.id, lines);
      return { documentId: doc.id };
    });
  }

  /** DRAFT → SUBMITTED. */
  async submitDocument(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      const ok = await this.repo.transitionDocument(h, a.tenantId, id, ['DRAFT'], {
        status: 'SUBMITTED',
        submittedBy: a.userId,
        submittedAt: new Date(),
      });
      if (!ok.count) this.throwState('submit', id);
    });
  }

  /**
   * SUBMITTED → VALIDATED: freeze the PUBLISHED policy version and compute
   * the deterministic allocation set. This is also the read path for the
   * allocation preview (`preview = true` computes without persisting).
   */
  async validateDocument(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      await this.repo.lockDocument(h, a.tenantId, id);
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      this.assertStatus(doc.status, ['SUBMITTED'], 'validate', id);
      const policy = await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      if (!policy) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
          'This book has no PUBLISHED landed cost policy.',
          { bookId }
        );
      }
      const computed = await this.computeAllocations(h, a.tenantId, bookId, doc);
      await this.repo.deleteAllocations(h, a.tenantId, id);
      await this.repo.createAllocations(
        h,
        computed.map((c) => ({
          tenantId: a.tenantId,
          documentId: id,
          lineId: c.lineId,
          bookId,
          receiptMovementId: c.receiptMovementId,
          layerId: c.layerId,
          itemId: c.itemId,
          warehouseId: c.warehouseId,
          basis: c.basis,
          denominator: c.denominator,
          allocatedAmount: c.allocatedAmount,
          inventoryAmount: c.inventoryAmount,
          cogsAmount: c.cogsAmount,
        }))
      );
      const ok = await this.repo.transitionDocument(h, a.tenantId, id, ['SUBMITTED'], {
        status: 'VALIDATED',
        validatedBy: a.userId,
        validatedAt: new Date(),
        policyVersionId: policy.id,
        policyVersionNumber: policy.versionNumber,
      });
      if (!ok.count) this.throwState('validate', id);
      return { allocationCount: computed.length };
    });
  }

  /** Read-only allocation preview for a SUBMITTED/VALIDATED document. */
  async previewDocument(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      if (['VALIDATED', 'APPROVED', 'POSTED'].includes(doc.status)) {
        return { items: await this.repo.listAllocations(h, a.tenantId, id), persisted: true };
      }
      return { items: await this.computeAllocations(h, a.tenantId, bookId, doc), persisted: false };
    });
  }

  /** VALIDATED → APPROVED: independent approval, SoD enforced. */
  async approveDocument(actor: AccountingActor, bookId: string, id: string, reason?: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      this.assertStatus(doc.status, ['VALIDATED'], 'approve', id);
      if (doc.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a landed cost document cannot be its author.',
          { documentId: id }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'LANDED_COST_DOCUMENT', id, doc.createdBy, reason ?? null
      );
      const ok = await this.repo.transitionDocument(h, a.tenantId, id, ['VALIDATED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
        approvedAt: new Date(),
      });
      if (!ok.count) this.throwState('approve', id);
    });
  }

  /**
   * APPROVED → POSTED: recompute the consumed split under FOR UPDATE layer
   * claims (a late issue honestly moves the share), post one balanced
   * journal through the sole writer, then apply the valuation effects and
   * stamp the journal id onto every allocation. Idempotent: replay resolves
   * to the stored `postedEntryId`.
   */
  async postDocument(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = `landedcost:${bookId}:${id}:v1`;
    return this.unitOfWork.run(async (h) => {
      await this.inv.lockValuationBook(h, a.tenantId, bookId);
      await this.repo.lockDocument(h, a.tenantId, id);
      const doc = await this.repo.findDocument(h, a.tenantId, bookId, id);
      if (!doc) this.throwNotFound('document', id);
      if (doc.status === 'POSTED') return { entryId: doc.postedEntryId, replayed: true };
      this.assertStatus(doc.status, ['APPROVED'], 'post', id);
      const policy = doc.policyVersionId
        ? await this.repo.findPolicy(h, a.tenantId, bookId, doc.policyVersionId)
        : await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      if (!policy) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
          'The frozen landed cost policy version is missing.',
          { documentId: id }
        );
      }
      const invPolicy = await this.inv.findPublishedPolicy(h, a.tenantId, bookId);
      if (!invPolicy) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.INVENTORY_CONFIGURATION_REQUIRED,
          'This book has no PUBLISHED inventory valuation policy.',
          { bookId }
        );
      }
      const lines = await this.repo.listLines(h, a.tenantId, id);
      // Recompute under layer claims — the split the post actually applies.
      const computed = await this.computeAllocations(h, a.tenantId, bookId, doc);
      const inventoryShare = computed.reduce((s, c) => s.plus(c.inventoryAmount), ZERO);
      const cogsShare = computed.reduce((s, c) => s.plus(c.cogsAmount), ZERO);
      const expenseShare = lines
        .filter((l) => !l.capitalizable)
        .reduce((s, l) => s.plus(new Prisma.Decimal(l.amount)), ZERO);
      const journal = await this.inv.findJournalByCode(h, a.tenantId, bookId, 'INVENTORY');
      if (!journal) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This book has no INVENTORY register; landed cost cannot post.',
          {}
        );
      }
      const cogsAccount = policy.cogsAdjustmentAccountId ?? invPolicy.cogsAccountId;
      const postingLines: PostingLineInput[] = [];
      let lineNo = 0;
      if (inventoryShare.comparedTo(ZERO) > 0) {
        postingLines.push({ accountIdentityId: invPolicy.inventoryAccountId, debit: inventoryShare.toFixed(), credit: ZERO.toFixed(), lineNo: ++lineNo });
      }
      if (cogsShare.comparedTo(ZERO) > 0) {
        postingLines.push({ accountIdentityId: cogsAccount, debit: cogsShare.toFixed(), credit: ZERO.toFixed(), lineNo: ++lineNo });
      }
      for (const l of lines.filter((x) => !x.capitalizable)) {
        postingLines.push({ accountIdentityId: l.expenseAccountId!, debit: new Prisma.Decimal(l.amount).toFixed(), credit: ZERO.toFixed(), lineNo: ++lineNo });
      }
      postingLines.push({ accountIdentityId: policy.clearingAccountId, debit: ZERO.toFixed(), credit: new Prisma.Decimal(doc.totalAmount).toFixed(), lineNo: ++lineNo });
      void expenseShare;
      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate: doc.businessDate,
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId: journal.id,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Landed cost ${doc.documentNumber}`,
            sourceContext: 'INVENTORY',
            sourceType: 'LANDED_COST',
            sourceId: id,
            sourceState: 'POSTED',
            ruleVersion: 'landed-cost-v1',
          },
          lines: postingLines,
        },
        h
      );
      // Valuation effects — layer basis for FIFO; balance for both methods.
      for (const c of computed) {
        if (c.inventoryAmount.comparedTo(ZERO) <= 0) continue;
        const bal = await this.inv.lockBalance(h, a.tenantId, bookId, c.itemId, c.warehouseId);
        await this.inv.upsertBalance(
          h, a.tenantId,
          { bookId, itemId: c.itemId, warehouseId: c.warehouseId },
          bal?.quantity ?? ZERO,
          (bal?.value ?? ZERO).plus(c.inventoryAmount)
        );
        if (c.layerId && c.layer && c.layer.quantityRemaining.comparedTo(ZERO) > 0) {
          const perUnit = c.inventoryAmount.div(c.layer.quantityRemaining);
          await this.repo.adjustLayerUnitCost(h, a.tenantId, c.layerId, c.layer.unitCost.plus(perUnit));
        }
      }
      // Persist the as-posted split + journal stamp.
      const stored = await this.repo.listAllocations(h, a.tenantId, id);
      for (const c of computed) {
        const row = stored.find((r) => r.lineId === c.lineId && r.receiptMovementId === c.receiptMovementId);
        if (row && (!row.inventoryAmount.eq(c.inventoryAmount) || !row.cogsAmount.eq(c.cogsAmount))) {
          await this.repo.updateAllocationSplit(h, a.tenantId, row.id, c.inventoryAmount, c.cogsAmount);
        }
      }
      await this.repo.markAllocationJournal(h, a.tenantId, stored.map((r) => r.id), outcome.entryId);
      const ok = await this.repo.transitionDocument(h, a.tenantId, id, ['APPROVED'], {
        status: 'POSTED',
        postedBy: a.userId,
        postedAt: new Date(),
        postedEntryId: outcome.entryId,
      });
      if (!ok.count) this.throwState('post', id);
      return { entryId: outcome.entryId, replayed: false };
    });
  }

  /**
   * PURCHASE-RETURN REVERSAL. Called inside the return's posting transaction
   * by `AccountingInventoryService.postPurchaseReturn`: the returned
   * quantity's allocated share is expensed — the freight is sunk; it neither
   * inflates the supplier claim nor stays on the layer. Capped per
   * allocation at the amount originally attributed, idempotent on the
   * return movement id.
   */
  async reverseForReturn(
    h: AccountingTransactionHandle,
    a: AccountingActor,
    bookId: string,
    input: {
      receiptMovementId: string;
      returnMovementId: string;
      quantity: Prisma.Decimal;
      quantityReceived: Prisma.Decimal;
      /** The account the return's goods value was debited to (claim or GRNI). */
      creditAccountId: string;
      /** The expense leg — policy cogs adjustment or inventory cogs. */
      debitAccountId: string;
      journalId: string;
      businessDate: Date;
      userId: string;
    }
  ): Promise<{ reversed: Prisma.Decimal; entryId: string | null }> {
    const allocations = await this.repo.listAllocationsForReceipt(
      h, a.tenantId, bookId, input.receiptMovementId
    );
    const open = allocations.filter((al) => al.reversedAmount.lt(al.allocatedAmount));
    if (!open.length) return { reversed: ZERO, entryId: null };
    const prior = await this.repo.findReversalByReturn(h, a.tenantId, bookId, input.returnMovementId);
    if (prior.length) {
      return { reversed: prior.reduce((s, r) => s.plus(r.amount), ZERO), entryId: prior[0].journalEntryId };
    }
    let total = ZERO;
    const rows: { allocationId: string; documentId: string; amount: Prisma.Decimal }[] = [];
    for (const al of open) {
      const share = round4(al.allocatedAmount.times(input.quantity).div(input.quantityReceived));
      const cap = al.allocatedAmount.minus(al.reversedAmount);
      const amount = share.gt(cap) ? cap : share;
      if (amount.comparedTo(ZERO) <= 0) continue;
      total = total.plus(amount);
      rows.push({ allocationId: al.id, documentId: al.documentId, amount });
    }
    if (total.comparedTo(ZERO) <= 0) return { reversed: ZERO, entryId: null };
    const outcome = await this.writer.post(
      {
        actor: a,
        bookId,
        businessDate: input.businessDate,
        idempotencyKey: `landedcost:return:${bookId}:${input.returnMovementId}:v1`,
        entry: {
          kind: 'new',
          journalId: input.journalId,
          entryType: 'SYSTEM',
          createdByUserId: input.userId,
          description: `Landed cost reversal on return ${input.returnMovementId}`,
          sourceContext: 'INVENTORY',
          sourceType: 'LANDED_COST_REVERSAL',
          sourceId: input.returnMovementId,
          sourceState: 'POSTED',
          ruleVersion: 'landed-cost-reversal-v1',
        },
        lines: [
          { accountIdentityId: input.debitAccountId, debit: total.toFixed(), credit: ZERO.toFixed(), lineNo: 1 },
          { accountIdentityId: input.creditAccountId, debit: ZERO.toFixed(), credit: total.toFixed(), lineNo: 2 },
        ],
      },
      h
    );
    for (const r of rows) {
      await this.repo.createReversal(h, {
        tenantId: a.tenantId,
        bookId,
        allocationId: r.allocationId,
        documentId: r.documentId,
        returnMovementId: input.returnMovementId,
        quantity: input.quantity,
        amount: r.amount,
        journalEntryId: outcome.entryId,
        createdBy: input.userId,
      });
      await this.repo.addReversedAmount(h, a.tenantId, r.allocationId, r.amount);
    }
    return { reversed: total, entryId: outcome.entryId };
  }

  /* ------------------------------------------------------------ reconcile */

  async reconcile(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const policy = await this.repo.findPublishedPolicy(h, a.tenantId, bookId);
      if (!policy) {
        return { configured: false, clearingBalance: null, allocated: null, reversed: null };
      }
      const clearingBalance = await this.inv.glAccountBalance(h, a.tenantId, bookId, policy.clearingAccountId);
      const rows = await this.repo.listDocuments(h, a.tenantId, bookId, 'POSTED');
      const allocs = (
        await Promise.all(rows.map((d) => this.repo.listAllocations(h, a.tenantId, d.id)))
      ).flat();
      return {
        configured: true,
        clearingBalance,
        documents: rows.length,
        allocated: allocs.reduce((s, al) => s.plus(al.allocatedAmount), ZERO),
        reversed: allocs.reduce((s, al) => s.plus(al.reversedAmount), ZERO),
      };
    });
  }

  /* ================================================================ intern */

  /**
   * The deterministic allocation computation shared by preview, validate
   * and post. Every target resolves to its cost layer; a missing layer is a
   * typed refusal — a receipt that was never valued cannot absorb cost.
   */
  private async computeAllocations(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    doc: { id: string; receiptTargets: unknown }
  ): Promise<ComputedAllocation[]> {
    const lines = await this.repo.listLines(h, tenantId, doc.id);
    const targets = (doc.receiptTargets ?? []) as { receiptMovementId: string; basisValue?: string | null }[];
    const layers: Record<string, Awaited<ReturnType<AccountingLandedCostRepository['lockLayerByMovement']>>> = {};
    for (const t of targets) {
      const layer = await this.repo.lockLayerByMovement(h, tenantId, bookId, t.receiptMovementId);
      if (!layer) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID,
          `Receipt ${t.receiptMovementId} has no valued cost layer in this book.`,
          { receiptMovementId: t.receiptMovementId }
        );
      }
      layers[t.receiptMovementId] = layer;
    }
    const out: ComputedAllocation[] = [];
    for (const line of lines) {
      // Non-capitalizable lines are expenses — they never absorb into a
      // cost layer and carry no allocation-register row.
      if (!line.capitalizable) continue;
      const method = line.method as Method;
      const basisOf = (t: { receiptMovementId: string; basisValue?: string | null }): Prisma.Decimal => {
        const layer = layers[t.receiptMovementId]!;
        if (method === 'QUANTITY') return layer.quantityReceived;
        if (method === 'PURCHASE_VALUE') return layer.quantityReceived.times(layer.unitCost);
        if (t.basisValue == null) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
            `Method ${method} requires a verified basis value for receipt ${t.receiptMovementId}.`,
            { receiptMovementId: t.receiptMovementId, method }
          );
        }
        return this.positive(t.basisValue, 'basisValue');
      };
      const denominator = round6(targets.reduce((s, t) => s.plus(basisOf(t)), ZERO));
      if (denominator.comparedTo(ZERO) <= 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.LANDED_COST_CONFIGURATION_REQUIRED,
          `Line ${line.categoryCode} has a zero allocation denominator.`,
          { lineId: line.id }
        );
      }
      const amount = new Prisma.Decimal(line.amount);
      const shares = targets.map((t) => {
        const basis = round6(basisOf(t));
        const allocated = round4(amount.times(basis).div(denominator));
        const layer = layers[t.receiptMovementId]!;
        const inventoryAmount = layer.quantityReceived.comparedTo(ZERO) > 0
          ? round4(allocated.times(layer.quantityRemaining).div(layer.quantityReceived))
          : ZERO;
        return {
          lineId: line.id,
          receiptMovementId: t.receiptMovementId,
          layerId: layer.id,
          itemId: layer.itemId,
          warehouseId: layer.warehouseId,
          basis,
          denominator,
          allocatedAmount: allocated,
          inventoryAmount,
          cogsAmount: allocated.minus(inventoryAmount),
          layer: {
            quantityReceived: layer.quantityReceived,
            quantityRemaining: layer.quantityRemaining,
            unitCost: layer.unitCost,
          },
        } satisfies ComputedAllocation;
      });
      // Largest-remainder residual → greatest basis, receiptMovementId tiebreak.
      const residual = amount.minus(shares.reduce((s, x) => s.plus(x.allocatedAmount), ZERO));
      if (residual.comparedTo(ZERO) !== 0) {
        const sorted = [...shares].sort((x, y) =>
          y.basis.comparedTo(x.basis) || y.receiptMovementId.localeCompare(x.receiptMovementId)
        );
        const target = sorted[0];
        target.allocatedAmount = target.allocatedAmount.plus(residual);
        const l = target.layer!;
        target.inventoryAmount = l.quantityReceived.comparedTo(ZERO) > 0
          ? round4(target.allocatedAmount.times(l.quantityRemaining).div(l.quantityReceived))
          : ZERO;
        target.cogsAmount = target.allocatedAmount.minus(target.inventoryAmount);
      }
      out.push(...shares);
    }
    return out;
  }

  private positive(raw: string, field: string): Prisma.Decimal {
    let d: Prisma.Decimal;
    try {
      d = new Prisma.Decimal(raw);
    } catch {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, `${field} must be a decimal string.`, { field });
    }
    if (d.comparedTo(ZERO) <= 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, `${field} must be positive.`, { field });
    }
    return d;
  }

  private parseDate(raw: string, field: string): Date {
    const d = new Date(`${raw}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime())) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_INVALID, `${field} must be a YYYY-MM-DD date.`, { field });
    }
    return d;
  }

  private assertStatus(actual: string, allowed: readonly string[], action: string, id: string) {
    if (!allowed.includes(actual)) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LANDED_COST_STATE_INVALID,
        `Cannot ${action} a record in status ${actual}.`,
        { id, status: actual }
      );
    }
  }

  private throwNotFound(what: string, id: string): never {
    throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_NOT_FOUND, `That ${what} does not exist in scope.`, { id });
  }

  private throwState(action: string, id: string): never {
    throw postingError(ACCOUNTING_POSTING_ERROR.LANDED_COST_STATE_INVALID, `Concurrent transition during ${action}.`, { id });
  }
}
