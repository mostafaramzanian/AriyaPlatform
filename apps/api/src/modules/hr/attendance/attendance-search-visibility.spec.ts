import { Permissions } from '../../../auth/rbac/constants/permissions';
import {
  ATTENDANCE_READ_SCOPES,
  attendanceReadScopes,
  attendanceVisibilityIncludes,
  resolveAttendanceSearchVisibility,
  type AttendanceVisibilityReaders,
} from './attendance-search-visibility';

/**
 * PHASE HR-SEARCH-3: the attendance visibility rule, pinned where it is PURE.
 *
 * THE CLAIM THIS FILE DEFENDS IS ONE SENTENCE: an attendance search answers under the SAME two rules the
 * register's own HTTP reads apply, and under nothing else. `hr.attendance.read` is resolved THROUGH
 * `AttendanceVisibilityService` (so a per-user policy still narrows it, exactly as it does on the page),
 * `hr.attendance.read.self` is resolved through the identity link, and an actor holding neither reads
 * nothing at all.
 *
 * TWO NEGATIVE CLAIMS MATTER AS MUCH AS THE POSITIVE ONE, and both are asserted here rather than
 * assumed:
 *   * there is NO `hr.attendance.read.team` — the permission does not exist in this repository, and a
 *     scope invented for the search adapter would reach rows the HTTP surface refuses;
 *   * a permission the actor does not hold opens nothing, so the failure direction is silence rather
 *     than the register.
 *
 * No database is involved: both resolutions arrive as structural reader ports, which is what makes these
 * cases explicable in terms of the CALLS the rule makes instead of the rows it happens to see.
 */

interface Built {
  readonly readers: AttendanceVisibilityReaders;
  readonly policy: jest.Mock;
  readonly employees: jest.Mock;
}

function build(
  policyAnswer: { allowedEmployeeIds: string[] | null } = { allowedEmployeeIds: null },
  linked: readonly { id: string }[] = []
): Built {
  const policy = jest.fn().mockResolvedValue(policyAnswer);
  const employees = jest.fn().mockResolvedValue(linked);

  return {
    readers: { policy: { resolve: policy }, employees: { listByIdentityUserId: employees } },
    policy,
    employees,
  };
}

describe('attendanceReadScopes — the two rules, and no third', () => {
  it('opens the register for `hr.attendance.read` and the self scope for `.read.self`', () => {
    expect(attendanceReadScopes([Permissions.HR_ATTENDANCE_READ])).toEqual(['REGISTER']);
    expect(attendanceReadScopes([Permissions.HR_ATTENDANCE_READ_SELF])).toEqual(['SELF']);
    expect(ATTENDANCE_READ_SCOPES).toEqual(['REGISTER', 'SELF']);
  });

  it('does not treat a permission that does not exist as a scope', () => {
    // `hr.attendance.read.team` is deliberately ABSENT from this repository (see `permissions.ts`):
    // team reach is an `AttendanceVisibilityPolicy`, not a grant. A string that merely looks like one
    // must open nothing.
    expect(attendanceReadScopes(['hr.attendance.read.team'])).toEqual([]);
  });

  it('opens nothing for an empty or unrelated permission set — the fail-closed direction', () => {
    expect(attendanceReadScopes([])).toEqual([]);
    expect(
      attendanceReadScopes(['hr.leave.read', 'hr.mission.read', 'hr.attendance.manage'])
    ).toEqual([]);
  });
});

