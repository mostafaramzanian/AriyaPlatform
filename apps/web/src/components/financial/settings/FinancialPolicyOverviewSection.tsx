'use client';

import * as React from 'react';

import { FinancialBadge, FinancialCard } from '@/components/financial/financial-ui';
import {
  fetchFinancialPolicyOverview,
  type FinancialPolicyArea,
  type FinancialPolicyAvailability,
  type FinancialPolicyDependency,
  type FinancialPolicyOverview,
} from '@/lib/financial-policy-api';
import type { FinancialSettingsSection } from '@/lib/financial-settings-api';

/**
 * WP-FINANCIAL-CONFIGURATION — «نمای کلی پیکربندی»: §8.1's dashboard.
 *
 * WHAT IT IS ALLOWED TO SAY. Only what the server measured: the version governing each scope (or
 * the resolver's refusal for it), the draft/published counts, the published chart and rule-matrix
 * sizes, the posting-intent backlog, and the readiness verdict. It never computes readiness
 * itself — `fullyConfigured` arrives decided, because a client that re-derived it could disagree
 * with the engine that gates publication.
 *
 * WHY EVERY WITHHELD AREA IS LISTED WITH ITS CODES. §8.1 forbids a green "fully configured"
 * status while `G-5`, `G-8` or a required source mapping is unresolved. The strongest way to
 * honour that is to make the reasons part of the screen: an area that cannot be stored says so,
 * names the decision that withholds it, and says whether a human must decide (`ownerDecision`).
 *
 * THE DASHBOARD READS; IT DOES NOT WRITE. The one interactive surface of this capability — the
 * mapping dry run — lives in `FinancialMappingPreviewSection`, and even that stores nothing.
 */
const AVAILABILITY: Record<
  FinancialPolicyAvailability,
  { label: string; tone: 'ok' | 'info' | 'muted' }
> = {
  LIVE: { label: 'فعال', tone: 'ok' },
  PREVIEW: { label: 'پیش‌نمایش — بدون ذخیره‌سازی', tone: 'info' },
  PREPARED: { label: 'آماده — فعال‌نشده', tone: 'muted' },
};

function scopeLabel(scope: string): string {
  switch (scope) {
    case 'ENTITY_SETTINGS':
      return 'اطلاعات پایه';
    case 'FISCAL_CALENDAR':
      return 'تقویم مالی';
    case 'CHART_OF_ACCOUNTS':
      return 'کدینگ حساب‌ها';
    case 'ANALYTICAL_DIMENSIONS':
      return 'تفصیلی شناور';
    default:
      return scope;
  }
}

