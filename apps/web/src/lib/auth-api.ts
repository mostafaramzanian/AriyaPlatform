import { API_ENDPOINT } from './constants';
import { toLatinDigits } from './digits';

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  refreshTokenId: string;
  expiresIn: number;
  sessionId?: string;
}

export interface UserSession {
  sub: string;
  userId: string;
  email: string;
  tokenVersion: number;
  iat: number;
  exp: number;
}

const ACCESS_TOKEN_KEY = 'aria_access_token';
const REFRESH_TOKEN_KEY = 'aria_refresh_token';
const REFRESH_TOKEN_ID_KEY = 'aria_refresh_token_id';

export function storeAccessToken(token: string): void {
  if (typeof window === 'undefined' || !token) return;
  window.localStorage.setItem(ACCESS_TOKEN_KEY, token);
}

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function clearAccessToken(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(ACCESS_TOKEN_KEY);
}

export function storeRefreshToken(token: string, refreshTokenId?: string): void {
  if (typeof window === 'undefined' || !token) return;
  window.localStorage.setItem(REFRESH_TOKEN_KEY, token);
  if (refreshTokenId) {
    window.localStorage.setItem(REFRESH_TOKEN_ID_KEY, refreshTokenId);
  }
}

export function getRefreshToken(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function getRefreshTokenId(): string | null {
  if (typeof window === 'undefined') return null;
  return window.localStorage.getItem(REFRESH_TOKEN_ID_KEY);
}

export function clearRefreshToken(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  window.localStorage.removeItem(REFRESH_TOKEN_ID_KEY);
}

export function clearAuthTokens(): void {
  clearAccessToken();
  clearRefreshToken();
}

/**
 * Fired on `window` when the session is conclusively dead — the refresh token is
 * absent, rejected or expired (9h session lifetime server-side) — or a request the
 * app just made came back 401. `AuthProvider` listens and flips `isAuthenticated`,
 * which is what makes `CoreShell` redirect to `/login`. Without it, clearing
 * localStorage left the user staring at a shell full of dead requests.
 */
export const SESSION_EXPIRED_EVENT = 'aria:session-expired';

function emitSessionExpired(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

export function parseJwt(token: string): UserSession | null {
  try {
    const base64 = token.split('.')[1];
    const json = atob(base64.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as UserSession;
    if (!payload.sub || !payload.email || payload.exp === undefined) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string): boolean {
  const session = parseJwt(token);
  if (!session) return true;
  return session.exp * 1000 < Date.now();
}

export async function loginUser(credentials: LoginRequest): Promise<LoginResponse> {
  const response = await fetch(`${API_ENDPOINT}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(credentials),
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message = body.message || body.data?.message || body.error || '???? ?????? ???.';
    throw new Error(message);
  }

  const data = (body.data ?? body) as LoginResponse | undefined;
  if (!data?.accessToken) {
    throw new Error('?????? ???? ???? ??????? ???.');
  }

  storeAccessToken(data.accessToken);
  if (data.refreshToken) {
    storeRefreshToken(data.refreshToken, data.refreshTokenId);
  }
  return data;
}

/**
 * Concurrent callers MUST share one refresh: the server rotates refresh tokens
 * atomically (revoke-on-use), so two parallel refreshes make the second's token
 * look "already used" → 401 → wipe-out. Deduplicating the in-flight promise means
 * every caller of a page that fired N requests gets the SAME rotated pair.
 */
let refreshInFlight: Promise<string | null> | null = null;

export async function refreshAccessToken(): Promise<string | null> {
  refreshInFlight ??= doRefreshAccessToken().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function doRefreshAccessToken(): Promise<string | null> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    clearAuthTokens();
    return null;
  }

  try {
    const response = await fetch(`${API_ENDPOINT}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ refreshToken }),
    });

    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      clearAuthTokens();
      // The server refused the refresh — the 9h session is over, sign the user out.
      emitSessionExpired();
      return null;
    }

    const data = (body.data ?? body) as Partial<LoginResponse> | undefined;
    const nextAccessToken = data?.accessToken;
    if (!nextAccessToken) {
      clearAuthTokens();
      emitSessionExpired();
      return null;
    }

    storeAccessToken(nextAccessToken);
    if (data.refreshToken) {
      storeRefreshToken(data.refreshToken, data.refreshTokenId);
    }
    return nextAccessToken;
  } catch {
    // A NETWORK failure is not a session failure — the server never saw the
    // request, so the refresh token is still valid. Keep the tokens: clearing
    // them here would log the user out over a momentary blip.
    return null;
  }
}

