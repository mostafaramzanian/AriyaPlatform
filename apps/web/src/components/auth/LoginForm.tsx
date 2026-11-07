'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { AtSign, Eye, EyeOff, Lock, RefreshCw, ShieldCheck } from 'lucide-react';

import { Alert } from '@/components/ui/alert';
import { useAuth } from '@/components/providers/AuthProvider';
import { SITE_ROUTES } from '@/lib/site-routes';
import { fetchCaptchaChallenge, type CaptchaChallenge } from '@/lib/auth-api';

import { LoginDemoBox } from './LoginDemoBox';
import { useLoginSurface } from './LoginSurfaceProvider';

/**
 * PHASE LOGIN-LANDING: signing in lands on `/home` — the panel's home — and never on the
 * marketing page that `/` serves, which is where this form used to send everyone.
 *
 * WHY `replace` AND NOT `push`: Back must not return the operator to the sign-in form once
 * the session is live. `push` would leave the form in history, so a single Back press after
 * signing in shows a login screen to a user who is already authenticated.
 *
 * The path lives in one constant because it is asserted by `LoginForm.spec.tsx` and because
 * the panel's route space has moved once already (`/home` → `/home`).
 */
const POST_LOGIN_PATH = '/home';

/**
 * HOW LONG A CONFIRMED SIGN-IN MAY SIT ON THE FORM BEFORE THE ROUTE CHANGE IS RE-ISSUED, AND WHEN
 * THE DOCUMENT ITSELF IS NAVIGATED INSTEAD.
 *
 * MEASURED, NOT DEFENSIVE PADDING. A full browser run against the public staging tunnel completed the
 * sign-in (`POST /api/v1/auth/login` 200, tokens stored, `/api/v1/me/preferences` 200,
 * `/ws/messaging` 101) and fetched the target route's flight (`/home?_rsc=…` 200, 10,121 bytes) — and
 * then never committed the navigation at all: no `history.replaceState`, no `popstate`, the password
 * field still on screen after 40 s. Two neighbouring runs landed on `/home` normally, and one of the
 * prefetch flights on the login page was still open, unanswered, when the failed one gave up. The
 * router dropped a navigation the server had already answered.
 *
 * What the product owes the person at that moment is not a diagnosis, it is the dashboard: the session
 * exists, the tokens are valid, and the only thing missing is a route change. So the transition is
 * verified rather than assumed — re-issued once through the router, and, if even that produces
 * nothing, performed as a document navigation. That last step is a genuine reload, which is why it is
 * the LAST step: it costs one page load, it cannot loop (it only runs while this form is still
 * mounted), and it is unreachable whenever the soft navigation works.
 *
 * WHY THIRTY SECONDS AND NOT FIVE. Measured on the same public tunnel, AFTER the preparation work was
 * finished: a soft navigation to `/home` completed in 3.1 s on one run and took 24 s on another, because
 * the tunnel's own latency ranged from 300 ms to 24 s for the same asset. A fallback tuned to a fast
 * tunnel would reload the document while the router was still legitimately working — turning a slow
 * sign-in into a full page load, which is a worse experience than waiting. Ten seconds is long enough to
 * cover every measured soft navigation that COMPLETED, and thirty is long enough to be sure the router is
 * not merely slow. The card is locked and says «در حال ورود...» the whole time, so nobody is left
 * wondering whether the click registered.
 */
const SOFT_NAVIGATION_RETRY_MS = 10_000;
const DOCUMENT_NAVIGATION_FALLBACK_MS = 30_000;

