import { Permissions } from '../auth/rbac/constants/permissions';

/**
 * Phase 49K: server-side mirror of the Core navigation tree.
 *
 * WHY THIS FILE DUPLICATES `apps/web/src/components/core/core-nav.ts`
 * ------------------------------------------------------------------
 * `navFavorites` and `navRecent` hold navigation hrefs, and the two rules that make
 * them safe cannot be enforced anywhere else:
 *
 *  - an href must be one the shell can actually navigate to. A database CHECK can
 *    count the list (`UserPreference_navFavorites_bounded`) but cannot know the
 *    navigation tree, and the browser cannot be trusted to police what it submits.
 *  - an href must be one the CALLER may open. That is an RBAC question, and RBAC
 *    lives here.
 *
 * The API cannot import from `apps/web`, so the allowlist is restated. This is the
 * same deliberate duplication `search-routes.ts` (49J) already carries for search
 * result targets, and it is kept honest the same way: every entry below corresponds
 * to a real page in `apps/web/src/app`, and every `permission` is the string
 * `core-nav.ts` declares for that item — not a stricter one invented here.
 *
 * WHEN A NAV ITEM IS ADDED TO `core-nav.ts` AND NOT HERE, favouriting it is refused
 * rather than silently accepted. That failure is deliberate and visible: a stored
 * href nothing can resolve is worse than a rejected write.
 */

export interface NavTarget {
  /** Exact href, as declared in `core-nav.ts`. Never a prefix or a pattern. */
  href: string;
  /**
   * Permission the shell hides the item behind, or undefined when the item is
   * visible to every authenticated user. Mirrors `CoreNavItem.permission`.
   *
   * Hiding a link is presentation-only in the shell; here it additionally decides
   * whether the href may be STORED and whether a stored one is still RETURNED.
   */
  permission?: string;
  /**
   * Phase KPI-RUNTIME: an ALTERNATIVE gate — the href may be stored when the caller holds ANY
   * ONE of these permissions. Mirrors `CoreNavItem.anyOfPermissions`.
   *
   * WHY IT EXISTS HERE AND NOT ONLY ON THE CLIENT. A stored favourite is re-filtered against
   * live RBAC on every READ, so a gate the shell applies but this file does not would let a
   * user pin `/home/kpis`, have the grant revoked, and keep receiving the href back — a row
   * pointing at a page that now refuses them. Stating the same union here makes both layers
   * answer the same question, exactly as the single `permission` field already does.
   */
  anyOfPermissions?: readonly string[];
}

/**
 * Every favouritable navigation target, in `core-nav.ts` declaration order.
 *
 * The three gated entries carry the permission the backend genuinely enforces on
 * the page's own routes: `admin.users.read` on `GET /users/directory` (49D-1),
 * `blog.read` on the CMS blog surface, `admin.ai.read` on the two AI config reads
 * (49J-0). `support` and `surveys` are ungated on purpose — `core-nav.ts` explains
 * why at length, and repeating a stricter rule here would hide a page from users
 * the backend admits.
 */
