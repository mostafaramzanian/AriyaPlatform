/**
 * STAGE 8 — GENERAL LEDGER CORE: the posting domain's CLOSED, STABLE error vocabulary.
 *
 * WHY A VOCABULARY AND NOT "THROW SOMETHING". `11` §I.3 fixes the codes the GL owns, and its own rule is
 * explicit: *"a new code is added only with the route that raises it"*. Every code below is a code `11` §I.3
 * already enumerates, **plus seven** the catalogue could not enumerate because they belong to paths Stage 8 is
 * the first to implement. Each addition is marked `Stage 8` inline and reported in the implementation
 * report's §G, so it is a recorded decision rather than a drift. The seventh (`ACCOUNTING_PROVENANCE_MISSING`)
 * was added by the S8-DEF-1 remediation: the catalogue enumerated the *database's* provenance rule but no path
 * existed to refuse it in the application first.
 *
 * THE THREE PROPERTIES THIS FILE EXISTS TO GUARANTEE
 * -------------------------------------------------
 *   1. **A caller never sees a database fact.** An `ACCOUNTING_*` code carries a stable identity and a message
 *      that names no SQL, no constraint name, no connection string, no stack trace and no amount. The raw
 *      Prisma error is *classified* here and never re-thrown.
 *   2. **The HTTP status is a property of the code, not of the call site.** `httpStatusFor` is the one table;
 *      a service that invented a 400 for `ACCOUNTING_ENTRY_UNBALANCED` would be a second contract.
 *   3. **Two refusals look identical where they must.** A foreign-tenant id and an absent id both resolve to
 *      the *not found* codes (404), and an unauthorized actor to `ACCOUNTING_TENANT_REQUIRED` (403) — the
 *      `AC-PERM-10` shape: a probe learns nothing from which of the two it hit.
 *
 * WHAT IS DELIBERATELY ABSENT: there is no `ACCOUNTING_POSTING_PENDING` error (`11` §I.3 asymmetry 2). A
 * pending posting is a *state* on `accounting_posting_result`, not a failure; turning it into an error forces
 * callers to treat a normal recoverable protocol state as a failure.
 */
