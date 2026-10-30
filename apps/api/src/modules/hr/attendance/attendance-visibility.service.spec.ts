import 'reflect-metadata';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AttendanceVisibilityService } from './attendance-visibility.service';
import { AttendanceVisibilityRepository } from './attendance-visibility.repository';
import { HrActor } from '../hr-actor';

/**
 * The attendance visibility scope resolver — the per-user narrowing behind
 * `AttendanceVisibilityPolicy`, pinned without a database.
 *
 * WHAT IS PINNED HERE
 * --------------------
 *   * no policy → UNRESTRICTED (`allowedEmployeeIds: null`): an explicit row is
 *     the ONLY thing that narrows a broad `hr.attendance.read` grant;
 *   * SELF → the caller's linked employee ids — the SAME answer `/attendance/me`
 *     gives (`listByIdentityUserId`, a `findMany`, because `Employee.userId` is
 *     non-unique by design);
 *   * DIRECT_REPORTS → only employees whose ACTIVE open interval names the caller
 *     as `managerEmployeeId` — a transfer or an ended interval changes the set
 *     with no policy rewrite;
 *   * REPORTING_TREE → the transitive report set, walked over the tenant's ACTIVE
 *     manager map with a visited set, so a cyclic edge terminates rather than
 *     hangs the read;
 *   * ORGANIZATION_UNIT → the unit's ACTIVE assignees, plus the subtree when
 *     `includeDescendants` — and an incoherent row (unit scope, no unit) fails
 *     CLOSED to an empty set;
 *   * TENANT → unrestricted: the scope IS the tenant, there is nothing narrower
 *     to compute;
 *   * writes → `organizationUnitId` is required iff the scope names a unit, and
 *     the unit must be of THIS tenant — the two rules the database CHECK and the
 *     tenant FK restate.
 *
 * AUTHORIZATION IS NOT TESTED HERE. The manage surface's `@Roles(
 * Permissions.HR_ATTENDANCE_SCOPE_MANAGE)` lives on the controller and is enforced
 * by the global RolesGuard — an attempt to write a policy without the permission
 * is refused by the guard before this service is ever reached (the same shape
 * every HR route shares, asserted structurally by `hr-isolation.spec.ts` rule 6).
 *
 * THE POLICY SIDE USES THE REAL REPOSITORY over a fake Prisma client — the same
 * arrangement `attendance.service.spec.ts` chose — so the `where`/`data` shapes
 * the database would receive are asserted rather than re-declared. The SCOPE
 * reads (employees, employment edges, unit edges) are stubbed: their statements
 * live in THEIR OWN repositories' tests.
 */

const TENANT = 'tenant-a';
const USER = 'user-1';
const CALLER_EMPLOYEE = '11111111-1111-4111-8111-111111111111';
const REPORT_A = '22222222-2222-4222-8222-222222222222';
const REPORT_B = '33333333-3333-4333-8333-333333333333';
const REPORT_C = '44444444-4444-4444-8444-444444444444';
const UNIT_ROOT = '55555555-5555-4555-8555-555555555555';
const UNIT_CHILD = '66666666-6666-4666-8666-666666666666';

const ACTOR: HrActor = {
  tenantId: TENANT,
  userId: 'admin-9',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: '10.0.0.7',
  userAgent: 'jest',
};

interface FakeHrPrisma {
  attendanceVisibilityPolicy: {
    findFirst: jest.Mock;
    findMany: jest.Mock;
    upsert: jest.Mock;
  };
}

function policyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'pol-1',
    tenantId: TENANT,
    userId: USER,
    scope: 'TENANT',
    organizationUnitId: null,
    includeDescendants: false,
    canExport: false,
    updatedBy: null,
    createdAt: new Date('2026-09-18T08:00:00.000Z'),
    updatedAt: new Date('2026-09-18T08:00:00.000Z'),
    ...overrides,
  };
}

function makeService() {
  const prisma: FakeHrPrisma = {
    attendanceVisibilityPolicy: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
    },
  };
  const employees = { listByIdentityUserId: jest.fn().mockResolvedValue([]) };
  const employment = {
    listEmployeeIdsByManager: jest.fn().mockResolvedValue([]),
    listActiveManagerEdges: jest.fn().mockResolvedValue([]),
    listEmployeeIdsByOrganizationUnits: jest.fn().mockResolvedValue([]),
  };
  const organization = {
    listUnitTreeEdges: jest.fn().mockResolvedValue([]),
    findIdById: jest.fn().mockResolvedValue(null),
  };
  const audit = { record: jest.fn() };

  const service = new AttendanceVisibilityService(
    new AttendanceVisibilityRepository(prisma as never),
    employees as never,
    employment as never,
    organization as never,
    audit as never
  );

  return { service, prisma, employees, employment, organization, audit };
}

