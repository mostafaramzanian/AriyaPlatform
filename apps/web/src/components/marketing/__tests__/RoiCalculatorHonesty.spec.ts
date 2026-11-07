import * as fs from 'fs';
import * as path from 'path';
import {
  RESULT_DISCLAIMERS,
  SCENARIO_LABELS,
  SCENARIO_NOTES,
  UNKNOWN_AMOUNT,
  describeCostBasisSource,
  formatAmount,
  formatPercent,
  formatPayback,
} from '@/lib/roi';
import type { RoiScenarioView } from '@/lib/roi';

/**
 * PHASE 8.3 §10/§11 — the honesty gate for the ROI UI, and the display rules it rests on.
 *
 * WHY A SOURCE SCAN. The defects this phase must not ship are not logic errors a unit test would
 * catch: a hardcoded "۳۰٪ صرفه‌جویی", a "تضمین بازگشت سرمایه", a "$99", a response-time promise. Each
 * is a STRING in a page, and the way to stop them coming back is to make the strings fail the build —
 * the technique PHASE 8.1 established for the pricing page.
 *
 * COMMENTS ARE STRIPPED FIRST, because these files explain the removed claims in comments and a scan
 * that could not tell a comment from rendered content would forbid its own documentation.
 */
const WEB_ROOT = path.resolve(__dirname, '../../../..');

const read = (relative: string) => fs.readFileSync(path.join(WEB_ROOT, relative), 'utf8');
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');

const SCANNED = {
  'roi page': 'src/app/(marketing)/roi/page.tsx',
  'roi calculator': 'src/components/marketing/RoiCalculator.tsx',
  'roi display helpers': 'src/lib/roi.ts',
} as const;

/** A money figure or a percentage stated as a LITERAL, rather than computed and formatted. */
const UNSUPPORTED_LITERALS: Array<[string, RegExp]> = [
  ['dollar amount', /\$\s*[0-9]/],
  ['grouped amount', /\b[0-9]{1,3}(?:,[0-9]{3})+\b/],
  ['decimal amount', /\b[0-9]+\.[0-9]{2}\b/],
  ['percentage literal', /[0-9۰-۹]+\s*[%٪]/],
];

/** Claims a calculator may not make, whatever the numbers say. */
const CLAIM_PATTERNS: Array<[string, RegExp]> = [
  ['guaranteed return', /تضمین\s*(بازگشت|سود|صرفه)/],
  ['guaranteed saving', /صرفه‌جویی\s*تضمین/],
  ['unlimited anything', /نامحدود/],
  ['free anything', /رایگان/],
  ['response-time promise', /در\s*طی\s*[0-9۰-۹]+\s*(ساعت|روز)/],
  ['published benchmark claim', /(بنچمارک|استاندارد صنعت)/],
];

