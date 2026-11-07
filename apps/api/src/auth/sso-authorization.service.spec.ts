import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SSO_PROVIDERS } from './sso-providers';
import { SsoAuthorizationService } from './sso-authorization.service';

/**
 * The SSO entry point's ONLY job is to answer truthfully about configuration.
 *
 * The failure this spec exists to prevent is the one the old page shipped: a button that LOOKS
 * like a working door and leads nowhere. So the claims are (a) a configured provider returns the
 * operator's URL untouched, (b) an unconfigured one says so instead of inventing a URL, and
 * (c) an id nobody offers is refused as unknown rather than as "not configured" — a client bug and
 * a configuration gap are different answers.
 */
function build(config: Record<string, string | undefined> = {}) {
  const configService = {
    get: jest.fn((key: string) => config[key]),
  } as unknown as ConfigService;

  return new SsoAuthorizationService(configService);
}

describe('SsoAuthorizationService', () => {
  it('returns the operator\u2019s authorize URL verbatim', () => {
    const service = build({
      SSO_LDAP_AUTHORIZE_URL: 'https://ad.example.com/adfs/oauth2/authorize',
    });

    expect(service.resolve('ldap')).toEqual({
      provider: 'ldap',
      configured: true,
      authorizeUrl: 'https://ad.example.com/adfs/oauth2/authorize',
    });
  });

  it('trims padding but adds nothing to the URL', () => {
    // No `state`, no `redirect_uri`, no client id: the identity provider owns that contract, and a
    // second authority over it would diverge silently.
    const service = build({ SSO_GOV_AUTHORIZE_URL: '  https://sso.gov.example.ir/authorize  ' });

    expect(service.resolve('gov-sso')).toEqual({
      provider: 'gov-sso',
      configured: true,
      authorizeUrl: 'https://sso.gov.example.ir/authorize',
    });
  });

  it('reports a known provider as not configured rather than inventing a URL', () => {
    const service = build();

    expect(service.resolve('ldap')).toEqual({
      provider: 'ldap',
      configured: false,
      reason: 'provider_not_configured',
    });
  });

  it('treats a blank value as not configured', () => {
    const service = build({ SSO_LDAP_AUTHORIZE_URL: '   ' });

    expect(service.resolve('ldap')).toMatchObject({ configured: false });
  });

  it('refuses an unknown provider as a 404, listing what this platform offers', () => {
    const service = build();

    try {
      service.resolve('kerberos');
      throw new Error('expected a refusal');
    } catch (err) {
      expect(err).toBeInstanceOf(NotFoundException);
      expect((err as NotFoundException).getResponse()).toMatchObject({
        provider: 'kerberos',
        reason: 'unknown_provider',
        known: SSO_PROVIDERS.map((provider) => provider.id),
      });
    }
  });

  it('covers every provider the sign-in surface can render', () => {
    const service = build();

    // The surface renders one button per catalogued provider, so a provider the auth path cannot
    // resolve would be a button that always fails.
    for (const provider of SSO_PROVIDERS) {
      expect(() => service.resolve(provider.id)).not.toThrow();
    }
  });
});
