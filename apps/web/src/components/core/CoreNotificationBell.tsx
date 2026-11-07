'use client';

import * as React from 'react';
import { DropdownPanel } from '@/components/ui/dropdown-panel';
import Link from 'next/link';
import { Bell, Check, CheckCheck, ChevronLeft, Clock, Settings } from 'lucide-react';
import {
  NOTIFICATION_DEFAULT_STYLE,
  NOTIFICATION_SOURCE_LABELS,
  NOTIFICATION_SOURCE_STYLE,
  notificationHref,
} from './notification-source';

import { CoreApiError, hasLocalSession } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  formatNotificationTime,
  formatUnreadBadge,
  getUnreadCount,
  isUnread,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationItem,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';
import { CoreEmpty, CoreError, CoreLoading } from './CoreStates';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';

/**
 * Phase 49E: header notification bell + unread badge + panel.
 *
 * Reads `GET /notifications/unread-count` for the badge and lazily loads the
 * first page of `GET /notifications` only when the panel is opened, so the
 * header never pulls a list it might not display.
 *
 * Failure policy: a failed unread-count read must NEVER break the header. The
 * count silently falls back to zero (no badge, no error surface) — the bell stays
 * usable and the error is only ever shown inside the opened panel, where the user
 * actually asked for the data.
 *
 * All content is rendered as text. There is no `dangerouslySetInnerHTML`
 * anywhere: notification titles/bodies are plain text by contract (the backend
 * rejects markup) and are treated as untrusted here regardless.
 */

/** Small page for the panel; the full list lives at /home/notifications. */
const PANEL_PAGE_SIZE = 8;

/**
 * Panel tabs → real `sourceType` predicates. "تیکت و وظایف" is a
 * comma-separated producer list (the API accepts a list); "سامانه‌ای" selects
 * source-less system notifications via the `none` pseudo value.
 */
type PanelTab = 'all' | 'reminders' | 'tickets' | 'system';
const PANEL_TABS: Array<{ value: PanelTab; label: string; sourceType?: string }> = [
  { value: 'all', label: 'همه' },
  { value: 'reminders', label: 'یادآوری‌ها', sourceType: 'calendar.reminder' },
  {
    value: 'tickets',
    label: 'تیکت و وظایف',
    sourceType: 'ticket,check-request,hr.leave,leave,hr.mission,mission',
  },
  { value: 'system', label: 'سامانه‌ای', sourceType: 'none' },
];

/** Badge refresh cadence while the panel is closed. */
const POLL_INTERVAL_MS = 60_000;

