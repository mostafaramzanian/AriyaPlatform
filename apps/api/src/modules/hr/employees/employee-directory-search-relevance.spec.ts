import { normalizeForQuery } from '../../../search/persian-normalize';
import {
  SEARCH_SOURCE_RELEVANCE,
  type SearchSourceRelevanceDecision,
} from '../../../platform/search-source/search-source.contract';
import {
  HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS,
  HR_EMPLOYEE_DIRECTORY_PAY_CONTEXT_TERMS,
  HR_EMPLOYEE_DIRECTORY_PAY_TERMS,
  employeeDirectorySearchRelevance,
} from './employee-directory-search-relevance';

/**
 * PHASE HR-SEARCH-5: the policy the directory refuses queries by.
 *
 * EVERY CASE IS DRIVEN THROUGH `normalizeForQuery`, which is the SAME function the platform used to build
 * the query it hands the advisor. A test that spelled its own tokens would agree with itself while
 * disagreeing with production — the mistake this arrangement makes impossible: the vocabulary in the
 * module under test and the text in these cases are related by the real normalizer, not by hand.
 *
 * THE TABLE IS DELIBERATELY TWO-SIDED. Over-suppression is a visible regression on real people-discovery
 * queries, so for every compensation query refused there is a role query that must still be answered — and
 * the adversarial pairs (`«کارشناس حقوق»` against `«حقوق کارکنان»`) are the ones that keep the rule from
 * degenerating into "refuse anything containing a common word".
 */
const decision = (query: string): SearchSourceRelevanceDecision =>
  employeeDirectorySearchRelevance({ normalizedQuery: normalizeForQuery(query) });

describe('employeeDirectorySearchRelevance — the compensation questions this source cannot answer', () => {
  it('REFUSES the measured defect and its spellings', () => {
    for (const query of [
      // The exact query this phase was opened for: measured at 0.47 on this corpus, which is why it
      // returned a card — and why the fix cannot be a similarity threshold.
      'حقوق کارکنان واحد مالی',
      'حقوق کارکنان',
      'حقوق و دستمزد کارکنان',
      'فیش حقوقی کارکنان واحد مالی',
      'دستمزد کارکنان واحد مالی',
      'مزایای کارکنان',
      'پاداش کارکنان',
      'پرداختی کارکنان واحد مالی',
      // And the questions «حقوق» alone cannot settle, where the second word makes the money reading the
      // only reading.
      'حقوق پرسنل',
      'افزایش حقوق کارکنان',
      'محاسبه حقوق ماهانه',
      'حقوق ناخالص',
      'لیست حقوق',
    ]) {
      expect({ query, decision: decision(query) }).toEqual({
        query,
        decision: SEARCH_SOURCE_RELEVANCE.SUPPRESS,
      });
    }
  });

  it('ALLOWS the phase’s positive control and every real people-discovery query', () => {
    for (const query of [
      // The control the brief names, verbatim.
      'کارشناس واحد مالی را پیدا کن',
      'کارشناس واحد مالی',
      'واحد مالی',
      'مدیر مالی',
      'نگار تهرانی',
      'مهسا رضایی',
      'کارشناس حسابداری',
      'کارشناس فناوری اطلاعات',
      'سرپرست انبار',
      'کارکنان واحد فناوری اطلاعات',
      'کد پرسنلی E-7001',
      'E-7001',
      // An unrelated query, and an empty one: nothing to refuse, and nothing to hide behind a refusal.
      'طرز تهیه غذای ساده',
      'qqzzxxnomatch',
      'مرخصی بدون حقوق',
      '',
    ]) {
      expect({ query, decision: decision(query) }).toEqual({
        query,
        decision: SEARCH_SOURCE_RELEVANCE.ALLOW,
      });
    }
  });
});

