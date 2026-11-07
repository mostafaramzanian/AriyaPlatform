'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { HrAttendanceVisibilitySettingsView } from '../HrAttendanceVisibilitySettingsView';
import { HrLeavePolicyEntryView } from '../HrLeavePolicyEntryView';
import { HrLeaveTypesPanel } from '../HrLeaveTypesPanel';
import { HrMissionConfigurationView } from '../HrMissionConfigurationView';

/**
 * THE HR CONFIGURATION DOMAIN, mounted inside the existing Settings Center
 * (`/home/settings?tab=hr`) — never a second settings architecture, never an HR sidebar row.
 *
 * WHY THIS COMPONENT EXISTS (platform-wide configuration brief). «پیکر‌بندی ماموریت‌ها» and
 * «سیاست‌های مرخصی» were rail rows inside the HR sub-tree, although neither is an operational
 * page: one authors the Mission module's rule set, the other governs leave. The brief moved
 * every configuration surface of the platform into the Settings Center, and the Commerce
 * configuration domain (UI-4) had already established how: a tab of this center, a
 * sub-navigation inside it, and the REAL feature views mounted — no settings logic, no fetch and
 * no permission re-implemented here.
 *
 * WHAT IT IS: a section switcher over the EXISTING, already-verified surfaces of this domain.
 * Two of the three mount the very component their old route rendered
 * (`HrMissionConfigurationView`, `HrLeavePolicyEntryView`), so every read, refusal sentence,
 * empty state and write control is the one verified there, and
 * `/home/hr/missions/configuration` plus `/home/hr/leave-policies` keep resolving to those
 * same components for anyone who arrives by URL — those routes did not disappear, they stopped
 * being rail rows. The third section is the leave-type CATALOGUE («انواع مرخصی»), which used to
 * be a CARD inside the leave register and is now `HrLeaveTypesPanel`: it never had a route of
 * its own, and it is not given one here either — the Settings Center is a settings surface, not
 * a second router.
 *
 * NO DIRTY-STATE GUARD, DELIBERATELY. The Commerce domain needed `CommerceSettingsGuard`
 * because its editors hold multi-step drafts across sections. These sections do not: each is
 * a self-contained screen with no cross-section draft, and switching between them discards
 * exactly what leaving one page for the other discarded before this move — the routes never
 * shared saved state either. A guard here would confirm the loss of edits that were never
 * preserved.
 *
 * THE SUB-NAVIGATION extends the center's established `?tab=` convention one level down:
 * `?tab=hr&view=...` with `view` ∈ {mission-configuration, leave-policies, leave-types} —
 * `replace` navigation like the settings tabs themselves, refresh-restorable, and an unknown
 * or unauthorized value falls back to the first section this caller may open.
 *
 * PERMISSIONS (presentation only; the backend stays authoritative). The two grants are the ones
 * the removed rail rows carried, unchanged, so nobody's reachability changed — only the path:
 *   hr.mission.policy → the «پیکر‌بندی ماموریت‌ها» section (the grant every catalogue,
 *                       approval-definition and policy-version route enforces).
 *   hr.leave.policy   → the «انواع و سیاست‌های مرخصی» section (the grant the simulate route,
 *                       version authoring and publish enforce).
 * A section is OFFERED only with its own grant, and the section itself re-checks the same string
 * before it asks for anything — so a caller never sees a section whose every action is refused.
 * The leave section additionally needs `hr.leave.read` for its own reads; that requirement is
 * unchanged and remains where it always was, inside `HrLeavePolicyEntryView`, whose refusal
 * sentence states it.
 *
 * THE CATALOGUE SECTION CARRIES `hr.leave.manage`, NOT A POLICY GRANT. Naming a kind of leave,
 * retiring one and returning one to use are the writes `POST /hr/leave-types` and
 * `PATCH /hr/leave-types/:id` already answer to with that grant; no policy route stands behind
 * them, so gating the section on a policy string would have claimed an authority the controllers
 * do not claim. That is also why the `hr` TAB's union includes this grant
 * (`CoreSettingsCenter`): its holders could administer the catalogue in the register before the
 * move, and this section is the only path left to it, so a union of policy grants alone would
 * have taken that administration away from them. The section re-checks `hr.leave.read` inside
 * `HrLeaveTypesPanel`, whose refusal sentence names it — the same shape as the leave-policy
 * section above.
 */

type HrSettingsViewKey = 'mission-configuration' | 'leave-policies' | 'leave-types' | 'attendance-visibility';

interface HrSettingsSection {
  key: HrSettingsViewKey;
  label: string;
  /**
   * The grant the section's own surface enforces — the string the removed rail row carried, or, for
   * the moved-in catalogue, the write grant its own two routes already answer to.
   */
  permission: string;
}

/*
 * SECTION ORDER: the Mission rule set first (the surface the brief named first), then the leave
 * rules, then the leave-type catalogue that used to be a card in the register. The labels are the
 * sections' OWN names, so the sub-navigation and the embedded screen agree.
 */
