'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, Menu, X } from 'lucide-react';

import { SITE_ROUTES } from '@/lib/site-routes';
import { LoginSurfaceKnownState } from '@/lib/login-surface-api';
import { AriaLogo } from '@/components/brand/AriaLogo';

import { useLoginSurfaceStatus } from '@/components/auth/LoginSurfaceProvider';

/**
 * THE SITE'S ONE HEADER — the obsidian bar of the approved sign-in redesign, on every public page.
 *
 * WHY THIS COMPONENT EXISTS AT ALL (it was `AuthPageHeader`, private to the sign-in flow). The
 * operator's request was «هدر کل سایت را مشابه صفحه لاگین کن»: the marketing pages still wore the ux-copy:allow verbatim operator quotation, not UI copy
 * light bar, so the site changed its skin between `/product` and `/login` — one product describing
 * itself two ways, one click apart. The fix is not a second dark header: a skin copied into a second
 * component is a skin that drifts, which is the exact reasoning `lib/site-routes.ts` records for the
 * routes. So the sign-in chrome became this component, and every surface renders IT:
 *
 *   - `components/auth/AuthPageHeader` — the sign-in, recovery and reset pages;
 *   - `components/common/Header` — the marketing pages and everything `PublicLayout` wraps.
 *
 * WHAT IS ALLOWED TO DIFFER, and nothing else:
 *
 *  - `extraActions` / `drawerExtraActions` — the public bar also has to be a DOOR. The sign-in page
 *    does not link to itself, but a visitor reading `/pricing` needs «ورود» in the bar AND in the
 *    drawer, so the public surface passes the auth-aware link in through these slots. Two slots
 *    rather than one because the drawer's column wants the full-width shape (`HeaderAuth`'s `block`
 *    variant) while the bar wants the inline one — the same reason that component has two variants.
 *  - `onUnknownStatus` — the badge reports the platform's own sentence, and `unknown` is the state
 *    NO SERVER EVER REPORTS: it means nobody answered (`lib/login-surface-api`). On the sign-in page
 *    that is an answer the visitor must read before typing a password, so it is announced. On a
 *    marketing page it is not an answer at all — a grey «وضعیت سامانه نامعلوم» chip in the shop
 *    window claims the product is broken when the truth is that one request failed — so there the
 *    badge stays silent rather than publishing a non-answer, and appears the moment the API speaks.
 *
 * THE NAVIGATION IS THE MARKETING REFERENCE'S, NOT AN INVENTED MENU: six entries — محصول، فناوری،
 * منابع، بازده اقتصادی آریا، وبلاگ، درباره — with real sub-destinations behind the two chevrons,
 * and the official lockup («آریا» over «پلتفرم یکپارچه کسب‌وکار») in place of the monogram-and-
 * Enterprise arrangement the redesign drew. Names and destinations live HERE, in one array, so no
 * surface can disagree about either.
 *
 * RESPONSIVE CONTRACT — one breakpoint decides which navigation exists, chosen by measurement
 * rather than by taste. The row is LOCKUP + six nav entries (one of them the long ROI entry) + the
 * status badge + the demo CTA, and the public surface adds the «ورود» door. Measured in real Chrome
 * by `.tmp-public-obsidian/header-probe.cjs` (numbers restated in
 * `docs/PHASE-PUBLIC-SITE-OBSIDIAN.md`): at 1440px the row needs 1107px against 1216px of content
 * box inside `max-w-7xl` — 109px to spare — while `lg` offers 944px, and the same row with the nav
 * collapsed needs 615–631px. So `xl` is the honest boundary for BOTH the nav and the hamburger, and
 * exactly one of the two exists at any width.
 *
 * The margin matters, because a flex row does not overflow — it SQUEEZES, re-flowing labels onto two
 * and three lines. So the door, the badge and the demo CTA are hidden by WRAPPERS (never by a
 * `hidden` class passed into the child: the child's own base `display` utility wins that fight by
 * stylesheet order), and every width-sensitive label carries `whitespace-nowrap`.
 */

/** The drawer's id, exported so a test can name the panel instead of spelling it. */
export const SITE_MENU_ID = 'site-menu';

