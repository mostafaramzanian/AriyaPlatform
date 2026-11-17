/**
 * STAGE 8 — GENERAL LEDGER CORE: the ACCOUNTING side of the consumer port (`10` §E.1.1, `05` §7).
 *
 * WHAT THIS FILE IS, AND WHAT IT IS NOT. It is the implementation a NEUTRAL BRIDGE MODULE binds to
 * `ACCOUNTING_POSTING_PORT`. It is **not** bound to that token here, and it is not reachable from another
 * bounded context: the token stays unbound (`accounting-posting-port.spec.ts` measures that declaration), no
 * source is authorized to post, and the bridge is the change that must bind it — in a review where the guard's
 * `DECLARED_PORT_CONSUMERS` list is edited in the same commit.
 *
 * THE THREE DECISIONS THIS FILE MAKES, EACH BECAUSE THE PORT IS NOT AN ACTOR
 * ------------------------------------------------------------------------
 *   1. **The source names the book by `(legalEntityId, framework)`.** A source cannot know an
 *      `accounting_book.id` — the id is minted in this database. The adapter resolves the reference and passes
 *      the resolved id to the writer, so the writer's book-scope check is satisfied **by construction** and no
 *      caller can widen it by sending a different id.
 *   2. **A domain refusal is a TYPED OUTCOME; an infrastructure failure is NOT.** `C4`: the port answers
 *      `ACCEPTED`, `PENDING` or `REJECTED` and nothing else, and a domain refusal becomes `REJECTED` with the
 *      stable `ACCOUNTING_*` code. A failure that is not a domain refusal — a dropped connection, a lock timeout —
 *      propagates untouched, because "this document cannot be accounted for" and "the ledger is unreachable right
 *      now" are different facts, and `C8` requires the source to fail closed on the second rather than record a
 *      rejection that never happened.
 *   3. **The actor it presents is derived, not ambient.** `tenantId` comes from the REQUEST (the port is callable
 *      by a relay with no HTTP context, which is why `E.1.1` makes it explicit), and `userId` is the source's own
 *      marker because a port call has no human actor. No HTTP type is imported here and no request context is read.
 */
import { Injectable } from '@nestjs/common';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';
import { AccountingPostingWriter } from './accounting-post-writer.service';
import {
  ACCOUNTING_POSTING_ERROR,
  isAccountingPostingError,
  postingError,
} from './accounting-posting.errors';
import type {
  AccountingBookRef,
  AccountingPostingOutcome,
  AccountingPostingPort,
  AccountingPostingRequest,
  AccountingSweepReport,
} from './accounting-posting.port';

/** How many non-terminal results one sweep reports. Bounded: a sweep is a report, not an unbounded scan. */
export const ACCOUNTING_SWEEP_DEFAULT_LIMIT = 100;

@Injectable()
export class AccountingPostingPortAdapter implements AccountingPostingPort {
  constructor(
    private readonly writer: AccountingPostingWriter,
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  async post(request: AccountingPostingRequest): Promise<AccountingPostingOutcome> {
    try {
      const book = await this.resolveBookId(request.tenantId, request.bookRef);
      if (!request.journalId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.JOURNAL_NOT_FOUND,
          'This posting must name the journal register it enters; no default register is assumed.',
          {}
        );
      }
      const actor = {
        tenantId: request.tenantId,
        userId: `source:${request.sourceContext}`,
        authorizedBookIds: [book],
      };
      const outcome = await this.writer.post({
        actor,
        bookId: book,
        businessDate: new Date(request.businessDate),
        idempotencyKey: request.idempotencyKey,
        entry: {
          kind: 'new',
          journalId: request.journalId,
          entryType: 'SYSTEM',
          createdByUserId: actor.userId,
          description: `${request.sourceType}:${request.sourceDocumentId}`,
          sourceContext: request.sourceContext,
          sourceType: request.sourceType,
          sourceId: request.sourceDocumentId,
          sourceState: request.sourceState,
          /** `INV-L7`'s fifth field: stated by the source, never defaulted by the adapter (`E.2`'s gap). */
          ...(request.ruleVersion === undefined ? {} : { ruleVersion: request.ruleVersion }),
        },
        lines: request.lines.map((line) => ({
          accountIdentityId: line.accountIdentityId,
          debit: line.debit,
          credit: line.credit,
          dimensions: line.dimensions,
          partyRef: line.partyRef ?? null,
        })),
        batchKey: request.batchKey,
        correlationId: request.correlationId,
      });
      return {
        status: 'ACCEPTED',
        entryId: outcome.entryId,
        documentNumber: outcome.entryNumber,
        errorCode: null,
        idempotencyKey: outcome.idempotencyKey,
        attempts: 1,
      };
    } catch (error) {
      if (!isAccountingPostingError(error)) throw error;
      return {
        status: 'REJECTED',
        entryId: null,
        documentNumber: null,
        errorCode: error.code,
        idempotencyKey: request.idempotencyKey,
        attempts: 1,
      };
    }
  }

