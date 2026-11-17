/**
 * PHASE 8C — COST ALLOCATION HTTP SURFACE (ADR-0009). Thin controller only:
 * every route resolves the actor through `AccountingRequestActorResolver` and
 * delegates to `AccountingCostAllocationService`. No SQL, no ledger write here.
 *
 * PERMISSION MAP (`financial.costalloc.*`, seeded by migration 20261128130000;
 * every book-scoped route also requires `financial.ledger.operations` via OPS):
 *   read          → policies/runs/lists
 *   policy.manage → policy create + activate
 *   run.calculate → run create + calculate + validate
 *   run.approve   → independent approval (SoD inside)
 *   run.post      → the financial effect
 *   run.reverse   → compensating reversal
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request as NestRequest,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingCostAllocationService } from '../posting/accounting-cost-allocation.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const READ = Permissions.FINANCIAL_COSTALLOC_READ;
const POLICY = Permissions.FINANCIAL_COSTALLOC_POLICY_MANAGE;
const CALC = Permissions.FINANCIAL_COSTALLOC_RUN_CALCULATE;
const APPROVE = Permissions.FINANCIAL_COSTALLOC_RUN_APPROVE;
const POSTP = Permissions.FINANCIAL_COSTALLOC_RUN_POST;
const REVERSE = Permissions.FINANCIAL_COSTALLOC_RUN_REVERSE;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class TargetDto {
  @IsUUID() targetValueId!: string;
  @IsString() @Matches(/^\d+(\.\d{1,6})?$/) weight!: string;
}

class PolicyDto {
  @IsString() @MaxLength(200) @IsNotEmpty() name!: string;
  @IsString() @MaxLength(32) @IsNotEmpty() journalCode!: string;
  @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) sourceAccounts!: string[];
  @IsUUID() sourceLevelIdentityId!: string;
  @IsOptional() @IsUUID() sourceValueId?: string;
  @IsUUID() targetLevelIdentityId!: string;
  @IsIn(['FIXED_PERCENTAGE', 'EXPLICIT_WEIGHT']) driver!: 'FIXED_PERCENTAGE' | 'EXPLICIT_WEIGHT';
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => TargetDto)
  targets!: TargetDto[];
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

class RunDto {
  @IsUUID() policyId!: string;
  @IsUUID() periodId!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TargetDto)
  explicitWeights?: TargetDto[];
}

class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ReverseDto {
  @IsString() @MaxLength(500) @IsNotEmpty() reason!: string;
}

@Controller('accounting')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingCostAllocationController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly svc: AccountingCostAllocationService
  ) {}

  @Get('gl/books/:bookId/cost-allocations/policies')
  @Roles(READ, OPS)
  async policies(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listPolicies(actor, bookId);
  }

  @Post('gl/books/:bookId/cost-allocations/policies')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async createPolicy(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: PolicyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.createPolicy(actor, bookId, body);
  }

  @Post('gl/books/:bookId/cost-allocations/policies/:policyId/activate')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async activatePolicy(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.activatePolicy(actor, bookId, policyId);
  }

  @Get('gl/books/:bookId/cost-allocations/runs')
  @Roles(READ, OPS)
  async runs(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('policyId') policyId?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listRuns(actor, bookId, policyId);
  }

  @Get('gl/books/:bookId/cost-allocations/runs/:runId')
  @Roles(READ, OPS)
  async run(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.getRun(actor, bookId, runId);
  }

  @Post('gl/books/:bookId/cost-allocations/runs')
  @HttpCode(200)
  @Roles(CALC, OPS)
  async createRun(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: RunDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.createRun(actor, bookId, body);
  }

  @Post('gl/books/:bookId/cost-allocations/runs/:runId/calculate')
  @HttpCode(200)
  @Roles(CALC, OPS)
  async calculate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: Partial<RunDto>
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.calculate(actor, bookId, runId, body as never);
  }

  @Post('gl/books/:bookId/cost-allocations/runs/:runId/validate')
  @HttpCode(200)
  @Roles(CALC, OPS)
  async validate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.validate(actor, bookId, runId);
  }

  @Post('gl/books/:bookId/cost-allocations/runs/:runId/approve')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.approve(actor, bookId, runId, body.reason);
  }

  @Post('gl/books/:bookId/cost-allocations/runs/:runId/post')
  @HttpCode(200)
  @Roles(POSTP, OPS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.post(actor, bookId, runId);
  }

  @Post('gl/books/:bookId/cost-allocations/runs/:runId/reverse')
  @HttpCode(200)
  @Roles(REVERSE, OPS)
  async reverse(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
    @Body() body: ReverseDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.reverse(actor, bookId, runId, body.reason);
  }
}
