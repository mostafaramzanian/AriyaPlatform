/**
 * WHERE THE BROWSER FINDS THE API — RESOLVED PER ENVIRONMENT, NOT PER BUILD.
 *
 * THE DEFECT THIS REPLACES. `NEXT_PUBLIC_API_URL` is INLINED into the browser bundle at build
 * time, and every environment in this repository used to build it as a LOOPBACK origin — the name
 * `localhost` on the API's own port, with the `/api` suffix — rather than as a host-independent
 * path. That string is then frozen into the JavaScript the SERVER at `0.0.0.0:13000` hands to
 * whoever asks. On the machine that ran the build it is accidentally correct, which is why it
 * survived: the developer's browser IS on that machine. From anywhere else — a phone on the LAN, a
 * colleague's laptop, `http://10.50.47.229:13000` — the same bundle asks for that loopback origin
 * and is answered by the VISITOR'S OWN MACHINE. Nothing is listening there, so the login page's
 * status indicator reads "unknown", the CAPTCHA challenge never arrives and the sign-in form cannot
 * submit. One bad string, shipped to every reader, breaks the whole authentication surface.
 *
 * NOTE FOR AUDITS: the literal loopback string is deliberately NOT written anywhere in this file,
 * not even inside a comment. `next dev` ships comments in the served chunk, so a grep for that
 * string would report a false positive on a comment instead of a real one on executable code. Grep
 * the SERVED CHUNKS and treat any hit as a defect.
 *
 * THE FIX, IN ONE SENTENCE. The base is computed from the environment the code is RUNNING IN,
 * rather than from a literal captured when the code was COMPILED, so a single artifact serves
 * `localhost`, a LAN IP, an intranet hostname and a public domain with no rebuild.
 *
 * `NEXT_PUBLIC_API_URL` therefore has three legal shapes, in order of preference:
 *
 *   1. UNSET (or `/api`) — SAME ORIGIN. The browser calls `/api/v1/...` on the origin that served
 *      the page, so the edge (nginx, or any reverse proxy) routes it. This is the shape a
 *      HOST-AGNOSTIC build must use: the image deploys to any hostname with no rebuild, and the
 *      browser makes same-origin requests, so the API's CORS allowlist is never consulted.
 *
 *   2. `/api` PLUS `NEXT_PUBLIC_API_PORT` — SPLIT ORIGIN, SAME HOST. The development topology: web
 *      on 13000 and API on 13001 of the same machine, with no reverse proxy between them. The
 *      browser composes `<page protocol>//<page hostname>:<port>/api/...` at RUNTIME, so the
 *      machine's own name, one of its LAN addresses and any DNS name each reach the API beside them
 *      instead of one hardcoded name. It also makes the WebSocket derive correctly:
 *      `messagingSocketUrl` takes this base and swaps the scheme of the host the page is on.
 *
 *   3. AN ABSOLUTE URL — EXPLICIT CROSS-ORIGIN. Honoured verbatim, for a deployment where the API
 *      genuinely lives on another origin. It must NOT be a loopback address: in a browser a
 *      loopback origin means "the machine of whoever is reading this", which is the defect above.
 *      `scripts/validate-public-env.mjs` fails the build for that case unless the operator sets
 *      `NEXT_PUBLIC_ALLOW_LOOPBACK_ORIGINS=1`.
 *
 * WHY SERVER-SIDE CODE GETS A DIFFERENT VALUE. This module is also imported by code that runs
 * inside the Next.js server process — the blog pages (server components) and the `/api/contact`,
 * `/api/book-demo`, `/api/subscribe` and `/api/roi` route handlers, through
 * `lead-intake`/`roi-api`. A relative base is meaningless to a server process
 * (`fetch('/api/v1/x')` throws `Failed to parse URL`), so with no `window` this module returns an
 * ABSOLUTE base: `INTERNAL_API_URL` first (what the container sets), then an absolute
 * `NEXT_PUBLIC_API_URL`, and only then a loopback fallback for a plain local `next dev`.
 * `INTERNAL_API_URL` carries the `/v1` segment by contract, so a trailing version segment is
 * stripped here and re-appended by `API_ENDPOINT` below — one representation, no double `/v1`.
 */

