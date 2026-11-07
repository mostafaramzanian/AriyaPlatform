/**
 * The SMS that carries a password-reset CODE.
 *
 * WHY IT IS SHORTER THAN THE EMAIL AND SAYS THE SAME THREE THINGS. An SMS is billed by the segment
 * and read on a lock screen, so the whole message has to survive a notification preview: the code
 * first, then what it is for, then how long it lasts, then the "this wasn't me" line. What it never
 * carries is the app's URL — a link in an SMS from an unregistered sender is the shape of a phishing
 * message, and a person who has just asked for a code does not need to be told where the form is.
 *
 * THE COPY LIVES HERE, NOT IN `AuthService`, for the same reason the email's does: the wording is
 * part of the platform's Persian voice, and it must be assertable without an SMS gateway. The
 * service decides WHEN a message is sent; this module decides WHAT it says.
 */
export interface PasswordResetCodeSmsInput {
  /** The six-digit code, already generated. Rendered as-is (Latin digits, like the email). */
  code: string;
  /** How long the code stays valid, in minutes — the same number the stored row carries. */
  expiresInMinutes: number;
}

export interface SmsContent {
  text: string;
}

export function passwordResetCodeSms(input: PasswordResetCodeSmsInput): SmsContent {
  const text = [
    `کد بازیابی رمز عبور آریا: ${input.code}`,
    `این کد تا ${input.expiresInMinutes} دقیقه اعتبار دارد و فقط یک بار قابل استفاده است.`,
    'اگر شما این درخواست را ندادهاید، این پیام را نادیده بگیرید؛ رمز عبور فعلی شما تغییری نمیکند.',
  ].join('\n');

  return { text };
}
