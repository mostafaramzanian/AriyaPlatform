/**
 * PHASE P-INTENT: the PURE scoring functions behind intent discovery.
 *
 * Everything here is deterministic and side-effect free: no DI, no I/O, no clock, no Logger. That
 * is what lets `intent-ranking.spec.ts` pin the acceptance phrases WITHOUT a provider, a database
 * or a Nest container — and the acceptance criterion for this phase is precisely that an install
 * with no embedding credential still suggests the right capability.
 *
 * THE SCORE IS AN EXPLANATION RATIO, NOT A SIMILARITY
 * ---------------------------------------------------
 * A Dice/overlap coefficient over the two token sets was rejected: it punishes a RICH catalogue
 * entry for being rich, so the best-described intents scored worst. The ratio used here is
 * asymmetric on purpose, because the question is asymmetric:
 *
 *     "how much of what the USER typed is accounted for by this capability?"
 *
 * A query whose informative tokens all land on one intent scores near 1 regardless of how many
 * other terms that intent lists; a query about a ticket number scores 0 for leave even though
 * leave's profile is large. Phrases («ثبت کنم», «مرخصی استحقاقی») then add a bounded bonus.
 *
 * IDF IS THE ONLY WEIGHTING, computed over INTENTS rather than over documents: a term listed by
 * many capabilities («لطفا», «ببینم») is framing and weighs little; a term listed by one
 * («چارت سازمانی») is decisive. Nothing is stemmed — `persian-normalize.ts` already folded the
 * characters, and a second morphological pass here would be a second definition of "same word".
 */

import { normalizeSearchText, normalizedTokens } from '../persian-normalize';
import {
  HIGH_CONFIDENCE_SCORE,
  INTENT_ADMISSION_EVIDENCE_IDF,
  INTENT_PHRASE_EVIDENCE_BONUS,
  INTENT_SEMANTIC_TRUST,
  INTENT_SUGGESTION_MARGIN,
  MAX_INTENT_MATCHED_TERMS,
  MAX_INTENT_PHRASE_WORDS,
  MIN_INTENT_SCORE,
  MIN_SEMANTIC_SIMILARITY,
} from './intent.constants';
import type { IntentDefinition, IntentMatchEvidence } from './intent.types';
import { FRAMING_VOCABULARY, intentTokenKey } from './intent-vocabulary';

/**
 * The framing vocabulary as NORMALIZED tokens, computed once.
 *
 * Multi-word framing entries are also broken into their tokens, because the comparison happens per
 * token: «ثبت کنم» must mark both «ثبت» and «کنم» as framing, or the second half of every request
 * verb would look like a subject.
 */
const FRAMING_TOKENS: ReadonlySet<string> = new Set(
  FRAMING_VOCABULARY.flatMap((term) => normalizedTokens(term))
);

/** One unit of curated evidence: a single token, or a space-joined phrase. */
export interface IntentVocabularyToken {
  /** The NORMALIZED key that is compared. For a phrase this contains spaces. */
  readonly key: string;
  /** What is echoed back to the user when this token matched. */
  readonly display: string;
  /** True when `key` is a multi-word phrase and must be matched by containment. */
  readonly phrase: boolean;
  /**
   * True when the token belongs to the platform-wide FRAMING vocabulary («میخواهم», «لطفا»,
   * «کجاست», …) rather than to this capability's subject. Framing tokens count toward coverage —
   * a query really is made of them — but never toward evidence, so a query consisting only of
   * framing cannot suggest anything. See `FRAMING_VOCABULARY` in `intent-vocabulary.ts`.
   */
  readonly framing: boolean;
}

/** One intent's evidence, prepared once (the catalogue is immutable). */
export interface IntentMatchProfile {
  readonly intentId: string;
  readonly tokens: readonly IntentVocabularyToken[];
}

/** Document frequencies over intents, so IDF never depends on the corpus or on the query. */
export interface IntentTokenIndex {
  readonly documentFrequency: ReadonlyMap<string, number>;
  readonly intentCount: number;
}

/** What the lexical arm found for one intent. */
export interface IntentLexicalEvidence {
  /** Coverage ratio in [0,1], before the phrase bonus is applied. */
  readonly coverage: number;
  /** Summed IDF of everything that matched single tokens — the EVIDENCE FLOOR is measured on this. */
  readonly evidence: number;
  /** How many curated PHRASES matched. Kept separate so the bonus can require a real span hit. */
  readonly phrases: number;
  /** Display strings of the matched tokens, most specific first. */
  readonly matched: readonly string[];
}

