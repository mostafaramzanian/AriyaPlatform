import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import { AccountingInventoryRepository } from './accounting-inventory.repository';
import { AccountingCostAllocationRepository } from './accounting-cost-allocation.repository';
import {
  ACCOUNTING_POSTING_ERROR,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor, PostingLineInput } from './accounting-posting.types';

/**
 * PHASE 8C — THE COST-ALLOCATION ENGINE (ADR-0009).
 *
 * WHAT IT IS. A controlled, Book-scoped lifecycle that redistributes ANALYTICAL
 * attribution of already-POSTED expense lines across dimension values — the overall
 * P&L total is invariant by construction (same accounts, debit→credit on the same
 * account identity; only the dimension assignment moves).
 *
 * WHAT IT IS NOT. Not a second writer (posting goes through
 * `AccountingPostingWriter` with idempotency key `costalloc:{runId}`), not a
 * balance authority, not a project master.
 */

const ZERO = new Prisma.Decimal('0');

export interface AllocationPolicyInput {
  name: string;
  journalCode: string;
  sourceAccounts: string[];
  sourceLevelIdentityId: string;
  sourceValueId?: string | null;
  targetLevelIdentityId: string;
  driver: 'FIXED_PERCENTAGE' | 'EXPLICIT_WEIGHT';
  targets: { targetValueId: string; weight: string }[];
  notes?: string | null;
}

export interface AllocationRunInput {
  policyId: string;
  periodId: string;
  businessDate: string;
  /** EXPLICIT_WEIGHT driver: per-target driver quantities for THIS run. */
  explicitWeights?: { targetValueId: string; weight: string }[];
}

