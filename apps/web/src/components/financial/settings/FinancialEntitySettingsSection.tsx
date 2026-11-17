'use client';

import * as React from 'react';

import { CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { FinancialCard } from '@/components/financial/financial-ui';
import {
  FINANCIAL_CURRENCY_DISPLAY_POLICY_LABELS,
  FINANCIAL_NUMBER_FORMAT_LABELS,
  FINANCIAL_CALENDAR_SYSTEM_LABELS,
  FINANCIAL_EXCHANGE_RATE_ENTRY_MODE_LABELS,
} from '@/lib/financial-labels';
import {
  createFinancialEntitySettingsVersion,
  updateFinancialEntitySettingsVersion,
  type FinancialEntitySettingsInput,
  type FinancialEntitySettingsView,
  type FinancialSettingsSection,
} from '@/lib/financial-settings-api';
import { FinancialVersionActions } from './FinancialVersionActions';
import { useFinancialConfiguration } from './useFinancialConfiguration';

/**
 * FS-1 — «اطلاعات پایه مالی»: the base financial configuration editor (section 1 of 13).
 *
 * WHAT THE OWNER STATES HERE, AND WHAT IS DELIBERATELY ABSENT
 * ---------------------------------------------------------
 * Six decisions and one optional annotation: the legal name the books are kept under, the base
 * and display currency, how amounts are displayed, how many decimals, which digits, which
 * calendar, and (optionally) the operating unit. NOTHING HERE IS A LEGAL RATE. Tax, insurance and
 * bonus rates are dated facts that change with legislation; they belong to the sections whose
 * engines can store an effective period, and a constant here would be wrong the year the law
 * changed with nobody noticing.
 *
 * THE CURRENCY LIST IS DERIVED, NOT EDITED, and that is a deliberate limit of this phase rather
 * than an oversight: the form states the two codes the product actually uses (base and display)
 * and preserves the labels already stored, so it can never send a list the server would refuse
 * (`exactly one base, and it is the one baseCurrency names`). A full multi-currency editor is FS-3
 * work — it arrives with the exchange-rate table that gives the other rows a purpose.
 *
 * EDITING IS DRAFT-ONLY, AND THE SCREEN SAYS SO. When the scope already has an open draft the form
 * binds to it; otherwise it prefills from the version in force and «ذخیره» OPENS a new draft. A
 * validated or published payload is never editable in place — the backend refuses it with
 * `FINANCIAL_SETTINGS_NOT_EDITABLE`, and a correction is a new version.
 */
export interface FinancialEntitySettingsSectionProps {
  section: FinancialSettingsSection;
  canRead: boolean;
  canManage: boolean;
}

/** The empty starting point, before any version exists. No currency is assumed. */
const EMPTY_PAYLOAD: FinancialEntitySettingsView = {
  legalName: '',
  baseCurrency: '',
  displayCurrency: '',
  currencyDisplayPolicy: 'BASE_UNIT',
  decimalPrecision: 0,
  numberFormat: 'PERSIAN_DIGITS',
  calendarSystem: 'JALALI',
  exchangeRateEntryMode: 'MANUAL',
  activeBranchName: null,
  currencies: [],
};

const asOptions = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/** The platform's field look, declared once so every field in this section matches. */
const FIELD_CLASS =
  'h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-60';

/**
 * Builds the currency list the form will send: the base row the server requires, the display code
 * when it is a different currency, and every other stored row with its label preserved.
 *
 * WHY THIS IS DETERMINISTIC RATHER THAN "send what we loaded": if the owner changes the base
 * currency, the stored row that used to be the base would still claim `isBase` and the server would
 * refuse the payload. Deriving the list from the TWO codes the form owns keeps the invariant true by
 * construction, and a stale row is dropped rather than silently re-flagged.
 */
function buildCurrencies(
  baseCurrency: string,
  displayCurrency: string,
  stored: FinancialEntitySettingsView['currencies']
): FinancialEntitySettingsInput['currencies'] {
  const rows: NonNullable<FinancialEntitySettingsInput['currencies']> = [];
  const labelFor = (code: string) => stored.find((row) => row.code === code)?.label ?? code;

  rows.push({ code: baseCurrency, label: labelFor(baseCurrency), isBase: true });
  if (displayCurrency && displayCurrency !== baseCurrency) {
    rows.push({ code: displayCurrency, label: labelFor(displayCurrency) });
  }
  for (const row of stored) {
    if (row.code === baseCurrency || row.code === displayCurrency) continue;
    rows.push({ code: row.code, label: row.label });
  }
  return rows;
}

export function FinancialEntitySettingsSection({
  section,
  canRead,
  canManage,
}: FinancialEntitySettingsSectionProps) {
  const controller = useFinancialConfiguration('ENTITY_SETTINGS', canRead);
  const { current, draft, history, isLoading, busy, error, refresh, reportFailure } = controller;

  /** The row the form edits: the open draft, or the version in force as a starting point. */
  const bound = draft ?? current;
  const payload = bound?.entitySettings ?? EMPTY_PAYLOAD;

  const [form, setForm] = React.useState<FinancialEntitySettingsView>(payload);
  const [notes, setNotes] = React.useState<string>(bound?.notes ?? '');
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);

  /*
   * The bound version changed (a draft was opened, or the published one was reloaded): rebind the
   * form. Render-phase sync guarded by the RESOLVED id — the same pattern `CoreSettingsCenter` uses
   * for its URL state — keeps this loop-free, because the guard is the value that was applied
   * rather than the inputs that produced it.
   */
  const [syncedId, setSyncedId] = React.useState<string | null>(bound?.id ?? null);
  const boundId = bound?.id ?? null;
  if (boundId !== syncedId) {
    setSyncedId(boundId);
    setForm(payload);
    setNotes(bound?.notes ?? '');
    setSaved(false);
  }

  const set = (patch: Partial<FinancialEntitySettingsView>) =>
    setForm((previous) => ({ ...previous, ...patch }));

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    const baseCurrency = form.baseCurrency.trim().toUpperCase();
    const displayCurrency = form.displayCurrency.trim().toUpperCase();
    const branch = (form.activeBranchName ?? '').trim();
    const body: FinancialEntitySettingsInput = {
      legalName: form.legalName.trim(),
      baseCurrency,
      displayCurrency,
      currencyDisplayPolicy: form.currencyDisplayPolicy,
      decimalPrecision: form.decimalPrecision,
      numberFormat: form.numberFormat,
      calendarSystem: form.calendarSystem,
      exchangeRateEntryMode: form.exchangeRateEntryMode,
      activeBranchName: branch === '' ? null : branch,
      currencies: buildCurrencies(baseCurrency, displayCurrency, form.currencies),
      notes: notes.trim() === '' ? null : notes.trim(),
    };
    try {
      if (draft) await updateFinancialEntitySettingsVersion(draft.id, body);
      else await createFinancialEntitySettingsVersion(body);
      await refresh();
      setSaved(true);
    } catch (err) {
      reportFailure(err);
    } finally {
      setSaving(false);
    }
  };

  const disabled = !canManage || saving || busy;

  return (
    <FinancialCard testId="financial-settings-section-entity-settings">
      <header className="space-y-1">
        <h3 className="text-base font-semibold text-foreground">{section.title}</h3>
        <p className="text-sm text-muted-foreground">{section.description}</p>
      </header>

      {isLoading ? <CoreLoading lines={3} /> : null}

      {error ? (
        <p
          role="alert"
          data-testid="financial-settings-error"
          className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      ) : null}

      {saved ? (
        <p
          data-testid="financial-settings-saved"
          className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300"
        >
          پیش‌نویس ذخیره شد. برای اعمال، نسخه را تأیید و سپس منتشر کنید.
        </p>
      ) : null}

      <form className="mt-5 grid gap-4 sm:grid-cols-2" onSubmit={handleSubmit} noValidate>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="financial-entity-legal-name" className="text-xs text-muted-foreground">
            نام قانونی شرکت
          </label>
          <input
            id="financial-entity-legal-name"
            data-testid="financial-entity-legal-name"
            value={form.legalName}
            maxLength={200}
            required
            disabled={disabled}
            onChange={(event) => set({ legalName: event.target.value })}
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="financial-entity-base-currency" className="text-xs text-muted-foreground">
            واحد پول پایه (ISO)
          </label>
          <input
            id="financial-entity-base-currency"
            data-testid="financial-entity-base-currency"
            dir="ltr"
            maxLength={3}
            required
            disabled={disabled}
            value={form.baseCurrency}
            onChange={(event) => set({ baseCurrency: event.target.value.toUpperCase() })}
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="financial-entity-display-currency"
            className="text-xs text-muted-foreground"
          >
            واحد پول نمایش (ISO)
          </label>
          <input
            id="financial-entity-display-currency"
            data-testid="financial-entity-display-currency"
            dir="ltr"
            maxLength={3}
            required
            disabled={disabled}
            value={form.displayCurrency}
            onChange={(event) => set({ displayCurrency: event.target.value.toUpperCase() })}
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-entity-display-policy-label" className="text-xs text-muted-foreground">
            سیاست نمایش مبلغ
          </span>
          <CoreSelect
            testId="financial-entity-display-policy"
            ariaLabelledBy="financial-entity-display-policy-label"
            value={form.currencyDisplayPolicy}
            options={asOptions(FINANCIAL_CURRENCY_DISPLAY_POLICY_LABELS)}
            disabled={disabled}
            onChange={(value) => set({ currencyDisplayPolicy: value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="financial-entity-decimals" className="text-xs text-muted-foreground">
            تعداد اعشار
          </label>
          <input
            id="financial-entity-decimals"
            data-testid="financial-entity-decimals"
            type="number"
            min={0}
            max={6}
            step={1}
            disabled={disabled}
            value={form.decimalPrecision}
            onChange={(event) =>
              set({ decimalPrecision: Number.parseInt(event.target.value || '0', 10) })
            }
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-entity-number-format-label" className="text-xs text-muted-foreground">
            قالب اعداد
          </span>
          <CoreSelect
            testId="financial-entity-number-format"
            ariaLabelledBy="financial-entity-number-format-label"
            value={form.numberFormat}
            options={asOptions(FINANCIAL_NUMBER_FORMAT_LABELS)}
            disabled={disabled}
            onChange={(value) => set({ numberFormat: value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-entity-calendar-label" className="text-xs text-muted-foreground">
            تقویم مالی
          </span>
          <CoreSelect
            testId="financial-entity-calendar"
            ariaLabelledBy="financial-entity-calendar-label"
            value={form.calendarSystem}
            options={asOptions(FINANCIAL_CALENDAR_SYSTEM_LABELS)}
            disabled={disabled}
            onChange={(value) => set({ calendarSystem: value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-entity-rate-mode-label" className="text-xs text-muted-foreground">
            روش ورود نرخ ارز
          </span>
          <CoreSelect
            testId="financial-entity-rate-mode"
            ariaLabelledBy="financial-entity-rate-mode-label"
            value={form.exchangeRateEntryMode}
            options={asOptions(FINANCIAL_EXCHANGE_RATE_ENTRY_MODE_LABELS)}
            disabled={disabled}
            onChange={(value) => set({ exchangeRateEntryMode: value })}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="financial-entity-branch" className="text-xs text-muted-foreground">
            شعبه/واحد فعال (اختیاری)
          </label>
          <input
            id="financial-entity-branch"
            data-testid="financial-entity-branch"
            maxLength={200}
            disabled={disabled}
            value={form.activeBranchName ?? ''}
            onChange={(event) => set({ activeBranchName: event.target.value })}
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="financial-entity-notes" className="text-xs text-muted-foreground">
            توضیح نسخه (اختیاری)
          </label>
          <input
            id="financial-entity-notes"
            data-testid="financial-entity-notes"
            maxLength={500}
            disabled={disabled}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className={FIELD_CLASS}
          />
        </div>

        {canManage ? (
          <div className="sm:col-span-2">
            <button
              type="submit"
              data-testid="financial-settings-save"
              disabled={disabled}
              className="inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-40"
            >
              {draft ? 'ذخیرهٔ پیش‌نویس' : 'ایجاد پیش‌نویس جدید'}
            </button>
          </div>
        ) : null}
      </form>

      <div className="mt-6">
        <FinancialVersionActions
          version={bound}
          history={history}
          canManage={canManage}
          busy={saving || busy}
          onValidate={() => {
            if (bound) void controller.validate(bound.id);
          }}
          onApprove={() => {
            if (bound) void controller.approve(bound.id);
          }}
          onPublish={(effectiveFrom) => {
            if (bound) void controller.publish(bound.id, effectiveFrom);
          }}
          onArchive={() => {
            if (bound) void controller.archive(bound.id);
          }}
        />
      </div>
    </FinancialCard>
  );
}