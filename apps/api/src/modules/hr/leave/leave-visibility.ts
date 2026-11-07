import { Permissions } from '../../../auth/rbac/constants/permissions';

/**
 * Phase HR-SEARCH-1: "whose leave may this actor read?" — stated ONCE, for two callers.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * HR already answers that question three times on the HTTP surface:
 *
 *   `GET /hr/leave-requests`      `hr.leave.read`       — the tenant's register;
 *   `GET /hr/leave-requests/me`   `hr.leave.read.self`  — the caller's OWN linked records;
 *   `GET /hr/leave-requests/team` `hr.leave.read.team`  — the caller's DIRECT REPORTS.
 *
 * The two scoped endpoints resolve their subject the same way, from the actor and the
 * reporting line, never from the request body. When Global Search began asking the same
 * question (`LeaveSearchSourceService`), the choice was between copying those two
 * resolutions into the adapter and extracting them here — and a copy is the thing that
 * drifts: a leave request that becomes visible to a manager in the register but not in
 * search (or worse, the other way round) is a leak no single test would see.
 *
 * So the RESOLUTION lives here and both callers use it:
 *   `resolveLinkedEmployees`         — the employee records whose `userId` is the actor's;
 *   `resolveDirectReportEmployeeIds` — the employees whose CURRENT interval reports to them;
 *   `resolveLeaveVisibility`         — the two above, chosen by the actor's permissions.
 *
 * WHAT THIS FILE IS NOT
 * ---------------------
 *  * NOT a second permission model. The permission NAMES are `Permissions.HR_LEAVE_*`, the
 *    same strings every leave route carries in `@Roles(...)`; there is no new permission
 *    and no new role.
 *  * NOT persistence. It holds no Prisma handle and issues no statement: it takes the two
 *    repositories as STRUCTURAL reader ports, so it can be tested without a database and
 *    cannot grow a query of its own.
 *  * NOT an entitlement decision. Whether the tenant owns the leave feature is answered at
 *    the boundary, where the module and feature REQUIREMENTS are declared on each controller
 *    and the platform decides them (§43.6) — never here, and never by an HR service.
 */

/**
 * The three ways HR reaches a leave request, in the order the register's own reads are
 * ordered: the tenant-wide register first, then the caller's own records, then their reports.
 *
 * `REGISTER` WIDENS THE OTHERS: an actor holding `hr.leave.read` already reaches every row
 * the other two scopes would return, so the narrower sets are never computed.
 */
export type LeaveReadScope = 'REGISTER' | 'LINKED' | 'TEAM';

/** The members, spelled once — the wire for `@Roles(...)`, the tests and the adapter. */
export const LEAVE_READ_SCOPES: readonly LeaveReadScope[] = ['REGISTER', 'LINKED', 'TEAM'];

/**
 * The scopes a permission set opens. PURE, and the ONE place the mapping is written.
 *
 * An unknown permission contributes nothing, and an empty permission list yields no scopes
 * at all — the fail-closed direction: a caller about whom HR knows nothing reads nothing.
 */
export function leaveReadScopes(permissions: readonly string[]): readonly LeaveReadScope[] {
  const scopes: LeaveReadScope[] = [];

  if (permissions.includes(Permissions.HR_LEAVE_READ)) scopes.push('REGISTER');
  if (permissions.includes(Permissions.HR_LEAVE_READ_SELF)) scopes.push('LINKED');
  if (permissions.includes(Permissions.HR_LEAVE_READ_TEAM)) scopes.push('TEAM');

  return scopes;
}

/** The narrow shape this file needs of a linked personnel record. */
export interface LeaveScopedEmployee {
  readonly id: string;
  readonly employeeCode?: string;
  readonly status?: string;
}

/** The employee read the self-service scope presses on (`EmployeeRepository`). */
export interface LinkedEmployeeReader {
  listByIdentityUserId(tenantId: string, userId: string): Promise<readonly LeaveScopedEmployee[]>;
}

