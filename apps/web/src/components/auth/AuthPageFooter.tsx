'use client';

import * as React from 'react';
import Link from 'next/link';
import { Github, Linkedin } from 'lucide-react';

import { SITE_ROUTES } from '@/lib/site-routes';
import { toPersianDigits } from '@/lib/digits';
import { todayJalali } from '@/lib/jalali';
import { AriaLogo } from '@/components/brand/AriaLogo';
import { ARIA_BRAND } from '@/components/brand/aria-mark';

/**
 * THE SIGN-IN PAGE'S FOOTER — the public site's own four-column footer, wearing this page's obsidian
 * skin.
 *
 * WHY IT IS NO LONGER A ONE-LINE LEGAL STRIP. The approved sign-in design drew a minimal footer; the
 * operator asked for the marketing footer here instead — lockup, tagline, three link columns, then
 * the legal row. Structure, column headings and destinations therefore follow
 * `components/common/Footer.tsx`, and only the SKIN differs (obsidian surfaces, slate ink, the
 * brand's blue on hover) for the same reason the header above it is obsidian: this page is dark in
 * BOTH themes, so a light footer bolted to the bottom would read as a second, unrelated page.
 *
 * THE COPY IS COPIED, THE ROUTES ARE NOT. `SITE_ROUTES` stays the single source for where a label
 * LEADS — `site-routes.ts` explains why — while the labels themselves may differ per surface, which
 * is the same arrangement the header uses.
 *
 * THE PLATFORM-STATUS STRIP THAT ONCE STOOD HERE IS DELETED, NOT MOVED (operator, 2026-10-31). It
 * held the deployed suite version and the region dot above «سرور‌های ابری تهران» — «Arya AI Suite
 * v4.2.0» over an unconditional green ping — and each was eventually sourced from the platform's own
 * data instead of typed in. Deleting them costs the page nothing it still claims: the HEADER states
 * the platform's status live, in the place an operator is already reading, and a second rendering of
 * one fact at the very bottom of the page only invites the two to disagree. This footer now reads no
 * server data at all, which its spec pins by rendering it without a `LoginSurfaceProvider`.
 *
 * WHAT REMAINS IS STILL NOT A LITERAL, because both used to be small lies:
 *
 *  1. «© ۱۴۰۷» — a year typed into the markup. It comes from `todayJalali()`, so it ages.
 *  2. The legal line — it named the product with the RETIRED descriptor ('پلتفرم هوش سازمانی آریا'),
 *     the one string the rebrand's own spec lists as forbidden and that the lockup in this very
 *     footer had already stopped using. The identity is composed from `ARIA_BRAND`, so the footer
 *     and the header cannot describe different companies. This is the defect class
 *     `brand-identity.spec.tsx` warns about: the wording survives in the one string nobody thought
 *     to grep, and no type-checker can see it.
 *
 * TWO PLACES WHERE THIS FOOTER INTENTIONALLY DIFFERS FROM THE MARKETING ONE, stated rather than
 * silently inherited:
 *
 *  - the tagline opens with «آریا» and not with «آریا سیستم‌ها», because that sentence contains the
 *    retired name 'آریا سیستم' — a rebranded paragraph with the old words still inside it, which is
 *    exactly what `brand-identity.spec.tsx` and `marketing-copy.spec.tsx` exist to catch;
 *  - the copyright year is Jalali, like every other date on this page, rather than the marketing
 *    footer's Gregorian `getFullYear()`; both name the same year, only one is the page's calendar.
 *
 * THE LEGAL ROW POINTS AT THE NEAREST REAL DOOR. «حریم خصوصی» and «شرایط استفاده» both lead to
 * `/contact`: no legal-only route exists yet, and /contact is where a human answers both questions —
 * a link that 404s is worse than a detour.
 *
 * ITS OWN PERSIAN IS TYPOGRAPHY, NOT DECORATION: every join the copy needs («فرایند‌ها»، «داده‌های»، «عامل‌ها»، «گیت‌هاب»، «می‌کند») is present in the file, and the spec pins it — a rewrite that drops the joiners is a typographic regression across the page, and one no type-checker can see.
 */
const COLUMNS: Array<{ heading: string; links: Array<{ label: string; href: string }> }> = [
  {
    heading: 'محصول',
    links: [
      { label: 'نمای کلی', href: SITE_ROUTES.product },
      { label: 'پلتفرم هوش', href: SITE_ROUTES.aiPlatform },
      { label: 'عامل‌ها', href: SITE_ROUTES.aiAgents },
    ],
  },
  {
    heading: 'فناوری',
    links: [
      { label: 'معماری و امنیت', href: SITE_ROUTES.architecture },
      { label: 'یکپارچگی', href: SITE_ROUTES.integrations },
      { label: 'منابع', href: SITE_ROUTES.resources },
    ],
  },
  {
    heading: 'شرکت',
    links: [
      { label: 'درباره', href: SITE_ROUTES.about },
      { label: 'تماس', href: SITE_ROUTES.contact },
      { label: 'درخواست دموی سازمانی', href: SITE_ROUTES.requestDemo },
    ],
  },
];

