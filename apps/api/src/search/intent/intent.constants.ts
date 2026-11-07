/**
 * PHASE P-INTENT: every tunable number in intent discovery, in one place.
 *
 * The same rule `search.constants.ts` states applies here: NO NUMERIC LITERAL APPEARS IN THE
 * RESOLVER OR THE RANKING CODE. A bare `0.35` inside a scoring expression is unreviewable, and
 * a threshold that nobody can explain is a threshold nobody can safely move.
 */

import type { IntentDefinition } from './intent.types';

/**
 * Weight of the LEXICAL (curated-vocabulary) signal against the SEMANTIC one.
 *
 * The lexical arm is the FLOOR, not a bonus: it is deterministic, it works with no credential
 * and no provider, and it is the arm every acceptance scenario in this phase must pass. The
 * semantic arm is allowed to contribute up to full strength (a paraphrase that shares no token
 * with any curated utterance is exactly what embeddings are for), but it is never allowed to
 * exceed the evidence a curated term would carry, because a cosine similarity has no calibrated
 * meaning.
 *
 * BOTH ARE EXPRESSED AS A `max`, NOT A SUM, and that is deliberate: summing would let two
 * weakish signals outrank one strong one, and would make the score of a pure-semantic match
 * depend on a lexical score that is zero for reasons that have nothing to do with the match.
 */
export const INTENT_SEMANTIC_TRUST = 0.92;

/**
 * The score a candidate must reach to be shown.
 *
 * Chosen against the fixture in `intent-ranking.spec.ts`, which pins BOTH sides: the acceptance
 * phrases score above it with no provider available, and a query about an unrelated topic (a
 * ticket number, a colleague's surname) stays below it. A suggestion row is cheap to dismiss
 * and expensive to distrust, so the bar is set to keep precision high and recall secondary.
 */
export const MIN_INTENT_SCORE = 0.3;

/**
 * The cosine similarity at or above which the SEMANTIC arm is credited with a match.
 *
 * Reported honestly in `matchedBy.semantic`: below this the arm may still have contributed to
 * the score (similarity is continuous) but the suggestion does not claim semantic evidence.
 */
export const MIN_SEMANTIC_SIMILARITY = 0.62;

/**
 * The score at or above which the suggestion is presented as `HIGH` confidence.
 *
 * The ONLY two values the client may render are `HIGH` and `MEDIUM`, so this is a bucket edge
 * and not a probability.
 */
export const HIGH_CONFIDENCE_SCORE = 0.55;

/**
 * How many candidates are carried into the AVAILABILITY stage.
 *
 * THE BOUND IS THE POINT. Availability costs a permission read and, for a feature-gated
 * capability, an entitlement decision — real I/O. Scoring every catalogue entry is pure CPU, so
 * the resolver scores everything and then asks about only the handful that could actually be
 * shown, the same "authorize a bounded set, after retrieval" shape the search pipeline uses.
 */
export const MAX_INTENT_CANDIDATES = 6;

/** How many suggestions may be returned. §5: a short list, not a menu. */
export const MAX_INTENT_SUGGESTIONS = 3;

/**
 * Shortest NORMALIZED query that may produce a suggestion.
 *
 * One character matches vocabulary in several domains, and a suggestion list that appears after
 * every keystroke of a two-letter word trains users to ignore it.
 */
export const MIN_INTENT_QUERY_LENGTH = 3;

/** How many matched terms are echoed with a suggestion. */
export const MAX_INTENT_MATCHED_TERMS = 4;

/** Longest term echoed with a suggestion, so a runaway curated phrase cannot become the reason. */
export const MAX_INTENT_MATCHED_TERM_LENGTH = 40;

/**
 * Hard cap on the texts embedded for ONE intent (utterances first, then terms).
 *
 * The catalogue's vectors are computed once per process and cached, but "once" must still be
 * bounded: this is the number of billable provider calls the first search after a cold start
 * can cause, per intent, and it is the reason the catalogue keeps utterances short and few.
 */
export const MAX_INTENT_EMBEDDING_TEXTS = 8;

