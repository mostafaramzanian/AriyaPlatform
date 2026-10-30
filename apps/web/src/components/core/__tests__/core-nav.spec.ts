import { FileText, Home } from 'lucide-react';
import {
  CORE_NAV,
  activeNavHref,
  flattenNavItems,
  uniqueNavHrefs,
  isExpandable,
  isNavItemActive,
  isNavTarget,
  pageTitleFor,
  railNavGroups,
  toRailGroups,
  visibleNavGroups,
  type CoreNavGroup,
  type CoreNavItem,
} from '../core-nav';

/**
 * Phase 48C.1: the chevron is driven purely by the navigation structure, so the
 * structure-shaping helpers are covered directly.
 */
const NAV: CoreNavGroup[] = [
  {
    id: 'overview',
    label: 'عمومی',
    items: [
      { label: 'خانه', href: '/admin', icon: Home },
      {
        label: 'تنظیمات',
        href: '/admin/settings',
        icon: FileText,
        children: [
          { label: 'پیکربندی', href: '/admin/settings/general', icon: FileText },
          {
            label: 'امنیت',
            href: '/admin/settings/security',
            icon: FileText,
            permission: 'settings.security',
          },
        ],
      },
    ],
  },
];

describe('core-nav structure helpers', () => {
  it('treats an item as expandable only when it has at least one child', () => {
    expect(isExpandable({ label: 'a', href: '/a', icon: Home })).toBe(false);
    expect(isExpandable({ label: 'a', href: '/a', icon: Home, children: [] })).toBe(false);
    expect(
      isExpandable({
        label: 'a',
        href: '/a',
        icon: Home,
        children: [{ label: 'b', href: '/a/b', icon: Home }],
      })
    ).toBe(true);
  });

  it('filters children by permission and keeps the parent expandable', () => {
    const [group] = visibleNavGroups(['settings.security'], true, NAV);
    const settings = group.items.find((item) => item.href === '/admin/settings')!;

    expect(settings.children).toHaveLength(2);
    expect(isExpandable(settings)).toBe(true);
  });

  it('degrades a parent to a leaf when every child is filtered out', () => {
    const gatedOnly: CoreNavGroup[] = [
      {
        id: 'g',
        label: 'g',
        items: [
          {
            label: 'تنظیمات',
            href: '/admin/settings',
            icon: FileText,
            children: [
              {
                label: 'امنیت',
                href: '/admin/settings/security',
                icon: FileText,
                permission: 'settings.security',
              },
            ],
          },
        ],
      },
    ];

    const [group] = visibleNavGroups([], true, gatedOnly);
    const settings = group.items[0];

    // No empty `children` array is left behind, so no chevron can be derived.
    expect(settings.children).toBeUndefined();
    expect(isExpandable(settings)).toBe(false);
  });

  it('keeps gated children visible when enforcement is off', () => {
    const [group] = visibleNavGroups([], false, NAV);
    const settings = group.items.find((item) => item.href === '/admin/settings')!;

    expect(settings.children).toHaveLength(2);
  });

  it('flattens an item tree depth-first', () => {
    const flat = flattenNavItems(NAV[0].items).map((item) => item.href);

    expect(flat).toEqual([
      '/admin',
      '/admin/settings',
      '/admin/settings/general',
      '/admin/settings/security',
    ]);
  });

  it('matches nested routes against their own href', () => {
    expect(isNavItemActive('/admin/settings/security', '/admin/settings/security')).toBe(true);
    expect(isNavItemActive('/admin/settings/security', '/admin/settings')).toBe(true);
    // '/admin' stays exact so it does not light up for every nested route.
    expect(isNavItemActive('/admin/settings', '/admin')).toBe(false);
  });

  it('resolves page titles from nested navigation entries', () => {
    // Real CORE_NAV: leaf entries only, longest-prefix match.
    expect(pageTitleFor('/admin')).toBe('خانه');
    expect(pageTitleFor('/admin/blog/new')).toBe('وبلاگ');
    expect(pageTitleFor('/admin/unknown')).toBe('پنل مدیریت');
  });

  /**
   * Phase 49D-1: the directory entry is gated on `admin.users.read`, the same
   * permission the backend enforces on GET /users/directory.
   */
  it('hides the directory entry without admin.users.read and shows it with it', () => {
    const hrefs = (permissions: string[]) =>
      visibleNavGroups(permissions).flatMap((group) => group.items.map((item) => item.href));

    expect(hrefs([])).not.toContain('/admin/directory');
    expect(hrefs(['admin.users.read'])).toContain('/admin/directory');
    // Enforcement off (still loading / /rbac failed) keeps it visible; the
    // backend remains the authority.
    expect(
      visibleNavGroups([], false).flatMap((group) => group.items.map((item) => item.href))
    ).toContain('/admin/directory');
  });

  it('gates each commerce row on the permission its own surface answers to', () => {
    // ui-redesign: commerce rows are the CHILDREN of the expandable «بازرگانی» parent —
    // the parent row is a pure toggle, so assert on children where declared.
    const hrefs = (permissions: string[]) =>
      visibleNavGroups(permissions).flatMap((group) =>
        group.items.flatMap((item) => (item.children ?? [item]).map((child) => child.href))
      );

    // Without any grant the whole group is gone — and with it every href that would 403.
    expect(hrefs([])).not.toContain('/admin/commerce');
    // `commerce.read` opens the home and the register (the same list route feeds both)…
    expect(hrefs(['commerce.read'])).toContain('/admin/commerce');
    expect(hrefs(['commerce.read'])).toContain('/admin/commerce/purchases');
    // …and the supplier directory, whose writes are gated inside the screen itself.
    expect(hrefs(['commerce.read'])).toContain('/admin/commerce/suppliers');
    // …but NOT the task workspace: its rows are decisions, and the decision grant is
    // `commerce.approve` — the permission the approval route itself enforces.
    expect(hrefs(['commerce.read'])).not.toContain('/admin/commerce/tasks');
    // The approval grant opens the task workspace without claiming the register's read.
    expect(hrefs(['commerce.approve'])).toContain('/admin/commerce/tasks');
    // Enforcement off (still loading / /rbac failed) keeps every row visible; the backend
    // remains the authority.
    expect(
      visibleNavGroups([], false).flatMap((group) =>
        group.items.flatMap((item) => (item.children ?? [item]).map((child) => child.href))
      )
    ).toEqual(
      expect.arrayContaining([
        '/admin/commerce',
        '/admin/commerce/tasks',
        '/admin/commerce/purchases',
        '/admin/commerce/suppliers',
      ])
    );
  });

  /**
   * Phase KPI-RUNTIME: the KPI overview is gated on a UNION of the three read remits, because
   * the five approved KPIs read from Production, Commerce and Financial alike.
   *
   * This is the first row in the catalogue that a single `permission` could not express, so
   * the test pins every direction of it: each remit ALONE opens the row (a Commerce-only
   * reader must reach the page the backend serves them), an unrelated grant does not, no
   * grant at all hides it, and enforcement-off keeps it visible exactly as every other row
   * behaves while `/rbac` is still loading.
   */
  it('shows the KPI entry to ANY of the three read remits, and to none at all', () => {
    const hrefs = (permissions: string[], enforce = true) =>
      visibleNavGroups(permissions, enforce).flatMap((group) =>
        group.items.map((item) => item.href)
      );

    expect(hrefs([])).not.toContain('/admin/kpis');
    expect(hrefs(['production.bom.read'])).toContain('/admin/kpis');
    expect(hrefs(['commerce.read'])).toContain('/admin/kpis');
    expect(hrefs(['financial.check.read'])).toContain('/admin/kpis');
    // An unrelated grant is not a KPI remit — the row stays hidden.
    expect(hrefs(['admin.users.read'])).not.toContain('/admin/kpis');
    // Enforcement off (still loading / /rbac failed) keeps it visible; the backend
    // remains the authority.
    expect(hrefs([], false)).toContain('/admin/kpis');
  });

  it('titles the directory routes, including the member detail route', () => {
    expect(pageTitleFor('/admin/directory')).toBe('دفترچه سازمانی');
    expect(pageTitleFor('/admin/directory/user-1')).toBe('دفترچه سازمانی');
  });

  /**
   * Phase 49G: the support entry is deliberately NOT permission-gated — filing and
   * reading your own ticket is personal, and the requester-facing backend routes
   * carry no `@Roles()` check. `support.tickets` exists in the catalogue but is not
   * seeded, so gating on it would hide the page from everyone.
   */
  it('always shows the support entry, gated on nothing', () => {
    const hrefs = (permissions: string[], enforce = true) =>
      visibleNavGroups(permissions, enforce).flatMap((group) =>
        group.items.map((item) => item.href)
      );

    expect(hrefs([])).toContain('/admin/support');
    expect(hrefs(['admin.support.manage'])).toContain('/admin/support');
    expect(hrefs([], false)).toContain('/admin/support');
  });

  /**
   * Phase 49C-5: the support entry leaves the STATIC rail (the header user menu's
   * «پشتیبانی» entry between تنظیمات and خروج is its dedicated access path — it does
   * NOT live in the Settings Center), but it stays a nav target:
   * `visibleNavGroups` keeps returning it for titles, drift checks and the
   * favourites/recent resolver, while `railNavGroups` filters the static row out.
   */
  it('hides support from the static rail while keeping it a nav target', () => {
    const railHrefs = railNavGroups([]).flatMap((group) => group.items.map((item) => item.href));
    expect(railHrefs).not.toContain('/admin/support');
    // The services group survives with its remaining entry — never an empty header.
    expect(railHrefs).toContain('/admin/surveys');

    const visibleHrefs = visibleNavGroups([]).flatMap((group) =>
      group.items.map((item) => item.href)
    );
    expect(visibleHrefs).toContain('/admin/support');
  });

  it('titles every support route, including the detail and create routes', () => {
    expect(pageTitleFor('/admin/support')).toBe('پشتیبانی');
    expect(pageTitleFor('/admin/support/new')).toBe('پشتیبانی');
    expect(pageTitleFor('/admin/support/ticket-1')).toBe('پشتیبانی');
  });

  /**
   * Phase 49J-0: the AI entry IS gated, and on the READ permission rather than the
   * manage one — OPERATIONS_ADMIN holds `admin.ai.read` only and is entitled to see
   * which provider and model are live. Unlike `support.tickets` (49G), both
   * `admin.ai.*` strings are seeded in core_db, so the gate is real.
   *
   * Phase 49C-2: the platform group is hidden from the RAIL for everyone, so the
   * rail output can no longer express this gate — the same permission semantics now
   * live in the Settings Center tabs (`CoreSettingsCenter.spec.tsx` pins
   * `admin.ai.read` visibility there). What the rail must still guarantee is the
   * STRUCTURE: the declared AI entry keeps its permission string, stays a leaf, and
   * the gate behaves through `visibleNavGroups` on any NON-hidden source.
   */
  it('keeps the AI permission gate on the declared item, not on the manage grant', () => {
    const aiItem = flattenNavItems(CORE_NAV.flatMap((group) => group.items)).find(
      (item) => item.href === '/admin/ai'
    );

    // The declared gate is the READ permission the backend enforces, never the manage one.
    expect(aiItem?.permission).toBe('admin.ai.read');
    expect(isExpandable(aiItem!)).toBe(false);
  });

  it('hides the platform settings group from the rail for everyone', () => {
    // Phase 49C-2: «تنظیمات پلتفرم» is no longer primary navigation. The group is
    // dropped from `visibleNavGroups` output regardless of permissions — including
    // the enforcement-off case, because hiding a config destination is not the same
    // as hiding a primary page behind a transient RBAC failure.
    const groupIds = (permissions: string[], enforce = true) =>
      visibleNavGroups(permissions, enforce).map((group) => group.id);

    expect(
      groupIds([
        'admin.ai.read',
        'admin.integrations.read',
        'admin.modules.read',
        'admin.observability.read',
      ])
    ).not.toContain('platform');
    expect(groupIds([])).not.toContain('platform');
    expect(groupIds([], false)).not.toContain('platform');

    // While the group leaves the rail, the DECLARED catalogue keeps its hrefs: the
    // drift test below still checks them against the server's allowlist, and direct
    // routes keep working.
    expect(uniqueNavHrefs(CORE_NAV.flatMap((group) => group.items)).map((i) => i.href)).toContain(
      '/admin/ai'
    );
  });

  it('titles the AI route', () => {
    expect(pageTitleFor('/admin/ai')).toBe('هوش مصنوعی');
  });

  it('titles the settings page via the non-nav alias map', () => {
    // The settings destination is intentionally NOT a `CORE_NAV` item (the 49K drift
    // test pins the catalogue to the server's `NAV_TARGETS`), so its title comes from
    // the alias — and it must stay unrecordable, i.e. not a nav target.
    expect(pageTitleFor('/admin/settings')).toBe('تنظیمات');
    expect(isNavTarget('/admin/settings')).toBe(false);
  });

  it('titles the reporting landing route via the non-nav alias map', () => {
    // Phase REPORTING-UI: `/admin/reporting` is a REAL route with NO rail row — a nav
    // row is a platform-navigation decision (Production/Financial first-UI-phase
    // precedent), and the rail must not advertise a business capability that does not
    // exist yet. So its shell title comes from the alias, exactly like settings, and
    // the route stays unrecordable: not a nav target, no favourite, no recent entry,
    // no server `NAV_TARGETS` row (the drift test below stays entry-for-entry).
    expect(pageTitleFor('/admin/reporting')).toBe('گزارش‌گیری');
    expect(isNavTarget('/admin/reporting')).toBe(false);
  });

  it('titles the platform settings pages even though the rail hides them', () => {
    // Phase 49C-2: the «تنظیمات پلتفرم» group is hidden from the SIDEBAR only; the
    // hrefs stay declared nav targets, so direct URLs keep their resolved titles.
    expect(pageTitleFor('/admin/ai')).toBe('هوش مصنوعی');
    expect(pageTitleFor('/admin/modules')).toBe('ماژول‌ها و سرویس‌های متصل');
    expect(isNavTarget('/admin/ai')).toBe(true);
  });

  it('keeps the AI entry a leaf, so it renders no chevron', () => {
    const ai = flattenNavItems(CORE_NAV.flatMap((group) => group.items)).find(
      (item) => item.href === '/admin/ai'
    )!;

    expect(isExpandable(ai)).toBe(false);
  });
});

