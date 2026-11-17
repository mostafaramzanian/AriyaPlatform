/**
 * WP-B — THE AUTHORITATIVE BOOK ACCESS RESOLVER: the ONE trusted producer of an `AccountingActor`'s book scope.
 *
 * THE PROBLEM THIS FILE CLOSES. Before it, `AccountingActor.authorizedBookIds` was a caller-supplied field
 * everywhere: the writer refused a book outside the set (`assertBookScope`), but the SET ITSELF came from whoever
 * built the actor. A caller that wanted a book it had no business in had only to include it, and the writer's
 * refusal — correct as far as it went — was refusing against a scope the caller had written. That is not an
 * authorization boundary; it is a consistency check on the caller's own claims (`AC-GL-06`, `AC-PERM-10`).
 *
 * THE THREE PROPERTIES, AND HOW EACH IS STRUCTURAL RATHER THAN DISCIPLINARY
 * -------------------------------------------------------------------------
 *   1. **The request type has no scope field.** `AccountingBookAccessRequest` carries a PRINCIPAL
 *      (`tenantId`, `userId`, `grantedPermissions`) and, at most, a book id the operation NAMES. There is no
 *      `authorizedBookIds` parameter to pass and no `bookIds` array to widen, so "a caller supplied the scope" is
 *      not something this resolver can be made to do — it is a compile error, not a code review.
 *   2. **`grantedPermissions` must be the server's answer.** It is the effective permission set the authenticated
 *      request was authorised with — in this codebase, the verified token's `perm` claim or Core's cached
 *      catalogue, both behind `PermissionSource`. It is deliberately NOT read from a body, a query string, a
 *      header or browser state: those are caller-controlled, and a caller-controlled permission set is not a
 *      permission set. The parameter is named `grantedPermissions` rather than `permissions` so a reviewer sees
 *      the assertion it makes.
 *   3. **The scope is derived, intersected, sorted and otherwise empty.** The candidate set is this tenant's own
 *      `accounting_book` rows (the only owner of that fact); the gate is the ratified ledger permission; and the
 *      result is `[]` when either is missing. An empty scope is what `assertBookScope` refuses, so the failure
 *      direction is closed by construction.
 *
 * WHAT IS DELIBERATELY NOT HERE, STATED SO THE OMISSION IS READABLE
 * ---------------------------------------------------------------
 *   * NO per-book narrowing. There is no authoritative table that says "this user may post in THIS book", so this
 *     resolver does not pretend to consult one; a narrowed scope would be an invented grant. When the owner
 *     decides the book-assignment model (`DR-21`), the change lands in this file and nowhere else — which is the
 *     point of having one file.
 *   * NO cross-database access. The book list is read through the Accounting repository, inside this module's own
 *     unit of work, from `accounting_db`. There is no join to `core_db` and no second client.
 *   * NO HTTP type, no `@Inject(REQUEST)`, no ambient tenant. The resolver is callable by a relay or a job, which
 *     is why the principal is an explicit argument.
 *
 * WHY IT REUSES `ACCOUNTING_POSTING_ERROR` AND NOT A SECOND VOCABULARY. A foreign-tenant book and an absent book
 * must be indistinguishable to a prober (`AC-PERM-10`), and that property is already implemented once, in
 * `accounting-posting.actor.ts`. A second code for the same refusal would be a second answer, and the difference
 * between two answers is the oracle the rule forbids.
 */
import { Injectable } from '@nestjs/common';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import { AccountingPostingRepository } from '../posting/accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from '../posting/accounting-posting.errors';
import type { AccountingActor } from '../posting/accounting-posting.types';

/**
 * THE LEDGER ACCESS GATE — the canonical permission that admits an actor to the ledger's book scope at all.
 *
 * `financial.ledger.operations` is the module-operations grant of the ratified catalogue (`11` §I.5, the twenty
 * strings `accounting-posting.guards.spec.ts` enumerates). It is a single-entry allowlist ON PURPOSE: widening who
 * may resolve a book scope is then a one-line, reviewable change, and the alternative — accepting any of the
 * twenty — would make a reader-only grant (`financial.ledger.read`) sufficient to build a WRITE scope.
 */