/** The reporting-line read the team scope presses on (`EmploymentRepository`). */
export interface DirectReportReader {
  listEmployeeIdsByManager(
    tenantId: string,
    managerEmployeeIds: readonly string[]
  ): Promise<readonly string[]>;
}

/** What the two readers are, as ONE dependency — so a caller cannot pass half of them. */
export interface LeaveVisibilityReaders {
  readonly employees: LinkedEmployeeReader;
  readonly employment: DirectReportReader;
}

/**
 * The caller's OWN personnel records — a `findMany`, because `Employee.userId` is
 * non-unique by design, exactly as `LeaveService.listMine` documents.
 */
export function resolveLinkedEmployees(
  tenantId: string,
  userId: string,
  employees: LinkedEmployeeReader
): Promise<readonly LeaveScopedEmployee[]> {
  return employees.listByIdentityUserId(tenantId, userId);
}

/**
 * The employees whose CURRENT (open, `ACTIVE`) interval reports to any of `managerEmployeeIds`
 * — the same call `LeaveService.listTeam` makes, and the reason a retired manager edge stops
 * granting visibility the moment the interval ends. An empty manager list costs no read.
 */
export function resolveDirectReportEmployeeIds(
  tenantId: string,
  managerEmployeeIds: readonly string[],
  employment: DirectReportReader
): Promise<readonly string[]> {
  if (managerEmployeeIds.length === 0) return Promise.resolve([]);
  return employment.listEmployeeIdsByManager(tenantId, managerEmployeeIds);
}

/** The resolved answer: the scopes opened, and the employees they reach. */
export interface LeaveVisibility {
  /** The scopes the actor's permissions opened; empty means "nothing readable". */
  readonly scopes: readonly LeaveReadScope[];
  /**
   * `null` means EVERY employee of the tenant (`REGISTER`), which is NOT the same as "all
   * tenants" — the tenant is still the actor's own, and the rows are still re-read. An EMPTY
   * set means the actor may read nothing.
   */
  readonly employeeIds: ReadonlySet<string> | null;
  /** The actor's own records, when the `LINKED`/`TEAM` scopes were resolved. */
  readonly linked: readonly LeaveScopedEmployee[];
}

/**
 * The whole answer, resolved from the ACTOR and the AUTHORITATIVE HR rows — never from
 * anything a caller sent.
 *
 * ONE `REGISTER` SCOPE COSTS NO EXTRA READ: an actor who reaches the register does not need
 * their own records resolved, so the employees lookup is skipped entirely. A batch of search
 * candidates is therefore answered from ONE row read plus AT MOST TWO scope reads, never one
 * per candidate.
 */
export async function resolveLeaveVisibility(
  tenantId: string,
  userId: string | null,
  permissions: readonly string[],
  readers: LeaveVisibilityReaders
): Promise<LeaveVisibility> {
  const scopes = leaveReadScopes(permissions);

  if (scopes.length === 0) return { scopes, employeeIds: new Set<string>(), linked: [] };

  if (scopes.includes('REGISTER')) {
    // The tenant-wide register: no employee set to resolve, no second question to ask.
    return { scopes, employeeIds: null, linked: [] };
  }

  if (!userId) {
    // Fail closed: `LINKED` and `TEAM` are defined BY the identity link, so an actor with no
    // Core account resolves to nobody rather than to the register.
    return { scopes, employeeIds: new Set<string>(), linked: [] };
  }

  const linked = await resolveLinkedEmployees(tenantId, userId, readers.employees);
  const employeeIds = new Set<string>(linked.map((employee) => employee.id));

  if (scopes.includes('TEAM')) {
    const reportIds = await resolveDirectReportEmployeeIds(
      tenantId,
      linked.map((employee) => employee.id),
      readers.employment
    );
    for (const reportId of reportIds) employeeIds.add(reportId);
  }

  return { scopes, employeeIds, linked };
}

/** True when the resolved visibility reaches this employee — the reads' own predicate. */
export function leaveVisibilityIncludes(
  visibility: LeaveVisibility,
  employeeId: string
): boolean {
  return visibility.employeeIds === null || visibility.employeeIds.has(employeeId);
}
