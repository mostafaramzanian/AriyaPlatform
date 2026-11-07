import { Injectable, Logger, MessageEvent } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Observable, concatMap, from, interval, map, startWith } from 'rxjs';

import { PrismaService } from '../database/prisma.service';
import { SSO_PROVIDERS, resolveSsoAuthorizeUrl } from '../auth/sso-providers';
import { REMEMBER_ME_SUPPORTED, SESSION_LIFETIME_HOURS } from '../auth/session-lifetime';
import {
  PASSWORD_RESET_CODE_TTL_MINUTES,
  PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS,
} from '../auth/password-reset.policy';
import { smsGatewayConfigured } from '../notifications/sms/sms.service';
import {
  LOGIN_SURFACE_STREAM_HEARTBEAT_MS,
  LoginSurfaceDemoView,
  LoginSurfaceProviderView,
  LoginSurfaceServiceState,
  LoginSurfaceStatusView,
  LoginSurfaceView,
  TransportEvidence,
  buildLoginSurface,
  buildRecoveryView,
  buildStatusView,
  describeTransport,
} from './login-surface.contract';

/**
 * How long a measured state is reused before the database is pinged again.
 *
 * The endpoint is PUBLIC and a sign-in page may be open in many tabs, so without a cache an
 * office's worth of open login screens becomes a stream of `SELECT 1` against the database the
 * page exists to authenticate against. Ten seconds keeps the badge truthful (a broken
 * dependency surfaces within one heartbeat of the stream) and the cost bounded (at most one
 * ping per window, no matter how many readers).
 */
export const LOGIN_SURFACE_STATUS_CACHE_MS = 10_000;

/**
 * How long a single probe may take before the platform is reported as DEGRADED.
 *
 * Racing the probe is what stops a wedged database from turning the status endpoint into a
 * hanging request: the answer "I could not reach it in two seconds" is both true and useful,
 * while a request that never returns is neither.
 */
export const LOGIN_SURFACE_PROBE_TIMEOUT_MS = 2_000;

/**
 * The demo credentials' environment keys, and why they are read from the environment rather
 * than declared here: the account the box describes is the one an operator seeded, so the
 * operator's values are the only ones that can be right. The web bundle used to carry
 * `admin@localhost / ChangeMe123!` as literals — a development credential shipped to every
 * visitor of the production page.
 */
export const DEMO_ACCOUNT_EMAIL_ENV = 'DEMO_ACCOUNT_EMAIL';
export const DEMO_ACCOUNT_PASSWORD_ENV = 'DEMO_ACCOUNT_PASSWORD';

/**
 * Only these spellings declare a flag. `Boolean('false')` is `true`, and a maintenance window
 * announced by a typo is a window that never opens — so anything unrecognised is OFF.
 */
export function parseDeclaredFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return false;
  return ['true', '1', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

@Injectable()
export class LoginSurfaceService {
  private readonly logger = new Logger(LoginSurfaceService.name);
  private measured: { state: LoginSurfaceServiceState; at: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService
  ) {}

  /**
   * The platform's state, as far as this process can tell.
   *
   * The dependency probed is the CORE DATABASE, deliberately, because it is the one the sign-in
   * path itself needs: "the system is up" is not a claim about a load balancer or a queue, it is
   * the answer to "can this page sign anyone in right now?".
   */
  async getStatus(): Promise<LoginSurfaceStatusView> {
    const state = this.maintenanceDeclared() ? 'maintenance' : await this.measuredState();
    return buildStatusView(state, new Date().toISOString());
  }

  /** Everything the sign-in page renders that is not its own copy. */
  async getSurface(evidence: TransportEvidence): Promise<LoginSurfaceView> {
    const status = await this.getStatus();

    return buildLoginSurface({
      state: status.state,
      checkedAt: status.checkedAt,
      sessionLifetimeHours: SESSION_LIFETIME_HOURS,
      rememberMeEnabled: REMEMBER_ME_SUPPORTED,
      transport: describeTransport(evidence),
      assuranceLabel: this.config.get<string>('SECURITY_ASSURANCE_LABEL'),
      providers: this.providerViews(),
      demo: this.demoView(),
      suiteVersion: this.config.get<string>('APP_VERSION') || '1.0.0',
      /*
       * THE RECOVERY CARD'S OWN FACTS, measured and not typed.
       *
       * `smsAvailable` asks the SMS seam whether a gateway is configured — not the database, because
       * a channel's availability is a deployment property, not a per-visitor one. The two numbers are
       * the reset flow's own constants: the screen says «اعتبار ۱۰ دقیقه» and holds its resend button
       * for the cooldown, and both sentences are then the same numbers the code obeys.
       */
      recovery: buildRecoveryView({
        smsAvailable: smsGatewayConfigured(),
        codeTtlMinutes: PASSWORD_RESET_CODE_TTL_MINUTES,
        resendCooldownSeconds: PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS,
      }),
    });
  }

  /**
   * The status as a live stream.
   *
   * An open sign-in page does not poll: the server states the state once on connect and then on
   * every heartbeat, so a dependency that fails DURING a sign-in attempt is visible on the page
   * without a reload. `concatMap` rather than `mergeMap` keeps the probes sequential — the same
   * reason the readiness graph probes in families instead of in parallel.
   */
  streamStatus(): Observable<MessageEvent> {
    return interval(LOGIN_SURFACE_STREAM_HEARTBEAT_MS).pipe(
      startWith(0),
      concatMap(() => from(this.getStatus())),
      map((status) => ({ type: 'status', data: status }) as MessageEvent)
    );
  }

  private maintenanceDeclared(): boolean {
    return parseDeclaredFlag(this.config.get<string>('MAINTENANCE_MODE'));
  }

  private async measuredState(): Promise<LoginSurfaceServiceState> {
    const now = Date.now();
    if (this.measured && now - this.measured.at < LOGIN_SURFACE_STATUS_CACHE_MS) {
      return this.measured.state;
    }

    const state = await this.probe();
    this.measured = { state, at: now };
    return state;
  }

  private async probe(): Promise<LoginSurfaceServiceState> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('core database probe timed out')),
          LOGIN_SURFACE_PROBE_TIMEOUT_MS
        );
      });
      await Promise.race([this.prisma.$queryRaw`SELECT 1`, timeout]);
      return 'operational';
    } catch (err) {
      // The endpoint is public, so the error text stays in the log and only the STATE travels.
      this.logger.warn({
        message: 'core database probe failed; reporting the sign-in surface as degraded',
        detail: err instanceof Error ? err.message : String(err),
      });
      return 'degraded';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private providerViews(): LoginSurfaceProviderView[] {
    return SSO_PROVIDERS.map((provider) => ({
      id: provider.id,
      label: provider.label,
      kind: provider.kind,
      enabled: resolveSsoAuthorizeUrl(provider, (key) => this.config.get<string>(key)) !== null,
    }));
  }

  private demoView(): LoginSurfaceDemoView {
    const disabled: LoginSurfaceDemoView = { enabled: false, identity: null, password: null };

    // A demo credential is a development affordance. In production the box has nothing to
    // show, whatever the environment happens to contain.
    if (this.config.get<string>('NODE_ENV') === 'production') return disabled;

    const identity = this.config.get<string>(DEMO_ACCOUNT_EMAIL_ENV)?.trim();
    // NOT trimmed: a deliberate leading or trailing space in a password is part of it — the same
    // care `admin-bootstrap.config.ts` takes with the seeded credential.
    const password = this.config.get<string>(DEMO_ACCOUNT_PASSWORD_ENV);
    if (!identity || !password) return disabled;

    return { enabled: true, identity, password };
  }
}
