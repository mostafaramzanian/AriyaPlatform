'use client';

import * as React from 'react';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import Link from 'next/link';
import { ChevronDown, LifeBuoy, LogOut, Menu, Recycle, Settings, UserCircle } from 'lucide-react';
import { cn, getInitials } from '@/lib/utils';
import { useRealtimeStatus } from '@/components/providers/RealtimeProvider';
import { CoreNotificationBell } from './CoreNotificationBell';
import { CoreGlobalSearch } from './CoreGlobalSearch';
import { ThemeToggle } from './ThemeToggle';

/**
 * Phase 49B: Core header — global search and user menu.
 * ui-redesign: the header no longer repeats the page title (each view owns its
 * own h1); the global search occupies the start slot instead.
 * Phase 48C: converged with the approved reference — 72px frosted bar, avatar
 * chip with identity block, and the light/dark switch.
 * Phase 49E: the notification bell (unread badge + panel) sits beside the theme
 * switch. It owns its own data and failure handling, so a failed unread-count
 * read can never break this header.
 * Phase 49J: the global search box sits before the bell — first in the actions
 * cluster because it is the only one that is an input rather than an icon, and it
 * needs the horizontal room. Like the bell it owns its own data and failure
 * handling, so a failed search can never break this header.
 * Phase 7.24 / B-724-3 (F-724-15): the liveness of the realtime transport is surfaced
 * here, where the user already looks for platform state. It READS the existing
 * RealtimeProvider context — no second socket, no second state machine, no transport
 * change — and stays silent while there is nothing true to report.
 *
 * Still no second auth mechanism. The user menu is a lightweight disclosure so no
 * new dependency is added. The brand block lives in the sidebar rail, matching the
 * reference, so it is not duplicated here.
 */

/**
 * One entry per reportable transport state. The copy is deliberately LOW-STAKES: a closed
 * socket is a state this app recovers from on its own (backoff reconnect, then a resync),
 * not an error the user has to act on, so nothing here uses the destructive palette and
 * nothing interrupts — no banner, no toast, no bell.
 */
const REALTIME_STATUS_VIEW = {
  connecting: {
    label: 'در حال اتصال زنده',
    dot: 'bg-warning animate-pulse',
    title: 'اتصال زنده در حال برقراری است؛ داده‌ها پس از برقراری به‌روز می‌شوند.',
  },
  open: {
    label: 'اتصال زنده',
    dot: 'bg-success',
    title: 'اتصال زنده برقرار است؛ به‌روزرسانی‌ها خودکار می‌رسند.',
  },
  closed: {
    label: 'اتصال زنده قطع',
    dot: 'bg-muted-foreground',
    title: 'اتصال زنده قطع است؛ خودکار تلاش می‌شود و داده‌ها با باز‌خوانی به‌روز می‌شوند.',
  },
} as const;

/**
 * Phase 7.24 / B-724-3 (F-724-15): a dot and one word for the transport's state.
 *
 * The status itself is the EXISTING `useRealtimeStatus` value — this only renders it, so
 * the header can never disagree with the provider, and the dot is `aria-hidden` because
 * the adjacent text already carries the meaning. `idle` is not a state to show: it means
 * no session holds a socket, and a badge claiming a connection that was never attempted
 * would be worse than an empty slot.
 */
function CoreRealtimeStatus() {
  const status = useRealtimeStatus();

  if (status === 'idle') return null;

  const view = REALTIME_STATUS_VIEW[status];

  return (
    <span
      role="status"
      title={view.title}
      data-testid="core-realtime-status"
      data-status={status}
      className="hidden items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] text-muted-foreground sm:inline-flex"
    >
      <span aria-hidden="true" className={cn('h-1.5 w-1.5 shrink-0 rounded-full', view.dot)} />
      {view.label}
    </span>
  );
}

interface CoreHeaderProps {
  email?: string | null;
  onLogout: () => void;
  onOpenMobileNav: () => void;
}

