import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import { RequiresModule } from '../../../platform/entitlement/entitlement.contract';
import { HR_MODULE_ID } from '../hr.constants';
import { AttendanceVisibilityService } from './attendance-visibility.service';
import { resolveHrActor } from '../hr-actor';
import { UpsertAttendanceVisibilityPolicyDto } from '../dto/attendance-visibility.dto';

/**
 * The attendance visibility administration surface — `/hr/attendance-visibility-policies`.
 *
 * ONE PERMISSION GOVERNS THE CATALOGUE: `hr.attendance.scope.manage` on the list,
 * the per-account read and the upsert — deciding WHO MAY SEE attendance is itself
 * a privileged act, held by SUPER_ADMIN/ADMIN rather than by every register
 * reader. `GET /me` is the exception: it answers «what may I see» for the caller
 * under the register's own `hr.attendance.read`, because a scoped reader needs to
 * know its scope without holding the authority that grants scopes.
 *
 * THE GOVERNED ACCOUNT IS A ROUTE PARAMETER, NEVER A BODY FIELD. `userId` arrives
 * in `PUT /:userId` and `GET /:userId`; the DTO carries no identity field, so a
 * planted `userId`/`tenantId` in the body is a 400 from the whitelist pipe rather
 * than a policy written for the wrong account.
 *
 * ROUTE ORDER: the literal `me` is declared before `:userId` so it can never be
 * parsed as an account id.
 */
@Controller('hr/attendance-visibility-policies')
@RequiresModule(HR_MODULE_ID)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class AttendanceVisibilityController {
  constructor(private readonly visibility: AttendanceVisibilityService) {}

  /** The tenant's whole policy catalogue. */
  @Get()
  @Roles(Permissions.HR_ATTENDANCE_SCOPE_MANAGE)
  async list(@Request() req: ExRequest) {
    return this.visibility.listPolicies(resolveHrActor(req));
  }

  /** The caller's own policy AND the employee set it resolves to — before `:userId`. */
  @Get('me')
  @Roles(Permissions.HR_ATTENDANCE_READ)
  async getMine(@Request() req: ExRequest) {
    return this.visibility.getOwnVisibility(resolveHrActor(req));
  }

  /** One account's policy — `null` when the account is unrestricted. */
  @Get(':userId')
  @Roles(Permissions.HR_ATTENDANCE_SCOPE_MANAGE)
  async getOne(@Request() req: ExRequest, @Param('userId') userId: string) {
    return this.visibility.getPolicy(resolveHrActor(req), userId);
  }

  /**
   * Writes the ONE policy of an account — create or restate, keyed on
   * `(tenantId, userId)`. `scope = ORGANIZATION_UNIT` requires
   * `organizationUnitId`, which must be a unit of THIS tenant; the service
   * enforces both and the database CHECK refuses the incoherent combination
   * even for a writer that bypasses the API.
   */
  @Put(':userId')
  @Roles(Permissions.HR_ATTENDANCE_SCOPE_MANAGE)
  async upsert(
    @Request() req: ExRequest,
    @Param('userId') userId: string,
    @Body() dto: UpsertAttendanceVisibilityPolicyDto
  ) {
    return this.visibility.upsertPolicy(resolveHrActor(req), userId, dto);
  }
}
