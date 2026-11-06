/**
 * PHASE SEARCH-CORRESPONDENCE-11: A LETTER'S OFFICIAL DATE, AS SEARCHABLE TEXT.
 *
 * WHAT THIS FILE IS, AND WHAT IT IS DELIBERATELY NOT
 * --------------------------------------------------
 * It turns ONE already-authorized fact — `Letter.letterDate`, the date the organization put ON the letter — into
 * the text of ONE search passage. It reads nothing else, it takes no clock, no locale and no configuration, and
 * it is a pure function of its argument, so the same stored instant always yields the same text. That is what
 * lets the projection be compared, the index be rebuilt idempotently, and the operator's reconciliation script
 * re-derive the same value without importing the adapter.
 *
 * WHY THE DATE IS THE JALALI KEY, AND NOT A FORMATTED SENTENCE
 * -----------------------------------------------------------
 * The workspace states this date in the Persian calendar EVERYWHERE it states it at all, and always in the same
 * numeric shape:
 *
 *   * the letter page, the printed letter and the lists render it with `formatCorrDate`
 *     (`apps/web/src/lib/correspondence-api.ts`, `Intl.DateTimeFormat('fa-IR-u-ca-persian', …)` with
 *     `year: 'numeric'`, `month: '2-digit'`, `day: '2-digit'`), i.e. `YYYY/MM/DD` in PERSIAN digits;
 *   * the composer's date field and the API's own wire contract use the SAME day written with LATIN digits —
 *     `formatJalaliDateKey` / `parseJalaliDateKey` (`src/calendar/jalali.util.ts`), `1405/01/01` — and
 *     `letterDateToInstant` (`correspondence.service.ts`) is the one function that stores it.
 *
 * The two spellings differ only in DIGIT SCRIPT, and the platform's one normalizer (`normalizeSearchText`) folds
 * Arabic-Indic and Extended Arabic-Indic digits to ASCII on BOTH the index and the query path. So projecting the
 * ASCII key makes the printed date and the typed date the SAME tokens, and this file indexes exactly what the
 * workspace says instead of inventing a third representation.
 *
 * WHY BOTH SPELLINGS, AND WHY IN ONE FIELD
 * ----------------------------------------
 * `plainto_tsquery` (the lexical arm) ANDs every token of the query, so a query finds this passage only if EVERY
 * token it produces is in it. The canonical key `1405/01/01` tokenizes to `1405 01 01` and therefore contains no
 * token `1` at all: a person who writes the date the way people write dates — `1405/1/1` — would find nothing,
 * which is the difference between a feature and a demo. The compact spelling `1405/1/1` costs one short token run
 * and closes exactly that hole.
 *
 * It is ONE FIELD, not two passages: the platform bounds a record's `searchContent` at `MAX_SEARCH_CONTENT_FIELDS`
 * (eight) and each field at 2 000 characters, and this text is twenty characters. Two passages for one day would
 * mean two vectors and one more embedding call for a value that carries no meaning to embed.
 *
 * WHY NO DATE IS ADDED TO THE IDENTIFIER CONTRACTS, WHICH IS THE MISTAKE THIS PHASE REFUSES
 * ----------------------------------------------------------------------------------------
 * `src/search/identifier-domains.ts` states that a recognised identifier is a HARD CONSTRAINT on the namespace
 * that carries it: for every candidate in an owned namespace, the identifier arm becomes the ONLY retrieval path.
 * That rule is right for a code, because a code names ONE row that must be able to satisfy it. A DATE NAMES A
 * DAY: dozens of letters carry it, none of them "is" it, and a `phraseto_tsquery` adjacency claim about it would
 * silence the semantic arm for every date-shaped query while asserting an identity that does not exist. So the
 * date is indexed as ORDINARY TEXT and matched by the ordinary lexical arm, and `QUERY_IDENTIFIER_FORMATS` is not
 * touched.
 *
 * THE TIME ZONE IS NOT A DETAIL
 * ----------------------------
 * `letterDate` is stored as MIDNIGHT AT THE START OF THE JALALI DAY IN `Asia/Tehran` (`letterDateToInstant` calls
 * `jalaliWallTimeToInstant(…, 0, 0)`), so recovering the day MUST read the instant in that same zone: `00:00
 * Tehran` is `20:30` of the PREVIOUS day in UTC, and a UTC read would project a date one day early for every
 * letter — a defect that would look like a wrong date rather than like a bug. `instantToJalaliDate` therefore
 * receives `APP_TIME_ZONE` explicitly, and the unit spec pins the boundary with an instant that would move if the
 * argument were dropped.
 *
 * WHAT IS NOT INDEXED, STATED SO THE BOUNDARY IS A DECISION AND NOT AN OMISSION
 * ---------------------------------------------------------------------------
 *   * NO GREGORIAN SPELLING. The workspace never states the official date in the Gregorian calendar, so
 *     `2026-03-21` is not a spelling of this value anybody can read off the screen.
 *   * NO MONTH NAME. A Persian month name would make one common word retrieve every letter of one month of one
 *     year — a recall change nobody asked for, and one indistinguishable from a body match.
 *   * NO OTHER DATE. `sentAt`, `createdAt` and `scheduledAt` are events, not the letter's own date; the card's
 *     display timestamp already falls back through them (`letterSearchTimestamp`) and that fallback is not an
 *     identity.
 */

import {
  APP_TIME_ZONE,
  formatJalaliDateKey,
  instantToJalaliDate,
} from '../../calendar/jalali.util';

/**
 * The searchable text of one letter's official date, or `null` when the letter states none.
 *
 * THE JALALI BOUNDARY IS THE CALENDAR MODULE'S, NOT A COPY OF IT: `instantToJalaliDate` and
 * `formatJalaliDateKey` are pure date arithmetic with no database, no Prisma and no Core client, and
 * `letter-number.service.ts` already reuses them for the number's Jalali year. A second conversion here would be
 * exactly the drift that module exists to prevent, and the symptom would be a letter that is numbered one year
 * and dated another.
 *
 * `null` IS A REAL ANSWER AND EVERY CALLER MUST TREAT IT AS "this letter has no date passage": `Letter.letterDate`
 * is nullable and a DRAFT carries none, so an absent date must project NO row rather than a row whose text is
 * blank — `SearchDocument.searchText` has a non-blank CHECK, and a silent per-row refusal reported as a written
 * batch is the failure mode that refusing to mint the record avoids. A value that is not a usable `Date` is
 * folded into the same answer instead of throwing: the projection runs inside a lifecycle hook that must not fail
 * a committed correspondence write because one column reads unexpectedly.
 */
export function letterDateSearchText(letterDate: Date | null | undefined): string | null {
  if (!(letterDate instanceof Date)) return null;
  if (Number.isNaN(letterDate.getTime())) return null;

  const jalali = instantToJalaliDate(letterDate, APP_TIME_ZONE);

  // The canonical key first — what the composer accepted and what the API contract calls the value — then the
  // compact spelling a person actually types. Both are the SAME day, and the normalizer folds the digits of
  // either, so a query in Persian digits matches the same tokens.
  //
  // WHEN THE TWO COINCIDE THEY ARE PROJECTED ONCE. A date whose month and day are both two-digit
  // (`1405/12/29`) has ONE spelling, and repeating it would put the same six tokens in the field twice for no
  // gain — so the text is the DISTINCT spellings of the day, which is one or two short token runs.
  const canonical = formatJalaliDateKey(jalali);
  const compact = `${jalali.jy}/${jalali.jm}/${jalali.jd}`;

  return compact === canonical ? canonical : `${canonical} ${compact}`;
}