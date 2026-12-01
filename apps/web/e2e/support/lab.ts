import { expect, type Page } from '@playwright/test';
import { decodeChallenge } from './captcha';
import { API_URL, WEB_URL, assertLabTargets, credentials, type PrincipalName } from './env';

/**
 * THE REAL LAB, DRIVEN FROM A REAL BROWSER (W2.27H.4).
 *
 * THREE RULES THIS FILE EXISTS TO KEEP:
 *
 *  1. **Sign-in is the product's own.** The suite opens `/login`, fills the form, reads the CAPTCHA
 *     the page itself rendered (`./captcha`), and submits. The session that follows is minted by the
 *     real API. No token is fabricated, no cookie is planted, no request is intercepted.
 *  2. **Preconditions and postconditions read the REAL API, with the session the browser already
 *     holds.** No second credential path, no backend shortcut: `apiGet` takes the access token out of
 *     `localStorage` — the very token `authenticatedFetch` puts there — and calls the same URLs the
 *     screens call. That also means a CORS or transport defect fails here rather than hiding.
 *  3. **A failing HTTP status is never flattened into an empty result.** `apiGet` returns the status
 *     and the parsed body, and callers assert the status they expect; nothing here returns `[]` for a
 *     403.
 */

/** The key `apps/web/src/lib/auth-api.ts` stores the session token under. */
export const ACCESS_TOKEN_KEY = 'aria_access_token';

const MAX_CHALLENGE_ATTEMPTS = 3;
/** Bounded, so a real authentication defect cannot be hidden behind the CAPTCHA retries. */
const MAX_SIGN_IN_ATTEMPTS = 3;

function renderAnswer(page: Page) {
  const image = page.getByTestId('login-captcha-image');
  return image;
}

/**
 * Reads the challenge the page has rendered, refreshing it when the image is unreadable.
 *
 * Returns the answer AND the `src` it was read from, so a caller can tell when the form has loaded a
 * NEW challenge (which it does after every refused attempt, and after a refresh click).
 */
async function readChallenge(page: Page): Promise<{ answer: string; src: string }> {
  const image = renderAnswer(page);
  let lastError: unknown = null;

  for (let attempt = 0; attempt < MAX_CHALLENGE_ATTEMPTS; attempt += 1) {
    await expect(image).toBeVisible();
    const src = await image.getAttribute('src');
    if (!src) throw new Error('The login form rendered no challenge image.');

    try {
      return { answer: decodeChallenge(src), src };
    } catch (err) {
      lastError = err;
      await page.getByTestId('login-captcha-refresh').click();
      await expect(image).not.toHaveAttribute('src', src);
    }
  }

  throw new Error(
    `Could not read the login challenge after ${MAX_CHALLENGE_ATTEMPTS} images: ${String(lastError)}`
  );
}

/**
 * Signs in through the REAL form.
 *
 * TWO KINDS OF RETRY, BOTH THE PRODUCT'S OWN AFFORDANCES, AND BOTH BOUNDED:
 *
 *  1. **An unreadable image** → the form's refresh button, then read again (`readChallenge`).
 *  2. **A refused attempt** → the same loop. The form itself loads a FRESH challenge after a refusal
 *     (`handleSubmit`'s `catch` calls `loadCaptcha`), so a misread code is retried the way a person
 *     retries it: look at the new image, type what it says. This is not a retry of a failing
 *     ASSERTION — the assertion here ("did the server accept the sign-in?") is about the credential,
 *     and the refusal being recovered from is the CAPTCHA's, not the product's.
 *
 * BOTH ARE BOUNDED so a real authentication defect cannot be hidden behind them: after
 * `MAX_SIGN_IN_ATTEMPTS` refusals this throws with the form's own error text, which is what a broken
 * password, a revoked account or a broken CAPTCHA service would produce.
 */
export async function signIn(page: Page, principal: PrincipalName): Promise<void> {
  assertLabTargets();
  const account = credentials()[principal];

  await page.goto(`${WEB_URL}/login`);

  let lastError: string | null = null;

  for (let attempt = 0; attempt < MAX_SIGN_IN_ATTEMPTS; attempt += 1) {
    const { answer, src } = await readChallenge(page);

    await page.locator('#login-identity').fill(account.email);
    await page.locator('#login-password').fill(account.password);
    await page.locator('#login-captcha').fill(answer);
    await page.locator('form button[type="submit"]').click();

    // `waitForURL` rejects on timeout; the catch is the "still on the form" branch.
    const arrived = await page
      .waitForURL(/\/home(\/|$|\?)/, { timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    if (arrived) return;

    // Record what the form said, so a final failure explains itself.
    const alertText = await page
      .locator('form [role="alert"]')
      .first()
      .textContent()
      .catch(() => null);
    lastError = alertText === null ? null : alertText.trim();

    // The form loads a NEW challenge on a refusal; wait for it before reading again, so the next
    // iteration cannot decode the image whose answer was just rejected.
    await expect(page.getByTestId('login-captcha-image')).not.toHaveAttribute('src', src, {
      timeout: 15_000,
    });
  }

  throw new Error(
    `Sign-in refused for ${principal} after ${MAX_SIGN_IN_ATTEMPTS} attempts` +
      (lastError === null ? '.' : `; the form said: ${lastError}`)
  );
}

/** The session token the page's own client stored — never a fabricated one. */
export async function accessToken(page: Page): Promise<string> {
  const token = await page.evaluate((key) => window.localStorage.getItem(key), ACCESS_TOKEN_KEY);
  if (!token) throw new Error('No session token in the browser after sign-in.');
  return token;
}

export interface ApiResult {
  status: number;
  body: unknown;
}

/** One authenticated call to the real API, made from the test with the BROWSER's own token. */
export async function apiCall(
  page: Page,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  payload?: unknown
): Promise<ApiResult> {
  const token = await accessToken(page);
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: response.status, body };
}

export function apiGet(page: Page, path: string): Promise<ApiResult> {
  return apiCall(page, 'GET', path);
}

/**
 * The same call, made INSIDE THE BROWSER (W2.27H.4).
 *
 * WHY BOTH. `apiCall` proves the contract from Node with a real token; this proves it from the
 * BROWSER'S OWN origin, through the browser's CORS preflight and its own `fetch`. For the "a 404 must
 * not be an enumeration oracle" check that distinction matters: the browser is the client the
 * contract is written for, so the observation is made by the browser.
 *
 * The response is returned as STATUS + TEXT, never parsed into a success shape: an error is never
 * turned into an empty result here.
 */
export async function apiCallInBrowser(
  page: Page,
  method: 'GET',
  path: string
): Promise<{ status: number; text: string }> {
  const token = await accessToken(page);
  const url = `${API_URL}${path}`;
  return page.evaluate(
    async ({ url: target, token: bearer, method: verb }) => {
      const response = await fetch(target, {
        method: verb,
        headers: { authorization: `Bearer ${bearer}` },
      });
      return { status: response.status, text: await response.text() };
    },
    { url, token, method }
  );
}

/** The API's envelope: `{ data }` for a success, `{ error: { code, message } }` for a failure. */
export function unwrap<T>(body: unknown): T {
  if (body && typeof body === 'object' && 'data' in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}

export function errorCode(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const record = body as { error?: { code?: unknown }; code?: unknown };
    const code = record.error?.code ?? record.code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}
