import {
  LOGIN_SURFACE_API_VERSION,
  buildLoginSurface,
  buildRecoveryView,
  buildStatusView,
  cipherBitsFromName,
  describeAssurance,
  describeStatus,
  describeTransport,
  toPersianNumerals,
} from './login-surface.contract';

/**
 * The sign-in surface's COPY and its ARITHMETIC, with no Nest, no database and no socket.
 *
 * WHY THESE CLAIMS AND NOT "it returns an object": the page these builders feed makes three
 * statements to a visitor — what state the platform is in, how long their session lasts, and what
 * the connection is. Every assertion below pins one of those statements to its evidence, because
 * a sign-in page that is confidently wrong about any of them is worse than a page that says
 * nothing.
 */
describe('login-surface contract', () => {
  describe('describeStatus', () => {
    it('states the platform is up, in the sign-in surface\u2019s copy', () => {
      expect(describeStatus('operational').label).toBe('سامانه فعال است');
    });

    it('does not claim health when the database did not answer', () => {
      const degraded = describeStatus('degraded');

      expect(degraded.label).not.toBe('سامانه فعال است');
      // No instruction is given: the refusal, if there is one, belongs to the form's own error
      // slot, and the badge owes the operator an account of the platform, not a task list.
      expect(degraded.detail).toContain('پاسخ نمی');
    });

    it('has distinct copy for a declared maintenance window', () => {
      const maintenance = describeStatus('maintenance');

      expect(maintenance.label).toBe('سامانه در حال به\u200cروزرسانی');
      expect(maintenance.label).not.toBe(describeStatus('degraded').label);
    });
  });

  describe('buildStatusView', () => {
    it('carries the measurement time it was given, not its own clock', () => {
      const checkedAt = '2026-10-31T00:00:00.000Z';

      expect(buildStatusView('operational', checkedAt)).toEqual({
        state: 'operational',
        label: 'سامانه فعال است',
        detail: expect.any(String),
        checkedAt,
      });
    });
  });

  describe('toPersianNumerals', () => {
    it('renders Latin digits as Persian ones, for sentences only', () => {
      expect(toPersianNumerals(256)).toBe('۲۵۶');
      expect(toPersianNumerals('SSL 256')).toBe('SSL ۲۵۶');
    });
  });

  describe('cipherBitsFromName', () => {
    it.each([
      ['TLS_AES_256_GCM_SHA384', 256],
      ['ECDHE-RSA-AES128-GCM-SHA256', 128],
      ['ECDHE-ECDSA-AES256-GCM-SHA384', 256],
      ['AES192-SHA', 192],
      ['TLS_CHACHA20_POLY1305_SHA256', 256],
    ])('reads the key size out of %s', (name, expected) => {
      expect(cipherBitsFromName(name)).toBe(expected);
    });

    it('reports nothing rather than guessing at an unrecognised or absent cipher', () => {
      expect(cipherBitsFromName('TLS_FOO_BAR')).toBeNull();
      expect(cipherBitsFromName(null)).toBeNull();
      expect(cipherBitsFromName(undefined)).toBeNull();
      expect(cipherBitsFromName('')).toBeNull();
    });
  });

  describe('describeTransport', () => {
    it('reports TLS when this process owns the TLS socket', () => {
      expect(describeTransport({ secure: true, cipherName: 'TLS_AES_256_GCM_SHA384' })).toEqual({
        transport: 'tls',
        cipher: 'TLS_AES_256_GCM_SHA384',
        cipherBits: 256,
      });
    });

    it('honours a proxy that terminated TLS in front of this process', () => {
      // This is the deployment that made the old fixed claim wrong: the socket here is plain HTTP
      // even though the visitor's hop is encrypted.
      expect(describeTransport({ secure: false, forwardedProto: 'https' }).transport).toBe('tls');
      expect(describeTransport({ secure: false, forwardedProto: 'HTTPS, http' }).transport).toBe(
        'tls'
      );
      expect(describeTransport({ secure: false, forwardedProto: 'https' }).cipherBits).toBeNull();
    });

    it('reports a plain hop as plain, with no cipher', () => {
      expect(describeTransport({ secure: false, forwardedProto: 'http' })).toEqual({
        transport: 'plain',
        cipher: null,
        cipherBits: null,
      });
      expect(describeTransport({ secure: false }).transport).toBe('plain');
    });
  });

  describe('describeAssurance', () => {
    const tls256 = {
      transport: 'tls',
      cipher: 'TLS_AES_256_GCM_SHA384',
      cipherBits: 256,
    } as const;

    it('composes the assurance sentence from a measured 256-bit TLS hop', () => {
      expect(describeAssurance(tls256)).toBe(
        'پروتکل رمزنگاری امن SSL ۲۵۶ بیتی | منطبق با الزامات افتا و استانداردهای امنیت سازمانی'
      );
    });

    it('omits the key size when the cipher does not state one', () => {
      const sentence = describeAssurance({ transport: 'tls', cipher: null, cipherBits: null });

      expect(sentence).toContain('SSL');
      expect(sentence).not.toContain('بیتی');
    });

    it('never claims encryption on an unencrypted hop', () => {
      const sentence = describeAssurance({ transport: 'plain', cipher: null, cipherBits: null });

      expect(sentence).not.toContain('۲۵۶');
      expect(sentence).toContain('بدون رمزنگاری');
    });

    it('lets an operator state their own regime, and uses it verbatim', () => {
      expect(describeAssurance(tls256, '  مطابق با سیاست امنیتی سازمان  ')).toBe(
        'مطابق با سیاست امنیتی سازمان'
      );
    });
  });

  describe('buildLoginSurface', () => {
    it('assembles one payload whose every field is traceable to an input', () => {
      const view = buildLoginSurface({
        state: 'operational',
        checkedAt: '2026-10-31T00:00:00.000Z',
        sessionLifetimeHours: 9,
        rememberMeEnabled: true,
        transport: { transport: 'plain', cipher: null, cipherBits: null },
        providers: [{ id: 'ldap', label: 'LDAP', kind: 'directory', enabled: false }],
        demo: { enabled: true, identity: 'admin@localhost', password: 'secret' },
        suiteVersion: '1.0.0',
        recovery: buildRecoveryView({
          smsAvailable: true,
          codeTtlMinutes: 10,
          resendCooldownSeconds: 60,
        }),
      });

      expect(view.status.state).toBe('operational');
      expect(view.status.checkedAt).toBe('2026-10-31T00:00:00.000Z');
      expect(view.session).toEqual({ lifetimeHours: 9, rememberMeEnabled: true });
      expect(view.providers).toHaveLength(1);
      expect(view.demo).toEqual({ enabled: true, identity: 'admin@localhost', password: 'secret' });
      expect(view.version).toEqual({ suite: '1.0.0', api: LOGIN_SURFACE_API_VERSION });
      expect(view.security.assurance).toContain('بدون رمزنگاری');
      expect(view.recovery).toEqual({
        channels: ['email', 'sms'],
        codeTtlMinutes: 10,
        resendCooldownSeconds: 60,
      });
    });
  });

  describe('buildRecoveryView', () => {
    it('offers email alone on a deployment with no SMS gateway', () => {
      // The channel list is what the recovery card renders as tabs, so a deployment that cannot
      // deliver a text must not be able to draw one.
      expect(
        buildRecoveryView({ smsAvailable: false, codeTtlMinutes: 10, resendCooldownSeconds: 60 })
          .channels
      ).toEqual(['email']);
    });

    it('offers both channels in the design’s own order when the deployment can deliver texts', () => {
      expect(
        buildRecoveryView({ smsAvailable: true, codeTtlMinutes: 10, resendCooldownSeconds: 60 })
          .channels
      ).toEqual(['email', 'sms']);
    });

    it('carries the reset flow’s own numbers rather than the screen typing its own', () => {
      const view = buildRecoveryView({
        smsAvailable: false,
        codeTtlMinutes: 7,
        resendCooldownSeconds: 45,
      });

      expect(view.codeTtlMinutes).toBe(7);
      expect(view.resendCooldownSeconds).toBe(45);
    });
  });
});
