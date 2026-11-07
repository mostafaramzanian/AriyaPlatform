/**
 * HOW LONG A SESSION LIVES — one constant, three readers.
 *
 * It used to be TWO constants: `auth.service.ts` held `9 * 60` minutes for the refresh token
 * while `session.service.ts` held `9 * 60 * 60` seconds for the Redis session record, with a
 * comment in each admitting the other existed. Two literals stating the same product fact is
 * one rename away from a session record that OUTLIVES the token that backs it, so the number
 * moved here and both readers derive from it. The public sign-in surface reads it too: the page
 * states the session's validity, and a stated lifetime that disagrees with the enforced one is
 * worse than no statement at all.
 *
 * THE VALUE IS A PRODUCT DECISION, NOT A TUNING KNOB: nine hours covers a working day without
 * demanding a second sign-in, and when it expires the operator is fully signed out.
 */
export const SESSION_LIFETIME_HOURS = 9;

/** The refresh token's validity, in minutes — the unit its reader works in. */
export const SESSION_LIFETIME_MINUTES = SESSION_LIFETIME_HOURS * 60;

/** The session record's validity, in seconds — the unit its reader (Redis) works in. */
export const SESSION_LIFETIME_SECONDS = SESSION_LIFETIME_HOURS * 60 * 60;

/**
 * Whether "keep me signed in on this device" is honoured.
 *
 * It is, and it has two real effects rather than one cosmetic one: the login path creates a
 * TRACKED session in Redis for the new sign-in (which is what `POST /auth/sessions/:id/revoke`
 * and «خروج از همهٔ دستگاهها» operate on), and the client keeps the issued tokens where they
 * survive a browser restart instead of only for the life of the tab. A surface that offers the
 * control therefore is not lying — which is why the sign-in page asks the platform for this
 * value instead of assuming it.
 */
export const REMEMBER_ME_SUPPORTED = true;

/**
 * "Keep me signed in on this device", read from a request body.
 *
 * WHY IT IS PARSED AND NOT COERCED. The flag arrives from a form, so it may be a JSON boolean
 * or the string a browser sends for a checkbox. `Boolean('false')` is `true`, and treating any
 * non-empty string as consent would make a client's `rememberMe=false` mean the opposite of
 * what it says — on the one control whose entire job is to decide how long a credential lives.
 * Only an explicit affirmative counts; everything else, including absence, is "no".
 */
export function resolveRememberMeFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw === 1;
  if (typeof raw !== 'string') return false;
  return ['true', '1', 'yes', 'on'].includes(raw.trim().toLowerCase());
}
