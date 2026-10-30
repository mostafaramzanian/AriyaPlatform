import 'reflect-metadata';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { PositionsService } from './positions.service';
import { PositionRepository } from './positions.repository';
import { HrActor } from '../hr-actor';

/**
 * Phase 51-HR-2: a duplicate POSITION code is a conflict (409), not a 500.
 *
 * The same defect as `OrganizationService.create` — `Position_tenantId_code_key` is the
 * arbiter of uniqueness, and its violation used to escape as a raw Prisma `P2002`, which
 * this runtime has no filter to translate, so `POST /hr/positions` answered 500 for a
 * duplicate the caller could fix. `title`, deliberately, is NOT unique: "کارشناس" is a
 * legitimate title in several units, so only the code can collide.
 *
 * A FAKE, NOT A DATABASE: the composite `Position_tenant_unit_fkey` and the per-tenant
 * unique index are the real guarantees and live in `hr_db`; `hr-runtime.e2e-spec.ts`
 * asserts the constraints exist. This file pins what the SERVICE decides.
 */

const TENANT = 'tenant-a';
const UNIT_ID = '6f1c2f2a-0f0e-4a1c-9c1e-8f2b1d3a4c5e';

const ACTOR: HrActor = {
  tenantId: TENANT,
  userId: 'user-1',
  requestId: 'req-1',
  correlationId: 'corr-1',
  ip: '10.0.0.7',
  userAgent: 'jest',
};

/** A Prisma unique-constraint violation, as the driver raises it. */
function uniqueViolation(target = 'Position_tenantId_code_key') {
  return Object.assign(new Error('Unique constraint failed on the fields: (`tenant_id`,`code`)'), {
    code: 'P2002',
    meta: { target },
  });
}

interface FakeHrPrisma {
  position: {
    create: jest.Mock;
    update: jest.Mock;
    findFirst: jest.Mock;
    findMany: jest.Mock;
    count: jest.Mock;
    groupBy: jest.Mock;
  };
  employmentRecord: {
    findMany: jest.Mock;
  };
  $transaction: jest.Mock;
}

function makeService() {
  const prisma: FakeHrPrisma = {
    position: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    },
    employmentRecord: {
      findMany: jest.fn(),
    },
    $transaction: jest.fn(async (arg: unknown): Promise<unknown> =>
      Promise.all(arg as Promise<unknown>[])
    ),
  };

  const organization = { assertUnitIsUsable: jest.fn() };
  const audit = { record: jest.fn() };
  // The REAL repository over the fake client, so the assertions below still read the query
  // the database would run — `where`, `select` and `data` reach Prisma unchanged.
  const service = new PositionsService(
    new PositionRepository(prisma as never),
    organization as never,
    audit as never
  );

  return { service, prisma, organization, audit };
}

describe('PositionsService.create — a duplicate code is a conflict', () => {
  it('refuses a code this tenant already uses, tenant-scoped, writing nothing', async () => {
    const { service, prisma, organization, audit } = makeService();
    organization.assertUnitIsUsable.mockResolvedValue(undefined);
    prisma.position.findFirst.mockResolvedValue({ id: 'pos-existing' });

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.position.findFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT, code: 'POS-ENG' },
      select: { id: true },
    });
    expect(prisma.position.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('translates the loser of a concurrent insert (P2002) into the same 409', async () => {
    const { service, prisma, organization, audit } = makeService();
    organization.assertUnitIsUsable.mockResolvedValue(undefined);
    prisma.position.findFirst.mockResolvedValue(null);
    prisma.position.create.mockRejectedValue(uniqueViolation());

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.position.create).toHaveBeenCalledTimes(1);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('does NOT report an unrelated database failure as a conflict', async () => {
    const { service, prisma, organization } = makeService();
    organization.assertUnitIsUsable.mockResolvedValue(undefined);
    prisma.position.findFirst.mockResolvedValue(null);
    const outage = Object.assign(new Error('Connection terminated unexpectedly'), {
      code: 'P1001',
    });
    prisma.position.create.mockRejectedValue(outage);

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).rejects.toBe(outage);
  });

  it('checks the UNIT before the code, so an unusable unit is never reported as a duplicate', async () => {
    const { service, prisma, organization, audit } = makeService();
    organization.assertUnitIsUsable.mockRejectedValue(
      new ConflictException('Organization unit is not active')
    );

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).rejects.toBeInstanceOf(ConflictException);

    // A position must belong to a unit that exists, is the actor's, and is active — that
    // refusal has to come first, or the caller would be told the code is taken when the
    // real problem is the unit.
    expect(organization.assertUnitIsUsable).toHaveBeenCalledWith(ACTOR, UNIT_ID);
    expect(prisma.position.findFirst).not.toHaveBeenCalled();
    expect(prisma.position.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('propagates a missing unit as a 404 rather than inventing a position', async () => {
    const { service, prisma, organization } = makeService();
    organization.assertUnitIsUsable.mockRejectedValue(
      new NotFoundException('Organization unit not found')
    );

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.position.create).not.toHaveBeenCalled();
  });

  it('creates the position under the ACTOR tenant, defaulting the status to the schema, and audits it', async () => {
    const { service, prisma, organization, audit } = makeService();
    organization.assertUnitIsUsable.mockResolvedValue(undefined);
    prisma.position.findFirst.mockResolvedValue(null);
    const created = {
      id: 'pos-1',
      tenantId: TENANT,
      organizationUnitId: UNIT_ID,
      code: 'POS-ENG',
      title: 'کارشناس',
      status: 'ACTIVE',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    prisma.position.create.mockResolvedValue(created);

    await expect(
      service.create(ACTOR, { code: 'POS-ENG', title: 'کارشناس', organizationUnitId: UNIT_ID })
    ).resolves.toBe(created);

    // An omitted `status` is left to the schema's default rather than sent as `undefined`:
    // the column has a default for exactly this reason.
    expect(prisma.position.create).toHaveBeenCalledWith({
      data: {
        tenantId: TENANT,
        organizationUnitId: UNIT_ID,
        code: 'POS-ENG',
        title: 'کارشناس',
      },
    });
    expect(audit.record).toHaveBeenCalledWith(
      ACTOR,
      expect.objectContaining({
        action: 'create',
        resource: 'hr.position',
        resourceId: 'pos-1',
      })
    );
  });

  it('persists seniorityBand, grade and capacity from the DTO', async () => {
    const { service, prisma, organization } = makeService();
    organization.assertUnitIsUsable.mockResolvedValue(undefined);
    prisma.position.findFirst.mockResolvedValue(null);
    prisma.position.create.mockResolvedValue({ id: 'pos-1' });

    await service.create(ACTOR, {
      code: 'DIR-01',
      title: 'مدیر ارشد',
      organizationUnitId: UNIT_ID,
      seniorityBand: 'EXECUTIVE',
      grade: 18,
      capacity: 2,
    });

    expect(prisma.position.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        seniorityBand: 'EXECUTIVE',
        grade: 18,
        capacity: 2,
      }),
    });
  });
});

