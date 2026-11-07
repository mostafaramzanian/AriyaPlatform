'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, KeyRound, Lock, Search, ShieldCheck, Unlock } from 'lucide-react';

import { cn } from '@/lib/utils';
import { CORE_NAV, visibleNavGroups, type CoreNavItem, type CoreNavGroup } from './core-nav';
import { CoreEmpty } from './CoreStates';

/**
 * Phase 49C-4: the AUTHORISED-modules presentation, extracted from the dashboard's
 * `modules` widget so the Account Center can render the SAME surface.
 *
 * THIS IS PRESENTATION ONLY. The list is derived — never stored, never fetched — from
 * `visibleNavGroups(CORE_NAV)`: the exact permission-intersection the sidebar uses,
 * against the ONE `GET /rbac` result the page already owns. There is no second module
 * discovery path, no new endpoint and no client-side permission invention: every item
 * is a link whose target still enforces its own server-side authorization, so this
 * surface cannot outlive a route or offer one the caller cannot open.
 *
 * `enforcePermissions` follows the sidebar's rule (enforce only once RBAC has actually
 * answered): while RBAC is loading or after it failed, gated links stay visible rather
 * than vanishing, and the backend still answers 403 — a transient failure must not
 * blank the surface. With `enforce` TRUE and no matching permission, a gated module is
 * filtered out; groups whose every item is filtered disappear entirely.
 *
 * `source` exists for tests and mirrors the `railNavGroups`/`visibleNavGroups`
 * signature; production callers never pass it.
 */

/** Honest access level derived from the item's REAL permission strings. */
type AccessLevel = 'open' | 'read' | 'admin';

function accessLevel(item: CoreNavItem): AccessLevel {
  const perms = [...(item.permission ? [item.permission] : []), ...(item.anyOfPermissions ?? [])];
  if (perms.length === 0) return 'open';
  // An approval/policy/manage gate is a control surface; a pure .read gate is read-only.
  return perms.some((p) => /(approve|policy|manage|write|create|delete|import|export)$/.test(p))
    ? 'admin'
    : 'read';
}

const LEVEL_META: Record<AccessLevel, { label: string; className: string }> = {
  open: { label: 'دسترسی عمومی', className: 'bg-muted text-muted-foreground' },
  read: { label: 'فقط خواندنی', className: 'bg-sky-500/10 text-sky-600 dark:text-sky-300' },
  admin: { label: 'کنترل مدیریتی', className: 'bg-amber-500/10 text-amber-600 dark:text-amber-300' },
};

const FILTERS: ReadonlyArray<{ id: 'all' | AccessLevel; label: string }> = [
  { id: 'all', label: 'همه ماژول‌ها' },
  { id: 'admin', label: 'کنترل مدیریتی' },
  { id: 'read', label: 'فقط خواندنی' },
  { id: 'open', label: 'دسترسی عمومی' },
];

function flattenItems(groups: CoreNavGroup[]): CoreNavItem[] {
  return groups.flatMap((group) => group.items);
}

