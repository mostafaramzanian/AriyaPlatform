import { Permissions } from '../../../auth/rbac/constants/permissions';
import {
  MISSION_READ_SCOPES,
  missionReadScopes,
  missionVisibilityIncludes,
  resolveMissionVisibility,
  type MissionVisibilityReaders,
} from './mission-visibility';

/**
 * PHASE HR-SEARCH-2: the Mission visibility policy, pinned item by item.
 *
 * WHAT THESE TESTS ARE FOR. The policy decides which employees' mission requests an actor may reach
 * through Global Search. It is the same question `MissionService.list`/`listMine`/`listTeam` answer on
 * the HTTP surface, and the two must not drift — so the rule is asserted HERE, in isolation, and the
 * call shape it makes on the two repositories is asserted to be the SAME two calls the service makes.
 *
 * THE READERS ARE DOUBLES; THE RULE IS REAL. `hr_db` is never touched: the two reader ports are
 * structural, which is exactly what lets this file exist without a database.
 */

function readers(options: { linked?: readonly string[]; reports?: readonly string[] } = {}): MissionVisibilityReaders & {
  readonly calls: { employees: unknown[][]; employment: unknown[][] };
} {
  const calls = { employees: [] as unknown[][], employment: [] as unknown[][] };

  return {
    calls,
    employees: {
      listByIdentityUserId: async (tenantId: string, userId: string) => {
        calls.employees.push([tenantId, userId]);
        return (options.linked ?? []).map((id) => ({ id }));
      },
    },
    employment: {
      listEmployeeIdsByManager: async (tenantId: string, managerIds: readonly string[]) => {
        calls.employment.push([tenantId, managerIds]);
        return options.reports ?? [];
      },
    },
  };
}

const TENANT = 'tenant-a';
const USER = 'user-1';

