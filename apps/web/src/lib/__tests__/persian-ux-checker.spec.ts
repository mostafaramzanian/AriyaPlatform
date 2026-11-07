/**
 * Tests for the Persian UX copy guard (scripts/check-persian-ux.cjs).
 * The guard enforces docs/standards/ARIA-PERSIAN-UX-WRITING-STANDARD.md §12:
 * it must catch banned colloquial/loan terms, honor explicit exemptions,
 * and never flag Latin technical identifiers.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findViolations, loadTerms } = require('../../../../../scripts/check-persian-ux.cjs') as {
  findViolations: (
    content: string,
    terms?: Array<{ pattern: string; approved: string }>
  ) => Array<{ line: number; column: number; term: string; approved: string }>;
  loadTerms: () => Array<{ pattern: string; approved: string }>;
};

const terms = [
  { pattern: 'داشبورد', approved: 'پیشخوان' },
  { pattern: 'لاگین', approved: 'ورود' },
];

describe('persian-ux checker', () => {
  it('detects a banned term inside a user-facing string', () => {
    const code = `const label = 'رفتن به داشبورد';`;
    const hits = findViolations(code, terms);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ line: 1, term: 'داشبورد', approved: 'پیشخوان' });
  });

  it('reports multiple occurrences on the same line', () => {
    const code = `لاگین و داشبورد و لاگین`;
    expect(findViolations(code, terms)).toHaveLength(3);
  });

  it('skips lines carrying an explicit ux-copy:allow exemption', () => {
    const code = `// «لاگین» در نقل‌قول اپراتور ux-copy:allow historical quote`;
    expect(findViolations(code, terms)).toHaveLength(0);
  });

  it('never flags Latin technical identifiers', () => {
    const code = `enum Status { LOGGED_IN = 'LOGGED_IN' }; const apiPath = '/api/v1/dashboard';`;
    expect(findViolations(code, terms)).toHaveLength(0);
  });

  it('does not flag approved Persian wording', () => {
    const code = `const label = 'بازگشت به پیشخوان'; const cta = 'ورود به حساب کاربری';`;
    expect(findViolations(code, terms)).toHaveLength(0);
  });

  it('reports the correct line and column', () => {
    const code = `const a = 'ok';\nconst b = 'ورود یا لاگین';`;
    const hits = findViolations(code, terms);
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(2);
    expect(hits[0].column).toBe(20);
  });

  it('ships a non-empty canonical term list', () => {
    const canonical = loadTerms();
    expect(canonical.length).toBeGreaterThan(20);
    expect(canonical.every((t) => t.pattern && t.approved)).toBe(true);
  });
});
