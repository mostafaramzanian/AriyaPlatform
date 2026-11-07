'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  BrainCircuit,
  Boxes,
  Navigation,
  Palette,
  ScrollText,
  ShoppingCart,
  Trash2,
  Users2,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/components/providers/AuthProvider';
import { useCorePermissions } from './useCorePermissions';
import { CoreLoading } from './CoreStates';
import { CoreAppearanceSettings } from './CoreAppearanceSettings';
import { CoreNavigationSettings } from './CoreNavigationSettings';
import { CoreAIProvidersView } from './CoreAIProvidersView';
import { CoreIntegrationsView } from './CoreIntegrationsView';
import { CoreModulesView } from './CoreModulesView';
import { CoreObservabilityView } from './CoreObservabilityView';
import { CommerceSettingsView } from '@/components/commerce/settings/CommerceSettingsView';
import { HrSettingsView } from '@/components/hr/settings/HrSettingsView';
import { CoreTrashView } from './CoreTrashView';

/**
 * Phase 49C-2: the unified Settings Center — ONE surface for personal AND platform
 * settings, reached from the header user menu's «تنظیمات» entry.
 *
 * WHAT THIS COMPONENT IS: a tab shell over EXISTING views. Every panel is the real,
 * already-verified feature component — `CoreAppearanceSettings` (49K/49C-1 personal
 * preferences), the four platform administration views that used to be sidebar
 * destinations (49J-0/49L/49M/49M-2), and — since UI-4 — the Commerce/procurement
 * configuration panel (`CommerceSettingsView`), which is the ONE place the purchase
 * process, its workflows and the commercial configuration are administered. No settings
 * logic, fetch, form or permission is re-implemented here.
 *
 * CONFIGURATION BRIEF (platform-wide): the SAME rule now covers the module configuration
 * surfaces, which are settings rather than primary navigation. The HR domain is the first
 * arrival — «پیکر‌بندی ماموریت‌ها» and «سیاست‌های مرخصی» left the HR rail sub-tree (their
 * hrefs stay declared nav targets in `CORE_NAV`, so direct URLs, titles, favourites and
 * recent visits are untouched) and are mounted here as the `hr` tab's sections. The tab is
 * the ONE place a caller holding only a configuration grant still has a path, which is
 * why it is gated on the UNION of those grants rather than on a read. The tab's third
 * section — the leave-type catalogue — is the same story one step smaller: it was a CARD
 * inside the leave register, so there is no href to keep declared, only the panel to mount
 * and its own grant (`hr.leave.manage`) to add to that union.
 *
 * PERMISSION MODEL (unchanged semantics): the personal tab is always visible to the
 * authenticated user; platform tabs reuse the SAME permission strings the platform
 * containers enforce (`admin.{ai,integrations,modules,observability}.read`) and follow
 * the shell's established convention — while `/rbac` is loading or failed, gated items
 * stay visible so a transient failure cannot hide an entry the backend still
 * authorizes. An unauthorized tab is never RENDERED: direct `?tab=…` access resolves
 * to the first visible tab. The embedded views re-check permissions themselves and
 * the backend APIs stay authoritative, so this is presentation gating on top of the
 * real authorization boundary, never instead of it.
 *
 * DATA (unchanged contracts): one active panel is MOUNTED at a time — switching tabs
 * mounts the corresponding view, whose own verified fetch lifecycle runs exactly as
 * on its old page. Nothing is prefetched, no polling, no shared cache. The appearance
 * tab mounts the SAME card the account page used to host, over the SAME single
 * `PreferenceProvider`.
 *
 * TAB STATE: URL-addressable (`/home/settings?tab=modules`), same mechanism and
 * conventions as the account tabs from 49C-1: `replace` navigation, unknown or
 * unauthorized values fall back to the first visible tab, refresh restores it.
 */
type SettingsTabId =
  | 'appearance'
  | 'navigation'
  | 'ai'
  | 'integrations'
  | 'modules'
  | 'observability'
  | 'commerce'
  | 'hr'
  | 'trash';