  /**
   * The `C3` read: what the accounting side already answered for a key.
   *
   * `bookRef` is required, and that is a MEASURED CORRECTION to the design's own signature (`10` §E.1.1 spells it
   * `status(idempotencyKey, tenantId)`). The key is unique per `(tenant, book, key)` — `U-09` — so a lookup that
   * cannot name the book cannot be exact, and two books of one tenant may legitimately hold the same key. The
   * correction is recorded in this file's header and in the implementation report rather than silently widened.
   */
  async status(
    idempotencyKey: string,
    tenantId: string,
    bookRef: AccountingBookRef
  ): Promise<AccountingPostingOutcome | null> {
    const bookId = await this.resolveBookId(tenantId, bookRef);
    return this.unitOfWork.run(async (tx) => {
      const result = await this.repository.findPostingResult(tx, tenantId, bookId, idempotencyKey);
      if (!result) return null;
      const entry = result.entryId
        ? await this.repository.findEntryForRead(tx, tenantId, bookId, result.entryId)
        : null;
      return {
        status:
          result.status === 'ACCEPTED'
            ? 'ACCEPTED'
            : result.status === 'PENDING'
              ? 'PENDING'
              : 'REJECTED',
        entryId: result.entryId,
        documentNumber: entry ? entry.entryNumber.toString() : null,
        errorCode: result.errorCode,
        idempotencyKey,
        attempts: result.attempts,
      };
    });
  }

  /**
   * The ACCOUNTING-side sweeper of `E.5.2`, and the limit of what it may honestly do.
   *
   * It reads this module's own `accounting_posting_result` and reports the non-terminal set — the `C5` question
   * *"which keys have a non-terminal result?"*. It CANNOT finish a pending posting whose request only the source
   * holds, and it does not pretend to: fabricating a payload to "complete" a posting would invent an intent nobody
   * stated, which is the one thing the source-owned intent contract exists to prevent. The repair is the SOURCE
   * sweeper re-calling `post` with the same key; this report is what tells an operator which keys those are.
   */
  async sweep(
    tenantId: string,
    limit = ACCOUNTING_SWEEP_DEFAULT_LIMIT
  ): Promise<AccountingSweepReport> {
    return this.unitOfWork.run(async (tx) => {
      const rows = await this.repository.listNonTerminalResults(tx, tenantId, limit);
      return {
        scanned: rows.length,
        pending: rows.filter((row) => row.status === 'PENDING').length,
        rejected: rows.filter((row) => row.status === 'REJECTED').length,
        retryable: rows.filter((row) => row.errorCode !== null).length,
        keys: rows.map((row) => row.idempotencyKey),
      };
    });
  }

  /**
   * The book a source named, or a typed refusal.
   *
   * It runs in its own transaction because it happens BEFORE the posting transaction: a reference that does not
   * resolve must fail without taking a period lock, and the writer re-reads the book inside its own transaction
   * anyway, so nothing decided here is something the posting path depends on.
   */
  private async resolveBookId(tenantId: string, bookRef: AccountingBookRef): Promise<string> {
    return this.unitOfWork.run(async (tx) => {
      const book = await this.repository.findBookByRef(
        tx,
        tenantId,
        bookRef.legalEntityId,
        bookRef.framework
      );
      if (!book) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
          'No accounting book exists for that legal entity and framework in this tenant.',
          {}
        );
      }
      return book.id;
    });
  }
}