export interface SiteNavEntry {
  label: string;
  href: string;
  /** Real sub-destinations behind the chevron — never a decorative affordance. */
  links?: Array<{ label: string; href: string }>;
}
export const SITE_NAV: SiteNavEntry[] = [
  {
    label: 'محصول',
    href: SITE_ROUTES.product,
    links: [
      { label: 'نمای کلی', href: SITE_ROUTES.product },
      { label: 'پلتفرم هوش', href: SITE_ROUTES.aiPlatform },
      { label: 'عامل‌ها', href: SITE_ROUTES.aiAgents },
    ],
  },
  {
    label: 'فناوری',
    href: SITE_ROUTES.architecture,
    links: [
      { label: 'معماری و امنیت', href: SITE_ROUTES.architecture },
      { label: 'یکپارچگی و توسعه‌دهندگان', href: SITE_ROUTES.integrations },
    ],
  },
  { label: 'منابع', href: SITE_ROUTES.resources },
  // The ROI calculator keeps its main-navigation slot here for the reason the marketing header gives
  // it one: it is a decision-maker's instrument, and it states assumptions rather than a price.
  { label: 'بازده اقتصادی آریا', href: SITE_ROUTES.roi },
  { label: 'وبلاگ', href: SITE_ROUTES.blog },
  { label: 'درباره', href: SITE_ROUTES.about },
];

/**
 * How each state LOOKS. Colour is the only thing that changes between them — the pill's geometry
 * is identical, so a state change never re-flows the bar.
 *
 * `unknown` is deliberately the quietest of the four: a platform that did not answer is not an
 * alarm, and painting it red would tell the visitor something nobody knows.
 */
const STATUS_STYLE: Record<LoginSurfaceKnownState, { pill: string; dot: string; ping: boolean }> = {
  operational: {
    pill: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400 hover:border-emerald-500/40 hover:bg-emerald-500/15',
    dot: 'bg-emerald-500',
    ping: true,
  },
  degraded: {
    pill: 'bg-amber-500/10 border-amber-500/25 text-amber-300 hover:border-amber-500/45 hover:bg-amber-500/15',
    dot: 'bg-amber-500',
    ping: true,
  },
  maintenance: {
    pill: 'bg-brand-500/10 border-brand-500/25 text-brand-300 hover:border-brand-500/45 hover:bg-brand-500/15',
    dot: 'bg-brand-400',
    ping: true,
  },
  unknown: {
    pill: 'bg-slate-800/60 border-slate-700/80 text-slate-400 hover:border-slate-600',
    dot: 'bg-slate-500',
    ping: false,
  },
};

/**
 * The badge SLOT — one rule on top of one badge.
 *
 * `LoginServiceStatusPill` below renders whatever the platform said. This wrapper decides only
 * whether a NON-answer is worth publishing on the surface in front of the visitor.
 */
function StatusSlot({
  onUnknownStatus,
  className = '',
}: {
  onUnknownStatus: 'announce' | 'omit';
  className?: string;
}) {
  const status = useLoginSurfaceStatus();
  const pathname = usePathname();
  if (pathname !== SITE_ROUTES.login) return null;
  /*
   * The state no server ever reports. Omitted only by the marketing surface, and only while it IS
   * the answer: the moment the API answers, the badge renders and the stream keeps it current.
   */
  if (onUnknownStatus === 'omit' && status.state === 'unknown') return null;
  return <LoginServiceStatusPill className={className} />;
}

/**
 * The service badge, rendered from the platform's own answer — a label IT composed, in the state IT
 * measured, refreshed by the server-sent stream while the page is open.
 */
export function LoginServiceStatusPill({ className = '' }: { className?: string }) {
  const status = useLoginSurfaceStatus();
  const style = STATUS_STYLE[status.state];

  return (
    <span
      role="status"
      title={status.detail}
      data-testid="login-surface-status"
      data-state={status.state}
      aria-live="polite"
      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-default select-none transition-all duration-200 ${style.pill} ${className}`}
    >
      <span className="relative flex h-2 w-2" aria-hidden="true">
        {style.ping && (
          <span
            className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${style.dot}`}
          />
        )}
        <span className={`relative inline-flex rounded-full h-2 w-2 ${style.dot}`} />
      </span>
      <span className="whitespace-nowrap">{status.label}</span>
    </span>
  );
}

