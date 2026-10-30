import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PRINCIPAL_STATUS_AUTHORITY,
  PrincipalStatusAuthority,
  type PrincipalStatusResult,
} from '../../platform/auth/principal-status.contract';
import type { TrustedTokenClaims } from '../../platform/auth/token-contract';

/**
 * Phase 7.29: the durable-authorization step of the HTTP guard chain.
 *
 * WHERE IT SITS, AND WHY EXACTLY THERE
 * -----------------------------------
 *   JwtAuthGuard          — is the token cryptographically acceptable, unexpired, correctly issued?
 *   PrincipalStatusGuard  — is the IDENTITY still allowed, according to durable state?   ← this file
 *   TenantContextGuard    — which tenant is this request scoped to?
 *   RolesGuard            — does the actor hold the permission this route names?
 *
 * It runs after authentication because it needs a VERIFIED subject (a claim from an unverified token
 * would be an attacker choosing what to check), and before the tenant context because publishing a
 * tenant for a revoked identity is the very thing this phase exists to stop — a downstream gate that
 * reads the context must never find one that was established for a revoked user.
 *
 * WHY A GUARD AND NOT A LINE INSIDE `JwtStrategy`
 * ----------------------------------------------
 * `TokenVerifier` is deliberately database-free (ADR-0006 §B1): that is what lets an extracted
 * runtime verify a token with no Core connection. The durable question is a DIFFERENT question,
 * asked by a different layer — and it has to be asked for BOTH trust levels, from one place, so a
 * deployment cannot end up checking the durable row on the legacy path (which reads it anyway) and
 * not on the asymmetric path (which does not). Keeping the verifier pure and putting the durable
 * step here is also what makes the step testable without a token, a key or a socket.
 *
 * WHAT IT DOES WITH EACH ANSWER
 * ---------------------------
 *   active            → allow. Nothing is published or mutated.
 *   revoked           → 401, uniform message. A client learns "these credentials no longer work",
 *                       which is the truth it needs to refresh; it learns nothing about WHY.
 *   unknown-principal → 401, the same message. A deleted account and a revoked token are the same
 *                       answer to the caller, and distinguishing them would be a free oracle.
 *   tenant-mismatch   → 401, the same message. A `tid` the account does not hold is a stale or
 *                       reused claim, and the durable row is the only one of the two that a
 *                       revocation can update.
 *   unavailable       → 503, and that is the whole point: a question that could not be ANSWERED is
 *                       not answered in the caller's favour. The alternative — allowing the request
 *                       because the database was slow — is the fail-open this phase removes.
 *
 * THE DECLARED ABSENCE IS SKIPPED, NOT IGNORED
 * --------------------------------------------
 * A runtime that binds no durable source (`declared-absent`: an extracted runtime with no Core
 * database) cannot answer this question, and it says so. Skipping is CORRECT there and is exactly
 * the "documented degraded posture" the platform has always reported — the deny-set and the TTL
 * bound still apply — and readiness reports it, so a deployment cannot quietly believe it has a
 * guarantee it never bound. What is NOT allowed is an absent source that reports itself as healthy.
 *
 * ONE READ PER REQUEST
 * --------------------
 * The answer is memoised on the request object (the same idiom `TokenVerifier` uses for its
 * verification plan), so a controller-level guard, an interceptor or a service that asks again gets
 * the FIRST answer instead of a second query — and, more importantly, two layers of one request can
 * never disagree about whether the identity was allowed when the request began.
 */
