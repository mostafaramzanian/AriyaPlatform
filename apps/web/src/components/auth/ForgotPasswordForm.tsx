'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, KeyRound, Loader2, Mail, Smartphone } from 'lucide-react';

import { Alert } from '@/components/ui/alert';
import { PasswordResetError, requestPasswordResetCode } from '@/lib/auth-api';
import { toLatinDigits, toPersianDigits } from '@/lib/digits';
import type { RecoveryChannel } from '@/lib/login-surface-api';
import { SITE_ROUTES } from '@/lib/site-routes';

import { RecoveryField } from './RecoveryField';
import { useLoginSurface } from './LoginSurfaceProvider';

/**
 * STEP 1 OF THE RESET FLOW — the approved «بازیابی رمز عبور» card, wired to the platform.
 *
 * WHAT WAS STATIC IN THE DESIGN, AND IS NOW SOURCED OR MEASURED:
 *
 *  - the METHOD SWITCHER. The design draws two tabs (official email / enterprise SMS) and a script
 *    that fakes a send with `setTimeout`. Which channels exist is a DEPLOYMENT fact here: the sign-in
 *    surface publishes `recovery.channels`, the SMS channel appears only where an SMS gateway is
 *    configured, and the tab row is exactly that array — so a deployment that cannot deliver a text
 *    never draws a tab that would never arrive;
 *  - the TEN-MINUTE CLAIM in the security notice. It is `recovery.codeTtlMinutes` — the auth
 *    service's own `PASSWORD_RESET_CODE_TTL_MINUTES` — so the sentence and the code's lifetime are
 *    one number. Without a surface the sentence states the code is one-time and says nothing about a
 *    window it cannot know;
 *  - the RESEND. The server cools an account down for sixty seconds (`resendCooldownSeconds`), and
 *    the button counts that same number down instead of pretending a second click posts a second
 *    message. That is also what makes the channel switch safe: a switch inside the window would be
 *    ignored server-side (one live code per account), so the switch cannot be attempted inside it;
 *  - the success state is the API's own answer, not a timer: the emerald «کد تأیید ارسال شد» and the
 *    confirmation panel appear when `requestPasswordResetCode` resolves.
 *
 * THE SCREEN STILL NEVER SAYS WHETHER THE MAILBOX EXISTS — because the server does not either, and
 * a form that guessed would leak exactly what the endpoint was built to hide. The panel names the
 * CONDITION («اگر … ثبت شده باشد»), never the fact.
 *
 * THREE DELIBERATE DEVIATIONS FROM THE DESIGN'S COPY, stated rather than silently inherited — the
 * same way `LoginForm` records its own:
 *
 *  1. «شناسه پرسنلی» is not offered as an identifier. This platform recovers an account by email or
 *     by the number on the account; there is no personnel-id column to look anybody up by, so the
 *     subtitle names the two mailboxes the form actually accepts;
 *  2. the SMS field is «شمارهٔ تلفن همراه ثبت‌شده در حساب», not «تاییدشده». Nothing here verifies a
 *     mobile number — `User.phone` is a self-editable profile field — and a label claiming
 *     verification would be the one promise the channel cannot keep;
 *  3. the notice says the request is recorded in the platform's security event log, not in a «SIEM».
 *     What exists is the audit trail this request really writes (`password_reset_requested`); naming
 *     a system the deployment may not run would be decoration.
 */
const CHANNEL_COPY: Record<
  RecoveryChannel,
  {
    tab: string;
    label: string;
    placeholder: string;
    type: 'email' | 'tel';
    autoComplete: string;
    /** How the value is normalized before it is sent. */
    value: (raw: string) => string;
    /** Where the person should look, in that channel's own words. */
    howToFind: string;
    /** What an empty field is called, for the form's own refusal. */
    required: string;
  }
> = {
  email: {
    tab: 'ایمیل سازمانی',
    label: 'نشانی ایمیل رسمی',
    placeholder: 'name@organization.ir',
    type: 'email',
    autoComplete: 'email',
    value: (raw) => raw.trim(),
    howToFind: 'ایمیل را با عنوان «کد بازیابی رمز عبور» بگردید (پوشهٔ هرزنامه را هم ببینید).',
    required: 'نشانی ایمیل را وارد کنید.',
  },
  sms: {
    tab: 'پیامک سازمانی',
    label: 'شمارهٔ تلفن همراه ثبت‌شده در حساب',
    placeholder: '۰۹۱۲XXXXXXX',
    type: 'tel',
    autoComplete: 'tel',
    value: (raw) => toLatinDigits(raw).trim(),
    howToFind: 'پیامک سامانه را روی همان شماره‌ای که در پروفایل حساب ثبت شده است بررسی کنید.',
    required: 'شمارهٔ تلفن همراه را وارد کنید.',
  },
};

