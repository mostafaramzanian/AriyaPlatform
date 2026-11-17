/**
 * STAGE 8 — GENERAL LEDGER CORE: the Accounting posting repository — **the ONE file in this repository whose
 * code writes a journal-family row** (`AC-ARCH-05`).
 *
 * WHY ONE FILE, AND WHY THE GUARD MEASURES FILES. The ledger's integrity does not rest on the tables; it rests
 * on the claim that one code path writes journal rows, and that it is the path which enforces balance
 * (`INV-01`), the period gate (`DR-04`), the R-A parent-consistency assertion (`INV-15`) and idempotency
 * (`U-08`/`U-09`). `accounting-posting-writer.spec.ts` measures the call-site files against a DECLARATION, so
 * the count is a contract a reviewer sees change. Stage 7 declared **zero**; Stage 8 declares **this file**,
 * and the comment there records the measurement correction that made the detector able to see it at all.
 *
 * THE RAW STATEMENTS, AND WHY EACH ONE MUST BE RAW. Prisma has no row-lock primitive, no atomic
 * increment-and-return and no conflict-safe insert that reports a collision as a VALUE, so four statements cannot
 * be expressed in the client's own vocabulary:
 *   * `lockPeriod` — `SELECT … FOR UPDATE` on the period row. **This is the DR-04 gate** (`INV-L4`): a period
 *     read before the transaction is not a gate, because a concurrent close commits between the read and the
 *     write. The lock makes the two meet.
 *   * `lockEntry` — the same statement on the entry row, so a draft edit and a posting of the same entry
 *     serialise on one row instead of racing through a status predicate.
 *   * `allocateEntryNumber` — `INSERT … ON CONFLICT … DO UPDATE … RETURNING`, the counter row of `CD-18`.
 *     `UPDATE … RETURNING` is what makes gapless numbering a database fact rather than a hope.
 *   * `claimPostingResult` — `INSERT … ON CONFLICT (…) DO NOTHING RETURNING …`, the `U-09` idempotency claim.
 *     Raw because the DELEGATE reports a collision by RAISING, and a raised unique violation ABORTS the
 *     interactive transaction — so the replay resolution that must follow could only fail with `25P02`
 *     (`S8-DEF-2`). A statement that answers "already claimed" as a MISSING ROW leaves the transaction usable.
 *
 * WHAT IS DELIBERATELY NOT IN THIS FILE: no `update` or `delete` on `accounting_journal_line`,
 * `accounting_journal_line_dimension`, `accounting_posting_result`, `accounting_reversal`,
 * `accounting_adjustment` or a POSTED entry. The line rows a DRAFT owns are replaced (delete + insert **inside
 * the caller's transaction**, only after the entry is proven `DRAFT` under its row lock); every posted row is
 * immutable by construction, and the guard asserts the absence is real rather than intended.
 */
import { Prisma } from '../../../generated/accounting-client';
import {
  AccountingTransactionHandle,
  unwrapAccountingTransaction,
} from '../database/accounting-transaction';
import type { ValidatedLine } from './accounting-entry-rules';
import { buildDimensionKey } from './accounting-entry-rules';
import { ACCOUNTING_POSTING_ERROR, postingError } from './accounting-posting.errors';

/**
 * The book facts the pipeline needs: the currency it posts into, its lifecycle state, and the two facts rounding
 * needs — the policy (`NONE` refuses a finer amount, `LINE` rounds and carries a residue) and the account a residue
 * is posted to (`WP-E`, `10` §D.5).
 */
export interface BookRow {
  readonly id: string;
  readonly status: string;
  readonly legalEntityId: string;
  readonly chartVersionId: string;
  readonly functionalCurrencyCode: string;
  readonly roundingPolicy: string;
  readonly roundingDifferenceAccountId: string;
}

/** One row of `accounting_account_reference`, as the projection writes and reads it (`WP-D`). */
export interface AccountReferenceRow {
  readonly accountIdentityId: string;
  readonly chartVersionId: string;
  readonly code: string;
  readonly title: string;
  readonly tierOrdinal: number;
  readonly isPostingCapable: boolean;
  readonly isControl: boolean;
  readonly normalBalance: string;
}

/** What one account-reference upsert states. `refreshedAt` is supplied once per refresh, not per row. */
export interface AccountReferenceWrite extends AccountReferenceRow {
  readonly tenantId: string;
  readonly refreshedAt: Date;
}

/** One row of `accounting_dimension_reference`, as the projection writes and reads it (`WP-D`). */
export interface DimensionReferenceRow {
  readonly dimensionValueId: string;
  readonly levelIdentityId: string;
  readonly levelOrdinal: number;
  readonly code: string;
  readonly title: string;
  readonly valueKind: string;
  readonly parentValueId: string | null;
}

/** What one dimension-reference upsert states. */
export interface DimensionReferenceWrite extends DimensionReferenceRow {
  readonly tenantId: string;
  readonly refreshedAt: Date;
}

/** The candidate period found by date, before any lock. Explicitly NOT the gate (`10` §C.1 step 4). */
export interface PeriodCandidate {
  readonly id: string;
  readonly startDate: Date;
  readonly endDate: Date;
  readonly fiscalYearId: string;
}

/** The period row as the lock returned it — the state the gate re-asserts against (`I-09`). */
export interface LockedPeriod {
  readonly id: string;
  readonly status: string;
  readonly startDate: Date;
  readonly endDate: Date;
  readonly fiscalYearId: string;
}

/** The lowest-scope facts a posting needs from an entry, whichever arm created it. */
export interface EntryPostingRow {
  readonly id: string;
  readonly journalId: string;
  readonly periodId: string;
  readonly entryNumber: bigint;
  readonly status: string;
  readonly entryType: string;
  readonly businessDate: Date;
  readonly createdByUserId: string;
  readonly updatedAt: Date;
}

/** A stored line, read back for the idempotency digest and for reversal construction. */
export interface StoredLine {
  readonly lineNo: number;
  readonly accountIdentityId: string;
  readonly debit: Prisma.Decimal;
  readonly credit: Prisma.Decimal;
  readonly currencyCode: string | null;
  readonly foreignAmount: Prisma.Decimal | null;
  readonly rate: Prisma.Decimal | null;
  readonly partyRef: string | null;
  readonly dimensions: readonly { levelIdentityId: string; valueId: string; levelOrdinal: number }[];
}

/**
 * The AUTHORITATIVE provenance a correction must carry forward (`INV-L7`, the five fields of
 * `accounting_journal_entry_provenance_check`).
 *
 * WHY THIS IS READ RATHER THAN RESTATED. A reversal must not invent the rule version of the entry it reverses,
 * and it must not take one from the application's own version string: the rule version that produced the
 * ORIGINAL posting is the only value that keeps the correction's provenance true. This row is how the writer
 * obtains it — and `null` here is meaningful, because it means the original carries none (`S8-DEF-1`).
 */
export interface EntryProvenanceRow {
  readonly sourceContext: string | null;
  readonly sourceType: string | null;
  readonly sourceId: string | null;
  readonly sourceState: string | null;
  readonly ruleVersion: string | null;
}

/** The accounting-side record of one posting attempt (`U-09`): the C2/C3/C5 surface, never deleted. */
export interface PostingResultRow {
  readonly id: string;
  readonly status: string;
  readonly entryId: string | null;
  readonly errorCode: string | null;
  readonly attempts: number;
  readonly sourceContext: string | null;
  readonly sourceDocumentId: string | null;
}
/**
 * The maker-checker record as the POSTING GATE reads it (`SOD-01`, WP-C).
 *
 * It carries WHO decided, WHEN, for WHICH subject and with WHICH decision — the facts that turn consent into
 * something checkable instead of something claimed. `seq` and `reason` are deliberately absent from this shape: the
 * gate validates consent, and neither a position in a sequence nor a free-text reason authorises or forbids a
 * posting. The narrow row is also why this interface exists at all — a `select` that returned the whole table would
 * invite a later reader to treat an unvalidated column as authority.
 */
export interface ApprovalRow {
  readonly id: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly decision: string;
  readonly preparedByUserId: string;
  readonly approverUserId: string;
  readonly decidedAt: Date;
}
/**
 * The reads, and the three raw statements.
 *
 * EVERY METHOD TAKES `tenantId` AND EVERY STATEMENT CARRIES IT (`11` §I.4): the tenant comes from the
 * server-side actor, never from a DTO, and the scoping is at the data-access boundary rather than in a
 * controller guard, because a guard protects one door and this repository is the room.
 */