/** Every code the Accounting posting path can raise. Frozen so a typo cannot become a new code at runtime. */
export const ACCOUNTING_POSTING_ERROR = {
  /** 403 — no tenant in the server-side actor. Fail-closed, copied from `financial-actor.ts`. */
  TENANT_REQUIRED: 'ACCOUNTING_TENANT_REQUIRED',
  /** 404 — the legal entity is absent **or** belongs to another tenant. */
  LEGAL_ENTITY_NOT_FOUND: 'ACCOUNTING_LEGAL_ENTITY_NOT_FOUND',
  /** 404 — the book is absent, foreign-tenant, or outside the actor's authorized book scope. */
  BOOK_NOT_FOUND: 'ACCOUNTING_BOOK_NOT_FOUND',
  /** 409 — the book is `DRAFT` or `CLOSED`. A `CLOSED` book accepts no posting at all (`INV-04`). */
  BOOK_NOT_ACTIVE: 'ACCOUNTING_BOOK_NOT_ACTIVE',
  /** Stage 8 · 404 — the entry's named register does not exist in this tenant and book (`U-06` scope). */
  JOURNAL_NOT_FOUND: 'ACCOUNTING_JOURNAL_NOT_FOUND',
  /** 404 — no period covers the business date. */
  PERIOD_NOT_FOUND: 'ACCOUNTING_PERIOD_NOT_FOUND',
  /** 409 — the period is `CLOSED`/`LOCKED` **at the locked re-assert** (`INV-09`). Never from a pre-read. */
  PERIOD_NOT_OPEN: 'ACCOUNTING_PERIOD_NOT_OPEN',
  /** 404 — absent **or** foreign-tenant entry. */
  ENTRY_NOT_FOUND: 'ACCOUNTING_ENTRY_NOT_FOUND',
  /** 409 — an ordinary edit was attempted on a non-`DRAFT` entry. */
  ENTRY_NOT_EDITABLE: 'ACCOUNTING_ENTRY_NOT_EDITABLE',
  /** 409 — submit/approve/post from the wrong lifecycle state. */
  ENTRY_NOT_DRAFT: 'ACCOUNTING_ENTRY_NOT_DRAFT',
  /** 409 — a second post of the same entry. A replayed idempotency key is NOT this (it returns the first). */
  ENTRY_ALREADY_POSTED: 'ACCOUNTING_ENTRY_ALREADY_POSTED',
  /** Stage 8 · 422 — an entry eligible for posting carries fewer than two lines. */
  ENTRY_EMPTY: 'ACCOUNTING_ENTRY_EMPTY',
  /** 422 — Σ debit ≠ Σ credit, including a one-minor-unit difference. No rounding away of a difference. */
  ENTRY_UNBALANCED: 'ACCOUNTING_ENTRY_UNBALANCED',
  /** 409 — any update/delete/void of a `POSTED` entry or its lines (`INV-13`, `INV-L2`). */
  POSTED_IMMUTABLE: 'ACCOUNTING_POSTED_IMMUTABLE',
  /** 409 — a second reversal of one entry (`U-12`). */
  ALREADY_REVERSED: 'ACCOUNTING_ALREADY_REVERSED',
  /** Stage 8 · 409 — a reversal was requested for an entry that is not `POSTED`. */
  REVERSAL_NOT_POSTED: 'ACCOUNTING_REVERSAL_NOT_POSTED',
  /** 422 — a negative amount, or both debit and credit non-zero (`INV-16`). */
  LINE_SHAPE_INVALID: 'ACCOUNTING_LINE_SHAPE_INVALID',
  /** Stage 8 · 409 — `line.book_id`/`line.period_id` do not equal the parent entry's (`INV-15`, `R-A`). */
  LINE_BOOK_PERIOD_MISMATCH: 'ACCOUNTING_LINE_BOOK_PERIOD_MISMATCH',
  /** 422 — a JSON number, or an amount finer than the currency exponent (§D.3). */
  AMOUNT_PRECISION_INVALID: 'ACCOUNTING_AMOUNT_PRECISION_INVALID',
  /** 422 — the amount is not a decimal string (§D.6). */
  AMOUNT_NOT_STRING: 'ACCOUNTING_AMOUNT_NOT_STRING',
  /** 422 — an `accountIdentityId` the local projection cannot resolve. **Refused, never guessed** (`C7`). */
  ACCOUNT_UNRESOLVED: 'ACCOUNTING_ACCOUNT_UNRESOLVED',
  /** 422 — the account exists but is not posting-capable. */
  ACCOUNT_NOT_POSTABLE: 'ACCOUNTING_ACCOUNT_NOT_POSTABLE',
  /** 422 — a dimension value is unknown, or the assignment violates the account's rule matrix (`INV-19`). */
  DIMENSION_INVALID: 'ACCOUNTING_DIMENSION_INVALID',
  /** 422 — the transaction currency differs from the book's functional currency and no rate is supplied. */
  RATE_MISSING: 'ACCOUNTING_RATE_MISSING',
  /** 422 — the currency code is absent from this tenant's currency catalogue (`11` §I.3). */
  CURRENCY_UNKNOWN: 'ACCOUNTING_CURRENCY_UNKNOWN',
  /** 500 — the in-transaction counter could not advance (`CD-18`). */
  NUMBER_ALLOCATION_FAILED: 'ACCOUNTING_NUMBER_ALLOCATION_FAILED',
  /** Stage 8 · 409 — a key already used by a DIFFERENT command (`U-09` plus a digest disagreement). */
  IDEMPOTENCY_CONFLICT: 'ACCOUNTING_IDEMPOTENCY_CONFLICT',
  /** 403 — the preparer attempted to approve their own entry (`SOD-01`). */
  SELF_APPROVAL_FORBIDDEN: 'ACCOUNTING_SELF_APPROVAL_FORBIDDEN',
  /**
   * Stage 9 · 403 — an `ADJUSTMENT` reached the writer without an independent approval.
   *
   * WHY A CODE AND NOT A SCHEMA FACT. `accounting_adjustment.approval_id` is NULLABLE, so the database does not
   * require an approval and cannot: the ratified owner rule is *"every posted `ADJUSTMENT` requires approval by a
   * user different from its preparer"*, and a rule about WHO acted is not expressible as a column constraint on a
   * row that is written by the actor. The refusal therefore belongs to the posting boundary, and this is its
   * identity. The sibling `accounting_approval_separation_of_duties_check` remains the backstop for the narrower
   * `prepared = approver` case.
   */
  APPROVAL_REQUIRED: 'ACCOUNTING_APPROVAL_REQUIRED',
  /**
   * Stage 9 · 409 — the PERSISTED approval's `decided_at` is not a usable instant: it is in the future, or it is
   * unparsable.
   *
   * WHY A FUTURE `decided_at` IS A REFUSAL AND NOT A WARNING. An approval is consent to a specific correction at a
   * specific instant, so an approval decided after the adjustment it authorises is a signature on work that did not
   * exist yet. That is a logical impossibility rather than a policy preference, which is why the posting boundary
   * refuses it instead of warning.
   *
   * WHY THERE IS NO FRESHNESS WINDOW — AND WHY THIS CODE WAS RENAMED. An earlier revision of this module enforced a
   * seven-day age limit (`ADJUSTMENT_APPROVAL_MAX_AGE_MS`). No ratified owner document states such a window: it was a
   * policy invented in code, so it was REMOVED rather than documented. The code was renamed from the
   * `ACCOUNTING_APPROVAL_STALE` it used to carry, because a vocabulary that keeps a name for a rule the contract no
   * longer carries is a vocabulary that lies. One condition remains, and the name states exactly it.
   */
  APPROVAL_DECIDED_IN_FUTURE: 'ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE',
  /** 409 — `expectedUpdatedAt` does not match (`F-004` remedy). */
  VERSION_CONFLICT: 'ACCOUNTING_VERSION_CONFLICT',
  /** 422 — void/reversal/adjustment without a reason. */
  REASON_REQUIRED: 'ACCOUNTING_REASON_REQUIRED',
  /**
   * Stage 8 · 422 — a non-`MANUAL` entry whose authoritative provenance is incomplete, **including
   * `rule_version`**. `INV-L7` is enforced by `accounting_journal_entry_provenance_check`; this code is the
   * APPLICATION's refusal of the same rule, so an incomplete provenance is a domain refusal with a status rather
   * than a raw `23514` (remediation of `S8-DEF-1`).
   */
  PROVENANCE_MISSING: 'ACCOUNTING_PROVENANCE_MISSING',
  /**
   * Stage 9 · WP-E · 422 — the book's `rounding_policy` is not a policy this core implements.
   *
   * WHY A REFUSAL AND NOT A DEFAULT. `accounting_book.rounding_policy` is opaque `TEXT` with no `CHECK`, so the
   * column cannot refuse an unimplemented value and the posting path must: silently treating an unknown policy as
   * `ROUND_HALF_UP` would apply one rounding rule to a book the owner configured with another, and the only symptom
   * would be an unexplained amount in the rounding-difference account.
   */
  ROUNDING_POLICY_UNSUPPORTED: 'ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED',
  /**
   * Stage 9 · WP-D · 422 — the account projection resolved the account but its projected `normal_balance` is not a
   * nature this ledger can interpret.
   *
   * WHY A SEPARATE CODE FROM `ACCOUNT_UNRESOLVED`. The two say different things about the same database: unresolved
   * means *this projection does not know the account*, and this means *it knows the account and the fact it stores
   * about it is not a nature*. Collapsing them would hide a projection defect (`normal_balance` is written by the
   * refresh from `FinancialAccount.nature`, whose domain is exactly `DEBIT`/`CREDIT`) inside an ordinary "unknown
   * account" refusal a reader would not investigate.
   */
  ACCOUNT_NATURE_INVALID: 'ACCOUNTING_ACCOUNT_NATURE_INVALID',
  /**
   * Stage 9 · WP-D · 422 — a supplied analytical dimension is not permitted for the account by the ACCEPTED
   * published rule matrix (an unlisted level, an explicit `FORBIDDEN`, or a value the published version no longer
   * offers).
   *
   * `WP-D` §9.1: an unlisted level is `FORBIDDEN` in Financial's own domain, so the refusal covers four of the
   * mission's rejection classes under one honest name: unknown-for-the-account, forbidden, disabled, and
   * not-permitted-by-the-published-version. The remainder — a value that is not in the accepted set at all — is
   * refused by the same code, because from the posting caller's side both mean *that dimension is not usable here*.
   */
  DIMENSION_RULE_FORBIDDEN: 'ACCOUNTING_DIMENSION_RULE_FORBIDDEN',
  /**
   * Stage 9 · WP-D · 422 — a dimension the accepted published rule matrix marks `REQUIRED` for the account is
   * missing from the line.
   *
   * THIS IS THE ONE RULE THAT CANNOT BE EXPRESSED AS A `CHECK` ANYWHERE: it is about an ABSENCE, and neither the
   * posting command nor the projection can state it without the accepted rule set. It is therefore a refusal the
   * writer raises, and only when an accepted rule set for the book's pinned chart version exists.
   */
  DIMENSION_REQUIRED_MISSING: 'ACCOUNTING_DIMENSION_REQUIRED_MISSING',
  /**
   * Stage 9 · WP-D · 422 — the neutral Financial reference contract failed its own validation, or states a
   * contract version this Accounting core does not implement.
   *
   * WHY FAIL CLOSED ON THE VERSION RATHER THAN READ WHAT IT RECOGNISES. A snapshot is the statement *this is the
   * published chart* that the ledger's account and dimension validation rests on. Projecting the half a reader
   * happened to understand would publish a partial reference state as if it were the source's.
   */
  REFERENCE_CONTRACT_INVALID: 'ACCOUNTING_REFERENCE_CONTRACT_INVALID',
  /** Stage 9 · WP-D · 409 — the contract's tenant/chart version is not the one the named book is pinned to. */
  REFERENCE_BOOK_MISMATCH: 'ACCOUNTING_REFERENCE_BOOK_MISMATCH',
  /**
   * Stage 9 · WP-D · 409 — an OLDER published source version was offered to a projection that already holds a
   * newer one. Refused rather than applied: `WP-D` §8.3 forbids an older snapshot from overwriting newer
   * references, and a projection that walked backwards would silently un-project facts the ledger is posting on.
   */
  REFERENCE_VERSION_STALE: 'ACCOUNTING_REFERENCE_VERSION_STALE',
  /** 404 — retry/status targeted an unknown posting result. */
  POSTING_RESULT_NOT_FOUND: 'ACCOUNTING_POSTING_RESULT_NOT_FOUND',
  /** WP-05 Step B · 404 — the party is absent or foreign-tenant. */
  PARTY_NOT_FOUND: 'ACCOUNTING_PARTY_NOT_FOUND',
  /** WP-05 Step B · 409 — the party is INACTIVE; a document may not be raised against it. */
  PARTY_NOT_ACTIVE: 'ACCOUNTING_PARTY_NOT_ACTIVE',
  /** WP-05 Step B · 422 — the control account is not a posting-capable member of the book's pinned chart. */
  PARTY_CONTROL_ACCOUNT_INVALID: 'ACCOUNTING_PARTY_CONTROL_ACCOUNT_INVALID',
  /** WP-05 Step B · 404 — the AP invoice is absent or foreign-tenant. */
  AP_INVOICE_NOT_FOUND: 'ACCOUNTING_AP_INVOICE_NOT_FOUND',
  /** WP-05 Step B · 409 — a lifecycle action attempted from the wrong invoice state. */
  AP_INVOICE_STATE_INVALID: 'ACCOUNTING_AP_INVOICE_STATE_INVALID',
  /** WP-05 Step B · 409 — `(book, party, invoice_number)` already exists (`AC-AP-04`). */
  AP_INVOICE_DUPLICATE: 'ACCOUNTING_AP_INVOICE_DUPLICATE',
  /** WP-05 Step B · 422 — an invoice draft fails its own shape: no lines, a non-positive amount. */
  AP_INVOICE_INVALID: 'ACCOUNTING_AP_INVOICE_INVALID',
  /** WP-05 Step B · 404 — the AP payment is absent or foreign-tenant. */
  AP_PAYMENT_NOT_FOUND: 'ACCOUNTING_AP_PAYMENT_NOT_FOUND',
  /** WP-05 Step B · 409 — a lifecycle action attempted from the wrong payment state. */
  AP_PAYMENT_STATE_INVALID: 'ACCOUNTING_AP_PAYMENT_STATE_INVALID',
  /** WP-05 Step B · 422 — an allocation exceeds the invoice's outstanding amount (`INV-29`). */
  AP_ALLOCATION_EXCEEDS: 'ACCOUNTING_AP_ALLOCATION_EXCEEDS',
  /** WP-05 Step B · 422 — a payment's allocations exceed its amount (`AC-AP-02`). */
  AP_ALLOCATION_TOTAL_MISMATCH: 'ACCOUNTING_AP_ALLOCATION_TOTAL_MISMATCH',
  /** WP-05 Step C · 404 — the AR invoice is absent or foreign-tenant. */
  AR_INVOICE_NOT_FOUND: 'ACCOUNTING_AR_INVOICE_NOT_FOUND',
  /** WP-05 Step C · 409 — a lifecycle action attempted from the wrong invoice state. */
  AR_INVOICE_STATE_INVALID: 'ACCOUNTING_AR_INVOICE_STATE_INVALID',
  /** WP-05 Step C · 409 — `(book, party, invoice_number)` already exists. */
  AR_INVOICE_DUPLICATE: 'ACCOUNTING_AR_INVOICE_DUPLICATE',
  /** WP-05 Step C · 422 — an invoice draft fails its own shape: no lines, a non-positive amount. */
  AR_INVOICE_INVALID: 'ACCOUNTING_AR_INVOICE_INVALID',
  /** WP-05 Step C · 404 — the AR receipt is absent or foreign-tenant. */
  AR_RECEIPT_NOT_FOUND: 'ACCOUNTING_AR_RECEIPT_NOT_FOUND',
  /** WP-05 Step C · 409 — a lifecycle action attempted from the wrong receipt state. */
  AR_RECEIPT_STATE_INVALID: 'ACCOUNTING_AR_RECEIPT_STATE_INVALID',
  /** WP-05 Step C · 422 — an allocation exceeds the invoice's outstanding or the receipt's unapplied remainder. */
  AR_ALLOCATION_EXCEEDS: 'ACCOUNTING_AR_ALLOCATION_EXCEEDS',
  /** WP-05 Step C · 422 — a receipt's allocations exceed its amount. */
  AR_ALLOCATION_TOTAL_MISMATCH: 'ACCOUNTING_AR_ALLOCATION_TOTAL_MISMATCH',
  /** Stage 8 · 500 — the writer's own post-condition check failed. A defect, refused rather than committed. */
  POSTING_INTEGRITY_FAILURE: 'ACCOUNTING_POSTING_INTEGRITY_FAILURE',
  /**
   * WP-05 STEP E · 422 — a capability that depends on tenant/book configuration was invoked
   * before that configuration exists (first consumer: the advance-classification report
   * without a policy row). FAILS CLOSED and NAMES what is missing; it never fabricates a
   * default mapping, because a guessed account map is a misstatement, not a convenience.
   */
  REQUIRES_CONFIGURATION: 'ACCOUNTING_REQUIRES_CONFIGURATION',

  /** Phase 6 · 404 — a treasury account, document, statement or reconciliation was not found in scope. */
  TREASURY_NOT_FOUND: 'ACCOUNTING_TREASURY_NOT_FOUND',
  /** Phase 6 · 409 — an operation named an inactive treasury account. */
  TREASURY_ACCOUNT_INACTIVE: 'ACCOUNTING_TREASURY_ACCOUNT_INACTIVE',
  /** Phase 6 · 422 — the GL link fails chart/book/asset-nature validation, or a document is malformed. */
  TREASURY_INVALID: 'ACCOUNTING_TREASURY_INVALID',
  /** Phase 6 · 409 — a lifecycle transition was requested from a state that forbids it. */
  TREASURY_STATE_INVALID: 'ACCOUNTING_TREASURY_STATE_INVALID',
  /** Phase 6 · 409 — a cheque transition violates the legal state machine. */
  TREASURY_CHECK_TRANSITION_INVALID: 'ACCOUNTING_TREASURY_CHECK_TRANSITION_INVALID',
  /** Phase 6 · 409 — a duplicate statement row (stable dedup key) was re-imported. */
  TREASURY_STATEMENT_DUPLICATE: 'ACCOUNTING_TREASURY_STATEMENT_DUPLICATE',
  /** Phase 6 · 422 — a statement row fails the import contract (bad amount/date/direction). */
  TREASURY_STATEMENT_LINE_INVALID: 'ACCOUNTING_TREASURY_STATEMENT_LINE_INVALID',
  /** Phase 6 · 409 — sign-off requested while unmatched rows remain unclassified (INV-40). */
  TREASURY_RECONCILE_UNRESOLVED: 'ACCOUNTING_TREASURY_RECONCILE_UNRESOLVED',
  /** Phase 6 · 409 — execution raced an already-executed document (duplicate execution refused). */
  TREASURY_DUPLICATE_EXECUTION: 'ACCOUNTING_TREASURY_DUPLICATE_EXECUTION',

  /** Phase 7A · 404 — a tax policy, code or computed snapshot was not found in scope. */
  TAX_NOT_FOUND: 'ACCOUNTING_TAX_NOT_FOUND',
  /** Phase 7A · 409 — a lifecycle transition was requested from a state that forbids it. */
  TAX_STATE_INVALID: 'ACCOUNTING_TAX_STATE_INVALID',
  /** Phase 7A · 422 — a code violates kind/side/rate/account rules, or a line names an unknown code. */
  TAX_INVALID: 'ACCOUNTING_TAX_INVALID',
  /** Phase 7A · 422 — a taxable line needs policy or account configuration that does not exist. */
  TAX_CONFIGURATION_REQUIRED: 'ACCOUNTING_TAX_CONFIGURATION_REQUIRED',

  /** Phase 7B · 404 — an asset, book valuation, depreciation run or event was not found in scope. */
  FIXED_ASSET_NOT_FOUND: 'ACCOUNTING_FIXED_ASSET_NOT_FOUND',
  /** Phase 7B · 409 — a lifecycle transition was requested from a state that forbids it. */
  FIXED_ASSET_STATE_INVALID: 'ACCOUNTING_FIXED_ASSET_STATE_INVALID',
  /** Phase 7B · 422 — an asset/book/run/event payload violates valuation or event rules. */
  FIXED_ASSET_INVALID: 'ACCOUNTING_FIXED_ASSET_INVALID',
  /** Phase 7B · 409 — a duplicate asset number or (book, period) run already exists. */
  FIXED_ASSET_DUPLICATE: 'ACCOUNTING_FIXED_ASSET_DUPLICATE',
  /** Phase 7B · 422 — a posting account fails the book's accepted chart certification. */
  FIXED_ASSET_CONFIGURATION_REQUIRED: 'ACCOUNTING_FIXED_ASSET_CONFIGURATION_REQUIRED',

  /** Phase 8 · 404 — a policy, valuation run or GRNI accrual was not found in scope. */
  INVENTORY_NOT_FOUND: 'ACCOUNTING_INVENTORY_NOT_FOUND',
  /** Phase 8 · 409 — a lifecycle transition was requested from a state that forbids it. */
  INVENTORY_STATE_INVALID: 'ACCOUNTING_INVENTORY_STATE_INVALID',
  INVENTORY_SNAPSHOT_STALE: 'ACCOUNTING_INVENTORY_SNAPSHOT_STALE',
  /** Phase 8 · 422 — a policy/receipt/issue/run payload violates valuation rules. */
  INVENTORY_INVALID: 'ACCOUNTING_INVENTORY_INVALID',
  /** Phase 8 · 422 — a book has no published policy or no configured account for the effect. */
  INVENTORY_CONFIGURATION_REQUIRED: 'ACCOUNTING_INVENTORY_CONFIGURATION_REQUIRED',
  /** Phase 8 · 409 — issue quantity exceeds the valued on-hand balance or open layers. */
  INVENTORY_INSUFFICIENT_STOCK: 'ACCOUNTING_INVENTORY_INSUFFICIENT_STOCK',

  /** Phase 8B · 404 — a landed-cost category, policy or document was not found in scope. */
  LANDED_COST_NOT_FOUND: 'ACCOUNTING_LANDED_COST_NOT_FOUND',
  /** Phase 8B · 409 — a lifecycle transition was requested from a state that forbids it. */
  LANDED_COST_STATE_INVALID: 'ACCOUNTING_LANDED_COST_STATE_INVALID',
  /** Phase 8B · 422 — a landed-cost payload violates allocation/document rules. */
  LANDED_COST_INVALID: 'ACCOUNTING_LANDED_COST_INVALID',
  /** Phase 8B · 422 — missing policy, account mapping or allocation-basis data. */
  LANDED_COST_CONFIGURATION_REQUIRED: 'ACCOUNTING_LANDED_COST_CONFIGURATION_REQUIRED',

  /** Phase 8C · 404 — an allocation policy or run was not found in scope. */
  COST_ALLOCATION_NOT_FOUND: 'ACCOUNTING_COST_ALLOCATION_NOT_FOUND',
  /** Phase 8C · 409 — a lifecycle transition was requested from a state that forbids it. */
  COST_ALLOCATION_STATE_INVALID: 'ACCOUNTING_COST_ALLOCATION_STATE_INVALID',
  /** Phase 8C · 422 — a policy/run payload violates the allocation rules. */
  COST_ALLOCATION_INVALID: 'ACCOUNTING_COST_ALLOCATION_INVALID',
  /** Phase 8C · 422 — missing accounts, journal register or dimension references. */
  COST_ALLOCATION_CONFIGURATION_REQUIRED: 'ACCOUNTING_COST_ALLOCATION_CONFIGURATION_REQUIRED',
  /** Phase 8D · 422 — a controlled scope has no published policy or the policy is OFF (fail-closed, ADR-0010 D5). */
  BUDGET_CONFIGURATION_REQUIRED: 'ACCOUNTING_BUDGET_CONFIGURATION_REQUIRED',
  /** Phase 8D · 422 — a BLOCK-mode reservation exceeds available budget (allocation − actual − open). */
  BUDGET_INSUFFICIENT_FUNDS: 'ACCOUNTING_BUDGET_INSUFFICIENT_FUNDS',
  /** Phase 8D · 422 — the named exception is not in APPROVED state for this scope. */
  BUDGET_EXCEPTION_REQUIRED: 'ACCOUNTING_BUDGET_EXCEPTION_REQUIRED',
} as const;

