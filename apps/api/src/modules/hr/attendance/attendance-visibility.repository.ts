import { Injectable } from '@nestjs/common';
import { HrPrismaService } from '../database/hr-prisma.service';
import type { HrAttendanceVisibilityScope } from '../dto/attendance-visibility.dto';

/**
 * The `AttendanceVisibilityPolicy` PERSISTENCE boundary.
 *
 * WHAT THIS FILE OWNS. Every Prisma statement for the per-user visibility policy:
 * the single-policy read the scope resolver presses on, the tenant catalogue the
 * administration surface lists, the single-policy read used by the upsert's
 * audit old/new value, and the upsert itself. The RESOLUTION reads the scope
 * needs — linked employee ids, manager edges, unit edges — stay in THEIR OWN
 * aggregates' repositories (`EmployeeRepository`, `EmploymentRepository`,
 * `OrganizationRepository`): this file persists the policy ROW, and a policy row
 * names a rule, never a member list.
 *
 * THE TENANT IS AN ARGUMENT, NEVER AN AMBIENT FACT — `tenantId` is the first
 * parameter of every method and appears in every `where`, including the upsert's
 * compound key `tenantId_userId`, which is exactly `(tenant_id, user_id)`: a
 * caller cannot address another tenant's policy even by guessing account ids.
 */
@Injectable()
export class AttendanceVisibilityRepository {
  constructor(private readonly prisma: HrPrismaService) {}

  /** The ONE policy an account holds in this tenant, or `null` — unrestricted. */
  async findPolicy(tenantId: string, userId: string) {
    return this.prisma.attendanceVisibilityPolicy.findFirst({
      where: { tenantId, userId },
    });
  }

  /** Every policy of the tenant, ordered by the governed account for a stable list. */
  async listPolicies(tenantId: string) {
    return this.prisma.attendanceVisibilityPolicy.findMany({
      where: { tenantId },
      orderBy: [{ userId: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Writes the ONE policy of `(tenantId, userId)`: create it if absent, restate it
   * if present. The compound unique key IS the row's identity, so the database
   * decides in one statement — the same reasoning as `AttendanceRepository.upsertManual`.
   */
  async upsertPolicy(
    tenantId: string,
    userId: string,
    data: {
      scope: HrAttendanceVisibilityScope;
      organizationUnitId: string | null;
      includeDescendants: boolean;
      canExport: boolean;
      updatedBy: string | null;
    }
  ) {
    return this.prisma.attendanceVisibilityPolicy.upsert({
      where: { tenantId_userId: { tenantId, userId } },
      update: {
        scope: data.scope,
        organizationUnitId: data.organizationUnitId,
        includeDescendants: data.includeDescendants,
        canExport: data.canExport,
        updatedBy: data.updatedBy,
      },
      create: {
        tenantId,
        userId,
        scope: data.scope,
        organizationUnitId: data.organizationUnitId,
        includeDescendants: data.includeDescendants,
        canExport: data.canExport,
        updatedBy: data.updatedBy,
      },
    });
  }
}
