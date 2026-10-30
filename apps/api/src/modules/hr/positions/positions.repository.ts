import { Injectable } from '@nestjs/common';
import { HrPrismaService } from '../database/hr-prisma.service';
import type { HrRecordStatus } from '../dto/hr-query.dto';

/**
 * Phase 51-HR-ARCH-1: the `Position` PERSISTENCE boundary.
 *
 * The mirror of `OrganizationRepository`, for the same reasons: every Prisma call for the
 * position catalogue is issued here, the tenant arrives as an argument and appears in the
 * `where` of every query, and `findUnique` is never used because it cannot carry a tenant
 * predicate. `PositionsService` keeps the rules — a code is unique per tenant, a position
 * belongs to exactly one unit of that tenant, and `title` is deliberately not unique.
 *
 * THE COMPOSITE FOREIGN KEY IS STILL THE REAL GUARANTEE. `Position_tenant_unit_fkey`
 * (`(tenant_id, organization_unit_id) -> OrganizationUnit(tenant_id, id)`) makes a
 * cross-tenant position impossible to write even by a writer that bypasses this layer
 * entirely; the repository is what makes the ordinary path readable, not what makes it safe.
 *
 * `listLabels` exists because the employee projection renders a position TITLE for each row
 * of a page. It lives here, not in the employee layer, so that the position table has
 * exactly one reader — a second file selecting `code`/`title` is how the two definitions of
 * "what a position label is" start to drift.
 */
@Injectable()
export class PositionRepository {
  constructor(private readonly prisma: HrPrismaService) {}

  /** The unit relation every positional read includes, so a caller never needs a second query. */
  private static readonly UNIT_LABEL = {
    organizationUnit: { select: { id: true, code: true, name: true } },
  } as const;

