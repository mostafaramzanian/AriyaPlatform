import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingUnitOfWork,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';
import {
  ACCOUNTING_POSTING_ERROR,
  postingError,
} from './accounting-posting.errors';

/**
 * PHASE 8C — MANAGEMENT REPORTS (ADR-0009 D7).
 *
 * Actuals derive ONLY from POSTED journal lines and their persisted
 * `accounting_journal_line_dimension` rows — never from drafts, forecasts or
 * commitments. Account classification is scope-parameterized: the caller names
 * the account set (explicit ids); nothing is inferred from dimension names or
 * code conventions. A zero-revenue margin is reported as `null` — never a
 * fabricated percentage.
 */

export interface DimensionActualsRow {
  accountIdentityId: string;
  accountCode: string;
  accountTitle: string;
  normalBalance: string;
  debit: string;
  credit: string;
  net: string;
  lineCount: number;
}

export interface DimensionActualsReport {
  levelIdentityId: string;
  valueId: string | null;
  valueCode: string | null;
  valueTitle: string | null;
  rows: DimensionActualsRow[];
  totalDebit: string;
  totalCredit: string;
  totalNet: string;
  revenue: string;
  expense: string;
  contribution: string;
  marginPercent: string | null;
}

@Injectable()
export class AccountingManagementReportService {
  constructor(private readonly unitOfWork: AccountingUnitOfWork) {}

