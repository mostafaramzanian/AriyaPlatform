import { BadRequestException, ConflictException } from '@nestjs/common';
import { jalaliMonthLength } from '../../../calendar/jalali.util';
import {
  FINANCIAL_CONFIGURATION_STATUSES,
  FINANCIAL_CONFIGURATION_TRANSITIONS,
  FINANCIAL_SETTINGS_ERROR,
  assertConfigurationTransition,
  canTransition,
  formatEffectiveDate,
  normalizeEntitySettingsInput,
  normalizeFiscalCalendarInput,
  parseEffectiveDate,
} from './settings';
import type { FinancialEntitySettingsInput } from './settings';

/**
 * FS-1 — FINANCIAL SETTINGS: the domain rules, proved without a database.
 *
 * WHAT IS CHECKED HERE, AND WHY EACH ONE EARNS ITS PLACE
 * -----------------------------------------------------
 *  1. The lifecycle has exactly the five states and the eight legal transitions, and the refused
 *     ones are refused with a CONFLICT (they are wrong turns, not malformed requests).
 *  2. An effective date is an ISO day that EXISTS — the `2026-02-30` case `Date` would silently
 *     roll forward, which would publish a configuration on a day nobody chose.
 *  3. The currency rules: exactly one base, named by `baseCurrency`, `displayCurrency` present,
 *     no duplicates, and a stated list of zero entries meaning "the base currency alone".
 *  4. The fiscal calendar's Jalali arithmetic comes from `jalaliMonthLength`, so Esfand 30 is
 *     accepted exactly in the years it exists — a literal 29/30/31 in this module would be
 *     wrong half the time.
 *  5. The adjustment period and the period count are ONE fact, refused in both directions.
 */

/** The response body of a refusal, whatever its class — `getResponse()` is the contract. */
function refusal(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (error) {
    if (error instanceof BadRequestException || error instanceof ConflictException) {
      return error.getResponse() as Record<string, unknown>;
    }
    throw error;
  }
  throw new Error('expected the domain to refuse, and it did not');
}

const VALID_ENTITY: FinancialEntitySettingsInput = {
  legalName: 'شرکت نمونه',
  baseCurrency: 'IRR',
  displayCurrency: 'IRR',
  currencyDisplayPolicy: 'BASE_UNIT',
  decimalPrecision: 0,
  numberFormat: 'PERSIAN_DIGITS',
  calendarSystem: 'JALALI',
  exchangeRateEntryMode: 'MANUAL',
};

describe('financial settings — lifecycle', () => {
  it('has exactly the five states of the financial version vocabulary', () => {
    expect([...FINANCIAL_CONFIGURATION_STATUSES]).toEqual([
      'DRAFT',
      'VALIDATED',
      'APPROVED',
      'PUBLISHED',
      'ARCHIVED',
    ]);
    // No `SUPERSEDED`: being replaced is not a state. Stated as a test because the enum is a
    // database type, and a member added later could only be removed with a migration.
    expect(FINANCIAL_CONFIGURATION_STATUSES).not.toContain('SUPERSEDED');
    // `APPROVED` is fifth of the repository's version vocabularies, not fourth: it is the state the
    // table below needs so that publication has a predecessor that means "somebody else signed this
    // off". Asserted in ORDER because the order is the enum's physical order too, and PostgreSQL
    // compares with it.
    expect(FINANCIAL_CONFIGURATION_STATUSES.indexOf('APPROVED')).toBeGreaterThan(
      FINANCIAL_CONFIGURATION_STATUSES.indexOf('VALIDATED')
    );
    expect(FINANCIAL_CONFIGURATION_STATUSES.indexOf('APPROVED')).toBeLessThan(
      FINANCIAL_CONFIGURATION_STATUSES.indexOf('PUBLISHED')
    );
  });

  it('allows only the forward lifecycle plus retirement', () => {
    expect(FINANCIAL_CONFIGURATION_TRANSITIONS.DRAFT).toEqual(['VALIDATED', 'ARCHIVED']);
    expect(FINANCIAL_CONFIGURATION_TRANSITIONS.VALIDATED).toEqual(['APPROVED', 'ARCHIVED']);
    expect(FINANCIAL_CONFIGURATION_TRANSITIONS.APPROVED).toEqual(['PUBLISHED', 'ARCHIVED']);
    expect(FINANCIAL_CONFIGURATION_TRANSITIONS.PUBLISHED).toEqual(['ARCHIVED']);
    expect(FINANCIAL_CONFIGURATION_TRANSITIONS.ARCHIVED).toEqual([]);
    // The transitions a mistaken implementation would allow and must not: nothing returns to DRAFT
    // (that would let a certified payload change), nothing un-publishes, nothing skips validation to
    // reach approval, and nothing un-approves.
    expect(canTransition('VALIDATED', 'DRAFT')).toBe(false);
    expect(canTransition('PUBLISHED', 'VALIDATED')).toBe(false);
    expect(canTransition('PUBLISHED', 'DRAFT')).toBe(false);
    expect(canTransition('APPROVED', 'DRAFT')).toBe(false);
    expect(canTransition('APPROVED', 'VALIDATED')).toBe(false);
    expect(canTransition('PUBLISHED', 'APPROVED')).toBe(false);
    expect(canTransition('ARCHIVED', 'PUBLISHED')).toBe(false);
    // A DRAFT reaches APPROVED only THROUGH validation: approval is not a shortcut past the gate.
    expect(canTransition('DRAFT', 'APPROVED')).toBe(false);
    // The provisional edge is gone now that `POST .../approve` exists: PUBLISHED is reachable ONLY
    // through APPROVED, so publication always carries a second person's recorded sign-off.
    expect(canTransition('VALIDATED', 'PUBLISHED')).toBe(false);
  });


  it('refuses an illegal transition with a 409 that names both states', () => {
    const body = refusal(() => assertConfigurationTransition('DRAFT', 'PUBLISHED'));
    expect(body).toMatchObject({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.TRANSITION,
      from: 'DRAFT',
      to: 'PUBLISHED',
    });
  });
});

