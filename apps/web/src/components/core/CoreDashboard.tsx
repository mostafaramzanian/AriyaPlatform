'use client';

import * as React from 'react';
import Link from 'next/link';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOptionalPreferences } from '@/components/providers/PreferenceProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { CoreEmpty, CoreLoading } from '@/components/core/CoreStates';
import { CoreWidgetBoundary } from '@/components/core/CoreWidgetCard';
import { WIDGET_COMPONENTS, type CoreWidgetContext } from '@/components/core/CoreDashboardWidgets';
import { CoreDashboardLayoutEditor } from '@/components/core/CoreDashboardLayoutEditor';
import { CoreHomeMetrics, useHomeOverview } from '@/components/core/CoreHomeMetrics';
import { JALALI_MONTH_NAMES, jalaliWeekday, todayJalali } from '@/lib/jalali';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  defaultWidgetLayout,
  isKnownWidget,
  isWideWidget,
  widgetLabel,
} from '@/components/core/core-widgets';

/**
 * Phase 49B: minimal Core dashboard.
 * Phase 48C: visual convergence — hero panel with a glow wash, token-driven `core-card`
 * panels, gradient icon chips.
 * Phase 49K: the three hardcoded sections are gone. The page is now RENDERED FROM THE
 * WIDGET REGISTRY, in the order and visibility the user chose (D1–D5).
 *
 * WHAT CHANGED AND WHY: the previous version hardcoded which panels existed, in which
 * order, in JSX — so "add a widget" meant editing this file, and the user's own opinion
 * about the page could not be expressed at all. Order and visibility are now DATA
 * (`dashboardLayout`, owned by `PreferenceProvider` and persisted per user), while which
 * widgets exist stays CODE (`core-widgets.ts` + `WIDGET_COMPONENTS`).
 *
 * NO NEW DATA. Every widget reads a contract that already existed before this phase.
 * There is still no KPI, chart or trend on this page, because nothing in the backend
 * computes one.
 *
 * ONE SHARED `GET /rbac` (D10). This component owns the single RBAC read and passes the
 * result down, so a navigation-derived widget adds no request. The two widgets that do
 * fetch (notifications, reminders) each own one call to their own capability's route —
 * deliberately not a composed `/dashboard` endpoint, which would have to re-implement
 * both routes' authorization edges in a third place.
 *
 * DEGRADES WITHOUT THE PROVIDER. `useOptionalPreferences` rather than `usePreferences`:
 * with no `PreferenceProvider` above it (an older test, or a tree rendered outside the
 * app layout) the dashboard renders the DEFAULT layout read-only instead of throwing.
 * Personalization is an enhancement of this page, not a precondition for it.
 */

/** Full weekday names — `JALALI_WEEKDAY_NAMES` is the abbreviated set. */
const JALALI_FULL_WEEKDAY_NAMES = [
  'شنبه',
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنجشنبه',
  'جمعه',
] as const;

