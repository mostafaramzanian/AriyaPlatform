import { Injectable } from '@nestjs/common';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

/**
 * Phase 8D / WP-09 — the only writer of the twelve budget tables (ADR-0010 D2).
 * No rule lives here: every method is a scoped read or a scoped write the
 * service has already justified. Reservation math uses `SELECT ... FOR UPDATE`
 * on the budget line row (D7) — never a cached balance.
 */
const client = (h: AccountingTransactionHandle) => unwrapAccountingTransaction(h);

export interface BudgetLineDimensionInput {
  levelIdentityId: string;
  valueId: string;
  levelOrdinal: number;
}

export interface BudgetLineInput {
  accountIdentityId: string;
  scopeKey: string;
  annualAmount: string;
  currency: string;
  notes?: string | null;
  dimensions: BudgetLineDimensionInput[];
  allocations: { periodId: string; amount: string }[];
}

@Injectable()
export class AccountingBudgetRepository {
  // ---------- reference reads (the only place non-budget tables are read) ----------
  findBook(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBook.findFirst({ where: { tenantId, id } });
  }

  periodsForFiscalYear(h: AccountingTransactionHandle, tenantId: string, bookId: string, fiscalYearId: string) {
    return client(h).accountingPeriod.findMany({
      where: { tenantId, bookId, fiscalYearId },
    });
  }

  // ---------- plans / versions ----------
  createPlan(h: AccountingTransactionHandle, tenantId: string, data: {
    bookId: string; fiscalYearId: string; name: string; currencyCode: string; preparedByUserId: string;
  }) {
    return client(h).accountingBudgetPlan.create({ data: { tenantId, ...data } });
  }

  findPlan(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetPlan.findFirst({ where: { tenantId, id } });
  }

  listPlans(h: AccountingTransactionHandle, tenantId: string, bookId?: string) {
    return client(h).accountingBudgetPlan.findMany({
      where: bookId ? { tenantId, bookId } : { tenantId },
      orderBy: { createdAt: 'asc' },
    });
  }

  updatePlan(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetPlan.updateMany({ where: { tenantId, id }, data });
  }

  createVersion(h: AccountingTransactionHandle, tenantId: string, data: {
    planId: string; revisionNumber: number; predecessorId: string | null;
    reason: string | null; preparedByUserId: string;
  }) {
    return client(h).accountingBudgetVersion.create({ data: { tenantId, ...data } });
  }

  findVersion(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetVersion.findFirst({ where: { tenantId, id } });
  }

  listVersions(h: AccountingTransactionHandle, tenantId: string, planId: string) {
    return client(h).accountingBudgetVersion.findMany({
      where: { tenantId, planId },
      orderBy: { revisionNumber: 'desc' },
    });
  }

  findPublishedVersion(h: AccountingTransactionHandle, tenantId: string, planId: string) {
    return client(h).accountingBudgetVersion.findFirst({
      where: { tenantId, planId, status: 'PUBLISHED' },
      orderBy: { revisionNumber: 'desc' },
    });
  }

  updateVersion(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetVersion.updateMany({ where: { tenantId, id }, data });
  }

  // ---------- lines / dimensions / allocations ----------
  createLine(h: AccountingTransactionHandle, tenantId: string, version: { planId: string; id: string }, line: BudgetLineInput) {
    return client(h).accountingBudgetLine.create({
      data: {
        tenantId,
        planId: version.planId,
        versionId: version.id,
        accountIdentityId: line.accountIdentityId,
        scopeKey: line.scopeKey,
        annualAmount: line.annualAmount,
        currency: line.currency,
        notes: line.notes ?? null,
        dimensions: { create: line.dimensions.map((d) => ({ tenantId, ...d })) },
        allocations: { create: line.allocations.map((a) => ({ tenantId, ...a })) },
      },
    });
  }

  listLines(h: AccountingTransactionHandle, tenantId: string, versionId: string) {
    return client(h).accountingBudgetLine.findMany({
      where: { tenantId, versionId },
      include: { dimensions: true, allocations: true },
      orderBy: { accountIdentityId: 'asc' },
    });
  }

  findLine(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetLine.findFirst({
      where: { tenantId, id },
      include: { dimensions: true, allocations: true },
    });
  }

  /** The period inside a plan's fiscal year that covers a business date (D6 —
   *  the facade resolves period scope here, never from the caller). */
  periodForBusinessDate(h: AccountingTransactionHandle, tenantId: string, fiscalYearId: string, bookId: string, businessDate: Date) {
    return client(h).accountingPeriod.findFirst({
      where: {
        tenantId, bookId, fiscalYearId,
        startDate: { lte: businessDate },
        endDate: { gte: businessDate },
      },
    });
  }