interface SettingsTab {
  id: SettingsTabId;
  label: string;
  group: 'personal' | 'platform';
  /** The platform permission whose absence hides this tab (presentation gate only). */
  permission?: string;
  /**
   * CONFIGURATION BRIEF: the same UNION gate `CoreNavItem.anyOfPermissions` declares, for the
   * tabs whose domain spans more than one grant. It exists because a configuration tab is the
   * ONLY path to its surfaces once the rail rows are gone: gating it on a single string would
   * hide a section from a caller who holds that section's grant but not the sibling's. A tab
   * declares EITHER `permission` OR `anyOfPermissions`; a tab with neither is personal and
   * always visible.
   */
  anyOfPermissions?: readonly string[];
}

const SETTINGS_TABS: ReadonlyArray<SettingsTab> = [
  { id: 'appearance', label: 'ظاهر و دسترس‌پذیری', group: 'personal' },
  /*
   * ui-redesign: «اطلاعیه‌های سازمان» moved out of settings — it is now a
   * first-class sidebar destination at /home/announcements (permission-aware:
   * managers see the composer; employees see their feed).
   */
  /*
   * ui-redesign: «ناوبری» holds the two OPT-IN sidebar features (favourites, recent
   * visits) — off by default at every layer. It carries NO permission: the flags are
   * per-user preferences under `/me/preferences`, so gating them behind an admin
   * permission would make the feature unreachable for the users it exists for. It
   * sits in the «پلتفرم» group by product decision.
   */
  { id: 'navigation', label: 'ناوبری', group: 'platform' },
  { id: 'ai', label: 'هوش مصنوعی', group: 'platform', permission: 'admin.ai.read' },
  {
    id: 'integrations',
    label: 'اتوماسیون و یکپارچه‌سازی',
    group: 'platform',
    permission: 'admin.integrations.read',
  },
  {
    id: 'modules',
    label: 'ماژول‌ها و سرویس‌های متصل',
    group: 'platform',
    permission: 'admin.modules.read',
  },
  {
    id: 'observability',
    label: 'لاگ‌ها و رخداد‌ها',
    group: 'platform',
    permission: 'admin.observability.read',
  },
  /*
   * PHASE UI-4: the Commerce / procurement CONFIGURATION domain. It lives HERE — inside
   * the existing Settings Center — by product decision: the process configuration an
   * administrator edits is platform settings, reached from «تنظیمات», never a second
   * settings application and never a Commerce sidebar item. The gate is `commerce.read`,
   * the read every panel route in the domain demands (the same `.read` convention the
   * four tabs above follow); the panel re-checks the configuration permissions itself
   * and hides the actions a caller may not take. Presentation only — the backend stays
   * authoritative.
   */
  {
    id: 'commerce',
    // RENAME (UI vocabulary): «بازرگانی» is the module's display name; the id and the
    // `commerce.read` gate below are unchanged.
    label: 'بازرگانی و فرآیند خرید',
    group: 'platform',
    permission: 'commerce.read',
  },
  /*
   * CONFIGURATION BRIEF: the HR configuration domain, moved out of the HR rail sub-tree into
   * this center — the same product decision as the Commerce tab above, applied to a module whose
   * configuration rows were already in the sidebar. It owns NO rail row: its two destinations
   * («پیکر‌بندی ماموریت‌ها», «سیاست‌های مرخصی») are declared in the rail-hidden `platform` bucket
   * of `CORE_NAV` so their hrefs stay nav targets, and they are mounted as this tab's sections by
   * `HrSettingsView`.
   *
   * THE GATE IS THE UNION OF THE DOMAIN'S GRANTS, NOT A READ. Two of the sections exercise
   * configuration authority (`hr.mission.policy`, `hr.leave.policy` — the grants their controllers
   * enforce) and the third is the leave-type catalogue, whose two write routes enforce
   * `hr.leave.manage`; a caller may hold any one of the three without the others, and a
   * single-string gate would hide the tab from the one-grant caller the domain exists for.
   * `hr.leave.manage` is an ACTION grant and the rail deliberately gives it no row (a read is what
   * entitles somebody to open a page) — but the catalogue was administered from the leave register
   * before this move, so leaving that grant out of the union would strand exactly the callers who
   * used to maintain it. Each section then re-checks its own grant before it issues anything, so
   * an unauthorized section is never offered. Presentation only — every route behind these panels
   * stays server-authorized exactly as before.
   */
  {
    id: 'hr',
    label: 'منابع انسانی',
    group: 'platform',
    anyOfPermissions: [
      'hr.mission.policy',
      'hr.leave.policy',
      'hr.leave.manage',
      'hr.attendance.scope.manage',
    ],
  },
  /*
   * CENTRAL TRASH (platform-wide): «سطل زباله» lives under system management — the
   * SAME destination as /home/trash, mounted here rather than as a module rail row.
   * UNGATED like the personal surfaces: the page serves every user's OWN deleted
   * items and tenant-wide management is enforced server-side by admin.trash.manage.
   */
  { id: 'trash', label: 'سطل زباله', group: 'platform' },
];

