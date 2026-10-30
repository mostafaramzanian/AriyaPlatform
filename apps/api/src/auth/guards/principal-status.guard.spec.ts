import {
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  DeclaredAbsentPrincipalStatusAuthority,
  PrincipalStatusAuthority,
} from '../../platform/auth/principal-status.contract';
import { PrincipalStatusGuard, PRINCIPAL_STATUS_OUTCOME } from './principal-status.guard';
import type { TrustedTokenClaims } from '../../platform/auth/token-contract';

/**
 * PHASE 7.29 — the HTTP enforcement step, in isolation.
 *
 * The assertions that matter are the two the platform never had: a valid signature on a token whose
 * identity durable state no longer allows is REFUSED (401), and an identity that cannot be verified
 * at all is refused too (503) rather than allowed because the database was slow.
 */
describe('PrincipalStatusGuard', () => {
  const authority = { check: jest.fn(), posture: jest.fn() };
  const reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) } as unknown as Reflector;

  const guard = new PrincipalStatusGuard(
    reflector,
    authority as unknown as PrincipalStatusAuthority,
  );

  const asymmetricClaims = (tid: string | null = 'tenant-1'): TrustedTokenClaims =>
    ({
      trust: 'asymmetric',
      sub: 'user-1',
      tid,
      ver: 4,
      perm: [],
      email: null,
      iat: 0,
      nbf: 0,
      exp: 300,
      ttlSeconds: 300,
      kid: 'k1',
    }) as TrustedTokenClaims;

  /** A request carrying the principal `JwtStrategy` puts there. */
  const request = (
    user: unknown = { userId: 'user-1', tokenVersion: 4, claims: asymmetricClaims() },
  ) => ({ user });

  const context = (req: Record<string, unknown>, type = 'http') =>
    ({
      getType: () => type,
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => ({}),
      getClass: () => ({}),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.clearAllMocks();
    reflector.getAllAndOverride = jest.fn().mockReturnValue(false) as never;
    authority.posture.mockReturnValue({ mode: 'durable', detail: 'Core row' });
    authority.check.mockResolvedValue({ status: 'active', detail: null });
  });

  it('allows an active identity, comparing the tenant claim against the row', async () => {
    await expect(guard.canActivate(context(request()))).resolves.toBe(true);
    expect(authority.check).toHaveBeenCalledWith({
      userId: 'user-1',
      ver: 4,
      tenantIdClaim: 'tenant-1',
    });
  });

  it('refuses a revoked identity with 401', async () => {
    authority.check.mockResolvedValue({ status: 'revoked', detail: 'version behind' });

    await expect(guard.canActivate(context(request()))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses an account that no longer exists with 401', async () => {
    authority.check.mockResolvedValue({ status: 'unknown-principal', detail: 'no row' });

    await expect(guard.canActivate(context(request()))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a tenant mismatch with 401', async () => {
    authority.check.mockResolvedValue({ status: 'tenant-mismatch', detail: 'moved tenant' });

    await expect(guard.canActivate(context(request()))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('fails CLOSED with 503 when the answer cannot be obtained', async () => {
    authority.check.mockResolvedValue({ status: 'unavailable', detail: 'database down' });

    await expect(guard.canActivate(context(request()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('fails closed when the authority throws instead of answering', async () => {
    authority.check.mockRejectedValue(new Error('socket hang up'));

    await expect(guard.canActivate(context(request()))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('does not compare a tenant for a legacy token, which has no authoritative claim', async () => {
    const legacy = request({
      userId: 'user-1',
      tokenVersion: 4,
      claims: { ...asymmetricClaims(), trust: 'legacy-hmac' } as TrustedTokenClaims,
    });

    await guard.canActivate(context(legacy));

    // The legacy bridge resolves the tenant FROM the row on every request, so there is no claim to
    // distrust — passing null keeps that bridge behaving exactly as it did before this phase.
    expect(authority.check).toHaveBeenCalledWith({ userId: 'user-1', ver: 4, tenantIdClaim: null });
  });

  it('asks ONCE per request even when two readers ask', async () => {
    const req = request();
    const ctx = context(req);

    await guard.canActivate(ctx);
    await guard.canActivate(ctx);

    // The memo is on the request, so two layers cannot disagree about whether the identity was
    // allowed when the request began — and cannot pay for a second query either.
    expect(authority.check).toHaveBeenCalledTimes(1);
    expect(Reflect.get(req, PRINCIPAL_STATUS_OUTCOME)).toEqual({ status: 'active', detail: null });
  });

  it('skips a @Public() route without asking anything', async () => {
    reflector.getAllAndOverride = jest.fn().mockReturnValue(true) as never;

    await expect(guard.canActivate(context(request()))).resolves.toBe(true);
    expect(authority.check).not.toHaveBeenCalled();
  });

  it('skips every non-HTTP context, because each transport authenticates at its own boundary', async () => {
    await expect(guard.canActivate(context(request(), 'ws'))).resolves.toBe(true);
    expect(authority.check).not.toHaveBeenCalled();
  });

  it('skips a request with no verified principal', async () => {
    await expect(guard.canActivate(context({}))).resolves.toBe(true);
    expect(authority.check).not.toHaveBeenCalled();
  });

  it('skips a runtime that DECLARES the durable source absent', async () => {
    const absentGuard = new PrincipalStatusGuard(
      reflector,
      new DeclaredAbsentPrincipalStatusAuthority(),
    );

    await expect(absentGuard.canActivate(context(request()))).resolves.toBe(true);
  });

  it('fails closed when the principal carries no credential version at all', async () => {
    const verless = request({ userId: 'user-1', claims: { trust: 'asymmetric', tid: 'tenant-1' } });

    await expect(guard.canActivate(context(verless))).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('does not echo the reason to the client', async () => {
    authority.check.mockResolvedValue({ status: 'revoked', detail: 'version behind' });

    let body = '';
    try {
      await guard.canActivate(context(request()));
    } catch (error) {
      body = JSON.stringify((error as UnauthorizedException).getResponse());
    }

    expect(body).toContain('Invalid or expired token');
    expect(body).not.toContain('version');
  });
});
