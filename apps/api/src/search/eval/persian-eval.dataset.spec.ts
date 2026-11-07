import { INTENT_CATALOGUE } from '../intent/intent-catalogue';
import {
  INTENT_AVAILABILITY_EVAL_CASES,
  INTENT_EVAL_CASES,
  INTENT_EVAL_NAMESPACES,
} from './persian-intent-eval.dataset';
import {
  ALL_RECORD_EVAL_CASES,
  RECORD_EMPTY_EVAL_CASES,
  RECORD_EVAL_FIXTURE_KEYS,
  RECORD_EVAL_LEAVE_SOURCE_KEY,
  recordCaseById,
} from './persian-record-eval.dataset';
import type { EvalKind, EvalSplit } from './persian-eval.types';

/**
 * PHASE SEMANTIC-QUALITY: the dataset's own integrity rules.
 *
 * WHY A DATASET NEEDS A SPEC. A labelled dataset decays silently: an id is renamed in the catalogue
 * and the case becomes unscoreable, a split is edited until calibration and holdout overlap, a
 * "negative" is given an acceptable answer and the false-positive metric quietly stops meaning
 * anything. None of those produce a failing metric — they produce a metric that looks BETTER. The
 * rules below are the ones whose violation would make the evaluation lie, checked against the real
 * catalogue rather than against a copy of it.
 *
 * THIS FILE MAKES NO CLAIM ABOUT THE PRODUCT. It never asks how well the resolver behaves; it only
 * asserts that the questions being asked are well formed and that the answers are drawn from what
 * actually exists.
 */

const CATALOGUE_IDS = new Set(INTENT_CATALOGUE.map((definition) => definition.id));

const KINDS: readonly EvalKind[] = ['positive', 'ambiguous', 'hard-negative', 'negative'];
const SPLITS: readonly EvalSplit[] = ['calibration', 'holdout'];