describe('financial settings — effective dates', () => {
  it('reads an ISO day as UTC midnight, so the stored day is the stated day', () => {
    const parsed = parseEffectiveDate('2026-11-12');
    expect(parsed.toISOString()).toBe('2026-11-12T00:00:00.000Z');
    expect(formatEffectiveDate(parsed)).toBe('2026-11-12');
  });

  it('refuses a day that does not exist instead of rolling it forward', () => {
    expect(refusal(() => parseEffectiveDate('2026-02-30'))).toMatchObject({
      statusCode: 400,
      code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
      field: 'effectiveFrom',
    });
  });

  it('refuses a non-ISO shape', () => {
    expect(refusal(() => parseEffectiveDate('1404/08/21'))).toMatchObject({
      code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
    });
    expect(refusal(() => parseEffectiveDate('2026-11-12T00:00:00Z'))).toMatchObject({
      code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
    });
  });

  it('formats an absent date as null rather than a string', () => {
    expect(formatEffectiveDate(null)).toBeNull();
    expect(formatEffectiveDate(undefined)).toBeNull();
  });
});

describe('financial settings — the base configuration payload', () => {
  it('records the base currency alone when no currency list is stated', () => {
    const payload = normalizeEntitySettingsInput(VALID_ENTITY);
    expect(payload.currencies).toEqual([{ code: 'IRR', label: 'IRR', isBase: true }]);
    expect(payload.activeBranchName).toBeNull();
  });

  it('accepts a full list where exactly one row is the base the base currency names', () => {
    const payload = normalizeEntitySettingsInput({
      ...VALID_ENTITY,
      displayCurrency: 'IRT',
      activeBranchName: '  شعبه مرکزی  ',
      currencies: [
        { code: 'IRR', label: 'ریال', isBase: true },
        { code: 'IRT', label: 'تومان' },
      ],
    });
    expect(payload.displayCurrency).toBe('IRT');
    expect(payload.activeBranchName).toBe('شعبه مرکزی');
    expect(payload.currencies.filter((row) => row.isBase)).toHaveLength(1);
  });

  it('refuses a list without exactly one base row', () => {
    const noBase = refusal(() =>
      normalizeEntitySettingsInput({
        ...VALID_ENTITY,
        currencies: [
          { code: 'IRR', label: 'ریال' },
          { code: 'IRT', label: 'تومان' },
        ],
      })
    );
    expect(noBase.field).toBe('currencies');

    const twoBases = refusal(() =>
      normalizeEntitySettingsInput({
        ...VALID_ENTITY,
        currencies: [
          { code: 'IRR', label: 'ریال', isBase: true },
          { code: 'IRT', label: 'تومان', isBase: true },
        ],
      })
    );
    expect(twoBases.field).toBe('currencies');
  });

  it('refuses a base row that names a currency other than the configured base', () => {
    const body = refusal(() =>
      normalizeEntitySettingsInput({
        ...VALID_ENTITY,
        currencies: [
          { code: 'IRT', label: 'تومان', isBase: true },
          { code: 'IRR', label: 'ریال' },
        ],
      })
    );
    expect(body.field).toBe('currencies');
  });

  it('refuses a display currency that is not in the stated list', () => {
    const body = refusal(() =>
      normalizeEntitySettingsInput({
        ...VALID_ENTITY,
        displayCurrency: 'USD',
        currencies: [{ code: 'IRR', label: 'ریال', isBase: true }],
      })
    );
    expect(body.field).toBe('currencies');
  });

  it('refuses a duplicated currency code', () => {
    const body = refusal(() =>
      normalizeEntitySettingsInput({
        ...VALID_ENTITY,
        currencies: [
          { code: 'IRR', label: 'ریال', isBase: true },
          { code: 'IRR', label: 'ریال دوم' },
        ],
      })
    );
    expect(body.field).toBe('currencies');
  });

  it('refuses a lowercase code, a blank legal name and out-of-range decimals', () => {
    expect(
      refusal(() => normalizeEntitySettingsInput({ ...VALID_ENTITY, baseCurrency: 'irr' })).field
    ).toBe('baseCurrency');
    expect(
      refusal(() => normalizeEntitySettingsInput({ ...VALID_ENTITY, legalName: '   ' })).field
    ).toBe('legalName');
    expect(
      refusal(() => normalizeEntitySettingsInput({ ...VALID_ENTITY, decimalPrecision: 7 })).field
    ).toBe('decimalPrecision');
    expect(
      refusal(() => normalizeEntitySettingsInput({ ...VALID_ENTITY, decimalPrecision: -1 })).field
    ).toBe('decimalPrecision');
  });

  it('refuses an unknown enum member rather than storing it', () => {
    for (const field of [
      'currencyDisplayPolicy',
      'numberFormat',
      'calendarSystem',
      'exchangeRateEntryMode',
    ] as const) {
      const body = refusal(() =>
        normalizeEntitySettingsInput({
          ...VALID_ENTITY,
          [field]: 'GREGORIAN',
        } as unknown as FinancialEntitySettingsInput)
      );
      expect(body.field).toBe(field);
    }
  });
});

