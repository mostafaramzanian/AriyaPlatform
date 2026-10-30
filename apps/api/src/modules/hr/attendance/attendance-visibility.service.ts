import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AttendanceVisibilityRepository } from './attendance-visibility.repository';
import { EmployeeRepository } from '../employees/employees.repository';
import { EmploymentRepository } from '../employment/employment.repository';
import { OrganizationRepository } from '../organization/organization.repository';
import { HrActor } from '../hr-actor';
import { HrAuditGateway } from '../hr-audit.gateway';
import { HR_AUDIT_ACTION, HR_AUDIT_RESOURCE } from '../hr.constants';
import type { UpsertAttendanceVisibilityPolicyDto } from '../dto/attendance-visibility.dto';

/**
 * The resolved visibility of one account in one tenant.
 *
 * `allowedEmployeeIds === null` means UNRESTRICTED (still tenant-scoped): the
 * caller holds `hr.attendance.read` and either no policy row exists or the policy
 * is `TENANT`. A non-null array is the CLOSED set of employee ids the caller may
 * see — possibly empty, which is a real answer ("your scope covers nobody"), not
 * an error.
 */
export interface ResolvedAttendanceVisibility {
  allowedEmployeeIds: string[] | null;
  /** The policy row the set was resolved from, or `null` when none exists. */
  policy: {
    id: string;
    scope: string;
    organizationUnitId: string | null;
    includeDescendants: boolean;
    canExport: boolean;
  } | null;
}

/**
 * The attendance visibility scope resolver — the per-user read narrowing behind
 * `AttendanceVisibilityPolicy`.
 *
 * WHAT A POLICY IS, AND WHAT `null` MEANS
 * ----------------------------------------
 * A policy row names a RULE, never a member list: the employee set is COMPUTED at
 * read time from current employment facts — the caller's linked personnel records,
 * the ACTIVE open-interval manager edges, or the organization unit subtree — so a
 * transfer or a rehire changes effective visibility with no rewrite of the row.
 * No policy row means the caller's broad `hr.attendance.read` grant stands
 * UNNARROWED (`allowedEmployeeIds: null`): an explicit policy can only ever make
 * a broad grant smaller, which is why an administrator writes one.
 *
 * THE SUBJECT IS THE CALLER, ALWAYS SERVER-SIDE. `resolve` takes the tenant and
 * the Core identity id — both derived by `resolveHrActor` (or the Reporting
 * seam's actor) and never from a client field. An account with no `userId`
 * resolves to unrestricted here: the privileged register reads require the broad
 * permission anyway, and the self-scoped reads refuse a missing identity before
 * they ever reach this class.
 */
@Injectable()
export class AttendanceVisibilityService {
  constructor(
    private readonly policies: AttendanceVisibilityRepository,
    private readonly employees: EmployeeRepository,
    private readonly employment: EmploymentRepository,
    private readonly organization: OrganizationRepository,
    private readonly audit: HrAuditGateway
  ) {}

  // -------------------------------------------------------------------------
  // Resolution — the read-side question every scoped surface asks
  // -------------------------------------------------------------------------

  /**
   * The caller's allowed employee set, or `null` for unrestricted.
   *
   * `SELF` resolves through `EmployeeRepository.listByIdentityUserId` — ALL linked
   * records, the same answer the self-service endpoint gives — so a SELF policy is
   * exactly «the register reads as if this were `/me`».
   */
  async resolve(tenantId: string, userId: string | null): Promise<ResolvedAttendanceVisibility> {
    if (!userId) return { allowedEmployeeIds: null, policy: null };

    const policy = await this.policies.findPolicy(tenantId, userId);
    if (!policy) return { allowedEmployeeIds: null, policy: null };

    const linkedIds = async () =>
      (await this.employees.listByIdentityUserId(tenantId, userId)).map((row) => row.id);

    switch (policy.scope) {
      case 'SELF':
        return { allowedEmployeeIds: await linkedIds(), policy };

      case 'DIRECT_REPORTS':
        return {
          allowedEmployeeIds: await this.employment.listEmployeeIdsByManager(
            tenantId,
            await linkedIds()
          ),
          policy,
        };

      case 'REPORTING_TREE':
        return {
          allowedEmployeeIds: await this.resolveReportingTree(tenantId, await linkedIds()),
          policy,
        };

      case 'ORGANIZATION_UNIT':
        return {
          allowedEmployeeIds: await this.resolveOrganizationUnit(tenantId, policy),
          policy,
        };

      case 'TENANT':
      default:
        return { allowedEmployeeIds: null, policy };
    }
  }

  /**
   * The transitive report set: BFS over the tenant's ACTIVE manager map from the
   * caller's linked employee ids, with a visited set — a cyclic manager edge (a
   * data defect the schema's trigger should refuse, but must not hang a read on)
   * terminates the traversal rather than looping.
   */
  private async resolveReportingTree(tenantId: string, roots: string[]) {
    const edges = await this.employment.listActiveManagerEdges(tenantId);
    const childrenOf = new Map<string, string[]>();
    for (const edge of edges) {
      if (!edge.managerEmployeeId) continue;
      const list = childrenOf.get(edge.managerEmployeeId) ?? [];
      list.push(edge.employeeId);
      childrenOf.set(edge.managerEmployeeId, list);
    }

    const seen = new Set<string>(roots);
    const frontier = [...roots];
    while (frontier.length > 0) {
      const current = frontier.shift() as string;
      for (const child of childrenOf.get(current) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        frontier.push(child);
      }
    }
    // The roots themselves are not reports — drop them from the answer.
    for (const root of roots) seen.delete(root);
    return [...seen];
  }