export function CoreDashboard() {
  const { user, isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const preferences = useOptionalPreferences();

  const [editorOpen, setEditorOpen] = React.useState(false);

  /**
   * Gated links follow the sidebar's rule: enforce only once RBAC has actually
   * answered, so a transient failure hides nothing.
   */
  const enforcePermissions = !rbac.isLoading && !rbac.error;

  const favorites = preferences?.preferences.navFavorites ?? [];
  // `favorites` is a fresh array on every render, so the CONTENT is what the memo below
  // may depend on — the identity would invalidate it constantly.
  const favoritesKey = favorites.join('|');

  const context: CoreWidgetContext = React.useMemo(
    () => ({
      email: user?.email ?? null,
      userId: user?.userId ?? user?.sub ?? null,
      rbac,
      enforcePermissions,
      favorites: favoritesKey ? favoritesKey.split('|') : [],
    }),
    [user?.email, user?.userId, user?.sub, rbac, enforcePermissions, favoritesKey],
  );

  // The provider always returns the full, resolved registry; the default is only for a
  // tree that has no provider at all.
  const layout = preferences?.widgetLayout ?? defaultWidgetLayout();
  const visible = layout.filter((entry) => entry.visible && isKnownWidget(entry.id));

  /**
   * Nothing widget-shaped renders until the stored layout is known.
   *
   * Not cosmetic: rendering the default layout first would MOUNT widgets the user has
   * hidden, so their requests would go out before the layout that hides them arrived —
   * and the page would then visibly reorder itself under the reader.
   */
  const layoutPending = preferences?.loading ?? false;

  // One shared snapshot feeds the hero sentence AND the metric strip — the page
  // pays for each capability's contract once, never once per consumer.
  const overview = useHomeOverview(isAuthenticated);

  // The jalaali converter, not `Intl` — `toLocaleDateString('fa-IR')` resolved the
  // wrong calendar year on some runtimes («۱۲ آبان ۱۴۰۴» for a day that is really
  // ۴ آبان ۱۴۰۵). `todayJalali` is the same exact converter the calendar uses.
  const todayLabel = React.useMemo(() => {
    const j = todayJalali();
    return `${JALALI_FULL_WEEKDAY_NAMES[jalaliWeekday(j.jy, j.jm, j.jd)]}، ${toPersianDigits(
      j.jd,
    )} ${JALALI_MONTH_NAMES[j.jm - 1]} ${toPersianDigits(j.jy)}`;
  }, []);

  return (
    <div className="space-y-core-gap">
      {/*
        Stitch welcome banner: pill eyebrow, gradient greeting, a live summary
        line built ONLY from contracts that actually answered (a count that did
        not resolve is omitted rather than invented), and the page's primary
        actions on the end side — «تیکت جدید» opens the existing support flow,
        «شخصی‌سازی چیدمان» toggles the layout editor.
      */}
      <section
        className="core-card hero-glow relative overflow-hidden p-core-card md:p-core-card-lg"
      >
        {/* Decorative glows, matching the reference's blur wash. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 -start-16 h-72 w-72 rounded-full bg-primary/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-20 end-1/4 h-64 w-64 rounded-full bg-primary-glow/10 blur-3xl"
        />

        <div className="relative z-10">
          <div className="flex flex-wrap items-center gap-2">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
              پیشخوان اصلی پرتال آریا
            </p>
            <span className="text-xs text-muted-foreground">{todayLabel}</span>
          </div>

          <h2 className="mt-4 text-2xl font-black tracking-tight md:text-3xl">
            <span className="text-foreground">خوش آمدید، </span>
            <span className="gradient-text">{user?.email ?? 'کاربر گرامی'}</span>
          </h2>
          <p className="mt-3 max-w-2xl text-sm leading-7 text-muted-foreground">
            نمای کلی از وضعیت امروز شما
            {overview.pendingActions !== null && overview.pendingActions > 0 && (
              <>
                {' — '}
                <span className="rounded border border-amber-500/20 bg-amber-500/10 px-1.5 py-0.5 font-bold text-amber-600 dark:text-amber-300">
                  {overview.pendingActions.toLocaleString('fa-IR')} مورد نیازمند اقدام
                </span>
              </>
            )}
            {overview.unreadAnnouncements !== null && overview.unreadAnnouncements > 0 && (
              <>
                {' و '}
                <span className="rounded border border-primary/20 bg-primary/10 px-1.5 py-0.5 font-bold text-primary">
                  {overview.unreadAnnouncements.toLocaleString('fa-IR')} اطلاعیه خوانده‌نشده
                </span>
              </>
            )}
            {(overview.pendingActions ?? 0) + (overview.unreadAnnouncements ?? 0) > 0
              ? ' در کارتابل شماست.'
              : ' — مورد فوری برای اقدام ثبت نشده است.'}
          </p>
        </div>

        <div className="relative z-10 mt-6 flex flex-wrap items-center gap-3">
          <Link
            href="/home/support/new"
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            تیکت جدید
          </Link>

          {/* The editor only exists where a layout can actually be changed. */}
          {!layoutPending && preferences && (
            <button
              type="button"
              onClick={() => setEditorOpen((open) => !open)}
              aria-expanded={editorOpen}
              aria-controls="core-dashboard-layout-editor"
              data-testid="core-layout-toggle"
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2.5 text-sm font-medium text-foreground transition hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-glow"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              شخصی‌سازی چیدمان
            </button>
          )}
        </div>
      </section>

      {/* Stitch QuickStatsRow — every tile a real contract, every tile a doorway. */}
      <CoreHomeMetrics overview={overview} />

      {preferences && editorOpen && (
        <div id="core-dashboard-layout-editor">
          <CoreDashboardLayoutEditor
            layout={layout}
            onMove={preferences.moveWidget}
            onToggle={preferences.toggleWidget}
            onReset={preferences.resetWidgetLayout}
            persisted={preferences.persisted}
            onClose={() => setEditorOpen(false)}
          />
        </div>
      )}

      {layoutPending ? (
        <CoreLoading label="در حال بار‌گذاری چیدمان صفحه..." lines={4} />
      ) : visible.length === 0 ? (
        <CoreEmpty
          message={
            preferences
              ? 'همه کارت‌ها پنهان شده‌اند. از «شخصی‌سازی چیدمان» می‌توانید آن‌ها را بازگردانید.'
              : 'کارتی برای نمایش وجود ندارد.'
          }
        />
      ) : (
        <div
          className="grid auto-rows-min gap-core-gap md:grid-cols-2 lg:grid-cols-3"
          data-testid="core-widget-grid"
        >
          {visible.map((entry) => {
            // Safe cast: `visible` is filtered by `isKnownWidget`, so the id is a WidgetId.
            const Widget = WIDGET_COMPONENTS[entry.id as keyof typeof WIDGET_COMPONENTS];

            return (
              <CoreWidgetBoundary
                key={entry.id}
                widgetId={entry.id}
                title={widgetLabel(entry.id)}
                wide={isWideWidget(entry.id)}
              >
                {/* The action-centre widgets are lazy; the fallback is the same
                    skeleton any widget paints while its own request is in flight. */}
                <React.Suspense fallback={<CoreLoading label="در حال بار‌گذاری کارت..." lines={2} />}>
                  <Widget context={context} />
                </React.Suspense>
              </CoreWidgetBoundary>
            );
          })}
        </div>
      )}
    </div>
  );
}
