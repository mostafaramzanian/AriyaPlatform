/**
 * WP-G — THE SOURCE-SIDE RETRY POLICY: the key, the classification and the backoff, as PURE FUNCTIONS.
 *
 * WHY THIS IS ITS OWN FILE AND NOT METHODS ON THE SERVICE. Two of the three answers here are the difference
 * between a recovery mechanism and a defect: a key that is regenerated on retry creates a SECOND ledger entry
 * (`10` §E.5.1: *"a retry that could create a second entry would be a defect, not a policy"*), and a permanent
 * refusal that is retried forever appends noise to the C5 list instead of asking a human to correct the
 * document. Both are worth measuring without a database, a Nest container or a mock, so they are functions.
 *
 * THE THREE ANSWERS, EACH TRACED TO ITS SOURCE
 * --------------------------------------------
 *   1. `financialPostingIdempotencyKey` — `CD-17`: `<context>:<documentType>:<documentId>:<state>`. Derived, never
 *      invented, never persisted as a fresh value on retry.
 *   2. `classifyPostingErrorCode` — `10` §E.5.1's PERMANENT list. A `PENDING` result is ALWAYS retryable, and an
 *      unknown code is retryable too: the conservative direction keeps the row visible and bounded by
 *      `maxAttempts`, while the other direction would silently abandon a document that a later attempt could
 *      have posted.
 *   3. `retryDelayMs` — exponential with bounded jitter. The jitter is DETERMINISTIC (derived from the key and
 *      the attempt), because a random jitter makes an acceptance test either flaky or untested: the suite can
 *      assert the exact instant the next attempt becomes due, and two sweepers still spread out because their
 *      keys differ.
 */

/** The permanent (NOT retryable) refusals of `10` §E.5.1, in Accounting's own vocabulary. */
export const FINANCIAL_POSTING_PERMANENT_ERROR_CODES: readonly string[] = [
  'ACCOUNTING_ENTRY_UNBALANCED',
  'ACCOUNTING_ACCOUNT_UNRESOLVED',
  'ACCOUNTING_ACCOUNT_NOT_POSTABLE',
  'ACCOUNTING_DIMENSION_INVALID',
  'ACCOUNTING_DIMENSION_REQUIRED_MISSING',
  'ACCOUNTING_DIMENSION_RULE_FORBIDDEN',
  'ACCOUNTING_PERIOD_NOT_OPEN',
  'ACCOUNTING_RATE_MISSING',
  'ACCOUNTING_SELF_APPROVAL_FORBIDDEN',
  'ACCOUNTING_APPROVAL_REQUIRED',
  'ACCOUNTING_LINE_SHAPE_INVALID',
  'ACCOUNTING_PROVENANCE_MISSING',
] as const;

/** `ACCOUNTING_AMOUNT_*` is a family, not one code (`10` §E.5.1 writes it as `ACCOUNTING_AMOUNT_*`). */
export const FINANCIAL_POSTING_PERMANENT_ERROR_PREFIXES: readonly string[] = ['ACCOUNTING_AMOUNT_'] as const;

/** How many times the sweeper will call the ledger for one intent before it asks a human (`E.5.1`). */
export const FINANCIAL_POSTING_MAX_ATTEMPTS = 10;

/** First retry delay. Short enough that W1/W2 recover without an operator, long enough not to spin. */
export const FINANCIAL_POSTING_BACKOFF_BASE_MS = 15_000;

/** Ceiling of the exponential backoff. An intent past this waits an hour, not a day. */
export const FINANCIAL_POSTING_BACKOFF_MAX_MS = 60 * 60 * 1000;

/** The claim lease: how long a claimed row stays invisible to a concurrent sweeper before it expires. */
export const FINANCIAL_POSTING_CLAIM_LEASE_MS = 5 * 60 * 1000;

/** The key's separator, and the reason a component may not contain it (`CD-17`). */
export const FINANCIAL_POSTING_KEY_SEPARATOR = ':';

export type FinancialPostingRetryClass = 'PERMANENT' | 'RETRYABLE';

/** `<context>:<documentType>:<documentId>:<state>` — and a refusal when a component makes it ambiguous. */
export function financialPostingIdempotencyKey(input: {
  readonly sourceContext: string;
  readonly sourceType: string;
  readonly sourceDocumentId: string;
  readonly sourceState: string;
}): string {
  const parts = [input.sourceContext, input.sourceType, input.sourceDocumentId, input.sourceState];
  for (const part of parts) {
    if (!part || part.includes(FINANCIAL_POSTING_KEY_SEPARATOR)) {
      throw new Error(
        `A posting idempotency key component must be non-empty and must not contain '${FINANCIAL_POSTING_KEY_SEPARATOR}': ${JSON.stringify(part)}`
      );
    }
  }
  return parts.join(FINANCIAL_POSTING_KEY_SEPARATOR);
}

/** Permanent, or retryable. An unknown code is RETRYABLE — and bounded by `maxAttempts`. */
export function classifyPostingErrorCode(code: string | null | undefined): FinancialPostingRetryClass {
  if (!code) return 'RETRYABLE';
  if (FINANCIAL_POSTING_PERMANENT_ERROR_CODES.includes(code)) return 'PERMANENT';
  if (FINANCIAL_POSTING_PERMANENT_ERROR_PREFIXES.some((prefix) => code.startsWith(prefix))) {
    return 'PERMANENT';
  }
  return 'RETRYABLE';
}

/** A stable 32-bit hash, used ONLY to spread the jitter deterministically. Not a security primitive. */
function stableHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * The delay before attempt `attempts + 1`: `base · 2^(attempts-1)`, capped, plus 0–25% deterministic jitter.
 *
 * `attempts` is the count of attempts ALREADY made (the row's value before this failure is recorded), so the
 * first failure schedules `base`, the second `2·base`, and so on. `Math.min` before the jitter keeps an
 * over-cap result from exceeding the ceiling by 25%.
 */
export function retryDelayMs(attempts: number, idempotencyKey: string): number {
  const safeAttempts = Math.max(1, Math.floor(attempts));
  const exponential = FINANCIAL_POSTING_BACKOFF_BASE_MS * Math.pow(2, safeAttempts - 1);
  const capped = Math.min(exponential, FINANCIAL_POSTING_BACKOFF_MAX_MS);
  const jitter = (stableHash(`${idempotencyKey}:${safeAttempts}`) % 1000) / 4000; // 0 … 0.24975
  return Math.min(Math.round(capped * (1 + jitter)), FINANCIAL_POSTING_BACKOFF_MAX_MS);
}

/** The instant the next attempt becomes due, or `null` when the intent has exhausted its attempts. */
export function nextAttemptAt(attempts: number, idempotencyKey: string, now: Date): Date | null {
  if (attempts >= FINANCIAL_POSTING_MAX_ATTEMPTS) return null;
  return new Date(now.getTime() + retryDelayMs(attempts, idempotencyKey));
}

/** Whether a row is still inside its attempt budget. `null` `nextAttemptAt` means "no longer scheduled". */
export function isScheduled(attempts: number, nextAttemptAtValue: Date | null): boolean {
  return attempts < FINANCIAL_POSTING_MAX_ATTEMPTS && nextAttemptAtValue !== null;
}