  /**
   * The unit set — the policy's own unit plus, when `includeDescendants`, its whole
   * subtree walked BFS over `OrganizationUnit.parentId` — then the employees whose
   * ACTIVE open interval sits in any of those units.
   *
   * `organizationUnitId` cannot be null here: the upsert refuses the combination
   * and `AttendanceVisibilityPolicy_scope_unit_check` makes it unwritable even
   * for a bypassing writer. The guard remains so a corrupt row fails closed
   * (empty scope) rather than wide.
   */
  private async resolveOrganizationUnit(
    tenantId: string,
    policy: { organizationUnitId: string | null; includeDescendants: boolean }
  ) {
    if (!policy.organizationUnitId) return [];

    const unitIds = new Set<string>([policy.organizationUnitId]);
    if (policy.includeDescendants) {
      const edges = await this.organization.listUnitTreeEdges(tenantId);
      const childrenOf = new Map<string, string[]>();
      for (const edge of edges) {
        if (!edge.parentId) continue;
        const list = childrenOf.get(edge.parentId) ?? [];
        list.push(edge.id);
        childrenOf.set(edge.parentId, list);
      }
      const frontier = [policy.organizationUnitId];
      while (frontier.length > 0) {
        const current = frontier.shift() as string;
        for (const child of childrenOf.get(current) ?? []) {
          if (unitIds.has(child)) continue;
          unitIds.add(child);
          frontier.push(child);
        }
      }
    }

    return this.employment.listEmployeeIdsByOrganizationUnits(tenantId, [...unitIds]);
  }

  // -------------------------------------------------------------------------
  // Administration — the scope.manage surface
  // -------------------------------------------------------------------------

  /** The tenant's whole policy catalogue, for the administration screen. */
  async listPolicies(actor: HrActor) {
    return this.policies.listPolicies(actor.tenantId);
  }

  /** One account's policy — `null` when the account is unrestricted. */
  async getPolicy(actor: HrActor, userId: string) {
    return this.policies.findPolicy(actor.tenantId, userId);
  }

  /**
   * The CALLER's own policy AND the set it resolves to — `GET .../me` — so a
   * scoped reader can learn what it may see without holding the manage grant.
   */
  async getOwnVisibility(actor: HrActor) {
    return this.resolve(actor.tenantId, actor.userId);
  }

  /**
   * Writes the ONE policy of an account.
   *
   * `organizationUnitId` is required IFF `scope = ORGANIZATION_UNIT`: required
   * because the scope would otherwise resolve to nobody, forbidden otherwise
   * because a unit id stored on a non-unit scope would be a second answer to
   * «what governs» — and the database CHECK refuses it anyway, so the 400 here
   * is the honest version of a constraint a client should never meet.
   * The unit is verified to be THIS tenant's (`findIdById`), so a foreign or
   * invented unit id is a 404 rather than a policy pointing at nothing.
   *
   * The audit event carries the before/after pair: `create` when no row stood,
   * `update` when one is restated — the trail must say which act occurred.
   */
  async upsertPolicy(actor: HrActor, userId: string, dto: UpsertAttendanceVisibilityPolicyDto) {
    const isUnitScope = dto.scope === 'ORGANIZATION_UNIT';
    if (isUnitScope && !dto.organizationUnitId) {
      throw new BadRequestException(
        'organizationUnitId is required when scope is ORGANIZATION_UNIT.'
      );
    }
    if (!isUnitScope && dto.organizationUnitId) {
      throw new BadRequestException(
        'organizationUnitId is only meaningful when scope is ORGANIZATION_UNIT.'
      );
    }

    let organizationUnitId: string | null = null;
    if (isUnitScope) {
      const unit = await this.organization.findIdById(
        actor.tenantId,
        dto.organizationUnitId as string
      );
      if (!unit) throw new NotFoundException('Organization unit not found');
      organizationUnitId = unit.id;
    }

    const before = await this.policies.findPolicy(actor.tenantId, userId);

    const row = await this.policies.upsertPolicy(actor.tenantId, userId, {
      scope: dto.scope,
      organizationUnitId,
      includeDescendants: dto.includeDescendants ?? false,
      canExport: dto.canExport ?? false,
      updatedBy: actor.userId,
    });

    await this.audit.record(actor, {
      action: before ? HR_AUDIT_ACTION.UPDATE : HR_AUDIT_ACTION.CREATE,
      resource: HR_AUDIT_RESOURCE.ATTENDANCE_VISIBILITY_POLICY,
      resourceId: row.id,
      oldValue: before
        ? {
            scope: before.scope,
            organizationUnitId: before.organizationUnitId,
            includeDescendants: before.includeDescendants,
            canExport: before.canExport,
          }
        : null,
      newValue: {
        userId,
        scope: row.scope,
        organizationUnitId: row.organizationUnitId,
        includeDescendants: row.includeDescendants,
        canExport: row.canExport,
      },
    });

    return row;
  }
}
