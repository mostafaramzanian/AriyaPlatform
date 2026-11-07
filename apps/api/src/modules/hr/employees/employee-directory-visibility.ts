import { Permissions } from '../../../auth/rbac/constants/permissions';

/**
 * PHASE HR-SEARCH-4: "whose personnel record may this actor read?" — stated ONCE, for the Employee
 * Directory search source, and derived from the rule the directory's own HTTP reads already apply.
 *
 * WHERE THIS RULE COMES FROM (it is not a new policy, and not a second permission model)
 * -------------------------------------------------------------------------------------
 * `EmployeesController` gates EVERY read route on ONE permission: `hr.employees.read`
 * (`GET /hr/employees`, `GET /hr/employees/:id`, `GET /hr/employees/:id/employment-records`, and the
 * `next-code` helper). Writes need `hr.employees.manage`, which is irrelevant to a read-only search.
 * There is NO `hr.employees.read.self` and NO `hr.employees.read.team` in this repository —
 * `permissions.ts` declares exactly six HR personnel-domain names and neither of those is among them.
 * Attendance and leave can express a team because THEIR registers carry a per-user visibility policy;
 * the personnel directory carries none, because `EmployeesService.listPage` is TENANT-WIDE for any
 * holder of the permission and `findById` is tenant-scoped. So the search source applies the SAME
 * one-permission, whole-tenant rule the page applies, and does not invent a scope the owner contract
 * does not have.
 *
 * IT IS NOT A FIELD-LEVEL POLICY, AND IT MUST NOT BECOME ONE. Every field the projection carries —
 * the employee code, the personnel name, the current position title and the organization-unit name —
 * is a field the directory table and the personnel-file screen already render to the same holder. So
 * the decision is per RECORD, not per column, and there is nothing here for a second rule to say.
 *
 * WHAT IT IS NOT
 *  * NOT an entitlement decision: whether the tenancy holds `hr` is answered by the platform from the
 *    adapter's descriptor (§43.6), never here.
 *  * NOT a cache: `authorize` re-reads every candidate row from `hr_db` and re-applies this answer, so
 *    an actor whose roles changed since the projection was written simply sees nothing.
 *  * NOT a filter on EMPLOYMENT STATE. `Employee.status` (ACTIVE / INACTIVE / TERMINATED) is a column
 *    on the personnel file and the directory page shows all three — the screen filters by it, the
 *    source must not. Suppressing a terminated colleague's card would be a silent policy change in a
 *    phase that is only adding a search source, and §10 forbids fabricating lifecycle rules.
 *  * NOT a widening path: an EMPTY permission list opens nothing (fail-closed, the direction every HR
 *    read takes).
 */

/**
 * The one permission the directory read declares, taken from the RBAC catalogue rather than repeated
 * as a literal — the same constant `EmployeesController` puts on its routes, so a rename refuses this
 * source rather than silently returning nothing.
 */
export const EMPLOYEE_DIRECTORY_READ_PERMISSION = Permissions.HR_EMPLOYEES_READ;

/**
 * Does this permission set open the personnel directory? PURE.
 *
 * An unknown permission contributes nothing and an empty list opens nothing — a caller about whom HR
 * knows nothing reads nothing, rather than reading the whole tenant. That is the fail-closed reading
 * the register and the leave/mission sources share.
 */
export function employeeDirectoryReadable(permissions: readonly string[]): boolean {
  return permissions.includes(EMPLOYEE_DIRECTORY_READ_PERMISSION);
}

/** The resolved answer: whether the actor may read the tenant's directory at all. */
export interface EmployeeDirectorySearchVisibility {
  /** `true` only for an actor holding the directory read permission. */
  readonly readsDirectory: boolean;
}

/**
 * The whole answer, resolved from the ACTOR and the AUTHORITATIVE permission names the PLATFORM
 * resolved — never from anything a caller sent, and never from a row's indexed metadata.
 *
 * `tenantId` is deliberately NOT a parameter: it is the boundary the caller applies to its OWN read
 * (every statement in `EmployeeRepository` names it first), and folding it into this rule would make
 * "which tenant" and "which records" look like one decision when they are two. A tenant-less actor
 * is refused by the adapter before this is asked.
 */
export function resolveEmployeeDirectorySearchVisibility(
  permissions: readonly string[]
): EmployeeDirectorySearchVisibility {
  return { readsDirectory: employeeDirectoryReadable(permissions) };
}