/**
 * Phase 49K (N3): `isNavTarget` decides whether a page visit is worth recording.
 *
 * It exists to keep the client from sending `PATCH /me/preferences` requests the server
 * will discard. `apps/api/.../nav-catalogue.ts` re-validates every href, so a mistake
 * here cannot store an unauthorized route — it can only produce pointless writes, or
 * silently stop recording a page that the rail is supposed to remember.
 */
describe('isNavTarget', () => {
  /** Hand-copied from the server's `NAV_TARGETS`; the drift test below is the point. */
  const SERVER_NAV_TARGETS = [
    '/admin',
    // Phase MANAGEMENT-DASHBOARD-V1: the management dashboard. Gated on the union of the four
    // V1 source remits; the drift test compares hrefs, the gate is pinned by `visibleNavGroups`.
    '/admin/management',
    // Phase KPI-RUNTIME: the KPI overview. Gated on a UNION of the three read remits
    // (`production.bom.read` / `commerce.read` / `financial.check.read`) rather than a single
    // permission, because the five approved KPIs span all three domains. The drift test
    // compares HREFS, so this line pins the entry's existence, not its gate — the gate is
    // pinned by the `visibleNavGroups` suite below.
    '/admin/kpis',
    '/admin/profile',
    '/admin/notifications',
    // The announcements destination on the overview rail (above پیام‌ها).
    '/admin/announcements',
    '/admin/messages',
    '/admin/calendar',
    '/admin/directory',
    '/admin/blog',
    '/admin/support',
    '/admin/surveys',
    '/admin/ai',
    '/admin/integrations',
    '/admin/modules',
    // Phase 49M-2. Present here and in `NAV_TARGETS`, so it is FAVOURITABLE. It is also in
    // the server's `RECENT_EXCLUDED_PREFIXES`, so it is never RECORDED — the two lists answer
    // different questions, and `isNavTarget` deliberately ignores the second one because
    // `CoreShell` checks it before recording anyway.
    '/admin/observability',
    // Phase 50: Official Correspondence (ungated personal workflow; see core-nav).
    // Dynamic letter views stay off both allowlists by design — exact hrefs only.
    '/admin/correspondence',
    '/admin/correspondence/new',
    '/admin/correspondence/drafts',
    '/admin/correspondence/sent',
    '/admin/correspondence/search',
    '/admin/correspondence/archive',
    // Phase 51-HR-2: Human Resources. One entry per declared row, each gated on the read its
    // own controller enforces. The employee DETAIL route stays off both allowlists by design —
    // exact hrefs only, exactly like every other detail page.
    '/admin/hr',
    '/admin/hr/employees',
    '/admin/hr/organization',
    '/admin/hr/positions',
    '/admin/reporting/hr/personnel-traffic',
    '/admin/settings/attendance-visibility',
    // The SELF-SERVICE page: `/admin/hr/my-attendance`, gated on `hr.attendance.read.self`
    // (NOT the register read). A staff account holding only that grant sees this row and
    // no other HR row — the same boundary the controller enforces.
    '/admin/hr/my-attendance',
    // Phase 51-HR-3A: the leave register. ONE more entry, gated on `hr.leave.read` — the read
    // BOTH leave controllers enforce and the read the leave seed migration grants. A request's
    // own id is never a target, and the tenant's leave CATALOGUE has no route of its own: it is
    // rendered inside the register, so there is nothing further to allowlist.
    '/admin/hr/leave',
    // The MANAGER leave surfaces: the approval queue gated on `hr.leave.approve` (its screen
    // deliberately does not consult `hr.leave.read`) and the direct-reports register gated on
    // `hr.leave.read.team`, whose scope the server resolves from the reporting line.
    // Phase 54-I: the leave-policy configuration and simulation surface. Gated on
    // `hr.leave.policy` — NOT the read above — because the surface exists to exercise
    // configuration authority: a read-only operator reaching it would find every action refused.
    // It is the ENTRY page, not a directory (there is no policy-list endpoint), so the
    // per-policy route it leads to embeds a database id and is therefore never a target here.
    '/admin/hr/leave-policies',
    // Phase 55: Mission. THREE entries, one per declared row, and — unlike the HR rows above — they
    // do NOT share a gate: the register answers to `hr.mission.read`, the approval queue to
    // `hr.mission.approve` (its screen deliberately does not consult the read), and the rule-set
    // surface to `hr.mission.policy` (which its screen says is required INSTEAD OF the other two).
    // `hr.mission.manage` is absent because it gates the writes inside the register, not the entry
    // to any page. All four strings are seeded by
    // 20260923131000_seed_hr_mission_permission_grant, so the gates are real rather than
    // aspirational. `hr.mission.read` still opens the configuration page, which renders its own
    // section list; the nav row is the AUTHORING entry and is gated on authoring authority.
    '/admin/hr/missions',
    '/admin/hr/missions/configuration',
    // PHASE UI-1: Procurement. THREE entries, one per declared row. Home and the register
    // share `commerce.read` (they read the same list route); the task workspace is gated on
    // `commerce.approve` — the grant C1's ONLY decision route answers to. The create and
    // detail routes do not exist yet, so — exact hrefs only — nothing else is allowlisted.
    '/admin/commerce',
    '/admin/commerce/tasks',
    '/admin/commerce/purchases',
    // SUPPLIER MASTER DATA: the directory register — gated on `commerce.read`
    // like the purchase register (see the visibility suite above).
    '/admin/commerce/suppliers',
    '/admin/production',
    '/admin/production/changes',
    '/admin/financial/check-requests',
    // PHASE W1-UI: the inventory module's seven nav targets — mirrors the
    // `INVENTORY_READ`-gated rows added to the server `NAV_TARGETS`.
    '/admin/inventory',
    '/admin/inventory/counts',
    '/admin/inventory/items',
    '/admin/inventory/movements',
    '/admin/inventory/stock',
    '/admin/inventory/transfers',
    '/admin/inventory/warehouses',
  ];

  it('accepts every href the server allowlists', () => {
    for (const href of SERVER_NAV_TARGETS) {
      expect(isNavTarget(href)).toBe(true);
    }
  });

  it('matches exactly, never by prefix', () => {
    // `isNavItemActive` DOES match descendants, to highlight the parent row. Recording
    // must not: `/admin/blog/42` is a post, and storing it would put an href in the
    // recent list that resolves to no navigation row at all.
    expect(isNavTarget('/admin/blog/42')).toBe(false);
    expect(isNavTarget('/admin/surveys/7/results')).toBe(false);
    expect(isNavTarget('/admin/profile/login-history')).toBe(false);
  });

  it('rejects near-misses that would otherwise look plausible', () => {
    expect(isNavTarget('/admin/')).toBe(false);
    expect(isNavTarget('/admin/blog?page=2')).toBe(false);
    expect(isNavTarget('/Admin')).toBe(false);
    expect(isNavTarget('')).toBe(false);
    expect(isNavTarget('/login')).toBe(false);
  });

  it('ignores permissions, because recording is not authorization', () => {
    // The client cannot be the authority here: `/rbac` may still be loading when the
    // visit happens. The server filters the href against the caller's grants on write
    // and again on read, so admitting it here is safe and losing it would not be.
    expect(isNavTarget('/admin/blog')).toBe(true);
    expect(isNavTarget('/admin/ai')).toBe(true);
  });

  it('agrees with the server allowlist, entry for entry', () => {
    const declared = uniqueNavHrefs(CORE_NAV.flatMap((group) => group.items)).map(
      (item) => item.href
    );

    // Adding a nav item without adding a NAV_TARGET makes the page unrecordable and the
    // failure is silent at runtime — so it fails here instead.
    expect([...declared].sort()).toEqual([...SERVER_NAV_TARGETS].sort());
  });
});

