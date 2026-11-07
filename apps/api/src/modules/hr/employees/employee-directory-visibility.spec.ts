import { readFileSync } from 'fs';
import { join } from 'path';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import {
  EMPLOYEE_DIRECTORY_READ_PERMISSION,
  employeeDirectoryReadable,
  resolveEmployeeDirectorySearchVisibility,
} from './employee-directory-visibility';

/**
 * PHASE HR-SEARCH-4: the employee-directory visibility rule, pinned where it is PURE.
 *
 * THE CLAIM THIS FILE DEFENDS IS ONE SENTENCE: an employee-directory search answers under the SAME rule
 * the directory's own HTTP reads apply, and under nothing else. `EmployeesController` gates every
 * personnel read on `hr.employees.read`, `EmployeesService.listPage` is tenant-wide for a holder of it,
 * and there is no per-record scope to reproduce — so the source asks the same one question.
 *
 * TWO NEGATIVE CLAIMS MATTER AS MUCH AS THE POSITIVE ONE, and both are asserted rather than assumed:
 *   * there is NO `hr.employees.read.self` and NO `hr.employees.read.team` in this repository. Injecting
 *     one would be a scope the HTTP surface refuses — the mistake the attendance phase avoided and §6
 *     forbids;
 *   * a permission the actor does not hold opens nothing, so the failure direction is silence rather
 *     than the whole tenant's directory.
 *
 * THE PARITY ASSERTION AT THE END IS NOT DECORATION. It reads the CONTROLLER's source and requires the
 * permission string this rule uses to appear on its `@Roles(...)` decorators, so a future rename on
 * either side fails a test here instead of quietly making the directory page and the search source
 * disagree about who may read a colleague.
 */

describe('employee directory search visibility (PHASE HR-SEARCH-4)', () => {
  it('is the permission the directory HTTP reads declare — no second spelling', () => {
    expect(EMPLOYEE_DIRECTORY_READ_PERMISSION).toBe(Permissions.HR_EMPLOYEES_READ);
    expect(EMPLOYEE_DIRECTORY_READ_PERMISSION).toBe('hr.employees.read');
  });

  it('opens the directory for a holder, and only for a holder', () => {
    expect(employeeDirectoryReadable([Permissions.HR_EMPLOYEES_READ])).toBe(true);
    expect(
      employeeDirectoryReadable([Permissions.HR_EMPLOYEES_READ, Permissions.HR_LEAVE_READ])
    ).toBe(true);

    expect(employeeDirectoryReadable([])).toBe(false);
    expect(employeeDirectoryReadable([Permissions.HR_EMPLOYEES_MANAGE])).toBe(false);
    expect(employeeDirectoryReadable([Permissions.HR_ORGANIZATION_READ])).toBe(false);
    expect(employeeDirectoryReadable([Permissions.HR_ATTENDANCE_READ])).toBe(false);
    expect(employeeDirectoryReadable([Permissions.HR_LEAVE_READ_SELF])).toBe(false);
  });

  it('fails CLOSED for an unknown or empty permission set', () => {
    expect(employeeDirectoryReadable(['hr.employees.read.team'])).toBe(false);
    expect(employeeDirectoryReadable(['hr.employees.read.self'])).toBe(false);
    expect(employeeDirectoryReadable(['something.else'])).toBe(false);
    expect(resolveEmployeeDirectorySearchVisibility([])).toEqual({ readsDirectory: false });
  });

  it('declares exactly two `hr.employees.*` permissions — the team and self variants do not exist', () => {
    // The catalogue, read as data rather than as prose: a future phase that ADDS `hr.employees.read.team`
    // would fail here, which is the moment to revisit this rule rather than after a leak.
    expect(
      Object.values(Permissions)
        .filter((name) => name.startsWith('hr.employees.'))
        .sort()
    ).toEqual(['hr.employees.manage', 'hr.employees.read']);
  });

  it('uses the same permission the controller puts on its read routes', () => {
    const controller = readFileSync(join(__dirname, 'employees.controller.ts'), 'utf8');

    expect(controller).toContain('@Roles(Permissions.HR_EMPLOYEES_READ)');
    // ...and the module gate the descriptor declares is the controller's own, not an invented one.
    // Written as the constant rather than as the decorator: the entitlement DECLARATION is asserted by
    // `hr-isolation.spec.ts` (§43.10 gate 3), which requires it to appear in controllers and the module
    // only — a spec that spelled the decorator here would appear in that gate's file set as a rogue
    // sixth surface.
    expect(controller).toContain('HR_MODULE_ID');
  });
});