/** The path the API is served under when it shares an origin with the app. */
const DEFAULT_API_PATH = '/api';

/** The API's port on the machine that runs `next dev`, when nothing else says otherwise. */
const DEFAULT_DEV_API_PORT = '13001';

/** The API's global prefix segment (Nest's `setGlobalPrefix`). */
export const API_VERSION = 'v1';

/**
 * Names that can never identify "the server" to a BROWSER: they resolve to the machine of
 * whoever is looking. Kept in one place so the rule has a single definition.
 */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

/** True when `value` is an absolute `http:`/`https:` URL. */
function isAbsoluteHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/**
 * True when a URL points at the machine of whoever reads it, so it can never be a public origin.
 * The same rule is enforced at build time by `scripts/validate-public-env.mjs`.
 */
export function isLoopbackOrigin(value: string): boolean {
  try {
    return LOOPBACK_HOSTNAMES.has(new URL(value).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * `NEXT_PUBLIC_API_URL`, normalised: trimmed, without a trailing slash, defaulting to the
 * same-origin path. Read at MODULE LOAD in each runtime (browser or server), which is what makes
 * the value environment-specific instead of build-specific.
 */
function configuredPublicApiUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_API_URL ?? '').trim();
  const trimmed = raw.replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : DEFAULT_API_PATH;
}

/** The optional port override for the split-origin development topology. */
function configuredPublicApiPort(): string {
  return (process.env.NEXT_PUBLIC_API_PORT ?? '').trim();
}

/** `INTERNAL_API_URL` (server-only), normalised, with any version segment removed. */
function configuredInternalApiUrl(): string {
  return (process.env.INTERNAL_API_URL ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(new RegExp(`/${API_VERSION}$`, 'i'), '');
}

/** The base the Next.js SERVER uses; always absolute. */
function serverApiBase(): string {
  const internal = configuredInternalApiUrl();
  if (internal.length > 0) return internal;

  const configured = configuredPublicApiUrl();
  if (isAbsoluteHttpUrl(configured)) return configured;

  // A relative base reached a server-side fetch. In a containerised deployment that is a
  // misconfiguration — the container sets INTERNAL_API_URL precisely so it cannot happen — but it
  // is ALSO the shape a plain `next dev` on this repository produces, and there the API is on
  // 13001 of the same machine, so that is the honest fallback rather than a crash.
  if (process.env.NODE_ENV === 'production') {
    console.error(
      '[constants] NEXT_PUBLIC_API_URL is relative ("%s") and no absolute base is available ' +
        'server-side: server-rendered pages and the public form route handlers will fail. Set ' +
        'INTERNAL_API_URL to the API base inside this network INCLUDING the version segment ' +
        '(e.g. http://api:3001/api/v1).',
      configured,
    );
  }

  const port = configuredPublicApiPort() || DEFAULT_DEV_API_PORT;
  return `http://127.0.0.1:${port}${configured}`;
}

export const APP_NAME = 'پلتفرم آریا';
export const APP_DESCRIPTION = 'سیستم برنامه‌ریزی منابع سازمانی';
/** The base the BROWSER uses; absolute, or a same-origin path such as `/api`. */
function browserApiBase(): string {
  const configured = configuredPublicApiUrl();

  // (3) An explicit cross-origin base wins — it is what the deployment's author asked for.
  if (isAbsoluteHttpUrl(configured)) return configured;

  // (2) Same host, different port (development): compose it from the page the visitor is on.
  const port = configuredPublicApiPort();
  if (port.length > 0) {
    return `${window.location.protocol}//${window.location.hostname}:${port}${configured}`;
  }

  // (1) Same origin: `/api` — the proxy in front of the app routes it.
  return configured;
}

/**
 * Resolved ONCE PER RUNTIME, FROM THE ENVIRONMENT OF THE RUNTIME.
 *
 * HONEST NOTE ON INLINING. A `NEXT_PUBLIC_*` variable is REPLACED BY ITS LITERAL VALUE by the
 * bundler, so `NEXT_PUBLIC_API_URL=/api` and `NEXT_PUBLIC_API_PORT=13001` are constants in the
 * emitted JavaScript and cannot be re-pointed by container environment at run time. That is exactly
 * why the DEFAULT is the same-origin path and why the split-origin branch composes
 * `window.location.hostname` HERE, at run time, from the page the visitor is actually on: the
 * variable no longer identifies a HOST, so no rebuild is needed per hostname and no bundle can tell
 * a visitor to call `localhost`.
 *
 * `INTERNAL_API_URL` is the opposite case and deliberately so: it has no `NEXT_PUBLIC_` prefix, so
 * it is NOT inlined and IS read from the running server's environment on every cold start.
 */
export const API_BASE_URL = typeof window === 'undefined' ? serverApiBase() : browserApiBase();
export const API_ENDPOINT = `${API_BASE_URL}/${API_VERSION}`;

/**
 * THE HEADER THE BROWSER CARRIES ITS SESSION TOKEN IN.
 *
 * WHY THIS IS CONFIGURABLE AT ALL. `Authorization: Bearer <token>` is the standard transport and the
 * default here. It stops working behind ONE kind of front door: a public edge whose own access gate
 * (ngrok's Basic-Auth traffic policy, an equivalent cloud proxy) claims the `Authorization` header for
 * itself. Measured on this platform's temporary tunnel: a request carrying the application's bearer in
 * `Authorization` is answered BY THE EDGE with `401` + `WWW-Authenticate: Basic realm="Aria ERP …"`,
 * and a browser turns that into a credential-challenge loop that ends in `net::ERR_TOO_MANY_RETRIES`.
 * Sign-in still works — its calls carry no bearer, so the browser's cached edge credential passes them
 * — and every call after sign-in fails, which reads to a person as "I typed the password and nothing
 * happened".
 *
 * SO AN OPERATOR MAY POINT THE TOKEN AT A HEADER THE EDGE DOES NOT TOUCH. The API accepts exactly the
 * header named here, and only when its own `ARIA_ALT_BEARER_HEADER` flag is on, so the two sides of
 * this decision are configured together or not at all. Unset (the default) means `authorization` and
 * this file behaves exactly as it always has. `NEXT_PUBLIC_*` is inlined at build time, so this is a
 * per-build decision, like every other origin-shaped value in this file.
 */
export const API_AUTH_HEADER =
  (process.env.NEXT_PUBLIC_API_AUTH_HEADER || '').trim().toLowerCase() || 'authorization';

/**
 * The public origin of THIS site, for canonical and OpenGraph metadata.
 *
 * Marketing pages are statically prerendered, so this cannot be taken from the request the way
 * the sitemap route does it: the fallback is the production brand domain, which is right for a
 * crawler and harmless for a LAN reader. It is NOT how the API is reached — that is
 * `API_ENDPOINT` above — so a value left over from development here can never break sign-in.
 */
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://aria-platform.com';

export const FEATURES = [
  'حسابداری و امور مالی',
  'مدیریت موجودی',
  'فروش و CRM',
  'زنجیره تامین',
  'منابع انسانی',
  'تولید',
  'مدیریت پروژه',
  'هوش تجاری و تحلیل',
];

export const ROLES = ['VISITOR', 'LEAD', 'CUSTOMER', 'PARTNER', 'ADMIN'];

export const DEFAULT_LOCALE = 'fa';
export const SUPPORTED_LOCALES = ['fa', 'en'];

export const PAGINATION_DEFAULTS = {
  page: 1,
  limit: 20,
  maxLimit: 100,
};

export const RATE_LIMIT = {
  login: '10/15m',
  contactForm: '5/1h',
  default: '100/1m',
};
