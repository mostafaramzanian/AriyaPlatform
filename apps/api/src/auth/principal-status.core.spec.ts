import { CorePrincipalStatusAuthority } from './principal-status.core';
import { PrismaService } from '../database/prisma.service';

/**
 * PHASE 7.29 — the DURABLE answer, against the real class.
 *
 * The authority is where "is this identity still allowed?" is decided, so what is pinned here is the
 * decision and its failure mode: which row facts produce which answer, that a tenant claim is
 * compared only when there IS one, and that an unreadable source answers `unavailable` rather than
 * anything a caller could mistake for consent.
 */
describe('CorePrincipalStatusAuthority', () => {
  const prisma = { user: { findUnique: jest.fn() } };
  const authority = new CorePrincipalStatusAuthority(prisma as unknown as PrismaService);

  beforeEach(() => {
    prisma.user.findUnique.mockReset();
  });

  it('answers active when the account exists, the version matches and the tenant claim matches', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 4, tenantId: 'tenant-1' });

    await expect(
      authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: 'tenant-1' }),
    ).resolves.toEqual({ status: 'active', detail: null });
  });

  it('answers revoked when the durable version is AHEAD of the token version', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 5, tenantId: 'tenant-1' });

    const result = await authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: 'tenant-1' });

    expect(result.status).toBe('revoked');
    // The reason is for an operator's log, and it names no version and no tenant.
    expect(result.detail).not.toContain('4');
    expect(JSON.stringify(result)).not.toContain('tenant-1');
  });

  it('answers active when the token version is AHEAD of the durable version', async () => {
    // Reachable only through an issuance defect, and deliberately NOT treated as a revocation: a
    // version this process never wrote is an issuer question, not a revocation one.
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 4, tenantId: 'tenant-1' });

    await expect(
      authority.check({ userId: 'user-1', ver: 9, tenantIdClaim: 'tenant-1' }),
    ).resolves.toEqual({ status: 'active', detail: null });
  });

  it('answers unknown-principal when no row exists — the deleted-account case', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      authority.check({ userId: 'gone', ver: 0, tenantIdClaim: null }),
    ).resolves.toEqual({ status: 'unknown-principal', detail: 'no account exists for this subject' });
  });

  it('answers tenant-mismatch when the claim names a tenant the account does not hold', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 4, tenantId: 'tenant-1' });

    await expect(
      authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: 'tenant-OTHER' }),
    ).resolves.toEqual({
      status: 'tenant-mismatch',
      detail: 'the token names a tenant the account does not hold',
    });
  });

  it('answers tenant-mismatch when the account holds NO tenant and the token claims one', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 4, tenantId: null });

    const result = await authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: 'tenant-1' });

    expect(result.status).toBe('tenant-mismatch');
  });

  it('does not compare a tenant when the request carries no claim (the legacy bridge)', async () => {
    // The legacy path resolves the tenant FROM this row, so it has no claim to distrust; a null claim
    // must therefore not be read as "the account has no tenant".
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 4, tenantId: null });

    await expect(
      authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: null }),
    ).resolves.toEqual({ status: 'active', detail: null });
  });

  it('answers unavailable — never active — when the source cannot be read', async () => {
    prisma.user.findUnique.mockRejectedValue(new Error('connection terminated unexpectedly'));

    const result = await authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: 'tenant-1' });

    expect(result.status).toBe('unavailable');
    // The driver's message is NOT echoed: it can carry a host, a port and a user name.
    expect(result.detail).not.toContain('connection terminated');
  });

  it('answers unavailable when the query itself did not produce a row object', async () => {
    prisma.user.findUnique.mockRejectedValue({ code: 'P1001' });

    await expect(
      authority.check({ userId: 'user-1', ver: 4, tenantIdClaim: null }),
    ).resolves.toMatchObject({ status: 'unavailable' });
  });

  it('reads ONLY existence, version and tenant — the select is the allowlist', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', tokenVersion: 1, tenantId: null });

    await authority.check({ userId: 'user-1', ver: 1, tenantIdClaim: null });

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { id: true, tokenVersion: true, tenantId: true },
    });
  });

  it('refuses to guess for an empty subject instead of querying', async () => {
    await expect(
      authority.check({ userId: '', ver: 0, tenantIdClaim: null }),
    ).resolves.toMatchObject({ status: 'unknown-principal' });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('reports its posture as durable, naming the source it reads', () => {
    const posture = authority.posture();

    expect(posture.mode).toBe('durable');
    expect(posture.detail).toContain('tokenVersion');
  });
});
