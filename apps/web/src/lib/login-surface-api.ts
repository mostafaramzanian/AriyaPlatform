import { API_ENDPOINT } from './constants';

/**
 * THE PUBLIC SIGN-IN SURFACE'S CLIENT.
 *
 * Mirrors the API's contract (`apps/api/src/login-surface/login-surface.contract.ts`) the way the
 * platform's other `*-api.ts` modules do: hand-written types, one place that knows the path.
 *
 * WHAT IT REPLACES. The sign-in page used to hold its own copy of the facts this returns — a
 * session lifetime, an SSL claim, demo credentials compiled into the bundle, and a status badge
 * that was a `<span>` with a green dot. Now the page renders answers.
 *
 * THE `unknown` STATE IS OURS, NOT THE SERVER'S. The API never claims it; this client reports it
 * when the API did not answer at all, and it is a DIFFERENT sentence from "degraded": one means
 * the platform told us it is in trouble, the other means nobody told us anything.
 */

export type LoginSurfaceServiceState = 'operational' | 'degraded' | 'maintenance';

/** What this client can know, including the state no server ever reports. */
export type LoginSurfaceKnownState = LoginSurfaceServiceState | 'unknown';

export interface LoginSurfaceStatus {
  state: LoginSurfaceKnownState;
  label: string;
  detail: string;
  /** When the state was measured server-side; absent in the client's own offline view. */
  checkedAt: string | null;
}

export interface LoginSurfaceSession {
  lifetimeHours: number;
  rememberMeEnabled: boolean;
}

export interface LoginSurfaceSecurity {
  assurance: string;
  transport: 'tls' | 'plain';
  cipher: string | null;
  cipherBits: number | null;
}

export interface LoginSurfaceProvider {
  id: string;
  label: string;
  kind: 'directory' | 'federation';
  enabled: boolean;
}

export interface LoginSurfaceDemo {
  enabled: boolean;
  identity: string | null;
  password: string | null;
}

export interface LoginSurfaceVersion {
  suite: string;
  api: string;
}

/**
 * The mailboxes a password-reset code can be sent to, as the PLATFORM reports them.
 *
 * `channels` is the recovery card's tab list, not a hint: a deployment with no SMS gateway publishes
 * `['email']`, and the card then draws no SMS tab at all rather than a tab that would never deliver
 * anything. The two numbers are the reset flow's own — the code's lifetime and the per-account
 * cooldown between two sends — so the screen's sentence and its resend timer cannot drift from what
 * the server actually enforces.
 */
export type RecoveryChannel = 'email' | 'sms';

export interface LoginSurfaceRecovery {
  channels: RecoveryChannel[];
  codeTtlMinutes: number;
  resendCooldownSeconds: number;
}

export interface LoginSurface {
  status: Omit<LoginSurfaceStatus, 'state'> & { state: LoginSurfaceServiceState };
  session: LoginSurfaceSession;
  security: LoginSurfaceSecurity;
  providers: LoginSurfaceProvider[];
  demo: LoginSurfaceDemo;
  version: LoginSurfaceVersion;
  recovery: LoginSurfaceRecovery;
}

/** The API path this client owns, so the page never spells it out. */
export const LOGIN_SURFACE_PATH = '/login-surface';
/** The server-sent stream that keeps the badge live. */
export const LOGIN_SURFACE_STATUS_STREAM_PATH = '/login-surface/status/stream';

/**
 * What we say when the platform did not answer, and why it is not "سامانه فعال است".
 *
 * A sign-in page that shows a green "the system is up" while its own API is unreachable is the
 * exact failure this redesign exists to remove: the badge must be evidence, not decoration. The
 * copy is neutral, it names no cause it cannot know, and it does not tell the visitor to do
 * anything — the form below still accepts an attempt, and that attempt's own result is the better
 * teacher.
 */
export const LOGIN_SURFACE_UNREACHABLE_STATUS: LoginSurfaceStatus = {
  state: 'unknown',
  label: 'وضعیت سامانه نامعلوم',
  detail: 'ارتباط با سرور برقرار نشد؛ وضعیت سامانه در این لحظه قابل اعلام نیست.',
  checkedAt: null,
};

