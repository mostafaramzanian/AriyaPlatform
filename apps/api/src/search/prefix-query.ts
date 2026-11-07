/**
 * PHASE SEARCH-14: the token-PREFIX arm's query builder.
 *
 * WHAT THIS FILE IS FOR, IN ONE SENTENCE: it turns an already-normalized query into the
 * `tsquery` TEXT that matches every document containing the query's completed tokens AND a token
 * that BEGINS WITH the query's final token — so «نا» finds «نامهها» and «مر» finds «مرخصی»
 * *while the user is still typing*, without a second index and without a second indexer pass.
 *
 * WHY A SEPARATE ARM RATHER THAN A CHANGE TO THE EXISTING ONE
 * -----------------------------------------------------------
 * `SearchRepository.lexicalCandidates` uses `plainto_tsquery`, which matches LEXEMES. That is
 * correct for a finished query and it is the whole reason a finished query behaves well: it
 * cannot be made to expand. Teaching it to expand would change the score of every query the
 * platform has ever answered, because `ts_rank_cd` would then be computed against a different
 * query expression. The expansion therefore arrives as an ADDITIONAL arm, exactly the way the
 * exact-identifier path did (`identifierCandidates`), and the two are merged by
 * `mergeLexicalArms`, which takes the MAX per row — so an added arm can only ever raise a row's
 * score, never lower one.
 *
 * WHY ONLY THE FINAL TOKEN IS EXPANDED
 * ------------------------------------
 * A person types forwards. Every token before the last one has already been finished, and
 * expanding them would multiply the candidate set for no benefit: «مرخ» + «نا:*» would return
 * rows about «مرخصی» and rows about «نامه» that share nothing. Expanding the last token ALONE is
 * also what makes the single-word case work at all — with one token, that token IS the final
 * token, so `buildPrefixQuery('مر')` is `مر:*`, which is precisely the acceptance case.
 *
 * WHAT IT IS NOT
 * --------------
 * NOT a fuzzy matcher, NOT a trigram index, NOT a spell corrector, and NOT a change to what the
 * index stores. It builds a query expression over the SAME `searchVector` column,
 * `SearchDocument_searchVector_idx` GIN index and `'simple'` configuration the other arms use, so
 * a prefix match is an ordinary index lookup rather than a scan.
 *
 * SAFETY, WHICH IS STRUCTURAL RATHER THAN PROMISED
 * ------------------------------------------------
 *  1. NO STRING IS EVER CONCATENATED INTO SQL. This module returns the tsquery TEXT; the
 *     repository passes it as a bound parameter (`to_tsquery('simple', $1)`), the same way the
 *     identifier arm passes its phrases. So the text built here cannot be an injection surface —
 *     it is a value, not a statement.
 *  2. THE TEXT IS BUILT ONLY FROM SANITIZED LEXEMES. `sanitizeLexeme` removes every character
 *     `tsquery` gives meaning to (`&`, `|`, `!`, `(`, `)`, `<`, `>`, `:`, `*`), every quote and
 *     every backslash, so the ONLY operators in the finished expression are the ` & ` and the
 *     `:*` this file wrote itself. A token that reduces to nothing is dropped rather than
 *     emitted, so an empty lexeme can never produce `:*` alone — which `tsquery` would read as a
 *     syntax error.
 *  3. THE CALLER STILL TREATS IT AS BEST-EFFORT. `SearchService` wraps the arm the way it wraps
 *     the identifier arm: a statement failure, a planner error or an unexpected character yields
 *     `[]` and the plain arm keeps serving the query. Defence in depth is the point — the
 *     sanitizer is what makes this correct, and the try/catch is what makes a future mistake in
 *     it a degraded search rather than a 500.
 */

import { MAX_QUERY_TOKENS, MIN_PREFIX_LENGTH, TSQUERY_PREFIX_OPERATOR } from './search.constants';

/**
 * Characters `tsquery` reads as SYNTAX rather than as text.
 *
 * The list is the operator set `to_tsquery` documents (`&`, `|`, `!`, `<->`, parentheses, the
 * weight delimiters `:`/`*`) plus the two characters that let a caller ESCAPE back into syntax —
 * the single quote that starts a quoted lexeme and the backslash that escapes it. Removing the
 * escapes alongside the operators is what makes the removal total: with `'` gone there is no way
 * to re-introduce a metacharacter that had already been stripped.
 *
 * WHITESPACE IS IN THE CLASS TOO, and that matters for a reason that is easy to miss:
 * `to_tsquery` treats a SPACE as `&`. A token that contained one would therefore smuggle an
 * operator in without any metacharacter appearing at all.
 *
 * IT IS A NEGATED CLASS, so it is applied with `.replace` and never with a match test — the
 * question is always "what survives", and a caller cannot accidentally invert it.
 */
