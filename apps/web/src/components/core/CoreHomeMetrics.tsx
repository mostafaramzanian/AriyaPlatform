'use client';

import * as React from 'react';
import Link from 'next/link';
import { Bell, CalendarClock, Inbox, Mail, Megaphone } from 'lucide-react';

import { hasLocalSession } from '@/lib/core-http';
import { fetchInboxUnreadCount } from '@/lib/correspondence-api';
import { fetchHomeInbox } from '@/lib/home-inbox-api';
import { getUnreadCount } from '@/lib/notifications-api';
import { listAnnouncements } from '@/lib/announcements-api';
import { listUpcomingReminders, toPersianDigits } from '@/lib/calendar-api';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { cn } from '@/lib/utils';

/**
 * The Stitch hero strip: real, per-capability headline metrics for the home
 * page. EVERY number comes from a contract that already existed:
 *
 *  - نامه‌های خوانده‌نشده      → GET /correspondence/inbox/unread-count
 *  - نیازمند اقدام            → GET /home/inbox (pendingCount/unreadCount per source)
 *  - اعلان‌های خوانده‌نشده     → GET /notifications/unread-count
 *  - اطلاعیه‌های خوانده‌نشده   → GET /announcements (items' readAt on the first page)
 *  - یادآورهای پیش رو          → GET /calendar/reminders/upcoming
 *
 * NO FABRICATED KPIs. A source that fails, is forbidden, or returns nothing the
 * caller cannot act on simply renders NO TILE — the strip never invents a
 * figure, a trend, or a "＋۸ این هفته" that no endpoint computes.
 *
 * ONE effect resolves all five reads via `Promise.allSettled`, so a single
 * outage degrades to its tile only and the page still paints the rest. Both the
 * hero sentence and the tile strip consume the same resolved snapshot — the
 * page pays for each contract once, not once per consumer.
 */
export interface HomeOverview {
  /** null = the contract did not answer (failed, or no session). */
  unreadLetters: number | null;
  pendingActions: number | null;
  unreadNotifications: number | null;
  unreadAnnouncements: number | null;
  upcomingReminders: number | null;
  loading: boolean;
}

const EMPTY: Omit<HomeOverview, 'loading'> = {
  unreadLetters: null,
  pendingActions: null,
  unreadNotifications: null,
  unreadAnnouncements: null,
  upcomingReminders: null,
};

