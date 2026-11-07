import { Permissions } from '../../../auth/rbac/constants/permissions';

/**
 * Phase HR-SEARCH-3: "whose attendance may this actor read?" — stated once, for the Attendance search
 * source, and composed from the TWO rules the register's own HTTP reads already apply.
 *
 * WHERE THIS RULE COMES FROM (it is not a new policy, and not a second permission model)
 * -------------------------------------------------------------------------------------
 * `AttendanceController` gates its reads with `hr.attendance.read` (the register, including
 * `GET /hr/attendance/:id`) and `hr.attendance.read.self` (`GET /hr/attendance/me`, whose subject is
 * resolved server-side from the authenticated account). There is NO `hr.attendance.read.team` in this
 * repository — `permissions.ts` says so explicitly: "the team variant the readiness audit sketches is
 * still deliberately ABSENT". Team scope here is not a ROLE, it is a per-user
 * `AttendanceVisibilityPolicy` row (SELF / DIRECT_REPORTS / REPORTING_TREE / ORGANIZATION_UNIT /
 * TENANT), resolved by `AttendanceVisibilityService.resolve` from current employment facts.
 *
 * So this file maps the SAME two permission names to the SAME two resolutions:
 *
 *   * `hr.attendance.read`  → `AttendanceVisibilityService.resolve(tenantId, userId)` — the exact call
 *                             `AttendanceService.list` makes, so a SCOPED manager's search reach and
 *                             their register page reach are computed from one implementation and
 *                             cannot drift. `allowedEmployeeIds: null` still means the tenant-wide
 *                             register, exactly as it does on the page.
 *   * `hr.attendance.read.self` → `EmployeeRepository.listByIdentityUserId(tenantId, userId)` — the
 *                             exact call `AttendanceService.listMine` makes, and a `findMany` rather
 *                             than a `findFirst` because `Employee.userId` is non-unique by design.
 *
 * No permission is invented, no scope name is invented, and no rule is re-derived: both resolutions
 * arrive as STRUCTURAL READER PORTS, so this module holds no Prisma handle, issues no statement, and
 * is testable without a database.
 *
 * WHAT IT IS NOT
 *  * NOT an entitlement decision: whether the tenancy holds `hr` is answered by the platform from the
 *    adapter's descriptor (§43.6), never here.
 *  * NOT a cache: `authorize` re-reads every candidate row from `hr_db` and re-applies this answer,
 *    so an actor whose link or policy changed since the projection was written simply sees nothing.
 *  * NOT a widening path: the sets it returns can only NARROW what the permissions allow, because an
 *    empty permission list opens no scope at all (fail-closed, the direction every HR read takes).
 */

/**
 * The two ways HR reaches an attendance row, in the order the register's own routes are declared.
 *
 * `REGISTER` is the broad register read and is resolved THROUGH the visibility policy, so it is not a
 * synonym for "every row": a tenant-wide grant plus a `SELF` policy reads as `/me`. `SELF` is the
 * self-service read, defined BY the identity link.
 */
export type AttendanceReadScope = 'REGISTER' | 'SELF';

/** The members, spelled once — the wire for the tests and the adapter. */
export const ATTENDANCE_READ_SCOPES: readonly AttendanceReadScope[] = ['REGISTER', 'SELF'];

/**
 * The scopes a permission set opens. PURE, and the ONE place the mapping is written.
 *
 * An unknown permission contributes nothing and an empty list opens nothing — a caller about whom HR
 * knows nothing reads nothing, rather than reading the register by default.
 */
export function attendanceReadScopes(
  permissions: readonly string[]
): readonly AttendanceReadScope[] {
  const scopes: AttendanceReadScope[] = [];

  if (permissions.includes(Permissions.HR_ATTENDANCE_READ)) scopes.push('REGISTER');
  if (permissions.includes(Permissions.HR_ATTENDANCE_READ_SELF)) scopes.push('SELF');

  return scopes;
}

/**
 * The register-scope resolution, as the adapter needs it: `AttendanceVisibilityService.resolve`'s own
 * answer, narrowed to the one field this rule consumes.
 *
 * `null` means UNRESTRICTED (still tenant-scoped) — the same `null` the service returns for "no policy
 * row, or the policy is TENANT". An EMPTY array is a real answer ("your scope covers nobody").
 */
export interface AttendanceScopePolicyReader {
  resolve(
    tenantId: string,
    userId: string | null
  ): Promise<{ readonly allowedEmployeeIds: string[] | null }>;
}

/** The identity-link resolution, as `AttendanceService.listMine` asks it. */
export interface LinkedAttendanceEmployeeReader {
  listByIdentityUserId(
    tenantId: string,
    userId: string
  ): Promise<readonly { readonly id: string }[]>;
}

export interface AttendanceVisibilityReaders {
  readonly policy: AttendanceScopePolicyReader;
  readonly employees: LinkedAttendanceEmployeeReader;
}

/** The resolved answer: the scopes opened, and the employees they reach. */
export interface AttendanceSearchVisibility {
  /** The scopes the actor's permissions opened; empty means "nothing readable". */
  readonly scopes: readonly AttendanceReadScope[];
  /**
   * `null` means EVERY employee of the tenant (a `TENANT`-scope or policy-less register holder).
   * An EMPTY set means the actor may read nothing. Neither is ever another tenant's set: the tenant
   * is the actor's own and every row is still re-read under it.
   */
  readonly allowedEmployeeIds: ReadonlySet<string> | null;
}

/**
 * The whole answer, resolved from the ACTOR and the AUTHORITATIVE HR facts — never from anything a
 * caller sent.
 *
 * THE REGISTER SCOPE WINS WHEN BOTH ARE HELD, and that is not a shortcut: `hr.attendance.read` resolves
 * through the policy anyway (so a `SELF` policy still narrows it to the linked records), which makes
 * the self-service answer a SUBSET of it in every case where the policy is `SELF`, and the honest
 * union where the policy is broader. Asking the second question after the first would therefore cost a
 * read and change no answer.
 *
 * A BATCHED SEARCH COSTS ONE POLICY READ, never one per candidate.
 */
export async function resolveAttendanceSearchVisibility(
  tenantId: string,
  userId: string | null,
  permissions: readonly string[],
  readers: AttendanceVisibilityReaders
): Promise<AttendanceSearchVisibility> {
  const scopes = attendanceReadScopes(permissions);

  if (scopes.length === 0) return { scopes, allowedEmployeeIds: new Set<string>() };

  if (scopes.includes('REGISTER')) {
    const resolved = await readers.policy.resolve(tenantId, userId);

    return {
      scopes,
      allowedEmployeeIds:
        resolved.allowedEmployeeIds === null ? null : new Set(resolved.allowedEmployeeIds),
    };
  }

  if (!userId) {
    // Fail closed: `SELF` is defined BY the identity link, so an actor with no account resolves to
    // nobody rather than to the register.
    return { scopes, allowedEmployeeIds: new Set<string>() };
  }

  const linked = await readers.employees.listByIdentityUserId(tenantId, userId);

  return { scopes, allowedEmployeeIds: new Set(linked.map((employee) => employee.id)) };
}

/** True when the resolved visibility reaches this employee — the reads' own predicate. */
export function attendanceVisibilityIncludes(
  visibility: AttendanceSearchVisibility,
  employeeId: string
): boolean {
  return visibility.allowedEmployeeIds === null || visibility.allowedEmployeeIds.has(employeeId);
}