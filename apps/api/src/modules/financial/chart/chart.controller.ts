import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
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
  CreateChartAccountDto,
  CreateFinancialChartVersionDto,
  UpdateChartAccountDto,
  UpdateFinancialChartPayloadDto,
  UpsertChartTiersDto,
} from './chart.dto';
import { FinancialChartService } from './chart.service';
import type { FinancialChartReportView, FinancialChartView } from './chart.service';

/**
 * FS-2A / C3 — THE CHART OF ACCOUNTS HTTP BOUNDARY.
 *
 * TWO CONTROLLERS, ONE CAPABILITY, AND WHY THE SPLIT IS THE PLAN'S OWN: §4.4 puts the two VERSION
 * routes under the settings surface's URL space (`/financial/settings/chart-of-accounts/…`, where
 * FS-1's other scope-specific version pairs live) and the chart's CONTENT under a space of its own
 * (`/financial/chart/:versionId/…`), because tiers and accounts are collections with their own
 * addressing — not payload scalars. A single class cannot carry both roots without also publishing
 * the content routes under the settings path, so the split expresses §4.4 rather than being a
 * stylistic choice.
 *
 * WHY THESE ROUTES ARE NOT IN `settings.controller.ts`, WHICH §4.4 NAMES AS THE CONVENTION'S
 * OWNER: that file is FS-1's, its eleven routes are pinned by its own spec, and §4.4.2's list of
 * the three places FS-2 touches FS-1 does not include its controller. Adding scope-specific chart
 * routes there would have meant editing FS-1's boundary to introduce another capability's surface
 * — so the version pair lives here, in the chart's own file, carrying FS-1's decorator chain
 * verbatim.
 *
 * THE DECORATOR CHAIN IS THE BOUNDARY, one question per line — the same four questions, in the
 * same order, as `settings.controller.ts`:
 *
 *   `@RequiresModule` + `@RequiresFeature` DECLARE the requirement and never decide it; the
 *   platform's `ModuleEntitlementGuard` decides. The feature is the Financial module's EXISTING
 *   `check-request`, because FS-1 established that the Financial tab adds no entitlement: whether
 *   a tenant may hold Financial is already answered, and WHO inside it may configure the books is
 *   RBAC.
 *
 *   `@Roles(...)` DECLARES who may act, and the split is §4.4.1's: the two VERSION routes carry
 *   `financial.settings.manage` (the LIFECYCLE remit — "may open, certify and put in force a
 *   configuration"), and every CONTENT route carries `financial.chart.manage` (the SECTION remit —
 *   "may edit the chart"). A chart-only editor therefore works INSIDE a draft somebody with
 *   lifecycle rights opened, and cannot publish it: the publish control is hidden for that holder
 *   (§7.6), and the lifecycle routes are not reachable from `chart.manage` at all.
 *
 *   READS carry the union `financial.settings.read ∪ financial.chart.manage ∪
 *   financial.settings.manage`, and the union is spelled out rather than narrowed to one member:
 *   `RolesGuard` asks "does the caller hold ANY of these", so a NARROWER list would lock out a
 *   holder of the very remit the section advertises, while the tab's own eight-remit gate stays
 *   where FS-1 put it. `financial.settings.read` is on the list because reading a configuration
 *   version is what that remit is for.
 *
 * THE ACTOR IS RESOLVED, NEVER TRUSTED. `resolveFinancialActor(req)` is the only source of
 * `tenantId` and `userId`; no route accepts either, and `:versionId` / `:stableId` are parsed as
 * UUIDs so a malformed id is a 400 rather than a database round-trip. A version id is never an
 * isolation key on its own: the service resolves it tenant-scoped and answers the shared 404 for a
 * foreign row. A `:stableId` is an IDENTITY, resolved through this version's account row — foreign
 * or absent is a 404, never a 403 (§4.4.1), which is why this class does not pre-check it.
 *
 * WHAT THESE CONTROLLERS ARE NOT ALLOWED TO DO, stated because each one is a temptation:
 *
 *   * no Prisma, no repository, no `finance_db` — the ONLY import from this module is the service,
 *     and the service is the only holder of the act order;
 *   * no domain rule — a code's legality, a ladder's contiguity, a nature's inheritance and a
 *     tree's structure are C1's and C2's, reached through the service. The DTOs bound SHAPE and
 *     WIDTH; nothing here decides accounting;
 *   * no `status`, `versionNumber` or effective dating — FS-1's lifecycle routes own the
 *     transitions, and §4.4.2's dispatch is C4's. This phase's read route for the structural
 *     report calls the NON-throwing report, deliberately: exposing `validateStructure` (the
 *     refusing gate) would be a second certification path outside the lifecycle.
 */

/**
 * The READ union: any of these may read a chart. See the file header for why it is a union.
 *
 * DECLARED ABOVE BOTH CLASSES ON PURPOSE: `@Roles(...CHART_READ_PERMISSIONS)` is evaluated when the
 * class is defined, so the same `const` declared BELOW the classes would be read inside its
 * temporal dead zone and every import of this module would throw before Nest ever saw it.
 */
const CHART_READ_PERMISSIONS: readonly string[] = [
  Permissions.FINANCIAL_SETTINGS_READ,
  Permissions.FINANCIAL_CHART_MANAGE,
  Permissions.FINANCIAL_SETTINGS_MANAGE,
];

