import { timingSafeEqual } from 'node:crypto';

/**
 * THE ORIGIN THE VISITOR ACTUALLY ARRIVED AT, for the server routes that must answer with absolute
 * URLs (the sitemap, and any future RSS/canonical feed).
 *
 * WHY THIS IS NOT JUST `NEXT_PUBLIC_APP_URL`. That variable is INLINED into the browser bundle at
 * build time, so a loopback value in it is a loopback value for every reader forever — the same
 * mistake `src/lib/constants.ts` documents for the API base. It is a legitimate OVERRIDE for a
 * deployment that owns a public name, so it is honoured first, but only when the host it names can
 * actually be reached by the reader: a loopback name is ignored, because a link that resolves on the
 * builder's machine resolves nowhere else.
 *
 * WHY THIS IS NOT JUST `request.url` EITHER. Two things put a different host in front of the app
 * than the one the visitor typed:
 *
 *   1. `next dev` normalises the URL's host to its own bind name, so a page served at
 *      `http://10.50.47.229:13000` reports a request URL on `localhost` — measured, not assumed:
 *      before this module the sitemap named one loopback origin for every host it was probed with;
 *   2. a production deployment normally sits behind a reverse proxy that terminates TLS and
 *      forwards to `127.0.0.1`, carrying the real name and scheme in `X-Forwarded-Host` and
 *      `X-Forwarded-Proto`.
 *
 * So the order is: a reachable configured origin, then the forwarded host, then the request's own
 * `Host` header, and only then the URL. A `Host` header that is not a plain host (and optional port)
 * is DISCARDED rather than published: it is visitor-supplied input, and a poisoned sitemap is worse
 * than a fallback to the URL's origin.
 */
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

/**
 * THE PRODUCTION CANONICAL RULE — WHO IS ALLOWED TO NAME THIS SITE.
 *
 * `requestOrigin()` below is the right answer for a LAN development stack and the WRONG answer for
 * a public deployment, because `Host` and `X-Forwarded-Host` are VISITOR-SUPPLIED. A crawler served
 * a sitemap full of `<loc>https://attacker.example/...</loc>` indexes the attacker's domain as this
 * site's content — classic host-header poisoning, reachable with nothing more than
 * `curl -H 'Host: attacker.example'`.
 *
 * So production does not ask the request where the site is. It asks configuration, in this order:
 *
 *   1. `NEXT_PUBLIC_APP_URL` — the canonical public origin. This is the supported answer and the
 *      one a deployment must set. A loopback, relative, malformed or non-http(s) value is REFUSED
 *      here, not silently published (the validation `configuredPublicOrigin` already applied).
 *   2. `CANONICAL_ORIGINS` — a comma-separated allow-list of public origins this deployment may
 *      publish; its first entry is canonical when (1) is unset. Every entry passes the same refusal
 *      rules, so a loopback address can never enter the list.
 *   3. A REQUEST FROM THE TRUSTED PROXY. Some deployments answer for several hostnames and want the
 *      canonical origin to follow the one actually used. That is only safe when the header provably
 *      came from the proxy: `TRUSTED_PROXY_SECRET` must be configured (16+ characters) and the
 *      request must carry it in `X-Aria-Proxy-Secret`. Even then the forwarded host must equal an
 *      entry in `CANONICAL_ORIGINS`, so a compromised header cannot inject an arbitrary domain.
 *   4. Otherwise: REFUSE. A 500 naming what to configure is strictly better than a sitemap that
 *      teaches crawlers to index someone else's domain.
 *
 * The nginx side of (3) is one directive per proxied location, using a value the OPERATOR supplies
 * (never committed):
 *
 *     proxy_set_header X-Aria-Proxy-Secret $aria_proxy_secret;
 *
 * Development is untouched: with no production runtime the visitor's own host is still published,
 * which is what makes `http://10.50.47.229:13000` usable from another computer on the LAN.
 */
const CANONICAL_ORIGINS_VAR = 'CANONICAL_ORIGINS';
const TRUSTED_PROXY_SECRET_VAR = 'TRUSTED_PROXY_SECRET';
const TRUSTED_PROXY_HEADER = 'x-aria-proxy-secret';

/** A shared proxy secret shorter than this is treated as "not configured". */
const MIN_PROXY_SECRET_LENGTH = 16;

/** True when this process is a production runtime (`next build` output, `next start`). */
export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * `CANONICAL_ORIGINS`, split and filtered through `configuredPublicOrigin` so every entry gets the
 * same refusal rules as `NEXT_PUBLIC_APP_URL` — malformed, relative, non-http(s) and LOOPBACK values
 * are dropped rather than trusted.
 */
export function canonicalOrigins(configured?: string): string[] {
  const raw = configured ?? process.env[CANONICAL_ORIGINS_VAR] ?? '';

  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => configuredPublicOrigin(entry))
    .filter((entry): entry is string => entry !== null);
}

/**
 * Constant-time comparison against `TRUSTED_PROXY_SECRET`. An absent, empty or implausibly short
 * secret is a REFUSAL, never a wildcard: an unset secret must not mean "trust everyone".
 */
