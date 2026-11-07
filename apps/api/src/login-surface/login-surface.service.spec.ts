import { ConfigService } from '@nestjs/config';
import { take } from 'rxjs/operators';

import { PrismaService } from '../database/prisma.service';
import {
  REMEMBER_ME_SUPPORTED,
  SESSION_LIFETIME_HOURS,
  resolveRememberMeFlag,
} from '../auth/session-lifetime';
import { SSO_PROVIDERS } from '../auth/sso-providers';
import { LOGIN_SURFACE_API_VERSION } from './login-surface.contract';
import {
  LOGIN_SURFACE_PROBE_TIMEOUT_MS,
  LOGIN_SURFACE_STATUS_CACHE_MS,
  LoginSurfaceService,
  parseDeclaredFlag,
} from './login-surface.service';

/**
 * The service is the only part of this feature that touches anything — the core database and the
 * configuration — so every claim here is about WHAT IT MEASURED versus what it was told:
 *
 *  1. the state comes from a real ping the service actually issued;
 *  2. a wedged database produces "degraded" within the probe timeout, never a hanging request;
 *  3. the public endpoint cannot be turned into a load generator against its own database;
 *  4. a declared maintenance window is a DECLARATION and is not confused with a measurement;
 *  5. the demo credential exists only outside production, and only when an operator configured one.
 */
function build(config: Record<string, string | undefined> = {}, probe?: jest.Mock) {
  const prisma = {
    $queryRaw: probe ?? jest.fn().mockResolvedValue([{ '?column?': 1 }]),
  } as unknown as PrismaService;

  const configService = {
    get: jest.fn((key: string) => config[key]),
  } as unknown as ConfigService;

  return { service: new LoginSurfaceService(prisma, configService), prisma, configService };
}

const PLAIN = { secure: false, forwardedProto: 'http' } as const;

