import { normalizeSearchText } from './persian-normalize';
import { MAX_QUERY_IDENTIFIERS } from './search.constants';

/**
 * The EXACT-IDENTIFIER extraction of Global Search: which business codes a query names.
 *
 * THE DEFECT THIS FILE EXISTS FOR
 * -------------------------------
 * The lexical arm builds `plainto_tsquery('simple', <normalized query>)`, which ANDs every token.
 * Measured on the evaluation corpus (PostgreSQL 16, the generated `tsquery` printed by
 * `test/persian-record-quality.e2e-spec.ts`):
 *
 *   «کد پرسنلی E-1042»  →  'کد' & 'پرسنلی' & 'e' & '1042'      → no row in the corpus
 *
 * The document holds `e` and `1042` — it holds NEITHER «کد» NOR «پرسنلی», because those words
 * describe the code rather than appearing in the record. A code that cannot be found when a human
 * wraps it in the words for it is not findable by the people who use it. THE FIX BELONGS HERE, in
 * query construction: the descriptive tokens are not deleted and the general arm is not loosened —
 * one ADDITIONAL lexical path is opened for the code itself, and the general one keeps running
 * untouched.
 *
 * WHY EXTRACTION HAPPENS ON THE RAW QUERY, BEFORE NORMALIZATION
 * -----------------------------------------------------------
 * Normalization (`persian-normalize.ts`) turns every punctuation character into a SPACE, deliberately,
 * because `پشتیبانی/فنی` must stay two tokens. That is exactly right for words and exactly wrong for
 * a code: after it, `E-1042` and the two words `E 1042` are the same string, and the boundary that
 * made the code a code is gone. So the candidate is read from the RAW text, canonicalized, and only
 * THEN handed to the SAME normalizer to produce the token phrase the index is matched with. There is
 * no second normalization pipeline: `normalizeSearchText` is the one implementation, and this file
 * calls it.
 *
 * WHY A CLOSED SET OF FORMATS, AND NOT "LETTERS AND DIGITS"
 * ---------------------------------------------------------
 * "Looks like a code" is not a definition. Both formats below are ESTABLISHED CONTRACTS of this
 * repository, each with an owning file and its own tests:
 *
 *   `hr-code`                 the HR personnel/leave-type code contract —
 *                             `^[A-Z0-9][A-Z0-9._/-]{0,63}$`, after NFC, trim and ASCII uppercase,
 *                             with interior whitespace rejected (see the normalization note on
 *                             `Employee` in `prisma/hr/schema.prisma`). Owned by `HR_CODE_PATTERN`
 *                             in `src/modules/hr/dto/organization.dto.ts` and by
 *                             `normalizeEmployeeCode` in `src/modules/hr/dto/employee.dto.ts`.
 *                             `E-1042` is a value of this contract, and it is one of the four fields
 *                             the leave projection indexes (`leaveRequestSearchProjection`).
 *   `ticket-tracking-number`  `^TK-[0-9A-Z]{10}$`. Owned by `TRACKING_NUMBER_PATTERN` in
 *                             `src/support/tracking-number.util.ts`, and indexed by the platform's
 *                             own TICKET projection (`trackingNumber`).
 *   `correspondence-letter-number`
 *                             `^AR-[1-9][0-9]{3}-[0-9]{5}$`. Owned by `LetterNumberService` +
 *                             `formatLetterNumber` in
 *                             `src/modules/correspondence/letter-number.service.ts` (the ONLY
 *                             formatter that mints a letter number), and indexed by the Correspondence
 *                             module's own `correspondence.letter` projection. `AR-1405-00042` is a
 *                             value of this contract. See `LETTER_NUMBER_PATTERN` for why it is
 *                             tested BEFORE `hr-code`, whose shape it also satisfies.
 *
 * A candidate must satisfy one of those contracts AND — for the HR form — carry at least one ASCII
 * letter AND at least one ASCII digit. That second condition is what keeps the extraction from
 * treating ordinary text or bare numbers as identifiers:
 *
 *   «کد»  «پرسنلی»  «annual»  «approved»     — no ASCII code shape at all
 *   «1042»  «88888»  «2026-03-01»            — code shape, but NO LETTER: a number, a date, or an id
 *                                              fragment. It is left to the general lexical arm, which
 *                                              is what it was before this file existed and what it
 *                                              stays.
 *   «E-1042»  «e-1042»  «E.1042»             — accepted
 *   «AB12»  «EMP2026»  «A1»  «کد پرسنلی AB12» — accepted (separator-free; the context rule applies)
 *   «TK-ABCDEFGHJK»                          — accepted (the ticket contract allows a letters-only tail)
 *   «http://example.com/AB12»  «user123@example.com» — NOT a code: an address is masked before the scan
 *
 * THE CLOSED SET IS NOT A UNIVERSAL PARSER, and it is not claimed to be one: a source whose
 * identifiers fit neither shape cannot be reached by this arm, and adding one means adding its
 * contract here TOGETHER WITH the file that owns it. The unit spec asserts agreement with both
 * owning patterns, so this copy cannot drift from them silently.
 *
 * WHAT AN EXTRACTED IDENTIFIER IS NOT
 * -----------------------------------
 * It is a RETRIEVAL HINT. Nothing here authorizes anything: the identifier becomes one more branch of
 * the lexical arm, and the candidate it returns still passes tenant scoping, the source availability
 * gate, its owning source's authorization and the platform's snippet path exactly like every other
 * candidate. A code extracted from a query is not proof the caller may read the row.
 *
 * WHAT WAS ADDED BY PHASE IDENTIFIER-HARDENING, AND WHY
 * ----------------------------------------------------
 * TWO holes remained in the recognition itself, and one consequence moved to `identifier-domains.ts`:
 *
 *  A. SEPARATOR-FREE CODES ARE NOW RECOGNISED, WITH A CONTEXT RULE. The owner contract
 *     (`HR_EMPLOYEE_CODE_PATTERN`, `normalizeEmployeeCode`) accepts `AB12`, `EMP2026` and `A1`
 *     exactly as it accepts `E-1042` — the alphabet needs no separator — while this scanner used to
 *     require one, so a legitimate personnel number typed the way it is stored was never seen as a
 *     code at all. Recognising EVERY alphanumeric token would be worse than the hole: `Office365`,
 *     `3D` and `2026` are ordinary words and version strings. So a separator-free candidate must
 *     ALSO be identified as a code by the text around it — it is the WHOLE query, or a code CUE
 *     (`کد`, `کد پرسنلی`, `personnel`, `employee`, `code`, ...) stands immediately before it — and
 *     only then does it become an identifier. `E-1042` and every other separator spelling are
 *     UNCHANGED: they are unambiguous by shape and need no cue (see `isContextualHrCode`).
 *
 *  B. EMAIL ADDRESSES AND URLs ARE MASKED BEFORE THE SCAN. The contiguity that makes `AB12` findable
 *     also made `http://example.com/AB12` parse as the code `EXAMPLE-COM-AB12` — measured, on the
 *     previous revision, and it is not a code anybody typed. Addresses are now blanked in one pass
 *     before any candidate is read, so a value that arrives inside a link or an address is not a
 *     code. `user123@example.com` and `http://example.com` are the tests.
 *
 * Neither addition changes WHICH tokens a candidate normalizes to, and neither hands the identifier
 * arm a second lexical path: `AB12` is matched as the phrase `ab12`, `E-1042` as `e 1042`, both
 * through `normalizeSearchText` and `phraseto_tsquery('simple', ...)`, so `AB120` still does not
 * match `AB12` and `E-10420` still does not match `E-1042`.
 */

