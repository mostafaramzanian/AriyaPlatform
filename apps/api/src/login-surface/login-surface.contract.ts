/**
 * THE PUBLIC SIGN-IN SURFACE'S CONTRACT.
 *
 * The sign-in page used to be entirely static copy: a session lifetime typed into the
 * markup, demo credentials compiled into the browser bundle, a service-status badge with no
 * service behind it. This contract is what makes those values FACTS: the page asks the
 * platform what is true and renders the answer.
 *
 * Every builder in this file is PURE — it takes primitives and returns the payload — so the
 * wording and the arithmetic are testable without a Nest application, a database or a socket.
 * The service layer is then only allowed to gather inputs.
 */

/**
 * The states the platform can report about itself.
 *
 * `operational` and `degraded` are MEASURED (see `LoginSurfaceService`: the sign-in path's
 * own dependency is pinged). `maintenance` is DECLARED by an operator through
 * `MAINTENANCE_MODE`, because a scheduled window is a decision, not something a probe can
 * discover.
 *
 * There is deliberately no `unknown` member: the platform never claims that about itself.
 * The web client has its own vocabulary for "the platform did not answer", which is a
 * different sentence and belongs to the side that observed it.
 */
export type LoginSurfaceServiceState = 'operational' | 'degraded' | 'maintenance';

export interface LoginSurfaceStatusView {
  state: LoginSurfaceServiceState;
  /** The badge's text, in the sign-in surface's language. */
  label: string;
  /** One sentence of detail, for the badge's tooltip. */
  detail: string;
  /** When the state was MEASURED (ISO 8601, UTC). */
  checkedAt: string;
}

export interface LoginSurfaceSessionView {
  /** Hours a session lives, read from the auth service's own lifetime. */
  lifetimeHours: number;
  /** Whether the platform honours "keep me signed in on this device". */
  rememberMeEnabled: boolean;
}

/**
 * The mailboxes a password-reset code can be sent to.
 *
 * `email` is the channel every deployment has. `sms` exists only where an SMS gateway is configured
 * (`smsGatewayConfigured`), which is why it is published as a CHANNEL LIST rather than as a boolean
 * the screen has to interpret: the recovery card renders exactly the tabs this array names, so a
 * deployment without a gateway cannot show a tab that would never deliver anything.
 */
export type RecoveryChannel = 'email' | 'sms';

export interface LoginSurfaceRecoveryView {
  /** The channels THIS deployment can actually deliver on, in the order the screen offers them. */
  channels: RecoveryChannel[];
  /** The server's own code lifetime, so the screen cannot promise a window the code does not have. */
  codeTtlMinutes: number;
  /** The server's own per-account cooldown between two issues, counted by the form's own timer. */
  resendCooldownSeconds: number;
}

/**
 * The recovery surface, composed from the deployment's capability and the AUTH SERVICE'S OWN
 * constants.
 *
 * WHY THE NUMBERS TRAVEL. The approved recovery screen states «اعتبار ۱۰ دقیقه» and offers a resend.
 * Both are the reset flow's facts — `PASSWORD_RESET_CODE_TTL_MINUTES` and
 * `PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS` — and a screen that typed its own copy of them would go
 * quietly wrong the day either changes. Publishing them means the page's sentence and the code's
 * lifetime are the same number, and the form's resend timer cannot promise a retry the server would
 * ignore.
 */
export function buildRecoveryView(input: {
  smsAvailable: boolean;
  codeTtlMinutes: number;
  resendCooldownSeconds: number;
}): LoginSurfaceRecoveryView {
  return {
    channels: input.smsAvailable ? ['email', 'sms'] : ['email'],
    codeTtlMinutes: input.codeTtlMinutes,
    resendCooldownSeconds: input.resendCooldownSeconds,
  };
}

export interface LoginSurfaceSecurityView {
  /** The assurance sentence rendered under the card. */
  assurance: string;
  transport: 'tls' | 'plain';
  /** The negotiated cipher's name, or `null` when the hop is not encrypted. */
  cipher: string | null;
  /** Key size in bits, derived from the cipher name; `null` when not encrypted. */
  cipherBits: number | null;
}

export interface LoginSurfaceProviderView {
  id: string;
  label: string;
  kind: 'directory' | 'federation';
  /** True when an authorize URL is configured for it. */
  enabled: boolean;
}

