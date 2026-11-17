/**
 * STAGE 8 — GENERAL LEDGER CORE: the consumer-side port (`10` §E.1.1), DECLARED.
 *
 * THE SENTENCE THAT MUST TRAVEL WITH THIS FILE:
 *
 * > **At-least-once delivery + mandatory idempotency + a retained intent record = effectively-once posting.**
 * > There is **no atomic transaction across two independent PostgreSQL databases**, and no part of this design
 * > simulates one. A source document and its journal entry never "commit atomically"; what they have instead is
 * > a durable record of intent on the source side, a unique key on the accounting side, and a query that can
 * > always answer *"is there a source document whose posting is not confirmed?"*
 *
 * THE THREE RULES ON THE INTERFACE ITSELF (`10` §E.1.1):
 *   1. **`tenantId` is an explicit parameter on every method.** It is never read from ambient context, because
 *      the port must be callable by a relay or a job that has no HTTP request — and an ambient tenant would
 *      make that call unscoped (`AC-PERM-10`).
 *   2. **No accounting ORM type is exposed.** The response carries ids, codes and a status; never a
 *      `PrismaClient` row, never an amount the caller has to keep exact.
 *   3. **No `update`, no `delete`, no `void`.** Compensation is `post`-ing a **reversal** (`C6`). A port that
 *      can amend a posting is a port that can rewrite history.
 *
 * WHAT STAGE 8 DOES WITH IT, STATED SO IT IS NOT MISTAKEN FOR MORE. The interface and its Accounting-side
 * implementation (`accounting-posting.adapter.ts`) exist; the token is deliberately **UNBOUND**. Binding it is
 * the neutral bridge module's job (`05` §7: a bridge provides the token and imports nothing else from this
 * context), and no source is authorized to post yet — `FinancialAccountingPostingIntent` was excluded from
 * Stage 7's authorization and remains outside Stage 8's. `accounting-posting-port.spec.ts` measures port
 * consumers against a declaration, which now contains exactly this file: the moment a bridge exists, the
 * declaration must name it, and a reviewer sees the count change.
 *
 * MEASURED CORRECTION TO `10` §E.1.1, RECORDED HERE. The design spells the second method
 * `status(idempotencyKey, tenantId)`. The storage key is `(tenant_id, book_id, idempotency_key)` — `U-09` —
 * because idempotency is deliberately **book-scoped, never register-scoped** (`13` §C§2(b)). A lookup that
 * cannot name the book therefore cannot be exact, and two books of one tenant may legitimately hold the same
 * key. The method takes `bookRef` as well, which is what makes the port able to express its own constraint.
 */
export const ACCOUNTING_POSTING_PORT = 'AccountingPostingPort';

/** The source names the entity and framework, never an accounting database id it does not own (`DR-03`). */
export interface AccountingBookRef {
  readonly legalEntityId: string;
  readonly framework: string;
}

/** One posting line as a source states it. Amounts are decimal strings (§D.6); no book, no period, no number. */
export interface AccountingPostingLineRequest {
  readonly accountIdentityId: string;
  readonly debit: string;
  readonly credit: string;
  readonly dimensions?: readonly {
    readonly levelIdentityId: string;
    readonly valueId: string;
    readonly levelOrdinal: number;
  }[];
  readonly partyRef?: string | null;
}

/** What a source asks for. `sourceState` says WHICH state of the document this posting represents (`E.2`). */
export interface AccountingPostingRequest {
  readonly tenantId: string;
  readonly bookRef: AccountingBookRef;
  readonly businessDate: string;
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceDocumentId: string;
  readonly sourceState: string;
  readonly idempotencyKey: string;
  readonly lines: readonly AccountingPostingLineRequest[];
  /**
   * The register a SYSTEM posting enters.
   *
   * REQUIRED IN v1, AND WHY THAT IS A RECORDED DECISION RATHER THAN A CONTRACT. `10` §E.2 does not carry it and
   * `DQ-02` names the registers the contract EXPECTS (`GENERAL`, `SALES`, `PURCHASES`, `CASH`, `BANK`,
   * `OPENING`) without making one of them the posting default. Choosing one here would silently decide which
   * numbered series a source document enters — a decision an auditor reads a register to answer — so v1 requires
   * the source to name it and the missing default-register policy is reported as an acceptance item.
   */
  readonly journalId: string;
  /**
   * `INV-L7`'s FIFTH PROVENANCE FIELD — the rule version the source applied when it derived these lines.
   *
   * `10` §E.2 does not carry it, and the omission is a REAL gap between the request schema and the database
   * CHECK `accounting_journal_entry_provenance_check`, which requires `rule_version` for every non-`MANUAL`
   * entry (`S8-DEF-1`). A port posting is a `SYSTEM` entry, so without this field every port call would be
   * refused with `ACCOUNTING_PROVENANCE_MISSING` — measured, not assumed (the `WP-G` suite reproduced exactly
   * that before the field existed).
   *
   * It is OPTIONAL in the port and REQUIRED in practice for a non-`MANUAL` entry: the source states the version
   * of the rules it read (for Financial: the PUBLISHED configuration version), and Accounting refuses an entry
   * that states none. It is never defaulted here — a default would be an invented provenance.
   */
  readonly ruleVersion?: string;
  readonly batchKey?: string;
  readonly correlationId?: string;
}

/**
 * The typed outcome (`C4`): `ACCEPTED` / `PENDING` / `REJECTED`, never a silent success.
 *
 * There is no `PENDING` *error* (`11` §I.3): a pending posting is a normal, recoverable protocol state and a
 * caller that treats it as a failure fails a business transition it did not have to.
 */
export interface AccountingPostingOutcome {
  readonly status: 'ACCEPTED' | 'PENDING' | 'REJECTED';
  readonly entryId: string | null;
  readonly documentNumber: string | null;
  readonly errorCode: string | null;
  readonly idempotencyKey: string;
  readonly attempts: number;
}

/** What an accounting-side sweep found. Counts and keys — never an amount (`CD-19`). */
export interface AccountingSweepReport {
  readonly scanned: number;
  readonly pending: number;
  readonly rejected: number;
  readonly retryable: number;
  readonly keys: readonly string[];
}

/**
 * The one question a consumer may ask, three times.
 *
 * `sweep` is the ACCOUNTING-side sweeper of `E.5.2`: it reads **its own** `accounting_posting_result` only
 * (`DR-03` forbids the other direction) and reports the non-terminal set. It cannot *finish* a posting whose
 * request only the source holds — that is the SOURCE sweeper re-calling `post` with the same key.
 */
export interface AccountingPostingPort {
  post(request: AccountingPostingRequest): Promise<AccountingPostingOutcome>;

  status(
    idempotencyKey: string,
    tenantId: string,
    bookRef: AccountingBookRef
  ): Promise<AccountingPostingOutcome | null>;

  sweep(tenantId: string, limit?: number): Promise<AccountingSweepReport>;
}
