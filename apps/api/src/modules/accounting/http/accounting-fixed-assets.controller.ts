/**
 * PHASE 7B — THE FIXED ASSETS HTTP SURFACE (`FL-033`). Thin controller only:
 * every route resolves the actor through `AccountingRequestActorResolver` and
 * delegates to `AccountingFixedAssetsService`. No asset logic, no SQL, no
 * ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.fixedassets.*`, seeded by migration
 * 20261121100000; every route also requires `financial.ledger.operations`):
 *   read                     → assets/books/events/runs/categories lists, reconcile
 *   manage                   → categories, asset register, transfers
 *   acquisition.manage       → prepare acquisition (valuation + event DRAFT)
 *   acquisition.approve      → approve + post acquisition events
 *   depreciation.calculate   → create/calculate/validate runs
 *   depreciation.approve     → approve runs (SoD inside the service)
 *   depreciation.execute     → post/reverse runs
 *   adjustment.manage        → prepare impairment/revaluation/disposal
 *   adjustment.approve       → approve + post adjustment events
 */
import {
  Body,
  Controller,
  Request as NestRequest,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingFixedAssetsService } from '../posting/accounting-fixed-assets.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^\d+(\.\d{1,4})?$/;
const FRACTION = /^0?\.\d{1,6}$|^1(\.0{1,6})?$/;
const METHODS = ['STRAIGHT_LINE', 'DECLINING_BALANCE'];
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class CreateCategoryDto {
  @IsString() @IsNotEmpty() @MaxLength(50) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) title!: string;
}

class CreateAssetDto {
  @IsString() @IsNotEmpty() @MaxLength(50) assetNumber!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @MaxLength(100) serialNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsOptional() @IsString() @MaxLength(200) custodianRef?: string;
  @IsOptional() @IsUUID() costCenterValueId?: string;
}

class TransferDto {
  @IsOptional() @IsString() @MaxLength(200) toLocation?: string;
  @IsOptional() @IsUUID() toCostCenterValueId?: string;
  @IsOptional() @IsString() @MaxLength(200) toCustodianRef?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class AcquireDto {
  @IsUUID() assetId!: string;
  @IsUUID() assetAccountId!: string;
  @IsUUID() accumDepAccountId!: string;
  @IsUUID() depExpenseAccountId!: string;
  @IsUUID() clearingAccountId!: string;
  @IsOptional() @IsUUID() sourceApInvoiceId?: string;
  @Matches(AMOUNT) acquisitionCost!: string;
  @Matches(AMOUNT) residualValue!: string;
  @IsInt() @Min(1) usefulLifeMonths!: number;
  @IsOptional() @IsIn(METHODS) method?: 'STRAIGHT_LINE' | 'DECLINING_BALANCE';
  @IsOptional() @Matches(/^0?\.\d{1,4}$|^\d+(\.\d{1,4})?$/) decliningFactor?: string;
  @Matches(DAY) inServiceDate!: string;
}

class ImpairmentDto {
  @IsUUID() assetBookId!: string;
  @Matches(AMOUNT) amount!: string;
  @IsUUID() lossAccountId!: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class RevaluationDto {
  @IsUUID() assetBookId!: string;
  @Matches(AMOUNT) amount!: string;
  @IsUUID() surplusAccountId!: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class DisposalDto {
  @IsUUID() assetBookId!: string;
  @IsOptional() @Matches(FRACTION) fraction?: string;
  @Matches(AMOUNT) proceeds!: string;
  @IsUUID() proceedsAccountId!: string;
  @IsOptional() @IsUUID() gainAccountId?: string;
  @IsOptional() @IsUUID() lossAccountId?: string;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ReverseRunDto {
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

@Controller('accounting/gl/books/:bookId/fixed-assets')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingFixedAssetsController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly fa: AccountingFixedAssetsService
  ) {}

  /* ------------------------------------------------------- categories */

  @Post('categories')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_MANAGE, OPS)
  async createCategory(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: CreateCategoryDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.createCategory(actor, bookId, body);
  }

  @Get('categories')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async categories(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.listCategories(actor, bookId);
  }

  /* ----------------------------------------------------------- assets */

  @Post('assets')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_MANAGE, OPS)
  async createAsset(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: CreateAssetDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.createAsset(actor, bookId, body);
  }

