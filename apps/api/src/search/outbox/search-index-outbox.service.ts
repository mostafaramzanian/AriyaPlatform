import { Injectable } from '@nestjs/common';
import {
  SearchIndexOutboxOp,
  SearchIndexOutboxStatus,
  SearchSourceType,
} from '../../generated/core-client';
import type { Prisma } from '../../generated/core-client';
import { PrismaService } from '../../database/prisma.service';

/**
 * PHASE SEARCH-15: the transactional outbox's WRITE side.
 *
 * ONE JOB — upsert one pending work item — and it is deliberately the smallest thing that can
 * be called from inside somebody else's transaction. The contract (schema.prisma,
 * `SearchIndexOutbox`):
 *
 *  - `enqueue` takes the TRANSACTION CLIENT as its first argument and MUST be called inside
 *    the same `$transaction` as the business mutation it describes. The outbox row and the
 *    mutation therefore commit together or not at all: a committed mutation with no pending
 *    event (the classic dual-write bug) cannot happen, and a rolled-back mutation never
 *    leaves a phantom event behind.
 *
 *  - THE UNIQUE DEDUPE KEY `(sourceType, sourceKey, sourceId)` makes enqueue an UPSERT, so
 *    one entity has AT MOST ONE pending row at any time and the LATEST event wins: repeated
 *    edits fold into the existing row (op and `eventVersion` overwritten, `attempts` reset,
 *    `nextAt` pulled forward) instead of queueing behind stale ones — and a row parked as
 *    FAILED is revived straight back to PENDING by new activity on the same entity.
 *
 *  - `eventVersion` defaults to the ENQUEUE CLOCK. For a REMOVE it is the token the relay
 *    compares against the business row's `updatedAt` at apply time: a row that exists again
 *    with a NEWER `updatedAt` than the remove event is a restore/recreate and gets applied as
 *    a REFRESH instead (the stale-remove guard). The relay re-reads the business row for
 *    EVERY apply, so a REFRESH always projects the committed truth and a REMOVE can never
 *    erase content that came back.
 *
 *  - NEVER throws into the caller's transaction path on duplicate keys: the upsert IS the
 *    duplicate handling. Any error that does surface is a real database failure and must
 *    propagate — rolling back the mutation together with the event is the correct outcome.
 *
 * There is deliberately no `delete`/`ack` API here: acknowledging a processed row is the
 * relay's business, after the projection write has succeeded.
 */

/** Either a live transaction client or the shared client (used by the relay and the sweep). */
export type SearchOutboxClient = Prisma.TransactionClient | PrismaService;

export interface SearchIndexOutboxEvent {
  /** Which search source's projection this event refreshes. */
  readonly sourceType: SearchSourceType;
  /**
   * The business row's id. For platform sources (`sourceKey` omitted → `''`) identity is
   * `sourceType` alone; the key is carried so an EXTERNAL source could share the queue.
   */
  readonly sourceId: string;
  /** REFRESH re-reads the row at apply time; REMOVE deletes (with the stale-remove guard). */
  readonly op: SearchIndexOutboxOp;
  /** External namespace key; `''` for the eight platform sources. */
  readonly sourceKey?: string;
  /**
   * The business row's `updatedAt` at enqueue time, or omit to use the enqueue clock. Only
   * consulted by the relay for REMOVE guard comparisons; the default is always safe because
   * a mutation's `updatedAt` is written moments before its enqueue in the same transaction.
   */
  readonly eventVersion?: Date;
}

@Injectable()
export class SearchIndexOutboxService {
  /**
   * Upserts ONE pending work item, inside `client`'s transaction.
   *
   * Awaiting this inside the caller's `$transaction` callback is the whole point: the event
   * becomes durable atomically with the mutation it describes.
   */
  async enqueue(
    client: SearchOutboxClient,
    event: SearchIndexOutboxEvent
  ): Promise<void> {
    const sourceKey = event.sourceKey ?? '';
    const eventVersion = event.eventVersion ?? new Date();
    const now = new Date();

    await client.searchIndexOutbox.upsert({
      where: {
        sourceType_sourceKey_sourceId: {
          sourceType: event.sourceType,
          sourceKey,
          sourceId: event.sourceId,
        },
      },
      create: {
        sourceType: event.sourceType,
        sourceKey,
        sourceId: event.sourceId,
        op: event.op,
        status: SearchIndexOutboxStatus.PENDING,
        eventVersion,
        nextAt: now,
      },
      // THE REVIVAL RULE LIVES HERE: whatever the row's current status (PENDING, or FAILED
      // after max attempts), a new event puts it straight back on the relay's due scan with
      // its attempt counter cleared. `lastError` is dropped because the new event supersedes
      // the failure that produced it.
      update: {
        op: event.op,
        status: SearchIndexOutboxStatus.PENDING,
        eventVersion,
        attempts: 0,
        nextAt: now,
        lastError: null,
      },
    });
  }
}