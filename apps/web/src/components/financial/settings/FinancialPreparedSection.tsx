'use client';

import { FinancialBadge, FinancialCard } from '@/components/financial/financial-ui';
import type { FinancialSettingsSection } from '@/lib/financial-settings-api';

/**
 * FS-1 — «آماده — فعال‌نشده»: the renderer for the eleven sections whose engine does not exist
 * yet.
 *
 * WHAT THIS COMPONENT IS, AND THE THREE THINGS IT DELIBERATELY IS NOT
 * ------------------------------------------------------------------
 * It is a DESCRIPTION of an agreed section: its title, what it will configure, the permission
 * that will gate it, and the plain statement that it is not available. It is NOT:
 *
 *   1. a form — there is no input, no save, no disabled-looking editor, because a field that
 *      cannot be saved is a promise the product does not keep;
 *   2. a hidden section — the owner can see the whole shape of what Financial will configure,
 *      which is the honest alternative to a settings page that looks complete because its
 *      missing half is invisible;
 *   3. a permission probe — the `managePermission` is DISPLAYED, and whether the caller holds it
 *      is stated in words, because the tab's gate is a union and a single-grant holder is
 *      entitled to know which grant this section waits for.
 *
 * NOTHING HERE READS OR WRITES THE DATABASE. The section is static data from the server's
 * catalogue, so this panel cannot fail, cannot be loading, and cannot contradict the backend.
 */
export function FinancialPreparedSection({
  section,
  canManage,
}: {
  section: FinancialSettingsSection;
  canManage: boolean;
}) {
  return (
    <FinancialCard testId={`financial-settings-section-${section.key}`}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-foreground">{section.title}</h3>
          <p className="text-sm text-muted-foreground">{section.description}</p>
        </div>
        <FinancialBadge tone="muted" testId={`financial-settings-state-${section.key}`}>
          آماده — فعال‌نشده
        </FinancialBadge>
      </header>

      <p
        className="mt-4 text-sm text-foreground"
        data-testid={`financial-settings-prepared-note-${section.key}`}
      >
        این بخش در نقشهٔ راه مالی تعریف شده است، اما موتور اجرایی آن هنوز فعال نشده؛ بنابراین هیچ
        فرم و هیچ ذخیره‌سازی برای آن ارائه نمی‌شود.
      </p>

      <p className="mt-3 text-xs text-muted-foreground">
        مجوز لازم برای پیکربندی این بخش:{' '}
        <span dir="ltr" className="font-mono">
          {section.managePermission}
        </span>{' '}
        — {canManage ? 'این مجوز را دارید.' : 'این مجوز را ندارید.'}
      </p>
    </FinancialCard>
  );
}