import { QUERY_IDENTIFIER_FORMATS, type QueryIdentifierFormat } from './identifier-domains';

export { QUERY_IDENTIFIER_FORMATS };
/**
 * Which established contract recognised a candidate.
 *
 * THE VOCABULARY LIVES IN `identifier-domains.ts`, because that module also has to state WHICH
 * NAMESPACE each format owns (a recognised code constrains its own source domain — see its header),
 * and a format whose owner is declared somewhere else would be a second place to keep in step. It is
 * re-exported here because this is the module that PRODUCES the values: a caller that extracts codes
 * should not have to reach past it for the name of what it just extracted.
 */
export type { QueryIdentifierFormat };

/** One code a query names, and the phrase the index can be matched with. */
export interface QueryIdentifier {
  /** Which contract recognised it — the reason this string may be treated as a code. */
  readonly format: QueryIdentifierFormat;
  /**
   * The code in its contract's canonical spelling: NFC, separators folded to `-`, trimmed, ASCII
   * uppercase. Used for identity (two spellings of one code are one candidate) and for validation.
   */
  readonly canonical: string;
  /**
   * Its tokens, produced by the SAME normalizer the index used, joined by single spaces — the exact
   * string handed to `phraseto_tsquery('simple', ...)`. `E-1042` → `e 1042`, which is what
   * `to_tsvector('simple', ...)` holds for that code.
   */
  readonly normalizedPhrase: string;
}

