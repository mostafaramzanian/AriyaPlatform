/**
 * PHASE 6 — TREASURY BANK SIDE: cheque lifecycle, statement import,
 * reconciliation, petty cash (A12–A14, INV-37…41).
 *
 * Cheque events are APPEND-ONLY (INV-37): a transition never edits an existing
 * event row and a returned cheque posts a COMPENSATING journal — the original
 * document and entry are never rewritten (INV-38). Statement rows deduplicate
 * on a stable key; a reconciliation cannot be approved while any row is still
 * UNMATCHED and unclassified (INV-40); differences post as ordinary journals
 * through the writer (INV-41).
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingUnitOfWork, AccountingTransactionHandle } from '../database/accounting-transaction';
import { AccountingApRepository } from './accounting-ap.repository';
import { AccountingTreasuryRepository } from './accounting-treasury.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import { AccountingApprovalsService } from './accounting-approvals.service';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { ZERO } from './accounting-decimal';
import type { AccountingActor } from './accounting-posting.types';

const CHECK_TRANSITIONS: Record<string, readonly string[]> = {
  ISSUED: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['DEPOSITED', 'RETURNED'],
  DEPOSITED: ['CLEARED', 'RETURNED'],
};

const KEY = (kind: string, id: string, state: string): string =>
  `treasury:${kind}:${id}:${state}:v1`;

export interface StatementRowInput {
  readonly transactionDate: string;
  readonly valueDate?: string | null;
  readonly amount: string;
  readonly direction: 'DEBIT' | 'CREDIT';
  readonly reference?: string | null;
  readonly description?: string | null;
  readonly dedupKey: string;
}

@Injectable()
export class AccountingTreasuryBankService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly treasury: AccountingTreasuryRepository,
    private readonly ap: AccountingApRepository,
    private readonly writer: AccountingPostingWriter,
    private readonly approvals: AccountingApprovalsService
  ) {}

  // ============================================================== cheques

  async registerCheck(
    actor: AccountingActor,
    bookId: string,
    input: {
      treasuryAccountId: string;
      direction: 'ISSUED' | 'RECEIVED';
      series?: string | null;
      number: string;
      beneficiary: string;
      amount: string;
      currency: string;
      issueDate: string;
      dueDate?: string | null;
      checkRequestId?: string | null;
    }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TREASURY_INVALID, 'Amount must be positive.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const account = await this.requireActiveBank(h, a.tenantId, bookId, input.treasuryAccountId);
      if (account.currency !== input.currency) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'Cheque currency must match the account currency (INV-39).',
          {}
        );
      }
      const checkId = await this.treasury.createCheck(h, a.tenantId, {
        bookId,
        treasuryAccountId: account.id,
        direction: input.direction,
        series: input.series ?? null,
        number: input.number,
        beneficiary: input.beneficiary,
        amount,
        currency: input.currency,
        issueDate: new Date(input.issueDate),
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        status: 'ISSUED',
        checkRequestId: input.checkRequestId ?? null,
        createdBy: a.userId,
      });
      await this.treasury.appendCheckEvent(h, a.tenantId, {
        bookId,
        checkId,
        sequence: 1,
        status: 'ISSUED',
        actorUserId: a.userId,
        idempotencyKey: KEY('check', checkId, 'ISSUED'),
      });
      return checkId;
    });
  }

  async transitionCheck(
    actor: AccountingActor,
    bookId: string,
    checkId: string,
    toStatus: 'DELIVERED' | 'DEPOSITED' | 'CLEARED' | 'RETURNED' | 'CANCELLED',
    note: string | null,
    contraAccountIdentityId?: string | null
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    // tx-1 — validate transition, claim the append slot.
    const settled = await this.unitOfWork.run(async (h) => {
      const check = await this.treasury.lockCheck(h, a.tenantId, bookId, checkId);
      if (!check) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
          'No cheque with this id exists in scope.',
          { checkId }
        );
      }
      const allowed = CHECK_TRANSITIONS[check.status] ?? [];
      if (!allowed.includes(toStatus)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_CHECK_TRANSITION_INVALID,
          `A ${check.status} cheque cannot move to ${toStatus}.`,
          { checkId }
        );
      }
      const key = KEY('check', checkId, toStatus);
      const sequence = (await this.treasury.checkSequence(h, checkId)) + 1;
      let contra: string | null = null;
      let journalId: string | null = null;
      if (toStatus === 'RETURNED') {
        // INV-38 — the compensating journal needs a liability/contra account in this book's chart.
        if (!contraAccountIdentityId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'A returned cheque requires the cheque-payable/contra account for compensation.',
            {}
          );
        }
        const ref = await this.treasury.accountIdentity(h, a.tenantId, bookId, contraAccountIdentityId);
        if (!ref || !ref.isPostingCapable) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'The contra account must be posting-capable in this book’s chart.',
            {}
          );
        }
        contra = contraAccountIdentityId;
        const account = await this.treasury.findAccount(h, a.tenantId, bookId, check.treasuryAccountId);
        const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, 'BANK');
        if (!journal) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
            'This book has no BANK register.',
            {}
          );
        }
        journalId = journal.id;
        // Re-validate the account is usable even if deactivated post-issue? A returned
        // cheque must still compensate — the account record itself is required only for GL.
        if (!account) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
            'The cheque’s treasury account no longer exists.',
            {}
          );
        }
      }
      return { check, key, sequence, contra, journalId } as const;
    });

    const { check, key, sequence, contra, journalId } = settled;
    let journalEntryId: string | null = null;

    if (toStatus === 'RETURNED' && contra && journalId) {
      const account = await this.unitOfWork.run((h) =>
        this.treasury.findAccount(h, a.tenantId, bookId, check.treasuryAccountId)
      );
      const amount = check.amount.toFixed();
      const issued = check.direction === 'ISSUED';
      try {
        const outcome = await this.writer.post({
          actor: a,
          bookId,
          businessDate: new Date(),
          idempotencyKey: key,
          entry: {
            kind: 'new',
            journalId,
            entryType: 'ADJUSTMENT',
            createdByUserId: a.userId,
            description: `Returned cheque ${check.number} (compensation)`,
            sourceContext: 'TREASURY',
            sourceType: 'TREASURY_CHECK_RETURN',
            sourceId: checkId,
            sourceState: 'RETURNED',
            ruleVersion: 'treasury-check-return-v1',
          },
          lines: issued
            ? [
                { accountIdentityId: (account as { glAccountIdentityId: string }).glAccountIdentityId, debit: amount, credit: '0', lineNo: 1 },
                { accountIdentityId: contra, debit: '0', credit: amount, lineNo: 2 },
              ]
            : [
                { accountIdentityId: contra, debit: amount, credit: '0', lineNo: 1 },
                { accountIdentityId: (account as { glAccountIdentityId: string }).glAccountIdentityId, debit: '0', credit: amount, lineNo: 2 },
              ],
        });
        journalEntryId = outcome.entryId;
      } catch (error) {
        if (!isAccountingPostingError(error)) throw error;
        throw error; // business refusal surfaces; event append did not yet commit
      }
    }

    // tx-2 — status flip + append-only event, one commit.
    await this.unitOfWork.run(async (h) => {
      const ok = await this.treasury.transitionCheck(
        h, a.tenantId, bookId, checkId, Object.keys(CHECK_TRANSITIONS).filter((s) =>
          (CHECK_TRANSITIONS[s] ?? []).includes(toStatus)
        ), toStatus
      );
      if (!ok) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_CHECK_TRANSITION_INVALID,
          'The cheque changed state concurrently; transition refused.',
          { checkId }
        );
      }
      await this.treasury.appendCheckEvent(h, a.tenantId, {
        bookId,
        checkId,
        sequence,
        status: toStatus,
        actorUserId: a.userId,
        note: note ?? null,
        journalEntryId,
        idempotencyKey: key,
      });
    });
  }

  async listChecks(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listChecks(h, a.tenantId, bookId));
  }

  private async requireActiveBank(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    const account = await this.treasury.findAccount(h, tenantId, bookId, id);
    if (!account || account.status !== 'ACTIVE') {
      throw postingError(
        account ? ACCOUNTING_POSTING_ERROR.TREASURY_ACCOUNT_INACTIVE : ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        account ? 'This treasury account is inactive.' : 'No treasury account with this id exists in scope.',
        { id }
      );
    }
    if (account.kind !== 'BANK') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
        'Cheques may only be registered against a BANK account.',
        {}
      );
    }
    return account;
  }

  // ============================================================== statements

  async importStatement(
    actor: AccountingActor,
    bookId: string,
    input: {
      treasuryAccountId: string;
      periodStart: string;
      periodEnd: string;
      openingBalance: string;
      closingBalance: string;
      formatVersion: string;
      fileName?: string | null;
      rows: readonly StatementRowInput[];
    }
  ): Promise<{ statementId: string; accepted: number; rejected: { rowNo: number; reason: string }[] }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, input.treasuryAccountId);
      if (!account || account.status !== 'ACTIVE' || account.kind !== 'BANK') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'Statements import only into an active BANK account in scope.',
          {}
        );
      }
      const statementId = await this.treasury.createStatement(h, a.tenantId, {
        bookId,
        treasuryAccountId: account.id,
        periodStart: new Date(input.periodStart),
        periodEnd: new Date(input.periodEnd),
        openingBalance: new Prisma.Decimal(input.openingBalance),
        closingBalance: new Prisma.Decimal(input.closingBalance),
        formatVersion: input.formatVersion,
        fileName: input.fileName ?? null,
        importedBy: a.userId,
      });
      const rejected: { rowNo: number; reason: string }[] = [];
      let accepted = 0;
      for (const [index, row] of input.rows.entries()) {
        const rowNo = index + 1;
        const amount = Number.isNaN(Number(row.amount)) ? null : new Prisma.Decimal(row.amount);
        if (!amount || amount.comparedTo(ZERO) <= 0 || !['DEBIT', 'CREDIT'].includes(row.direction) || !row.dedupKey) {
          rejected.push({ rowNo, reason: 'INVALID_ROW' });
          continue;
        }
        try {
          await this.treasury.createStatementLine(h, a.tenantId, {
            bookId,
            statementId,
            treasuryAccountId: account.id,
            rowNo,
            transactionDate: new Date(row.transactionDate),
            valueDate: row.valueDate ? new Date(row.valueDate) : null,
            amount,
            direction: row.direction,
            reference: row.reference ?? null,
            description: row.description ?? null,
            dedupKey: row.dedupKey,
          });
          accepted += 1;
        } catch (error) {
          if (isAccountingPostingError(error) && error.code === ACCOUNTING_POSTING_ERROR.TREASURY_STATEMENT_DUPLICATE) {
            rejected.push({ rowNo, reason: 'DUPLICATE_DEDUP_KEY' });
          } else {
            rejected.push({ rowNo, reason: 'WRITE_FAILED' });
          }
        }
      }
      return { statementId, accepted, rejected };
    });
  }

  async listStatements(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listStatements(h, a.tenantId, bookId));
  }

  async getStatement(actor: AccountingActor, bookId: string, id: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.findStatement(h, a.tenantId, bookId, id));
  }

  // ============================================================== reconciliation

  async createReconciliation(
    actor: AccountingActor,
    bookId: string,
    input: { treasuryAccountId: string; statementId: string }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, input.treasuryAccountId);
      const statement = await this.treasury.findStatement(h, a.tenantId, bookId, input.statementId);
      if (!account || !statement || statement.treasuryAccountId !== account.id) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
          'The account/statement pair does not exist in scope.',
          {}
        );
      }
      return this.treasury.createReconciliation(h, a.tenantId, {
        bookId,
        treasuryAccountId: account.id,
        statementId: statement.id,
        bankStatementBalance: statement.closingBalance,
        glBalance: await this.treasury.glBalance(h, a.tenantId, bookId, account.glAccountIdentityId),
        outstandingPayments: ZERO,
        depositsInTransit: ZERO,
        classifiedDifferences: ZERO,
        computedDifference: ZERO,
        createdBy: a.userId,
      });
    });
  }

  async listReconciliations(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listReconciliations(h, a.tenantId, bookId));
  }

  /**
   * Automatic exact matching — P6.1 hardened to one-to-one unambiguous pairs only.
   *
   * A statement row auto-matches a posted GL line iff BOTH hold:
   *   - the row has exactly ONE eligible GL candidate (signed amount equal, ±5 days); and
   *   - that GL line is the candidate of exactly ONE unmatched row in this statement.
   * Anything ambiguous stays UNMATCHED for a human — never an arbitrary pick.
   * The reconciliation row is locked FOR UPDATE so concurrent auto-match calls
   * (or a racing manual match) serialize; each pair is claimed atomically with a
   * guarded UNMATCHED→MATCHED update.
   */
  async autoMatch(actor: AccountingActor, bookId: string, reconciliationId: string): Promise<{ matched: number }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, recon.treasuryAccountId);
      const unmatched = (await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId, 'UNMATCHED'))
        .slice()
        .sort((x, y) => x.rowNo - y.rowNo);
      const ledger = await this.treasury.ledgerLines(h, a.tenantId, bookId, (account as { glAccountIdentityId: string }).glAccountIdentityId);
      const taken = new Set(
        (await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId, 'MATCHED')).map(
          (l) => l.matchedJournalLineId
        )
      );
      // Demand map: for every GL line, how many unmatched rows name it as a candidate.
      const eligibility = new Map<string, string[]>();
      const glDemand = new Map<string, number>();
      for (const line of unmatched) {
        // Bank DEBIT = money out = GL credit; bank CREDIT = GL debit.
        const signed = line.direction === 'CREDIT' ? line.amount : line.amount.negated();
        const candidates = ledger
          .filter((g) => {
            if (taken.has(g.id)) return false;
            const gSigned = g.debit.minus(g.credit);
            if (!gSigned.equals(signed)) return false;
            const days = Math.abs(g.businessDate.getTime() - line.transactionDate.getTime()) / 86400000;
            return days <= 5;
          })
          .map((g) => g.id);
        eligibility.set(line.id, candidates);
        for (const g of candidates) glDemand.set(g, (glDemand.get(g) ?? 0) + 1);
      }
      let matched = 0;
      for (const line of unmatched) {
        const candidates = eligibility.get(line.id) ?? [];
        if (candidates.length !== 1) continue; // 0 → no match; >1 → ambiguous GL side
        const glId = candidates[0];
        if (glDemand.get(glId) !== 1) continue; // several rows want this GL line → ambiguous
        if (await this.treasury.claimLineMatch(h, a.tenantId, bookId, line.id, glId)) {
          taken.add(glId);
          matched += 1;
        }
      }
      return { matched };
    });
  }

  async manualMatch(
    actor: AccountingActor,
    bookId: string,
    reconciliationId: string,
    lineId: string,
    journalLineId: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, recon.treasuryAccountId);
      const lines = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId);
      const line = lines.find((l) => l.id === lineId);
      if (!line || line.state !== 'UNMATCHED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'Only an unmatched statement row may be manually matched.',
          {}
        );
      }
      const ledger = await this.treasury.ledgerLines(h, a.tenantId, bookId, (account as { glAccountIdentityId: string }).glAccountIdentityId);
      const target = ledger.find((g) => g.id === journalLineId);
      const signed = line.direction === 'CREDIT' ? line.amount : line.amount.negated();
      if (!target || !target.debit.minus(target.credit).equals(signed)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'The chosen journal line does not carry the same signed amount.',
          {}
        );
      }
      if (lines.some((l) => l.matchedJournalLineId === journalLineId && l.id !== lineId)) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'This journal line is already matched to another statement row.',
          {}
        );
      }
      // Atomic guarded claim — the row must still be UNMATCHED at write time.
      const claimed = await this.treasury.claimLineMatch(h, a.tenantId, bookId, lineId, journalLineId);
      if (!claimed) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'The statement row was resolved concurrently.',
          {}
        );
      }
    });
  }

  async unmatch(
    actor: AccountingActor,
    bookId: string,
    reconciliationId: string,
    lineId: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      await this.treasury.updateStatementLine(h, a.tenantId, bookId, lineId, {
        state: 'UNMATCHED',
        matchedJournalLineId: null,
      });
    });
  }

  /**
   * Classify an unmatched row (INV-40): TIMING / BANK_ERROR / OTHER carry no journal;
   * FEE / INTEREST post a compensating journal through the writer (INV-41).
   */
  async classifyLine(
    actor: AccountingActor,
    bookId: string,
    reconciliationId: string,
    lineId: string,
    input: {
      classification: 'TIMING' | 'BANK_ERROR' | 'FEE' | 'INTEREST' | 'OTHER';
      reason: string;
      contraAccountIdentityId?: string | null;
    }
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const monetary = input.classification === 'FEE' || input.classification === 'INTEREST';
    const settled = await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, recon.treasuryAccountId);
      const lines = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId);
      const line = lines.find((l) => l.id === lineId);
      if (!line || line.state !== 'UNMATCHED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'Only an unmatched statement row may be classified.',
          {}
        );
      }
      let journalId: string | null = null;
      if (monetary) {
        if (!input.contraAccountIdentityId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'A monetary classification requires its expense/income account.',
            {}
          );
        }
        const ref = await this.treasury.accountIdentity(h, a.tenantId, bookId, input.contraAccountIdentityId);
        if (!ref || !ref.isPostingCapable) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'The classification account must be posting-capable.',
            {}
          );
        }
        const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, 'BANK');
        if (!journal) {
          throw postingError(ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND, 'No BANK register.', {});
        }
        journalId = journal.id;
      }
      return { recon, account, line, journalId } as const;
    });

    const { account, line, journalId } = settled;
    let journalEntryId: string | null = null;
    if (monetary && journalId) {
      const gl = (account as { glAccountIdentityId: string }).glAccountIdentityId;
      const amount = line.amount.toFixed();
      // FEE posts Dr fee / Cr bank (bank DEBIT row); INTEREST posts Dr bank / Cr interest (bank CREDIT row).
      const lines =
        input.classification === 'FEE'
          ? [
              { accountIdentityId: input.contraAccountIdentityId as string, debit: amount, credit: '0', lineNo: 1 },
              { accountIdentityId: gl, debit: '0', credit: amount, lineNo: 2 },
            ]
          : [
              { accountIdentityId: gl, debit: amount, credit: '0', lineNo: 1 },
              { accountIdentityId: input.contraAccountIdentityId as string, debit: '0', credit: amount, lineNo: 2 },
            ];
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: new Date(line.transactionDate),
        idempotencyKey: KEY('recon-line', lineId, input.classification),
        entry: {
          kind: 'new',
          journalId,
          entryType: 'ADJUSTMENT',
          createdByUserId: a.userId,
          description: `Bank ${input.classification.toLowerCase()} ${line.reference ?? lineId}`,
          sourceContext: 'TREASURY',
          sourceType: 'TREASURY_RECONCILE_ADJUSTMENT',
          sourceId: lineId,
          sourceState: input.classification,
          ruleVersion: 'treasury-reconcile-v1',
        },
        lines,
      });
      journalEntryId = outcome.entryId;
    }
    await this.unitOfWork.run((h) =>
      this.treasury.updateStatementLine(h, a.tenantId, bookId, lineId, {
        state: 'CLASSIFIED',
        classification: input.classification,
        classifiedReason: input.reason,
        classifiedBy: a.userId,
        journalEntryId,
      })
    );
  }

  /** Reject a statement row outright, with a documented reason (INV-40 arm 3). */
  async rejectLine(
    actor: AccountingActor,
    bookId: string,
    reconciliationId: string,
    lineId: string,
    reason: string
  ): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      const lines = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId);
      const line = lines.find((l) => l.id === lineId);
      if (!line || line.state !== 'UNMATCHED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'Only an unmatched statement row may be rejected.',
          {}
        );
      }
      await this.treasury.updateStatementLine(h, a.tenantId, bookId, lineId, {
        state: 'REJECTED',
        classifiedReason: reason,
        classifiedBy: a.userId,
      });
    });
  }

  async submitReconciliation(actor: AccountingActor, bookId: string, reconciliationId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      const unresolved = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId, 'UNMATCHED');
      if (unresolved.length > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_RECONCILE_UNRESOLVED,
          `${unresolved.length} statement row(s) remain unmatched and unclassified (INV-40).`,
          { unresolved: unresolved.length }
        );
      }
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, recon.treasuryAccountId);
      const all = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId);
      const timing = (dir: string) =>
        all
          .filter((l) => l.state === 'CLASSIFIED' && l.classification === 'TIMING' && l.direction === dir)
          .reduce((t, l) => t.plus(l.amount), ZERO);
      const differences = all
        .filter((l) => l.state === 'CLASSIFIED' && l.classification !== 'TIMING')
        .reduce((t, l) => t.plus(l.direction === 'CREDIT' ? l.amount : l.amount.negated()), ZERO);
      const deposits = timing('CREDIT');
      const outstanding = timing('DEBIT');
      const glBalance = await this.treasury.glBalance(
        h, a.tenantId, bookId, (account as { glAccountIdentityId: string }).glAccountIdentityId
      );
      // adjustedBank = closing + depositsInTransit − outstandingPayments;
      // difference = adjustedBank − (glBalance + monetaryClassified)
      const statement = await this.treasury.findStatement(h, a.tenantId, bookId, recon.statementId);
      const closing = (statement as { closingBalance: Prisma.Decimal }).closingBalance;
      const computedDifference = closing.plus(deposits).minus(outstanding).minus(glBalance.plus(differences));
      const ok = await this.treasury.transitionReconciliation(h, a.tenantId, bookId, reconciliationId, ['OPEN', 'REJECTED'], {
        status: 'SUBMITTED',
        submittedBy: a.userId,
        bankStatementBalance: closing,
        glBalance,
        depositsInTransit: deposits,
        outstandingPayments: outstanding,
        classifiedDifferences: differences,
        computedDifference,
      });
      if (!ok) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'The reconciliation changed state concurrently.',
          {}
        );
      }
    });
  }

  async approveReconciliation(actor: AccountingActor, bookId: string, reconciliationId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const recon = await this.requireRecon(h, a.tenantId, bookId, reconciliationId);
      if (recon.status !== 'SUBMITTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          `A ${recon.status} reconciliation cannot be approved.`,
          {}
        );
      }
      if (recon.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a reconciliation cannot be its creator.',
          {}
        );
      }
      // INV-40 re-verified at approval: never trust that rows stayed resolved.
      const unresolved = await this.treasury.linesByState(h, a.tenantId, bookId, recon.statementId, 'UNMATCHED');
      if (unresolved.length > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_RECONCILE_UNRESOLVED,
          'Unmatched rows reappeared; approval refused (INV-40).',
          {}
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'TREASURY_RECONCILE', reconciliationId, recon.createdBy, null
      );
      const ok = await this.treasury.transitionReconciliation(h, a.tenantId, bookId, reconciliationId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
        approvedAt: new Date(),
      });
      if (!ok) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
          'The reconciliation changed state concurrently.',
          {}
        );
      }
    });
  }

  private async requireRecon(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    const recon = await this.treasury.findReconciliation(h, tenantId, bookId, id);
    if (!recon) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        'No reconciliation with this id exists in scope.',
        { id }
      );
    }
    // P6.1-final — every reconciliation mutator serializes on its row lock:
    // auto-match, manual match, unmatch, classify, reject, submit, approve.
    await this.treasury.lockReconciliation(h, tenantId, bookId, id);
    return recon;
  }

  // ============================================================== petty cash

  async createFund(
    actor: AccountingActor,
    bookId: string,
    input: { name: string; custodianUserId: string; treasuryAccountId: string; floatAmount: string }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run(async (h) => {
      const account = await this.treasury.findAccount(h, a.tenantId, bookId, input.treasuryAccountId);
      if (!account || account.kind !== 'CASH' || account.status !== 'ACTIVE') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
          'A petty fund requires an active CASH treasury account.',
          {}
        );
      }
      return this.treasury.createFund(h, a.tenantId, {
        bookId,
        name: input.name,
        custodianUserId: input.custodianUserId,
        treasuryAccountId: account.id,
        floatAmount: new Prisma.Decimal(input.floatAmount),
        createdBy: a.userId,
      });
    });
  }

  async listFunds(actor: AccountingActor, bookId: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listFunds(h, a.tenantId, bookId));
  }

  async createVoucher(
    actor: AccountingActor,
    bookId: string,
    input: {
      fundId: string;
      kind: 'EXPENSE' | 'REPLENISHMENT' | 'VARIANCE';
      description: string;
      amount: string;
      businessDate: string;
      accountIdentityId?: string | null;
      sourceAccountId?: string | null;
    }
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const amount = new Prisma.Decimal(input.amount);
    if (amount.comparedTo(ZERO) <= 0) {
      throw postingError(ACCOUNTING_POSTING_ERROR.TREASURY_INVALID, 'Amount must be positive.', {});
    }
    return this.unitOfWork.run(async (h) => {
      const fund = await this.requireActiveFund(h, a.tenantId, bookId, input.fundId);
      if (input.kind === 'EXPENSE' || input.kind === 'VARIANCE') {
        if (!input.accountIdentityId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            `${input.kind} vouchers require their debit account.`,
            {}
          );
        }
        const ref = await this.treasury.accountIdentity(h, a.tenantId, bookId, input.accountIdentityId);
        if (!ref || !ref.isPostingCapable) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'The voucher account must be posting-capable.',
            {}
          );
        }
      }
      if (input.kind === 'REPLENISHMENT') {
        if (!input.sourceAccountId) {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'A replenishment requires the source treasury account.',
            {}
          );
        }
        const source = await this.treasury.findAccount(h, a.tenantId, bookId, input.sourceAccountId);
        if (!source || source.status !== 'ACTIVE') {
          throw postingError(
            ACCOUNTING_POSTING_ERROR.TREASURY_INVALID,
            'The replenishment source must be an active treasury account in this book.',
            {}
          );
        }
      }
      return this.treasury.createVoucher(h, a.tenantId, {
        bookId,
        fundId: fund.id,
        kind: input.kind,
        description: input.description,
        amount,
        businessDate: new Date(input.businessDate),
        accountIdentityId: input.accountIdentityId ?? null,
        sourceAccountId: input.sourceAccountId ?? null,
        createdBy: a.userId,
      });
    });
  }

  async submitVoucher(actor: AccountingActor, bookId: string, voucherId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const voucher = await this.requireVoucher(h, a.tenantId, bookId, voucherId);
      if (voucher.status !== 'DRAFT') this.throwVoucherState();
      const ok = await this.treasury.transitionVoucher(h, a.tenantId, bookId, voucherId, ['DRAFT'], {
        status: 'SUBMITTED',
        submittedBy: a.userId,
      });
      if (!ok) this.throwVoucherState();
    });
  }

  async approveVoucher(actor: AccountingActor, bookId: string, voucherId: string): Promise<void> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    await this.unitOfWork.run(async (h) => {
      const voucher = await this.requireVoucher(h, a.tenantId, bookId, voucherId);
      if (voucher.status !== 'SUBMITTED') this.throwVoucherState();
      if (voucher.createdBy === a.userId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
          'The approver of a voucher cannot be its creator.',
          { voucherId }
        );
      }
      await this.approvals.recordDocumentApprovalWithin(
        h, a, bookId, 'TREASURY_PETTY', voucherId, voucher.createdBy, null
      );
      const ok = await this.treasury.transitionVoucher(h, a.tenantId, bookId, voucherId, ['SUBMITTED'], {
        status: 'APPROVED',
        approvedBy: a.userId,
      });
      if (!ok) this.throwVoucherState();
    });
  }

  async postVoucher(
    actor: AccountingActor,
    bookId: string,
    voucherId: string
  ): Promise<{ journalEntryId: string }> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    const key = KEY('petty', voucherId, 'posted');
    const settled = await this.unitOfWork.run(async (h) => {
      const voucher = await this.requireVoucher(h, a.tenantId, bookId, voucherId);
      if (voucher.status === 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.TREASURY_DUPLICATE_EXECUTION,
          'This voucher is already posted.',
          { voucherId }
        );
      }
      if (voucher.status !== 'APPROVED') this.throwVoucherState();
      const claimed = await this.treasury.transitionVoucher(h, a.tenantId, bookId, voucherId, ['APPROVED'], {
        idempotencyKey: key,
      });
      if (!claimed) this.throwVoucherState();
      const fund = await this.requireActiveFund(h, a.tenantId, bookId, voucher.fundId);
      const fundAccount = await this.treasury.findAccount(h, a.tenantId, bookId, fund.treasuryAccountId);
      const journal = await this.ap.findJournalByCode(h, a.tenantId, bookId, 'CASH');
      if (!journal) {
        throw postingError(ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND, 'No CASH register.', {});
      }
      let contraGl: string;
      if (voucher.kind === 'REPLENISHMENT') {
        const source = await this.treasury.findAccount(h, a.tenantId, bookId, voucher.sourceAccountId as string);
        contraGl = (source as { glAccountIdentityId: string }).glAccountIdentityId;
      } else {
        contraGl = voucher.accountIdentityId as string;
      }
      return { voucher, fund, fundAccount, contraGl, journalId: journal.id } as const;
    });

    const { voucher, fund, fundAccount, contraGl, journalId } = settled;
    const gl = (fundAccount as { glAccountIdentityId: string }).glAccountIdentityId;
    const amount = (voucher.amount as Prisma.Decimal).toFixed();
    const lines =
      voucher.kind === 'REPLENISHMENT'
        ? [
            { accountIdentityId: gl, debit: amount, credit: '0', lineNo: 1 },
            { accountIdentityId: contraGl, debit: '0', credit: amount, lineNo: 2 },
          ]
        : [
            { accountIdentityId: contraGl, debit: amount, credit: '0', lineNo: 1 },
            { accountIdentityId: gl, debit: '0', credit: amount, lineNo: 2 },
          ];
    try {
      const outcome = await this.writer.post({
        actor: a,
        bookId,
        businessDate: new Date(voucher.businessDate as unknown as string),
        idempotencyKey: key,
        entry: {
          kind: 'new',
          journalId,
          entryType: 'SYSTEM',
          createdByUserId: a.userId,
          description: `Petty ${voucher.kind} ${voucherId}`,
          sourceContext: 'TREASURY',
          sourceType: 'TREASURY_PETTY',
          sourceId: voucherId,
          sourceState: 'POSTED',
          ruleVersion: 'treasury-petty-v1',
        },
        lines,
      });
      await this.unitOfWork.run(async (h) => {
        const ok = await this.treasury.transitionVoucher(h, a.tenantId, bookId, voucherId, ['APPROVED'], {
          status: 'POSTED',
          postedBy: a.userId,
          journalEntryId: outcome.entryId,
        });
        if (!ok) this.throwVoucherState();
        if (voucher.kind === 'REPLENISHMENT') {
          await this.treasury.setFundFloat(
            h, a.tenantId, bookId, fund.id,
            (fund.floatAmount as Prisma.Decimal).plus(voucher.amount as Prisma.Decimal)
          );
        }
      });
      return { journalEntryId: outcome.entryId };
    } catch (error) {
      if (isAccountingPostingError(error)) {
        await this.unitOfWork.run((h) =>
          this.treasury.transitionVoucher(h, a.tenantId, bookId, voucherId, ['APPROVED'], {
            idempotencyKey: null,
          })
        );
      }
      throw error;
    }
  }

  async listVouchers(actor: AccountingActor, bookId: string, fundId?: string) {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return this.unitOfWork.run((h) => this.treasury.listVouchers(h, a.tenantId, bookId, fundId));
  }

  private async requireActiveFund(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    const fund = await this.treasury.findFund(h, tenantId, bookId, id);
    if (!fund || fund.status !== 'ACTIVE') {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        'No active petty fund with this id exists in scope.',
        { id }
      );
    }
    return fund;
  }

  private async requireVoucher(
    h: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    id: string
  ) {
    const voucher = await this.treasury.findVoucher(h, tenantId, bookId, id);
    if (!voucher) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TREASURY_NOT_FOUND,
        'No petty voucher with this id exists in scope.',
        { id }
      );
    }
    return voucher;
  }

  private throwVoucherState(): never {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.TREASURY_STATE_INVALID,
      'The voucher changed state concurrently; the action was refused.',
      {}
    );
  }
}