function proxySecretMatches(request: Request): boolean {
  const expected = (process.env[TRUSTED_PROXY_SECRET_VAR] ?? '').trim();
  if (expected.length < MIN_PROXY_SECRET_LENGTH) return false;

  const supplied = request.headers.get(TRUSTED_PROXY_HEADER) ?? '';
  if (supplied.length !== expected.length) return false;

  try {
    return timingSafeEqual(Buffer.from(supplied, 'utf8'), Buffer.from(expected, 'utf8'));
  } catch {
    return false;
  }
}

/** A hostname with an optional port, or a bracketed IPv6 literal with an optional port. */
const HOST_PATTERN = /^(?:[A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

/** An absolute `http(s)` origin and nothing else: no path, no userinfo, no query. */
const ABSOLUTE_ORIGIN_PATTERN = /^https?:\/\/[^/\s@?#]+$/i;

/** The first entry of a possibly comma-joined header, trimmed; `null` when there is none. */
function firstListValue(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const first = raw.split(',')[0]?.trim() ?? '';
  return first === '' ? null : first;
}

/** As above, but only when the entry is a well-formed host with an optional port. */
function firstHostValue(raw: string | null | undefined): string | null {
  const first = firstListValue(raw);
  return first === null || !HOST_PATTERN.test(first) ? null : first;
}

/**
 * `NEXT_PUBLIC_APP_URL` when it names an origin a reader can reach, else `null`.
 *
 * `null` is not a failure: it is the answer for a loopback value (which can only be right on the
 * machine that built the bundle), a relative value such as `/api`, and an unset variable. The
 * caller then uses the request instead.
 */
export function configuredPublicOrigin(configured?: string): string | null {
  const raw = configured ?? process.env.NEXT_PUBLIC_APP_URL;
  const candidate = (raw ?? '').trim().replace(/\/+$/, '');

  if (candidate === '' || candidate.startsWith('/')) return null;
  if (!ABSOLUTE_ORIGIN_PATTERN.test(candidate)) return null;

  try {
    // A loopback origin is the builder's machine, not the reader's: refuse it rather than publish it.
    if (LOOPBACK_HOSTNAMES.has(new URL(candidate).hostname.toLowerCase())) return null;
  } catch {
    return null;
  }

  return candidate;
}

/**
 * The origin of this request: forwarded host, then `Host`, then the request URL.
 *
 * Throws only when handed a `Request` whose URL is not absolute, which the fetch/route-handler
 * contract forbids. Failing loudly there is deliberate: this function exists to answer with
 * absolute URLs, so inventing one would be the very defect it removes.
 */
export function requestOrigin(request: Request): string {
  const url = new URL(request.url);
  const host =
    firstHostValue(request.headers.get('x-forwarded-host')) ??
    firstHostValue(request.headers.get('host'));

  if (host === null) return url.origin;

  const forwardedProto = firstListValue(request.headers.get('x-forwarded-proto'));
  const proto =
    forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : url.protocol.replace(':', '');

  return `${proto}://${host}`;
}

export type CanonicalOriginSource = 'configured' | 'allowlist' | 'trusted-proxy' | 'request';

export type CanonicalOriginResolution =
  { ok: true; origin: string; source: CanonicalOriginSource } | { ok: false; reason: string };

/**
 * The origin a server-rendered document (the sitemap, a canonical feed) may publish, plus WHY.
 *
 * Returning the reason rather than a bare string is deliberate: a production refusal must be
 * reportable to the operator by name, and a silent fallback to a visitor-supplied host is exactly
 * the defect this function exists to prevent. Order and rationale are documented above.
 */
export function resolveCanonicalOrigin(request: Request): CanonicalOriginResolution {
  const configured = configuredPublicOrigin();
  if (configured !== null) {
    return { ok: true, origin: configured, source: 'configured' };
  }

  const allowlist = canonicalOrigins();

  // Development/testing: the visitor's own host is the honest answer for a LAN stack.
  if (!isProductionRuntime()) {
    return { ok: true, origin: requestOrigin(request), source: 'request' };
  }

  // A request that provably came through the configured proxy may name the host it served —
  // but only one this deployment says it answers for.
  if (proxySecretMatches(request)) {
    const host = firstHostValue(request.headers.get('x-forwarded-host'));
    const proto = firstListValue(request.headers.get('x-forwarded-proto'));
    const scheme = proto === 'https' || proto === 'http' ? proto : null;

    if (host !== null && scheme !== null && allowlist.length > 0) {
      const candidate = `${scheme}://${host}`;
      if (allowlist.includes(candidate)) {
        return { ok: true, origin: candidate, source: 'trusted-proxy' };
      }
    }
  }

  if (allowlist.length > 0) {
    return { ok: true, origin: allowlist[0], source: 'allowlist' };
  }

  return {
    ok: false,
    reason:
      'No canonical public origin is configured. Set NEXT_PUBLIC_APP_URL (for example ' +
      'https://app.example.com) or CANONICAL_ORIGINS on this deployment; this sitemap will not ' +
      'publish a host supplied by the visitor.',
  };
}