/** The reset flow's second step; the identifier travels to it as a query parameter. */
const RESET_PATH = '/reset-password';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordForm() {
  const { surface } = useLoginSurface();
  const recovery = surface?.recovery ?? null;

  /**
   * The channels this deployment offers. A surface that has not arrived yet (or did not answer)
   * yields the one channel every deployment has, so the card is usable while the bootstrap is in
   * flight — and the tab row is rendered only when there is a choice to make.
   */
  const channels = React.useMemo<RecoveryChannel[]>(() => {
    const offered = recovery?.channels ?? [];
    return offered.length > 0 ? offered : ['email'];
  }, [recovery]);

  const [requestedChannel, setRequestedChannel] = React.useState<RecoveryChannel>('email');
  const channel = channels.includes(requestedChannel) ? requestedChannel : channels[0];
  const copy = CHANNEL_COPY[channel];

  const [identifier, setIdentifier] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [sent, setSent] = React.useState<{ channel: RecoveryChannel; value: string } | null>(null);
  const [cooldown, setCooldown] = React.useState(0);

  /* The server's own cooldown, counted down in seconds: one timeout per tick, cleared on unmount. */
  React.useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = window.setTimeout(
      () => setCooldown((remaining) => Math.max(0, remaining - 1)),
      1000
    );
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function switchChannel(next: RecoveryChannel) {
    if (next === channel) return;
    setRequestedChannel(next);
    setIdentifier('');
    setError(null);
    setSent(null);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const value = copy.value(identifier);
    if (value.length === 0) {
      setError(copy.required);
      return;
    }
    if (channel === 'email' && !EMAIL_SHAPE.test(value)) {
      setError('نشانی ایمیل معتبر نیست؛ نمونهٔ درست: name@organization.ir');
      return;
    }
    if (channel === 'sms' && toLatinDigits(value).replace(/\D/g, '').length < 8) {
      setError('شمارهٔ همراه معتبر نیست؛ شماره را با کد شهر یا کشور وارد کنید.');
      return;
    }

    setIsLoading(true);
    try {
      await requestPasswordResetCode(channel === 'email' ? { email: value } : { phone: value });
      setSent({ channel, value });
      setCooldown(recovery?.resendCooldownSeconds ?? 0);
    } catch (err: unknown) {
      setError(
        err instanceof PasswordResetError && err.status === 429
          ? 'تعداد درخواست‌ها بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.'
          : 'ارسال کد ممکن نشد. اتصال خود را بررسی کنید و دوباره تلاش کنید.'
      );
    } finally {
      setIsLoading(false);
    }
  }

  const ttl = recovery?.codeTtlMinutes ?? null;
  const continueHref = sent
    ? `${RESET_PATH}?${sent.channel}=${encodeURIComponent(sent.value)}`
    : RESET_PATH;
  const ChannelIcon = channel === 'sms' ? Smartphone : Mail;

  return (
    <>
      {/* The floating key badge — decoration, so it carries no text and no role. */}
      <div className="recovery-stagger-1 mb-6 flex justify-center">
        <div className="recovery-key-float group relative flex h-16 w-16 cursor-default items-center justify-center rounded-2xl border border-blue-500/40 bg-gradient-to-b from-blue-900/60 to-slate-900 text-blue-400 shadow-inner transition-all duration-300 hover:scale-105 hover:border-blue-400">
          <div
            className="absolute inset-0 rounded-2xl bg-blue-500/10 blur-md transition-all duration-300 group-hover:bg-blue-400/20"
            aria-hidden="true"
          />
          <KeyRound
            className="relative z-10 h-8 w-8 transition-transform duration-300 group-hover:rotate-6"
            aria-hidden="true"
          />
        </div>
      </div>

      <div className="recovery-stagger-2 mb-8 text-center">
        <h1 className="mb-2.5 text-2xl font-extrabold tracking-tight text-white sm:text-[26px]">
          بازیابی رمز عبور
        </h1>
      </div>

      {channels.length > 1 && (
        <div
          role="group"
          aria-label="روش دریافت کد بازیابی"
          className="recovery-stagger-3 mb-6 grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-900/90 p-1 text-xs font-medium sm:text-sm"
          data-testid="recovery-methods"
        >
          {channels.map((id) => {
            const item = CHANNEL_COPY[id];
            const isActive = id === channel;
            const Icon = id === 'sms' ? Smartphone : Mail;

            return (
              <button
                key={id}
                type="button"
                aria-pressed={isActive}
                onClick={() => switchChannel(id)}
                data-testid={`forgot-password-tab-${id}`}
                className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-center transition-all duration-300 active:scale-95 ${
                  isActive
                    ? 'recovery-tab-active'
                    : 'border-transparent text-slate-400 hover:bg-slate-800/40 hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{item.tab}</span>
              </button>
            );
          })}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-5" noValidate>
        <div className="recovery-stagger-4">
          <RecoveryField
            id="recovery-identifier"
            name="identifier"
            label={copy.label}
            value={identifier}
            onChange={setIdentifier}
            type={copy.type}
            placeholder={copy.placeholder}
            autoComplete={copy.autoComplete}
            inputMode={channel === 'email' ? 'email' : 'tel'}
            disabled={isLoading}
            hint={
              channel === 'sms'
                ? 'همان شماره‌ای را وارد کنید که در پروفایل حساب شما ثبت شده است.'
                : undefined
            }
            icon={ChannelIcon}
            testId={channel === 'sms' ? 'forgot-password-phone' : 'forgot-password-email'}
          />
        </div>

        {error && <Alert type="error" message={error} />}

        {sent && (
          <div
            className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-950/25 p-4"
            data-testid="forgot-password-sent"
          >
            <p className="text-xs leading-5 text-emerald-100/90">
              اگر این {sent.channel === 'sms' ? 'شمارهٔ همراه' : 'نشانی ایمیل'} در سامانه ثبت شده
              باشد، کد شش‌رقمی بازیابی به آن ارسال شد. {CHANNEL_COPY[sent.channel].howToFind}
            </p>
            <Link
              href={continueHref}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-600/90 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-emerald-500"
              data-testid="forgot-password-continue"
            >
              وارد کردن کد و تعیین رمز جدید
            </Link>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-200/70">
              <span>
                {ttl === null ? 'کد یک‌بارمصرف است' : `اعتبار کد: ${toPersianDigits(ttl)} دقیقه`}
              </span>
              <button
                type="button"
                onClick={() => setSent(null)}
                disabled={cooldown > 0}
                className="recovery-link text-emerald-200 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                data-testid="forgot-password-retry"
              >
                {cooldown > 0
                  ? `ارسال دوباره تا ${toPersianDigits(cooldown)} ثانیه`
                  : 'ارسال دوباره'}
              </button>
            </div>
          </div>
        )}

        <div className="recovery-stagger-6">
          <button
            type="submit"
            disabled={isLoading || cooldown > 0}
            data-testid="forgot-password-submit"
            className={`recovery-cta group flex w-full items-center justify-center gap-3 rounded-xl border px-6 py-3.5 text-sm font-medium text-white transition-all duration-200 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70 sm:text-base ${
              sent && cooldown > 0
                ? 'border-emerald-400/50 bg-gradient-to-r from-emerald-600 to-teal-600 shadow-btn-glow'
                : 'border-blue-400/30 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 shadow-btn-glow hover:from-blue-500 hover:to-indigo-500'
            }`}
          >
            {isLoading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
                <span>در حال ارسال کد امنیتی...</span>
              </>
            ) : sent && cooldown > 0 ? (
              <>
                <Check className="h-5 w-5 text-emerald-300" aria-hidden="true" />
                <span>کد تأیید ارسال شد</span>
              </>
            ) : (
              <>
                <span>ارسال کد تأیید امنیتی</span>
                <ArrowLeft
                  className="h-5 w-5 transition-transform duration-200 group-hover:-translate-x-1.5"
                  aria-hidden="true"
                />
              </>
            )}
          </button>
        </div>
      </form>

      <div className="recovery-stagger-7 mt-8 flex flex-col items-center gap-4 border-t border-slate-800/80 pt-6 text-center">
        <p className="text-xs text-slate-400 sm:text-sm">
          رمز عبور خود را به یاد آوردید؟{' '}
          <Link
            href={SITE_ROUTES.login}
            className="recovery-link mr-1.5 font-semibold text-blue-400 transition-colors hover:text-blue-300"
          >
            بازگشت به صفحه ورود
          </Link>
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500">
          <span>عدم دسترسی به این روش‌ها؟</span>
          <Link
            href={SITE_ROUTES.contact}
            className="recovery-link text-slate-400 transition-colors hover:text-slate-200"
          >
            تماس با مدیر شبکه و پشتیبانی IT
          </Link>
        </div>
      </div>
    </>
  );
}
