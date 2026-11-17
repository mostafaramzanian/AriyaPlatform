'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchFinancialSettingsSections,
  type FinancialSettingsSection,
} from '@/lib/financial-settings-api';
import { financialErrorMessage } from '@/lib/financial-labels';
import { FinancialBookPolicySection } from './FinancialBookPolicySection';
import { FinancialEntitySettingsSection } from './FinancialEntitySettingsSection';
import { FinancialFiscalCalendarSection } from './FinancialFiscalCalendarSection';
import { FinancialMappingPreviewSection } from './FinancialMappingPreviewSection';
import { FinancialPolicyOverviewSection } from './FinancialPolicyOverviewSection';
import { FinancialPreparedSection } from './FinancialPreparedSection';

/**
 * FS-1 — THE FINANCIAL TAB of the unified Settings Center (`/home/settings?tab=financial`).
 *
 * THE SERVER OWNS THE CATALOGUE; THIS PANEL ONLY RENDERS IT. The thirteen sections, their titles,
 * their required permission and their state («آماده — فعال‌نشده» vs live) all arrive from
 * `GET /financial/settings/sections`. Nothing here decides that a section exists, that a section is
 * ready, or who may edit it — the screen would otherwise drift from the contract the backend
 * enforces, and drift is exactly how a UI ends up offering an editor a 403 rejects. The ONLY thing
 * this file adds is which component draws a section, keyed by the server's `key`.
 *
 * THE TAB IS GATED BY THE UNION OF THE EIGHT SETTINGS REMITS — the same union
 * `CoreSettingsCenter` applies to decide whether the tab exists at all, re-applied here so a direct
 * `?tab=financial` URL cannot render the panel for a caller the tab is hidden from. Holding ONE
 * grant is enough: the eight are separately grantable, and a chart-only operator must still reach
 * «کدینگ حسابداری».
 *
 * SUB-NAVIGATION IS `?view=`, NOT A SECOND TABLIST. The Settings Center owns the page's single tab
 * system; a nested `role="tablist"` would give assistive technology two competing tab models on one
 * screen (the rule `CommerceSettingsView` states). So this is a `nav` of buttons with
 * `aria-current`, `replace` navigation, and refresh-restorable — an unknown `view` falls back to the
 * first section the server returned.
 *
 * PERMISSION ENFORCEMENT IS PRESENTATION ONLY. Every action behind these forms is server-authorized
 * (`financial.settings.manage` on the write routes, the session's tenant on every read), so hiding a
 * control is a courtesy, never the boundary.
 */

/** The eight settings remits, mirrored from the server's `FINANCIAL_SETTINGS_TAB_PERMISSIONS`. */
const FINANCIAL_SETTINGS_PERMISSIONS: readonly string[] = [
  'financial.settings.read',
  'financial.settings.manage',
  'financial.chart.manage',
  'financial.dimensions.manage',
  'financial.accounting.rules.manage',
  'financial.payroll.rules.manage',
  'financial.tax.rules.manage',
  'financial.integration.manage',
];

/**
 * The one section whose editor exists but whose content is also editable elsewhere: none.
 *
 * THE TWO `PREVIEW` SECTIONS ARE DISPATCHED BY KEY, BEFORE THE `PREPARED` BRANCH. Both carry
 * `scope: null` (nothing is stored, so there is no version for them to write), which is exactly
 * the condition the `PREPARED` renderer keys on — so the order of these two `if`s is what keeps a
 * real dashboard from being rendered as «آماده — فعال‌نشده». Neither takes `canManage`: they have
 * no write to authorize, and a component that accepted the flag could be tempted to draw one.
 */
function renderSection(section: FinancialSettingsSection, canRead: boolean, canManage: boolean) {
  if (section.key === 'configuration-overview') {
    return <FinancialPolicyOverviewSection section={section} />;
  }
  if (section.key === 'accounting-rules') {
    // FL-015 — the versioned Tenant/Book lifecycle first, then the dry run (which stores nothing).
    return (
      <div className="space-y-core-gap">
        <FinancialBookPolicySection canManage={canManage} />
        <FinancialMappingPreviewSection section={section} />
      </div>
    );
  }
  if (section.state === 'PREPARED' || section.scope === null) {
    return <FinancialPreparedSection section={section} canManage={canManage} />;
  }
  if (section.scope === 'ENTITY_SETTINGS') {
    return (
      <FinancialEntitySettingsSection section={section} canRead={canRead} canManage={canManage} />
    );
  }
  return (
    <FinancialFiscalCalendarSection section={section} canRead={canRead} canManage={canManage} />
  );
}

