import type { LucideIcon } from 'lucide-react';
import {
  Archive,
  ArrowLeftRight,
  Bell,
  Boxes,
  BrainCircuit,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarClock,
  CalendarOff,
  ClipboardList,
  Factory,
  FileBarChart,
  FileEdit,
  FilePlus,
  FileText,
  Gauge,
  Home,
  Inbox,
  Landmark,
  LayoutDashboard,
  LifeBuoy,
  Mail,
  Megaphone,
  MessageSquare,
  Network,
  Package,
  Plane,
  ScrollText,
  Search,
  Send,
  ShoppingCart,
  Trash2,
  UserCircle,
  Users,
  Users2,
  Workflow,
} from 'lucide-react';

/**
 * Phase 49B: Core navigation definition.
 *
 * Every entry points at a route that actually exists in apps/web. No
 * placeholder or business-module targets are declared here.
 *
 * `permission` is optional and presentation-only: when set, the item is hidden
 * unless `GET /rbac` reports that permission. Hiding a link never replaces
 * backend authorization.
 */

export interface CoreNavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Permission string from the backend catalogue; omit for always-visible. */
  permission?: string;
  /**
   * Phase SIDEBAR-BADGES: when set, the row renders the caller's authoritative
   * unread count for that channel, fetched live from its own backend endpoint
   * (announcements → /announcements/unread-count, conversations →
   * /conversations/unread-count, surveys → /surveys/unread-count) and invalidated
   * by the matching realtime channel. Hidden when the count is zero.
   */
  badgeKey?: 'announcements' | 'conversations' | 'surveys';
  /**
   * Phase KPI-RUNTIME: an ALTERNATIVE gate — the item is visible when the caller holds ANY
   * ONE of these permissions, rather than a single `permission`.
   *
   * WHY IT IS NEEDED. `permission` is one string and `granted.has(...)` answers one question,
   * but the five approved KPIs span three domains: Production, Commerce and Financial. A
   * caller who may read Commerce KPIs and nobody else's is a legitimate reader, so gating the
   * row on any SINGLE remit would hide the page from exactly the people the backend serves,
   * while gating it on none would show it to everyone.
   *
   * The two fields are mutually exclusive in intent: `permission` stays the rule for the
   * 40-odd single-gate rows already declared here, and this one exists only for the row that
   * needs a union. It is presentation-only, exactly like `permission` — hiding a link never
   * replaces backend authorization, and `KpiRuntimeController` re-asks the same three-remit
   * question behind `@Roles(...)` plus a per-definition entitlement check.
   */
  anyOfPermissions?: readonly string[];
  /**
   * Phase 48C.1: real sub-navigation. Only items that declare children are
   * rendered as expandable groups — the sidebar never infers children from
   * permissions or from the active route. Leaf items therefore render no
   * expand/collapse affordance at all.
   */
  children?: CoreNavItem[];
  /**
   * Phase 49C-3: TRUE when the destination is no longer rendered in the rail's
   * STATIC navigation because a dedicated access path already exists elsewhere
   * (header user menu, header bell, date chip, dashboard widgets).
   *
   * Unlike the GROUP-level `sidebarHidden` below, this only shapes the static
   * rail list (`railNavGroups`). `visibleNavGroups` keeps returning the item, so
   * stored favourites and recent visits still resolve to a real row (STEP 8 of
   * the phase: never silently delete a user's navigation preferences), the href
   * stays a nav target for the 49K drift test, `pageTitleFor` keeps resolving,
   * and direct URLs keep working. The routes keep their existing server-side
   * authorization — "hidden from the rail" is never "unauthorized".
   */
  sidebarHidden?: boolean;
  /**
   * Phase 50-LOVABLE-PARITY: FALSE when the item must be excluded from the
   * favourites/recent personalization surfaces AND must render no star toggle in
   * the rail — matching the Lovable reference, whose correspondence tree has no
   * starred state at all. TRUE (the default) leaves the existing star behaviour
   * untouched.
   */
  favoriteable?: boolean;
  /**
   * Phase 50-LOVABLE-PARITY: TRUE when an expandable item's sub-tree starts
   * OPEN on first render, with no active child required — matching the Lovable
   * reference, which seeds the مکاتبات submenu open (`open: { mail: true }`).
   */
  defaultOpen?: boolean;
}

export interface CoreNavGroup {
  id: string;
  label: string;
  items: CoreNavItem[];
  /**
   * Phase 49C-2: TRUE when the group is no longer primary navigation and is reached
   * only through the Settings Center (`/home/settings`). A hidden group stays in
   * `CORE_NAV` ON PURPOSE:
   * - the hrefs remain nav targets, so direct URLs keep working, `pageTitleFor` keeps
   *   resolving their titles, and `isNavTarget`/visit recording keep their verified
   *   semantics (the 49K drift test against the server's `NAV_TARGETS` stays green);
   * - the server allowlist never changes, so nothing backend-side moves.
   * Only the RAIL hides the group, via `visibleNavGroups`.
   */
  sidebarHidden?: boolean;
}

