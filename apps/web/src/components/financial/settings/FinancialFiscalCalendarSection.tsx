'use client';

import * as React from 'react';

import { CoreLoading } from '@/components/core/CoreStates';
import { CoreSelect } from '@/components/core/CoreSelect';
import { FinancialCard } from '@/components/financial/financial-ui';
import {
  JALALI_MONTH_NAMES,
  jalaliMonthLength,
  toFaDigits,
  todayJalali,
  type JalaliDate,
} from '@/lib/jalali';
import {
  createFinancialFiscalCalendarVersion,
  updateFinancialFiscalCalendarVersion,
  type FinancialFiscalCalendarInput,
  type FinancialFiscalCalendarView,
  type FinancialSettingsSection,
} from '@/lib/financial-settings-api';
import { FinancialVersionActions } from './FinancialVersionActions';
import { useFinancialConfiguration } from './useFinancialConfiguration';

/**
 * FS-1 — «تقویم و سال مالی»: the fiscal calendar editor (section 2 of 13).
 *
 * THE YEAR IS STATED IN JALALI COMPONENTS, because that is what the owner reads and what the
 * platform computes in: `1404`, month `1`..`12`, day `1`..`31`. The backend validates `startDay`
 * against `jalaliMonthLength(year, month)` — the SAME function this form calls to cap its day
 * field — so «۳۱ اردیبهشت» is refused on both sides by one piece of arithmetic rather than two
 * opinions. The day input's maximum is derived, never a literal.
 *
 * THE ADJUSTMENT PERIOD IS NOT A SEPARATE TOGGLE. Choosing ۱۳ دوره IS choosing the adjustment
 * period: the flag on the wire is derived from the period count, because two independent controls
 * could state `13` periods and "no adjustment period" at once — a contradiction the server refuses
 * (`periodCount` and `hasAdjustmentPeriod` must agree) and a form should never be able to produce.
 *
 * NOTHING HERE IS A LEGAL DATE. The year start and the period division are structural facts about
 * the tenant's books; the dated statutory rules (tax year, filing deadlines) belong to the tax
 * section, whose engine does not exist yet.
 */
const FIELD_CLASS =
  'h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-ring disabled:cursor-not-allowed disabled:opacity-60';

/** The three period divisions the server accepts, as the owner reads them. */
const PERIOD_OPTIONS = [
  { value: '12', label: 'ماهانه — ۱۲ دوره' },
  { value: '13', label: 'ماهانه + دوره تعدیلی — ۱۳ دوره' },
  { value: '4', label: 'فصلی — ۴ دوره' },
];

const MONTH_OPTIONS = JALALI_MONTH_NAMES.map((label, index) => ({
  value: String(index + 1),
  label: `${toFaDigits(index + 1)} — ${label}`,
}));

/** The starting point before any version exists: the platform's current Jalali year, month 1. */
function defaultValue(today: JalaliDate = todayJalali()): FinancialFiscalCalendarView {
  // The year comes from the platform's OWN Jalali clock (`todayJalali`), not from a locale guess:
  // a default that disagreed with the calendar module would open the form in a year the rest of the
  // product never shows. It is only a STARTING POINT — the owner states the fiscal year.
  return {
    fiscalYear: today.jy,
    startMonth: 1,
    startDay: 1,
    periodCount: 12,
    hasAdjustmentPeriod: false,
  };
}

