'use client';

import * as React from 'react';
import { Alert } from '@/components/ui/alert';
import {
  Bell,
  Check,
  Gauge,
  Minimize2,
  MonitorSmartphone,
  Moon,
  Rows,
  Sun,
  Type,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePreferences } from '@/components/providers/PreferenceProvider';
import { pageTitleFor } from './core-nav';
import {
  DENSITY_LABELS,
  MAX_NAV_FAVORITES,
  MOTION_LABELS,
  TEXT_SCALE_LABELS,
  TEXT_SCALE_STEPS,
  THEME_LABELS,
  WINDOWS_NOTIFICATION_BATCH_STEPS,
  type MotionPreference,
  type TextScaleStep,
  type ThemePreference,
  type UIDensity,
  type WindowsNotificationBatchSize,
} from '@/lib/preferences-api';
import {
  desktopNotificationPermission,
  desktopNotificationsSupported,
  requestDesktopNotificationPermission,
} from '@/lib/desktop-notifications';

/**
 * Phase 49K: the appearance controls — theme, density, text scale, motion — plus the
 * navigation favourites the sidebar star writes.
 *
 * WHY OPTION CARDS (RADIOGROUP) AND NOT A DROPDOWN: the settings redesign reference
 * presents each enumerated choice as a selectable card with icon, description and a
 * check mark. The cards implement the real WAI-ARIA `radiogroup`/`radio` pattern —
 * roving tabindex, arrows move AND select (the radio convention; Left/Right flip
 * under RTL), Home/End jump — so keyboard and screen-reader behaviour stays correct
 * without a native select.
 *
 * WHY EVERY VALUE COMES FROM `preferences` AND NOT FROM `useTheme()`: the theme has two
 * plausible sources — the persisted row and the painted `ThemeProvider` choice. Reading
 * one field from a different place than the other three is how they drift. The provider
 * converges them (`applyToDocument` pushes the server theme onto the document through
 * the SILENT `syncThemeChoice`), so the row is the honest source for all four.
 *
 * WHY THE FIELDSET IS DISABLED WHILE LOADING: before the first read settles the state
 * still holds built-in defaults, while `<html>` may already be painted from the
 * pre-paint cache. Acting on a control in that window would send a value the user never
 * saw. `<fieldset disabled>` covers every descendant button natively, so this needs no
 * per-control prop.
 */

/** Explicit order, so the option list never depends on object key iteration. */
const THEME_ORDER: readonly ThemePreference[] = ['DARK', 'LIGHT', 'SYSTEM'];
const DENSITY_ORDER: readonly UIDensity[] = ['COMFORTABLE', 'COMPACT'];
const MOTION_ORDER: readonly MotionPreference[] = ['SYSTEM', 'REDUCED', 'FULL'];

const THEME_ICONS: Record<ThemePreference, LucideIcon> = {
  DARK: Moon,
  LIGHT: Sun,
  SYSTEM: MonitorSmartphone,
};
const THEME_DESCS: Record<ThemePreference, string> = {
  DARK: 'کاهش خستگی چشم در محیط کم‌نور',
  LIGHT: 'روشنایی بالا برای محیط اداری',
  SYSTEM: 'تابع تنظیم مرورگر و سیستم‌عامل',
};
const DENSITY_ICONS: Record<UIDensity, LucideIcon> = { COMFORTABLE: Rows, COMPACT: Minimize2 };
const DENSITY_DESCS: Record<UIDensity, string> = {
  COMFORTABLE: 'فاصلهٔ بیشتر بین ردیف‌ها و فرم‌ها',
  COMPACT: 'نمایش دادهٔ بیشتر در هر صفحه',
};
const MOTION_ICONS: Record<MotionPreference, LucideIcon> = {
  SYSTEM: MonitorSmartphone,
  REDUCED: Gauge,
  FULL: Zap,
};
const MOTION_DESCS: Record<MotionPreference, string> = {
  SYSTEM: 'با Reduce Motion سیستم‌عامل انیمیشن‌ها لغو می‌شوند',
  REDUCED: 'بازدهی بالاتر در ماشین‌های مجازی و پردازندهٔ ضعیف',
  FULL: 'جلوه‌های حرکتی کامل برای پنل‌ها و نمودار‌ها',
};