export const CORE_NAV: CoreNavGroup[] = [
  /*
   * GROUP ORDER (module-order brief). `overview` — خانه and the personal rows — opens
   * the rail, the SIX business modules follow in the sequence the product asked for:
   *
   *   مکاتبات → منابع انسانی → مالی → بازرگانی → انبار → تولید
   *   correspondence → hr → financial → commerce → inventory → production
   *
   * مکاتبات used to CLOSE that run and HR to open it, and وبلاگ used to sit directly
   * under خانه; only the DECLARATION ORDER changed. Nothing technical moved with the
   * rows: group ids, labels, hrefs, permission gates, `pageTitleFor`,
   * favourites/recent resolution (which resolve href → item, never position) and the
   * 49K drift test against the server's `NAV_TARGETS` — an unordered SET — are all
   * untouched.
   *
   * The two non-module groups close the rail: `services` first, then `content`, whose
   * single وبلاگ row is now the LAST row the sidebar renders. `platform` stays declared
   * after them, but it is the Settings-Center bucket with `sidebarHidden`, so it
   * renders nowhere and displaces nothing. The HR configuration surfaces («سیاست‌های
   * مرخصی», «پیکر‌بندی ماموریت‌ها») moved INTO that bucket — see the HR group's own note
   * below — so the rail now carries OPERATIONAL rows only and every configuration
   * destination is reached from «تنظیمات».
   *
   * `core-nav.spec.ts` pins the RELATIVE order of the six rather than the exact
   * array, so a module inserted between them later stays a one-line change.
   */
  {
    id: 'overview',
    label: 'عمومی',
    items: [
      { label: 'خانه', href: '/home', icon: Home },
      /*
       * Phase MANAGEMENT-DASHBOARD-V1: the management dashboard at `/home/management`
       * («نمای مدیریت»). A first-class destination, placed right after «خانه».
       *
       * GATED ON A UNION OF THE FOUR V1 SOURCE REMITS: each card reads one of them, and a
       * caller holding none sees no row. A card the caller cannot read renders its own
       * forbidden state, so holding any one remit is enough to open the page.
       */
      {
        label: 'نمای مدیریت',
        href: '/home/management',
        icon: LayoutDashboard,
        anyOfPermissions: [
          'production.bom.read',
          'commerce.read',
          'financial.check.read',
          'hr.mission.approve',
        ],
      },

      /*
       * Phase KPI-RUNTIME: the five approved KPIs. Unlike the Reporting routes — which have
       * deliberately NO rail row because they are registers of an existing module — a KPI
       * overview is a first-class management destination, so it is discoverable rather than
       * reachable only by URL.
       *
       * GATED ON A UNION, NOT ONE STRING: all three remits appear because the catalogue's
       * five definitions read from Production, Commerce and Financial alike. See the
       * `anyOfPermissions` field above for why a single `permission` cannot express that.
       */
      {
        label: 'شاخص‌های کلیدی عملکرد',
        href: '/home/kpis',
        icon: Gauge,
        anyOfPermissions: ['production.bom.read', 'commerce.read', 'financial.check.read'],
      },
      // Phase 49C-3: removed from the STATIC rail — the header user menu's «حساب من»
      // entry (49C-1) and the dashboard identity widget's «مشاهده حساب من» action are
      // the dedicated access paths. The href stays a nav target, so direct URLs,
      // titles, the drift test and favourites/recent resolution all keep working.
      {
        label: 'حساب من',
        href: '/home/profile',
        icon: UserCircle,
        sidebarHidden: true,
      },
      // Phase 49E. Deliberately NOT permission-gated: notifications are personal
      // and the backend routes carry no `@Roles()` check, so gating the link would
      // hide a page every authenticated user is entitled to.
      // Phase 49C-3: removed from the STATIC rail — the header bell (unread badge +
      // panel + «مشاهده همه اعلان‌ها») and the dashboard notifications widget are the
      // dedicated access paths. Same preserved contract as «حساب من» above.
      {
        label: 'اعلان‌ها',
        href: '/home/notifications',
        icon: Bell,
        sidebarHidden: true,
      },
      // Phase 49F. Also NOT permission-gated: a conversation is personal and the
      // backend routes carry no `@Roles()` check — membership is the only
      // authorization edge, enforced server-side on every read and write.
      {
        label: 'اطلاعیه‌ها',
        href: '/home/announcements',
        icon: Megaphone,
        badgeKey: 'announcements',
      },
      {
        label: 'پیام‌ها و گفتگو‌ها',
        href: '/home/messages',
        icon: MessageSquare,
        badgeKey: 'conversations',
      },
      // Phase 49H. Also NOT permission-gated, but for a different reason than
      // support: `admin.surveys.manage` and `admin.surveys.results` ARE seeded in
      // core_db, so gating on them would work — it would just hide the page from
      // every non-admin, and answering a published survey is an ordinary
      // authenticated-user capability. The authoring and results controls inside the
      // page are driven by the server-computed `canManage` / `canViewResults` flags
      // instead, so a participant sees the page without seeing admin affordances.
      // Moved out of the `services` group: it belongs directly under پیام‌ها in the
      // communication/personal block of the overview group.
      { label: 'نظر‌سنجی‌ها', href: '/home/surveys', icon: ClipboardList, badgeKey: 'surveys' },
      // Phase 49I. Also NOT permission-gated, and for the strongest version of the
      // reason: a reminder is owned by exactly one user, the backend introduces no
      // calendar permission at all, and ownership is the only authorization edge. The
      // sidebar date chip links here, so gating the item would orphan the chip.
      // Phase 49C-3: removed from the STATIC rail — the rail's own date chip (deep link
      // with the selected date) and the dashboard reminders widget's «تقویم و یادآور‌ها»
      // action are the dedicated access paths. Same preserved contract as «حساب من».
      {
        label: 'تقویم',
        href: '/home/calendar',
        icon: CalendarDays,
        sidebarHidden: true,
      },
      // Phase 49D-1. `admin.users.read` is the permission the backend actually
      // enforces on GET /users/directory, so the same string is used here —
      // hiding the link is presentation-only and never replaces that check.
      {
        label: 'دفترچه سازمانی',
        href: '/home/directory',
        icon: Users,
        permission: 'admin.users.read',
      },
    ],
  },
  {
    id: 'correspondence',
    label: 'مکاتبات',
    // Phase 50: Official Correspondence. Deliberately NOT permission-gated, exactly
    // like پیام‌ها / پشتیبانی / نظر‌سنجی‌ها above: the personal workflow (drafting,
    // sending, receiving, referring, archiving into one's own folders) is an
    // ordinary authenticated-user capability bounded by ownership/recipient edges
    // and tenant scope INSIDE CorrespondenceService. The three seeded
    // correspondence permissions (correspondence.manage,
    // correspondence.confidential.read / .manage) gate tenant-wide and
    // confidential operations inside the pages themselves — never the entry.
    //
    // Phase 50-CORRECTION: مکاتبات is a REAL expandable parent item (the first
    // `children` group in the rail, reusing the existing Phase 48C.1 sub-navigation
    // pattern), not a section heading with flat rows. It renders as a pure toggle
    // row (Lovable parity): clicking the PARENT row opens/closes the sub-tree — no
    // separate chevron needed — and a sub-tree whose child is the active route opens
    // by default (`containsActive`) and stays open during child navigation.
    items: [
      {
        label: 'مکاتبات',
        // The parent row is a SECTION TOGGLE in the rail (Lovable parity), not a
        // destination: clicking it only opens/closes the sub-tree. The cartable
        // page is no longer linked from the sidebar — the «کارتابل» child was
        // removed with the parity work, and «صندوق دریافت» is planned as a
        // dedicated core entry later. The href stays DECLARED so direct URLs,
        // titles, visit recording and the 49K drift test keep working.
        href: '/home/correspondence',
        icon: Mail,
        // Phase 50-LOVABLE-PARITY: the correspondence tree mirrors the Lovable
        // reference — no favourite star anywhere in the tree (`favoriteable: false`
        // hides the toggle and keeps these hrefs out of the favourites/recent
        // personalization groups). The submenu starts CLOSED: it still opens on
        // its own whenever a correspondence route is active (containsActive).
        favoriteable: false,
        children: [
          {
            label: 'پیشخوان مکاتبات',
            href: '/home/correspondence',
            icon: LayoutDashboard,
            favoriteable: false,
          },
          {
            label: 'ایجاد نامه جدید',
            href: '/home/correspondence/new',
            icon: FilePlus,
            favoriteable: false,
          },
          {
            label: 'پیش‌نویس‌ها',
            href: '/home/correspondence/drafts',
            icon: FileEdit,
            favoriteable: false,
          },
          {
            label: 'نامه‌های ارسالی',
            href: '/home/correspondence/sent',
            icon: Send,
            favoriteable: false,
          },
          {
            label: 'جستجو',
            href: '/home/correspondence/search',
            icon: Search,
            favoriteable: false,
          },
          {
            label: 'بایگانی',
            href: '/home/correspondence/archive',
            icon: Archive,
            favoriteable: false,
          },
        ],
      },
    ],
  },
  {
    id: 'hr',
    label: 'منابع انسانی',
    /*
     * Phase 51-HR-2: Human Resources.
     *
     * GATED ON THE READ PERMISSIONS THE HR CONTROLLERS THEMSELVES ENFORCE, and — unlike
     * `support.tickets` (49G) — these ARE seeded in core_db
     * (20260916100100_seed_hr_permission_grants), so the gate genuinely works instead of
     * hiding the module from everyone: `hr.employees.read` on `GET /hr/employees`,
     * `hr.organization.read` on `GET /hr/organization/summary`, `hr.positions.read` on
     * `GET /hr/positions`, and `hr.attendance.read` on `GET /hr/attendance` (51-HR-2E, the
     * register). The `hr.*.manage` writes are deliberately NOT used here: a READ
     * is what entitles a user to see the module, and the editing affordances inside the
     * pages are driven by the manage permissions separately. Hiding the link is
     * presentation-only and never replaces those server-side checks.
     *
     * THE MODULE ROW IS A REAL EXPANDABLE PARENT (ui-redesign): the same dropdown
     * pattern as the مکاتبات tree — clicking the row opens/closes the sub-tree and
     * the chevron rotates. `/home/hr` itself is a real page, so it is kept reachable
     * as the «پیشخوان» child rather than the row navigating anywhere. The parent is
     * gated on the UNION of every child read (`anyOfPermissions`): holding any single
     * area grant shows the toggle, and `visibleNavGroups` reduces the sub-tree to the
     * children that caller may actually open — an all-forbidden tree degrades to a
     * leaf automatically.
     */
    items: [
      {
        label: 'منابع انسانی',
        href: '/home/hr',
        icon: Users2,
        /*
         * THE UNION OF THE CHILDREN'S READS, AND — SINCE THE CONFIGURATION MOVE — NOTHING
         * ELSE. `hr.leave.policy` and `hr.mission.policy` used to be listed here because
         * they opened the two configuration rows inside this tree; those rows now live in
         * the hidden `platform` bucket (see its own note) and open the Settings Center's
         * «منابع انسانی» tab instead. Keeping either grant in this union would offer a
         * caller who holds ONLY a configuration grant a module row whose sub-tree is empty
         * — the item degrades to a leaf — pointing at `/home/hr`, a page that grant does
         * not read. The configuration authority's destination is the settings tab, and
         * that is the only thing it now opens.
         */
        anyOfPermissions: [
          'hr.organization.read',
          'hr.employees.read',
          'hr.positions.read',
          'hr.attendance.read',
          'hr.attendance.read.self',
          'hr.leave.read.self',
          'hr.mission.read.self',
          'hr.leave.read',
          'hr.leave.approve',
          'hr.leave.read.team',
          'hr.mission.read',
          'hr.mission.approve',
          'hr.mission.read.team',
        ],
        children: [
          // The home screen's OWN read is `hr.organization.read`: the aggregate it renders
          // comes from `GET /hr/organization/summary`, which the organization controller
          // guards with that permission — its own comment calls it "the real aggregate the HR
          // home screen renders". The five latest personnel files it also loads need
          // `hr.employees.read`, still enforced server-side per call, so a caller holding only
          // the organization grant reaches the page and gets its own 403 rather than a link
          // that bypasses anything.
          {
            label: 'پیشخوان منابع انسانی',
            href: '/home/hr',
            icon: LayoutDashboard,
            permission: 'hr.organization.read',
          },
          {
            label: 'کارکنان',
            href: '/home/hr/employees',
            icon: Users2,
            permission: 'hr.employees.read',
          },
          {
            label: 'چارت سازمانی',
            href: '/home/hr/organization',
            icon: Network,
            permission: 'hr.organization.read',
          },
          {
            label: 'سمت‌ها',
            href: '/home/hr/positions',
            icon: Briefcase,
            permission: 'hr.positions.read',
          },
          // One canonical report; the legacy administrative attendance routes redirect here.
          {
            label: 'گزارش تردد پرسنل',
            href: '/home/reporting/hr/personnel-traffic',
            icon: FileBarChart,
            permission: 'hr.attendance.read',
          },
          // The SELF-SERVICE page, gated on its OWN permission — `hr.attendance.read.self`,
          // not the register read. A staff account holding only the self grant sees this row
          // and nothing else under the module: the register and the report stay hidden, the
          // same boundary `AttendanceController` enforces server-side.
          {
            label: 'حضور و غیاب من',
            href: '/home/hr/my-attendance',
            icon: CalendarDays,
            permission: 'hr.attendance.read.self',
          },
          // Phase 51-HR-3A. The leave register — the requests this tenant has RECORDED, over the
          // tenant's OWN catalogue of leave kinds. Gated on `hr.leave.read`, the read both
          // `LeaveRequestsController.list` and `LeaveTypesController.list` enforce and the read
          // `20260919120000_seed_hr_leave_permission_grants` seeds in core_db — and NOT on
          // `hr.leave.manage`, for the reason the rows above give: a read is what entitles a person
          // to open a page, and the register's own card writes nothing. The withdraw and approve controls
          // inside the page are driven by the manage and approve grants separately.
          //
          // STILL ONE ROW, AND STILL NO ROW FOR THE CATALOGUE. The catalogue (`/hr/leave-types`) was
          // never a route of its own and was never a nav target — it was a CARD inside this page. Its
          // ADMINISTRATION is now a section of the Settings Center's HR tab, where configuration
          // belongs; what stays here is its READ, the filter vocabulary and the precondition for
          // submitting anything at all. A row that would open a page whose contents already live
          // elsewhere is exactly what this list does not need.
          {
            label: 'مرخصی‌ها',
            href: '/home/hr/leave',
            icon: CalendarOff,
            anyOfPermissions: [
              'hr.leave.read.self',
              'hr.leave.read.team',
              'hr.leave.read',
              'hr.leave.approve',
            ],
          },
          // The MANAGER leave surfaces — two further grants on the same module, and neither is the
          // register's read:
          //
          //   * «تأیید مرخصی» asks for `hr.leave.approve` — the grant `GET
          //     /hr/leave-requests/approvals/pending` and both decision routes enforce. NOT
          //     `hr.leave.read`: `HrLeaveApprovalView` states that it deliberately does not consult
          //     that grant, because holding it would let a reader see a queue they can never decide.
          //   * «مرخصی زیرمجموعه» asks for `hr.leave.read.team` — the grant `GET
          //     /hr/leave-requests/team` enforces, whose scope is the actor's DIRECT REPORTS resolved
          //     server-side. A holder of `hr.leave.read` sees the tenant register, not this row.
          // Team and approval reads are tabs of the leave workspace.
          /*
           * TWO CONFIGURATION ROWS USED TO SIT HERE — «سیاست‌های مرخصی» (Phase 54-I) and «پیکر‌بندی
           * ماموریت‌ها» (Phase 55). The platform-wide configuration brief moved BOTH into the Settings
           * Center: each is declared in the hidden `platform` bucket below, and each is a section of the
           * «منابع انسانی» settings tab (`?tab=hr&view=...`). The rail therefore carries this module's
           * OPERATIONAL rows only, and every configuration destination is reached from «تنظیمات» — the
           * same product decision UI-4 applied to the Commerce configuration domain.
           *
           * NOTHING ABOUT THE SURFACES THEMSELVES CHANGED. Both routes still exist, still carry their own
           * grants (`hr.leave.policy`, `hr.mission.policy` — the grants their controllers enforce), still
           * resolve their titles through `pageTitleFor`, and remain nav targets: direct URLs, favourites
           * and recent visits keep working exactly as before, because those resolve href → item and never
           * a rail position.
           *
           * THE THIRD SURFACE OF THAT MOVE HAD NO ROW TO RETIRE. The leave-type catalogue
           * (`/hr/leave-types`) was never a route of its own — it was a CARD inside the leave register —
           * so nothing in this list changes for it: its administration now lives in the same settings tab
           * (`?tab=hr&view=leave-types`) under `hr.leave.manage`, the grant its own write routes enforce.
           * The register keeps the READ of it, which is exactly what its filter vocabulary and its
           * request form need, and the catalogue's own card is gone from that page rather than left to
           * rot beside a section that owns it.
           */
          // One workspace per domain; any authorized tab makes its entry visible.
          // Each mounted panel independently enforces its own grant before reading data.
          // Manage/policy grants do not confer workspace read access.
          {
            label: 'ماموریت‌ها',
            href: '/home/hr/missions',
            icon: Plane,
            anyOfPermissions: [
              'hr.mission.read.self',
              'hr.mission.read.team',
              'hr.mission.read',
              'hr.mission.approve',
            ],
          },
          // Team and approval reads are tabs of the mission workspace.
        ],
      },
    ],
  },
  {
    id: 'financial',
    label: 'مالی',
    items: [
      /*
       * The Financial module: the check-request register, reached through an expandable
       * Financial module row.
       *
       * WHY THE MODULE ROW IS A DROPDOWN PARENT. Every other module — Commerce, Inventory,
       * Production, HR — presents its surfaces as ONE expandable module row with the pages
       * inside it, and Financial was the last module still drawn as a bare leaf. The parent
       * is a PURE TOGGLE on the expanded rail (`NavRow` renders a `<button>`, never a link)
       * and a plain LINK on the collapsed rail, which is why its `href` is the register
       * itself: the one real page this module ships. An invented `/home/financial` home
       * would 404 for a collapsed rail and could never be a nav target, so none is declared.
       *
       * ONE CHILD TODAY, DELIBERATELY. The catalogue declares no placeholder targets, so the
       * sub-tree lists exactly what exists; a second financial surface joins this list when
       * it ships. That is also why the parent carries a real gate rather than none.
       *
       * GATED ON `financial.check.read` — the read `CheckRequestListView` enforces and the
       * seed in core_db grants. `visibleNavGroups` filters a child by the same rule and drops
       * a `children` array that empties, so a caller without the grant loses the whole row
       * instead of getting a link that would 403.
       *
       * `/home/financial/check-requests` IS THE ONLY ALLOWLISTED HREF IN THIS GROUP: the
       * create route (`/new`) and the detail/edit routes are reached from inside the
       * register, and an exact href allowlist can never hold a request id — the same rule
       * every other register states for its own detail pages.
       */
      {
        label: 'مالی',
        href: '/home/financial',
        icon: Landmark,
        permission: 'financial.check.read',
        children: [
          {
            label: 'پیشخوان مالی',
            href: '/home/financial',
            icon: Landmark,
            permission: 'financial.check.read',
          },
          {
            label: 'درخواست‌های چک',
            href: '/home/financial/check-requests',
            icon: Landmark,
            permission: 'financial.check.read',
          },
        ],
      },
    ],
  },
  {
    id: 'commerce',
    /*
     * RENAME (UI VOCABULARY): the module's DISPLAY name is «بازرگانی» — the Persian term
     * the product now uses for this domain. Nothing technical moved with the words: the
     * group id stays `commerce`, every route stays `/home/commerce/*`, and every gate
     * stays `commerce.*`. The Persian name changed consistently wherever the module was
     * named (this catalogue, the page titles, the Settings Center tab, the module home
     * and the report copy) so no screen still says «تدارکات».
     */
    label: 'بازرگانی',
    /*
     * PHASE UI-1: Procurement. THREE rows — the only routes this phase ships; the
     * configuration areas (commercial policy, workflow) arrive with the phases that
     * implement them, because this catalogue declares no placeholder targets.
     *
     * GATED ON THE PERMISSION EACH SURFACE ANSWERS TO, and the strings are seeded in
     * core_db by 20260926100100_seed_commerce_permission_grants, so the gates genuinely
     * work: `commerce.read` on the home and the register (both read
     * GET /commerce/purchase-documents) and `commerce.approve` on the task workspace —
     * the grant C1's only decision route (POST /commerce/commercial-approvals/:id/decision)
     * enforces. A user without `commerce.read` therefore sees no row that would 403.
     * Hiding a link is presentation only; every route keeps its server-side gate, and the
     * module is additionally entitlement-gated (module `commerce`, feature `purchase`).
     */
    items: [
      // ui-redesign: the module row is an expandable dropdown parent (same pattern as
      // مکاتبات and منابع انسانی) — a pure toggle with the rotating chevron. `/home/commerce`
      // stays reachable as the «پیشخوان» child; the parent is gated on the union of the
      // child remits so any entitled caller sees it.
      {
        label: 'بازرگانی',
        href: '/home/commerce',
        icon: ShoppingCart,
        anyOfPermissions: ['commerce.read', 'commerce.approve'],
        children: [
          {
            label: 'پیشخوان بازرگانی',
            href: '/home/commerce',
            icon: ShoppingCart,
            permission: 'commerce.read',
          },
          {
            label: 'نیازمند اقدام من',
            href: '/home/commerce/tasks',
            icon: Inbox,
            permission: 'commerce.approve',
          },
          {
            label: 'درخواست‌های خرید',
            href: '/home/commerce/purchases',
            icon: Package,
            permission: 'commerce.read',
          },
          {
            // SUPPLIER MASTER DATA: the directory register — a read for anyone
            // holding `commerce.read`; the WRITE button on that screen and every
            // banking screen are gated by `commerce.supplier.manage` in the view.
            label: 'تأمین‌کنندگان',
            href: '/home/commerce/suppliers',
            icon: Building2,
            permission: 'commerce.read',
          },
        ],
      },
    ],
  },
  {
    id: 'inventory',
    label: 'انبار',
    /*
     * PHASE W1-UI: Warehouse & stock. SIX rows — every route this phase ships;
     * all gated on `inventory.read`, the grant every GET under `/inventory/*`
     * enforces (seeded by the inventory permission migrations in core_db). The
     * WRITE affordances inside each screen are gated further by
     * `inventory.manage` / `inventory.approve` in the views, exactly as the
     * server enforces them. The module is additionally entitlement-gated
     * (module `inventory`, feature `stock`).
     */
    items: [
      {
        label: 'انبار',
        href: '/home/inventory',
        icon: Boxes,
        permission: 'inventory.read',
        children: [
          {
            label: 'پیشخوان انبار',
            href: '/home/inventory',
            icon: Boxes,
            permission: 'inventory.read',
          },
          {
            label: 'موجودی انبار',
            href: '/home/inventory/stock',
            icon: Package,
            permission: 'inventory.read',
          },
          {
            label: 'دفتر گردش کالا',
            href: '/home/inventory/movements',
            icon: ScrollText,
            permission: 'inventory.read',
          },
          {
            label: 'انتقال بین انبار‌ها',
            href: '/home/inventory/transfers',
            icon: ArrowLeftRight,
            permission: 'inventory.read',
          },
          {
            label: 'شمارش موجودی',
            href: '/home/inventory/counts',
            icon: ClipboardList,
            permission: 'inventory.read',
          },
          {
            label: 'انبار‌ها و محل‌ها',
            href: '/home/inventory/warehouses',
            icon: Building2,
            permission: 'inventory.read',
          },
          {
            label: 'کالا‌ها',
            href: '/home/inventory/items',
            icon: Archive,
            permission: 'inventory.read',
          },
        ],
      },
    ],
  },
  {
    id: 'production',
    label: 'تولید',
    items: [
      /*
       * The Production module: the BOM register and its change-request queue.
       * Both children read through `production.bom.read` — the grant
       * `ProductionBomListView`/`ProductionBomChangeListView` name in their own
       * refusal — seeded in core_db so the gate genuinely works. Manage/approve
       * stay INSIDE the pages; a write grant never entitles the row, the same
       * rule every module above states.
       */
      {
        label: 'تولید',
        href: '/home/production',
        icon: Factory,
        anyOfPermissions: ['production.bom.read'],
        children: [
          {
            label: 'دفترچه فرمول‌ها (BOM)',
            href: '/home/production',
            icon: Factory,
            permission: 'production.bom.read',
          },
          {
            label: 'درخواست‌های تغییر',
            href: '/home/production/changes',
            icon: FileEdit,
            permission: 'production.bom.read',
          },
        ],
      },
    ],
  },
  {
    id: 'services',
    label: 'خدمات',
    items: [
      // Phase 49G. Deliberately NOT permission-gated: filing and reading your own
      // ticket is personal, and the requester-facing backend routes carry no
      // `@Roles()` check — ownership is the authorization edge, enforced server-side.
      // Gating on `support.tickets` would hide the page from everyone, because that
      // permission exists in the catalogue but is not seeded in core_db.
      // Phase 49C-5: removed from the STATIC rail — the header user menu's «پشتیبانی»
      // entry (between «تنظیمات» and «خروج», rendered by `CoreHeader`) is the
      // dedicated access path; it deliberately does NOT live in the Settings Center.
      // Like every `sidebarHidden` entry, the href stays a nav target:
      // `visibleNavGroups` still returns it, so titles, the 49K drift test,
      // direct URLs and favourites/recent resolution all keep working. Ungated here
      // AND ungated as the menu entry — a user gains nothing new by either path, and
      // the route keeps its own server-side authorization regardless.
      { label: 'پشتیبانی', href: '/home/support', icon: LifeBuoy, sidebarHidden: true },
      // نظر‌سنجی‌ها moved to the overview group, directly under پیام‌ها و گفتگو‌ها —
      // a nav-order-only change; the href, icon and ungated semantics are unchanged.
    ],
  },
  /*
   * The CMS baseline is declared LAST in the rail: the module-order brief moved وبلاگ
   * from directly under خانه to the bottom of the sidebar, and `CoreSidebar` renders
   * `CORE_NAV` in declaration order — so this group's position IS the row's position.
   * Only the declaration moved; the item keeps its label, href, icon and `blog.read`
   * gate, and `visibleNavGroups`/`pageTitleFor` resolve it by href exactly as before.
   *
   * The rail-hidden `platform` bucket is declared below without pushing anything under
   * it: `visibleNavGroups` drops that group for everyone, so وبلاگ stays the last row
   * the rail actually renders.
   */
  {
    id: 'content',
    label: 'مدیریت محتوا',
    items: [
      // Preserved CMS baseline. `blog.read` exists in the backend permission
      // catalogue and is returned by GET /rbac for content roles.
      { label: 'وبلاگ', href: '/home/blog', icon: FileText, permission: 'blog.read' },
    ],
  },
  {
    id: 'platform',
    label: 'تنظیمات پلتفرم',
    // Phase 49C-2: this group moved OUT of the sidebar. Its destinations are now
    // tabs inside the Settings Center (/home/settings) reached from the header user
    // menu's «تنظیمات» entry. The hrefs stay declared here (see `sidebarHidden`) so
    // direct routes, titles, drift checks and visit recording keep working.
    //
    // It is also the platform's CONFIGURATION BUCKET: the module configuration
    // surfaces that a later brief moved out of the module trees (the HR rows at the
    // end of this list) are declared here for exactly the same reason — a settings
    // destination is not primary navigation, and its route must outlive its rail row.
    sidebarHidden: true,
    items: [
      // Phase 49J-0. Gated on `admin.ai.read`, the permission the controller enforces on
      // the two read routes — and unlike `support.tickets` (49G) this one IS seeded in
      // core_db, so the gate genuinely works rather than hiding the page from everyone.
      // `admin.ai.manage` is NOT used here: OPERATIONS_ADMIN holds read only and is
      // entitled to see which provider and model are live.
      {
        label: 'هوش مصنوعی',
        href: '/home/ai',
        icon: BrainCircuit,
        permission: 'admin.ai.read',
      },
      // Phase 49L. Gated on `admin.integrations.read`, the permission the controller
      // enforces on its three read routes — seeded in core_db by
      // 20260904120500_seed_integration_permission_grants, so the gate genuinely works.
      // `admin.integrations.manage` is NOT used here, for the same reason as AI:
      // OPERATIONS_ADMIN holds read only and is entitled to see whether automation is
      // reaching the engine when diagnosing. The write controls inside the page are
      // driven by the manage permission separately.
      {
        label: 'اتوماسیون و یکپارچه‌سازی',
        href: '/home/integrations',
        icon: Workflow,
        permission: 'admin.integrations.read',
      },
      // Phase 49M. Gated on `admin.modules.read`, the permission the controller enforces on
      // its four read routes — seeded in core_db by
      // 20260905120500_seed_module_permission_grants, so the gate genuinely works.
      // `admin.modules.manage` is NOT used here, for the same reason as AI and 49L:
      // OPERATIONS_ADMIN holds read only and is entitled to see whether a module is
      // registered and reachable when diagnosing. The write controls inside the page are
      // driven by the manage permission separately.
      //
      // ONE ENTRY, NOT ONE PER MODULE. A nav item per registered module would make the
      // navigation tree depend on database rows and would break the 49K drift test the
      // moment a module was registered — the registry page lists them instead.
      {
        label: 'ماژول‌ها و سرویس‌های متصل',
        href: '/home/modules',
        icon: Boxes,
        permission: 'admin.modules.read',
      },
      // Phase 49M-2. Gated on `admin.observability.read`, the permission the controller
      // enforces on its read routes — seeded in core_db by
      // 20260905160000_seed_observability_permission_grants, so the gate genuinely works.
      //
      // THIS PERMISSION IS THE RIGHT GATE FOR THE NAV ENTRY even though the page's security
      // tab needs `admin.security.read` as well: OPERATIONS_ADMIN holds the former and not
      // the latter, and it is entitled to reach the page for application logs and lifecycle
      // history. Gating the entry on the narrower permission would hide the whole page from
      // the role that diagnoses incidents. The tab itself is driven by the security
      // permission separately, the same pattern the AI and 49L pages use for write controls.
      {
        label: 'لاگ‌ها و رخداد‌ها',
        href: '/home/observability',
        icon: ScrollText,
        permission: 'admin.observability.read',
      },
      /*
       * THE MODULE CONFIGURATION SURFACES LIVE IN THIS BUCKET TOO. They are the same kind of
       * destination as the four platform views above — settings, not primary navigation — so they get
       * the same treatment: declared HERE so the hrefs stay nav targets (direct URLs,
       * `pageTitleFor`, the 49K drift test against the server's `NAV_TARGETS`, and favourites/recent
       * visits, which resolve href → item and never a rail position), and rendered by a Settings
       * Center tab rather than by a rail row.
       *
       * BOTH ROWS MOVED HERE FROM THE HR SUB-TREE, WITH THEIR GRANTS UNCHANGED: `hr.mission.policy` on
       * «پیکر‌بندی ماموریت‌ها» — the grant every catalogue, approval-definition and policy-version
       * route of the Mission module answers to — and `hr.leave.policy` on «سیاست‌های مرخصی» — the
       * grant the simulate route, version authoring and publish enforce. Nothing became more or less
       * reachable; only the path to it did. They are the two sections of the «منابع انسانی» settings
       * tab (`?tab=hr&view=...`), whose own component states the domain's mental model.
       */
      {
        label: 'پیکر‌بندی ماموریت‌ها',
        href: '/home/hr/missions/configuration',
        icon: Workflow,
        permission: 'hr.mission.policy',
      },
      {
        label: 'محدوده مشاهده تردد',
        href: '/home/settings/attendance-visibility',
        icon: CalendarClock,
        permission: 'hr.attendance.scope.manage',
      },
      {
        label: 'سیاست‌های مرخصی',
        href: '/home/hr/leave-policies',
        icon: CalendarOff,
        permission: 'hr.leave.policy',
      },
      /*
       * CENTRAL TRASH (platform-wide «سطل زباله»): a GLOBAL platform destination,
       * not a row inside any module tree — it moved out of the overview group so no
       * module menu owns it and it is never duplicated. The page serves every
       * user's OWN deleted items, so the entry stays ungated exactly like the
       * personal surfaces above; the tenant-wide management view behind it is gated
       * server-side by `admin.trash.manage` on `/trash`. The rail-hidden bucket
       * keeps /home/trash a declared nav target (titles, direct URLs, the 49K drift
       * test and favourites/recent all keep working) while the Settings Center's
       * «سطل زباله» tab is the dedicated access path.
       */
      {
        label: 'سطل زباله',
        href: '/home/trash',
        icon: Trash2,
      },
    ],
  },
];

