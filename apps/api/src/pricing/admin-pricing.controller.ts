import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Permissions } from '../auth/rbac/constants/permissions';
import { PricingAdminService } from './pricing-admin.service';
import { CreatePricingCatalogDto, CreatePricingVersionDto } from './dto/pricing-admin.dto';
import { UpsertPricingItemDto } from './dto/pricing-item.dto';
import { PublishPricingVersionDto } from './dto/pricing-rules.dto';

/**
 * PHASE 8.2: the catalogue half of the administrative pricing surface.
 *
 * WHY IT REUSES `admin.system.read` / `admin.system.settings` INSTEAD OF INVENTING CODES. A
 * price list is platform commercial configuration; both codes already exist, are already granted
 * to SUPER_ADMIN and ADMIN, and are administered by the RBAC tools this deployment runs. The
 * repository's own precedent is explicit about the trade — the feature-entitlement surface
 * reuses `admin.modules.read` / `admin.modules.manage` for exactly this reason: a NEW permission
 * domain means a Core enum value, a migration that cannot share a transaction with the seed that
 * uses it (SQLSTATE 55P04), and a re-seed of the permission matrix. §13 of the report records
 * this, and the `pricing.*` split a later phase can introduce if the business wants sales
 * operations separated from platform administration.
 *
 * EVERY ROUTE CARRIES `@Roles(...)` with `@UseGuards(JwtAuthGuard)` on the class: on
 * `admin/pricing/**`, a route that forgot it would be a route any caller could reach.
 *
 * THE PATH IS THE IDENTITY OF THE ROW. `:refCode` overrides whatever the body says, so a
 * mismatch between the two cannot write a different row than the one the URL names.
 */
@ApiTags('Admin Pricing')
@ApiBearerAuth()
@Controller('admin/pricing')
@UseGuards(JwtAuthGuard)
export class AdminPricingController {
  constructor(private readonly admin: PricingAdminService) {}

  /** `GET admin/pricing/catalogs` — every price list with every version, drafts included. */
  @Get('catalogs')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'List price lists and their versions (drafts included)' })
  async listCatalogs() {
    return this.admin.listCatalogs();
  }

  /** `POST admin/pricing/catalogs` — a new, EMPTY price list. It prices nothing yet. */
  @Post('catalogs')
  @HttpCode(201)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Create an empty price list' })
  async createCatalog(@Body() dto: CreatePricingCatalogDto) {
    return this.admin.createCatalog(dto);
  }

  /** `POST admin/pricing/catalogs/:code/versions` — the next draft version. */
  @Post('catalogs/:code/versions')
  @HttpCode(201)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Draft the next version of a price list' })
  async createVersion(@Param('code') code: string, @Body() dto: CreatePricingVersionDto) {
    return this.admin.createVersion(code, dto);
  }

  /** `PUT admin/pricing/versions/:id/items/:refCode` — add or replace one priced row. */
  @Put('versions/:id/items/:refCode')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Add or replace a priced row on a DRAFT version' })
  async upsertItem(@Param('id') id: string, @Param('refCode') refCode: string, @Body() dto: UpsertPricingItemDto) {
    return this.admin.upsertItem(id, { ...dto, refCode });
  }

  /** `DELETE admin/pricing/versions/:id/items/:refCode` */
  @Delete('versions/:id/items/:refCode')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Remove a priced row from a DRAFT version' })
  async deleteItem(@Param('id') id: string, @Param('refCode') refCode: string) {
    return this.admin.deleteItem(id, refCode);
  }

  /** `POST admin/pricing/versions/:id/publish` — the approval that makes a version priceable. */
  @Post('versions/:id/publish')
  @HttpCode(200)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Publish a complete draft; it becomes the priceable version' })
  async publish(@Request() req: ExRequest, @Param('id') id: string, @Body() dto: PublishPricingVersionDto) {
    return this.admin.publish(id, dto, this.subject(req));
  }

  /** `POST admin/pricing/versions/:id/archive` — retire a version without touching history. */
  @Post('versions/:id/archive')
  @HttpCode(200)
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Archive a version: never selected again, every estimate unaffected' })
  async archive(@Request() req: ExRequest, @Param('id') id: string) {
    return this.admin.archive(id, this.subject(req));
  }

  /** The attributed administrator: from the authenticated principal, never from a body. */
  protected subject(req: ExRequest): string {
    const user = (req as ExRequest & { user?: { sub?: string; userId?: string } }).user;
    return user?.sub ?? user?.userId ?? 'unknown';
  }
}
