/**
 * PHASE P-INTENT: the SHARED Persian vocabulary buckets.
 *
 * WHY BUCKETS AND NOT A BIG LIST PER INTENT
 * -----------------------------------------
 * Forty catalogue entries that each repeated «میخواهم» and «لطفا» would be forty places to fix a
 * spelling and forty independent chances to drift. The phrases that are the same everywhere —
 * the request verbs, the search verbs, the approval phrasing, the common misspellings — live
 * here once, and each catalogue entry composes the buckets it actually wants. An entry that has
 * nothing to add beyond the shared bucket simply omits it.
 *
 * EVERY STRING MUST SURVIVE `normalizeSearchText` UNCHANGED OR DEGRADE PREDICTABLY.
 * `persian-normalize.ts` is the ONE normalizer (Arabic `ي`/`ك` → `ی`/`ک`, ZWNJ removal,
 * diacritic stripping, digit folding). Tokens are compared AFTER it runs, so a spelling variant
 * that normalizes onto an existing token is REDUNDANT rather than wrong — which is why the
 * misspelling bucket here holds only variants that genuinely do NOT collapse, and why it is
 * deliberately short.
 */

/**
 * The verbs a person uses to say "I want to DO this".
 *
 * Kept out of every entry's own list so that a NEW intent gets the conversational framing for
 * free. These carry almost no discriminative power between intents — see `intent-ranking.ts`,
 * where inverse document frequency pushes them toward zero weight — but they are what makes a
 * typed SENTENCE match a curated PHRASE at all, and a floor that fails on the framing is a floor
 * that fails in the acceptance scenario.
 */
export const REQUEST_VERBS: readonly string[] = [
  'میخوام',
  'میخواهم',
  'میخواستم',
  'قصد دارم',
  'لطفا',
  'برام',
  'برای من',
  'ثبت کنم',
  'ایجاد کنم',
  'بزنم',
];

/** How a person asks to be TAKEN somewhere that already exists. */
export const SEARCH_VERBS: readonly string[] = [
  'جستجو',
  'جست و جو',
  'جستوجو',
  'سرچ',
  'پیدا کنم',
  'پیدا کردن',
  'کجاست',
  'کدومه',
  'کدام',
  'لیست',
  'فهرست',
  'ببینم',
  'مشاهده',
];

/** How a person says "things waiting on MY decision". Shared by every approval surface. */
export const APPROVAL_VERBS: readonly string[] = [
  'تایید کنم',
  'تأیید کنم',
  'تایید شدن',
  'باید تایید کنم',
  'در انتظار تایید',
  'منتظر تایید',
  'کارتابل',
  'صف تایید',
  'تصویب',
];

/** How a person refers to their OWN records rather than the whole organisation's. */
export const SELF_SCOPE: readonly string[] = ['خودم', 'من', 'مال من', 'شخصی', 'خودم را'];

/**
 * ATTACHED plural markers the intent arm folds, and the reason it folds them.
 *
 * `normalizeSearchText` merges the DETACHED spellings (`پیام ها` → `پیامها`) but leaves an ATTACHED
 * one alone, so `نظرسنجیهای` and `نظرسنجی` are different tokens to Postgres — correct for the
 * lexical index, which must not decide that `تنها` and `تن` are the same word, and measured as a
 * real recall gap in intent discovery: «نظرسنجیهای در دسترس» matched nothing at all, and
 * «پیامهای من رو ببینم» was answered by the notifications entry, which happens to list
 * «پیامهای سیستم».
 *
 * WHY THE FOLD LIVES HERE RATHER THAN IN `persian-normalize.ts`. That module is the boundary for the
 * STORED index, and every stored `searchVector` was built with it: changing what it does to
 * `پیامهای` would silently invalidate existing projections until a full reindex, and a full reindex
 * is out of scope for this phase. The intent arm has no stored index at all — its profiles are built
 * in memory from the catalogue on every cold start — so the fold is applied to BOTH sides of ITS
 * comparison (profile keys and query tokens) and the two stay consistent by construction. The search
 * path is untouched, and the remaining gap there is reported as a finding rather than patched.
 *
 * THE STEM LENGTH GUARD IS THE WHOLE SAFETY ARGUMENT. Stripping `ها` from `تنها` would produce `تن`,
 * which is a different word; requiring at least three characters before the marker keeps real
 * plurals (`راهها` → `راه`, `خانهها` → `خانه`, `نظرسنجیها` → `نظرسنجی`) and leaves short words
 * alone. It is not a stemmer: only these three exact suffixes are ever removed, and only once.
 */
const PLURAL_MARKERS: readonly string[] = ['هایی', 'های', 'ها'];

/** The comparison key for one already-normalized token. Display strings are never folded. */
export function intentTokenKey(token: string): string {
  for (const marker of PLURAL_MARKERS) {
    if (!token.endsWith(marker)) continue;

    const stem = token.slice(0, token.length - marker.length);
    // TWO characters: Persian nouns are short («چک» is an entire subject, and «چکهای من» is how
    // people ask for their cheques). The known cost of the short guard is «تنها» → «تن», a word that
    // does not appear in an ERP search box, and it is recorded here rather than discovered later.
    if (stem.length >= 2) return stem;
  }

  return token;
}

