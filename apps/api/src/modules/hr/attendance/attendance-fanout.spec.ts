import { AttendanceService } from './attendance.service';
import { AttendanceRepository } from './attendance.repository';

/**
 * Phase RT-4.0 (the audience) / Phase 7.1 (the three rules).
 *
 * A committed clockIn / clockOut / adjust publishes ONE minimal frame to every live session
 * of the users the change is FOR — and to nobody else:
 *
 *   1. the SUBJECT'S OWN LOGIN (their `/hr/attendance/me` surface, and therefore their other
 *      tabs and devices — the reason a second session of the same employee converges);
 *   2. the subject's CURRENT DIRECT MANAGER (RT-4.0's audience; the ACTOR is filtered out);
 *   3. every holder of `hr.attendance.read` in the tenant — the register's own read edge,
 *      reversed by `PERMISSION_AUDIENCE` instead of guessed.
 *
 * The frame is a hint (`id` + `kind` + `status`), it goes out post-commit, and a fanout
 * failure can never fail the write. The negative cases are pinned too: no registry, no
 * resolved recipient, a refused write, and an unbound audience port each publish NOTHING
 * rather than falling back to a broader audience.
 */

const TENANT = 't1';
const EMPLOYEE = 'emp-1';
const EMPLOYEE_USER = 'u-emp';
const MANAGER_EMP = 'emp-manager';
const MANAGER_USER = 'u-manager';
const REGISTER_USER = 'u-hr-register';
const CLOCK_IN = '2026-10-26T08:00:00.000Z';

const actor = { tenantId: TENANT, userId: 'u-actor' } as never;

/** One register row as the repositories hand it back (workDate stays a `Date` until serialise). */
function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att-1',
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    workDate: new Date('2026-09-18T00:00:00.000Z'),
    dateKey: '1405/06/27',
    clockIn: new Date(CLOCK_IN),
    clockOut: null,
    source: 'DEVICE',
    reason: null,
    createdAt: new Date(CLOCK_IN),
    updatedAt: new Date(CLOCK_IN),
    employee: { id: EMPLOYEE, employeeCode: 'E-1042' },
    ...overrides,
  };
}

interface Options {
  /** `null` = the subject has no linked login (an unlinked personnel file). */
  subjectUserId?: string | null;
  managerEmployeeId?: string | null;
  /** `null` = the manager IS the actor (the case rule 2 filters and rule 1 must not). */
  managerUserId?: string | null;
  holders?: string[];
  registry?: boolean;
  audience?: boolean;
}

function makeService(options: Options = {}) {
  const subjectUserId = options.subjectUserId === undefined ? EMPLOYEE_USER : options.subjectUserId;
  const managerUserId = options.managerUserId === undefined ? MANAGER_USER : options.managerUserId;
  const rows: Record<string, unknown> = {
    [EMPLOYEE]: { id: EMPLOYEE, status: 'ACTIVE', userId: subjectUserId },
    [MANAGER_EMP]: { id: MANAGER_EMP, status: 'ACTIVE', userId: managerUserId },
  };

  const prisma = {
    attendance: {
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
    },
    $transaction: jest.fn(async (arg: unknown) => Promise.all(arg as Promise<unknown>[])),
  };
  const employees = {
    findById: jest.fn(async (_tenantId: string, id: string) => rows[id] ?? null),
    listByIdentityUserId: jest.fn(),
  };
  const audit = { record: jest.fn() };
  const visibility = {
    resolve: jest.fn().mockResolvedValue({ allowedEmployeeIds: null, policy: null }),
  };
  const employment = {
    findDirectManagerId: jest.fn().mockResolvedValue(options.managerEmployeeId ?? null),
  };
  const registry = { publishToUsers: jest.fn() };
  const audience = { userIdsWithPermission: jest.fn().mockResolvedValue(options.holders ?? []) };

  const service = new AttendanceService(
    new AttendanceRepository(prisma as never),
    employees as never,
    audit as never,
    visibility as never,
    employment as never,
    options.registry === false ? undefined : (registry as never),
    options.audience === false ? undefined : (audience as never)
  );

  return { service, prisma, employees, employment, registry, audience };
}

describe('attendance fanout — clockIn', () => {
  it("reaches the subject's own login AND their current direct manager", async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: MANAGER_EMP });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, event, payload] = registry.publishToUsers.mock.calls[0];
    expect(users).toEqual([EMPLOYEE_USER, MANAGER_USER]);
    expect(event).toBe('request.status_changed');
    expect(payload).toEqual({ id: 'att-1', kind: 'attendance', status: 'recorded', v: expect.any(String) });
  });

  it("reaches the subject's own login even with NO manager — another session converges", async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: null });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([EMPLOYEE_USER]);
  });

  it('publishes nothing when there is no manager AND no linked login — fail closed', async () => {
    const { service, prisma, registry } = makeService({
      managerEmployeeId: null,
      subjectUserId: null,
    });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });

  it('filters the actor out of the MANAGER rule, never out of the SUBJECT rule', async () => {
    // The manager of this punch IS the account performing it: rule 2 drops them (their own
    // response is the truth) while rule 1 still delivers to that same login, because its
    // OTHER tabs and devices are stale. `InventoryChangeFanout` reasons the same way.
    const { service, prisma, registry } = makeService({
      managerEmployeeId: MANAGER_EMP,
      managerUserId: 'u-actor',
    });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([EMPLOYEE_USER]);
  });

  it('publishes nothing when the write conflicts (second punch)', async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: MANAGER_EMP });
    prisma.attendance.findFirst.mockResolvedValue({ id: 'existing' }); // day already punched

    await expect(
      service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never)
    ).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});