/**
 * THE RULE'S MECHANICS, asserted where they can be seen.
 *
 * Three properties carry the whole design, and each is a place a "simplification" would silently break the
 * product: token matching (not substring), the plural folding the platform's normalizer performs before the
 * advisor ever sees the query, and the two-evidence rule that keeps «حقوقی» — legal — out of a rule about
 * pay.
 */
describe('employeeDirectorySearchRelevance — why the vocabulary is shaped the way it is', () => {
  it('matches whole TOKENS, so a word that merely CONTAINS a pay term is not a pay term', () => {
    // «حقوقی» is legal, «کارشناس حقوقی» is a person, and this source is the right answer to them.
    expect(normalizeForQuery('کارشناس حقوقی')).toContain('حقوقی');
    expect(decision('کارشناس حقوقی')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    expect(decision('کارشناس حقوق')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    // ...while the token ITSELF, with a ledger word beside it, is a refusal.
    expect(decision('حقوق کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });

  it('folds the plural spellings the platform’s normalizer folds, and no others', () => {
    // The normalizer attaches a detached plural marker to the preceding token, so both spellings arrive as
    // ONE token — and a set of bare stems would miss both.
    expect(normalizeForQuery('حقوق ها')).toBe(normalizeForQuery('حقوقها'));
    expect(decision('حقوق ها کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
    expect(decision('حقوقها کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
    // An unattached «ی» is NOT a plural marker, which is what keeps «حقوقی» out (asserted above).
    expect(decision('مزایای کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });

  it('needs TWO pieces of evidence for the ambiguous term, and ONE for every unambiguous term', () => {
    // «حقوق» alone: allowed, because «کارشناس حقوق» is a real question this source answers.
    expect(decision('حقوق')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    // A context word alone: allowed, because «کارکنان واحد مالی» is a question about PEOPLE.
    expect(decision('کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    expect(decision('واحد مالی')).toBe(SEARCH_SOURCE_RELEVANCE.ALLOW);
    // The pair: refused.
    expect(decision('حقوق کارکنان')).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });

  it('never answers UNCERTAIN — at this seam UNCERTAIN is a refusal', () => {
    const probes = [
      ...HR_EMPLOYEE_DIRECTORY_PAY_TERMS,
      ...HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS,
      ...HR_EMPLOYEE_DIRECTORY_PAY_CONTEXT_TERMS,
      'هیچ چیز نامربوط',
      'x',
    ];

    for (const probe of probes) {
      const answer = decision(probe);
      expect([SEARCH_SOURCE_RELEVANCE.ALLOW, SEARCH_SOURCE_RELEVANCE.SUPPRESS]).toContain(answer);
    }

    // And the three decisions really are three, so the assertion above is not vacuous.
    expect(Object.values(SEARCH_SOURCE_RELEVANCE)).toHaveLength(3);
  });

  it('declares its vocabulary as FROZEN lists, so no call site can extend the rule at runtime', () => {
    for (const vocabulary of [
      HR_EMPLOYEE_DIRECTORY_PAY_TERMS,
      HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS,
      HR_EMPLOYEE_DIRECTORY_PAY_CONTEXT_TERMS,
    ]) {
      expect(Object.isFrozen(vocabulary)).toBe(true);
      expect(vocabulary.length).toBeGreaterThan(0);
    }

    // The two sets are disjoint by construction: a term that were in both would be ambiguous and
    // unambiguous at once, and the rule would be unreadable.
    for (const term of HR_EMPLOYEE_DIRECTORY_AMBIGUOUS_PAY_TERMS) {
      expect(HR_EMPLOYEE_DIRECTORY_PAY_TERMS).not.toContain(term);
    }
  });

  it('is PURE and CASE-STABLE: the same query, the same answer, every time', () => {
    const first = decision('حقوق کارکنان واحد مالی');
    const second = decision('حقوق کارکنان واحد مالی');

    expect(first).toBe(second);
    expect(first).toBe(SEARCH_SOURCE_RELEVANCE.SUPPRESS);
  });
});