export interface LoginSurfaceDemoView {
  /**
   * Non-production ONLY. A demo credential is a development affordance; publishing one in
   * production would be a published password.
   */
  enabled: boolean;
  identity: string | null;
  password: string | null;
}

export interface LoginSurfaceVersionView {
  /** The deployed suite version (`APP_VERSION`). */
  suite: string;
  /** The HTTP API version segment this surface answered on. */
  api: string;
}

export interface LoginSurfaceView {
  status: LoginSurfaceStatusView;
  session: LoginSurfaceSessionView;
  security: LoginSurfaceSecurityView;
  providers: LoginSurfaceProviderView[];
  demo: LoginSurfaceDemoView;
  version: LoginSurfaceVersionView;
  /**
   * Which password-recovery channels this deployment can deliver on, and the flow's own two numbers.
   *
   * It is part of the SIGN-IN surface, not a recovery endpoint of its own, because the recovery page
   * is a page a visitor reaches without a session — the same visitor, and the same bootstrap read,
   * that the sign-in page already performs.
   */
  recovery: LoginSurfaceRecoveryView;
}

/** Route segments, declared once so the controller and its specs cannot disagree. */
export const LOGIN_SURFACE_ROUTE = 'login-surface';
export const LOGIN_SURFACE_STATUS_STREAM_ROUTE = 'login-surface/status/stream';
/** The API version segment the web client appends to its base URL. */
export const LOGIN_SURFACE_API_VERSION = 'v1';
/** How often an open status stream re-states the platform's state (milliseconds). */
export const LOGIN_SURFACE_STREAM_HEARTBEAT_MS = 15_000;

const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

/**
 * Latin → Persian numerals, for SERVER-SIDE COPY only.
 *
 * This does not contradict the platform's rule that the wire carries Latin digits and the UI
 * converts at render time (`apps/web/src/lib/digits.ts`): what is built here is a SENTENCE,
 * not a number the client formats. The numbers that ARE data (the session lifetime, the
 * cipher's key size) travel as numbers in this payload and are converted by the client.
 */
export function toPersianNumerals(value: string | number): string {
  return String(value).replace(/\d/g, (digit) => PERSIAN_DIGITS[Number(digit)]);
}

/**
 * The badge's copy per state, in one table.
 *
 * `degraded` deliberately does not say "error", and the copy instructs nobody to do
 * anything: a sign-in page that cannot reach its database still ACCEPTS the form, and the
 * refusal (if any) belongs to the form's own error slot. What the badge owes the operator is
 * an honest account of what the platform knows about itself.
 */
export function describeStatus(state: LoginSurfaceServiceState): {
  label: string;
  detail: string;
} {
  switch (state) {
    case 'operational':
      return {
        label: 'سامانه فعال است',
        detail: 'اتصال پایگاه داده اصلی برقرار است و ورود به سامانه انجام می‌شود.',
      };
    case 'degraded':
      return {
        label: 'سامانه با اختلال',
        detail:
          'پایگاه داده اصلی پاسخ نمی‌دهد؛ ورود ممکن است انجام نشود. وضعیت پس از رفع اختلال خودکار به‌روز می‌شود.',
      };
    case 'maintenance':
      return {
        label: 'سامانه در حال به‌روزرسانی',
        detail: 'پنجره به‌روزرسانی اعلام‌شده در جریان است؛ دسترسی پس از پایان آن باز می‌شود.',
      };
  }
}

export function buildStatusView(
  state: LoginSurfaceServiceState,
  checkedAt: string
): LoginSurfaceStatusView {
  const { label, detail } = describeStatus(state);
  return { state, label, detail, checkedAt };
}

/**
 * Bits of a TLS cipher, from its IANA name.
 *
 * WHY IT IS PARSED AND NOT CONFIGURED: Node's `getCipher()` reports `{ name, version }` and
 * no key size, and an operator-set number would be a claim about a cipher nobody checked.
 * The names are structured (`TLS_AES_256_GCM_SHA384`, `ECDHE-RSA-AES128-GCM-SHA256`), so the
 * size is read out of the name; a name that encodes no size (ChaCha20 is fixed at 256) falls
 * back to the fixed sizes below, and an unrecognised name reports `null` rather than a guess.
 */
