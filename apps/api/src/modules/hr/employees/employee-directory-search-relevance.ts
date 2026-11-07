import {
  SEARCH_SOURCE_RELEVANCE,
  type SearchSourceRelevanceDecision,
  type SearchSourceRelevanceRequest,
} from '../../../platform/search-source/search-source.contract';

/**
 * PHASE HR-SEARCH-5: which queries the EMPLOYEE DIRECTORY refuses to be an answer to.
 *
 * THE MEASURED DEFECT THIS FILE EXISTS FOR. `hr.employee-directory` indexes four fields — the personnel
 * code, the name, the position title and the organization unit — so it holds NO fact about pay. It still
 * answered «حقوق کارکنان واحد مالی»: the query names a unit whose members the corpus really does contain,
 * the vector arm scored one of those people at 0.47, and a card appeared for a question the row cannot
 * answer. A relevant-looking personnel card on a compensation question is not a rounding error; it is the
 * product stating that this person is what was asked for.
 *
 * WHY THE ANSWER IS A RELEVANCE DECISION AND NOT A RANKING TWEAK. Nothing about the card is wrong: it is
 * one of the best matches in the corpus, its fields are approved, its authorization is real. What is wrong
 * is the CLAIM — that this source has something to say about pay. Ranking cannot express that, because
 * ranking compares rows WITHIN a source, and this is a statement ABOUT the source. `SEARCH_SOURCE_RELEVANCE`
 * is exactly that seam: the source's own, validated, synchronous answer to "is this query your business",
 * asked by the platform before the merge.
 *
 * WHY THIS VOCABULARY IS NOT THE DELETED ONE. HR-SEARCH-4 deliberately refused to append «کارمند» to every
 * document, because a generic word in every document makes the index hand out an arbitrary colleague for a
 * contentless query. This file adds no word to any document: it is consulted about the QUERY, before
 * retrieval is even merged, and its only power is to remove this one source from one search. Nothing here
 * reaches a projection, an index, a title, a snippet or a stored row.
 *
 * WHY IT IS A SEPARATE MODULE FROM THE ADAPTER. The adapter owns what this source PUBLISHES; this module
 * owns what it DECLINES. Keeping the two apart is what lets `hr-application-boundaries.spec.ts` keep
 * asserting that the publishing side contains no generic vocabulary, while the refusing side carries the
 * words it must recognise in order to refuse them.
 *
 * THE DECISION IS DETERMINISTIC, PURE AND SYNCHRONOUS — a closed-set comparison over the platform's own
 * normalized tokens. No database, no provider, no clock, no cache, nothing per-user: the same query gives
 * the same answer for every actor in every tenancy, which is what keeps it from becoming an access rule.
 */

/**
 * PAY TERMS THAT ARE UNAMBIGUOUS ON THEIR OWN.
 *
 * One of these appearing in a query is enough to know the question is about money, because none of them
 * has a second reading in this language and none of them can describe a person, a position or a unit:
 * «دستمزد» (wages), «مزد» (wage), «فیش» (payslip), «مزایا»/«مزایای» (benefits), «پاداش» (bonus),
 * «پرداختی» (payment).
 *
 * MATCHED AS TOKENS, NEVER AS SUBSTRINGS. A substring rule would read «حقوقی» (legal) as «حقوق» (salary)
 * and refuse «کارشناس حقوقی» — a real position title in this corpus's own vocabulary — which is exactly
 * the over-suppression this file must not commit.
 */
export const HR_EMPLOYEE_DIRECTORY_PAY_TERMS: readonly string[] = Object.freeze([
  'دستمزد',
  'مزد',
  'فیش',
  'مزایا',
  'مزایای',
  'پاداش',
  'پرداختی',
]);

/**
 * THE ONE PAY TERM WITH A SECOND, LEGITIMATE READING: «حقوق» means SALARY and also LAW.
 *
 * «کارشناس حقوق» is a person this directory is the right answer to, and «حقوق کارکنان» is a payroll
 * question it cannot answer — the same token, two different questions. So this term is NEVER sufficient on
 * its own: it suppresses only together with a term from the context set below. That is the difference
 * between a rule that recognises pay and a rule that refuses every query containing a common word, and it
 * is why the ambiguous term is declared separately rather than merged into the set above.
 */