/** The single place the paths above are turned into URLs. */
export function loginSurfaceUrl(path: string): string {
  return `${API_ENDPOINT}${path}`;
}

/**
 * The page's bootstrap read.
 *
 * Public and unauthenticated: no Authorization header is attached, and none should be — a stale
 * token in storage must not change what a login page renders.
 */
export async function fetchLoginSurface(signal?: AbortSignal): Promise<LoginSurface> {
  const response = await fetch(loginSurfaceUrl(LOGIN_SURFACE_PATH), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    signal,
  });

  if (!response.ok) {
    throw new Error(`Login surface unavailable (HTTP ${response.status})`);
  }

  const body = await response.json().catch(() => null);
  const payload = (body && body.data) ?? body;
  if (!payload || typeof payload !== 'object' || !('status' in payload)) {
    throw new Error('Login surface answered with an unexpected body');
  }

  return payload as LoginSurface;
}

/** The server's frame name on the status stream. */
export const LOGIN_SURFACE_STATUS_EVENT = 'status';

/**
 * Follow the platform's state while the page is open.
 *
 * WHY A STREAM AND NOT A POLL: the badge answers "can I sign in right now?". A poll would answer
 * that question at fixed, arbitrary moments — and every open sign-in screen in an office would
 * produce its own timer against the API. The server pushes; this client listens.
 *
 * A MISSING `EventSource` IS NOT AN ERROR. jsdom does not implement it, an old browser may not
 * either, and the page is perfectly usable with the state it fetched: the last known answer stays
 * on screen, and nothing claims to be live. So the subscription degrades to a no-op unsubscribe
 * instead of throwing during render.
 */
export function subscribeLoginSurfaceStatus(
  onStatus: (status: LoginSurfaceStatus) => void
): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;

  const source = new EventSource(loginSurfaceUrl(LOGIN_SURFACE_STATUS_STREAM_PATH));

  const handler = (event: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(event.data) as LoginSurfaceStatus;
      // Guard the shape, not just the parse: a frame without a label would blank the badge.
      if (parsed && typeof parsed.label === 'string' && typeof parsed.state === 'string') {
        onStatus(parsed);
      }
    } catch {
      // A malformed frame is dropped and the last good state stays — a broken sentence is worse
      // than an older one.
    }
  };

  source.addEventListener(LOGIN_SURFACE_STATUS_EVENT, handler as EventListener);

  return () => {
    source.removeEventListener(LOGIN_SURFACE_STATUS_EVENT, handler as EventListener);
    source.close();
  };
}

/** The SSO entry point's answer: a URL to go to, or a truthful refusal. */
export interface SsoAuthorizeResponse {
  provider: string;
  configured: boolean;
  authorizeUrl?: string;
  reason?: string;
}

/**
 * Ask where an enterprise provider's button should send the browser.
 *
 * NOT CALLED BY THE SIGN-IN PAGE ANY MORE: the provider strip was removed from it by operator
 * decision. It stays because it is the transport for `POST /auth/sso/:provider/authorize`, which the
 * API still serves and still tests — deleting the only client would make that endpoint unreachable
 * rather than unused, and restoring the buttons then means writing a component, not an integration.
 *
 * The refusal is RETURNED, not thrown: "this deployment has not configured the provider" is an
 * answer the visitor should read on the page, not a failure to swallow. Only a transport or
 * server failure throws.
 */
export async function requestSsoAuthorization(providerId: string): Promise<SsoAuthorizeResponse> {
  const response = await fetch(
    loginSurfaceUrl(`/auth/sso/${encodeURIComponent(providerId)}/authorize`),
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    }
  );

  if (!response.ok) {
    throw new Error(`SSO provider request failed (HTTP ${response.status})`);
  }

  const body = await response.json().catch(() => null);
  const payload = (body && body.data) ?? body;
  return (payload ?? { provider: providerId, configured: false }) as SsoAuthorizeResponse;
}