export function CoreHeader({ email, onLogout, onOpenMobileNav }: CoreHeaderProps) {
  const [menuOpen, setMenuOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!menuOpen) return;

    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const initials = email ? getInitials(email.replace(/[@._-]+/g, ' ')) : '؟';

  return (
    <header className="glass sticky top-0 z-40 w-full border-b border-border">
      {/*
        Phase 49K: `h-core-header` resolves to `--core-header-h`, which the
        stylesheet re-declares under `:root[data-density='compact']`. The
        COMFORTABLE value is the 4.5rem/72px the 48C reference specifies, so the
        default bar is byte-for-byte the same height it was before density existed.
      */}
      <div className="flex h-core-header items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="نمایش منو"
            /*
             * `shrink-0` is a touch-target guarantee, not a layout preference. `h-10 w-10`
             * is a rem box, so at a 140% text scale it grows to 56px — but as a shrinkable
             * flex item next to the title it was squeezed to 28px WIDE while staying 56px
             * tall, i.e. exactly the large-text, narrow-screen combination that needs the
             * target most made it fail WCAG 2.5.8. The title beside it carries
             * `min-w-0 truncate`, so it is the element that should absorb the squeeze.
             */
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>

          {/*
           * ui-redesign: the header no longer repeats the page title — every view
           * already opens with its own h1, so the bar was duplicating it on every
           * screen. The global search takes the start slot instead: it is the one
           * header control that is an input, and it gets the horizontal room the
           * title used to occupy.
           */}
          <CoreGlobalSearch />
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <CoreRealtimeStatus />

          <CoreNotificationBell />

          <ThemeToggle />

          <span className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden="true" />

          <div className="relative" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((open) => !open)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className={cn(
                'flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-sm text-foreground transition',
                'hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
              )}
            >
              <span
                aria-hidden="true"
                className="gradient-primary grid h-9 w-9 shrink-0 place-items-center rounded-xl text-xs font-bold text-primary-foreground"
              >
                {initials}
              </span>
              <span className="hidden max-w-[180px] truncate leading-tight sm:block">
                {email ?? 'کاربر'}
              </span>
              <ChevronDown
                className={cn(
                  'hidden h-4 w-4 text-muted-foreground transition-transform duration-200 sm:block',
                  menuOpen && 'rotate-180'
                )}
                aria-hidden="true"
              />
            </button>

            <DropdownPanel
              open={menuOpen}
              role="menu"
              aria-label="منوی کاربر"
              className="absolute end-0 mt-2 w-60 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-elevated"
            >
              {email && (
                <div className="truncate border-b border-border px-4 py-3 text-xs text-muted-foreground">
                  {email}
                </div>
              )}
              <Link
                href="/home/profile"
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-4 py-3 text-sm transition hover:bg-secondary hover:text-foreground"
              >
                <UserCircle className="h-4 w-4" aria-hidden="true" />
                حساب من
              </Link>
              {/*
                  Phase 49C-1: entry point to the settings destination. The appearance and
                  accessibility controls MOVED OUT of the account page, which is now a pure
                  account surface; this existing disclosure is the only shell entry they
                  need. The gear icon matches the menu's existing icon pattern and the item
                  reuses the same navigation primitive as the link above — no new menu
                  machinery, no second dropdown, no redesign of this menu.
                */}
              <Link
                href="/home/settings"
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-4 py-3 text-sm transition hover:bg-secondary hover:text-foreground"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
                تنظیمات
              </Link>
              {/*
                  Phase 49C-5 (CORRECTED): the support destination belongs to the
                  personal/service access actions in THIS user menu — between the
                  settings entry above and the logout separator below — NOT inside
                  the platform Settings Center. The life-buoy icon matches the
                  menu's existing icon pattern, the item reuses the same navigation
                  primitive as its siblings (no new menu machinery), and the direct
                  route /home/support remains the ONLY support destination, so the
                  server-side authorization of that route is untouched.
                */}
              <Link
                href="/home/support"
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-4 py-3 text-sm transition hover:bg-secondary hover:text-foreground"
              >
                <LifeBuoy className="h-4 w-4" aria-hidden="true" />
                پشتیبانی
              </Link>
              <Link
                href="/home/trash"
                role="menuitem"
                onClick={() => setMenuOpen(false)}
                className="flex items-center gap-2 px-4 py-3 text-sm transition hover:bg-secondary hover:text-foreground"
              >
                <Recycle className="h-4 w-4" aria-hidden="true" />
                سطل بازیافت
              </Link>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onLogout();
                }}
                className="flex w-full items-center gap-2 border-t border-border px-4 py-3 text-sm text-destructive transition hover:bg-destructive/10"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                خروج
              </button>
            </DropdownPanel>
          </div>
        </div>
      </div>
    </header>
  );
}