export class AccountingPostingRepository {
  /** The book, tenant-scoped. A foreign-tenant id resolves to `null` — the same answer as an absent one. */
  async findBook(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<BookRow | null> {
    return unwrapAccountingTransaction(handle).accountingBook.findFirst({
      where: { tenantId, id: bookId },
      select: {
        id: true,
        status: true,
        legalEntityId: true,
        chartVersionId: true,
        functionalCurrencyCode: true,
        roundingPolicy: true,
        roundingDifferenceAccountId: true,
      },
    });
  }

  /**
   * FL-015 — the durable form of "Accounting accepted this chart": the projection rows a successful
   * reference refresh wrote for exactly this chart version. Posting-capable flags are returned so a
   * caller can refuse a mapping that names a non-postable or absent account.
   */
  async listAcceptedAccountReferences(
    handle: AccountingTransactionHandle,
    tenantId: string,
    chartVersionId: string,
    accountIdentityIds: readonly string[]
  ): Promise<{ total: number; rows: { accountIdentityId: string; isPostingCapable: boolean }[] }> {
    const client = unwrapAccountingTransaction(handle);
    const [total, rows] = await Promise.all([
      client.accountReference.count({ where: { tenantId, chartVersionId } }),
      client.accountReference.findMany({
        where: { tenantId, chartVersionId, accountIdentityId: { in: [...accountIdentityIds] } },
        select: { accountIdentityId: true, isPostingCapable: true },
      }),
    ]);
    return { total, rows };
  }

  async listEligiblePolicyBooks(
    handle: AccountingTransactionHandle,
    tenantId: string,
    authorizedBookIds: readonly string[],
    afterBookId?: string
  ) {
    return unwrapAccountingTransaction(handle).accountingBook.findMany({
      where: {
        tenantId,
        id: { in: [...authorizedBookIds], ...(afterBookId ? { gt: afterBookId } : {}) },
        status: 'ACTIVE',
        legalEntity: { is: { tenantId, status: 'ACTIVE' } },
      },
      select: {
        id: true,
        legalEntityId: true,
        framework: true,
        chartVersionId: true,
        legalEntity: { select: { name: true } },
      },
      orderBy: { id: 'asc' },
      take: 101,
    });
  }

  async findEligiblePolicyBook(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ) {
    return unwrapAccountingTransaction(handle).accountingBook.findFirst({
      where: {
        tenantId,
        id: bookId,
        status: 'ACTIVE',
        legalEntity: { is: { tenantId, status: 'ACTIVE' } },
      },
      select: {
        id: true,
        legalEntityId: true,
        framework: true,
        chartVersionId: true,
        legalEntity: { select: { name: true } },
      },
    });
  }

  /** The legal entity a book points at, tenant-scoped: `INV-02`'s `ACTIVE` check reads it. */
  async findLegalEntityStatus(
    handle: AccountingTransactionHandle,
    tenantId: string,
    legalEntityId: string
  ): Promise<string | null> {
    const row = await unwrapAccountingTransaction(handle).legalEntity.findFirst({
      where: { tenantId, id: legalEntityId },
      select: { status: true },
    });
    return row?.status ?? null;
  }

  /** The named register an entry is numbered in (`U-06` scope: tenant *and* book). */
  async findJournalRegister(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    journalId: string
  ): Promise<{ id: string; code: string } | null> {
    return unwrapAccountingTransaction(handle).journal.findFirst({
      where: { tenantId, bookId, id: journalId },
      select: { id: true, code: true },
    });
  }

  /** Step 4 — the PRELIMINARY lookup that produces a friendly `ACCOUNTING_PERIOD_NOT_FOUND`. Not the gate. */
  async findPeriodForDate(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    businessDate: Date
  ): Promise<PeriodCandidate | null> {
    return unwrapAccountingTransaction(handle).accountingPeriod.findFirst({
      where: { tenantId, bookId, startDate: { lte: businessDate }, endDate: { gte: businessDate } },
      select: { id: true, startDate: true, endDate: true, fiscalYearId: true },
    });
  }

  /**
   * Step 5 — **the DR-04 gate**: the period row, LOCKED `FOR UPDATE`, read inside the posting transaction.
   *
   * The lock is the guarantee and the predicate is the scope: `tenant_id` and `book_id` are in the `WHERE`, so
   * a period id from another tenant or another book resolves to `null` and the caller answers the same
   * not-found it would for an absent id. Two concurrent postings into one period serialise here; a concurrent
   * close serialises here; and the re-assert that follows the lock reads the COMMITTED status, which is the
   * only reading that can be trusted (`08` §5.4, both commit orders).
   */
  async lockPeriod(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    periodId: string
  ): Promise<LockedPeriod | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      Array<{ id: string; status: string; start_date: Date; end_date: Date; fiscal_year_id: string }>
    >`
      SELECT "id", "status"::text AS "status", "start_date", "end_date", "fiscal_year_id"
      FROM "accounting_period"
      WHERE "tenant_id" = ${tenantId} AND "book_id" = ${bookId}::uuid AND "id" = ${periodId}::uuid
      FOR UPDATE`;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      startDate: row.start_date,
      endDate: row.end_date,
      fiscalYearId: row.fiscal_year_id,
    };
  }

  /**
   * The entry row, LOCKED `FOR UPDATE` — the second lock of the ordering `C.2` fixes (period, then entry).
   *
   * The lock is what makes a draft edit and a posting of the same entry mutually exclusive rather than
   * interleaved: without it, a status predicate in an `UPDATE` still lets a line replacement land between the
   * posting's read of the lines and its write of them.
   */
  async lockEntry(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ): Promise<EntryPostingRow | null> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      Array<{
        id: string;
        journal_id: string;
        period_id: string;
        entry_number: bigint;
        status: string;
        entry_type: string;
        business_date: Date;
        created_by_user_id: string;
        updated_at: Date;
      }>
    >`
      SELECT "id", "journal_id", "period_id", "entry_number", "status"::text AS "status",
             "entry_type"::text AS "entry_type", "business_date", "created_by_user_id", "updated_at"
      FROM "accounting_journal_entry"
      WHERE "tenant_id" = ${tenantId} AND "book_id" = ${bookId}::uuid AND "id" = ${entryId}::uuid
      FOR UPDATE`;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      journalId: row.journal_id,
      periodId: row.period_id,
      entryNumber: row.entry_number,
      status: row.status,
      entryType: row.entry_type,
      businessDate: row.business_date,
      createdByUserId: row.created_by_user_id,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Step 6 — the account projection, read INSIDE the transaction.
   *
   * The answer is authoritative for *this* database and only this one: `accounting_account_reference` is a
   * refreshable PROJECTION of the `finance_db` chart (`DC-12` statement 1), so an id it cannot resolve is
   * refused rather than guessed (`C7`, `ACCOUNTING_ACCOUNT_UNRESOLVED`). The pinned `chartVersionId` travels
   * back so the writer can compare it with the book's pin — an account from another chart version is not an
   * account of this book.
   */
  async findAccountReferences(
    handle: AccountingTransactionHandle,
    tenantId: string,
    accountIdentityIds: readonly string[]
  ): Promise<
    readonly {
      accountIdentityId: string;
      chartVersionId: string;
      isPostingCapable: boolean;
      normalBalance: string;
    }[]
  > {
    return unwrapAccountingTransaction(handle).accountReference.findMany({
      where: { tenantId, accountIdentityId: { in: [...accountIdentityIds] } },
      select: {
        accountIdentityId: true,
        chartVersionId: true,
        isPostingCapable: true,
        normalBalance: true,
      },
    });
  }

  /**
   * Step 7 — the dimension projection, read INSIDE the transaction.
   *
   * `FORBIDDEN` combinations are deliberately NOT stored: `INV-19` evaluates them against the rule matrix as
   * of the pinned chart version, and a table that stored the matrix would be a second copy of a Financial
   * decision. Stage 8 validates the RESOLVABILITY of every assignment (unknown value or unknown level ⇒
   * `ACCOUNTING_DIMENSION_INVALID`) and records the rule-matrix evaluation as an unresolved dependency, because
   * the projection carries no rule matrix to evaluate.
   */
  async findDimensionReferences(
    handle: AccountingTransactionHandle,
    tenantId: string,
    dimensionValueIds: readonly string[]
  ): Promise<
    readonly { dimensionValueId: string; levelIdentityId: string; levelOrdinal: number }[]
  > {
    return unwrapAccountingTransaction(handle).dimensionReference.findMany({
      where: { tenantId, dimensionValueId: { in: [...dimensionValueIds] } },
      select: { dimensionValueId: true, levelIdentityId: true, levelOrdinal: true },
    });
  }

  /**
   * WP-D — EVERY account-reference row of one tenant, as the projection holds it. The drift read.
   *
   * SCOPED BY TENANT ONLY, deliberately: drift compares the tenant's whole projected set against one published
   * version, so a query scoped by chart version could not see the rows that carry the WRONG version — which are
   * exactly the drift this read exists to find.
   */
  async listAccountReferences(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<readonly AccountReferenceRow[]> {
    return unwrapAccountingTransaction(handle).accountReference.findMany({
      where: { tenantId },
      select: {
        accountIdentityId: true,
        chartVersionId: true,
        code: true,
        title: true,
        tierOrdinal: true,
        isPostingCapable: true,
        isControl: true,
        normalBalance: true,
      },
      orderBy: { accountIdentityId: 'asc' },
    });
  }

  /** WP-D — every dimension-reference row of one tenant. The same tenant-scoped reasoning as the accounts. */
  async listDimensionReferences(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<readonly DimensionReferenceRow[]> {
    return unwrapAccountingTransaction(handle).dimensionReference.findMany({
      where: { tenantId },
      select: {
        dimensionValueId: true,
        levelIdentityId: true,
        levelOrdinal: true,
        code: true,
        title: true,
        valueKind: true,
        parentValueId: true,
      },
      orderBy: { dimensionValueId: 'asc' },
    });
  }

  /**
   * WP-D — upsert account references BY THEIR PRIMARY KEY, which is the idempotency (`U-21`).
   *
   * `upsert` and not `createMany`: a refresh must be able to CHANGE what a projection row says (a renamed account,
   * a new natural balance, a deactivation), and `ON CONFLICT DO NOTHING` would silently keep the stale row. The
   * conflict target is the schema's own composite key, so a second identical refresh updates the same rows and
   * creates none.
   */
  async upsertAccountReferences(
    handle: AccountingTransactionHandle,
    rows: readonly AccountReferenceWrite[]
  ): Promise<number> {
    const client = unwrapAccountingTransaction(handle);
    for (const row of rows) {
      const data = {
        chartVersionId: row.chartVersionId,
        code: row.code,
        title: row.title,
        tierOrdinal: row.tierOrdinal,
        isPostingCapable: row.isPostingCapable,
        isControl: row.isControl,
        normalBalance: row.normalBalance,
        refreshedAt: row.refreshedAt,
      };
      await client.accountReference.upsert({
        where: {
          tenantId_accountIdentityId: {
            tenantId: row.tenantId,
            accountIdentityId: row.accountIdentityId,
          },
        },
        create: { tenantId: row.tenantId, accountIdentityId: row.accountIdentityId, ...data },
        update: data,
      });
    }
    return rows.length;
  }

  /** WP-D — the same upsert discipline for the dimension projection, on its own composite key (`U-22`). */
  async upsertDimensionReferences(
    handle: AccountingTransactionHandle,
    rows: readonly DimensionReferenceWrite[]
  ): Promise<number> {
    const client = unwrapAccountingTransaction(handle);
    for (const row of rows) {
      const data = {
        levelIdentityId: row.levelIdentityId,
        levelOrdinal: row.levelOrdinal,
        code: row.code,
        title: row.title,
        valueKind: row.valueKind,
        parentValueId: row.parentValueId,
        refreshedAt: row.refreshedAt,
      };
      await client.dimensionReference.upsert({
        where: {
          tenantId_dimensionValueId: {
            tenantId: row.tenantId,
            dimensionValueId: row.dimensionValueId,
          },
        },
        create: { tenantId: row.tenantId, dimensionValueId: row.dimensionValueId, ...data },
        update: data,
      });
    }
    return rows.length;
  }

  /**
   * WP-D — remove the projection rows for references the published version no longer carries.
   *
   * WHY SOMEONE ELSE DECIDES *WHICH* IDs ARRIVE HERE. This statement deletes; the DECISION to delete belongs to the
   * service, which asks the ledger first (`countPostedLinesByAccount`). A reference a posted line still names is
   * NEVER passed to this method, because the ledger's line tables store ids and no code snapshot — deleting the
   * projection row would remove the only place its code and title can be read from.
   */
  async deleteAccountReferences(
    handle: AccountingTransactionHandle,
    tenantId: string,
    accountIdentityIds: readonly string[]
  ): Promise<number> {
    if (accountIdentityIds.length === 0) return 0;
    const result = await unwrapAccountingTransaction(handle).accountReference.deleteMany({
      where: { tenantId, accountIdentityId: { in: [...accountIdentityIds] } },
    });
    return result.count;
  }

  /** WP-D — the same guarded removal for the dimension projection. */
  async deleteDimensionReferences(
    handle: AccountingTransactionHandle,
    tenantId: string,
    dimensionValueIds: readonly string[]
  ): Promise<number> {
    if (dimensionValueIds.length === 0) return 0;
    const result = await unwrapAccountingTransaction(handle).dimensionReference.deleteMany({
      where: { tenantId, dimensionValueId: { in: [...dimensionValueIds] } },
    });
    return result.count;
  }

  /**
   * WP-D — how many posted journal lines name each of these accounts, tenant-scoped.
   *
   * `POSTED` AND `REVERSED` ARE NOT FILTERED, and that is deliberate: this count answers "is there any ledger
   * evidence that names this account?", which is the question that decides whether its reference row may be
   * removed. Every entry state counts as evidence.
   */
  async countPostedLinesByAccount(
    handle: AccountingTransactionHandle,
    tenantId: string,
    accountIdentityIds: readonly string[]
  ): Promise<ReadonlyMap<string, number>> {
    if (accountIdentityIds.length === 0) return new Map();
    const grouped = await unwrapAccountingTransaction(handle).journalLine.groupBy({
      by: ['accountIdentityId'],
      where: { tenantId, accountIdentityId: { in: [...accountIdentityIds] } },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.accountIdentityId, row._count._all]));
  }

  /** WP-D — the same evidence question for a dimension value, read from `accounting_journal_line_dimension`. */
  async countPostedLinesByDimensionValue(
    handle: AccountingTransactionHandle,
    tenantId: string,
    dimensionValueIds: readonly string[]
  ): Promise<ReadonlyMap<string, number>> {
    if (dimensionValueIds.length === 0) return new Map();
    const grouped = await unwrapAccountingTransaction(handle).journalLineDimension.groupBy({
      by: ['valueId'],
      where: { tenantId, valueId: { in: [...dimensionValueIds] } },
      _count: { _all: true },
    });
    return new Map(grouped.map((row) => [row.valueId, row._count._all]));
  }

  /** Step 8a — the currency catalogue. `exponent` is data (`0` for IRR, `2` for USD/EUR). */
  async findCurrency(
    handle: AccountingTransactionHandle,
    tenantId: string,
    isoCode: string
  ): Promise<{ isoCode: string; exponent: number; isActive: boolean } | null> {
    return unwrapAccountingTransaction(handle).currency.findFirst({
      where: { tenantId, isoCode },
      select: { isoCode: true, exponent: true, isActive: true },
    });
  }

  /**
   * Step 8b — the rate in force on the business date, newest first (the `I-14` lookup).
   *
   * DELIBERATELY NOT FILTERED BY `rate_type`, AND RECORDED AS SUCH. `10` §C.1 step 8 requires a rate lookup and
   * `09` §B§3.1 row 6 makes `rate_type` part of the unique key, but no ratified document fixes WHICH rate type
   * the posting path reads (the column is a plain `String` precisely because the contract does not enumerate its
   * values — `09`'s own list: `framework`, `rate_type`, `value_kind`, `normal_balance`). Filtering by a type
   * this module invented would be inventing a contract; filtering by none is the weakest correct statement, and
   * the exact authority of the rate of record is reported as an unresolved decision instead of being guessed.
   */
  async findRate(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    fromCode: string,
    toCode: string,
    effectiveDate: Date
  ): Promise<Prisma.Decimal | null> {
    const row = await unwrapAccountingTransaction(handle).exchangeRate.findFirst({
      where: { tenantId, bookId, fromCode, toCode, effectiveDate: { lte: effectiveDate } },
      select: { rate: true },
      orderBy: { effectiveDate: 'desc' },
    });
    return row?.rate ?? null;
  }
  /** The lines of an existing entry, WITH their dimensions, in `lineNo` order (the order `INV-20` needs). */
  async listEntryLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ): Promise<readonly (StoredLine & { readonly id: string; readonly bookId: string; readonly periodId: string })[]> {
    return unwrapAccountingTransaction(handle).journalLine.findMany({
      where: { tenantId, bookId, entryId },
      orderBy: { lineNo: 'asc' },
      select: {
        id: true,
        lineNo: true,
        bookId: true,
        periodId: true,
        accountIdentityId: true,
        debit: true,
        credit: true,
        currencyCode: true,
        foreignAmount: true,
        rate: true,
        partyRef: true,
        dimensions: {
          select: { levelIdentityId: true, valueId: true, levelOrdinal: true },
          orderBy: { levelOrdinal: 'asc' },
        },
      },
    });
  }

  /** The accounting-side record of an attempt (`U-09`). One row per (tenant, book, key), forever. */
  async findPostingResult(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    idempotencyKey: string
  ): Promise<PostingResultRow | null> {
    return unwrapAccountingTransaction(handle).postingResult.findFirst({
      where: { tenantId, bookId, idempotencyKey },
      select: {
        id: true,
        status: true,
        entryId: true,
        errorCode: true,
        attempts: true,
        sourceContext: true,
        sourceDocumentId: true,
      },
    });
  }

  /**
   * `CD-18` — the counter row, advanced and RETURNED inside the posting transaction.
   *
   * `INSERT … ON CONFLICT … DO UPDATE … RETURNING` is why gapless numbering is a database fact: the number is
   * read from the row the same statement just advanced, so two concurrent postings into one register-year can
   * never receive one number twice. A PostgreSQL sequence cannot express this (it is tenant-blind and
   * gap-prone by design), which is why the counter is a row and not a sequence.
   */
  async allocateEntryNumber(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    journalId: string,
    yearLabel: string
  ): Promise<bigint> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<Array<{ last_number: bigint }>>`
      INSERT INTO "accounting_document_counter"
        ("tenant_id", "book_id", "journal_id", "year_label", "last_number", "created_at", "updated_at")
      VALUES (${tenantId}, ${bookId}::uuid, ${journalId}::uuid, ${yearLabel}, 1, now(), now())
      ON CONFLICT ("tenant_id", "book_id", "journal_id", "year_label")
      DO UPDATE SET "last_number" = "accounting_document_counter"."last_number" + 1, "updated_at" = now()
      RETURNING "last_number"`;
    const row = rows[0];
    if (!row) {
      throw postingError(
        ACCOUNTING_POSTING_ERROR.NUMBER_ALLOCATION_FAILED,
        'The document-number counter could not be advanced.',
        { journalId, yearLabel }
      );
    }
    return row.last_number;
  }

  /**
   * Step 13 — the entry header.
   *
   * `entryNumber` is already inside `data`: either the draft that already owns one, or the number this
   * transaction just allocated. The writer never lets Prisma invent a number and never re-numbers an existing
   * row — `U-07` makes a duplicate impossible and `CD-18` makes a gap visible.
   */
  async createEntry(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.JournalEntryUncheckedCreateInput
  ): Promise<EntryPostingRow> {
    return unwrapAccountingTransaction(handle).journalEntry.create({
      data: { ...data, tenantId },
      select: {
        id: true,
        journalId: true,
        periodId: true,
        entryNumber: true,
        status: true,
        entryType: true,
        businessDate: true,
        createdByUserId: true,
        updatedAt: true,
      },
    });
  }

  /**
   * Step 14 — the lines and their dimensions, in ONE statement per line.
   *
   * `book_id` and `period_id` are parameters of THIS METHOD and are passed by the writer from the entry row it
   * just read or created — never from the command. That is the R-A assertion made structural: no caller can
   * state a book or a period for a line, so no caller can move one.
   *
   * The dimensions are a nested write so a line and its assignments commit in the same statement: a line whose
   * dimension rows failed to land would be a line reporting against the wrong cost centre.
   */
  async createEntryLines(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly entryId: string;
      readonly periodId: string;
      readonly lines: readonly ValidatedLine[];
    }
  ): Promise<number> {
    const client = unwrapAccountingTransaction(handle);
    for (const line of params.lines) {
      await client.journalLine.create({
        data: {
          tenantId: params.tenantId,
          bookId: params.bookId,
          entryId: params.entryId,
          periodId: params.periodId,
          accountIdentityId: line.accountIdentityId,
          lineNo: line.lineNo,
          debit: line.debit,
          credit: line.credit,
          currencyCode: line.currencyCode,
          foreignAmount: line.foreignAmount,
          rate: line.rate,
          partyRef: line.partyRef,
          dimensions: {
            create: line.dimensions.map((dimension) => ({
              tenantId: params.tenantId,
              bookId: params.bookId,
              levelIdentityId: dimension.levelIdentityId,
              valueId: dimension.valueId,
              levelOrdinal: dimension.levelOrdinal,
            })),
          },
        },
        select: { id: true },
      });
    }
    return params.lines.length;
  }

  /**
   * Step 12 — the idempotency CLAIM, made CONFLICT-SAFE (`S8-DEF-2`).
   *
   * WHY THIS STATEMENT AND NOT A PLAIN `INSERT`. The claim is the one write that runs BEFORE the entry exists, and
   * `U-09` is the guard that decides whether this call owns the key. A plain `create` reports the collision by
   * RAISING — and in PostgreSQL a raised unique violation ABORTS the whole interactive transaction, so every later
   * statement of that transaction (starting with the read the replay resolution needs) fails with `25P02`
   * *current transaction is aborted, commands ignored until end of transaction block*. The duplicate was therefore
   * refused, but the replay contract could never be honoured: the caller received an unclassified connector error
   * instead of the first outcome or a typed conflict.
   *
   * `INSERT ... ON CONFLICT ("tenant_id","book_id","idempotency_key") DO NOTHING RETURNING ...` answers the same
   * question WITHOUT raising:
   *   * a returned row ⇒ THIS transaction claimed the key and owns the posting;
   *   * no row        ⇒ the key already owns a result, and the transaction is still healthy, so the caller's own
   *                     read can see the winner's COMMITTED row (PostgreSQL's default `READ COMMITTED` takes a new
   *                     snapshot per statement, which is why the conflict target must be stated and the read must
   *                     happen in this transaction rather than in a second one).
   * The conflict target is the ACTUAL unique index (`accounting_posting_result_tenant_id_book_id_idempotency_key_key`)
   * and not a guess: naming it is what keeps a violation of ANY OTHER constraint from being answered as a replay.
   *
   * `gen_random_uuid()` is core PostgreSQL (13+) and is the database-side equivalent of the client-side
   * `@default(uuid())` the delegate path used; the timestamps are passed as ISO 8601 text and cast explicitly, so
   * no implicit session-timezone conversion can shift an attempt time.
   */
  async claimPostingResult(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.PostingResultUncheckedCreateInput
  ): Promise<PostingResultRow | null> {
    /** A JS `Date` or an ISO string becomes explicit `timestamptz` text, so no session timezone can shift it. */
    const asTimestamptz = (value: Date | string | null | undefined): string | null =>
      value === null || value === undefined
        ? null
        : value instanceof Date
          ? value.toISOString()
          : value;
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<PostingResultRow[]>`
      INSERT INTO "accounting_posting_result"
        ("id", "tenant_id", "book_id", "idempotency_key", "status", "entry_id", "error_code", "attempts",
         "last_attempt_at", "next_attempt_at", "source_context", "source_document_id", "created_at", "updated_at")
      VALUES (
        gen_random_uuid(), ${tenantId}, ${data.bookId}::uuid, ${data.idempotencyKey},
        ${data.status}::"PostingResultStatus", ${data.entryId ?? null}::uuid, ${data.errorCode ?? null},
        ${data.attempts ?? 0},
        ${asTimestamptz(data.lastAttemptAt)}::timestamptz,
        ${asTimestamptz(data.nextAttemptAt)}::timestamptz,
        ${data.sourceContext ?? null}, ${data.sourceDocumentId ?? null}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("tenant_id", "book_id", "idempotency_key") DO NOTHING
      RETURNING "id"::text AS "id", "status"::text AS "status", "entry_id"::text AS "entryId",
                "error_code" AS "errorCode", "attempts", "source_context" AS "sourceContext",
                "source_document_id" AS "sourceDocumentId"`;
    return rows[0] ?? null;
  }

  /** Step 16 — `PENDING` → `ACCEPTED` with the accounting document id (`C3`). A compare-and-set, not a set. */
  async acceptPostingResult(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly resultId: string;
      readonly entryId: string;
      readonly attempts: number;
    }
  ): Promise<number> {
    const { count } = await unwrapAccountingTransaction(handle).postingResult.updateMany({
      where: { tenantId: params.tenantId, bookId: params.bookId, id: params.resultId, status: 'PENDING' },
      data: {
        status: 'ACCEPTED',
        entryId: params.entryId,
        attempts: params.attempts,
        lastAttemptAt: new Date(),
      },
    });
    return count;
  }

  /**
   * THE lifecycle transition, and the ONLY statement in this module that changes an entry's status.
   *
   * It is an `updateMany` behind a `status IN (…)` predicate plus an optional `updatedAt` predicate — an atomic
   * compare-and-set — and it returns the affected COUNT rather than the row, because a count of `0` is the
   * answer that matters: two concurrent postings of one entry both reach this statement, exactly one sees `1`,
   * and the other is told the entry had already moved. `POSTED → REVERSED` is a separate method below, so no
   * caller can reach that transition by passing a different `to`.
   */
  async transitionEntryStatus(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly entryId: string;
      readonly from: readonly string[];
      readonly to: string;
      readonly expectedUpdatedAt?: Date;
      readonly data?: Omit<Prisma.JournalEntryUncheckedUpdateManyInput, 'status'>;
    }
  ): Promise<number> {
    const { count } = await unwrapAccountingTransaction(handle).journalEntry.updateMany({
      where: {
        tenantId: params.tenantId,
        bookId: params.bookId,
        id: params.entryId,
        status: { in: params.from as unknown as Prisma.EnumEntryStatusFilter['in'] },
        ...(params.expectedUpdatedAt ? { updatedAt: params.expectedUpdatedAt } : {}),
      },
      data: { ...params.data, status: params.to as Prisma.EnumEntryStatusFilter['equals'] },
    });
    return count;
  }

  /**
   * `POSTED → REVERSED` — the one status change a POSTED entry may receive (`INV-14`, `INV-L3`).
   *
   * It is a method of its own rather than a value passed to `transitionEntryStatus`, so that "which statuses may
   * a posted entry move to?" has exactly one answer in the codebase: `REVERSED`, and nothing else. A generic
   * transition that accepted `POSTED → DRAFT` would be an unpost, and `08` §4.2 records the deliberate absence
   * of one: a system that can unpost has a history that can be edited.
   */
  async markEntryReversed(
    handle: AccountingTransactionHandle,
    params: { readonly tenantId: string; readonly bookId: string; readonly entryId: string }
  ): Promise<number> {
    const { count } = await unwrapAccountingTransaction(handle).journalEntry.updateMany({
      where: { tenantId: params.tenantId, bookId: params.bookId, id: params.entryId, status: 'POSTED' },
      data: { status: 'REVERSED' },
    });
    return count;
  }

  /** The DRAFT's lines, REPLACED — the only statement in this module that removes a journal line. */
  async replaceDraftLines(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly entryId: string;
      readonly periodId: string;
      readonly lines: readonly ValidatedLine[];
    }
  ): Promise<number> {
    await unwrapAccountingTransaction(handle).journalLine.deleteMany({
      where: { tenantId: params.tenantId, bookId: params.bookId, entryId: params.entryId },
    });
    return this.createEntryLines(handle, params);
  }

  /** `U-12` — the one reversal of one entry. A second insert fails the unique key, which is the guarantee. */
  async createReversalLink(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ReversalUncheckedCreateInput
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).reversal.create({ data: { ...data, tenantId }, select: { id: true } });
  }

  /** `U-13` — the additive history link of an adjustment (`INV-L3`: the correction is a NEW entry). */
  async createAdjustmentLink(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.AdjustmentUncheckedCreateInput
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).adjustment.create({ data: { ...data, tenantId }, select: { id: true } });
  }

  /** How many adjustments a subject already carries — the `seq` of the next one (`U-13` is the guard). */
  async countAdjustments(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    subjectEntryId: string
  ): Promise<number> {
    return unwrapAccountingTransaction(handle).adjustment.count({
      where: { tenantId, bookId, subjectEntryId },
    });
  }

  /**
   * The maker-checker row (`SOD-01`).
   *
   * `accounting_approval` is deliberately NOT a journal-family table — it is workflow state, not the ledger —
   * so it may be written here without adding a second ledger writer. The database `CHECK`
   * (`prepared_by_user_id IS DISTINCT FROM approver_user_id`) makes self-approval impossible rather than
   * discouraged; the service refusal exists to answer with the typed 403 instead of a constraint violation.
   *
   * WHO MAY CALL THIS — A BOUNDARY, NOT A NOTE (WP-C). This is the ONE write path for the row, and it belongs to the
   * APPROVAL surface: a review is recorded by the reviewer's own authenticated action, from the reviewer's own
   * identity, at the moment it happens. The posting path does NOT call it: `AccountingPostingWriter` consumes an
   * approval by reference (`findApprovalById` below) and never constructs one, because a writer that records the
   * consent it is about to honour authenticates nothing — it would be signing its own permission slip, which is
   * exactly the WP-C defect. `accounting-posting.guards.spec.ts` asserts the posting writer's own source contains no
   * call to this method, so the boundary is MEASURED rather than promised.
   */
  async createApproval(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.ApprovalUncheckedCreateInput
  ): Promise<string> {
    const row = await unwrapAccountingTransaction(handle).approval.create({
      data: { ...data, tenantId },
      select: { id: true },
    });
    return row.id;
  }

  /**
   * WP-C / `SOD-01` — the persisted approval the posting path CONSUMES, read inside the caller's transaction.
   *
   * WHY A READ, AND WHY HERE. The adjustment gate must decide on the RECORDED consent rather than on a caller's
   * description of it, and it must decide on the same snapshot the posting commits against — so the read is taken
   * inside the posting transaction, not before it opens. Scoped by `tenantId` from the server-side actor, so a
   * foreign tenant's approval resolves to `null` exactly as an absent one does (`11` §I.4), and the gate refuses both
   * with the same code: from the domain's point of view an unresolvable approval IS the absence of consent. A
   * `select` rather than the whole row keeps the read to the facts the gate actually validates.
   */
  async findApprovalById(
    handle: AccountingTransactionHandle,
    tenantId: string,
    approvalId: string
  ): Promise<ApprovalRow | null> {
    return unwrapAccountingTransaction(handle).approval.findFirst({
      where: { tenantId, id: approvalId },
      select: {
        id: true,
        subjectType: true,
        subjectId: true,
        decision: true,
        preparedByUserId: true,
        approverUserId: true,
        decidedAt: true,
      },
    });
  }

  /**
   * Step 17 — the derived balance, updated INSIDE the posting transaction (`INV-L9`).
   *
   * `increment` rather than an absolute value, because two concurrent postings touching one
   * `(period, account, dimension)` key must both land: an absolute value would make the second one silently
   * overwrite the first's contribution, and the projection would then disagree with the lines it is derived
   * from — the one failure `AC-GL-12` exists to catch. The rebuild is the absolute writer; this is the
   * incremental one, and they meet in the reconciliation.
   */
  async applyProjectionIncrements(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly rows: readonly {
        readonly periodId: string;
        readonly accountIdentityId: string;
        readonly dimensionKey: string;
        readonly debitTotal: Prisma.Decimal;
        readonly creditTotal: Prisma.Decimal;
        readonly lineCount: number;
      }[];
    }
  ): Promise<number> {
    const client = unwrapAccountingTransaction(handle);
    const now = new Date();
    for (const row of params.rows) {
      await client.ledgerBalanceProjection.upsert({
        where: {
          tenantId_bookId_periodId_accountIdentityId_dimensionKey: {
            tenantId: params.tenantId,
            bookId: params.bookId,
            periodId: row.periodId,
            accountIdentityId: row.accountIdentityId,
            dimensionKey: row.dimensionKey,
          },
        },
        create: {
          tenantId: params.tenantId,
          bookId: params.bookId,
          periodId: row.periodId,
          accountIdentityId: row.accountIdentityId,
          dimensionKey: row.dimensionKey,
          debitTotal: row.debitTotal,
          creditTotal: row.creditTotal,
          lineCount: BigInt(row.lineCount),
          rebuiltAt: now,
        },
        update: {
          debitTotal: { increment: row.debitTotal },
          creditTotal: { increment: row.creditTotal },
          lineCount: { increment: BigInt(row.lineCount) },
          rebuiltAt: now,
        },
        select: { id: true },
      });
    }
    return params.rows.length;
  }

  /**
   * The REBUILD's writer: REPLACE one period's projection rows with the derived totals.
   *
   * Replace, not merge. A merge leaves behind a key that no longer has lines — precisely the stale cache a
   * rebuild exists to remove — and a deletion here is a rebuild of a *cache*, which `14` §F§13 permits in one
   * sentence: "rows may be rebuilt, which is not a deletion of financial history". Posted journal rows are
   * never touched by this method and the guard asserts that this file writes no line row outside the draft path.
   */
  async replaceProjectionForPeriod(
    handle: AccountingTransactionHandle,
    params: {
      readonly tenantId: string;
      readonly bookId: string;
      readonly periodId: string;
      readonly rows: readonly {
        readonly accountIdentityId: string;
        readonly dimensionKey: string;
        readonly debitTotal: Prisma.Decimal;
        readonly creditTotal: Prisma.Decimal;
        readonly lineCount: number;
      }[];
    }
  ): Promise<{ written: number; removed: number }> {
    const client = unwrapAccountingTransaction(handle);
    const scope = {
      tenantId: params.tenantId,
      bookId: params.bookId,
      periodId: params.periodId,
    };
    const removed = await client.ledgerBalanceProjection.deleteMany({ where: scope });
    if (params.rows.length > 0) {
      await client.ledgerBalanceProjection.createMany({
        data: params.rows.map((row) => ({
          tenantId: params.tenantId,
          bookId: params.bookId,
          periodId: params.periodId,
          accountIdentityId: row.accountIdentityId,
          dimensionKey: row.dimensionKey,
          debitTotal: row.debitTotal,
          creditTotal: row.creditTotal,
          lineCount: BigInt(row.lineCount),
          rebuiltAt: new Date(),
        })),
      });
    }
    return { written: params.rows.length, removed: removed.count };
  }

  /** One period of a book, tenant-scoped — the rebuild scope's own resolution. */
  async findPeriodById(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    periodId: string
  ): Promise<{ id: string } | null> {
    return unwrapAccountingTransaction(handle).accountingPeriod.findFirst({
      where: { tenantId, bookId, id: periodId },
      select: { id: true },
    });
  }

  /** Every period of a book, ascending: the deterministic order a book-wide rebuild walks in. */
  async listBookPeriodIds(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<readonly string[]> {
    const rows = await unwrapAccountingTransaction(handle).accountingPeriod.findMany({
      where: { tenantId, bookId },
      select: { id: true },
      orderBy: { periodNumber: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /**
   * POSTED HISTORY of one period — the ONLY source the rebuild and the reconciliation read.
   *
   * The status filter is the accounting judgement: an entry counts when it is `POSTED` **or** `REVERSED`. A
   * reversal is a *new* entry with mirrored lines, so the original's lines must keep counting right up to (and
   * including) the reversal; excluding `REVERSED` would make a reversal cancel nothing. `DRAFT`, `SUBMITTED`,
   * `APPROVED` and `VOID` rows are not history and are not read here.
   */
  async listPostedLinesInPeriod(
    handle: AccountingTransactionHandle,
    params: { readonly tenantId: string; readonly bookId: string; readonly periodId: string }
  ): Promise<
    readonly {
      readonly lineNo: number;
      readonly accountIdentityId: string;
      readonly debit: Prisma.Decimal;
      readonly credit: Prisma.Decimal;
      readonly dimensions: readonly { levelIdentityId: string; valueId: string; levelOrdinal: number }[];
    }[]
  > {
    return unwrapAccountingTransaction(handle).journalLine.findMany({
      where: {
        tenantId: params.tenantId,
        bookId: params.bookId,
        periodId: params.periodId,
        entry: { tenantId: params.tenantId, bookId: params.bookId, status: { in: ['POSTED', 'REVERSED'] } },
      },
      orderBy: [{ entryId: 'asc' }, { lineNo: 'asc' }],
      select: {
        lineNo: true,
        accountIdentityId: true,
        debit: true,
        credit: true,
        dimensions: {
          select: { levelIdentityId: true, valueId: true, levelOrdinal: true },
          orderBy: { levelOrdinal: 'asc' },
        },
      },
    });
  }

  /** The cache's rows for one period, as they stand — the other half of the reconciliation. */
  async listProjectionRowsInPeriod(
    handle: AccountingTransactionHandle,
    params: { readonly tenantId: string; readonly bookId: string; readonly periodId: string }
  ): Promise<
    readonly {
      readonly accountIdentityId: string;
      readonly dimensionKey: string;
      readonly debitTotal: Prisma.Decimal;
      readonly creditTotal: Prisma.Decimal;
      readonly lineCount: number;
    }[]
  > {
    const rows = await unwrapAccountingTransaction(handle).ledgerBalanceProjection.findMany({
      where: { tenantId: params.tenantId, bookId: params.bookId, periodId: params.periodId },
      select: {
        accountIdentityId: true,
        dimensionKey: true,
        debitTotal: true,
        creditTotal: true,
        lineCount: true,
      },
    });
    return rows.map((row) => ({ ...row, lineCount: Number(row.lineCount) }));
  }

  /**
   * The C5 question of the ACCOUNTING side, and the only read the sweeper performs: *"which keys have a
   * non-terminal result?"* (`10` §E.5.2). It reads `accounting_posting_result` and nothing else — the source's
   * intent table lives in `finance_db` and `DR-03` forbids reading it in this direction.
   *
   * It reports; it does not repair. Finishing a pending posting requires the REQUEST, which only the source
   * holds, so the repair is the source sweeper re-calling `post` with the same key.
   */
  async listNonTerminalResults(
    handle: AccountingTransactionHandle,
    tenantId: string,
    limit: number
  ): Promise<
    readonly {
      readonly idempotencyKey: string;
      readonly status: string;
      readonly errorCode: string | null;
      readonly attempts: number;
      readonly entryId: string | null;
      /** `10` §E.7's `oldestPendingAt` age: the accounting half needs the age of its own oldest non-terminal row. */
      readonly createdAt: Date;
    }[]
  > {
    return unwrapAccountingTransaction(handle).postingResult.findMany({
      where: {
        tenantId,
        OR: [{ status: 'PENDING' }, { status: 'REJECTED', errorCode: { not: null } }],
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        idempotencyKey: true,
        status: true,
        errorCode: true,
        attempts: true,
        entryId: true,
        createdAt: true,
      },
    });
  }

  /**
   * The fiscal year's LABEL — the last component of the numbering key `(tenant, book, register, year_label)`.
   *
   * `year_label` is a property of the fiscal year, not of the entry's calendar date, so the writer reads it from
   * the PERIOD's own `fiscal_year_id` link rather than deriving a label from a date. Deriving one would invent a
   * formatting rule the contract does not state (and a Jalali year label is exactly the kind of value a wrong
   * derivation gets silently right for eleven months of the year).
   */
  async findFiscalYearLabel(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    fiscalYearId: string
  ): Promise<string | null> {
    const row = await unwrapAccountingTransaction(handle).fiscalYear.findFirst({
      where: { tenantId, bookId, id: fiscalYearId },
      select: { yearLabel: true },
    });
    return row?.yearLabel ?? null;
  }

  /**
   * The entry's identity and state, WITHOUT a lock — the read that lets the `existing` arm learn which period to
   * lock first.
   *
   * It is deliberately unlocked: it is not the gate and not the serialisation point. Its only job is to answer
   * "which business date and which period is this entry about?" so the period row can be taken BEFORE the entry
   * row (the order `C.2` fixes), and everything it reports is re-asserted after the entry lock is held.
   */
  async findEntryMeta(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ): Promise<EntryPostingRow | null> {
    return unwrapAccountingTransaction(handle).journalEntry.findFirst({
      where: { tenantId, bookId, id: entryId },
      select: {
        id: true,
        journalId: true,
        periodId: true,
        entryNumber: true,
        status: true,
        entryType: true,
        businessDate: true,
        createdByUserId: true,
        updatedAt: true,
      },
    });
  }

  /**
   * Step 15 — the audit outbox row, written INSIDE the transaction (`CD-19`, the F-005 remedy).
   *
   * `accounting_outbox` is not a journal-family table: it is transport state, and `10` §E.3 records it as a
   * separate writer by design. The payload carries ids, a document number as a STRING and counts — **no amount,
   * ever**: money travelling this path is the one thing `CD-19` forbids, because an un-audited second copy of a
   * figure is exactly what an outbox payload would be.
   */
  async createOutboxRow(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.OutboxUncheckedCreateInput
  ): Promise<void> {
    await unwrapAccountingTransaction(handle).outbox.create({ data: { ...data, tenantId }, select: { id: true } });
  }

  /**
   * The AUTHORITATIVE provenance of one entry (`INV-L7`), read inside the caller's transaction.
   *
   * A correction is a NEW entry, and the contract requires the FIVE provenance fields on every non-`MANUAL` entry.
   * Four of them the correction states about itself (it is a reversal of entry X, which was in state Y); the fifth
   * — `rule_version` — is a property of the rule set that produced the entry being corrected, so it must be READ
   * from that entry rather than restated by the correction's caller. `null` for `ruleVersion` is the answer that
   * makes a correction FAIL CLOSED instead of inventing one (`S8-DEF-1`).
   */
  async findEntryProvenance(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ): Promise<EntryProvenanceRow | null> {
    return unwrapAccountingTransaction(handle).journalEntry.findFirst({
      where: { tenantId, bookId, id: entryId },
      select: {
        sourceContext: true,
        sourceType: true,
        sourceId: true,
        sourceState: true,
        ruleVersion: true,
      },
    });
  }

  /** One entry of a book, tenant-scoped, for the lifecycle reads that follow a transition. */
  async findEntryForRead(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    entryId: string
  ) {
    return unwrapAccountingTransaction(handle).journalEntry.findFirst({
      where: { tenantId, bookId, id: entryId },
      select: {
        id: true,
        journalId: true,
        periodId: true,
        entryNumber: true,
        status: true,
        entryType: true,
        businessDate: true,
        createdByUserId: true,
        updatedAt: true,
        bookId: true,
        description: true,
        sourceContext: true,
        sourceType: true,
        sourceId: true,
        sourceState: true,
        ruleVersion: true,
      },
    });
  }

  /**
   * The book a SOURCE names — by `(legalEntityId, framework)`, never by an accounting id it does not own
   * (`DR-03`, the `AccountingBookRef` of `10` §E.2).
   *
   * A source cannot know an `accounting_book.id`: the id is minted in this database, and a contract that asked
   * for it would make every source depend on a value it has no way to obtain. The source names the entity and the
   * framework — the two facts it actually holds — and this lookup is where they become a book, or become the
   * same not-found a foreign-tenant reference gets.
   */
  async findBookByRef(
    handle: AccountingTransactionHandle,
    tenantId: string,
    legalEntityId: string,
    framework: string
  ): Promise<BookRow | null> {
    return unwrapAccountingTransaction(handle).accountingBook.findFirst({
      where: { tenantId, legalEntityId, framework },
      select: {
        id: true,
        status: true,
        legalEntityId: true,
        chartVersionId: true,
        functionalCurrencyCode: true,
        roundingPolicy: true,
        roundingDifferenceAccountId: true,
      },
    });
  }

  /**
   * WP-B — THE TENANT'S OWN BOOKS, and the reason this is the ONLY authoritative candidate set.
   *
   * WHY A TENANT-SCOPED LIST AND NOT A "which books may this user use" LOOKUP. There is no such lookup to write:
   * `accounting_book` carries no owner, no assignee and no grant table, and neither Core's `User`/`Role` model nor
   * any other owner's schema expresses "user X may post in book Y". A resolver that appeared to answer that
   * question would be reading a source it invented — the one thing `AC-PERM-10` and the `05` §7 boundary forbid.
   *
   * WHAT THIS DOES ANSWER, EXACTLY. `accounting_book` is the owner of the book list, so the set of books that
   * EXIST for a tenant is a fact this database holds and can be asked for. That set, intersected with the caller's
   * ledger permission at the resolver, is the authoritative scope: a book of another tenant is not in the result,
   * and a book that does not exist is not in the result, so neither can be granted by naming it.
   *
   * ORDERED AND MINIMAL. `orderBy` makes the scope deterministic (a set that arrived in a different order on every
   * call would make an authorization decision non-reproducible), and `select: { id: true }` means the scope cannot
   * grow into a read of book configuration.
   */
  async listTenantBookIds(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<readonly string[]> {
    const rows = await unwrapAccountingTransaction(handle).accountingBook.findMany({
      where: { tenantId },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return rows.map((row) => row.id);
  }

  /**
   * H-2 — THE PAIRING READ: every posting result of this tenant with the entry it claims, if any.
   *
   * It is one query, not N+1, and it reads only this database. `entry` is a nullable relation because an
   * `ACCEPTED` result's `entry_id` is `Restrict`-linked while a `PENDING`/`REJECTED` one has none (`R-13`), so a
   * single left join answers all three consistency questions at once: does an accepted result have a POSTED
   * entry, does a non-accepted one wrongly have an entry, and does every entry have a result.
   */
  async listResultEntryPairs(
    handle: AccountingTransactionHandle,
    tenantId: string,
    limit: number
  ): Promise<
    readonly {
      readonly idempotencyKey: string;
      readonly status: string;
      readonly attempts: number;
      readonly errorCode: string | null;
      readonly entryId: string | null;
      readonly entryNumber: bigint | null;
      readonly entryStatus: string | null;
      readonly entryPostedAt: Date | null;
      readonly createdAt: Date;
    }[]
  > {
    const rows = await unwrapAccountingTransaction(handle).postingResult.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        idempotencyKey: true,
        status: true,
        attempts: true,
        errorCode: true,
        entryId: true,
        createdAt: true,
        entry: { select: { entryNumber: true, status: true, postedAt: true } },
      },
    });
    return rows.map((row) => ({
      idempotencyKey: row.idempotencyKey,
      status: row.status,
      attempts: row.attempts,
      errorCode: row.errorCode,
      entryId: row.entryId,
      entryNumber: row.entry?.entryNumber ?? null,
      entryStatus: row.entry?.status ?? null,
      entryPostedAt: row.entry?.postedAt ?? null,
      createdAt: row.createdAt,
    }));
  }

  /** Every entry of this tenant that NO posting result names. Must be zero: the writer claims the key first. */
  async countEntriesWithoutResult(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<number> {
    return unwrapAccountingTransaction(handle).journalEntry.count({
      where: { tenantId, postingResults: { none: {} } },
    });
  }

  /**
   * `U-08`/`U-09` grouped: how many idempotency keys carry MORE THAN ONE entry. Must be zero, and is the one
   * number that would prove a duplicate posting reached the ledger. Written as raw SQL because the grouping
   * predicate is a `HAVING` on an aggregate, which Prisma's `groupBy` can express only with a typed `having`
   * clause whose availability depends on the client version.
   */
  async countDuplicatePostings(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<number> {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<Array<{ duplicates: number }>>`
      SELECT count(*)::int AS "duplicates"
        FROM (
          SELECT "idempotency_key"
            FROM "accounting_journal_entry"
           WHERE "tenant_id" = ${tenantId}
           GROUP BY "idempotency_key"
          HAVING count(*) > 1
        ) AS "duplicated"`;
    return rows[0]?.duplicates ?? 0;
  }

  /* ------------------------- WP-05 · GL HTTP SURFACE — READS & ADMIN WRITES -------------------------
   * Read-only queries and administrative transitions serving the GL HTTP surface (`FL-022`). None of
   * these writes a journal-family row: the writer boundary (`AC-ARCH-05`) is untouched. Period status
   * transitions are compare-and-set behind `lockPeriod`, matching the writer's own pattern. */

  async listBooksForTenant(
    handle: AccountingTransactionHandle,
    tenantId: string
  ): Promise<
    ReadonlyArray<{
      id: string;
      legalEntityId: string;
      framework: string;
      status: string;
      functionalCurrencyCode: string;
    }>
  > {
    return unwrapAccountingTransaction(handle).accountingBook.findMany({
      where: { tenantId },
      select: { id: true, legalEntityId: true, framework: true, status: true, functionalCurrencyCode: true },
      orderBy: { id: 'asc' },
    });
  }

  async listJournalRegisters(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<ReadonlyArray<{ id: string; code: string; name: string }>> {
    return unwrapAccountingTransaction(handle).journal.findMany({
      where: { tenantId, bookId },
      select: { id: true, code: true, name: true },
      orderBy: { code: 'asc' },
    });
  }

  async listFiscalYears(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string
  ): Promise<
    ReadonlyArray<{ id: string; yearLabel: string; startDate: Date; endDate: Date; status: string }>
  > {
    return unwrapAccountingTransaction(handle).fiscalYear.findMany({
      where: { tenantId, bookId },
      select: { id: true, yearLabel: true, startDate: true, endDate: true, status: true },
      orderBy: { yearLabel: 'asc' },
    });
  }

  async listPeriods(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    fiscalYearId?: string
  ): Promise<
    ReadonlyArray<{
      id: string;
      fiscalYearId: string;
      periodNumber: number;
      startDate: Date;
      endDate: Date;
      status: string;
      closedByUserId: string | null;
      closedAt: Date | null;
      reopenReason: string | null;
      reopenCount: number;
    }>
  > {
    return unwrapAccountingTransaction(handle).accountingPeriod.findMany({
      where: { tenantId, bookId, ...(fiscalYearId ? { fiscalYearId } : {}) },
      select: {
        id: true,
        fiscalYearId: true,
        periodNumber: true,
        startDate: true,
        endDate: true,
        status: true,
        closedByUserId: true,
        closedAt: true,
        reopenReason: true,
        reopenCount: true,
      },
      orderBy: { periodNumber: 'asc' },
    });
  }

  /** CAS transition of a period's status inside the caller's transaction; `null` on predicate miss. */
  async transitionPeriodStatus(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    periodId: string,
    fromStatuses: readonly string[],
    data: {
      status: 'OPEN' | 'CLOSED' | 'LOCKED';
      closedByUserId?: string | null;
      closedAt?: Date | null;
      reopenReason?: string | null;
      reopenCount?: { increment: number };
    }
  ): Promise<{ id: string; status: string } | null> {
    const client = unwrapAccountingTransaction(handle);
    const rows = await client.accountingPeriod.updateMany({
      where: { tenantId, bookId, id: periodId, status: { in: [...fromStatuses] as never[] } },
      data: { ...data, status: data.status as never },
    });
    if (rows.count !== 1) {
      return null;
    }
    const row = await client.accountingPeriod.findFirst({
      where: { tenantId, id: periodId },
      select: { id: true, status: true },
    });
    return row;
  }

  /** Journal entries for list/inquiry, newest first, cursor by entry number. */
  async listEntries(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    filter: {
      status?: string;
      periodId?: string;
      journalId?: string;
      fromDate?: Date;
      toDate?: Date;
      beforeEntryNumber?: bigint;
      limit: number;
    }
  ): Promise<
    ReadonlyArray<{
      id: string;
      journalId: string;
      periodId: string;
      entryNumber: bigint;
      entryType: string;
      status: string;
      businessDate: Date;
      description: string | null;
      createdByUserId: string;
      postedByUserId: string | null;
      postedAt: Date | null;
      sourceContext: string | null;
      sourceType: string | null;
      sourceId: string | null;
      ruleVersion: string | null;
      idempotencyKey: string;
      updatedAt: Date;
    }>
  > {
    return unwrapAccountingTransaction(handle).journalEntry.findMany({
      where: {
        tenantId,
        bookId,
        ...(filter.status ? { status: filter.status as never } : {}),
        ...(filter.periodId ? { periodId: filter.periodId } : {}),
        ...(filter.journalId ? { journalId: filter.journalId } : {}),
        ...(filter.fromDate || filter.toDate
          ? {
              businessDate: {
                ...(filter.fromDate ? { gte: filter.fromDate } : {}),
                ...(filter.toDate ? { lte: filter.toDate } : {}),
              },
            }
          : {}),
        ...(filter.beforeEntryNumber ? { entryNumber: { lt: filter.beforeEntryNumber } } : {}),
      },
      orderBy: [{ entryNumber: 'desc' }],
      take: filter.limit,
      select: {
        id: true,
        journalId: true,
        periodId: true,
        entryNumber: true,
        entryType: true,
        status: true,
        businessDate: true,
        description: true,
        createdByUserId: true,
        postedByUserId: true,
        postedAt: true,
        sourceContext: true,
        sourceType: true,
        sourceId: true,
        ruleVersion: true,
        idempotencyKey: true,
        updatedAt: true,
      },
    });
  }

  /**
   * Trial balance: posted-line sums grouped by account for one period. Posted status is the filter —
   * nothing unposted contributes, and the projection is not needed for the read (it stays the
   * incremental cache the reconciliation compares against).
   */
  async trialBalance(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    periodId: string
  ): Promise<
    ReadonlyArray<{ accountIdentityId: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
  > {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      Array<{ account_identity_id: string; debit: Prisma.Decimal; credit: Prisma.Decimal }>
    >`
      SELECT l."account_identity_id",
             sum(l."debit")  AS debit,
             sum(l."credit") AS credit
        FROM "accounting_journal_line" l
        JOIN "accounting_journal_entry" e
          ON e."tenant_id" = l."tenant_id" AND e."id" = l."entry_id"
       WHERE l."tenant_id" = ${tenantId}
         AND l."book_id"   = ${bookId}::uuid
         AND l."period_id" = ${periodId}::uuid
         AND e."status"    = 'POSTED'
       GROUP BY l."account_identity_id"
       ORDER BY l."account_identity_id"`;
    return rows.map((r) => ({
      accountIdentityId: r.account_identity_id,
      debit: r.debit,
      credit: r.credit,
    }));
  }

  /** Posted lines for one account (statement/movements), ordered by date then entry number. */
  async listPostedAccountLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    accountIdentityId: string,
    periodId?: string
  ): Promise<
    ReadonlyArray<{
      entryId: string;
      entryNumber: bigint;
      businessDate: Date;
      description: string | null;
      lineNo: number;
      debit: Prisma.Decimal;
      credit: Prisma.Decimal;
    }>
  > {
    const rows = await unwrapAccountingTransaction(handle).$queryRaw<
      Array<{
        entry_id: string;
        entry_number: bigint;
        business_date: Date;
        description: string | null;
        line_no: number;
        debit: Prisma.Decimal;
        credit: Prisma.Decimal;
      }>
    >`
      SELECT e."id"            AS entry_id,
             e."entry_number"  AS entry_number,
             e."business_date" AS business_date,
             e."description"   AS description,
             l."line_no"       AS line_no,
             l."debit"         AS debit,
             l."credit"        AS credit
        FROM "accounting_journal_line" l
        JOIN "accounting_journal_entry" e
          ON e."tenant_id" = l."tenant_id" AND e."id" = l."entry_id"
       WHERE l."tenant_id"            = ${tenantId}
         AND l."book_id"              = ${bookId}::uuid
         AND l."account_identity_id"  = ${accountIdentityId}::uuid
         AND e."status"               = 'POSTED'
         ${periodId ? Prisma.sql`AND l."period_id" = ${periodId}::uuid` : Prisma.empty}
       ORDER BY e."business_date", e."entry_number", l."line_no"`;
    return rows.map((r) => ({
      entryId: r.entry_id,
      entryNumber: r.entry_number,
      businessDate: r.business_date,
      description: r.description,
      lineNo: r.line_no,
      debit: r.debit,
      credit: r.credit,
    }));
  }

  async listPostingResults(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    limit: number
  ): Promise<
    ReadonlyArray<{
      id: string;
      idempotencyKey: string;
      status: string;
      entryId: string | null;
      errorCode: string | null;
      attempts: number;
      sourceContext: string | null;
      sourceDocumentId: string | null;
      createdAt: Date;
      updatedAt: Date;
    }>
  > {
    return unwrapAccountingTransaction(handle).postingResult.findMany({
      where: { tenantId, bookId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        idempotencyKey: true,
        status: true,
        entryId: true,
        errorCode: true,
        attempts: true,
        sourceContext: true,
        sourceDocumentId: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  /* ---- Opening balance documents (`FL-022`): draft lifecycle rows; posting goes through the writer. ---- */

  async createOpeningDocument(
    handle: AccountingTransactionHandle,
    tenantId: string,
    data: Prisma.OpeningBalanceDocumentUncheckedCreateInput
  ): Promise<{ id: string; status: string }> {
    return unwrapAccountingTransaction(handle).openingBalanceDocument.create({
      data: { ...data, tenantId },
      select: { id: true, status: true },
    });
  }

  async replaceOpeningLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    documentId: string,
    bookId: string,
    lines: ReadonlyArray<{
      accountIdentityId: string;
      dimensionKey: string;
      debit: Prisma.Decimal;
      credit: Prisma.Decimal;
    }>
  ): Promise<void> {
    const client = unwrapAccountingTransaction(handle);
    await client.openingBalanceLine.deleteMany({ where: { tenantId, documentId } });
    if (lines.length > 0) {
      await client.openingBalanceLine.createMany({
        data: lines.map((l) => ({ ...l, tenantId, bookId, documentId })),
      });
    }
  }

  async findOpeningDocument(
    handle: AccountingTransactionHandle,
    tenantId: string,
    bookId: string,
    filter?: { documentId?: string; fiscalYearId?: string }
  ): Promise<{
    id: string;
    fiscalYearId: string;
    status: string;
    preparedByUserId: string;
    approvedByUserId: string | null;
    approvedAt: Date | null;
    reconciledAt: Date | null;
    reconciliationDifference: Prisma.Decimal;
    updatedAt: Date;
  } | null> {
    return unwrapAccountingTransaction(handle).openingBalanceDocument.findFirst({
      where: {
        tenantId,
        bookId,
        ...(filter?.documentId ? { id: filter.documentId } : {}),
        ...(filter?.fiscalYearId ? { fiscalYearId: filter.fiscalYearId } : {}),
      },
      select: {
        id: true,
        fiscalYearId: true,
        status: true,
        preparedByUserId: true,
        approvedByUserId: true,
        approvedAt: true,
        reconciledAt: true,
        reconciliationDifference: true,
        updatedAt: true,
      },
    });
  }

  async listOpeningLines(
    handle: AccountingTransactionHandle,
    tenantId: string,
    documentId: string
  ): Promise<
    ReadonlyArray<{
      accountIdentityId: string;
      dimensionKey: string;
      debit: Prisma.Decimal;
      credit: Prisma.Decimal;
    }>
  > {
    return unwrapAccountingTransaction(handle).openingBalanceLine.findMany({
      where: { tenantId, documentId },
      select: { accountIdentityId: true, dimensionKey: true, debit: true, credit: true },
      orderBy: { accountIdentityId: 'asc' },
    });
  }

  /** Approvals recorded for one subject (period reopen, adjustment, opening), newest decision last. */
  async findApprovalForSubject(
    handle: AccountingTransactionHandle,
    tenantId: string,
    subject: { subjectType: string; subjectId: string }
  ): Promise<
    ReadonlyArray<{
      id: string;
      decision: string;
      preparedByUserId: string;
      approverUserId: string;
      decidedAt: Date;
      seq: number;
    }>
  > {
    return unwrapAccountingTransaction(handle).approval.findMany({
      where: { tenantId, subjectType: subject.subjectType as never, subjectId: subject.subjectId },
      select: {
        id: true,
        decision: true,
        preparedByUserId: true,
        approverUserId: true,
        decidedAt: true,
        seq: true,
      },
      orderBy: { seq: 'asc' },
    });
  }

  /** CAS for the opening document lifecycle; `null` on predicate miss. */
  async transitionOpeningDocument(
    handle: AccountingTransactionHandle,
    tenantId: string,
    documentId: string,
    fromStatuses: readonly string[],
    data: {
      status: 'RECONCILED' | 'APPROVED' | 'POSTED';
      approvedByUserId?: string;
      approvedAt?: Date;
      reconciledAt?: Date;
      reconciliationDifference?: Prisma.Decimal;
    }
  ): Promise<{ id: string; status: string } | null> {
    const client = unwrapAccountingTransaction(handle);
    const rows = await client.openingBalanceDocument.updateMany({
      where: { tenantId, id: documentId, status: { in: [...fromStatuses] as never[] } },
      data: { ...data, status: data.status as never },
    });
    if (rows.count !== 1) {
      return null;
    }
    return client.openingBalanceDocument.findFirst({
      where: { tenantId, id: documentId },
      select: { id: true, status: true },
    });
  }
}
// @APPEND
