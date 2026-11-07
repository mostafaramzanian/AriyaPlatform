import type { Metadata } from 'next';

import { AuthPageFooter } from '@/components/auth/AuthPageFooter';
import { AuthPageHeader } from '@/components/auth/AuthPageHeader';
import { ForgotPasswordForm } from '@/components/auth/ForgotPasswordForm';
import { LoginSurfaceProvider } from '@/components/auth/LoginSurfaceProvider';
import { PasswordRecoveryCard } from '@/components/auth/PasswordRecoveryCard';
/**
 * THE PUBLIC PASSWORD-RECOVERY PAGE — the approved "Enterprise Obsidian" screen, wired to the platform.
 *
 * WHY IT NO LONGER USES `PublicLayout`. Exactly the reason the sign-in page dropped it: that layout
 * renders the light marketing header and footer, and this design REPLACES them with the obsidian
 * chrome the sign-in page already wears. The two pages are ONE FLOW — a person who cannot sign in
 * arrives here from the card above — so they share `AuthPageHeader`, `AuthPageFooter` and the
 * atmosphere, and only the card in the middle differs. The marketing pages keep `PublicLayout`.
 *
 * WHY THE SURFACE PROVIDER IS HERE TOO. The card's channel tabs and its two numbers (the code's
 * lifetime and the resend cooldown) are published by `GET /login-surface` — the same bootstrap read
 * the sign-in page performs, which also drives the live service badge in the header. Reusing it means
 * this page makes ONE public call and renders answers, instead of carrying a second copy of facts the
 * platform already states.
 *
 * THE ATMOSPHERE IS CLIPPED BY ITS OWN WRAPPER, for the reason recorded in `login/page.tsx`: the
 * drifting orbs are wider than a 320px viewport, and `overflow-x: hidden` on the page container would
 * turn it into a scroll container and break the header's stickiness. Clipping the decoration itself
 * fixes the cause.
 */
export const metadata: Metadata = {
  // The root layout's template appends the brand (`%s | آریا`), so this title names the screen once
  // and the platform once — the arrangement every other titled page in this app uses.
  title: 'بازیابی رمز عبور',
  description:
    'کد شش‌رقمی بازیابی رمز عبور را از طریق ایمیل سازمانی یا پیامک شمارهٔ همراه ثبت‌شده در حساب دریافت کنید.',
};

export default function ForgotPasswordPage() {
  return (
    <LoginSurfaceProvider>
      <div className="isolate relative flex min-h-screen flex-col bg-[#0b0f19] login-grid-pattern selection:bg-brand-500 selection:text-white">
        <div
          className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
          aria-hidden="true"
        >
          <div className="login-ambient-glow absolute inset-x-0 top-0 h-[550px]" />
          <div className="login-orb-1 absolute -top-32 right-1/4 h-[420px] w-[420px] rounded-full bg-brand-600/15 blur-3xl" />
          <div className="login-orb-2 absolute top-80 left-1/4 h-96 w-96 rounded-full bg-indigo-600/15 blur-3xl" />
        </div>

        <AuthPageHeader />

        <main className="relative flex flex-1 flex-col items-center justify-center px-4 py-12 sm:px-6">
          <div className="w-full max-w-[540px]">
            <PasswordRecoveryCard>
              <ForgotPasswordForm />
            </PasswordRecoveryCard>
          </div>
        </main>

        <AuthPageFooter />
      </div>
    </LoginSurfaceProvider>
  );
}
