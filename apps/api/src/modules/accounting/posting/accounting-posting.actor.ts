/**
 * STAGE 8 — GENERAL LEDGER CORE: who is acting, and over which book — resolved ONCE, server-side.
 *
 * WHY THESE TWO FUNCTIONS ARE A FILE. Tenant scope and book scope are the two facts every read and every write
 * in this module depends on, and `AC-GL-06` requires that they cannot be bypassed through *any* implemented
 * path. Keeping them in one place means:
 *   * there is exactly one definition of "no tenant ⇒ refuse" (`ACCOUNTING_TENANT_REQUIRED`, 403 — an
 *     authorization refusal, not a validation failure: the caller is not being asked to fix a payload);
 *   * there is exactly one definition of "this book is not yours" (`ACCOUNTING_BOOK_NOT_FOUND`, 404 — the SAME
 *     answer a foreign id and an absent id get, so a probe cannot tell them apart, `AC-PERM-10`);
 *   * and the guard `accounting-posting.guards.spec.ts` can assert that the writer calls them before it touches
 *     a row, rather than asserting a convention a reviewer has to remember.
 *
 * AN EMPTY BOOK SCOPE FAILS CLOSED. `authorizedBookIds` is stated by the caller because the production source of
 * a book scope — the permission/entitlement wiring `11` §I.5 describes around `financial.ledger.post` — is NOT
 * implemented and NOT seeded. Until it is, an empty set means "nobody said which books this actor may use", and
 * that is a refusal rather than a wildcard. A scope nobody stated is not a scope.
 */
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import type { AccountingActor } from './accounting-posting.types';

/** The tenant, or a 403. Never read from a DTO, a query parameter or a path segment (`11` §I.4). */
export function requireTenant(actor: AccountingActor | undefined | null): AccountingActor {
  if (!actor || !actor.tenantId) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.TENANT_REQUIRED,
      'This operation requires a tenant context; none was resolved from the request.',
      {}
    );
  }
  return actor;
}

/**
 * The book, or a 404 that is indistinguishable from "no such book".
 *
 * The refusal is deliberately the NOT-FOUND code and never a 403: a caller probing book ids of another tenant
 * must not be able to use the difference between "forbidden" and "absent" as an oracle. The actor's own scope is
 * consulted FIRST, so a book outside it never reaches a query at all.
 */
export function assertBookScope(actor: AccountingActor, bookId: string): void {
  if (!bookId) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
      'A posting must name the book it belongs to.',
      {}
    );
  }
  if (!actor.authorizedBookIds || !actor.authorizedBookIds.includes(bookId)) {
    throw postingError(
      ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
      'That book does not exist in this tenant.',
      { bookId }
    );
  }
}
