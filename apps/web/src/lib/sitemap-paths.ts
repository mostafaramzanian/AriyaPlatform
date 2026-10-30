/**
 * The indexable public routes — and the reason this list is not a wish list.
 *
 * PHASE 8.6.1 (R-3). The sitemap route previously advertised 20 URLs, of which 18
 * have no page under `src/app` at all: `/legal`, `/privacy`, `/terms`, `/docs`,
 * `/status`, `/security`, `/sla`, `/case-studies`, `/partners`, `/support`,
 * `/modules`, `/contact-sales`, `/book-meeting`, `/careers`, `/roadmap`,
 * `/release-notes`, plus two that were spelled differently from the pages that DO
 * exist — `/integration` vs `/integrations`, and `/roi-calculator` vs `/roi`.
 *
 * A sitemap is a statement to search engines about what the site publishes.
 * Advertising URLs that 404 is a defect on its own; advertising `/terms` and
 * `/privacy` is worse, because those are precisely the two documents the public
 * registration form asks a user to accept, and that text is still awaiting
 * approval (release condition R-3). Nothing here may name a document that has no
 * approved content behind it.
 *
 * The list below is therefore exactly the set of routes that exist today. It is
 * pinned by `src/lib/__tests__/sitemap.spec.ts`, which resolves every entry
 * against the filesystem: an entry can only be added here when its page exists,
 * and removing a page without removing its entry fails the web gate.
 * `/privacy` and `/terms` come back when their approved content is published —
 * not before.
 *
 * This module is deliberately free of framework imports so that the list can be
 * asserted in a plain test environment; `src/app/sitemap.xml/route.ts` is only the
 * XML serialisation of it.
 */
export const PUBLIC_SITEMAP_PATHS = [
  '',
  '/about',
  '/ai-agents',
  '/ai-platform',
  '/architecture',
  '/blog',
  '/contact',
  '/integrations',
  '/pricing',
  '/product',
  '/request-demo',
  '/resources',
  '/roi',
] as const;