  /** One page of the tenant's positions as `[rows, total]`, each carrying its unit label. */
  async listPage(
    tenantId: string,
    filter: {
      organizationUnitId?: string;
      status?: HrRecordStatus;
      seniorityBand?: string;
      vacancy?: 'OCCUPIED' | 'VACANT';
      search?: string;
    },
    window: { skip: number; take: number }
  ) {
    const where = {
      tenantId,
      ...(filter.organizationUnitId ? { organizationUnitId: filter.organizationUnitId } : {}),
      // A vacancy only exists among ACTIVE slots — an inactive position is
      // retired, not "empty", so VACANT forces the ACTIVE constraint itself.
      ...(filter.status || filter.vacancy === 'VACANT'
        ? { status: filter.vacancy === 'VACANT' ? ('ACTIVE' as const) : filter.status }
        : {}),
      ...(filter.seniorityBand ? { seniorityBand: filter.seniorityBand } : {}),
      ...(filter.vacancy === 'OCCUPIED'
        ? { employmentRecords: { some: { status: 'ACTIVE' as const } } }
        : {}),
      ...(filter.vacancy === 'VACANT'
        ? { employmentRecords: { none: { status: 'ACTIVE' as const } } }
        : {}),
      ...(filter.search
        ? {
            OR: [
              { code: { contains: filter.search, mode: 'insensitive' as const } },
              { title: { contains: filter.search, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    return this.prisma.$transaction([
      this.prisma.position.findMany({
        where,
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        skip: window.skip,
        take: window.take,
        include: PositionRepository.UNIT_LABEL,
      }),
      this.prisma.position.count({ where }),
    ]);
  }

  /** The whole row plus its unit label, or `null` — another tenant's position is absent. */
  async findById(tenantId: string, id: string) {
    return this.prisma.position.findFirst({
      where: { id, tenantId },
      include: PositionRepository.UNIT_LABEL,
    });
  }

  /** The lifecycle and parentage columns the interval guard reads. */
  async findUsabilityById(tenantId: string, id: string) {
    return this.prisma.position.findFirst({
      where: { id, tenantId },
      select: { id: true, status: true, organizationUnitId: true },
    });
  }

  /** The pre-check for a duplicate code. `Position_tenantId_code_key` is the arbiter. */
  async findIdByCode(tenantId: string, code: string) {
    return this.prisma.position.findFirst({
      where: { tenantId, code },
      select: { id: true },
    });
  }

  /** Labels for a batch of ids: ONE query for a whole page, never one per row. */
  async listLabels(tenantId: string, ids: readonly string[]) {
    return this.prisma.position.findMany({
      where: { tenantId, id: { in: [...ids] } },
      select: { id: true, code: true, title: true },
    });
  }

  /**
   * The CURRENT holders of a page of positions, batched: every OPEN employment
   * interval (`status: ACTIVE` — an open interval has no end date) pointing at one
   * of `positionIds`, with just enough of the employee/profile to render a name.
   * One query for the whole page — a vacancy badge must not cost a query per row.
   */
  async listHolders(tenantId: string, positionIds: readonly string[]) {
    if (positionIds.length === 0) return [];
    return this.prisma.employmentRecord.findMany({
      where: { tenantId, positionId: { in: [...positionIds] }, status: 'ACTIVE' },
      select: {
        positionId: true,
        employee: {
          select: {
            id: true,
            employeeCode: true,
            profile: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { startDate: 'asc' },
    });
  }

  /**
   * The summary card data for the positions screen: totals by lifecycle, the band
   * breakdown, and how many slots were defined inside the current quarter — all
   * computed over the caller's tenant in one round trip.
   */
  async summary(tenantId: string, quarterStart: Date) {
    const [total, active, createdThisQuarter] = await this.prisma.$transaction([
      this.prisma.position.count({ where: { tenantId } }),
      this.prisma.position.count({ where: { tenantId, status: 'ACTIVE' } }),
      this.prisma.position.count({
        where: { tenantId, createdAt: { gte: quarterStart } },
      }),
    ]);
    const bandRows = await this.prisma.position.groupBy({
      by: ['seniorityBand'],
      where: { tenantId, status: 'ACTIVE' },
      orderBy: { seniorityBand: 'asc' },
      _count: { _all: true },
    });
    return {
      total,
      active,
      createdThisQuarter,
      byBand: bandRows.map((row) => ({
        seniorityBand: row.seniorityBand ?? null,
        count: (row._count as { _all?: number })._all ?? 0,
      })),
    };
  }

  /**
   * The positions carrying at least one OPEN interval — the tenant-wide occupancy
   * denominator for the summary (a page of holders is a different question).
   */
  async countOccupied(tenantId: string) {
    const rows = await this.prisma.employmentRecord.findMany({
      where: { tenantId, status: 'ACTIVE' },
      select: { positionId: true },
      distinct: ['positionId'],
    });
    return rows.length;
  }

  /** The INSERT. A duplicate code surfaces as the driver's `P2002`, untranslated. */
  async create(
    tenantId: string,
    data: {
      organizationUnitId: string;
      code: string;
      title: string;
      status?: HrRecordStatus;
      seniorityBand?: string;
      grade?: number;
      capacity?: number;
    }
  ) {
    return this.prisma.position.create({
      data: {
        tenantId,
        organizationUnitId: data.organizationUnitId,
        code: data.code,
        title: data.title,
        ...(data.status ? { status: data.status } : {}),
        ...(data.seniorityBand ? { seniorityBand: data.seniorityBand } : {}),
        ...(data.grade !== undefined ? { grade: data.grade } : {}),
        ...(data.capacity !== undefined ? { capacity: data.capacity } : {}),
      },
    });
  }

  /** Rename, move between units, or (de)activate. `id` alone: the tenant read already ran. */
  async update(
    id: string,
    data: {
      title?: string;
      organizationUnitId?: string;
      status?: HrRecordStatus;
      seniorityBand?: string | null;
      grade?: number | null;
      capacity?: number;
    }
  ) {
    return this.prisma.position.update({ where: { id }, data });
  }

  /** The lifecycle transition. No DELETE exists: history references positions (§10). */
  async setStatus(id: string, status: HrRecordStatus) {
    return this.prisma.position.update({ where: { id }, data: { status } });
  }
}
