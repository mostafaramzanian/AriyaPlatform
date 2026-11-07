/**
 * MOBILE IDENTITY — one canonical spelling for a phone number.
 *
 * WHY THIS EXISTS. The platform stores `User.phone` as whatever the person typed: the two writers
 * (`UsersService.adminCreate`, `UsersService.updateSelfProfile`) trim it and keep everything the
 * profile validator allows — `[+()\d\s-]` — so «۰۹۱۲ ۳۴۵ ۶۷۸۹», «0912-345-6789» and
 * «+98 912 345 6789» are three different strings for one telephone. A recovery channel that asks
 * for the number must recognise all three as the same number, or a person whose profile was entered
 * by an administrator in a different style simply cannot recover their account.
 *
 * WHY IT IS PURE AND SEPARATE. Every function here takes a string and returns a string (or null) —
 * no database, no environment, no Nest. That is what makes the matching rules assertable, and it is
 * why `UsersService.findByPhone` is allowed to be a query plus a call into this module: the rules
 * live in one tested place instead of inside a query builder.
 *
 * WHAT "CANONICAL" MEANS HERE: an E.164-shaped `+` followed by 8–15 digits, with the three Iranian
 * spellings of the same number collapsed onto the country code:
 *
 *   09123456789      (national, leading zero)   -> +989123456789
 *   9123456789       (national, no zero)        -> +989123456789
 *   989123456789     (country code, no plus)    -> +989123456789
 *   00989123456789   (international prefix)     -> +989123456789
 *
 * ANYTHING ELSE IS NOT GUESSED. A number that does not reduce to 8–15 digits is `null`, never a
 * best effort: a recovery code sent to a number assembled by a tolerant parser is a code sent to
 * whoever owns the fragments.
 */

/** Fewer digits than this is not a dialable number. */
export const PHONE_DIGITS_MIN = 8;

/** E.164's own ceiling. */
export const PHONE_DIGITS_MAX = 15;

/**
 * How many rows a phone lookup may read before it gives up.
 *
 * `User.phone` is neither unique nor indexed (the profile validator never promised either), so a
 * lookup has to narrow by what the database can filter on — the last few digits — and then compare
 * in code. The cap keeps that read bounded; exceeding it is treated as "cannot identify", which is
 * the safe answer (see `canonicalPhoneMatches`).
 */
export const PHONE_LOOKUP_CANDIDATE_LIMIT = 10;

/** How many trailing digits a lookup asks the database for. Four is selective enough to be useful. */
export const PHONE_LOOKUP_SUFFIX_DIGITS = 4;

const PERSIAN_INDIC = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';

/**
 * Persian and Arabic-Indic numerals to Latin, glyph by glyph.
 *
 * A phone number is typed on a Persian keyboard as often as not, and `\d` in JavaScript matches only
 * ASCII digits — so without this, «۰۹۱۲…» would strip to nothing and be refused as "not a number".
 */
export function toLatinDigits(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, (digit) => {
    const persian = PERSIAN_INDIC.indexOf(digit);
    return String(persian >= 0 ? persian : ARABIC_INDIC.indexOf(digit));
  });
}

/**
 * The canonical spelling of `value`, or `null` when it is not a dialable number.
 *
 * The Iranian rules are applied in the order a person's own number is written locally, so a number
 * that merely LOOKS like a foreign one is not silently re-homed: the `98` country-code rule demands
 * exactly twelve digits, and the leading-zero rule exactly eleven.
 */
export function canonicalPhone(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;

  let digits = toLatinDigits(value).replace(/\D/g, '');
  if (digits.length === 0) return null;

  // The international access prefix (`00`) is not part of the number.
  if (digits.startsWith('00')) digits = digits.slice(2);

  // `98912…` — the country code written without a plus.
  if (digits.length === 12 && digits.startsWith('98')) return `+${digits}`;

  // `0912…` — the national form with its trunk zero.
  if (digits.length === 11 && digits.startsWith('0')) return `+98${digits.slice(1)}`;

  // `912…` — the national form as people usually write it in a chat message.
  if (digits.length === 10 && digits.startsWith('9')) return `+98${digits}`;

  // Everything else has to stand on its own: an E.164 number, or nothing.
  if (digits.length >= PHONE_DIGITS_MIN && digits.length <= PHONE_DIGITS_MAX) return `+${digits}`;
  return null;
}

/**
 * The trailing digits a lookup may ask the database for, or `null` for an unusable value.
 *
 * This is a NARROWING HINT, not a match: the stored number may spell its own separators, so the
 * query is `phone endsWith <suffix>` and the decision is then made by `canonicalPhone` below.
 */
export function phoneLookupSuffix(value: string | null | undefined): string | null {
  const canonical = canonicalPhone(value);
  if (!canonical) return null;
  const digits = canonical.replace(/\D/g, '');
  return digits.length >= PHONE_LOOKUP_SUFFIX_DIGITS
    ? digits.slice(-PHONE_LOOKUP_SUFFIX_DIGITS)
    : null;
}

/**
 * THE ONE MATCHING RULE: a candidate matches when its stored number canonicalises to the same number.
 *
 * It returns the matched row only when EXACTLY ONE candidate matches. Two accounts that share a
 * number are a real possibility (a shared office line, a recycled SIM), and posting one account's
 * six-digit code to a number that identifies two accounts would hand it to whoever answers — so an
 * ambiguous number is treated as "not identifiable" and answered with the same neutral sentence as
 * an unknown one.
 */
export function canonicalPhoneMatches<T extends { phone?: string | null }>(
  candidates: readonly T[],
  value: string | null | undefined
): T | null {
  const target = canonicalPhone(value);
  if (!target) return null;

  const matches = candidates.filter((candidate) => canonicalPhone(candidate.phone) === target);
  return matches.length === 1 ? matches[0] : null;
}
