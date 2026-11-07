'use client';

import Link from 'next/link';
import * as React from 'react';
import {
  BadgeCheck,
  Bell,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Megaphone,
  Search,
  Settings,
} from 'lucide-react';
import {
  NOTIFICATION_DEFAULT_STYLE as DEFAULT_STYLE,
  NOTIFICATION_SOURCE_LABELS as SOURCE_LABELS,
  NOTIFICATION_SOURCE_STYLE as SOURCE_STYLE,
  notificationHref,
} from './notification-source';

import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  formatNotificationTime,
  getNotificationSummary,
  isUnread,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationItem,
  type NotificationState,
  type NotificationSummary,
} from '@/lib/notifications-api';
import { cn } from '@/lib/utils';
import { enablePush, disablePush, pushStatus } from '@/lib/web-push';
import { CoreEmpty, CoreError, CoreForbidden, CoreLoading } from './CoreStates';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';

/**
 * Phase 49E + Stitch redesign: full Notification Center page.
 *
 * Read + mark-read only over the caller's own notifications. There is no
 * recipient selector, no compose form and no delivery channel: the client cannot
 * author a notification, and no request from here carries a user or tenant
 * identifier — scope comes exclusively from the authenticated identity.
 *
 * KPI strip, text search, sort and per-page size are all served by real
 * endpoints (`/notifications/summary`, `q`, `order`, `limit`) — nothing on this
 * page is computed from fabricated client-side data.
 *
 * Pagination mirrors the repository convention used by the directory list: a
 * cursor stack over `{ items, hasMore }`, so the whole history is never loaded
 * client-side.
 *
 * Titles and bodies are rendered as text. No `dangerouslySetInnerHTML`.
 */

type StateFilter = 'all' | NotificationState;

const FILTERS: Array<{ value: StateFilter; label: string }> = [
  { value: 'all', label: 'همه' },
  { value: 'unread', label: 'خوانده‌نشده' },
  { value: 'read', label: 'خوانده‌شده' },
];

const PAGE_SIZES = [10, 20, 50] as const;

/** sourceTypes counted under the "تیکت‌ها و تأییدیه‌ها" KPI. */
const ACTION_SOURCES = [
  'ticket',
  'check-request',
  'leave',
  'hr.leave',
  'mission',
  'hr.mission',
  'purchase',
  'purchase-document',
];

const faNum = (n: number) => n.toLocaleString('fa-IR');

function KpiCard({
  tone,
  title,
  value,
  unit,
  sub,
  Icon,
}: {
  tone: 'blue' | 'amber' | 'emerald' | 'purple';
  title: string;
  value: number | null;
  unit: string;
  sub: string;
  Icon: React.ComponentType<{ className?: string }>;
}) {
  const tones = {
    blue: 'border-blue-500/30 text-blue-600 dark:text-blue-300',
    amber: 'border-amber-500/30 text-amber-600 dark:text-amber-300',
    emerald: 'border-emerald-500/30 text-emerald-600 dark:text-emerald-300',
    purple: 'border-purple-500/30 text-purple-600 dark:text-purple-300',
  } as const;
  const iconTones = {
    blue: 'bg-blue-500/15 text-blue-500 dark:text-blue-400',
    amber: 'bg-amber-500/15 text-amber-500 dark:text-amber-400',
    emerald: 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400',
    purple: 'bg-purple-500/15 text-purple-500 dark:text-purple-400',
  } as const;
  return (
    <div className={cn('core-card relative overflow-hidden rounded-2xl border p-4', tones[tone])}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold">{title}</span>
        <span className={cn('rounded-xl p-2', iconTones[tone])}>
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="font-mono text-2xl font-black text-foreground">
          {value === null ? '—' : faNum(value)}
        </span>
        <span className="text-xs font-medium">{unit}</span>
      </div>
      <div className="mt-2 text-[11px] text-muted-foreground">{sub}</div>
    </div>
  );
}

