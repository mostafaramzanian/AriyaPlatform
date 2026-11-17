/**
 * STAGE 9 · WP-D — THE ACCEPTED REFERENCE RULE STATE, AND WHY IT IS NOT IN THE DATABASE.
 *
 * THE PROBLEM THIS FILE ANSWERS HONESTLY. Financial owns a rule matrix (`FinancialAccountDimensionRule`: per
 * `(account, level)` a `REQUIRED`/`OPTIONAL`/`FORBIDDEN` verdict, with an UNLISTED level meaning `FORBIDDEN`).
 * Accounting owns two projection tables and NEITHER can carry that matrix:
 *   * `accounting_account_reference` — 8 business columns, no rule column, no JSON column;
 *   * `accounting_dimension_reference` — 7 business columns, no rule column, no JSON column.
 * `WP-D` §4.2 forbids an Accounting migration and §9.2 forbids overloading an unrelated field, so the approved
 * schema has no place where a matrix could be STORED.
 *
 * SO THE MATRIX IS CARRIED BY THE CONTRACT AND HELD BY THE ACCEPTING PROCESS, version-keyed:
 *   * it is populated ONLY by a successful `refresh` from a validated published snapshot (never by a caller, never
 *     by a default, never by a value that means "permissive");
 *   * it is keyed by `(tenant, chartVersionId)`, so a book pinned to another version has no accepted rule state and
 *     the writer falls back to the resolvability rules the projection can express;
 *   * it is DELIBERATELY NOT DURABLE, and that limitation is REPORTED rather than hidden:
 *     `RULE_MATRIX_NOT_ACCEPTED` is a drift category, so a reader can always ask whether the running process is
 *     actually enforcing the matrix. A durable matrix needs an approved schema change and is recorded as an open
 *     boundary in the implementation report — never silently approximated by a weakened check.
 *
 * WHY THIS IS STILL WORTH IMPLEMENTING RATHER THAN DEFERRING. Every rule class §9.1 names is enforced whenever an
 * accepted state exists — a forbidden level, a level not allowed for the account, a missing `REQUIRED` level, and a
 * value the published version no longer offers — and the refusals are typed
 * (`ACCOUNTING_DIMENSION_RULE_FORBIDDEN`, `ACCOUNTING_DIMENSION_REQUIRED_MISSING`).
 */
import { Injectable } from '@nestjs/common';
import type {
  FinancialReferenceRequirement,
  FinancialReferenceSnapshot,
} from '../../../bridges/financial-reference/financial-reference.contract';

/** What one accepted published version states, in the shape the posting path consults. */
export interface AcceptedReferenceRules {
  readonly tenantId: string;
  readonly chartVersionId: string;
  readonly chartVersionNumber: number;
  readonly digest: string;
  readonly acceptedAt: string;
  /** account identity → (level identity → verdict). An unlisted pair is `FORBIDDEN`. */
  readonly rulesByAccount: ReadonlyMap<string, ReadonlyMap<string, FinancialReferenceRequirement>>;
  /** The value ids the published version still offers. A value outside this set may not be posted. */
  readonly activeValueIds: ReadonlySet<string>;
}

/** The last chart version a book ACCEPTED, so a stale snapshot can be refused and drift can name it. */
export interface AcceptedBookVersion {
  readonly chartVersionId: string;
  readonly chartVersionNumber: number;
}

const keyOf = (tenantId: string, chartVersionId: string): string => `${tenantId}\u0000${chartVersionId}`;
const bookKeyOf = (tenantId: string, bookId: string): string => `${tenantId}\u0000${bookId}`;

@Injectable()
export class AccountingReferenceRuleRegistry {
  private readonly byVersion = new Map<string, AcceptedReferenceRules>();
  private readonly byBook = new Map<string, AcceptedBookVersion>();

  /**
   * ACCEPT one published version. Called by the projection service AFTER its transaction commits, so a rolled-back
   * refresh can never leave the posting path enforcing a matrix that was never applied.
   */
  accept(
    tenantId: string,
    snapshot: FinancialReferenceSnapshot,
    digest: string,
    acceptedAt: Date
  ): AcceptedReferenceRules {
    const rulesByAccount = new Map<string, Map<string, FinancialReferenceRequirement>>();
    for (const rule of snapshot.rules) {
      const levels = rulesByAccount.get(rule.accountIdentityId) ?? new Map();
      levels.set(rule.levelIdentityId, rule.requirement);
      rulesByAccount.set(rule.accountIdentityId, levels);
    }
    const accepted: AcceptedReferenceRules = {
      tenantId,
      chartVersionId: snapshot.chartVersionId,
      chartVersionNumber: snapshot.chartVersionNumber,
      digest,
      acceptedAt: acceptedAt.toISOString(),
      rulesByAccount,
      activeValueIds: new Set(
        snapshot.values.filter((value) => value.isActive).map((value) => value.valueId)
      ),
    };
    this.byVersion.set(keyOf(tenantId, snapshot.chartVersionId), accepted);
    return accepted;
  }

  /** The accepted state for one pinned chart version, or `null` when none was ever accepted in this process. */
  rulesFor(tenantId: string, chartVersionId: string): AcceptedReferenceRules | null {
    return this.byVersion.get(keyOf(tenantId, chartVersionId)) ?? null;
  }

  /** Record that a book accepted a version. Used for ordering refusal and for drift's observed revision. */
  noteBookVersion(
    tenantId: string,
    bookId: string,
    chartVersionId: string,
    chartVersionNumber: number
  ): void {
    this.byBook.set(bookKeyOf(tenantId, bookId), { chartVersionId, chartVersionNumber });
  }

  /** The highest revision this book accepted, or `null`. Never inferred from a UUID (`§8.3`). */
  acceptedVersionNumber(tenantId: string, bookId: string): number | null {
    return this.byBook.get(bookKeyOf(tenantId, bookId))?.chartVersionNumber ?? null;
  }

  /** The chart version this book last accepted, or `null`. */
  acceptedChartVersionId(tenantId: string, bookId: string): string | null {
    return this.byBook.get(bookKeyOf(tenantId, bookId))?.chartVersionId ?? null;
  }

  /** Evidence for a test or an operator: how many versions this process currently holds rules for. */
  acceptedVersionCount(): number {
    return this.byVersion.size;
  }

  /** Drop every accepted state. Used by tests, and by a composition root that wants a cold start. */
  reset(): void {
    this.byVersion.clear();
    this.byBook.clear();
  }
}