/**
 * Every span that is LEXICAL EVIDENCE: every window of the curated `terms`, plus each `collocation`
 * IN FULL.
 *
 * WHY NOTHING IS TAKEN FROM `utterances`. A sentence is an embedding anchor; its three-word windows
 * are not vocabulary, and treating them as such produced exactly the failure the token rule fixed one
 * level up: «کارکرد این ماه من» contributed the span «این ماه» — a phrase no capability owns — which
 * then matched «بخشنامههای این ماه رو ببینم» with the highest weight the index can give and answered
 * it with the attendance page.
 *
 * WHY A COLLOCATION CONTRIBUTES ONLY ITSELF. `normalizedPhrases` generates every window, so a curated
 * three-word collocation like «برای کار شرکت» would also register «برای کار», and THAT is a generic
 * phrase which would then score against any sentence containing «برای کار». A collocation is an
 * idiom precisely because the whole span carries the meaning; its fragments do not.
 */
function evidencePhrases(definition: IntentDefinition): string[] {
  const phrases: string[] = [];

  for (const term of definition.terms) {
    phrases.push(...normalizedPhrases(term));
  }

  for (const collocation of definition.collocations ?? []) {
    const normalized = normalizeSearchText(collocation);
    if (normalized) phrases.push(normalized);
  }

  return phrases;
}

/** The 2..MAX_INTENT_PHRASE_WORDS windows of one curated term, on its normalized form. */
function normalizedPhrases(text: string): string[] {
  const normalized = normalizeSearchText(text);
  if (!normalized) return [];

  const words = normalized.split(' ');

  // THE FULL SPAN ONLY — NOT ITS WINDOWS. A window of a curated phrase is frequently generic: the
  // two-word window of «نامه در جریان» is «در جریان», which then matched «درخواستهای چک در جریان»
  // and answered a financial question with the correspondence inbox. A curated phrase is evidence as
  // a phrase; its fragments are not vocabulary.
  return words.length >= 2 ? [normalized] : [];
}

/**
 * Prepares one intent's tokens. Pure and idempotent, so a caller may memoize it freely.
 *
 * TWO SOURCES, TWO ROLES, AND THE SPLIT IS THE CORRECTION THIS PHASE MADE.
 *
 *  - SINGLE TOKENS COME FROM ONE-WORD `terms` ALONE. Vocabulary is a curated list of the words this
 *    capability is ABOUT; an incidental word inside a curated sentence — or inside a longer phrase —
 *    is not vocabulary. Before this rule «چند» (from the directory's «شماره داخلی فلانی چند است») was
 *    a directory token with the highest weight the index can give, «در» was a token in a dozen
 *    entries, and «جدید»/«شده»/«کار» leaked out of longer terms, so a question about anything at all
 *    scored against whichever entry happened to contain a common word.
 *  - SPANS COME FROM `terms` (every window) AND FROM `collocations` (the whole idiom), never from
 *    `utterances` — see `evidencePhrases` for the failure that rule fixes.
 */
export function buildIntentMatchProfile(definition: IntentDefinition): IntentMatchProfile {
  const tokens = new Map<string, IntentVocabularyToken>();

  for (const term of definition.terms) {
    const termTokens = normalizedTokens(term);

    // ONE WORD IS A TOKEN; MORE THAN ONE WORD IS A SPAN. A multi-word term is a PHRASE somebody
    // types («حضور و غیاب», «درخواست چک جدید»), and tokenizing it would make its generic parts —
    // «شده», «جدید», «کار», «حضور» — into this capability's vocabulary, which is how «قیمت گوشی
    // جدید چنده؟» came to be answered by three request surfaces that happen to list something
    // «جدید». The span still matches the phrase in full, and the phrase's own document frequency
    // decides how much it is worth.
    if (termTokens.length !== 1) continue;

    // The COMPARISON KEY is folded (attached plurals collapse — see `intentTokenKey`); the DISPLAY
    // stays the spelling the catalogue wrote, because it is echoed back to the user.
    const key = intentTokenKey(termTokens[0]);
    if (tokens.has(key)) continue;

    tokens.set(key, {
      key,
      display: termTokens[0],
      phrase: false,
      framing: FRAMING_TOKENS.has(termTokens[0]) || FRAMING_TOKENS.has(key),
    });
  }

  for (const phrase of evidencePhrases(definition)) {
    if (!tokens.has(phrase)) {
      // A PHRASE is never framing: a span of two or three words taken from curated vocabulary
      // («ثبت مرخصی», «موجودی کالا») is subject matter even when each word alone is connective.
      tokens.set(phrase, { key: phrase, display: phrase, phrase: true, framing: false });
    }
  }

  return { intentId: definition.id, tokens: [...tokens.values()] };
}