export function CoreNotificationsView() {
  const [filter, setFilter] = React.useState<StateFilter>('all');
  const [remindersOnly, setRemindersOnly] = React.useState(false);
  const [searchInput, setSearchInput] = React.useState('');
  const [q, setQ] = React.useState('');
  const [order, setOrder] = React.useState<'desc' | 'asc'>('desc');
  const [pageSize, setPageSize] = React.useState<number>(10);
  const [items, setItems] = React.useState<NotificationItem[]>([]);
  const [total, setTotal] = React.useState<number | null>(null);
  const [pushState, setPushState] = React.useState<{
    subscribed: boolean;
    supported: boolean;
    vapid: boolean;
    perm: string;
  } | null>(null);
  const [pushBusy, setPushBusy] = React.useState(false);
  const [summary, setSummary] = React.useState<NotificationSummary | null>(null);

  React.useEffect(() => {
    let on = true;
    pushStatus()
      .then((p) => {
        if (on)
          setPushState({
            subscribed: p.subscribed,
            supported: p.supported,
            vapid: p.vapidConfigured,
            perm: String(p.permission),
          });
      })
      .catch(() => {
        if (on) setPushState(null);
      });
    return () => {
      on = false;
    };
  }, []);

  const togglePush = async () => {
    setPushBusy(true);
    try {
      if (pushState?.subscribed) {
        await disablePush();
        setPushState((p) => (p ? { ...p, subscribed: false } : p));
      } else {
        const r = await enablePush();
        if (r.ok) setPushState((p) => (p ? { ...p, subscribed: true } : p));
      }
    } finally {
      setPushBusy(false);
    }
  };

  // Debounce the free-text filter so every keystroke does not hit the API.
  React.useEffect(() => {
    const handle = setTimeout(() => setQ(searchInput.trim()), 400);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const [hasMore, setHasMore] = React.useState(false);
  // Cursor stack: index i holds the cursor used to fetch page i (undefined = first page).
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  const [unreadCount, setUnreadCount] = React.useState<number | null>(null);
  const [isMutating, setIsMutating] = React.useState(false);
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  const currentCursor = cursors[cursors.length - 1];
  const sourceFilter = remindersOnly ? 'calendar.reminder' : '';

  // Any predicate change invalidates the cursor stack (a cursor from a
  // different predicate points into a different result set). Applied during
  // render against a serialized key — mount is a no-op.
  const queryKey = JSON.stringify([filter, sourceFilter, q, order, pageSize]);
  const [prevQueryKey, setPrevQueryKey] = React.useState(queryKey);
  if (prevQueryKey !== queryKey) {
    setPrevQueryKey(queryKey);
    setCursors([undefined]);
    setItems([]);
    setIsLoading(true);
    setError(null);
  }

  /**
   * Live invalidation. `notification.created`/`notification.read`/`read-all`
   * are published to THIS user alone and mapped to the `notifications` channel.
   * The frame is a HINT only — authoritative state is always re-read from the
   * API, so a frame can never render a row the caller may not read.
   */
  const realtimeVersion = useRealtimeVersion('notifications');

  const refreshSummary = React.useCallback(() => {
    return getNotificationSummary()
      .then((result) => {
        setSummary(result);
        setUnreadCount(Math.max(0, result?.unread ?? 0));
      })
      .catch(() => {
        setSummary(null);
        setUnreadCount(null);
      });
  }, []);

  React.useEffect(() => {
    void refreshSummary();
  }, [refreshSummary, reloadToken, realtimeVersion]);

  React.useEffect(() => {
    let cancelled = false;

    listNotifications({
      cursor: currentCursor,
      limit: pageSize,
      order,
      ...(filter === 'all' ? {} : { state: filter }),
      ...(sourceFilter ? { sourceType: sourceFilter } : {}),
      ...(q ? { q } : {}),
    })
      .then((result) => {
        if (cancelled) return;
        setItems(result.items ?? []);
        setHasMore(Boolean(result.hasMore));
        setTotal(typeof result.total === 'number' ? result.total : null);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setHasMore(false);
        setTotal(null);
        setError({
          message: err instanceof Error ? err.message : 'دریافت اعلان‌ها با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCursor, queryKey, reloadToken, realtimeVersion]);

  const handleMarkRead = async (id: string) => {
    setIsMutating(true);
    try {
      const result = await markNotificationRead(id);
      setItems((prev) =>
        filter === 'unread'
          ? prev.filter((item) => item.id !== id)
          : prev.map((item) => (item.id === id ? { ...item, readAt: result.readAt } : item))
      );
      await refreshSummary();
    } catch (err: unknown) {
      setError({
        message: err instanceof Error ? err.message : 'ثبت خوانده‌شدن اعلان با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    } finally {
      setIsMutating(false);
    }
  };

  const handleMarkAllRead = async () => {
    setIsMutating(true);
    try {
      await markAllNotificationsRead();
      setCursors([undefined]);
      reload();
    } catch (err: unknown) {
      setError({
        message: err instanceof Error ? err.message : 'ثبت خوانده‌شدن اعلان‌ها با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    } finally {
      setIsMutating(false);
    }
  };

  const goNext = () => {
    const last = items[items.length - 1];
    if (!hasMore || !last) return;
    setIsLoading(true);
    setError(null);
    setCursors((prev) => [...prev, last.id]);
  };

  const goPrevious = () => {
    if (cursors.length <= 1) return;
    setIsLoading(true);
    setError(null);
    setCursors((prev) => prev.slice(0, -1));
  };

  if (error?.status === 403) {
    return <CoreForbidden message="شما به مرکز اعلان‌ها دسترسی ندارید." />;
  }

  const hasUnreadOnPage = items.some(isUnread);
  const pageNumber = cursors.length;
  const pageFrom = items.length === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const pageTo = (pageNumber - 1) * pageSize + items.length;
  const actionUnread = ACTION_SOURCES.reduce(
    (sum, key) => sum + (summary?.bySourceUnread[key] ?? 0),
    0
  );
  const reminderUnread =
    (summary?.bySourceUnread['calendar.reminder'] ?? 0) +
    (summary?.bySourceUnread['reminder'] ?? 0);
  const filterCounts: Record<StateFilter, number | null> = {
    all: summary?.total ?? null,
    unread: summary?.unread ?? null,
    read: summary?.read ?? null,
  };
  const stateLabel =
    filter === 'unread' ? 'اعلان خوانده‌نشده' : filter === 'read' ? 'اعلان خوانده‌شده' : 'اعلان';

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <nav aria-label="راهنما" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Link href="/home" className="transition hover:text-primary">
          میز کار سازمانی آریا
        </Link>
        <ChevronLeft className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
        <span className="transition hover:text-primary">ارتباطات و رویدادها</span>
        <ChevronLeft className="h-3.5 w-3.5 opacity-50" aria-hidden="true" />
        <span className="font-medium text-foreground">مرکز اعلان‌ها</span>
      </nav>

      {/* Title + actions */}
      <header className="flex flex-col justify-between gap-4 border-b border-border/70 pb-5 md:flex-row md:items-center">
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
              مرکز اعلان‌ها
            </h1>
            <span className="rounded-full border border-primary/30 bg-primary/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-primary">
              نسخه ۷.۲۰D
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            اعلان‌های شخصی شما —{' '}
            <strong className="font-medium text-primary">
              {unreadCount === null ? '…' : `${faNum(unreadCount)} خوانده‌نشده`}
            </strong>{' '}
            از مجموع {summary ? faNum(summary.total) : '…'} اعلان دریافتی اخیر
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleMarkAllRead()}
            disabled={isMutating || isLoading || !hasUnreadOnPage}
            title="علامت‌گذاری تمامی اعلان‌ها به عنوان مطالعه‌شده"
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground shadow-sm transition hover:bg-secondary hover:text-foreground active:scale-95 disabled:pointer-events-none disabled:opacity-50 sm:text-sm"
            data-testid="notifications-mark-all"
          >
            <CheckCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>خواندن همه</span>
          </button>
          {pushState?.supported && (
            <button
              type="button"
              onClick={() => void togglePush()}
              disabled={pushBusy || !pushState.vapid}
              title={
                pushState.vapid
                  ? 'تنظیمات دریافت اعلان تحت وب'
                  : 'کلید VAPID در این محیط تنظیم نشده'
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-medium text-foreground shadow-sm transition hover:bg-secondary disabled:opacity-50 sm:text-sm"
              data-testid="notifications-push-toggle"
            >
              <Settings className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span className="hidden sm:inline">
                {pushState.subscribed ? 'غیرفعال‌سازی اعلان تحت وب' : 'تنظیمات دریافت'}
              </span>
            </button>
          )}
        </div>
      </header>

      {/* KPI strip — all figures from GET /notifications/summary */}
      <section
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        data-testid="notifications-kpis"
      >
        <KpiCard
          tone="blue"
          title="اعلان‌های جدید و اقدام‌لازم"
          value={summary?.unread ?? null}
          unit="مورد خوانده‌نشده"
          sub={`شامل ${faNum(reminderUnread)} یادآور و ${faNum(actionUnread)} مورد منتظر اقدام`}
          Icon={Bell}
        />
        <KpiCard
          tone="amber"
          title="یادآورهای فعال و زمان‌دار"
          value={summary?.remindersActive ?? null}
          unit="یادآور فعال"
          sub={
            summary?.nextReminderAt
              ? `سررسید بعدی: ${formatNotificationTime(summary.nextReminderAt)}`
              : 'سررسیدی ثبت نشده'
          }
          Icon={Clock}
        />
        <KpiCard
          tone="emerald"
          title="تیکت‌ها و تأییدیه‌ها"
          value={summary ? actionUnread : null}
          unit="مورد منتظر اقدام"
          sub="اعلان‌های پشتیبانی و درخواست‌های جاری"
          Icon={BadgeCheck}
        />
        <KpiCard
          tone="purple"
          title="گزارش رویداد پلتفرم"
          value={summary?.systemUnread ?? null}
          unit="اعلان سامانه"
          sub={
            summary?.latestAt
              ? `آخرین دریافت: ${formatNotificationTime(summary.latestAt)}`
              : 'رویدادی ثبت نشده'
          }
          Icon={Megaphone}
        />
      </section>

      {/* Filter + search bar */}
      <section className="core-card flex flex-col justify-between gap-4 rounded-2xl border border-border p-3 sm:p-4 lg:flex-row lg:items-center">
        <div
          className="flex flex-wrap items-center rounded-xl border border-border bg-secondary/40 p-1"
          role="group"
          aria-label="فیلتر وضعیت اعلان"
          data-testid="notifications-filters"
        >
          {FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setFilter(option.value)}
              aria-pressed={filter === option.value}
              className={cn(
                'rounded-lg px-4 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                filter === option.value
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {option.label}{' '}
              {filterCounts[option.value] !== null && (
                <span className="font-mono text-[11px] opacity-75">
                  ({faNum(filterCounts[option.value]!)})
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRemindersOnly((v) => !v)}
            aria-pressed={remindersOnly}
            className={cn(
              'hidden rounded-lg px-3.5 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex',
              remindersOnly
                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            فقط یادآوری‌ها
          </button>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search
              className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="فیلتر بر اساس کد یا متن..."
              aria-label="فیلتر بر اساس کد یا متن"
              className="w-full rounded-xl border border-border bg-card px-3 py-2 pr-9 text-xs text-foreground transition placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
          <label className="flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
            <span>مرتب‌سازی:</span>
            <select
              value={order}
              onChange={(e) => setOrder(e.target.value as 'asc' | 'desc')}
              aria-label="مرتب‌سازی اعلان‌ها"
              className="bg-transparent font-medium text-foreground focus:outline-none"
              data-testid="notifications-sort"
            >
              <option value="desc">جدیدترین‌ها</option>
              <option value="asc">قدیمی‌ترین‌ها</option>
            </select>
          </label>
        </div>
      </section>

      {/* List */}
      {isLoading && (
        <div className="core-card p-4 sm:p-core-card" data-testid="notifications-skeleton">
          <CoreLoading label="در حال بار‌گذاری اعلان‌ها..." lines={6} />
        </div>
      )}

      {!isLoading && error && <CoreError message={error.message} onRetry={reload} />}

      {!isLoading && !error && items.length === 0 && (
        <CoreEmpty
          message={
            filter === 'unread'
              ? 'اعلان خوانده‌نشده‌ای ندارید.'
              : filter === 'read'
                ? 'اعلان خوانده‌شده‌ای ندارید.'
                : 'اعلانی برای نمایش وجود ندارد.'
          }
        />
      )}

      {!isLoading && !error && items.length > 0 && (
        <section
          className="space-y-3.5"
          data-purpose="notification-card-list"
          data-testid="notifications-list"
        >
          {items.map((item) => {
            const unread = isUnread(item);
            const style = (item.sourceType && SOURCE_STYLE[item.sourceType]) || DEFAULT_STYLE;
            const href = notificationHref(item);
            const sourceLabel = item.sourceType ? SOURCE_LABELS[item.sourceType] : null;
            return (
              <article
                key={item.id}
                data-testid="notification-row"
                data-unread={unread ? 'true' : 'false'}
                className={cn(
                  'core-card group relative rounded-2xl border p-4 transition duration-200 sm:p-5',
                  unread
                    ? 'border-primary/40 bg-primary/5 shadow-md hover:border-primary/60'
                    : 'border-border opacity-75 hover:bg-secondary/40 hover:opacity-100'
                )}
              >
                {unread && (
                  <div className="absolute inset-y-4 right-0 w-1.5 rounded-l-full bg-primary shadow-sm" />
                )}
                <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
                  <div className="flex flex-1 items-start gap-4">
                    <div
                      className={cn(
                        'mt-0.5 flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl border',
                        style.tile
                      )}
                    >
                      <style.Icon className="h-6 w-6" aria-hidden="true" />
                    </div>
                    <div className="flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h2
                          className={cn(
                            'text-base tracking-wide',
                            unread
                              ? 'font-bold text-foreground'
                              : 'font-semibold text-foreground/80'
                          )}
                        >
                          {item.title}
                        </h2>
                        {unread ? (
                          <span className="inline-flex items-center rounded-md border border-primary/60 bg-primary/20 px-2 py-0.5 text-[11px] font-bold text-primary">
                            جدید
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-md border border-border bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            خوانده‌شده
                          </span>
                        )}
                        {sourceLabel && (
                          <span className="rounded border border-border bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
                            {sourceLabel}
                          </span>
                        )}
                      </div>
                      <p className="whitespace-pre-line break-words text-sm font-medium leading-relaxed text-foreground/90">
                        {item.body}
                      </p>
                      <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span className="font-mono">
                            {formatNotificationTime(item.createdAt)}
                          </span>
                        </span>
                        {item.sourceId && (
                          <>
                            <span>•</span>
                            <span>
                              کد پیگیری: <span className="font-mono">{item.sourceId}</span>
                            </span>
                          </>
                        )}
                        {sourceLabel && (
                          <>
                            <span className="hidden md:inline">•</span>
                            <span className="hidden font-medium text-primary/90 md:inline">
                              {sourceLabel}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 self-end lg:self-center">
                    {href && (
                      <Link
                        href={href}
                        className="rounded-xl border border-primary/25 bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition hover:bg-primary/20"
                      >
                        مشاهده
                      </Link>
                    )}
                    {unread && (
                      <button
                        type="button"
                        onClick={() => void handleMarkRead(item.id)}
                        disabled={isMutating}
                        title="علامت‌گذاری به عنوان خوانده‌شده"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-sm transition hover:bg-secondary active:scale-95 disabled:pointer-events-none disabled:opacity-50"
                      >
                        <Check
                          className="h-4 w-4 text-emerald-500 dark:text-emerald-400"
                          aria-hidden="true"
                        />
                        <span>خوانده شد</span>
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Pagination footer */}
      {(items.length > 0 || cursors.length > 1) && (
        <footer className="core-card flex flex-col items-center justify-between gap-4 rounded-2xl border border-border p-4 sm:flex-row">
          <div className="text-xs font-medium text-muted-foreground">
            نمایش <span className="font-mono font-bold text-foreground">{faNum(pageFrom)}</span> تا{' '}
            <span className="font-mono font-bold text-foreground">{faNum(pageTo)}</span>
            {total !== null && (
              <>
                {' '}
                از مجموع <span className="font-mono font-bold text-foreground">
                  {faNum(total)}
                </span>{' '}
                {stateLabel}
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={goPrevious}
              disabled={cursors.length <= 1 || isLoading}
              title="صفحه قبل"
              className="rounded-xl border border-border bg-card p-2 text-muted-foreground transition hover:text-foreground disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary font-mono text-xs font-bold text-primary-foreground shadow-md">
              {faNum(pageNumber)}
            </span>
            <button
              type="button"
              onClick={goNext}
              disabled={!hasMore || isLoading}
              title="صفحه بعد"
              className="rounded-xl border border-border bg-card p-2 text-muted-foreground transition hover:text-foreground disabled:opacity-40"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>نمایش در صفحه:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              aria-label="تعداد اعلان در هر صفحه"
              className="rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-foreground focus:border-primary focus:outline-none"
              data-testid="notifications-page-size"
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {faNum(size)} مورد
                </option>
              ))}
            </select>
          </label>
        </footer>
      )}
    </div>
  );
}