/**
 * THE OFFICIAL LOCKUP, ON THE DARK BAR.
 *
 * `AriaLogo` with `surface="dark"` is the same call the navy sidebar makes: the mark's ink steps come
 * from the `--aria-mark-*` tokens, and `dark` forces the light-ink steps for a surface that does NOT
 * follow the theme — which `/login` is, being obsidian in both themes. So the brand is drawn once, by
 * the component the rest of the product uses, instead of a hand-built monogram that could drift.
 *
 * THE DESCRIPTOR IS HIDDEN BELOW `sm`, for the reason this lockup's predecessor learned by
 * measurement: the wordmark plus «پلتفرم یکپارچه کسب‌وکار» is ~200px of unshrinkable text, and at
 * 320px that row pushed the hamburger off-screen. On a phone the link reads «آریا», which is still a
 * real name for a screen reader; the descriptor returns the moment there is room for it.
 */
function BrandLockup() {
  return (
    <Link href={SITE_ROUTES.home} className="group flex min-w-0 shrink-0 items-center">
      <AriaLogo
        variant="persian"
        size={40}
        surface="dark"
        className="text-white"
        wordmarkClassName="group-hover:text-brand-400 transition-colors duration-200"
        descriptorClassName="hidden sm:block text-slate-400"
      />
    </Link>
  );
}

/**
 * The demo call to action, in the header's own voice.
 *
 * A plain link, not a button: it navigates, and the marketing route owns the form (and the lead
 * intake behind it). It keeps the design's pill geometry at every width — `whitespace-nowrap`
 * because a CTA that wraps onto two lines is a CTA nobody reads.
 */
function DemoCta({ className = '' }: { className?: string }) {
  return (
    <Link
      href={SITE_ROUTES.requestDemo}
      className={`inline-flex items-center justify-center whitespace-nowrap px-4 py-2 text-xs sm:text-sm font-semibold rounded-xl text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 hover:border-slate-600 hover:-translate-y-0.5 active:translate-y-0 shadow-sm hover:shadow-md transition-all duration-200 ${className}`}
    >
      درخواست دموی سازمانی
    </Link>
  );
}

export interface SiteHeaderProps {
  /** The public surface's door, in the bar. */
  extraActions?: React.ReactNode;
  /** The same door, shaped for the drawer's full-width column. */
  drawerExtraActions?: React.ReactNode;
  /**
   * What the badge does when the platform never answered. `announce` is the sign-in page (it must
   * publish even "I don't know"); `omit` is every other page (silence beats a non-answer).
   */
  onUnknownStatus?: 'announce' | 'omit';
}

