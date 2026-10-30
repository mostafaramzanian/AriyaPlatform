/**
 * PHASE 8.6.1 (R-3) — THE SITEMAP MUST DESCRIBE THE SITE, NOT AN INTENTION.
 *
 * Until this phase the web app shipped a sitemap advertising 18 URLs that have no
 * page under `src/app` (`/terms`, `/privacy`, `/legal`, `/docs`, `/status`,
 * `/security`, `/sla`, `/case-studies`, `/partners`, `/support`, `/modules`,
 * `/contact-sales`, `/book-meeting`, `/careers`, `/roadmap`, `/release-notes`), and
 * two spelled differently from the pages that do exist (`/integration` vs
 * `/integrations`, `/roi-calculator` vs `/roi`). Crawlers were handed a list of
 * documents the site does not publish — and two of those names are the documents
 * the public registration form asks a user to accept (R-3, whose content is still
 * awaiting approval).
 *
 * These tests answer the question from the filesystem, not from a second
 * hand-maintained list (a second list is one more thing to forget): a route is
 * publishable only when `page.tsx` exists for it, either at
 * `src/app/<segments>/page.tsx` or inside a route group
 * (`src/app/(group)/<segments>/page.tsx`). It follows that `/terms` and `/privacy`
 * cannot be advertised again until a page exists for them — which is the intended
 * order of events.
 */
import * as fs from 'fs';
import * as path from 'path';
import { PUBLIC_SITEMAP_PATHS } from '@/lib/sitemap-paths';

const APP_DIR = path.join(__dirname, '..', '..', 'app');
const MARKETING_DIR = path.join(APP_DIR, '(marketing)');

/** Marketing pages that are deliberately not indexable. Name them here, not by omission. */
const UNLISTED_BY_DESIGN: readonly string[] = [];

/** Surfaces a crawler must never be told about. */
const PRIVATE_PREFIXES = [
  '/admin',
  '/api',
  '/login',
  '/register',
  '/forgot-password',
  '/reset-password',
];

const routeGroups = (): string[] =>
  fs
    .readdirSync(APP_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\(.*\)$/.test(entry.name))
    .map((entry) => entry.name);

/** `''` → `src/app/page.tsx`; `/about` → `src/app/(marketing)/about/page.tsx`, … */
const pageExists = (route: string): boolean => {
  const segments = route === '' ? [] : route.slice(1).split('/');
  const candidates = [
    path.join(APP_DIR, ...segments, 'page.tsx'),
    ...routeGroups().map((group) =>
      path.join(APP_DIR, group, ...segments, 'page.tsx'),
    ),
  ];
  return candidates.some((candidate) => fs.existsSync(candidate));
};

describe('public sitemap (R-3)', () => {
  it('advertises only routes that have a page', () => {
    expect(PUBLIC_SITEMAP_PATHS.length).toBeGreaterThan(0);

    const missing = PUBLIC_SITEMAP_PATHS.filter((route) => !pageExists(route));
    expect(missing).toEqual([]);
  });

  it('advertises every indexable marketing page (the exclusions are named, not silent)', () => {
    const marketingPages = fs
      .readdirSync(MARKETING_DIR, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          fs.existsSync(path.join(MARKETING_DIR, entry.name, 'page.tsx')),
      )
      .map((entry) => `/${entry.name}`)
      .filter((route) => !UNLISTED_BY_DESIGN.includes(route));

    const advertised = new Set<string>(PUBLIC_SITEMAP_PATHS);
    expect(marketingPages.filter((route) => !advertised.has(route))).toEqual([]);
  });

  it('never advertises a private or authentication surface', () => {
    const leaked = PUBLIC_SITEMAP_PATHS.filter((route) =>
      PRIVATE_PREFIXES.some(
        (prefix) => route === prefix || route.startsWith(`${prefix}/`),
      ),
    );

    expect(leaked).toEqual([]);
  });

  it('lists each route once', () => {
    expect(new Set<string>(PUBLIC_SITEMAP_PATHS).size).toBe(
      PUBLIC_SITEMAP_PATHS.length,
    );
  });
});
