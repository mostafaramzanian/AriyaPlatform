import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  PrincipalStatusAuthority,
  type PrincipalStatusPosture,
  type PrincipalStatusQuery,
  type PrincipalStatusResult,
} from '../platform/auth/principal-status.contract';

/**
 * Phase 7.29: Core's binding of the durable principal-status port.
 *
 * WHY THE `User` ROW IS THE RIGHT DURABLE SOURCE, AND NOT A NEW TABLE
 * -------------------------------------------------------------------
 * Everything this decision needs already exists on one row, indexed by primary key:
 *
 *   * the row's EXISTENCE — a hard-deleted account has no row, and "no row" is a refusal;
 *   * `tokenVersion` — incremented by every revocation act this product has (logout-all, password
 *     reset, and the administrative revocation added by this phase). A token whose `ver` is behind
 *     the durable value is a token that was revoked, and no amount of restarts or missing brokers
 *     changes that;
 *   * `tenantId` — so a `tid` claim can be compared against the tenant the account actually holds.
 *
 * A second store (a `revoked_at` column, a revocation table, a Redis key) would be a SECOND ANSWER
 * to one question, and the failure mode of two answers is that they disagree during the incident
 * they were built for. There is no second answer here: the column the writes already touch is the
 * column this reads, in ONE indexed lookup, and the whole check is expressible as a single row read
 * that no migration was needed to add.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not CACHE. A cache here is a window in which a revoked identity is still accepted, and
 * the correct amount of that window is zero. Callers that need to avoid asking twice within one
 * request memoise the ANSWER for that request (see `PrincipalStatusGuard`), which costs no
 * correctness: the second ask would happen inside the same microsecond window the first one did.
 *
 * It does not decide what to do about the answer. `active`/`revoked`/`unknown-principal`/
 * `tenant-mismatch`/`unavailable` are FACTS; refusing, or failing closed, is the caller's policy —
 * which is why the HTTP guard and the socket gateway can share this class and still apply their own
 * transport-appropriate enforcement.
 *
 * `tokenVersion > ver` (not `!==`): the token is refused when the durable version has MOVED AHEAD of
 * it, which is exactly "this token has been superseded". A token whose version is AHEAD of the row
 * is not revoked by this rule — it is impossible to have been issued, and the reachability of that
 * state is a question for the issuer, not for a revocation check that would otherwise be the place
 * every issuance bug turned into a mysterious 401.
 */
@Injectable()
export class CorePrincipalStatusAuthority extends PrincipalStatusAuthority {
  private readonly logger = new Logger(CorePrincipalStatusAuthority.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async check(query: PrincipalStatusQuery): Promise<PrincipalStatusResult> {
    if (!query.userId || query.userId.trim().length === 0) {
      return { status: 'unknown-principal', detail: 'the request carried no subject to check' };
    }

    let row: { id: string; tokenVersion: number; tenantId: string | null } | null;

    try {
      row = await this.prisma.user.findUnique({
        where: { id: query.userId },
        // The allowlist is the decision, made explicit: existence, the version, the tenant. Nothing
        // here can carry a credential, a display name or a claim value into a log line.
        select: { id: true, tokenVersion: true, tenantId: true },
      });
    } catch (err) {
      // NO FALL-THROUGH TO "fine, then": this is the one branch where an unavailable source must
      // not be readable as consent. The caller fails closed on `unavailable`.
      this.logger.warn(
        { err, stage: 'principal-status.unavailable' },
        'The durable principal source could not be read; the caller must fail closed',
      );
      return {
        status: 'unavailable',
        detail: 'the durable principal source could not be read',
      };
    }

    if (!row) {
      return { status: 'unknown-principal', detail: 'no account exists for this subject' };
    }

    if (row.tokenVersion > query.ver) {
      return {
        status: 'revoked',
        detail: 'the token version is behind the durable version',
      };
    }

    // A claim of a tenant this account does not hold is a STALE OR REUSED claim: the token was
    // issued for a tenancy the person has since moved out of (or never had). The durable row wins,
    // because it is the only one of the two that a revocation can update.
    if (query.tenantIdClaim !== null && row.tenantId !== query.tenantIdClaim) {
      return {
        status: 'tenant-mismatch',
        detail: 'the token names a tenant the account does not hold',
      };
    }

    return { status: 'active', detail: null };
  }

  posture(): PrincipalStatusPosture {
    return {
      mode: 'durable',
      detail:
        'the Core user row (existence, tokenVersion, tenantId) is read for every protected request and every socket handshake and re-validation',
    };
  }
}