export function SiteHeader({
  extraActions,
  drawerExtraActions,
  onUnknownStatus = 'omit',
}: SiteHeaderProps) {
  const [isMenuOpen, setIsMenuOpen] = React.useState(false);

  /*
   * Escape closes the drawer. It is the one keyboard affordance the old marketing header had that a
   * hover-driven bar does not imply, and on a phone the drawer covers most of the screen.
   */
  React.useEffect(() => {
    if (!isMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsMenuOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isMenuOpen]);

  return (
    <header className="w-full border-b border-slate-800/80 bg-obsidian-surface/60 backdrop-blur-xl sticky top-0 z-50">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-20 flex items-center justify-between gap-3">
        <BrandLockup />

        <nav
          aria-label="ناوبری اصلی"
          className="hidden xl:flex items-center gap-1 text-sm font-medium text-slate-300"
        >
          {SITE_NAV.map((entry) => {
            if (!entry.links) {
              return (
                <Link
                  key={entry.label}
                  href={entry.href}
                  className="whitespace-nowrap rounded-lg px-3 py-2 hover:text-brand-400 hover:bg-slate-800/40 transition-colors"
                >
                  {entry.label}
                </Link>
              );
            }

            /*
             * A REAL disclosure, opened by hover and by keyboard focus (`focus-within`). The
             * chevron in the design implies that something opens; a chevron followed by nothing is
             * the same fake affordance the flat `href="#"` links were.
             */
            return (
              <div key={entry.label} className="relative group">
                <Link
                  href={entry.href}
                  className="whitespace-nowrap rounded-lg px-3 py-2 hover:text-brand-400 hover:bg-slate-800/40 transition-colors flex items-center gap-1"
                >
                  {entry.label}
                  <ChevronDown className="w-3.5 h-3.5 text-slate-500 group-hover:text-brand-400 group-hover:rotate-180 group-focus-within:rotate-180 transition-transform duration-200" />
                </Link>
                <div className="invisible opacity-0 group-hover:visible group-hover:opacity-100 group-focus-within:visible group-focus-within:opacity-100 transition-all duration-150 absolute end-0 top-full pt-3 z-50">
                  <div className="min-w-56 rounded-xl border border-slate-700/80 bg-obsidian-card/95 backdrop-blur-xl p-2 shadow-card-glow">
                    {entry.links.map((link) => (
                      <Link
                        key={`${entry.label}-${link.href}`}
                        href={link.href}
                        className="block rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-800/80 hover:text-brand-300 transition-colors"
                      >
                        {link.label}
                      </Link>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-3" data-testid="site-header-actions">
          {/*
            THE PUBLIC SURFACE'S DOOR, rendered before the badge and inside its own wrapper — for the
            reason the block below records: a wrapper cannot collide with what the child declares.
          */}
          {extraActions ? <span className="shrink-0">{extraActions}</span> : null}
          {/*
            THE HIDING IS DONE BY A WRAPPER, NOT BY A `hidden` CLASS PASSED INTO THE COMPONENT.
            Measured, not assumed: `<Pill className="hidden sm:flex">` does NOT hide, because the
            component's own base `flex` is a DISPLAY utility too and the two resolve by stylesheet
            order rather than by class order — the badge and the demo CTA stayed visible at 320px
            and pushed the row 177px past the viewport. A wrapper whose only display rules are
            `hidden` + `sm:block` cannot collide with anything.
          */}
          <span className="hidden md:block">
            <StatusSlot onUnknownStatus={onUnknownStatus} />
          </span>
          <span className="hidden sm:block">
            <DemoCta />
          </span>

          <button
            type="button"
            aria-label={isMenuOpen ? 'بستن منو' : 'باز کردن منو'}
            aria-expanded={isMenuOpen}
            aria-controls={SITE_MENU_ID}
            onClick={() => setIsMenuOpen((open) => !open)}
            className="xl:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-700 text-slate-300 hover:border-slate-500 hover:text-white transition-colors"
          >
            {isMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {isMenuOpen && (
        <div
          id={SITE_MENU_ID}
          className="xl:hidden border-t border-slate-800/80 bg-obsidian-surface/95 backdrop-blur-xl max-h-[calc(100dvh-5rem)] overflow-y-auto"
        >
          <nav
            aria-label="ناوبری موبایل"
            className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 flex flex-col gap-1 py-5"
          >
            {SITE_NAV.map((entry) => (
              <div key={entry.label} className="py-1">
                <Link
                  href={entry.href}
                  onClick={() => setIsMenuOpen(false)}
                  className="block px-3 py-2 text-sm font-semibold text-slate-200 hover:text-brand-400 transition-colors"
                >
                  {entry.label}
                </Link>
                {entry.links && (
                  <div className="ps-4">
                    {entry.links.map((link) => (
                      <Link
                        key={`drawer-${entry.label}-${link.href}`}
                        href={link.href}
                        onClick={() => setIsMenuOpen(false)}
                        className="block px-3 py-1.5 text-sm text-slate-400 hover:text-brand-300 transition-colors"
                      >
                        {link.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            ))}

            <div className="mt-3 flex flex-col gap-3 border-t border-slate-800/80 pt-4">
              <StatusSlot onUnknownStatus={onUnknownStatus} className="w-fit" />
              <DemoCta className="w-full" />
              {drawerExtraActions ? (
                <div className="flex flex-col gap-3">{drawerExtraActions}</div>
              ) : null}
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