/**
 * The HR code contract, mirrored from `HR_CODE_PATTERN` (`src/modules/hr/dto/organization.dto.ts`).
 * A unit test asserts the two still agree.
 */
const HR_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{0,63}$/;

/**
 * The ticket tracking-number contract, mirrored from `TRACKING_NUMBER_PATTERN`
 * (`src/support/tracking-number.util.ts`).
 *
 * THE `TK-` PREFIX IS REQUIRED HERE, AND THAT IS A DELIBERATE NARROWING. The owner's
 * `normalizeTrackingNumber` SUPPLIES the prefix when a user omits it, because that function answers a
 * dedicated lookup field whose value can only be a tracking number. A search box is not that field:
 * prefixing `TK-` to any ten characters a person typed in a sentence would invent an identifier out
 * of a fragment, which is precisely what this module must not do.
 */
const TICKET_TRACKING_NUMBER_PATTERN = /^TK-[0-9A-Z]{10}$/;

/**
 * `correspondence-letter-number` — `^AR-[1-9][0-9]{3}-[0-9]{5}$`.
 *
 * OWNED BY THE CORRESPONDENCE MODULE, NOT INVENTED HERE: the pattern is the shape
 * `LetterNumberService` mints (`AR-{JalaliYear}-{5-digit sequence}`, `formatLetterNumber`), which is
 * also the shape its own spec pins, and it is declared by that source on its descriptor
 * (`SearchSourceDescriptor.identifierFormats`). The four-digit year may not start with `0` (there is
 * no Jalali year 0xxx) and the sequence is exactly five digits because it is zero-padded to a fixed
 * width — so the pattern is as narrow as the producer, not as broad as "letters and digits".
 *
 * WHY IT IS TESTED BEFORE `hr-code` IN `formatOf`. The two shapes OVERLAP: `AR-1405-00042` starts with
 * a letter, is ASCII, and contains digits, so it satisfies `HR_CODE_PATTERN` as well. Extraction is
 * one format per candidate, and the candidate here is unambiguously a letter number — the more
 * specific producer contract must win, or a letter-number query would be read as a claim about HR's
 * rows (see `identifier-domains.ts`).
 *
 * WHAT IT DELIBERATELY DOES NOT MATCH. A bare `1405`, a Jalali date (`1405/03/01`), an HR code with an
 * `AR-` prefix that is not a letter number (`AR-12`), and every prefix or partial form
 * (`AR-1405`, `AR-1405-0042`, `1405-00042`) are NOT identifiers: the numbering contract has one exact
 * spelling, and inventing a partial-match rule here would let a fragment constrain the namespace.
 */
const LETTER_NUMBER_PATTERN = /^AR-[1-9][0-9]{3}-[0-9]{5}$/;

