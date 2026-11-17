/**
 * STAGE 9 · WP-D — THE ACCOUNTING REFERENCE PROJECTION: refresh, drift, repair.
 *
 * WHAT IT IS, AND WHAT IT DELIBERATELY IS NOT. This is a DEDICATED service for the two projection tables §8.1
 * names — `accounting_account_reference` and `accounting_dimension_reference`. It is NOT
 * `accounting-projection.service.ts`, which rebuilds the derived BALANCE cache from posted journal lines and keeps
 * that job: a reference refresh and a balance rebuild answer different questions, and merging them would give one
 * file two owners and two transactions.
 *
 * WHAT IT WRITES, AND WHERE. Only `accounting_db`, only inside ONE local transaction, only by upsert on each
 * table's schema-declared composite key. No migration was added, no column was added, no master table was created,
 * and nothing from `finance_db` is read here — a snapshot ARRIVES as a validated value.
 *
 * THE FOUR THINGS THIS SERVICE WILL NOT DO, EACH BECAUSE THE SCHEMA OR THE MISSION FORBIDS IT
 * ------------------------------------------------------------------------------------------
 *   1. It never writes a row for another tenant or another book: the tenant comes from the request, and the book is
 *      re-read tenant-scoped inside the transaction and must be PINNED to the snapshot's chart version.
 *   2. It never deletes a reference the LEDGER still references. The projection tables store no code snapshot in
 *      the line tables, so the projection row is the only place a historical code and title can be read from; such a
 *      reference is RETAINED (and its account marked non-posting-capable, the one eligibility field the schema has)
 *      and REPORTED as `RETAINED_HISTORICAL_*` rather than removed.
 *   3. It never invents a disabled flag: `accounting_account_reference` has no active column, so a deactivated
 *      account is expressed through `is_posting_capable`, which is exactly the field the posting writer already
 *      refuses on (`ACCOUNTING_ACCOUNT_NOT_POSTABLE`).
 *   4. It never claims to persist the rule matrix. See `accounting-reference-rules.ts` for the mechanism and the
 *      recorded limitation.
 */
import { Injectable } from '@nestjs/common';
import { AccountingUnitOfWork } from '../database/accounting-transaction';
import type { AccountingTransactionHandle } from '../database/accounting-transaction';
import {
  AccountingPostingRepository,
  type AccountReferenceWrite,
  type DimensionReferenceWrite,
} from './accounting-posting.repository';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';
import { assertBookScope, requireTenant } from './accounting-posting.actor';
import { AccountingReferenceRuleRegistry } from './accounting-reference-rules';
import {
  financialReferenceRuleDigest,
  validateFinancialReferenceSnapshot,
  type FinancialReferenceSnapshot,
} from '../../../bridges/financial-reference/financial-reference.contract';
import {
  detectReferenceDrift,
  projectedPostingCapable,
  type ReferenceDriftReport,
} from '../../../bridges/financial-reference/financial-reference.drift';
import type {
  AccountingReferenceProjectionPort,
  ReferenceProjectionRequest,
  ReferenceRefreshReport,
  ReferenceRepairReport,
} from '../../../bridges/financial-reference/financial-reference.ports';
import type { AccountingActor } from './accounting-posting.types';

/**
 * The actor this service presents when a SYSTEM refresh (not an HTTP request) drives it.
 *
 * WHY THAT IS NOT A FABRICATED SCOPE. The scope is not trusted — it is PROVED, one line later: the book is re-read
 * inside the transaction with the tenant in the predicate, so a request naming another tenant's book resolves to no
 * book at all and is refused. The production source of an operator's book scope is
 * `AccountingBookAccessResolver` (`WP-B`), and the scoped entry points below take an `AccountingActor` for callers
 * that have one.
 */
export const WP_D_REFERENCE_SYSTEM_USER = 'accounting-reference-refresh';

/**
 * The account rows one published version projects to: exactly the columns the projection table declares.
 *
 * THE ONE DERIVATION, STATED: `is_posting_capable` is `isPosting AND isActive AND tierIsPostingCapable`. The three
 * are three different Financial facts (`FinancialAccount.isPosting`, its `isActive`, and the LADDER's
 * `isPostingCapable`), and the projection has one eligibility column — so the combination happens ONCE, here, and a
 * deactivated account or a ladder tier that refuses posting both arrive at the writer as the same refusal it
 * already raises (`ACCOUNTING_ACCOUNT_NOT_POSTABLE`).
 */