/**
 * Presentation-only filter. Items without a permission are always visible.
 *
 * `enforce` is false while permissions are still loading or when `GET /rbac`
 * failed. In that case gated items stay visible so the existing CMS entry never
 * disappears because of a transient error — the backend still returns 403 for
 * anyone who lacks the permission.
 */
export function visibleNavGroups(
  permissions: string[],
  enforce = true,
  source: CoreNavGroup[] = CORE_NAV
): CoreNavGroup[] {
  const granted = new Set(permissions);

  const allowed = (item: CoreNavItem) => {
    if (!enforce) return true;
    if (item.permission && granted.has(item.permission)) return true;
    if (item.anyOfPermissions?.some((permission) => granted.has(permission))) return true;
    // Neither gate declared: the row is visible to every authenticated user.
    return !item.permission && !item.anyOfPermissions;
  };

  // Children are filtered by the same rule. A `children` array that becomes
  // empty is dropped entirely so the item degrades to a real leaf and loses its
  // chevron, rather than keeping an expandable control with nothing inside.
  const filterItem = (item: CoreNavItem): CoreNavItem => {
    if (!item.children?.length) return item;

    const children = item.children.filter(allowed).map(filterItem);
    const { children: _omit, ...leaf } = item;

    return children.length > 0 ? { ...item, children } : leaf;
  };

  return (
    source
      .map((group) => ({
        ...group,
        items: group.items.filter(allowed).map(filterItem),
      }))
      .filter((group) => group.items.length > 0)
      // Phase 49C-2: Settings-Center-only groups never render in the rail. Hidden
      // groups are filtered AFTER the permission pass, so their items keep their own
      // permission gates wherever they are rendered (Settings Center tabs).
      .filter((group) => !group.sidebarHidden)
  );
}