/**
 * Phase 49C-3: the rail's STATIC list drops personal destinations that already have
 * dedicated access paths (header user menu / header bell / date chip), while the
 * navigation catalogue itself — favourites, recents, titles, targets, permissions —
 * must not lose them.
 */
describe('Phase 49C-3: rail deduplication', () => {
  const DEDICATED_ACCESS_HREFS = ['/admin/profile', '/admin/notifications', '/admin/calendar'];

  const hrefsOf = (groups: CoreNavGroup[]) =>
    groups.flatMap((group) => group.items).map((item) => item.href);

  const railHrefs = (permissions: string[]) => hrefsOf(railNavGroups(permissions, true));

  const visibleHrefs = (permissions: string[]) => hrefsOf(visibleNavGroups(permissions, true));

  it('removes the personal destinations from the STATIC rail only', () => {
    const permissions = ['admin.users.read', 'blog.read'];

    for (const href of DEDICATED_ACCESS_HREFS) {
      expect(railHrefs(permissions)).not.toContain(href);
    }

    // The catalogue itself keeps them — favourites and recents resolve against it.
    for (const href of DEDICATED_ACCESS_HREFS) {
      expect(visibleHrefs(permissions)).toContain(href);
    }
  });

  it('keeps the unrelated primary navigation in the rail', () => {
    const rail = railHrefs(['admin.users.read', 'blog.read']);

    expect(rail).toContain('/admin');
    expect(rail).toContain('/admin/messages');
    expect(rail).toContain('/admin/directory');
    expect(rail).toContain('/admin/blog');
    // Phase 49C-5: support is NO LONGER in the static rail — the header user menu's
    // «پشتیبانی» entry is its dedicated access path (asserted in CoreHeader.spec.tsx) —
    // while the rest of the services group stays.
    expect(rail).not.toContain('/admin/support');
    expect(rail).toContain('/admin/surveys');
  });

  it('keeps enforcing permissions in the rail', () => {
    const NAV: CoreNavGroup[] = [
      {
        id: 'g',
        label: 'گروه',
        items: [
          { label: 'باز', href: '/a', icon: Home },
          { label: 'گیت‌شده', href: '/b', icon: Home, permission: 'x' },
        ],
      },
    ];

    expect(hrefsOf(railNavGroups([], true, NAV))).toEqual(['/a']);
    expect(hrefsOf(railNavGroups(['x'], true, NAV))).toEqual(['/a', '/b']);
  });

  it('never leaves an empty group behind', () => {
    const ALL_HIDDEN: CoreNavGroup[] = [
      {
        id: 'gone',
        label: 'گروه محو',
        items: [
          { label: 'حساب من', href: '/admin/profile', icon: Home, sidebarHidden: true },
          { label: 'اعلان‌ها', href: '/admin/notifications', icon: Home, sidebarHidden: true },
        ],
      },
      {
        id: 'stays',
        label: 'گروه باقی',
        items: [{ label: 'خانه', href: '/admin', icon: Home }],
      },
    ];

    const rail = railNavGroups([], true, ALL_HIDDEN);
    expect(rail.map((group) => group.id)).toEqual(['stays']);

    // The resolver view keeps the hidden group, so stored hrefs keep resolving.
    expect(visibleNavGroups([], true, ALL_HIDDEN).map((group) => group.id)).toEqual([
      'gone',
      'stays',
    ]);
  });

  it('keeps the hidden routes reachable as direct targets with their titles', () => {
    for (const href of DEDICATED_ACCESS_HREFS) {
      expect(isNavTarget(href)).toBe(true);
    }

    expect(pageTitleFor('/admin/profile')).toBe('حساب من');
    expect(pageTitleFor('/admin/notifications')).toBe('اعلان‌ها');
    expect(pageTitleFor('/admin/calendar')).toBe('تقویم');
  });

  it('is a pure pass-through when nothing declares sidebarHidden', () => {
    const PLAIN: CoreNavItem[] = [{ label: 'خانه', href: '/admin', icon: Home }];
    const groups: CoreNavGroup[] = [{ id: 'g', label: 'گروه', items: PLAIN }];

    expect(toRailGroups(groups)).toEqual(groups);
  });
});