export type AccountingPostingErrorCode =
  (typeof ACCOUNTING_POSTING_ERROR)[keyof typeof ACCOUNTING_POSTING_ERROR];
/**
 * The one place a code becomes an HTTP status.
 *
 * `ACCOUNTING_TENANT_REQUIRED`, `ACCOUNTING_SELF_APPROVAL_FORBIDDEN` and `ACCOUNTING_APPROVAL_REQUIRED` are
 * **403** and not 409/422 — they are authorization refusals (`11` §I.3 asymmetry 1). Everything else that is a
 * state or data conflict is a 409 or a 422, and the two `500`s are the two conditions the design calls "a defect,
 * not a policy".
 */
const HTTP_STATUS: Record<AccountingPostingErrorCode, number> = {
  ACCOUNTING_TENANT_REQUIRED: 403,
  ACCOUNTING_SELF_APPROVAL_FORBIDDEN: 403,
  ACCOUNTING_APPROVAL_REQUIRED: 403,
  ACCOUNTING_LEGAL_ENTITY_NOT_FOUND: 404,
  ACCOUNTING_BOOK_NOT_FOUND: 404,
  ACCOUNTING_JOURNAL_NOT_FOUND: 404,
  ACCOUNTING_PERIOD_NOT_FOUND: 404,
  ACCOUNTING_ENTRY_NOT_FOUND: 404,
  ACCOUNTING_POSTING_RESULT_NOT_FOUND: 404,
  ACCOUNTING_PARTY_NOT_FOUND: 404,
  ACCOUNTING_PARTY_NOT_ACTIVE: 409,
  ACCOUNTING_PARTY_CONTROL_ACCOUNT_INVALID: 422,
  ACCOUNTING_AP_INVOICE_NOT_FOUND: 404,
  ACCOUNTING_AP_INVOICE_STATE_INVALID: 409,
  ACCOUNTING_AP_INVOICE_DUPLICATE: 409,
  ACCOUNTING_AP_INVOICE_INVALID: 422,
  ACCOUNTING_AP_PAYMENT_NOT_FOUND: 404,
  ACCOUNTING_AP_PAYMENT_STATE_INVALID: 409,
  ACCOUNTING_AP_ALLOCATION_EXCEEDS: 422,
  ACCOUNTING_AP_ALLOCATION_TOTAL_MISMATCH: 422,
  ACCOUNTING_AR_INVOICE_NOT_FOUND: 404,
  ACCOUNTING_AR_INVOICE_STATE_INVALID: 409,
  ACCOUNTING_AR_INVOICE_DUPLICATE: 409,
  ACCOUNTING_AR_INVOICE_INVALID: 422,
  ACCOUNTING_AR_RECEIPT_NOT_FOUND: 404,
  ACCOUNTING_AR_RECEIPT_STATE_INVALID: 409,
  ACCOUNTING_AR_ALLOCATION_EXCEEDS: 422,
  ACCOUNTING_AR_ALLOCATION_TOTAL_MISMATCH: 422,
  ACCOUNTING_BOOK_NOT_ACTIVE: 409,
  ACCOUNTING_APPROVAL_DECIDED_IN_FUTURE: 409,
  ACCOUNTING_PERIOD_NOT_OPEN: 409,
  ACCOUNTING_ENTRY_NOT_EDITABLE: 409,
  ACCOUNTING_ENTRY_NOT_DRAFT: 409,
  ACCOUNTING_ENTRY_ALREADY_POSTED: 409,
  ACCOUNTING_POSTED_IMMUTABLE: 409,
  ACCOUNTING_ALREADY_REVERSED: 409,
  ACCOUNTING_REVERSAL_NOT_POSTED: 409,
  ACCOUNTING_LINE_BOOK_PERIOD_MISMATCH: 409,
  ACCOUNTING_IDEMPOTENCY_CONFLICT: 409,
  ACCOUNTING_VERSION_CONFLICT: 409,
  ACCOUNTING_ENTRY_EMPTY: 422,
  ACCOUNTING_ENTRY_UNBALANCED: 422,
  ACCOUNTING_LINE_SHAPE_INVALID: 422,
  ACCOUNTING_AMOUNT_PRECISION_INVALID: 422,
  ACCOUNTING_AMOUNT_NOT_STRING: 422,
  ACCOUNTING_ACCOUNT_UNRESOLVED: 422,
  ACCOUNTING_ACCOUNT_NOT_POSTABLE: 422,
  ACCOUNTING_DIMENSION_INVALID: 422,
  ACCOUNTING_RATE_MISSING: 422,
  ACCOUNTING_CURRENCY_UNKNOWN: 422,
  ACCOUNTING_REASON_REQUIRED: 422,
  ACCOUNTING_PROVENANCE_MISSING: 422,
  ACCOUNTING_ROUNDING_POLICY_UNSUPPORTED: 422,
  ACCOUNTING_ACCOUNT_NATURE_INVALID: 422,
  ACCOUNTING_DIMENSION_RULE_FORBIDDEN: 422,
  ACCOUNTING_DIMENSION_REQUIRED_MISSING: 422,
  ACCOUNTING_REFERENCE_CONTRACT_INVALID: 422,
  ACCOUNTING_REFERENCE_BOOK_MISMATCH: 409,
  ACCOUNTING_REFERENCE_VERSION_STALE: 409,
  ACCOUNTING_NUMBER_ALLOCATION_FAILED: 500,
  ACCOUNTING_POSTING_INTEGRITY_FAILURE: 500,
  ACCOUNTING_REQUIRES_CONFIGURATION: 422,
  ACCOUNTING_TREASURY_NOT_FOUND: 404,
  ACCOUNTING_TREASURY_ACCOUNT_INACTIVE: 409,
  ACCOUNTING_TREASURY_INVALID: 422,
  ACCOUNTING_TREASURY_STATE_INVALID: 409,
  ACCOUNTING_TREASURY_CHECK_TRANSITION_INVALID: 409,
  ACCOUNTING_TREASURY_STATEMENT_DUPLICATE: 409,
  ACCOUNTING_TREASURY_STATEMENT_LINE_INVALID: 422,
  ACCOUNTING_TREASURY_RECONCILE_UNRESOLVED: 409,
  ACCOUNTING_TREASURY_DUPLICATE_EXECUTION: 409,
  ACCOUNTING_TAX_NOT_FOUND: 404,
  ACCOUNTING_TAX_STATE_INVALID: 409,
  ACCOUNTING_TAX_INVALID: 422,
  ACCOUNTING_TAX_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_FIXED_ASSET_NOT_FOUND: 404,
  ACCOUNTING_FIXED_ASSET_STATE_INVALID: 409,
  ACCOUNTING_FIXED_ASSET_INVALID: 422,
  ACCOUNTING_FIXED_ASSET_DUPLICATE: 409,
  ACCOUNTING_FIXED_ASSET_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_INVENTORY_NOT_FOUND: 404,
  ACCOUNTING_INVENTORY_STATE_INVALID: 409,
  ACCOUNTING_INVENTORY_SNAPSHOT_STALE: 409,
  ACCOUNTING_INVENTORY_INVALID: 422,
  ACCOUNTING_INVENTORY_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_INVENTORY_INSUFFICIENT_STOCK: 409,
  ACCOUNTING_LANDED_COST_NOT_FOUND: 404,
  ACCOUNTING_LANDED_COST_STATE_INVALID: 409,
  ACCOUNTING_LANDED_COST_INVALID: 422,
  ACCOUNTING_LANDED_COST_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_COST_ALLOCATION_NOT_FOUND: 404,
  ACCOUNTING_COST_ALLOCATION_STATE_INVALID: 409,
  ACCOUNTING_COST_ALLOCATION_INVALID: 422,
  ACCOUNTING_COST_ALLOCATION_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_BUDGET_CONFIGURATION_REQUIRED: 422,
  ACCOUNTING_BUDGET_INSUFFICIENT_FUNDS: 422,
  ACCOUNTING_BUDGET_EXCEPTION_REQUIRED: 422,
};

