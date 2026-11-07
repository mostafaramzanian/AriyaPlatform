'use client';

import Link from 'next/link';
import { LayoutDashboard } from 'lucide-react';

import { SITE_ROUTES } from '@/lib/site-routes';
import { cn } from '@/lib/utils';
import { useAuth } from '@/components/providers/AuthProvider';
import { LoginSurfaceProvider } from '@/components/auth/LoginSurfaceProvider';

import { SiteHeader } from './SiteHeader';

/**
 * THE PUBLIC SITE'S HEADER — the sign-in page's obsidian bar, plus the one thing a shop window needs
 * that a sign-in page does not: a door.
 *
 * WHY THIS IS A WRAPPER AND NOT A BAR. The operator's request was «کل سایت را با تم دارک مثل صفحه
 * لاگین بازطراحی کن … بعد هدر کل سایت را مشابه صفحه لاگین کن». The bar itself therefore lives in ux-copy:allow verbatim operator quotation, not UI copy
 * `components/common/SiteHeader` and is rendered by the auth flow too, so the two surfaces cannot
 * drift apart by one edit. What this file adds is exactly the surface-specific part:
 *
 *  1. THE SIGN-IN DOOR, in the bar. It used to sit in the drawer too, until the operator asked the
 *     drawer's own «ورود» removed (see `HeaderAuth` below).
 *  2. THE CONTACT DOOR, which the old desktop cluster carried as a bare text link. It now lives in
 *     the drawer only: the bar is the sign-in bar's geometry (lockup + six entries + badge + CTA),
 *     and every width from `sm` to `xl` is already 566–660px of a 592–720px row. `/contact` stays
 *     reachable from the drawer, from the footer, from the hero and from every closing band on the
 *     site, so nothing was removed from the site — one entry left a crowded row.
 *  3. THE PROVIDER. The badge is live: it is the platform's own sentence, streamed while the page is
 *     open (`lib/login-surface-api`), so it needs `LoginSurfaceProvider`. The auth pages mount that
 *     provider themselves and never render THIS component, and the marketing pages have nothing else
 *     that wraps the header — so mounting it here is one bootstrap read per public page, never two.
 */

/**
 * Sign-in state, in the shop window.
 *
 * `variant` exists because the same fact has two right shapes: a quiet inline link beside the
 * badge on the desktop bar, and a full-width row inside the mobile drawer, where the drawer's other
 * actions are full width and a hairline link under a primary pill is the one element a thumb misses.
 *
 * The drawer's own copy was removed on the operator's later request («ورود را که مشخص کردم حذف
 * کن»); the bar copy stays.
 */
function HeaderAuth({ variant = 'inline' }: { variant?: 'inline' | 'block' }) {
  const { user, isAuthenticated, isLoading, logout } = useAuth();

  if (isLoading) {
    return <span className="text-sm text-slate-500">...</span>;
  }

  if (isAuthenticated && user) {
    return (
      <div
        className={cn('flex items-center gap-2', variant === 'block' && 'w-full justify-between')}
      >
        <Link
          href="/home"
          title={user.email}
          className={cn(
            'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-blue-400/30 bg-blue-500/15 px-4 py-2 text-sm font-semibold text-blue-100 shadow-sm transition-all hover:border-blue-400/60 hover:bg-blue-500/25 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950',
            variant === 'block' && 'flex-1'
          )}
        >
          <LayoutDashboard className="h-4 w-4" aria-hidden="true" />
          پیشخوان
        </Link>
        <button
          type="button"
          onClick={() => {
            logout().catch(() => undefined);
          }}
          className="whitespace-nowrap rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white"
        >
          خروج
        </button>
      </div>
    );
  }

  return (
    <Link
      href={SITE_ROUTES.login}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-xl border border-blue-400/30 bg-blue-500/15 px-4 py-2 text-sm font-semibold text-blue-100 shadow-sm transition-all hover:border-blue-400/60 hover:bg-blue-500/25 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950',
        variant === 'block' &&
          'flex w-full items-center justify-center rounded-xl border border-slate-700 bg-slate-800/40 px-4 py-2 hover:border-slate-500 hover:text-white'
      )}
    >
      ورود
    </Link>
  );
}

/** The contact door, in the drawer — a route, so it is a link, not a button. */
function ContactDoor() {
  return (
    <Link
      href={SITE_ROUTES.contact}
      className="flex w-full items-center justify-center rounded-xl border border-slate-700/70 px-4 py-2 text-sm font-medium text-slate-300 transition-colors hover:border-slate-500 hover:text-white"
    >
      تماس
    </Link>
  );
}

export function Header() {
  return (
    <LoginSurfaceProvider>
      <SiteHeader
        extraActions={<HeaderAuth />}
        drawerExtraActions={
          <>
            <ContactDoor />
          </>
        }
      />
    </LoginSurfaceProvider>
  );
}