/**
 * Phase 51-HR-2: Human Resources enters the rail as a FLAT group. `/admin/hr` is a real
 * page — counters plus the latest personnel files — so it is a row BESIDE its areas
 * rather than a section toggle above them, unlike the مکاتبات tree.
 *
 * Every row is gated on the read permission the HR controller behind it enforces, so a
 * caller holding one HR read sees exactly the rows that read covers.
 *
 * Phase 51-HR-2E added the attendance register as the FOURTH area: `hr.attendance.read` on
 * `GET /hr/attendance`, seeded so the gate is real.
 *
 * Phase 51-HR-2F added the personnel traffic report as the FIFTH: the SAME
 * `GET /hr/attendance` read, asked with a window that is always bounded (one Jalali day, or a
 * Gregorian از/تا pair). No new endpoint means no new authority, so the report is gated on the
 * SAME `hr.attendance.read` the register already asks for.
 */
describe('Phase 51-HR-2: the HR group', () => {
  const HR_READS = [
    'hr.employees.read',
    'hr.organization.read',
    'hr.positions.read',
    'hr.attendance.read',
    // Phase 51-HR-3A: what BOTH leave controllers enforce — the register `GET
    // /hr/leave-requests` and the catalogue `GET /hr/leave-types`. ONE read, because a tenant
    // that may see what was requested is a tenant that may see the kinds it named.
    'hr.leave.read',
  ];

  /**
   * THE CONFIGURATION GRANT OPENS NO ROW IN THIS TREE, AND THAT IS THE POINT OF IT.
   *
   * Phase 54-I added `/admin/hr/leave-policies`, which exists to exercise CONFIGURATION authority, so
   * it answers to `hr.leave.policy` — the grant the simulate route enforces — and deliberately not to
   * a read: a read entitles an operator to see the register, not to reconfigure what governs it. The
   * CONFIGURATION BRIEF then moved that surface into the Settings Center, so the grant is still kept
   * OUT of `HR_READS` and asserted on its own: it must add no row here, and a future change that
   * quietly re-gated the leave register on it would fail immediately.
   */
  const POLICY_GRANTS = ['hr.leave.policy'];

  /**
   * Phase 55: the two Mission rows that remain do NOT share a gate — each answers to the grant its
   * own screen consults — so both are listed here rather than folded into `HR_READS`, for exactly
   * the reason `POLICY_GRANTS` was split out above: collapsing them into the Mission READ would
   * make a future single-grant regression pass silently. `hr.mission.read` is the register's READ
   * and is NOT in `HR_READS` because it is asserted beside its sibling, so the two can be compared.
   *
   * `hr.mission.manage` is deliberately absent: it is a write grant and opens no row at all.
   *
   * CONFIGURATION BRIEF: the rule-set row (`/admin/hr/missions/configuration`, Phase 55's third
   * entry) is no longer in this tree at all — the surface moved into the Settings Center, so
   * `hr.mission.policy` opens no HR rail row and is asserted as such below.
   */
  const MISSION_GRANTS = [
    'hr.mission.read',
    'hr.mission.approve',
    'hr.mission.read.team',
    'hr.mission.policy',
  ];

  const MISSION_HREFS = [
    '/admin/hr/missions',
  ];

  /**
   * The MANAGER leave surfaces do NOT share the register's read: the approval queue answers to
   * `hr.leave.approve` and the direct-reports register to `hr.leave.read.team`, so the two are
   * asserted beside their sibling rather than folded into `HR_READS` — the same reason
   * `MISSION_GRANTS` was split out above.
   */
  const LEAVE_MANAGER_GRANTS = ['hr.leave.approve', 'hr.leave.read.team'];

  const LEAVE_MANAGER_HREFS: string[] = [];

  /** One unified administrative report, separate from the personal portal. */
  const ATTENDANCE_HREFS = ['/admin/reporting/hr/personnel-traffic'];

  const hrHrefs = (permissions: string[], enforce = true) =>
    visibleNavGroups(permissions, enforce)
      .filter((group) => group.id === 'hr')
      // ui-redesign: the group's ONE top-level row is the expandable «منابع انسانی»
      // parent — a pure toggle, not a page row. The page rows are its children, so
      // assert on `children` where they exist and on the item itself otherwise.
      .flatMap((group) => group.items.flatMap((item) => item.children ?? [item]))
      .map((item) => item.href)
      .filter((href, index, all) => all.indexOf(href) === index);

  it('is one expandable parent row: the dropdown tree with the module page as its پیشخوان child', () => {
    const group = visibleNavGroups([
      ...HR_READS,
      ...POLICY_GRANTS,
      ...MISSION_GRANTS,
      ...LEAVE_MANAGER_GRANTS,
    ]).find((entry) => entry.id === 'hr')!;

    // ONE top-level row — the «منابع انسانی» toggle — holding every page as a child.
    expect(group.items).toHaveLength(1);
    const parent = group.items[0];
    expect(isExpandable(parent)).toBe(true);
    expect(parent.href).toBe('/admin/hr');
    // The parent is gated on the UNION of its children's grants: any one entitled
    // caller sees the toggle, and the sub-tree shrinks to what they may open.
    expect(parent.permission).toBeUndefined();
    expect(parent.anyOfPermissions).toBeDefined();

    expect(parent.children!.map((item) => item.href)).toEqual([
      '/admin/hr',
      '/admin/hr/employees',
      '/admin/hr/organization',
      '/admin/hr/positions',
      ...ATTENDANCE_HREFS,
      '/admin/hr/leave',
      ...LEAVE_MANAGER_HREFS,
      ...MISSION_HREFS,
    ]);
    for (const child of parent.children!) {
      expect(isExpandable(child)).toBe(false);
    }
  });

  it('gates every row on the read its own controller enforces', () => {
    expect(hrHrefs([])).toEqual([]);

    // Holding ONE HR read opens exactly the rows that read covers. The module page is
    // gated on `hr.organization.read` — the read its summary endpoint enforces.
    expect(hrHrefs(['hr.positions.read'])).toEqual(['/admin/hr/positions']);
    expect(hrHrefs(['hr.organization.read'])).toEqual(['/admin/hr', '/admin/hr/organization']);
    expect(hrHrefs(['hr.employees.read'])).toEqual(['/admin/hr/employees']);
    // BOTH attendance surfaces answer to the one grant: the report asks the SAME read as the
    // register, so a caller who may see the punch log sees the report over it. And both are
    // READ pages: `hr.attendance.read` opens them, while `hr.attendance.manage` — the punch
    // permissions — is deliberately not what either nav row asks for.
    expect(hrHrefs(['hr.attendance.read'])).toEqual(ATTENDANCE_HREFS);
    expect(hrHrefs(['hr.attendance.manage'])).toEqual([]);
    // The SELF grant opens ONLY the personal page — never the register or the report.
    // The register grant, in turn, does NOT open the self page: that row asks for its
    // own permission, so an administrator without the self grant sees no dead link.
    expect(hrHrefs(['hr.attendance.read.self'])).toEqual(['/admin/hr/my-attendance']);
    expect(hrHrefs(['hr.attendance.read'])).not.toContain('/admin/hr/my-attendance');
    // Phase 51-HR-3A: the register is READ-gated, exactly like the rows above. A manage grant
    // writes; it does not entitle anybody to open a page they cannot read.
    expect(hrHrefs(['hr.leave.read'])).toEqual(['/admin/hr/leave']);
    expect(hrHrefs(['hr.leave.manage'])).toEqual([]);
    // CONFIGURATION BRIEF: the leave-configuration surface NO LONGER HAS AN HR ROW. It is a
    // section of the Settings Center's «منابع انسانی» tab (pinned in `CoreSettingsCenter.spec.tsx`)
    // and its declared item lives in the rail-hidden `platform` bucket, so the grant that opens it
    // opens nothing here — while the read still opens only the register.
    expect(hrHrefs(POLICY_GRANTS)).toEqual([]);
    expect(hrHrefs(['hr.leave.read'])).not.toContain('/admin/hr/leave-policies');
    expect(hrHrefs(POLICY_GRANTS)).not.toContain('/admin/hr/leave');
    // Phase 55: the TWO Mission rows that remain carry TWO different gates and never open one
    // another. The register's read does NOT open the approval queue (its screen refuses to be
    // operated by a reader), the approver grant opens ONLY the queue, and the rule-set grant opens no
    // row at all now that configuration moved into the Settings Center.
    expect(hrHrefs(['hr.mission.read'])).toEqual(['/admin/hr/missions']);
    expect(hrHrefs(['hr.mission.approve'])).toEqual(['/admin/hr/missions']);
    expect(hrHrefs(['hr.mission.policy'])).toEqual([]);
    expect(hrHrefs(['hr.mission.read'])).not.toContain('/admin/hr/missions/approvals');
    expect(hrHrefs(['hr.mission.read.self'])).toEqual(['/admin/hr/missions']);
    // The direct-reports registers answer to their OWN grants — a tenant read opens the register
    // only, never the team surfaces, and the team grants open their rows and nothing else.
    expect(hrHrefs(['hr.leave.approve'])).toEqual(['/admin/hr/leave']);
    expect(hrHrefs(['hr.leave.read.team'])).toEqual(['/admin/hr/leave']);
    expect(hrHrefs(['hr.leave.read.self'])).toEqual(['/admin/hr/leave']);
    expect(hrHrefs(['hr.mission.read.team'])).toEqual(['/admin/hr/missions']);
    expect(hrHrefs(['hr.leave.read'])).not.toContain('/admin/hr/leave/approvals');
    expect(hrHrefs(['hr.leave.read'])).not.toContain('/admin/hr/leave/team');
    expect(hrHrefs(['hr.leave.approve'])).not.toContain('/admin/hr/leave/team');
    expect(hrHrefs(['hr.mission.read'])).not.toContain('/admin/hr/missions/team');
    expect(hrHrefs(HR_READS)).not.toContain('/admin/hr/missions/configuration');
    // The MANAGE grant opens nothing: it drives the writes inside the register, and a write grant is
    // not what entitles a person to open a page — the same rule `hr.leave.manage` follows.
    expect(hrHrefs(['hr.mission.manage'])).toEqual([]);
    // The FEATURE entitlement is not a navigation gate anywhere in the catalogue: `hr.mission.read`
    // is a permission, and an entitlement token would never open a nav row.
    expect(hrHrefs(['hr/mission', 'mission', 'hr.mission'])).toEqual([]);
    // SEVEN read-gated rows, and NOTHING ELSE. The two configuration rows are gone from this tree, so
    // neither configuration grant adds a row — the totals are asserted rather than inferred.
    expect(hrHrefs(HR_READS)).toHaveLength(6);
    expect(hrHrefs([...HR_READS, ...POLICY_GRANTS])).toHaveLength(6);
    expect(
      hrHrefs([...HR_READS, ...POLICY_GRANTS, ...MISSION_GRANTS, ...LEAVE_MANAGER_GRANTS])
    ).toHaveLength(7);
    // A caller holding ONLY a configuration grant sees no HR row at all: their destination is the
    // settings tab, and the module row no longer advertises a sub-tree they may not read.
    expect(hrHrefs(['hr.mission.policy'])).toEqual([]);
    expect(hrHrefs(['hr.leave.policy'])).toEqual([]);

    // Enforcement off (still loading / `/rbac` failed) keeps the OPERATIONAL rows visible; the backend
    // stays the authority on every HR route. The two configuration rows stay invisible even then,
    // because the bucket that declares them is hidden for everyone — `visibleNavGroups` drops a
    // `sidebarHidden` group AFTER the permission pass, so hiding is not the same as ungating.
    expect(hrHrefs([], false)).toHaveLength(8);
    expect(hrHrefs([], false).filter((href) => ['/admin/hr/leave', '/admin/hr/missions'].includes(href))).toHaveLength(2);
  });

  it('declares one canonical report and a scope-management settings target', () => {
    const items = uniqueNavHrefs(CORE_NAV.flatMap((group) => group.items));
    expect(items.filter((item) => item.href === '/admin/reporting/hr/personnel-traffic')).toHaveLength(1);
    expect(items.find((item) => item.href === '/admin/reporting/hr/personnel-traffic')?.permission).toBe('hr.attendance.read');
    const settings = CORE_NAV.find((group) => group.id === 'platform')!.items.find(
      (item) => item.href === '/admin/settings/attendance-visibility'
    );
    expect(settings?.permission).toBe('hr.attendance.scope.manage');
    expect(settings?.label).toBe('محدوده مشاهده تردد');
  });

  it('titles every HR route, including the personnel-file detail route', () => {
    expect(pageTitleFor('/admin/hr')).toBe('منابع انسانی');
    expect(pageTitleFor('/admin/hr/employees')).toBe('کارکنان');
    expect(pageTitleFor('/admin/hr/employees/e-1')).toBe('کارکنان');
    expect(pageTitleFor('/admin/hr/organization')).toBe('چارت سازمانی');
    expect(pageTitleFor('/admin/hr/positions')).toBe('سمت‌ها');
    expect(pageTitleFor('/admin/reporting/hr/personnel-traffic')).toBe('گزارش تردد پرسنل');
    expect(pageTitleFor('/admin/settings/attendance-visibility')).toBe('محدوده مشاهده تردد');
    expect(isNavTarget('/admin/hr/attendance')).toBe(false);
    expect(isNavTarget('/admin/hr/traffic-report')).toBe(false);
    expect(pageTitleFor('/admin/hr/leave')).toBe('مرخصی‌ها');
    // The manager leave surfaces carry the same labels their own pages declare in `metadata.title`.
    expect(pageTitleFor('/admin/hr/leave/approvals')).toBe('مرخصی‌ها');
    expect(pageTitleFor('/admin/hr/leave/team')).toBe('مرخصی‌ها');
    expect(pageTitleFor('/admin/hr/leave-policies')).toBe('سیاست‌های مرخصی');
    // Phase 55: the three Mission rows carry the same labels their own pages declare in
    // `metadata.title`, so the header and the rail agree.
    expect(pageTitleFor('/admin/hr/missions')).toBe('ماموریت‌ها');
    expect(pageTitleFor('/admin/hr/missions/approvals')).toBe('ماموریت‌ها');
    expect(pageTitleFor('/admin/hr/missions/team')).toBe('ماموریت‌ها');
    expect(pageTitleFor('/admin/hr/missions/configuration')).toBe('پیکربندی ماموریت‌ها');
  });

  it('records the module and its areas, but never a personnel file', () => {
    for (const href of [
      '/admin/hr',
      '/admin/hr/employees',
      '/admin/hr/organization',
      '/admin/hr/positions',
      '/admin/reporting/hr/personnel-traffic',
      '/admin/settings/attendance-visibility',
      '/admin/hr/leave',
      ...LEAVE_MANAGER_HREFS,
      '/admin/hr/leave-policies',
      ...MISSION_HREFS,
    ]) {
      expect(isNavTarget(href)).toBe(true);
    }

    // Same rule as every other detail page: an exact allowlist cannot hold a database id.
    expect(isNavTarget('/admin/hr/employees/e-1')).toBe(false);
    expect(isNavTarget('/admin/hr/attendance/att-1')).toBe(false);
    // The report takes no path segment at all: its window lives in the query string, which
    // `usePathname()` never includes — so a deeper path is a different route, not this row.
    expect(isNavTarget('/admin/hr/traffic-report/2026-09-18')).toBe(false);
    // The leave register has NO detail route to exclude and no catalogue route of its own: the
    // catalogue is rendered on the register, so a request's own id is the only near-miss left.
    expect(isNavTarget('/admin/hr/leave/req-1')).toBe(false);
    expect(isNavTarget('/admin/hr/leave-types')).toBe(false);
    // Phase 54-I: the per-policy surface is reachable but NOT recordable, because its path IS a
    // policy id. An allowlist entry must be exact and database-independent, so history and
    // favourites stop at the entry page — the same rule as a personnel file.
    expect(isNavTarget('/admin/hr/leave-policies/policy-1')).toBe(false);
    // Phase 55: the Mission module's id-bearing routes are reachable but NOT recordable, for the same
    // reason as a personnel file: a per-mission, per-step or per-version href embeds a database id, and
    // an allowlist target must be exact and database-independent. The three declared rows are the only
    // Mission entries, and each appears EXACTLY ONCE — no alias and no trailing-slash variant.
    expect(isNavTarget('/admin/hr/missions/mis-1')).toBe(false);
    expect(isNavTarget('/admin/hr/missions/approvals/step-1')).toBe(false);
    expect(isNavTarget('/admin/hr/missions/configuration/version-1')).toBe(false);
    for (const href of MISSION_HREFS) {
      expect(MISSION_HREFS.filter((candidate) => candidate === href)).toHaveLength(1);
      expect(isNavTarget(`${href}/`)).toBe(false);
    }
  });
});
/** The two configuration grants, as one set: a caller who may configure but not operate. */
const CONFIG_ONLY_GRANTS = ['hr.mission.policy', 'hr.leave.policy'];

