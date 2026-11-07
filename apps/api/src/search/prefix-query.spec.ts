import { MAX_QUERY_TOKENS, MIN_PREFIX_LENGTH, TSQUERY_PREFIX_OPERATOR } from './search.constants';
import { buildPrefixQuery, sanitizeLexeme, tokenizeNormalizedQuery } from './prefix-query';
import { normalizeForQuery } from './persian-normalize';

/**
 * PHASE SEARCH-14: the PREFIX arm's expression, and the properties that make it safe to hand to
 * `to_tsquery`.
 *
 * This file pins the two claims the arm rests on:
 *
 *   1. THE FINAL TOKEN IS THE EXPANDED ONE and nothing else is — so «مر» reaches «مرخصی» while
 *      «مرخصی نام» does not reach every word beginning with «مرخ».
 *   2. THE TEXT HANDED TO POSTGRES CONTAINS NO OPERATOR THE USER COULD HAVE TYPED — the sanitizer
 *      removes every tsquery metacharacter and the builder drops a token that reduces to nothing,
 *      which is what makes this the one place in the platform that may use `to_tsquery` (the
 *      function that RAISES on malformed operator syntax) instead of `plainto_tsquery`.
 *
 * What it deliberately does NOT pin: the operators' effect on real rows. That is a property of
 * PostgreSQL and the index, and it is measured against a real cluster in the phase's E2E suite.
 */
describe('prefix query', () => {
  describe('tokenizeNormalizedQuery', () => {
    it('splits on the single spaces normalization produces and drops empties', () => {
      expect(tokenizeNormalizedQuery('مرخصی نام')).toEqual(['مرخصی', 'نام']);
      expect(tokenizeNormalizedQuery('')).toEqual([]);
      expect(tokenizeNormalizedQuery('   ')).toEqual([]);
    });
  });

  describe('sanitizeLexeme', () => {
    it('removes every character tsquery reads as syntax', () => {
      expect(sanitizeLexeme('a&b')).toBe('ab');
      expect(sanitizeLexeme('a|b')).toBe('ab');
      expect(sanitizeLexeme('!a')).toBe('a');
      expect(sanitizeLexeme('(a)')).toBe('a');
      expect(sanitizeLexeme('a:*')).toBe('a');
      expect(sanitizeLexeme("a'b")).toBe('ab');
      expect(sanitizeLexeme('a\\b')).toBe('ab');
      expect(sanitizeLexeme('a b')).toBe('ab');
    });

    it('is a no-op on what normalization actually produces', () => {
      // The sanitizer exists because it is an ASSUMPTION about `persian-normalize.ts`, so the
      // assumption is asserted here rather than left implicit.
      for (const word of ['مرخصی', 'نامهها', 'e', '1042', 'مأموریت']) {
        const normalized = normalizeForQuery(word);
        expect(sanitizeLexeme(normalized)).toBe(normalized);
      }
    });
  });

  describe('buildPrefixQuery', () => {
    it('expands the FINAL token and only the final token', () => {
      const query = buildPrefixQuery('مرخصی نام');

      expect(query).not.toBeNull();
      expect(query?.prefixToken).toBe('نام');
      expect(query?.tokens).toEqual(['مرخصی']);
      expect(query?.text).toBe(`مرخصی & نام${TSQUERY_PREFIX_OPERATOR}`);
    });

    it('answers the single-token case the panel is opened for', () => {
      // «مر» → «مرخصی», and «نا» → «نامهها»: one token, which is the final token and nothing else.
      expect(buildPrefixQuery('مر')?.text).toBe(`مر${TSQUERY_PREFIX_OPERATOR}`);
      expect(buildPrefixQuery('نا')?.text).toBe(`نا${TSQUERY_PREFIX_OPERATOR}`);
    });

    it('refuses a final token shorter than the minimum prefix', () => {
      // A one-character prefix is not a search: it expands to a large fraction of the vocabulary
      // and fills the candidate cap with rows whose only claim is that a word starts with a letter.
      expect(buildPrefixQuery('م')).toBeNull();
      expect(buildPrefixQuery('مرخصی ن')).toBeNull();
    });

    it('refuses a query with no usable token at all', () => {
      expect(buildPrefixQuery('')).toBeNull();
      expect(buildPrefixQuery('&')).toBeNull();
      expect(buildPrefixQuery('&&')).toBeNull();
      expect(buildPrefixQuery('& |')).toBeNull();
    });

    it('caps the number of participating tokens, keeping the FINAL one', () => {
      const words = Array.from({ length: 40 }, (_, index) => `w${index}`);
      const query = buildPrefixQuery(words.join(' '));

      expect(query?.tokens).toHaveLength(MAX_QUERY_TOKENS - 1);
      // The token being TYPED survives truncation; the context is what gets dropped, and it is
      // dropped from the middle-back rather than by taking a slice of each end.
      expect(query?.prefixToken).toBe('w39');
      expect(query?.text.startsWith('w0 & w1 &')).toBe(true);
      expect(query?.text.endsWith(`w39${TSQUERY_PREFIX_OPERATOR}`)).toBe(true);
    });

    it('ANDs its tokens, never ORs them', () => {
      const text = buildPrefixQuery('نامه اداری مر')!.text;

      expect(text).toBe(`نامه & اداری & مر${TSQUERY_PREFIX_OPERATOR}`);
      expect(text).not.toContain('|');
    });

    it('produces the same expression for two spellings of one word', () => {
      // WHY THIS MATTERS: the arm is fed `normalizeForQuery(...)`, so «مرخصي» with an Arabic yeh
      // and «مرخصی» with a Persian one must reach the SAME tsquery text. If they did not, the
      // expansion would depend on which keyboard the caller used.
      const arabicYeh = buildPrefixQuery(normalizeForQuery('مرخصي'))?.text;
      const persianYeh = buildPrefixQuery(normalizeForQuery('مرخصی'))?.text;

      expect(arabicYeh).toBe(persianYeh);
      expect(arabicYeh).toBe(`مرخصی${TSQUERY_PREFIX_OPERATOR}`);
    });
  });

  describe('the minimum prefix constant', () => {
    it('is not tied to the query floor, even while the values agree', () => {
      // Two decisions with two blast radii: one refuses a QUERY, the other refuses an EXPANSION.
      expect(MIN_PREFIX_LENGTH).toBe(2);
      expect(buildPrefixQuery('a1')?.text).toBe(`a1${TSQUERY_PREFIX_OPERATOR}`);
      expect(buildPrefixQuery('a')).toBeNull();
    });
  });
});
