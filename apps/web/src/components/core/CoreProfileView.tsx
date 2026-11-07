'use client';

import * as React from 'react';
import Image from 'next/image';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';
import { CoreApiError } from '@/lib/core-http';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  fetchLoginHistory,
  fetchMyProfile,
  fetchSessions,
  removeAvatar,
  revokeSession,
  updateMyProfile,
  uploadAvatar,
  type CoreProfile,
  type LoginHistoryItem,
  type SessionRecord,
} from '@/lib/users-api';
import {
  BadgeCheck,
  Building2,
  CalendarDays,
  CheckCircle2,
  KeyRound,
  Mail,
  MonitorSmartphone,
  Pencil,
  Phone,
  ShieldCheck,
  Trash2,
  Upload,
  User,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useCorePermissions } from './useCorePermissions';
import { CoreError, CoreForbidden, CoreLoading } from './CoreStates';
import { CoreModulesList } from './CoreModulesList';

const STATUS_LABELS: Record<string, string> = {
  EMPLOYEE: 'کارمند',
  VISITOR: 'بازدیدکننده',
  LEAD: 'سرنخ',
  CUSTOMER: 'مشتری',
  PARTNER: 'همکار',
};

function fullName(profile: CoreProfile): string | null {
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim();
  return name.length > 0 ? name : null;
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium' }).format(date);
}

/**
 * Phase 49C-1: the three REAL sections of the former vertical account page —
 * اطلاعات حساب، نشست‌های فعال، تاریخچه ورود — are now an accessible tablist.
 * Phase 49C-4: a fourth tab, ماژول‌های در دسترس, renders the SAME authorised-modules
 * surface the dashboard used to duplicate — the shared `CoreModulesList`, derived
 * from the ONE `useCorePermissions` read this view already performs. No new request,
 * no second module-discovery path.
 *
 * WHAT THE REFACTOR DID NOT CHANGE:
 * - the data contract: the same single mount read (one Promise.all of profile,
 *   sessions, history with their zero-value fallbacks) still feeds every panel,
 *   so switching tabs duplicates NO fetch. Lazy-loading sessions on tab
 *   activation was evaluated and rejected: it would split the verified
 *   load/error contract of the combined read for three same-round-trip requests,
 *   so the existing data behaviour is preserved per the phase contract.
 * - every feature: profile display/edit, avatar upload/remove, revoke, status,
 *   roles, creation date, and the loading/403/error states (which still gate the
 *   whole view) are the same markup inside the panels.
 *
 * WHAT DID CHANGE: presentation only. The active tab is URL-addressable
 * (`/home/profile?tab=sessions`, and since 49C-4 `?tab=modules`) so refresh and
 * back/forward restore it.
 */
type AccountTabId = 'profile' | 'sessions' | 'login-history' | 'modules';

const ACCOUNT_TABS: ReadonlyArray<{ id: AccountTabId; label: string; icon: LucideIcon }> = [
  { id: 'profile', label: 'مشخصات حساب', icon: BadgeCheck },
  { id: 'sessions', label: 'نشست‌های فعال', icon: MonitorSmartphone },
  { id: 'login-history', label: 'تاریخچه ورود', icon: ShieldCheck },
  { id: 'modules', label: 'ماژول‌های در دسترس', icon: KeyRound },
];

/** Unknown or missing tab params resolve to the profile tab, mirroring the old page. */
function resolveAccountTab(raw: string | null): AccountTabId {
  return ACCOUNT_TABS.some((tab) => tab.id === raw) ? (raw as AccountTabId) : 'profile';
}