export const NAV_TARGETS: readonly NavTarget[] = [
  { href: '/home' },
  // Phase MANAGEMENT-DASHBOARD-V1. The union of the four V1 source remits, mirroring the
  // `anyOfPermissions` on the shell row so the stored favourite and the rail answer the
  // same question.
  {
    href: '/home/management',
    anyOfPermissions: [
      Permissions.PRODUCTION_BOM_READ,
      Permissions.COMMERCE_READ,
      Permissions.FINANCIAL_CHECK_READ,
      Permissions.HR_MISSION_APPROVE,
    ],
  },
  { href: '/home/profile' },
  { href: '/home/notifications' },
  // The announcements destination added to the shell row above پیام‌ها: the page
  // serves the employee feed to any authenticated user and the management
  // workspace behind `announcements.manage` server-side — so no target-level gate.
  { href: '/home/announcements' },
  { href: '/home/messages' },
  { href: '/home/calendar' },
  { href: '/home/directory', permission: Permissions.ADMIN_USERS_READ },
  { href: '/home/blog', permission: Permissions.BLOG_READ },
  { href: '/home/support' },
  { href: '/home/surveys' },
  // Central Trash («سطل زباله»): a GLOBAL platform destination under system
  // management, not a module row. UNGATED like support/surveys — the page serves
  // the caller's OWN deleted items; tenant-wide administration is enforced
  // server-side by `admin.trash.manage` on /trash.
  { href: '/home/trash' },
  { href: '/home/ai', permission: Permissions.ADMIN_AI_READ },
  // Phase 49L. Gated on the read permission the integration controller enforces, and
  // seeded in core_db — so a favourite pinned by an administrator stops resolving the
  // moment that grant is revoked, without an error and without a cleanup migration.
  { href: '/home/integrations', permission: Permissions.ADMIN_INTEGRATIONS_READ },
  // Phase 49M. Same rule: gated on the read permission `ModuleRegistryController` enforces,
  // seeded by 20260905120500_seed_module_permission_grants. ONE entry for the registry page —
  // there is deliberately no per-module href, because a nav target that depends on database
  // rows could not be validated by an allowlist at all.
  { href: '/home/modules', permission: Permissions.ADMIN_MODULES_READ },
  // Phase 49M-2. Same rule again: gated on `admin.observability.read`, the permission
  // `ObservabilityController` enforces, seeded by
  // 20260905160000_seed_observability_permission_grants.
  //
  // IT IS FAVOURITABLE BUT NOT RECORDABLE — see RECENT_EXCLUDED_PREFIXES below, which now
  // has its first real occupant. A favourite is an explicit act by the person pinning it; a
  // "recent" entry is written automatically by the visitor's browser, and for a page that
  // displays the audit trail that would create a second, unaudited record of who read it.
  { href: '/home/observability', permission: Permissions.ADMIN_OBSERVABILITY_READ },
  // Phase 50. Official Correspondence — the personal workflow is ungated by design
  // (see permissions.ts: drafting, sending, receiving, referring and archiving into
  // one's own folders are ordinary authenticated-user capabilities bounded by
  // ownership/recipient edges and tenant scope inside CorrespondenceService, exactly
  // as 49H treated survey participation). The correspondence.* permissions gate
  // tenant-wide and confidential operations inside the pages, never the entry.
  // Dynamic letter routes (/home/correspondence/:id, /new/:draftId) are deliberately
  // NOT here — an allowlist target must be exact and database-independent, so letter
  // views stay unrecordable and un-favouritable, matching every other detail page.
  { href: '/home/correspondence' },
  { href: '/home/correspondence/new' },
  { href: '/home/correspondence/drafts' },
  { href: '/home/correspondence/sent' },
  { href: '/home/correspondence/search' },
  { href: '/home/correspondence/archive' },
  // Phase 51-HR-2. Human Resources: one entry per route the rail declares, each gated on
  // the read permission its OWN controller enforces — `hr.employees.read` on
  // GET /hr/employees, `hr.organization.read` on GET /hr/organization/summary,
  // `hr.positions.read` on GET /hr/positions — and seeded in core_db by
  // 20260916100100_seed_hr_permission_grants. Same rule as 49L/49M: a favourite pinned by an
  // HR user stops resolving the moment that grant is revoked, without an error and without
  // a cleanup migration. The employee DETAIL route (`/home/hr/employees/:id`) is
  // deliberately absent, exactly like every other detail page — an allowlist target must be
  // exact and database-independent, so it stays unrecordable and un-favouritable.
  { href: '/home/hr', permission: Permissions.HR_ORGANIZATION_READ },
  { href: '/home/hr/employees', permission: Permissions.HR_EMPLOYEES_READ },
  { href: '/home/hr/organization', permission: Permissions.HR_ORGANIZATION_READ },
  { href: '/home/hr/positions', permission: Permissions.HR_POSITIONS_READ },
  // Canonical personnel traffic report; legacy administrative routes redirect here.
  { href: '/home/reporting/hr/personnel-traffic', permission: Permissions.HR_ATTENDANCE_READ },
  {
    href: '/home/settings/attendance-visibility',
    permission: Permissions.HR_ATTENDANCE_SCOPE_MANAGE,
  },
  // Self-service attendance. ONE more entry, gated on its OWN permission —
  // `hr.attendance.read.self`, which `AttendanceController.listMine` enforces and
  // `20261023120000_seed_hr_attendance_self_permission` seeds for SUPER_ADMIN, ADMIN
  // and EMPLOYEE. A staff account holding ONLY this grant favourites exactly this page
  // and no other HR route, which is the boundary in one line.
  { href: '/home/hr/my-attendance', permission: Permissions.HR_ATTENDANCE_READ_SELF },
  // Phase 51-HR-3A. The leave register. Gated on `hr.leave.read` — the read BOTH leave
  // controllers enforce (`LeaveRequestsController.list` and `LeaveTypesController.list`) and the
  // read `20260919120000_seed_hr_leave_permission_grants` seeds, so the gate is real rather than
  // aspirational. `hr.leave.manage` is deliberately not used: a READ is what entitles a user to
  // open the page, and the register's own card writes nothing.
  //
  // ONE entry. The tenant's leave CATALOGUE (`/hr/leave-types`) has no route of its own — it is
  // rendered inside the register — so the allowlist has nothing further to declare, and a
  // request's id is never a nav target for the same reason an employee's is not.
  {
    href: '/home/hr/leave',
    anyOfPermissions: [
      Permissions.HR_LEAVE_READ_SELF,
      Permissions.HR_LEAVE_READ_TEAM,
      Permissions.HR_LEAVE_READ,
      Permissions.HR_LEAVE_APPROVE,
    ],
  },
  // The MANAGER leave surfaces. TWO further entries, each on the grant its own route enforces:
  // the approval queue answers to `hr.leave.approve` — the read `LeaveRequestsController.
  // listPendingApprovals` enforces, and the screen deliberately does not consult `hr.leave.read` —
  // and the direct-reports register answers to `hr.leave.read.team`, whose scope is the reporting
  // line resolved server-side. A favourite pinned under either grant stops resolving the moment it
  // is revoked, the same rule as every row above.
  // Phase 54-I. The leave-policy CONFIGURATION and simulation surface. Gated on
  // `hr.leave.policy` — the grant the simulate route, version authoring and publish all enforce
  // (see `leave-policies.controller.ts`). DIFFERENT from the row above on purpose: the register
  // asks for a READ, while this surface exists to exercise configuration authority, so a
  // favourite pinned by a read-only operator would resolve to a page they cannot use.
  //
  // ONE entry, and it is the ENTRY surface rather than a directory. There is no
  // `GET /hr/leave-policies` to list from, so the page asks "which policy governs this leave type
  // on this day?" and reaches the per-policy route with the id that comes back. A per-policy href
  // is therefore NEVER a nav target — it embeds a database id, which an allowlist entry must not,
  // for the same reason `/home/hr/employees/:id` is absent.
  { href: '/home/hr/leave-policies', permission: Permissions.HR_LEAVE_POLICY },
  // Phase 55. Human Resources — Mission. THREE entries, one per route the rail declares, and the
  // three do NOT share a gate: each one asks for the grant ITS OWN screen consults.
  //
  //   * the register answers to `hr.mission.read` — the read `MissionController.list` enforces and
  //     the read `HrMissionView` itself names in its refusal sentence;
  //   * the approval queue answers to `hr.mission.approve` — the read `MissionController.pending`
  //     enforces. NOT `hr.mission.read`: `HrMissionApprovalView` states that it deliberately does
  //     not consult that grant, and a queue an approver cannot decide from is not a useful favourite;
  //   * the configuration surface answers to `hr.mission.policy` — the grant every
  //     `policy-versions` route enforces. NOT a read, for the reason `/home/hr/leave-policies`
  //     above gives: the surface exists to exercise configuration authority, so a favourite pinned
  //     by a read-only operator would resolve to a page whose every action is refused.
  //
  // `hr.mission.manage` is deliberately absent: it gates the writes INSIDE the register, and a
  // manage grant is not what entitles anybody to open a page — the same rule the HR rows above
  // follow. All four strings are seeded in core_db by
  // 20260923131000_seed_hr_mission_permission_grant, so these gates are real rather than
  // aspirational.
  //
  // The feature entitlement `hr` / `mission` (20260923130000) is NOT referenced here, because no
  // navigation entry anywhere in this catalogue carries an entitlement: targets are exact hrefs
  // plus an optional permission, and the feature gate belongs to the controller that enforces it.
  //
  // ONE entry per route, and no fourth: `POST /hr/missions/:id/...` and the per-version policy
  // routes all embed an id, and an allowlist target must be exact and database-independent —
  // exactly why `/home/hr/employees/:id` is absent.
  {
    href: '/home/hr/missions',
    anyOfPermissions: [
      Permissions.HR_MISSION_READ_SELF,
      Permissions.HR_MISSION_READ_TEAM,
      Permissions.HR_MISSION_READ,
      Permissions.HR_MISSION_APPROVE,
    ],
  },
  // The direct-reports register — `hr.mission.read.team`, the grant `MissionController.listTeam`
  // enforces. NOT `hr.mission.read`: the team scope is resolved from the actor's reporting line
  // server-side, and a read-only operator is not entitled to it.
  { href: '/home/hr/missions/configuration', permission: Permissions.HR_MISSION_POLICY },
  // PHASE UI-1: Procurement. THREE entries, one per declared row, each gated on the
  // permission its own read enforces: `commerce.read` on the module home and the register
  // (both are GET /commerce/purchase-documents), and `commerce.approve` on the task
  // workspace — the grant the ONE decision route in C1 answers to
  // (POST /commerce/commercial-approvals/:id/decision). A document's own id, the create
  // route and the detail route do not exist in the UI yet, so — exact hrefs only — there
  // is nothing further to allowlist.
  { href: '/home/commerce', permission: Permissions.COMMERCE_READ },
  { href: '/home/commerce/tasks', permission: Permissions.COMMERCE_APPROVE },
  { href: '/home/commerce/purchases', permission: Permissions.COMMERCE_READ },
  // SUPPLIER MASTER DATA: the directory register's own target — same read remit
  // as the register; the writes behind it need `commerce.supplier.manage`.
  { href: '/home/commerce/suppliers', permission: Permissions.COMMERCE_READ },
  /*
   * Production: the BOM register and its change-request queue — both reads gated
   * on `production.bom.read`, the grant each view enforces. Detail, edit and
   * create routes carry ids or are page-internal affordances, so like every
   * register above they stay off the allowlist.
   */
  { href: '/home/production', permission: Permissions.PRODUCTION_BOM_READ },
  { href: '/home/production/changes', permission: Permissions.PRODUCTION_BOM_READ },
  /*
   * Financial: the check-request register — `financial.check.read`, the grant
   * `CheckRequestListView` answers to. `/new` and `/[id]` are affordance/detail
   * routes and are deliberately absent, the same rule as the other registers.
   */
  /*
   * «پیشخوان مالی» — the operational home, same read gate as the register it
   * summarises. Real page since this phase; `/new` and `/[id]` stay affordance
   * routes off the allowlist, the same rule as the other registers.
   */
  { href: '/home/financial', permission: Permissions.FINANCIAL_CHECK_READ },
  { href: '/home/financial/check-requests', permission: Permissions.FINANCIAL_CHECK_READ },
  /*
   * Phase W1 — INVENTORY UI: the inventory home and its registers — all gated on
   * `inventory.read`, the grant every GET route under `/inventory/*` enforces.
   * Detail routes (transfer/count ids) are page-internal affordances and stay off
   * the allowlist, the same rule as every register above.
   */
  { href: '/home/inventory', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/warehouses', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/items', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/stock', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/movements', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/transfers', permission: Permissions.INVENTORY_READ },
  { href: '/home/inventory/counts', permission: Permissions.INVENTORY_READ },
  // Phase KPI-RUNTIME. The ONE row gated on a UNION rather than a single permission: the five
  // approved KPIs read from Production, Commerce and Financial alike, so any one of the three
  // read remits is enough — mirroring `CoreNavItem.anyOfPermissions` on the shell side. A
  // single `permission` here would either hide the page from callers the backend serves or
  // admit callers it refuses, and the drift test only checks hrefs, not gates.
  {
    href: '/home/kpis',
    anyOfPermissions: [
      Permissions.PRODUCTION_BOM_READ,
      Permissions.COMMERCE_READ,
      Permissions.FINANCIAL_CHECK_READ,
    ],
  },
];

/**
 * Audit surfaces that must NEVER be recorded as navigation history.
 *
 * Security events and login history are an audit trail. A "recent" entry pointing at
 * one would turn a convenience list into a second, unaudited record of who inspected
 * the audit trail — written by the reader's own browser, outside `AuditLog`.
 *
 * PHASE 49M-2 GAVE THIS LIST ITS FIRST REAL OCCUPANT. `/home/observability` IS in
 * `NAV_TARGETS` above — so it can be favourited deliberately — but it renders application
 * logs, audit events and security events, which is exactly the class of page this rule was
 * written for. The distinction that makes both correct: a favourite is an explicit act by
 * the person pinning it, whereas a recent entry is written automatically on every visit.
 *
 * The remaining entries are still forward-looking: `/home/security` and `/home/audit` do
 * not exist as routes today, and login history is a section inside `/home/profile` rather
 * than a route of its own. Keeping them costs nothing and preserves the guard for whoever
 * adds such a page later without remembering this rule. Matching is by prefix, so a future
 * detail route under any of these paths is covered without another edit.
 *
 * `/home/profile` itself is deliberately NOT here: it is an ordinary personal page
 * that happens to render an audit section, and excluding it would cost a legitimate
 * favourite to protect nothing — the section is not addressable on its own.
 */
export const RECENT_EXCLUDED_PREFIXES: readonly string[] = [
  '/home/security',
  '/home/audit',
  '/home/observability',
  '/home/profile/security',
  '/home/profile/login-history',
];

const TARGETS_BY_HREF = new Map(NAV_TARGETS.map((target) => [target.href, target]));

/** The declared target for an href, or undefined when the shell has no such item. */
export function navTargetFor(href: string): NavTarget | undefined {
  return TARGETS_BY_HREF.get(href);
}

/**
 * True when `href` is a real target the holder of `granted` may open.
 *
 * An unknown href and a forbidden one are deliberately indistinguishable to the
 * caller: refusing them with one message means a write cannot be used to probe which
 * pages exist behind a permission the caller lacks.
 */
export function isNavTargetAllowed(href: string, granted: ReadonlySet<string>): boolean {
  const target = TARGETS_BY_HREF.get(href);

  if (!target) return false;
  if (target.permission && granted.has(target.permission)) return true;
  if (target.anyOfPermissions?.some((permission) => granted.has(permission))) return true;
  // Neither gate declared: the href is open to every authenticated user.
  return !target.permission && !target.anyOfPermissions;
}

/** True when the href is an audit surface that may not enter `navRecent`. */
export function isExcludedFromRecent(href: string): boolean {
  return RECENT_EXCLUDED_PREFIXES.some(
    (prefix) => href === prefix || href.startsWith(`${prefix}/`)
  );
}