/**
 * A candidate: one alphanumeric run, then ZERO OR MORE separator-joined runs.
 *
 * THE `*` (not `+`) IS PHASE IDENTIFIER-HARDENING. The separator requirement used to be the whole
 * shape filter, which also discarded every separator-free code the owner contract accepts (`AB12`,
 * `EMP2026`, `A1`). What filters those out now is a NAMED RULE rather than a side effect of the
 * pattern: `formatOf` still demands a letter AND a digit, and a separator-free candidate must
 * additionally be justified by its context (`isContextualHrCode`). A bare number, a date and an
 * ordinary word are therefore rejected for a stated reason — not because they happened to lack a dash.
 */
const CANDIDATE = /[A-Za-z0-9]+(?:[ \t]*[._/\u2010-\u2015\u2212-][ \t]*[A-Za-z0-9]+)*/g;

/**
 * Email addresses and URLs, blanked BEFORE the scan.
 *
 * MEASURED ON THE PREVIOUS REVISION: `http://example.com/AB12` produced the identifier
 * `EXAMPLE-COM-AB12` — a code that exists nowhere, invented out of a link by the separator rule
 * itself, and capable of constraining the HR namespace for a query about a URL. A value that arrives
 * inside an address is not a code, and the cheapest way to say so is to remove the address before any
 * candidate is read: one bounded `replace` over a string already capped by `MAX_QUERY_LENGTH`.
 *
 * The three alternatives are the three shapes a value can hide in — a scheme (`http:`, `mailto:`), a
 * bare `www.` host, and an `@`-joined address — and each is anchored on a non-space run, so ordinary
 * text between words is untouched.
 */
const ADDRESS_LIKE = /(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+|www\.\S+|\S+@\S+\.\S+)/g;

/**
 * The words that IDENTIFY the value after them as a code: «کد پرسنلی AB12», `employee code AB12`.
 *
 * WHY A CLOSED SET AND NOT "ANY WORD FOLLOWED BY A CODE-SHAPED TOKEN". A separator-free candidate is
 * ambiguous by construction — the owner contract and `Office365` are the same shape — so the decision
 * has to come from the text. Recognising every alphanumeric token in a sentence would turn `Office365`
 * and `3D` into personnel codes, and (because a recognised format constrains the namespace that owns
 * it) it would silently suppress HR results for ordinary queries. A cue is the smallest signal that
 * the person meant a CODE, and the set is written from the vocabulary this repository's own HR
 * surfaces use: the Persian words for a personnel number and the English ones for it.
 *
 * THE ENTRIES ARE ALREADY-NORMALIZED SPELLINGS, which is what makes the membership test a `Set` lookup
 * on `normalizeSearchText`'s output rather than a second folding rule: ZWNJ is DELETED by that
 * normalizer, so «کدپرسنلی» is the token the normalizer produces and the token listed here.
 * Arabic-script spellings need no entry — `كد پرسنلي` folds to `کد پرسنلی` before the comparison.
 */
const CODE_CUES: ReadonlySet<string> = new Set([
  '\u06A9\u062F', // کد
  '\u06A9\u062F\u067E\u0631\u0633\u0646\u0644\u06CC', // کدپرسنلی (ZWNJ deleted by the normalizer)
  '\u067E\u0631\u0633\u0646\u0644\u06CC', // پرسنلی
  '\u067E\u0631\u0633\u0646\u0644', // پرسنل
  '\u06A9\u0627\u0631\u0645\u0646\u062F\u06CC', // کارمندی
  '\u06A9\u0627\u0631\u0645\u0646\u062F', // کارمند
  'code',
  'empcode',
  'employeecode',
  'employee',
  'personnel',
  'staff',
]);

/**
 * A separator, with the whitespace people put around it folded into it.
 *
 * `E – 1042` and `E-1042` are the SAME code to a human and — measurably — the same pair of tokens to
 * the index: the normalizer maps the ASCII hyphen, the Unicode hyphen, the en dash and the em dash to
 * a space and collapses whitespace, so both spellings store as `e 1042`. Folding the spacing and the
 * dash variants here therefore moves a candidate TOWARD the form the index holds, never away from it.
 *
 * U+2010–U+2015 (hyphen and dash block) and U+2212 (minus) are keyboard and copy-paste variants of
 * `-`; none can be a business code's own character, because the HR contract admits only ASCII.
 */
