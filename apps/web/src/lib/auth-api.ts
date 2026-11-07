import { API_AUTH_HEADER, API_ENDPOINT } from './constants';
import { toLatinDigits } from './digits';

export interface LoginRequest {
  email: string;
  password: string;
  /**
   * "Keep me signed in on this device".
   *
   * Sent straight through to `POST /auth/login` with the rest of the credentials: the API reads it
   * to create a TRACKED session for the new sign-in, which is what makes the checkbox on the
   * sign-in page mean something server-side. Absent means "no".
   */
  rememberMe?: boolean;
  /**
   * The one-time visual challenge the API's login gate verifies BEFORE the password is ever
   * compared. `challengeId` is the public id returned by `POST /auth/captcha/challenge`;
   * `captchaAnswer` is what the person typed — the server holds only a keyed verifier of the
   * real answer, so nothing secret ever lives in this client.
   */
  captchaChallengeId?: string;
  captchaAnswer?: string;
}

/** The challenge the login page fetches: a public id and the rendered image — never the answer. */
export interface CaptchaChallenge {
  challengeId: string;
  /**
   * A `data:image/png;base64,...` URL. It is a RASTER, and that matters: the response used to carry an
   * SVG document whose `<text>` elements spelled the answer, so the challenge could be read by anyone
   * who asked for it rather than solved. Nothing in this string — and nothing else in the response —
   * contains the answer in readable form.
   */
  image: string;
  expiresInSeconds: number;
}

