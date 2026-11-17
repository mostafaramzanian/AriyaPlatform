import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  RequiresFeature,
  RequiresModule,
} from '../../../platform/entitlement/entitlement.contract';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { resolveFinancialActor } from '../financial-actor';
import {
  CreateFinancialDimensionVersionDto,
  UpdateFinancialDimensionPayloadDto,
} from './dimension.dto';
import { FinancialDimensionService } from './dimension.service';
import type { FinancialDimensionView } from './dimension.service';

/**
 * FS-2B — THE DIMENSION VERSION'S HTTP BOUNDARY: the two routes of §4.4, and nothing else.
 *
 * `POST|PUT /financial/settings/analytical-dimensions/versions[/:id]` is what revision 2.4 gives this scope —
 * *"FS-2B adds the identical pair"* — and no route is added for levels, values or the rule matrix (decisions
 * D1/D5). The four lifecycle routes stay FS-1's and are **reused verbatim**: this class does not publish, it does
 * not validate, and it has no publish-shaped method, because a second publication path is the defect the whole
 * plan exists to remove.
 *
 * THE DECORATOR CHAIN IS THE BOUNDARY, one question per line — the same four questions, in the same order, as
 * `settings.controller.ts` and `chart.controller.ts`:
 *
 *   `@RequiresModule` + `@RequiresFeature` DECLARE the requirement and never decide it; the platform's
 *   `ModuleEntitlementGuard` decides. The feature is the Financial module's EXISTING `check-request`: FS-1
 *   established that the Financial tab adds no entitlement — whether a tenant may hold Financial is already
 *   answered, and WHO inside it may configure the books is RBAC.
 *
 *   `@Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)` on BOTH routes, which is §4.4.1's rule read for this scope:
 *   the version pair carries the LIFECYCLE remit ("may open, certify and put in force a configuration"), not the
 *   section remit. The section's own `financial.dimensions.manage` remains what the settings catalogue advertises
 *   for the editor surface, and it is deliberately NOT exchanged for the role that opens a version (decision D2):
 *   the plan names both, and this phase introduces no new permission.
 *
 *   `@UseGuards(JwtAuthGuard)` is declared LAST so authentication is the innermost check.
 *
 * THE ACTOR IS RESOLVED, NEVER TRUSTED. `resolveFinancialActor(req)` is the only source of `tenantId` and
 * `userId`; no route accepts either, and `:id` is parsed as a UUID so a malformed id is a 400 rather than a
 * database round-trip. The id is never an isolation key on its own — the service resolves it tenant-scoped and
 * answers the shared 404 for a foreign row.
 *
 * WHAT THIS CLASS MAY NOT DO, stated because each is a temptation: no Prisma, no repository, no domain rule, and
 * no lifecycle field. It receives a validated body, resolves the actor, and returns what the service returns.
 */
@Controller('financial/settings/analytical-dimensions')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialDimensionController {
  constructor(private readonly dimension: FinancialDimensionService) {}

  /**
   * Opens a `DRAFT` dimension version — §4.4's create route.
   *
   * The response is the WHOLE version under `{ version: … }`, the envelope FS-1's scope-specific create routes
   * use (`{ version: await this.settings.createEntitySettings(…) }`), so a client parses one shape across the
   * whole Financial tab.
   */
  @Post('versions')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async create(
    @Request() req: ExRequest,
    @Body() body: CreateFinancialDimensionVersionDto
  ): Promise<{ version: FinancialDimensionView }> {
    const actor = resolveFinancialActor(req);
    return { version: await this.dimension.createDraft(actor, body) };
  }

  /**
   * Replaces a `DRAFT`'s payload — metadata, the ceiling AND the ladder, in one act (decision D1).
   *
   * `PUT` and not `PATCH`, because the payload is REPLACED rather than merged — the same contract FS-1's two
   * payload routes have ("a full replacement, not a patch").
   */
  @Put('versions/:id')
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async update(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateFinancialDimensionPayloadDto
  ): Promise<{ version: FinancialDimensionView }> {
    const actor = resolveFinancialActor(req);
    return { version: await this.dimension.updatePayload(actor, id, body) };
  }
}
