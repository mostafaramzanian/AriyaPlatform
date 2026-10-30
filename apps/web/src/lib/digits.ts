/**
 * The platform's two digit systems, in ONE leaf module.
 *
 * WHY THIS FILE EXISTS SEPARATELY. These helpers used to live in `calendar-api.ts`, which
 * imports `core-http.ts`, which imports `auth-api.ts` for its session seam. The password-reset
 * client (`auth-api`) needs `toLatinDigits` and nothing else, and importing it from
 * `calendar-api` therefore closed the cycle `auth-api → calendar-api → core-http → auth-api` —
 * a require order that breaks module initialization (the code threw
 * «Cannot access 'PasswordResetError' before initialization» the moment a test loaded the real
 * module).
 *
 * So the two pure functions moved DOWN into a module with no imports at all, and
 * `calendar-api` re-exports them: every existing call site keeps `toLatinDigits` from the same
 * place it always did, and a leaf that needs one of them no longer drags the HTTP seam along.
 *
 * WHY IT MATTERS BEYOND THE CYCLE: the wire format of this platform is LATIN digits while every
 * screen renders PERSIAN ones, so "what the user typed" must be normalized before any request.
 * One implementation of that rule, reachable from anywhere, is the only way the two halves
 * cannot drift.
 */
const PERSIAN_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

/**
 * Latin → Persian digits, for DISPLAY only.
 *
 * Persian digits exist to be read; they are never sent over the wire (the Jalali date contract
 * states the same rule for reminders). Call this at render time.
 */
export function toPersianDigits(value: string | number): string {
  return String(value).replace(/\d/g, (digit) => PERSIAN_DIGITS[Number(digit)]);
}

/** Persian → Latin digits, for normalising anything typed by a user. */
export function toLatinDigits(value: string): string {
  return value.replace(/[۰-۹]/g, (digit) => String(PERSIAN_DIGITS.indexOf(digit)));
}