@Injectable()
export class AccountingCostAllocationService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repo: AccountingCostAllocationRepository,
    private readonly inv: AccountingInventoryRepository,
    private readonly approvals: AccountingApprovalsService,
    private readonly writer: AccountingPostingWriter
  ) {}

  private notFound(kind: string, id: string): never {
    throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_NOT_FOUND, `${kind} ${id} not found.`, { id });
  }

  private stateInvalid(act: string, id: string, status: string): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_STATE_INVALID,
      `Cannot ${act} an allocation object in state ${status}.`,
      { id, status }
    );
  }

  /* ---------------------------------------------------------- policies */

  listPolicies(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({ items: await this.repo.listPolicies(h, a.tenantId, bookId) }));
  }

  async createPolicy(actor: AccountingActor, bookId: string, input: AllocationPolicyInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!input.sourceAccounts.length || !input.targets.length) {
      throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
        'A policy needs at least one source account and one target.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const row = await this.repo.createPolicy(h, {
        tenantId: a.tenantId,
        bookId,
        name: input.name,
        journalCode: input.journalCode,
        sourceAccounts: input.sourceAccounts,
        sourceLevelIdentityId: input.sourceLevelIdentityId,
        sourceValueId: input.sourceValueId ?? null,
        targetLevelIdentityId: input.targetLevelIdentityId,
        driver: input.driver,
        preparedByUserId: a.userId,
        notes: input.notes ?? null,
      });
      await this.repo.createTargets(
        h,
        input.targets.map((t) => ({
          tenantId: a.tenantId,
          policyId: row.id,
          targetValueId: t.targetValueId,
          weight: new Prisma.Decimal(t.weight),
        }))
      );
      return { policyId: row.id };
    });
  }

  /** DRAFT → ACTIVE: every reference must resolve — accounts postable, values known
   *  to the published projection, weights positive and nonzero-sum, journal exists. */
  async activatePolicy(actor: AccountingActor, bookId: string, policyId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const p = await this.repo.findPolicy(h, a.tenantId, bookId, policyId);
      if (!p) this.notFound('policy', policyId);
      if (p.status !== 'DRAFT') this.stateInvalid('activate', policyId, p.status);
      for (const accountId of p.sourceAccounts) {
        if (!(await this.inv.accountExists(h, a.tenantId, bookId, accountId))) {
          throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
            `Source account ${accountId} is not posting-capable in this book's chart.`, { accountId });
        }
      }
      const journal = await this.inv.findJournalByCode(h, a.tenantId, bookId, p.journalCode);
      if (!journal) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          `This book has no ${p.journalCode} register; allocation cannot post.`, {});
      }
      if ((await this.repo.levelOrdinalOf(h, a.tenantId, p.sourceLevelIdentityId)) === null ||
          (await this.repo.levelOrdinalOf(h, a.tenantId, p.targetLevelIdentityId)) === null) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          'A policy dimension level is not offered by the published dimension version.', {});
      }
      if (p.preparedByUserId === a.userId) {
        throw postingError(ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The activator of an allocation policy cannot be its preparer.', { policyId });
      }
      if (p.sourceValueId &&
          !(await this.repo.valueExists(h, a.tenantId, p.sourceLevelIdentityId, p.sourceValueId))) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          'The pool dimension value is not in the published projection.', {});
      }
      let total = ZERO;
      for (const t of p.targets) {
        const w = new Prisma.Decimal(t.weight);
        // FIXED_PERCENTAGE weights are the driver and must be positive.
        // EXPLICIT_WEIGHT rows only declare the eligible target set — the real
        // driver quantities arrive per-run, so zero placeholders are legal.
        if (p.driver === 'FIXED_PERCENTAGE' && w.lte(0)) {
          throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
            `Target ${t.targetValueId} has a non-positive weight.`, {});
        }
        if (!(await this.repo.valueExists(h, a.tenantId, p.targetLevelIdentityId, t.targetValueId))) {
          throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
            `Target value ${t.targetValueId} is not in the published projection.`, {});
        }
        total = total.plus(w);
      }
      if (p.driver === 'FIXED_PERCENTAGE' && total.lte(0)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
          'The policy weights sum to zero.', {});
      }
      const ok = await this.repo.transitionPolicy(h, a.tenantId, policyId, ['DRAFT'], { status: 'ACTIVE' });
      if (!ok.count) this.stateInvalid('activate', policyId, p.status);
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'COST_ALLOCATION_POLICY', policyId, p.preparedByUserId, null
      );
    });
    return { policyId };
  }

  /* -------------------------------------------------------------- runs */

  listRuns(actor: AccountingActor, bookId: string, policyId?: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => ({ items: await this.repo.listRuns(h, a.tenantId, bookId, policyId) }));
  }

  getRun(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      return run;
    });
  }

  async createRun(actor: AccountingActor, bookId: string, input: AllocationRunInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const p = await this.repo.findPolicy(h, a.tenantId, bookId, input.policyId);
      if (!p) this.notFound('policy', input.policyId);
      if (p.status !== 'ACTIVE') this.stateInvalid('run', input.policyId, p.status);
      const period = await this.repo.periodOpen(h, a.tenantId, bookId, input.periodId);
      if (!period.length) this.notFound('period', input.periodId);
      if (period[0].status !== 'OPEN') {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_STATE_INVALID,
          `Period ${input.periodId} is ${period[0].status}; allocation refuses a non-open period.`, {});
      }
      const row = await this.repo.createRun(h, {
        tenantId: a.tenantId,
        bookId,
        policyId: p.id,
        periodId: input.periodId,
        businessDate: new Date(input.businessDate),
      });
      return { runId: row.id };
    });
  }

  /**
   * ADR-0009 D4 — floor-share distribution: share_i = floor(pool × w_i / Σw),
   * residual → largest weight, tie-broken by lowest targetValueId. Decimal-only.
   */
  private distribute(
    pool: Prisma.Decimal,
    weights: { targetValueId: string; weight: Prisma.Decimal }[]
  ): Map<string, Prisma.Decimal> {
    const total = weights.reduce((acc, w) => acc.plus(w.weight), ZERO);
    if (total.lte(0)) {
      throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
        'The allocation weights sum to zero; refusing an implicit equal split.', {});
    }
    const shares = new Map<string, Prisma.Decimal>();
    let allocated = ZERO;
    for (const w of weights) {
      const share = pool.mul(w.weight).div(total).toDecimalPlaces(4, Prisma.Decimal.ROUND_FLOOR);
      shares.set(w.targetValueId, share);
      allocated = allocated.plus(share);
    }
    const residual = pool.minus(allocated);
    if (residual.gt(0)) {
      const winner = [...weights].sort((x, y) =>
        y.weight.comparedTo(x.weight) || x.targetValueId.localeCompare(y.targetValueId)
      )[0];
      shares.set(winner.targetValueId, shares.get(winner.targetValueId)!.plus(residual));
    }
    return shares;
  }

  /** DRAFT → CALCULATED: claim eligible posted lines once and distribute the pool. */
  async calculate(actor: AccountingActor, bookId: string, runId: string, input?: AllocationRunInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      if (run.status !== 'DRAFT') this.stateInvalid('calculate', runId, run.status);
      await this.repo.findRunForUpdate(h, a.tenantId, runId);
      const p = run.policy;
      const sourceOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.sourceLevelIdentityId);
      const targetOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.targetLevelIdentityId);
      if (sourceOrdinal === null || targetOrdinal === null) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          'A policy dimension level is not offered by the published dimension version.', {});
      }
      const pool = await this.repo.eligiblePoolLines(
        h, a.tenantId, bookId, run.periodId, p.sourceAccounts, sourceOrdinal, p.sourceValueId
      );
      const poolAmount = pool.reduce((acc, l) => acc.plus(new Prisma.Decimal(l.amount)), ZERO);
      if (!pool.length || poolAmount.lte(0)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
          'The eligible pool is empty or non-positive; nothing to allocate.', {});
      }
      const weights = p.driver === 'EXPLICIT_WEIGHT'
        ? (input?.explicitWeights ?? []).map((w) => ({
            targetValueId: w.targetValueId,
            weight: new Prisma.Decimal(w.weight),
          }))
        : p.targets.map((t) => ({ targetValueId: t.targetValueId, weight: new Prisma.Decimal(t.weight) }));
      if (!weights.length) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
          'EXPLICIT_WEIGHT runs must supply per-target driver weights.', {});
      }
      const policyTargets = new Set(p.targets.map((t) => t.targetValueId));
      for (const w of weights) {
        if (w.weight.lte(0)) {
          throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
            `Driver weight for ${w.targetValueId} is non-positive.`, {});
        }
        if (!policyTargets.has(w.targetValueId)) {
          throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
            `${w.targetValueId} is not a declared target of this policy.`, {});
        }
      }
      const shares = this.distribute(poolAmount, weights);
      // CLAIMS FIRST — the partial unique index refuses a competing run's claim.
      await this.repo.createClaims(
        h,
        pool.map((l) => ({
          tenantId: a.tenantId, runId, poolKey: p.id,
          sourceLineId: l.lineId, amount: new Prisma.Decimal(l.amount),
        }))
      );
      // Per-line distribution keeps target×source provenance.
      const lines: Record<string, unknown>[] = [];
      for (const l of pool) {
        const lineShares = this.distribute(new Prisma.Decimal(l.amount), weights);
        for (const w of weights) {
          lines.push({
            tenantId: a.tenantId,
            runId,
            sourceLineId: l.lineId,
            accountIdentityId: l.accountIdentityId,
            targetValueId: w.targetValueId,
            weight: w.weight,
            amount: lineShares.get(w.targetValueId)!,
          });
        }
      }
      await this.repo.createRunLines(h, lines);
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['DRAFT'], {
        status: 'CALCULATED',
        poolAmount,
        calculatedByUserId: a.userId,
      });
      if (!ok.count) this.stateInvalid('calculate', runId, run.status);
      return { runId, poolAmount: poolAmount.toDecimalPlaces(4).toFixed(), sourceLines: pool.length, shares: Object.fromEntries([...shares].map(([k, v]) => [k, v.toFixed()])) };
    });
  }

  /** CALCULATED → VALIDATED: re-read claims and prove Σ targets == pool == Σ claims. */
  async validate(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      if (run.status !== 'CALCULATED') this.stateInvalid('validate', runId, run.status);
      const claimSum = run.claims.reduce((acc, c) => acc.plus(new Prisma.Decimal(c.amount)), ZERO);
      const lineSum = run.lines.reduce((acc, l) => acc.plus(new Prisma.Decimal(l.amount)), ZERO);
      if (!claimSum.eq(run.poolAmount!) || !lineSum.eq(run.poolAmount!)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
          `Allocation does not conserve: pool ${run.poolAmount}, claims ${claimSum}, targets ${lineSum}.`, {});
      }
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['CALCULATED'], { status: 'VALIDATED' });
      if (!ok.count) this.stateInvalid('validate', runId, run.status);
    });
    return { runId };
  }

  /** VALIDATED → APPROVED: independent approval, SoD enforced by the approval row. */
  async approve(actor: AccountingActor, bookId: string, runId: string, reason?: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      if (run.status !== 'VALIDATED') this.stateInvalid('approve', runId, run.status);
      if (run.calculatedByUserId === a.userId) {
        throw postingError(ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of an allocation run cannot be its calculator.', { runId });
      }
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'COST_ALLOCATION_RUN', runId, run.calculatedByUserId!, reason ?? null
      );
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['VALIDATED'], {
        status: 'APPROVED', approvedByUserId: a.userId,
      });
      if (!ok.count) this.stateInvalid('approve', runId, run.status);
    });
    return { runId };
  }

  /**
   * APPROVED → POSTED: ONE balanced journal through the sole writer.
   * Per (account, target): Dr account + target dim. Per (account): Cr account +
   * source dim — enterprise totals unchanged, only attribution moves (ADR-0009 D5).
   */
  async post(actor: AccountingActor, bookId: string, runId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      if (run.status !== 'APPROVED') this.stateInvalid('post', runId, run.status);
      const p = run.policy;
      const targetOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.targetLevelIdentityId);
      const sourceOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.sourceLevelIdentityId);
      const journal = await this.inv.findJournalByCode(h, a.tenantId, bookId, p.journalCode);
      if (!journal || targetOrdinal === null || sourceOrdinal === null) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          'The run cannot resolve its register or dimension ordinals.', {});
      }
      const lines: PostingLineInput[] = [];
      let lineNo = 0;
      // Aggregate per (account, target).
      const dr = new Map<string, Prisma.Decimal>();
      const cr = new Map<string, Prisma.Decimal>();
      for (const l of run.lines) {
        const key = `${l.accountIdentityId}|${l.targetValueId}`;
        dr.set(key, (dr.get(key) ?? ZERO).plus(new Prisma.Decimal(l.amount)));
        cr.set(l.accountIdentityId, (cr.get(l.accountIdentityId) ?? ZERO).plus(new Prisma.Decimal(l.amount)));
      }
      for (const [key, amount] of dr) {
        if (amount.lte(0)) continue;
        const [accountIdentityId, targetValueId] = key.split('|');
        lines.push({
          accountIdentityId, debit: amount.toFixed(), credit: '0', lineNo: ++lineNo,
          dimensions: [{ levelIdentityId: p.targetLevelIdentityId, valueId: targetValueId, levelOrdinal: targetOrdinal }],
        });
      }
      for (const [accountIdentityId, amount] of cr) {
        if (amount.lte(0)) continue;
        lines.push({
          accountIdentityId, debit: '0', credit: amount.toFixed(), lineNo: ++lineNo,
          dimensions: p.sourceValueId
            ? [{ levelIdentityId: p.sourceLevelIdentityId, valueId: p.sourceValueId, levelOrdinal: sourceOrdinal }]
            : [],
        });
      }
      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate: run.businessDate,
          idempotencyKey: `costalloc:${runId}`,
          entry: {
            kind: 'new',
            journalId: journal.id,
            entryType: 'SYSTEM',
            createdByUserId: a.userId,
            description: `Cost allocation ${runId}`,
            sourceContext: 'COST_ALLOCATION',
            sourceType: 'COST_ALLOCATION_RUN',
            sourceId: runId,
            sourceState: 'POSTED',
            ruleVersion: 'cost-alloc-v1',
          },
          lines,
        },
        h
      );
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['APPROVED'], {
        status: 'POSTED',
        journalEntryId: outcome.entryId,
        postedByUserId: a.userId,
        postedAt: new Date(),
      });
      if (!ok.count) this.stateInvalid('post', runId, run.status);
      return { runId, journalEntryId: outcome.entryId, replayed: outcome.replayed };
    });
  }

  /** POSTED → REVERSED: a compensating REVERSAL entry through the same writer.
   *  Claims are released so a corrective run can re-claim the pool. */
  async reverse(actor: AccountingActor, bookId: string, runId: string, reason: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!reason?.trim()) {
      throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_INVALID,
        'Reversal requires a reason.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const run = await this.repo.findRun(h, a.tenantId, bookId, runId);
      if (!run) this.notFound('run', runId);
      if (run.status !== 'POSTED') this.stateInvalid('reverse', runId, run.status);
      const p = run.policy;
      const targetOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.targetLevelIdentityId);
      const sourceOrdinal = await this.repo.levelOrdinalOf(h, a.tenantId, p.sourceLevelIdentityId);
      const journal = await this.inv.findJournalByCode(h, a.tenantId, bookId, p.journalCode);
      if (!journal || targetOrdinal === null || sourceOrdinal === null) {
        throw postingError(ACCOUNTING_POSTING_ERROR.COST_ALLOCATION_CONFIGURATION_REQUIRED,
          'The run cannot resolve its register or dimension ordinals.', {});
      }
      const lines: PostingLineInput[] = [];
      let lineNo = 0;
      const dr = new Map<string, Prisma.Decimal>();
      const cr = new Map<string, Prisma.Decimal>();
      for (const l of run.lines) {
        const key = `${l.accountIdentityId}|${l.targetValueId}`;
        dr.set(key, (dr.get(key) ?? ZERO).plus(new Prisma.Decimal(l.amount)));
        cr.set(l.accountIdentityId, (cr.get(l.accountIdentityId) ?? ZERO).plus(new Prisma.Decimal(l.amount)));
      }
      // Mirror image: debit the source back, credit the targets.
      for (const [accountIdentityId, amount] of cr) {
        if (amount.lte(0)) continue;
        lines.push({
          accountIdentityId, debit: amount.toFixed(), credit: '0', lineNo: ++lineNo,
          dimensions: p.sourceValueId
            ? [{ levelIdentityId: p.sourceLevelIdentityId, valueId: p.sourceValueId, levelOrdinal: sourceOrdinal }]
            : [],
        });
      }
      for (const [key, amount] of dr) {
        if (amount.lte(0)) continue;
        const [accountIdentityId, targetValueId] = key.split('|');
        lines.push({
          accountIdentityId, debit: '0', credit: amount.toFixed(), lineNo: ++lineNo,
          dimensions: [{ levelIdentityId: p.targetLevelIdentityId, valueId: targetValueId, levelOrdinal: targetOrdinal }],
        });
      }
      const outcome = await this.writer.post(
        {
          actor: a,
          bookId,
          businessDate: run.businessDate,
          idempotencyKey: `costalloc:reversal:${runId}`,
          entry: {
            kind: 'new',
            journalId: journal.id,
            entryType: 'REVERSAL',
            createdByUserId: a.userId,
            description: `Cost allocation reversal ${runId}: ${reason}`,
            sourceContext: 'COST_ALLOCATION',
            sourceType: 'COST_ALLOCATION_RUN',
            sourceId: runId,
            sourceState: 'REVERSED',
            ruleVersion: 'cost-alloc-v1',
          },
          lines,
        },
        h
      );
      await this.repo.releaseClaims(h, a.tenantId, runId);
      const ok = await this.repo.transitionRun(h, a.tenantId, runId, ['POSTED'], {
        status: 'REVERSED',
        reversalEntryId: outcome.entryId,
        reversalReason: reason,
      });
      if (!ok.count) this.stateInvalid('reverse', runId, run.status);
      return { runId, reversalEntryId: outcome.entryId };
    });
  }
}