/**
 * CONFIGURATION BRIEF: the HR configuration surfaces moved out of the rail into the Settings Center.
 *
 * WHAT THIS SUITE PINS — the half of the move that lives in the navigation catalogue:
 *
 *   * the two rows are no longer CHILDREN of the HR tree for any grant set, so the rail can no longer
 *     offer a configuration destination as a module row;
 *   * their DECLARED items live in the rail-hidden `platform` bucket — the platform's settings
 *     bucket — with their grants UNCHANGED, which is exactly what keeps their hrefs nav targets:
 *     direct URLs, `pageTitleFor`, favourites, recent visits and the 49K drift test against the
 *     server's `NAV_TARGETS` all keep working as before;
 *   * the HR parent's union gate no longer carries either configuration grant, because a row whose
 *     sub-tree would be empty must not be advertised to a caller who may not read it.
 *
 * The Settings Center half of the same contract — the tab, its `anyOfPermissions` gate and the two
 * sections it mounts — is pinned in `CoreSettingsCenter.spec.tsx` and `HrSettingsView.spec.tsx`.
 */
describe('the HR configuration surfaces live in the Settings Center bucket', () => {
  const hrConfigItems = () =>
    CORE_NAV.find((group) => group.id === 'platform')!.items.filter((item) =>
      item.href.startsWith('/admin/hr/')
    );

  const hrChildrenHrefs = (permissions: string[], enforce = true) =>
    visibleNavGroups(permissions, enforce)
      .filter((group) => group.id === 'hr')
      .flatMap((group) => group.items.flatMap((item) => item.children ?? [item]))
      .map((item) => item.href);

  const railHrefs = (permissions: string[], enforce = true) =>
    railNavGroups(permissions, enforce)
      .flatMap((group) => group.items)
      .map((item) => item.href);

  it('declares both surfaces in the RAIL-HIDDEN platform bucket, with their grants unchanged', () => {
    const items = hrConfigItems();

    expect(items.map((item) => item.href)).toEqual([
      '/admin/hr/missions/configuration',
      '/admin/hr/leave-policies',
    ]);
    // The SAME grants the removed rows carried: the move changed the path, never the authority.
    expect(items.map((item) => item.permission)).toEqual([
      'hr.mission.policy',
      'hr.leave.policy',
    ]);
    // Leaves, not trees: a settings destination carries no sub-navigation of its own.
    for (const item of items) {
      expect(isExpandable(item)).toBe(false);
    }
  });

  it('never offers either surface as an HR child, whatever the caller holds', () => {
    const CONFIG_GRANTS = ['hr.mission.policy', 'hr.leave.policy'];

    for (const permissions of [
      [],
      CONFIG_GRANTS,
      ['hr.organization.read', 'hr.employees.read', 'hr.leave.read', 'hr.mission.read'],
      ['hr.mission.read', 'hr.mission.approve', 'hr.mission.policy'],
    ]) {
      expect(hrChildrenHrefs(permissions)).not.toContain('/admin/hr/missions/configuration');
      expect(hrChildrenHrefs(permissions)).not.toContain('/admin/hr/leave-policies');
      // Nor anywhere else in the rail: the bucket that declares them is hidden from every caller.
      expect(railHrefs(permissions)).not.toContain('/admin/hr/leave-policies');
    }

    // Enforcement off is not an exception: hiding a settings destination is not the same as hiding a
    // primary page behind a transient RBAC failure.
    expect(hrChildrenHrefs([], false)).not.toContain('/admin/hr/missions/configuration');
    expect(railHrefs([], false)).not.toContain('/admin/hr/missions/configuration');
  });

  it('keeps the HR module row gated on reads only, so a configuration-only caller sees no row', () => {
    const parentGate = CORE_NAV.find((group) => group.id === 'hr')!.items[0].anyOfPermissions!;

    expect(parentGate).not.toContain('hr.mission.policy');
    expect(parentGate).not.toContain('hr.leave.policy');
    // The union still equals the union of the CHILDREN's reads, which is what the toggle promises.
    expect([...parentGate].sort()).toEqual([
      'hr.attendance.read',
      'hr.attendance.read.self',
      'hr.employees.read',
      'hr.leave.approve',
      'hr.leave.read',
      'hr.leave.read.self',
      'hr.leave.read.team',
      'hr.mission.approve',
      'hr.mission.read',
      'hr.mission.read.self',
      'hr.mission.read.team',
      'hr.organization.read',
      'hr.positions.read',
    ]);

    // And the PROOF at the visible layer: a configuration-only caller gets no HR row at all.
    expect(
      visibleNavGroups(CONFIG_ONLY_GRANTS).find((group) => group.id === 'hr')
    ).toBeUndefined();
  });

  it('keeps both routes recorded targets with resolved titles and favourite support', () => {
    for (const item of hrConfigItems()) {
      expect(isNavTarget(item.href)).toBe(true);
      // The header keeps naming the page from the label the bucket declares — no alias needed, and
      // no disagreement between the destination and its title.
      expect(pageTitleFor(item.href)).toBe(item.label);
    }

    // A detail route beneath them is still not a target: exact hrefs only, as everywhere else.
    expect(isNavTarget('/admin/hr/leave-policies/policy-1')).toBe(false);
    expect(isNavTarget('/admin/hr/missions/configuration/version-1')).toBe(false);
  });
});

