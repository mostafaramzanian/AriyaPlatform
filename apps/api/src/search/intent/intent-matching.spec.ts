import type { IntentDefinition } from './intent.types';
import { INTENT_CONFIDENCE, MIN_INTENT_SCORE, TERM_SPECIFIC_DF } from './intent.constants';
import { prepareIntents, rankIntents } from './intent-matching';
import {
  buildVocabularyIndex,
  containsSpan,
  isWellFormedSpan,
  prefixExpansions,
  vocabularyTokens,
} from './intent-vocabulary';

/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): the DETERMINISTIC matcher, pinned as a pure
 * function.
 *
 * A HAND-BUILT CATALOGUE, not the real one, and that is the point: the real catalogue is pinned
 * separately (`intent-catalogue.spec.ts`) for what it CLAIMS, and these cases pin the RULES. A
 * fixture whose vocabulary is chosen by the test is the only way to assert a threshold without
 * asserting today's vocabulary.
 *
 * The two behaviours worth naming:
 *   * an entry is NEVER suggested because a sentence merely shared a common word — hence a term's
 *     weight is `1 / documentFrequency` and there is a floor beneath it;
 *   * a PREFIX match is a weaker, separate arm — MEDIUM confidence, no matched terms, and it is
 *     consulted only when nothing specific matched.
 */