function buildAccountRows(
  snapshot: FinancialReferenceSnapshot,
  tenantId: string,
  refreshedAt: Date
): AccountReferenceWrite[] {
  return snapshot.accounts.map((account) => ({
    tenantId,
    refreshedAt,
    accountIdentityId: account.accountIdentityId,
    chartVersionId: snapshot.chartVersionId,
    code: account.code,
    title: account.title,
    tierOrdinal: account.tierOrdinal,
    isPostingCapable: projectedPostingCapable(account),
    isControl: account.isControl,
    normalBalance: account.nature,
  }));
}

/**
 * The dimension rows one published version projects to.
 *
 * THE VERSION'S LEVEL CARRIES `ordinal` AND `valueKind`; THE VALUE CARRIES `code` AND `title`. Financial versions
 * the LEVELS and not the VALUES, so this is the only place the two are joined — and it is a join in the CONTRACT,
 * never across databases.
 */
function buildDimensionRows(
  snapshot: FinancialReferenceSnapshot,
  tenantId: string,
  refreshedAt: Date
): DimensionReferenceWrite[] {
  const levelByIdentity = new Map(snapshot.levels.map((level) => [level.levelIdentityId, level]));
  const rows: DimensionReferenceWrite[] = [];
  for (const value of snapshot.values) {
    if (!value.isActive) continue;
    const level = levelByIdentity.get(value.levelIdentityId);
    if (!level) continue;
    rows.push({
      tenantId,
      refreshedAt,
      dimensionValueId: value.valueId,
      levelIdentityId: value.levelIdentityId,
      levelOrdinal: level.ordinal,
      code: value.code,
      title: value.title,
      valueKind: level.valueKind,
      parentValueId: value.parentValueId,
    });
  }
  return rows;
}

/** The seven columns a projected account row is COMPARED on. `refreshed_at` is deliberately not one of them. */
function accountDiffers(existing: ProjectedAccountComparable, desired: AccountReferenceWrite): boolean {
  return (
    existing.chartVersionId !== desired.chartVersionId ||
    existing.code !== desired.code ||
    existing.title !== desired.title ||
    existing.tierOrdinal !== desired.tierOrdinal ||
    existing.isPostingCapable !== desired.isPostingCapable ||
    existing.isControl !== desired.isControl ||
    existing.normalBalance !== desired.normalBalance
  );
}

/** The seven columns a projected dimension row is COMPARED on. */
function dimensionDiffers(
  existing: ProjectedDimensionComparable,
  desired: DimensionReferenceWrite
): boolean {
  return (
    existing.levelIdentityId !== desired.levelIdentityId ||
    existing.levelOrdinal !== desired.levelOrdinal ||
    existing.code !== desired.code ||
    existing.title !== desired.title ||
    existing.valueKind !== desired.valueKind ||
    existing.parentValueId !== desired.parentValueId
  );
}

/** A row the projection already holds, reduced to the fields a difference is decided on. */
interface ProjectedAccountComparable {
  readonly accountIdentityId: string;
  readonly chartVersionId: string;
  readonly code: string;
  readonly title: string;
  readonly tierOrdinal: number;
  readonly isPostingCapable: boolean;
  readonly isControl: boolean;
  readonly normalBalance: string;
}

/** The same, for the dimension projection. */
interface ProjectedDimensionComparable {
  readonly dimensionValueId: string;
  readonly levelIdentityId: string;
  readonly levelOrdinal: number;
  readonly code: string;
  readonly title: string;
  readonly valueKind: string;
  readonly parentValueId: string | null;
}

@Injectable()
export class AccountingReferenceProjectionService implements AccountingReferenceProjectionPort {
  constructor(
    private readonly unitOfWork: AccountingUnitOfWork,
    private readonly repository: AccountingPostingRepository,
    private readonly registry: AccountingReferenceRuleRegistry
  ) {}

