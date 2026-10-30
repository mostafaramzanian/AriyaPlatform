import type { Metadata } from 'next';
import Link from 'next/link';
import { PublicLayout } from '@/components/common/PublicLayout';
import { ForgotPasswordForm } from '@/components/auth/ForgotPasswordForm';

export const metadata: Metadata = {
  title: 'فراموشی رمز عبور',
  description: 'با دریافت کد شش‌رقمی از طریق ایمیل، رمز عبور حساب خود را بازیابی کنید.',
};

export default function ForgotPasswordPage() {
  return (
    <PublicLayout>
      <section className="py-20 md:py-32">
        <div className="container mx-auto px-4 max-w-sm">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold mb-2">فراموشی رمز عبور</h1>
            <p className="text-muted-foreground">کد بازیابی به ایمیل شما ارسال می‌شود</p>
          </div>

          <ForgotPasswordForm />

          <div className="mt-6 text-center text-sm">
            رمز عبور را به یاد آوردید؟{' '}
            <Link href="/login" className="text-primary hover:underline">
              بازگشت به ورود
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}