describe('LoginSurfaceService', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('measured state', () => {
    it('reports operational when the core database answers', async () => {
      const { service } = build();

      await expect(service.getStatus()).resolves.toMatchObject({
        state: 'operational',
        label: 'سامانه فعال است',
      });
    });

    it('issues a real query against the core database', async () => {
      const probe = jest.fn().mockResolvedValue([]);
      const { service } = build({}, probe);

      await service.getStatus();

      expect(probe).toHaveBeenCalledTimes(1);
    });

    it('reports degraded — not a thrown error — when the probe fails', async () => {
      const { service } = build({}, jest.fn().mockRejectedValue(new Error('ECONNREFUSED')));

      await expect(service.getStatus()).resolves.toMatchObject({ state: 'degraded' });
    });

    it('reports degraded when the database does not answer within the probe timeout', async () => {
      jest.useFakeTimers();
      const { service } = build(
        {},
        jest.fn(() => new Promise(() => undefined))
      );

      const pending = service.getStatus();
      await jest.advanceTimersByTimeAsync(LOGIN_SURFACE_PROBE_TIMEOUT_MS);

      await expect(pending).resolves.toMatchObject({ state: 'degraded' });
    });

    it('reuses the measurement inside the cache window, so many open pages cost one ping', async () => {
      const probe = jest.fn().mockResolvedValue([]);
      const { service } = build({}, probe);

      await service.getStatus();
      await service.getStatus();
      await service.getStatus();

      expect(probe).toHaveBeenCalledTimes(1);
    });

    it('measures again once the cache window has passed', async () => {
      jest.useFakeTimers();
      const probe = jest.fn().mockResolvedValue([]);
      const { service } = build({}, probe);

      await service.getStatus();
      jest.setSystemTime(Date.now() + LOGIN_SURFACE_STATUS_CACHE_MS + 1);
      await service.getStatus();

      expect(probe).toHaveBeenCalledTimes(2);
    });

    it('treats a DECLARED maintenance window as the state, without probing', async () => {
      const probe = jest.fn().mockResolvedValue([]);
      const { service } = build({ MAINTENANCE_MODE: 'true' }, probe);

      await expect(service.getStatus()).resolves.toMatchObject({ state: 'maintenance' });
      expect(probe).not.toHaveBeenCalled();
    });
  });

  describe('parseDeclaredFlag', () => {
    it.each(['true', 'TRUE', ' 1 ', 'yes', 'on'])('declares the flag for %p', (raw) => {
      expect(parseDeclaredFlag(raw)).toBe(true);
    });

    it.each(['false', '0', 'no', 'off', '', undefined, null])(
      'does not declare the flag for %p',
      (raw) => {
        // `Boolean('false')` is true, which is exactly the bug this parser exists to prevent.
        expect(parseDeclaredFlag(raw)).toBe(false);
      }
    );
  });

  describe('resolveRememberMeFlag', () => {
    it.each([true, 'true', 'TRUE', '1', 1, 'yes', ' on '])('treats %p as consent', (raw) =>
      expect(resolveRememberMeFlag(raw)).toBe(true)
    );

    it.each([false, 'false', '0', 0, '', undefined, null, {}])('treats %p as no consent', (raw) =>
      expect(resolveRememberMeFlag(raw)).toBe(false)
    );
  });

  describe('the surface payload', () => {
    it('states the platform\u2019s own session lifetime and remember-me support', async () => {
      const { service } = build();

      const view = await service.getSurface(PLAIN);

      // Read from the constants the auth path ENFORCES, so the page cannot state a lifetime the
      // server does not honour.
      expect(view.session).toEqual({
        lifetimeHours: SESSION_LIFETIME_HOURS,
        rememberMeEnabled: REMEMBER_ME_SUPPORTED,
      });
    });

    it('offers every catalogued provider and reports which ones this deployment configured', async () => {
      const { service } = build({ SSO_LDAP_AUTHORIZE_URL: 'https://ad.example.com/auth' });

      const view = await service.getSurface(PLAIN);

      expect(view.providers.map((provider) => provider.id)).toEqual(
        SSO_PROVIDERS.map((provider) => provider.id)
      );
      expect(view.providers.find((provider) => provider.id === 'ldap')?.enabled).toBe(true);
      expect(view.providers.find((provider) => provider.id === 'gov-sso')?.enabled).toBe(false);
    });

    it('reports the deployed suite version and the API version segment', async () => {
      const { service } = build({ APP_VERSION: '1.0.0' });

      await expect(service.getSurface(PLAIN)).resolves.toMatchObject({
        version: { suite: '1.0.0', api: LOGIN_SURFACE_API_VERSION },
      });
    });

    it('falls back to the package version when APP_VERSION is absent', async () => {
      const { service } = build();

      await expect(service.getSurface(PLAIN)).resolves.toMatchObject({
        version: { suite: '1.0.0' },
      });
    });

    it('composes the assurance sentence from the transport evidence it was handed', async () => {
      const { service } = build();

      const tls = await service.getSurface({
        secure: true,
        cipherName: 'TLS_AES_256_GCM_SHA384',
      });

      expect(tls.security).toMatchObject({ transport: 'tls', cipherBits: 256 });
      expect(tls.security.assurance).toContain('۲۵۶ بیتی');
    });
  });

  describe('the demo account', () => {
    const configured = {
      NODE_ENV: 'development',
      DEMO_ACCOUNT_EMAIL: '  admin@localhost  ',
      DEMO_ACCOUNT_PASSWORD: ' ChangeMe123! ',
    };

    it('is offered outside production when an operator configured one', async () => {
      const { service } = build(configured);

      const view = await service.getSurface(PLAIN);

      // The identity is trimmed (an address with padding is a typo), the password is NOT: a
      // deliberate leading or trailing space in a credential is part of it.
      expect(view.demo).toEqual({
        enabled: true,
        identity: 'admin@localhost',
        password: ' ChangeMe123! ',
      });
    });

    it('is absent in production, whatever the environment contains', async () => {
      const { service } = build({ ...configured, NODE_ENV: 'production' });

      await expect(service.getSurface(PLAIN)).resolves.toMatchObject({
        demo: { enabled: false, identity: null, password: null },
      });
    });

    it('is absent when only half of it is configured', async () => {
      const { service } = build({ NODE_ENV: 'development', DEMO_ACCOUNT_EMAIL: 'admin@localhost' });

      await expect(service.getSurface(PLAIN)).resolves.toMatchObject({
        demo: { enabled: false },
      });
    });
  });

  describe('the status stream', () => {
    it('states the state immediately on connect, so the badge is never empty', async () => {
      const { service } = build();

      const frames: unknown[] = [];
      await new Promise<void>((resolve) => {
        service
          .streamStatus()
          .pipe(take(1))
          .subscribe({
            next: (frame) => frames.push(frame),
            complete: () => resolve(),
          });
      });

      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ type: 'status' });
      expect((frames[0] as { data: { state: string } }).data.state).toBe('operational');
    });

    it('re-states the state on every heartbeat', async () => {
      jest.useFakeTimers();
      const { service } = build();
      const frames: unknown[] = [];

      const subscription = service.streamStatus().subscribe((frame) => frames.push(frame));
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(30_000);
      subscription.unsubscribe();

      expect(frames.length).toBeGreaterThan(1);
    });
  });
});
