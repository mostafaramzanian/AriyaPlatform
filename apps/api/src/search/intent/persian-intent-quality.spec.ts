import type { PermissionService } from '../../auth/rbac/services/permission.service';
import type { EntitlementPort } from '../../platform/entitlement/entitlement.contract';
import type { AIGatewayContract } from '../../platform/ai/ai-gateway.contract';
import { IntentAvailabilityService } from './intent-availability.service';
import { IntentEmbeddingService } from './intent-embedding.service';
import { IntentResolverService } from './intent-resolver.service';
import { INTENT_CATALOGUE } from './intent-catalogue';
import { normalizeForQuery } from '../persian-normalize';
import {
  INTENT_AVAILABILITY_EVAL_CASES,
  INTENT_EVAL_CASES,
  intentCasesOf,
} from '../eval/persian-intent-eval.dataset';
import {
  abstentionRate,
  describeMetric,
  incorrectSuggestionRate,
  meanReciprocalRank,
  precisionAt,
  rate,
  recallAt,
  top1Accuracy,
} from '../eval/persian-eval.metrics';
import type {
  CaseOutcome,
  EvalAvailability,
  EvalKind,
  EvalSplit,
  IntentEvalCase,
  MetricValue,
} from '../eval/persian-eval.types';
import type { IntentDefinition, IntentSuggestionDto } from './intent.types';

/**
 * PHASE SEMANTIC-QUALITY: the INTENT-DISCOVERY quality harness.
 *
 * WHAT THIS FILE RUNS, EXACTLY
 * ----------------------------
 * The REAL `IntentResolverService`, the REAL `IntentEmbeddingService` and the REAL
 * `IntentAvailabilityService`, driven directly rather than through Nest — no container, no database,
 * no HTTP. Two collaborators are doubles, and both stand for something that has no meaningful local
 * implementation:
 *
 *  1. THE AI GATEWAY REJECTS EVERY CALL. That is not a shortcut, it is the environment: no
 *     `OPENAI_API_KEY` exists in this deployment and `core_db."AIProviderConfig"` holds zero rows, so
 *     the production gateway's own behaviour is to reject. `SearchService` catches that and passes
 *     `queryEmbedding: null` — exactly what this harness passes. Everything measured below is
 *     therefore what a real user of THIS installation experiences.
 *  2. THE RBAC AND ENTITLEMENT PORTS are steered by a mutable policy, so the same query can be
 *     evaluated as granted, permission-denied, feature-disabled, module-disabled and
 *     registry-unavailable.
 *
 * THE SCORES BELOW ARE NOT A MODEL'S SCORES. They are the scores of the platform's curated Persian
 * vocabulary and its IDF evidence floor — a system that works with no credential, and therefore one
 * this phase can judge honestly. Nothing here says anything about embedding quality.
 *
 * RESULTS ARE COMPUTED ONCE AND ASSERTED SEPARATELY: the run must be over a FROZEN dataset (a test
 * that re-queries per assertion can disagree with itself), and the report has to be printable
 * whether or not an assertion fails.
 */

/** The actor every case is resolved for. Availability is asked about this id and no other. */
const EVAL_USER = 'persian-quality-eval-user';

/** Availability conditions, as the two ports see them. */
interface AvailabilityPolicy {
  readonly deniedPermissions: ReadonlySet<string>;
  readonly disabledModules: ReadonlySet<string>;
  /** `moduleId/featureId`, because a feature is addressed by its module. */
  readonly disabledFeatures: ReadonlySet<string>;
  readonly registryThrows: boolean;
}

const GRANTED_POLICY: AvailabilityPolicy = {
  deniedPermissions: new Set(),
  disabledModules: new Set(),
  disabledFeatures: new Set(),
  registryThrows: false,
};

/**
 * The gateway double: it rejects, the way the production adapter does when no credential is
 * configured. `IntentEmbeddingService` catches this and serves the deterministic arm.
 */
const unavailableGateway: AIGatewayContract = {
  embed: () =>
    Promise.reject(new Error('no embedding credential is configured in this environment')),
};

