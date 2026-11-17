/**
 * WP-G — THE INTENT LIFECYCLE'S TYPED REFUSALS.
 *
 * WHY A CLASS AND NOT A THROWN STRING. Every refusal below is a fact the caller must be able to branch on:
 * "this payload names a different fact than the stored intent" (`KEY_MISMATCH` / `SOURCE_CONFLICT`) is a bug in
 * the source's key derivation and must never be retried; "the ledger is unreachable" (`POSTING_UNAVAILABLE`) is
 * the one failure `C8` says must surface as an ERROR to the user while the intent stays `PENDING` for the
 * sweeper. Collapsing those two into one message is how a source ends up retrying a mistake forever or
 * swallowing a real outage.
 *
 * NOTHING HERE IS AN `ACCOUNTING_*` CODE, and that is deliberate. Accounting's codes travel VERBATIM into
 * `last_error_code` (they are what `11` §I.3 defines and what the user must see). The codes below describe the
 * SOURCE-side protocol around that call, so they live in the source's own vocabulary.
 */

/** The source-side refusals of the posting-intent lifecycle. */
export const FINANCIAL_POSTING_INTENT_ERROR = {
  /** A field is missing or malformed: an empty line list, a non-decimal amount, an empty tenant. */
  INVALID_INPUT: 'FINANCIAL_POSTING_INTENT_INVALID_INPUT',
  /** The stated key is not the key its own source triple derives (`CD-17`). Never regenerated on retry. */
  KEY_MISMATCH: 'FINANCIAL_POSTING_INTENT_KEY_MISMATCH',
  /** A stored intent already exists for this source state with a DIFFERENT request: two facts, one key. */
  SOURCE_CONFLICT: 'FINANCIAL_POSTING_INTENT_SOURCE_CONFLICT',
  /** The intent is not `PENDING`, so a transition was attempted on a terminal row. */
  NOT_PENDING: 'FINANCIAL_POSTING_INTENT_NOT_PENDING',
  /** No intent exists for that `(tenant, id)` — the same answer a foreign tenant receives. */
  NOT_FOUND: 'FINANCIAL_POSTING_INTENT_NOT_FOUND',
  /**
   * The dispatch port is not bound, or the ledger answered with an infrastructure failure.
   *
   * `C8` — the source FAILS CLOSED: the caller receives an error, the intent stays `PENDING`, and the sweeper
   * retries with the SAME key. This is never a rejection: recording one would state that the document cannot be
   * accounted for, which nobody established.
   */
  POSTING_UNAVAILABLE: 'FINANCIAL_POSTING_INTENT_POSTING_UNAVAILABLE',
} as const;

export type FinancialPostingIntentErrorCode =
  (typeof FINANCIAL_POSTING_INTENT_ERROR)[keyof typeof FINANCIAL_POSTING_INTENT_ERROR];

export class FinancialPostingIntentError extends Error {
  constructor(
    readonly code: FinancialPostingIntentErrorCode,
    message: string,
    readonly detail: { readonly intentId?: string; readonly cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'FinancialPostingIntentError';
  }
}

export function isFinancialPostingIntentError(
  value: unknown
): value is FinancialPostingIntentError {
  return value instanceof FinancialPostingIntentError;
}

/** The one constructor call site, so every refusal carries a code and a sentence a reviewer can read. */
export function refusePostingIntent(
  code: FinancialPostingIntentErrorCode,
  message: string,
  detail: { readonly intentId?: string; readonly cause?: unknown } = {}
): never {
  throw new FinancialPostingIntentError(code, message, detail);
}