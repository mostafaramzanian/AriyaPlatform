import { Body, Controller, Get, HttpCode, Post, Query, Request, UseGuards } from '@nestjs/common';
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
import { FINANCIAL_SETTINGS_TAB_PERMISSIONS } from '../settings/settings-sections';
import { FinancialPolicyService } from './financial-policy.service';
import {
  FinancialPolicyOverviewQueryDto,
  ValidateEventAccountMappingDto,
} from './financial-policy.dto';

/**
 * THE POLICY ROUTES — the configuration-management half of `Platform Settings → مالی`.
 *
 * WHY THESE LIVE UNDER `financial/settings` AND NOT IN A NEW ADMIN APPLICATION: §8 says the
 * capability must be reachable through the existing Platform Settings architecture, and the FS-1
 * surface already owns that prefix, its guard stack, its entitlement check and its error
 * vocabulary. A second prefix would be the "disconnected accounting administration application"
 * §8 forbids.
 *
 * WHY THERE IS NO `POST … /mappings` ROUTE, AND WHY THAT IS THE DELIVERABLE RATHER THAN A GAP.
 * Storing an event→account mapping needs a Financial configuration scope and a typed payload
 * table that do not exist (`§P§17-A`). The route that WOULD exist is listed in the report as the
 * exact missing schema change; writing it now would mean either failing every call or writing
 * the mapping somewhere it does not belong — and both are worse than a documented absence.
 *
 * `POST …/validate` IS A DRY RUN, not a write. It is a `POST` because it carries a structured
 * candidate body, and its answer is a simulation (`persisted: false`) that names the schema
 * change it would need to become real. It consumes no document number and opens no transaction.
 */
@Controller('financial/settings/policy')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialPolicyController {
  constructor(private readonly policy: FinancialPolicyService) {}

  /**
   * The catalogue: the twelve policy areas, their owners, scopes, availability and the exact
   * decisions withholding them, plus the readiness verdict. Tenant-independent by design — it is
   * the contract, not the tenant's state.
   */
  @Get('catalogue')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  catalogue() {
    return this.policy.catalogue();
  }

  /** §8.1's dashboard for the caller's tenant, as of a stated day (today when omitted). */
  @Get('overview')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  async overview(@Request() req: ExRequest, @Query() query: FinancialPolicyOverviewQueryDto) {
    const actor = resolveFinancialActor(req);
    return this.policy.overview(actor, query.asOf);
  }

  /**
   * THE FIRST SOURCE'S DERIVATION CONTRACT — which fields of the neutral posting request Financial
   * can state today, which it can state conditionally, and which it cannot state at all.
   *
   * READ-ONLY AND TENANT-INDEPENDENT, like `catalogue`: it answers a question about the contract
   * rather than about one tenant's configuration, and it persists nothing. The deny reasons are the
   * `POLICY_POSTING_*` codes the derivation itself would return, so the surface and the engine
   * cannot disagree.
   */
  @Get('posting-sources')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  postingSources() {
    return this.policy.postingSources();
  }

  /**
   * THE DRY RUN. Authorized by the accounting-rules remit: validating a rule about accounts is
   * the same authority as editing one, and `financial.settings.read` must not be enough to run
   * it — a read holder may SEE the surface, not exercise an editor's tool (`§9`).
   */
  @Post('event-account-mapping/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE)
  async validateEventAccountMapping(
    @Request() req: ExRequest,
    @Body() body: ValidateEventAccountMappingDto
  ) {
    const actor = resolveFinancialActor(req);
    return { simulation: await this.policy.validateEventAccountMapping(actor, body) };
  }
}
