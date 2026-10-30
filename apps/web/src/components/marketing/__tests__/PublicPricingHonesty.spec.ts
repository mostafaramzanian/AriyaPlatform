import * as fs from 'fs';
import * as path from 'path';
import { PUBLIC_PRICING_ENABLED, PUBLIC_PRICING_TIERS } from '@/lib/public-pricing';

/**
 * PHASE 8.1 — the honesty gate for the public site.
 *
 * WHY A SOURCE SCAN. The defects this phase removes were not logic errors a unit test would catch:
 * `$99` and `$299` per month, "کاربران نامحدود", "تضمین SLA", an English FAQ promising a 20%
 * discount and a 14-day free trial, a contact page publishing `hello@aria.ai` and `+1 (234)
 * 567-890`, and a "در طی 24 ساعت" response promise. Each of those is a string in a page. The way to
 * stop them coming back is to make the *strings* fail the build.
 *
 * COMMENTS ARE STRIPPED FIRST. Several of these files explain the removed text in a comment (for
 * example, quoting the old "در طی 24 ساعت" promise), and a scan that could not tell a comment from
 * rendered content would forbid the documentation that prevents the regression.
 *
 * The gate therefore fails when a page states a MONEY FIGURE, a PRICE CADENCE, an unverified
 * COMMERCIAL CLAIM, or a CONTACT CHANNEL the operator did not configure — while
 * `PUBLIC_PRICING_ENABLED` is false, which is what makes the absence of prices a decision rather
 * than an oversight.
 */
const WEB_ROOT = path.resolve(__dirname, '../../../..');

function read(relative: string): string {
  return fs.readFileSync(path.join(WEB_ROOT, relative), 'utf8');
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

const SCANNED = {
  'pricing page': 'src/app/(marketing)/pricing/page.tsx',
  'pricing configuration': 'src/lib/public-pricing.ts',
  'contact page': 'src/app/(marketing)/contact/page.tsx',
  'demo form': 'src/components/forms/BookDemoForm.tsx',
  'contact form': 'src/components/forms/ContactForm.tsx',
  // PHASE 8.3: the ROI calculator, held to the same rule. A calculator that printed a figure of its
  // own — a benchmark, a percentage, a price — would be the same misrepresentation the pricing page
  // was rebuilt to remove, so it is scanned by the same gate rather than only by its own.
  'roi page': 'src/app/(marketing)/roi/page.tsx',
  'roi calculator': 'src/components/marketing/RoiCalculator.tsx',
} as const;

/** Money must not appear as a literal. Amounts may only come from `public-pricing.ts`. */
const MONEY_PATTERNS: Array<[string, RegExp]> = [
  ['dollar amount', /\$\s*[0-9]/],
  ['price cadence', /\/\s*(month|mo|year|yr|monthly|annually)\b/i],
  ['grouped amount', /\b[0-9]{1,3}(?:,[0-9]{3})+\b/],
  ['decimal amount', /\b[0-9]+\.[0-9]{2}\b/],
];

/** Claims this product cannot support until the business publishes them. */
const CLAIM_PATTERNS: Array<[string, RegExp]> = [
  ['SLA guarantee', /تضمین\s*SLA/i],
  ['unlimited anything', /نامحدود/],
  ['free anything', /رایگان/],
  ['unpublished discount', /[0-9۰-۹]+\s*%|[0-9۰-۹]+\s*٪/],
  ['free trial', /trial|تست\s*رایگان/i],
  ['unpublished response time', /در\s*طی\s*[0-9۰-۹]+\s*ساعت/],
];

/** A contact channel must come from configuration, never from template text. */
const INVENTED_CHANNEL_PATTERNS: Array<[string, RegExp]> = [
  ['placeholder mail domain', /aria\.ai/i],
  ['fiction telephone number', /\+?1\s*\(?234\)?\s*567/],
];

describe('public site honesty (PHASE 8.1)', () => {
  it('keeps public pricing disabled until a verified price list exists', () => {
    expect(PUBLIC_PRICING_ENABLED).toBe(false);
    expect(PUBLIC_PRICING_TIERS).toEqual([]);
  });

  it.each(Object.entries(SCANNED))('states no money figure in the %s', (_label, relative) => {
    const source = stripComments(read(relative));

    for (const [name, pattern] of MONEY_PATTERNS) {
      const match = source.match(pattern);
      expect(`${name}:${match?.[0] ?? ''}`).toBe(`${name}:`);
    }
  });

  it.each(Object.entries(SCANNED))('states no unverified commercial claim in the %s', (_label, relative) => {
    const source = stripComments(read(relative));

    for (const [name, pattern] of CLAIM_PATTERNS) {
      const match = source.match(pattern);
      expect(`${name}:${match?.[0] ?? ''}`).toBe(`${name}:`);
    }
  });

  it('publishes no invented contact channel on the contact page', () => {
    const source = stripComments(read(SCANNED['contact page']));

    for (const [name, pattern] of INVENTED_CHANNEL_PATTERNS) {
      const match = source.match(pattern);
      expect(`${name}:${match?.[0] ?? ''}`).toBe(`${name}:`);
    }
  });

  it('presents a pricing structure as links and configuration, not as dead buttons or literals', () => {
    const source = stripComments(read(SCANNED['pricing page']));

    // The removed page had three `<button>` elements with no handler at all.
    expect(source).not.toContain('<button');
    expect(source).not.toMatch(/price:\s*[0-9]/);
    // Amounts may only be read from the configuration module.
    expect(source).toContain('PUBLIC_PRICING_TIERS');
  });

  it('does not log a visitor\'s submission in any public intake route handler', () => {
    const handlers = [
      'src/app/api/book-demo/route.ts',
      'src/app/api/contact/route.ts',
      'src/app/api/subscribe/route.ts',
    ];

    for (const relative of handlers) {
      const source = stripComments(read(relative));
      expect(`${relative}:${source.includes('console.log') ? 'logs' : 'silent'}`).toBe(
        `${relative}:silent`,
      );
      // The old handlers answered a success envelope they had no basis for.
      expect(source).not.toContain('success: true');
    }
  });
});
