import type { Request } from 'express';
import type { JwtFromRequestFunction } from 'passport-jwt';

/**
 * THE SECOND TRANSPORT FOR THE SAME BEARER TOKEN — for deployments where an EDGE owns `Authorization`.
 *
 * THE MEASURED FAILURE THIS EXISTS FOR. This platform's temporary public tunnel is published by ngrok
 * with a Basic-Auth traffic policy, because a publicly reachable pre-production ERP must not rely on
 * its own login page as the only door. That policy is evaluated at the EDGE and it claims the
 * `Authorization` header: a request whose `Authorization` is the application's own `Bearer` token is
 * answered by the edge itself —
 *
 *     $ curl -H "Authorization: Bearer <app token>" https://<tunnel-host>/api/v1/me/preferences
 *     401
 *     www-authenticate: Basic realm="Aria ERP (temporary acceptance)"
 *     body: 401 Unauthorized                <- ngrok's body, not this API's
 *
 * — and in a browser the same request becomes a challenge loop that the engine eventually aborts
 * (`net::ERR_TOO_MANY_RETRIES` in Chromium, a network error in Firefox). Consequence, measured end to
 * end: sign-in succeeds (the login, CAPTCHA and refresh calls carry no bearer, so the browser's cached
 * edge credential passes them) and EVERY request afterwards fails, because every one of them carries
 * the bearer. The client reads the resulting 401 as a dead session, wipes the tokens and returns the
 * user to the sign-in form — silently, which is why the report was "I enter the password, it does not
 * log me in, and it shows no error".
 *
 * WHAT THIS FILE DOES ABOUT IT. It lets the SAME token travel in a header the edge does not touch, so
 * the edge credential and the application token stop competing for one header. Measured against the
 * live tunnel, the custom header passes the policy untouched:
 *
 *     $ curl -H "Authorization: Basic <edge credential>" -H "X-Aria-Authorization: Bearer <token>" …
 *     401 {"message":"Invalid or expired token","error":"Unauthorized","statusCode":401}
 *         ^ THIS API's body: the request arrived, and was judged by this API rather than by the edge.
 *
 * WHY A FLAG AND NOT A PERMANENT SECOND DOOR. Accepting a subject-bearing header is a security
 * decision, so it is off unless an operator turns it on for a deployment that has such an edge. The
 * flag is read ONCE at strategy construction, and the extractor answers `null` when it is off — so a
 * deployment that never sets the flag has exactly the transport it had before this file existed
 * (`Authorization: Bearer`), and a request carrying the custom header is treated as carrying no
 * credential at all rather than as carrying a weaker one.
 *
 * THE STANDARD HEADER IS STILL TRIED FIRST. `ExtractJwt.fromExtractors` returns the first non-null
 * answer, so a token presented in `Authorization` is used even where this transport is enabled; the
 * custom header is the fallback, never an override.
 */

/** The header the browser uses when an edge gate owns `Authorization`. Lowercase: Node lowercases names. */
export const ALT_BEARER_HEADER = 'x-aria-authorization';

/** The flag that turns the alternative transport on for THIS deployment. */
export const ARIA_ALT_BEARER_HEADER_ENV = 'ARIA_ALT_BEARER_HEADER';

/** True only for an explicit affirmative value; anything else (including unset) is off. */
export function altBearerHeaderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[ARIA_ALT_BEARER_HEADER_ENV];
  if (typeof raw !== 'string') return false;
  const value = raw.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

/**
 * Reads `<header>: Bearer <token>` from a request, or `null`.
 *
 * The `Bearer` prefix is REQUIRED, exactly as the standard extractor requires it: the header is a
 * token transport, not a place to put arbitrary text, and accepting a bare token there would make the
 * scheme mean nothing on the one path where an operator asked for the strictest reading.
 */
export function bearerFromAltHeader(request: unknown): string | null {
  if (!request || typeof request !== 'object') return null;
  const headers = (request as Request).headers;
  if (!headers) return null;

  const raw = headers[ALT_BEARER_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;

  const match = /^Bearer\s+(\S.*)$/i.exec(value.trim());
  return match ? match[1].trim() : null;
}

/** The extractor passport-jwt calls: the alternative header when enabled, otherwise no credential. */
export function createAltBearerExtractor(enabled: boolean): JwtFromRequestFunction {
  return (request: Request) => (enabled ? bearerFromAltHeader(request) : null);
}