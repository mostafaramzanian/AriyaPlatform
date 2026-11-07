'use client';

import { useState, FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, AtSign, Hash, Loader2, Lock } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { RecoveryField } from './RecoveryField';
import { PasswordResetError, resetPasswordWithCode } from '@/lib/auth-api';
import { toLatinDigits } from '@/lib/digits';

/**
 * Step 2 of the reset flow: the code, and the new password.
 *
 * THE IDENTIFIER IS A FIELD, NOT A HIDDEN VALUE. It arrives prefilled from step 1 — `?email=` for the
 * email channel, `?phone=` for the SMS one — because the reset is keyed on IDENTIFIER + CODE, so the
 * user must be able to correct a typo in it.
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

  /*
   * The identifier arrives from step 1 as `?email=` (the email channel) or `?phone=` (the SMS
   * channel). Both land in this one field because the reset is keyed on whatever the code was issued
   * for — and the field stays EDITABLE, since a typo in it is exactly what a person needs to fix.
   */
  const [email, setEmail] = useState(searchParams.get('email') ?? searchParams.get('phone') ?? '');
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
      setFieldError('کد باز‌یابی باید شش رقم باشد.');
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
      /*
       * WHICH CHANNEL THE CODE BELONGS TO IS DECIDED BY THE VALUE'S OWN SHAPE. An address contains
       * `@`; a mobile number cannot. Sending the wrong key would be refused by the API (it accepts
       * exactly one identifier), so this is a routing decision, not a guess about validity.
       */
      const identifier = email.trim();
      await resetPasswordWithCode(
        identifier.includes('@')
          ? { email: identifier, code: digits, newPassword }
          : { phone: identifier, code: digits, newPassword }
      );
      setDone(true);
    } catch (err: unknown) {
      setError(
        err instanceof PasswordResetError && err.status === 429
          ? 'تعداد تلاش‌ها بیش از حد مجاز است. چند دقیقه بعد دوباره تلاش کنید.'
          : 'کد وارد‌شده نامعتبر یا منقضی است. اگر کد را دریافت نکرده‌اید یا زمان آن گذشته است، کد تازه درخواست کنید.'
      );
    } finally {
      setIsLoading(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4" data-testid="reset-password-done">
        <div className="space-y-2 rounded-xl border border-emerald-500/25 bg-emerald-950/25 p-4">
          <p className="text-sm leading-6 text-emerald-100/90">
            رمز عبور شما تغییر کرد و همه‌ی نشست‌های فعال بسته شدند.
          </p>
          <p className="text-xs leading-5 text-emerald-200/70">
            از این پس با رمز جدید وارد می‌شوید. اگر این کار را شما انجام نداده‌اید، همین حالا رمز
            عبور را دوباره تغییر دهید و با مدیر سامانه تماس بگیرید.
          </p>
        </div>
        <button
          type="button"
          onClick={() => router.push('/login')}
          data-testid="reset-password-go-login"
          className="recovery-cta group flex w-full items-center justify-center gap-3 rounded-xl border border-blue-400/30 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 px-6 py-3.5 text-sm font-medium text-white shadow-btn-glow transition-all duration-200 hover:from-blue-500 hover:to-indigo-500 active:scale-[0.98] sm:text-base"
        >
          رفتن به صفحه‌ی ورود
          <ArrowLeft
            className="h-5 w-5 transition-transform duration-200 group-hover:-translate-x-1.5"
            aria-hidden="true"
          />
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      <RecoveryField
        id="reset-identifier"
        name="identifier"
        label="ایمیل یا شماره‌ی همراه"
        value={email}
        onChange={setEmail}
        placeholder="name@organization.ir یا ۰۹۱۲XXXXXXX"
        autoComplete="username"
        disabled={isLoading}
        hint="همان نشانی یا شماره‌ای که کد برای آن ارسال شده است."
        icon={AtSign}
        testId="reset-password-identifier"
      />

      <RecoveryField
        id="reset-code"
        name="code"
        label="کد بازیابی"
        value={code}
        onChange={setCode}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={CODE_LENGTH * 2}
        placeholder="۱۲۳۴۵۶"
        disabled={isLoading}
        hint="کد شش رقمی که برای شما ارسال شده است."
        icon={Hash}
        testId="reset-password-code"
      />

      <RecoveryField
        id="reset-new-password"
        name="newPassword"
        label="رمز عبور جدید"
        value={newPassword}
        onChange={setNewPassword}
        type="password"
        placeholder="••••••••"
        autoComplete="new-password"
        minLength={PASSWORD_MIN_LENGTH}
        disabled={isLoading}
        hint={`حداقل ${PASSWORD_MIN_LENGTH} نویسه.`}
        icon={Lock}
        testId="reset-password-new"
      />

      <RecoveryField
        id="reset-confirm-password"
        name="confirmPassword"
        label="تکرار رمز عبور جدید"
        value={confirmPassword}
        onChange={setConfirmPassword}
        type="password"
        placeholder="••••••••"
        autoComplete="new-password"
        disabled={isLoading}
        icon={Lock}
        testId="reset-password-confirm"
      />

      {fieldError && <Alert type="error" message={fieldError} />}
      {error && <Alert type="error" message={error} />}

      <button
        type="submit"
        disabled={!canSubmit}
        data-testid="reset-password-submit"
        className="recovery-cta group flex w-full items-center justify-center gap-3 rounded-xl border border-blue-400/30 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 px-6 py-3.5 text-sm font-medium text-white shadow-btn-glow transition-all duration-200 hover:from-blue-500 hover:to-indigo-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 sm:text-base"
      >
        {isLoading ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            <span>در حال ثبت...</span>
          </>
        ) : (
          <>
            <span>تعیین رمز عبور جدید</span>
            <ArrowLeft
              className="h-5 w-5 transition-transform duration-200 group-hover:-translate-x-1.5"
              aria-hidden="true"
            />
          </>
        )}
      </button>
    </form>
  );
}