const TSQUERY_SYNTAX_CHARS = /[&|!()<>:*'"\\\s]/gu;

/** The tokens of an already-normalized query. Normalization separates them with single spaces. */
export function tokenizeNormalizedQuery(normalizedQuery: string): string[] {
  return normalizedQuery
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Removes every character `tsquery` would read as syntax, leaving a bare lexeme.
 *
 * A TOKEN THAT NORMALIZATION PRODUCED CONTAINS NONE OF THEM. `normalizeSearchText` folds
 * punctuation to spaces and drops invisible characters, so in practice this is a no-op that
 * returns its input unchanged. It exists because that is an ASSUMPTION ABOUT ANOTHER MODULE, and
 * the cost of being wrong about it here is a 500 on the search endpoint the first time the
 * normalizer's punctuation rule changes. The sanitizer is the guarantee; the normalizer is the
 * convenience.
 *
 * AN EMPTY RESULT IS A VALID ANSWER, and the callers below treat it as one: a token that was ALL
 * syntax is dropped rather than emitted as an empty lexeme.
 */
export function sanitizeLexeme(token: string): string {
  return token.replace(TSQUERY_SYNTAX_CHARS, '');
}

/**
 * The prefix arm's query, ready to be bound as one parameter.
 *
 * `text` is the tsquery TEXT — for `مرخصی نام` it is `مرخصی & نام:*` — and it is the only field
 * the repository needs. `tokens` and `prefixToken` are returned for LOGGING and for the unit
 * tests, deliberately: an operator that only ever existed inside a template literal would be
 * untestable without a database, and "the last token is the expanded one" is the single most
 * important property of this module.
 */
export interface PrefixQuery {
  /** The completed tokens, in query order, sanitized. Never contains the prefix token. */
  readonly tokens: readonly string[];

  /** The expanded final token, sanitized and at least `MIN_PREFIX_LENGTH` characters long. */
  readonly prefixToken: string;

  /** The complete `tsquery` text: completed tokens ANDed, then the prefix token. */
  readonly text: string;
}

/**
 * Builds the prefix query for a normalized query, or `null` when no prefix expansion is allowed.
 *
 * `null` — never a throw, never an empty string — for every case the arm must not run:
 *
 *   * the query has no tokens at all (the service has usually refused this earlier);
 *   * the final token is shorter than `MIN_PREFIX_LENGTH` after sanitizing («ن», «...»), which
 *     is the documented minimum-prefix policy: a one-character prefix is not a search;
 *   * the final token was entirely syntax, so there is no lexeme left to expand.
 *
 * A `null` return means "this arm contributes nothing", and the caller treats it exactly the way
 * it treats an empty identifier list: it does not run the statement and does not spend a
 * candidate slot.
 */
export function buildPrefixQuery(normalizedQuery: string): PrefixQuery | null {
  const tokens = tokenizeNormalizedQuery(normalizedQuery);
  if (tokens.length === 0) return null;

  const finalToken = tokens[tokens.length - 1];
  const prefixToken = sanitizeLexeme(finalToken);

  // THE MINIMUM, APPLIED TO THE SANITIZED LEXEME RATHER THAN TO THE RAW TOKEN. A raw token that
  // was two characters of punctuation normalizes away before it ever reaches this file, so the
  // two lengths agree in practice; measuring the sanitized form is what keeps the rule true if
  // they ever stop agreeing.
  if (prefixToken.length < MIN_PREFIX_LENGTH) return null;

  // THE CONTEXT TOKENS. `slice(0, -1)` drops the final token (which becomes the prefix), then the
  // cap keeps the OLDEST `MAX_QUERY_TOKENS - 1` of what is left, so the final token always
  // survives alongside as much leading context as fits. Tokens that sanitize to nothing are
  // dropped rather than emitted as empty lexemes.
  const completed = tokens
    .slice(0, -1)
    .slice(0, MAX_QUERY_TOKENS - 1)
    .map(sanitizeLexeme)
    .filter((token) => token.length > 0);

  // AND, NOT OR — the same conjunction the plain arm gets from `plainto_tsquery`. `to_tsquery`
  // reads a space as `&` as well, but the operator is spelled out here so the expression this
  // module produces is legible in a log without the reader having to know that rule.
  const text = [...completed, `${prefixToken}${TSQUERY_PREFIX_OPERATOR}`].join(' & ');

  return { tokens: completed, prefixToken, text };
}
