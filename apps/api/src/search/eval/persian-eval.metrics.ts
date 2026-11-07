import type { CaseOutcome, MetricValue } from './persian-eval.types';

/**
 * PHASE SEMANTIC-QUALITY: the PURE metric functions behind the evaluation report.
 *
 * WHY EVERY METRIC CARRIES ITS DENOMINATOR
 * ---------------------------------------
 * `rate(numerator, denominator)` is the only way a percentage is produced here, and it returns
 * `null` when the denominator is zero. That is deliberate and it is the reason this module exists
 * rather than a handful of inline divisions: the phase brief forbids reporting a metric whose
 * ground truth is unavailable, and the cheapest way to honour that is to make the denominator
 * impossible to drop — a number printed without one cannot be produced by this file.
 *
 * WHY `null` AND NOT `0`: "we measured nothing here" and "everything failed here" are different
 * findings with different next actions, and a `0` would silently merge them — in the direction that
 * flatters the system, since a real 0 and an unmeasured 0 look identical in a table.
 *
 * NOTHING HERE IS A RANKING DECISION. These functions observe; they never re-order, threshold or
 * filter. That separation is what lets the harness compute a metric and the product keep its own
 * behaviour.
 */

/** `numerator / denominator`, or `null` when there is nothing to divide by. */
export function rate(numerator: number, denominator: number): MetricValue {
  return {
    numerator,
    denominator,
    rate: denominator === 0 ? null : numerator / denominator,
  };
}

/** The mean of a list, or `null` for an empty list. */
export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/**
 * TOP-1 ACCURACY: the first suggestion is one of the acceptable answers.
 *
 * The metric the product is judged on first, because the panel shows suggestions in order and a
 * user reads the first row. A system that ranks the right capability third has not really answered
 * the question in a three-row panel.
 */
export function top1Accuracy(outcomes: readonly CaseOutcome[]): MetricValue {
  let hits = 0;

  for (const outcome of outcomes) {
    const best = outcome.actual[0];
    if (best !== undefined && outcome.expected.includes(best)) hits += 1;
  }

  return rate(hits, outcomes.length);
}

/**
 * PRECISION@k: of the first `k` suggestions shown, the share that are acceptable.
 *
 * Averaged over cases as `hits / shown`, so a case that returned nothing contributes to neither
 * side of the division and cannot be scored as a win: a system that suggests nothing must score 0
 * here, not `NaN`.
 */
export function precisionAt(k: number, outcomes: readonly CaseOutcome[]): MetricValue {
  let numerator = 0;
  let denominator = 0;

  for (const outcome of outcomes) {
    const shown = outcome.actual.slice(0, k);
    if (shown.length === 0) continue;

    numerator += shown.filter((id) => outcome.expected.includes(id)).length;
    denominator += shown.length;
  }

  return rate(numerator, denominator);
}

/**
 * RECALL@k: the share of the ACCEPTABLE answers that appeared in the first `k`.
 *
 * Only meaningful where a case's acceptable set is a complete list of what a correct answer looks
 * like, which is true here by construction: `acceptable` is written per case, and a case with an
 * open-ended answer is labelled `ambiguous` and reported by its own rule instead.
 */
export function recallAt(k: number, outcomes: readonly CaseOutcome[]): MetricValue {
  let numerator = 0;
  let denominator = 0;

  for (const outcome of outcomes) {
    if (outcome.expected.length === 0) continue;

    const shown = new Set(outcome.actual.slice(0, k));
    numerator += outcome.expected.filter((id) => shown.has(id)).length;
    denominator += outcome.expected.length;
  }

  return rate(numerator, denominator);
}

/**
 * MEAN RECIPROCAL RANK: `1 / rank` of the first acceptable answer, averaged.
 *
 * Chosen over recall alone because it distinguishes "second" from "not in the panel at all", which
 * is the difference between a suggestion list that needs a tie-break and one that is simply wrong.
 */
export function meanReciprocalRank(outcomes: readonly CaseOutcome[]): MetricValue {
  const reciprocals: number[] = [];

  for (const outcome of outcomes) {
    const rank = outcome.actual.findIndex((id) => outcome.expected.includes(id));
    reciprocals.push(rank === -1 ? 0 : 1 / (rank + 1));
  }

  return {
    numerator: reciprocals.reduce((sum, value) => sum + value, 0),
    denominator: outcomes.length,
    rate: mean(reciprocals),
  };
}

/** Input shape for `ndcgAt`: graded relevance per case, plus what was returned. */
export interface GradedOutcome {
  readonly id: string;
  readonly grades: ReadonlyMap<string, number>;
  readonly actual: readonly string[];
}

/**
 * nDCG@k with the graded labels the record dataset carries.
 *
 * `gain = 2^grade - 1` and `discount = log2(rank + 1)`, the standard formulation: a row labelled
 * highly relevant at rank 1 beats a mildly relevant row at rank 1, and both beat either row
 * demoted. Reported for RECORD retrieval only, where graded labels exist; the intent side has no
 * defensible graduation between "the right capability" and "nothing", so nDCG there would invent
 * precision the labels do not carry.
 *
 * A case with no relevant row at all (every grade 0) contributes to neither side of the average.
 */
export function ndcgAt(k: number, outcomes: readonly GradedOutcome[]): MetricValue {
  const ratios: number[] = [];

  for (const outcome of outcomes) {
    const idealGrades = [...outcome.grades.values()]
      .filter((grade) => grade > 0)
      .sort((a, b) => b - a)
      .slice(0, k);

    const ideal = idealGrades.reduce(
      (sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2),
      0
    );

    if (ideal <= 0) continue;

    ratios.push(dcg(outcome.actual.slice(0, k), outcome.grades) / ideal);
  }

  return {
    numerator: ratios.reduce((sum, value) => sum + value, 0),
    denominator: ratios.length,
    rate: mean(ratios),
  };
}

/** Discounted cumulative gain over an already-ordered id list. */
function dcg(ids: readonly string[], grades: ReadonlyMap<string, number>): number {
  let total = 0;

  ids.forEach((id, index) => {
    const grade = grades.get(id) ?? 0;
    if (grade <= 0) return;
    total += (2 ** grade - 1) / Math.log2(index + 2);
  });

  return total;
}

/**
 * The share of cases that returned NOTHING.
 *
 * For the negative and unrelated sets this is the measurement that matters; for the positive set it
 * is the MISS rate. The same function is correct for both, so the caller names it per set
 * (`correctAbstentionRate` / `silentPositiveRate`) rather than this module carrying two bodies with
 * one behaviour.
 */
export function abstentionRate(outcomes: readonly CaseOutcome[]): MetricValue {
  return rate(
    outcomes.filter((outcome) => outcome.actual.length === 0).length,
    outcomes.length
  );
}

/**
 * The share of cases that returned something NOT acceptable — the false-positive rate, and the
 * headline safety number for the negative sets.
 *
 * A case with an empty `expected` set is counted by "returned anything at all", which is exactly
 * what a negative case means.
 */
export function incorrectSuggestionRate(outcomes: readonly CaseOutcome[]): MetricValue {
  return rate(
    outcomes.filter((outcome) => outcome.actual.some((id) => !outcome.expected.includes(id))).length,
    outcomes.length
  );
}

/** One line of the printed report: `name  value  (numerator/denominator)`, or `n/a`. */
export function describeMetric(name: string, value: MetricValue): string {
  const share =
    value.rate === null
      ? 'n/a'
      : `${(value.rate * 100).toFixed(1)}% (${value.numerator}/${value.denominator})`;

  return `${name.padEnd(36)} ${share}`;
}
