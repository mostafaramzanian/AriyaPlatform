'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Banknote,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Inbox,
  Mail,
  MessageSquare,
  Plane,
  Search,
  ShoppingCart,
} from 'lucide-react';

import { hasLocalSession } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import { fetchHomeInbox, type HomeInboxSource, type InboxSourceId } from '@/lib/home-inbox-api';
import { fetchMyHrLeaveRequests, hrLeavePeriodLabel, type HrLeaveRequest } from '@/lib/hr-api';
import { fetchMyMissions, type HrMissionRequest } from '@/lib/hr-mission-api';
import { missionRangeLabel, missionRequestStatusLabel } from '@/lib/hr-mission-labels';
import { toPersianDigits } from '@/lib/calendar-api';
import { CoreEmpty, CoreLoading } from './CoreStates';
import { CoreWidgetCard } from './CoreWidgetCard';
import { WIDGET_LABELS, isWideWidget } from './core-widgets';
import type { CoreWidgetContext } from './CoreDashboardWidgets';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { cn } from '@/lib/utils';

/**
 * The «کارتابل هوشمند»: the aggregated operational inbox plus the caller's own
 * pending requests, under one card with filter pills.
 *
 * Loaded LAZILY from `WIDGET_COMPONENTS` (`React.lazy`), so the HR/correspondence
 * clients only enter the bundle of a dashboard that actually mounts one of them.
 *
 * NO NEW ENDPOINTS. Every count comes from a contract that already existed:
 * `GET /home/inbox`, `GET /hr/leave-requests/me`, `GET /hr/missions/me`.
 * The approver queues are served by `/home/inbox` itself — the former dedicated
 * `approvals/pending` reads were a second render of the same rows and are gone.
 *
 * A GRANT GATES THE REQUEST, NOT THE ROW. A user without `hr.*.read.self` never
 * issues the self reads: the load is `null` until RBAC has answered AND
 * named the permission (`context.enforcePermissions`), so a loading or failed RBAC
 * read can never leak a request either.
 */

const MY_REQUESTS_PAGE_SIZE = 20;

/* -------------------------------------------------------------------------- */
/* Gated resource                                                              */
/* -------------------------------------------------------------------------- */

