import { configuredPublicOrigin, requestOrigin } from '../request-origin';

/**
 * THE ORIGIN A SERVER ROUTE MAY PUBLISH.
 *
 * The sitemap is the caller, and it is the reason these tests exist: it must name the host the
 * visitor reached, because a `<loc>` on a machine only the builder can reach is an instruction to a
 * crawler to index and then fail.
 *
 * Two shortcuts were measured on the running dev stack before this module replaced them:
 *
 *  1. `NEXT_PUBLIC_APP_URL` alone is wrong, because it is inlined at build time and a loopback value
 *     is therefore loopback for every reader;
 *  2. `new URL(request.url).origin` alone is ALSO wrong: with the variable unset the handler still
 *     answered with a loopback origin for probes sent to `http://10.50.47.229:13000` and
 *     `http://mostafa:13000`, because `next dev` normalises the URL's host to its own bind name. The
 *     `Host` header carries the truth there, and `X-Forwarded-Host` carries it behind a proxy.
 */
function fakeRequest(url: string, headers: Record<string, string> = {}): Request {
  const map = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );

  return {
    url,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
  } as unknown as Request;
}

/** Runs `fn` with `NEXT_PUBLIC_APP_URL` set, then restores the previous value exactly. */
function withConfiguredAppUrl<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env.NEXT_PUBLIC_APP_URL;

  if (value === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = value;

  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = previous;
  }
}

describe('configuredPublicOrigin', () => {
  it('keeps an origin a reader can reach, minus any trailing slash', () => {
    expect(configuredPublicOrigin('https://aria-erp.com/')).toBe('https://aria-erp.com');
    expect(configuredPublicOrigin('https://aria-erp.com:8443')).toBe('https://aria-erp.com:8443');
  });

  it('refuses a loopback origin, which can only be right on the builder machine', () => {
    for (const loopback of [
      'http://localhost:13000',
      'http://LOCALHOST:13000',
      'http://127.0.0.1:13000',
      'http://0.0.0.0:13000',
      'http://[::1]:13000',
    ]) {
      expect(configuredPublicOrigin(loopback)).toBeNull();
    }
  });

  it('refuses a path, an empty value and a scheme it cannot serve', () => {
    expect(configuredPublicOrigin('/api')).toBeNull();
    expect(configuredPublicOrigin('')).toBeNull();
    expect(configuredPublicOrigin('   ')).toBeNull();
    expect(configuredPublicOrigin(undefined)).toBeNull();
    expect(configuredPublicOrigin('aria-erp.com')).toBeNull();
    expect(configuredPublicOrigin('ftp://aria-erp.com')).toBeNull();
    expect(configuredPublicOrigin('https://aria-erp.com/sitemap.xml')).toBeNull();
    expect(configuredPublicOrigin('https://user@aria-erp.com')).toBeNull();
  });

  it('reads the environment when no argument is passed, and refuses the dev shape there too', () => {
    expect(withConfiguredAppUrl('https://aria-erp.com', () => configuredPublicOrigin())).toBe(
      'https://aria-erp.com',
    );
    expect(withConfiguredAppUrl('http://localhost:13000', () => configuredPublicOrigin())).toBeNull();
    expect(withConfiguredAppUrl(undefined, () => configuredPublicOrigin())).toBeNull();
  });
});

describe('requestOrigin', () => {
  it('prefers X-Forwarded-Host and its scheme, so a proxied deployment names itself', () => {
    const request = fakeRequest('http://127.0.0.1:13000/sitemap.xml', {
      'x-forwarded-host': 'aria-erp.com',
      'x-forwarded-proto': 'https',
    });

    expect(requestOrigin(request)).toBe('https://aria-erp.com');
  });

  it('takes the first entry of a comma-joined forwarded pair', () => {
    const request = fakeRequest('http://127.0.0.1:13000/sitemap.xml', {
      'x-forwarded-host': 'aria-erp.com, proxy.internal',
      'x-forwarded-proto': 'https, http',
    });

    expect(requestOrigin(request)).toBe('https://aria-erp.com');
  });

  it('uses the Host header when the URL names the dev server instead — the dev-stack regression', () => {
    const request = fakeRequest('http://localhost:13000/sitemap.xml', {
      host: '10.50.47.229:13000',
    });

    expect(requestOrigin(request)).toBe('http://10.50.47.229:13000');
  });

  it('keeps a hostname, a port and an IPv6 literal intact', () => {
    expect(
      requestOrigin(fakeRequest('http://localhost:13000/sitemap.xml', { host: 'mostafa:13000' })),
    ).toBe('http://mostafa:13000');
    expect(
      requestOrigin(fakeRequest('http://localhost:13000/sitemap.xml', { host: 'mostafa' })),
    ).toBe('http://mostafa');
    expect(
      requestOrigin(fakeRequest('http://localhost:13000/sitemap.xml', { host: '[::1]:13000' })),
    ).toBe('http://[::1]:13000');
  });

  it('discards a Host header that is not a host rather than publishing it', () => {
    const poisoned = [
      'aria-erp.com/../../etc/passwd',
      'aria-erp.com evil',
      'aria-erp.com?x=1',
      '',
    ];

    for (const host of poisoned) {
      expect(requestOrigin(fakeRequest('http://10.50.47.229:13000/sitemap.xml', { host }))).toBe(
        'http://10.50.47.229:13000',
      );
    }
  });

  it('falls back to the request URL, and keeps the URL scheme for an unknown forwarded one', () => {
    expect(requestOrigin(fakeRequest('http://10.50.47.229:13000/sitemap.xml'))).toBe(
      'http://10.50.47.229:13000',
    );
    expect(
      requestOrigin(
        fakeRequest('http://localhost:13000/sitemap.xml', {
          host: 'localhost:13000',
          'x-forwarded-proto': 'ftp',
        }),
      ),
    ).toBe('http://localhost:13000');
  });
});

describe('the sitemap origin resolution order', () => {
  it('prefers a reachable configured origin over the request it is answering', () => {
    const request = fakeRequest('http://10.50.47.229:13000/sitemap.xml', {
      host: '10.50.47.229:13000',
    });

    expect(configuredPublicOrigin('https://aria-erp.com') ?? requestOrigin(request)).toBe(
      'https://aria-erp.com',
    );
  });

  it('answers with the visitor own host when the configured value is loopback', () => {
    const request = fakeRequest('http://localhost:13000/sitemap.xml', {
      host: '10.50.47.229:13000',
    });

    expect(configuredPublicOrigin('http://localhost:13000') ?? requestOrigin(request)).toBe(
      'http://10.50.47.229:13000',
    );
  });
});

