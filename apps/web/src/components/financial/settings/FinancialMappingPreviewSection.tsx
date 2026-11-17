'use client';

import * as React from 'react';

import { FinancialBadge, FinancialCard } from '@/components/financial/financial-ui';
import {
  fetchFinancialPolicyCatalogue,
  fetchFinancialPolicyOverview,
  validateEventAccountMappingCandidate,
  type EventAccountMappingCandidateInput,
  type EventAccountMappingSimulation,
  type FinancialPolicyCatalogue,
  type FinancialPolicyReference,
} from '@/lib/financial-policy-api';
import type { FinancialSettingsSection } from '@/lib/financial-settings-api';

/**
 * WP-FINANCIAL-CONFIGURATION — «نگاشت رویداد به حساب»: the VALIDATOR, and nothing else.
 *
 * WHAT THIS SCREEN CAN DO. Pick a registered source event, name the register and the rule version,
 * choose the debit and credit account from the PUBLISHED chart, state the amount and the day, and
 * run the dry run. The answer shows the two lines it would post, the amount's provenance, every
 * refusal by code, the checks that could not run, and the sentence that says it stored nothing.
 *
 * WHAT IT MUST NOT DO, AND STRUCTURALLY CANNOT. There is no Save, no Publish and no "apply": the
 * route behind this form is `/validate`, and its response carries `persisted: false` plus the
 * dependency codes that withhold storage (`§P§17-A`). Rendering a Save button here would be the
 * "form that accepts values nothing reads" the settings catalogue forbids.
 *
 * WHY THE ACCOUNTS ARE PICKED FROM LISTS AND THE REGISTER IS TYPED. §8.2 forbids a free-text
 * account, Book or role id; the published chart therefore arrives as a list and is rendered as a
 * `<select>`. The journal register is the exception that proves the rule: it lives in
 * `accounting_db`, which Financial may not read (`DR-03`), so no picker can be built from an
 * authority this side owns — the field is labelled with that fact instead of pretending.
 */
