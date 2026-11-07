/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): every tunable number in intent suggestion.
 *
 * Same discipline as `search.constants.ts`: no numeric literal appears in the matching or ranking
 * code, and every value here carries the reason it has that magnitude. The one difference is
 * that these numbers are calibrated against a HAND-BUILT catalogue rather than against a corpus,
 * so where a value is a judgement rather than a measurement the comment says so.
 */

/**
 * How many suggestions are shown at most.
 *
 * THREE, AND THE REASON IS THE DESTINATION RATHER THAN THE MODEL. A suggestion is a claim that a
 * capability applies; the panel exists to offer the next click, not to enumerate the platform. A
 * longer list would also make the panel compete with the RESULTS, which are evidence about the
 * caller's own data and therefore more actionable than a capability name. Three fits beside a
 * search panel without a scroll region of its own.
 */
export const MAX_INTENT_SUGGESTIONS = 3;

/**
 * The document frequency at or below which ONE matched term counts as specific evidence, and the
 * score floor derived from it.
 *
 * WHY DOCUMENT FREQUENCY IS THE WEIGHT AT ALL. This is the correction the phase made to
 * vocabulary matching: a sentence in `utterances` contains incidental words («چند» in «چک
 * داخلی فلانی چند است», «در» in «نامههای در جریان»), and treating those as a capability's
 * vocabulary made a question about anything score against whichever entry happened to contain a
 * common word. Weighting every matched token by `1 / df` is the smallest fix that is not a
 * hand-tuned table: a word no other capability lists carries the most weight available, and a
 * word four capabilities list carries almost none.
 *
 * `TERM_SPECIFIC_DF = 4` therefore means "a token at most four capabilities list is specific
 * enough to be evidence on its own", and `MIN_INTENT_SCORE = 0.25` is exactly `1 / 4` — the same
 * statement written as the threshold it produces, so a reader cannot change one without seeing
 * the other. A hit weaker than this is not evidence and the entry is not suggested; nothing is
 * ever suggested because a sentence merely shared a common word.
 */
export const TERM_SPECIFIC_DF = 4;

/** The score floor, derived from `TERM_SPECIFIC_DF` rather than typed independently. */
export const MIN_INTENT_SCORE = 1 / TERM_SPECIFIC_DF;

/**
 * Evidence weights for the two arms that are NOT a single matched term.
 *
 * SPAN — a curated multi-word expression appearing in the query («مرخصی استحقاقی», «ساعت کاری»).
 * Weight 1: a collocation is evidence BY ITSELF, which is the whole reason `IntentDefinition`
 * separates `collocations` from `terms`. It is then divided by the span's own document frequency,
 * so an idiom only one capability lists outranks one three capabilities list.
 *
 * PREFIX — the phase's incremental case: the caller is still typing, so the query's final token is
 * a PREFIX of a curated word («مر» → «مرخصی») and no complete vocabulary word was matched. It is
 * deliberately much weaker than a span, and weaker than a specific term, because a prefix is a
 * statement about spelling rather than about meaning — it is what makes a suggestion appear while
 * typing, not what makes it right.
 */
export const SPAN_EVIDENCE_WEIGHT = 1;
export const PREFIX_EVIDENCE_WEIGHT = 0.25;

/**
 * The confidence bucket reported for a suggestion, as a two-value set.
 *
 * NO PERCENTAGE IS EVER DERIVED FROM `score`. `IntentSuggestionDto` documents why: a score in
 * [0,1] used for ordering is not a probability, and presenting an uncalibrated number as one is
 * exactly what the phase brief forbids. The bucket answers the only question the UI asks —
 * "was something specific matched, or is this signal?" — and the client renders it as wording.
 *
 *   HIGH   — a span matched, or at least one matched term is specific (`df <= TERM_SPECIFIC_DF`).
 *   MEDIUM — prefix-only evidence: a curated word BEGINS WITH what the caller has typed so far.
 */
export const INTENT_CONFIDENCE = {
  HIGH: 'HIGH',
  MEDIUM: 'MEDIUM',
} as const;

export type IntentConfidence = (typeof INTENT_CONFIDENCE)[keyof typeof INTENT_CONFIDENCE];
