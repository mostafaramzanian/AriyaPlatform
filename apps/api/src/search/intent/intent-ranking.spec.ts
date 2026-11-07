import { INTENT_CATALOGUE } from './intent-catalogue';
import {
  INTENT_ADMISSION_EVIDENCE_IDF,
  INTENT_SUGGESTION_MARGIN,
  MAX_INTENT_SUGGESTIONS,
  MIN_INTENT_QUERY_LENGTH,
  MIN_INTENT_SCORE,
} from './intent.constants';
import {
  admitIntent,
  applyPhraseBonus,
  buildIntentMatchProfile,
  buildIntentTokenIndex,
  cosineSimilarity,
  intentConfidence,
  intentQueryTokens,
  scoreIntent,
  scoreIntentLexically,
  withinSuggestionBand,
  type IntentMatchProfile,
  type IntentTokenIndex,
} from './intent-ranking';
import { intentTokenKey } from './intent-vocabulary';
import { normalizeSearchText, normalizedTokens } from '../persian-normalize';

/**
 * PHASE P-INTENT: the acceptance fixture for intent discovery, WITH NO PROVIDER.
 *
 * WHY THIS FILE EXISTS
 * -------------------
 * The phase's acceptance criterion is that a Persian sentence typed into the global search box
 * reaches the right capability on a deployment with NO embedding credential configured. That makes
 * the deterministic arm the contract, and this file is where the contract is pinned: every phrase
 * below is scored through the SAME functions and the SAME thresholds the resolver uses, so a change
 * to a weight, a floor or a catalogue entry that breaks the scenario fails here rather than in
 * production.
 *
 * BOTH DIRECTIONS ARE PINNED. Recall alone is trivial to satisfy (suggest everything) and precision
 * alone is trivial to satisfy (suggest nothing). The unrelated queries below are as much a part of
 * the fixture as the acceptance phrases: a suggestion list that appears for a ticket number or a
 * colleague's surname teaches users to ignore it.
 *
 * NO Nest CONTAINER, NO DATABASE, NO NETWORK. `intent-ranking.ts` is pure by construction; only the
 * availability stage touches RBAC and the entitlement registry, and that stage is covered by the
 * resolver's own tests rather than here.
 */

const profiles: readonly IntentMatchProfile[] = INTENT_CATALOGUE.map((definition) =>
  buildIntentMatchProfile(definition)
);
const index: IntentTokenIndex = buildIntentTokenIndex(profiles);

const profileOf = (intentId: string): IntentMatchProfile => {
  const profile = profiles.find((candidate) => candidate.intentId === intentId);
  if (!profile) throw new Error(`Unknown intent in fixture: ${intentId}`);
  return profile;
};

/**
 * The deterministic pipeline EXACTLY as `IntentResolverService` runs it — score, the REAL admission
 * gate, the REAL display band, then order — minus the availability stage.
 *
 * IT NOW CALLS THE PRODUCT'S OWN FUNCTIONS rather than restating its floors. The earlier version
 * duplicated the two comparisons "deliberately", on the argument that a fixture which disagrees with
 * the resolver stops describing the product; that argument is better served by calling
 * `admitIntent` and `withinSuggestionBand`, which makes disagreement impossible instead of merely
 * detectable.
 */
function suggest(query: string, limit = MAX_INTENT_SUGGESTIONS): string[] {
  const normalized = normalizeSearchText(query);
  if (normalized.length < MIN_INTENT_QUERY_LENGTH) return [];

  const tokens = intentQueryTokens(normalized);

  const scored = INTENT_CATALOGUE.map((definition) => {
    const profile = profileOf(definition.id);
    const lexical = scoreIntentLexically(tokens, normalized, profile, index);
    const score = scoreIntent(applyPhraseBonus(lexical), null);

    return { definition, lexical, score };
  });

  const topScore = scored.reduce((best, candidate) => Math.max(best, candidate.score), 0);

  return scored
    .filter((candidate) => admitIntent(candidate.score, candidate.lexical.evidence, null, topScore))
    .filter((candidate) => withinSuggestionBand(candidate.score, topScore))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.definition.priority - a.definition.priority ||
        a.definition.id.localeCompare(b.definition.id)
    )
    .slice(0, limit)
    .map((candidate) => candidate.definition.id);
}

