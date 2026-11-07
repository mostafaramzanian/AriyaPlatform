import { Permissions } from '../../../auth/rbac/constants/permissions';

/**
 * Phase HR-SEARCH-2: "whose mission may this actor read?" — stated ONCE, for the Mission search
 * source, and mirroring the resolution `MissionService.list`/`listMine`/`listTeam` already perform
 * for the three HTTP reads.
 *
 * WHY A MISSION-OWNED FILE AND NOT A SHARED ONE WITH LEAVE
 * -------------------------------------------------------
 * `leave-visibility.ts` answers the same SHAPE of question, and the temptation is to reuse it. It is
 * NOT reused, for two reasons stated as facts rather than as caution:
 *
 *  1. THE PERMISSION NAMES ARE DIFFERENT AND ARE THE WHOLE POINT. Leave reads ride
 *     `hr.leave.read` / `.read.self` / `.read.team`; Mission reads ride `hr.mission.read` /
 *     `.read.self` / `.read.team`. Copying leave's names into the Mission adapter would make a
 *     caller holding only `hr.mission.read.team` invisible to search while the HTTP read serves
 *     them — a drift no single test would see.
 *  2. THE RULES ARE NOT PROVEN EQUIVALENT, ONLY SIMILAR. They happen to agree today (register,
 *     identity link, direct reports). "Similar today" is not the same claim as "the same rule", and
 *     a shared file would make the next Mission-specific restriction a change to LEAVE's policy.
 *
 * WHAT THIS FILE IS NOT
 *  * NOT a second permission model: the names are `Permissions.HR_MISSION_*`, the same strings the
 *    controller's `@Roles(...)` carries. No new permission, no new role.
 *  * NOT persistence: it holds no Prisma handle and issues no statement. The two repositories arrive
 *    as STRUCTURAL reader ports, so the policy is testable without a database and cannot grow a
 *    query of its own.
 *  * NOT an entitlement decision: whether the tenancy holds the `mission` feature is answered at the
 *    boundary (§43.6 — the controller decorators, `hr.module.ts` and the platform's own registry),
 *    never here.
 */

/**
 * The three ways HR reaches a mission request, in the order the register's own reads are ordered:
 * the tenant-wide register first, then the caller's own records, then their direct reports.
 *
 * `REGISTER` WIDENS THE OTHERS: an actor holding `hr.mission.read` already reaches every row the
 * other two scopes would return, so the narrower sets are never computed.
 */
export type MissionReadScope = 'REGISTER' | 'LINKED' | 'TEAM';

/** The members, spelled once — the wire for the tests and the adapter. */
export const MISSION_READ_SCOPES: readonly MissionReadScope[] = ['REGISTER', 'LINKED', 'TEAM'];

/**
 * The scopes a permission set opens. PURE, and the ONE place the mapping is written.
 *
 * An unknown permission contributes nothing, and an empty permission list yields no scopes at all —
 * the fail-closed direction: a caller about whom HR knows nothing reads nothing.
 */
export function missionReadScopes(permissions: readonly string[]): readonly MissionReadScope[] {
  const scopes: MissionReadScope[] = [];

  if (permissions.includes(Permissions.HR_MISSION_READ)) scopes.push('REGISTER');
  if (permissions.includes(Permissions.HR_MISSION_READ_SELF)) scopes.push('LINKED');
  if (permissions.includes(Permissions.HR_MISSION_READ_TEAM)) scopes.push('TEAM');

  return scopes;
}

/** The narrow shape this file needs of a linked personnel record. */
export interface MissionScopedEmployee {
  readonly id: string;
}

/** The only two questions this policy asks of `hr_db`, as structural ports. */
export interface LinkedEmployeeReader {
  listByIdentityUserId(
    tenantId: string,
    userId: string
  ): Promise<readonly MissionScopedEmployee[]>;
}

export interface DirectReportReader {
  listEmployeeIdsByManager(
    tenantId: string,
    managerEmployeeIds: readonly string[]
  ): Promise<readonly string[]>;
}

export interface MissionVisibilityReaders {
  readonly employees: LinkedEmployeeReader;
  readonly employment: DirectReportReader;
}

/** The resolved answer: the scopes opened, and the employees they reach. */
export interface MissionVisibility {
  /** The scopes the actor's permissions opened; empty means "nothing readable". */
  readonly scopes: readonly MissionReadScope[];
  /**
   * `null` means EVERY employee of the tenant (`REGISTER`), which is NOT the same as "all tenants" —
   * the tenant is still the actor's own, and the rows are still re-read. An EMPTY set means the
   * actor may read nothing.
   */
  readonly employeeIds: ReadonlySet<string> | null;
  /** The actor's own records, when the `LINKED`/`TEAM` scopes were resolved. */
  readonly linked: readonly MissionScopedEmployee[];
}

/**
 * The whole answer, resolved from the ACTOR and the AUTHORITATIVE HR rows — never from anything a
 * caller sent.
 *
 * ONE `REGISTER` SCOPE COSTS NO EXTRA READ: an actor who reaches the register does not need their own
 * records resolved, so the employees lookup is skipped entirely. A batch of search candidates is
 * therefore answered from ONE row read plus AT MOST TWO scope reads, never one per candidate.
 *
 * THE TWO READS ARE THE SAME TWO THE HTTP SURFACE MAKES: `employees.listByIdentityUserId` is exactly
 * what `MissionService.listMine`/`listTeam` call for the identity link, and
 * `employment.listEmployeeIdsByManager(tenantId, <linked ids>)` is exactly what `listTeam` calls for
 * the reporting line — so a manager's search reach and a manager's page reach are computed from the
 * same facts and cannot drift.
 */
export async function resolveMissionVisibility(
  tenantId: string,
  userId: string | null,
  permissions: readonly string[],
  readers: MissionVisibilityReaders
): Promise<MissionVisibility> {
  const scopes = missionReadScopes(permissions);

  if (scopes.length === 0) return { scopes, employeeIds: new Set<string>(), linked: [] };

  if (scopes.includes('REGISTER')) {
    // The tenant-wide register: no employee set to resolve, no second question to ask.
    return { scopes, employeeIds: null, linked: [] };
  }

  if (!userId) {
    // Fail closed: `LINKED` and `TEAM` are defined BY the identity link, so an actor with no Core
    // account resolves to nobody rather than to the register.
    return { scopes, employeeIds: new Set<string>(), linked: [] };
  }

  const linked = await readers.employees.listByIdentityUserId(tenantId, userId);
  const employeeIds = new Set<string>(linked.map((employee) => employee.id));

  if (scopes.includes('TEAM') && linked.length > 0) {
    const reportIds = await readers.employment.listEmployeeIdsByManager(
      tenantId,
      linked.map((employee) => employee.id)
    );
    for (const reportId of reportIds) employeeIds.add(reportId);
  }

  return { scopes, employeeIds, linked };
}

/** True when the resolved visibility reaches this employee — the reads' own predicate. */
export function missionVisibilityIncludes(
  visibility: MissionVisibility,
  employeeId: string
): boolean {
  return visibility.employeeIds === null || visibility.employeeIds.has(employeeId);
}
