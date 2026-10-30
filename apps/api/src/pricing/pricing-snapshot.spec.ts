import { calculatePricingEstimate, type EngineVersion } from './pricing-engine';
import {
  amountAtScale,
  bucketsFromSnapshot,
  reconstructEstimate,
  recurrenceFromLines,
  type StoredEstimateRow,
} from './pricing-snapshot';

/**
 * PHASE 8.2: THE SNAPSHOT IS ENOUGH. This spec is the executable form of the phase's strongest
 * claim — that a stored estimate can be reproduced WITHOUT the price list that produced it.
 *
 * The property is asserted the only way that means anything: calculate an estimate, store it the
 * way the columns hold it (JSON documents and decimal strings), "forget" the price list, reconstruct,
 * and require the reconstruction to equal the calculation exactly.
 */

const version = (over: Partial<EngineVersion> = {}): EngineVersion => ({
  id: 'b7f0a2c1-0000-4000-8000-000000000001',
  catalogCode: 'aria-erp-standard',
  version: 4,
  currencyCode: 'USD',
  currencyScale: 2,
  roundingMode: 'HALF_UP',
  items: [
    {
      refCode: 'core',
      kind: 'BASE_PACKAGE',
      displayName: 'Aria ERP core',
      chargeModel: 'PERPETUAL',
      recurrence: 'NONE',
      quantityBasis: 'PER_LICENSED_USER',
      unitPrice: '100.0000',
      includedUsers: 5,
      minUsers: null,
      maxUsers: null,
      unitLabel: 'per named user',
      requiresRefs: [],
      sortOrder: 0,
    },
    {
      refCode: 'hr',
      kind: 'MODULE',
      displayName: 'Human resources',
      chargeModel: 'SUBSCRIPTION',
      recurrence: 'MONTHLY',
      quantityBasis: 'PER_LICENSED_USER',
      unitPrice: '10.0000',
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      unitLabel: 'per named user / month',
      requiresRefs: ['core'],
      sortOrder: 1,
    },
    {
      refCode: 'implementation',
      kind: 'SERVICE',
      displayName: 'Implementation',
      chargeModel: 'ONE_TIME',
      recurrence: 'NONE',
      quantityBasis: 'FLAT',
      unitPrice: '25000.0000',
      includedUsers: 0,
      minUsers: null,
      maxUsers: null,
      unitLabel: null,
      requiresRefs: [],
      sortOrder: 2,
    },
  ],
  discounts: [
    {
      code: 'partner',
      displayName: 'Partner discount',
      kind: 'PERCENT',
      value: '0.1250',
      appliesTo: 'RECURRING',
      minUsers: null,
      appliesToRefs: [],
    },
  ],
  taxes: [{ code: 'vat', displayName: 'VAT', rate: '0.090000', appliesTo: 'RECURRING' }],
  ...over,
});

const selection = {
  packageCode: 'core',
  moduleCodes: ['hr'],
  serviceCodes: ['implementation'],
  licensedUsers: 25,
  contractMonths: 18,
};

/** The row exactly as the columns hold it: JSON documents and decimal strings. */
const storedRow = (result: ReturnType<typeof calculatePricingEstimate>): StoredEstimateRow => ({
  id: '9f4a1c2e-0000-4000-8000-000000000009',
  source: 'INTERNAL',
  catalogCode: result.catalogCode,
  catalogVersion: result.catalogVersion,
  catalogVersionId: result.catalogVersionId,
  currencyCode: result.currencyCode,
  currencyScale: result.currencyScale,
  roundingMode: result.roundingMode,
  engineVersion: result.engineVersion,
  formulaVersion: result.formulaVersion,
  input: {
    packageCode: result.selection.packageCode,
    moduleCodes: result.selection.moduleCodes,
    serviceCodes: result.selection.serviceCodes,
    supportCode: result.selection.supportCode,
    licensedUsers: result.selection.licensedUsers,
    contractMonths: result.selection.contractMonths,
    currencyCode: result.currencyCode,
  },
  lines: JSON.parse(JSON.stringify(result.lines)),
  adjustments: JSON.parse(JSON.stringify(result.adjustments)),
  assumptions: [...result.assumptions],
  subtotalAmount: result.totals.subtotalAmount,
  discountAmount: result.totals.discountTotal,
  taxAmount: result.totals.taxTotal,
  oneTimeTotal: result.totals.oneTimeTotal,
  recurringMonthlyTotal: result.totals.monthlyRecurringTotal,
  recurringAnnualTotal: result.totals.annualRecurringTotal,
  firstYearTotal: result.totals.firstYearTotal,
  createdAt: new Date('2026-06-01T12:00:00.000Z'),
});

