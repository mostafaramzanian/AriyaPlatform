import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { ResetPasswordForm } from '@/components/auth/ResetPasswordForm';

export const metadata: Metadata = {
  title: 'تعیین رمز عبور جدید',
  description: 'کد شش‌رقمی ارسال‌شده به ایمیل را وارد کنید و رمز عبور جدید را تعیین کنید.',
};

/**
 * The second half of the reset flow.
 *
 * THE SUSPENSE BOUNDARY IS THE COST OF READING THE QUERY STRING ON THE CLIENT: `useSearchParams`
 * in a client component must be wrapped for a prerender, and the fallback is the same form with
 * an empty address — the user can always type it, because the reset is keyed on ADDRESS + CODE.
 * The route is `(auth)`, so no session and no shell are involved.
 */
export default function ResetPasswordPage() {
  return (
    <PublicLayout>
      <section className="py-20 md:py-32">
        <div className="container mx-auto px-4 max-w-sm">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold mb-2">تعیین رمز عبور جدید</h1>
            <p className="text-muted-foreground">کد دریافتی و رمز عبور جدید را وارد کنید</p>
          </div>

          <Suspense fallback={<p className="text-sm text-muted-foreground">در حال بارگذاری...</p>}>
            <ResetPasswordForm />
          </Suspense>

          <div className="mt-6 text-center text-sm">
            کد را دریافت نکرده‌اید؟{' '}
            <Link href="/forgot-password" className="text-primary hover:underline">
              درخواست کد جدید
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}