/**
 * PHASE SEMANTIC-QUALITY: the shapes of the PERSIAN QUALITY EVALUATION.
 *
 * WHAT THIS PHASE EVALUATES, AND WHAT IT CANNOT
 * ---------------------------------------------
 * The previous phase proved the DATABASE path: that pgvector stores vectors, that the real
 * `<=>` query returns real nearest neighbours and that the hybrid score is the documented
 * formula. It said nothing about whether the system UNDERSTANDS Persian, because it ran on a
 * deterministic test embedding.
 *
 * This dataset exists to measure the other thing, along the two axes that must not be confused:
 *
 *  A. INTENT DISCOVERY — "given this sentence, does the platform name the capability the person
 *     is trying to reach?". Evaluated through the REAL resolver, with NO embedding credential,
 *     because the deterministic lexical arm is the arm that must carry the acceptance scenario on
 *     an install with no provider configured.
 *  B. RECORD RETRIEVAL — "given this query, does the platform return the right AUTHORIZED row?".
 *     Only the lexical/exact half of this can be judged without a commercial model; the semantic
 *     half is measured with the deterministic provider double and its MODEL QUALITY is reported
 *     as NOT VERIFIED, never as a pass.
 *
 * NOTHING HERE IS LANGUAGE-INDEPENDENT. Every query is Persian text a person would actually type
 * into the global search box: formal, colloquial, misspelled, reordered, half-typed, and — just as
 * important — irrelevant and ambiguous. A dataset of only well-formed, on-vocabulary sentences
 * would measure the fixture, not the product.
 *
 * THE SYNTHETIC-ONLY RULE. No real employee, no real leave reason, no private correspondence. Every
 * record the record-retrieval half refers to is a fixture this repository creates and deletes, and
 * the leave REASON field is never indexed (and never quoted in a label).
 */

/**
 * The four things a query can BE, judged by a human before the system runs.
 *
 * The distinction that matters most is `hard-negative` versus `negative`:
 *  - `negative` shares no vocabulary with any capability — a question about the weather, or a
 *    random string. Any suggestion at all is a false positive.
 *  - `hard-negative` SHARES vocabulary with a capability but means something else
 *    («تعطیلات سالانه شرکت در گزارش مالی ثبت شده؟» is about a report, not about filing a leave
 *    request). A system that ignores this distinction looks impressive on positive recall and is
 *    unusable in practice, which is why this category exists.
 */
export type EvalKind = 'positive' | 'ambiguous' | 'hard-negative' | 'negative';

/**
 * CALIBRATION versus HOLDOUT, and the split is load-bearing.
 *
 * Every threshold this phase proposes or moves is chosen while looking ONLY at `calibration`. The
 * `holdout` half is scored afterwards, with the rule frozen — otherwise "the threshold was
 * validated" would mean "the threshold was fitted to the examples that produced the score", which
 * is not validation. `persian-eval.dataset.spec.ts` asserts both halves are non-trivial and that
 * every namespace appears in both.
 */
export type EvalSplit = 'calibration' | 'holdout';

/**
 * What the CORRECT outcome is for one case.
 *
 *  - `suggest`  — a suggestion is required, and it must be one of `acceptable`.
 *  - `abstain`  — NO suggestion is correct. A first-class expectation, not a missing label: an
 *                 unrelated query must produce silence, and silence passed is worth as much as a
 *                 suggestion found.
 *  - `either`   — both are defensible (the ambiguous cases). The resolver may suggest from
 *                 `acceptable`, or suggest nothing; it may NOT produce a confident suggestion
 *                 outside `acceptable`.
 */
export type EvalExpectation = 'suggest' | 'abstain' | 'either';

/**
 * The availability conditions a case is evaluated under.
 *
 * Intent discovery promises that a capability the actor may not perform is DROPPED rather than
 * shown with a lock. That promise is a security property, so it is evaluated as one.
 *
 *  - `granted`                 — permission held, module enabled, feature enabled. (The default.)
 *  - `permission-denied`       — the actor lacks the destination's permission.
 *  - `feature-disabled`        — the tenant holds the module but the feature is switched off.
 *  - `module-disabled`         — the tenant does not hold the module at all.
 *  - `entitlement-unavailable` — the registry threw. FAIL CLOSED: no suggestion.
 */
export type EvalAvailability =
  | 'granted'
  | 'permission-denied'
  | 'feature-disabled'
  | 'module-disabled'
  | 'entitlement-unavailable';