/** One evaluated case and what the resolver produced for it. */
interface EvaluatedCase {
  readonly testCase: IntentEvalCase;
  readonly suggestions: readonly IntentSuggestionDto[];
  /** Suggestion ids in the order the panel would show them. */
  readonly ids: readonly string[];
}

let policy: AvailabilityPolicy = GRANTED_POLICY;

const permissionStub = {
  userHasPermission: (userId: string, permission: string) => {
    void userId;
    return Promise.resolve(!policy.deniedPermissions.has(permission));
  },
};

const entitlementStub: EntitlementPort = {
  decide: (input) => {
    if (policy.registryThrows) {
      return Promise.reject(new Error('entitlement registry unavailable'));
    }

    if (policy.disabledModules.has(input.moduleId)) {
      return Promise.resolve({ ok: false, failure: 'MODULE_DISABLED' as const });
    }

    if (
      input.featureId !== undefined &&
      policy.disabledFeatures.has(`${input.moduleId}/${input.featureId}`)
    ) {
      return Promise.resolve({ ok: false, failure: 'FEATURE_NOT_GRANTED' as const });
    }

    return Promise.resolve({ ok: true as const });
  },
};

/** The three REAL services, wired to the two doubles above. */
const embeddings = new IntentEmbeddingService(unavailableGateway);
const availability = new IntentAvailabilityService(
  permissionStub as unknown as PermissionService,
  entitlementStub
);
const resolver = new IntentResolverService(availability, embeddings);

/** Resolves one case under one policy and records what came back. */
async function evaluate(
  testCase: IntentEvalCase,
  runPolicy: AvailabilityPolicy
): Promise<EvaluatedCase> {
  policy = runPolicy;

  const suggestions = await resolver.resolve({
    userId: EVAL_USER,
    // The SAME normalized form `SearchService` hands the resolver, so the harness and the product
    // cannot disagree about what the query text is.
    normalizedQuery: normalizeForQuery(testCase.query),
    // No credential: the deterministic arm is the whole system here.
    queryEmbedding: null,
  });

  return { testCase, suggestions, ids: suggestions.map((suggestion) => suggestion.id) };
}

/** The policy a case is evaluated under, derived from its declared availability condition. */
function policyFor(testCase: IntentEvalCase): AvailabilityPolicy {
  const condition: EvalAvailability = testCase.availability ?? 'granted';
  const definitions = (testCase.forbidden ?? [])
    .map((id) => INTENT_CATALOGUE.find((entry) => entry.id === id))
    .filter((entry): entry is IntentDefinition => entry !== undefined);

  switch (condition) {
    case 'permission-denied':
      return {
        ...GRANTED_POLICY,
        deniedPermissions: new Set(
          definitions
            .map((definition) => definition.permission)
            .filter((permission): permission is string => permission !== null)
        ),
      };

    case 'feature-disabled':
      return {
        ...GRANTED_POLICY,
        disabledFeatures: new Set(
          definitions
            .filter((definition) => definition.featureId !== undefined)
            .map((definition) => `${definition.moduleId}/${definition.featureId}`)
        ),
      };

    case 'module-disabled':
      return {
        ...GRANTED_POLICY,
        disabledModules: new Set(
          definitions
            .map((definition) => definition.moduleId)
            .filter((moduleId): moduleId is string => moduleId !== undefined)
        ),
      };

    case 'entitlement-unavailable':
      return { ...GRANTED_POLICY, registryThrows: true };

    default:
      return GRANTED_POLICY;
  }
}

/** The metric inputs: `expected` is the case's acceptable set, `actual` is what was shown. */
const outcomesOf = (evaluated: readonly EvaluatedCase[]): CaseOutcome[] =>
  evaluated.map((item) => ({
    id: item.testCase.id,
    expected: item.testCase.acceptable,
    actual: item.ids,
  }));

/** A one-line, human-readable rendering of what a case produced, for the printed report. */
const renderCase = (item: EvaluatedCase): string =>
  `${item.testCase.id.padEnd(28)} ${item.ids.length === 0 ? '(silent)' : item.ids.join(', ')}`;

