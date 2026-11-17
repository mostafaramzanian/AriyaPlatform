import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingApprovalsService } from './accounting-approvals.service';
import { AccountingBudgetRepository, BudgetLineInput } from './accounting-budget.repository';
import {
  ACCOUNTING_POSTING_ERROR,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

/**
 * PHASE 8D / WP-09 — BUDGET & COMMITMENT CONTROLS (ADR-0010).
 *
 * Budget ≠ GL. Reservation never posts a journal. Budget = approved
 * authorization, commitment = open reservation on a genuine source,
 * actual = posted accounting consumption.
 *
 *   available = allocation(period) − postedActual(scope) − Σ open commitments
 *
 * D7 — the availability check and reservation insert happen inside ONE
 * transaction with SELECT ... FOR UPDATE on the budget line row; concurrent
 * reservations serialize on that lock. D6 — (tenant, book, idempotencyKey)
 * replays return the stored row.
 */
const ZERO = new Prisma.Decimal('0');

export interface BudgetReservationRequest {
  bookId: string;
  planId: string;
  budgetLineId: string;
  periodId: string;
  sourceType: 'PURCHASE_ORDER' | 'MANUAL';
  sourceDocumentId: string;
  sourceLineId?: string | null;
  amount: string;
  currency: string;
  businessDate: string;
  idempotencyKey: string;
  /** An APPROVED exception id, when the reservation needs one. */
  exceptionId?: string | null;
}

type VersionStatus = 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'PUBLISHED' | 'SUPERSEDED';

@Injectable()
export class AccountingBudgetService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repo: AccountingBudgetRepository,
    private readonly approvals: AccountingApprovalsService
  ) {}

  // ---------------------------------------------------------------- plans

  async createPlan(actor: AccountingActor, input: {
    bookId: string; fiscalYearId: string; name: string; currencyCode: string;
  }) {
    const a = requireTenant(actor);
    assertBookScope(a, input.bookId);
    return this.unitOfWork.run(async (h) => {
      const book = await this.repo.findBook(h, a.tenantId, input.bookId);
      if (!book) this.notFound('book', input.bookId);
      if (book.functionalCurrencyCode !== input.currencyCode) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.CURRENCY_UNKNOWN,
          `Budget currency ${input.currencyCode} differs from the book's functional currency ${book.functionalCurrencyCode}.`,
          {}
        );
      }
      return this.repo.createPlan(h, a.tenantId, { ...input, preparedByUserId: a.userId });
    });
  }

  listPlans(actor: AccountingActor, bookId?: string) {
    const a = requireTenant(actor);
    if (bookId) assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.repo.listPlans(h, a.tenantId, bookId));
  }

  async getPlan(actor: AccountingActor, id: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const plan = await this.repo.findPlan(h, a.tenantId, id);
      if (!plan) this.notFound('plan', id);
      return plan;
    });
  }

  // ------------------------------------------------------------- versions

  async createVersion(actor: AccountingActor, planId: string, input: {
    reason?: string | null;
    lines: BudgetLineInput[];
  }) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const plan = await this.mustPlan(h, a.tenantId, planId);
      assertBookScope(a, plan.bookId);
      await this.validateLines(h, a.tenantId, plan, input.lines);
      const existing = await this.repo.listVersions(h, a.tenantId, planId);
      const published = existing.find((v) => v.status === 'PUBLISHED');
      const version = await this.repo.createVersion(h, a.tenantId, {
        planId,
        revisionNumber: existing.length + 1,
        predecessorId: published?.id ?? null,
        reason: input.reason ?? null,
        preparedByUserId: a.userId,
      });
      for (const line of input.lines) {
        await this.repo.createLine(h, a.tenantId, { planId, id: version.id }, line);
      }
      return this.repo.findVersion(h, a.tenantId, version.id);
    });
  }

  private async validateLines(h: AccountingTransactionHandle, tenantId: string, plan: { bookId: string; fiscalYearId: string; currencyCode: string }, lines: BudgetLineInput[]) {
    const periods = await this.repo.periodsForFiscalYear(h, tenantId, plan.bookId, plan.fiscalYearId);
    const periodIds = new Set(periods.map((p) => p.id));
    for (const line of lines) {
      if (line.currency !== plan.currencyCode) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.CURRENCY_UNKNOWN,
          `Line currency ${line.currency} differs from the plan currency ${plan.currencyCode}.`,
          {}
        );
      }
      const amount = new Prisma.Decimal(line.annualAmount);
      if (amount.lte(ZERO)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID, 'Line amount must be positive.', {});
      }
      // D4 — Σ period allocations == annual amount, every period real.
      let sum = ZERO;
      for (const alloc of line.allocations) {
        if (!periodIds.has(alloc.periodId)) this.notFound('period', alloc.periodId);
        sum = sum.plus(new Prisma.Decimal(alloc.amount));
      }
      if (!sum.equals(amount)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
          `Σ period allocations (${sum.toString()}) must equal the annual amount (${amount.toString()}).`,
          {}
        );
      }
    }
  }

  listVersions(actor: AccountingActor, planId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run((h) => this.repo.listVersions(h, a.tenantId, planId));
  }

  listLines(actor: AccountingActor, versionId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run((h) => this.repo.listLines(h, a.tenantId, versionId));
  }

  /** DRAFT → VALIDATED: self-transition, no SoD yet. */
  async validateVersion(actor: AccountingActor, versionId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const v = await this.mustVersion(h, a.tenantId, versionId, 'DRAFT');
      assertBookScope(a, (await this.mustPlan(h, a.tenantId, v.planId)).bookId);
      await this.repo.updateVersion(h, a.tenantId, versionId, { status: 'VALIDATED' });
      return this.repo.findVersion(h, a.tenantId, versionId);
    });
  }

  /** VALIDATED → APPROVED: independent approver (SoD, D3). */
  async approveVersion(actor: AccountingActor, versionId: string, reason: string | null) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const v = await this.mustVersion(h, a.tenantId, versionId, 'VALIDATED');
      const plan = await this.mustPlan(h, a.tenantId, v.planId);
      assertBookScope(a, plan.bookId);
      if (v.preparedByUserId === a.userId) this.selfApproval();
      await this.approvals.recordDocumentApprovalWithin(
        h, a, plan.bookId, 'BUDGET_VERSION', versionId, v.preparedByUserId, reason
      );
      await this.repo.updateVersion(h, a.tenantId, versionId, {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      return this.repo.findVersion(h, a.tenantId, versionId);
    });
  }

  /** APPROVED → PUBLISHED: atomic supersede of the predecessor (D3). */
  async publishVersion(actor: AccountingActor, versionId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const v = await this.mustVersion(h, a.tenantId, versionId, 'APPROVED');
      const plan = await this.mustPlan(h, a.tenantId, v.planId);
      assertBookScope(a, plan.bookId);
      if (v.predecessorId) {
        await this.repo.updateVersion(h, a.tenantId, v.predecessorId, { status: 'SUPERSEDED' });
      }
      await this.repo.updateVersion(h, a.tenantId, versionId, {
        status: 'PUBLISHED',
        publishedAt: new Date(),
      });
      await this.repo.updatePlan(h, a.tenantId, plan.id, {
        currentVersionId: versionId,
        status: 'ACTIVE',
        approvedByUserId: v.approvedByUserId,
      });
      return this.repo.findVersion(h, a.tenantId, versionId);
    });
  }

  // --------------------------------------------------------- control policy

  async createPolicy(actor: AccountingActor, input: {
    bookId: string; mode: 'BLOCK' | 'WARN' | 'OFF'; settlementBasis: 'AP_INVOICE' | 'EXPENSE_POSTING';
    planId?: string | null; effectiveFrom: string; accountIdentityIds: string[];
  }) {
    const a = requireTenant(actor);
    assertBookScope(a, input.bookId);
    if (!input.accountIdentityIds.length) {
      throw postingError(ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID, 'A control policy needs at least one account.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const existing = await this.repo.listPolicies(h, a.tenantId, input.bookId);
      const policy = await this.repo.createPolicy(h, a.tenantId, {
        bookId: input.bookId,
        version: existing.length + 1,
        mode: input.mode,
        settlementBasis: input.settlementBasis,
        planId: input.planId ?? null,
        effectiveFrom: new Date(input.effectiveFrom),
        preparedByUserId: a.userId,
      }, input.accountIdentityIds);
      return this.repo.findPolicy(h, a.tenantId, policy.id);
    });
  }

  listPolicies(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.repo.listPolicies(h, a.tenantId, bookId));
  }

  async validatePolicy(actor: AccountingActor, policyId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const p = await this.mustPolicy(h, a.tenantId, policyId, 'DRAFT');
      assertBookScope(a, p.bookId);
      await this.repo.updatePolicy(h, a.tenantId, policyId, { status: 'VALIDATED' });
      return this.repo.findPolicy(h, a.tenantId, policyId);
    });
  }

  async approvePolicy(actor: AccountingActor, policyId: string, reason: string | null) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const p = await this.mustPolicy(h, a.tenantId, policyId, 'VALIDATED');
      assertBookScope(a, p.bookId);
      if (p.preparedByUserId === a.userId) this.selfApproval();
      await this.approvals.recordDocumentApprovalWithin(
        h, a, p.bookId, 'BUDGET_CONTROL_POLICY', policyId, p.preparedByUserId, reason
      );
      await this.repo.updatePolicy(h, a.tenantId, policyId, {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      return this.repo.findPolicy(h, a.tenantId, policyId);
    });
  }

  async publishPolicy(actor: AccountingActor, policyId: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const p = await this.mustPolicy(h, a.tenantId, policyId, 'APPROVED');
      assertBookScope(a, p.bookId);
      // One active policy per book: supersede the predecessor version.
      const active = await this.repo.findActivePolicy(h, a.tenantId, p.bookId);
      if (active) {
        await this.repo.updatePolicy(h, a.tenantId, active.id, { status: 'ARCHIVED' });
      }
      await this.repo.updatePolicy(h, a.tenantId, policyId, {
        status: 'PUBLISHED',
        publishedAt: new Date(),
      });
      return this.repo.findPolicy(h, a.tenantId, policyId);
    });
  }

  // -------------------------------------------------------------- reserve

  /**
   * D6/D7 — the atomic reservation: lock the budget line row, compute
   * availability from allocation − posted actual − open commitments, then
   * write the commitment + RESERVED event in the same transaction. Replay on
   * (tenant, book, idempotencyKey) returns the stored row — never a second
   * reservation. A controlled scope with no policy/line refuses fail-closed.
   */
  async reserve(actor: AccountingActor, req: BudgetReservationRequest) {
    const a = requireTenant(actor);
    assertBookScope(a, req.bookId);
    return this.unitOfWork.run(async (h) => {
      // D6 — idempotent replay short-circuits BEFORE any availability math.
      const replay = await this.repo.findCommitmentByIdempotency(h, a.tenantId, req.bookId, req.idempotencyKey);
      if (replay) return { commitment: replay, outcome: 'REPLAYED' as const };

      const amount = new Prisma.Decimal(req.amount);
      if (amount.lte(ZERO)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID, 'Commitment amount must be positive.', {});
      }

      // Lock order is deterministic (the single line first, then the policy
      // read) so two concurrent reservations cannot deadlock.
      const locked = await this.repo.findLineForUpdate(h, a.tenantId, req.budgetLineId);
      if (!locked.length) this.notFound('budgetLine', req.budgetLineId);
      const line = await this.repo.findLine(h, a.tenantId, req.budgetLineId);
      if (!line || line.planId !== req.planId) this.notFound('budgetLine', req.budgetLineId);
      if (line.currency !== req.currency) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.CURRENCY_UNKNOWN,
          `Commitment currency ${req.currency} differs from the budget line currency ${line.currency}.`,
          {}
        );
      }

      // The policy in force for this book — a missing policy on a controlled
      // account refuses fail-closed (D5), never an implicit OFF.
      const policy = await this.repo.findActivePolicy(h, a.tenantId, req.bookId);
      const controlled = policy?.accounts.some((acc) => acc.accountIdentityId === line.accountIdentityId) ?? false;
      if (!policy || !controlled) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BUDGET_CONFIGURATION_REQUIRED,
          'No published budget control policy covers this account scope.',
          { bookId: req.bookId, accountIdentityId: line.accountIdentityId }
        );
      }
      if (policy.mode === 'OFF') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BUDGET_CONFIGURATION_REQUIRED,
          'The published policy for this scope is OFF — the account is explicitly excluded from budget control.',
          { policyId: policy.id }
        );
      }

      // The period allocation must exist for this line+period.
      const alloc = line.allocations.find((al) => al.periodId === req.periodId);
      if (!alloc) this.notFound('periodAllocation', req.periodId);

      const openRows = await this.repo.openCommitmentSum(h, a.tenantId, req.budgetLineId, req.periodId);
      const actualRows = await this.repo.postedActualSum(
        h, a.tenantId, req.bookId, req.periodId, line.accountIdentityId, req.budgetLineId
      );
      const openCommitted = new Prisma.Decimal(openRows[0]?.open ?? '0');
      const actual = new Prisma.Decimal(actualRows[0]?.actual ?? '0');
      const available = new Prisma.Decimal(alloc.amount.toString()).minus(actual).minus(openCommitted);

      let exceptionId: string | null = null;
      if (amount.gt(available)) {
        // Try an authorized exception first (D7): REQUESTED→APPROVED, then used once.
        if (req.exceptionId) {
          const exc = await this.repo.findException(h, a.tenantId, req.exceptionId);
          if (!exc || exc.bookId !== req.bookId || exc.budgetLineId !== req.budgetLineId || exc.periodId !== req.periodId) {
            this.notFound('budgetException', req.exceptionId);
          }
          if (exc.status !== 'APPROVED') {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.BUDGET_EXCEPTION_REQUIRED,
              `The exception ${exc.id} is ${exc.status}, not APPROVED.`,
              { status: exc.status }
            );
          }
          if (amount.minus(available).gt(new Prisma.Decimal(exc.amount.toString()))) {
            throw postingError(
              ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
              `The requested ${amount.toString()} exceeds available ${available.toString()} by more than the approved exception ${exc.amount.toString()}.`,
              { available: available.toString(), exception: exc.amount.toString() }
            );
          }
          exceptionId = exc.id;
          await this.repo.updateException(h, a.tenantId, exc.id, { status: 'USED' });
        } else if (policy.mode === 'BLOCK') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
            `The requested ${amount.toString()} exceeds available ${available.toString()} (allocated ${alloc.amount.toString()} − actual ${actual.toString()} − open ${openCommitted.toString()}).`,
            { available: available.toString(), mode: 'BLOCK' }
          );
        } else {
          // WARN — record the exception durably, then continue (D5).
          const exc = await this.repo.createException(h, a.tenantId, {
            bookId: req.bookId,
            budgetLineId: req.budgetLineId,
            periodId: req.periodId,
            amount: amount.minus(available).toString(),
            reason: `WARN over-budget reservation against ${req.sourceDocumentId}`,
            requestedByUserId: a.userId,
          });
          await this.repo.updateException(h, a.tenantId, exc.id, { status: 'APPROVED', approvedByUserId: a.userId });
          exceptionId = exc.id;
        }
      }

      const commitment = await this.repo.createCommitment(h, a.tenantId, {
        bookId: req.bookId,
        planId: req.planId,
        budgetLineId: req.budgetLineId,
        periodId: req.periodId,
        sourceType: req.sourceType,
        sourceDocumentId: req.sourceDocumentId,
        sourceLineId: req.sourceLineId ?? null,
        originalAmount: req.amount,
        currency: req.currency,
        businessDate: new Date(req.businessDate),
        policyId: policy.id,
        policyVersion: policy.version,
        exceptionId,
        idempotencyKey: req.idempotencyKey,
      }, line.dimensions.map((d) => ({
        levelIdentityId: d.levelIdentityId,
        valueId: d.valueId,
        levelOrdinal: d.levelOrdinal,
      })));
      await this.repo.createCommitmentEvent(h, a.tenantId, {
        commitmentId: commitment.id,
        kind: 'RESERVED',
        amount: req.amount,
        actorUserId: a.userId,
        note: exceptionId ? `authorized by exception ${exceptionId}` : null,
      });
      return { commitment, outcome: 'COMMITTED' as const };
    });
  }

  // ------------------------------------------------- release / consume

  /** Release the open remainder of a commitment (PO cancel/close). */
  async release(actor: AccountingActor, commitmentId: string, note?: string | null) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const c = await this.mustCommitment(h, a.tenantId, commitmentId);
      assertBookScope(a, c.bookId);
      const open = new Prisma.Decimal(c.originalAmount.toString())
        .minus(new Prisma.Decimal(c.matchedActual.toString()))
        .minus(new Prisma.Decimal(c.releasedAmount.toString()));
      if (open.lte(ZERO)) return { commitment: c, released: '0' };
      const applied = await this.repo.applyCommitmentDelta(h, a.tenantId, commitmentId, '0', open.toString());
      if (!applied) {
        throw postingError(ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT, 'The commitment changed under the release.', {});
      }
      await this.repo.createCommitmentEvent(h, a.tenantId, {
        commitmentId, kind: 'RELEASED', amount: open.toString(), actorUserId: a.userId, note: note ?? null,
      });
      await this.repo.updateCommitment(h, a.tenantId, commitmentId, { status: 'RELEASED' });
      return { commitment: await this.repo.findCommitment(h, a.tenantId, commitmentId), released: open.toString() };
    });
  }

  /**
   * D8 — settle a POSTED actual against the commitment it belongs to:
   * `purchaseLineId` on the AP invoice line → CONSUMED event, bounded by the
   * open remainder. Called inside the same transaction that posts the entry.
   */
  async settleForPostedLine(h: AccountingTransactionHandle, tenantId: string, purchaseLineId: string, amount: string, journalEntryId: string) {
    const commitment = await this.repo.findCommitmentBySource(h, tenantId, 'PURCHASE_ORDER', purchaseLineId);
    if (!commitment) return null;
    const applied = await this.repo.applyCommitmentDelta(h, tenantId, commitment.id, amount, '0');
    if (!applied) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
        `The posted amount ${amount} exceeds the open commitment.`,
        { commitmentId: commitment.id }
      );
    }
    const open = new Prisma.Decimal(commitment.originalAmount.toString())
      .minus(new Prisma.Decimal(commitment.matchedActual.toString()).plus(amount))
      .minus(new Prisma.Decimal(commitment.releasedAmount.toString()));
    await this.repo.createCommitmentEvent(h, tenantId, {
      commitmentId: commitment.id, kind: 'CONSUMED', amount, journalEntryId, note: `settled by ${journalEntryId}`,
    });
    if (open.lte(ZERO)) {
      await this.repo.updateCommitment(h, tenantId, commitment.id, { status: 'SETTLED' });
    }
    return commitment.id;
  }

  /**
   * D8 / `EXPENSE_POSTING` (WP-09D) — settle one POSTED MANUAL journal line
   * inside the same transaction that posted the entry. A `MANUAL` commitment
   * whose `sourceLineId` is the journal line's id is the explicit reservation
   * for that expense; it is consumed bounded by its open remainder, exactly as
   * AP consumption is. An uncommitted line is still evaluated against the
   * published control policy for its account scope (D8 tail): BLOCK refuses,
   * WARN records a durable approved exception, OFF is an explicit no-control
   * scope. Returns what happened so the caller can audit it — `null` when the
   * account is uncontrolled or within availability.
   */
  async settleExpenseJournalLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    req: {
      bookId: string;
      journalLineId: string;
      journalEntryId: string;
      accountIdentityId: string;
      periodId: string;
      amount: string;
      actorUserId: string;
    }
  ) {
    const amount = new Prisma.Decimal(req.amount);
    if (amount.lte(ZERO)) return null;

    const commitment = await this.repo.findCommitmentBySource(h, tenantId, 'MANUAL', req.journalLineId);
    if (commitment) {
      if (commitment.bookId !== req.bookId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BUDGET_CONFIGURATION_REQUIRED,
          'The commitment linked to this expense line belongs to a different book.',
          { commitmentId: commitment.id }
        );
      }
      const applied = await this.repo.applyCommitmentDelta(h, tenantId, commitment.id, amount.toString(), '0');
      if (!applied) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
          `The posted amount ${amount.toString()} exceeds the open commitment.`,
          { commitmentId: commitment.id }
        );
      }
      const open = new Prisma.Decimal(commitment.originalAmount.toString())
        .minus(new Prisma.Decimal(commitment.matchedActual.toString()).plus(amount))
        .minus(new Prisma.Decimal(commitment.releasedAmount.toString()));
      await this.repo.createCommitmentEvent(h, tenantId, {
        commitmentId: commitment.id,
        kind: 'CONSUMED',
        amount: amount.toString(),
        journalEntryId: req.journalEntryId,
        note: `settled by ${req.journalEntryId}`,
      });
      if (open.lte(ZERO)) {
        await this.repo.updateCommitment(h, tenantId, commitment.id, { status: 'SETTLED' });
      }
      return { consumed: commitment.id };
    }

    // Uncommitted expenditure on a controlled scope (D8 tail): the same
    // availability formula as a reservation — allocation − posted actual −
    // open commitments — decides whether the expense fits without a policy
    // decision.
    const policy = await this.repo.findActivePolicy(h, tenantId, req.bookId);
    const controlled = policy?.accounts.some((acc) => acc.accountIdentityId === req.accountIdentityId) ?? false;
    if (!policy || !controlled || policy.mode === 'OFF') return null;

    const line = await this.repo.findControlledLine(
      h, tenantId, req.bookId, req.accountIdentityId, req.periodId
    );
    if (!line) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BUDGET_CONFIGURATION_REQUIRED,
        'No published budget allocation covers this controlled account and period.',
        { bookId: req.bookId, accountIdentityId: req.accountIdentityId, periodId: req.periodId }
      );
    }

    const alloc = line.allocations.find((al) => al.periodId === req.periodId);
    if (!alloc) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
        'The controlling budget line has no allocation for this period.',
        { budgetLineId: line.id, periodId: req.periodId }
      );
    }
    const openRows = await this.repo.openCommitmentSum(h, tenantId, line.id, req.periodId);
    const actualRows = await this.repo.postedActualSum(
      h, tenantId, req.bookId, req.periodId, req.accountIdentityId, line.id
    );
    const available = new Prisma.Decimal(alloc.amount.toString())
      .minus(new Prisma.Decimal(actualRows[0]?.actual ?? '0'))
      .minus(new Prisma.Decimal(openRows[0]?.open ?? '0'));
    if (amount.lte(available)) return null;

    if (policy.mode === 'WARN') {
      const exc = await this.repo.createException(h, tenantId, {
        bookId: req.bookId,
        budgetLineId: line.id,
        periodId: req.periodId,
        amount: amount.minus(available).toString(),
        reason: `WARN over-budget expense ${req.journalEntryId}`,
        requestedByUserId: req.actorUserId,
      });
      await this.repo.updateException(h, tenantId, exc.id, { status: 'APPROVED', approvedByUserId: req.actorUserId });
      return { exception: exc.id };
    }
    throw postingError(
      ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
      `The expense ${amount.toString()} exceeds available ${available.toString()} on the controlled scope.`,
      { budgetLineId: line.id, available: available.toString(), mode: 'BLOCK' }
    );
  }

  /**
   * D8 mirror (WP-09E) — a supplier credit note settling an INVOICED purchase
   * return restores commitment authority on the ORIGINAL consumption: an
   * append-only `REVERSED` event decrements `matched_actual` (guarded ≥ 0 by
   * `applyCommitmentDelta`) and reopens a SETTLED commitment so the restored
   * authority can later be released or re-settled. Bound: a note may never
   * reverse more than its own invoice's entry consumed minus what earlier
   * notes already reversed — never the commitment's aggregate consumption,
   * which other invoices may still legitimately own. Called inside the same
   * transaction that posts the credit-note journal; the original CONSUMED
   * event and journal stay immutable.
   */
  async reverseConsumedForCreditNote(
    h: AccountingTransactionHandle,
    tenantId: string,
    req: {
      purchaseLineId: string;
      originalEntryId: string;
      amount: string;
      journalEntryId: string;
      creditNoteId: string;
      actorUserId: string;
    }
  ) {
    const amount = new Prisma.Decimal(req.amount);
    if (amount.lte(ZERO)) return null;
    const commitment = await this.repo.findCommitmentBySourceAnyStatus(h, tenantId, 'PURCHASE_ORDER', req.purchaseLineId);
    if (!commitment || commitment.status === 'RELEASED') return null; // unbudgeted or fully released — no mirror exists

    const consumedRows = await this.repo.sumEntryEvents(
      h, tenantId, commitment.id, 'CONSUMED', req.originalEntryId
    );
    const reversedRows = await this.repo.sumReversalsForEntry(
      h, tenantId, commitment.id, req.originalEntryId
    );
    const reversible = new Prisma.Decimal(consumedRows[0]?.total ?? '0')
      .minus(new Prisma.Decimal(reversedRows[0]?.total ?? '0'));
    if (amount.gt(reversible)) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
        `The credit note ${amount.toString()} exceeds the reversible remainder ${reversible.toString()} of the original consumption.`,
        { commitmentId: commitment.id, originalEntryId: req.originalEntryId }
      );
    }

    const applied = await this.repo.applyCommitmentDelta(
      h, tenantId, commitment.id, amount.negated().toString(), '0'
    );
    if (!applied) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
        `The credit note ${amount.toString()} exceeds the consumed remainder of the commitment.`,
        { commitmentId: commitment.id }
      );
    }
    const open = new Prisma.Decimal(commitment.originalAmount.toString())
      .minus(new Prisma.Decimal(commitment.matchedActual.toString()).minus(amount))
      .minus(new Prisma.Decimal(commitment.releasedAmount.toString()));
    await this.repo.createCommitmentEvent(h, tenantId, {
      commitmentId: commitment.id,
      kind: 'REVERSED',
      amount: amount.toString(),
      journalEntryId: req.journalEntryId,
      actorUserId: req.actorUserId,
      note: `mirror of ${req.originalEntryId} by credit note ${req.creditNoteId}`,
    });
    if (commitment.status === 'SETTLED' && open.gt(ZERO)) {
      await this.repo.updateCommitment(h, tenantId, commitment.id, { status: 'COMMITTED' });
    }
    return { reversed: commitment.id };
  }

  listCommitments(actor: AccountingActor, filter: { bookId?: string; sourceType?: string; sourceDocumentId?: string; status?: string }) {
    const a = requireTenant(actor);
    if (filter.bookId) assertBookScope(a, filter.bookId);
    return this.unitOfWork.run((h) => this.repo.listCommitments(h, a.tenantId, filter));
  }

  async getCommitment(actor: AccountingActor, id: string) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const c = await this.mustCommitment(h, a.tenantId, id);
      assertBookScope(a, c.bookId);
      return c;
    });
  }

  /** The distinct books a source document committed in — the facade builds the
   *  system actor's book scope from this, never from the caller. */
  async bookIdsOfSource(tenantId: string, sourceDocumentId: string) {
    return this.unitOfWork.run(async (h) => {
      const rows = await this.repo.listCommitments(h, tenantId, {
        sourceType: 'PURCHASE_ORDER',
        sourceDocumentId,
      });
      return [...new Set(rows.map((r) => r.bookId))];
    });
  }

  // ------------------------------------------------------------- exceptions

  async requestException(actor: AccountingActor, input: {
    bookId: string; budgetLineId: string; periodId: string; amount: string; reason: string;
  }) {
    const a = requireTenant(actor);
    assertBookScope(a, input.bookId);
    if (!input.reason?.trim()) {
      throw postingError(ACCOUNTING_POSTING_ERROR.REASON_REQUIRED, 'An exception requires a reason.', {});
    }
    return this.unitOfWork.run((h) => this.repo.createException(h, a.tenantId, {
      ...input, requestedByUserId: a.userId,
    }));
  }

  async approveException(actor: AccountingActor, exceptionId: string, reason: string | null) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const exc = await this.repo.findException(h, a.tenantId, exceptionId);
      if (!exc) this.notFound('budgetException', exceptionId);
      assertBookScope(a, exc.bookId);
      if (exc.status !== 'REQUESTED') {
        throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT, `The exception is ${exc.status}, not REQUESTED.`, {});
      }
      if (exc.requestedByUserId === a.userId) this.selfApproval();
      await this.approvals.recordDocumentApprovalWithin(
        h, a, exc.bookId, 'BUDGET_EXCEPTION', exceptionId, exc.requestedByUserId, reason
      );
      await this.repo.updateException(h, a.tenantId, exceptionId, {
        status: 'APPROVED',
        approvedByUserId: a.userId,
      });
      return this.repo.findException(h, a.tenantId, exceptionId);
    });
  }

  listExceptions(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.repo.listExceptions(h, a.tenantId, bookId));
  }

  // -------------------------------------------------------------- transfer

  async createTransfer(actor: AccountingActor, input: {
    versionId: string; fromLineId: string; toLineId: string;
    fromPeriodId: string; toPeriodId: string; amount: string; reason: string;
  }) {
    const a = requireTenant(actor);
    if (!input.reason?.trim()) {
      throw postingError(ACCOUNTING_POSTING_ERROR.REASON_REQUIRED, 'A transfer requires a reason.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const v = await this.repo.findVersion(h, a.tenantId, input.versionId);
      if (!v || v.status !== 'PUBLISHED') {
        this.notFound('budgetVersion', input.versionId);
      }
      const plan = await this.mustPlan(h, a.tenantId, v.planId);
      assertBookScope(a, plan.bookId);
      return this.repo.createTransfer(h, a.tenantId, { ...input, preparedByUserId: a.userId });
    });
  }

  /** Approve + apply atomically: locks both lines, moves the allocation. */
  async approveTransfer(actor: AccountingActor, transferId: string, reason: string | null) {
    const a = requireTenant(actor);
    return this.unitOfWork.run(async (h) => {
      const t = await this.repo.findTransfer(h, a.tenantId, transferId);
      if (!t || t.status !== 'DRAFT') this.notFound('budgetTransfer', transferId);
      const v = await this.repo.findVersion(h, a.tenantId, t.versionId);
      const plan = await this.mustPlan(h, a.tenantId, v!.planId);
      assertBookScope(a, plan.bookId);
      if (t.preparedByUserId === a.userId) this.selfApproval();
      await this.approvals.recordDocumentApprovalWithin(
        h, a, plan.bookId, 'BUDGET_TRANSFER', transferId, t.preparedByUserId, reason
      );
      // Lock both lines in deterministic order, then move the allocation.
      const first = t.fromLineId < t.toLineId ? t.fromLineId : t.toLineId;
      const second = t.fromLineId < t.toLineId ? t.toLineId : t.fromLineId;
      await this.repo.findLineForUpdate(h, a.tenantId, first);
      await this.repo.findLineForUpdate(h, a.tenantId, second);
      const applied = await this.repo.applyTransfer(h, a.tenantId, t.fromLineId, t.fromPeriodId, t.toLineId, t.toPeriodId, t.amount.toString());
      if (!applied) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BUDGET_INSUFFICIENT_FUNDS,
          'The source period allocation cannot cover the transfer amount.',
          {}
        );
      }
      await this.repo.updateTransfer(h, a.tenantId, transferId, {
        status: 'APPLIED',
        approvedByUserId: a.userId,
      });
      return this.repo.findTransfer(h, a.tenantId, transferId);
    });
  }

  // -------------------------------------------------------------- reports

  budgetVsActual(actor: AccountingActor, bookId: string, planId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const rows = await this.repo.budgetVsActual(h, a.tenantId, bookId, planId);
      return rows.map((r) => ({
        ...r,
        available: new Prisma.Decimal(r.allocated).minus(new Prisma.Decimal(r.actual)).minus(new Prisma.Decimal(r.committed)).toString(),
      }));
    });
  }

  /**
   * D6 — the handshake's scope resolution: a caller names ONLY the budget
   * line; this returns the book, plan and the fiscal period covering the
   * business date, all read from the persisted line itself. A foreign or
   * missing line is a 404, never a default.
   */
  async resolveLineScope(tenantId: string, budgetLineId: string, businessDate: string) {
    return this.unitOfWork.run(async (h) => {
      const line = await this.repo.findLine(h, tenantId, budgetLineId);
      if (!line) this.notFound('budgetLine', budgetLineId);
      const plan = await this.mustPlan(h, tenantId, line.planId);
      const period = await this.repo.periodForBusinessDate(
        h, tenantId, plan.fiscalYearId, plan.bookId, new Date(businessDate)
      );
      if (!period) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          `No period in the plan's fiscal year covers ${businessDate}.`,
          {}
        );
      }
      return { bookId: plan.bookId, planId: plan.id, periodId: period.id };
    });
  }

  // -------------------------------------------------------------- helpers

  private async mustPlan(h: AccountingTransactionHandle, tenantId: string, id: string) {
    const plan = await this.repo.findPlan(h, tenantId, id);
    if (!plan) this.notFound('budgetPlan', id);
    return plan;
  }

  private async mustVersion(h: AccountingTransactionHandle, tenantId: string, id: string, status: VersionStatus) {
    const v = await this.repo.findVersion(h, tenantId, id);
    if (!v) this.notFound('budgetVersion', id);
    if (v.status !== status) {
      throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT, `The version is ${v.status}, not ${status}.`, { status: v.status });
    }
    return v;
  }

  private async mustPolicy(h: AccountingTransactionHandle, tenantId: string, id: string, status: string) {
    const p = await this.repo.findPolicy(h, tenantId, id);
    if (!p) this.notFound('budgetPolicy', id);
    if (p.status !== status) {
      throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_DRAFT, `The policy is ${p.status}, not ${status}.`, { status: p.status });
    }
    return p;
  }

  private async mustCommitment(h: AccountingTransactionHandle, tenantId: string, id: string) {
    const c = await this.repo.findCommitment(h, tenantId, id);
    if (!c) this.notFound('budgetCommitment', id);
    return c;
  }

  private notFound(what: string, id: string): never {
    throw postingError(ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND, `${what} ${id} not found in this tenant.`, { [what]: id });
  }

  private selfApproval(): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
      'The approver cannot be the preparer.',
      {}
    );
  }
}


