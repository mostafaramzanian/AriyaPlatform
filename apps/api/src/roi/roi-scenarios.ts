import {
  ROI_SCENARIOS,
  ROI_SCENARIO_PROVENANCE,
  ROI_SCENARIO_SPREAD,
  type RoiScenario,
  type RoiScenarioProvenance,
} from './roi-constants';
import type { RoiScenarioOverride } from './roi-input';
import { ONE, ZERO, toRate, type RoiMoney } from './roi-money';
import { RoiError } from './roi.errors';

/**
 * PHASE 8.3 §6: the three scenarios, resolved deterministically and published with their
 * provenance.
 *
 * WHAT A SCENARIO IS HERE, AND WHAT IT IS NOT.
 *
 * A scenario is a MULTIPLIER on the customer's own realisable-savings rate. That is the whole
 * mechanism. There is no table of "typical ERP efficiency gains" anywhere in this module, because
 * Aria has not measured one and §6 forbids presenting an unmeasured percentage as product
 * performance ("Do not silently hardcode claims such as 'Aria ERP improves productivity by 30%'").
 *
 *   CONSERVATIVE  the customer's rate halved        x 0.5
 *   EXPECTED      exactly the customer's rate       x 1
 *   OPTIMISTIC    the customer's rate plus a quarter x 1.25
 *
 * Every one of those factors is overridable by the caller (`scenarioOverrides`), and the resolved
 * factor plus its provenance travels in the result, so a reader is never guessing which number a
 * scenario used. The result also states `SCENARIO_RATES_ARE_CUSTOMER_RATES_SCALED_BY_CONFIGURED_SPREAD`
 * as an assumption, so the mechanism is visible in the payload and not only in this comment.
 *
 * DETERMINISM. `resolveScenarioMultipliers` is a pure function of its argument: the same overrides
 * always produce the same three multipliers, in the same order, with the same provenance. It reads
 * no environment variable and no database row, which is what makes "the same input gives the same
 * output" a test rather than a hope.
 */

/**
 * An upper bound on a caller-supplied factor. Four times the customer's own rate is already an
 * extreme sensitivity test; beyond it the number is more likely to be a units error (a percentage
 * entered as a factor, `25` for `0.25`) than a deliberate assumption, so it is refused rather than
 * silently capped — a cap would answer a different question than the caller asked.
 */
export const ROI_MAX_SCENARIO_MULTIPLIER = '4';

export interface ResolvedScenarioMultiplier {
  scenario: RoiScenario;
  /** The resolved factor, as an exact decimal STRING, so the response can publish it verbatim. */
  multiplier: string;
  provenance: RoiScenarioProvenance;
}

/**
 * Resolve the three factors. Order is the declared `ROI_SCENARIOS` order, never object-key order,
 * so the array a caller receives does not depend on insertion order.
 */
export function resolveScenarioMultipliers(
  overrides?: Partial<Record<RoiScenario, RoiScenarioOverride>>,
): ResolvedScenarioMultiplier[] {
  return ROI_SCENARIOS.map((scenario) => {
    const supplied = overrides?.[scenario]?.laborSavingsRateMultiplier;

    if (supplied === undefined) {
      return {
        scenario,
        multiplier: ROI_SCENARIO_SPREAD[scenario],
        provenance:
          scenario === 'EXPECTED' ? ROI_SCENARIO_PROVENANCE.customerRate : ROI_SCENARIO_PROVENANCE.spreadApplied,
      };
    }

    const multiplier = readMultiplier(supplied, scenario);
    return {
      scenario,
      multiplier: multiplier.toString(),
      provenance: ROI_SCENARIO_PROVENANCE.callerOverride,
    };
  });
}

function readMultiplier(value: string, scenario: RoiScenario): RoiMoney {
  const multiplier = toRate(value, `scenarioOverrides.${scenario}.laborSavingsRateMultiplier`);

  if (multiplier.lessThan(ZERO) || multiplier.greaterThan(ROI_MAX_SCENARIO_MULTIPLIER)) {
    throw new RoiError(
      'ROI_SCENARIO_RATE_INVALID',
      `scenarioOverrides.${scenario}.laborSavingsRateMultiplier must be between 0 and ${ROI_MAX_SCENARIO_MULTIPLIER}`,
      { scenario, max: ROI_MAX_SCENARIO_MULTIPLIER },
    );
  }

  return multiplier;
}

/**
 * The rate a scenario applies to ONE process, and whether it had to be capped.
 *
 * The cap is not cosmetic. A multiplier of 1.25 applied to a rate of 0.9 asks for 112.5% of the
 * hours the customer declared, and "we saved more hours than exist" is not a projection — it is a
 * mistake, and the honest answer is 100% WITH the cap published. The `capped` flag is reported per
 * process line so the UI can explain which line hit the ceiling.
 */
export function applyScenarioToRate(
  rate: RoiMoney,
  multiplier: RoiMoney,
): { effectiveRate: RoiMoney; capped: boolean } {
  const scaled = rate.times(multiplier);
  if (scaled.greaterThan(ONE)) {
    return { effectiveRate: ONE, capped: true };
  }
  return { effectiveRate: scaled, capped: false };
}