describe('PositionsService.list — holders are derived, never stored', () => {
  it('attaches the open-interval holders to each row in one batched read', async () => {
    const { service, prisma } = makeService();
    prisma.position.findMany.mockResolvedValue([
      { id: 'pos-1', code: 'POS-1', title: 'کارشناس', status: 'ACTIVE', capacity: 2 },
      { id: 'pos-2', code: 'POS-2', title: 'مدیر', status: 'ACTIVE', capacity: 1 },
    ]);
    prisma.position.count.mockResolvedValue(2);
    prisma.employmentRecord.findMany.mockResolvedValue([
      {
        positionId: 'pos-1',
        employee: {
          id: 'emp-1',
          employeeCode: 'EMP-1',
          profile: { firstName: 'سارا', lastName: 'احمدی' },
        },
      },
    ]);

    const result = await service.list(ACTOR, {});

    // One holders query for the whole page — never one per row.
    expect(prisma.employmentRecord.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.employmentRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT,
          positionId: { in: ['pos-1', 'pos-2'] },
          status: 'ACTIVE',
        }),
      })
    );
    expect(result.items[0].holders).toEqual([
      { employeeId: 'emp-1', employeeCode: 'EMP-1', firstName: 'سارا', lastName: 'احمدی' },
    ]);
    expect(result.items[1].holders).toEqual([]);
  });

  it('translates VACANT into ACTIVE slots with no open interval', async () => {
    const { service, prisma } = makeService();
    prisma.position.findMany.mockResolvedValue([]);
    prisma.position.count.mockResolvedValue(0);
    prisma.employmentRecord.findMany.mockResolvedValue([]);

    await service.list(ACTOR, { vacancy: 'VACANT' });

    const where = prisma.position.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('ACTIVE');
    expect(where.employmentRecords).toEqual({ none: { status: 'ACTIVE' } });
  });

  it('passes the seniority band filter straight to the repository', async () => {
    const { service, prisma } = makeService();
    prisma.position.findMany.mockResolvedValue([]);
    prisma.position.count.mockResolvedValue(0);
    prisma.employmentRecord.findMany.mockResolvedValue([]);

    await service.list(ACTOR, { seniorityBand: 'EXECUTIVE' });

    expect(prisma.position.findMany.mock.calls[0][0].where.seniorityBand).toBe('EXECUTIVE');
  });
});

describe('PositionsService.summary — real aggregates over the tenant', () => {
  it('composes totals, occupancy and the band breakdown from real counts', async () => {
    const { service, prisma } = makeService();
    // The $transaction resolves [total, active, createdThisQuarter].
    prisma.position.count
      .mockResolvedValueOnce(42)
      .mockResolvedValueOnce(38)
      .mockResolvedValueOnce(3);
    prisma.position.groupBy.mockResolvedValue([
      { seniorityBand: 'EXECUTIVE', _count: { _all: 4 } },
      { seniorityBand: 'SPECIALIST', _count: { _all: 20 } },
      { seniorityBand: null, _count: { _all: 14 } },
    ]);
    prisma.employmentRecord.findMany.mockResolvedValue([
      { positionId: 'p1' },
      { positionId: 'p2' },
    ]);

    const summary = await service.summary(ACTOR);

    expect(summary.total).toBe(42);
    expect(summary.active).toBe(38);
    expect(summary.occupied).toBe(2);
    expect(summary.vacant).toBe(36);
    expect(summary.bands).toEqual({ EXECUTIVE: 4, SPECIALIST: 20 });
    expect(summary.createdThisQuarter).toBe(3);
    // The occupancy read is tenant-scoped over OPEN intervals only.
    expect(prisma.employmentRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, status: 'ACTIVE' },
        distinct: ['positionId'],
      })
    );
  });

  it('reports zeroed rates on an empty tenant rather than dividing by zero', async () => {
    const { service, prisma } = makeService();
    prisma.position.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0);
    prisma.position.groupBy.mockResolvedValue([]);
    prisma.employmentRecord.findMany.mockResolvedValue([]);

    const summary = await service.summary(ACTOR);

    expect(summary.occupancyRate).toBe(0);
    expect(summary.vacancyRate).toBe(0);
    expect(summary.vacant).toBe(0);
  });
});