  /** D7 — the reservation lock: deterministic row lock on the budget line. */
  findLineForUpdate(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_budget_line
      WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid FOR UPDATE`;
  }

  /** Open commitments already held against one line+period. */
  openCommitmentSum(h: AccountingTransactionHandle, tenantId: string, budgetLineId: string, periodId: string) {
    return client(h).$queryRaw<{ open: string }[]>`
      SELECT COALESCE(SUM(original_amount - matched_actual - released_amount), 0)::numeric(20,4)::text AS open
      FROM accounting_budget_commitment
      WHERE "tenantId" = ${tenantId} AND budget_line_id = ${budgetLineId}::uuid
        AND period_id = ${periodId}::uuid AND status = 'COMMITTED'`;
  }

  /** Posted actual against one account+scope inside one period (D8: POSTED only).
   *  The same dimension-equality rule as `budgetVsActual`: a posted line must
   *  carry the same value on EVERY level the budget scope constrains — written
   *  as a NOT EXISTS of a non-matching budget dimension level. */
  postedActualSum(h: AccountingTransactionHandle, tenantId: string, bookId: string, periodId: string, accountIdentityId: string, budgetLineId: string) {
    return client(h).$queryRaw<{ actual: string }[]>`
      SELECT COALESCE(SUM(jl.debit - jl.credit), 0)::numeric(20,4)::text AS actual
      FROM accounting_journal_line jl
      JOIN accounting_journal_entry je ON je.id = jl.entry_id
      WHERE je.tenant_id = ${tenantId} AND je.book_id = ${bookId}::uuid
        AND je.period_id = ${periodId}::uuid AND je.status = 'POSTED'
        AND jl.account_identity_id = ${accountIdentityId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM accounting_budget_line_dimension bld
          WHERE bld."tenantId" = ${tenantId} AND bld.line_id = ${budgetLineId}::uuid
            AND NOT EXISTS (
              SELECT 1 FROM accounting_journal_line_dimension jld
              WHERE jld.tenant_id = ${tenantId} AND jld.line_id = jl.id
                AND jld.level_identity_id = bld.level_identity_id
                AND jld.value_id = bld.value_id))`;
  }

  // ---------- control policy ----------
  createPolicy(h: AccountingTransactionHandle, tenantId: string, data: {
    bookId: string; version: number; mode: string; settlementBasis: string;
    planId: string | null; effectiveFrom: Date; preparedByUserId: string;
  }, accounts: string[]) {
    return client(h).accountingBudgetControlPolicy.create({
      data: {
        tenantId,
        ...data,
        accounts: { create: accounts.map((accountIdentityId) => ({ tenantId, accountIdentityId })) },
      },
      include: { accounts: true },
    });
  }

  findPolicy(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetControlPolicy.findFirst({
      where: { tenantId, id },
      include: { accounts: true },
    });
  }

  listPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingBudgetControlPolicy.findMany({
      where: { tenantId, bookId },
      include: { accounts: true },
      orderBy: { version: 'desc' },
    });
  }

  /** The policy in force for a book: latest PUBLISHED by version. */
  findActivePolicy(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingBudgetControlPolicy.findFirst({
      where: { tenantId, bookId, status: 'PUBLISHED' },
      include: { accounts: true },
      orderBy: { version: 'desc' },
    });
  }

  /**
   * WP-09D — the published budget line controlling one account for one period
   * on one book. Used by `EXPENSE_POSTING` to evaluate an uncommitted manual
   * expense against the availability its scope actually has.
   */
  findControlledLine(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string,
    periodId: string
  ) {
    return client(h).accountingBudgetLine.findFirst({
      where: {
        tenantId,
        accountIdentityId,
        version: { status: 'PUBLISHED' },
        plan: { bookId },
        allocations: { some: { periodId } },
      },
      include: { allocations: true, dimensions: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  updatePolicy(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetControlPolicy.updateMany({ where: { tenantId, id }, data });
  }

  // ---------- commitments ----------
  createCommitment(h: AccountingTransactionHandle, tenantId: string, data: {
    bookId: string; planId: string; budgetLineId: string; periodId: string;
    sourceType: string; sourceDocumentId: string; sourceLineId: string | null;
    originalAmount: string; currency: string; businessDate: Date;
    policyId: string | null; policyVersion: number | null; exceptionId: string | null;
    idempotencyKey: string;
  }, dimensions: BudgetLineDimensionInput[]) {
    return client(h).accountingBudgetCommitment.create({
      data: {
        tenantId,
        ...data,
        dimensions: { create: dimensions.map((d) => ({ tenantId, ...d })) },
      },
      include: { dimensions: true },
    });
  }

  /** D6 — replay: same (tenant, book, idempotencyKey) returns the same row. */
  findCommitmentByIdempotency(h: AccountingTransactionHandle, tenantId: string, bookId: string, key: string) {
    return client(h).accountingBudgetCommitment.findFirst({
      where: { tenantId, bookId, idempotencyKey: key },
      include: { dimensions: true },
    });
  }

  findCommitment(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetCommitment.findFirst({
      where: { tenantId, id },
      include: { dimensions: true, events: { orderBy: { createdAt: 'asc' } } },
    });
  }

  listCommitments(h: AccountingTransactionHandle, tenantId: string, filter: { bookId?: string; sourceType?: string; sourceDocumentId?: string; status?: string }) {
    return client(h).accountingBudgetCommitment.findMany({
      where: {
        tenantId,
        ...(filter.bookId ? { bookId: filter.bookId } : {}),
        ...(filter.sourceType ? { sourceType: filter.sourceType } : {}),
        ...(filter.sourceDocumentId ? { sourceDocumentId: filter.sourceDocumentId } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      include: { dimensions: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** The open commitment a posted AP invoice line settles (D8). */
  findCommitmentBySource(h: AccountingTransactionHandle, tenantId: string, sourceType: string, sourceLineId: string) {
    return client(h).accountingBudgetCommitment.findFirst({
      where: { tenantId, sourceType, sourceLineId, status: 'COMMITTED' },
    });
  }

  /** WP-09E — mirror lookup: SETTLED commitments are the reversal's whole point. */
  findCommitmentBySourceAnyStatus(h: AccountingTransactionHandle, tenantId: string, sourceType: string, sourceLineId: string) {
    return client(h).accountingBudgetCommitment.findFirst({
      where: { tenantId, sourceType, sourceLineId },
    });
  }

  updateCommitment(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetCommitment.updateMany({ where: { tenantId, id }, data });
  }

  /** D8 — atomic consume/release bounded by the open remainder. */
  applyCommitmentDelta(h: AccountingTransactionHandle, tenantId: string, id: string, consumeDelta: string, releaseDelta: string) {
    return client(h).$executeRaw`
      UPDATE accounting_budget_commitment
      SET matched_actual = matched_actual + ${consumeDelta}::numeric,
          released_amount = released_amount + ${releaseDelta}::numeric,
          updated_at = now()
      WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid
        AND matched_actual + ${consumeDelta}::numeric + released_amount + ${releaseDelta}::numeric <= original_amount
        AND matched_actual + ${consumeDelta}::numeric >= 0`;
  }

  /**
   * WP-09E — the amounts one journal entry has already contributed to a
   * commitment (`CONSUMED` rows carry the posting entry id; `REVERSED` rows
   * carry the ORIGINAL entry id inside their note — see
   * `reverseConsumedForCreditNote`). Both bounds are authoritative: a credit
   * note may never reverse more than its own invoice consumed.
   */
  sumEntryEvents(h: AccountingTransactionHandle, tenantId: string, commitmentId: string, kind: string, journalEntryId: string) {
    return client(h).$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::numeric(20,4)::text AS total
      FROM accounting_budget_commitment_event
      WHERE "tenantId" = ${tenantId} AND commitment_id = ${commitmentId}::uuid
        AND kind = ${kind} AND journal_entry_id = ${journalEntryId}::uuid`;
  }