/**
 * THE SIGN-IN CARD: the approved redesign's form, wired to the platform.
 *
 * WHAT WAS STATIC IN THE DESIGN, AND IS NOW SOURCED:
 *
 *  - the remember-me checkbox — the design drew it CHECKED and it did nothing: passport's local
 *    strategy never read the flag, so no tracked session was created. It is now sent with the
 *    credentials and the API honours it;
 *  - the demo credential — `LoginDemoBox` reads it from the platform's configuration.
 *
 * THREE SECTIONS THE DESIGN DREW ARE NOT RENDERED (operator decision):
 *
 *  - the enterprise-provider strip: the divider sentence plus its LDAP and government-SSO buttons;
 *  - the session-lifetime line, and
 *  - the assurance badge that sat under the card.
 *
 * THEIR DATA STILL ARRIVES. The API publishes the provider catalogue, the lifetime and the measured
 * transport, and this app still carries the transport for it (`lib/login-surface-api.ts`), so
 * restoring any one of them is a component — not a backend change. What was removed is the RENDER
 * PATH, which is why this file imports neither of those components and formats no lifetime.
 *
 * THE CARD HAS ONE WAY OUT BESIDES ITS SUBMIT, AND IT IS THE RESET FLOW. The design drew two extra
 * CTAs below the fields: a small «فراموشی رمز عبور؟» beside the password label, and a closing prompt
 * asking for enterprise access at `/request-demo`. The operator removed the closing prompt outright
 * (see the end of this file), so the label-row link is the only reset entry point left — and it, not
 * the removed prompt, is what `SITE_ROUTES.forgotPassword` serves on this page.
 *
 * ONE DELIBERATE DEVIATION FROM THE DESIGN'S COPY: its label reads «شناسه سازمانی، ایمیل یا نام
 * کاربری». This platform authenticates by EMAIL only — `AuthService.validateUser` looks the account
 * up by address, and the `User` model has no username column — so offering a username would be a
 * promise the backend cannot keep. The label says what the field accepts.
 */
