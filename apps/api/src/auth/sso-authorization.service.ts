import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { SSO_PROVIDERS, findSsoProvider, resolveSsoAuthorizeUrl } from './sso-providers';

/**
 * THE ANSWER TO "where does pressing this provider's button send me?".
 *
 * It is a separate injectable rather than a method on `AuthService` for a narrow reason: this is
 * a CONFIGURATION read, and `AuthService`'s constructor is the login path's dependency list —
 * adding a configuration reader to it would put every one of that path's tests in the position
 * of supplying a value this feature alone needs.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: no OAuth/OIDC handshake, no `state` parameter, no
 * `redirect_uri`, no token exchange. Those belong to the identity provider's own contract, and a
 * half-implemented handshake that looks complete is worse than an honest "this deployment has not
 * configured the provider". The authorize URL is returned VERBATIM when an operator set one, and
 * a provider that has none is reported as such instead of producing a button that fails on click.
 */
export type SsoUnavailableReason = 'provider_not_configured';

export type SsoAuthorizationResult =
  | { provider: string; configured: true; authorizeUrl: string }
  | { provider: string; configured: false; reason: SsoUnavailableReason };

@Injectable()
export class SsoAuthorizationService {
  constructor(private readonly config: ConfigService) {}

  /**
   * The provider's authorization entry point, or a truthful refusal.
   *
   * An id that is not in the catalogue is a 404 rather than a refusal body: the id is part of the
   * URL, no surface renders an unknown one, and answering 200 for a provider that does not exist
   * would make a client bug look like a configuration problem.
   */
  resolve(providerId: string): SsoAuthorizationResult {
    const provider = findSsoProvider(providerId);
    if (!provider) {
      throw new NotFoundException({
        provider: providerId,
        configured: false,
        reason: 'unknown_provider',
        known: SSO_PROVIDERS.map((entry) => entry.id),
      });
    }

    const authorizeUrl = resolveSsoAuthorizeUrl(provider, (key) => this.config.get<string>(key));
    if (!authorizeUrl) {
      return { provider: provider.id, configured: false, reason: 'provider_not_configured' };
    }

    return { provider: provider.id, configured: true, authorizeUrl };
  }
}
