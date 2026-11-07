/**
 * THE PASSWORD-RESET FLOW'S THREE NUMBERS.
 *
 * WHY THEY LIVE HERE AND NOT IN `AuthService`. They have more than one reader now: the reset path
 * enforces them, and the sign-in surface PUBLISHES two of them (`LoginSurfaceRecoveryView`), because
 * the recovery screen states the code's lifetime and holds its resend button for the cooldown — a
 * screen that typed its own copy of either would go quietly wrong the day the policy changes. A leaf
 * module is what lets both read the same declaration without dragging a service class (and its
 * Prisma, bcrypt and broker dependencies) into a module that only needed a number. This is the same
 * arrangement as `session-lifetime.ts`, which the sign-in surface already reads for the session's
 * hours.
 *
 * `AuthService` re-exports all three, so existing importers keep working unchanged.
 */

/**
 * How long a password-reset CODE stays valid.
 *
 * TEN MINUTES, not the two hours the previous link-token flow allowed: a six-digit secret is
 * transcribed from a mailbox, so the window only has to be long enough for a person to open
 * their mail and type it. A shorter window is the cheapest defence there is against a code
 * that leaked (a shared screenshot, a forwarding rule), and the cost of an expired code is one
 * more request — which stays rate-limited.
 */
export const PASSWORD_RESET_CODE_TTL_MINUTES = 10;

/**
 * How many WRONG codes one row tolerates before it is burned.
 *
 * FIVE against a million possible values means an online guesser's odds are ~1 in 200,000 per
 * issued code, and the row dies at the cap so the attack must start over — against a request
 * path that is limited per IP and cooled down per account. This is the number that makes a
 * six-digit code defensible without making a typo lock a legitimate user out for long.
 */
export const MAX_PASSWORD_RESET_ATTEMPTS = 5;

/**
 * How long an account must wait before a SECOND code is issued.
 *
 * There is at most one live code per account, so without a cooldown a caller could invalidate
 * their own code by pressing the button twice — and an attacker could keep the mailbox busy.
 * Sixty seconds is measured from the last ISSUE, so the very first request is never delayed.
 *
 * IT APPLIES ACROSS CHANNELS, and the recovery screen is built to respect that: it counts the same
 * sixty seconds down beside its send button, so switching from the email tab to the SMS tab inside
 * the window is prevented rather than silently ignored by the server.
 */
export const PASSWORD_RESET_REQUEST_COOLDOWN_SECONDS = 60;