/** The status this code answers with. Total over the vocabulary — a missing entry is a compile error. */
export function httpStatusFor(code: AccountingPostingErrorCode): number {
  return HTTP_STATUS[code];
}

/**
 * Facts a caller may see alongside a code.
 *
 * Scalars only, and the writer's own call sites are the audit of that: no amount, no line content, no SQL, no
 * connection string and no Prisma `meta` object is ever placed here. Ids are permissible because the caller
 * already holds the id it asked about; a count is permissible because a count is not accounting data.
 */
export type AccountingPostingErrorDetails = Readonly<
  Record<string, string | number | boolean | null>
>;

/**
 * THE domain error. One class, one code, one status — and a message that is safe to log and safe to return.
 *
 * `details` is deliberately NOT merged into `message`: a message is the human sentence, details are the
 * machine-readable facts, and keeping them apart is what stops a caller-parsed message from becoming an
 * accidental second contract.
 */
export class AccountingPostingError extends Error {
  readonly code: AccountingPostingErrorCode;
  readonly httpStatus: number;
  readonly details: AccountingPostingErrorDetails;

  constructor(
    code: AccountingPostingErrorCode,
    message: string,
    details: AccountingPostingErrorDetails = {}
  ) {
    super(message);
    this.name = 'AccountingPostingError';
    this.code = code;
    this.httpStatus = httpStatusFor(code);
    this.details = details;
  }
}

/** The one constructor the writer uses, so no call site spells a code twice. */
export function postingError(
  code: AccountingPostingErrorCode,
  message: string,
  details: AccountingPostingErrorDetails = {}
): AccountingPostingError {
  return new AccountingPostingError(code, message, details);
}

/** A refusal is a value, not a crash: callers branch on this instead of on `instanceof Error`. */
export function isAccountingPostingError(value: unknown): value is AccountingPostingError {
  return value instanceof AccountingPostingError;
}

/** The Prisma unique-violation code, named once so no call site compares a string literal. */
export const PRISMA_UNIQUE_VIOLATION = 'P2002';

/** Does this value carry a Prisma error code? Deliberately structural: no client type is imported here. */
export function prismaErrorCodeOf(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}
