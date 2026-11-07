import { Injectable, Logger } from '@nestjs/common';

/**
 * THE PROCESS'S ONE SMS SEAM.
 *
 * WHAT IT REPLACES. Nothing — there was no SMS path in this platform at all, which is why the
 * approved recovery screen's «پیامک سازمانی» tab could not be honoured before this file existed: a
 * message that must arrive for the feature to work is not a UI state, it is a transport. This is
 * that transport, and it is the SMS twin of `EmailService`, down to the development fallback.
 *
 * THE GATEWAY CONTRACT IS EXPLICIT BECAUSE NO PROVIDER IS BAKED IN. Sending is one JSON POST:
 *
 *   POST {SMS_GATEWAY_URL}
 *   Authorization: Api-Key {SMS_GATEWAY_API_KEY}   (omitted when no key is configured)
 *   { "receptor": "<E.164 number>", "message": "<text>", "sender": "<SMS_SENDER>" }
 *
 * A deployment whose provider speaks another dialect points `SMS_GATEWAY_URL` at a small adapter (or
 * changes this one method). Guessing a specific vendor's private REST shape and pretending it is the
 * platform's contract is how an integration breaks silently the day the vendor renames a field.
 *
 * NOT CONFIGURED IS A SUPPORTED STATE, and it is why the recovery surface publishes its channels
 * (`LoginSurfaceRecoveryView`): with no gateway, the sign-in flow offers email only, and this service
 * logs the message it would have sent — exactly what `EmailService` does without SMTP, so a developer
 * can complete the flow locally and see the code.
 *
 * FAILURES THROW. The caller (`AuthService.sendPasswordResetCode`) records the failure in the audit
 * trail and still answers the anonymous request neutrally — the same division of labour as the mail
 * path, because "SMTP/gateway is down" must never become an oracle for which accounts exist.
 */

/** The gateway's endpoint. Its presence is the ONLY thing that enables the channel. */
export const SMS_GATEWAY_URL_ENV = 'SMS_GATEWAY_URL';

/** The credential sent as `Authorization: Api-Key <key>`. Optional: some in-house gateways take none. */
export const SMS_GATEWAY_API_KEY_ENV = 'SMS_GATEWAY_API_KEY';

/** The line the message is sent from, when the gateway needs one declared. */
export const SMS_SENDER_ENV = 'SMS_SENDER';

/**
 * How long one gateway call may take.
 *
 * The recovery request is awaited by an anonymous caller, so a wedged gateway must not hold the
 * connection open: five seconds is longer than any gateway that is actually going to answer, and
 * short enough that the person sees the platform's own refusal rather than the browser's timeout.
 */
export const SMS_GATEWAY_TIMEOUT_MS = 5_000;

export interface SmsGatewayConfig {
  url: string;
  apiKey: string | null;
  sender: string | null;
}

/**
 * The gateway this process is configured with, or `null` when it has none.
 *
 * Read through a function (not a module-level constant) so a test — and an operator's own tooling —
 * can ask the question against an environment object instead of waiting for a process to restart.
 */
export function smsGatewayConfig(env: NodeJS.ProcessEnv = process.env): SmsGatewayConfig | null {
  const url = env[SMS_GATEWAY_URL_ENV]?.trim();
  if (!url) return null;

  return {
    url,
    apiKey: env[SMS_GATEWAY_API_KEY_ENV]?.trim() || null,
    sender: env[SMS_SENDER_ENV]?.trim() || null,
  };
}

/** Whether this deployment can deliver an SMS at all — the recovery surface's `sms` channel. */
export function smsGatewayConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return smsGatewayConfig(env) !== null;
}

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly config = smsGatewayConfig();

  /** Whether this instance can actually deliver. Read by the recovery surface and by the service. */
  isConfigured(): boolean {
    return this.config !== null;
  }

  /**
   * Send one text message.
   *
   * `to` is expected to be canonical (`canonicalPhone`), because that is what the gateway's
   * `receptor` field wants and because a number assembled here would be a second, untested
   * normalisation. Returns the gateway's message id when it reports one.
   */
  async sendText(to: string, message: string): Promise<{ messageId: string | null } | null> {
    if (!this.config) {
      // The development fallback, identical in spirit to `EmailService`'s: the code reaches the
      // operator's log instead of a phone, so the whole flow can be completed locally.
      this.logger.log(`SMS (logged) to=${to}`);
      this.logger.debug(message);
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SMS_GATEWAY_TIMEOUT_MS);

    try {
      const response = await fetch(this.config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.config.apiKey ? { Authorization: `Api-Key ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          receptor: to,
          message,
          ...(this.config.sender ? { sender: this.config.sender } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`SMS gateway answered HTTP ${response.status}`);
      }

      const body = (await response.json().catch(() => null)) as { messageId?: unknown } | null;
      const messageId = typeof body?.messageId === 'string' ? body.messageId : null;
      this.logger.log(`SMS sent to=${to}${messageId ? ` messageId=${messageId}` : ''}`);
      return { messageId };
    } finally {
      clearTimeout(timer);
    }
  }
}