export function useHomeOverview(enabled: boolean): HomeOverview {
  const [state, setState] = React.useState<Omit<HomeOverview, 'loading'>>(EMPTY);
  const [loading, setLoading] = React.useState(enabled);
  // Any work-item frame re-arms the whole overview bundle once.
  const realtimeVersion = useRealtimeVersion('inbox');

  React.useEffect(() => {
    if (!enabled || !hasLocalSession()) {
      let cancelled = false;
      Promise.resolve().finally(() => {
        if (!cancelled) setLoading(false);
      });
      return () => {
        cancelled = true;
      };
    }

    let cancelled = false;
    // Same shape as the `!enabled` branch above, and for the same reason: the rule forbids a
    // SYNCHRONOUS setState in an effect body, so the flag is published one microtask later,
    // guarded by `cancelled`. Every read below is asynchronous, so it still lands first.
    void Promise.resolve().then(() => {
      if (!cancelled) setLoading(true);
    });

    Promise.allSettled([
      fetchInboxUnreadCount(),
      fetchHomeInbox(),
      getUnreadCount(),
      listAnnouncements(1, false),
      listUpcomingReminders(5),
    ]).then(([letters, inbox, notifications, announcements, reminders]) => {
      if (cancelled) return;
      setState({
        unreadLetters: letters.status === 'fulfilled' ? letters.value.count : null,
        pendingActions:
          inbox.status === 'fulfilled'
            ? inbox.value.sources
                .filter((s) => s.state !== 'FORBIDDEN')
                .reduce((sum, s) => sum + (s.pendingCount ?? s.unreadCount ?? 0), 0)
            : null,
        unreadNotifications:
          notifications.status === 'fulfilled' ? notifications.value.count : null,
        unreadAnnouncements:
          announcements.status === 'fulfilled'
            ? announcements.value.items.filter((a) => !a.readAt).length
            : null,
        upcomingReminders:
          reminders.status === 'fulfilled' ? reminders.value.items.length : null,
      });
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [enabled, realtimeVersion]);

  return { ...state, loading };
}

type Tone = 'primary' | 'amber' | 'sky' | 'teal' | 'emerald';

const TONE_CLASSES: Record<Tone, { icon: string; value: string; hover: string }> = {
  primary: {
    icon: 'bg-primary/10 border-primary/20 text-primary',
    value: 'text-foreground',
    hover: 'hover:border-primary/50',
  },
  amber: {
    icon: 'bg-amber-500/10 border-amber-500/20 text-amber-600 dark:text-amber-400',
    value: 'text-amber-600 dark:text-amber-400',
    hover: 'hover:border-amber-500/50',
  },
  sky: {
    icon: 'bg-sky-500/10 border-sky-500/20 text-sky-600 dark:text-sky-400',
    value: 'text-foreground',
    hover: 'hover:border-sky-500/50',
  },
  teal: {
    icon: 'bg-teal-500/10 border-teal-500/20 text-teal-600 dark:text-teal-400',
    value: 'text-foreground',
    hover: 'hover:border-teal-500/50',
  },
  emerald: {
    icon: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400',
    value: 'text-emerald-600 dark:text-emerald-400',
    hover: 'hover:border-emerald-500/50',
  },
};

interface MetricTile {
  key: keyof Omit<HomeOverview, 'loading'>;
  label: string;
  sublabel: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: Tone;
  /** The module that OWNS the metric — a tile is a doorway, never the workspace. */
  href: string;
}

const TILES: MetricTile[] = [
  {
    key: 'unreadLetters',
    label: 'نامه‌های خوانده‌نشده',
    sublabel: 'کارتابل مکاتبات',
    icon: Mail,
    tone: 'primary',
    href: '/admin/correspondence',
  },
  {
    key: 'pendingActions',
    label: 'نیازمند اقدام',
    sublabel: 'موارد باز کارتابل',
    icon: Inbox,
    tone: 'amber',
    href: '#action-center',
  },
  {
    key: 'unreadNotifications',
    label: 'اعلان‌های خوانده‌نشده',
    sublabel: 'اعلان‌های شخصی',
    icon: Bell,
    tone: 'sky',
    href: '/admin/notifications',
  },
  {
    key: 'unreadAnnouncements',
    label: 'اطلاعیه‌های خوانده‌نشده',
    sublabel: 'اطلاعیه‌های سازمانی',
    icon: Megaphone,
    tone: 'teal',
    href: '/admin/announcements',
  },
  {
    key: 'upcomingReminders',
    label: 'یادآورهای پیش رو',
    sublabel: 'برنامه‌های نزدیک',
    icon: CalendarClock,
    tone: 'emerald',
    href: '/admin/calendar',
  },
];

export function CoreHomeMetrics({ overview }: { overview: HomeOverview }) {
  if (overview.loading) {
    return (
      <section
        aria-busy="true"
        aria-label="شاخص‌های امروز"
        className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-5"
        data-testid="core-home-metrics"
      >
        {TILES.map((tile) => (
          <div
            key={tile.key}
            className="core-card h-[104px] animate-pulse rounded-2xl"
            aria-hidden="true"
          />
        ))}
      </section>
    );
  }

  const tiles = TILES.filter((tile) => overview[tile.key] !== null);
  if (tiles.length === 0) return null;

  return (
    <section
      aria-label="شاخص‌های امروز"
      className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-5"
      data-testid="core-home-metrics"
    >
      {tiles.map((tile) => {
        const tone = TONE_CLASSES[tile.tone];
        const Icon = tile.icon;
        return (
          <Link
            key={tile.key}
            href={tile.href}
            data-testid={`core-metric-${tile.key}`}
            className={cn(
              'core-card group flex flex-col justify-between rounded-2xl p-4 transition-all hover:-translate-y-0.5',
              tone.hover,
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted-foreground">{tile.label}</span>
              <span
                className={cn(
                  'grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-transform group-hover:scale-110',
                  tone.icon,
                )}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
            </div>
            <div className="mt-4">
              <div className={cn('text-2xl font-black', tone.value)}>
                {toPersianDigits(overview[tile.key] ?? 0)}
              </div>
              <div className="mt-1 text-[11px] font-medium text-muted-foreground">
                {tile.sublabel}
              </div>
            </div>
          </Link>
        );
      })}
    </section>
  );
}