describe('AttendanceVisibilityService.resolve — what the caller may see', () => {
  it('no policy row → UNRESTRICTED: the broad read grant stands unnarrowed', async () => {
    const { service, prisma, employees } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(null);

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved).toEqual({ allowedEmployeeIds: null, policy: null });
    // No resolution read ran at all: unrestricted is the absence of a rule.
    expect(employees.listByIdentityUserId).not.toHaveBeenCalled();
    expect(prisma.attendanceVisibilityPolicy.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT, userId: USER },
    });
  });

  it('a machine context (null userId) → UNRESTRICTED without a policy read', async () => {
    const { service, prisma } = makeService();

    const resolved = await service.resolve(TENANT, null);

    expect(resolved.allowedEmployeeIds).toBeNull();
    expect(prisma.attendanceVisibilityPolicy.findFirst).not.toHaveBeenCalled();
  });

  it('SELF → exactly the caller’s linked employee ids', async () => {
    const { service, prisma, employees } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(policyRow({ scope: 'SELF' }));
    employees.listByIdentityUserId.mockResolvedValue([
      { id: CALLER_EMPLOYEE, employeeCode: 'E-1', status: 'ACTIVE' },
      // A rehire under the same login: BOTH records are the self scope.
      { id: REPORT_A, employeeCode: 'E-2', status: 'ACTIVE' },
    ]);

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved.allowedEmployeeIds?.sort()).toEqual([CALLER_EMPLOYEE, REPORT_A].sort());
    expect(employees.listByIdentityUserId).toHaveBeenCalledWith(TENANT, USER);
  });

  it('DIRECT_REPORTS → only the ACTIVE open-interval reports of the caller’s linked ids', async () => {
    const { service, prisma, employees, employment } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(
      policyRow({ scope: 'DIRECT_REPORTS' })
    );
    employees.listByIdentityUserId.mockResolvedValue([
      { id: CALLER_EMPLOYEE, employeeCode: 'E-1', status: 'ACTIVE' },
    ]);
    employment.listEmployeeIdsByManager.mockResolvedValue([REPORT_A, REPORT_B]);

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved.allowedEmployeeIds?.sort()).toEqual([REPORT_A, REPORT_B].sort());
    expect(employment.listEmployeeIdsByManager).toHaveBeenCalledWith(TENANT, [CALLER_EMPLOYEE]);
  });

  it('REPORTING_TREE → the transitive set over the ACTIVE map, with cycle safety', async () => {
    const { service, prisma, employees, employment } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(
      policyRow({ scope: 'REPORTING_TREE' })
    );
    employees.listByIdentityUserId.mockResolvedValue([
      { id: CALLER_EMPLOYEE, employeeCode: 'E-1', status: 'ACTIVE' },
    ]);
    // caller → A → B → C, plus a cyclic edge C → A that must terminate the walk
    // rather than loop or double-count.
    employment.listActiveManagerEdges.mockResolvedValue([
      { employeeId: REPORT_A, managerEmployeeId: CALLER_EMPLOYEE },
      { employeeId: REPORT_B, managerEmployeeId: REPORT_A },
      { employeeId: REPORT_C, managerEmployeeId: REPORT_B },
      { employeeId: REPORT_A, managerEmployeeId: REPORT_C },
      // An unrelated branch under a different manager is OUT of scope.
      { employeeId: '77777777-7777-4777-8777-777777777777', managerEmployeeId: '88888888-8888-4888-8888-888888888888' },
    ]);

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved.allowedEmployeeIds?.sort()).toEqual([REPORT_A, REPORT_B, REPORT_C].sort());
    // The caller itself is not its own report.
    expect(resolved.allowedEmployeeIds).not.toContain(CALLER_EMPLOYEE);
  });

  it('ORGANIZATION_UNIT → the unit’s ACTIVE assignees, plus descendants when flagged', async () => {
    const { service, prisma, employment, organization } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(
      policyRow({
        scope: 'ORGANIZATION_UNIT',
        organizationUnitId: UNIT_ROOT,
        includeDescendants: true,
      })
    );
    organization.listUnitTreeEdges.mockResolvedValue([
      { id: UNIT_ROOT, parentId: null },
      { id: UNIT_CHILD, parentId: UNIT_ROOT },
      { id: '99999999-9999-4999-8999-999999999999', parentId: null },
    ]);
    employment.listEmployeeIdsByOrganizationUnits.mockResolvedValue([REPORT_A, REPORT_C]);

    const resolved = await service.resolve(TENANT, USER);

    // BOTH the root and the child unit are in the queried set.
    expect(employment.listEmployeeIdsByOrganizationUnits).toHaveBeenCalledWith(
      TENANT,
      expect.arrayContaining([UNIT_ROOT, UNIT_CHILD])
    );
    expect(resolved.allowedEmployeeIds?.sort()).toEqual([REPORT_A, REPORT_C].sort());
  });

  it('ORGANIZATION_UNIT without includeDescendants scopes to the ONE unit', async () => {
    const { service, prisma, employment, organization } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(
      policyRow({ scope: 'ORGANIZATION_UNIT', organizationUnitId: UNIT_ROOT })
    );

    await service.resolve(TENANT, USER);

    expect(organization.listUnitTreeEdges).not.toHaveBeenCalled();
    expect(employment.listEmployeeIdsByOrganizationUnits).toHaveBeenCalledWith(TENANT, [
      UNIT_ROOT,
    ]);
  });

  it('a unit-scoped row with no unit fails CLOSED — an empty set, not the register', async () => {
    const { service, prisma } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(
      policyRow({ scope: 'ORGANIZATION_UNIT', organizationUnitId: null })
    );

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved.allowedEmployeeIds).toEqual([]);
  });

  it('TENANT → UNRESTRICTED: the scope IS the tenant, so the row changes nothing', async () => {
    const { service, prisma, employees } = makeService();
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(policyRow({ scope: 'TENANT' }));

    const resolved = await service.resolve(TENANT, USER);

    expect(resolved.allowedEmployeeIds).toBeNull();
    expect(resolved.policy?.scope).toBe('TENANT');
    expect(employees.listByIdentityUserId).not.toHaveBeenCalled();
  });
});