describe('intent discovery - acceptance phrases (deterministic arm only)', () => {
  it('routes a leave-filing sentence to hr.leave.create', () => {
    expect(suggest('میخوام مرخصی ثبت کنم')[0]).toBe('hr.leave.create');
  });

  it('routes the formal spelling to the same intent as the colloquial one', () => {
    // «میخواهم» and «میخوام» are DIFFERENT tokens to the normalizer; both must work.
    expect(suggest('میخواهم درخواست مرخصی بدهم')[0]).toBe('hr.leave.create');
  });

  it('routes a mission sentence to hr.mission.create', () => {
    expect(suggest('میخوام مأموریت ثبت کنم')[0]).toBe('hr.mission.create');
  });

  it('routes an approval question to the approval inbox, not the filing page', () => {
    expect(suggest('مرخصی‌های در انتظار تأیید')[0]).toBe('hr.leave.approvals');
  });

  it('routes a stock question to inventory.stock.lookup', () => {
    expect(suggest('موجودی کالا چقدر است')[0]).toBe('inventory.stock.lookup');
  });

  it('routes a correspondence question to correspondence search', () => {
    expect(suggest('جستجوی نامه و مکاتبات اداری')[0]).toBe('correspondence.search');
  });

  it('routes an org-chart question to the chart, not to the employee list', () => {
    expect(suggest('چارت سازمانی را می‌خواهم')[0]).toBe('hr.organization.view');
  });

  it('never returns more than the suggestion cap', () => {
    expect(suggest('گزارش مرخصی').length).toBeLessThanOrEqual(MAX_INTENT_SUGGESTIONS);
  });
});

describe('intent discovery - unrelated queries stay silent', () => {
  const unrelated = [
    '1234567', // a ticket number
    'رضایی', // a colleague's surname
    'اسکرام مستر', // vocabulary the catalogue does not own
    'لطفا', // pure politeness: broad coverage, no evidence
  ];

  it.each(unrelated)('suggests nothing for %s', (query) => {
    expect(suggest(query)).toEqual([]);
  });

  it('suggests nothing for a query shorter than the minimum', () => {
    expect(suggest('مر')).toEqual([]);
  });
});

describe('intent ranking - scoring invariants', () => {
  it('scores a specific multi-word phrase above a single generic word', () => {
    const exact = scoreIntentLexically(
      intentQueryTokens(normalizeSearchText('مرخصی استحقاقی')),
      normalizeSearchText('مرخصی استحقاقی'),
      profileOf('hr.leave.create'),
      index
    );
    const partial = scoreIntentLexically(
      intentQueryTokens(normalizeSearchText('مرخصی')),
      normalizeSearchText('مرخصی'),
      profileOf('hr.leave.create'),
      index
    );

    expect(exact.coverage).toBeGreaterThanOrEqual(partial.coverage);
    expect(exact.phrases).toBeGreaterThan(partial.phrases);
  });

  it('reports matched terms most specific first', () => {
    const evidence = scoreIntentLexically(
      intentQueryTokens(normalizeSearchText('میخوام مرخصی ثبت کنم')),
      normalizeSearchText('میخوام مرخصی ثبت کنم'),
      profileOf('hr.leave.create'),
      index
    );

    expect(evidence.matched.length).toBeGreaterThan(0);
    // A phrase hit is narrower than any single word, so it leads the list.
    expect(evidence.matched[0]).toContain(' ');
  });

  it('never lets the phrase bonus rescue zero coverage', () => {
    expect(applyPhraseBonus({ coverage: 0, evidence: 9, phrases: 3, matched: ['x y'] })).toBe(0);
  });

  it('takes the MAXIMUM of the two arms, never their sum', () => {
    // A perfect semantic match with no lexical support cannot exceed the trust cap.
    expect(scoreIntent(0, 1)).toBeCloseTo(0.92, 5);
    // A strong lexical score is not inflated by a weak semantic one.
    expect(scoreIntent(0.9, 0.1)).toBeCloseTo(0.9, 5);
    expect(scoreIntent(0.9, 1)).toBeCloseTo(0.92, 5);
  });

  it('treats a missing query embedding as no semantic evidence', () => {
    expect(scoreIntent(0.4, null)).toBeCloseTo(0.4, 5);
  });

  it('buckets confidence into exactly HIGH and MEDIUM', () => {
    expect(intentConfidence(0.99)).toBe('HIGH');
    expect(intentConfidence(0.31)).toBe('MEDIUM');
    expect(['HIGH', 'MEDIUM']).toContain(intentConfidence(MIN_INTENT_SCORE));
  });
});

