import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { Permissions } from '../auth/rbac/constants/permissions';
import { PricingAdminService } from './pricing-admin.service';
import { PricingEstimateService } from './pricing-estimate.service';
import { ListEstimatesQueryDto, UpsertPricingDiscountDto, UpsertPricingTaxDto } from './dto/pricing-rules.dto';
import { InternalEstimateDto } from './dto/pricing-selection.dto';
import { RequestContextService } from '../common/request-context.service';

/**
 * PHASE 8.2: the rule-and-record half of the administrative pricing surface.
 *
 * IT IS A SECOND CONTROLLER RATHER THAN A LONGER ONE. Both answer under `admin/pricing` and both
 * are administrative, but they write different things: this one writes the RULES that reduce or
 * add to a bucket (discounts, taxes) and reads the RECORDS a calculation produced. The registry
 * precedent in this repository is the same shape — two controllers under one prefix, because the
 * prefix is a URL convention and not a shared implementation.
 *
 * NO ROUTE ACCEPTS A TENANCY. `tenantId` in a catalogue body is the SUBJECT of the configuration
 * being written; the tenancy an ESTIMATE runs as comes from `RequestContextService`, which the
 * authentication stack populated. The service reads it there and not from the body, so a caller
 * cannot ask to be priced as somebody else.
 */
@ApiTags('Admin Pricing')
@ApiBearerAuth()
@Controller('admin/pricing')
@UseGuards(JwtAuthGuard)
export class AdminPricingRulesController {
  constructor(
    private readonly admin: PricingAdminService,
    private readonly estimates: PricingEstimateService,
  ) {}

  /** `PUT admin/pricing/versions/:id/discounts/:code` */
  @Put('versions/:id/discounts/:code')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Add or replace a discount rule on a DRAFT version' })
  async upsertDiscount(@Param('id') id: string, @Param('code') code: string, @Body() dto: UpsertPricingDiscountDto) {
    return this.admin.upsertDiscount(id, { ...dto, code });
  }

  /** `DELETE admin/pricing/versions/:id/discounts/:code` */
  @Delete('versions/:id/discounts/:code')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Remove a discount rule from a DRAFT version' })
  async deleteDiscount(@Param('id') id: string, @Param('code') code: string) {
    return this.admin.deleteDiscount(id, code);
  }

  /** `PUT admin/pricing/versions/:id/taxes/:code` */
  @Put('versions/:id/taxes/:code')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Add or replace a tax rule on a DRAFT version' })
  async upsertTax(@Param('id') id: string, @Param('code') code: string, @Body() dto: UpsertPricingTaxDto) {
    return this.admin.upsertTax(id, { ...dto, code });
  }

  /** `DELETE admin/pricing/versions/:id/taxes/:code` */
  @Delete('versions/:id/taxes/:code')
  @Roles(Permissions.ADMIN_SYSTEM_SETTINGS)
  @ApiOperation({ summary: 'Remove a tax rule from a DRAFT version' })
  async deleteTax(@Param('id') id: string, @Param('code') code: string) {
    return this.admin.deleteTax(id, code);
  }

  /**
   * `POST admin/pricing/estimates` — an INTERNAL estimate.
   *
   * It answers with the same shape as the public route, and it is the only way to price a
   * selection from a TENANT-scoped list, because the tenant it runs as is the actor's.
   */
  @Post('estimates')
  @HttpCode(200)
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'Price a selection from a named price list, as this tenant' })
  async estimate(@Body() dto: InternalEstimateDto) {
    return this.estimates.estimateInternal({
      catalogCode: dto.catalogCode,
      packageCode: dto.packageCode,
      moduleCodes: dto.moduleCodes ?? [],
      serviceCodes: dto.serviceCodes ?? [],
      supportCode: dto.supportCode,
      licensedUsers: dto.licensedUsers,
      currencyCode: dto.currencyCode,
      contractMonths: dto.contractMonths,
      leadReference: dto.leadReference,
    });
  }

  /** `GET admin/pricing/estimates` — the recent snapshots. */
  @Get('estimates')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'List recent pricing snapshots' })
  async listEstimates(@Query() query: ListEstimatesQueryDto) {
    return this.estimates.listEstimates({ limit: query.limit, source: query.source });
  }

  /**
   * `GET admin/pricing/estimates/:id` — one frozen estimate.
   *
   * `platformAdmin: true`, because every caller of this route holds an administrative read
   * permission and this is the platform's own view of its commercial records. A tenant-scoped
   * read that is NOT administrative belongs to the customer-facing surface of Phase 8.4/8.5.
   */
  @Get('estimates/:id')
  @Roles(Permissions.ADMIN_SYSTEM_READ)
  @ApiOperation({ summary: 'Read one pricing snapshot' })
  async getEstimate(@Param('id') id: string) {
    const tenantId = RequestContextService.get()?.tenantId ?? null;
    return this.estimates.findEstimate(id, { tenantId, platformAdmin: true });
  }
}
