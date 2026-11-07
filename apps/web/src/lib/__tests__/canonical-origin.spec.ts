/**
 * @jest-environment node
 */
/**
 * §7 — CANONICAL-ORIGIN SECURITY: WHO MAY NAME THIS SITE.
 *
 * The sitemap is a machine-readable instruction to crawlers, so the origin in its `<loc>` entries
 * decides which domain this site's pages are indexed under. Before this rule, the handler published
 * whatever `Host`/`X-Forwarded-Host` the caller supplied — meaning
 * `curl -H 'Host: attacker.example' /sitemap.xml` was enough to have a crawler associate this
 * content with someone else's domain.
 *
 * These tests pin the two environments SEPARATELY, because the correct answers differ:
 *
 *   - production uses the CONFIGURED canonical origin and refuses to publish a visitor-supplied
 *     host, failing closed (500) when nothing is configured;
 *   - development keeps answering with the requesting host, which is what makes the LAN stack usable
 *     from another computer (`http://10.50.47.229:13000`) — the behaviour the previous phase
 *     verified, preserved here so it cannot regress.
 */
import { canonicalOrigins, resolveCanonicalOrigin } from '../request-origin';
import { GET } from '@/app/sitemap.xml/route';

const MANAGED = [
  'NODE_ENV',
  'NEXT_PUBLIC_APP_URL',
  'CANONICAL_ORIGINS',
  'TRUSTED_PROXY_SECRET',
] as const;

type ManagedVar = (typeof MANAGED)[number];

/** `process.env` as a mutable map: `NODE_ENV` is typed readonly, and these tests must vary it. */
type MutableEnv = Record<string, string | undefined>;

/**
 * Run `fn` with exactly the environment named, then restore everything. Every managed variable is
 * cleared first so a value in the host environment cannot decide what these assertions mean.
 */
function withEnv<T>(values: Partial<Record<ManagedVar, string | undefined>>, fn: () => T): T {
  const env = process.env as unknown as MutableEnv;
  const previous: Record<string, string | undefined> = {};
  for (const key of MANAGED) previous[key] = env[key];

  try {
    for (const key of MANAGED) delete env[key];
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) env[key] = value;
    }
    return fn();
  } finally {
    for (const key of MANAGED) {
      if (previous[key] === undefined) delete env[key];
      else env[key] = previous[key];
    }
  }
}

function fakeRequest(url: string, headers: Record<string, string> = {}): Request {
  const map = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));

  return {
    url,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
  } as unknown as Request;
}

const POISONED = { host: 'attacker.example', 'x-forwarded-host': 'attacker.example' };
const LAN_REQUEST = () =>
  fakeRequest('http://localhost:13000/sitemap.xml', { host: '10.50.47.229:13000' });
const SECRET = 'a-shared-proxy-secret-value';

describe('canonicalOrigins', () => {
  it('splits, trims and keeps well-formed public origins', () => {
    expect(canonicalOrigins('https://app.example.com, https://staging.example.com')).toEqual([
      'https://app.example.com',
      'https://staging.example.com',
    ]);
  });

  it('drops loopback, relative and malformed entries instead of trusting them', () => {
    expect(
      canonicalOrigins(
        'http://localhost:3000, /api, aria.example.com, http://127.0.0.1, ftp://x.example'
      )
    ).toEqual([]);
  });

  it('is empty when nothing is configured', () => {
    expect(withEnv({ NODE_ENV: 'production' }, () => canonicalOrigins())).toEqual([]);
  });
});