export function FinancialPolicyOverviewSection({ section }: { section: FinancialSettingsSection }) {
  const [overview, setOverview] = React.useState<FinancialPolicyOverview | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    fetchFinancialPolicyOverview()
      .then((loaded) => {
        if (active) setOverview(loaded);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'دریافت نمای کلی پیکربندی با خطا مواجه شد.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return (
      <FinancialCard testId={`financial-settings-section-${section.key}`}>
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      </FinancialCard>
    );
  }

  if (!overview) {
    return (
      <FinancialCard testId={`financial-settings-section-${section.key}`}>
        <p className="text-sm text-muted-foreground">در حال خواندن وضعیت پیکربندی…</p>
      </FinancialCard>
    );
  }

  const readinessTone =
    overview.readiness.status === 'READY'
      ? 'ok'
      : overview.readiness.status === 'INCOMPLETE'
        ? 'info'
        : 'danger';
  const readinessLabel =
    overview.readiness.status === 'READY'
      ? 'پیکربندی کامل'
      : overview.readiness.status === 'INCOMPLETE'
        ? 'ناقص'
        : 'مسدود — تصمیم‌های باز';

  return (
    <FinancialCard testId={`financial-settings-section-${section.key}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-foreground">{section.title}</h3>
          <p className="text-sm text-muted-foreground">{section.description}</p>
        </div>
        <FinancialBadge tone={readinessTone} testId="financial-policy-readiness">
          {readinessLabel}
        </FinancialBadge>
      </header>

      <p className="mt-3 text-xs text-muted-foreground" data-testid="financial-policy-asof">
        مرجع زمانی: <span dir="ltr" className="font-mono">{overview.asOf}</span> — {overview.readiness.liveAreas}{' '}
        حوزهٔ فعال، {overview.readiness.previewAreas} حوزهٔ پیش‌نمایش، {overview.readiness.preparedAreas}{' '}
        حوزهٔ آماده‌نشده. وضعیت «کامل» تنها زمانی گزارش می‌شود که همهٔ حوزه‌ها فعال باشند.
      </p>

      <section className="mt-4" aria-label="نسخه‌های در جریان">
        <h4 className="text-sm font-semibold text-foreground">نسخهٔ در جریان هر حوزه</h4>
        <ul className="mt-2 space-y-1 text-sm" data-testid="financial-policy-scopes">
          {overview.scopes.map((scope) => (
            <li key={scope.scope} className="flex flex-wrap items-center gap-2">
              <span className="min-w-32 font-medium">{scopeLabel(scope.scope)}</span>
              {scope.inForce ? (
                <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                  v{scope.inForce.versionNumber} · {scope.inForce.effectiveFrom}
                  {scope.inForce.effectiveTo ? ` → ${scope.inForce.effectiveTo}` : ''}
                </span>
              ) : (
                <span className="text-xs text-destructive">
                  {scope.refusal ? scope.refusal.code : 'هیچ نسخه‌ای در جریان نیست'}
                </span>
              )}
              <span className="text-xs text-muted-foreground">
                پیش‌نویس {scope.draftCount} · تأییدشده {scope.validatedCount} · منتشرشده{' '}
                {scope.publishedCount} · بایگانی {scope.archivedCount}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section className="mt-4" aria-label="مرجع منتشرشده">
        <h4 className="text-sm font-semibold text-foreground">مرجع منتشرشدهٔ کدینگ و تفصیلی</h4>
        {overview.reference.available ? (
          <p className="mt-2 text-sm text-muted-foreground" data-testid="financial-policy-reference">
            نسخهٔ <span dir="ltr" className="font-mono">{overview.reference.chartVersionNumber}</span> ·{' '}
            {overview.reference.counts.accounts} حساب ({overview.reference.postingAccounts.length}{' '}
            قابل ثبت) · {overview.reference.counts.levels} سطح · {overview.reference.counts.values}{' '}
            مقدار · {overview.reference.counts.rules} قاعده · ارز پایه{' '}
            <span dir="ltr" className="font-mono">{overview.reference.baseCurrencyCode}</span>
            {overview.reference.truncated ? ' — فهرست انتخاب‌ها کوتاه شده است.' : ''}
          </p>
        ) : (
          <p className="mt-2 text-sm text-destructive" data-testid="financial-policy-reference">
            مرجع منتشرشده در دسترس نیست: <span dir="ltr" className="font-mono">{overview.reference.code}</span>{' '}
            — {overview.reference.message}
          </p>
        )}
      </section>

      <section className="mt-4" aria-label="صف ثبت سند">
        <h4 className="text-sm font-semibold text-foreground">صف ثبت سند</h4>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="financial-policy-intents">
          در انتظار {overview.postingIntents.pending} · ثبت‌شده {overview.postingIntents.posted} ·
          ناموفق {overview.postingIntents.failed}
          {overview.postingIntents.oldestPendingAt ? (
            <>
              {' '}
              · قدیمی‌ترین در انتظار:{' '}
              <span dir="ltr" className="font-mono">
                {overview.postingIntents.oldestPendingAt}
              </span>
            </>
          ) : null}
        </p>
      </section>

      <section className="mt-4" aria-label="حوزه‌های سیاست">
        <h4 className="text-sm font-semibold text-foreground">حوزه‌های سیاست</h4>
        <ul className="mt-2 space-y-2" data-testid="financial-policy-areas">
          {overview.areas.map((area) => renderArea(area, overview.dependencies))}
        </ul>
      </section>
    </FinancialCard>
  );
}

/** One area row: what it configures, whether it can be stored, and exactly what withholds it. */
function renderArea(area: FinancialPolicyArea, dependencies: FinancialPolicyDependency[]) {
  const availability = AVAILABILITY[area.availability];
  const blocked = area.blockedBy
    .map((code) => dependencies.find((entry) => entry.code === code))
    .filter((entry): entry is FinancialPolicyDependency => entry !== undefined);

  return (
    <li
      key={area.key}
      className="rounded-xl border border-border p-3"
      data-testid={`financial-policy-area-${area.key}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">{area.title}</p>
          <p className="text-xs text-muted-foreground">{area.description}</p>
        </div>
        <FinancialBadge tone={availability.tone}>{availability.label}</FinancialBadge>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        مالک: {area.owner} · دامنه: {area.scopeLevel} · مجوز:{' '}
        <span dir="ltr" className="font-mono">
          {area.managePermission}
        </span>
      </p>

      {blocked.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {blocked.map((dependency) => (
            <li key={dependency.code} className="text-xs text-foreground">
              <span dir="ltr" className="font-mono text-[11px] text-muted-foreground">
                {dependency.code}
              </span>{' '}
              — {dependency.title}: {dependency.blocks}
              {dependency.ownerDecision ? ' (نیازمند تصمیم مالک)' : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}