describe('HR-SEARCH-2 — the Mission visibility policy', () => {
  it('maps the THREE Mission permissions to the three scopes, and nothing else', () => {
    expect(MISSION_READ_SCOPES).toEqual(['REGISTER', 'LINKED', 'TEAM']);

    expect(missionReadScopes([Permissions.HR_MISSION_READ])).toEqual(['REGISTER']);
    expect(missionReadScopes([Permissions.HR_MISSION_READ_SELF])).toEqual(['LINKED']);
    expect(missionReadScopes([Permissions.HR_MISSION_READ_TEAM])).toEqual(['TEAM']);
    expect(
      missionReadScopes([
        Permissions.HR_MISSION_READ,
        Permissions.HR_MISSION_READ_SELF,
        Permissions.HR_MISSION_READ_TEAM,
      ])
    ).toEqual(['REGISTER', 'LINKED', 'TEAM']);
  });

  it('does NOT open a Mission scope for a LEAVE permission — the names are not interchangeable', () => {
    expect(
      missionReadScopes([
        Permissions.HR_LEAVE_READ,
        Permissions.HR_LEAVE_READ_SELF,
        Permissions.HR_LEAVE_READ_TEAM,
      ])
    ).toEqual([]);
  });

  it('opens NO scope for an unknown permission, or for an empty set (fail closed)', () => {
    expect(missionReadScopes(['hr.mission.read.everything'])).toEqual([]);
    expect(missionReadScopes([])).toEqual([]);
  });

  it('an actor with no Mission permission reads NOTHING, and costs NO database read', async () => {
    const r = readers({ linked: ['emp-1'], reports: ['emp-2'] });

    const visibility = await resolveMissionVisibility(TENANT, USER, [], r);

    expect(visibility.scopes).toEqual([]);
    expect(visibility.employeeIds).toEqual(new Set());
    expect(r.calls.employees).toEqual([]);
    expect(r.calls.employment).toEqual([]);
  });

  it('REGISTER reaches the whole tenant (`null`) and costs NO employee read', async () => {
    const r = readers({ linked: ['emp-1'], reports: ['emp-2'] });

    const visibility = await resolveMissionVisibility(
      TENANT,
      USER,
      [Permissions.HR_MISSION_READ],
      r
    );

    expect(visibility.scopes).toEqual(['REGISTER']);
    expect(visibility.employeeIds).toBeNull();
    expect(r.calls.employees).toEqual([]);
    expect(r.calls.employment).toEqual([]);
    // `null` means "every employee of THIS tenant" — still the actor's own tenant.
    expect(missionVisibilityIncludes(visibility, 'any-employee')).toBe(true);
  });

  it('LINKED resolves the identity link — the SAME call `MissionService.listMine` makes', async () => {
    const r = readers({ linked: ['emp-1', 'emp-9'] });

    const visibility = await resolveMissionVisibility(
      TENANT,
      USER,
      [Permissions.HR_MISSION_READ_SELF],
      r
    );

    expect(r.calls.employees).toEqual([[TENANT, USER]]);
    expect(r.calls.employment).toEqual([]);
    expect(visibility.employeeIds).toEqual(new Set(['emp-1', 'emp-9']));
    expect(missionVisibilityIncludes(visibility, 'emp-1')).toBe(true);
    expect(missionVisibilityIncludes(visibility, 'emp-9')).toBe(true);
    expect(missionVisibilityIncludes(visibility, 'emp-2')).toBe(false);
  });

  it('TEAM adds the DIRECT REPORTS of every linked record — the call `MissionService.listTeam` makes', async () => {
    const r = readers({ linked: ['emp-1', 'emp-9'], reports: ['emp-3', 'emp-4'] });

    const visibility = await resolveMissionVisibility(
      TENANT,
      USER,
      [Permissions.HR_MISSION_READ_TEAM],
      r
    );

    expect(r.calls.employees).toEqual([[TENANT, USER]]);
    expect(r.calls.employment).toEqual([[TENANT, ['emp-1', 'emp-9']]]);
    expect(visibility.employeeIds).toEqual(new Set(['emp-1', 'emp-9', 'emp-3', 'emp-4']));
    // A direct report IS reachable; somebody else's employee is NOT.
    expect(missionVisibilityIncludes(visibility, 'emp-3')).toBe(true);
    expect(missionVisibilityIncludes(visibility, 'emp-5')).toBe(false);
  });

  it('LINKED/TEAM with NO identity link resolve to NOBODY — fail closed, never "the register"', async () => {
    const r = readers({ reports: ['emp-3'] });

    const linked = await resolveMissionVisibility(
      TENANT,
      null,
      [Permissions.HR_MISSION_READ_SELF],
      r
    );
    expect(linked.employeeIds).toEqual(new Set());
    expect(linked.scopes).toEqual(['LINKED']);

    const team = await resolveMissionVisibility(
      TENANT,
      USER,
      [Permissions.HR_MISSION_READ_TEAM],
      r
    );
    expect(team.employeeIds).toEqual(new Set());
    // An account linked to no personnel record asks no manager question at all.
    expect(r.calls.employment).toEqual([]);
  });

  it('REGISTER WIDENS the narrower scopes — the narrower sets are never computed', async () => {
    const r = readers({ linked: ['emp-1'], reports: ['emp-3'] });

    const visibility = await resolveMissionVisibility(
      TENANT,
      USER,
      [
        Permissions.HR_MISSION_READ,
        Permissions.HR_MISSION_READ_SELF,
        Permissions.HR_MISSION_READ_TEAM,
      ],
      r
    );

    expect(visibility.employeeIds).toBeNull();
    expect(r.calls.employees).toEqual([]);
    expect(r.calls.employment).toEqual([]);
  });

  it('an EMPTY manager list asks no question — `listEmployeeIdsByManager` is not called with `[]`', async () => {
    const r = readers({ linked: [], reports: ['emp-3'] });

    const visibility = await resolveMissionVisibility(
      TENANT,
      USER,
      [Permissions.HR_MISSION_READ_TEAM],
      r
    );

    expect(r.calls.employment).toEqual([]);
    expect(visibility.employeeIds).toEqual(new Set());
  });
});