export async function logoutUser(): Promise<void> {
  const token = getAccessToken();
  if (!token || isTokenExpired(token)) {
    clearAuthTokens();
    return;
  }

  try {
    await fetch(`${API_ENDPOINT}/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      credentials: 'same-origin',
    });
  } finally {
    clearAuthTokens();
  }
}

/**
 * PHASE PASSWORD-RESET-CODE: the two ANONYMOUS calls of the reset flow.
 *
 * WHY THEY LIVE IN THIS FILE. This module is the web app's one seam for `/auth/*`, and the
 * flow is exactly two of those routes: ask for a code, then spend it. A separate module would
 * duplicate the endpoint constant, the error shape and the "no session" posture that the calls
 * below share with login/register.
 *
 * WHAT THEY DELIBERATELY DO NOT DO: they never store a token, never touch the session and never
 * decide what the user reads. The reset flow produces no session — the user signs in afterwards
 * with the new password — which is why they are plain POSTs and not part of `AuthProvider`.
 */

/** The refusal shape both calls share: the server's status plus its own message. */
export class PasswordResetError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'PasswordResetError';
    this.status = status;
  }
}

/**
 * Ask for a six-digit code by email.
 *
 * THE SERVER ANSWERS 200 TO EVERY WELL-FORMED ADDRESS — registered or not — so there is nothing
 * for this function to branch on: no "account not found" case exists to surface, by design. The
 * only refusal it can report is a 429, which is about the CALLER (too many requests from this
 * address) rather than about the mailbox.
 */
export async function requestPasswordResetCode(email: string): Promise<void> {
  await postAnonymous('/auth/forgot-password', { email: email.trim() });
}

/**
 * Complete the reset with the emailed code.
 *
 * THE CODE IS NORMALIZED TO LATIN DIGITS BEFORE THE REQUEST. Every screen in this platform
 * renders Persian numerals, so a user reading «۱۲۳۴۵۶» may well type exactly that — while the
 * wire contract (and the server's own `@Matches(/^\d{6}$/)`) is Latin. Normalizing here means
 * the form's validation and the request agree about what the user typed, and a code copied out
 * of the email as Latin digits passes through untouched.
 */
export async function resetPasswordWithCode(input: {
  email: string;
  code: string;
  newPassword: string;
}): Promise<void> {
  await postAnonymous('/auth/reset-password', {
    email: input.email.trim(),
    code: toLatinDigits(input.code).replace(/\D/g, ''),
    newPassword: input.newPassword,
  });
}

/**
 * One POST for the anonymous reset calls, with the platform's usual body unwrapping.
 *
 * Kept private: it exists so the two calls above cannot drift in how they read a refusal, not as
 * a general-purpose client. It attaches no Authorization header on purpose — these routes are
 * `@Public()` and a stale token in localStorage must not change how they behave.
 */
async function postAnonymous(path: string, body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${API_ENDPOINT}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });

  if (response.ok) return;

  const payload = await response.json().catch(() => ({}));
  const raw = payload?.message ?? payload?.data?.message ?? payload?.error;
  const message = Array.isArray(raw) ? raw.join(' ') : raw;
  throw new PasswordResetError(
    typeof message === 'string' && message.length > 0 ? message : 'درخواست انجام نشد.',
    response.status,
  );
}

export async function fetchCurrentUser(): Promise<UserSession | null> {
  let token = getAccessToken();
  if (!token || isTokenExpired(token)) {
    token = (await refreshAccessToken()) ?? null;
  }
  if (!token) {
    return null;
  }

  const response = await fetch(`${API_ENDPOINT}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'same-origin',
  });

  if (response.status === 401) {
    clearAuthTokens();
    emitSessionExpired();
    return null;
  }

  if (!response.ok) {
    return null;
  }

  const body = await response.json().catch(() => ({}));
  return ((body && body.data) ?? body ?? null) as UserSession | null;
}

export async function authenticatedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  let token = getAccessToken();
  if (!token || isTokenExpired(token)) {
    token = (await refreshAccessToken()) ?? null;
  }
  if (!token) {
    throw new Error('Unauthorized');
  }

  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const isFormDataBody = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (!headers.has('Content-Type') && init?.body && !isFormDataBody) {
    headers.set('Content-Type', 'application/json');
  }

  let response = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (response.status === 401) {
    // The access token the server just refused may be STALE rather than the
    // session being dead — e.g. another tab rotated the pair a heartbeat ago.
    // One deduplicated refresh + retry distinguishes "stale token" from a truly
    // expired session; only a 401 on the RETRY kills the session.
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      headers.set('Authorization', `Bearer ${refreshed}`);
      response = await fetch(input, {
        ...init,
        headers,
        credentials: 'same-origin',
      });
    }
  }

  if (response.status === 401) {
    clearAuthTokens();
    emitSessionExpired();
  }

  return response;
}