/**
 * The two VERSION routes of §4.4: open a `DRAFT` chart version, replace its payload.
 *
 * Both return the WHOLE chart — version, payload, pin, ladder and accounts — under no wrapper,
 * because the service's `FinancialChartView` IS the envelope: `{ version, payload, pin, tiers,
 * accounts }`. A second `{ chart: … }` layer would say nothing the inner keys do not.
 */
@Controller('financial/settings/chart-of-accounts')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialChartVersionController {
  constructor(private readonly chart: FinancialChartService) {}

  /** Opens a `DRAFT` chart version — §4.4.1's create, and §4.7's clone when a source is named. */
  @Post('versions')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async create(
    @Request() req: ExRequest,
    @Body() body: CreateFinancialChartVersionDto
  ): Promise<FinancialChartView> {
    return this.chart.createDraft(resolveFinancialActor(req), body);
  }

  /**
   * Replaces a `DRAFT`'s payload — metadata AND the pin, which changes here and nowhere else
   * (§4.4). `expectedUpdatedAt` is the compare-and-set: a stale stamp is a 409 whose body carries
   * both the stamp the caller presented and the one the row now holds.
   */
  @Put('versions/:id')
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async update(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateFinancialChartPayloadDto
  ): Promise<FinancialChartView> {
    return this.chart.updatePayload(resolveFinancialActor(req), id, body);
  }
}

/**
 * The CONTENT routes of §4.4 — the chart's own collections, addressed by `:versionId` and, for one
 * account, by `:stableId`.
 *
 * `GET /financial/chart/:versionId/validation` MAPS TO `structuralReport` AND NOT TO
 * `validateStructure`, and the difference is the whole of brief §7: the report is READ-ONLY and
 * never throws because of a violation (a screen showing «خطاهای ساختاری» must render a chart full
 * of them, including `FINANCIAL_CHART_DIMENSION_PIN_REQUIRED`), while `validateStructure` REFUSES
 * — it is the CONTENT of §4.4.2's `validate` branch, and C4 owns the dispatch that will call it
 * from FS-1's lifecycle. Publishing a refusing route here would create a second certification path
 * outside the lifecycle, which is precisely what C3 must not do.
 *
 * NO LIST ROUTE AND NO REACTIVATION ROUTE, deliberately: §4.4's table has neither. The service
 * exposes `listVersions` (the settings surface's version list, in the chart's own vocabulary) and
 * `reactivateAccount`, and both stay unexposed rather than being invented onto the wire —
 * unplanned endpoints are the one thing a phase boundary cannot absorb silently. Both are recorded
 * as open points for C4 in the C3 report.
 */
@Controller('financial/chart')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialChartController {
  constructor(private readonly chart: FinancialChartService) {}

  /** One chart version, loaded WHOLE: version, payload, pin, ladder and accounts (server-sorted). */
  @Get(':versionId')
  @Roles(...CHART_READ_PERMISSIONS)
  async get(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string
  ): Promise<FinancialChartView> {
    return this.chart.get(resolveFinancialActor(req), versionId);
  }

  /** §6.1's structural report — READ-ONLY, and the pin blockers travel with it. */
  @Get(':versionId/validation')
  @Roles(...CHART_READ_PERMISSIONS)
  async validation(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string
  ): Promise<FinancialChartReportView> {
    return this.chart.structuralReport(resolveFinancialActor(req), versionId);
  }

  /** The ladder, replaced wholesale for a `DRAFT` version (§4.4.1). */
  @Put(':versionId/tiers')
  @Roles(Permissions.FINANCIAL_CHART_MANAGE)
  async writeLadder(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @Body() body: UpsertChartTiersDto
  ): Promise<FinancialChartView> {
    return this.chart.writeLadder(resolveFinancialActor(req), versionId, body.tiers);
  }

  /** Places a new account — the identity is minted server-side (§4.1). */
  @Post(':versionId/accounts')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_CHART_MANAGE)
  async createAccount(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @Body() body: CreateChartAccountDto
  ): Promise<FinancialChartView> {
    return this.chart.addAccount(resolveFinancialActor(req), versionId, body);
  }

  /** Edits ONE account of one version; `:stableId` is the identity. */
  @Patch(':versionId/accounts/:stableId')
  @Roles(Permissions.FINANCIAL_CHART_MANAGE)
  async updateAccount(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @Param('stableId', new ParseUUIDPipe()) stableId: string,
    @Body() body: UpdateChartAccountDto
  ): Promise<FinancialChartView> {
    return this.chart.updateAccount(resolveFinancialActor(req), versionId, stableId, body);
  }

  /**
   * Deactivates ONE account. `POST`, not `DELETE`, and the plan says why: the row stays, the
   * identity stays, and deleting is not offered at all — the schema's `ON DELETE RESTRICT` makes
   * that a database fact rather than a convention. The status is 200 rather than the 201 a `POST`
   * defaults to, because nothing is created.
   */
  @Post(':versionId/accounts/:stableId/deactivate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_CHART_MANAGE)
  async deactivateAccount(
    @Request() req: ExRequest,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
    @Param('stableId', new ParseUUIDPipe()) stableId: string
  ): Promise<FinancialChartView> {
    return this.chart.deactivateAccount(resolveFinancialActor(req), versionId, stableId);
  }
}
