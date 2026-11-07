/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): the DETERMINISTIC matcher.
 *
 * A PURE FUNCTION OF (query, prepared catalogue, index). No request context, no database, no
 * provider, no clock, no randomness — which is what makes every claim it produces reproducible and
 * unit-testable without Nest, and what makes "why did this suggestion appear?" answerable from the
 * returned object alone.
 *
 * TWO ARMS, AND THEY ARE MUTUALLY EXCLUSIVE BY CONSTRUCTION
 * -------------------------------------------------------
 *   VOCABULARY (HIGH)  a curated SPAN occurs in the query, or a curated TERM token equals a query
 *                      token. Weighted by document frequency, so a word four capabilities list
 *                      carries a quarter of the weight of one that only one lists.
 *   PREFIX     (MEDIUM) nothing specific matched, and the query's FINAL token is a PREFIX of a
 *                      curated word — «مر» → «مرخصی». This is the incremental-typing case, and it
 *                      is why the panel can offer a capability before the word is finished.
 *
 * PREFIX IS CONSULTED ONLY WHEN THE VOCABULARY ARM FOUND NOTHING, and that is a decision rather
 * than an optimization: prefix evidence is a statement about SPELLING, so an entry that already
 * matched a whole word or an idiom must be reported with that stronger evidence and HIGH
 * confidence. Mixing the two would let a prefix add weight to an entry that did not need it, and
 * the `confidence` bucket would then mean nothing.
 *
 * THE SEMANTIC ARM IS ABSENT, DELIBERATELY AND VISIBLY. `IntentResolutionInput.queryEmbedding` is
 * accepted by the resolver and `IntentMatchEvidence.semantic` is always `false`, because an
 * utterance-embedding arm needs a SECOND vector index (one row per curated utterance, plus its own
 * indexer and its own re-embedding cost on every catalogue edit) and no such table exists.
 * Reporting `semantic: true` without one would be a lie in the response, so the field is present
 * and honest instead. When that index exists, this is the module that gains an arm.
 */

import {
  INTENT_CONFIDENCE,
  MIN_INTENT_SCORE,
  PREFIX_EVIDENCE_WEIGHT,
  SPAN_EVIDENCE_WEIGHT,
  TERM_SPECIFIC_DF,
  type IntentConfidence,
} from './intent.constants';
import {
  containsSpan,
  prefixExpansions,
  vocabularyTokens,
  type VocabularyIndex,
} from './intent-vocabulary';
import { MIN_PREFIX_LENGTH } from '../search.constants';
import type { IntentDefinition } from './intent.types';

/**
 * One catalogue entry with its vocabulary already normalized.
 *
 * BUILT ONCE, AT STARTUP, rather than per query: normalizing fifteen curated strings on every
 * keystroke is work that cannot produce a different answer, and the catalogue is immutable. It is
 * plain data, so `rankIntents` stays pure and a test can hand-build a two-entry catalogue.
 */
export interface PreparedIntent {
  readonly definition: IntentDefinition;
  /** Normalized single-word vocabulary, as a set for O(1) membership. */
  readonly termTokens: ReadonlySet<string>;
  /** Normalized multi-word spans (utterances plus collocations), deduplicated. */
  readonly spans: readonly string[];
  /**
   * The distinct tokens that make up the terms AND the spans. Used ONLY by the prefix arm: a
   * prefix should reach «مرخصی» whether the catalogue lists it as a term or inside «درخواست
   * مرخصی», because from the caller's side those are the same word.
   */
  readonly vocabularyWords: readonly string[];
}

/** One candidate suggestion, before availability is asked. */
export interface IntentMatch {
  readonly definition: IntentDefinition;
  readonly score: number;
  readonly confidence: IntentConfidence;
  /** Matched curated vocabulary tokens, most specific first. Empty for a prefix-only match. */
  readonly matchedTerms: readonly string[];
  /** Which arm produced it. Reported so the reason text and the evidence flag can agree. */
  readonly evidence: 'vocabulary' | 'prefix';
}

/** Normalizes the catalogue once. Pure, so the result can be cached by the caller. */
export function prepareIntents(catalogue: readonly IntentDefinition[]): PreparedIntent[] {
  return catalogue.map((definition) => {
    const terms = new Set<string>();
    for (const term of definition.terms) {
      for (const token of vocabularyTokens(term)) terms.add(token);
    }

    const spans = new Set<string>();
    for (const span of [...definition.utterances, ...(definition.collocations ?? [])]) {
      const normalized = vocabularyTokens(span).join(' ');
      if (normalized) spans.add(normalized);
    }

    const words = new Set<string>(terms);
    for (const span of spans) {
      for (const token of span.split(' ')) words.add(token);
    }

    return { definition, termTokens: terms, spans: [...spans], vocabularyWords: [...words] };
  });
}