/**
 * ui-redesign: the Financial module is an expandable module row, exactly like Commerce,
 * Inventory and Production — the request that produced this test. Financial was the LAST
 * module still drawn as a bare leaf, so the assertions below fix both halves of the shape:
 * ONE top-level row that is a pure toggle, and the check-request register INSIDE it.
 */
describe('the Financial module row', () => {
  const financialGroup = (permissions: string[]) =>
    visibleNavGroups(permissions).find((group) => group.id === 'financial');

  it('is one expandable module parent that holds the check-request register inside it', () => {
    const group = financialGroup(['financial.check.read'])!;
    expect(group).toBeDefined();

    // ONE top-level row — the module toggle — not a bare register leaf.
    expect(group.items).toHaveLength(1);
    const parent = group.items[0];
    expect(parent.label).toBe('مالی');
    // A real page, so the collapsed rail (which renders the parent as a LINK) cannot 404.
    expect(parent.href).toBe('/admin/financial/check-requests');
    expect(isExpandable(parent)).toBe(true);

    // The check requests are the CHILD, and they ARE the register route.
    expect(parent.children!.map((item) => item.label)).toEqual(['درخواست‌های چک']);
    expect(parent.children![0].href).toBe('/admin/financial/check-requests');
    expect(isExpandable(parent.children![0])).toBe(false);
  });

  it('hides the whole row without financial.check.read, and leaves the href a nav target', () => {
    // No grant, no row — `visibleNavGroups` drops a `children` array that empties, so the
    // group disappears rather than keeping an expandable control with nothing inside.
    expect(financialGroup([])).toBeUndefined();

    // The register stays reachable and RECORDABLE exactly as before: the restructure added no
    // href, so the server allowlist and the drift test are untouched, and a request's own id
    // is still not a target — an exact allowlist cannot hold a database id.
    expect(isNavTarget('/admin/financial/check-requests')).toBe(true);
    expect(isNavTarget('/admin/financial/check-requests/req-1')).toBe(false);
    // A request page keeps the module row selected, which is the parent+child href rule.
    expect(
      activeNavHref(
        '/admin/financial/check-requests/req-1',
        flattenNavItems(CORE_NAV.flatMap((entry) => entry.items))
      )
    ).toBe('/admin/financial/check-requests');
  });
});