describe('PHASE 8.2 pricing snapshots', () => {
  it('reconstructs a calculated estimate EXACTLY, from the snapshot alone', () => {
    const calculated = calculatePricingEstimate(version(), selection);
    expect(reconstructEstimate(storedRow(calculated))).toEqual(calculated);
  });

  it('reconstructs an ANNUAL, discount-free and tax-free estimate exactly too', () => {
    const annual = version({
      items: version().items.map((item) =>
        item.refCode === 'hr' ? { ...item, recurrence: 'ANNUAL' as const, unitPrice: '120.0000' } : item,
      ),
      discounts: [],
      taxes: [],
    });
    const calculated = calculatePricingEstimate(annual, selection);
    expect(reconstructEstimate(storedRow(calculated))).toEqual(calculated);
  });

  it('keeps every amount a STRING at the currency scale — no JSON number, no float', () => {
    const reconstructed = reconstructEstimate(storedRow(calculatePricingEstimate(version(), selection)));
    const amountPattern = /^\d+(\.\d{2})?$/;

    const amounts = [
      ...Object.values(reconstructed.totals),
      ...reconstructed.lines.map((line) => line.lineTotal),
      ...reconstructed.lines.map((line) => line.unitPrice),
      reconstructed.buckets.oneTime.subtotal,
      reconstructed.buckets.recurring.total,
    ];

    for (const amount of amounts) {
      expect(typeof amount).toBe('string');
      expect(amount).toMatch(amountPattern);
    }

    // And they survive a JSON round-trip unchanged — which is the reason they are strings.
    const roundTripped = JSON.parse(JSON.stringify(reconstructed.totals)) as Record<string, unknown>;
    expect(roundTripped).toEqual(reconstructed.totals as unknown as Record<string, unknown>);
  });

  it('rebuilds the buckets from the stored lines and adjustments', () => {
    const calculated = calculatePricingEstimate(version(), selection);
    const buckets = bucketsFromSnapshot(calculated.lines, calculated.adjustments, calculated.currencyScale);

    expect(buckets).toEqual(calculated.buckets);
    // The recurring subtotal is the hr line alone: 25 users x 10.00 = 250.00. The 12.5% discount is
    // 31.25, and the 9% tax is charged on the 218.75 that remains.
    expect(buckets.recurring.subtotal).toBe('250.00');
    expect(buckets.recurring.discountTotal).toBe('31.25');
    expect(buckets.recurring.taxTotal).toBe('19.69');
    expect(buckets.oneTime.subtotal).toBe('27000.00');
  });

  it('rebuilds the contract total from the stored term and recurrence', () => {
    const calculated = calculatePricingEstimate(version(), selection);
    const reconstructed = reconstructEstimate(storedRow(calculated));

    expect(reconstructed.selection.contractMonths).toBe(18);
    expect(reconstructed.totals.contractTotal).toBe(calculated.totals.contractTotal);
    expect(reconstructed.totals.firstYearTotal).toBe(calculated.totals.firstYearTotal);
  });

  it('reads the recurring period out of the lines rather than out of a field', () => {
    expect(recurrenceFromLines(calculatePricingEstimate(version(), selection).lines)).toBe('MONTHLY');
    expect(recurrenceFromLines(calculatePricingEstimate(version(), { ...selection, moduleCodes: [] }).lines)).toBe('NONE');
  });

  it('does not need the price list to exist any more: the version is a reference, not a dependency', () => {
    const calculated = calculatePricingEstimate(version(), selection);
    const orphaned: StoredEstimateRow = { ...storedRow(calculated), catalogVersionId: null };

    expect(reconstructEstimate(orphaned).totals.firstYearTotal).toBe(calculated.totals.firstYearTotal);
    expect(reconstructEstimate(orphaned).lines).toEqual(calculated.lines);
  });

  it('formats an amount at any scale, and a zero amount reads the way its currency does', () => {
    expect(amountAtScale('1000', 2)).toBe('1000.00');
    expect(amountAtScale('1000.5', 0)).toBe('1001');
    expect(amountAtScale('0.0000', 2)).toBe('0.00');
  });
});