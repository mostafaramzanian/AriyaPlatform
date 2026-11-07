/**
 * PHASE P-INTENT: the vocabulary primitives the intent matcher is built on.
 *
 * WHY THIS IS A SEPARATE MODULE FROM THE MATCHER AND FROM THE CATALOGUE
 * --------------------------------------------------------------------
 * It owns the ONE decision that must not be made twice: what a WORD is. It reuses
 * `normalizeSearchText` — the same function the search index and the query path use — rather than
 * introducing a second tokenizer, because a catalogue entry written as «مرخصی» must be reachable
 * by a caller who typed «مرخصي» with an Arabic yeh, and two tokenizers would eventually disagree
 * about that.
 *
 * IT ALSO OWNS DOCUMENT FREQUENCY, computed ONCE at construction. The matcher needs "how many
 * capabilities list this token", the ranker needs it per hit, and recomputing it per query would
 * be a linear scan of the catalogue on every keystroke. The index is derived from the catalogue
 * and is therefore a pure function of it: no request can influence it.
 */

import { normalizeSearchText } from '../persian-normalize';

/**
 * A vocabulary source, structurally. Deliberately NOT `IntentDefinition`: this module never reads
 * a label, a route, a permission or a reason, so accepting the narrower shape is what makes it
 * impossible for it to start depending on what a suggestion displays.
 */
export interface VocabularySource {
  readonly id: string;
  /** Single-word curated vocabulary. Normalized here, never trusted to be pre-normalized. */
  readonly terms: readonly string[];
  /** Multi-word curated expressions: collocations plus utterances. */
  readonly spans: readonly string[];
}

/**
 * The normalized tokens of a curated string — the ONLY tokenizer in the intent layer.
 *
 * ZERO-WIDTH NON-JOINER, yeh/kaf folding, digit folding and the closed-set affix attachment all
 * come from `normalizeSearchText`, so «می خواهم» and «میخواهم» produce the same tokens here that
 * they produce in the index. An entry whose text normalizes to nothing yields `[]` and is
 * therefore invisible to matching, which is the honest outcome: a vocabulary word with no letters
 * in it is not a word.
 */
export function vocabularyTokens(text: string): string[] {
  const normalized = normalizeSearchText(text);
  if (!normalized) return [];
  return normalized.split(' ').filter((token) => token.length > 0);
}

/**
 * Whether a curated expression is a usable SPAN.
 *
 * TWO WORDS MINIMUM, and this is not a style rule. The catalogue documents that a span is what
 * makes `collocations` different from `terms`: a one-word "collocation" is a term, and admitting
 * one as a span would let a single common word carry the full span weight
 * (`SPAN_EVIDENCE_WEIGHT`) instead of the much smaller per-term weight. Measuring the NORMALIZED
 * form is what makes the rule true for «می روم», which is one word after affix attachment.
 */
export function isWellFormedSpan(text: string): boolean {
  return vocabularyTokens(text).length >= 2;
}

/**
 * Document frequency of every vocabulary item in the catalogue.
 *
 * `tokenDf` counts, per token, how many DISTINCT capabilities list it as a term. `spanDf` counts,
 * per normalized span, how many distinct capabilities list exactly that expression. Both are
 * what turn "a word matched" into "a word matched, and it means something": a token four
 * capabilities list weighs a quarter of one that only one lists, which is the correction that
 * stopped incidental words from suggesting everything.
 *
 * DISTINCT CAPABILITIES, NOT OCCURRENCES. An entry that lists «مرخصی» twice — once as a term and
 * once inside a collocation — must not count twice, or a verbose entry could manufacture its own
 * specificity.
 */
export interface VocabularyIndex {
  readonly tokenDf: ReadonlyMap<string, number>;
  readonly spanDf: ReadonlyMap<string, number>;
}

export function buildVocabularyIndex(sources: readonly VocabularySource[]): VocabularyIndex {
  const tokenDf = new Map<string, number>();
  const spanDf = new Map<string, number>();

  for (const source of sources) {
    // Per-source sets, so repetition inside one entry cannot inflate the frequency.
    const tokens = new Set<string>();
    for (const term of source.terms) {
      for (const token of vocabularyTokens(term)) tokens.add(token);
    }

    for (const token of tokens) {
      tokenDf.set(token, (tokenDf.get(token) ?? 0) + 1);
    }

    const spans = new Set<string>();
    for (const span of source.spans) {
      const normalized = vocabularyTokens(span).join(' ');
      if (normalized) spans.add(normalized);
    }

    for (const span of spans) {
      spanDf.set(span, (spanDf.get(span) ?? 0) + 1);
    }
  }

  return { tokenDf, spanDf };
}

/**
 * Whether `haystack` contains `needle` as a CONTIGUOUS RUN OF WHOLE TOKENS.
 *
 * `includes` ON THE RAW STRING WOULD BE WRONG, and the failure is the kind that looks like a
 * feature: «نامه» is a substring of «نامهها», so a substring test would report a span match for
 * the plural and score it at full span weight — the very over-matching this phase removed. Both
 * sides are already normalized and space-separated, so padding with a single leading and trailing
 * space and testing for the padded needle is an exact whole-token test with no regex.
 */
export function containsSpan(haystack: string, needle: string): boolean {
  if (!needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

/**
 * The tokens of a span that BEGIN WITH `prefix` and are LONGER than it.
 *
 * The strict `>` matters: a token equal to the prefix is an exact match, already handled by the
 * term and span arms, and counting it again as prefix evidence would double its weight.
 */
export function prefixExpansions(tokens: readonly string[], prefix: string): string[] {
  return tokens.filter((token) => token.length > prefix.length && token.startsWith(prefix));
}