describe('intent matching', () => {
  const definition = (partial: Partial<IntentDefinition> & { id: string }): IntentDefinition => ({
    domain: 'core',
    permission: null,
    route: '/admin/anything',
    label: partial.id,
    description: `${partial.id} description`,
    reason: `${partial.id} reason`,
    utterances: [],
    terms: [],
    priority: 0,
    ...partial,
  });

  const prepare = (catalogue: readonly IntentDefinition[]) => ({
    prepared: prepareIntents(catalogue),
    index: buildVocabularyIndex(
      catalogue.map((entry) => ({
        id: entry.id,
        terms: entry.terms,
        spans: [...entry.utterances, ...(entry.collocations ?? [])],
      }))
    ),
  });

  describe('the vocabulary primitives', () => {
    it('tokenizes through the SAME normalizer the query path uses', () => {
      expect(vocabularyTokens('مرخصی استحقاقی')).toEqual(['مرخصی', 'استحقاقی']);
      // ZWNJ and the Arabic yeh are folded, which is what lets one catalogue entry serve both
      // spellings a Persian corpus always contains.
      expect(vocabularyTokens('میتوانم')).toEqual(['میتوانم']);
      expect(vocabularyTokens('مرخصي')).toEqual(['مرخصی']);
    });

    it('matches a span as WHOLE tokens, never as a substring', () => {
      expect(containsSpan('نامه اداری امروز', 'نامه اداری')).toBe(true);

      // «نامه» is a substring of «نامهها» and must NOT be a span match: a substring test would
      // report full span evidence for the plural, which is the over-matching this arm fixes.
      expect(containsSpan('نامهها', 'نامه')).toBe(false);
    });

    it('requires a span to be at least two words after normalization', () => {
      expect(isWellFormedSpan('سفر کاری')).toBe(true);
      expect(isWellFormedSpan('سفر')).toBe(false);
      expect(isWellFormedSpan('')).toBe(false);
    });

    it('expands a prefix into strictly LONGER words only', () => {
      expect(prefixExpansions(['مرخصی', 'مر', 'مرخصیها'], 'مر')).toEqual(['مرخصی', 'مرخصیها']);
    });
  });

  describe('the vocabulary arm', () => {
    it('matches a curated span and reports HIGH confidence', () => {
      const catalogue = [definition({ id: 'a', terms: ['مأموریت'], collocations: ['سفر کاری'] })];
      const { prepared, index } = prepare(catalogue);

      const matches = rankIntents('سفر کاری برای من', prepared, index);

      expect(matches).toHaveLength(1);
      expect(matches[0].confidence).toBe(INTENT_CONFIDENCE.HIGH);
      expect(matches[0].evidence).toBe('vocabulary');
      // NO TERM MATCHED, so nothing is named: «مأموریت» never appeared in the query.
      expect(matches[0].matchedTerms).toEqual([]);
    });

    it('weights a matched term by how many capabilities claim it', () => {
      const catalogue = [
        definition({ id: 'rare', terms: ['بازمانده'] }),
        // «نامه» is claimed by THREE entries below, so it is worth a third as much.
        definition({ id: 'common-a', terms: ['نامه'] }),
        definition({ id: 'common-b', terms: ['نامه'] }),
        definition({ id: 'common-c', terms: ['نامه'] }),
      ];
      const { prepared, index } = prepare(catalogue);

      const byId = new Map(
        rankIntents('نامه بازمانده', prepared, index).map((match) => [match.definition.id, match])
      );

      expect(byId.get('rare')?.score).toBe(1);
      expect(byId.get('common-a')?.score).toBeCloseTo(1 / 3, 10);
      // df 3 is still specific enough to be evidence on its own — the floor is `1 / 4`.
      expect(byId.get('common-a')?.confidence).toBe(INTENT_CONFIDENCE.HIGH);
      expect(byId.get('common-a')?.matchedTerms).toEqual(['نامه']);
    });

    it('refuses an entry whose only evidence is a word too common to mean anything', () => {
      const catalogue = Array.from({ length: TERM_SPECIFIC_DF + 1 }, (_, index) =>
        definition({ id: `entry-${index}`, terms: ['در'] })
      );
      const { prepared, index } = prepare(catalogue);

      // Five capabilities claim «در», so a hit on it alone weighs 1/5 — below `MIN_INTENT_SCORE`.
      expect(1 / (TERM_SPECIFIC_DF + 1)).toBeLessThan(MIN_INTENT_SCORE);
      expect(rankIntents('در', prepared, index)).toEqual([]);
    });

    it('names the most specific matched term first', () => {
      const catalogue = [
        definition({ id: 'subject', terms: ['مرخصی', 'بازمانده'] }),
        definition({ id: 'other', terms: ['مرخصی'] }),
      ];
      const { prepared, index } = prepare(catalogue);

      const subject = rankIntents('مرخصی بازمانده', prepared, index).find(
        (match) => match.definition.id === 'subject'
      );

      expect(subject?.matchedTerms).toEqual(['بازمانده', 'مرخصی']);
    });
  });

  describe('the prefix arm', () => {
    it('suggests on a HALF-TYPED word with MEDIUM confidence and no named term', () => {
      const catalogue = [definition({ id: 'leave', terms: ['مرخصی'] })];
      const { prepared, index } = prepare(catalogue);

      const matches = rankIntents('مر', prepared, index);

      expect(matches).toHaveLength(1);
      expect(matches[0].evidence).toBe('prefix');
      expect(matches[0].confidence).toBe(INTENT_CONFIDENCE.MEDIUM);
      // Nothing specific was matched, so there is no term to name — the DTO's own contract says a
      // signal-based match carries `matchedTerms: []`.
      expect(matches[0].matchedTerms).toEqual([]);
    });

    it('is weakened by ambiguity, and disappears below the floor', () => {
      const ambiguous = Array.from({ length: 3 }, (_, index) =>
        definition({ id: `e${index}`, terms: ['مرخصی'] })
      );
      const { prepared, index } = prepare(ambiguous);

      expect(1 / 3).toBeGreaterThan(MIN_INTENT_SCORE);
      // 0.25 / 3 ≈ 0.083 — below the floor, so a prefix that reaches three capabilities suggests
      // none of them. This is the whole point of weighting prefix evidence by ambiguity.
      expect(rankIntents('مر', prepared, index)).toEqual([]);
    });

    it('never fires on a one-character final token', () => {
      const catalogue = [definition({ id: 'leave', terms: ['مرخصی'] })];
      const { prepared, index } = prepare(catalogue);

      expect(rankIntents('م ر', prepared, index)).toEqual([]);
    });

    it('does not fire when a whole word already matched', () => {
      const catalogue = [definition({ id: 'leave', terms: ['مرخصی', 'مرخصیها'] })];
      const { prepared, index } = prepare(catalogue);

      const matches = rankIntents('مرخصی', prepared, index);

      expect(matches[0].evidence).toBe('vocabulary');
      expect(matches[0].confidence).toBe(INTENT_CONFIDENCE.HIGH);
      expect(matches[0].matchedTerms).toEqual(['مرخصی']);
    });
  });

  describe('ordering and degenerate input', () => {
    it('orders by score, then by the DECLARED priority, then by id', () => {
      const catalogue = [
        definition({ id: 'b-low-priority', terms: ['مرخصی'], priority: 1 }),
        definition({ id: 'a-high-priority', terms: ['مرخصی'], priority: 9 }),
        definition({ id: 'c-stronger', collocations: ['مرخصی استحقاقی'] }),
        definition({ id: 'd-unrelated', terms: ['گزارش'] }),
      ];
      const { prepared, index } = prepare(catalogue);

      const ids = rankIntents('مرخصی استحقاقی نامه', prepared, index).map(
        (match) => match.definition.id
      );

      // «c-stronger» leads on a matched SPAN (weight 1) while the two single-term hits on «مرخصی»
      // are tied at 1/2 and separated by the DECLARED priority — never by catalogue order, which
      // would make the output depend on where an entry happened to be typed.
      expect(ids).toEqual(['c-stronger', 'a-high-priority', 'b-low-priority']);
      expect(ids).not.toContain('d-unrelated');
    });

    it('returns nothing for an empty query', () => {
      const catalogue = [definition({ id: 'leave', terms: ['مرخصی'] })];
      const { prepared, index } = prepare(catalogue);

      expect(rankIntents('', prepared, index)).toEqual([]);
      expect(rankIntents('   ', prepared, index)).toEqual([]);
    });
  });
});
