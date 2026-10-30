'use client';

import { useState, FormEvent } from 'react';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { PasswordResetError, requestPasswordResetCode } from '@/lib/auth-api';

/**
 * Step 1 of the reset flow: ask for a code.
 *
 * THE SCREEN NEVER SAYS WHETHER THE ADDRESS EXISTS — because the server does not either, and a
 * form that guessed would leak exactly what the endpoint was built to hide. What it does say,
 * once the request lands, is where to look next and what to do if nothing arrives: the code is
 * in an email with a distinct subject, it is valid for ten minutes, and «ارسال دوباره» is only
 * meaningful after a short wait (the server cools the account down for a minute).
 *
 * THE EMAIL IS CARRIED FORWARD to the second step as a query parameter, so the user does not
 * retype it — and because the reset itself is keyed on the ADDRESS plus the code, not on the
 * code alone.
 */
export function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsLoading(true);

    try {
      await requestPasswordResetCode(email);
      setSent(true);
    } catch (err: unknown) {
      setError(
        err instanceof PasswordResetError && err.status === 429
          ? 'تعداد درخواست‌ها بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.'
          : 'ارسال کد ممکن نشد. اتصال خود را بررسی کنید و دوباره تلاش کنید.',
      );
    } finally {
      setIsLoading(false);
    }
  }

  if (sent) {
    return (
      <div className="space-y-6" data-testid="forgot-password-sent">
        <Alert
          type="success"
          message="اگر این ایمیل در سامانه ثبت شده باشد، کد شش‌رقمی بازیابی برای آن ارسال شد."
        />
        <p className="text-sm text-muted-foreground leading-6">
          ایمیل را با عنوان «کد بازیابی رمز عبور» بگردید (پوشهٔ هرزنامه را هم ببینید). کد تا{' '}
          <span className="font-medium text-foreground">۱۰ دقیقه</span> اعتبار دارد و فقط یک بار
          استفاده می‌شود.
        </p>

        <Link
          href={`/reset-password?email=${encodeURIComponent(email.trim())}`}
          className="btn-primary w-full"
          data-testid="forgot-password-continue"
        >
          وارد کردن کد و تعیین رمز جدید
        </Link>

        <div className="text-center text-sm">
          کد را دریافت نکردید؟{' '}
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => setSent(false)}
            data-testid="forgot-password-retry"
          >
            ارسال دوباره
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <p className="text-sm text-muted-foreground leading-6">
        نشانی ایمیل حساب خود را وارد کنید؛ کد شش‌رقمی بازیابی رمز برای شما ارسال می‌شود.
      </p>

      <Input
        label="ایمیل"
        name="email"
        type="email"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        placeholder="ایمیل شما"
        autoComplete="email"
        required
        disabled={isLoading}
        data-testid="forgot-password-email"
      />

      {error && <Alert type="error" message={error} />}

      <Button type="submit" disabled={isLoading} className="w-full" data-testid="forgot-password-submit">
        {isLoading ? 'در حال ارسال کد...' : 'ارسال کد بازیابی'}
      </Button>
    </form>
  );
}