/**
 * Phase 51-HR-2: `activeNavHref` keeps exactly ONE row selected now that a declared href
 * (`/admin/hr`) can be the prefix of another declared row in the same group
 * (`/admin/hr/employees`). `CoreSidebar` renders the row this helper picks, and nothing else.
 */
describe('activeNavHref', () => {
  const declared = () => flattenNavItems(CORE_NAV.flatMap((group) => group.items));

  it('picks the most specific row when one declared href shadows another', () => {
    expect(activeNavHref('/admin/hr/employees', declared())).toBe('/admin/hr/employees');
    // The module page still wins on its own route.
    expect(activeNavHref('/admin/hr', declared())).toBe('/admin/hr');
  });

  it('still resolves a detail route to the row that owns it', () => {
    // A personnel file has no row of its own, so its AREA stays selected…
    expect(activeNavHref('/admin/hr/employees/e-1', declared())).toBe('/admin/hr/employees');
    // …exactly like a blog post keeps the blog row, which is why `isNavItemActive` is a
    // prefix rule in the first place.
    expect(activeNavHref('/admin/blog/42', declared())).toBe('/admin/blog');
  });

  it('leaves an expandable parent to its own href', () => {
    // مکاتبات is a SECTION TOGGLE: the sub-tree keeps it open, but the selected row is the
    // child. That is the Phase 50 rule, now expressed by the same helper.
    expect(activeNavHref('/admin/correspondence/drafts', declared())).toBe(
      '/admin/correspondence/drafts'
    );
  });

  it('resolves nothing for a path the catalogue does not declare', () => {
    expect(activeNavHref('/admin/unknown', declared())).toBeNull();
    expect(activeNavHref('/admin', [])).toBeNull();
  });
});
/**
 * The module-order brief: the six business modules are declared — and therefore rendered
 * in the rail — in the product's own sequence,
 * مکاتبات → منابع انسانی → مالی → بازرگانی → انبار → تولید.
 *
 * WHY THIS LIVES WITH THE CATALOGUE AND NOT WITH THE SIDEBAR. `CoreSidebar` renders
 * `CORE_NAV` in declaration order, so the order IS this array: asserting it here catches
 * a reorder at its source instead of through a mounted DOM.
 *
 * RELATIVE, NOT EXACT. Each pair is compared by position, so inserting a future module
 * between two of these six stays legal — the brief fixes the SEQUENCE of the six, not the
 * membership of the whole rail. The non-module groups are asserted to bracket the run
 * (`overview` before it, `services` and then the CMS blog after it): the brief's sequence
 * begins at مکاتبات and ends at تولید, while the home/personal group opens the rail and
 * the two non-modules close it — وبلاگ was moved to the very bottom, and the rail-hidden
 * `platform` bucket renders nowhere, so it is not asserted at all.
 */
