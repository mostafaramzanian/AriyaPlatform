/**
 * WP-G — THE INTENT TABLE'S ONLY WRITER.
 *
 * `13` §C§7.4 owns the shape and the migration `20261114130000_add_financial_accounting_posting_intent` owns the
 * DDL. This file owns every read and every write that touches `FinancialAccountingPostingIntent`, and it is the
 * only file in `src/modules/financial/**` that names the delegate — the same discipline `chart.repository.ts`
 * keeps over the four chart tables. Two writers of an intent row is exactly how a `POSTED` intent becomes
 * `PENDING` again, which would re-post a document whose entry already exists.
 *
 * WHAT IS DELIBERATELY ABSENT
 * --------------------------
 *   * **No `delete`, anywhere.** `10` §E.5.1: *"the intent is not deleted and not silently dropped"* — C5's
 *     premise is that a non-`POSTED` intent is still there to be read. A disaster simulation that removes rows
 *     does it out of band, and the suite that does so says so.
 *   * **No transition out of a terminal state.** `recordPosted` and `recordPermanentFailure` are conditional on
 *     `status = 'PENDING'`; a replay that finds the row already terminal writes nothing and reports `0`.
 *   * **No cross-database read and no join.** `journal_entry_id`, `entry_number` and `journal_code` are scalars
 *     copied from Accounting's answer (`DR-03`); nothing here can verify them, and nothing pretends to.
 *   * **No `updated_at` reinterpretation.** `updated_at` is operational (`@updatedAt`); the retry clock is
 *     `next_attempt_at` and the attempt counter is `attempts`, as `I-17`'s partial index expects.
 *
 * CONCURRENCY IS A DATABASE PROPERTY, NOT AN IN-MEMORY LOCK
 * --------------------------------------------------------
 * `claimDue` is one statement: a `SELECT … FOR UPDATE SKIP LOCKED` of the due rows feeding an `UPDATE` that
 * pushes each claimed row's `next_attempt_at` into the future by a LEASE. Two sweepers therefore get disjoint
 * sets without a lock table, without `SELECT … THEN UPDATE` in application code, and without a lease that
 * outlives a crash: a worker that dies mid-post leaves rows that become due again when the lease expires, which
 * is precisely window W1/W4 recovery. `U-23`/`U-24` remain the second line of defence — even a double claim
 * cannot produce a second ledger entry, because the posting key is unique.
 */

import { Injectable } from '@nestjs/common';
import { FinancialPrismaService } from '../database/financial-prisma.service';
import type {
  FinancialAccountingPostingIntent,
  Prisma,
} from '../../../generated/financial-client';

/** A transactional client the source may already own. A full `PrismaClient` structurally satisfies it. */
export type FinancialPostingIntentTx = Prisma.TransactionClient;

/** The row as Prisma models it — not a hand-written copy that can drift from the migration. */
export type FinancialPostingIntentRow = FinancialAccountingPostingIntent;

/** Everything `register` writes, and nothing more: the payload is the replayable request, verbatim. */
export interface FinancialPostingIntentInsert {
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly sourceType: string;
  readonly sourceDocumentId: string;
  readonly sourceState: string;
  readonly bookRef: Prisma.InputJsonValue;
  readonly payload: Prisma.InputJsonValue;
  /** Always `now()` at insert: a new intent is due immediately, and `NULL` means "no longer scheduled". */
  readonly nextAttemptAt: Date;
}

@Injectable()
export class FinancialPostingIntentRepository {
  constructor(private readonly prisma: FinancialPrismaService) {}

  /** One intent, inserted. A duplicate key raises `P2002`, which `register` turns into an idempotent read. */
  async insert(
    tx: FinancialPostingIntentTx,
    input: FinancialPostingIntentInsert
  ): Promise<FinancialPostingIntentRow> {
    return tx.financialAccountingPostingIntent.create({
      data: {
        id: input.id,
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        sourceType: input.sourceType,
        sourceDocumentId: input.sourceDocumentId,
        sourceState: input.sourceState,
        bookRef: input.bookRef,
        payload: input.payload,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: input.nextAttemptAt,
      },
    });
  }

