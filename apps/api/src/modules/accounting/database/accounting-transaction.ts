/**
 * STAGE 8 — GENERAL LEDGER CORE: the Accounting module's ONE interactive transaction unit.
 *
 * This is `commerce-transaction.ts` applied to the ledger, and the reasons are stronger here rather than
 * weaker. A posting is a dozen writes that must be one act: the period lock, the idempotency row, the entry
 * header with its allocated number, the lines and their dimensions, the posting result, the balance
 * projection and the audit outbox row. A failure between any two of them is not a partial draft — it is a
 * ledger that states something that did not happen.
 *
 * WHAT IS EXPORTED, AND TO WHOM
 * -----------------------------
 *   * `AccountingUnitOfWork.run(work)` — the ONLY caller of `$transaction` outside the repository. A service
 *     composes one unit of work per act and receives the work's return value; it never sees a Prisma type.
 *   * `mintHandle` — NOT exported. One producer, so no caller can fabricate a handle and present it to the
 *     repository to get writes that pretend to be in a transaction that does not exist.
 *   * `unwrapAccountingTransaction(handle)` — exported because the REPOSITORY needs the underlying client.
 *     The static guard `accounting-posting.guards.spec.ts` asserts that no service, adapter or controller
 *     mentions this function, the unit of work's client or `Prisma.TransactionClient`.
 *
 * WHY THE HANDLE IS A BRAND AND NOT A WRAPPER. The client lives in a module-private `WeakMap` keyed by a
 * frozen empty object, so `JSON.stringify(handle)` is `{}` — a handle cannot leak a Prisma type into a DTO, a
 * log line or an audit `newValue`, and there is no getter to call by accident. The brand exists only in the
 * type system, so a cast to a promise still fails to type-check.
 */
import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/accounting-client';
import { AccountingPrismaService } from './accounting-prisma.service';

declare const ACCOUNTING_TRANSACTION_HANDLE: unique symbol;

/** The OPAQUE handle a repository accepts to join its caller's transaction. */
export interface AccountingTransactionHandle {
  readonly [ACCOUNTING_TRANSACTION_HANDLE]: true;
}

/** The work a unit of work runs. `tx` is the only thing the callback may hand to the repository. */
export type AccountingTransactionWork<T> = (tx: AccountingTransactionHandle) => Promise<T>;

/** Handles to their clients. Module-private: a field would be one `Object.keys` away from a log line. */
const HANDLE_CLIENTS = new WeakMap<object, Prisma.TransactionClient>();

/** The ONLY producer of handles, called only from `AccountingUnitOfWork.run`. Not exported, on purpose. */
function mintHandle(client: Prisma.TransactionClient): AccountingTransactionHandle {
  const handle = Object.freeze({}) as unknown as AccountingTransactionHandle;
  HANDLE_CLIENTS.set(handle as unknown as object, client);
  return handle;
}

/**
 * The ONLY unwrapper — exported for the repository, and for the repository only.
 *
 * FAILS LOUDLY ON A FOREIGN HANDLE. Opening a fresh transaction instead would re-create exactly the
 * non-atomic write the caller was trying to avoid, and would do it silently.
 */
export function unwrapAccountingTransaction(
  handle: AccountingTransactionHandle
): Prisma.TransactionClient {
  const client = HANDLE_CLIENTS.get(handle as unknown as object);
  if (!client) {
    throw new Error(
      'AccountingTransactionHandle was not produced by AccountingUnitOfWork.run; ' +
        'a repository may only receive a handle minted inside a unit of work.'
    );
  }
  return client;
}

/**
 * ONE interactive transaction, on the module's OWN client (`accounting_db` through `ACCOUNTING_DATABASE_URL`
 * and no other owner's connection — there is no cross-database transaction anywhere in this module, and
 * `10` §0 is the reason: PostgreSQL cannot enlist two databases in one transaction and this project will not
 * simulate it).
 *
 * A bounded timeout is stated rather than inherited: the posting path holds a period row lock for its whole
 * duration, so an unbounded transaction is a lock held for an unbounded time. Five seconds is the same
 * interactive-transaction boundary the Commerce unit of work works within, and the concurrency suite asserts
 * that a posting either completes inside it or refuses.
 */
export const ACCOUNTING_TRANSACTION_TIMEOUT_MS = 5_000;

@Injectable()
export class AccountingUnitOfWork {
  constructor(private readonly prisma: AccountingPrismaService) {}

  async run<T>(work: AccountingTransactionWork<T>): Promise<T> {
    return this.prisma.$transaction(
      (client: Prisma.TransactionClient) => work(mintHandle(client)),
      { timeout: ACCOUNTING_TRANSACTION_TIMEOUT_MS }
    );
  }
}