function FinancialSettingsLoaded({
  sections,
  permissions,
  canRead,
}: {
  sections: FinancialSettingsSection[];
  permissions: readonly string[];
  canRead: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const keys = React.useMemo(() => sections.map((section) => section.key), [sections]);
  const resolve = React.useCallback(
    (raw: string | null) => keys.find((key) => key === raw) ?? keys[0] ?? null,
    [keys]
  );

  const resolved = resolve(searchParams.get('view'));
  const [view, setView] = React.useState<string | null>(resolved);
  /*
   * The URL is the addressable source. Applied during render and guarded by the RESOLVED value —
   * never an effect-body setter — so back/forward restores the section without a render loop
   * (the same pattern `CoreSettingsCenter` and `CommerceSettingsView` use for `?tab=`/`?view=`).
   */
  const [applied, setApplied] = React.useState<string | null>(resolved);
  if (resolved !== null && resolved !== applied) {
    setApplied(resolved);
    setView(resolved);
  }

  const selectView = (key: string) => {
    if (key === view) return;
    setView(key);
    router.replace(`${pathname ?? '/home/settings'}?tab=financial&view=${key}`, {
      scroll: false,
    });
  };

  const active = sections.find((section) => section.key === view) ?? sections[0] ?? null;
  const live = sections.filter((section) => section.state === 'ACTIVE').length;

  return (
    <div className="space-y-core-gap" data-testid="financial-settings-view">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-foreground">مالی و حسابداری</h2>
        <p className="text-xs text-muted-foreground">
          پیکربندی مالی شرکت در {sections.length} بخش؛ {live} بخش فعال و بقیه در حال آماده‌سازی است.
        </p>
      </div>

      {/*
        A `nav` of buttons with `aria-current`, NOT a nested tablist: the Settings Center owns the
        page's single tab system and a second one would give assistive technology two competing tab
        models on one screen.
      */}
      <nav
        aria-label="بخش‌های تنظیمات مالی"
        className="core-card flex flex-wrap items-center gap-1 p-2"
        data-testid="financial-settings-subnav"
      >
        {sections.map((section) => (
          <button
            key={section.key}
            type="button"
            aria-current={view === section.key ? 'true' : undefined}
            onClick={() => selectView(section.key)}
            data-testid={`financial-settings-nav-${section.key}`}
            className={
              view === section.key
                ? 'whitespace-nowrap rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground'
                : 'whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-secondary hover:text-foreground'
            }
          >
            {section.title}
            {section.state === 'PREPARED' ? (
              <span className="mr-1 text-xs opacity-70" aria-hidden>
                ·
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      {active ? (
        <div data-testid="financial-settings-panel">
          {renderSection(
            active,
            canRead,
            permissions.includes(active.managePermission)
          )}
        </div>
      ) : null}
    </div>
  );
}

export function FinancialSettingsView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const [sections, setSections] = React.useState<FinancialSettingsSection[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead =
    !enforcePermissions ||
    FINANCIAL_SETTINGS_PERMISSIONS.some((permission) => rbac.permissions.includes(permission));

  React.useEffect(() => {
    if (!isAuthenticated || !canRead) return;
    let active = true;
    fetchFinancialSettingsSections()
      .then((loaded) => {
        if (active) setSections(loaded);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const code = (err as { details?: { code?: unknown } }).details?.code;
        setError(
          financialErrorMessage(
            typeof code === 'string' ? code : undefined,
            err instanceof Error ? err.message : 'دریافت بخش‌های تنظیمات مالی با خطا مواجه شد.'
          )
        );
      });
    return () => {
      active = false;
    };
  }, [canRead, isAuthenticated]);

  if (rbac.isLoading) {
    return <CoreLoading label="در حال بررسی دسترسی‌ها..." />;
  }

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ تنظیمات مالی به یکی از مجوزهای پیکربندی مالی نیاز دارید." />
    );
  }

  if (!sections) {
    if (error) {
      return (
        <p
          role="alert"
          data-testid="financial-settings-sections-error"
          className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      );
    }
    return <CoreLoading lines={4} />;
  }

  return (
    <FinancialSettingsLoaded
      sections={sections}
      permissions={rbac.permissions}
      canRead={canRead}
    />
  );
}