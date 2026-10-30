import {
  authenticatedFetch,
  loginUser,
  refreshAccessToken,
  requestPasswordResetCode,
  resetPasswordWithCode,
} from '@/lib/auth-api';

function makeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'none', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.signature`;
}

describe('auth-api session lifecycle', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
    (global as typeof globalThis & { fetch: jest.Mock }).fetch = jest.fn();
  });

  it('stores access and refresh tokens after login', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          accessToken: 'access.123',
          refreshToken: 'refresh.123',
          refreshTokenId: 'refresh-id-123',
          expiresIn: 900,
        },
      }),
    });

    await expect(
      loginUser({ email: 'admin@example.com', password: 'password123' }),
    ).resolves.toMatchObject({ accessToken: 'access.123' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/login'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(localStorage.getItem('aria_access_token')).toBe('access.123');
    expect(localStorage.getItem('aria_refresh_token')).toBe('refresh.123');
  });

  it('refreshes the session using the stored refresh token', async () => {
    localStorage.setItem('aria_refresh_token', 'refresh.123');

    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          accessToken: 'access.456',
          refreshToken: 'refresh.456',
          refreshTokenId: 'refresh-id-456',
        },
      }),
    });

    await expect(refreshAccessToken()).resolves.toBe('access.456');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/refresh'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(localStorage.getItem('aria_access_token')).toBe('access.456');
    expect(localStorage.getItem('aria_refresh_token')).toBe('refresh.456');
  });

  it('refreshes once when the access token is expired and retries the request', async () => {
    const expiredToken = makeJwt({
      sub: 'u',
      email: 'admin@example.com',
      exp: Math.floor(Date.now() / 1000) - 60,
    });
    const validToken = makeJwt({
      sub: 'u',
      email: 'admin@example.com',
      exp: Math.floor(Date.now() / 1000) + 600,
    });

    localStorage.setItem('aria_access_token', expiredToken);
    localStorage.setItem('aria_refresh_token', 'refresh.abc');

    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/refresh')) {
        return {
          ok: true,
          json: async () => ({
            data: {
              accessToken: validToken,
              refreshToken: 'refresh.new',
              refreshTokenId: 'refresh-new-id',
            },
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
      };
    });

    const response = await authenticatedFetch('/api/test');

    expect(response.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/refresh'),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(localStorage.getItem('aria_access_token')).toBe(validToken);
  });
});
/**
 * PHASE PASSWORD-RESET-CODE: the two anonymous calls of the reset flow.
 *
 * They are pinned here rather than only in the form specs because the WIRE contract lives in
 * this module: the route names, the Latin-digit normalization and the fact that a refusal
 * arrives as a typed error carrying the server's STATUS (which is what lets a form tell «کد
 * نامعتبر» apart from «تعداد درخواست بیش از حد»). None of them may touch the session.
 */
describe('auth-api password reset', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
    (global as typeof globalThis & { fetch: jest.Mock }).fetch = jest.fn();
  });

  it('asks for a code at /auth/forgot-password, with no session attached', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: true }) });
    localStorage.setItem('aria_access_token', 'stale-token');

    await requestPasswordResetCode('  user@example.com  ');

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/forgot-password'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'user@example.com' }),
      }),
    );
    // The header set is exactly Content-Type: a stale token must not change how a @Public
    // route behaves.
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.stringify(init.headers)).not.toContain('stale-token');
    expect(localStorage.getItem('aria_access_token')).toBe('stale-token');
  });

  it('normalizes Persian digits and separators before sending the code', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: true }) });

    await resetPasswordWithCode({
      email: ' user@example.com ',
      code: '۱۲ ۳۴۵۶',
      newPassword: 'NewPass123!',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/reset-password'),
      expect.objectContaining({
        body: JSON.stringify({
          email: 'user@example.com',
          code: '123456',
          newPassword: 'NewPass123!',
        }),
      }),
    );
  });

  it('reports a refusal as a typed error carrying the STATUS, so the form can choose the words', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ message: 'Too many requests. Please try again later.' }),
    });

    await expect(requestPasswordResetCode('user@example.com')).rejects.toMatchObject({
      name: 'PasswordResetError',
      status: 429,
    });
  });

  it('falls back to a Persian sentence when the refusal carries no message', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });

    await expect(
      resetPasswordWithCode({ email: 'user@example.com', code: '123456', newPassword: 'NewPass123!' }),
    ).rejects.toThrow('درخواست انجام نشد.');
  });

  it('joins class-validator message arrays into one sentence', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ message: ['code must be exactly six digits'] }),
    });

    await expect(requestPasswordResetCode('user@example.com')).rejects.toThrow(
      'code must be exactly six digits',
    );
  });
});