describe('CORE_NAV module order (module-order brief)', () => {
  const order = CORE_NAV.map((group) => group.id);
  const at = (id: string) => order.indexOf(id);

  // A group that is not declared answers -1 and would satisfy every `<` comparison
  // below, so the ids are pinned before the positions are.
  const MODULE_IDS = ['correspondence', 'hr', 'financial', 'commerce', 'inventory', 'production'];

  it('declares the six business modules in the briefed sequence', () => {
    for (const id of MODULE_IDS) {
      expect(order).toContain(id);
    }

    expect(at('correspondence')).toBeLessThan(at('hr'));
    expect(at('hr')).toBeLessThan(at('financial'));
    expect(at('financial')).toBeLessThan(at('commerce'));
    expect(at('commerce')).toBeLessThan(at('inventory'));
    expect(at('inventory')).toBeLessThan(at('production'));
  });

  it('keeps the non-module groups outside the module run', () => {
    // خانه and the personal rows open the rail...
    expect(at('overview')).toBeLessThan(at('correspondence'));
    // ...خدمات follows the last module, and the CMS blog closes the rail after it —
    // the blog's position IS its rail row, so nothing may be declared between them
    // except the rail-hidden platform bucket.
    expect(at('production')).toBeLessThan(at('services'));
    expect(at('services')).toBeLessThan(at('content'));
  });
});
