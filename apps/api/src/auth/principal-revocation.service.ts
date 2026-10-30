import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { NotificationPublisher } from '../notifications/notification.publisher';
import {
  REVOCATION_EVENT_CONTRACT,
  TokenRevocationRegistry,
  type RevocationEventOutcome,
} from '../platform/auth/token-revocation';
import { REVOCATION_ROUTING_KEY } from '../platform/auth/token-revocation-feed';

/**
 * Phase 7.29 — THE revocation act.
 *
 * ONE ORDER, AND THE REASON FOR EVERY STEP
 * ----------------------------------------
 *   1. COMMIT THE DURABLE CHANGE (`User.tokenVersion += 1`). This is the revocation. Everything
 *      after this line is propagation, and everything before it is preparation. The write is what
 *      makes the revocation survive a restart, a broker outage, a lost event and a process that was
 *      never listening — because the durable row is what every enforcement point finally asks.
 *   2. RECORD IT IN THIS PROCESS'S DENY-SET — immediately, synchronously, with no transport in
 *      between. Phase 7.28 measured the alternative: the act published to the broker, so a process
 *      with no broker never learned about its OWN revocation and the sockets it was holding were
 *      only bounded by the token TTL. Recording locally also evicts those sockets NOW (the registry
 *      evicts on every applied revocation), which is the difference between "revoked" and "revoked
 *      at the next handshake".
 *   3. DISSEMINATE to the other processes on `platform.revocation@v1`. The broker is the FAST PATH
 *      to processes that did not perform the act — never the source of truth. A publish that fails
 *      is REPORTED and bounded, and it never undoes step 1: a revocation that is rolled back to keep
 *      a queue writable is a revocation that did not happen.
 *
 * WHY A MISSING ROW IS NOT AN ERROR HERE
 * --------------------------------------
 * `P2025` means the account is already gone. There is nothing left to revoke — and a hard-deleted
 * account is refused by `CorePrincipalStatusAuthority` because its row no longer exists, so the
 * honest answer is "nothing to do", reported, not a 500 on a `logout-all` for a deleted user.
 *
 * IDEMPOTENCE. Running the act twice bumps the version twice, which is a stricter bar, not an
 * inconsistent one; both runs record monotonically (`recordLocalRevocation` refuses to lower an
 * existing entry), and both publish events that `apply` treats as `stale` on the second delivery.
 * There is no sequence of these calls that leaves a revoked identity accepted.
 */
@Injectable()
export class PrincipalRevocationService {
  private readonly logger = new Logger(PrincipalRevocationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: TokenRevocationRegistry,
    private readonly publisher: NotificationPublisher,
  ) {}

  /**
   * Revokes every access token of `userId`, durably, and reports what each step did.
   *
   * THROWS ONLY WHEN THE REVOCATION DID NOT HAPPEN. A durable write that fails for any reason other
   * than "the row is gone" propagates, because a caller that reported success for a revocation that
   * never committed would be the most dangerous bug in this file.
   */
  async revoke(userId: string, reason: string): Promise<RevocationOutcome> {
    const startedAt = Date.now();
    const revokedAt = new Date().toISOString();

    let updated: { tokenVersion: number; tenantId: string | null };

    try {
      updated = await this.prisma.user.update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
        select: { tokenVersion: true, tenantId: true },
      });
    } catch (err) {
      if (isRecordNotFound(err)) {
        this.logger.warn(
          { reason, stage: 'revocation.no-account' },
          'Revocation requested for an account that no longer exists; nothing to revoke',
        );
        return {
          durable: false,
          ver: null,
          localRecord: 'skipped',
          published: false,
          detail:
            'no account exists for this subject; its tokens are refused by the durable check',
        };
      }

      this.logger.error(
        { err, reason, stage: 'revocation.durable-failed' },
        'The durable revocation write failed; the revocation did NOT happen',
      );
      throw err;
    }

    // Step 2 — this process, now, without a broker.
    const localRecord = this.registry.recordLocalRevocation(
      userId,
      updated.tokenVersion,
      revokedAt,
    );

    // Step 3 — the other processes, best effort, never fatal.
    const published = await this.disseminate(
      userId,
      updated.tokenVersion,
      updated.tenantId,
      revokedAt,
    );

    this.logger.log(
      {
        reason,
        newVer: updated.tokenVersion,
        localRecord,
        published,
        durationMs: Date.now() - startedAt,
      },
      'Principal revocation committed',
    );

    return {
      durable: true,
      ver: updated.tokenVersion,
      localRecord,
      published,
      detail: `access tokens at or below version ${updated.tokenVersion} are revoked`,
    };
  }

  /**
   * Announces the revocation to the other processes.
   *
   * Never throws, and never un-does anything: `NotificationPublisher.publish` answers with its own
   * failure handling (a retry row, or a log when there is no Core database to write one), and a
   * broker that is down is exactly the case the durable check plus the socket re-validation path
   * exist to cover. `published: false` is therefore REPORTED as a degraded propagation, not as a
   * failed revocation.
   *
   * A TENANT-LESS USER GETS NO EVENT, because `tid` is a required, non-empty field of
   * `platform.revocation@v1` — and that is no longer a security gap the way it was before step 2
   * existed: the local deny-set holds the revocation, and `CorePrincipalStatusAuthority` refuses the
   * token in every process that can read the row. The skip is logged so it stays visible.
   */
  private async disseminate(
    userId: string,
    ver: number,
    tenantId: string | null,
    revokedAt: string,
  ): Promise<boolean> {
    if (tenantId === null) {
      this.logger.warn(
        { stage: 'revocation.no-event' },
        'No platform.revocation@v1 event emitted: the account carries no tenantId, which the contract requires',
      );
      return false;
    }

    try {
      await this.publisher.publish(REVOCATION_ROUTING_KEY, {
        contract: REVOCATION_EVENT_CONTRACT,
        userId,
        ver,
        tid: tenantId,
        revokedAt,
      });
      return true;
    } catch (err) {
      // The publisher's contract says it does not throw; reaching here means that contract broke,
      // and the correct response is still "report it, keep the revocation".
      this.logger.error(
        { err, stage: 'revocation.publish-failed' },
        'Revocation event publication failed; the durable revocation and the local deny-set stand',
      );
      return false;
    }
  }
}

/** What each step of one revocation did. Reported to the caller and logged, never guessed at. */
export interface RevocationOutcome {
  /** Step 1: the durable version was committed. */
  readonly durable: boolean;
  /** Step 1: the committed version, or null when there was no account to revoke. */
  readonly ver: number | null;
  /** Step 2: what this process's deny-set did (`skipped` when step 1 had nothing to commit). */
  readonly localRecord: RevocationEventOutcome | 'skipped';
  /** Step 3: whether the cross-process event was handed to the publisher. */
  readonly published: boolean;
  readonly detail: string;
}

/** Prisma's "record not found" code, read structurally so no Prisma type is imported for it. */
function isRecordNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2025';
}