describe('resolveAttendanceSearchVisibility — the register page’s own answers', () => {
  it('resolves `.read` through the visibility policy, not to "everything"', async () => {
    const { readers, policy } = build({ allowedEmployeeIds: ['emp-1'] });

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ],
      readers
    );

    expect(policy).toHaveBeenCalledWith('tenant-a', 'user-1');
    expect([...(visibility.allowedEmployeeIds as Set<string>)]).toEqual(['emp-1']);
  });

  it('keeps `null` as the tenant-wide register when no policy narrows it', async () => {
    const { readers } = build({ allowedEmployeeIds: null });

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ],
      readers
    );

    // `null` is NOT "all tenants": the tenant is still the actor's own and every row is re-read.
    expect(visibility.allowedEmployeeIds).toBeNull();
    expect(attendanceVisibilityIncludes(visibility, 'any-employee')).toBe(true);
  });

  it('keeps an EMPTY policy answer as "nobody", which is a real answer rather than an error', async () => {
    const { readers } = build({ allowedEmployeeIds: [] });

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ],
      readers
    );

    expect(visibility.allowedEmployeeIds?.size).toBe(0);
    expect(attendanceVisibilityIncludes(visibility, 'emp-1')).toBe(false);
  });

  /** `.read.self` asks the identity link — the same call `AttendanceService.listMine` makes. */
  it('resolves `.read.self` through the linked personnel records', async () => {
    const { readers, employees, policy } = build({ allowedEmployeeIds: null }, [
      { id: 'emp-1' },
      { id: 'emp-2' },
    ]);

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ_SELF],
      readers
    );

    expect(employees).toHaveBeenCalledWith('tenant-a', 'user-1');
    expect(policy).not.toHaveBeenCalled();
    expect([...(visibility.allowedEmployeeIds as Set<string>)]).toEqual(['emp-1', 'emp-2']);
  });

  it('gives a `.read.self` actor with no link nobody at all', async () => {
    const { readers } = build({ allowedEmployeeIds: null }, []);

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ_SELF],
      readers
    );

    expect(visibility.allowedEmployeeIds?.size).toBe(0);
  });

  it('reads nothing for an actor with no permission, and asks no reader at all', async () => {
    const { readers, policy, employees } = build();

    const visibility = await resolveAttendanceSearchVisibility('tenant-a', 'user-1', [], readers);

    expect(visibility.scopes).toEqual([]);
    expect(visibility.allowedEmployeeIds?.size).toBe(0);
    expect(policy).not.toHaveBeenCalled();
    expect(employees).not.toHaveBeenCalled();
  });

  /**
   * THE SERVICE'S OWN `null`-USER RULE, PRESERVED. `AttendanceVisibilityService.resolve` answers
   * "unrestricted" for an account with no Core identity — correct for the privileged register read,
   * which requires the broad permission anyway. Search inherits that answer unchanged rather than
   * inventing a second one.
   */
  it('passes a null identity to the policy reader, exactly as the register does', async () => {
    const { readers, policy } = build({ allowedEmployeeIds: null });

    await resolveAttendanceSearchVisibility(
      'tenant-a',
      null,
      [Permissions.HR_ATTENDANCE_READ],
      readers
    );

    expect(policy).toHaveBeenCalledWith('tenant-a', null);
  });

  it('fails closed for a null identity on the SELF path', async () => {
    const { readers, employees } = build({ allowedEmployeeIds: null }, [{ id: 'emp-1' }]);

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      null,
      [Permissions.HR_ATTENDANCE_READ_SELF],
      readers
    );

    expect(visibility.allowedEmployeeIds?.size).toBe(0);
    expect(employees).not.toHaveBeenCalled();
  });

  /** Holding BOTH is not a wider read: the register path resolves through the policy either way. */
  it('resolves through the policy when both permissions are held', async () => {
    const { readers, policy, employees } = build({ allowedEmployeeIds: ['emp-1'] });

    const visibility = await resolveAttendanceSearchVisibility(
      'tenant-a',
      'user-1',
      [Permissions.HR_ATTENDANCE_READ, Permissions.HR_ATTENDANCE_READ_SELF],
      readers
    );

    expect(visibility.scopes).toEqual(['REGISTER', 'SELF']);
    expect(policy).toHaveBeenCalledTimes(1);
    expect(employees).not.toHaveBeenCalled();
  });
});