/** The legal row. Two of the three share a destination on purpose — see the docblock. */
const LEGAL_LINKS = [
  { label: 'حریم خصوصی', href: SITE_ROUTES.contact },
  { label: 'شرایط استفاده', href: SITE_ROUTES.contact },
  { label: 'درخواست دموی سازمانی', href: SITE_ROUTES.requestDemo },
];

/**
 * The same two profiles the marketing footer carries, so the surfaces cannot point an operator at
 * different places. `aria-label` on each, because an icon alone is not a name.
 */
const SOCIAL_LINKS = [
  { label: 'لینکدین', href: 'https://linkedin.com', Icon: Linkedin },
  { label: 'گیت‌هاب', href: 'https://github.com', Icon: Github },
];

export function AuthPageFooter() {
  /*
   * Computed once: the year does not change while the page is open, and re-deriving it on every
   * render would be work done for nothing.
   */
  const jalaliYear = React.useMemo(() => toPersianDigits(todayJalali().jy), []);

  return (
    <footer className="w-full border-t border-slate-800/80 bg-obsidian-surface/50 backdrop-blur-xl">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-14 lg:px-8">
        {/*
          The same four columns, in the same order and with the same weights, as the marketing
          footer. In RTL the brand column lands on the right, as the reference does. The brand
          column spans both columns of the two-column `sm` grid so the columns below it stay pairs.
        */}
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_0.8fr_0.8fr_0.8fr]">
          <div className="sm:col-span-2 lg:col-span-1">
            {/*
              NO PREFETCHING FROM THE SIGN-IN PAGE.

              MEASURED. A real browser run through the public staging tunnel was recorded fetching
              THIRTEEN route flights (`/?_rsc=…`, `/product`, `/ai-platform`, `/ai-agents`,
              `/architecture`, `/integrations`, `/resources`, `/roi`, `/blog`, `/about`,
              `/request-demo`, `/forgot-password`, `/contact`) within a second of the sign-in form
              becoming interactive — every one of them a marketing page nobody signing in is going to
              visit, all of them competing for the same slow tunnel with the login POST and with the
              navigation that follows it. In the run that failed, two of those flights were still open,
              unanswered, forty seconds later.

              This is the login page, and its one job is to get the operator into the panel. Prefetching
              the public site from it buys nothing and costs the only request budget that matters. The
              links keep working exactly as before — this changes WHEN they load, never whether.
            */}
            <Link
              href={SITE_ROUTES.home}
              prefetch={false}
              className="group inline-flex items-center"
            >
              <AriaLogo
                variant="persian"
                size={40}
                surface="dark"
                className="text-white"
                wordmarkClassName="group-hover:text-brand-400 transition-colors duration-200"
                descriptorClassName="text-slate-400"
              />
            </Link>

            <p className="mt-4 max-w-sm text-sm leading-7 text-slate-400">
              {ARIA_BRAND.nameFa}، مدیریت یکپارچهٔ فرایندها و اطلاعات سازمان را ساده‌تر، شفاف‌تر و
              هوشمندتر می‌کند.
            </p>

            <div className="mt-5 flex gap-3">
              {SOCIAL_LINKS.map(({ label, href, Icon }) => (
                <a
                  key={label}
                  href={href}
                  aria-label={label}
                  className="rounded-full border border-slate-700 bg-slate-800/50 p-2 text-slate-300 transition-colors hover:border-slate-500 hover:text-brand-400"
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>

          {COLUMNS.map((column) => (
            <nav key={column.heading} aria-label={`ناوبری ${column.heading}`}>
              <h3 className="mb-4 text-sm font-semibold text-white">{column.heading}</h3>
              <ul className="space-y-3 text-sm text-slate-400">
                {column.links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      prefetch={false}
                      className="transition-colors hover:text-brand-400"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-10 flex flex-col gap-4 border-t border-slate-800/80 pt-6 text-xs text-slate-400 sm:text-sm md:flex-row md:items-center md:justify-between">
          <p>
            © {jalaliYear} {ARIA_BRAND.nameFa}. تمامی حقوق محفوظ است.
          </p>
          <div className="flex flex-wrap gap-4">
            {LEGAL_LINKS.map((link) => (
              <Link
                key={link.label}
                href={link.href}
                prefetch={false}
                className="transition-colors hover:text-slate-200"
              >
                {link.label}
              </Link>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}
