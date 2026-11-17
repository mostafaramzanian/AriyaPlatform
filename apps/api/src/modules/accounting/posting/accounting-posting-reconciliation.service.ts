/**
 * WP-H — THE SECOND SWEEPER: the ACCOUNTING-side reconciliation and its C5 half.
 *
 * WHY IT IS NOT SYMMETRIC WITH THE SOURCE SWEEPER, STATED BEFORE THE CODE SO IT CANNOT BE MISTAKEN FOR AN
 * OMISSION. `10` §E.5.2 assigns the accounting sweeper the leftover `PENDING`/`REJECTED` results of *its own*
 * table and says it "finishes them". It cannot: finishing a posting needs the REQUEST, the request lives in
 * `finance_db` in the source's intent row, and `DR-03` forbids this module reading that database or holding a
 * second client in that direction. Fabricating a payload to complete a result would invent an intent nobody
 * stated — the one thing the source-owned intent contract exists to prevent — so this service does the two
 * things it can do honestly:
 *
 *   1. `sweep` — answer *"which keys have a non-terminal result?"* from `accounting_posting_result` alone, with
 *      the age of the oldest one (`10` §E.7's `oldestPendingAt`), and say plainly that every one of them is
 *      deferred to the source sweeper. That report is what an operator acts on, and the repair is the source
 *      re-calling `post` with the same key.
 *   2. `reconcile` — prove the ledger and its result table agree: every `ACCEPTED` result names a `POSTED` entry,
 *      no non-accepted result names one, no entry lacks a result, and no idempotency key carries two entries.
 *      That last number is the one that would prove a duplicate posting reached the ledger (`W7`), and it must be
 *      zero.
 *
 * IT WRITES NOTHING. No status is flipped, no attempt counter is touched, no posted row is amended (`C6`,
 * `E.8`). A reconciliation that "repairs" by writing is a second writer, which `AC-ARCH-05` exists to forbid.
 */

import { Injectable } from '@nestjs/common';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from './accounting-posting.repository';

/** Bounded by default: a reconciliation is a report, not an unbounded scan. */
export const ACCOUNTING_RECONCILIATION_DEFAULT_LIMIT = 200;

/** The accounting half of `ACCOUNTING_POSTING_PORT.sweep`, with the deferral made explicit. */
export interface AccountingPostingSweepReport {
  readonly tenantId: string;
  readonly examined: number;
  readonly pending: number;
  readonly rejected: number;
  readonly keys: readonly string[];
  readonly oldestPendingAt: Date | null;
  /** Every examined key, because NONE can be finished here: the request lives in the source database. */
  readonly deferredToSource: number;
}

/** C5's ACCOUNTING half, plus the four consistency questions that must all answer zero. */
export interface AccountingPostingReconciliationReport {
  readonly tenantId: string;
  readonly results: {
    readonly total: number;
    readonly accepted: number;
    readonly pending: number;
    readonly rejected: number;
  };
  readonly postedEntries: number;
  readonly oldestNonTerminalAt: Date | null;
  readonly anomalies: {
    readonly acceptedWithoutEntry: readonly string[];
    readonly acceptedWithUnpostedEntry: readonly string[];
    readonly nonAcceptedWithEntry: readonly string[];
    readonly entriesWithoutResult: number;
    readonly duplicatePostings: number;
  };
  /** True when every anomaly is empty AND the non-terminal set is empty. A reconciliation that never fails is untested. */
  readonly healthy: boolean;
}

@Injectable()
export class AccountingPostingReconciliationService {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  /** E.5.2's accounting row: read the non-terminal set, report it, and defer the repair to its owner. */
  async sweep(
    tenantId: string,
    limit = ACCOUNTING_RECONCILIATION_DEFAULT_LIMIT
  ): Promise<AccountingPostingSweepReport> {
    const rows = await this.unitOfWork.run((tx) =>
      this.repository.listNonTerminalResults(tx, tenantId, limit)
    );
    const pending = rows.filter((row) => row.status === 'PENDING');
    return {
      tenantId,
      examined: rows.length,
      pending: pending.length,
      rejected: rows.filter((row) => row.status === 'REJECTED').length,
      keys: rows.map((row) => row.idempotencyKey),
      /** The read is `createdAt` ascending, so the first `PENDING` row is the oldest one. */
      oldestPendingAt: pending.length > 0 ? pending[0].createdAt : null,
      deferredToSource: rows.length,
    };
  }

  /** C5's accounting half and the pairing that proves `ACCEPTED ⇔ POSTED`. Repeatable; writes nothing. */
  async reconcile(
    tenantId: string,
    limit = ACCOUNTING_RECONCILIATION_DEFAULT_LIMIT
  ): Promise<AccountingPostingReconciliationReport> {
    const snapshot = await this.unitOfWork.run(async (tx) => ({
      pairs: await this.repository.listResultEntryPairs(tx, tenantId, limit),
      entriesWithoutResult: await this.repository.countEntriesWithoutResult(tx, tenantId),
      duplicatePostings: await this.repository.countDuplicatePostings(tx, tenantId),
    }));

    const accepted = snapshot.pairs.filter((pair) => pair.status === 'ACCEPTED');
    const nonTerminal = snapshot.pairs.filter((pair) => pair.status !== 'ACCEPTED');
    const anomalies = {
      acceptedWithoutEntry: accepted
        .filter((pair) => pair.entryId === null || pair.entryStatus === null)
        .map((pair) => pair.idempotencyKey),
      acceptedWithUnpostedEntry: accepted
        .filter((pair) => pair.entryStatus !== null && pair.entryStatus !== 'POSTED')
        .map((pair) => pair.idempotencyKey),
      nonAcceptedWithEntry: nonTerminal
        .filter((pair) => pair.entryId !== null)
        .map((pair) => pair.idempotencyKey),
      entriesWithoutResult: snapshot.entriesWithoutResult,
      duplicatePostings: snapshot.duplicatePostings,
    };
    const counts = {
      total: snapshot.pairs.length,
      accepted: accepted.length,
      pending: snapshot.pairs.filter((pair) => pair.status === 'PENDING').length,
      rejected: snapshot.pairs.filter((pair) => pair.status === 'REJECTED').length,
    };

    return {
      tenantId,
      results: counts,
      postedEntries: snapshot.pairs.filter((pair) => pair.entryStatus === 'POSTED').length,
      oldestNonTerminalAt: nonTerminal.length > 0 ? nonTerminal[0].createdAt : null,
      anomalies,
      healthy:
        counts.pending === 0 &&
        counts.rejected === 0 &&
        anomalies.acceptedWithoutEntry.length === 0 &&
        anomalies.acceptedWithUnpostedEntry.length === 0 &&
        anomalies.nonAcceptedWithEntry.length === 0 &&
        anomalies.entriesWithoutResult === 0 &&
        anomalies.duplicatePostings === 0,
    };
  }
}