describe('financial settings — the fiscal calendar payload', () => {
  const base = { fiscalYear: 1404, startMonth: 1, startDay: 1, periodCount: 12 };

  it('accepts a 12-period year without the adjustment period', () => {
    expect(normalizeFiscalCalendarInput(base)).toEqual({
      fiscalYear: 1404,
      startMonth: 1,
      startDay: 1,
      periodCount: 12,
      hasAdjustmentPeriod: false,
    });
  });

  it('accepts a 13-period year WITH the adjustment period, and refuses either mismatch', () => {
    expect(
      normalizeFiscalCalendarInput({ ...base, periodCount: 13, hasAdjustmentPeriod: true })
        .hasAdjustmentPeriod
    ).toBe(true);

    expect(refusal(() => normalizeFiscalCalendarInput({ ...base, periodCount: 13 })).field).toBe(
      'hasAdjustmentPeriod'
    );
    expect(
      refusal(() => normalizeFiscalCalendarInput({ ...base, hasAdjustmentPeriod: true })).field
    ).toBe('hasAdjustmentPeriod');
  });

  it('refuses a period count outside the closed list', () => {
    expect(refusal(() => normalizeFiscalCalendarInput({ ...base, periodCount: 7 })).field).toBe(
      'periodCount'
    );
  });

  it('accepts the last day of a month EXACTLY when that month has it', () => {
    // The leap-year question is answered by the platform's own arithmetic, never by a literal in
    // this module — so every expectation below is derived from the same utility the validator
    // calls, and the test proves the DEPENDENCE rather than a remembered number.
    const esfand1403 = jalaliMonthLength(1403, 12);
    const esfand1404 = jalaliMonthLength(1404, 12);
    // Two adjacent years whose Esfand differs. That difference is the whole reason a hard-coded
    // 29/30/31 in the validator would be wrong half the time.
    expect(esfand1403).not.toBe(esfand1404);

    expect(
      normalizeFiscalCalendarInput({ ...base, startMonth: 12, startDay: esfand1404 }).startDay
    ).toBe(esfand1404);
    expect(
      normalizeFiscalCalendarInput({
        ...base,
        fiscalYear: 1403,
        startMonth: 12,
        startDay: esfand1403,
      }).startDay
    ).toBe(esfand1403);

    // One day past the real length is refused, in each year.
    expect(
      refusal(() =>
        normalizeFiscalCalendarInput({ ...base, startMonth: 12, startDay: esfand1404 + 1 })
      ).field
    ).toBe('startDay');
    // No Jalali month has 32 days, and the 31-day months end at 31 — so 32 is refused in the
    // LONGEST month, which is the boundary a hard-coded 30 would have got wrong.
    expect(refusal(() => normalizeFiscalCalendarInput({ ...base, startDay: 32 })).field).toBe(
      'startDay'
    );
    // ...and month 7 (مهر) has 30 days in every year, so 31 is refused there.
    expect(
      refusal(() => normalizeFiscalCalendarInput({ ...base, startMonth: 7, startDay: 31 })).field
    ).toBe('startDay');
  });

  it('refuses a year outside the platform calendar window and a month outside 1..12', () => {
    expect(refusal(() => normalizeFiscalCalendarInput({ ...base, fiscalYear: 1200 })).field).toBe(
      'fiscalYear'
    );
    expect(refusal(() => normalizeFiscalCalendarInput({ ...base, startMonth: 13 })).field).toBe(
      'startMonth'
    );
  });
});