describe('intent ranking - the vocabulary model this phase corrected', () => {
  /** Every single-token key in a profile. Phrases are excluded: they are the span evidence. */
  const tokenKeys = (intentId: string): string[] =>
    profileOf(intentId)
      .tokens.filter((token) => !token.phrase)
      .map((token) => token.key);

  const phraseKeys = (intentId: string): string[] =>
    profileOf(intentId)
      .tokens.filter((token) => token.phrase)
      .map((token) => token.key);

  it('takes single tokens from ONE-WORD terms only', () => {
    // «حذف شده», «درخواست چک جدید» and «اضافه کار» are phrases; their parts are not vocabulary.
    expect(tokenKeys('core.trash.view')).not.toContain('شده');
    expect(tokenKeys('financial.check.create')).not.toContain('جدید');
    expect(tokenKeys('hr.attendance.mine')).not.toContain('اضافه');
    expect(tokenKeys('inventory.item.search')).toContain('کالا');
  });

  it('takes no single token from a curated SENTENCE', () => {
    // «شماره داخلی فلانی چند است» made «چند» the directory's strongest token; «نامههای در جریان»
    // made «در» a token in a dozen entries.
    expect(tokenKeys('core.directory.search')).not.toContain('چند');
    expect(tokenKeys('correspondence.inbox')).not.toContain('در');
    expect(tokenKeys('hr.leave.create')).not.toContain('کنم');
  });

  it('takes no span from a curated SENTENCE either', () => {
    // «کارکرد این ماه من» contributed «این ماه», which answered «بخشنامههای این ماه رو ببینم».
    expect(phraseKeys('hr.attendance.mine')).not.toContain('این ماه');
    expect(suggest('بخشنامههای این ماه رو ببینم')[0]).toBe('core.announcements.view');
  });

  it('collapses an ATTACHED plural onto the catalogue’s own name', () => {
    expect(intentTokenKey('نظرسنجیهای')).toBe('نظرسنجی');
    expect(intentTokenKey('چکهای')).toBe('چک');
    // …and leaves a word whose stem is not a plural alone.
    expect(intentTokenKey('استحقاقی')).toBe('استحقاقی');

    expect(suggest('نظرسنجیهای در دسترس')[0]).toBe('core.surveys.view');
  });

  it('matches a curated collocation as a WHOLE span, never through its words', () => {
    expect(phraseKeys('hr.leave.create')).toContain('سر کار نیام');
    expect(tokenKeys('hr.leave.create')).not.toContain('سر');
    expect(tokenKeys('hr.leave.create')).not.toContain('کار');
    expect(phraseKeys('hr.mission.create')).toContain('شهر دیگری');
    expect(tokenKeys('hr.mission.create')).not.toContain('شهر');
    // The three-word collocation must not register its two-word fragment.
    expect(phraseKeys('hr.mission.create')).not.toContain('برای کار');
  });

  it('counts a matched phrase as evidence, not merely as a bonus', () => {
    const evidence = scoreIntentLexically(
      intentQueryTokens(normalizeSearchText('درخواست چک جدید برای من')),
      normalizeSearchText('درخواست چک جدید برای من'),
      profileOf('financial.check.create'),
      index
    );

    expect(evidence.phrases).toBeGreaterThan(0);
    expect(evidence.evidence).toBeGreaterThan(0);
    expect(applyPhraseBonus(evidence)).toBeGreaterThan(evidence.coverage);
  });

  it('understands a sentence that names no capability word at all', () => {
    // The phase's mandatory scenario, and the two brief examples of the same kind.
    expect(suggest('میخوام چند روز سر کار نیام، کار شخصی دارم')[0]).toBe('hr.leave.create');
    expect(suggest('لازمه چند روز استراحت کاری داشته باشم')[0]).toBe('hr.leave.create');
    expect(suggest('یه درخواست دارم که چند روز محل کار نباشم')[0]).toBe('hr.leave.create');
    expect(suggest('باید برای کار شرکت به شهر دیگری بروم')[0]).toBe('hr.mission.create');
    expect(suggest('میخواهم ببینم امروز چند ساعت کار کردهام')[0]).toBe('hr.attendance.mine');
  });

  it('does not read a question ABOUT a capability as a request FOR it', () => {
    // Both are hard negatives from the phase brief: a single shared subject word must not be enough
    // when the rest of the sentence belongs to something else.
    expect(suggest('برنامه مأموریت در گزارش تولید چیست؟')).not.toContain('hr.mission.create');
    expect(suggest('تعطیلات سالانه شرکت در گزارش مالی ثبت شده؟')).not.toContain('hr.leave.create');
    expect(suggest('آییننامه مأموریتها رو از کجا بخونم')).not.toContain('hr.mission.create');
  });

  it('keeps the absence verbs on the self-service surfaces only', () => {
    const suggestions = suggest('چند روز نمیام');

    expect(suggestions).toContain('hr.leave.create');
    expect(suggestions).not.toContain('hr.leave.approvals');
    expect(suggestions).not.toContain('hr.leave.team');
  });

  it('never admits a candidate with no subject evidence, however much of the query it covers', () => {
    expect(admitIntent(1, 0, null, 1)).toBe(false);
    expect(admitIntent(MIN_INTENT_SCORE, 0, null, 1)).toBe(false);
    expect(suggest('لطفا')).toEqual([]);
  });

  it('bands the shown list relative to its best candidate', () => {
    expect(withinSuggestionBand(0.9, 1)).toBe(true);
    expect(withinSuggestionBand(0.5, 1)).toBe(false);
    expect(INTENT_SUGGESTION_MARGIN).toBeGreaterThan(0.5);
    expect(INTENT_ADMISSION_EVIDENCE_IDF).toBeGreaterThan(0);

    // A precise query shows the page it names, not a tail of weak echoes.
    expect(suggest('موجودی کالا چقدر است')[0]).toBe('inventory.stock.lookup');
    expect(suggest('موجودی کالا چقدر است').length).toBeLessThanOrEqual(MAX_INTENT_SUGGESTIONS);
  });

  it('normalizes the query tokens through the same key the profiles use', () => {
    expect(intentQueryTokens(normalizeSearchText('پیامهای من'))).toEqual(
      normalizedTokens('پیامهای من').map(intentTokenKey)
    );
  });
});

describe('intent ranking - cosine similarity', () => {
  it('is 1 for identical vectors and 0 for orthogonal ones', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });

  it('is 0 rather than throwing for unusable input', () => {
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0); // width mismatch
    expect(cosineSimilarity([], [])).toBe(0); // no vector
    expect(cosineSimilarity([0, 0], [0, 0])).toBe(0); // zero norm
  });
});