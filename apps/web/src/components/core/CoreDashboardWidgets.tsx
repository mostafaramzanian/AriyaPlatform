'use client';

import * as React from 'react';

import { hasLocalSession } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  formatReminderTime,
  listUpcomingReminders,
  toPersianDigits,
  type ReminderItem,
} from '@/lib/calendar-api';
import { CoreEmpty, CoreError, CoreLoading } from './CoreStates';
import { type WidgetId } from './core-widgets';
import type { CorePermissionsState } from './useCorePermissions';
import { cn } from '@/lib/utils';

/**
 * Phase 49K: the dashboard widgets (D6–D9).
 * Phase 49C-4: the two navigation-derived widgets left the page. `quick-actions`
 * duplicated the sidebar it sat beside, and `modules` moved to the Account Center
 * (`/home/profile?tab=modules`) as the shared `CoreModulesList` presentation —
 * same `visibleNavGroups` derivation, new home. Four widgets remain.
 *
 * WHAT A WIDGET MAY SHOW: only data an existing contract already returns. There is no
 * KPI, no chart and no trend anywhere in this file, because no endpoint in this
 * codebase computes one — a "+12% this month" card would be a fabricated number, which
 * is the specific failure 48C set out to remove from this page.
 *
 * SHARED READS ARE PASSED IN, NOT RE-FETCHED (D10). The dashboard resolves the session
 * identity and ONE `GET /rbac` and hands both down as `CoreWidgetContext`. The
 * remaining widgets therefore issue NO request of their own beyond the two fetchers,
 * and the page's request count is a function of which capabilities are shown, never of
 * how many widgets or rows there are. There is deliberately no aggregated `/dashboard`
 * endpoint: notifications and reminders each enforce their own authorization edge on
 * their own route, and a composed read would have to re-implement both edges in a
 * third place.
 *
 * A WIDGET NEVER GRANTS ACCESS. Every widget's DATA comes from a route that enforces
 * its own permission server-side; a widget a user should not see renders empty rather
 * than leaking.
 */

/** Everything a widget may read without issuing a request of its own. */
export interface CoreWidgetContext {
  email: string | null;
  userId: string | null;
  /** The single shared `GET /rbac` result. */
  rbac: CorePermissionsState;
  /**
   * False while RBAC is loading or after it failed, matching the sidebar: a gated link
   * stays visible on a transient failure rather than vanishing, and the backend still
   * answers 403.
   */
  enforcePermissions: boolean;
  /** Favourite hrefs, already RBAC-filtered by the server. */
  favorites: string[];
}

export type CoreWidgetComponent = React.ComponentType<{ context: CoreWidgetContext }>;

/** Widget lists stay short on purpose: this is a landing page, not the full view. */
export const WIDGET_LIST_SIZE = 5;

/* -------------------------------------------------------------------------- */
/* Shared list state                                                           */
/* -------------------------------------------------------------------------- */