export function FinancialFiscalCalendarSection({
  section,
  canRead,
  canManage,
}: {
  section: FinancialSettingsSection;
  canRead: boolean;
  canManage: boolean;
}) {
  const controller = useFinancialConfiguration('FISCAL_CALENDAR', canRead);
  const { current, draft, history, isLoading, busy, error, refresh, reportFailure } = controller;

  const bound = draft ?? current;
  const payload = bound?.fiscalCalendar ?? defaultValue();

  const [form, setForm] = React.useState<FinancialFiscalCalendarView>(payload);
  const [notes, setNotes] = React.useState<string>(bound?.notes ?? '');
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);

  const [syncedId, setSyncedId] = React.useState<string | null>(bound?.id ?? null);
  const boundId = bound?.id ?? null;
  if (boundId !== syncedId) {
    setSyncedId(boundId);
    setForm(payload);
    setNotes(bound?.notes ?? '');
    setSaved(false);
  }

  const set = (patch: Partial<FinancialFiscalCalendarView>) =>
    setForm((previous) => ({ ...previous, ...patch }));

  /*
   * THE MONTH'S REAL LENGTH, capped as the owner types. The same function the server validates with
   * answers here, so «۳۱ اردیبهشت» cannot even be submitted: the day field's `max` is this number and
   * the hint below the form states it. When the year or the month changes and the current day no
   * longer exists, the day is CLAMPED rather than left invalid — the alternative is a form whose
   * visible value the server would refuse.
   */
  const monthLength = jalaliMonthLength(form.fiscalYear, form.startMonth);
  const selectMonth = (value: string) => {
    const startMonth = Number.parseInt(value, 10);
    const length = jalaliMonthLength(form.fiscalYear, startMonth);
    set({ startMonth, startDay: Math.min(form.startDay, length) });
  };
  const selectYear = (value: string) => {
    const fiscalYear = Number.parseInt(value || '0', 10);
    if (!Number.isFinite(fiscalYear)) return;
    const length = jalaliMonthLength(fiscalYear, form.startMonth);
    set({ fiscalYear, startDay: Math.min(form.startDay, length) });
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    const periodCount = form.periodCount;
    const body: FinancialFiscalCalendarInput = {
      fiscalYear: form.fiscalYear,
      startMonth: form.startMonth,
      startDay: form.startDay,
      periodCount,
      // Derived, never independently stated: 13 periods IS the adjustment period.
      hasAdjustmentPeriod: periodCount === 13,
      notes: notes.trim() === '' ? null : notes.trim(),
    };
    try {
      if (draft) await updateFinancialFiscalCalendarVersion(draft.id, body);
      else await createFinancialFiscalCalendarVersion(body);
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
    <FinancialCard testId="financial-settings-section-fiscal-calendar">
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
        <div className="flex flex-col gap-1">
          <label htmlFor="financial-calendar-year" className="text-xs text-muted-foreground">
            سال مالی (هجری شمسی)
          </label>
          <input
            id="financial-calendar-year"
            data-testid="financial-calendar-year"
            type="number"
            min={1300}
            max={1500}
            step={1}
            disabled={disabled}
            value={form.fiscalYear}
            onChange={(event) => selectYear(event.target.value)}
            className={FIELD_CLASS}
          />
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-calendar-month-label" className="text-xs text-muted-foreground">
            ماه آغاز سال مالی
          </span>
          <CoreSelect
            testId="financial-calendar-month"
            ariaLabelledBy="financial-calendar-month-label"
            value={String(form.startMonth)}
            options={MONTH_OPTIONS}
            disabled={disabled}
            onChange={selectMonth}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="financial-calendar-day" className="text-xs text-muted-foreground">
            روز آغاز سال مالی
          </label>
          <input
            id="financial-calendar-day"
            data-testid="financial-calendar-day"
            type="number"
            min={1}
            max={monthLength}
            step={1}
            disabled={disabled}
            value={form.startDay}
            onChange={(event) => set({ startDay: Number.parseInt(event.target.value || '1', 10) })}
            className={FIELD_CLASS}
          />
          <span
            className="text-xs text-muted-foreground"
            data-testid="financial-calendar-month-length"
          >
            این ماه {toFaDigits(monthLength)} روز دارد.
          </span>
        </div>

        <div className="flex flex-col gap-1">
          <span id="financial-calendar-periods-label" className="text-xs text-muted-foreground">
            تقسیم دوره‌های حسابداری
          </span>
          <CoreSelect
            testId="financial-calendar-periods"
            ariaLabelledBy="financial-calendar-periods-label"
            value={String(form.periodCount)}
            options={PERIOD_OPTIONS}
            disabled={disabled}
            onChange={(value) => {
              const periodCount = Number.parseInt(value, 10);
              set({ periodCount, hasAdjustmentPeriod: periodCount === 13 });
            }}
          />
        </div>
      <div className="flex flex-col gap-1 sm:col-span-2">
          <label htmlFor="financial-calendar-notes" className="text-xs text-muted-foreground">
            توضیح نسخه (اختیاری)
          </label>
          <input
            id="financial-calendar-notes"
            data-testid="financial-calendar-notes"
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