export function FinancialMappingPreviewSection({
  section,
}: {
  section: FinancialSettingsSection;
}) {
  const [catalogue, setCatalogue] = React.useState<FinancialPolicyCatalogue | null>(null);
  const [reference, setReference] = React.useState<FinancialPolicyReference | null>(null);
  const [simulation, setSimulation] = React.useState<EventAccountMappingSimulation | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [eventKey, setEventKey] = React.useState('');
  const [businessDate, setBusinessDate] = React.useState('');
  const [amount, setAmount] = React.useState('');
  const [currency, setCurrency] = React.useState('');
  const [journalId, setJournalId] = React.useState('');
  const [ruleVersion, setRuleVersion] = React.useState('');
  const [debitAccount, setDebitAccount] = React.useState('');
  const [creditAccount, setCreditAccount] = React.useState('');
  const [levelId, setLevelId] = React.useState('');
  const [valueId, setValueId] = React.useState('');

  React.useEffect(() => {
    let active = true;
    Promise.all([fetchFinancialPolicyCatalogue(), fetchFinancialPolicyOverview()])
      .then(([loadedCatalogue, overview]) => {
        if (!active) return;
        setCatalogue(loadedCatalogue);
        setReference(overview.reference);
        if (overview.reference.available) setCurrency(overview.reference.baseCurrencyCode);
        const firstEvent = loadedCatalogue.sourceEvents[0];
        if (firstEvent) setEventKey(firstEvent.key);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'دریافت مرجع پیکربندی با خطا مواجه شد.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const sourceEvent = catalogue?.sourceEvents.find((event) => event.key === eventKey) ?? null;
  const valuesForLevel = React.useMemo(() => {
    if (!reference?.available || !levelId) return [];
    return reference.dimensionValues.filter((value) => value.levelIdentityId === levelId);
  }, [levelId, reference]);

  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (!catalogue || !sourceEvent) return;
    setBusy(true);
    setError(null);
    setSimulation(null);
    try {
      const input: EventAccountMappingCandidateInput = {
        schemaVersion: catalogue.mappingSchemaVersion,
        sourceContext: sourceEvent.sourceContext,
        sourceType: sourceEvent.sourceType,
        sourceState: sourceEvent.sourceState,
        journalId: journalId.trim(),
        ruleVersion: ruleVersion.trim(),
        amountSource: sourceEvent.amountSource,
        effectiveFrom: businessDate,
        effectiveTo: null,
        rounding: null,
        lines: [
          {
            role: 'DEBIT',
            accountIdentityId: debitAccount,
            dimensions:
              levelId && valueId ? [{ levelIdentityId: levelId, valueId }] : undefined,
          },
          { role: 'CREDIT', accountIdentityId: creditAccount },
        ],
        businessDate,
        amount: amount.trim(),
        documentCurrencyCode: currency.trim().toUpperCase(),
      };
      setSimulation(await validateEventAccountMappingCandidate(input));
    } catch (err) {
      const code = (err as { details?: { code?: unknown } }).details?.code;
      setError(
        typeof code === 'string'
          ? `اعتبارسنجی رد شد: ${code}`
          : err instanceof Error
            ? err.message
            : 'اعتبارسنجی با خطا مواجه شد.'
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <FinancialCard testId={`financial-settings-section-${section.key}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-foreground">{section.title}</h3>
          <p className="text-sm text-muted-foreground">{section.description}</p>
        </div>
        <FinancialBadge tone="info" testId="financial-mapping-state">
          پیش‌نمایش — بدون ذخیره‌سازی
        </FinancialBadge>
      </header>

      <p className="mt-3 text-xs text-muted-foreground" data-testid="financial-mapping-note">
        این فرم فقط اعتبارسنجی می‌کند: هیچ سند حسابداری ثبت نمی‌شود، هیچ شماره سندی مصرف نمی‌شود و
        هیچ نگاشتی ذخیره نمی‌شود. ذخیره‌سازی پایدار به مجوز §P§17-A نیاز دارد.
      </p>

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive" data-testid="financial-mapping-error">
          {error}
        </p>
      ) : null}

      {!catalogue || !reference ? (
        <p className="mt-3 text-sm text-muted-foreground">در حال خواندن مرجع منتشرشده…</p>
      ) : !reference.available ? (
        <p className="mt-3 text-sm text-destructive" data-testid="financial-mapping-unavailable">
          اعتبارسنجی ممکن نیست: مرجع منتشرشده در دسترس نیست ({reference.code}).
        </p>
      ) : (
        <form
          className="mt-4 grid gap-3 md:grid-cols-2"
          onSubmit={run}
          data-testid="financial-mapping-form"
        >
          <label className="space-y-1 text-sm">
            <span className="block font-medium">رویداد</span>
            <select
              className="w-full rounded-xl border border-border bg-background px-3 py-2"
              value={eventKey}
              onChange={(inputEvent) => setEventKey(inputEvent.target.value)}
              data-testid="financial-mapping-event"
            >
              {catalogue.sourceEvents.map((event) => (
                <option key={event.key} value={event.key}>
                  {event.title} — {event.sourceType}/{event.sourceState}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">تاریخ سند (YYYY-MM-DD)</span>
            <input
              dir="ltr"
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono"
              value={businessDate}
              onChange={(inputEvent) => setBusinessDate(inputEvent.target.value)}
              data-testid="financial-mapping-date"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">مبلغ (اعشاری دقیق)</span>
            <input
              dir="ltr"
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono"
              value={amount}
              onChange={(inputEvent) => setAmount(inputEvent.target.value)}
              data-testid="financial-mapping-amount"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">ارز سند (پایه: {reference.baseCurrencyCode})</span>
            <input
              dir="ltr"
              required
              maxLength={3}
              className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono uppercase"
              value={currency}
              onChange={(inputEvent) => setCurrency(inputEvent.target.value)}
              data-testid="financial-mapping-currency"
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="block font-medium">دفتر روزنامه (شناسه از accounting_db)</span>
            <input
              dir="ltr"
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono text-xs"
              value={journalId}
              onChange={(inputEvent) => setJournalId(inputEvent.target.value)}
              data-testid="financial-mapping-journal"
            />
            <span className="block text-xs text-muted-foreground">
              Financial این جدول را نمی‌خواند (DR-03)، پس فهرستی برای انتخاب وجود ندارد.
            </span>
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">نسخهٔ قاعده</span>
            <input
              dir="ltr"
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2 font-mono"
              value={ruleVersion}
              onChange={(inputEvent) => setRuleVersion(inputEvent.target.value)}
              data-testid="financial-mapping-rule-version"
            />
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">حساب بدهکار</span>
            <select
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2"
              value={debitAccount}
              onChange={(inputEvent) => setDebitAccount(inputEvent.target.value)}
              data-testid="financial-mapping-debit"
            >
              <option value="">— انتخاب کنید —</option>
              {reference.postingAccounts.map((account) => (
                <option key={account.accountIdentityId} value={account.accountIdentityId}>
                  {account.code} — {account.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">حساب بستانکار</span>
            <select
              required
              className="w-full rounded-xl border border-border bg-background px-3 py-2"
              value={creditAccount}
              onChange={(inputEvent) => setCreditAccount(inputEvent.target.value)}
              data-testid="financial-mapping-credit"
            >
              <option value="">— انتخاب کنید —</option>
              {reference.postingAccounts.map((account) => (
                <option key={account.accountIdentityId} value={account.accountIdentityId}>
                  {account.code} — {account.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">سطح تفصیلی (اختیاری)</span>
            <select
              className="w-full rounded-xl border border-border bg-background px-3 py-2"
              value={levelId}
              onChange={(inputEvent) => {
                setLevelId(inputEvent.target.value);
                setValueId('');
              }}
              data-testid="financial-mapping-level"
            >
              <option value="">— بدون تفصیلی —</option>
              {reference.dimensionLevels.map((level) => (
                <option key={level.levelIdentityId} value={level.levelIdentityId}>
                  {level.ordinal}. {level.title}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 text-sm">
            <span className="block font-medium">مقدار تفصیلی</span>
            <select
              className="w-full rounded-xl border border-border bg-background px-3 py-2"
              value={valueId}
              onChange={(inputEvent) => setValueId(inputEvent.target.value)}
              disabled={!levelId}
              data-testid="financial-mapping-value"
            >
              <option value="">— بدون مقدار —</option>
              {valuesForLevel.map((value) => (
                <option key={value.valueId} value={value.valueId}>
                  {value.code} — {value.title}
                </option>
              ))}
            </select>
          </label>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
              data-testid="financial-mapping-submit"
            >
              {busy ? 'در حال اعتبارسنجی…' : 'اعتبارسنجی و پیش‌نمایش'}
            </button>
          </div>
        </form>
      )}
      {simulation ? <SimulationResult simulation={simulation} /> : null}
    </FinancialCard>
  );
}

/**
 * THE ANSWER, rendered as evidence rather than as approval.
 *
 * The blocks are ordered so the reader sees the verdict, then the lines, then the provenance,
 * then every refusal, then — deliberately last and muted — what could not be checked and what is
 * not stored. A screen that buried «nothing was saved» under a green badge would be the
 * misreading `§A.4` forbids.
 */
function SimulationResult({ simulation }: { simulation: EventAccountMappingSimulation }) {
  const { validation } = simulation;
  return (
    <section className="mt-5 space-y-3" data-testid="financial-mapping-result">
      <div className="flex flex-wrap items-center gap-2">
        <FinancialBadge tone={validation.ok ? 'ok' : 'danger'} testId="financial-mapping-verdict">
          {validation.ok ? 'اعتبارسنجی موفق — قابل انتشار' : 'رد شد'}
        </FinancialBadge>
        <FinancialBadge tone="info" testId="financial-mapping-persisted">
          ذخیره نشد (persisted: false)
        </FinancialBadge>
        <span className="text-xs text-muted-foreground">
          نسخهٔ مرجع:{' '}
          <span dir="ltr" className="font-mono">
            v{simulation.configuration.versionNumber}
          </span>{' '}
          · قاعده:{' '}
          <span dir="ltr" className="font-mono">
            {simulation.ruleVersion}
          </span>
        </span>
      </div>

      {simulation.lines.length > 0 ? (
        <table className="w-full text-sm" data-testid="financial-mapping-lines">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="text-start font-medium">نقش</th>
              <th className="text-start font-medium">حساب</th>
              <th className="text-start font-medium">بدهکار</th>
              <th className="text-start font-medium">بستانکار</th>
            </tr>
          </thead>
          <tbody>
            {simulation.lines.map((line) => (
              <tr key={`${line.role}-${line.accountIdentityId}`}>
                <td className="py-1">{line.role === 'DEBIT' ? 'بدهکار' : 'بستانکار'}</td>
                <td className="py-1">
                  {line.accountCode} — {line.accountTitle}
                </td>
                <td dir="ltr" className="py-1 font-mono">
                  {line.debit}
                </td>
                <td dir="ltr" className="py-1 font-mono">
                  {line.credit}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border font-medium">
              <td className="py-1" colSpan={2}>
                جمع {simulation.totals.balanced ? '— متوازن' : '— نامتوازن'}
              </td>
              <td dir="ltr" className="py-1 font-mono">
                {simulation.totals.debit}
              </td>
              <td dir="ltr" className="py-1 font-mono">
                {simulation.totals.credit}
              </td>
            </tr>
          </tfoot>
        </table>
      ) : null}
      {simulation.amountProvenance ? (
        <p className="text-xs text-muted-foreground" data-testid="financial-mapping-provenance">
          منبع مبلغ:{' '}
          <span dir="ltr" className="font-mono">
            {simulation.amountProvenance.source}
          </span>{' '}
          از{' '}
          <span dir="ltr" className="font-mono">
            {simulation.amountProvenance.owner}
          </span>{' '}
          —{' '}
          <span dir="ltr" className="font-mono">
            {simulation.amountProvenance.value} {simulation.amountProvenance.currencyCode}
          </span>
        </p>
      ) : null}

      {validation.errors.length > 0 ? (
        <ul className="space-y-1" data-testid="financial-mapping-errors">
          {validation.errors.map((finding, index) => (
            <li key={`${finding.code}-${index}`} className="text-sm text-destructive">
              <span dir="ltr" className="font-mono text-xs">
                {finding.code}
              </span>{' '}
              {finding.field ? `[${finding.field}] ` : ''}
              {finding.message}
            </li>
          ))}
        </ul>
      ) : null}

      {validation.warnings.length > 0 ? (
        <ul className="space-y-1" data-testid="financial-mapping-warnings">
          {validation.warnings.map((finding, index) => (
            <li key={`${finding.code}-${index}`} className="text-sm text-foreground">
              <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                {finding.code}
              </span>{' '}
              {finding.message}
            </li>
          ))}
        </ul>
      ) : null}

      <ul
        className="space-y-1 text-xs text-muted-foreground"
        data-testid="financial-mapping-unverifiable"
      >
        {validation.unverifiable.map((check) => (
          <li key={check.code}>
            <span dir="ltr" className="font-mono">
              {check.code}
            </span>{' '}
            — {check.message}
          </li>
        ))}
        <li>
          ذخیره‌سازی این نگاشت ممکن نیست:{' '}
          <span dir="ltr" className="font-mono">
            {simulation.persistence.blockedBy.join(', ')}
          </span>
        </li>
      </ul>
    </section>
  );
}