const TAB_ICONS: Record<SettingsTabId, LucideIcon> = {
  appearance: Palette,
  navigation: Navigation,
  ai: BrainCircuit,
  integrations: Workflow,
  modules: Boxes,
  observability: ScrollText,
  commerce: ShoppingCart,
  hr: Users2,
  trash: Trash2,
};

const GROUP_LABELS: Record<SettingsTab['group'], string> = {
  personal: 'شخصی',
  platform: 'پلتفرم',
};

/** Unknown or unauthorized tab params fall back to the first visible tab. */
function resolveSettingsTab(
  raw: string | null,
  visible: ReadonlyArray<SettingsTab>
): SettingsTabId | null {
  return visible.find((tab) => tab.id === raw)?.id ?? visible[0]?.id ?? null;
}

export function CoreSettingsCenter() {
  const { isAuthenticated } = useAuth();
  const {
    permissions,
    isLoading: permissionsLoading,
    error: permissionsError,
  } = useCorePermissions(isAuthenticated);

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  /*
   * Permission-aware visibility. Gated tabs stay visible while `/rbac` is loading or
   * has failed — the same convention `CoreShell` uses for the rail — because a
   * transient RBAC failure must not hide an entry the backend still authorizes.
   */
  const enforcePermissions = !permissionsLoading && !permissionsError;
  const visibleTabs = React.useMemo(
    () =>
      SETTINGS_TABS.filter((tab) => {
        // A tab with no gate at all is the personal tab: always visible.
        if (!tab.permission && !tab.anyOfPermissions) return true;
        // A transient RBAC failure must never hide a gated tab (the rail's own convention).
        if (!enforcePermissions) return true;
        if (tab.permission) return permissions.includes(tab.permission);
        return tab.anyOfPermissions!.some((permission) => permissions.includes(permission));
      }),
    [enforcePermissions, permissions]
  );

  /*
   * While `/rbac` is in flight the final tab set is unknown, so no tablist is
   * rendered yet — an unauthorized tab must never flash as selectable.
   */
  if (permissionsLoading) {
    return (
      <div className="core-card p-core-card" data-testid="settings-center-loading">
        <CoreLoading label="در حال بار‌گذاری تنظیمات..." />
      </div>
    );
  }

  return (
    <CoreSettingsCenterLoaded
      visibleTabs={visibleTabs}
      pathname={pathname}
      searchParams={searchParams}
      router={router}
    />
  );
}

interface LoadedProps {
  visibleTabs: ReadonlyArray<SettingsTab>;
  pathname: string | null;
  searchParams: ReturnType<typeof useSearchParams>;
  router: ReturnType<typeof useRouter>;
}