/** Builds the IDF index over the whole catalogue. */
export function buildIntentTokenIndex(profiles: readonly IntentMatchProfile[]): IntentTokenIndex {
  const documentFrequency = new Map<string, number>();

  for (const profile of profiles) {
    // One profile counts once per token, which is what "document frequency" means here.
    for (const token of profile.tokens) {
      documentFrequency.set(token.key, (documentFrequency.get(token.key) ?? 0) + 1);
    }
  }

  return { documentFrequency, intentCount: profiles.length };
}

/**
 * Smoothed inverse document frequency.
 *
 * A token NO intent lists (a surname, a ticket number) gets the LARGEST weight: it is the most
 * discriminating thing about the query, and the fact that nothing accounts for it is exactly the
 * evidence that this query is not an intent. `+1` in the denominator keeps it finite.
 */
export function inverseDocumentFrequency(index: IntentTokenIndex, token: string): number {
  const frequency = index.documentFrequency.get(token) ?? 0;
  return Math.log(1 + index.intentCount / (1 + frequency));
}

/** The distinct normalized tokens of the query, folded the same way the profiles' keys are. */
export function intentQueryTokens(normalizedQuery: string): readonly string[] {
  return [...new Set(normalizedTokens(normalizedQuery).map(intentTokenKey))];
}

/**
 * Scores one intent's LEXICAL evidence against the query.
 *
 * `coverage` is `matched query IDF / total query IDF`: the fraction of what the user typed that
 * this capability accounts for. It is NOT symmetric, and the asymmetry is the design (see the file
 * header). `evidence` is reported separately so the caller can apply the floor without having to
 * reverse-engineer it out of the ratio.
 */
export function scoreIntentLexically(
  queryTokens: readonly string[],
  normalizedQuery: string,
  profile: IntentMatchProfile,
  index: IntentTokenIndex
): IntentLexicalEvidence {
  const querySet = new Set(queryTokens);

  let queryWeight = 0;
  for (const token of querySet) queryWeight += inverseDocumentFrequency(index, token);
  if (queryWeight === 0) return { coverage: 0, evidence: 0, phrases: 0, matched: [] };

  let coverageWeight = 0;
  let evidenceWeight = 0;
  let phraseHits = 0;
  const matches: Array<{ display: string; weight: number; phrase: boolean }> = [];

  for (const token of profile.tokens) {
    const hit = token.phrase ? normalizedQuery.includes(token.key) : querySet.has(token.key);
    if (!hit) continue;

    const weight = inverseDocumentFrequency(index, token.key);

    // TWO ACCUMULATORS, TWO MEANINGS.
    // COVERAGE counts every single-token hit: "how much of what the user typed does this capability
    // account for", framing included, because a query really is made of framing too.
    // EVIDENCE counts SUBJECT tokens only: a phrase is subject matter by construction, while a
    // single token from the platform's framing vocabulary is not, however rare it happens to be.
    if (!token.phrase) {
      coverageWeight += weight;
      if (!token.framing) evidenceWeight += weight;
    } else {
      // A CURATED SPAN COUNTS AS BOTH, and it is the one case where a "phrase" is evidence rather
      // than a bonus: the span was matched by CONTAINMENT of a curated expression, so it is subject
      // matter by construction and it accounts for its own words in the coverage ratio. Its own
      // document frequency is what keeps a span every entry lists («ثبت کنم») from carrying weight.
      phraseHits += 1;
      coverageWeight += weight;
      evidenceWeight += weight;
    }

    matches.push({ display: token.display, weight, phrase: token.phrase });
  }

  // Most specific first: phrases before single tokens, then by IDF, then by length.
  matches.sort(
    (a, b) =>
      Number(b.phrase) - Number(a.phrase) ||
      b.weight - a.weight ||
      b.display.length - a.display.length
  );

  return {
    coverage: Math.min(1, coverageWeight / queryWeight),
    evidence: evidenceWeight,
    phrases: phraseHits,
    matched: matches.slice(0, MAX_INTENT_MATCHED_TERMS).map((match) => match.display),
  };
}

/** Cosine similarity of two equal-width vectors. `0` for anything unusable — never a throw. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) return 0;

  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Final score: `max`, never a sum, with the semantic arm capped by `INTENT_SEMANTIC_TRUST`.
 *
 * See `intent.constants.ts` for why: two weak signals must not outrank one strong one, and a
 * cosine similarity has no calibrated meaning against a curated term.
 */