export function cipherBitsFromName(name: string | null | undefined): number | null {
  if (typeof name !== 'string' || name.length === 0) return null;
  const upper = name.toUpperCase();

  // The key size is the number SUFFIXED TO `AES` (`AES128`, `AES_256`, `AES256`) — not the first
  // three digits in the name. `ECDHE-RSA-AES256-SHA384` states a 256-bit key next to a 384-bit
  // HASH, and answering 384 would have been a confident lie about the encryption.
  const aesSized = /AES[-_]?(\d{3})/.exec(upper);
  if (aesSized) return Number(aesSized[1]);

  // A few suites separate the size with a dash or underscore instead of `AES`.
  const separated = /(?:_|-)(\d{3})(?:_|-)/.exec(upper);
  if (separated) return Number(separated[1]);

  // ChaCha20-Poly1305 has a fixed 256-bit key and does not encode it in its name.
  if (upper.includes('CHACHA20')) return 256;
  return null;
}

export interface TransportEvidence {
  /** Express's `req.secure` (true only when TLS is terminated by this process). */
  secure: boolean;
  /** `x-forwarded-proto`, when a proxy in front of us terminated TLS. */
  forwardedProto?: string | null;
  /** `req.socket.getCipher()`, when this process owns the TLS socket. */
  cipherName?: string | null;
}

export interface TransportReport {
  transport: 'tls' | 'plain';
  cipher: string | null;
  cipherBits: number | null;
}

/**
 * What the connection ACTUALLY is, from the request's own evidence.
 *
 * The page used to print a fixed "SSL 256-bit" claim. Behind a reverse proxy this process
 * sees plain HTTP even when the client's hop is encrypted, which is why the proxy's
 * `x-forwarded-proto` is honoured — and why an unencrypted hop reports `plain` instead of
 * inheriting the claim.
 */
export function describeTransport(evidence: TransportEvidence): TransportReport {
  const forwarded = (evidence.forwardedProto ?? '').split(',')[0]?.trim().toLowerCase();
  const isTls = evidence.secure || forwarded === 'https';
  if (!isTls) {
    return { transport: 'plain', cipher: null, cipherBits: null };
  }
  const cipher = evidence.cipherName ?? null;
  return { transport: 'tls', cipher, cipherBits: cipherBitsFromName(cipher) };
}

/**
 * The assurance sentence under the card.
 *
 * `configuredLabel` lets an operator state their own compliance regime (a deployment may be
 * audited against something other than the standard quoted here); when it is unset the
 * sentence is composed from the MEASURED transport, so it cannot claim encryption on a hop
 * that has none.
 */
export function describeAssurance(
  report: TransportReport,
  configuredLabel?: string | null
): string {
  const override = configuredLabel?.trim();
  if (override) return override;
  if (report.transport === 'tls') {
    const bits = report.cipherBits === null ? '' : ` ${toPersianNumerals(report.cipherBits)} بیتی`;
    return `پروتکل رمزنگاری امن SSL${bits} | منطبق با الزامات افتا و استانداردهای امنیت سازمانی`;
  }
  return 'اتصال محلی روی HTTP و بدون رمزنگاری | در محیط عملیاتی، دسترسی تنها از مسیر TLS برقرار می‌شود';
}

export interface BuildLoginSurfaceInput {
  state: LoginSurfaceServiceState;
  checkedAt: string;
  sessionLifetimeHours: number;
  rememberMeEnabled: boolean;
  transport: TransportReport;
  assuranceLabel?: string | null;
  providers: LoginSurfaceProviderView[];
  demo: LoginSurfaceDemoView;
  suiteVersion: string;
  /**
   * The recovery channels and the reset flow's own numbers.
   *
   * REQUIRED, not defaulted: "which mailboxes can this deployment post a code to" is a fact only the
   * caller can know (it depends on the SMS gateway), and a default here would let a deployment
   * advertise a channel its transport cannot deliver on.
   */
  recovery: LoginSurfaceRecoveryView;
}

/** Assemble the payload. Pure, so every field's provenance is visible in one place. */
export function buildLoginSurface(input: BuildLoginSurfaceInput): LoginSurfaceView {
  return {
    status: buildStatusView(input.state, input.checkedAt),
    session: {
      lifetimeHours: input.sessionLifetimeHours,
      rememberMeEnabled: input.rememberMeEnabled,
    },
    security: {
      ...input.transport,
      assurance: describeAssurance(input.transport, input.assuranceLabel),
    },
    providers: input.providers,
    demo: input.demo,
    version: { suite: input.suiteVersion, api: LOGIN_SURFACE_API_VERSION },
    recovery: input.recovery,
  };
}
