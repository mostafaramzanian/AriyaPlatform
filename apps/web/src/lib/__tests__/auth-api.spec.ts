import {
  authenticatedFetch,
  beginSessionEpoch,
  loginUser,
  refreshAccessToken,
  requestPasswordResetCode,
  resetPasswordWithCode,
  SESSION_EXPIRED_EVENT,
  storeAccessToken,
  storeRefreshToken,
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
      loginUser({ email: 'admin@example.com', password: 'password123' })
    ).resolves.toMatchObject({ accessToken: 'access.123' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/login'),
      expect.objectContaining({ method: 'POST' })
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
      expect.objectContaining({ method: 'POST' })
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
      expect.objectContaining({ method: 'POST' })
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
      })
    );
    // The header set is exactly Content-Type: a stale token must not change how a @Public
    // route behaves.
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.stringify(init.headers)).not.toContain('stale-token');
    expect(localStorage.getItem('aria_access_token')).toBe('stale-token');
  });

  it('sends the mobile number as the ONLY identifier when the SMS channel is chosen', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: true }) });

    await requestPasswordResetCode({ phone: '۰۹۱۲ ۳۴۵ ۶۷۸۹' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/auth/forgot-password'),
      expect.objectContaining({
        /*
         * The digits are translated (Persian to Latin) and nothing else is touched: the separators a
         * person typed are the SERVER's to canonicalise, and a client that rewrote the number would
         * be a second, untested normalisation competing with `canonicalPhone`.
         */
        body: JSON.stringify({ phone: '0912 345 6789' }),
      })
    );
  });

  it('resets with a mobile number when that is what the code was sent to', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: true }) });

    await resetPasswordWithCode({
      phone: '09123456789',
      code: '123456',
      newPassword: 'NewPass123!',
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    // Exactly one identifier: a body carrying both is refused by the API on purpose.
    expect(body).toEqual({ phone: '09123456789', code: '123456', newPassword: 'NewPass123!' });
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
      })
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
      resetPasswordWithCode({
        email: 'user@example.com',
        code: '123456',
        newPassword: 'NewPass123!',
      })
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
      'code must be exactly six digits'
    );
  });
});

/**
 * WHERE THE SESSION TOKEN TRAVELS.
 *
 * One incident, one assertion set: on a deployment whose public edge (ngrok's Basic-Auth traffic
 * policy) owns the `Authorization` header, a request carrying the application's bearer in that header
 * is answered BY THE EDGE, and the browser ends in a credential-challenge loop. The token therefore has
 * to be able to travel in a header the edge does not touch — and the header's name has to be the SAME
 * one the API was told to read, which is why the API side is a flag and this side is a build value.
 */