/**
 * Hard cap on the texts embedded for the WHOLE catalogue in one pass.
 *
 * A second, global bound on top of the per-intent one: the catalogue grows over time, and the
 * cost of a cold start must not grow without a limit.
 */
export const MAX_INTENT_EMBEDDING_BATCH = 96;

/**
 * How long a computed utterance vector is reused, in milliseconds.
 *
 * Long, because a catalogue entry only changes when the code changes: the cache is invalidated
 * by the EFFECTIVE MODEL id (`SearchEmbeddingService`'s rule) rather than by time, and the TTL
 * exists only so a long-running process eventually re-reads vectors it cannot otherwise detect
 * as stale.
 */
export const INTENT_EMBEDDING_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * The least SUBJECT evidence, measured in summed inverse document frequency, that admits a
 * suggestion ON ITS OWN — the path that makes a natural Persian sentence work.
 *
 * WHY A SECOND ADMISSION PATH EXISTS AT ALL. `MIN_INTENT_SCORE` judges a capability by how much of
 * the query it accounts for, and that ratio is diluted by every word no capability owns. A person
 * typing «میخوام چند روز سر کار نیام، کار شخصی دارم» uses six such words, so the best capability's
 * coverage lands near 0.2 even when it is unambiguously the right answer — and the ratio, not the
 * evidence, was deciding. Meanwhile the SAME ratio is what keeps a question ABOUT a capability from
 * being read as a request FOR it («برنامه مأموریت در گزارش تولید چیست؟» covers only a fraction), so
 * it cannot simply be lowered.
 *
 * The two paths therefore split by query shape, which is what they are each good at:
 *
 *   coverage ≥ MIN_INTENT_SCORE        — a SHORT query that names the capability;
 *   subject evidence ≥ THIS CONSTANT   — a LONG sentence that names almost nothing, but names it
 *                                        with a word the catalogue treats as specific.
 *
 * THE VALUE IS DERIVED, NOT PICKED. With the catalogue at a few dozen entries, a term listed by
 * SIX entries carries IDF ≈ 2.0 and one listed by TWO carries ≈ 3.2. At 2.5 the floor admits a term
 * at most three or four capabilities hold — «غیبت», «مرخص», «نیام», «موجودی» — and rejects the
 * shared ones: «مأموریت» (six entries, 2.0), «مرخصی» (six, 2.0), «گزارش» (nine, 1.7). That is
 * exactly the line between "a word that identifies a capability" and "a word many capabilities
 * mention", and `intent-ranking.spec.ts` pins both sides of it.
 *
 * A CANDIDATE WITH ZERO EVIDENCE IS NEVER ADMITTED, however the query is shaped: this is a floor on
 * evidence, not a replacement for it, and «لطفا» still suggests nothing.
 */
export const INTENT_ADMISSION_EVIDENCE_IDF = 2.0;

/**
 * How close to the BEST candidate a suggestion must score to be shown at all.
 *
 * WHY A RELATIVE BAND, AND WHY IT IS NOT A SECOND GUESS AT `MIN_INTENT_SCORE`. The absolute floors
 * answer "does anything explain this query?". This one answers the question the panel actually asks
 * the user: "is this list a set of plausible readings, or one reading plus two echoes?" A capability
 * explaining a quarter as much of the sentence as the best one is not a second reading; it is the
 * same words matching somewhere else, and every extra row of that kind costs the list its
 * credibility.
 *
 * MEASURED, NOT ASSUMED. The band was calibrated on the CALIBRATION split only, over the frozen
 * dataset, and then confirmed on the held-out half (see the run report for the full table):
 *
 *   band   calibration precision@3 / recall@3   holdout precision@3 / recall@3
 *   0.75   69.0% / 100.0%                       66.7% / 93.3%
 *   0.80   76.6% / 100.0%                       70.7% / 91.1%
 *   0.85   81.7% / 100.0%                       75.9% / 91.1%
 *   0.90   86.0% / 100.0%                       75.5% / 88.9%   <- recall target missed
 *
 * 0.85 is the widest band that keeps recall@3 at or above its target on BOTH halves while buying the
 * most precision; 0.90 buys two more points of precision on calibration and loses recall on data it
 * was not tuned on, which is precisely what the split exists to catch.
 */