export function CoreNotificationBell() {
  const [open, setOpen] = React.useState(false);
  const [unreadCount, setUnreadCount] = React.useState(0);
  /**
   * The count the user last SAW by opening the panel. The bell shakes while
   * `unreadCount > seenCount` — a NEW notification re-arms the shake, opening
   * the panel silences it until the next one arrives.
   */
  const [seenCount, setSeenCount] = React.useState(0);

  const [items, setItems] = React.useState<NotificationItem[]>([]);
  const [tab, setTab] = React.useState<PanelTab>('all');
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [hasMore, setHasMore] = React.useState(false);
  const [isMutating, setIsMutating] = React.useState(false);
  // Re-arms loading/cleared in the panel-open handler and the retry button
  // (same commit as the token bump), so the panel effect needs no in-effect
  // setter resets.
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  const panelRef = React.useRef<HTMLDivElement>(null);

  /**
   * Badge refresh. Deliberately swallows every error: an unreachable or
   * unauthorized count endpoint leaves the header intact with no badge.
   *
   * Promise form (no `try/catch`): the setters live only in settle callbacks,
   * so calling this from the mount/poll effect holds no synchronously
   * reachable setState (`react-hooks/set-state-in-effect` — a `catch` block
   * can run synchronously if the call throws).
   */
  const refreshCount = React.useCallback(() => {
    if (!hasLocalSession()) return Promise.resolve();
    return getUnreadCount()
      .then((result) => {
        setUnreadCount(Math.max(0, result?.count ?? 0));
      })
      .catch(() => {
        setUnreadCount(0);
      });
  }, []);

  const realtimeVersion = useRealtimeVersion('notifications');

  React.useEffect(() => {
    void refreshCount();

    const handle = setInterval(() => {
      void refreshCount();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(handle);
  }, [refreshCount, realtimeVersion]);

  // The list is fetched only while the panel is open. Arming happens in the
  // open handler below (same commit), so this effect only settles.
  //
  // Phase 7.16.3: `realtimeVersion` is a dependency too, so a
  // `notification.created` frame re-reads the list of an ALREADY-OPEN panel and
  // swaps the rows in place. The frame-driven re-run deliberately does NOT
  // re-arm `isLoading`: that would flash a spinner over rows the user is
  // reading, and re-arming from an effect body is what
  // `react-hooks/set-state-in-effect` forbids. The settle callback below swaps
  // the rows when the authorized read lands.
  React.useEffect(() => {
    if (!open) return;

    let cancelled = false;

    const sourceType = PANEL_TABS.find((t) => t.value === tab)?.sourceType;
    listNotifications({
      limit: PANEL_PAGE_SIZE,
      // The bell panel is the UNREAD inbox: read rows belong to the full
      // Notification Center, never to this dropdown.
      state: 'unread',
      ...(sourceType ? { sourceType } : {}),
    })
      .then((result) => {
        if (cancelled) return;
        setItems(result.items ?? []);
        setHasMore(Boolean(result.hasMore));
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setHasMore(false);
        setError(
          err instanceof CoreApiError || err instanceof Error
            ? err.message
            : 'دریافت اعلان‌ها با خطا مواجه شد.'
        );
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, tab, reloadToken, realtimeVersion]);

  // Outside click / Escape close, matching the user menu behaviour.
  React.useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleMarkRead = async (id: string) => {
    setIsMutating(true);
    try {
      await markNotificationRead(id);
      // Unread-only panel: a read row leaves the list immediately.
      setItems((prev) => prev.filter((item) => item.id !== id));
      await refreshCount();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'ثبت خوانده‌شدن اعلان با خطا مواجه شد.');
    } finally {
      setIsMutating(false);
    }
  };

  const handleMarkAllRead = async () => {
    setIsMutating(true);
    try {
      await markAllNotificationsRead();
      // Everything is read now — the unread-only panel empties and no further
      // page exists until the next fetch.
      setItems([]);
      setHasMore(false);
      await refreshCount();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'ثبت خوانده‌شدن اعلان‌ها با خطا مواجه شد.');
    } finally {
      setIsMutating(false);
    }
  };

  const badge = formatUnreadBadge(unreadCount);
  const hasUnreadInPanel = items.some(isUnread);

  return (
    <div className="relative" ref={panelRef}>
      <button
        type="button"
        onClick={() => {
          // Opening re-arms the panel fetch in the same commit (the removed
          // in-effect setters used to arm one render later); closing needs no
          // arm — the effect early-returns.
          if (!open) {
            setIsLoading(true);
            setError(null);
            setSeenCount(unreadCount);
          }
          setOpen((value) => !value);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={
          unreadCount > 0 ? `اعلان‌های شخصی، ${unreadCount} اعلان خوانده‌نشده` : 'اعلان‌های شخصی'
        }
        data-testid="notification-bell"
        className="relative flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Bell
          className={cn('h-5 w-5', unreadCount > seenCount && !open && 'animate-bell-shake')}
          aria-hidden="true"
        />
        {badge && (
          <span
            data-testid="notification-badge"
            className="absolute -top-0.5 end-0.5 min-w-[18px] rounded-full bg-destructive px-1 text-[10px] font-bold leading-[18px] text-destructive-foreground"
          >
            {badge}
          </span>
        )}
      </button>

      <DropdownPanel
        open={open}
        role="dialog"
        aria-label="اعلان‌های شخصی"
        data-testid="notification-panel"
        className="fixed inset-x-3 top-16 z-50 overflow-hidden rounded-2xl border border-border bg-popover/95 text-popover-foreground shadow-elevated backdrop-blur-2xl sm:absolute sm:inset-x-auto sm:end-0 sm:top-auto sm:mt-2 sm:w-[470px] sm:max-w-[490px]"
      >
        {/* Top decorative accent bar (Stitch reference) */}
        <div className="h-1 w-full rounded-t-2xl bg-gradient-to-l from-blue-600 via-blue-500 to-indigo-500" />

        {/* Header: title + unread chip + actions */}
        <div className="border-b border-border/80 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-bold tracking-wide text-foreground">اعلان‌های شخصی</h2>
              {unreadCount > 0 && (
                <span className="inline-flex items-center rounded-full border border-primary/30 bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary">
                  {unreadCount.toLocaleString('fa-IR')} خوانده‌نشده
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                disabled={isMutating || !hasUnreadInPanel}
                title="علامت‌گذاری همه به عنوان خوانده‌شده"
                data-testid="notification-mark-all"
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/15 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <CheckCheck className="h-4 w-4" aria-hidden="true" />
                <span>خواندن همه</span>
              </button>
              <Link
                href="/home/notifications"
                onClick={() => setOpen(false)}
                aria-label="تنظیمات اعلان"
                className="rounded-lg p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </div>
          {/* Filter tabs — real sourceType predicates */}
          <div
            className="no-scrollbar mt-3.5 flex items-center gap-1.5 overflow-x-auto pt-1"
            role="group"
            aria-label="فیلتر نوع اعلان"
          >
            {PANEL_TABS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setTab(option.value)}
                aria-pressed={tab === option.value}
                className={cn(
                  'whitespace-nowrap rounded-lg px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  tab === option.value
                    ? 'bg-primary font-semibold text-primary-foreground shadow-sm'
                    : 'font-medium text-muted-foreground hover:bg-secondary hover:text-foreground'
                )}
              >
                {option.label}
                {option.value === 'all' && unreadCount > 0 && (
                  <span className="font-mono"> ({unreadCount.toLocaleString('fa-IR')})</span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Items */}
        <div className="max-h-[460px] divide-y divide-border/60 overflow-y-auto">
          {isLoading && (
            <div className="px-4 py-4">
              <CoreLoading label="در حال بار‌گذاری اعلان‌ها..." lines={3} />
            </div>
          )}

          {!isLoading && error && (
            <div className="px-4 py-4">
              <CoreError message={error} onRetry={reload} />
            </div>
          )}

          {!isLoading && !error && items.length === 0 && (
            <div className="px-4 py-4">
              <CoreEmpty message="اعلان خوانده‌نشده‌ای وجود ندارد." />
            </div>
          )}

          {!isLoading &&
            !error &&
            items.map((item) => {
              const unread = isUnread(item);
              const style =
                (item.sourceType && NOTIFICATION_SOURCE_STYLE[item.sourceType]) ||
                NOTIFICATION_DEFAULT_STYLE;
              const href = notificationHref(item);
              const sourceLabel = item.sourceType
                ? NOTIFICATION_SOURCE_LABELS[item.sourceType]
                : null;
              return (
                <article
                  key={item.id}
                  data-testid="notification-item"
                  data-unread={unread ? 'true' : 'false'}
                  className={cn(
                    'group relative p-4 transition-all duration-150 sm:px-5 sm:py-4',
                    unread && 'bg-primary/5'
                  )}
                >
                  {unread && (
                    <div className="absolute bottom-3 right-0 top-3 w-1 rounded-l bg-primary" />
                  )}
                  <div className="flex items-start gap-3.5">
                    <div
                      className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-all group-hover:scale-105',
                        style.tile
                      )}
                    >
                      <style.Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h3
                            className={cn(
                              'text-sm tracking-wide transition-colors group-hover:text-primary',
                              unread
                                ? 'font-bold text-foreground'
                                : 'font-medium text-foreground/80'
                            )}
                          >
                            {item.title}
                          </h3>
                          {unread && (
                            <span className="h-1.5 w-1.5 rounded-full bg-primary ring-2 ring-primary/30" />
                          )}
                        </div>
                        {unread && (
                          <button
                            type="button"
                            onClick={() => void handleMarkRead(item.id)}
                            disabled={isMutating}
                            title="علامت‌گذاری به عنوان خوانده‌شده"
                            aria-label={`خوانده شد: ${item.title}`}
                            className="p-1 text-muted-foreground transition-colors hover:text-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                          >
                            <Check className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                      <p className="line-clamp-2 text-xs font-normal leading-relaxed text-foreground/90">
                        {item.body}
                      </p>
                      <div className="mt-2.5 flex items-center justify-between text-[11px] text-muted-foreground">
                        <div className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{formatNotificationTime(item.createdAt)}</span>
                        </div>
                        {href ? (
                          <Link
                            href={href}
                            onClick={() => setOpen(false)}
                            className="text-[11px] font-medium text-primary/90 hover:underline"
                          >
                            مشاهده
                          </Link>
                        ) : sourceLabel ? (
                          <span className="rounded bg-secondary px-2 py-0.5 text-[11px] text-muted-foreground">
                            {sourceLabel}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
        </div>

        {/* Footer: sync status + CTA */}
        <footer className="flex flex-col items-center justify-between gap-2.5 rounded-b-2xl border-t border-border/80 bg-secondary/40 p-3.5 sm:flex-row">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span>همگام‌سازی لحظه‌ای سرور</span>
          </div>
          <Link
            href="/home/notifications"
            onClick={() => setOpen(false)}
            className="group inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary transition-all duration-150 hover:bg-primary/25 hover:text-foreground sm:w-auto"
          >
            <span>{hasMore ? 'مرکز اعلان‌ها و آرشیو کامل' : 'مرکز اعلان‌ها'}</span>
            <ChevronLeft
              className="h-3.5 w-3.5 transition-transform duration-150 group-hover:-translate-x-0.5"
              aria-hidden="true"
            />
          </Link>
        </footer>
      </DropdownPanel>
    </div>
  );
}