describe('attendance fanout — clockOut', () => {
  it('publishes `closed` to the subject and the manager once the day closes', async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: MANAGER_EMP });
    prisma.attendance.findFirst.mockResolvedValue(row()); // the open DEVICE day
    prisma.attendance.update.mockResolvedValue(row({ clockOut: new Date('2026-10-26T12:00:00Z') }));

    await service.clockOut(actor, 'att-1', { clockOut: '2026-10-26T12:00:00.000Z' } as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, , payload] = registry.publishToUsers.mock.calls[0];
    expect(users).toEqual([EMPLOYEE_USER, MANAGER_USER]);
    expect(payload).toEqual({ id: 'att-1', kind: 'attendance', status: 'closed', v: expect.any(String) });
  });

  it('publishes nothing when the day is already closed', async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: MANAGER_EMP });
    prisma.attendance.findFirst.mockResolvedValue(
      row({ clockOut: new Date('2026-10-26T12:00:00Z') })
    );

    await expect(
      service.clockOut(actor, 'att-1', { clockOut: '2026-10-26T13:00:00.000Z' } as never)
    ).rejects.toThrow();
    expect(registry.publishToUsers).not.toHaveBeenCalled();
  });
});

describe('attendance fanout — adjust', () => {
  it('publishes the adjustment to the subject and the manager post-upsert', async () => {
    const { service, prisma, registry } = makeService({ managerEmployeeId: MANAGER_EMP });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.upsert.mockResolvedValue(
      row({ source: 'MANUAL', clockOut: new Date('2026-10-26T12:00:00Z'), reason: 'اصلاح' })
    );

    await service.adjust(actor, {
      employeeId: EMPLOYEE,
      clockIn: CLOCK_IN,
      clockOut: '2026-10-26T12:00:00.000Z',
      reason: 'اصلاح',
    } as never);

    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    const [users, , payload] = registry.publishToUsers.mock.calls[0];
    expect(users).toEqual([EMPLOYEE_USER, MANAGER_USER]);
    expect(payload).toMatchObject({ kind: 'attendance', status: 'adjusted' });
  });
});

describe('attendance fanout — the register audience', () => {
  it('reaches every holder of hr.attendance.read in the tenant, deduped', async () => {
    const { service, prisma, registry, audience } = makeService({
      managerEmployeeId: MANAGER_EMP,
      // The lookup is a live query: duplicates and an empty id are what a real
      // UserRole→Role→Permission join can return, and neither may become two frames.
      holders: [REGISTER_USER, EMPLOYEE_USER, REGISTER_USER, ''],
    });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    // The permission is the REGISTER's own read edge — the same string `AttendanceController`
    // puts on `GET /hr/attendance`, never a role name and never a guessed set.
    expect(audience.userIdsWithPermission).toHaveBeenCalledWith(TENANT, 'hr.attendance.read');
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([
      EMPLOYEE_USER,
      MANAGER_USER,
      REGISTER_USER,
    ]);
  });

  it('an audience lookup that throws still delivers the frame and never fails the punch', async () => {
    const { service, prisma, registry, audience } = makeService({ managerEmployeeId: MANAGER_EMP });
    audience.userIdsWithPermission.mockRejectedValue(new Error('rbac graph unavailable'));
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    const serialized = await service.clockIn(actor, {
      employeeId: EMPLOYEE,
      clockIn: CLOCK_IN,
    } as never);

    // The punch COMMITTED: the caller gets its row, and the rules that did resolve still
    // delivered. A notification failure is never a write failure.
    expect(serialized.id).toBe('att-1');
    expect(registry.publishToUsers).toHaveBeenCalledTimes(1);
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([EMPLOYEE_USER, MANAGER_USER]);
  });

  it('with no audience port bound the other two rules still deliver', async () => {
    const { service, prisma, registry, audience } = makeService({
      managerEmployeeId: MANAGER_EMP,
      audience: false,
    });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    expect(audience.userIdsWithPermission).not.toHaveBeenCalled();
    expect(registry.publishToUsers.mock.calls[0][0]).toEqual([EMPLOYEE_USER, MANAGER_USER]);
  });

  it('with no registry bound NOTHING is looked up and nothing is published', async () => {
    const { service, prisma, employees, audience } = makeService({ registry: false });
    prisma.attendance.findFirst.mockResolvedValue(null);
    prisma.attendance.create.mockResolvedValue(row());

    await service.clockIn(actor, { employeeId: EMPLOYEE, clockIn: CLOCK_IN } as never);

    // The only directory read is `resolveEmployee` — no audience resolution runs at all.
    expect(employees.findById).toHaveBeenCalledTimes(1);
    expect(audience.userIdsWithPermission).not.toHaveBeenCalled();
  });
});