const SEPARATOR_SPELLING = /[ \t]*[._/\u2010-\u2015\u2212-][ \t]*/g;

/**
 * Arabic-Indic and Extended Arabic-Indic digits → ASCII.
 *
 * A Persian keyboard emits `E-۱۰۴۲` where the same person means `E-1042`, and the stored code is
 * always ASCII (the HR contract is ASCII-only), so an identifier typed with Persian digits could
 * otherwise never be recognised. This is the same fold the normalizer applies, restricted here to the
 * characters that make the difference for EXTRACTION: the phrase itself is still produced by the
 * shared normalizer.
 */
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

/**
 * Every code-shaped candidate in a query, de-duplicated, in the order they appear, capped at `limit`.
 *
 * PURE AND DETERMINISTIC: no database, no provider, no clock. The cost is one linear scan of a string
 * already bounded by `MAX_QUERY_LENGTH`, so it is safe on the query path of every search.
 */
export function extractQueryIdentifiers(
  rawQuery: string,
  limit: number = MAX_QUERY_IDENTIFIERS
): QueryIdentifier[] {
  if (typeof rawQuery !== 'string' || rawQuery.length === 0 || limit <= 0) return [];

  const foldedDigits = rawQuery.replace(ARABIC_INDIC_DIGITS, foldDigit);
  // Addresses first: no part of a link or an email may become a candidate (see `ADDRESS_LIKE`).
  const scanned = foldedDigits.replace(ADDRESS_LIKE, ' ');
  const context = scanContext(scanned);
  const identifiers: QueryIdentifier[] = [];
  const seen = new Set<string>();

  for (const match of scanned.matchAll(CANDIDATE)) {
    const identifier = toIdentifier(match[0], context);
    if (identifier === null || seen.has(identifier.canonical)) continue;

    seen.add(identifier.canonical);
    identifiers.push(identifier);

    if (identifiers.length >= limit) break;
  }

  return identifiers;
}

/**
 * What the SURROUNDING TEXT says about a separator-free candidate.
 *
 * Both fields are derived from `normalizeSearchText` — the one normalizer — so a cue typed with an
 * Arabic kaf, with a ZWNJ, with a space, or in upper case is the same cue, and no second folding rule
 * exists to drift from the index.
 */
interface ScanContext {
  /** The whole scanned query, trimmed: the "the query IS the code" case. */
  readonly trimmed: string;
  /** The normalized query's tokens, in order, for the cue test. */
  readonly tokens: readonly string[];
}

function scanContext(scanned: string): ScanContext {
  const normalized = normalizeSearchText(scanned);

  return {
    trimmed: scanned.trim(),
    tokens: normalized.length === 0 ? [] : normalized.split(' '),
  };
}

/** `\u0660`–`\u0669` and `\u06F0`–`\u06F9` are two contiguous digit runs; both map to `0`–`9`. */
function foldDigit(digit: string): string {
  const codePoint = digit.codePointAt(0) ?? 0;
  const zero = codePoint <= 0x0669 ? 0x0660 : 0x06f0;

  return String(codePoint - zero);
}

/**
 * A raw candidate → a validated identifier, or `null` when it matches no established contract.
 *
 * Returns `null` rather than throwing, so an unrecognised fragment is simply not an identifier and the
 * general lexical arm handles the query exactly as it did before this module existed.
 */
function toIdentifier(raw: string, context: ScanContext): QueryIdentifier | null {
  const canonical = raw.normalize('NFC').replace(SEPARATOR_SPELLING, '-').trim().toUpperCase();
  const format = formatOf(canonical);
  if (format === null) return null;

  // A SEPARATOR-FREE HR CODE IS ONLY A CODE WHEN THE TEXT SAYS SO. Every other format is unambiguous
  // by shape (see `isContextualHrCode` for the rule and the reason it exists).
  if (
    format === 'hr-code' &&
    isSeparatorFree(canonical) &&
    !isContextualHrCode(raw, canonical, context)
  ) {
    return null;
  }

  const normalizedPhrase = normalizeSearchText(canonical);
  if (!normalizedPhrase) return null;

  return { format, canonical, normalizedPhrase };
}

