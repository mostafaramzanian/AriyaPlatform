/**
 * PHASE 7A — TAX ENGINE (FL-032).
 *
 * OWNERSHIP. The per-Book versioned policy is Accounting-owned, beside the
 * AdvanceClassification precedent: a Book pins one accepted chart, every tax
 * account is a chart identity, and AP/AR posting runs inside this context —
 * the policy resolves without any cross-database read. Only PUBLISHED governs;
 * a new version NEVER rewrites snapshots already stored on invoices.
 *
 * THE LIFECYCLE. DRAFT → VALIDATED → APPROVED → PUBLISHED → ARCHIVED, with the
 * approval row's four-eyes CHECK as the backstop (subject `TAX_POLICY`).
 * VALIDATED and PUBLISHED run the same certification: every code's posting
 * account must exist in the Book's accepted chart and be posting-capable.
 *
 * THE ENGINE. `calculateForInvoice` runs at submit inside the invoice's own
 * transaction, resolves the published policy effective on the business date,
 * computes per-line snapshots with exact Decimal arithmetic and persists them
 * (insert-only; a resubmission clears and recomputes the DRAFT set). Fail
 * closed: a `taxCode` without a governing policy or a known code is a typed
 * refusal (`ACCOUNTING_TAX_CONFIGURATION_REQUIRED`), never a guessed rate.
 *
 * POSTING MATH, PER LINE. Let `gross = line.amount`, `r = code.rate`:
 *   - exclusive: net = gross;            tax = round(net·r)
 *   - inclusive: tax = round(gross·r/(1+r)); net = gross − tax
 * Kinds:
 *   STANDARD/REDUCED + OUTPUT      → credit `accountIdentityId`
 *   STANDARD/REDUCED + INPUT, recoverable    → debit `accountIdentityId`
 *   STANDARD/REDUCED + INPUT, non-recoverable → folded into the expense line
 *   WITHHOLDING (INPUT only)       → credit `withholdingAccountId`, reduces the
 *                                     supplier control credit
 *   ZERO_RATED/EXEMPT/OUTSIDE_SCOPE → snapshot only, no tax journal line.
 * Rounding: HALF_UP at 4dp per line — the document total is the SUM of the
 * line amounts, never a re-rounded document-level product.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingTaxRepository, type TaxCodeRow, type TaxPolicyRow } from './accounting-tax.repository';
import { AccountingApprovalsService } from './accounting-approvals.service';
import {
  ACCOUNTING_POSTING_ERROR,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor } from './accounting-posting.types';

const TAXABLE = new Set(['STANDARD', 'REDUCED', 'WITHHOLDING']);
/** Kinds that never reach the tax accounts regardless of rate. */
const NON_POSTING = new Set(['ZERO_RATED', 'EXEMPT', 'OUTSIDE_SCOPE']);

export interface TaxCodeInput {
  readonly code: string;
  readonly title?: string | null;
  readonly side: 'INPUT' | 'OUTPUT' | 'BOTH';
  readonly kind: TaxCodeRow['kind'];
  readonly rate: string;
  readonly recoverable?: boolean;
  readonly accountIdentityId?: string | null;
  readonly withholdingAccountId?: string | null;
  readonly reportingClass: string;
}

export interface TaxPolicyInput {
  readonly effectiveFrom: string;
  readonly effectiveTo?: string | null;
  readonly jurisdiction?: string | null;
  readonly notes?: string | null;
  readonly codes: readonly TaxCodeInput[];
}

export interface ComputedLineTax {
  readonly taxCode: string;
  readonly kind: TaxCodeRow['kind'];
  readonly rateApplied: Prisma.Decimal;
  readonly baseAmount: Prisma.Decimal;
  readonly taxAmount: Prisma.Decimal;
  readonly accountIdentityId: string | null;
  readonly withholdingAccountId: string | null;
  readonly recoverable: boolean;
  readonly reportingClass: string;
}