export function CoreProfileView() {
  const { isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);
  const { highestRole, roles } = rbac;

  /**
   * Same rule as the sidebar and the dashboard widgets: enforce the permission
   * filter only once RBAC has actually answered, so a transient failure hides
   * nothing and the backend still answers 403 on navigation.
   */
  const enforcePermissions = !rbac.isLoading && !rbac.error;

  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [profile, setProfile] = React.useState<CoreProfile | null>(null);
  const [sessions, setSessions] = React.useState<SessionRecord[]>([]);
  const [history, setHistory] = React.useState<LoginHistoryItem[]>([]);
  // Captured when the data lands so render-time "last 30 days" maths never calls
  // Date.now() during render (react-hooks purity rule).
  const [loadedAt, setLoadedAt] = React.useState<number | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isSaving, setIsSaving] = React.useState(false);
  const [isEditing, setIsEditing] = React.useState(false);
  const [draft, setDraft] = React.useState({ firstName: '', lastName: '', phone: '' });
  const [avatarBusy, setAvatarBusy] = React.useState(false);
  const [error, setError] = React.useState<{ message: string; status: number | null } | null>(null);
  // Re-arms loading/cleared in every reload handler below (same commit as the
  // token bump), so the profile effect needs no in-effect setter resets. First
  // mount is covered by the initial `isLoading: true`.
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  /*
   * Tab state. The URL param is the addressable source: it is read for the
   * initial render and re-applied whenever it changes (back/forward), while
   * clicks update a local copy so switching never waits on the replace
   * round-trip. `replace`, not `push`: a tab is presentation state, not a
   * history entry the back button should replay one click at a time.
   */
  const tabParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = React.useState<AccountTabId>(() => resolveAccountTab(tabParam));

  // Re-apply on param change (back/forward) during render, guarded by the
  // previous value — never as an effect-body setter
  // (`react-hooks/set-state-in-effect`). Clicks go through `selectTab` below,
  // which updates the URL first, so by the time the param resolves the state
  // already matches. Mount is a no-op (identity equal).
  const [prevTabParam, setPrevTabParam] = React.useState(tabParam);
  if (prevTabParam !== tabParam) {
    setPrevTabParam(tabParam);
    setActiveTab(resolveAccountTab(tabParam));
  }

  /*
   * Phase 49C-4: with four labels the ACTIVE tab can sit outside the tablist's
   * own scrollable viewport on the narrowest phones (it is the fourth button in
   * an RTL strip). Bring it into view whenever the selection changes — from a
   * click, a keyboard move, or a direct `?tab=` load. `nearest/nearest` keeps
   * the PAGE itself from scrolling: only the tablist moves.
   */
  React.useEffect(() => {
    const index = ACCOUNT_TABS.findIndex((tab) => tab.id === activeTab);
    // Optional call: jsdom (and any exotic embedder) does not implement
    // scrollIntoView, and a missing method must never break tab selection.
    tabRefs.current[index]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab]);

  const selectTab = React.useCallback(
    (id: AccountTabId) => {
      if (id === activeTab) return;
      setActiveTab(id);
      router.replace(`${pathname ?? '/home/profile'}?tab=${id}`, { scroll: false });
    },
    [activeTab, pathname, router]
  );

  /*
   * Arrow-key movement between tabs (WAI-ARIA Authoring Practices). Under
   * <html dir="rtl"> "forward" is visually LEFT, so the arrow directions flip
   * instead of fighting the reading order. Home/End jump to the ends.
   */
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);

  const handleTablistKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const currentIndex = ACCOUNT_TABS.findIndex((tab) => tab.id === activeTab);
    const isRtl = document.documentElement.getAttribute('dir') === 'rtl';
    const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = isRtl ? 'ArrowRight' : 'ArrowLeft';

    let nextIndex: number | null = null;
    if (event.key === forward) {
      nextIndex = (currentIndex + 1) % ACCOUNT_TABS.length;
    } else if (event.key === backward) {
      nextIndex = (currentIndex - 1 + ACCOUNT_TABS.length) % ACCOUNT_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = ACCOUNT_TABS.length - 1;
    }

    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(ACCOUNT_TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  };

  React.useEffect(() => {
    let active = true;

    Promise.all([
      fetchMyProfile(),
      fetchSessions().catch(() => []),
      fetchLoginHistory().catch(() => []),
    ])
      .then(([data, sessionData, historyData]) => {
        if (!active) return;
        setProfile(data);
        setSessions(sessionData);
        setHistory(historyData);
        setLoadedAt(Date.now());
        setDraft({
          firstName: data.firstName ?? '',
          lastName: data.lastName ?? '',
          phone: data.phone ?? '',
        });
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setProfile(null);
        setError({
          message: err instanceof Error ? err.message : 'دریافت اطلاعات حساب با خطا مواجه شد.',
          status: err instanceof CoreApiError ? err.status : null,
        });
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [reloadToken]);

  const saveProfile = async () => {
    if (!profile) return;
    setIsSaving(true);
    try {
      const next = await updateMyProfile({
        firstName: draft.firstName || null,
        lastName: draft.lastName || null,
        phone: draft.phone || null,
      });
      setProfile(next);
      setDraft({
        firstName: next.firstName ?? '',
        lastName: next.lastName ?? '',
        phone: next.phone ?? '',
      });
      setIsEditing(false);
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'ذخیره اطلاعات حساب با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const onAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAvatarBusy(true);
    try {
      const next = await uploadAvatar(file);
      setProfile(next);
      // The profile is already updated above; re-read everything else (sessions,
      // history, read-freshness) through the hook: it re-arms loading/cleared,
      // exactly what the removed in-effect arm used to establish.
      reload();
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'بارگذاری تصویر پروفایل با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    } finally {
      setAvatarBusy(false);
      e.target.value = '';
    }
  };

  const onRemoveAvatar = async () => {
    setAvatarBusy(true);
    try {
      const next = await removeAvatar();
      setProfile(next);
      // Same re-read as the upload path above (the removed in-effect arm).
      reload();
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'حذف تصویر پروفایل با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    } finally {
      setAvatarBusy(false);
    }
  };

  const onRevokeSession = async (sessionId: string) => {
    try {
      await revokeSession(sessionId);
      setSessions((items) =>
        items.map((item) => (item.id === sessionId ? { ...item, revoked: true } : item))
      );
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : 'لغو نشست با خطا مواجه شد.',
        status: err instanceof CoreApiError ? err.status : null,
      });
    }
  };

  if (isLoading) {
    return (
      <div className="core-card p-core-card">
        <CoreLoading label="در حال بار‌گذاری اطلاعات حساب..." />
      </div>
    );
  }

  if (error?.status === 403) {
    return <CoreForbidden />;
  }

  if (error || !profile) {
    return (
      <CoreError
        message={error?.message ?? 'اطلاعات حساب یافت نشد.'}
        onRetry={error?.status === 401 ? undefined : reload}
      />
    );
  }

  const name = fullName(profile);
  const activeSessions = sessions.filter((session) => !session.revoked);
  const lastLogin = history.find((item) => item.action === 'login' && item.success) ?? null;
  // Real 30-day successful-login count, measured against the fetch timestamp —
  // never Date.now() during render.
  const recentLogins = loadedAt
    ? history.filter((item) => {
        if (!item.success) return false;
        const at = new Date(item.createdAt).getTime();
        return !Number.isNaN(at) && loadedAt - at < 30 * 24 * 60 * 60 * 1000;
      }).length
    : 0;

  const fieldRows: Array<{
    icon: LucideIcon;
    label: string;
    value: React.ReactNode;
    meta?: React.ReactNode;
  }> = [];
  if (name) fieldRows.push({ icon: User, label: 'نام و نام خانوادگی', value: name });
  fieldRows.push({ icon: Mail, label: 'ایمیل', value: profile.email });
  if (profile.phone) fieldRows.push({ icon: Phone, label: 'تلفن', value: profile.phone });
  if (profile.status) {
    fieldRows.push({
      icon: BadgeCheck,
      label: 'وضعیت حساب',
      value: STATUS_LABELS[profile.status] ?? profile.status,
    });
  }
  if (typeof profile.emailVerified === 'boolean') {
    fieldRows.push({
      icon: CheckCircle2,
      label: 'تأیید ایمیل',
      value: profile.emailVerified ? 'تأیید شده' : 'تأیید نشده',
    });
  }
  if (highestRole)
    fieldRows.push({ icon: ShieldCheck, label: 'نقش اصلی', value: highestRole.displayName });
  if (roles.length > 1)
    fieldRows.push({
      icon: KeyRound,
      label: 'همه نقش‌ها',
      value: roles.map((r) => r.displayName).join('، '),
    });
  if (profile.tenantId)
    fieldRows.push({ icon: Building2, label: 'شناسه مستأجر', value: profile.tenantId });
  if (profile.createdAt)
    fieldRows.push({
      icon: CalendarDays,
      label: 'تاریخ ایجاد',
      value: formatDate(profile.createdAt),
    });

  const openEditor = () => {
    if (activeTab !== 'profile') selectTab('profile');
    setIsEditing(true);
  };

  return (
    <div className="space-y-6">
      {/* Hero — the reference's «پیکر‌بندی هویت سازمانی» header with the real id chip. */}
      <section className="relative overflow-hidden rounded-2xl border border-border bg-card p-6 shadow-sm md:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[11px] font-medium tracking-wider text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5">
                <ShieldCheck className="h-3 w-3 text-primary" aria-hidden />
                شناسه کاربر: <span dir="ltr">{profile.id}</span>
              </span>
            </p>
            <h1 className="mt-3 text-xl font-bold text-foreground md:text-2xl">
              مشخصات و امنیت حساب کاربری
            </h1>
            <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
              اطلاعات هویتی، نشست‌های فعال، سابقهٔ ورود و مجوز‌های دسترسی حساب شما در سامانه آریا
            </p>
          </div>
          <button
            type="button"
            onClick={openEditor}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Pencil className="h-4 w-4" aria-hidden />
            ویرایش اطلاعات
          </button>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        {/*
          The reference's left rail is section navigation — this page already HAS
          those sections as the accessible tablist, so the rail IS the tablist
          (role/aria-controls/keyboard unchanged). On mobile it stays a
          horizontally scrolling strip; from lg it stacks vertically.
        */}
        <div
          role="tablist"
          aria-label="بخش‌های حساب"
          className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible"
        >
          {ACCOUNT_TABS.map((tab, index) => {
            const TabIcon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(node) => {
                  tabRefs.current[index] = node;
                  if (active) {
                    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
                  }
                }}
                type="button"
                role="tab"
                id={`account-tab-${tab.id}`}
                aria-selected={active}
                aria-controls={`account-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => selectTab(tab.id)}
                onKeyDown={handleTablistKeyDown}
                className={cn(
                  'flex shrink-0 items-center gap-3 rounded-xl border px-4 py-3 text-start text-sm font-medium transition',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-primary/40 bg-primary/5 text-primary shadow-sm'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground'
                )}
              >
                <span
                  className={cn(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                    active ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                  )}
                >
                  <TabIcon className="h-4 w-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                {tab.id === 'sessions' && activeSessions.length > 0 ? (
                  // aria-hidden so the count never leaks into the tab's accessible name.
                  <span
                    aria-hidden="true"
                    className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300"
                  >
                    {activeSessions.length} برخط
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="min-w-0">
          {activeTab === 'profile' ? (
            <div
              role="tabpanel"
              id="account-panel-profile"
              aria-labelledby="account-tab-profile"
              tabIndex={0}
              className="space-y-6"
            >
              {/* Identity card — real avatar, name, role, status. */}
              <section
                className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm"
                aria-labelledby="profile-identity-heading"
              >
                <div
                  className="h-16 bg-gradient-to-l from-primary/15 via-primary/5 to-transparent"
                  aria-hidden
                />
                <div className="flex flex-col gap-4 p-5 pt-0 md:flex-row md:items-center md:gap-5">
                  <div className="-mt-8 flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-2xl border-4 border-card bg-muted text-xl font-bold text-foreground shadow-sm">
                    {profile.avatarUrl ? (
                      <Image
                        src={profile.avatarUrl}
                        alt="avatar"
                        unoptimized
                        width={80}
                        height={80}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      (name ?? profile.email[0] ?? 'U').toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2
                      id="profile-identity-heading"
                      className="flex flex-wrap items-center gap-2 text-base font-bold text-foreground"
                    >
                      {name ?? profile.email}
                      {highestRole ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                          <ShieldCheck className="h-3 w-3" aria-hidden />
                          {highestRole.displayName}
                        </span>
                      ) : null}
                    </h2>

                    <p className="mt-0.5 truncate text-sm text-muted-foreground">{profile.email}</p>
                    {profile.status ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        <CheckCircle2
                          className="me-1 inline h-3.5 w-3.5 text-emerald-500"
                          aria-hidden
                        />
                        {STATUS_LABELS[profile.status] ?? profile.status}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm transition hover:bg-muted/40">
                      <Upload className="h-4 w-4" aria-hidden />
                      {avatarBusy ? 'در حال بارگذاری…' : 'بارگذاری تصویر'}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={onAvatarChange}
                      />
                    </label>
                    {profile.avatarUrl ? (
                      <button
                        type="button"
                        className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm text-destructive transition hover:bg-destructive/5"
                        onClick={onRemoveAvatar}
                        disabled={avatarBusy}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                        حذف آواتار
                      </button>
                    ) : null}
                  </div>
                </div>
              </section>

              {isEditing ? (
                <section
                  className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                  aria-labelledby="profile-edit-heading"
                >
                  <div className="flex items-center justify-between gap-4">
                    <h2
                      id="profile-edit-heading"
                      className="text-base font-semibold text-foreground"
                    >
                      ویرایش اطلاعات حساب
                    </h2>
                    <button
                      type="button"
                      onClick={() => setIsEditing(false)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:text-foreground"
                      aria-label="بستن"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  <div className="mt-5 grid gap-4 md:grid-cols-2">
                    <label className="space-y-2 text-sm">
                      <span className="font-medium text-foreground">نام</span>
                      <input
                        value={draft.firstName}
                        onChange={(e) => setDraft((d) => ({ ...d, firstName: e.target.value }))}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 transition focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="space-y-2 text-sm">
                      <span className="font-medium text-foreground">نام خانوادگی</span>
                      <input
                        value={draft.lastName}
                        onChange={(e) => setDraft((d) => ({ ...d, lastName: e.target.value }))}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 transition focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <label className="space-y-2 text-sm md:col-span-2">
                      <span className="font-medium text-foreground">تلفن</span>
                      <input
                        value={draft.phone}
                        onChange={(e) => setDraft((d) => ({ ...d, phone: e.target.value }))}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2.5 transition focus:outline-none focus:ring-2 focus:ring-ring"
                      />
                    </label>
                    <div className="flex items-center gap-2 md:col-span-2">
                      <button
                        onClick={saveProfile}
                        disabled={isSaving}
                        className="rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
                      >
                        {isSaving ? 'در حال ذخیره...' : 'ذخیره تغییرات'}
                      </button>
                      <button
                        onClick={() => setIsEditing(false)}
                        className="rounded-lg border border-border px-4 py-2.5 text-sm transition hover:bg-muted/40"
                      >
                        انصراف
                      </button>
                    </div>
                  </div>
                </section>
              ) : (
                <section
                  className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                  aria-labelledby="profile-fields-heading"
                >
                  <h2
                    id="profile-fields-heading"
                    className="text-base font-semibold text-foreground"
                  >
                    اطلاعات شناسنامه‌ای و سازمانی
                  </h2>
                  <dl className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
                    {fieldRows.map((row) => {
                      const RowIcon = row.icon;
                      return (
                        <div key={row.label} className="flex items-start gap-3">
                          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                            <RowIcon className="h-4 w-4" aria-hidden />
                          </span>
                          <div className="min-w-0">
                            <dt className="text-[11px] text-muted-foreground">{row.label}</dt>
                            <dd className="mt-0.5 break-words text-sm font-medium text-foreground">
                              {row.value}
                            </dd>
                          </div>
                        </div>
                      );
                    })}
                  </dl>
                </section>
              )}

              {/* Security summary — every figure real: last success, verified flag,
                  30-day successes. */}
              <section
                className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                aria-labelledby="profile-security-heading"
              >
                <h2
                  id="profile-security-heading"
                  className="flex items-center gap-2 text-base font-semibold text-foreground"
                >
                  <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                  وضعیت امنیت و احراز هویت
                </h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-border bg-muted/30 p-4">
                    <p className="text-[11px] text-muted-foreground">آخرین ورود موفق</p>
                    <p className="mt-1.5 text-sm font-medium text-foreground">
                      {lastLogin ? formatDate(lastLogin.createdAt) : '—'}
                    </p>
                    {lastLogin?.ipAddress ? (
                      <p className="mt-1 truncate text-[11px] text-muted-foreground" dir="ltr">
                        IP: {lastLogin.ipAddress}
                      </p>
                    ) : null}
                  </div>
                  <div className="rounded-xl border border-border bg-muted/30 p-4">
                    <p className="text-[11px] text-muted-foreground">تأیید ایمیل</p>
                    <p className="mt-1.5 text-sm font-medium text-foreground">
                      {typeof profile.emailVerified === 'boolean'
                        ? profile.emailVerified
                          ? 'تأیید شده'
                          : 'تأیید نشده'
                        : '—'}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/30 p-4">
                    <p className="text-[11px] text-muted-foreground">ورود‌های موفق ۳۰ روز اخیر</p>
                    <p className="mt-1.5 text-sm font-medium text-foreground">
                      {recentLogins} عملیات
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => selectTab('login-history')}
                  className="mt-4 text-sm font-medium text-primary transition hover:underline"
                >
                  مشاهده تاریخچه کامل ورود و امنیت
                </button>
              </section>
            </div>
          ) : activeTab === 'sessions' ? (
            <div
              role="tabpanel"
              id="account-panel-sessions"
              aria-labelledby="account-tab-sessions"
              tabIndex={0}
            >
              <section
                className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                aria-labelledby="account-sessions-heading"
              >
                <div className="flex items-center justify-between gap-4">
                  <h2
                    id="account-sessions-heading"
                    className="flex items-center gap-2 text-base font-semibold text-foreground"
                  >
                    <MonitorSmartphone className="h-4 w-4 text-primary" aria-hidden />
                    نشست‌های فعال کاربر
                  </h2>
                  <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {activeSessions.length} نشست فعال
                  </span>
                </div>
                <div className="mt-4 space-y-3">
                  {sessions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">هیچ نشست فعالی ثبت نشده است.</p>
                  ) : (
                    sessions.map((session) => (
                      <div
                        key={session.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-border p-3.5 text-sm transition hover:bg-muted/20"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            className={cn(
                              'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
                              session.revoked
                                ? 'bg-muted text-muted-foreground'
                                : 'bg-primary/10 text-primary'
                            )}
                          >
                            <MonitorSmartphone className="h-4 w-4" aria-hidden />
                          </span>
                          <div className="min-w-0">
                            <div className="font-medium text-foreground">
                              ایجاد: {formatDate(session.createdAt)}
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              انقضا: {formatDate(session.expiresAt)}
                            </div>
                          </div>
                        </div>
                        <button
                          className="shrink-0 rounded-lg border border-border px-3 py-2 text-sm transition hover:bg-muted/40 disabled:opacity-50"
                          onClick={() => onRevokeSession(session.id)}
                          disabled={session.revoked}
                        >
                          {session.revoked ? 'لغو شده' : 'لغو نشست'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          ) : activeTab === 'login-history' ? (
            <div
              role="tabpanel"
              id="account-panel-login-history"
              aria-labelledby="account-tab-login-history"
              tabIndex={0}
            >
              <section
                className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                aria-labelledby="account-history-heading"
              >
                <h2
                  id="account-history-heading"
                  className="flex items-center gap-2 text-base font-semibold text-foreground"
                >
                  <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                  تاریخچه ورود و امنیت
                </h2>
                {history.length === 0 ? (
                  <p className="mt-4 text-sm text-muted-foreground">تاریخچه ورود موجود نیست.</p>
                ) : (
                  <ol className="relative mt-5 space-y-4 border-s-2 border-border ps-5">
                    {history.map((item) => (
                      <li key={item.id} className="relative">
                        <span
                          aria-hidden
                          className={cn(
                            'absolute -start-[26px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-card',
                            item.success ? 'bg-emerald-500' : 'bg-red-500'
                          )}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1.5 font-medium',
                              item.success
                                ? 'text-emerald-600 dark:text-emerald-300'
                                : 'text-red-600 dark:text-red-300'
                            )}
                          >
                            {item.success ? 'موفق' : 'ناموفق'} —{' '}
                            {item.action === 'login' ? 'ورود موفق' : 'ورود ناموفق'}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {formatDate(item.createdAt)}
                          </span>
                        </div>
                        {item.ipAddress ? (
                          <div className="mt-1 text-xs text-muted-foreground" dir="ltr">
                            IP: {item.ipAddress}
                          </div>
                        ) : null}
                        {item.userAgent ? (
                          <div className="mt-0.5 truncate text-xs text-muted-foreground" dir="ltr">
                            {item.userAgent}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>
          ) : activeTab === 'modules' ? (
            <div
              role="tabpanel"
              id="account-panel-modules"
              aria-labelledby="account-tab-modules"
              tabIndex={0}
            >
              <section
                className="rounded-2xl border border-border bg-card p-5 shadow-sm md:p-6"
                aria-labelledby="account-modules-heading"
              >
                <h2
                  id="account-modules-heading"
                  className="flex items-center gap-2 text-base font-semibold text-foreground"
                >
                  <KeyRound className="h-4 w-4 text-primary" aria-hidden />
                  ماژول‌های در دسترس
                </h2>
                <div className="mt-4">
                  <CoreModulesList
                    permissions={rbac.permissions}
                    enforcePermissions={enforcePermissions}
                    roleDisplayName={highestRole?.displayName ?? null}
                  />
                </div>
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