export const HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS: readonly string[] = Object.freeze(['حقوق']);

/**
 * THE SECOND EVIDENCE «حقوق» NEEDS: words that make the money reading the only reading.
 *
 * Each is a LEDGER, AGGREGATE OR COLLECTIVE word — an amount, a currency, an operation on money, a
 * population, or a statement document. None of them can be part of a person's name, a position title or a
 * unit name in this corpus, which is what makes the pair «حقوق» + one of these a statement about pay rather
 * than about people. They never suppress ANYTHING on their own: «کارکنان واحد مالی» is a question about
 * people, and it still receives a directory card.
 */
export const HR_EMPLOYEE_DIRECTORY_PAY_CONTEXT_TERMS: readonly string[] = Object.freeze([
  'کارکنان',
  'پرسنل',
  'مبلغ',
  'ریال',
  'تومان',
  'محاسبه',
  'افزایش',
  'کاهش',
  'نرخ',
  'جمع',
  'خالص',
  'ناخالص',
  'مالیات',
  'بیمه',
  'واریز',
  'لیست',
  'ماهانه',
  'پرداخت',
]);

/**
 * The suffixes that may follow a term without changing what it means.
 *
 * WHY IT EXISTS. The platform's own normalizer attaches a detached plural marker to the preceding token
 * (`«حقوق ها»` and `«حقوقها»` both arrive as the single token `حقوقها`), so a set of bare stems would miss
 * every plural spelling. This is the SAME closed set of plural markers that normalizer folds, not a new
 * stemming rule: no other suffix is accepted, so «حقوقی» remains a different word from «حقوق».
 */
const PAY_TERM_SUFFIXES: readonly string[] = Object.freeze(['', 'ها', 'های', 'هایی']);

/**
 * True when one normalized token carries one of these terms, plural forms included.
 *
 * Exact stem plus a closed set of plural suffixes — never a substring and never a prefix, so neither
 * «حقوقی» nor «مزدحم» can be misread as a pay term.
 */
function carriesTerm(token: string, terms: readonly string[]): boolean {
  return terms.some((term) => PAY_TERM_SUFFIXES.some((suffix) => token === `${term}${suffix}`));
}

/**
 * The directory source's relevance advisor — the platform contract's `SearchSourceAdapter.relevance`.
 *
 * TWO WAYS TO BE REFUSED, IN THIS ORDER:
 *  1. an UNAMBIGUOUS pay term: one token is proof;
 *  2. «حقوق» TOGETHER WITH a ledger/collective word: the pair is proof, and neither half is.
 *
 * EVERYTHING ELSE IS `ALLOW`, AND THAT IS THE CRITICAL HALF OF THE DESIGN. `UNCERTAIN` is NOT a softer kind
 * of "no" at this seam — the registry reads `UNCERTAIN` as a refusal — so an advisor that answered
 * `UNCERTAIN` for the queries it merely did not recognise would silence the directory for the whole
 * product: the people search would return nothing, for every query, silently. The conservative value here
 * is therefore `ALLOW`. This source refuses only what it can prove is not its business and accepts
 * responsibility for everything else, exactly as it did before this phase.
 *
 * The query arrives already normalized by the platform (`SearchSourceRelevanceRequest.normalizedQuery`), so
 * this function performs no normalization of its own and owns no second spelling of any word: the terms
 * above are written the way the platform's single pipeline writes them.
 */
export function employeeDirectorySearchRelevance(
  request: SearchSourceRelevanceRequest
): SearchSourceRelevanceDecision {
  const tokens = request.normalizedQuery.split(' ').filter((token) => token.length > 0);

  if (tokens.some((token) => carriesTerm(token, HR_EMPLOYEE_DIRECTORY_PAY_TERMS))) {
    return SEARCH_SOURCE_RELEVANCE.SUPPRESS;
  }

  const asksAboutPay = tokens.some((token) =>
    carriesTerm(token, HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS)
  );
  const namesLedgerContext = tokens.some((token) =>
    carriesTerm(token, HR_EMPLOYEE_DIRECTORY_PAY_CONTEXT_TERMS)
  );

  if (asksAboutPay && namesLedgerContext) return SEARCH_SOURCE_RELEVANCE.SUPPRESS;

  return SEARCH_SOURCE_RELEVANCE.ALLOW;
}