export function LoginForm() {
  const router = useRouter();
  const { login, error, isLoading, clearError, sessionEndedMessage, isAuthenticated } = useAuth();
  const { surface } = useLoginSurface();

  const [identity, setIdentity] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [isPasswordVisible, setIsPasswordVisible] = React.useState(false);
  /**
   * THE FORM'S OWN LOCK, AND WHY IT IS NOT `isLoading`.
   *
   * `AuthProvider.isLoading` is about the SESSION, and it returns to `false` the instant the server
   * confirms the credentials — while the browser still has a route change to complete. Between those
   * two moments the button used to look ready again, which invited a second submit for a sign-in that
   * had already succeeded (and, on a slow link, a second `POST /auth/login`). This flag is owned by
   * the form, is set for the whole of one attempt INCLUDING its navigation, and is only cleared when
   * the attempt is refused — a success unmounts this component.
   */
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  /** One lock for every control on the card: the session's, and this form's own attempt. */
  const isBusy = isLoading || isSubmitting;
  /*
   * Checked by default, as the design draws it — and honest about it: the API creates a tracked
   * session for the sign-in when it is on.
   */
  const [rememberMe, setRememberMe] = React.useState(true);

  /*
   * THE SERVER-VERIFIED CHALLENGE. This client only ever holds three things: the challenge's
   * public id, its rendered image, and what the person typed. The real answer lives nowhere
   * here — the API stores a keyed verifier — and every login attempt consumes the challenge
   * server-side, so a failure always means fetching a fresh one. `captchaSeq` discards a stale
   * response when the person refreshes twice quickly: the LAST challenge issued wins.
   */
  const [captcha, setCaptcha] = React.useState<CaptchaChallenge | null>(null);
  const [captchaAnswer, setCaptchaAnswer] = React.useState('');
  const [captchaLoading, setCaptchaLoading] = React.useState(true);
  const [captchaError, setCaptchaError] = React.useState('');
  const captchaSeq = React.useRef(0);

  const loadCaptcha = React.useCallback(async () => {
    const seq = ++captchaSeq.current;
    setCaptchaLoading(true);
    setCaptchaError('');
    setCaptchaAnswer('');
    try {
      const challenge = await fetchCaptchaChallenge();
      if (seq === captchaSeq.current) setCaptcha(challenge);
    } catch (err) {
      if (seq === captchaSeq.current) {
        setCaptcha(null);
        setCaptchaError(
          err instanceof Error
            ? err.message
            : 'در حال حاضر امکان دریافت کد امنیتی وجود ندارد. لطفاً دوباره تلاش کنید.'
        );
      }
    } finally {
      if (seq === captchaSeq.current) setCaptchaLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Deferred one tick: the first load's loading/reset writes must not run synchronously inside
    // the mount effect (and a refresh queued before it would then outrank it via `captchaSeq`).
    const id = window.setTimeout(() => {
      loadCaptcha().catch(() => undefined);
    }, 0);
    return () => window.clearTimeout(id);
  }, [loadCaptcha]);

  const rememberMeSupported = surface?.session.rememberMeEnabled ?? false;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A second submit for an attempt that is already in flight would spend a second CAPTCHA and mint a
    // second session. The lock is released only by a refusal.
    if (isSubmitting) return;
    if (error) clearError();

    setIsSubmitting(true);
    try {
      await login({
        email: identity.trim(),
        password,
        // Only sent when the platform says it honours it; otherwise the control is disabled.
        rememberMe: rememberMeSupported ? rememberMe : false,
        captchaChallengeId: captcha?.challengeId,
        captchaAnswer,
      });
      router.replace(POST_LOGIN_PATH);
      // NOT reset: the sign-in succeeded, so the form stays locked until it is replaced by `/home`.
    } catch {
      setIsSubmitting(false);
      /*
       * Every refused attempt consumed its challenge server-side — right or wrong answer — so
       * the next submit must carry a fresh id. Fetch it now and clear what the person typed;
       * the refusal itself is already captured in the auth context and rendered below.
       */
      setCaptchaAnswer('');
      loadCaptcha().catch(() => undefined);
    }
  }

  /*
   * THE POST-SIGN-IN TRANSITION, VERIFIED.
   *
   * Gated on `isSubmitting` as well as `isAuthenticated` on purpose: this must fire for the attempt
   * this form just completed, not for a visitor who happened to open `/login` while already signed in
   * (switching accounts from the sign-in page is a legitimate thing to do, and yanking them to `/home`
   * would break it). `isSubmitting` is cleared only by a refusal, so it marks exactly that attempt.
   */
  React.useEffect(() => {
    if (!isAuthenticated || !isSubmitting) return;

    const routerRetry = window.setTimeout(() => {
      if (window.location.pathname !== POST_LOGIN_PATH) router.replace(POST_LOGIN_PATH);
    }, SOFT_NAVIGATION_RETRY_MS);

    const documentFallback = window.setTimeout(() => {
      if (window.location.pathname === POST_LOGIN_PATH) return;
      try {
        // A relative destination, deliberately: this is the last-resort step of a sign-in that has
        // already succeeded, where the App Router itself dropped the navigation (see the measurement
        // above). `useRouter()` is what failed; calling it again would be the same bet twice.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(POST_LOGIN_PATH);
      } catch {
        // An environment without document navigation (jsdom, a locked-down webview). Nothing further
        // is possible from here, and the router retry above has already run.
      }
    }, DOCUMENT_NAVIGATION_FALLBACK_MS);

    return () => {
      window.clearTimeout(routerRetry);
      window.clearTimeout(documentFallback);
    };
  }, [isAuthenticated, isSubmitting, router]);

  const fillFromDemo = React.useCallback((credentials: { identity: string; password: string }) => {
    setIdentity(credentials.identity);
    setPassword(credentials.password);
  }, []);

  return (
    <>
      <div className="text-center mb-8">
        <div className="login-anim-badge inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-brand-500/10 border border-brand-500/25 text-brand-400 mb-4 shadow-inner hover:scale-105 hover:bg-brand-500/15 hover:border-brand-500/40 transition-all duration-300 group cursor-default">
          <Lock
            className="w-7 h-7 group-hover:scale-110 transition-transform duration-300"
            aria-hidden="true"
          />
        </div>
        <div className="login-anim-header">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
            ورود به پلتفرم آریا
          </h1>
          <p className="text-sm text-slate-400 mt-2 font-normal leading-relaxed">
            محیطی یکپارچه برای مدیریت منابع، فرآیندها و ارتباطات کسب‌وکار
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="login-anim-field-1">
          <label
            htmlFor="login-identity"
            className="block text-xs font-semibold text-slate-300 mb-2 transition-colors"
          >
            شناسه سازمانی یا ایمیل <span className="text-rose-500">*</span>
          </label>
          <div className="relative group">
            <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-500 group-focus-within:text-brand-400 transition-colors duration-200">
              <AtSign
                className="w-5 h-5 transition-transform duration-200 group-focus-within:scale-110"
                aria-hidden="true"
              />
            </span>
            <input
              id="login-identity"
              name="identity"
              type="text"
              dir="ltr"
              required
              autoComplete="username"
              value={identity}
              onChange={(event) => setIdentity(event.target.value)}
              disabled={isBusy}
              placeholder="name@organization.ir"
              className="w-full pl-4 pr-11 py-3 text-sm bg-obsidian-base/80 border border-slate-700/80 rounded-xl text-white placeholder-slate-500 hover:border-slate-600 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/25 transition-all duration-200 font-mono disabled:opacity-60"
            />
          </div>
        </div>

        <div className="login-anim-field-2">
          <div className="flex items-center justify-between gap-2 mb-2">
            <label
              htmlFor="login-password"
              className="block text-xs font-semibold text-slate-300 transition-colors"
            >
              رمز عبور امنیتی <span className="text-rose-500">*</span>
            </label>
            {/* The real reset flow, where a stuck operator looks first. `href="#"` in the design. */}
            {/*
              `prefetch={false}` for the same measured reason as the footer's links: this is a route
              nobody on the sign-in page is about to open, and its flight was one of the two that were
              still in flight, unanswered, when a post-sign-in navigation was dropped on the tunnel.
            */}
            <Link
              href={SITE_ROUTES.forgotPassword}
              prefetch={false}
              className="whitespace-nowrap text-xs font-medium text-brand-400 hover:text-brand-300 hover:underline transition-all duration-150"
            >
              فراموشی رمز عبور؟
            </Link>
          </div>
          <div className="relative group">
            <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-500 group-focus-within:text-brand-400 transition-colors duration-200">
              <Lock
                className="w-5 h-5 transition-transform duration-200 group-focus-within:scale-110"
                aria-hidden="true"
              />
            </span>
            {/*
              NOT pre-filled. The design's markup carried the demo password in the input's `value`,
              which would put a working credential in the page source of every sign-in screen; the
              demo box fills it deliberately instead.
            */}
            <input
              id="login-password"
              name="password"
              type={isPasswordVisible ? 'text' : 'password'}
              dir="ltr"
              required
              minLength={8}
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={isBusy}
              placeholder="••••••••••••"
              className="w-full pl-11 pr-11 py-3 text-sm bg-obsidian-base/80 border border-slate-700/80 rounded-xl text-white placeholder-slate-500 hover:border-slate-600 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/25 transition-all duration-200 font-mono disabled:opacity-60"
            />
            <button
              type="button"
              aria-label="تغییر نمایش رمز عبور"
              title="نمایش/عدم نمایش رمز عبور"
              data-testid="login-password-toggle"
              onClick={() => setIsPasswordVisible((visible) => !visible)}
              className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-500 hover:text-brand-400 active:scale-95 focus:outline-none focus:text-brand-400 transition-all duration-150"
            >
              {isPasswordVisible ? (
                <EyeOff className="w-5 h-5" aria-hidden="true" />
              ) : (
                <Eye className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/*
          THE SERVER-VERIFIED CHALLENGE — image on one side, refresh action beside it, and the
          answer input below. The block keeps a fixed height while a new image loads so the card
          never jumps; a failed fetch renders an error with its own retry, never an empty frame.
        */}
        <div className="login-anim-options">
          <label
            htmlFor="login-captcha"
            className="block text-xs font-semibold text-slate-300 mb-2 transition-colors"
          >
            کد امنیتی <span className="text-rose-500">*</span>
          </label>
          {/*
            RESPONSIVE (phone): DECLARED, NOT DERIVED — STACKED BELOW `sm`.

            Measured on the shipping build: this row is 176px of image frame + 44px of
            refresh button + two 10px gaps = 240px that cannot shrink, and it left the
            answer field 90px wide at a 412px viewport and 54px at 320px — where
            `pl-3 pr-10` (52px) plus `tracking-[0.2em]` meant the *label* rendered while
            the answer did not. Nothing clipped and nothing overflowed the document, so
            every page-level check passed: the defect was invisible to the sweep by
            construction.

            The card is ~494px wide once the viewport clears ~576px and shrinks one-for-one
            with the viewport below that, so a shrinking single row can only be correct by
            accident: fine at 891px (field 254px), broken at 412px (field 90px). An earlier
            revision let it wrap behind a `min-w-[9rem]` floor — better, but a wrap is still
            a consequence of the width arithmetic rather than a decision, it cannot be read
            out of the markup, and at a 500px viewport it sits two pixels from flipping.

            So the arrangement is declared:
              * below `sm`      -> image + refresh on their own line, answer full width;
              * at/above `sm`   -> the original single row, where the card has its full
                                   ~494px and the field keeps its designed ~254px.

            640px is the width at which the card reaches its maximum, so the row only ever
            appears with the room it was designed for. `rem`-based sizes also grow with the
            user's text scale but the *container* does not (`w-11` is 62px at 140%), which
            is a second reason not to derive the break from arithmetic.

            The image is not scaled down for its own sake: it is a raster challenge, and a
            horizontally squeezed 176:56 bitmap bends the glyphs. It is therefore allowed to
            shrink only when it must — the frame is capped at `min(176px, 100vw - 9rem)`, which is
            the room the card can actually offer once the page gutters, the card padding and the
            44px button are paid for, and the bitmap is `object-contain`, so it scales instead of
            distorting. At a 412px viewport that cap is still 176px; at a 320px viewport with 140%
            text (a 206px card) it is ~118px, which is what keeps the row inside the card.

            Three columns — image, refresh, remainder — at every width, because in RTL that puts
            the slack on the far side of the pair instead of between them:

              * below `sm`    -> the answer spans all three columns on a second line, i.e. the full
                                 card width (330px at a 412px viewport, 238px at 320px);
              * at/above `sm` -> the answer takes the remainder column, restoring the original
                                 single row and its designed 254px field.

            The refresh button is pinned to 44px instead of `w-11` (2.75rem) so the fixed sum stays
            176 + 10 + 44 = 230px at EVERY text scale. `w-11` is 62px at 140%, which would put the
            row 10px over the 238px card at a 320px viewport — the one case a grid cannot absorb,
            since a track sized by a fixed-width item has no reason to shrink. 44px is also the
            minimum touch target, so nothing is given up.

            The gap is 8px below `sm` and 10px from `sm` up, so that the fixed pair plus both
            gaps is 236px: inside the 238px card at a 320px viewport, and the original 10px
            spacing wherever the card has its full width.
          */}
          <div className="grid grid-cols-[auto_auto_1fr] gap-2 sm:gap-2.5">
            <div
              data-testid="login-captcha-frame"
              className="flex h-[56px] w-[176px] max-w-[min(176px,calc(100vw-9rem))] items-center justify-center overflow-hidden rounded-xl border border-slate-700/80 bg-obsidian-base/80"
            >
              {captchaLoading ? (
                <span className="text-[11px] text-slate-500">در حال بارگذاری کد امنیتی...</span>
              ) : captcha ? (
                /*
                 * A RENDERED IMAGE IN AN <img>, NOT INJECTED MARKUP.
                 *
                 * This frame used to hold an inline SVG built by the API, with one <text> element per
                 * character of the answer — which made the challenge readable from the DOM (and from a
                 * plain `curl` of the challenge endpoint) instead of merely memorable. It was also the
                 * only reason this page needed `dangerouslySetInnerHTML`.
                 *
                 * The API now returns a PNG data URL (`./challenge-image` on the server side renders a
                 * bitmap font into pixels), so the browser receives an image and nothing else: no markup
                 * to inject, no textual answer in the document, no innerHTML in this file.
                 */
                <img
                  src={captcha.image}
                  alt="کد امنیتی"
                  width={176}
                  height={56}
                  draggable={false}
                  className="block h-full w-full select-none object-contain"
                  data-testid="login-captcha-image"
                />
              ) : (
                <span className="px-2 text-center text-[11px] leading-4 text-rose-400">
                  کد امنیتی دریافت نشد
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => loadCaptcha().catch(() => undefined)}
              disabled={captchaLoading || isBusy}
              aria-label="تغییر کد امنیتی"
              title="تغییر کد"
              data-testid="login-captcha-refresh"
              className="flex h-[56px] w-[44px] items-center justify-center rounded-xl border border-slate-700/80 bg-obsidian-base/80 text-slate-400 transition-all duration-200 hover:border-brand-500/60 hover:text-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500/30 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw
                className={`h-4.5 w-4.5 h-[18px] w-[18px] ${captchaLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <div className="relative col-span-3 min-w-0 sm:col-span-1 sm:min-w-[9rem]">
              <span className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none text-slate-500">
                <ShieldCheck className="w-4.5 h-4.5 h-[18px] w-[18px]" aria-hidden="true" />
              </span>
              <input
                id="login-captcha"
                name="captcha"
                type="text"
                dir="ltr"
                required
                minLength={4}
                maxLength={8}
                autoComplete="off"
                inputMode="text"
                value={captchaAnswer}
                onChange={(event) => setCaptchaAnswer(event.target.value)}
                disabled={isBusy}
                placeholder="کد نمایش‌داده‌شده"
                data-testid="login-captcha-input"
                className="w-full h-[56px] pl-3 pr-10 text-sm bg-obsidian-base/80 border border-slate-700/80 rounded-xl text-white placeholder-slate-500 hover:border-slate-600 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/25 transition-all duration-200 font-mono tracking-[0.2em] disabled:opacity-60"
              />
            </div>
          </div>
          {captchaError && (
            <div className="mt-2 flex items-center justify-between gap-2">
              <p className="text-[11px] leading-4 text-rose-400" role="alert">
                {captchaError}
              </p>
              <button
                type="button"
                onClick={() => loadCaptcha().catch(() => undefined)}
                className="text-[11px] font-medium text-brand-400 hover:text-brand-300 hover:underline"
              >
                تلاش دوباره
              </button>
            </div>
          )}
        </div>

        <div className="login-anim-options flex flex-wrap items-center gap-2 pt-1 pb-1">
          <label
            htmlFor="login-remember-me"
            className="flex items-center gap-2 cursor-pointer select-none group"
            title={
              rememberMeSupported
                ? 'نشست شما در این دستگاه ثبت می‌شود و تا پایان اعتبار باز می‌ماند.'
                : 'این استقرار نشست ماندگار را پشتیبانی نمی‌کند.'
            }
          >
            <input
              id="login-remember-me"
              name="rememberMe"
              type="checkbox"
              checked={rememberMeSupported ? rememberMe : false}
              disabled={!rememberMeSupported || isBusy}
              onChange={(event) => setRememberMe(event.target.checked)}
              className="w-4 h-4 rounded bg-slate-900 border-slate-700 accent-brand-600 focus:ring-brand-500/30 focus:ring-offset-0 focus:ring-2 transition duration-150 cursor-pointer disabled:cursor-not-allowed"
            />
            <span className="text-xs text-slate-300 font-medium group-hover:text-white transition-colors duration-150">
              مرا در این دستگاه به خاطر بسپار
            </span>
          </label>
        </div>

        <div className="login-anim-submit pt-2">
          <button
            type="submit"
            disabled={isBusy}
            className="login-shimmer relative overflow-hidden w-full py-3.5 px-4 rounded-xl text-white font-bold text-sm bg-gradient-to-r from-brand-700 via-brand-600 to-indigo-600 hover:from-brand-600 hover:via-brand-500 hover:to-indigo-500 focus:outline-none focus:ring-2 focus:ring-brand-500/50 hover:shadow-btn-glow hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200 flex items-center justify-center gap-2 group disabled:opacity-70 disabled:cursor-not-allowed"
          >
            <span className="relative z-10">
              {isBusy ? 'در حال ورود…' : 'ورود به پیشخوان سازمانی آریا'}
            </span>
            <svg
              className="w-4 h-4 relative z-10 transform group-hover:-translate-x-1.5 transition-transform duration-200"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                d="M10 19l-7-7m0 0l7-7m-7 7h18"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
              />
            </svg>
          </button>
        </div>

        {/*
          THE REFUSAL, IN THE FORM'S OWN SLOT: it belongs where it can be corrected.

          TWO MESSAGES SHARE THE SLOT, and the second one is why it is not just `error` any more. A
          refused attempt is `error` — the form's own answer to what someone just typed. A session
          that ENDED — a refused refresh, a 401 the API answered after a successful refresh, a token
          this client could not read — arrives as `sessionEndedMessage`, set by the auth provider
          before the shell redirects here. Without it, an ended session looked exactly like nothing
          having happened at all: a fresh, empty form with no explanation.
        */}
        {(error || sessionEndedMessage) && (
          <div className="login-anim-options">
            <Alert type="error" message={error ?? sessionEndedMessage ?? ''} />
          </div>
        )}
      </form>

      <LoginDemoBox onFill={fillFromDemo} />

      {/*
        NOTHING BELOW THE DEMO BOX. The design's closing prompt used to sit here: it asked for
        enterprise access at `/request-demo`, and the operator first had it re-pointed at the reset
        flow, then removed it outright. So the card ends on the demo box, and `/forgot-password` is
        reachable from the label row above — where a stuck operator looks first anyway.
      */}
    </>
  );
}