function CoreSettingsCenterLoaded({ visibleTabs, pathname, searchParams, router }: LoadedProps) {
  const tabParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = React.useState<SettingsTabId | null>(() =>
    resolveSettingsTab(tabParam, visibleTabs)
  );

  /*
   * The URL param is the addressable source; re-apply on change (back/forward) and
   * whenever permission resolution changes the visible set. `replace`, not `push`:
   * a tab is presentation state, not a history entry (49C-1 convention).
   *
   * Applied during render, guarded by the RESOLVED value — never as an
   * effect-body setter (`react-hooks/set-state-in-effect`). Tracking the
   * resolved value (not the inputs) is what keeps this loop-free: clicks go
   * through `selectTab` below, which updates the URL first, so by the time the
   * param resolves it already matches.
   */
  const resolvedTab = resolveSettingsTab(tabParam, visibleTabs);
  const [appliedTab, setAppliedTab] = React.useState<SettingsTabId | null>(resolvedTab);
  if (resolvedTab !== null && resolvedTab !== appliedTab) {
    setAppliedTab(resolvedTab);
    setActiveTab(resolvedTab);
  }

  const selectTab = React.useCallback(
    (id: SettingsTabId) => {
      if (id === activeTab) return;
      setActiveTab(id);
      router.replace(`${pathname ?? '/home/settings'}?tab=${id}`, { scroll: false });
    },
    [activeTab, pathname, router]
  );

  /*
   * Arrow-key movement between tabs on the FOCUSED tab (the container never takes
   * focus). Under <html dir="rtl"> "forward" is visually LEFT, so arrow directions
   * flip; Home/End jump to the ends of the VISIBLE tab set.
   */
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const isRtl = document.documentElement.getAttribute('dir') === 'rtl';
    const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = isRtl ? 'ArrowRight' : 'ArrowLeft';
    const currentIndex = visibleTabs.findIndex((tab) => tab.id === activeTab);

    let nextIndex: number | null = null;
    if (event.key === forward) {
      nextIndex = (currentIndex + 1) % visibleTabs.length;
    } else if (event.key === backward) {
      nextIndex = (currentIndex - 1 + visibleTabs.length) % visibleTabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = visibleTabs.length - 1;
    }

    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(visibleTabs[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  if (activeTab === null) {
    return <CoreLoading label="در حال بار‌گذاری تنظیمات..." />;
  }

  return (
    <div className="space-y-6">
      {/*
        Settings Center hero (stitch reference anatomy): eyebrow chip, title and
        purpose line. No fabricated save/reset actions — every preference applies
        instantly through its own PATCH, so the honest affordance is the note.
      */}
      <section className="rounded-2xl border border-border bg-card p-6 shadow-sm md:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[11px] font-medium tracking-wider text-muted-foreground">
              سامانه مرکزی / پیکر‌بندی هسته / <span className="text-foreground">تنظیمات</span>
            </p>
            <h2 className="mt-2 text-xl font-bold text-foreground md:text-2xl">تنظیمات سامانه</h2>
            <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
              مدیریت شخصی‌سازی تجربه کاربری، کنترل رابط‌های تعاملی و دسترسی‌پذیری بصری سامانه —
              تغییرات به‌صورت آنی اعمال و ذخیره می‌شوند.
            </p>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        {/*
          ONE tablist — no nested tab systems. The reference's left rail IS this
          tablist: group captions are presentation-only (`role="presentation"`
          removes them from the tablist's children for assistive tech). On mobile
          it stays a horizontally scrolling strip; from lg it becomes the vertical
          rail. Semantics (role/aria-controls/roving tabindex/arrow keys) unchanged.
        */}
        <div
          role="tablist"
          aria-label="بخش‌های تنظیمات"
          className="flex gap-2 overflow-x-auto lg:flex-col lg:gap-1 lg:overflow-visible"
        >
          {visibleTabs.map((tab, index) => {
            const showGroupCaption =
              index === 0 || (index > 0 && visibleTabs[index - 1].group !== tab.group);
            const TabIcon = TAB_ICONS[tab.id];
            return (
              <React.Fragment key={tab.id}>
                {showGroupCaption ? (
                  <span
                    role="presentation"
                    aria-hidden="true"
                    className={cn(
                      'shrink-0 select-none px-2 text-xs font-medium text-muted-foreground',
                      index === 0 ? 'lg:mb-1' : 'lg:mt-4 lg:mb-1',
                      'self-center lg:self-start'
                    )}
                  >
                    {GROUP_LABELS[tab.group]}
                  </span>
                ) : null}
                <button
                  ref={(node) => {
                    tabRefs.current[index] = node;
                  }}
                  type="button"
                  role="tab"
                  id={`settings-tab-${tab.id}`}
                  aria-selected={activeTab === tab.id}
                  aria-controls={`settings-panel-${tab.id}`}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  onClick={() => selectTab(tab.id)}
                  onKeyDown={handleTabKeyDown}
                  className={cn(
                    'flex shrink-0 items-center gap-3 whitespace-nowrap rounded-xl border px-4 py-3 text-sm font-medium transition',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    activeTab === tab.id
                      ? 'border-primary/40 bg-primary/5 text-primary shadow-sm'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                    'lg:whitespace-normal lg:text-start'
                  )}
                >
                  <TabIcon className="h-4 w-4 shrink-0" aria-hidden />
                  <span className="min-w-0 truncate">{tab.label}</span>
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <div className="min-w-0">
          {/*
        ONE mounted panel at a time. The personal panel keeps the 49C-1 max width so
        the preference card stays a comfortable settings column; the platform panels
        render the SAME full-width views that used to live behind the sidebar links.
      */}
          {/* announcements tab removed — /home/announcements is the dedicated destination. */}
          {activeTab === 'appearance' ? (
            <div
              role="tabpanel"
              id="settings-panel-appearance"
              aria-labelledby="settings-tab-appearance"
              tabIndex={0}
              className="w-full"
            >
              <CoreAppearanceSettings />
            </div>
          ) : null}
          {activeTab === 'navigation' ? (
            <div
              role="tabpanel"
              id="settings-panel-navigation"
              aria-labelledby="settings-tab-navigation"
              tabIndex={0}
              className="w-full"
            >
              <CoreNavigationSettings />
            </div>
          ) : null}
          {activeTab === 'ai' ? (
            <div
              role="tabpanel"
              id="settings-panel-ai"
              aria-labelledby="settings-tab-ai"
              tabIndex={0}
            >
              <CoreAIProvidersView />
            </div>
          ) : null}
          {activeTab === 'integrations' ? (
            <div
              role="tabpanel"
              id="settings-panel-integrations"
              aria-labelledby="settings-tab-integrations"
              tabIndex={0}
            >
              <CoreIntegrationsView />
            </div>
          ) : null}
          {activeTab === 'modules' ? (
            <div
              role="tabpanel"
              id="settings-panel-modules"
              aria-labelledby="settings-tab-modules"
              tabIndex={0}
            >
              <CoreModulesView />
            </div>
          ) : null}
          {activeTab === 'observability' ? (
            <div
              role="tabpanel"
              id="settings-panel-observability"
              aria-labelledby="settings-tab-observability"
              tabIndex={0}
            >
              <CoreObservabilityView />
            </div>
          ) : null}
          {/*
        PHASE UI-4: the Commerce configuration panel. It is mounted like every other
        platform panel — one at a time, no prefetch — and it owns its own internal
        navigation (نمای کلی / فرآیند‌های خرید / تنظیمات بازرگانی) behind a `?view=`
        param, which extends this center's established `?tab=` convention rather than
        introducing a second settings route.
      */}
          {activeTab === 'commerce' ? (
            <div
              role="tabpanel"
              id="settings-panel-commerce"
              aria-labelledby="settings-tab-commerce"
              tabIndex={0}
            >
              <CommerceSettingsView />
            </div>
          ) : null}
          {/*
        CONFIGURATION BRIEF: the HR configuration domain. Mounted exactly like the panels above —
        one at a time, nothing prefetched — and it owns its own internal navigation (پیکر‌بندی
        ماموریت‌ها / انواع و سیاست‌های مرخصی) behind the same extended `?view=` param, so the two
        surfaces that used to be HR rail rows are reached without a second settings route.
      */}
          {activeTab === 'hr' ? (
            <div
              role="tabpanel"
              id="settings-panel-hr"
              aria-labelledby="settings-tab-hr"
              tabIndex={0}
            >
              <HrSettingsView />
            </div>
          ) : null}
          {/*
        CENTRAL TRASH: the SAME CoreTrashView mounted at /home/trash — one feature,
        one route, reached here under the platform group rather than a module menu.
      */}
          {activeTab === 'trash' ? (
            <div
              role="tabpanel"
              id="settings-panel-trash"
              aria-labelledby="settings-tab-trash"
              tabIndex={0}
            >
              <CoreTrashView />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