  sumReversalsForEntry(h: AccountingTransactionHandle, tenantId: string, commitmentId: string, originalEntryId: string) {
    return client(h).$queryRaw<{ total: string }[]>`
      SELECT COALESCE(SUM(amount), 0)::numeric(20,4)::text AS total
      FROM accounting_budget_commitment_event
      WHERE "tenantId" = ${tenantId} AND commitment_id = ${commitmentId}::uuid
        AND kind = 'REVERSED' AND note LIKE ${'%' + originalEntryId + '%'}`;
  }

  createCommitmentEvent(h: AccountingTransactionHandle, tenantId: string, data: {
    commitmentId: string; kind: string; amount: string;
    journalEntryId?: string | null; actorUserId?: string | null; note?: string | null;
  }) {
    return client(h).accountingBudgetCommitmentEvent.create({ data: { tenantId, ...data } });
  }

  // ---------- exceptions ----------
  createException(h: AccountingTransactionHandle, tenantId: string, data: {
    bookId: string; budgetLineId: string; periodId: string;
    amount: string; reason: string; requestedByUserId: string;
  }) {
    return client(h).accountingBudgetException.create({ data: { tenantId, ...data } });
  }

  findException(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetException.findFirst({ where: { tenantId, id } });
  }

  listExceptions(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingBudgetException.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
    });
  }

  updateException(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetException.updateMany({ where: { tenantId, id }, data });
  }

  // ---------- transfers ----------
  createTransfer(h: AccountingTransactionHandle, tenantId: string, data: {
    versionId: string; fromLineId: string; toLineId: string;
    fromPeriodId: string; toPeriodId: string; amount: string;
    reason: string; preparedByUserId: string;
  }) {
    return client(h).accountingBudgetTransfer.create({ data: { tenantId, ...data } });
  }

  findTransfer(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).accountingBudgetTransfer.findFirst({ where: { tenantId, id } });
  }

  updateTransfer(h: AccountingTransactionHandle, tenantId: string, id: string, data: Record<string, unknown>) {
    return client(h).accountingBudgetTransfer.updateMany({ where: { tenantId, id }, data });
  }

  /** Atomically move allocation between two line-periods inside the lock (D3).
   *  The two UPDATEs run inside the caller's UoW transaction. */
  async applyTransfer(h: AccountingTransactionHandle, tenantId: string, fromLineId: string, fromPeriodId: string, toLineId: string, toPeriodId: string, amount: string) {
    const debited = await client(h).$executeRaw`
      UPDATE accounting_budget_period_allocation SET amount = amount - ${amount}::numeric
      WHERE "tenantId" = ${tenantId} AND line_id = ${fromLineId}::uuid AND period_id = ${fromPeriodId}::uuid
        AND amount >= ${amount}::numeric`;
    if (!debited) return 0;
    await client(h).$executeRaw`
      UPDATE accounting_budget_period_allocation SET amount = amount + ${amount}::numeric
      WHERE "tenantId" = ${tenantId} AND line_id = ${toLineId}::uuid AND period_id = ${toPeriodId}::uuid`;
    return debited;
  }

  // ---------- reporting ----------
  /** Budget-vs-actual rows: one per published line+period, with posted actual
   *  and open commitment aggregated in the same query (D8 conservation). */
  budgetVsActual(h: AccountingTransactionHandle, tenantId: string, bookId: string, planId: string) {
    return client(h).$queryRaw<{
      lineId: string; accountIdentityId: string; scopeKey: string; periodId: string;
      allocated: string; actual: string; committed: string; available: string;
    }[]>`
      SELECT bl.id AS "lineId", bl.account_identity_id AS "accountIdentityId", bl.scope_key AS "scopeKey",
             ap.period_id AS "periodId", ap.amount::numeric(20,4)::text AS allocated,
             COALESCE((
               SELECT SUM(jl.debit - jl.credit) FROM accounting_journal_line jl
               JOIN accounting_journal_entry je ON je.id = jl.entry_id
               WHERE je.tenant_id = ${tenantId} AND je.book_id = ${bookId}::uuid
                 AND je.period_id = ap.period_id AND je.status = 'POSTED'
                 AND jl.account_identity_id = bl.account_identity_id
                 AND NOT EXISTS (
                   SELECT 1 FROM accounting_budget_line_dimension bld
                   WHERE bld.line_id = bl.id AND NOT EXISTS (
                     SELECT 1 FROM accounting_journal_line_dimension jld
                     WHERE jld.line_id = jl.id AND jld.tenant_id = ${tenantId}
                       AND jld.level_identity_id = bld.level_identity_id AND jld.value_id = bld.value_id))), 0
             )::numeric(20,4)::text AS actual,
             COALESCE((
               SELECT SUM(c.original_amount - c.matched_actual - c.released_amount)
               FROM accounting_budget_commitment c
               WHERE c."tenantId" = ${tenantId} AND c.book_id = ${bookId}::uuid
                 AND c.budget_line_id = bl.id AND c.period_id = ap.period_id
                 AND c.status = 'COMMITTED'), 0
             )::numeric(20,4)::text AS committed
      FROM accounting_budget_period_allocation ap
      JOIN accounting_budget_line bl ON bl.id = ap.line_id AND bl."tenantId" = ap."tenantId"
      WHERE ap."tenantId" = ${tenantId} AND bl.plan_id = ${planId}::uuid
      ORDER BY bl.account_identity_id, ap.period_id`;
  }
}
