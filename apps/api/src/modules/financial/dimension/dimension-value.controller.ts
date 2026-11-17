import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  RequiresFeature,
  RequiresModule,
} from '../../../platform/entitlement/entitlement.contract';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { resolveFinancialActor } from '../financial-actor';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID, FINANCIAL_MAX_PAGE_SIZE } from '../financial.constants';
import {
  FinancialDimensionValueService,
  type FinancialDimensionValueView,
} from './dimension-value.service';

class ListDimensionValuesQuery {
  @IsOptional()
  @IsUUID()
  levelIdentityId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(FINANCIAL_MAX_PAGE_SIZE)
  pageSize?: number;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeInactive?: string;
}

class CreateDimensionValueBody {
  @IsString()
  @Length(1, 32)
  code!: string;

  @IsString()
  @Length(1, 100)
  title!: string;

  @IsOptional()
  @IsUUID()
  parentValueId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  externalRef?: string;
}

class UpdateDimensionValueBody {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  title?: string;

  @IsOptional()
  @IsUUID()
  parentValueId?: string | null;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  externalRef?: string | null;
}

class SetDimensionValueActiveBody {
  @IsBoolean()
  active!: boolean;
}

/**
 * Phase 8C — the operational surface of `FinancialDimensionValue` (ADR-0009 D1).
 * Levels stay inside the versioned payload; VALUES (cost centers, projects, …) are the
 * daily operational data this controller manages. Thin transport: rules live in the service.
 */
@Controller('financial/dimension-values')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialDimensionValueController {
  constructor(private readonly values: FinancialDimensionValueService) {}

  @Get()
  @Roles(Permissions.FINANCIAL_SETTINGS_READ, Permissions.FINANCIAL_DIMENSIONS_MANAGE)
  async list(
    @Request() req: ExRequest,
    @Query() query: ListDimensionValuesQuery
  ): Promise<{ items: FinancialDimensionValueView[]; total: number; page: number; pageSize: number }> {
    const actor = resolveFinancialActor(req);
    return this.values.list(
      actor,
      query.levelIdentityId,
      query.page ?? 1,
      query.pageSize ?? 20,
      query.includeInactive === 'true'
    );
  }

  @Get(':id')
  @Roles(Permissions.FINANCIAL_SETTINGS_READ, Permissions.FINANCIAL_DIMENSIONS_MANAGE)
  async get(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string
  ): Promise<{ value: FinancialDimensionValueView }> {
    const actor = resolveFinancialActor(req);
    return { value: await this.values.get(actor, id) };
  }

  @Post('level/:levelIdentityId')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_DIMENSIONS_MANAGE)
  async create(
    @Request() req: ExRequest,
    @Param('levelIdentityId', new ParseUUIDPipe()) levelIdentityId: string,
    @Body() body: CreateDimensionValueBody
  ): Promise<{ value: FinancialDimensionValueView }> {
    const actor = resolveFinancialActor(req);
    return { value: await this.values.create(actor, levelIdentityId, body) };
  }

  @Patch(':id')
  @Roles(Permissions.FINANCIAL_DIMENSIONS_MANAGE)
  async update(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateDimensionValueBody
  ): Promise<{ value: FinancialDimensionValueView }> {
    const actor = resolveFinancialActor(req);
    return { value: await this.values.update(actor, id, body) };
  }

  @Post(':id/active')
  @Roles(Permissions.FINANCIAL_DIMENSIONS_MANAGE)
  async setActive(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: SetDimensionValueActiveBody
  ): Promise<{ value: FinancialDimensionValueView }> {
    const actor = resolveFinancialActor(req);
    return { value: await this.values.setActive(actor, id, body.active) };
  }
}