describe('AttendanceVisibilityService.upsertPolicy — the coherent write', () => {
  it('requires organizationUnitId iff the scope is ORGANIZATION_UNIT', async () => {
    const { service } = makeService();

    await expect(
      service.upsertPolicy(ACTOR, USER, { scope: 'ORGANIZATION_UNIT' })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.upsertPolicy(ACTOR, USER, { scope: 'SELF', organizationUnitId: UNIT_ROOT })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a unit of another tenant — findIdById answers absent, never foreign', async () => {
    const { service, organization } = makeService();
    organization.findIdById.mockResolvedValue(null);

    await expect(
      service.upsertPolicy(ACTOR, USER, {
        scope: 'ORGANIZATION_UNIT',
        organizationUnitId: UNIT_ROOT,
      })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(organization.findIdById).toHaveBeenCalledWith(TENANT, UNIT_ROOT);
  });

  it('upserts keyed on (tenantId, userId) and audits the act with old/new values', async () => {
    const { service, prisma, organization, audit } = makeService();
    organization.findIdById.mockResolvedValue({ id: UNIT_ROOT });
    prisma.attendanceVisibilityPolicy.findFirst.mockResolvedValue(null);
    prisma.attendanceVisibilityPolicy.upsert.mockResolvedValue(
      policyRow({
        scope: 'ORGANIZATION_UNIT',
        organizationUnitId: UNIT_ROOT,
        includeDescendants: true,
        canExport: true,
        updatedBy: ACTOR.userId,
      })
    );

    const row = await service.upsertPolicy(ACTOR, USER, {
      scope: 'ORGANIZATION_UNIT',
      organizationUnitId: UNIT_ROOT,
      includeDescendants: true,
      canExport: true,
    });

    expect(prisma.attendanceVisibilityPolicy.upsert).toHaveBeenCalledWith({
      where: { tenantId_userId: { tenantId: TENANT, userId: USER } },
      update: {
        scope: 'ORGANIZATION_UNIT',
        organizationUnitId: UNIT_ROOT,
        includeDescendants: true,
        canExport: true,
        updatedBy: ACTOR.userId,
      },
      create: {
        tenantId: TENANT,
        userId: USER,
        scope: 'ORGANIZATION_UNIT',
        organizationUnitId: UNIT_ROOT,
        includeDescendants: true,
        canExport: true,
        updatedBy: ACTOR.userId,
      },
    });
    expect(row.scope).toBe('ORGANIZATION_UNIT');
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        action: 'create',
        resource: 'hr.attendance_visibility_policy',
      })
    );
  });
});