@Injectable()
export class PrincipalStatusGuard implements CanActivate {
  private readonly logger = new Logger(PrincipalStatusGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(PRINCIPAL_STATUS_AUTHORITY)
    private readonly authority: PrincipalStatusAuthority,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Each non-HTTP transport authenticates at its OWN boundary (`MessagingGateway` runs this same
    // authority during the handshake and on every re-validation), so a socket frame is not this
    // guard's layer — the same rule `JwtAuthGuard` and `TenantContextGuard` already state.
    if (context.getType() !== 'http') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    // "No durable source in this runtime" is a declared posture, reported through readiness. The
    // deny-set and the TTL bound remain in force; nothing here pretends otherwise.
    if (this.authority.posture().mode === 'declared-absent') return true;

    const request = context.switchToHttp().getRequest<Record<PropertyKey, unknown>>();
    const principal = readPrincipal(request);

    // No verified principal: `JwtAuthGuard` has already refused anything protected, so there is no
    // identity to check. Refusing here would turn a public route into a 401 for no gain.
    if (!principal) return true;

    const memoised = readOutcome(request);
    const result = memoised ?? (await this.check(request, principal));

    this.enforce(result);

    return true;
  }

  /**
   * Asks the durable source, and converts a thrown exception into the `unavailable` answer.
   *
   * The second guard is not defensive noise: the port documents "must not throw", and the cost of
   * that promise being broken once is a 500 instead of a refusal — which is the one shape of
   * failure that must never be reachable from an authorization step.
   */
  private async check(
    request: Record<PropertyKey, unknown>,
    principal: VerifiedPrincipal,
  ): Promise<PrincipalStatusResult> {
    const claims = principal.claims ?? null;

    // The version to compare: the principal's `tokenVersion` (which the asymmetric path sets from
    // `ver` and the legacy path sets from the row it just read) and, if that is somehow absent, the
    // claim itself. Neither present means this request cannot be checked, and "cannot be checked" is
    // reported, never assumed to be fine.
    const ver = Number.isInteger(principal.tokenVersion)
      ? (principal.tokenVersion as number)
      : claims && Number.isInteger(claims.ver)
        ? claims.ver
        : null;

    let result: PrincipalStatusResult;

    if (ver === null) {
      result = { status: 'unavailable', detail: 'the request carried no credential version' };
    } else {
      try {
        result = await this.authority.check({
          userId: principal.userId,
          ver,
          /*
           * TENANT CLAIM COMPARISON IS LIMITED TO ASYMMETRIC TRUST, DELIBERATELY.
           *
           * At asymmetric trust `tid` is the authority (ADR-0006 §B1) and is never re-read, so a
           * stale claim would otherwise outlive the account's move to another tenant for as long as
           * the token lives. Comparing it against the durable row is what closes that.
           *
           * At legacy trust the tenant is resolved FROM the row on every request anyway, so there is
           * no claim to distrust: passing `null` here keeps the migration bridge behaving exactly as
           * it did, instead of failing a legitimate token the moment an administrator reassigns a
           * tenant — a behaviour change this phase has no mandate to make on the legacy path.
           */
          tenantIdClaim: claims?.trust === 'asymmetric' ? claims.tid : null,
        });
      } catch (err) {
        this.logger.error(
          { err, stage: 'principal-status.threw' },
          'The durable principal-status source threw instead of answering; failing closed',
        );
        result = { status: 'unavailable', detail: 'the durable source threw instead of answering' };
      }
    }

    // The FIRST answer for this request is the one every later reader gets.
    writeOutcome(request, result);
    return result;
  }

  /** Turns the answer into the transport's only two refusal shapes: 401 (no longer valid), 503 (unknown). */
  private enforce(result: PrincipalStatusResult): void {
    if (result.status === 'active') return;

    if (result.status === 'unavailable') {
      // NO `Retry-After`: the header would say "come back in N seconds" for a dependency whose
      // recovery this process cannot predict, and a client that believed it would retry on a
      // schedule nobody maintains.
      this.logger.error(
        { stage: 'principal-status.unavailable', detail: result.detail },
        'Refusing a protected request: the identity could not be verified against durable state',
      );
      throw new ServiceUnavailableException({
        code: 'AUTHORIZATION_UNVERIFIABLE',
        message: 'Authorization could not be verified',
      });
    }

    // One message for every negative answer. The reason lives in the log, where an operator reads
    // it, and not in the body, where it would tell an attacker which of their guesses was closest.
    this.logger.warn(
      { stage: `principal-status.${result.status}`, detail: result.detail },
      'Refusing a protected request: the identity is not valid according to durable state',
    );
    throw new UnauthorizedException('Invalid or expired token');
  }
}

/** The verified principal `JwtStrategy` puts on the request, reduced to what this guard reads. */
interface VerifiedPrincipal {
  readonly userId: string;
  readonly tokenVersion?: number;
  readonly claims?: TrustedTokenClaims | null;
}

/**
 * The request field the memoised answer is stored under.
 *
 * Exported because a test (and a future guard that wants the same answer) must be able to read it
 * without a second query, and because a symbol cannot collide with a request property a controller
 * or a body parser might set.
 */
export const PRINCIPAL_STATUS_OUTCOME = Symbol('aria.principal-status.outcome');

function readPrincipal(request: Record<PropertyKey, unknown> | null): VerifiedPrincipal | null {
  if (!request) return null;

  const user = request.user;
  if (!user || typeof user !== 'object') return null;

  const candidate = user as { userId?: unknown; sub?: unknown; tokenVersion?: unknown; claims?: unknown };
  const userId = typeof candidate.userId === 'string' ? candidate.userId : candidate.sub;
  if (typeof userId !== 'string' || userId.length === 0) return null;

  return {
    userId,
    tokenVersion:
      typeof candidate.tokenVersion === 'number' ? candidate.tokenVersion : undefined,
    claims: (candidate.claims ?? null) as TrustedTokenClaims | null,
  };
}

function readOutcome(request: Record<PropertyKey, unknown>): PrincipalStatusResult | null {
  const stored = request[PRINCIPAL_STATUS_OUTCOME];
  return stored && typeof stored === 'object' ? (stored as PrincipalStatusResult) : null;
}

function writeOutcome(
  request: Record<PropertyKey, unknown>,
  result: PrincipalStatusResult,
): void {
  request[PRINCIPAL_STATUS_OUTCOME] = result;
}