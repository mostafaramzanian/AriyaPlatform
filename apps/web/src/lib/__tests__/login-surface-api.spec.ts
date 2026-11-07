import { API_ENDPOINT } from '../constants';
import {
  LOGIN_SURFACE_UNREACHABLE_STATUS,
  fetchLoginSurface,
  loginSurfaceUrl,
  requestSsoAuthorization,
  subscribeLoginSurfaceStatus,
} from '../login-surface-api';

/**
 * THE CLIENT THAT PUTS THE PAGE'S FACTS ON THE WIRE.
 *
 * The claims that matter here are about REFUSAL handling, because a sign-in screen that treats a
 * failed read as "everything is fine" is the defect this phase removed:
 *
 *  1. the bootstrap read is ANONYMOUS (no Authorization header) and unwraps the platform's
 *     `{success, data}` envelope;
 *  2. anything else — a bad status or a body that is not a surface — THROWS, so the page's provider
 *     can fall back to "unknown" instead of rendering half a payload;
 *  3. the live stream is optional: with no `EventSource` the subscription degrades to a no-op
 *     rather than breaking the page, and a malformed frame never replaces a good state.
 */
const SURFACE = {
  status: {
    state: 'operational' as const,
    label: 'سامانه فعال است',
    detail: 'اتصال برقرار است.',
    checkedAt: '2026-10-31T00:00:00.000Z',
  },
  session: { lifetimeHours: 9, rememberMeEnabled: true },
  security: {
    assurance: 'اتصال محلی روی HTTP و بدون رمزنگاری',
    transport: 'plain' as const,
    cipher: null,
    cipherBits: null,
  },
  providers: [{ id: 'ldap', label: 'LDAP', kind: 'directory' as const, enabled: false }],
  demo: { enabled: true, identity: 'admin@localhost', password: 'ChangeMe123!' },
  version: { suite: '1.0.0', api: 'v1' },
  recovery: {
    channels: ['email', 'sms'] as Array<'email' | 'sms'>,
    codeTtlMinutes: 10,
    resendCooldownSeconds: 60,
  },
};

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

/** A minimal EventSource stand-in: jsdom has none, and the stream's behaviour is what is asserted. */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  closed = false;
  private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data: string): void {
    this.listeners.get(type)?.forEach((listener) => listener({ data } as MessageEvent<string>));
  }

  get listenerCount(): number {
    return this.listeners.get('status')?.size ?? 0;
  }
}

describe('login-surface-api', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    jest.restoreAllMocks();
  });

  it('builds its URLs from the platform API base', () => {
    expect(loginSurfaceUrl('/login-surface')).toBe(`${API_ENDPOINT}/login-surface`);
  });

  describe('fetchLoginSurface', () => {
    it('reads the surface anonymously and accepts a bare body', async () => {
      const fetchMock = jest.fn().mockResolvedValue(jsonResponse(SURFACE));
      global.fetch = fetchMock;

      await expect(fetchLoginSurface()).resolves.toMatchObject({
        status: { state: 'operational' },
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${API_ENDPOINT}/login-surface`);
      // A login page must never attach a stale session's token to its own bootstrap read.
      expect((init as RequestInit).headers).not.toHaveProperty('Authorization');
      expect((init as RequestInit).credentials).toBe('same-origin');
    });

    it('unwraps the platform\u2019s success envelope', async () => {
      global.fetch = jest
        .fn()
        .mockResolvedValue(jsonResponse({ success: true, data: SURFACE, meta: {} }));

      await expect(fetchLoginSurface()).resolves.toMatchObject({ session: { lifetimeHours: 9 } });
    });

    it('refuses a body that is not a surface, so the page cannot render half of one', async () => {
      global.fetch = jest.fn().mockResolvedValue(jsonResponse({ hello: 'world' }));

      await expect(fetchLoginSurface()).rejects.toThrow(/unexpected body/i);
    });

    it('throws on a non-OK answer, naming the status', async () => {
      global.fetch = jest.fn().mockResolvedValue(jsonResponse({}, false, 503));

      await expect(fetchLoginSurface()).rejects.toThrow(/503/);
    });
  });

  describe('subscribeLoginSurfaceStatus', () => {
    it('follows the server\u2019s own event name on the stream route', () => {
      global.EventSource = FakeEventSource as unknown as typeof EventSource;
      const onStatus = jest.fn();

      subscribeLoginSurfaceStatus(onStatus);

      const source = FakeEventSource.instances[0];
      expect(source.url).toBe(`${API_ENDPOINT}/login-surface/status/stream`);

      source.emit('status', JSON.stringify(SURFACE.status));
      expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'operational' }));
    });

    it('drops a malformed frame and keeps the last good state', () => {
      global.EventSource = FakeEventSource as unknown as typeof EventSource;
      const onStatus = jest.fn();
      subscribeLoginSurfaceStatus(onStatus);

      const source = FakeEventSource.instances[0];
      source.emit('status', 'not json at all');
      source.emit('status', JSON.stringify({ state: 'operational' })); // parsed, but no label

      expect(onStatus).not.toHaveBeenCalled();
    });

    it('stops listening and closes the connection when unsubscribed', () => {
      global.EventSource = FakeEventSource as unknown as typeof EventSource;
      const unsubscribe = subscribeLoginSurfaceStatus(jest.fn());

      const source = FakeEventSource.instances[0];
      unsubscribe();

      expect(source.listenerCount).toBe(0);
      expect(source.closed).toBe(true);
    });

    it('is a no-op when the environment has no EventSource', () => {
      // jsdom's default state: the page keeps the state it fetched and claims nothing live.
      global.EventSource = undefined as unknown as typeof EventSource;

      const unsubscribe = subscribeLoginSurfaceStatus(jest.fn());

      expect(FakeEventSource.instances).toHaveLength(0);
      expect(() => unsubscribe()).not.toThrow();
    });
  });

  describe('requestSsoAuthorization', () => {
    it('posts the provider id and returns the refusal as an ANSWER', async () => {
      const fetchMock = jest.fn().mockResolvedValue(
        jsonResponse({
          success: true,
          data: { provider: 'ldap', configured: false, reason: 'provider_not_configured' },
        })
      );
      global.fetch = fetchMock;

      await expect(requestSsoAuthorization('ldap')).resolves.toEqual({
        provider: 'ldap',
        configured: false,
        reason: 'provider_not_configured',
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${API_ENDPOINT}/auth/sso/ldap/authorize`);
      expect((init as RequestInit).method).toBe('POST');
    });

    it('returns the authorize URL when the provider IS configured', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        jsonResponse({
          provider: 'ldap',
          configured: true,
          authorizeUrl: 'https://ad.example.com/a',
        })
      );

      await expect(requestSsoAuthorization('ldap')).resolves.toMatchObject({
        configured: true,
        authorizeUrl: 'https://ad.example.com/a',
      });
    });

    it('throws only when the transport or the server failed', async () => {
      global.fetch = jest.fn().mockResolvedValue(jsonResponse({}, false, 500));

      await expect(requestSsoAuthorization('ldap')).rejects.toThrow(/500/);
    });
  });

  describe('the offline state', () => {
    it('is a state of ours, and says nothing it cannot know', () => {
      expect(LOGIN_SURFACE_UNREACHABLE_STATUS.state).toBe('unknown');
      expect(LOGIN_SURFACE_UNREACHABLE_STATUS.label).not.toContain('فعال');
      expect(LOGIN_SURFACE_UNREACHABLE_STATUS.checkedAt).toBeNull();
    });
  });
});