describe('ROI calculator honesty (PHASE 8.3)', () => {
  it.each(Object.entries(SCANNED))('states no money figure or percentage literal in the %s', (_label, relative) => {
    const source = stripComments(read(relative));

    for (const [name, pattern] of UNSUPPORTED_LITERALS) {
      const match = source.match(pattern);
      expect(`${name}:${match?.[0] ?? ''}`).toBe(`${name}:`);
    }
  });

  it.each([
    ['roi page', SCANNED['roi page']],
    ['roi calculator', SCANNED['roi calculator']],
  ])('makes none of the claims a calculator may not make in the %s', (_label, relative) => {
    const source = stripComments(read(relative));

    for (const [name, pattern] of CLAIM_PATTERNS) {
      const match = source.match(pattern);
      expect(`${name}:${match?.[0] ?? ''}`).toBe(`${name}:`);
    }
  });

  it('keeps the denial of a guarantee in the helpers file, where the page reads it from', () => {
    // `src/lib/roi.ts` holds the WORDS — including the sentence that refuses to promise a return.
    // That is why the claim scan above covers the page and the component, and this assertion covers
    // the file that supplies their vocabulary.
    expect(RESULT_DISCLAIMERS.join(' ')).toContain('نه تضمین بازگشت سرمایه');
  });

  it('ships the disclaimers as data the page prints, not as small print it may drop', () => {
    const calculator = stripComments(read(SCANNED['roi calculator']));

    expect(RESULT_DISCLAIMERS.length).toBeGreaterThanOrEqual(3);
    expect(calculator).toContain('RESULT_DISCLAIMERS');
    expect(RESULT_DISCLAIMERS.join(' ')).toContain('برآورد');
    expect(RESULT_DISCLAIMERS.join(' ')).toContain('تضمین بازگشت سرمایه');
  });

  it('labels every scenario, and describes the optimistic column as the visitor\'s own assumption', () => {
    expect(SCENARIO_LABELS.CONSERVATIVE).toBeTruthy();
    expect(SCENARIO_LABELS.EXPECTED).toBeTruthy();
    expect(SCENARIO_LABELS.OPTIMISTIC).toBeTruthy();
    expect(SCENARIO_NOTES.OPTIMISTIC).toContain('نرخ خودتان');
  });

  it('pre-fills no savings rate and no amount in the form', () => {
    const calculator = stripComments(read(SCANNED['roi calculator']));
    const emptyRow = calculator.slice(
      calculator.indexOf('const emptyProcess'),
      calculator.indexOf('const EMPTY_FORM'),
    );

    expect(emptyRow).toContain("peopleInvolved: ''");
    expect(emptyRow).toContain("hoursPerPersonPerMonth: ''");
    expect(emptyRow).toContain("savingsPercent: ''");
    expect(emptyRow).toContain("loadedHourlyCost: ''");

    const emptyForm = calculator.slice(
      calculator.indexOf('const EMPTY_FORM'),
      calculator.indexOf('const ACTIVITY_LABELS'),
    );

    expect(emptyForm).toContain("oneTimeAmount: ''");
    expect(emptyForm).toContain("systemAnnualAmount: ''");
    expect(emptyForm).toContain("reworkAnnualCost: ''");
  });
});

describe('ROI amount display (PHASE 8.3 §7/§11)', () => {
  const scenario = (payback: RoiScenarioView['payback']) => ({ payback }) as unknown as RoiScenarioView;

  it('renders an UNKNOWN amount as words, never as zero', () => {
    expect(formatAmount(null)).toBe(UNKNOWN_AMOUNT);
    expect(formatAmount(null)).not.toBe('0');
    expect(formatPercent(null)).toBe(UNKNOWN_AMOUNT);
  });

  it('publishes a computed percentage verbatim, including a negative one', () => {
    expect(formatPercent('20.00')).toBe('20.00%');
    expect(formatPercent('-55.00')).toBe('-55.00%');
  });

  it('groups a figure without changing it, and never returns a raw machine string', () => {
    const grouped = formatAmount('1234.35');

    expect(grouped).not.toBe('1234.35');
    expect(grouped).toMatch(/[0-9۰-۹]/);
  });

  it('reports payback in months, or the reason it has none', () => {
    expect(formatPayback(scenario({ status: 'AVAILABLE', months: 28, reason: null }))).toContain('28');

    expect(
      formatPayback(scenario({ status: 'NOT_REACHED_WITHIN_EVALUATION_PERIOD', months: null, reason: 'x' })),
    ).toContain('جبران نمی‌شود');

    expect(formatPayback(scenario({ status: 'NOT_APPLICABLE', months: null, reason: 'x' }))).toBe(UNKNOWN_AMOUNT);
  });

  it('calls a price "Aria\'s" only when it really came from the price list', () => {
    expect(describeCostBasisSource('VERIFIED_COMMERCIAL_PRICE')).toContain('آریا');
    expect(describeCostBasisSource('CUSTOMER_ESTIMATE')).toContain('برآورد');
    expect(describeCostBasisSource('CUSTOMER_ESTIMATE')).toContain('نه قیمت آریا');
    expect(describeCostBasisSource('NONE')).not.toContain('قیمت منتشرشده');
  });
});