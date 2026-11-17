'use client';

import * as React from 'react';

import { FinancialBadge } from '@/components/financial/financial-ui';
import { JalaliDateInput } from '@/components/ui/jalali-date-input';
import {
  financialConfigurationStatusLabel,
  financialConfigurationStatusTone,
} from '@/lib/financial-labels';
import type { FinancialConfigurationVersion } from '@/lib/financial-settings-api';

/**
 * FS-1 — the lifecycle bar both configuration editors share.
 *
 * THE BUTTONS COME FROM THE SERVER'S OWN VERDICT. `canValidate` / `canApprove` / `canPublish` /
 * `canArchive` are
 * computed on the wire from the SAME transition table the service enforces, so a disabled button
 * here agrees with a 409 there by construction rather than by a second copy of the rules. The
 * component adds exactly ONE client-side condition, and it is a UX one: a caller without
 * `financial.settings.manage` sees no action at all (the backend would answer 403, and offering a
 * button that can only fail is not an affordance).
 *
 * THE PUBLISH DATE IS PICKED IN JALALI AND SENT AS AN ISO DAY. `JalaliDateInput` keeps the
 * Gregorian `YYYY-MM-DD` contract while showing شمسی, which is the split the wire needs: the
 * operator reads ۱۴۰۴/۰۸/۲۱, the request carries 2026-11-12, and the server stores that day
 * without a timezone conversion (see `parseEffectiveDate`).
 *
 * THE HISTORY IS THE POINT OF VERSIONING. It lists every revision with its own interval, so
 * "which one governs today" is answered by a visible date range rather than by trusting the newest
 * row: a version effective from next month is listed, and the one with an open end is in force.
 */
export interface FinancialVersionActionsProps {
  /** The version in force (`null` when the tenant has never published one). */
  version: FinancialConfigurationVersion | null;
  /** Every version of the scope, newest first. */
  history: readonly FinancialConfigurationVersion[];
  canManage: boolean;
  busy: boolean;
  onValidate: () => void;
  onApprove: () => void;
  onPublish: (effectiveFrom: string) => void;
  onArchive: () => void;
}

/** Today as `YYYY-MM-DD`, the day the publish field starts from. */
function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** «از … تا …» — the interval a version governs, or the fact that it has none yet. */
function intervalLabel(version: FinancialConfigurationVersion): string {
  if (!version.effectiveFrom) return 'هنوز تاریخ اعتبار ندارد';
  const from = new Date(version.effectiveFrom).toLocaleDateString('fa-IR');
  if (!version.effectiveTo) return `از ${from} — تا کنون`;
  const to = new Date(version.effectiveTo).toLocaleDateString('fa-IR');
  return `از ${from} تا ${to}`;
}

export function FinancialVersionActions({
  version,
  history,
  canManage,
  busy,
  onValidate,
  onApprove,
  onPublish,
  onArchive,
}: FinancialVersionActionsProps) {
  const [effectiveFrom, setEffectiveFrom] = React.useState<string>(() => todayIso());
  const [confirmArchive, setConfirmArchive] = React.useState(false);

  return (
    <div className="space-y-4" data-testid="financial-settings-lifecycle">
      <div className="rounded-xl border border-border bg-muted/30 p-4">
        {version ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                نسخهٔ در حال اجرا: نسخهٔ {version.versionNumber}
              </span>
              <FinancialBadge
                tone={financialConfigurationStatusTone(version.status)}
                testId="financial-settings-current-status"
              >
                {financialConfigurationStatusLabel(version.status)}
              </FinancialBadge>
              <span className="text-xs text-muted-foreground">{intervalLabel(version)}</span>
            </div>
            {version.notes && (
              <p className="mt-2 text-xs text-muted-foreground">توضیح: {version.notes}</p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="financial-settings-no-current">
            در حال حاضر نسخهٔ منتشرشده‌ای وجود ندارد؛ پیکربندی زمانی اعمال می‌شود که نسخه‌ای منتشر
            شود.
          </p>
        )}
      </div>

      {canManage && version ? (
        <div className="flex flex-wrap items-end gap-3">
          <button
            type="button"
            data-testid="financial-settings-validate"
            disabled={busy || !version.canValidate}
            onClick={onValidate}
            className="inline-flex h-9 items-center rounded-xl border border-border px-3 text-sm font-medium text-foreground transition hover:bg-secondary disabled:opacity-40"
          >
            اعتبارسنجی نسخه
          </button>

          <button
            type="button"
            data-testid="financial-settings-approve"
            disabled={busy || !version.canApprove}
            onClick={onApprove}
            className="inline-flex h-9 items-center rounded-xl border border-border px-3 text-sm font-medium text-foreground transition hover:bg-secondary disabled:opacity-40"
          >
            تأیید نسخه
          </button>

          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <label htmlFor="financial-settings-effective-from">تاریخ اعتبار انتشار</label>
            <JalaliDateInput
              id="financial-settings-effective-from"
              name="effectiveFrom"
              value={effectiveFrom}
              onChange={(event) => setEffectiveFrom(event.target.value)}
              disabled={busy || !version.canPublish}
              className="h-9 w-40 rounded-xl border border-border bg-background px-3 text-sm text-foreground"
            />
          </div>
          <button
            type="button"
            data-testid="financial-settings-publish"
            disabled={busy || !version.canPublish || effectiveFrom.length !== 10}
            onClick={() => onPublish(effectiveFrom)}
            className="inline-flex h-9 items-center rounded-xl bg-primary px-3 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-40"
          >
            انتشار نسخه
          </button>

          {version.canArchive ? (
            confirmArchive ? (
              <span className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="financial-settings-archive-confirm"
                  disabled={busy}
                  onClick={() => {
                    setConfirmArchive(false);
                    onArchive();
                  }}
                  className="inline-flex h-9 items-center rounded-xl border border-destructive/40 bg-destructive/10 px-3 text-sm font-medium text-destructive transition hover:bg-destructive/20 disabled:opacity-40"
                >
                  تأیید بایگانی
                </button>
                <button
                  type="button"
                  data-testid="financial-settings-archive-cancel"
                  onClick={() => setConfirmArchive(false)}
                  className="inline-flex h-9 items-center rounded-xl px-3 text-sm text-muted-foreground hover:bg-secondary"
                >
                  انصراف
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-testid="financial-settings-archive"
                disabled={busy}
                onClick={() => setConfirmArchive(true)}
                className="inline-flex h-9 items-center rounded-xl border border-border px-3 text-sm font-medium text-muted-foreground transition hover:bg-secondary"
              >
                بایگانی نسخه
              </button>
            )
          ) : null}
        </div>
      ) : null}

      {history.length > 0 && (
        <div>
          <h4 className="mb-2 text-sm font-medium text-foreground">تاریخچهٔ نسخه‌ها</h4>
          <ul className="space-y-2" data-testid="financial-settings-history">
            {history.map((item) => (
              <li
                key={item.id}
                data-testid={`financial-settings-history-${item.versionNumber}`}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-border px-3 py-2 text-sm"
              >
                <span className="font-medium text-foreground">نسخهٔ {item.versionNumber}</span>
                <FinancialBadge tone={financialConfigurationStatusTone(item.status)}>
                  {financialConfigurationStatusLabel(item.status)}
                </FinancialBadge>
                <span className="text-xs text-muted-foreground">{intervalLabel(item)}</span>
                {item.supersededById ? (
                  <span className="text-xs text-muted-foreground">جایگزین‌شده توسط نسخهٔ بعدی</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}