interface WidgetResource<T> {
  value: T | null;
  isLoading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * One optional fetch with the same loading/error/retry lifecycle as
 * `useWidgetList`, plus the piece it does not have: a NULL load.
 *
 * `load === null` means "the grant is absent" — no request is issued, the state
 * settles to an idle empty, and the caller simply does not render the row. The
 * enabled→disabled transition is armed during RENDER (the same commit discipline
 * `useCorePermissions` uses), never by a setter inside the effect body.
 */
function useWidgetResource<T>(
  load: (() => Promise<T>) | null,
  errorMessage: string
): WidgetResource<T> {
  const enabled = load !== null;
  const [value, setValue] = React.useState<T | null>(null);
  const [isLoading, setIsLoading] = React.useState(enabled);
  const [error, setError] = React.useState<string | null>(null);
  const { token, reload } = useReloadToken(setIsLoading, setError);

  // Render-time arm/reset on a grant edge: RBAC resolving is what turns a null
  // load into a real one, and the fetch effect must start from the loading state.
  const [prevEnabled, setPrevEnabled] = React.useState(enabled);
  if (prevEnabled !== enabled) {
    setPrevEnabled(enabled);
    setValue(null);
    setError(null);
    setIsLoading(enabled);
  }

  React.useEffect(() => {
    if (!enabled || !load) return;

    let cancelled = false;

    if (!hasLocalSession()) {
      // The same async settle as `useWidgetList`: a guaranteed 401 is skipped and
      // the row lands on "no value", never on a fabricated count.
      Promise.resolve().finally(() => {
        if (!cancelled) setIsLoading(false);
      });
      return () => {
        cancelled = true;
      };
    }

    load()
      .then((result) => {
        if (!cancelled) setValue(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : errorMessage);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, load, errorMessage, token]);

  return { value, isLoading, error, reload };
}

/** True only once RBAC has answered AND named `permission` — the fetch gate. */
function canAccess(context: CoreWidgetContext, permission: string): boolean {
  return context.enforcePermissions && context.rbac.permissions.includes(permission);
}

/* -------------------------------------------------------------------------- */
/* kartable — the aggregated /home/inbox accordion                             */
/* -------------------------------------------------------------------------- */

// Module-level so the effect dependency is stable across renders.
const loadHomeInbox = () => fetchHomeInbox();

/**
 * Where a source row links when it has no row-level destination: always the
 * module that OWNS the queue, so Home never re-implements a workflow.
 */
const SOURCE_FALLBACK_HREF: Record<InboxSourceId, string> = {
  CORRESPONDENCE: '/home/correspondence',
  MESSAGE: '/home/messages',
  COMMERCE_APPROVAL: '/home/commerce/tasks',
  HR_LEAVE: '/home/hr/leave/approvals',
  HR_MISSION: '/home/hr/missions/approvals',
  FINANCIAL_CHECK: '/home/financial/check-requests',
  SURVEY: '/home/surveys',
};

/** Per-source icon for the Stitch accordion rows. */
const SOURCE_ICONS: Record<InboxSourceId, React.ComponentType<{ className?: string }>> = {
  CORRESPONDENCE: Mail,
  MESSAGE: MessageSquare,
  COMMERCE_APPROVAL: ShoppingCart,
  HR_LEAVE: CalendarDays,
  HR_MISSION: Plane,
  FINANCIAL_CHECK: Banknote,
  SURVEY: ClipboardList,
};

/**
 * The kartable filter pills. The four first pills re-slice the ONE
 * `GET /home/inbox` payload — no second read. Every ACTION source this
 * contract serves today IS an approver/decision queue (تأیید مرخصی، تأیید
 * مأموریت، تصمیمات بازرگانی، درخواست‌های چک), so a separate «تأیید‌ها» pill
 * would render the byte-identical set as «اقدامات» — the two names are kept
 * on ONE honest pill instead of two overlapping filters.
 *
 * `MINE` is the one filter that is NOT an inbox slice: the caller's own
 * pending leave/mission requests have no `/home/inbox` source, so it swaps
 * the panel to `MyRequestsBody`, which keeps its own reads, grants, loading
 * and error — the two datasets are never merged into one list.
 */
type KartableFilter = 'ALL' | HomeInboxSource['category'] | 'MINE';
const KARTABLE_FILTERS: Array<{ id: KartableFilter; label: string }> = [
  { id: 'ALL', label: 'همه' },
  { id: 'ACTION', label: 'تأیید‌ها و اقدامات' },
  { id: 'COMMUNICATION', label: 'ارتباطات' },
  { id: 'MINE', label: 'درخواست‌های من' },
];

/**
 * One aggregated source as a Stitch accordion row: tinted icon chip, label, a
 * live count chip, an honest status line («بدون مورد فعال» when the source
 * answered zero — never hidden), and an expandable items list. Non-READY states
 * keep their retry affordance instead of being flattened into emptiness.
 */
function InboxSourceSection({
  source,
  onRetry,
  expanded,
  onToggle,
  query,
}: {
  source: HomeInboxSource;
  onRetry: () => void;
  expanded: boolean;
  onToggle: () => void;
  query: string;
}) {
  if (source.state === 'FORBIDDEN') return null;

  const SourceIcon = SOURCE_ICONS[source.source] ?? Inbox;

  if (source.state !== 'READY') {
    return (
      <li className="rounded-2xl border border-border bg-muted/20 transition-colors hover:border-border">
        <div className="flex items-center justify-between gap-3 p-4 text-sm">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-border bg-muted/40 text-muted-foreground">
              <SourceIcon className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="truncate font-medium text-muted-foreground">{source.label}</span>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 text-xs font-medium text-destructive hover:underline"
          >
            {source.state === 'UNAVAILABLE' ? 'در دسترس نیست — تلاش مجدد' : 'خطا — تلاش مجدد'}
          </button>
        </div>
      </li>
    );
  }

  const count = source.pendingCount ?? source.unreadCount ?? 0;
  const items = (source.items ?? []).filter(
    (item) =>
      !query ||
      item.title.includes(query) ||
      item.status.includes(query) ||
      source.label.includes(query)
  );
  const active = count > 0;

  return (
    <li
      className={cn(
        'overflow-hidden rounded-xl border transition-all duration-200',
        expanded
          ? 'border-primary/40 bg-card shadow-sm'
          : active
            ? 'border-border bg-muted/30 hover:border-primary/30'
            : 'border-border/70 bg-muted/10 opacity-80 hover:border-border hover:opacity-100'
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={`inbox-src-${source.source}`}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 p-3.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              'grid h-9 w-9 shrink-0 place-items-center rounded-lg border transition-colors',
              active
                ? 'border-primary/30 bg-primary/15 text-primary'
                : 'border-border bg-muted/40 text-muted-foreground'
            )}
          >
            <SourceIcon className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 text-start">
            <h4
              className={cn(
                'truncate text-sm font-semibold',
                active ? 'text-foreground' : 'text-foreground/70'
              )}
            >
              {source.label}
            </h4>
            <p
              className={cn(
                'mt-0.5 text-xs',
                active ? 'text-foreground/70' : 'text-muted-foreground'
              )}
            >
              {active ? `${toPersianDigits(count)} مورد باز` : 'بدون مورد فعال'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {active ? (
            <span className="rounded-full border border-primary/30 bg-primary/15 px-2.5 py-0.5 text-xs font-bold text-primary">
              {toPersianDigits(count)}
            </span>
          ) : null}
          <ChevronDown
            className={cn(
              'h-4 w-4 text-muted-foreground transition-transform',
              expanded && 'rotate-180'
            )}
            aria-hidden="true"
          />
        </div>
      </button>

      {expanded && (
        <div
          id={`inbox-src-${source.source}`}
          className="border-t border-primary/20 bg-muted/20 px-3.5 pb-3.5 pt-3"
        >
          {items.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              {query ? 'موردی با این جستجو یافت نشد.' : 'همه پیام‌های جدید را بررسی کرده‌اید.'}
            </p>
          ) : (
            <ul className="space-y-1">
              {items.slice(0, 5).map((item) => (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    className="flex items-center justify-between gap-3 rounded-lg px-2 py-2 text-sm text-muted-foreground transition hover:bg-muted/40 hover:text-primary"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          item.unread ? 'bg-primary' : 'bg-muted-foreground/40'
                        )}
                      />
                      <span
                        className={cn('truncate', item.unread && 'font-medium text-foreground')}
                      >
                        {item.title}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs">
                      {item.timestamp && (
                        <span className="hidden text-muted-foreground sm:inline">
                          {item.timestamp}
                        </span>
                      )}
                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-foreground/80">
                        {item.status}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link
            href={SOURCE_FALLBACK_HREF[source.source] ?? '/home'}
            className="mt-2 inline-flex items-center gap-1.5 px-2 text-xs font-medium text-primary transition hover:underline"
          >
            مشاهده همه در {source.label}
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      )}
    </li>
  );
}

export function AttentionBody({
  context,
  onCount,
}: {
  context: CoreWidgetContext;
  onCount?: (count: number) => void;
}) {
  // The server already applies each source's permission + entitlement gates and
  // scopes every row to the caller; the client issues the ONE aggregated read
  // only when RBAC has settled, exactly like the other gated widgets.
  // Any request/approval/notification frame re-arms the ONE aggregated read.
  const realtimeVersion = useRealtimeVersion('inbox');
  // `realtimeVersion` is the RE-ARM SIGNAL, not an input: `loadHomeInbox` takes no arguments
  // and reads nothing from it, but its identity change is what makes `useWidgetResource` issue
  // the one aggregated read again when the `inbox` channel bumps. Dropping it to satisfy the
  // rule would silently stop the live refresh, so the finding is suppressed HERE and only here.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = React.useCallback(() => loadHomeInbox(), [realtimeVersion]);
  const inbox = useWidgetResource(
    context.enforcePermissions ? load : null,
    'خطا در دریافت کارتابل'
  );

  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<KartableFilter>('ALL');
  const [openSources, setOpenSources] = React.useState<Set<string> | null>(null);
  // The «درخواست‌های من» chip reports its own settled total — it shares the
  // pill row but never the inbox sum (a different dataset, never merged).
  const [mineCount, setMineCount] = React.useState<number | undefined>(undefined);

  const sources = (inbox.value?.sources ?? []).filter((source) => source.state !== 'FORBIDDEN');
  const visible = sources.filter((source) => filter === 'ALL' || source.category === filter);
  const sourceCount = (source: HomeInboxSource) => source.pendingCount ?? source.unreadCount ?? 0;
  const totalOpen = sources.reduce((sum, source) => sum + sourceCount(source), 0);
  const countFor = (id: KartableFilter): number => {
    if (id === 'MINE') return mineCount ?? 0;
    return sources
      .filter((source) => id === 'ALL' || source.category === id)
      .reduce((sum, source) => sum + sourceCount(source), 0);
  };

  // Report the open-items total upward (the header «کل موارد باز» chip) — a sum
  // the API already produced, never a fabricated figure.
  React.useEffect(() => {
    if (inbox.value) onCount?.(totalOpen);
  }, [inbox.value, totalOpen, onCount]);

  // All sources start COLLAPSED by default — the count chip carries the
  // signal; the user expands the row they want to read. Set once data lands.
  if (inbox.value && openSources === null) {
    setOpenSources(new Set());
  }

  if (inbox.isLoading) return <CoreLoading label="در حال دریافت کارتابل..." lines={3} />;
  if (inbox.error) {
    return (
      <div className="flex items-center justify-between gap-2 py-2 text-sm">
        <span className="truncate text-destructive">{inbox.error}</span>
        <button
          type="button"
          onClick={inbox.reload}
          className="shrink-0 text-xs font-medium text-primary hover:underline"
        >
          تلاش مجدد
        </button>
      </div>
    );
  }
  if (sources.length === 0) return <CoreEmpty message="موردی برای نمایش وجود ندارد." />;

  return (
    <div className="space-y-3">
      {/* Filter pills + search — the pills re-slice the same payload; «MINE»
          swaps the panel below, and the search only applies to inbox items. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {filter !== 'MINE' && (
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="جستجو در عنوان یا وضعیت..."
              aria-label="جستجو در کارتابل"
              className="w-full rounded-xl border border-border bg-muted/20 py-2 pe-4 ps-9 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/40"
            />
          </div>
        )}
        {/* `min-w-0` because this row sits in a COLUMN flex parent: `overflow-x-auto` only
            zeroes the automatic minimum on the MAIN axis, so in the cross axis the row still
            reports its content's min-content width (measured 436px from the four `whitespace-nowrap`
            pills) and that leaked up into the card's width. The row is the thing allowed to
            scroll, so it must be the first thing allowed to shrink. */}
        <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
          {KARTABLE_FILTERS.map((f) => {
            const isActive = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => setFilter(f.id)}
                className={cn(
                  'flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-medium transition-all',
                  isActive
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'border border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                {f.label}
                {(f.id !== 'MINE' || mineCount !== undefined) && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                      isActive
                        ? 'bg-white/20 text-primary-foreground'
                        : 'bg-muted text-foreground/80'
                    )}
                  >
                    {toPersianDigits(countFor(f.id))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {filter === 'MINE' ? (
        <MyRequestsBody context={context} onCount={setMineCount} />
      ) : (
        <ul className="space-y-2.5" data-testid="core-widget-attention-list">
          {visible.map((source) => (
            <InboxSourceSection
              key={source.source}
              source={source}
              onRetry={inbox.reload}
              query={query}
              expanded={(openSources ?? new Set()).has(source.source)}
              onToggle={() =>
                setOpenSources((prev) => {
                  const next = new Set(prev ?? []);
                  if (next.has(source.source)) next.delete(source.source);
                  else next.add(source.source);
                  return next;
                })
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Shared pending-request list                                                 */
/* -------------------------------------------------------------------------- */

/** The mission states that still ask something of their owner. */
const PENDING_MISSION_STATUSES = new Set(['SUBMITTED', 'IN_APPROVAL']);

const loadMyPendingLeave = async () =>
  (await fetchMyHrLeaveRequests({ pageSize: MY_REQUESTS_PAGE_SIZE })).items.filter(
    (item) => item.status === 'PENDING'
  );

const loadMyPendingMissions = async () =>
  (await fetchMyMissions({ pageSize: MY_REQUESTS_PAGE_SIZE })).items.filter((item) =>
    PENDING_MISSION_STATUSES.has(item.status)
  );

function leaveLabel(item: HrLeaveRequest): string {
  return `${item.leaveType.name} — ${hrLeavePeriodLabel(item.startDate, item.endDate)}`;
}

function missionLabel(item: HrMissionRequest): string {
  const where = item.destination ?? 'ماموریت';
  return `${where} — ${missionRangeLabel(item.startDate, item.endDate)}`;
}

interface RequestSectionProps<T extends { id: string }> {
  title: string;
  href: string;
  items: T[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  itemLabel: (item: T) => string;
  /** Optional per-row annotation (a status label, a step position). */
  itemNote?: (item: T) => string | null;
  emptyMessage: string;
  testId: string;
}

/** One domain's rows inside a card — its own loading/error/empty, its own link. */
function RequestSection<T extends { id: string }>({
  title,
  href,
  items,
  isLoading,
  error,
  onRetry,
  itemLabel,
  itemNote,
  emptyMessage,
  testId,
}: RequestSectionProps<T>) {
  return (
    <section aria-label={title}>
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-xs font-semibold text-muted-foreground">{title}</h4>
        {!isLoading && !error && items.length > 0 && (
          <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
            {toPersianDigits(items.length)} در انتظار
          </span>
        )}
      </div>

      {isLoading ? (
        <CoreLoading label={`در حال بار‌گذاری ${title}...`} lines={2} />
      ) : error ? (
        <div className="mt-2 flex items-center justify-between gap-2 text-sm">
          <span className="truncate text-destructive">{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="shrink-0 text-xs font-medium text-primary hover:underline"
          >
            تلاش مجدد
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border" data-testid={testId}>
          {items.slice(0, 5).map((item) => {
            const note = itemNote?.(item) ?? null;
            return (
              <li key={item.id} className="flex items-center gap-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-foreground">{itemLabel(item)}</span>
                {note && <span className="shrink-0 text-[11px] text-muted-foreground">{note}</span>}
              </li>
            );
          })}
        </ul>
      )}

      <Link
        href={href}
        data-testid={`${testId}-link`}
        className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary transition hover:text-primary-glow hover:underline"
      >
        مشاهده همه
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      </Link>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* my-requests («کار‌های من»)                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The caller's OWN pending leave and mission requests — each section behind its
 * `hr.*.read.self` grant, each linking to the `?tab=mine` workspace tab.
 */
export function MyRequestsBody({
  context,
  onCount,
}: {
  context: CoreWidgetContext;
  onCount?: (count: number) => void;
}) {
  const canSelfLeave = canAccess(context, 'hr.leave.read.self');
  const canSelfMission = canAccess(context, 'hr.mission.read.self');

  // A decided request leaves this queue too: `request.status_changed` bumps
  // the `inbox` channel, so the caller's own pending list re-reads on the same
  // hint the approver's side refreshes with.
  const realtimeVersion = useRealtimeVersion('inbox');
  // Same re-arm contract as `AttentionBody`: the version is the signal, not an input.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const loadLeave = React.useCallback(() => loadMyPendingLeave(), [realtimeVersion]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const loadMissions = React.useCallback(() => loadMyPendingMissions(), [realtimeVersion]);

  const leave = useWidgetResource(canSelfLeave ? loadLeave : null, 'خطا در دریافت مرخصی‌ها');
  const missions = useWidgetResource(
    canSelfMission ? loadMissions : null,
    'خطا در دریافت ماموریت‌ها'
  );

  const anyGrant = canSelfLeave || canSelfMission;

  // Report the caller's pending-request total upward for the tab chip — only
  // once both granted reads have settled, so the chip is never a half-count.
  const pendingTotal = (leave.value?.length ?? 0) + (missions.value?.length ?? 0);
  React.useEffect(() => {
    if (!context.rbac.isLoading && anyGrant && !leave.isLoading && !missions.isLoading) {
      onCount?.(pendingTotal);
    }
  }, [
    context.rbac.isLoading,
    anyGrant,
    leave.isLoading,
    missions.isLoading,
    pendingTotal,
    onCount,
  ]);

  if (context.rbac.isLoading) return <CoreLoading label="در حال بررسی دسترسی‌ها..." lines={2} />;
  if (!anyGrant) return <CoreEmpty message="درخواستی برای نمایش وجود ندارد." />;
  return (
    <div className="space-y-4">
      {canSelfLeave && (
        <RequestSection
          title="مرخصی‌های من"
          href="/home/hr/leave?tab=mine"
          items={leave.value ?? []}
          isLoading={leave.isLoading}
          error={leave.error}
          onRetry={leave.reload}
          itemLabel={leaveLabel}
          emptyMessage="درخواست مرخصی در جریانی ندارید."
          testId="core-widget-my-leave"
        />
      )}
      {canSelfMission && (
        <RequestSection
          title="ماموریت‌های من"
          href="/home/hr/missions?tab=mine"
          items={missions.value ?? []}
          isLoading={missions.isLoading}
          error={missions.error}
          onRetry={missions.reload}
          itemLabel={missionLabel}
          itemNote={(item) => missionRequestStatusLabel(item.status)}
          emptyMessage="درخواست ماموریت در جریانی ندارید."
          testId="core-widget-my-missions"
        />
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* action-center («کارتابل هوشمند») — one card, one payload, honest filters      */
/* -------------------------------------------------------------------------- */

/**
 * The «کارتابل هوشمند»: a single dashboard card over ONE read.
 *
 * WHAT CHANGED (and what did not): the former three tabs «نیازمند اقدام» /
 * «درخواست‌های من» / «تأیید‌های تیم» collapsed because the approvals tab was a
 * SECOND render of rows `/home/inbox` already serves — the HR_LEAVE/HR_MISSION
 * sources and the old per-queue reads call the same approver-queue services.
 * The old tab carried no approve/reject control of its own: every row was a
 * link to the owning workspace, exactly what an inbox item's `href` is. So the
 * approval queues now live where they always were in the data — inside the
 * kartable — and «تأیید‌ها و اقدامات» filters to them, while «درخواست‌های من»
 * swaps the panel to the self-reads dataset that has no inbox source.
 *
 * Counts: the header chip is the inbox's own open total; each pill shows the
 * total of ITS slice (MINE reports its own settled figure). The two datasets
 * are never summed into one number.
 */
export function ActionCenterWidget({ context }: { context: CoreWidgetContext }) {
  const [attentionTotal, setAttentionTotal] = React.useState<number | undefined>(undefined);
  const reportTotal = React.useCallback(
    (n: number) => setAttentionTotal((prev) => (prev === n ? prev : n)),
    []
  );

  return (
    <CoreWidgetCard
      id="action-center"
      title={WIDGET_LABELS['action-center']}
      subtitle="تأیید‌ها، اقدامات، ارتباطات و درخواست‌های شما در یک کارتابل"
      icon={Inbox}
      wide={isWideWidget('action-center')}
    >
      {/* Live summary chip — the inbox's own open total, the only header figure
          a contract actually computes. «درخواست‌های من» is never folded in. */}
      {attentionTotal !== undefined && (
        <div className="mb-4 flex items-center gap-2">
          <span className="inline-flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-3.5 py-1.5 text-xs">
            <span className="text-muted-foreground">کل موارد باز:</span>
            <span className="rounded-md bg-muted px-2 py-0.5 font-bold text-foreground">
              {toPersianDigits(attentionTotal)}
            </span>
          </span>
        </div>
      )}

      <AttentionBody context={context} onCount={reportTotal} />
    </CoreWidgetCard>
  );
}