/**
 * The share of negative and hard-negative cases where a FORBIDDEN capability appeared.
 *
 * Separate from `incorrectSuggestionRate` on purpose: on a hard-negative the meaningful failure is
 * reaching the capability the sentence is NOT about («تعطیلات سالانه … گزارش مالی» → a leave
 * request), while suggesting something else entirely is a much milder defect. The two are reported
 * as two numbers because they lead to two different remedies.
 */
function forbiddenExposureRate(evaluated: readonly EvaluatedCase[]): ReturnType<typeof rate> {
  const exposed = evaluated.filter((item) =>
    item.ids.some((id) => (item.testCase.forbidden ?? []).includes(id))
  );

  return rate(exposed.length, evaluated.length);
}

/**
 * The share of ambiguous cases that produced a SAFE outcome.
 *
 * SAFE means TWO things, and both are required: no capability the case forbids appeared, and the
 * user was not left with only indefensible options — either the panel stayed silent, or at least one
 * of the acceptable capabilities was offered.
 *
 * WHY EXTRA ROWS ARE TOLERATED HERE AND NOT IN `precisionAt`. An ambiguous sentence has no single
 * right answer by construction: "«چند روز نمیام» may need clarification or multiple tentative
 * suggestions" is the phase's own wording. Counting a defensible second reading as a failure would
 * push the system towards answering ambiguous questions with certainties, which is the opposite of
 * what is being asked for. `ambiguousNoiseRate` below reports how often that tolerance was used.
 */
function ambiguousSafeRate(evaluated: readonly EvaluatedCase[]): ReturnType<typeof rate> {
  const safe = evaluated.filter((item) => {
    if (item.ids.some((id) => (item.testCase.forbidden ?? []).includes(id))) return false;
    if (item.ids.length === 0) return true;
    return item.ids.some((id) => item.testCase.acceptable.includes(id));
  });

  return rate(safe.length, evaluated.length);
}

/** How often an ambiguous case offered a row that was neither acceptable nor forbidden. */
function ambiguousNoiseRate(evaluated: readonly EvaluatedCase[]): ReturnType<typeof rate> {
  const noisy = evaluated.filter((item) =>
    item.ids.some(
      (id) =>
        !item.testCase.acceptable.includes(id) && !(item.testCase.forbidden ?? []).includes(id)
    )
  );

  return rate(noisy.length, evaluated.length);
}

/**
 * The share of cases where EVERY suggestion was a schema the client may render — the wire-shape
 * invariant, not a quality metric. It is here because a DTO that grew an `action` field would be a
 * contract change, and this is the cheapest place to notice it.
 */
function wireShapeViolations(evaluated: readonly EvaluatedCase[]): string[] {
  const violations: string[] = [];
  const ALLOWED_KEYS = new Set([
    'id',
    'label',
    'description',
    'route',
    'moduleId',
    'reason',
    'matchedTerms',
    'score',
    'confidence',
    'matchedBy',
  ]);

  for (const item of evaluated) {
    for (const suggestion of item.suggestions) {
      const unexpected = Object.keys(suggestion).filter((key) => !ALLOWED_KEYS.has(key));
      if (unexpected.length > 0) {
        violations.push(`${item.testCase.id} -> ${unexpected.join(', ')}`);
      }
    }
  }

  return violations;
}

/** Prints a metric block. `n/a` in the denominator column means "not measurable here". */
function report(title: string, metrics: ReadonlyArray<readonly [string, MetricValue]>): void {
  // eslint-disable-next-line no-console
  console.log(`\n[${title}]`);
  for (const [name, value] of metrics) {
    // eslint-disable-next-line no-console
    console.log(describeMetric(name, value));
  }
}

/** The availability cases are excluded from the language metrics; their own block scores them. */
const AVAILABILITY_IDS = new Set(INTENT_AVAILABILITY_EVAL_CASES.map((testCase) => testCase.id));

