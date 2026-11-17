import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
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
import { FinancialSettingsService } from './settings.service';
import { FINANCIAL_SETTINGS_TAB_PERMISSIONS } from './settings-sections';
import {
  FinancialConfigurationScopeQueryDto,
  ListFinancialConfigurationVersionsQueryDto,
  PublishFinancialConfigurationDto,
  UpsertFinancialEntitySettingsDto,
  UpsertFinancialFiscalCalendarDto,
} from './settings.dto';

/**
 * FS-1 — FINANCIAL SETTINGS: the configuration routes of the Financial tab.
 *
 * THE DECORATOR CHAIN IS THE BOUNDARY, and every line of it is a different question:
 *
 *   `@RequiresModule(FINANCIAL_MODULE_ID)` + `@RequiresFeature(...)` DECLARE the requirement —
 *   they never decide it. The platform's `ModuleEntitlementGuard` decides, which is why the id
 *   comes from `financial.constants.ts` rather than from a literal: the value must agree with
 *   the Core provisioning migration's SQL, and neither file can import the other.
 *
 *   WHY THE FEATURE IS THE MODULE'S EXISTING `check-request` AND NOT A NEW ONE. FS-1
 *   deliberately introduces NO new entitlement: `financial/check-request` is the only feature
 *   the Financial module declares in `core_db`, `test/seed-conformance.e2e-spec.ts` pins that
 *   feature list exactly, and a `financial/settings` ModuleFeature row would be a SECOND answer
 *   to "may this tenant hold Financial" — the question the module entitlement already answers.
 *   Access to the configuration surface inside the tenant is decided by RBAC, one decorator
 *   below. When a later phase introduces per-section entitlement, the feature argument changes
 *   here and nowhere else.
 *
 *   `@Roles(...)` DECLARES who may act, and the union is spelled out for the READ routes:
 *   holding ANY of the eight settings remits opens the tab, which is exactly the tab gate the
 *   web Settings Center applies. The WRITE routes require `financial.settings.manage`, because
 *   this phase's only editors are the base configuration and the fiscal calendar — the
 *   section-specific remits gate their own editors when those ship, and the catalogue already
 *   advertises them per section.
 *
 *   `@UseGuards(JwtAuthGuard)` is declared LAST so authentication is the innermost check.
 *
 * THE ACTOR IS RESOLVED, NEVER TRUSTED. `resolveFinancialActor(req)` is the only source of
 * `tenantId` and `userId`; no route accepts either, and `:id` is parsed as a UUID so a malformed
 * id is a 400 rather than a database round-trip. The id is never an isolation key on its own —
 * the service resolves it tenant-scoped and answers 404 for a foreign row.
 */
@Controller('financial/settings')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialSettingsController {
  constructor(private readonly settings: FinancialSettingsService) {}

  /**
   * The thirteen sections the tab renders, each with its permission and its state.
   *
   * This is the ONE read a caller holding any settings remit performs first: the web view builds
   * the tab from this answer, so a section cannot appear in the UI that the server does not know
   * about, and «آماده — فعال‌نشده» is the server's own verdict rather than the client's guess.
   */
  @Get('sections')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS)
  sections() {
    return { sections: this.settings.sections() };
  }

  /** Which version governs today for a scope — `null` when nothing has been published yet. */
  @Get('current')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  async current(
    @Request() req: ExRequest,
    @Query() query: FinancialConfigurationScopeQueryDto
  ) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.current(actor, query.scope) };
  }

  /** The tenant's versions, optionally filtered by scope and status. */
  @Get('versions')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  async list(
    @Request() req: ExRequest,
    @Query() query: ListFinancialConfigurationVersionsQueryDto
  ) {
    const actor = resolveFinancialActor(req);
    return {
      items: await this.settings.list(actor, {
        scope: query.scope,
        status: query.status,
      }),
    };
  }

  /** One version, with its payload and the transitions the server currently allows. */
  @Get('versions/:id')
  @Roles(...FINANCIAL_SETTINGS_TAB_PERMISSIONS, Permissions.FINANCIAL_SETTINGS_READ)
  async get(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.get(actor, id) };
  }

  /** Opens a DRAFT base-configuration version. One open draft per scope, by rule. */
  @Post('entity-settings/versions')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async createEntitySettings(
    @Request() req: ExRequest,
    @Body() body: UpsertFinancialEntitySettingsDto
  ) {
    const actor = resolveFinancialActor(req);
    return {
      version: await this.settings.createEntitySettings(actor, body, body.notes ?? null),
    };
  }

  /** Replaces a DRAFT base-configuration payload — a full replacement, not a patch. */
  @Put('entity-settings/versions/:id')
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async updateEntitySettings(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpsertFinancialEntitySettingsDto
  ) {
    const actor = resolveFinancialActor(req);
    return {
      version: await this.settings.updateEntitySettingsDraft(actor, id, body, body.notes ?? null),
    };
  }

  /** Opens a DRAFT fiscal-calendar version. One open draft per scope, by rule. */
  @Post('fiscal-calendar/versions')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async createFiscalCalendar(
    @Request() req: ExRequest,
    @Body() body: UpsertFinancialFiscalCalendarDto
  ) {
    const actor = resolveFinancialActor(req);
    return {
      version: await this.settings.createFiscalCalendar(actor, body, body.notes ?? null),
    };
  }

  /** Replaces a DRAFT fiscal-calendar payload. */
  @Put('fiscal-calendar/versions/:id')
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async updateFiscalCalendar(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpsertFinancialFiscalCalendarDto
  ) {
    const actor = resolveFinancialActor(req);
    return {
      version: await this.settings.updateFiscalCalendarDraft(actor, id, body, body.notes ?? null),
    };
  }

  /** DRAFT -> VALIDATED. */
  @Post('versions/:id/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async validate(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.validate(actor, id) };
  }

  /**
   * VALIDATED -> APPROVED, by somebody OTHER than the version's author (ADR-0007 §7).
   *
   * THE SAME REMIT, A DIFFERENT PERSON. No `financial.settings.approve` string exists yet —
   * separating validate/approve/publish into per-act permissions is `D-14`, an owner decision —
   * so the route shares `financial.settings.manage` and the separation of duties lives entirely
   * in the four-eyes refusal: the author is refused here, and
   * `FinancialConfigurationVersion_approved_four_eyes_check` refuses again at the row.
   */
  @Post('versions/:id/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async approve(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.approve(actor, id) };
  }

  /**
   * APPROVED -> PUBLISHED, effective from the stated day, replacing the version in force.
   *
   * `POST`, not `PUT`: publishing is an ACT with a consequence (a supersession), not the
   * replacement of a resource's representation — and it is not idempotent, because a second
   * publish of the same version is a lifecycle violation the service reports (409).
   */
  @Post('versions/:id/publish')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async publish(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PublishFinancialConfigurationDto
  ) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.publish(actor, id, body.effectiveFrom) };
  }

  /** -> ARCHIVED. The version in force cannot be archived; publish its successor first. */
  @Post('versions/:id/archive')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_SETTINGS_MANAGE)
  async archive(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const actor = resolveFinancialActor(req);
    return { version: await this.settings.archive(actor, id) };
  }
}