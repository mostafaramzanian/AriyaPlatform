import {
  classifyPostingErrorCode,
  financialPostingIdempotencyKey,
  isScheduled,
  nextAttemptAt,
  retryDelayMs,
  FINANCIAL_POSTING_BACKOFF_BASE_MS,
  FINANCIAL_POSTING_BACKOFF_MAX_MS,
  FINANCIAL_POSTING_MAX_ATTEMPTS,
  FINANCIAL_POSTING_PERMANENT_ERROR_CODES,
} from './financial-posting-intent.policy';

/**
 * WP-G — the retry policy, measured WITHOUT a database.
 *
 * Every assertion below is a rule `10` §E.5.1 states, turned into a fact a reviewer can re-run: the key is
 * derived from the fact and not from the attempt (`CD-17`), a permanent refusal is never retried, and the
 * backoff is exponential, capped and deterministic.
 */
describe('WP-G posting-intent policy — the key, the classification and the backoff', () => {
  it('derives CD-17’s key <context>:<documentType>:<documentId>:<state>', () => {
    expect(
      financialPostingIdempotencyKey({
        sourceContext: 'financial',
        sourceType: 'CHECK_ISSUE',
        sourceDocumentId: 'doc-1',
        sourceState: 'ISSUED',
      })
    ).toBe('financial:CHECK_ISSUE:doc-1:ISSUED');

    /** The same fact derives the same key on every attempt: that is what makes a retry a replay. */
    expect(
      financialPostingIdempotencyKey({
        sourceContext: 'financial',
        sourceType: 'CHECK_ISSUE',
        sourceDocumentId: 'doc-1',
        sourceState: 'ISSUED',
      })
    ).toBe('financial:CHECK_ISSUE:doc-1:ISSUED');
  });

  it('refuses a component that makes the derived key ambiguous', () => {
    expect(() =>
      financialPostingIdempotencyKey({
        sourceContext: 'financial',
        sourceType: 'CHECK:ISSUE',
        sourceDocumentId: 'doc-1',
        sourceState: 'ISSUED',
      })
    ).toThrow(/must not contain ':'/);
    expect(() =>
      financialPostingIdempotencyKey({
        sourceContext: 'financial',
        sourceType: 'CHECK_ISSUE',
        sourceDocumentId: '',
        sourceState: 'ISSUED',
      })
    ).toThrow(/non-empty/);
  });

  it('treats every PERMANENT refusal of E.5.1 as permanent, including the AMOUNT family', () => {
    for (const code of FINANCIAL_POSTING_PERMANENT_ERROR_CODES) {
      expect({ code, klass: classifyPostingErrorCode(code) }).toEqual({ code, klass: 'PERMANENT' });
    }
    expect(classifyPostingErrorCode('ACCOUNTING_AMOUNT_PRECISION_INVALID')).toBe('PERMANENT');
    expect(classifyPostingErrorCode('ACCOUNTING_AMOUNT_NOT_STRING')).toBe('PERMANENT');
  });

  it('treats an allocation failure, a PENDING result and an unknown code as retryable', () => {
    /** `E.5.1`: `ACCOUNTING_NUMBER_ALLOCATION_FAILED` is 500-class — the ledger was busy, not wrong. */
    expect(classifyPostingErrorCode('ACCOUNTING_NUMBER_ALLOCATION_FAILED')).toBe('RETRYABLE');
    /** A `PENDING` result carries no code at all, and a `PENDING` result is ALWAYS retryable. */
    expect(classifyPostingErrorCode(null)).toBe('RETRYABLE');
    expect(classifyPostingErrorCode(undefined)).toBe('RETRYABLE');
    /** Unknown stays visible: the conservative direction never abandons a document silently. */
    expect(classifyPostingErrorCode('SOMETHING_NEW')).toBe('RETRYABLE');
  });

  it('backs off exponentially, caps at the ceiling, and jitters deterministically', () => {
    const first = retryDelayMs(1, 'financial:CHECK_ISSUE:doc-1:ISSUED');
    const second = retryDelayMs(2, 'financial:CHECK_ISSUE:doc-1:ISSUED');
    expect(first).toBeGreaterThanOrEqual(FINANCIAL_POSTING_BACKOFF_BASE_MS);
    expect(first).toBeLessThanOrEqual(Math.round(FINANCIAL_POSTING_BACKOFF_BASE_MS * 1.25));
    expect(second).toBeGreaterThan(first);
    /** Deterministic: the same key and attempt give the same instant, so the suite can assert it exactly. */
    expect(retryDelayMs(2, 'financial:CHECK_ISSUE:doc-1:ISSUED')).toBe(second);
    /** Jittered: two documents that fail on the same attempt do not retry in lockstep. */
    expect(retryDelayMs(2, 'financial:CHECK_ISSUE:doc-2:ISSUED')).not.toBe(second);
    /** Capped: a very late attempt never waits longer than the ceiling. */
    expect(retryDelayMs(60, 'financial:CHECK_ISSUE:doc-1:ISSUED')).toBeLessThanOrEqual(
      FINANCIAL_POSTING_BACKOFF_MAX_MS
    );
  });

  it('schedules the next attempt, then stops scheduling and keeps the row for an operator', () => {
    const now = new Date('2026-11-13T10:00:00.000Z');
    const scheduled = nextAttemptAt(1, 'financial:CHECK_ISSUE:doc-1:ISSUED', now);
    expect(scheduled).not.toBeNull();
    expect(scheduled!.getTime()).toBe(now.getTime() + retryDelayMs(1, 'financial:CHECK_ISSUE:doc-1:ISSUED'));

    /** At the budget the row is NOT deleted and NOT dropped: it stops being scheduled (`E.5.1`). */
    expect(nextAttemptAt(FINANCIAL_POSTING_MAX_ATTEMPTS, 'k', now)).toBeNull();
    expect(isScheduled(FINANCIAL_POSTING_MAX_ATTEMPTS, new Date())).toBe(false);
    /** `NULL` `next_attempt_at` means "no longer scheduled", never "due now". */
    expect(isScheduled(0, null)).toBe(false);
    expect(isScheduled(0, now)).toBe(true);
  });
});