/** One intent-discovery case: a Persian query, its judgment, and WHY that judgment is correct. */
export interface IntentEvalCase {
  /** Stable identifier, cited in the run report. Never renumbered. */
  readonly id: string;
  /** The query EXACTLY as a person would type it. */
  readonly query: string;
  /** The catalogue namespace this case speaks to. Used for coverage assertions. */
  readonly namespace: string;
  readonly kind: EvalKind;
  readonly split: EvalSplit;
  readonly expectation: EvalExpectation;
  /**
   * Intent ids that ACCEPT the query, best first. `[]` for a `negative` case, where any suggestion
   * at all is a failure.
   */
  readonly acceptable: readonly string[];
  /**
   * Intent ids that must NOT appear for this case, whatever else does. Used for the hard negatives,
   * where the meaningful assertion is "not this capability" rather than "not anything".
   */
  readonly forbidden?: readonly string[];
  /** Availability condition to evaluate this case under. Defaults to `granted`. */
  readonly availability?: EvalAvailability;
  /**
   * Set ONLY when the deterministic (no-credential) arm provably cannot reach this query, with the
   * reason. These cases are reported SEPARATELY as `requiresSemanticArm` AND counted in the
   * headline numbers, so a known gap can never be laundered into a good score.
   */
  readonly requiresSemanticArm?: string;
  /** Why this judgment is the right one. Read by a reviewer, not by the code. */
  readonly reason: string;
}

/** What kind of evidence a record-retrieval case probes. */
export type RecordEvalKind =
  | 'exact-identifier'
  | 'exact-lexical'
  | 'paraphrase'
  | 'semantic-only'
  | 'colloquial'
  | 'normalization-variant'
  | 'mixed-language'
  | 'ambiguous'
  | 'unrelated';

/**
 * One graded expectation: a FIXTURE KEY (never a database id — the dataset is
 * cluster-independent) and its relevance grade.
 *
 * Grades, and nothing finer:
 *   3 — the row the person meant.
 *   2 — an equally acceptable answer for the same intent (a second leave request of the same type).
 *   1 — related and harmless (same source, same subject, different row).
 */
export interface RecordEvalExpectation {
  readonly fixture: string;
  readonly grade: 1 | 2 | 3;
}

/** One record-retrieval case. */
export interface RecordEvalCase {
  readonly id: string;
  readonly query: string;
  readonly kind: RecordEvalKind;
  readonly split: EvalSplit;
  /** Graded expected rows, best first. Empty when `expectEmpty` is true. */
  readonly expected: readonly RecordEvalExpectation[];
  /**
   * True when nothing at all is the correct answer — the empty-state cases. Measured separately
   * from `expected`, because "returned nothing" and "returned the wrong thing" are different
   * failures with different causes.
   */
  readonly expectEmpty: boolean;
  /**
   * `sourceKey` (or platform `sourceType`) values that must NOT appear. For the unrelated and
   * hard-negative cases this is where the real assertion lives: the vector arm can always return a
   * nearest neighbour, and returning one here is the defect under evaluation.
   */
  readonly forbiddenExposure?: readonly string[];
  /**
   * Set when the case can only be judged against a real embedding model. Reported as NOT VERIFIED
   * under the deterministic double, in its own category.
   */
  readonly requiresProvider?: string;
  /**
   * Set ONLY when a measurement showed the case failing for a reason this phase did NOT fix, with
   * the measured number and the cause.
   *
   * It is not an excuse and it does not leave the metric: a case carrying this field is still
   * scored in precision/recall/MRR/nDCG and still printed in the report. What it exempts the case
   * from is the `first place` assertion, which would otherwise be red for a defect that belongs to
   * a different arm — hiding that would be worse, and silently deleting the case would be worst.
   */
  readonly knownLimitation?: string;
  readonly reason: string;
}

/** One case's ranked outcome, as the metrics below consume it. */
export interface CaseOutcome {
  readonly id: string;
  readonly expected: readonly string[];
  /** What the system returned, best first, already truncated to what a user would see. */
  readonly actual: readonly string[];
}

/**
 * A measured value WITH its denominator, always.
 *
 * A percentage without its numerator and denominator is unfalsifiable — "0.83 precision" over six
 * examples is a different claim from the same number over six hundred — so this type makes the two
 * impossible to separate, and `rate` is `null` rather than `0` when there is nothing to divide by.
 */
export interface MetricValue {
  readonly numerator: number;
  readonly denominator: number;
  readonly rate: number | null;
}