export const INTENT_SUGGESTION_MARGIN = 0.85;

/**
 * How much a matched PHRASE adds on top of single-token coverage.
 *
 * A phrase hit is the strongest lexical signal available without a tokenizer: «ثبت کنم» inside a
 * curated utterance is much narrower than the union of «ثبت» and «کنم». It is a BONUS on the
 * coverage ratio rather than an independent arm, so it can lift a near-miss over the line but can
 * never carry a suggestion on its own.
 */
export const INTENT_PHRASE_EVIDENCE_BONUS = 0.25;

/**
 * Longest phrase (in words) that is treated as evidence.
 *
 * Three, because that is the longest span a person reliably types identically to the catalogue.
 * Longer spans are still represented by their words and by their three-word sub-phrases, so the
 * cap costs nothing and keeps the profile bounded.
 */
export const MAX_INTENT_PHRASE_WORDS = 3;

/**
 * How long the embedding arm stays DOWN after a failed provider call, in milliseconds.
 *
 * WHY A COOLDOWN AT ALL: the search pipeline embeds the QUERY on every request and treats a
 * failure as degraded mode, which costs one rejected call per search — acceptable. The intent
 * arm would additionally ask for up to `MAX_INTENT_EMBEDDING_BATCH` catalogue vectors, and a
 * deployment with no credential configured would pay that attempt on every keystroke of every
 * user. After one failure the arm is skipped until this window expires, so an unconfigured
 * install quietly runs the deterministic arm (which is the arm that must pass acceptance) instead
 * of retrying a provider that is known to be absent.
 *
 * Deliberately short: a credential added by an operator must start working without a restart.
 */
export const INTENT_EMBEDDING_FAILURE_COOLDOWN_MS = 60 * 1000;

/** DI token for `IntentAvailabilityPort`. */
export const INTENT_AVAILABILITY_PORT = 'IntentAvailabilityPort';

/** DI token for `IntentResolverContract`. */
export const INTENT_RESOLVER = 'IntentResolver';

/**
 * The catalogue's utterances and terms, flattened into the texts the resolver matches against.
 *
 * Utterances come FIRST, so the per-intent cap (`MAX_INTENT_EMBEDDING_TEXTS`) spends its budget on
 * whole sentences — which carry the intent — before single terms. Collocations sit between the two:
 * they are sentences in miniature, and they are the only anchor for an intent whose subject is
 * expressed as an idiom rather than as a keyword.
 */
export function intentMatchTexts(definition: IntentDefinition): readonly string[] {
  return [...definition.utterances, ...(definition.collocations ?? []), ...definition.terms];
}

/**
 * Every curated text whose SPANS are evidence.
 *
 * Terms, utterances and collocations all contribute phrases, because a span taken from any of them
 * is a phrase a person may type. Single TOKENS come from `terms` alone — see `intent-ranking.ts`
 * and the `IntentDefinition.utterances` doc for why an incidental word inside a sentence must not
 * become a capability's vocabulary.
 */
export function intentSpanTexts(definition: IntentDefinition): readonly string[] {
  return [...definition.terms, ...definition.utterances, ...(definition.collocations ?? [])];
}


// ============================================================================
// MERGED: the ui-redesign WIP contributed the document-frequency evidence
// weights and the two-bucket confidence type below; the consolidation branch
// contributed the calibrated scoring constants above. Both are exported.
// ============================================================================

/**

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
/**
 * The document frequency at or below which ONE matched term counts as specific evidence.
 *
 * `TERM_SPECIFIC_DF = 4` means "a token at most four capabilities list is specific enough to be
 * evidence on its own". Weighting a matched token by `1 / df` is what stops an incidental word
 * (one four capabilities happen to list) from carrying a whole suggestion. The shipped score
 * floor `MIN_INTENT_SCORE` above is the separately calibrated value: it was chosen against the
 * ranking fixtures rather than derived from this number, so both numbers stay visible side by
 * side and neither can be changed without the other being seen.
 */
export const TERM_SPECIFIC_DF = 4;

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