export const LEDGER_ACCESS_PERMISSIONS: readonly string[] = [
  Permissions.FINANCIAL_LEDGER_OPERATIONS,
  /**
   * WP-05 STEP E — scope-only admission (the `FINANCIAL_DIRECTOR` remedy). This entry admits a
   * principal to SCOPE RESOLUTION and nothing else: it names no write capability, so adding it
   * cannot grant one — every action still stands behind its own route-level grant. A read-only
   * role holding it sees the tenant's books and refuses every mutation exactly as before.
   */
  Permissions.FINANCIAL_LEDGER_BOOKSCOPE,
];

/**
 * What the resolver is asked. Note what is ABSENT: there is no field through which a caller can state its own
 * scope, and none through which it can state what it is permitted to do.
 */
export interface AccountingBookAccessRequest {
  readonly principal: {
    /** The authenticated tenant. Source: the verified claim, never a body/query/header. */
    readonly tenantId: string;
    /** The authenticated subject. Source: the verified claim. */
    readonly userId: string;
    /**
     * The effective permissions the request was authorised with — in this codebase the answer of `PermissionSource`
     * (a verified token's `perm` claim, or Core's cached catalogue for a legacy token). NEVER caller input.
     */
    readonly grantedPermissions: readonly string[];
  };
  /**
   * The book the OPERATION names, when it names one. It is validated against the resolved scope and can only ever
   * NARROW the operation to a book already in scope — it can never add one. A value that is absent, foreign-tenant,
   * or simply invented gets the same not-found an absent book gets.
   */
  readonly requestedBookId?: string;
}

@Injectable()
export class AccountingBookAccessResolver {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository
  ) {}

  /**
   * The actor, or a refusal. The order of the two questions is the design:
   *
   *   1. **Who is asking?** No tenant, no user ⇒ `ACCOUNTING_TENANT_REQUIRED` (403). Refused BEFORE any connection
   *      is taken, so an unauthenticated caller cannot even cause a query.
   *   2. **Is the caller admitted to the ledger?** No ledger permission ⇒ an EMPTY scope, and if the operation
   *      named a book, `ACCOUNTING_BOOK_NOT_FOUND`. No database read happens on this path either: a caller without
   *      the permission learns nothing about which books exist.
   *   3. **Which books exist for this tenant?** Only on the admitted path, and only this tenant's.
   */
  async resolve(request: AccountingBookAccessRequest): Promise<AccountingActor> {
    const principal = request?.principal;
    if (!principal || !principal.tenantId || !principal.userId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.TENANT_REQUIRED,
        'Book access cannot be resolved without an authenticated tenant and user.',
        {}
      );
    }

    const granted = new Set(principal.grantedPermissions ?? []);
    const admitted = LEDGER_ACCESS_PERMISSIONS.some((permission) => granted.has(permission));

    if (!admitted) {
      // FAIL CLOSED, AND WITHOUT A READ. The refusal for a NAMED book is the not-found code rather than a 403, so
      // an unauthorized caller cannot use the difference between "forbidden" and "absent" to enumerate books.
      if (request.requestedBookId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
          'That book does not exist in this tenant.',
          { bookId: request.requestedBookId }
        );
      }
      return { tenantId: principal.tenantId, userId: principal.userId, authorizedBookIds: [] };
    }

    const tenantBookIds = await this.unitOfWork.run((tx) =>
      this.repository.listTenantBookIds(tx, principal.tenantId)
    );
    const authorizedBookIds = [...tenantBookIds].sort();

    if (request.requestedBookId && !authorizedBookIds.includes(request.requestedBookId)) {
      // ABSENT, FOREIGN-TENANT AND FORGED ARE THE SAME REFUSAL. The book was not in this tenant's set — whether
      // because it belongs to someone else, does not exist, or never did — and this is exactly the answer
      // `assertBookScope` gives, so the two boundaries cannot be told apart.
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
        'That book does not exist in this tenant.',
        { bookId: request.requestedBookId }
      );
    }

    return { tenantId: principal.tenantId, userId: principal.userId, authorizedBookIds };
  }
}