export interface InvoiceTaxLine {
  readonly lineId: string;
  readonly taxCode: string | null;
  readonly amount: Prisma.Decimal;
}

@Injectable()
export class AccountingTaxService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly tax: AccountingTaxRepository,
    private readonly approvals: AccountingApprovalsService
  ) {}

  /* ------------------------------------------------------ policy lifecycle */

  async createPolicy(actor: AccountingActor, bookId: string, input: TaxPolicyInput) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const codes = this.normalizeCodes(input.codes);
    const effectiveFrom = this.parseDate(input.effectiveFrom, 'effectiveFrom');
    const effectiveTo = input.effectiveTo ? this.parseDate(input.effectiveTo, 'effectiveTo') : null;
    if (effectiveTo && effectiveTo <= effectiveFrom) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, 'effectiveTo must follow effectiveFrom.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const open = await this.tax.prisma(h).taxPolicy.findFirst({
        where: { tenantId: a.tenantId, bookId, status: { in: ['DRAFT', 'VALIDATED', 'APPROVED'] } },
      });
      if (open) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID,
          'An open tax policy draft already exists for this book; finish or archive it first.',
          { openId: open.id }
        );
      }
      return this.tax.createPolicy(h, a.tenantId, bookId, {
        effectiveFrom,
        effectiveTo,
        jurisdiction: input.jurisdiction ?? null,
        notes: input.notes ?? null,
        createdBy: a.userId,
        codes,
      });
    });
  }

  async listPolicies(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.tax.listPolicies(h, a.tenantId, bookId));
  }

  async getPolicy(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const policy = await this.tax.findPolicy(h, a.tenantId, bookId, id);
      if (!policy) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_NOT_FOUND, 'No tax policy with this id in scope.', { id });
      }
      return policy;
    });
  }

  async validatePolicy(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const policy = await this.requirePolicy(h, a.tenantId, bookId, id);
      await this.certify(h, a.tenantId, bookId, policy);
      const ok = await this.tax.transitionPolicy(h, a.tenantId, id, ['DRAFT'], {
        status: 'VALIDATED', validatedBy: a.userId,
      });
      if (!ok) this.throwState('validate', ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID);
    });
  }

  async approvePolicy(actor: AccountingActor, bookId: string, id: string, reason: string | null) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const policy = await this.requirePolicy(h, a.tenantId, bookId, id);
      this.assertStatus(policy.status, ['VALIDATED'], 'approve');
      if (policy.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a tax policy cannot be its creator.',
          { id }
        );
      }
      await this.certify(h, a.tenantId, bookId, policy);
      await this.approvals.recordDocumentApprovalWithin(h, a, bookId, 'TAX_POLICY', id, policy.createdBy, reason);
      const ok = await this.tax.transitionPolicy(h, a.tenantId, id, ['VALIDATED'], {
        status: 'APPROVED', approvedBy: a.userId,
      });
      if (!ok) this.throwState('approve', ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID);
    });
  }

  async publishPolicy(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const policy = await this.requirePolicy(h, a.tenantId, bookId, id);
      this.assertStatus(policy.status, ['APPROVED'], 'publish');
      await this.certify(h, a.tenantId, bookId, policy);
      // Overlapping windows are the normal succession pattern (v2 supersedes v1
      // from its effectiveFrom — `effectivePolicy` resolves deterministically to
      // the greatest effectiveFrom ≤ date). Only an identical effectiveFrom is
      // ambiguous, so that alone is refused.
      const clash = await this.tax.prisma(h).taxPolicy.findFirst({
        where: {
          tenantId: a.tenantId, bookId, status: 'PUBLISHED', id: { not: id },
          effectiveFrom: policy.effectiveFrom,
        },
      });
      if (clash) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID,
          `Published version ${clash.version} already opens on this date; resolution would be ambiguous.`,
          { clashId: clash.id }
        );
      }
      const ok = await this.tax.transitionPolicy(h, a.tenantId, id, ['APPROVED'], {
        status: 'PUBLISHED', publishedBy: a.userId, publishedAt: new Date(),
      });
      if (!ok) this.throwState('publish', ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID);
    });
  }

  async archivePolicy(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const ok = await this.tax.transitionPolicy(h, a.tenantId, id, ['DRAFT', 'VALIDATED', 'APPROVED', 'PUBLISHED'], {
        status: 'ARCHIVED',
      });
      if (!ok) this.throwState('archive', ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID);
    });
  }

  /* --------------------------------------------------------- the engine */

  /**
   * Compute the tax snapshot set for an invoice's lines — run INSIDE the
   * caller's transaction at submit. Returns one row per taxable line; lines
   * without a `taxCode` produce no row.
   */
  async computeLineTaxes(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    businessDate: Date,
    side: 'INPUT' | 'OUTPUT',
    pricesIncludeTax: boolean,
    lines: readonly InvoiceTaxLine[]
  ): Promise<{ rows: readonly (ComputedLineTax & { lineId: string })[]; policyVersionId: string | null }> {
    const taxableLines = lines.filter((l) => l.taxCode);
    if (taxableLines.length === 0) return { rows: [], policyVersionId: null };
    const policy = await this.tax.effectivePolicy(h, tenantId, bookId, businessDate);
    if (!policy) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED,
        'Invoice lines carry tax codes but no published tax policy governs this book on the business date.',
        { bookId }
      );
    }
    const byCode = new Map(policy.codes.map((c) => [c.code, c]));
    const rows = taxableLines.map((line) => {
      const code = byCode.get(line.taxCode as string);
      if (!code || (code.side !== 'BOTH' && code.side !== side)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED,
          `Tax code "${line.taxCode}" is not a valid ${side} code of the governing policy.`,
          { taxCode: line.taxCode }
        );
      }
      return { lineId: line.lineId, ...this.computeOne(code, line.amount, pricesIncludeTax, side) };
    });
    return { rows, policyVersionId: policy.id };
  }

  /** The deterministic per-line calculation — pure, Decimal, HALF_UP at 4dp. */
  private computeOne(
    code: TaxCodeRow,
    gross: Prisma.Decimal,
    inclusive: boolean,
    side: 'INPUT' | 'OUTPUT'
  ): ComputedLineTax {
    const rate = code.rate;
    // WITHHOLDING is always computed on the net base — "prices include tax"
    // never swallows a withheld amount owed to the authority.
    const taxAmount = NON_POSTING.has(code.kind)
      ? ZERO
      : inclusive && code.kind !== 'WITHHOLDING'
        ? gross.mul(rate).div(rate.plus(1)).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP)
        : gross.mul(rate).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
    const baseAmount = inclusive && code.kind !== 'WITHHOLDING' ? gross.minus(taxAmount) : gross;
    // A money-posting code must name its account — except a non-recoverable
    // INPUT tax, which folds into the expense line and posts no tax line.
    if (TAXABLE.has(code.kind)) {
      const postsSeparately =
        code.kind === 'WITHHOLDING' || side === 'OUTPUT' || code.recoverable !== false;
      const required =
        code.kind === 'WITHHOLDING' ? code.withholdingAccountId : code.accountIdentityId;
      if (rate.greaterThan(ZERO) && postsSeparately && !required) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED,
          `Tax code "${code.code}" applies a rate but names no posting account.`,
          { taxCode: code.code }
        );
      }
    }
    return {
      taxCode: code.code,
      kind: code.kind,
      rateApplied: rate,
      baseAmount,
      taxAmount,
      accountIdentityId: code.accountIdentityId,
      withholdingAccountId: code.withholdingAccountId,
      recoverable: code.recoverable,
      reportingClass: code.reportingClass,
    };
  }

  /* --------------------------------------------------- posting shape */

  /**
   * The journal-line composition BOTH AP and AR use, derived only from stored
   * snapshots. Returns the adjusted amount for each document line, the
   * aggregated tax lines (one per posting account) and the control-account
   * amount. Exact rules are documented on the file header.
   */
  shapePosting(
    side: 'INPUT' | 'OUTPUT',
    docLines: readonly { lineId: string; accountIdentityId: string; amount: Prisma.Decimal }[],
    taxes: readonly (ComputedLineTax & { lineId: string })[]
  ): {
    lineAmounts: Map<string, Prisma.Decimal>;
    taxLines: { accountIdentityId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }[];
    controlAmount: Prisma.Decimal;
  } {
    const byLine = new Map(taxes.map((t) => [t.lineId, t]));
    const lineAmounts = new Map<string, Prisma.Decimal>();
    const taxByAccount = new Map<string, { debit: Prisma.Decimal; credit: Prisma.Decimal }>();
    let control = ZERO;
    for (const line of docLines) {
      const t = byLine.get(line.lineId);
      if (!t) {
        lineAmounts.set(line.lineId, line.amount);
        control = control.plus(line.amount);
        continue;
      }
      const isWht = t.kind === 'WITHHOLDING';
      const folds = side === 'INPUT' && !isWht && t.taxAmount.greaterThan(ZERO) && !t.recoverable;
      // The document line posts its net base; a non-recoverable input tax
      // folds INTO the expense (it is a cost, never an asset).
      lineAmounts.set(line.lineId, folds ? t.baseAmount.plus(t.taxAmount) : t.baseAmount);
      // Liability: net + charged tax, minus any withheld slice.
      control = control.plus(t.baseAmount).plus(isWht ? ZERO : t.taxAmount).minus(isWht ? t.taxAmount : ZERO);
      // Aggregated tax posting line.
      if (t.taxAmount.greaterThan(ZERO)) {
        if (isWht && t.withholdingAccountId) {
          const acc = taxByAccount.get(t.withholdingAccountId) ?? { debit: ZERO, credit: ZERO };
          acc.credit = acc.credit.plus(t.taxAmount);
          taxByAccount.set(t.withholdingAccountId, acc);
        } else if (t.accountIdentityId && (side === 'OUTPUT' || t.recoverable)) {
          const acc = taxByAccount.get(t.accountIdentityId) ?? { debit: ZERO, credit: ZERO };
          if (side === 'OUTPUT') acc.credit = acc.credit.plus(t.taxAmount);
          else acc.debit = acc.debit.plus(t.taxAmount);
          taxByAccount.set(t.accountIdentityId, acc);
        }
      }
    }
    return {
      lineAmounts,
      taxLines: [...taxByAccount].map(([accountIdentityId, v]) => ({ accountIdentityId, ...v })),
      controlAmount: control,
    };
  }

  /* ----------------------------------------------------------- report */

  async report(
    actor: AccountingActor,
    bookId: string,
    input: { from: string; to: string }
  ) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const from = this.parseDate(input.from, 'from');
    const to = this.parseDate(input.to, 'to');
    return this.unitOfWork.run(async (h) => {
      const [inputSide, outputSide] = await Promise.all([
        this.tax.apTaxTotals(h, a.tenantId, bookId, from, to),
        this.tax.arTaxTotals(h, a.tenantId, bookId, from, to),
      ]);
      const sum = (rows: readonly { reporting_class: string; tax: Prisma.Decimal }[], classes: readonly string[]) =>
        rows.filter((r) => classes.includes(r.reporting_class))
            .reduce((acc, r) => acc.plus(r.tax), ZERO);
      const inputTax = sum(inputSide, ['INPUT_TAX']);
      const outputTax = sum(outputSide, ['OUTPUT_TAX']);
      const withholding = sum(inputSide, ['WITHHOLDING_PAYABLE']);
      return {
        window: { from: input.from, to: input.to },
        input: inputSide,
        output: outputSide,
        summary: {
          inputTax: inputTax.toFixed(),
          outputTax: outputTax.toFixed(),
          withholding: withholding.toFixed(),
          netPosition: outputTax.minus(inputTax).toFixed(),
        },
      };
    });
  }

  /* ----------------------------------------------------------- helpers */

  private normalizeCodes(codes: readonly TaxCodeInput[]): Record<string, unknown>[] {
    if (!codes.length) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, 'A tax policy must carry at least one code.', {});
    }
    const seen = new Set<string>();
    return codes.map((c, i) => {
      const rate = new Prisma.Decimal(c.rate);
      if (rate.isNegative() || rate.greaterThanOrEqualTo(1)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, `Rate for "${c.code}" must be a fraction in [0,1).`, {});
      }
      if (seen.has(c.code)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, `Duplicate tax code "${c.code}".`, {});
      }
      seen.add(c.code);
      if (NON_POSTING.has(c.kind) && rate.greaterThan(ZERO)) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, `Kind ${c.kind} must carry a zero rate.`, {});
      }
      if (c.kind === 'WITHHOLDING' && c.side === 'OUTPUT') {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, 'A withholding code cannot be OUTPUT-side.', {});
      }
      return {
        code: c.code,
        title: c.title ?? null,
        side: c.side,
        kind: c.kind,
        rate,
        recoverable: c.recoverable ?? true,
        accountIdentityId: c.accountIdentityId ?? null,
        withholdingAccountId: c.withholdingAccountId ?? null,
        reportingClass: c.reportingClass,
        lineNo: i + 1,
      };
    });
  }

  /** Certification at VALIDATE/APPROVE/PUBLISH: every named account posts in this book's chart. */
  private async certify(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    policy: { codes: readonly TaxCodeRow[] }
  ): Promise<void> {
    const ids = policy.codes
      .flatMap((c) => [c.accountIdentityId, c.withholdingAccountId])
      .filter((x): x is string => !!x);
    for (const id of new Set(ids)) {
      const ref = await this.tax.accountIdentity(h, tenantId, bookId, id);
      if (!ref || !ref.isPostingCapable) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED,
          `Account ${id} is not posting-capable in the book's accepted chart.`,
          { accountIdentityId: id }
        );
      }
    }
    // A taxable kind with a non-zero rate must name its posting account.
    for (const c of policy.codes) {
      if (c.kind === 'WITHHOLDING' && c.rate.greaterThan(ZERO) && !c.withholdingAccountId) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED, `Withholding code "${c.code}" lacks its account.`, {});
      }
      if ((c.kind === 'STANDARD' || c.kind === 'REDUCED') && c.rate.greaterThan(ZERO) && c.recoverable !== false && !c.accountIdentityId) {
        throw postingError(ACCOUNTING_POSTING_ERROR.TAX_CONFIGURATION_REQUIRED, `Tax code "${c.code}" lacks its posting account.`, {});
      }
    }
  }

  private async requirePolicy(h: AccountingTransactionHandle, tenantId: string, bookId: string, id: string) {
    const policy = await this.tax.findPolicy(h, tenantId, bookId, id);
    if (!policy) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TAX_NOT_FOUND, 'No tax policy with this id in scope.', { id });
    }
    return policy;
  }

  private assertStatus(actual: string, expected: readonly string[], action: string): void {
    if (!expected.includes(actual)) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TAX_STATE_INVALID,
        `Cannot ${action} a ${actual} tax policy.`,
        { status: actual }
      );
    }
  }

  private throwState(action: string, code: string): never {
    throw postingError(code as never, `The tax policy changed state during ${action}.`, {});
  }

  private parseDate(value: string, field: string): Date {
    const d = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TAX_INVALID, `${field} is not an ISO date.`, { field });
    }
    return d;
  }
}