/**
 * Scores every prepared entry against one normalized query and returns the admissible ones, best
 * first.
 *
 * TIES ARE BROKEN BY `priority` AND THEN BY `id`, never by catalogue order: two entries that
 * genuinely score the same must be ordered by the declared preference, and the final `id`
 * comparison is what makes the output stable across runs — a property the response contract needs
 * and that insertion order would satisfy today and break tomorrow.
 */
export function rankIntents(
  normalizedQuery: string,
  prepared: readonly PreparedIntent[],
  index: VocabularyIndex
): IntentMatch[] {
  const queryTokens = vocabularyTokens(normalizedQuery);
  if (queryTokens.length === 0) return [];

  const paddedQuery = queryTokens.join(' ');
  const finalToken = queryTokens[queryTokens.length - 1];

  // THE SAME MINIMUM-PREFIX POLICY THE RETRIEVAL ARM APPLIES, and it has to be applied here too:
  // a one-character prefix is not a search. Without this, a query of two one-letter words («م ر»)
  // would pass the query-length floor and then expand a single letter across the whole catalogue.
  const prefixEligible = finalToken.length >= MIN_PREFIX_LENGTH;

  // HOW AMBIGUOUS THE PREFIX IS, computed once for the whole query rather than per entry: the
  // number of entries whose vocabulary contains a word starting with it. «مر» reaches one
  // capability and «نا» reaches several, so the same prefix evidence should weigh more in the
  // first case than in the second.
  const prefixDf = prefixEligible
    ? prepared.filter((entry) => prefixExpansions(entry.vocabularyWords, finalToken).length > 0)
        .length
    : 0;

  const matches: IntentMatch[] = [];

  for (const entry of prepared) {
    const spanWeights: number[] = [];
    for (const span of entry.spans) {
      if (!containsSpan(paddedQuery, span)) continue;
      spanWeights.push(SPAN_EVIDENCE_WEIGHT / Math.max(1, index.spanDf.get(span) ?? 1));
    }

    const termWeights: Array<{ token: string; weight: number }> = [];
    for (const token of queryTokens) {
      if (!entry.termTokens.has(token)) continue;
      termWeights.push({ token, weight: 1 / Math.max(1, index.tokenDf.get(token) ?? 1) });
    }

    const hasVocabularyEvidence = spanWeights.length > 0 || termWeights.length > 0;

    // PREFIX ONLY WHEN NOTHING SPECIFIC MATCHED — see the module comment. `prefixExpansions`
    // already excludes the equal-length case, so an exact token can never count twice.
    const prefixWeight =
      hasVocabularyEvidence || !prefixEligible
        ? 0
        : prefixExpansions(entry.vocabularyWords, finalToken).length > 0
          ? PREFIX_EVIDENCE_WEIGHT / Math.max(1, prefixDf)
          : 0;

    const score = Math.min(
      1,
      spanWeights.reduce((sum, weight) => sum + weight, 0) +
        termWeights.reduce((sum, hit) => sum + hit.weight, 0) +
        prefixWeight
    );

    if (score < MIN_INTENT_SCORE) continue;

    const specific = termWeights.some(
      (hit) => (index.tokenDf.get(hit.token) ?? 1) <= TERM_SPECIFIC_DF
    );

    matches.push({
      definition: entry.definition,
      score,
      // HIGH is reserved for evidence about MEANING: a matched idiom, or a word few capabilities
      // claim. A prefix is evidence about spelling, so it can never be HIGH however it scores.
      confidence:
        spanWeights.length > 0 || specific ? INTENT_CONFIDENCE.HIGH : INTENT_CONFIDENCE.MEDIUM,
      matchedTerms: termWeights
        .slice()
        .sort((a, b) => b.weight - a.weight)
        .map((hit) => hit.token),
      evidence: hasVocabularyEvidence ? 'vocabulary' : 'prefix',
    });
  }

  return matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.definition.priority !== a.definition.priority) {
      return b.definition.priority - a.definition.priority;
    }
    return a.definition.id < b.definition.id ? -1 : a.definition.id > b.definition.id ? 1 : 0;
  });
}