  private async levelOrdinal(
    prisma: ReturnType<typeof unwrapAccountingTransaction>,
    tenantId: string,
    levelIdentityId: string
  ): Promise<number> {
    const rows = await prisma.$queryRaw<{ level_ordinal: number }[]>`
      SELECT DISTINCT level_ordinal FROM accounting_dimension_reference
      WHERE tenant_id = ${tenantId} AND level_identity_id = ${levelIdentityId}::uuid
      LIMIT 1`;
    const ordinal = rows[0]?.level_ordinal;
    if (ordinal === undefined) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
        'The dimension level is not offered by the published reference.',
        {}
      );
    }
    return ordinal;
  }

  /**
   * Actuals per account for ONE dimension value (or, when `valueId` is null,
   * every posted line that carries NO value on the level — the unattributed
   * exception view a cost-center audit needs).
   */
  async dimensionActuals(
    actor: AccountingActor,
    bookId: string,
    levelIdentityId: string,
    valueId: string | null,
    opts: { periodId?: string; accountIds?: string[] }
  ): Promise<DimensionActualsReport> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const prisma = unwrapAccountingTransaction(h);
      const ordinal = await this.levelOrdinal(prisma, a.tenantId, levelIdentityId);
      const periodFilter = opts.periodId
        ? Prisma.sql`AND jl.period_id = ${opts.periodId}::uuid`
        : Prisma.empty;
      const accountFilter = opts.accountIds?.length
        ? Prisma.sql`AND jl.account_identity_id::text = ANY(${opts.accountIds}::text[])`
        : Prisma.empty;
      const rows = await prisma.$queryRaw<
        {
          accountIdentityId: string;
          code: string;
          title: string;
          normal_balance: string;
          debit: string;
          credit: string;
          lineCount: bigint;
        }[]
      >`
        SELECT jl.account_identity_id AS "accountIdentityId",
               r.code, r.title, r.normal_balance,
               SUM(jl.debit)::numeric(20,4)::text AS debit,
               SUM(jl.credit)::numeric(20,4)::text AS credit,
               COUNT(*)::bigint AS "lineCount"
        FROM accounting_journal_line jl
        JOIN accounting_journal_entry je
          ON je.id = jl.entry_id AND je.tenant_id = jl.tenant_id
        JOIN accounting_account_reference r
          ON r.tenant_id = jl.tenant_id AND r.account_identity_id = jl.account_identity_id
        WHERE jl.tenant_id = ${a.tenantId}
          AND jl.book_id = ${bookId}::uuid
          AND je.status = 'POSTED'
          AND (
            ${valueId}::uuid IS NULL AND NOT EXISTS (
              SELECT 1 FROM accounting_journal_line_dimension d
              WHERE d.tenant_id = jl.tenant_id AND d.line_id = jl.id
                AND d.level_ordinal = ${ordinal})
            OR
            ${valueId}::uuid IS NOT NULL AND EXISTS (
              SELECT 1 FROM accounting_journal_line_dimension d
              WHERE d.tenant_id = jl.tenant_id AND d.line_id = jl.id
                AND d.level_ordinal = ${ordinal} AND d.value_id = ${valueId}::uuid)
          )
          ${periodFilter}
          ${accountFilter}
        GROUP BY jl.account_identity_id, r.code, r.title, r.normal_balance
        ORDER BY r.code`;
      const value = valueId
        ? await prisma.dimensionReference.findFirst({
            where: { tenantId: a.tenantId, levelIdentityId, dimensionValueId: valueId },
          })
        : null;
      const ZERO = new Prisma.Decimal('0');
      let totalDebit = ZERO, totalCredit = ZERO, revenue = ZERO, expense = ZERO;
      const out = rows.map((r) => {
        const debit = new Prisma.Decimal(r.debit), credit = new Prisma.Decimal(r.credit);
        const net = r.normal_balance === 'DEBIT' ? debit.minus(credit) : credit.minus(debit);
        totalDebit = totalDebit.plus(debit);
        totalCredit = totalCredit.plus(credit);
        if (r.normal_balance === 'CREDIT') revenue = revenue.plus(net);
        else expense = expense.plus(net);
        return {
          accountIdentityId: r.accountIdentityId,
          accountCode: r.code,
          accountTitle: r.title,
          normalBalance: r.normal_balance,
          debit: r.debit,
          credit: r.credit,
          net: net.toDecimalPlaces(4).toFixed(),
          lineCount: Number(r.lineCount),
        };
      });
      const contribution = revenue.minus(expense);
      return {
        levelIdentityId,
        valueId,
        valueCode: value?.code ?? null,
        valueTitle: value?.title ?? null,
        rows: out,
        totalDebit: totalDebit.toDecimalPlaces(4).toFixed(),
        totalCredit: totalCredit.toDecimalPlaces(4).toFixed(),
        totalNet: totalDebit.minus(totalCredit).toDecimalPlaces(4).toFixed(),
        revenue: revenue.toDecimalPlaces(4).toFixed(),
        expense: expense.toDecimalPlaces(4).toFixed(),
        contribution: contribution.toDecimalPlaces(4).toFixed(),
        marginPercent: !revenue.isZero()
          ? contribution.div(revenue).mul(100).toDecimalPlaces(2).toFixed()
          : null,
      };
    });
  }

  /** Drill-through: the posted journal lines carrying this value on this level. */
  async dimensionJournalLines(
    actor: AccountingActor,
    bookId: string,
    levelIdentityId: string,
    valueId: string,
    opts: { periodId?: string; limit?: number }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const prisma = unwrapAccountingTransaction(h);
      const ordinal = await this.levelOrdinal(prisma, a.tenantId, levelIdentityId);
      const limit = Math.min(opts.limit ?? 200, 500);
      const periodFilter = opts.periodId
        ? Prisma.sql`AND jl.period_id = ${opts.periodId}::uuid`
        : Prisma.empty;
      const items = await prisma.$queryRaw<
        {
          lineId: string;
          entryId: string;
          entryNumber: string;
          businessDate: Date;
          accountIdentityId: string;
          code: string;
          title: string;
          debit: string;
          credit: string;
          description: string | null;
        }[]
      >`
        SELECT jl.id AS "lineId", je.id AS "entryId", je.entry_number::text AS "entryNumber",
               je.business_date AS "businessDate",
               jl.account_identity_id AS "accountIdentityId",
               r.code, r.title, jl.debit::numeric(20,4)::text AS debit, jl.credit::numeric(20,4)::text AS credit, je.description
        FROM accounting_journal_line_dimension d
        JOIN accounting_journal_line jl ON jl.id = d.line_id AND jl.tenant_id = d.tenant_id
        JOIN accounting_journal_entry je ON je.id = jl.entry_id AND je.tenant_id = jl.tenant_id
        JOIN accounting_account_reference r
          ON r.tenant_id = jl.tenant_id AND r.account_identity_id = jl.account_identity_id
        WHERE d.tenant_id = ${a.tenantId}
          AND jl.book_id = ${bookId}::uuid
          AND d.level_ordinal = ${ordinal}
          AND d.value_id = ${valueId}::uuid
          AND je.status = 'POSTED'
          ${periodFilter}
        ORDER BY je.business_date DESC, je.entry_number DESC
        LIMIT ${limit}`;
      return { items };
    });
  }
}