  /** The port's refresh. The request's tenant/book pair becomes the actor this service then PROVES. */
  async refresh(request: ReferenceProjectionRequest): Promise<ReferenceRefreshReport> {
    return this.refreshFor(this.actorFor(request.tenantId, request.bookId), request);
  }

  /** The scoped refresh, for a caller that already holds an actor. */
  async refreshFor(
    actor: AccountingActor,
    request: ReferenceProjectionRequest
  ): Promise<ReferenceRefreshReport> {
    requireTenant(actor);
    assertBookScope(actor, request.bookId);
    const snapshot = this.assertContract(request.snapshot);
    if (actor.tenantId !== snapshot.tenantId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REFERENCE_BOOK_MISMATCH,
        'The snapshot belongs to another tenant than the book this refresh is scoped to.',
        { bookId: request.bookId }
      );
    }

    const refreshedAt = new Date();
    const digest = financialReferenceRuleDigest(snapshot);
    const report = await this.unitOfWork.run(async (tx) => {
      const book = await this.repository.findBook(tx, actor.tenantId, request.bookId);
      if (!book) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
          'That book does not exist in this tenant.',
          { bookId: request.bookId }
        );
      }
      if (book.chartVersionId !== snapshot.chartVersionId) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REFERENCE_BOOK_MISMATCH,
          `The book is pinned to chart version ${book.chartVersionId}, and the snapshot states ${snapshot.chartVersionId}.`,
          { bookId: request.bookId }
        );
      }
      const acceptedNumber = this.registry.acceptedVersionNumber(actor.tenantId, request.bookId);
      if (acceptedNumber !== null && snapshot.chartVersionNumber < acceptedNumber) {
        throw postingError(
          ACCOUNTING_POSTING_ERROR.REFERENCE_VERSION_STALE,
          `Revision ${snapshot.chartVersionNumber} is older than the revision ${acceptedNumber} this book already accepted.`,
          { bookId: request.bookId }
        );
      }
      return this.applySnapshot(tx, actor.tenantId, request.bookId, snapshot, digest, refreshedAt);
    });

    // THE ACCEPTED STATE IS PUBLISHED ONLY AFTER THE TRANSACTION COMMITTED. A rolled-back refresh must not leave
    // the posting path enforcing a rule matrix that was never written.
    this.registry.accept(actor.tenantId, snapshot, digest, refreshedAt);
    this.registry.noteBookVersion(
      actor.tenantId,
      request.bookId,
      snapshot.chartVersionId,
      snapshot.chartVersionNumber
    );
    return report;
  }

  /** The port's drift question: the published truth against the rows Accounting holds. Read-only on both sides. */
  async drift(request: ReferenceProjectionRequest): Promise<ReferenceDriftReport> {
    return this.driftFor(this.actorFor(request.tenantId, request.bookId), request);
  }

  async driftFor(
    actor: AccountingActor,
    request: ReferenceProjectionRequest
  ): Promise<ReferenceDriftReport> {
    requireTenant(actor);
    assertBookScope(actor, request.bookId);
    const snapshot = this.assertContract(request.snapshot);
    return this.unitOfWork.run(async (tx) => {
      await this.assertBookPin(tx, actor.tenantId, request.bookId, snapshot);
      return this.compare(tx, actor.tenantId, request.bookId, snapshot);
    });
  }

  /** §10.1 — repair is a refresh through the SAME transaction, followed by the comparison that proves it. */
  async repair(request: ReferenceProjectionRequest): Promise<ReferenceRepairReport> {
    return this.repairFor(this.actorFor(request.tenantId, request.bookId), request);
  }

  async repairFor(
    actor: AccountingActor,
    request: ReferenceProjectionRequest
  ): Promise<ReferenceRepairReport> {
    const refresh = await this.refreshFor(actor, request);
    const drift = await this.driftFor(actor, request);
    return { refresh, drift };
  }

  /** Diagnostics for a test, an operator or a report: the rule state this process holds for one version. */
  acceptedRules(tenantId: string, chartVersionId: string) {
    return this.registry.rulesFor(tenantId, chartVersionId);
  }

  /** The actor a system refresh presents. Its scope is proved by the book read, never assumed. */
  private actorFor(tenantId: string, bookId: string): AccountingActor {
    return {
      tenantId,
      userId: WP_D_REFERENCE_SYSTEM_USER,
      authorizedBookIds: bookId ? [bookId] : [],
    };
  }

  /** The contract's own validator, so an invalid snapshot can never reach a write. */
  private assertContract(input: FinancialReferenceSnapshot): FinancialReferenceSnapshot {
    const validation = validateFinancialReferenceSnapshot(input);
    if (!validation.ok) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REFERENCE_CONTRACT_INVALID,
        `The reference contract is not valid: ${validation.code}.`,
        { failure: validation.code }
      );
    }
    return validation.snapshot;
  }

  /**
   * APPLY one validated snapshot to the two projections, INSIDE the caller's transaction.
   *
   * THE ORDER OF THE FOUR GROUPS IS THE DESIGN:
   *   1. upsert every row whose stored value DIFFERS (a newly created row differs from nothing);
   *   2. ask the LEDGER which references it still names — the only authority on whether a row may be removed;
   *   3. RETAIN those, expressing a deactivated account through `is_posting_capable` (the eligibility field the
   *      schema actually has) so new posting is blocked while the code and title stay readable;
   *   4. remove the rest, which nothing can be reading.
   *
   * `idempotent` is COMPUTED from the writes that actually happened, so a second identical refresh reports
   * `idempotent: true` and touches no row.
   */
  private async applySnapshot(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    snapshot: FinancialReferenceSnapshot,
    digest: string,
    refreshedAt: Date
  ): Promise<ReferenceRefreshReport> {
    const desiredAccounts = buildAccountRows(snapshot, tenantId, refreshedAt);
    const desiredDimensions = buildDimensionRows(snapshot, tenantId, refreshedAt);
    const existingAccounts = await this.repository.listAccountReferences(handle, tenantId);
    const existingDimensions = await this.repository.listDimensionReferences(handle, tenantId);
    const existingAccountById = new Map(existingAccounts.map((row) => [row.accountIdentityId, row]));
    const desiredAccountIds = new Set(desiredAccounts.map((row) => row.accountIdentityId));
    const desiredDimensionIds = new Set(desiredDimensions.map((row) => row.dimensionValueId));

    const changedAccounts = desiredAccounts.filter((row) => {
      const existing = existingAccountById.get(row.accountIdentityId);
      return !existing || accountDiffers(existing, row);
    });
    const staleAccountIds = existingAccounts
      .filter((row) => !desiredAccountIds.has(row.accountIdentityId))
      .map((row) => row.accountIdentityId);
    const accountEvidence = await this.repository.countPostedLinesByAccount(handle, tenantId, staleAccountIds);
    const removedAccountIds: string[] = [];
    const accountRetentions: AccountReferenceWrite[] = [];
    let accountsRetainedForHistory = 0;
    for (const accountIdentityId of staleAccountIds) {
      const existing = existingAccountById.get(accountIdentityId);
      if (!existing) continue;
      if ((accountEvidence.get(accountIdentityId) ?? 0) === 0) {
        removedAccountIds.push(accountIdentityId);
        continue;
      }
      // RETAINED FOR HISTORY: the row stays because a posted line names it, and the ledger's line table stores no
      // code snapshot — removing it would delete the only place its code and title can be read from.
      accountsRetainedForHistory += 1;
      if (existing.isPostingCapable) {
        accountRetentions.push({ ...existing, tenantId, refreshedAt, isPostingCapable: false });
      }
    }

    const accountWrites = [...changedAccounts, ...accountRetentions];
    const accountsUpserted =
      accountWrites.length === 0 ? 0 : await this.repository.upsertAccountReferences(handle, accountWrites);
    const accountsRemoved = await this.repository.deleteAccountReferences(handle, tenantId, removedAccountIds);

    const existingDimensionById = new Map(existingDimensions.map((row) => [row.dimensionValueId, row]));
    const changedDimensions = desiredDimensions.filter((row) => {
      const existing = existingDimensionById.get(row.dimensionValueId);
      return !existing || dimensionDiffers(existing, row);
    });
    const staleDimensionIds = existingDimensions
      .filter((row) => !desiredDimensionIds.has(row.dimensionValueId))
      .map((row) => row.dimensionValueId);
    const dimensionEvidence = await this.repository.countPostedLinesByDimensionValue(
      handle,
      tenantId,
      staleDimensionIds
    );
    const dimensionsRetainedForHistory = staleDimensionIds.filter(
      (dimensionValueId) => (dimensionEvidence.get(dimensionValueId) ?? 0) > 0
    ).length;
    const removableDimensionIds = staleDimensionIds.filter(
      (dimensionValueId) => (dimensionEvidence.get(dimensionValueId) ?? 0) === 0
    );
    const dimensionsUpserted =
      changedDimensions.length === 0
        ? 0
        : await this.repository.upsertDimensionReferences(handle, changedDimensions);
    const dimensionsRemoved = await this.repository.deleteDimensionReferences(
      handle,
      tenantId,
      removableDimensionIds
    );

    return {
      tenantId,
      bookId,
      chartVersionId: snapshot.chartVersionId,
      chartVersionNumber: snapshot.chartVersionNumber,
      accountsUpserted,
      accountsRemoved,
      accountsRetainedForHistory,
      dimensionsUpserted,
      dimensionsRemoved,
      dimensionsRetainedForHistory,
      rulesAccepted: snapshot.rules.length,
      ruleDigest: digest,
      refreshedAt: refreshedAt.toISOString(),
      idempotent:
        accountsUpserted === 0 &&
        accountsRemoved === 0 &&
        dimensionsUpserted === 0 &&
        dimensionsRemoved === 0,
    };
  }

  /** §10 — the comparison itself, with the two sets only the ledger can decide. */
  private async compare(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    snapshot: FinancialReferenceSnapshot
  ): Promise<ReferenceDriftReport> {
    const accounts = await this.repository.listAccountReferences(handle, tenantId);
    const dimensions = await this.repository.listDimensionReferences(handle, tenantId);
    const publishedAccountIds = new Set(snapshot.accounts.map((account) => account.accountIdentityId));
    const publishedValueIds = new Set(
      snapshot.values.filter((value) => value.isActive).map((value) => value.valueId)
    );
    const extraAccountIds = accounts
      .filter((row) => !publishedAccountIds.has(row.accountIdentityId))
      .map((row) => row.accountIdentityId);
    const extraDimensionIds = dimensions
      .filter((row) => !publishedValueIds.has(row.dimensionValueId))
      .map((row) => row.dimensionValueId);
    const accountEvidence = await this.repository.countPostedLinesByAccount(
      handle,
      tenantId,
      extraAccountIds
    );
    const dimensionEvidence = await this.repository.countPostedLinesByDimensionValue(
      handle,
      tenantId,
      extraDimensionIds
    );
    const accepted = this.registry.rulesFor(tenantId, snapshot.chartVersionId);
    return detectReferenceDrift({
      snapshot,
      projectedAccounts: accounts,
      projectedDimensions: dimensions,
      retainedAccountIds: extraAccountIds.filter((id) => (accountEvidence.get(id) ?? 0) > 0),
      retainedDimensionValueIds: extraDimensionIds.filter((id) => (dimensionEvidence.get(id) ?? 0) > 0),
      acceptedRuleDigest: accepted ? accepted.digest : null,
      expectedRuleDigest: financialReferenceRuleDigest(snapshot),
      acceptedVersionNumber: this.registry.acceptedVersionNumber(tenantId, bookId),
    });
  }

  /** The book must exist, belong to this tenant, and be PINNED to the snapshot's chart version. */
  private async assertBookPin(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    snapshot: FinancialReferenceSnapshot
  ): Promise<void> {
    const book = await this.repository.findBook(handle, tenantId, bookId);
    if (!book) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.BOOK_NOT_FOUND,
        'That book does not exist in this tenant.',
        { bookId }
      );
    }
    if (book.chartVersionId !== snapshot.chartVersionId) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.REFERENCE_BOOK_MISMATCH,
        `The book is pinned to chart version ${book.chartVersionId}, and the snapshot states ${snapshot.chartVersionId}.`,
        { bookId }
      );
    }
  }
}

