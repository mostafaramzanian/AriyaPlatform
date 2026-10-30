'use client';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { PasswordResetError, resetPasswordWithCode } from '@/lib/auth-api';
import { toLatinDigits } from '@/lib/digits';

/**
 * Step 2 of the reset flow: the code, and the new password.
 *
 * THE ADDRESS IS A FIELD, NOT A HIDDEN VALUE. It arrives prefilled from step 1 (and from a link
 * that carries `?email=`), because the reset is keyed on ADDRESS + CODE — so the user must be
 * able to correct a typo in it.
 *
 * THE CODE FIELD IS ONE INPUT, not six boxes: six focus traps are harder to complete than one
 * field that accepts paste and Persian numerals, and the contract cares about the DIGITS, not
 * about how they were entered. Normalization to Latin digits happens in the client
 * (`resetPasswordWithCode`), so «۱۲۳۴۵۶» from a Persian keyboard is accepted as typed.
 *
 * THE FORM VALIDATES THE TWO THINGS IT CAN KNOW — six digits, and the two password fields
 * agreeing — and shows every other outcome as the server's own refusal. That refusal is one
 * honest sentence that deliberately does not say whether the code was wrong, expired or already
 * used: a message that distinguished them would turn the endpoint into an oracle for which codes
 * are close, which is exactly what the server refuses to be.
 */
const CODE_LENGTH = 6;
const PASSWORD_MIN_LENGTH = 8;

/** Persian or Latin digits, whitespace stripped — the one shape the wire accepts. */
function normalizeCode(value: string): string {
  return toLatinDigits(value).replace(/\D/g, '');
}

export function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [email, setEmail] = useState(searchParams.get('email') ?? '');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [done, setDone] = useState(false);

  const digits = normalizeCode(code);
  const canSubmit =
    email.trim().length > 0 &&
    digits.length === CODE_LENGTH &&
    newPassword.length >= PASSWORD_MIN_LENGTH &&
    confirmPassword.length > 0 &&
    !isLoading;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFieldError(null);

    if (digits.length !== CODE_LENGTH) {
      setFieldError('کد بازیابی باید شش رقم باشد.');
      return;
    }
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setFieldError(`رمز عبور باید حداقل ${PASSWORD_MIN_LENGTH} نویسه باشد.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setFieldError('رمز عبور و تکرار آن یکسان نیستند.');
      return;
    }

    setIsLoading(true);
    try {
      await resetPasswordWithCode({ email, code: digits, newPassword });
      setDone(true);
    } catch (err: unknown) {
      setError(
        err instanceof PasswordResetError && err.status === 429
          ? 'تعداد تلاش‌ها بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.'
          : 'کد واردشده نامعتبر یا منقضی است. اگر کد را دریافت نکرده‌اید یا زمان آن گذشته است، کد تازه درخواست کنید.',
      );
    } finally {
      setIsLoading(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-6" data-testid="reset-password-done">
        <Alert type="success" message="رمز عبور شما تغییر کرد و همهٔ نشست‌های فعال بسته شدند." />
        <p className="text-sm text-muted-foreground leading-6">
          از این پس با رمز جدید وارد می‌شوید. اگر این کار را شما انجام نداده‌اید، همین حالا رمز
          عبور را دوباره تغییر دهید و با مدیر سامانه تماس بگیرید.
        </p>
        <Button
          type="button"
          className="w-full"
          data-testid="reset-password-go-login"
          onClick={() => router.push('/login')}
        >
          رفتن به صفحهٔ ورود
        </Button>
      </div>
    );
  }
return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <p className="text-sm text-muted-foreground leading-6">
        کد شش رقمی که به ایمیل شما ارسال شده و رمز عبور جدید را وارد کنید.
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
        data-testid="reset-password-email"
      />

      <Input
        label="کد بازیابی"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH * 2}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        placeholder="۱۲۳۴۵۶"
        dir="ltr"
        required
        disabled={isLoading}
        hint="کد شش رقمی موجود در ایمیل «کد بازیابی رمز عبور»."
        data-testid="reset-password-code"
      />

      <Input
        label="رمز عبور جدید"
        name="newPassword"
        type="password"
        value={newPassword}
        onChange={(event) => setNewPassword(event.target.value)}
        placeholder="••••••••"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        required
        disabled={isLoading}
        data-testid="reset-password-new"
      />

      <Input
        label="تکرار رمز عبور جدید"
        name="confirmPassword"
        type="password"
        value={confirmPassword}
        onChange={(event) => setConfirmPassword(event.target.value)}
        placeholder="••••••••"
        autoComplete="new-password"
        required
        disabled={isLoading}
        data-testid="reset-password-confirm"
      />

      {fieldError && <Alert type="error" message={fieldError} />}
      {error && <Alert type="error" message={error} />}

      <Button
        type="submit"
        disabled={!canSubmit}
        className="w-full"
        data-testid="reset-password-submit"
      >
        {isLoading ? 'در حال ثبت...' : 'تعیین رمز عبور جدید'}
      </Button>
    </form>
  );
}