describe('auth-api bearer transport', () => {
  const ORIGINAL = process.env.NEXT_PUBLIC_API_AUTH_HEADER;

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.NEXT_PUBLIC_API_AUTH_HEADER;
    else process.env.NEXT_PUBLIC_API_AUTH_HEADER = ORIGINAL;
    jest.resetModules();
  });

  function loadAuthApiWithHeader(value?: string) {
    jest.resetModules();
    if (value === undefined) delete process.env.NEXT_PUBLIC_API_AUTH_HEADER;
    else process.env.NEXT_PUBLIC_API_AUTH_HEADER = value;
    return require('@/lib/auth-api') as typeof import('@/lib/auth-api');
  }

  function futureToken(): string {
    const payload = {
      sub: 'user-1',
      userId: 'user-1',
      email: 'admin@example.com',
      tokenVersion: 1,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
    };
    return makeJwt(payload);
  }

  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
    (global as typeof globalThis & { fetch: jest.Mock }).fetch = jest.fn();
  });

  it('uses the standard header — and nothing else — when no alternative is configured', async () => {
    const authApi = loadAuthApiWithHeader(undefined);
    localStorage.setItem('aria_access_token', futureToken());
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

    await authApi.authenticatedFetch('/api/v1/me/preferences');

    const headers = fetchMock.mock.calls[0][1].headers as Headers;
    expect(headers.get('authorization')).toMatch(/^Bearer /);
    expect(headers.get('x-aria-authorization')).toBeNull();
  });

  it('moves the token to the configured header when an edge owns Authorization', async () => {
    const authApi = loadAuthApiWithHeader('X-Aria-Authorization');
    localStorage.setItem('aria_access_token', futureToken());
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });

    await authApi.authenticatedFetch('/api/v1/me/preferences');

    const headers = fetchMock.mock.calls[0][1].headers as Headers;
    // Header names are case-insensitive; `Headers` normalises them to lowercase.
    expect(headers.get('x-aria-authorization')).toMatch(/^Bearer /);
    // The one thing that must NOT happen: the edge's header carrying our token as well, which is the
    // request the edge answers with `401 WWW-Authenticate: Basic`.
    expect(headers.get('authorization')).toBeNull();
  });

  it('keeps the configured header on the post-refresh retry, not just the first attempt', async () => {
    const authApi = loadAuthApiWithHeader('X-Aria-Authorization');
    localStorage.setItem('aria_access_token', futureToken());
    localStorage.setItem('aria_refresh_token', 'refresh.123');
    localStorage.setItem('aria_refresh_token_id', 'refresh-id-123');

    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation((url: string) => {
      if (String(url).includes('/auth/refresh')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ data: { accessToken: futureToken(), refreshToken: 'refresh.456' } }),
        });
      }
      // First attempt 401, retry 200: the retry is the one whose headers are easy to forget.
      return Promise.resolve({ ok: fetchMock.mock.calls.length > 2, status: 401, json: async () => ({}) });
    });

    await authApi.authenticatedFetch('/api/v1/me/preferences');

    const retry = fetchMock.mock.calls.at(-1)?.[1].headers as Headers;
    expect(retry.get('x-aria-authorization')).toMatch(/^Bearer /);
    expect(retry.get('authorization')).toBeNull();
  });
});
/**
 * SESSION OWNERSHIP — WHO IS ALLOWED TO WRITE, WHEN THE SESSION CHANGES HANDS MID-FLIGHT.
 *
 * These are the regression tests for the staged defect: a refresh that the OLD session started could
 * finish after a successful sign-in, clear the tokens the sign-in had just stored, and report a session
 * expiry for a session that had only just begun. In the browser that looked like "the sign-in worked but
 * the page stayed on /login".
 */
describe('auth-api session ownership', () => {
  beforeEach(() => {
    localStorage.clear();
    jest.restoreAllMocks();
    (global as typeof globalThis & { fetch: jest.Mock }).fetch = jest.fn();
  });

  it('gives every /auth call a deadline, so a silent tunnel cannot hang the provider forever', async () => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { accessToken: 'a', refreshToken: 'r' } }),
    });

    await loginUser({ email: 'a@b.c', password: 'secret123' });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('a refresh overtaken by a new sign-in must not delete the new session', async () => {
    localStorage.setItem('aria_refresh_token', 'old-refresh');

    const fetchMock = global.fetch as jest.Mock;
    // The refresh is on the wire and has not answered yet.
    let answerRefresh: ((value: unknown) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerRefresh = resolve;
        })
    );

    const pending = refreshAccessToken();

    // The sign-in lands: `loginUser` moves the epoch, then stores the new pair.
    beginSessionEpoch();
    storeAccessToken('new-access');
    storeRefreshToken('new-refresh', 'new-refresh-id');

    // ...and only now does the server refuse the OLD refresh token.
    answerRefresh?.({ ok: false, status: 401, json: async () => ({}) });
    await expect(pending).resolves.toBeNull();

    // The new pair survives, because the stale refresh is not allowed to write.
    expect(localStorage.getItem('aria_access_token')).toBe('new-access');
    expect(localStorage.getItem('aria_refresh_token')).toBe('new-refresh');
  });

  it('a refresh overtaken by a new sign-in must not announce a session expiry', async () => {
    localStorage.setItem('aria_refresh_token', 'old-refresh');
    const expired = jest.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);

    const fetchMock = global.fetch as jest.Mock;
    let answerRefresh: ((value: unknown) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerRefresh = resolve;
        })
    );

    const pending = refreshAccessToken();
    beginSessionEpoch();
    answerRefresh?.({ ok: false, status: 401, json: async () => ({}) });
    await pending;
    await Promise.resolve();

    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  });

  it('a refresh that is still current still ends the session on a real refusal', async () => {
    localStorage.setItem('aria_refresh_token', 'current-refresh');
    localStorage.setItem('aria_access_token', 'current-access');
    const expired = jest.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);

    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });

    await expect(refreshAccessToken()).resolves.toBeNull();

    // The refusal belongs to the session that asked, so the session really is over.
    expect(expired).toHaveBeenCalled();
    expect(localStorage.getItem('aria_access_token')).toBeNull();
    window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  });
});
