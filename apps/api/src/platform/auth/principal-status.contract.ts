import { Injectable } from '@nestjs/common';

/**
 * Phase 7.29: the DURABLE PRINCIPAL-STATUS port — "is this identity still allowed?", answered from
 * a source that outlives this process, and NOT from this process's memory.
 *
 * THE GAP THIS FILE NAMES, IN ONE PARAGRAPH
 * ----------------------------------------
 * The deny-set (`token-revocation.ts`) is bounded, TTL'd, PER PROCESS, IN MEMORY, and today it is
 * filled only by a broker feed. Three consequences follow directly from those four words, and
 * Phase 7.28 §D recorded them as findings F-728-01..04 without changing any policy:
 *
 *   * a process that was never given a broker (`RABBITMQ_URL` unset) has an EMPTY deny-set, so its
 *     only bound on a revoked token is the access TTL;
 *   * a process restarted after a revocation starts with an empty deny-set again, so it can accept
 *     a token another process has already revoked;
 *   * an event that was never delivered is not noticed by anything that cannot consult state.
 *
 * A TTL bound is a bound, but it is the WRONG AUTHORITY: "the token may still be good for up to
 * 300 seconds" is not "the identity is still allowed". This port is the authority the decision
 * belong to, and every enforcement point asks it the same question.
 *
 * WHAT IT IS NOT
 * --------------
 * It is not a cache and it has no policy of its own: it answers with what durable state says at the
 * instant it is asked, and it reports `unavailable` — never `active` — when it cannot find out.
 * Failure to ask is never an answer in the caller's favour; that rule is enforced by every caller,
 * not by hoping this one repents.
 *
 * `detail` IS OPERATOR-FACING ONLY
 * --------------------------------
 * It carries a short reason ("no row for this subject", "token version is behind the durable
 * version") and never a token, a credential, a permission list or a claim VALUE. The reason codes
 * are what a post-incident review needs; the values are what an attacker would want.
 */
export type PrincipalStatus =
  /** The row exists, its `tokenVersion` is not ahead of the token, and the tenant claim matches. */
  | 'active'
  /** The durable credential version is ahead of the token's `ver`: this token is revoked. */
  | 'revoked'
  /** No such subject exists any more (a hard-deleted account, or a token for a user who never was). */
  | 'unknown-principal'
  /** The token claims a tenant the durable row does not hold — a stale, reused or forged `tid`. */
  | 'tenant-mismatch'
  /** The question COULD NOT BE ANSWERED (the durable source is unreachable or erroring). */
  | 'unavailable';

export interface PrincipalStatusQuery {
  /** The authenticated subject. */
  readonly userId: string;
  /** The token's `ver` claim: the durable `tokenVersion` must not be ahead of it. */
  readonly ver: number;
  /** The token's `tid` claim, or null when the token carries none (the legacy bridge). */
  readonly tenantIdClaim: string | null;
}

export interface PrincipalStatusResult {
  readonly status: PrincipalStatus;
  readonly detail: string | null;
}

/** What a runtime can say about its ability to answer the question at all. Reported, never inferred. */
export interface PrincipalStatusPosture {
  readonly mode: 'durable' | 'declared-absent';
  readonly detail: string;
}

/**
 * The port.
 *
 * `check` must not throw: an unreachable database is a RESULT (`unavailable`), because a caller
 * that has to catch an exception to learn "I could not find out" will eventually treat the throw as
 * a transient hiccup and let the request through.
 */
export abstract class PrincipalStatusAuthority {
  abstract check(query: PrincipalStatusQuery): Promise<PrincipalStatusResult>;

  abstract posture(): PrincipalStatusPosture;
}

/** The DI token, so a runtime that binds nothing gets the declared absence rather than a hole. */
export const PRINCIPAL_STATUS_AUTHORITY = 'PRINCIPAL_STATUS_AUTHORITY';

/** The sentence a runtime with no durable source reports, in the log and in readiness. */
export const PRINCIPAL_STATUS_ABSENT_REASON =
  'this runtime binds no durable principal-status source (no Core database), so revocation is bounded by the deny-set feed and the access TTL';

/**
 * The declared absence, for a runtime that has no Core database to ask.
 *
 * It exists so "there is no source" is a VALUE a runtime can be built with, rather than a missing
 * provider that would make the two situations indistinguishable in a stack trace. Its `check`
 * answers `unavailable` — the fail-closed answer — so a caller that forgets to consult `posture()`
 * refuses the request instead of silently accepting it.
 */
@Injectable()
export class DeclaredAbsentPrincipalStatusAuthority extends PrincipalStatusAuthority {
  check(): Promise<PrincipalStatusResult> {
    return Promise.resolve({ status: 'unavailable', detail: PRINCIPAL_STATUS_ABSENT_REASON });
  }

  posture(): PrincipalStatusPosture {
    return { mode: 'declared-absent', detail: PRINCIPAL_STATUS_ABSENT_REASON };
  }
}
