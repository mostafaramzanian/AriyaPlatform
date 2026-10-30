import { Prisma } from '../generated/core-client';
import { ROI_SCENARIOS, ROI_SCENARIO_PROVENANCE, ROI_SCENARIO_SPREAD } from './roi-constants';
import {
  ROI_MAX_SCENARIO_MULTIPLIER,
  applyScenarioToRate,
  resolveScenarioMultipliers,
} from './roi-scenarios';
import { RoiError } from './roi.errors';

/**
 * PHASE 8.3 §6: three scenarios, with explicit assumptions, deterministic and published with their
 * provenance.
 *
 * THE PROPERTY THESE TESTS PROTECT is not "the numbers are right" — the numbers are the CUSTOMER'S
 * rate times a declared factor — it is that nothing here can become a claim about Aria. There is no
 * benchmark in the module, the factors are visible in the response, and an overridden factor says
 * so.
 */
describe('PHASE 8.3 ROI scenarios', () => {
  it('resolves the three declared scenarios, in the declared order, every time', () => {
    const first = resolveScenarioMultipliers();
    const second = resolveScenarioMultipliers();

    expect(first.map((entry) => entry.scenario)).toEqual([...ROI_SCENARIOS]);
    expect(first).toEqual(second);
  });

  it('applies the CONFIGURED spread and says that it did', () => {
    const resolved = resolveScenarioMultipliers();
    const byScenario = Object.fromEntries(resolved.map((entry) => [entry.scenario, entry]));

    expect(byScenario.CONSERVATIVE.multiplier).toBe(ROI_SCENARIO_SPREAD.CONSERVATIVE);
    expect(byScenario.EXPECTED.multiplier).toBe(ROI_SCENARIO_SPREAD.EXPECTED);
    expect(byScenario.OPTIMISTIC.multiplier).toBe(ROI_SCENARIO_SPREAD.OPTIMISTIC);

    // EXPECTED is the customer's own rate and is LABELLED as such, not as a spread. A caller reading
    // the payload must be able to tell "your number" from "your number halved".
    expect(byScenario.EXPECTED.provenance).toBe(ROI_SCENARIO_PROVENANCE.customerRate);
    expect(byScenario.CONSERVATIVE.provenance).toBe(ROI_SCENARIO_PROVENANCE.spreadApplied);
    expect(byScenario.OPTIMISTIC.provenance).toBe(ROI_SCENARIO_PROVENANCE.spreadApplied);
  });

  it('lets a caller supply its own factor, and records that the factor was the caller\'s', () => {
    const resolved = resolveScenarioMultipliers({
      CONSERVATIVE: { laborSavingsRateMultiplier: '0.25' },
    });
    const conservative = resolved.find((entry) => entry.scenario === 'CONSERVATIVE');

    expect(conservative).toEqual({
      scenario: 'CONSERVATIVE',
      multiplier: '0.25',
      provenance: ROI_SCENARIO_PROVENANCE.callerOverride,
    });
    // The other two are untouched: an override is per scenario, not a mode.
    expect(resolved.find((entry) => entry.scenario === 'EXPECTED')?.provenance).toBe(
      ROI_SCENARIO_PROVENANCE.customerRate,
    );
  });

  it('refuses a factor outside [0, 4] instead of silently capping it', () => {
    expect(() => resolveScenarioMultipliers({ EXPECTED: { laborSavingsRateMultiplier: '9' } })).toThrow(RoiError);
    expect(() => resolveScenarioMultipliers({ EXPECTED: { laborSavingsRateMultiplier: '4.5' } })).toThrow(
      /between 0 and 4/,
    );
    expect(() => resolveScenarioMultipliers({ EXPECTED: { laborSavingsRateMultiplier: '-1' } })).toThrow(RoiError);

    // The boundary itself is allowed: it is an extreme sensitivity test, not an error.
    expect(
      resolveScenarioMultipliers({ OPTIMISTIC: { laborSavingsRateMultiplier: ROI_MAX_SCENARIO_MULTIPLIER } }).find(
        (entry) => entry.scenario === 'OPTIMISTIC',
      )?.multiplier,
    ).toBe(ROI_MAX_SCENARIO_MULTIPLIER);
  });

  it('caps a scaled rate at the hours the customer declared, and reports the cap', () => {
    const rate = new Prisma.Decimal('0.9');
    const multiplier = new Prisma.Decimal('1.25');

    const { effectiveRate, capped } = applyScenarioToRate(rate, multiplier);

    expect(effectiveRate.toString()).toBe('1');
    expect(capped).toBe(true);
  });

  it('leaves a scaled rate below the ceiling alone, and does not report a cap', () => {
    const { effectiveRate, capped } = applyScenarioToRate(new Prisma.Decimal('0.2'), new Prisma.Decimal('1.25'));

    expect(effectiveRate.toString()).toBe('0.25');
    expect(capped).toBe(false);
  });

  it('is a pure function of its argument: no clock, no environment, no state', () => {
    const overrides = { CONSERVATIVE: { laborSavingsRateMultiplier: '0.1' } };
    expect(resolveScenarioMultipliers(overrides)).toEqual(resolveScenarioMultipliers(overrides));
  });
});