/**
 * Phase 49C-3: strips the item-level `sidebarHidden` personal destinations
 * (حساب من / اعلان‌ها / تقویم) from an ALREADY permission-filtered group list.
 * Groups whose every item is hidden disappear entirely — the rail never renders
 * an empty group header.
 *
 * Deliberately a separate pass over `visibleNavGroups` output rather than a
 * different query path: `CoreSidebar` keeps ONE navigation seam, and the
 * favourites/recent resolver keeps consuming the FULL `visibleNavGroups` result,
 * so a pinned «تقویم» still resolves to a real row after the static row is gone.
 * The routes are ungated personal destinations that still exist — hiding the
 * static row must not delete the user's personalization (unlike the 49C-2
 * platform group, whose destinations left the rail together with their Settings
 * Center remount).
 */
export function toRailGroups(groups: CoreNavGroup[]): CoreNavGroup[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.sidebarHidden),
    }))
    .filter((group) => group.items.length > 0);
}

/** The rail's STATIC list: permission-filtered, minus the deduplicated personal rows. */
export function railNavGroups(
  permissions: string[],
  enforce = true,
  source: CoreNavGroup[] = CORE_NAV
): CoreNavGroup[] {
  return toRailGroups(visibleNavGroups(permissions, enforce, source));
}