/**
 * `UserPreferences.textScale` is typed `number` because it is a numeric column, but only
 * the four enumerated steps have a stylesheet rule and a label. An off-step value would
 * otherwise select NO option, leaving a control that shows the wrong thing and cannot be
 * used to correct it — so it falls back to the visible default instead.
 */
function resolveTextScale(value: number): TextScaleStep {
  return TEXT_SCALE_STEPS.find((step) => step === value) ?? 100;
}

/** Off-step stored values fall back to the visible default — same rule as textScale. */
function resolveBatchSize(value: number): WindowsNotificationBatchSize {
  return (WINDOWS_NOTIFICATION_BATCH_STEPS.find((step) => step === value) ??
    1) as WindowsNotificationBatchSize;
}

const BATCH_SIZE_LABELS: Record<WindowsNotificationBatchSize, string> = {
  1: '۱ مورد',
  2: '۲ مورد',
  3: '۳ مورد',
  4: '۴ مورد',
  5: '۵ مورد',
};

/**
 * The desktop-notification card — the platform's ONE notification preference
 * (items per Windows popup, 1–5) plus the browser-permission technical step,
 * which is a user gesture, not a second preference. No module toggles, no
 * sounds, no quiet hours — deliberately.
 */
function DesktopNotificationsCard({
  value,
  onSelect,
}: {
  value: WindowsNotificationBatchSize;
  onSelect: (size: WindowsNotificationBatchSize) => void;
}) {
  const supported = desktopNotificationsSupported();
  const [permission, setPermission] = React.useState<NotificationPermission | 'unsupported'>(
    desktopNotificationPermission()
  );

  const requestPermission = () => {
    void requestDesktopNotificationPermission().then(setPermission);
  };

  const permissionLabel =
    permission === 'granted'
      ? 'مجوز مرورگر فعال است'
      : permission === 'denied'
        ? 'مجوز مرورگر مسدود است — از تنظیمات مرورگر فعال کنید'
        : permission === 'unsupported'
          ? 'این مرورگر از اعلان دسکتاپ پشتیبانی نمی‌کند'
          : 'مجوز مرورگر هنوز داده نشده است';

  return (
    <SettingsCard
      title="اعلان‌های دسکتاپ ویندوز"
      subtitle="تعداد پیام‌ها و اعلان‌هایی که در هر پنجرهٔ اعلان ویندوز نمایش داده می‌شوند را انتخاب کنید."
      badge={BATCH_SIZE_LABELS[value]}
    >
      <OptionCards
        id="desktop-batch-size"
        label="حداکثر موارد در هر پنجرهٔ اعلان"
        hint="هر دسته به‌صورت یک اعلان جمع‌بندی‌شدهٔ ویندوز نمایش داده می‌شود؛ فهرست کامل همیشه در مرکز اعلان‌ها در دسترس است."
        value={value}
        options={WINDOWS_NOTIFICATION_BATCH_STEPS}
        labelFor={(option) => BATCH_SIZE_LABELS[option]}
        descFor={(option) =>
          option === 1
            ? 'هر اعلان در یک پنجرهٔ جداگانه'
            : `تا ${BATCH_SIZE_LABELS[option]} در یک پنجره`
        }
        iconFor={() => Bell}
        onSelect={(raw) => {
          const parsed = Number(raw);
          const next = WINDOWS_NOTIFICATION_BATCH_STEPS.find((option) => option === parsed);
          if (next) onSelect(next);
        }}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-border p-3">
        <p className="text-xs text-muted-foreground" data-testid="desktop-notify-permission">
          {permissionLabel}
        </p>
        {supported && permission === 'default' ? (
          <button
            type="button"
            onClick={requestPermission}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            فعال‌سازی اعلان‌های دسکتاپ
          </button>
        ) : null}
      </div>
    </SettingsCard>
  );
}

