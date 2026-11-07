'use client';

import * as React from 'react';
import { Bell, CalendarClock, Megaphone } from 'lucide-react';

import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';

import { hasLocalSession } from '@/lib/core-http';
import { toPersianDigits } from '@/lib/calendar-api';
import { getAnnouncementsUnreadCount } from '@/lib/announcements-api';

import { CoreWidgetCard } from './CoreWidgetCard';
import { WIDGET_LABELS, isWideWidget } from './core-widgets';
import { AnnouncementsBody } from './CoreAnnouncements';
import { RemindersBody } from './CoreDashboardWidgets';
import type { CoreWidgetContext } from './CoreDashboardWidgets';
import { cn } from '@/lib/utils';

/**
 * «اطلاعیه‌ها و یادآور‌ها» — the side card beside «کارتابل هوشمند», two lazy
 * tabs over two DIFFERENT contracts:
 *
 *  - «اطلاعیه‌ها» → `AnnouncementList` / `GET /announcements` (audience scoping,
 *    read state and attachments enforced server-side);
 *  - «یادآور‌ها» → `GET /calendar/reminders/upcoming` — calendar `Reminder`
 *    rows, NOT notifications. A delivered reminder's notification lives in the
 *    kartable; this tab shows upcoming schedule rows only.
 *
 * THE PERSONAL-NOTIFICATIONS TAB IS GONE, DELIBERATELY. It and the kartable's
 * «اعلان‌ها» filter read the SAME `Notification` rows twice on one screen —
 * `GET /notifications` here and `GET /home/inbox`'s NOTIFICATION source in
 * «کارتابل هوشمند». The kartable is the single home for personal
 * notifications; the bell and `/home/notifications` keep history and
 * mark-as-read exactly as before.
 *
 * ONE NUMBER PER FACT (B-724-1 / F-724-19 / D-722-2). The announcements chip
 * reads `GET /announcements/unread-count` — the caller-scoped aggregate, never
 * a count derived from the few rows the body happens to load. The reminders
 * tab carries no chip: the upcoming count exists only once that body has
 * loaded, and an empty chip would pretend a measurement it has not made.
 */
type CommTab = 'announcements' | 'reminders';
const COMM_TABS: Array<{
  id: CommTab; label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'announcements', label: 'اطلاعیه‌ها', icon: Megaphone },
  { id: 'reminders', label: 'یادآور‌ها', icon: CalendarClock },
];

/**
 * Refresh cadence for the unread chip: the bell interval, mirrored so the two
 * surfaces can never disagree about how stale "unread" may be.
 */
const UNREAD_REFRESH_MS = 60_000;

export function CommunicationsCenterWidget({ context }: { context: CoreWidgetContext }) {
  const [tab, setTab] = React.useState<CommTab>('announcements');
  // Live unread chip: the caller-scoped AGGREGATE fetched here, never a count
  // reported UP from the body — the rows the body loads are not a count.
  const [announcementsUnread, setAnnouncementsUnread] = React.useState<number | null>(null);
  // The dashboard's OWN no-session rule, applied here: `CoreHomeMetrics` issues no read
  // while the app has no authenticated caller, so a card beside it must not either.
  const { isAuthenticated } = useAuth();
  // An announcement.published frame re-arms the read below through this version dep.
  const announcementsVersion = useRealtimeVersion('announcements');

  const refreshAnnouncementsUnread = React.useCallback(() => {
    if (!isAuthenticated || !hasLocalSession()) {
      // No session: a guaranteed 401 is noise, so settle to zero (no chip), asynchronously.
      return Promise.resolve().then(() => setAnnouncementsUnread(0));
    }
    return getAnnouncementsUnreadCount()
      .then((result) => setAnnouncementsUnread(Math.max(0, result?.count ?? 0)))
      // A failed count never breaks the card: the chip settles to zero rather
      // than showing a stale number.
      .catch(() => setAnnouncementsUnread(0));
  }, [isAuthenticated]);

  React.useEffect(() => {
    void refreshAnnouncementsUnread();
    const handle = setInterval(() => {
      void refreshAnnouncementsUnread();
    }, UNREAD_REFRESH_MS);
    return () => clearInterval(handle);
  }, [refreshAnnouncementsUnread, announcementsVersion]);

  return (
    <CoreWidgetCard
      id="communications-center"
      title={WIDGET_LABELS['communications-center']}
      subtitle="اطلاعیه‌های منتشر‌شده برای شما و یادآور‌های پیش رو"
      icon={Bell}
      wide={isWideWidget('communications-center')}
    >
      <div role="tablist" aria-label="بخش‌های اطلاعیه‌ها و یادآور‌ها" className="mb-4 grid grid-cols-2 gap-1.5 rounded-xl border border-border bg-muted/40 p-1">
        {COMM_TABS.map((t) => {
          const TabIcon = t.icon;
          // The announcements chip keeps the BELL rule: the aggregate renders
          // its own Persian digits, zero means no chip, and an unknown count
          // renders nothing rather than claiming a measurement it has not made.
          const chip =
            t.id === 'announcements' && typeof announcementsUnread === 'number' && announcementsUnread > 0
              ? toPersianDigits(announcementsUnread)
              : '';
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls={`comm-panel-${t.id}`}
              id={`comm-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs transition sm:text-sm',
                tab === t.id ? 'bg-primary font-semibold text-primary-foreground shadow' : 'font-medium text-muted-foreground hover:text-foreground',
              )}
            >
              <TabIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.label}</span>
              {chip !== '' && (
                <span
                  data-testid={`comm-chip-${t.id}`}
                  aria-hidden="true"
                  className={cn(
                    'grid h-4 min-w-4 place-items-center rounded-full px-1 font-mono text-[10px]',
                    tab === t.id ? 'bg-white/20 text-primary-foreground' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {chip}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`comm-panel-${tab}`} aria-labelledby={`comm-tab-${tab}`}>
        {tab === 'announcements' && <AnnouncementsBody context={context} />}
        {tab === 'reminders' && <RemindersBody />}
      </div>
    </CoreWidgetCard>
  );
}