/**
 * Single source of truth for the chevron: an item is expandable only when the
 * navigation structure gives it at least one visible child.
 */
export function isExpandable(item: CoreNavItem): boolean {
  return (item.children?.length ?? 0) > 0;
}

/** Flattens an item and every descendant, for title/active resolution. */
export function flattenNavItems(items: CoreNavItem[]): CoreNavItem[] {
  return items.flatMap((item) => [item, ...flattenNavItems(item.children ?? [])]);
}

/**
 * Phase 50-CORRECTION: hrefs for drift-checking, visit recording and resolution.
 * Same as flattenNavItems but deduplicates by href, keeping the declared set
 * duplicate-free for the drift test against SERVER_NAV_TARGETS. (A safety net:
 * after the parity work the مکاتبات parent no longer shares its href with a
 * «کارتابل» child, so currently nothing actually duplicates.)
 */
export function uniqueNavHrefs(items: CoreNavItem[]): CoreNavItem[] {
  const seen = new Set<string>();
  const out: CoreNavItem[] = [];
  for (const item of flattenNavItems(items)) {
    if (seen.has(item.href)) continue;
    seen.add(item.href);
    out.push(item);
  }
  return out;
}

/**
 * Phase 49K (N3): true when `pathname` is EXACTLY a declared navigation target.
 *
 * Mirrors the server's `NAV_TARGETS` allowlist, which is built from the same hrefs. Used
 * to decide whether a visit is worth recording at all: `PATCH /me/preferences` drops an
 * href that is not a nav target, so sending `/home/blog/42` would be a request whose
 * only possible outcome is being ignored.
 *
 * EXACT, not longest-prefix — unlike `isNavItemActive`. A detail page is not the nav
 * target that highlights for it, and recording the parent instead would put a link in
 * the recent list that the user never opened.
 */