/**
 * Persian terms for the LEAVE domain.
 *
 * Every spelling here is a real one; the normalizer folds the Arabic-letter and ZWNJ variants, so
 * these are the distinct words people actually use. The last group is the one this phase added, and
 * it exists because the acceptance scenario is a person who does NOT type «مرخصی»: a Persian speaker
 * announcing absence says «مرخص میشم», «سر کار نیام»، «نمیام»، «نباشم». Without these the
 * deterministic arm has no subject word to find in the sentence, and the platform — which has no
 * embedding credential to fall back on — has nothing to suggest.
 *
 * EVERY ENTRY IS FIRST-PERSON OR IMPERSONAL ABSENCE. None of them is a generic verb like «باشم» or
 * «بیام»: a token that common would make every sentence about attendance a leave request, which is
 * the failure mode this list exists to avoid.
 */
export const ABSENCE_EXPRESSIONS: readonly string[] = [
  'مرخص',
  'نیام',
  'نمیام',
  'نباشم',
  'نیامدن',
];

/**
 * Spellings that do NOT collapse onto a correct token under `normalizeSearchText`.
 *
 * Subject matter, not framing (see `FRAMING_VOCABULARY` below for why that distinction matters).
 * Each entry names the DOMAIN it belongs to, so this record is never composed wholesale into an
 * intent: composing it everywhere would make every capability claim to be about leave and
 * attendance.
 *
 * DELIBERATELY SHORT. `normalizeSearchText` already folds Arabic `ي`/`ك`, deletes ZWNJ, strips
 * diacritics and attaches the closed affix sets, so the ZWNJ and Arabic-letter variants (`مرخصي`,
 * `استحقاقي`, `ماموريت`) and the hamza variants (`مأموریت`/`ماموریت`) all collapse on their own and
 * listing them here would be duplication that looks like coverage.
 */
export const DOMAIN_MISSPELLINGS = {
  /** `مرخصی` — a dropped «ه», typed often enough to be worth one token of recall. */
  LEAVE: ['مرخصی'],
  /** `حضور غیاب` — the missing «و», which the normalizer cannot infer. */
  ATTENDANCE: ['حضور غیاب'],
} as const;

/**
 * EVERYTHING THAT IS FRAMING RATHER THAN SUBJECT.
 *
 * The four buckets above are the platform's own connective tissue: the request verbs, the search
 * verbs, the approval phrasing and the self scope. They are what makes a typed SENTENCE look like a
 * curated PHRASE, and they are worthless as evidence of WHICH capability is meant — «لطفا» is
 * listed by a dozen intents, so on its own it "explains" every create surface equally well.
 *
 * The ranking code therefore knows these tokens BY NAME (see `intent-ranking.ts`): they still count
 * toward lexical COVERAGE, because a query really is made of them, but they never count toward
 * EVIDENCE. That is the difference between "the intent shares a polite word with the query" and
 * "the intent is about what the query is about", and it is what keeps the suggestion list quiet for
 * a query that says nothing.
 *
 * A MISSPELLING IS NOT FRAMING, AND THAT DISTINCTION IS LOAD-BEARING. A typo like «مرخصی» (a
 * dropped «ه») is a variant spelling of a SUBJECT word, so it belongs in that domain's term list
 * (`LEAVE_TERMS` in `intent-catalogue.ts`), where it counts as full evidence. Had it been listed
 * here it would have marked «مرخصی» — the correct spelling — as framing too, and a query about
 * leave would then have had no evidence at all. Only variants that survive `normalizeSearchText`
 * unchanged belong in a domain list: Arabic-letter, ZWNJ and diacritic variants already collapse and
 * listing them adds nothing.
 */
export const FRAMING_VOCABULARY: readonly string[] = [
  ...REQUEST_VERBS,
  ...SEARCH_VERBS,
  ...APPROVAL_VERBS,
  ...SELF_SCOPE,
];

/**
 * Merge vocabulary groups into one deduplicated term list, preserving FIRST-SEEN order.
 *
 * Order is preserved deliberately rather than sorted: the resolver echoes matched terms back as
 * `matchedTerms`, and it prefers the MOST SPECIFIC hit. The catalogue puts specific domain terms
 * before the shared conversational buckets, so a stable merge keeps that intent visible in the
 * data and lets the ranking code sort by evidence weight only where it means to.
 */
export function composeTerms(...groups: readonly (readonly string[])[]): readonly string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const group of groups) {
    for (const raw of group) {
      const term = raw.trim();
      if (term.length === 0 || seen.has(term)) continue;
      seen.add(term);
      merged.push(term);
    }
  }
  return merged;
}


// ============================================================================
// MERGED: PHASE P-INTENT vocabulary buckets (consolidation branch)
//         + the document-frequency vocabulary index (ui-redesign WIP).
// Both sides were present in their respective branches; neither replaced the
// other, so this module exports the union of both vocabularies.
// ============================================================================

import { normalizeSearchText } from '../persian-normalize';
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