describe('resolveCanonicalOrigin — PRODUCTION', () => {
  it('publishes the configured origin and IGNORES a poisoned Host / X-Forwarded-Host', () => {
    const resolution = withEnv(
      { NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://app.example.com' },
      () => resolveCanonicalOrigin(fakeRequest('http://10.0.0.5:3000/sitemap.xml', POISONED))
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'configured',
    });
  });

  it('refuses to answer when no canonical origin is configured — no visitor-supplied fallback', () => {
    const resolution = withEnv({ NODE_ENV: 'production' }, () =>
      resolveCanonicalOrigin(fakeRequest('http://10.0.0.5:3000/sitemap.xml', POISONED))
    );

    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.reason).toContain('NEXT_PUBLIC_APP_URL');
      expect(resolution.reason).not.toContain('attacker.example');
    }
  });

  it('refuses a LOOPBACK configured origin in production rather than publishing the visitor host', () => {
    const resolution = withEnv(
      { NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'http://localhost:13000' },
      () => resolveCanonicalOrigin(LAN_REQUEST())
    );

    expect(resolution.ok).toBe(false);
  });

  it('uses the allow-list entry as canonical, not the requesting host', () => {
    const resolution = withEnv(
      {
        NODE_ENV: 'production',
        CANONICAL_ORIGINS: 'https://app.example.com,https://fa.example.com',
      },
      () => resolveCanonicalOrigin(fakeRequest('http://10.0.0.5:3000/sitemap.xml', POISONED))
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'allowlist',
    });
  });

  it('ignores loopback entries in the allow-list, so production can still refuse', () => {
    const resolution = withEnv(
      { NODE_ENV: 'production', CANONICAL_ORIGINS: 'http://localhost:3000' },
      () => resolveCanonicalOrigin(LAN_REQUEST())
    );

    expect(resolution.ok).toBe(false);
  });
});
describe('resolveCanonicalOrigin — the trusted proxy path', () => {
  const proxied = (extra: Record<string, string> = {}) =>
    fakeRequest('http://127.0.0.1:3000/sitemap.xml', {
      'x-forwarded-host': 'app.example.com',
      'x-forwarded-proto': 'https',
      ...extra,
    });

  it('accepts a forwarded host ONLY with the proxy secret AND an allow-listed origin', () => {
    const resolution = withEnv(
      {
        NODE_ENV: 'production',
        CANONICAL_ORIGINS: 'https://app.example.com',
        TRUSTED_PROXY_SECRET: SECRET,
      },
      () => resolveCanonicalOrigin(proxied({ 'x-aria-proxy-secret': SECRET }))
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'trusted-proxy',
    });
  });

  it('does not trust the same header without the secret', () => {
    const resolution = withEnv(
      { NODE_ENV: 'production', CANONICAL_ORIGINS: 'https://app.example.com' },
      () => resolveCanonicalOrigin(proxied({ 'x-aria-proxy-secret': SECRET }))
    );

    // Falls back to the configured allow-list origin — never to the forwarded host.
    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'allowlist',
    });
  });

  it('does not trust a wrong secret', () => {
    const resolution = withEnv(
      {
        NODE_ENV: 'production',
        CANONICAL_ORIGINS: 'https://app.example.com',
        TRUSTED_PROXY_SECRET: SECRET,
      },
      () => resolveCanonicalOrigin(proxied({ 'x-aria-proxy-secret': 'x'.repeat(SECRET.length) }))
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'allowlist',
    });
  });

  it('treats an implausibly short secret as "not configured"', () => {
    const resolution = withEnv(
      {
        NODE_ENV: 'production',
        CANONICAL_ORIGINS: 'https://app.example.com',
        TRUSTED_PROXY_SECRET: 'short',
      },
      () => resolveCanonicalOrigin(proxied({ 'x-aria-proxy-secret': 'short' }))
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'allowlist',
    });
  });

  it('rejects a forwarded host that is NOT allow-listed, even with the secret', () => {
    const resolution = withEnv(
      {
        NODE_ENV: 'production',
        CANONICAL_ORIGINS: 'https://app.example.com',
        TRUSTED_PROXY_SECRET: SECRET,
      },
      () =>
        resolveCanonicalOrigin(
          fakeRequest('http://127.0.0.1:3000/sitemap.xml', {
            'x-forwarded-host': 'attacker.example',
            'x-forwarded-proto': 'https',
            'x-aria-proxy-secret': SECRET,
          })
        )
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'allowlist',
    });
  });

  it('never trusts a forwarded host when no allow-list exists, even with the secret', () => {
    const resolution = withEnv({ NODE_ENV: 'production', TRUSTED_PROXY_SECRET: SECRET }, () =>
      resolveCanonicalOrigin(proxied({ 'x-aria-proxy-secret': SECRET }))
    );

    expect(resolution.ok).toBe(false);
  });
});

describe('resolveCanonicalOrigin — DEVELOPMENT (the LAN behaviour, preserved)', () => {
  it('answers with the requesting host so another computer on the LAN can use it', () => {
    const resolution = withEnv({ NODE_ENV: 'development' }, () =>
      resolveCanonicalOrigin(LAN_REQUEST())
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'http://10.50.47.229:13000',
      source: 'request',
    });
  });

  it('still prefers an explicitly configured public origin', () => {
    const resolution = withEnv(
      { NODE_ENV: 'development', NEXT_PUBLIC_APP_URL: 'https://app.example.com' },
      () => resolveCanonicalOrigin(LAN_REQUEST())
    );

    expect(resolution).toEqual({
      ok: true,
      origin: 'https://app.example.com',
      source: 'configured',
    });
  });
});

describe('GET /sitemap.xml', () => {
  it('PRODUCTION without a canonical origin answers 500 and publishes no <loc> at all', async () => {
    const response = await withEnv({ NODE_ENV: 'production' }, () => GET(LAN_REQUEST()));

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');

    const body = await response.text();
    expect(body).not.toContain('<loc>');
    expect(body).toContain('NEXT_PUBLIC_APP_URL');
  });

  it('PRODUCTION publishes the canonical origin and never the poisoned Host', async () => {
    const response = await withEnv(
      { NODE_ENV: 'production', NEXT_PUBLIC_APP_URL: 'https://app.example.com' },
      () => GET(fakeRequest('http://10.0.0.5:3000/sitemap.xml', POISONED))
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('<loc>https://app.example.com/');
    expect(body).not.toContain('attacker.example');
  });

  it('DEVELOPMENT keeps naming the host that asked (the LAN regression)', async () => {
    const response = await withEnv({ NODE_ENV: 'development' }, () => GET(LAN_REQUEST()));

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('<loc>http://10.50.47.229:13000/');
  });
});