interface WidgetListState<T> {
  items: T[];
  isLoading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * The loading/error/empty lifecycle shared by the two widgets that DO fetch.
 *
 * `load` must be module-level or memoised — it is an effect dependency, so a fresh
 * closure per render would re-request on every render.
 *
 * Skips the request entirely with no local session, exactly as `CoreDateChip` does: a
 * guaranteed 401 is noise that hides real failures.
 */
export function useWidgetList<T>(
  load: () => Promise<{ items: T[] }>,
  errorMessage: string,
): WidgetListState<T> {
  const [items, setItems] = React.useState<T[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  // Re-arms loading/cleared in each widget's retry handler (same commit as the
  // token bump), so the fetch effect needs no in-effect setter resets. First
  // mount is covered by the initial `isLoading: true`.
  const { token, reload } = useReloadToken(setIsLoading, setError);

  React.useEffect(() => {
    if (!hasLocalSession()) {
      // No session: settle to the EMPTY, error-free list through the same
      // async settle path as a fetch — no synchronous setters in the effect
      // body (`react-hooks/set-state-in-effect`). One microtask later is the
      // same post-commit timing the in-effect branch used to have.
      let cancelled = false;
      Promise.resolve()
        .then(() => {
          if (cancelled) return;
          setItems([]);
          setError(null);
        })
        .finally(() => {
          if (!cancelled) setIsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    let cancelled = false;

    load()
      .then((result) => {
        if (cancelled) return;
        setItems(Array.isArray(result?.items) ? result.items : []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : errorMessage);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [load, errorMessage, token]);

  return { items, isLoading, error, reload };
}


/** Small status chip for the card header's end side (Stitch card anatomy). Only used with REAL values. */
export function WidgetBadge({ tone = 'primary', children }: { tone?: 'primary' | 'success'; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium',
        tone === 'success' ? 'bg-success/15 text-success' : 'bg-primary/10 text-primary',
      )}
    >
      {children}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* reminders                                                                   */
/* -------------------------------------------------------------------------- */

const loadReminders = () => listUpcomingReminders(WIDGET_LIST_SIZE);

/**
 * Upcoming reminders over the existing 49I contract (D7), rendered WITHOUT a
 * card: it is the «یادآور‌ها» tab of `CommunicationsCenterWidget`
 * (`CoreCommunicationsCenter.tsx`), which supplies the card shell, icon and
 * «تقویم و یادآور‌ها» link. Same fetcher, same loading/error/empty contract as
 * the retired standalone card.
 *
 * Presentation matches `UpcomingPanel` in `CoreCalendarView` — same Jalali day string,
 * same `formatReminderTime` pill — so the same reminder does not look like two
 * different things in two places.
 */
export function RemindersBody() {
  const { items, isLoading, error, reload } = useWidgetList<ReminderItem>(
    loadReminders,
    'دریافت یادآوری‌های پیش رو با خطا مواجه شد.',
  );

  return (
    <>
      {isLoading ? (
        <CoreLoading label="در حال بار‌گذاری یادآور‌ها..." lines={3} />
      ) : error ? (
        <CoreError message={error} onRetry={reload} />
      ) : items.length === 0 ? (
        <CoreEmpty message="یادآوری پیش رو ندارید." />
      ) : (
        <ul className="divide-y divide-border" data-testid="core-widget-reminder-list">
          {items.map((reminder) => (
            <li key={reminder.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="shrink-0 text-xs text-muted-foreground">
                {toPersianDigits(reminder.date)}
              </span>
              <span className="shrink-0 rounded-lg bg-secondary px-2 py-0.5 text-xs text-foreground/80">
                {formatReminderTime(reminder)}
              </span>
              <span className="min-w-0 flex-1 truncate text-foreground">{reminder.title}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* registry binding                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Registry id → component. `Record<WidgetId, …>` on purpose: adding an id to
 * `WIDGET_IDS` without a component here is a COMPILE error, so the registry and the
 * renderable set cannot drift.
 */
/**
 * The action-centre widgets are LAZY: they pull the HR/correspondence clients into
 * the chunk, so they are split off `CoreDashboardActionWidgets` and streamed in only
 * when a mounted layout actually asks for one. `CoreDashboard` wraps every widget in
 * `React.Suspense`, so a lazily-loading card paints the same skeleton a fetch does.
 */
const ActionCenterWidget = React.lazy(() =>
  import('./CoreDashboardActionWidgets').then((mod) => ({ default: mod.ActionCenterWidget })),
);

const CommunicationsCenterWidget = React.lazy(() =>
  import('./CoreCommunicationsCenter').then((mod) => ({ default: mod.CommunicationsCenterWidget })),
);

export const WIDGET_COMPONENTS: Record<WidgetId, CoreWidgetComponent> = {
  'action-center': ActionCenterWidget,
  'communications-center': CommunicationsCenterWidget,
};



