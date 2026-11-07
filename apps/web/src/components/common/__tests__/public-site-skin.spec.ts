import * as fs from 'fs';
import * as path from 'path';

/**
 * THE PUBLIC SITE'S SKIN — a source gate, in the spirit of `PublicPricingHonesty.spec.ts`.
 *
 * WHY A SCAN AND NOT A RENDER. The dark redesign is deliberately NOT thirteen edited pages: the
 * marketing surface is written in semantic tokens, so one scope on `PublicLayout` re-colours all of
 * it. That decision has exactly one failure mode — a page that stops using the tokens, and paints its
 * own `bg-white` panel or `text-slate-900` heading. Such a page renders perfectly in light mode, so
 * neither a unit test nor a type checker sees it: it is a string in the wrong vocabulary. This file
 * makes that string fail the build.
 *
 * The palette assertions are the second half of the same idea. The design's colours are stored as
 * oklch channel triplets (the theme's own format, see `tailwind.config.ts`), and they were CONVERTED
 * from the design's hex by `.tmp-public-obsidian/palette.cjs` — pasted values that nobody measured
 * are how a "redesign" ends up a slightly different blue on every page.
 */
const WEB_ROOT = path.resolve(__dirname, '../../../..');

function read(relative: string): string {
  return fs.readFileSync(path.join(WEB_ROOT, relative), 'utf8');
}

/** Comments are stripped first: they quote the retired classes on purpose. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}

function listFiles(relative: string, extension: string): string[] {
  const absolute = path.join(WEB_ROOT, relative);
  const out: string[] = [];
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFiles(child, extension));
    else if (entry.name.endsWith(extension)) out.push(child);
  }
  return out;
}

describe('the public skin', () => {
  it('declares the obsidian palette, converted from the sign-in page\u2019s own hex', () => {
    const css = read('src/styles/globals.css');
    expect(css).toContain('.site-obsidian {');

    // #0b0f19 base, #111726 surface, #161e31 card, #3b82f6 primary, white-10% hairline. Each triplet
    // is the exact oklch of the hex named beside it in the stylesheet.
    for (const declaration of [
      '--background: 0.17 0.022 267.278',
      '--surface: 0.207 0.031 266.995',
      '--surface-muted: 0.237 0.039 266.115',
      '--primary: 0.623 0.188 259.815',
      '--border-alpha: 0.1',
    ]) {
      expect(css).toContain(declaration);
    }

    // The sign-in button's gradient, on the public site's primary action.
    expect(css).toContain('linear-gradient(to right, #1d4ed8, #2563eb 55%, #4f46e5)');
  });

  it('is applied by the shell, which is what the marketing routes and the home page render', () => {
    const layout = read('src/components/common/PublicLayout.tsx');
    expect(layout).toContain('site-obsidian');

    // The home page used to hand-roll the same shell (`<Header/><main/><Footer/>`); a second copy is
    // a second place the skin has to be applied.
    expect(read('src/app/page.tsx')).toContain('PublicLayout');
  });

  it('keeps ONE header for both surfaces', () => {
    const auth = stripComments(read('src/components/auth/AuthPageHeader.tsx'));
    const marketing = stripComments(read('src/components/common/Header.tsx'));

    expect(auth).toContain('<SiteHeader');
    expect(marketing).toContain('<SiteHeader');

    // Neither wrapper may grow its own copy of the six entries again.
    for (const [label, source] of [
      ['AuthPageHeader', auth],
      ['Header', marketing],
    ] as const) {
      expect(`${label}:${source.includes('href: SITE_ROUTES.product')}`).toBe(`${label}:false`);
    }
  });

  it('leaves no light-only colour in the pages a visitor sees before signing in', () => {
    const scanned = [
      ...listFiles('src/app/(marketing)', '.tsx'),
      ...listFiles('src/components/sections', '.tsx'),
      ...listFiles('src/components/marketing', '.tsx'),
      'src/app/page.tsx',
    ];

    const forbidden = [
      /\bbg-white\b/,
      /\btext-slate-900\b/,
      /\bbg-slate-50\b/,
      /\bborder-slate-200\b/,
      /\btext-black\b/,
      /\bbg-gray-\d/,
      /\bdark:/,
    ];

    const offenders: string[] = [];
    for (const file of scanned) {
      stripComments(read(file))
        .split('\n')
        .forEach((line, index) => {
          for (const pattern of forbidden) {
            if (pattern.test(line)) offenders.push(`${file}:${index + 1} → ${pattern}`);
          }
        });
    }

    // A light literal here is a page that stays white when everything around it is obsidian.
    expect(offenders).toEqual([]);
  });
});
