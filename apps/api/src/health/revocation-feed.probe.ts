import { Inject, Injectable, Optional } from '@nestjs/common';
import { TokenRevocationRegistry } from '../platform/auth/token-revocation';
import {
  PRINCIPAL_STATUS_AUTHORITY,
  PrincipalStatusAuthority,
} from '../platform/auth/principal-status.contract';
import type { ProbeResult } from './health.contract';

/**
 * PHASE W3 (P4): the revocation feed's posture as a readiness CHECK — never a
 * gate. `ttl-bound-only` is a documented, legal degraded posture (the token TTL
 * bound still applies), so this probe is always `optional`: it REPORTS whether
 * the deny-set feed is actually wired, it never takes a runtime out of rotation.
 *
 * `TokenRevocationRegistry` is OPTIONAL in this graph because a runtime that
 * binds no token seam (a Core-only or CMS-only process) has no registry at all —
 * that absence is `not-configured`, not a failure.
 *
 * PHASE 7.29 (the durable source). The probe now also reports the DURABLE
 * principal-status authority, because the two together are the honest answer to
 * "can this process verify a revocation at all?":
 *
 *   durable + registry wired      → 'ok'             enforcement ttl + durable + deny-set
 *   durable + feed not wired      → 'ok'             the durable check is the authority; the feed
 *                                                    only makes OTHER processes' sockets close sooner
 *   durable + no registry         → 'not-configured' (no deny-set seam in this runtime)
 *   no durable + feed wired       → 'ok'             the documented feed-only posture
 *   no durable + no broker        → 'not-configured' declared absence, TTL-bound
 *   configured but feed down      → 'failed'         broker lost and NOTHING else can answer
 *
 * WHY `failed` CANNOT BE GREEN. A `failed` optional probe lands in `optionalDegraded` and does not
 * block readiness — deliberately, because this probe does not own the database verdict. The state it
 * would otherwise have to flag (a runtime that can verify nothing) is ALREADY blocking: in every
 * runtime that binds the durable authority, the Core database is a `required` check, so an
 * unverifiable identity and an unhealthy process are the same condition, reported by the check that
 * owns it. What this probe must never do is claim `ok` for a guarantee the runtime did not bind, and
 * it does not.
 *
 * `detail` carries only the posture's own one-sentence reason — never a broker URL
 * (the feed never states one) and never a token claim.
 */
@Injectable()
export class RevocationFeedProbe {
  constructor(
    @Optional() private readonly registry: TokenRevocationRegistry | null = null,
    @Optional()
    @Inject(PRINCIPAL_STATUS_AUTHORITY)
    private readonly authority: PrincipalStatusAuthority | null = null
  ) {}

  probe(): ProbeResult[] {
    const durable = this.authority?.posture().mode === 'durable';

    if (!this.registry) {
      return [
        {
          key: 'tokenRevocationFeed',
          status: 'not-configured',
          requirement: 'optional',
          detail: durable
            ? 'no token revocation registry is bound in this runtime; every request and socket is still verified against the durable principal source'
            : 'no token revocation registry is bound in this runtime',
        },
      ];
    }

    const snapshot = this.registry.snapshot();

    if (durable) {
      return [
        {
          key: 'tokenRevocationFeed',
          status: 'ok',
          requirement: 'optional',
          detail:
            snapshot.feedState === 'wired'
              ? 'revocation feed wired and the durable principal check is bound; enforcement is ttl + durable + deny-set'
              : `the durable principal check is bound; the revocation feed is ${snapshot.feedState} (${snapshot.feedDetail ?? 'no detail'}), so socket eviction in OTHER processes waits for the re-check interval`,
        },
      ];
    }

    if (snapshot.enforcement === 'ttl-and-deny-set' && snapshot.feedState === 'wired') {
      return [
        {
          key: 'tokenRevocationFeed',
          status: 'ok',
          requirement: 'optional',
          detail: 'revocation feed wired; enforcement is ttl-and-deny-set',
        },
      ];
    }

    const configured = Boolean(process.env.RABBITMQ_URL?.trim());
    return [
      {
        key: 'tokenRevocationFeed',
        status: configured ? 'failed' : 'not-configured',
        requirement: 'optional',
        detail: configured
          ? `revocation feed is ${snapshot.feedState} (${snapshot.feedDetail ?? 'no detail'}) — enforcement is ttl-bound-only`
          : 'RABBITMQ_URL is not configured — enforcement is ttl-bound-only',
      },
    ];
  }
}