export function scoreIntent(lexical: number, semanticSimilarity: number | null): number {
  const semantic =
    semanticSimilarity === null ? 0 : Math.max(0, semanticSimilarity) * INTENT_SEMANTIC_TRUST;

  return Math.min(1, Math.max(lexical, semantic));
}

/**
 * Applies the phrase bonus to the coverage ratio, clamped to [0,1].
 *
 * The bonus may never lift a suggestion whose single-token coverage is ZERO: that would be a
 * suggestion carried entirely by a coincidental span, which is the one way this arm could lie.
 */
export function applyPhraseBonus(evidence: IntentLexicalEvidence): number {
  if (evidence.coverage === 0) return 0;

  return Math.min(
    1,
    evidence.coverage + (evidence.phrases > 0 ? INTENT_PHRASE_EVIDENCE_BONUS : 0)
  );
}

/** Which evidence produced the score. Both may be true; neither may be claimed without support. */
export function intentEvidence(
  lexical: IntentLexicalEvidence,
  semanticSimilarity: number | null
): IntentMatchEvidence {
  return {
    // "At least one curated SUBJECT term or span matched" — the promise the DTO makes in words.
    // It is deliberately not an admission threshold: a candidate admitted by coverage alone (a short
    // query naming the capability) has real evidence, and reporting `lexical: false` for it would be
    // the kind of honest-sounding lie this field exists to prevent.
    lexical: lexical.evidence > 0,
    semantic: semanticSimilarity !== null && semanticSimilarity >= MIN_SEMANTIC_SIMILARITY,
  };
}

/**
 * ADMISSION — the one place a scored candidate becomes showable. Pure, so the resolver and the unit
 * fixture ask the same question instead of each spelling out their own version of it.
 *
 * `topScore` is the best score in the candidate field, and passing it in is what makes the
 * evidence-only path COMPETITIVE rather than absolute — see `INTENT_SUGGESTION_MARGIN` for why that
 * distinction is the difference between understanding a sentence and matching a word in it.
 *
 * Three ways in, and nothing else:
 *
 *  1. COVERAGE — the query is short enough that this capability accounts for a real share of it
 *     (`MIN_INTENT_SCORE`). This is the path «موجودی کالا چقدر است» takes.
 *  2. SUBJECT EVIDENCE — the sentence is long and diluted, but it contains a term the catalogue
 *     treats as specific to this capability (`INTENT_ADMISSION_EVIDENCE_IDF`) AND nothing else
 *     explains the sentence substantially better. This is the path «میخوام چند روز سر کار نیام»
 *     takes, and the reason the phase's mandatory scenarios work with no embedding credential.
 *  3. SEMANTIC — a paraphrase sharing no token at all, judged by the vector arm
 *     (`MIN_SEMANTIC_SIMILARITY`). Unavailable without a provider, and the only path that can be.
 *
 * A candidate with ZERO lexical evidence and no semantic support is refused however it scores:
 * coverage of a query made entirely of framing words («لطفا») is 1.0 for a dozen entries at once,
 * and a suggestion list that appears for «please» is worse than none.
 */
export function admitIntent(
  score: number,
  lexicalEvidence: number,
  semanticSimilarity: number | null,
  topScore: number
): boolean {
  if (semanticSimilarity !== null && semanticSimilarity >= MIN_SEMANTIC_SIMILARITY) return true;

  if (lexicalEvidence > 0 && score >= MIN_INTENT_SCORE) return true;

  return (
    lexicalEvidence >= INTENT_ADMISSION_EVIDENCE_IDF &&
    score >= topScore * INTENT_SUGGESTION_MARGIN
  );
}

/**
 * May this admitted candidate be SHOWN alongside the best one?
 *
 * The band, applied to the whole list rather than only to the evidence path. A row that explains a
 * quarter of what the best row explains is not another reading of the query, and a short list the
 * user can trust is worth more than a long one they learn to skim — which is the phase's explicit
 * instruction to prefer precision over the number of suggestions.
 */
export function withinSuggestionBand(score: number, topScore: number): boolean {
  return score >= topScore * INTENT_SUGGESTION_MARGIN;
}

/** The ONLY confidence vocabulary the client may render: a two-value bucket, never a percentage. */
export function intentConfidence(score: number): 'HIGH' | 'MEDIUM' {
  return score >= HIGH_CONFIDENCE_SCORE ? 'HIGH' : 'MEDIUM';
}