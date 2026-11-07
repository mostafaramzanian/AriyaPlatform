/**
 * The enterprise identity providers a sign-in surface may offer, and the ONE place their
 * ids, labels and configuration keys are declared.
 *
 * WHY THIS IS A LEAF MODULE. Two surfaces need the same list: the auth controller, which
 * answers "where does this provider send me?", and the public login surface, which has to
 * render a button per provider. If each held its own copy, a fifth provider — or a renamed
 * env key — would exist in one and not the other, and the page would offer a door the
 * server cannot open. A module with no imports cannot create a cycle, so both sides import
 * it directly instead of one owning it.
 *
 * WHAT `envKey` MEANS: the provider is ENABLED exactly when its authorize URL is
 * configured. There is no separate "enable" flag to disagree with it — an IdP that has no
 * URL is an IdP this deployment cannot federate with, and saying otherwise would only
 * produce a button that fails on click.
 */

export interface SsoProviderDefinition {
  /** Stable wire id; it appears in URLs, so it is never localized. */
  readonly id: string;
  /** Operator-facing label, in the language of the sign-in surface. */
  readonly label: string;
  /**
   * `directory` = an on-premise directory (LDAP/AD), `federation` = a hosted identity
   * federation. The distinction is presentation-only: it selects the icon and the accent.
   */
  readonly kind: 'directory' | 'federation';
  /** The environment variable whose presence enables this provider. */
  readonly envKey: string;
}

export const SSO_PROVIDERS: readonly SsoProviderDefinition[] = [
  {
    id: 'ldap',
    label: 'Active Directory / LDAP',
    kind: 'directory',
    envKey: 'SSO_LDAP_AUTHORIZE_URL',
  },
  {
    id: 'gov-sso',
    label: 'شناسه یکپارچه دولت (SSO)',
    kind: 'federation',
    envKey: 'SSO_GOV_AUTHORIZE_URL',
  },
] as const;

export function findSsoProvider(id: string): SsoProviderDefinition | null {
  return SSO_PROVIDERS.find((provider) => provider.id === id) ?? null;
}

/**
 * The authorize URL for a provider, or `null` when this deployment has not configured one.
 *
 * The value is returned VERBATIM: it points at the identity provider, which owns its own
 * query contract (`client_id`, `redirect_uri`, `state`, …). Appending parameters here would
 * make this platform a second, silently divergent authority over that contract.
 */
export function resolveSsoAuthorizeUrl(
  provider: SsoProviderDefinition,
  readEnv: (key: string) => string | undefined
): string | null {
  const raw = readEnv(provider.envKey);
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value.length > 0 ? value : null;
}