export function CoreModulesList({
  permissions,
  enforcePermissions,
  emptyMessage = 'ماژول قابل دسترسی برای حساب شما وجود ندارد.',
  source = CORE_NAV,
  roleDisplayName,
}: {
  permissions: string[];
  enforcePermissions: boolean;
  emptyMessage?: string;
  source?: CoreNavGroup[];
  /** Current role label for the access banner; null while RBAC is unanswered. */
  roleDisplayName?: string | null;
}) {
  const groups = React.useMemo(
    () => visibleNavGroups(permissions, enforcePermissions, source),
    [permissions, enforcePermissions, source],
  );

  const [query, setQuery] = React.useState('');
  const [level, setLevel] = React.useState<'all' | AccessLevel>('all');

  const grantedItems = React.useMemo(() => flattenItems(groups), [groups]);
  const totalItems = React.useMemo(() => flattenItems(source), [source]);
  const granted = grantedItems.length;
  const total = totalItems.length;
  const blocked = total - granted;
  const coverage = total > 0 ? Math.round((granted / total) * 100) : 0;

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return groups
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (level !== 'all' && accessLevel(item) !== level) return false;
          if (q && !item.label.toLowerCase().includes(q) && !item.href.toLowerCase().includes(q)) return false;
          return true;
        }),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups, query, level]);

  if (groups.length === 0) {
    return <CoreEmpty message={emptyMessage} />;
  }

  return (
    <div className="space-y-5" data-testid="core-modules-list">
      {/* Role banner — real role, real derived coverage numbers. */}
      <div className="rounded-2xl border border-primary/25 bg-primary/5 p-5">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <ShieldCheck className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">
              نقش جاری: {roleDisplayName ?? '—'}
            </p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              دسترسی به هر ماژول از روی مجوز‌های واقعی حساب شما (همان فیلتری که سایدبار اعمال می‌کند) تعیین می‌شود؛ سرور مجوز نهایی را همیشه دوباره بررسی می‌کند.
            </p>
          </div>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-card p-3.5">
            <p className="text-[11px] text-muted-foreground">ماژول‌های در دسترس</p>
            <p className="mt-1 text-lg font-bold text-foreground" data-testid="modules-granted-count">
              {granted} / {total}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <p className="text-[11px] text-muted-foreground">پوشش اختیارات</p>
            <p className="mt-1 text-lg font-bold text-foreground">
              {enforcePermissions || blocked === 0 ? `${coverage}٪` : '—'}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5">
            <p className="text-[11px] text-muted-foreground">محدودیت یا انسداد</p>
            <p className="mt-1 text-lg font-bold text-foreground" data-testid="modules-blocked-count">
              {enforcePermissions ? blocked : '—'}
            </p>
          </div>
        </div>
      </div>

      {/* Search + level filter chips (real client-side filtering). */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <label className="relative flex-1">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="جستجوی ماژول یا مسیر…"
            aria-label="جستجوی ماژول"
            className="w-full rounded-xl border border-border bg-background py-2.5 pe-3 ps-9 text-sm transition focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </label>
        <div className="flex flex-wrap gap-2" role="group" aria-label="فیلتر سطح دسترسی">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setLevel(f.id)}
              aria-pressed={level === f.id}
              className={cn(
                'rounded-full border px-3 py-1.5 text-xs font-medium transition',
                level === f.id
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-border bg-card text-muted-foreground hover:text-foreground',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Grouped module cards. */}
      {filtered.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          ماژولی با این فیلتر یافت نشد.
        </p>
      ) : (
        filtered.map((group) => (
          <section key={group.id}>
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm font-semibold text-foreground">{group.label}</p>
              <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                {group.items.length} ماژول
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {group.items.map((item) => (
                <ModuleCard key={item.href} item={item} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

/**
 * One module card — icon, real route as the module code, an honest access level
 * derived from the permission string, and the real link. `core-widget-link`
 * stays the test id for the shared link affordance.
 */
export function ModuleCard({ item }: { item: CoreNavItem }) {
  const Icon = item.icon;
  const level = accessLevel(item);
  const meta = LEVEL_META[level];
  const LevelIcon = level === 'open' ? Unlock : level === 'read' ? Lock : KeyRound;

  return (
    <div className="group flex flex-col rounded-2xl border border-border bg-card p-4 transition hover:border-primary/40 hover:shadow-sm">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">{item.label}</p>
          <p className="mt-0.5 truncate text-[11px] text-muted-foreground" dir="ltr">
            {item.href}
          </p>
        </div>
        <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', meta.className)}>
          <LevelIcon className="h-3 w-3" aria-hidden />
          {meta.label}
        </span>
      </div>
      <Link
        href={item.href}
        data-testid="core-widget-link"
        className="mt-3 inline-flex items-center gap-1.5 self-start text-sm font-medium text-primary transition group-hover:gap-2.5"
      >
        ورود به ماژول
        <ArrowLeft className="h-4 w-4" aria-hidden />
      </Link>
    </div>
  );
}

/**
 * Kept for callers that only need the compact pill (unchanged behaviour).
 */
export function ModulePill({ item }: { item: CoreNavItem }) {
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      data-testid="core-widget-link"
      className="core-card-interactive inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-foreground"
    >
      <Icon className="h-4 w-4 text-primary" aria-hidden="true" />
      {item.label}
    </Link>
  );
}