export async function fetchCaptchaChallenge(): Promise<CaptchaChallenge> {
  const response = await fetch(`${API_ENDPOINT}/auth/captcha/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!response.ok) {
    throw new Error('در حال حاضر امکان دریافت کد امنیتی وجود ندارد. لطفاً دوباره تلاش کنید.');
  }
  return (await response.json()) as CaptchaChallenge;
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
 * THE SIGN-IN THAT MUST WIN THE RACE — a monotonic session epoch.
 *
 * WHY THIS EXISTS, WITH THE MEASUREMENT THAT PROVED IT. A browser run against staging signed in
 * successfully (`POST /api/v1/auth/login` → 200), stored its tokens, loaded `/api/v1/me/preferences`
 * → 200 and even opened `/ws/messaging` → 101 … and then sat on `/login` with the password field
 * still on screen and NO navigation event at all. A second run did the same thing and landed on
 * `/home`. The difference was not the login: it was a session HYDRATION that was still in flight
 * when the form was submitted. That hydration had read the OLD refresh token; when it finally
 * answered, it wrote its own conclusion over the newer, successful sign-in — and on the failure
 * branch it also called `clearAuthTokens()`, which deletes the tokens the new login had just
 * stored. The result is a login that "worked" everywhere except in the UI.
 *
 * The fix is ownership, not ordering. Every time the session changes hands — a successful sign-in,
 * a deliberate sign-out — the epoch moves. Any operation that started under an older epoch (a
 * refresh, a hydration, a retried request) may still finish, but it is no longer allowed to write:
 * not to storage, not to the provider, and not a session-expired event. It cannot resurrect a
 * session the user ended, and it cannot bury one they just started.
 */
let sessionEpoch = 0;

/** Starts a new session epoch and returns it. Called by login and logout, which own the session. */
export function beginSessionEpoch(): number {
  sessionEpoch += 1;
  return sessionEpoch;
}

/** The epoch an operation should capture BEFORE its first await, to check it again afterwards. */
export function currentSessionEpoch(): number {
  return sessionEpoch;
}

/**
 * A REQUEST THE CLIENT WILL NOT WAIT ON FOREVER.
 *
 * The staging tunnel is a public ngrok endpoint, and a request through it can simply never answer —
 * no status, no error, no timeout of its own. Before this, that was enough to leave the panel showing
 * «در حال بارگذاری پنل مدیریت...» indefinitely: `AuthProvider`'s hydration awaited `refreshAccessToken()`
 * and nothing above it had a deadline, so `isLoading` never became `false`. A permanent spinner is
 * not a slow network; it is a missing failure path.
 *
 * `/auth/*` gets a short leash because every one of those calls is on the critical path of showing
 * or refusing a person. Everything else goes through `authenticatedFetch`, which gets a longer one so
 * a large attachment on a slow link is still allowed to finish.
 */
const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const API_REQUEST_TIMEOUT_MS = 60_000;

/** `AbortSignal.timeout` where it exists; `undefined` (no deadline imposed here) where it does not. */
function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal === 'undefined') return undefined;
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  return undefined;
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
    signal: timeoutSignal(AUTH_REQUEST_TIMEOUT_MS),
  });

  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    /*
     * The fallback used to be a row of question marks: the message a visitor sees when the server
     * refuses them without saying why. A failed sign-in is the one moment this page must speak
     * clearly, so the sentence is written out.
     */
    const message =
      body.message ||
      body.data?.message ||
      body.error ||
      'ورود ناموفق بود؛ نام کاربری یا رمز عبور را بررسی کنید.';
    throw new Error(message);
  }

  const data = (body.data ?? body) as LoginResponse | undefined;
  if (!data?.accessToken) {
    throw new Error('پاسخ سرور نامعتبر بود؛ ورود انجام نشد.');
  }

  /*
   * THE SESSION CHANGES HANDS HERE, BEFORE THE TOKENS ARE WRITTEN.
   *
   * Everything that was in flight for the previous session — a hydration on a page that was already
   * open, a refresh another tab kicked off — is superseded by this sign-in the moment the server
   * confirms it. Bumping the epoch FIRST is what makes that true even if one of those promises settles
   * between these two statements: it will see a newer epoch and write nothing at all.
   */
  beginSessionEpoch();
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

  /*
   * The epoch of THIS attempt, captured before the first await. If the session changes hands while the
   * request is on the wire, this attempt is stale and every write it would have made is refused: it
   * must not store the rotated pair (that pair belongs to a session the user already replaced), must
   * not clear the tokens (they are the NEW login's), and must not announce that the session ended
   * (from the new login's point of view it never did).
   */
  const epoch = currentSessionEpoch();

  try {
    const response = await fetch(`${API_ENDPOINT}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ refreshToken }),
      signal: timeoutSignal(AUTH_REQUEST_TIMEOUT_MS),
    });

    if (currentSessionEpoch() !== epoch) return null;

    const body = await response.json().catch(() => ({}));
    if (currentSessionEpoch() !== epoch) return null;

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
    // them here would log the user out over a momentary blip. A TIMEOUT lands here too, for the same
    // reason: no answer is not a refusal. What a timeout buys is the one thing this path lacked — the
    // promise SETTLES, so `AuthProvider.isLoading` cannot stay `true` forever behind it.
    return null;
  }
}

export async function logoutUser(): Promise<void> {
  /*
   * A DELIBERATE SIGN-OUT ALSO ENDS THE SESSION'S EPOCH, and it does so FIRST. Without this, a refresh
   * that a page started a moment earlier could finish after the sign-out and store a fresh pair —
   * quietly signing the user back in on the way out.
   */
  beginSessionEpoch();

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
        // The configured transport, not a hard-coded header: behind an edge that owns
        // `Authorization` a hard-coded one would be refused before it reached the API.
        [API_AUTH_HEADER]: `Bearer ${token}`,
      },
      credentials: 'same-origin',
      signal: timeoutSignal(AUTH_REQUEST_TIMEOUT_MS),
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
 * Ask for a six-digit reset code.
 *
 * THE SERVER ANSWERS 200 TO EVERY WELL-FORMED IDENTIFIER — registered or not — so there is nothing
 * for this function to branch on: no "account not found" case exists to surface, by design. The only
 * refusal it can report is a 429, which is about the CALLER (too many requests from this address)
 * rather than about the mailbox.
 *
 * TWO CHANNELS, ONE ENDPOINT. A string argument is the email channel (the original signature, kept
 * so every existing caller compiles unchanged); an object names whichever mailbox the person chose.
 * The digit normalisation mirrors the code field's: a phone number typed on a Persian keyboard is
 * sent as Latin digits, because the server's canonicaliser and the gateway both speak that.
 */
export interface PasswordResetRequest {
  email?: string;
  phone?: string;
}

export async function requestPasswordResetCode(
  input: string | PasswordResetRequest
): Promise<void> {
  if (typeof input === 'string') {
    await postAnonymous('/auth/forgot-password', { email: input.trim() });
    return;
  }

  const email = input.email?.trim();
  const phone = input.phone?.trim();

  await postAnonymous('/auth/forgot-password', {
    ...(email ? { email } : {}),
    ...(phone ? { phone: toLatinDigits(phone) } : {}),
  });
}

/**
 * Complete the reset with the code that was sent.
 *
 * THE CODE IS NORMALIZED TO LATIN DIGITS BEFORE THE REQUEST. Every screen in this platform
 * renders Persian numerals, so a user reading «۱۲۳۴۵۶» may well type exactly that — while the
 * wire contract (and the server's own `@Matches(/^\d{6}$/)`) is Latin. Normalizing here means
 * the form's validation and the request agree about what the user typed, and a code copied out
 * of the email as Latin digits passes through untouched.
 *
 * THE IDENTIFIER IS THE ONE THE CODE WAS ISSUED FOR, and it may now be a mobile number: a person
 * who asked for the code by SMS has no address to retype, and the reset is keyed on the identifier
 * the code belongs to. `email` remains the first shape, so the email flow is unchanged.
 */
export async function resetPasswordWithCode(input: {
  email?: string;
  phone?: string;
  code: string;
  newPassword: string;
}): Promise<void> {
  const email = input.email?.trim();
  const phone = input.phone?.trim();

  await postAnonymous('/auth/reset-password', {
    ...(email ? { email } : {}),
    ...(phone ? { phone: toLatinDigits(phone) } : {}),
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
    response.status
  );
}

export async function fetchCurrentUser(): Promise<UserSession | null> {
  const epoch = currentSessionEpoch();
  let token = getAccessToken();
  if (!token || isTokenExpired(token)) {
    token = (await refreshAccessToken()) ?? null;
  }
  if (!token) {
    return null;
  }

  const response = await fetch(`${API_ENDPOINT}/auth/me`, {
    headers: { [API_AUTH_HEADER]: `Bearer ${token}` },
    credentials: 'same-origin',
    signal: timeoutSignal(AUTH_REQUEST_TIMEOUT_MS),
  });

  // The same ownership rule as `authenticatedFetch`: a refusal of a superseded token is not the
  // current session ending.
  if (response.status === 401 && currentSessionEpoch() === epoch) {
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
  init?: RequestInit
): Promise<Response> {
  /*
   * THE CALLER'S CANCELLATION WINS; OURS FILLS THE GAP.
   *
   * A request that can wait forever is a page that can stay on a spinner forever — but a blanket
   * deadline would also cut a large attachment on a slow link. So the deadline is applied only when
   * the caller brought no signal of its own: whoever passed `init.signal` owns the cancellation, and
   * this function must not second-guess it.
   */
  const signal = init?.signal ?? timeoutSignal(API_REQUEST_TIMEOUT_MS);
  const epoch = currentSessionEpoch();

  let token = getAccessToken();
  if (!token || isTokenExpired(token)) {
    token = (await refreshAccessToken()) ?? null;
  }
  if (!token) {
    throw new Error('Unauthorized');
  }

  const headers = new Headers(init?.headers);
  headers.set(API_AUTH_HEADER, `Bearer ${token}`);
  const isFormDataBody = typeof FormData !== 'undefined' && init?.body instanceof FormData;
  if (!headers.has('Content-Type') && init?.body && !isFormDataBody) {
    headers.set('Content-Type', 'application/json');
  }

  let response = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });

  if (response.status === 401) {
    // The access token the server just refused may be STALE rather than the
    // session being dead — e.g. another tab rotated the pair a heartbeat ago.
    // One deduplicated refresh + retry distinguishes "stale token" from a truly
    // expired session; only a 401 on the RETRY kills the session.
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      headers.set(API_AUTH_HEADER, `Bearer ${refreshed}`);
      response = await fetch(input, {
        ...init,
        headers,
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      });
    }
  }

  /*
   * A 401 IS ONLY A DEAD SESSION IF THE SESSION IS STILL THE ONE THAT WAS ASKED. If a sign-in happened
   * while this request was on the wire, the 401 belongs to the token it replaced — clearing the store
   * and announcing an expiry here would tear down the session the user just created.
   */
  if (response.status === 401 && currentSessionEpoch() === epoch) {
    clearAuthTokens();
    emitSessionExpired();
  }

  return response;
}
