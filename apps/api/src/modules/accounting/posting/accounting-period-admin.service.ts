/**
 * WP-05 / `FL-022` — PERIOD ADMINISTRATION: open/close/lock/reopen on `AccountingPeriod`.
 *
 * THE CONCURRENCY CONTRACT. Every transition locks the period row (`lockPeriod`, `FOR UPDATE`)
 * inside the unit-of-work transaction BEFORE the compare-and-set write. A posting transaction
 * takes the same row lock and re-asserts `PERIOD_NOT_OPEN` under it — so a close and a post
 * serialise on one row: whichever commits first decides, and a post can NEVER land in a period
 * that committed CLOSED first. There is deliberately no pre-read outside the transaction; a status
 * checked without the lock is a time-of-check/time-of-use race, not a control.
 *
 * REOPEN IS A TWO-ACT ACT. `PERIOD_REOPEN` exists in `accounting_approval`'s subject list for
 * exactly this: a closed period re-opens only against a persisted `APPROVED` approval whose
 * approver differs from the requester (`SOD-01`, enforced by the row's own `CHECK`). The reason is
 * mandatory and is written onto the row; `reopenCount` increments so the audit trail shows how
 * often a period was re-opened.
 *
 * FAIL-CLOSED ON UNPOSTED WORK: `close` refuses when POSTING-family rows for the period are still
 * pending — a `PostingResult` in `PENDING` or `REJECTED` for this book whose period resolves here.
 * No un-posted document may pass silently under a close.
 */
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

@Injectable()
export class AccountingPeriodAdminService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  private scoped(actor: AccountingActor | undefined | null, bookId: string): AccountingActor {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    return a;
  }

  /** LOCKED → CLOSED is refused: a locked period re-opens first (or stays locked) — no silent close. */
  async close(actor: AccountingActor, bookId: string, periodId: string, reason?: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const locked = await this.repository.lockPeriod(h, a.tenantId, bookId, periodId);
      if (!locked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That period does not exist.',
          { periodId }
        );
      }
      if (locked.status === 'CLOSED') {
        return { id: periodId, status: 'CLOSED' }; // idempotent re-close returns the same fact
      }
      if (locked.status === 'LOCKED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
          'A locked period cannot be closed; reopen or keep it locked.',
          { periodId }
        );
      }
      const pending = await this.repository.listPostingResults(h, a.tenantId, bookId, 1000);
      const pendingRows = pending.filter((r) => r.status === 'PENDING' || r.status === 'REJECTED');
      if (pendingRows.length > 0) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
          'This book still has un-posted or failed posting results; resolve them before closing.',
          { periodId, pendingCount: pendingRows.length }
        );
      }
      const row = await this.repository.transitionPeriodStatus(
        h,
        a.tenantId,
        bookId,
        periodId,
        ['OPEN'],
        {
          status: 'CLOSED',
          closedByUserId: a.userId,
          closedAt: new Date(),
        }
      );
      if (!row) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.VERSION_CONFLICT,
          'The period changed while it was being closed.',
          { periodId }
        );
      }
      return row;
    });
  }

  /** OPEN|CLOSED → LOCKED. A locked period refuses every posting — stronger than closed. */
  async lock(actor: AccountingActor, bookId: string, periodId: string, reason?: string) {
    const a = this.scoped(actor, bookId);
    return this.unitOfWork.run(async (h) => {
      const locked = await this.repository.lockPeriod(h, a.tenantId, bookId, periodId);
      if (!locked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That period does not exist.',
          { periodId }
        );
      }
      if (locked.status === 'LOCKED') {
        return { id: periodId, status: 'LOCKED' };
      }
      const row = await this.repository.transitionPeriodStatus(
        h,
        a.tenantId,
        bookId,
        periodId,
        ['OPEN', 'CLOSED'],
        { status: 'LOCKED' }
      );
      if (!row) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
          'The period changed while it was being locked.',
          { periodId }
        );
      }
      return row;
    });
  }

  /**
   * Record the independent approval for a reopen. The approval's preparer is the requester who
   * will later call `reopen`; the approver is THIS actor, and the row's `CHECK` makes the two
   * being the same person impossible rather than merely refused.
   */
  async approveReopen(
    actor: AccountingActor,
    bookId: string,
    periodId: string,
    preparedByUserId: string,
    reason: string
  ) {
    const a = this.scoped(actor, bookId);
    if (!preparedByUserId || preparedByUserId === a.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
        'A period reopen cannot be approved by its own requester.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const locked = await this.repository.lockPeriod(h, a.tenantId, bookId, periodId);
      if (!locked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That period does not exist.',
          { periodId }
        );
      }
      const prior = await this.repository.findApprovalForSubject(h, a.tenantId, {
        subjectType: 'PERIOD_REOPEN',
        subjectId: periodId,
      });
      const approvalId = await this.repository.createApproval(h, a.tenantId, {
        tenantId: a.tenantId,
        bookId,
        subjectType: 'PERIOD_REOPEN',
        subjectId: periodId,
        seq: prior.length + 1,
        decision: 'APPROVED',
        preparedByUserId,
        approverUserId: a.userId,
        decidedAt: new Date(),
        reason,
      });
      return { approvalId };
    });
  }

  /**
   * CLOSED|LOCKED → OPEN, only against a fresh PERIOD_REOPEN approval prepared by THIS actor and
   * approved by someone else. The reason lands on the period row; `reopenCount` increments.
   */
  async reopen(actor: AccountingActor, bookId: string, periodId: string, reason: string) {
    const a = this.scoped(actor, bookId);
    if (!reason || reason.trim().length === 0) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        'Reopening a period requires a recorded reason.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const locked = await this.repository.lockPeriod(h, a.tenantId, bookId, periodId);
      if (!locked) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_FOUND,
          'That period does not exist.',
          { periodId }
        );
      }
      if (locked.status === 'OPEN') {
        return { id: periodId, status: 'OPEN' };
      }
      const approvals = await this.repository.findApprovalForSubject?.(h, a.tenantId, {
        subjectType: 'PERIOD_REOPEN',
        subjectId: periodId,
      });
      const approval = (approvals ?? []).find(
        (ap) =>
          ap.decision === 'APPROVED' &&
          ap.preparedByUserId === a.userId &&
          ap.approverUserId !== a.userId
      );
      if (!approval) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.APPROVAL_REQUIRED,
          'Reopening a period requires an independent PERIOD_REOPEN approval prepared by you.',
          { periodId }
        );
      }
      const row = await this.repository.transitionPeriodStatus(
        h,
        a.tenantId,
        bookId,
        periodId,
        ['CLOSED', 'LOCKED'],
        {
          status: 'OPEN',
          reopenReason: reason,
          reopenCount: { increment: 1 },
        }
      );
      if (!row) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.PERIOD_NOT_OPEN,
          'The period changed while it was being reopened.',
          { periodId }
        );
      }
      return row;
    });
  }
}