interface OptionCardsProps<T extends string | number> {
  id: string;
  label: string;
  hint: string;
  value: T;
  options: readonly T[];
  labelFor: (option: T) => string;
  descFor: (option: T) => string;
  iconFor: (option: T) => LucideIcon;
  onSelect: (raw: string) => void;
}

/**
 * One labelled radiogroup of selectable cards. `onSelect` receives the RAW string
 * value: the caller owns the narrowing back to its own union, so a stray value can
 * never be cast blindly into a PATCH the server would reject.
 */
function OptionCards<T extends string | number>({
  id,
  label,
  hint,
  value,
  options,
  labelFor,
  descFor,
  iconFor,
  onSelect,
}: OptionCardsProps<T>) {
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const refs = React.useRef<Array<HTMLButtonElement | null>>([]);

  /*
   * WAI-ARIA radio convention: arrows move AND select, Home/End jump to the ends.
   * Under <html dir="rtl"> "forward" is visually LEFT, so the arrow directions flip.
   */
  const handleKey = (index: number) => (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const isRtl = document.documentElement.getAttribute('dir') === 'rtl';
    const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = isRtl ? 'ArrowRight' : 'ArrowLeft';

    let nextIndex: number | null = null;
    if (event.key === forward || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % options.length;
    } else if (event.key === backward || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + options.length) % options.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = options.length - 1;
    }

    if (nextIndex === null || nextIndex === index) return;
    event.preventDefault();
    onSelect(String(options[nextIndex]));
    refs.current[nextIndex]?.focus();
  };

  return (
    <div>
      <p id={labelId} className="text-sm font-medium text-foreground">
        {label}
      </p>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hintId}
        data-testid={id}
        className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        {options.map((option, index) => {
          const OptionIcon = iconFor(option);
          const selected = option === value;
          return (
            <button
              key={String(option)}
              ref={(node) => {
                refs.current[index] = node;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(String(option))}
              onKeyDown={handleKey(index)}
              className={cn(
                'relative flex items-start gap-3 rounded-xl border p-4 text-start transition',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
                selected
                  ? 'border-primary/60 bg-primary/5 shadow-sm'
                  : 'border-border bg-card hover:bg-muted/40'
              )}
            >
              <span
                className={cn(
                  'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
                  selected ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
                )}
              >
                <OptionIcon className="h-4 w-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">
                  {labelFor(option)}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                  {descFor(option)}
                </span>
              </span>
              <span
                className={cn(
                  'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition',
                  selected
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-transparent'
                )}
                aria-hidden
              >
                <Check className="h-3 w-3" />
              </span>
            </button>
          );
        })}
      </div>
      <p id={hintId} className="mt-2 text-xs leading-relaxed text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}

function SettingsCard({
  title,
  subtitle,
  badge,
  children,
}: {
  title: string;
  subtitle: string;
  badge?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>
        </div>
        {badge ? (
          <span className="shrink-0 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
            {badge}
          </span>
        ) : null}
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

export function CoreAppearanceSettings() {
  const {
    preferences,
    loading,
    error,
    persisted,
    setTheme,
    setDensity,
    setTextScale,
    setMotion,
    setWindowsNotificationBatchSize,
    toggleFavorite,
  } = usePreferences();

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-foreground">ظاهر و دسترس‌پذیری</h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            پیکر‌بندی پوسته، تراکم داده‌ها، ابعاد متون و شاخص‌های دسترس‌پذیری — به حساب شما وابسته
            است و در همه دستگاه‌ها همگام می‌شود.
          </p>
        </div>
        <span className="hidden shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-300 sm:inline-flex">
          همگام‌سازی فعال
        </span>
      </div>
      {/*
        A failed READ is reported but not blocking: the pre-paint appearance is still on
        screen and the controls still work, so hiding them would remove the only way to
        fix an appearance the user dislikes.
      */}
      {error ? <Alert type="warning" message={error} /> : null}

      {/*
        Anonymous is a real state, not an error (the provider serves defaults and sends
        nothing). Saying so is honest; pretending the change was saved is not.
      */}
      {!persisted && !loading ? (
        <Alert
          type="info"
          message="برای ذخیره شدن این تنظیمات وارد حساب خود شوید. تغییرات فعلاً فقط در این مرورگر اعمال می‌شود."
        />
      ) : null}

      <fieldset
        disabled={loading}
        data-testid="appearance-fieldset"
        className="space-y-5 border-0 p-0"
      >
        <legend className="sr-only">تنظیمات ظاهر</legend>

        <SettingsCard
          title="تم و پوسته بصری"
          subtitle="تعیین پس‌زمینه، نورپردازی محیط کار و کنتراست کلی رابط"
          badge={THEME_LABELS[preferences.theme]}
        >
          <OptionCards
            id="appearance-theme"
            label="پوسته"
            hint="«هماهنگ با سیستم» از تنظیم روشن/تیره دستگاه پیروی می‌کند و با تغییر آن به‌روز می‌شود."
            value={preferences.theme}
            options={THEME_ORDER}
            labelFor={(option) => THEME_LABELS[option]}
            descFor={(option) => THEME_DESCS[option]}
            iconFor={(option) => THEME_ICONS[option]}
            onSelect={(raw) => {
              const next = THEME_ORDER.find((option) => option === raw);
              if (next) setTheme(next);
            }}
          />
        </SettingsCard>

        <SettingsCard
          title="تراکم نمایش داده‌ها (Density)"
          subtitle="کنترل فواصل خطوط، جداول انبوه و فرم‌های ورود اطلاعات"
          badge={DENSITY_LABELS[preferences.density]}
        >
          <OptionCards
            id="appearance-density"
            label="تراکم نمایش"
            hint="حالت فشرده ارتفاع ردیف‌ها و فاصله‌ها را کم می‌کند تا اطلاعات بیشتری در یک صفحه جا شود."
            value={preferences.density}
            options={DENSITY_ORDER}
            labelFor={(option) => DENSITY_LABELS[option]}
            descFor={(option) => DENSITY_DESCS[option]}
            iconFor={(option) => DENSITY_ICONS[option]}
            onSelect={(raw) => {
              const next = DENSITY_ORDER.find((option) => option === raw);
              if (next) setDensity(next);
            }}
          />
          {/*
            Honest live preview: the row below uses the SAME `min-h-core-row` custom
            property the whole app's tables use, so it really does shrink/grow when
            the density pref changes — a preview that cannot lie.
          */}
          <div className="mt-4 rounded-xl border border-dashed border-border p-3">
            <p className="text-[11px] text-muted-foreground">پیش‌نمایش زنده سطر جدول</p>
            <div className="mt-2 flex min-h-core-row items-center justify-between rounded-lg border border-border bg-muted/30 px-3 text-xs">
              <span className="font-medium text-foreground">سطر نمونه</span>
              <span className="text-muted-foreground">دادهٔ جدول</span>
            </div>
          </div>
        </SettingsCard>

        <SettingsCard
          title="اندازه قلم و تایپوگرافی"
          subtitle="تنظیم بزرگ‌نمایی متن مستقل از مقیاس مرورگر — قلم فعال سازمانی: وزیرمتن"
          badge={`${resolveTextScale(preferences.textScale)}٪`}
        >
          <OptionCards
            id="appearance-text-scale"
            label="اندازه متن"
            hint="اندازه پایه متن را نسبت به تنظیم مرورگر شما بزرگ می‌کند؛ تنظیم خود مرورگر باز‌نویسی نمی‌شود."
            value={resolveTextScale(preferences.textScale)}
            options={TEXT_SCALE_STEPS}
            labelFor={(option) => `${TEXT_SCALE_LABELS[option]} (${option}٪)`}
            descFor={() => 'اندازهٔ پایهٔ متن در کل رابط'}
            iconFor={() => Type}
            onSelect={(raw) => {
              // Parsed, then matched against the enumerated steps — never rounded. The
              // server refuses an off-step value, so offering only these four is the
              // contract, not a convenience.
              const parsed = Number(raw);
              const next = TEXT_SCALE_STEPS.find((option) => option === parsed);
              if (next) setTextScale(next);
            }}
          />
        </SettingsCard>

        <SettingsCard
          title="پویا‌پذیری و انیمیشن‌ها"
          subtitle="کنترل انیمیشن‌های پنل‌ها، کادرهای بازشو و نشان‌های بارگذاری پویا"
          badge={MOTION_LABELS[preferences.motion]}
        >
          <OptionCards
            id="appearance-motion"
            label="انیمیشن"
            hint="«کاهش انیمیشن» حتی اگر دستگاه چنین تنظیمی نداشته باشد اعمال می‌شود، و «انیمیشن کامل» تنظیم سراسری دستگاه را برای این پلتفرم لغو می‌کند."
            value={preferences.motion}
            options={MOTION_ORDER}
            labelFor={(option) => MOTION_LABELS[option]}
            descFor={(option) => MOTION_DESCS[option]}
            iconFor={(option) => MOTION_ICONS[option]}
            onSelect={(raw) => {
              const next = MOTION_ORDER.find((option) => option === raw);
              if (next) setMotion(next);
            }}
          />
        </SettingsCard>

        <DesktopNotificationsCard
          value={resolveBatchSize(preferences.windowsNotificationBatchSize)}
          onSelect={setWindowsNotificationBatchSize}
        />
      </fieldset>

      {/*
        NAVIGATION. The same preference the sidebar star writes, shown here because the
        star is the ONLY place it could be managed from until now — and a favourite whose
        row scrolled out of the rail, or that was added by mistake, had no other exit.
        There is no "add" control on purpose: adding needs a nav target to point at, which
        is what the rail already provides. A free-text field here would be a way to store
        an arbitrary URL, which the server refuses anyway.

        The list is already permission-filtered: the server re-filters `navFavorites`
        against live RBAC on every read, so a revoked target never reaches this render.

        ui-redesign: the feature is OPT-IN (default OFF) and its switch lives in the
        «ناوبری» platform tab. While disabled this management block hides entirely —
        its remove buttons would silently no-op (the provider refuses the write), which
        is worse than not showing them. The stored list survives; it reappears here and
        in the rail when the feature is re-enabled.
      */}
      {preferences.navFavoritesEnabled ? (
        <section className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6">
          <h3 id="navigation-favorites-heading" className="text-sm font-semibold text-foreground">
            پیوند‌های دلخواه ناوبری
          </h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {`با ستاره کنار هر ردیف در نوار کناری می‌توانید حداکثر ${MAX_NAV_FAVORITES} پیوند را بالای منو سنجاق کنید (${preferences.navFavorites.length} از ${MAX_NAV_FAVORITES}).`}
          </p>

          {preferences.navFavorites.length === 0 ? (
            <p className="mt-3 text-xs text-muted-foreground" data-testid="favorites-empty">
              هنوز پیوند دلخواهی انتخاب نکرده‌اید.
            </p>
          ) : (
            <ul
              className="mt-3 space-y-1.5"
              aria-labelledby="navigation-favorites-heading"
              data-testid="favorites-list"
            >
              {preferences.navFavorites.map((href) => (
                <li
                  key={href}
                  data-testid="favorite-entry"
                  className="flex min-h-core-row items-center justify-between gap-3 rounded-xl border border-border px-3"
                >
                  {/*
                    `pageTitleFor` is the nav catalogue's own label lookup, so the name here is
                    the name in the rail. Its generic fallback is unreachable in practice: the
                    server only stores hrefs that exist in `NAV_TARGETS`, so every entry that
                    reaches this list has a catalogue label.
                  */}
                  <span className="min-w-0 truncate text-sm text-foreground">
                    {pageTitleFor(href)}
                  </span>
                  <button
                    type="button"
                    data-testid="favorite-remove"
                    aria-label={`حذف «${pageTitleFor(href)}» از پیوند‌های دلخواه`}
                    onClick={() => toggleFavorite(href)}
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
