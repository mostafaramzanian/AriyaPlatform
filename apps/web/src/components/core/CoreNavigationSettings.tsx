'use client';

import { Alert } from '@/components/ui/alert';
import { usePreferences } from '@/components/providers/PreferenceProvider';

/**
 * ui-redesign: «ناوبری» — the platform-settings tab for the two OPT-IN sidebar
 * personalization features, «پیوند‌های دلخواه» and «بازدید‌های اخیر».
 *
 * BOTH DEFAULT TO OFF — at every layer: the Prisma column default, the API's
 * normalization fallback, `PREFERENCE_DEFAULTS` in the client, and the provider's
 * gating of `toggleFavorite`/`recordVisit`. A user who never opens this tab has
 * neither a favourites group, nor a recent-visits group, nor star affordances in
 * the rail.
 *
 * WHY NO PERMISSION GATE: every other platform tab administers tenant state and is
 * hidden behind `admin.*`/`commerce.read`. These two flags are per-user preferences
 * stored under `/me/preferences` — hiding them behind an admin permission would make
 * the feature unreachable for the exact users it exists for. The tab sits in the
 * «پلتفرم» group by product decision; the API stays authoritative over what is
 * persisted.
 *
 * Disabling a feature does NOT delete its stored list — the rail reads it as empty
 * and the provider refuses new writes, so re-enabling restores the user's links.
 */

/**
 * A labelled on/off row for an opt-in navigation feature. `role="switch"` is the
 * correct ARIA role for a binary feature toggle (not `checkbox`, which announces a
 * form field); the pill + thumb styling stays token-only for both themes.
 */
function NavFeatureToggle({
  testId,
  label,
  description,
  checked,
  disabled,
  onToggle,
}: {
  testId: string;
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        disabled={disabled}
        onClick={onToggle}
        className={
          'relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200 ' +
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ' +
          'disabled:cursor-not-allowed disabled:opacity-60 ' +
          (checked ? 'bg-primary' : 'bg-muted')
        }
      >
        <span
          aria-hidden="true"
          className={
            'absolute top-0.5 h-5 w-5 rounded-full bg-card shadow transition-[inset-inline-start] duration-200 ' +
            (checked ? 'start-[22px]' : 'start-0.5')
          }
        />
      </button>
    </div>
  );
}

export function CoreNavigationSettings() {
  const {
    preferences,
    loading,
    error,
    persisted,
    setNavFavoritesEnabled,
    setNavRecentEnabled,
  } = usePreferences();

  return (
    <section className="core-card p-core-card md:p-core-card-lg" aria-labelledby="nav-settings-heading">
      <h2 id="nav-settings-heading" className="text-base font-semibold text-foreground">
        قابلیت‌های ناوبری
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        این قابلیت‌ها به‌صورت پیش‌فرض غیر‌فعال هستند و فقط در صورت تمایل شما روشن می‌شوند.
      </p>

      {error ? <Alert type="warning" message={error} className="mt-4" /> : null}

      <div className="mt-4 space-y-2" data-testid="nav-feature-settings">
        <NavFeatureToggle
          testId="nav-favorites-toggle"
          label="پیوند‌های دلخواه"
          description="نشان ستاره کنار هر مسیر فعال می‌شود و صفحات منتخب در بالای نوار کناری نمایش داده می‌شوند."
          checked={preferences.navFavoritesEnabled}
          disabled={loading || !persisted}
          onToggle={() => setNavFavoritesEnabled(!preferences.navFavoritesEnabled)}
        />
        <NavFeatureToggle
          testId="nav-recent-toggle"
          label="بازدید‌های اخیر"
          description="آخرین صفحاتی که بازدید کرده‌اید در نوار کناری فهرست می‌شوند تا بازگشت به آن‌ها سریع‌تر شود."
          checked={preferences.navRecentEnabled}
          disabled={loading || !persisted}
          onToggle={() => setNavRecentEnabled(!preferences.navRecentEnabled)}
        />
      </div>

      {!persisted && !loading ? (
        <p className="mt-4 text-xs text-muted-foreground" data-testid="nav-settings-anonymous">
          برای فعال کردن این قابلیت‌ها وارد حساب خود شوید.
        </p>
      ) : null}
    </section>
  );
}
