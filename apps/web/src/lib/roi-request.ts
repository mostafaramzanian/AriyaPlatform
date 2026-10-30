import { toLatinDigits } from './digits';
import type { RoiCalculatorFormData } from './validation';

/**
 * PHASE 8.3 — the FORM → API translation, in one file, with no arithmetic that can lose a digit.
 *
 * THREE THINGS IT DOES, AND ONE IT REFUSES TO DO.
 *
 *   1. It converts the visitor's PERCENTAGES into the fractions the API contract uses. `30` becomes
 *      `'0.3'` by moving the decimal point, in STRING FORM — never by dividing a float by 100, because
 *      `30 / 100` is not always `0.3` in binary and the API would then refuse (or, worse, accept) a
 *      number the visitor did not type.
 *   2. It converts Persian/Arabic-Indic digits to ASCII, so a visitor typing with a Persian keyboard
 *      is understood without the page telling them to retype.
 *   3. It OMITS a field the visitor left empty, because an absent optional input means "not declared"
 *      to the API — which is a different statement from an explicit zero, and the API acts on the
 *      difference (PHASE 8.3 §7).
 *
 * WHAT IT REFUSES: to invent a figure. There is no default hourly cost, no default savings rate, no
 * assumed licence price and no assumed implementation duration anywhere in this file. It also never
 * sends a price-list code: asking Aria to price a configuration is an API capability that today
 * answers "unavailable" because public pricing is switched off, and the page does not pretend
 * otherwise.
 */

/** A percentage as a person writes it, moved two places to the left, exactly. */
export function percentToRate(percent: number | string): string {
  const raw = toLatinDigits(String(percent))
    .trim()
    .replace(/[%٪,\s\u066c]/g, '');

  if (!/^[0-9]{1,3}(\.[0-9]{1,6})?$/.test(raw)) {
    throw new Error(`درصد نامعتبر: ${String(percent)}`);
  }

  const [integer, decimals = ''] = raw.split('.');
  const digits = `${integer}${decimals}`;
  // Where the decimal point lands once the value is divided by a hundred, counted in DIGITS of the
  // original number: one place left of where it was, twice. A negative position is the number of
  // zeros that must be added, which is what turns "7.5" into "0.075" rather than "0.75".
  const pointPosition = integer.length - 2;

  if (pointPosition > 0) {
    const whole = digits.slice(0, pointPosition).replace(/^0+(?=\d)/, '');
    const fraction = digits.slice(pointPosition).padEnd(2, '0');

    return `${whole}.${fraction}`;
  }

  return `0.${'0'.repeat(-pointPosition)}${digits}`;
}

/** Digits and at most one decimal point; everything else (separators, spaces) is removed. */
export function normalizeDigitString(value: string): string {
  return toLatinDigits(value).trim().replace(/[,\s\u066c]/g, '');
}

function optionalAmount(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeDigitString(value);
  return normalized.length === 0 ? undefined : normalized;
}

function optionalText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * BUILD THE REQUEST BODY. One process code per row is generated here because the API requires a unique
 * slug per benefit line and the visitor has no reason to name them; the label carries their words.
 */
export function buildRoiRequest(form: RoiCalculatorFormData): Record<string, unknown> {
  const processes = form.processes.map((process, index) => ({
    code: `process-${index + 1}`,
    label: process.activityGroup,
    activityGroup: process.activityGroup,
    peopleInvolved: process.peopleInvolved,
    hoursPerPersonPerMonth: String(process.hoursPerPersonPerMonth),
    realizableSavingsRate: percentToRate(process.savingsPercent),
    loadedHourlyCost: normalizeDigitString(process.loadedHourlyCost),
    confidence: process.confidence,
  }));

  const systemAnnualAmount = optionalAmount(form.systemAnnualAmount);
  const reworkAnnualCost = optionalAmount(form.reworkAnnualCost);
  const hostingMonthlyAmount = optionalAmount(form.hostingMonthlyAmount);
  const oneTimeAmount = optionalAmount(form.oneTimeAmount);
  const monthlyRecurringAmount = optionalAmount(form.monthlyRecurringAmount);

  const recurringCosts =
    hostingMonthlyAmount === undefined
      ? undefined
      : { hostingMonthlyAmount, operationalAdminMonthlyAmount: undefined };

  return {
    currencyCode: form.currencyCode,
    evaluationPeriodYears: form.evaluationPeriodYears,
    organization: {
      companySize: optionalText(form.companySize),
      departments: form.departments,
      systemsUnderEvaluation: systemAnnualAmount === undefined ? 0 : 1,
      modules: [],
    },
    laborProcesses: processes,
    systemCosts:
      systemAnnualAmount === undefined
        ? []
        : [
            {
              code: 'existing-system',
              label: 'existing-system',
              category: 'OVERLAPPING_SYSTEM',
              annualAmount: systemAnnualAmount,
              avoidableRate: percentToRate(form.systemAvoidablePercent),
              confidence: 'CUSTOMER_ESTIMATE',
            },
          ],
    rework:
      reworkAnnualCost === undefined
        ? undefined
        : {
            currentAnnualReworkCost: reworkAnnualCost,
            avoidableReworkRate: percentToRate(form.reworkAvoidablePercent),
            confidence: 'CUSTOMER_ESTIMATE',
          },
    implementationCost:
      form.implementationSource === 'NONE'
        ? { source: 'NONE' }
        : {
            source: 'CUSTOMER_ESTIMATE',
            oneTimeAmount,
            monthlyRecurringAmount,
          },
    recurringCosts,
    overlappingLaborAcknowledged: form.overlappingLaborAcknowledged,
  };
}