export function isNavTarget(pathname: string): boolean {
  return flattenNavItems(CORE_NAV.flatMap((group) => group.items)).some(
    (item) => item.href === pathname
  );
}

/**
 * Phase 49M-2: navigation targets whose visits must NOT be recorded.
 *
 * MIRRORS the server's `RECENT_EXCLUDED_PREFIXES` in `apps/api/src/preferences/nav-catalogue.ts`,
 * for the same reason `isNavTarget` mirrors `NAV_TARGETS`: the server already drops these hrefs
 * from `navRecent`, so sending one is a request whose only outcome is being discarded.
 *
 * WHY AN OBSERVABILITY PAGE IS EXCLUDED WHILE STILL BEING FAVOURITABLE: `/home/observability`
 * displays application logs, audit events and security events. An automatic "recent" entry for
 * it would be a second record of who inspected the audit trail — written by the reader's own
 * browser and stored outside any audit table. A FAVOURITE is different: it is an explicit,
 * deliberate act by the person pinning it, which is why the href stays in `CORE_NAV`.
 *
 * Prefix-matched, so a future detail route beneath one of these paths is covered without an edit.
 */
export const RECENT_EXCLUDED_PREFIXES: readonly string[] = [
  '/home/security',
  '/home/audit',
  '/home/observability',
  '/home/profile/security',
  '/home/profile/login-history',
];