  /** `U-23`'s key read: the one intent for this source fact, or `null`. Tenant-scoped, always. */
  async findByKey(
    tx: FinancialPostingIntentTx,
    tenantId: string,
    idempotencyKey: string
  ): Promise<FinancialPostingIntentRow | null> {
    return tx.financialAccountingPostingIntent.findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  /** By id, tenant-scoped: a foreign tenant's id is the same answer as an absent one (`AC-PERM-10`). */
  async findById(
    tx: FinancialPostingIntentTx,
    tenantId: string,
    id: string
  ): Promise<FinancialPostingIntentRow | null> {
    return tx.financialAccountingPostingIntent.findFirst({ where: { tenantId, id } });
  }

  /** `I-18` — the source document's own "is my posting confirmed?" read, and the C5 drill-through. */
  async findBySource(
    tx: FinancialPostingIntentTx,
    tenantId: string,
    sourceType: string,
    sourceDocumentId: string
  ): Promise<readonly FinancialPostingIntentRow[]> {
    return tx.financialAccountingPostingIntent.findMany({
      where: { tenantId, sourceType, sourceDocumentId },
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * THE CLAIM. Due, tenant-scoped, bounded, and made exclusive by the row locks of `SKIP LOCKED` plus the lease
   * written in the same statement.
   *
   * It runs as a single statement on the module's own client, NOT inside the caller's transaction: a sweeper
   * must not hold a transaction across a network call to another database, and the lease — not a held lock — is
   * what makes a crashed worker recoverable. A row whose `next_attempt_at` is `NULL` is NEVER claimed: that is
   * the `attempts = maxAttempts` state, which is an operator's alarm (`E.5.1`), not a retry.
   */
  async claimDue(params: {
    readonly tenantId: string;
    readonly now: Date;
    readonly leaseUntil: Date;
    readonly limit: number;
  }): Promise<readonly string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      WITH "due" AS (
        SELECT "id"
          FROM "FinancialAccountingPostingIntent"
         WHERE "tenant_id" = ${params.tenantId}
           AND "status" = 'PENDING'
           AND "next_attempt_at" IS NOT NULL
           AND "next_attempt_at" <= ${params.now}
         ORDER BY "next_attempt_at" ASC, "created_at" ASC
         LIMIT ${params.limit}
           FOR UPDATE SKIP LOCKED
      )
      UPDATE "FinancialAccountingPostingIntent" AS "i"
         SET "next_attempt_at" = ${params.leaseUntil},
             "updated_at" = now()
        FROM "due"
       WHERE "i"."id" = "due"."id"
      RETURNING "i"."id" AS "id"`;
    return rows.map((row) => row.id);
  }

  /**
   * `PENDING → POSTED`. Conditional on the row still being `PENDING`, so a replay that lost a race writes
   * nothing: the first terminal answer wins, and a `POSTED` intent is never rewritten — not even with the same
   * ids. The three reference scalars are copied from Accounting's outcome and are the ONLY link a source
   * document has to its ledger entry (`DR-03`).
   */
  async recordPosted(
    tx: FinancialPostingIntentTx,
    params: {
      readonly tenantId: string;
      readonly id: string;
      readonly journalEntryId: string;
      readonly entryNumber: string;
      readonly journalCode: string | null;
    }
  ): Promise<number> {
    const result = await tx.financialAccountingPostingIntent.updateMany({
      where: { tenantId: params.tenantId, id: params.id, status: 'PENDING' },
      data: {
        status: 'POSTED',
        journalEntryId: params.journalEntryId,
        entryNumber: params.entryNumber,
        journalCode: params.journalCode,
        nextAttemptAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      },
    });
    return result.count;
  }

  /**
   * `PENDING → FAILED`. A PERMANENT refusal (`10` §E.5.1): the document must be corrected, so no further attempt
   * is scheduled. The row is retained with the accounting code the user must see (`C8`).
   */
  async recordPermanentFailure(
    tx: FinancialPostingIntentTx,
    params: {
      readonly tenantId: string;
      readonly id: string;
      readonly errorCode: string | null;
      readonly errorMessage: string | null;
    }
  ): Promise<number> {
    const result = await tx.financialAccountingPostingIntent.updateMany({
      where: { tenantId: params.tenantId, id: params.id, status: 'PENDING' },
      data: {
        status: 'FAILED',
        attempts: { increment: 1 },
        nextAttemptAt: null,
        lastErrorCode: params.errorCode,
        lastErrorMessage: params.errorMessage,
      },
    });
    return result.count;
  }

  /**
   * The TRANSIENT outcome: the intent stays `PENDING`, `attempts` increments, and `next_attempt_at` becomes the
   * backoff instant — or `NULL` when the budget is exhausted, which is the alarm state rather than an
   * unschedulable-but-claimable row.
   *
   * The `attempts` guard makes this a compare-and-set: two workers that somehow processed the same row cannot
   * both increment it, because the second sees a different counter and writes nothing.
   */
  async recordRetry(
    tx: FinancialPostingIntentTx,
    params: {
      readonly tenantId: string;
      readonly id: string;
      readonly expectedAttempts: number;
      readonly nextAttemptAt: Date | null;
      readonly errorCode: string | null;
      readonly errorMessage: string | null;
    }
  ): Promise<number> {
    const result = await tx.financialAccountingPostingIntent.updateMany({
      where: {
        tenantId: params.tenantId,
        id: params.id,
        status: 'PENDING',
        attempts: params.expectedAttempts,
      },
      data: {
        attempts: { increment: 1 },
        nextAttemptAt: params.nextAttemptAt,
        lastErrorCode: params.errorCode,
        lastErrorMessage: params.errorMessage,
      },
    });
    return result.count;
  }

  /** C5's SOURCE half: every intent that is not `POSTED`. Bounded, oldest first, never derived from Accounting. */
  async listNotPosted(
    tx: FinancialPostingIntentTx,
    tenantId: string,
    limit: number
  ): Promise<readonly FinancialPostingIntentRow[]> {
    return tx.financialAccountingPostingIntent.findMany({
      where: { tenantId, status: { in: ['PENDING', 'FAILED'] } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  /** The oldest `PENDING` intent's creation instant — the `oldestPendingAt` age of `10` §E.7. */
  async oldestPendingAt(
    tx: FinancialPostingIntentTx,
    tenantId: string
  ): Promise<Date | null> {
    const row = await tx.financialAccountingPostingIntent.findFirst({
      where: { tenantId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return row ? row.createdAt : null;
  }

  /** Counts per status, tenant-scoped. Counts and keys only — an amount never appears in a recovery report. */
  async counts(
    tx: FinancialPostingIntentTx,
    tenantId: string
  ): Promise<{ readonly pending: number; readonly posted: number; readonly failed: number }> {
    const groups = await tx.financialAccountingPostingIntent.groupBy({
      by: ['status'],
      where: { tenantId },
      _count: { _all: true },
    });
    const countOf = (status: 'PENDING' | 'POSTED' | 'FAILED'): number =>
      groups.find((group) => group.status === status)?._count._all ?? 0;
    return { pending: countOf('PENDING'), posted: countOf('POSTED'), failed: countOf('FAILED') };
  }

  /**
   * The INVARIANT VIOLATION `POSTED` implies a reference, so this must always be empty.
   *
   * It is a report rather than a repair because there is nothing to repair: an intent that reached `POSTED`
   * without Accounting's entry id is a link to nothing, and only an operator (or a replay under the same key)
   * can establish which entry it should have named. `recordPosted` cannot create this state — it is conditional
   * on both scalars being present in the outcome — which is exactly why a query that looks for it is worth
   * running.
   */
  async listPostedWithoutReference(
    tx: FinancialPostingIntentTx,
    tenantId: string,
    limit: number
  ): Promise<readonly FinancialPostingIntentRow[]> {
    return tx.financialAccountingPostingIntent.findMany({
      where: { tenantId, status: 'POSTED', journalEntryId: null },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }
}