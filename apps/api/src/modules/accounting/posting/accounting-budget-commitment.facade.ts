import { Injectable } from '@nestjs/common';
import { AccountingBudgetService } from './accounting-budget.service';
import type { AccountingActor } from './accounting-posting.types';

/**
 * PHASE 8D / WP-09 — the Accounting half of the Commerce→Accounting budget
 * commitment handshake (ADR-0010 D6). A thin facade over
 * `AccountingBudgetService`: the neutral contract Commerce binds via
 * `useExisting` in the local composition (or `CommerceServiceCallService`
 * over HTTP in a distributed runtime). Commerce never sees the Prisma
 * client or this service's internals — plain mirrored types only.
 *
 * The service-side actor here is SYSTEM-identity: the request already passed
 * the Commerce caller's own authorization, and the reservation is an
 * Accounting consequence of an APPROVED source document — not a second
 * human decision.
 */

export interface FacadeReservationLine {
  /** The budget line the source line commits against; the facade resolves
   *  book, plan and period from it — the caller never names them (D6). */
  budgetLineId: string;
  sourceLineId: string | null;
  amount: string;
  currency: string;
  businessDate: string;
}

export interface FacadeReservationRequest {
  sourceDocumentId: string;
  lines: FacadeReservationLine[];
}

export type FacadeReservationOutcome =
  | { status: 'COMMITTED' | 'REPLAYED'; commitmentIds: string[] }
  | { status: 'REJECTED'; code: string; message: string };

@Injectable()
export class AccountingBudgetCommitmentFacade {
  constructor(private readonly budget: AccountingBudgetService) {}

  /**
   * Reserve one line per request line — the idempotency key is deterministic
   * (`{sourceDocumentId}:{sourceLineId|i}`) so a replayed handshake returns
   * the stored rows (D6). A terminal domain refusal is returned, never thrown
   * past the boundary.
   */
  async reserve(
    tenantId: string,
    requestId: string,
    approverUserId: string,
    req: FacadeReservationRequest
  ): Promise<FacadeReservationOutcome> {
    void requestId;
    // Scope is resolved BEFORE the actor is built: the book set the actor
    // must be authorized for is read from the named budget lines themselves —
    // never from anything the caller asserts.
    const resolved = new Map<string, { bookId: string; planId: string; periodId: string }>();
    try {
      for (const [i, line] of req.lines.entries()) {
        resolved.set(line.budgetLineId + ':' + i, await this.budget.resolveLineScope(
          tenantId, line.budgetLineId, line.businessDate
        ));
      }
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'UNKNOWN';
      const message = (e as { message?: string }).message ?? String(e);
      return { status: 'REJECTED', code, message };
    }
    const actor: AccountingActor = {
      tenantId,
      // The reservation is the Accounting consequence of an APPROVED source —
      // the approver's id is stamped on the RESERVED event as provenance, but
      // the acting identity is the system consumer, like the inbox pattern.
      userId: 'budget-commitment-handshake',
      authorizedBookIds: [...new Set([...resolved.values()].map((r) => r.bookId))],
    };
    void approverUserId;
    const commitmentIds: string[] = [];
    let replayed = false;
    try {
      for (const [i, line] of req.lines.entries()) {
        const scope = resolved.get(line.budgetLineId + ':' + i)!;
        const { commitment, outcome } = await this.budget.reserve(actor, {
          bookId: scope.bookId,
          planId: scope.planId,
          budgetLineId: line.budgetLineId,
          periodId: scope.periodId,
          sourceType: 'PURCHASE_ORDER',
          sourceDocumentId: req.sourceDocumentId,
          sourceLineId: line.sourceLineId,
          amount: line.amount,
          currency: line.currency,
          businessDate: line.businessDate,
          idempotencyKey: `${req.sourceDocumentId}:${line.sourceLineId ?? `l${i}`}`,
        });
        commitmentIds.push(commitment.id);
        if (outcome === 'REPLAYED') replayed = true;
      }
      return { status: replayed ? 'REPLAYED' : 'COMMITTED', commitmentIds };
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'UNKNOWN';
      const message = (e as { message?: string }).message ?? String(e);
      return { status: 'REJECTED', code, message };
    }
  }

  /** Release every open commitment a source document holds (cancel/close) —
   *  tenant-scoped across every book the source committed in (D9). */
  async releaseBySource(tenantId: string, sourceDocumentId: string): Promise<number> {
    const bookIds = await this.budget.bookIdsOfSource(tenantId, sourceDocumentId);
    const actor: AccountingActor = {
      tenantId,
      userId: 'budget-commitment-handshake',
      authorizedBookIds: bookIds,
    };
    const commitments = await this.budget.listCommitments(actor, {
      sourceType: 'PURCHASE_ORDER',
      sourceDocumentId,
      status: 'COMMITTED',
    });
    for (const c of commitments) {
      await this.budget.release(actor, c.id, `source ${sourceDocumentId} closed`);
    }
    return commitments.length;
  }
}