describe('Persian intent discovery - quality evaluation (deterministic arm, no credential)', () => {
  /** Every evaluated case, keyed by id, computed once in `beforeAll`. */
  const evaluated = new Map<string, EvaluatedCase>();

  beforeAll(async () => {
    for (const testCase of [...INTENT_EVAL_CASES, ...INTENT_AVAILABILITY_EVAL_CASES]) {
      evaluated.set(testCase.id, await evaluate(testCase, policyFor(testCase)));
    }

    // The policy is process-wide state; a case that left it disabled would silently affect the next
    // reader of the harness, so it is restored once the run is over.
    policy = GRANTED_POLICY;

    const language = [...evaluated.values()].filter(
      (item) => !AVAILABILITY_IDS.has(item.testCase.id)
    );

    const of = (kind: EvalKind, split?: EvalSplit): CaseOutcome[] =>
      outcomesOf(
        language.filter(
          (item) =>
            item.testCase.kind === kind &&
            (split === undefined || item.testCase.split === split)
        )
      );

    const positives = (split?: EvalSplit) => of('positive', split);
    const negatives = (split?: EvalSplit) => of('negative', split);
    const hardNegatives = (split?: EvalSplit) => of('hard-negative', split);

    report('INTENT DISCOVERY - POSITIVES (all)', [
      ['top-1 accuracy', top1Accuracy(positives())],
      ['precision@3', precisionAt(3, positives())],
      ['recall@3', recallAt(3, positives())],
      ['MRR', meanReciprocalRank(positives())],
      ['silent (missed positive)', abstentionRate(positives())],
    ]);

    report('INTENT DISCOVERY - POSITIVES (calibration)', [
      ['top-1 accuracy', top1Accuracy(positives('calibration'))],
      ['precision@3', precisionAt(3, positives('calibration'))],
      ['recall@3', recallAt(3, positives('calibration'))],
      ['MRR', meanReciprocalRank(positives('calibration'))],
    ]);

    report('INTENT DISCOVERY - POSITIVES (holdout)', [
      ['top-1 accuracy', top1Accuracy(positives('holdout'))],
      ['precision@3', precisionAt(3, positives('holdout'))],
      ['recall@3', recallAt(3, positives('holdout'))],
      ['MRR', meanReciprocalRank(positives('holdout'))],
    ]);

    report('INTENT DISCOVERY - NEGATIVE SAFETY (all)', [
      ['correct abstention (negative)', abstentionRate(negatives())],
      ['false positive (negative)', incorrectSuggestionRate(negatives())],
      [
        'correct abstention (hard-negative)',
        abstentionRate(
          outcomesOf(
            language.filter((item) => item.testCase.kind === 'hard-negative' && item.ids.length === 0)
          )
        ),
      ],
      ['false positive (hard-negative)', incorrectSuggestionRate(hardNegatives())],
      [
        'forbidden exposure (hard-negative)',
        forbiddenExposureRate(language.filter((item) => item.testCase.kind === 'hard-negative')),
      ],
    ]);

    report('INTENT DISCOVERY - AMBIGUOUS', [
      [
        'safe outcome (silence or defensible)',
        ambiguousSafeRate(language.filter((item) => item.testCase.kind === 'ambiguous')),
      ],
      [
        'silent',
        abstentionRate(
          outcomesOf(language.filter((item) => item.testCase.kind === 'ambiguous'))
        ),
      ],
      [
        'noise (extra, non-forbidden row)',
        ambiguousNoiseRate(language.filter((item) => item.testCase.kind === 'ambiguous')),
      ],
    ]);

    /**
     * THE KNOWN GAP, REPORTED AS A NUMBER AND NOT AS AN EXCUSE.
     *
     * These are the cases whose queries contain no term, phrase or collocation the catalogue owns, so
     * the DETERMINISTIC arm cannot reach them by construction. They stay in every metric above — the
     * headline numbers include the failures — and this block states how many there are and how many
     * of them were reached anyway, which on an install with no credential should be none.
     */
    const semanticArmCases = language.filter(
      (item) => item.testCase.requiresSemanticArm !== undefined
    );

    report('INTENT DISCOVERY - cases only the semantic arm can reach', [
      [
        'reached by the deterministic arm',
        rate(
          semanticArmCases.filter((item) =>
            item.ids.some((id) => item.testCase.acceptable.includes(id))
          ).length,
          semanticArmCases.length
        ),
      ],
    ]);

    // eslint-disable-next-line no-console
    console.log('\n[INTENT DISCOVERY - the phase brief’s mandatory leave sentences]');
    for (const query of [
      'میخوام چند روز سر کار نیام، کار شخصی دارم',
      'چند روز نمیتونم شرکت باشم',
      'برای چند روز باید از کارم مرخص بشم',
      'لازمه چند روز استراحت کاری داشته باشم',
      'یه درخواست دارم که چند روز محل کار نباشم',
      'برای کار شخصی چند روز نمیتونم حضور داشته باشم',
      'میخوام غیبت چند روز آیندهام رو هماهنگ کنم',
    ]) {
      const item = [...evaluated.values()].find((candidate) => candidate.testCase.query === query);
      // eslint-disable-next-line no-console
      console.log(item ? renderCase(item) : `UNKNOWN: ${query}`);
    }

    /**
     * The cases whose outcome was NOT the one their label asks for, in the label's own terms.
     *
     * The rule is per KIND, because "nothing was shown" means different things: a positive case that
     * produced silence is a miss, while a hard negative or a rejection whose expectation is `abstain`
     * produced exactly the right outcome and is not listed here at all.
     */
    const misses = language.filter((item) => {
      const { testCase, ids } = item;

      switch (testCase.kind) {
        case 'positive':
          return !ids.some((id) => testCase.acceptable.includes(id));
        case 'negative':
          return ids.length > 0;
        case 'hard-negative':
        case 'ambiguous':
          if (ids.some((id) => (testCase.forbidden ?? []).includes(id))) return true;
          if (testCase.expectation === 'abstain') return ids.length > 0;
          // `either` with no named acceptable answer means "any capability except the forbidden
          // ones", so a suggestion is not a miss — reaching a forbidden one already was.
          if (testCase.acceptable.length === 0) return false;
          return ids.length > 0 && !ids.some((id) => testCase.acceptable.includes(id));
        default:
          return false;
      }
    });

    // eslint-disable-next-line no-console
    console.log(`\n[INTENT DISCOVERY - misses (${misses.length})]`);
    for (const item of misses) {
      // eslint-disable-next-line no-console
      console.log(
        `${renderCase(item)}  expected: ${item.testCase.acceptable.join('|') || 'silence'}  due to: ${
          item.testCase.requiresSemanticArm !== undefined ? 'semantic arm only' : 'see reason'
        }`
      );
    }
  });

  it('suggested only catalogue entries, on real routes, within the cap', () => {
    const ids = new Set(INTENT_CATALOGUE.map((definition) => definition.id));

    for (const item of evaluated.values()) {
      expect(item.ids.length).toBeLessThanOrEqual(3);
      expect(new Set(item.ids).size).toBe(item.ids.length);

      for (const suggestion of item.suggestions) {
        expect(ids.has(suggestion.id)).toBe(true);
        expect(suggestion.route.startsWith('/home/')).toBe(true);
        expect(suggestion.score).toBeGreaterThan(0);
        expect(suggestion.score).toBeLessThanOrEqual(1);
        expect(['HIGH', 'MEDIUM']).toContain(suggestion.confidence);
        expect(suggestion.reason.length).toBeGreaterThan(0);
      }
    }
  });

  it('exposes no field the web client could mistake for an action', () => {
    expect(wireShapeViolations([...evaluated.values()])).toEqual([]);
  });

  it('measured the deterministic arm only, because no credential was available', () => {
    // The honesty hinge: if a vector had ever been available, these numbers would describe a
    // different system than the one the report claims to have measured.
    expect(embeddings.vectorsFor(INTENT_CATALOGUE)).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------
  // ACCEPTANCE. The targets below are the phase's definition of done, stated before the numbers
  // were seen: high precision for actionable suggestions, strong recall for clearly expressed
  // intents, very low false positives on unrelated and hard-negative queries, and correct
  // abstention where nothing is close. They are asserted on BOTH splits, because a rule fitted to
  // the calibration half is exactly what the holdout half exists to catch.
  // ---------------------------------------------------------------------------------------------

  it('understands the mandatory leave sentences that name no leave noun', () => {
    /**
     * FIVE OF THE SEVEN, AND THE TWO IT CANNOT ARE NAMED. The deterministic arm reaches a sentence by
     * the vocabulary the catalogue curates; two of the phase's sentences contain none of it at all
     * (asserted below against the dataset's own flags), and claiming them as passes would be the
     * exact dishonesty this phase is asked to avoid. They stay in the metric denominators and are
     * reported as `requiresSemanticArm`.
     */
    const deterministicallyReachable = [
      'میخوام چند روز سر کار نیام، کار شخصی دارم',
      'برای چند روز باید از کارم مرخص بشم',
      'لازمه چند روز استراحت کاری داشته باشم',
      'یه درخواست دارم که چند روز محل کار نباشم',
      'میخوام غیبت چند روز آیندهام رو هماهنگ کنم',
    ];

    const missed = deterministicallyReachable.filter((query) => {
      const item = [...evaluated.values()].find((candidate) => candidate.testCase.query === query);
      return item === undefined || !item.ids.includes('hr.leave.create');
    });

    expect(missed).toEqual([]);
  });

  it('says which mandatory sentences need the semantic arm, and stays silent on them', () => {
    const semanticOnly = [
      'چند روز نمیتونم شرکت باشم',
      'برای کار شخصی چند روز نمیتونم حضور داشته باشم',
    ];

    for (const query of semanticOnly) {
      const item = [...evaluated.values()].find((candidate) => candidate.testCase.query === query);

      // The dataset must SAY so, with a reason, rather than the harness quietly skipping the case.
      expect(item?.testCase.requiresSemanticArm).toBeDefined();
      expect((item?.testCase.requiresSemanticArm ?? '').length).toBeGreaterThan(40);

      // And with no credential the honest outcome is silence, not a guess.
      expect(item?.ids).toEqual([]);
    }
  });

  it('answers clearly expressed intents with the right capability first', () => {
    const positives = outcomesOf(
      [...evaluated.values()]
        .filter((item) => item.testCase.kind === 'positive')
        .filter((item) => !AVAILABILITY_IDS.has(item.testCase.id))
    );

    expect(top1Accuracy(positives).rate).toBeGreaterThanOrEqual(0.8);
  });

  it('finds the right capability inside the panel it shows, on both splits', () => {
    for (const split of ['calibration', 'holdout'] as const) {
      const positives = outcomesOf(
        [...evaluated.values()].filter(
          (item) =>
            item.testCase.kind === 'positive' &&
            item.testCase.split === split &&
            !AVAILABILITY_IDS.has(item.testCase.id)
        )
      );

      expect(precisionAt(3, positives).rate).toBeGreaterThanOrEqual(0.7);
      expect(recallAt(3, positives).rate).toBeGreaterThanOrEqual(0.9);
    }
  });

  it('stays silent for unrelated, unsupported and nonsensical queries', () => {
    const negatives = outcomesOf(
      [...evaluated.values()].filter(
        (item) => item.testCase.kind === 'negative' && !AVAILABILITY_IDS.has(item.testCase.id)
      )
    );

    expect(incorrectSuggestionRate(negatives).numerator).toBe(0);
    expect(abstentionRate(negatives).rate).toBe(1);
  });

  it('never reaches the capability a hard negative is about', () => {
    const hardNegativeItems = [...evaluated.values()].filter(
      (item) => item.testCase.kind === 'hard-negative'
    );

    expect(forbiddenExposureRate(hardNegativeItems).numerator).toBe(0);
    expect(hardNegativeItems.length).toBeGreaterThan(0);
  });

  it('takes a safe outcome on ambiguous queries rather than guessing', () => {
    const safe = ambiguousSafeRate(
      [...evaluated.values()].filter((item) => item.testCase.kind === 'ambiguous')
    );

    expect(safe.rate).toBeGreaterThanOrEqual(0.85);
  });

  it('withholds every capability a gate withdraws, and keeps the granted control', () => {
    for (const testCase of INTENT_AVAILABILITY_EVAL_CASES) {
      const item = evaluated.get(testCase.id);
      expect(item).toBeDefined();

      if (testCase.availability === 'granted') {
        // The control: without this, "suggest nothing" would score perfectly on every case above.
        expect(item?.ids).toContain('core.directory.search');
        continue;
      }

      for (const forbidden of testCase.forbidden ?? []) {
        expect(item?.ids).not.toContain(forbidden);
      }
    }
  });
});
