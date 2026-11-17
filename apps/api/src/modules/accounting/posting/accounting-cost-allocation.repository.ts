import { Injectable } from '@nestjs/common';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';

/**
 * Phase 8C — the only writer of the five cost-allocation tables (ADR-0009 D2).
 * No rule lives here: every method is a scoped read or a scoped write the
 * service has already justified.
 */
const client = (h: AccountingTransactionHandle) => unwrapAccountingTransaction(h);

export interface PoolSourceLine {
  lineId: string;
  accountIdentityId: string;
  amount: string;
}

@Injectable()
export class AccountingCostAllocationRepository {
  listPolicies(h: AccountingTransactionHandle, tenantId: string, bookId: string) {
    return client(h).accountingCostAllocationPolicy.findMany({
      where: { tenantId, bookId },
      include: { targets: true },
      orderBy: [{ name: 'asc' }, { version: 'desc' }],
    });
  }

  findPolicy(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return client(h).accountingCostAllocationPolicy.findFirst({
      where: { tenantId, bookId, id },
      include: { targets: true },
    });
  }

  findPolicyForUpdate(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_cost_allocation_policy
      WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid FOR UPDATE`;
  }

  createPolicy(h: AccountingTransactionHandle, data: Record<string, unknown>) {
    return client(h).accountingCostAllocationPolicy.create({ data: data as never });
  }

  createTargets(h: AccountingTransactionHandle, rows: Record<string, unknown>[]) {
    return client(h).accountingCostAllocationPolicyTarget.createMany({ data: rows as never });
  }

  transitionPolicy(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: string[],
    data: Record<string, unknown>
  ) {
    return client(h).accountingCostAllocationPolicy.updateMany({
      where: { tenantId, id, status: { in: from as never } },
      data: data as never,
    });
  }

  listRuns(h: AccountingTransactionHandle, tenantId: string, bookId: string, policyId?: string) {
    return client(h).accountingCostAllocationRun.findMany({
      where: { tenantId, bookId, ...(policyId ? { policyId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  findRun(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    return client(h).accountingCostAllocationRun.findFirst({
      where: { tenantId, bookId, id },
      include: { claims: true, lines: true, policy: { include: { targets: true } } },
    });
  }

  findRunForUpdate(h: AccountingTransactionHandle, tenantId: string, id: string) {
    return client(h).$queryRaw<{ id: string }[]>`
      SELECT id FROM accounting_cost_allocation_run
      WHERE "tenantId" = ${tenantId} AND id = ${id}::uuid FOR UPDATE`;
  }

  createRun(h: AccountingTransactionHandle, data: Record<string, unknown>) {
    return client(h).accountingCostAllocationRun.create({ data: data as never });
  }

  transitionRun(
    h: AccountingTransactionHandle,
    tenantId: string,
    id: string,
    from: string[],
    data: Record<string, unknown>
  ) {
    return client(h).accountingCostAllocationRun.updateMany({
      where: { tenantId, id, status: { in: from as never } },
      data: data as never,
    });
  }

  createClaims(h: AccountingTransactionHandle, rows: Record<string, unknown>[]) {
    return client(h).accountingCostAllocationRunClaim.createMany({ data: rows as never });
  }

  releaseClaims(h: AccountingTransactionHandle, tenantId: string, runId: string) {
    return client(h).accountingCostAllocationRunClaim.updateMany({
      where: { tenantId, runId },
      data: { released: true },
    });
  }

  createRunLines(h: AccountingTransactionHandle, rows: Record<string, unknown>[]) {
    return client(h).accountingCostAllocationRunLine.createMany({ data: rows as never });
  }

  /**
   * ADR-0009 D6 — the eligible pool: POSTED journal lines on the policy's source
   * accounts in this period, whose value on the source level equals the policy's
   * `sourceValueId` (NULL = lines carrying NO value on that level), minus every
   * line a live claim already holds. Debit-positive contribution on the line.
   */
  async eligiblePoolLines(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    periodId: string,
    accountIdentityIds: string[],
    sourceLevelOrdinal: number,
    sourceValueId: string | null
  ): Promise<PoolSourceLine[]> {
    return client(h).$queryRaw<PoolSourceLine[]>`
      SELECT jl.id AS "lineId",
             jl.account_identity_id AS "accountIdentityId",
             (jl.debit - jl.credit)::numeric(20,4)::text AS "amount"
      FROM accounting_journal_line jl
      JOIN accounting_journal_entry je
        ON je.id = jl.entry_id AND je.tenant_id = jl.tenant_id
      WHERE jl.tenant_id = ${tenantId}
        AND jl.book_id = ${bookId}::uuid
        AND jl.period_id = ${periodId}::uuid
        AND jl.account_identity_id::text = ANY(${accountIdentityIds}::text[])
        AND je.status = 'POSTED'
        -- ADR-0009 D5: allocation OUTPUT (incl. its reversal's debit-back line)
        -- is never an input — without this, a reversal re-inflates the pool.
        AND (je.source_type IS NULL OR je.source_type <> 'COST_ALLOCATION_RUN')
        AND (jl.debit - jl.credit) > 0
        AND (
          ${sourceValueId}::uuid IS NULL AND NOT EXISTS (
            SELECT 1 FROM accounting_journal_line_dimension d
            WHERE d.tenant_id = jl.tenant_id AND d.line_id = jl.id
              AND d.level_ordinal = ${sourceLevelOrdinal}
          )
          OR
          ${sourceValueId}::uuid IS NOT NULL AND EXISTS (
            SELECT 1 FROM accounting_journal_line_dimension d
            WHERE d.tenant_id = jl.tenant_id AND d.line_id = jl.id
              AND d.level_ordinal = ${sourceLevelOrdinal}
              AND d.value_id = ${sourceValueId}::uuid
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM accounting_cost_allocation_run_claim cl
          JOIN accounting_cost_allocation_run r ON r.id = cl.run_id
          WHERE cl."tenantId" = jl.tenant_id
            AND cl.source_line_id = jl.id
            AND cl.released = false
            AND r.status <> 'REVERSED'
        )
      ORDER BY jl.id`;
  }

  /** The ordinal a level identity occupies in the book's pinned dimension version — read
   *  from the dimension reference projection, which only carries published values. */
  async levelOrdinalOf(
    h: AccountingTransactionHandle,
    tenantId: string,
    levelIdentityId: string
  ): Promise<number | null> {
    const rows = await client(h).$queryRaw<{ level_ordinal: number }[]>`
      SELECT DISTINCT level_ordinal
      FROM accounting_dimension_reference
      WHERE tenant_id = ${tenantId} AND level_identity_id = ${levelIdentityId}::uuid
      LIMIT 1`;
    return rows[0]?.level_ordinal ?? null;
  }

  valueExists(h: AccountingTransactionHandle, tenantId: string, levelIdentityId: string, valueId: string) {
    return client(h).dimensionReference.findFirst({
      where: { tenantId, levelIdentityId, dimensionValueId: valueId },
    });
  }

  periodOpen(h: AccountingTransactionHandle, tenantId: string, bookId: string, periodId: string) {
    return client(h).$queryRaw<{ status: string }[]>`
      SELECT status FROM accounting_period
      WHERE tenant_id = ${tenantId} AND book_id = ${bookId}::uuid AND id = ${periodId}::uuid`;
  }

  /** The run's own journal entry lines, joined with the run targets — the report/drill view. */
  runLines(h: AccountingTransactionHandle, tenantId: string, runId: string) {
    return client(h).accountingCostAllocationRunLine.findMany({
      where: { tenantId, runId },
      orderBy: [{ sourceLineId: 'asc' }, { targetValueId: 'asc' }],
    });
  }
}