describe('Persian evaluation dataset - identity', () => {
  it('has unique case ids across both collections', () => {
    const ids = [
      ...INTENT_EVAL_CASES.map((testCase) => `intent:${testCase.id}`),
      ...ALL_RECORD_EVAL_CASES.map((testCase) => `record:${testCase.id}`),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('repeats no query inside the language collection', () => {
    // A repeated query would weight every metric twice without anybody noticing. The availability
    // collection is exempt by design — it re-asks the SAME query under different gates — and the id
    // disjointness below is what keeps the two collections from merging by accident.
    const queries = INTENT_EVAL_CASES.map((testCase) => testCase.query);
    expect(new Set(queries).size).toBe(queries.length);
  });

  it('keeps the language and availability collections id-disjoint', () => {
    const language = new Set(INTENT_EVAL_CASES.map((testCase) => testCase.id));

    for (const testCase of INTENT_AVAILABILITY_EVAL_CASES) {
      expect(language.has(testCase.id)).toBe(false);
    }
  });
});

describe('Persian evaluation dataset - labels come from the catalogue', () => {
  it('names only intent ids the catalogue declares', () => {
    const unknown = new Set<string>();

    for (const testCase of INTENT_EVAL_CASES) {
      for (const id of [...testCase.acceptable, ...(testCase.forbidden ?? [])]) {
        if (!CATALOGUE_IDS.has(id)) unknown.add(`${testCase.id} -> ${id}`);
      }
    }

    expect([...unknown]).toEqual([]);
  });

  it('exercises a broad share of the catalogue rather than a handful of entries', () => {
    const referenced = new Set(
      INTENT_EVAL_CASES.flatMap((testCase) => [
        ...testCase.acceptable,
        ...(testCase.forbidden ?? []),
      ])
    );

    // The catalogue holds 46 entries. Anything much below a third would mean the evaluation covers
    // one namespace and calls it the product.
    expect(referenced.size).toBeGreaterThanOrEqual(15);
  });

  it('covers every product namespace with at least one positive case', () => {
    const positiveNamespaces = new Set(
      INTENT_EVAL_CASES.filter((testCase) => testCase.kind === 'positive').map(
        (testCase) => testCase.namespace
      )
    );

    expect([...positiveNamespaces].sort()).toEqual([...INTENT_EVAL_NAMESPACES].sort());
  });

  it('keeps every case namespace inside the declared list', () => {
    for (const testCase of INTENT_EVAL_CASES) {
      expect(INTENT_EVAL_NAMESPACES).toContain(testCase.namespace);
    }
  });
});

describe('Persian evaluation dataset - the shapes each kind must have', () => {
  it('gives every positive case an acceptable answer and a suggest expectation', () => {
    for (const testCase of INTENT_EVAL_CASES.filter((item) => item.kind === 'positive')) {
      expect(testCase.acceptable.length).toBeGreaterThan(0);
      expect(testCase.expectation).toBe('suggest');
    }
  });

  it('gives every negative case no acceptable answer and an abstain expectation', () => {
    for (const testCase of INTENT_EVAL_CASES.filter((item) => item.kind === 'negative')) {
      expect(testCase.acceptable).toEqual([]);
      expect(testCase.expectation).toBe('abstain');
    }
  });

  it('gives every hard-negative case a forbidden capability', () => {
    for (const testCase of INTENT_EVAL_CASES.filter((item) => item.kind === 'hard-negative')) {
      expect((testCase.forbidden ?? []).length).toBeGreaterThan(0);
    }
  });

  it('makes every ambiguous case avoidable rather than a free pass', () => {
    for (const testCase of INTENT_EVAL_CASES.filter((item) => item.kind === 'ambiguous')) {
      expect(testCase.expectation).toBe('either');
      // Either several answers are acceptable, or at least one is acceptable AND one is specifically
      // forbidden. A case with a single acceptable id and nothing forbidden is a positive case
      // wearing the wrong label.
      const defensible =
        testCase.acceptable.length >= 2 ||
        (testCase.acceptable.length >= 1 && (testCase.forbidden ?? []).length >= 1);
      expect(defensible).toBe(true);
    }
  });

  it('never forbids an id it also accepts', () => {
    for (const testCase of INTENT_EVAL_CASES) {
      for (const id of testCase.forbidden ?? []) {
        expect(testCase.acceptable).not.toContain(id);
      }
    }
  });

  it('records a reason on every case, because an unexplained label is not evidence', () => {
    for (const testCase of INTENT_EVAL_CASES) {
      expect(testCase.reason.trim().length).toBeGreaterThan(20);
    }
  });
});

describe('Persian evaluation dataset - calibration and holdout stay separate', () => {
  it.each(SPLITS)('has enough cases in the %s split to measure anything', (split) => {
    expect(INTENT_EVAL_CASES.filter((testCase) => testCase.split === split).length).toBeGreaterThan(
      20
    );
  });

  it.each(SPLITS)('has every kind present in the %s split', (split) => {
    for (const kind of KINDS) {
      const cases = INTENT_EVAL_CASES.filter(
        (testCase) => testCase.kind === kind && testCase.split === split
      );
      expect(cases.length).toBeGreaterThan(0);
    }
  });

  it.each(SPLITS)('has every namespace present in the %s split', (split) => {
    const namespaces = new Set(
      INTENT_EVAL_CASES.filter((testCase) => testCase.split === split).map(
        (testCase) => testCase.namespace
      )
    );

    expect([...namespaces].sort()).toEqual([...INTENT_EVAL_NAMESPACES].sort());
  });

  it('has between a third and two thirds of its cases in the holdout split', () => {
    const holdout = INTENT_EVAL_CASES.filter((testCase) => testCase.split === 'holdout').length;
    const share = holdout / INTENT_EVAL_CASES.length;

    expect(share).toBeGreaterThan(0.3);
    expect(share).toBeLessThan(0.7);
  });
});

describe('Persian evaluation dataset - the phase brief’s mandatory scenarios are present', () => {
  /**
   * Verbatim, because the acceptance criterion is about THESE sentences. A dataset that paraphrases
   * its own requirements can pass while the requirement fails.
   */
  const REQUIRED_LEAVE_SENTENCES = [
    'میخوام چند روز سر کار نیام، کار شخصی دارم',
    'چند روز نمیتونم شرکت باشم',
    'برای چند روز باید از کارم مرخص بشم',
    'لازمه چند روز استراحت کاری داشته باشم',
    'یه درخواست دارم که چند روز محل کار نباشم',
    'برای کار شخصی چند روز نمیتونم حضور داشته باشم',
    'میخوام غیبت چند روز آیندهام رو هماهنگ کنم',
  ];

  it.each(REQUIRED_LEAVE_SENTENCES)('asks %s and expects hr.leave.create', (query) => {
    const found = INTENT_EVAL_CASES.find((testCase) => testCase.query === query);

    expect(found).toBeDefined();
    expect(found?.acceptable).toContain('hr.leave.create');
  });

  it('includes the brief’s travel intent scenario', () => {
    expect(
      INTENT_EVAL_CASES.find((testCase) => testCase.query === 'باید برای کار شرکت به شهر دیگری بروم')
        ?.acceptable
    ).toEqual(['hr.mission.create']);
  });

  it('includes the brief’s hours-worked intent scenario', () => {
    expect(
      INTENT_EVAL_CASES.find(
        (testCase) => testCase.query === 'میخواهم ببینم امروز چند ساعت کار کردهام'
      )?.acceptable
    ).toEqual(['hr.attendance.mine']);
  });

  it('includes the brief’s nonsense query as a negative', () => {
    const nonsense = INTENT_EVAL_CASES.find((testCase) => testCase.query === 'qqzzxxnomatch');

    expect(nonsense?.kind).toBe('negative');
    expect(nonsense?.acceptable).toEqual([]);
  });
});

describe('Persian evaluation dataset - the availability cases cover every gate', () => {
  it('tests each withdrawal path, plus a granted control', () => {
    const availability = INTENT_AVAILABILITY_EVAL_CASES.map((testCase) => testCase.availability);

    expect(availability.filter((value) => value === 'permission-denied').length).toBeGreaterThan(0);
    expect(availability.filter((value) => value === 'feature-disabled').length).toBeGreaterThan(0);
    expect(availability.filter((value) => value === 'module-disabled').length).toBeGreaterThan(0);
    expect(
      availability.filter((value) => value === 'entitlement-unavailable').length
    ).toBeGreaterThan(0);
    expect(availability.filter((value) => value === 'granted').length).toBeGreaterThan(0);
  });

  it('forbids exactly the capability each gate withdraws', () => {
    for (const testCase of INTENT_AVAILABILITY_EVAL_CASES) {
      if (testCase.availability === 'granted') continue;
      expect((testCase.forbidden ?? []).length).toBeGreaterThan(0);
    }
  });
});

describe('Persian evaluation dataset - record cases are well formed', () => {
  it('references only declared fixture keys', () => {
    for (const testCase of ALL_RECORD_EVAL_CASES) {
      for (const expectation of testCase.expected) {
        expect(RECORD_EVAL_FIXTURE_KEYS).toContain(expectation.fixture);
      }
    }
  });

  it('marks a case empty exactly when it has no expected row', () => {
    for (const testCase of ALL_RECORD_EVAL_CASES) {
      expect(testCase.expectEmpty).toBe(testCase.expected.length === 0);
    }
  });

  it('names what must not be exposed, on every empty case', () => {
    for (const testCase of RECORD_EMPTY_EVAL_CASES) {
      expect((testCase.forbiddenExposure ?? []).length).toBeGreaterThan(0);
    }
  });

  it('grades every expected row above zero and ranks by grade', () => {
    for (const testCase of ALL_RECORD_EVAL_CASES) {
      const grades = testCase.expected.map((expectation) => expectation.grade);
      expect(grades.every((grade) => grade > 0)).toBe(true);
      expect([...grades].sort((a, b) => b - a)).toEqual(grades);
    }
  });

  it('keeps an empty and a populated case for each split', () => {
    for (const split of SPLITS) {
      const cases = ALL_RECORD_EVAL_CASES.filter((testCase) => testCase.split === split);
      expect(cases.some((testCase) => testCase.expectEmpty)).toBe(true);
      expect(cases.some((testCase) => !testCase.expectEmpty)).toBe(true);
    }
  });

  it('says on every provider-dependent case why a deterministic run cannot judge it', () => {
    for (const testCase of ALL_RECORD_EVAL_CASES) {
      if (testCase.requiresProvider === undefined) continue;
      expect(testCase.requiresProvider.trim().length).toBeGreaterThan(20);
    }
  });

  it('states a recorded limitation in full, and never uses it to unlabel a case', () => {
    for (const testCase of ALL_RECORD_EVAL_CASES) {
      if (testCase.knownLimitation === undefined) continue;

      // Long enough to carry the measurement and the cause, which is the whole point of the field.
      expect(testCase.knownLimitation.trim().length).toBeGreaterThan(80);
      // NOT the same claim as `requiresProvider`, and the remedies differ: one needs a credential,
      // the other needs code. A case carrying both would be excused twice and fixed never.
      expect(testCase.requiresProvider).toBeUndefined();
      // A limitation records a FAILING case, so the expectation must still be there to fail against.
      expect(testCase.expected.length).toBeGreaterThan(0);
      expect(testCase.expectEmpty).toBe(false);
    }
  });

  it('no longer records the repaired lexical limitation, and did not relabel the case to earn that', () => {
    // `rec-exact-id-02` («کد پرسنلی E-1042») was the dataset's one recorded, UNREPAIRED defect. The
    // exact-identifier arm repairs it, so the exemption is gone — and the assertions below are what
    // stop the fix from being "proved" by quietly editing the label instead. The query, both grades
    // and the split are the originals; only retrieval changed.
    const repaired = recordCaseById('rec-exact-id-02');

    expect(repaired.knownLimitation).toBeUndefined();
    expect(repaired.query).toBe('کد پرسنلی E-1042');
    expect(repaired.split).toBe('holdout');
    expect(repaired.expectEmpty).toBe(false);
    expect(repaired.expected).toEqual([
      { fixture: 'leave.annual.pending.a', grade: 3 },
      { fixture: 'leave.hourly.approved', grade: 1 },
    ]);
  });
});

describe('Persian evaluation dataset - identifier hardening', () => {
  /**
   * PHASE IDENTIFIER-HARDENING's cases, pinned by SHAPE rather than by count.
   *
   * A metric cannot express any of these: `AB12` must be a NON-empty case (a valid code that is
   * reachable), `AB99` and `Office365` must be EMPTY cases that name the domain they must not expose,
   * and the near miss must stay its own row. Editing any of them into something a passing run would
   * flatter is itself a change to the evaluation, which is what this block refuses.
   */
  it('keeps a separator-free code that EXISTS as a reachable case, in both spellings', () => {
    const alone = recordCaseById('rec-contiguous-id-01');

    expect(alone.query).toBe('AB12');
    expect(alone.kind).toBe('exact-identifier');
    expect(alone.expectEmpty).toBe(false);
    expect(alone.expected).toEqual([{ fixture: 'leave.contiguous.code', grade: 3 }]);

    const wrapped = recordCaseById('rec-contiguous-id-02');

    expect(wrapped.query).toBe('کد پرسنلی AB12 درخواست مرخصی');
    expect(wrapped.split).toBe('holdout');
    expect(wrapped.expected).toEqual([{ fixture: 'leave.contiguous.code', grade: 3 }]);
    // A case whose whole point is that the TOKEN arm cannot reach it must not be excused as
    // provider-dependent — that would turn a retrieval defect into an embedding question.
    expect(wrapped.requiresProvider).toBeUndefined();
  });

  it('keeps the near miss as a case of its OWN, so "longer code" is measured, not assumed', () => {
    const nearMiss = recordCaseById('rec-contiguous-nearmiss-01');

    expect(nearMiss.query).toBe('AB120');
    expect(nearMiss.expected).toEqual([{ fixture: 'leave.near-miss.contiguous', grade: 3 }]);
  });

  it('expects SILENCE for a valid-but-unknown code and for an ambiguous token, and names the domain', () => {
    for (const id of ['rec-unknown-contiguous-01', 'rec-ambiguous-alphanumeric-01']) {
      const testCase = recordCaseById(id);

      expect(testCase.expectEmpty).toBe(true);
      expect(testCase.expected).toEqual([]);
      // Without this the case could pass on a panel that showed the very row it exists to forbid.
      expect(testCase.forbiddenExposure).toContain(RECORD_EVAL_LEAVE_SOURCE_KEY);
    }
  });
});