  @Get('assets')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async assets(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('status') status?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.listAssets(actor, bookId, { status });
  }

  @Get('assets/:assetId')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async asset(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.getAsset(actor, bookId, assetId);
  }

  @Post('assets/:assetId/transfer')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_MANAGE, OPS)
  async transfer(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('assetId', ParseUUIDPipe) assetId: string,
    @Body() body: TransferDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.transferAsset(actor, bookId, assetId, body);
  }

  /* ----------------------------------------------------- acquisition */

  @Post('acquisitions')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_ACQUISITION_MANAGE, OPS)
  async acquire(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: AcquireDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.prepareAcquisition(actor, bookId, body);
  }

  /* -------------------------------------------------------- adjustments */

  @Post('impairments')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_ADJUSTMENT_MANAGE, OPS)
  async impair(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: ImpairmentDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.prepareImpairment(actor, bookId, body);
  }

  @Post('revaluations')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_ADJUSTMENT_MANAGE, OPS)
  async revalue(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: RevaluationDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.prepareRevaluation(actor, bookId, body);
  }

  @Post('disposals')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_ADJUSTMENT_MANAGE, OPS)
  async dispose(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: DisposalDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.prepareDisposal(actor, bookId, body);
  }

  /* --------------------------------------------------- event lifecycle */

  @Post('events/:eventId/approve')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_FIXEDASSETS_ACQUISITION_APPROVE,
    Permissions.FINANCIAL_FIXEDASSETS_ADJUSTMENT_APPROVE,
    OPS
  )
  async approveEvent(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.approveEvent(actor, bookId, eventId, body.reason ?? null);
    return { approved: true };
  }

  @Post('events/:eventId/post')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_FIXEDASSETS_ACQUISITION_APPROVE,
    Permissions.FINANCIAL_FIXEDASSETS_ADJUSTMENT_APPROVE,
    OPS
  )
  async postEvent(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.postEvent(actor, bookId, eventId);
    return { posted: true };
  }

  /* -------------------------------------------------- depreciation runs */

  @Post('depreciation-runs')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_CALCULATE, OPS)
  async createRun(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: { periodId: string }
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.createRun(actor, bookId, body.periodId);
  }

  @Get('depreciation-runs')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async runs(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.listRuns(actor, bookId);
  }

  @Get('depreciation-runs/:runId')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async run(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.fa.getRun(actor, bookId, runId);
  }

  @Post('depreciation-runs/:runId/calculate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_CALCULATE, OPS)
  async calculate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.calculateRun(actor, bookId, runId);
    return { calculated: true };
  }

  @Post('depreciation-runs/:runId/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_CALCULATE, OPS)
  async validate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.validateRun(actor, bookId, runId);
    return { validated: true };
  }

  @Post('depreciation-runs/:runId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_APPROVE, OPS)
  async approveRun(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.approveRun(actor, bookId, runId, body.reason ?? null);
    return { approved: true };
  }

  @Post('depreciation-runs/:runId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_EXECUTE, OPS)
  async postRun(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.postRun(actor, bookId, runId);
    return { posted: true };
  }

  @Post('depreciation-runs/:runId/reverse')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_DEPRECIATION_EXECUTE, OPS)
  async reverseRun(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: ReverseRunDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.fa.reverseRun(actor, bookId, runId, body.reason);
    return { reversed: true };
  }

  /* ------------------------------------------------------ reconciliation */

  @Get('reconciliation')
  @Roles(Permissions.FINANCIAL_FIXEDASSETS_READ, OPS)
  async reconciliation(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { reconciliation: await this.fa.reconcile(actor, bookId) };
  }
}
