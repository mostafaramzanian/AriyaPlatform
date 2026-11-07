import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { AuthPageFooter } from '@/components/auth/AuthPageFooter';
import { AuthPageHeader } from '@/components/auth/AuthPageHeader';
import { LoginSurfaceProvider } from '@/components/auth/LoginSurfaceProvider';
import { PasswordRecoveryCard } from '@/components/auth/PasswordRecoveryCard';
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm';
import { SITE_ROUTES } from '@/lib/site-routes';

/**
 * THE SECOND HALF OF THE FLOW, on the same shell as the first.
 *
 * WHY IT MOVED OFF `PublicLayout` TOO. Steps 1 and 2 are one flow: a person walks from the recovery
 * card straight into this form, and a light marketing page in between would read as a different
 * site — the same argument that moved the sign-in page off it. The container, the atmosphere and the
 * chrome are shared, so the only thing that changes between the two screens is the card's content.
 *
 * THE SUSPENSE BOUNDARY IS THE COST OF READING THE QUERY STRING ON THE CLIENT: `useSearchParams` in a
 * client component must be wrapped for a prerender, and the fallback is the same form with an empty
 * identifier — the person can always type it, because the reset is keyed on whatever the code was
 * issued for.
 */
export const metadata: Metadata = {
  title: 'تعیین رمز عبور جدید',
  description:
    'کد ارسال شده به ایمیل یا شماره همراه خود را وارد کنید و رمز عبور جدید را تعیین کنید.',
};

export default function ResetPasswordPage() {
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
              <div className="mb-8 text-center">
                <h1 className="mb-2.5 text-2xl font-extrabold tracking-tight text-white sm:text-[26px]">
                  تعیین رمز عبور جدید
                </h1>
                <p className="mx-auto max-w-md text-sm leading-relaxed text-slate-400">
                  کد دریافتی و رمز عبور جدید خود را وارد کنید.
                </p>
              </div>

              <Suspense fallback={<p className="text-sm text-slate-400">در حال بارگذاری...</p>}>
                <ResetPasswordForm />
              </Suspense>

              <div className="mt-8 border-t border-slate-800/80 pt-6 text-center text-xs text-slate-400 sm:text-sm">
                کد را دریافت نکرده‌اید؟{' '}
                <Link
                  href={SITE_ROUTES.forgotPassword}
                  className="recovery-link font-semibold text-blue-400 transition-colors hover:text-blue-300"
                >
                  درخواست کد جدید
                </Link>
              </div>
            </PasswordRecoveryCard>
          </div>
        </main>

        <AuthPageFooter />
      </div>
    </LoginSurfaceProvider>
  );
}