const SECTIONS: ReadonlyArray<HrSettingsSection> = [
  {
    key: 'attendance-visibility',
    label: 'محدوده مشاهده تردد',
    permission: 'hr.attendance.scope.manage',
  },
  {
    key: 'mission-configuration',
    label: 'پیکر‌بندی ماموریت‌ها',
    permission: 'hr.mission.policy',
  },
  {
    key: 'leave-policies',
    label: 'انواع و سیاست‌های مرخصی',
    permission: 'hr.leave.policy',
  },
  /*
   * The CATALOGUE of leave kinds, at `hr.leave.manage` — the grant its two write routes enforce
   * (see the note above). It is the one section here whose authority is an ACTION grant rather
   * than a configuration grant, because that is what the controllers declare: there is nothing to
   * "publish" about a list of leave kinds, only entries to name and to retire.
   */
  {
    key: 'leave-types',
    label: 'انواع مرخصی',
    permission: 'hr.leave.manage',
  },
];

/**
 * The active section, from the URL.
 *
 * An unknown value, a value this caller may not open, and `null` all resolve the same way: the
 * FIRST section the caller may open. A caller with no HR configuration grant resolves to `null`,
 * and the component renders the honest refusal instead of a control with nothing behind it.
 */
function resolveSection(
  raw: string | null,
  visible: ReadonlyArray<HrSettingsSection>,
): HrSettingsViewKey | null {
  return visible.find((section) => section.key === raw)?.key ?? visible[0]?.key ?? null;
}

export function HrSettingsView() {
  const { permissions, isLoading } = useCorePermissions(true);

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const viewParam = searchParams.get('view');

  /*
   * While `/rbac` is in flight nothing is offered and nothing is asked for: the section set is
   * unknown, and a section that flashed as selectable before the grants arrived would be a
   * promise this panel cannot keep.
   */
  const enforcePermissions = !isLoading;
  const visibleSections = SECTIONS.filter(
    (section) => !enforcePermissions || permissions.includes(section.permission),
  );

  const resolvedSection = resolveSection(viewParam, visibleSections);
  const [activeSection, setActiveSection] = React.useState(resolvedSection);
  /*
   * The URL param is the addressable source; re-apply on change (back/forward) and whenever
   * permission resolution changes the visible set — the center's own convention, applied during
   * render and guarded by the RESOLVED value, so it stays loop-free.
   */
  const [appliedSection, setAppliedSection] = React.useState(resolvedSection);
  if (resolvedSection !== appliedSection) {
    setAppliedSection(resolvedSection);
    setActiveSection(resolvedSection);
  }

  const selectSection = React.useCallback(
    (next: HrSettingsViewKey) => {
      if (next === activeSection) return;
      setActiveSection(next);
      router.replace(`${pathname ?? '/home/settings'}?tab=hr&view=${next}`, { scroll: false });
    },
    [activeSection, pathname, router],
  );

  if (isLoading) {
    return <CoreLoading lines={4} />;
  }

  if (visibleSections.length === 0 || activeSection === null) {
    return (
      <CoreForbidden message="برای پیکر‌بندی منابع انسانی به مجوز hr.mission.policy، hr.leave.policy، hr.leave.manage یا hr.attendance.scope.manage نیاز دارید." />
    );
  }

  return (
    <div className="space-y-core-gap" data-testid="hr-settings-view">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-foreground">منابع انسانی</h2>
        <p className="text-xs text-muted-foreground">
          پیکر‌بندی قواعد و سیاست‌های منابع انسانی — مجموعه قواعد ماموریت، گردش تأیید و انواع و
          سیاست‌های مرخصی
        </p>
      </div>

      {/*
        Sub-navigation within the domain: a `nav` of buttons with `aria-current`, NOT a nested
        tablist — the Settings Center owns the page's single tab system, and a second one here
        would give assistive technology two competing tab models on one screen (the Commerce
        domain's own convention).
      */}
      <nav
        aria-label="بخش‌های پیکر‌بندی منابع انسانی"
        className="core-card flex items-center gap-1 overflow-x-auto p-2"
        data-testid="hr-settings-subnav"
      >
        {visibleSections.map((section) => (
          <button
            key={section.key}
            type="button"
            aria-current={activeSection === section.key ? 'true' : undefined}
            onClick={() => selectSection(section.key)}
            data-testid={`hr-settings-nav-${section.key}`}
            className={
              activeSection === section.key
                ? 'shrink-0 whitespace-nowrap rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground'
                : 'shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground'
            }
          >
            {section.label}
          </button>
        ))}
      </nav>

      {/* ONE section mounted at a time: the EXISTING screen, or the moved-in catalogue. */}
      {activeSection === 'mission-configuration' ? <HrMissionConfigurationView /> : null}
      {activeSection === 'leave-policies' ? <HrLeavePolicyEntryView /> : null}
      {activeSection === 'leave-types' ? <HrLeaveTypesPanel /> : null}
      {activeSection === 'attendance-visibility' ? <HrAttendanceVisibilitySettingsView /> : null}
    </div>
  );
}