/**
 * True when the candidate reached this point without a separator: `AB12`, not `E-1042`.
 *
 * Tested on the CANONICAL form, where every separator spelling the contract admits has already been
 * folded to `-` (`SEPARATOR_SPELLING`). `-` is not in the HR alphabet's *own* set of writer-chosen
 * separators here — it IS the fold of `.`, `_`, `/` and the Unicode dashes — so "contains a `-`" is
 * exactly "the person typed a separator", which is what the context rule is about.
 */
function isSeparatorFree(canonical: string): boolean {
  return !canonical.includes('-');
}

/**
 * The disambiguation rule for separator-free codes: THE WHOLE QUERY, or A CUE IMMEDIATELY BEFORE IT.
 *
 * WHY A RULE IS NEEDED AT ALL. `AB12` and `Office365` satisfy the same owner contract, so shape alone
 * cannot separate a personnel number from a product name. Rather than guess, this requires the text to
 * say which it is, and it accepts exactly the two situations in which a reader would also be sure:
 *
 *   «AB12»                 the query is the code and nothing else — there is no other reading
 *   «کد پرسنلی AB12»       the word for a personnel number stands immediately before it
 *   «employee code AB12»   ...or the English one
 *   «office365 costs»      no cue, not the whole query: an ordinary word, not a code
 *   «3D printing»          the same: an ordinary term, not a code
 *
 * WHY "IMMEDIATELY BEFORE" AND NOT "SOMEWHERE IN THE QUERY". A cue is what makes the value after it a
 * code; a `کد` three words away belongs to a different value, and accepting it would put the decision
 * back on shape alone. The position is taken from the NORMALIZED token list — `normalizeSearchText`
 * lower-cases, folds the Arabic/Persian letter and digit variants and DELETES the ZWNJ — so `كد پرسنلي`,
 * `کدپرسنلی` and `کد پرسنلی` are one cue at one position, and the candidate's own normalized form is
 * a single token to look up (a separator-free code has nothing to split).
 *
 * THE COST, STATED: `AB12` mid-sentence without a cue is not treated as a code, so its query is served
 * by the general arms alone. That is the honest reading — «مرخصی AB12» is not a request for a code
 * lookup, and the token arm still finds a document whose text actually contains `ab12`.
 */
function isContextualHrCode(raw: string, canonical: string, context: ScanContext): boolean {
  if (context.trimmed === raw) return true;

  const token = normalizeSearchText(canonical);
  if (!token || token.includes(' ')) return false;

  for (
    let at = context.tokens.indexOf(token);
    at !== -1;
    at = context.tokens.indexOf(token, at + 1)
  ) {
    if (at > 0 && CODE_CUES.has(context.tokens[at - 1])) return true;
  }

  return false;
}

/**
 * The contract `canonical` satisfies, or `null`.
 *
 * THE HR FORM ALSO REQUIRES A LETTER AND A DIGIT, and the reason is that the contract itself is wider
 * than "a code": it admits `1160`, `R.2`, `24.7` and any ASCII word. Validating against the contract
 * alone would turn `1042`, `2026-03-01` and `annual` into identifier candidates — the "arbitrary
 * numbers and fragments" this module must not produce.
 */
function formatOf(canonical: string): QueryIdentifierFormat | null {
  // ORDER IS THE RULE: the two producer-specific, self-identifying shapes are tested before the
  // deliberately wide HR contract, which would otherwise absorb both of them.
  if (LETTER_NUMBER_PATTERN.test(canonical)) return 'correspondence-letter-number';
  if (TICKET_TRACKING_NUMBER_PATTERN.test(canonical)) return 'ticket-tracking-number';
  if (!HR_CODE_PATTERN.test(canonical)) return null;
  if (!/[A-Z]/.test(canonical) || !/[0-9]/.test(canonical)) return null;

  return 'hr-code';
}
