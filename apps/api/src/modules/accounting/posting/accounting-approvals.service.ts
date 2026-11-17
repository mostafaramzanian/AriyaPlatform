/**
 * WP-05 / `FL-022` — THE APPROVAL SURFACE: the ONE write path for `accounting_approval` rows that
 * the HTTP layer exposes. The posting writer deliberately NEVER calls `createApproval` (a writer
 * that records the consent it is about to honour authenticates nothing — WP-C); this service is
 * the other half of that boundary: the reviewer's own authenticated act records the row, and the
 * poster later references it by id.
 *
 * ADJUSTMENT CONSENT. The approver is THIS actor (`approverUserId = actor.userId`, from the
 * verified principal — never from the body). The preparer named in the body is the user who will
 * later post the adjustment; the writer re-checks `preparedByUserId = poster` under the same lock.
 * The row's own `CHECK` makes `prepared = approver` impossible; the service refuses it earlier so
 * the caller gets the typed 403 rather than a constraint error. The subject entry must exist and
 * be `POSTED` — consent over a non-ledger fact authorises nothing.
 */
import { Injectable } from '@nestjs/common';
import {
  AccountingTransactionHandle,
  AccountingUnitOfWork,
} from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import type { AccountingActor } from './accounting-posting.types';

/** The document subjects a four-eyes consent row may record (`13`, Phase 6 extended). */
export type ApprovalDocSubject =
  | 'AP_INVOICE'
  | 'AP_PAYMENT'
  | 'AR_INVOICE'
  | 'AR_RECEIPT'
  | 'TREASURY_PAYMENT'
  | 'TREASURY_RECEIPT'
  | 'TREASURY_TRANSFER'
  | 'TREASURY_RECONCILE'
  | 'TREASURY_PETTY'
  | 'TAX_POLICY'
  | 'FA_EVENT'
  | 'FA_DEPRECIATION_RUN'
  | 'INV_POLICY'
  | 'INV_VALUATION_RUN'
  | 'LANDED_COST_POLICY'
  | 'LANDED_COST_DOCUMENT'
  | 'COST_ALLOCATION_POLICY'
  | 'COST_ALLOCATION_RUN'
  | 'BUDGET_VERSION'
  | 'BUDGET_CONTROL_POLICY'
  | 'BUDGET_TRANSFER'
  | 'BUDGET_EXCEPTION';

@Injectable()
export class AccountingApprovalsService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  async recordAdjustmentApproval(
    actor: AccountingActor,
    bookId: string,
    subjectEntryId: string,
    preparedByUserId: string,
    reason: string | null
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (!preparedByUserId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.LINE_SHAPE_INVALID,
        'The approval must name the preparer who will post the adjustment.',
        {}
      );
    }
    if (preparedByUserId === a.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
        'The approver of an adjustment cannot be its own preparer.',
        {}
      );
    }
    return this.unitOfWork.run(async (h) => {
      const entry = await this.repository.findEntryForRead(
        h,
        a.tenantId,
        bookId,
        subjectEntryId
      );
      if (!entry || entry.status !== 'POSTED') {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.ENTRY_NOT_FOUND,
          'Adjustment approval requires a posted subject entry.',
          { entryId: subjectEntryId }
        );
      }
      const existing = await this.repository.findApprovalForSubject(h, a.tenantId, {
        subjectType: 'ADJUSTMENT',
        subjectId: subjectEntryId,
      });
      return this.repository.createApproval(h, a.tenantId, {
        tenantId: a.tenantId,
        bookId,
        subjectType: 'ADJUSTMENT',
        subjectId: subjectEntryId,
        seq: existing.length + 1,
        decision: 'APPROVED',
        preparedByUserId,
        approverUserId: a.userId,
        decidedAt: new Date(),
        reason,
      });
    });
  }

  /**
   * WP-05 STEP B — the persisted consent for AP source documents (`AP_INVOICE`,
   * `AP_PAYMENT`). Same contract as the adjustment consent: the approver is THIS
   * authenticated actor, the preparer is the document's creator, and the database's
   * own `IS DISTINCT FROM` check remains the backstop. The approval row is written
   * here — never by the posting path (G-WPC's allowlist covers this file by name).
   */
  async recordDocumentApproval(
    actor: AccountingActor,
    bookId: string,
    subjectType: ApprovalDocSubject,
    subjectId: string,
    preparedByUserId: string,
    reason: string | null
  ): Promise<string> {
    const a = requireTenant(actor);
    assertBookScope(a, bookId);
    if (preparedByUserId === a.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.SELF_APPROVAL_FORBIDDEN,
        'The approver of a document cannot be its own creator.',
        { subjectType }
      );
    }
    return this.unitOfWork.run((h) =>
      this.recordDocumentApprovalWithin(h, a, bookId, subjectType, subjectId, preparedByUserId, reason)
    );
  }

  /**
   * The same consent, written INSIDE a caller's transaction — the approving service
   * uses this so the document's state transition and the approval row commit or fail
   * as one fact, never as two.
   */
  async recordDocumentApprovalWithin(
    h: AccountingTransactionHandle,
    actor: AccountingActor,
    bookId: string,
    subjectType: ApprovalDocSubject,
    subjectId: string,
    preparedByUserId: string,
    reason: string | null
  ): Promise<string> {
    const a = requireTenant(actor);
    const existing = await this.repository.findApprovalForSubject(h, a.tenantId, {
      subjectType,
      subjectId,
    });
    return this.repository.createApproval(h, a.tenantId, {
      tenantId: a.tenantId,
      bookId,
      subjectType,
      subjectId,
      seq: existing.length + 1,
      decision: 'APPROVED',
      preparedByUserId,
      approverUserId: a.userId,
      decidedAt: new Date(),
      reason,
    });
  }
}
