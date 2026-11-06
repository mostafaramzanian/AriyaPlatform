/**
 * PHASE SEARCH-CORRESPONDENCE-3: AN ATTACHMENT'S FILE NAME, AS SEARCHABLE TEXT.
 *
 * WHAT THIS FILE IS, AND WHAT IT IS DELIBERATELY NOT
 * --------------------------------------------------
 * It turns ONE already-authorized display file name into the text of ONE search passage. It is not a parser, it
 * is not an extractor, and it never touches a file: the bytes of an attachment are not read here or anywhere
 * else in this phase. `LetterAttachment.fileName` is the whole input, and that is the point — the field is
 * already shown to every caller who can see the letter (`GET /correspondence/:id/attachments` returns it, and
 * the module's own list projections carry `firstAttachment.fileName`), so indexing it discloses nothing to
 * anyone the module does not already show it to.
 *
 * WHY IT DOES NOT NORMALIZE, EVEN THOUGH ITS OUTPUT IS SEARCHED
 * ------------------------------------------------------------
 * The obvious move — strip ZWNJ, fold ی/ك, map ۰-۹ to 0-9 — is the WRONG one, and it is the mistake this
 * comment exists to prevent. The platform already normalizes every projection through its ONE pipeline:
 * `SearchSourceService.project` calls `buildSearchText(record.searchContent)`, the same function the query path
 * uses, so the index and the query can never disagree about what a word is. A second, local Persian normalizer
 * here would be a SECOND answer to that question — the two would agree until the day either changed, and the
 * symptom would be a file name that is indexed but unfindable. So this function returns the file name's own
 * characters (sanitized, not normalized) and lets the existing normalizer do its job, exactly once.
 *
 * WHAT IT REMOVES, AND WHY EACH REMOVAL IS NOT COSMETIC
 * ----------------------------------------------------
 * The stored name is already bounded by the upload path's own `safeFileName` (basename only, ASCII-folded,
 * ≤120 characters), but a projection helper that TRUSTS its input is one careless future write path away from
 * putting something into the shared index that never should have been there. So the exclusions are re-applied
 * here, independently:
 *
 *   * DIRECTORY COMPONENTS ARE NOT PART OF A NAME. Everything before the last `/` or `\` is dropped, so a
 *     legacy row holding `../../etc/passwd` indexes `passwd` — a file name, not a path. The traversal is not
 *     "sanitized into" the index; it is not the name at all.
 *   * CONTROL CHARACTERS, NULL BYTES AND LINE TERMINATORS ARE DROPPED. They cannot be typed into a name, they
 *     carry no search value, and a raw CR/LF in indexed text is how a log line or a downstream consumer gets
 *     split in two. ZWNJ (U+200C) and the bidi marks are NOT control characters and are deliberately KEPT:
 *     they are meaningful Persian orthography, and the platform's normalizer is what decides their fate.
 *   * RUNS OF WHITESPACE COLLAPSE TO ONE SPACE. `My   report` and `My report` are one name, and the
 *     normalizer's token split would treat the padding as two anyway.
 *   * THE RESULT IS BOUNDED. `MAX_ATTACHMENT_SEARCH_TEXT_LENGTH` is far above the upload path's own 120
 *     characters and far below the platform's per-field bound, so it can never be the limit that matters while
 *     still refusing to project an unbounded string if a future column allows one.
 *
 * DETERMINISTIC BY CONSTRUCTION: a pure function of the input string — no clock, no locale, no configuration,
 * no randomness. The same stored name always yields the same text, which is what lets the projection be
 * compared and the index re-built idempotently.
 */

/**
 * The longest searchable text one attachment passage may carry.
 *
 * NOT a display limit and NOT the platform's per-field bound (2 000): it is roughly twice the upload path's
 * own hard cap of 120 characters, which leaves room for a name that is legitimately long without letting a
 * hypothetical future column make one index row unbounded.
 */
export const MAX_ATTACHMENT_SEARCH_TEXT_LENGTH = 200;

/**
 * Characters that are removed wherever they appear: C0/C1 controls, DEL, the Unicode line/paragraph
 * separators (which are NOT `\s`-only whitespace for every consumer), and the byte-order mark.
 *
 * Written as an explicit code-point class rather than `\p{Cc}` because it must ALSO exclude U+2028/U+2029,
 * which Unicode classifies as separators rather than controls — and being explicit is what makes the rule
 * reviewable.
 */
// eslint-disable-next-line no-control-regex
const DROPPED_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]/g;

/**
 * The searchable text of one attachment's display file name, or `null` when there is none.
 *
 * `null` is a real answer and every caller must treat it as "this attachment has no passage": a name that
 * sanitizes to nothing (an empty string, a run of separators, a lone control character) would project a row
 * whose `searchText` is blank — which the database's own `SearchDocument_searchText_nonblank` CHECK refuses,
 * making the platform report the whole batch as written while this row silently is not. Refusing to mint the
 * record is the honest form of that case.
 */
export function letterAttachmentSearchText(fileName: string | null | undefined): string | null {
  if (typeof fileName !== 'string' || fileName.length === 0) return null;

  const withoutControlCharacters = fileName.replace(DROPPED_CHARACTERS, '');

  // The BASENAME, not the path. `split` on both separators rather than a regular expression, because a
  // character class is easy to get subtly wrong across platforms and this cannot be.
  const segments = withoutControlCharacters.split(/[/\\]/);
  const basename = segments[segments.length - 1] ?? '';

  const collapsed = basename.replace(/\s+/gu, ' ').trim();
  if (collapsed.length === 0) return null;

  return collapsed.slice(0, MAX_ATTACHMENT_SEARCH_TEXT_LENGTH);
}