/** True when the href is an audit surface whose visits are never recorded. */
export function isExcludedFromRecent(pathname: string): boolean {
  return RECENT_EXCLUDED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/** True when a visit to `pathname` is worth recording: a declared target, not an audit surface. */
export function isRecordableVisit(pathname: string): boolean {
  return isNavTarget(pathname) && !isExcludedFromRecent(pathname);
}

/** Longest-prefix match so nested routes highlight their parent entry. */
export function isNavItemActive(pathname: string, href: string): boolean {
  if (href === '/home') {
    return pathname === '/home';
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Phase 51-HR-2: the ONE declared href whose row lights up for `pathname`.
 *
 * `isNavItemActive` answers "does this href COVER the path", which is exactly right when
 * the path is a detail page with no row of its own: `/home/blog/42` still lights up
 * وبلاگ, and that is why the rule is a prefix. It is wrong as soon as a more specific row
 * exists, because then two rows answer yes at once — `/home/hr/employees` is covered by
 * BOTH `/home/hr` and its own row. That is the same defect Phase 50 fixed for an
 * expandable parent and its selected child (`NavRow`), and it appears for the same
 * reason: a navigation list can only ever have one "you are here".
 *
 * So the winner is the MOST SPECIFIC match and every other matching row stays dark.
 * Nothing changes for a detail route (its parent is the only match, so it still wins) or
 * for an item on its own href; the only rows this silences are the ones a declared
 * descendant already claims.
 *
 * The caller decides WHICH hrefs are candidates, because that is a rendering question
 * rather than a catalogue question: `CoreSidebar` passes only what can actually render a
 * row — see the note there about the collapsed rail, where a sub-tree has no rows at all.
 * The list is used EXACTLY as given (deduplicated by href, never flattened), so a caller
 * that passes top-level rows does not accidentally hand the answer to a hidden child.
 */
export function activeNavHref(pathname: string, items: CoreNavItem[]): string | null {
  const matches = [...new Set(items.map((item) => item.href))].filter((href) =>
    isNavItemActive(pathname, href)
  );

  // Longest href = most specific. The hrefs are deduplicated above, so there is no tie.
  return matches.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * Phase 49C-1: title aliases for REAL routes outside `CORE_NAV`.
 *
 * `pageTitleFor` normally resolves through the nav catalogue, but a route like the
 * settings page is deliberately NOT a nav item: adding it to `CORE_NAV` would break the
 * 49K drift test against the server's `NAV_TARGETS` (the settings href is not in the
 * server allowlist, so the rail must not declare it either). The alias only shapes the
 * header title; it never makes the route a nav target, so it cannot be recorded as a
 * recent visit and never reaches the server allowlist.
 */
const PAGE_TITLE_ALIASES: Readonly<Record<string, string>> = {
  '/home/settings': 'تنظیمات',
  /*
   * Phase REPORTING-UI: `/home/reporting` is a REAL route with deliberately NO rail
   * row — adding one is a platform-navigation decision (the Production/Financial
   * first-UI-phase precedent), and the rail must not claim destinations behind a
   * business capability that does not exist yet. The alias is the mechanism this file
   * already documents for exactly this shape (a real route outside `CORE_NAV`): the
   * shell's persistent header title resolves to «گزارش‌گیری» instead of the generic
   * fallback, WITHOUT making the route a nav target — so it can never be favourited,
   * never enters `navRecent`, and never needs a row in the server's `NAV_TARGETS`
   * (the 49K drift test stays untouched, entry for entry).
   */
  '/home/reporting': 'گزارش‌گیری',
  /*
   * Phase REPORTING-PURCHASE-REPORT: `/home/reporting/purchase-requests` follows the
   * same shape — a REAL route with deliberately NO rail row. `pageTitleFor` matches
   * exact pathnames here, so both report routes need their own entry; the deep detail
   * id route reads most honestly as the register's own title.
   */
  '/home/reporting/purchase-requests': 'گزارش درخواست‌های خرید',
  /*
   * Phase REPORTING-PRODUCTION-REPORT: `/home/reporting/production` follows the
   * same shape — a REAL route with deliberately NO rail row. `pageTitleFor` matches
   * exact pathnames here, so the register route needs its own entry; the deep detail
   * id route reads most honestly as the register's own title.
   */
  '/home/reporting/production': 'گزارش عملیات تولید',
  /*
   * Phase REPORTING-PRODUCTION-BOM-CHANGE-REPORT:
   * `/home/reporting/production/bom-change-requests` follows the same shape — a REAL
   * route with deliberately NO rail row. `pageTitleFor` matches exact pathnames here,
   * so the register route needs its own entry; the deep detail id route reads most
   * honestly as the register's own title. The full report name lives in the page's
   * identity block and `metadata.title`.
   */
  '/home/reporting/production/bom-change-requests': 'گزارش درخواست‌های تغییر BOM',
  /*
   * Phase REPORTING-HR-PERSONNEL-TRAFFIC: `/home/reporting/hr/personnel-traffic`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/hr/personnel-traffic': 'گزارش تردد پرسنل',
  /*
   * Phase REPORTING-HR-LEAVE-REQUEST: `/home/reporting/hr/leave-requests`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/hr/leave-requests': 'گزارش وضعیت درخواست‌های مرخصی',
  /*
   * Phase REPORTING-HR-MISSION-REQUEST: `/home/reporting/hr/mission-requests`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/hr/mission-requests': 'گزارش وضعیت درخواست‌های مأموریت',
  /*
   * Phase REPORTING-COMMERCE-PAYMENT-HISTORY: `/home/reporting/commerce/payment-history`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/commerce/payment-history': 'گزارش تاریخچه پرداخت‌های بازرگانی',
  /*
   * Phase REPORTING-COMMERCE-RETURN-LIFECYCLE: `/home/reporting/commerce/return-lifecycle`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/commerce/return-lifecycle': 'گزارش چرخه حیات مرجوعی‌های بازرگانی',
  /*
   * Phase REPORTING-COMMERCE-RECEIVING-STATUS: `/home/reporting/commerce/receiving`
   * follows the same shape — a REAL route with deliberately NO rail row.
   * `pageTitleFor` matches exact pathnames here, so the register route needs its own
   * entry; the deep detail id route reads most honestly as the register's own title.
   */
  '/home/reporting/commerce/receiving': 'گزارش وضعیت دریافت‌های بازرگانی',
  /*
   * Phase KPI-RUNTIME: `/home/kpis` now HAS a `CORE_NAV` row (unlike every reporting route
   * above), so `pageTitleFor` normally resolves its title from that row — this entry is the
   * FALLBACK for the exact path when the row is filtered out of the flattened list the
   * resolver walks. The two strings are stated identically on purpose: the header must never
   * disagree with the rail about what this page is called.
   */
  '/home/kpis': 'شاخص‌های کلیدی عملکرد',
};

export function pageTitleFor(pathname: string): string {
  const all = flattenNavItems(CORE_NAV.flatMap((group) => group.items));
  const match = all
    .filter((item) => isNavItemActive(pathname, item.href))
    .sort((a, b) => b.href.length - a.href.length)[0];

  return match?.label ?? PAGE_TITLE_ALIASES[pathname] ?? 'پنل مدیریت';
}
