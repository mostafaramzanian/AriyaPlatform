/**
 * PHASE 8D / WP-09 — BUDGET & COMMITMENT HTTP SURFACE (ADR-0010). Thin
 * controller only: every route resolves the actor through
 * `AccountingRequestActorResolver` and delegates to
 * `AccountingBudgetService`. No SQL, no ledger write here.
 *
 * PERMISSION MAP (`financial.budget.*`, seeded by migration 20261129130000;
 * every book-scoped route also requires `financial.ledger.operations` via OPS):
 *   read               → plans/versions/lines/commitments/exceptions/report
 *   plan.manage        → plan create, version create + validate
 *   version.approve    → version approve + publish (SoD inside)
 *   policy.manage      → control policy create/validate/approve/publish
 *   commitment.reserve → reservation (the commitment authority — no journal)
 *   commitment.release → release on cancel/close
 *   exception.request  → request an over-budget exception
 *   exception.approve  → independent exception approval (SoD inside)
 *   transfer.manage    → prepare + approve budget transfers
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
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingBudgetService } from '../posting/accounting-budget.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONEY = /^\d+(\.\d{1,4})?$/;
const READ = Permissions.FINANCIAL_BUDGET_READ;
const PLAN = Permissions.FINANCIAL_BUDGET_PLAN_MANAGE;
const APPROVE = Permissions.FINANCIAL_BUDGET_VERSION_APPROVE;
const POLICY = Permissions.FINANCIAL_BUDGET_POLICY_MANAGE;
const RESERVE = Permissions.FINANCIAL_BUDGET_COMMITMENT_RESERVE;
const RELEASE = Permissions.FINANCIAL_BUDGET_COMMITMENT_RELEASE;
const EXC_REQ = Permissions.FINANCIAL_BUDGET_EXCEPTION_REQUEST;
const EXC_APP = Permissions.FINANCIAL_BUDGET_EXCEPTION_APPROVE;
const TRANSFER = Permissions.FINANCIAL_BUDGET_TRANSFER_MANAGE;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class PlanDto {
  @IsUUID() bookId!: string;
  @IsUUID() fiscalYearId!: string;
  @IsString() @MaxLength(200) @IsNotEmpty() name!: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currencyCode!: string;
}

class LineDimensionDto {
  @IsUUID() levelIdentityId!: string;
  @IsUUID() valueId!: string;
  @IsInt() @Min(0) levelOrdinal!: number;
}

class LineAllocationDto {
  @IsUUID() periodId!: string;
  @Matches(MONEY) amount!: string;
}

class LineDto {
  @IsUUID() accountIdentityId!: string;
  @IsString() @MaxLength(500) scopeKey!: string;
  @Matches(MONEY) annualAmount!: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => LineDimensionDto)
  dimensions!: LineDimensionDto[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => LineAllocationDto)
  allocations!: LineAllocationDto[];
}

class VersionDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => LineDto)
  lines!: LineDto[];
}

class PolicyDto {
  @IsIn(['BLOCK', 'WARN', 'OFF']) mode!: 'BLOCK' | 'WARN' | 'OFF';
  @IsIn(['AP_INVOICE', 'EXPENSE_POSTING']) settlementBasis!: 'AP_INVOICE' | 'EXPENSE_POSTING';
  @IsOptional() @IsUUID() planId?: string;
  @IsString() @IsNotEmpty() effectiveFrom!: string;
  @IsArray() @ArrayMinSize(1) @IsUUID('4', { each: true }) accountIdentityIds!: string[];
}

class ReserveDto {
  @IsUUID() bookId!: string;
  @IsUUID() planId!: string;
  @IsUUID() budgetLineId!: string;
  @IsUUID() periodId!: string;
  @IsIn(['PURCHASE_ORDER', 'MANUAL']) sourceType!: 'PURCHASE_ORDER' | 'MANUAL';
  @IsString() @MaxLength(64) @IsNotEmpty() sourceDocumentId!: string;
  @IsOptional() @IsString() @MaxLength(64) sourceLineId?: string;
  @Matches(MONEY) amount!: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @Matches(DAY) businessDate!: string;
  @IsString() @MaxLength(128) @IsNotEmpty() idempotencyKey!: string;
  @IsOptional() @IsUUID() exceptionId?: string;
}

class ReleaseDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

class ExceptionDto {
  @IsUUID() bookId!: string;
  @IsUUID() budgetLineId!: string;
  @IsUUID() periodId!: string;
  @Matches(MONEY) amount!: string;
  @IsString() @MaxLength(500) @IsNotEmpty() reason!: string;
}

class TransferDto {
  @IsUUID() versionId!: string;
  @IsUUID() fromLineId!: string;
  @IsUUID() toLineId!: string;
  @IsUUID() fromPeriodId!: string;
  @IsUUID() toPeriodId!: string;
  @Matches(MONEY) amount!: string;
  @IsString() @MaxLength(500) @IsNotEmpty() reason!: string;
}

class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

@Controller('accounting')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingBudgetController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly svc: AccountingBudgetService
  ) {}

  // ---------------------------------------------------------------- plans

  @Get('budget/plans')
  @Roles(READ, OPS)
  async plans(@NestRequest() req: ExRequest, @Query('bookId') bookId?: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listPlans(actor, bookId);
  }

  @Post('budget/plans')
  @HttpCode(200)
  @Roles(PLAN, OPS)
  async createPlan(@NestRequest() req: ExRequest, @Body() body: PlanDto) {
    const actor = await this.actors.resolve(req, body.bookId);
    return this.svc.createPlan(actor, body);
  }

  @Get('budget/plans/:planId')
  @Roles(READ, OPS)
  async plan(@NestRequest() req: ExRequest, @Param('planId', ParseUUIDPipe) planId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.getPlan(actor, planId);
  }

  @Get('budget/plans/:planId/versions')
  @Roles(READ, OPS)
  async versions(@NestRequest() req: ExRequest, @Param('planId', ParseUUIDPipe) planId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.listVersions(actor, planId);
  }

  @Post('budget/plans/:planId/versions')
  @HttpCode(200)
  @Roles(PLAN, OPS)
  async createVersion(
    @NestRequest() req: ExRequest,
    @Param('planId', ParseUUIDPipe) planId: string,
    @Body() body: VersionDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.createVersion(actor, planId, body);
  }

  @Get('budget/versions/:versionId/lines')
  @Roles(READ, OPS)
  async lines(@NestRequest() req: ExRequest, @Param('versionId', ParseUUIDPipe) versionId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.listLines(actor, versionId);
  }

  @Post('budget/versions/:versionId/validate')
  @HttpCode(200)
  @Roles(PLAN, OPS)
  async validateVersion(@NestRequest() req: ExRequest, @Param('versionId', ParseUUIDPipe) versionId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.validateVersion(actor, versionId);
  }

  @Post('budget/versions/:versionId/approve')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async approveVersion(
    @NestRequest() req: ExRequest,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.approveVersion(actor, versionId, body.reason ?? null);
  }

  @Post('budget/versions/:versionId/publish')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async publishVersion(@NestRequest() req: ExRequest, @Param('versionId', ParseUUIDPipe) versionId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.publishVersion(actor, versionId);
  }

  // --------------------------------------------------------- control policy

  @Get('budget/policies')
  @Roles(READ, OPS)
  async policies(@NestRequest() req: ExRequest, @Query('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listPolicies(actor, bookId);
  }

  @Post('budget/policies')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async createPolicy(
    @NestRequest() req: ExRequest,
    @Query('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: PolicyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.createPolicy(actor, { bookId, ...body });
  }

  @Post('budget/policies/:policyId/validate')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async validatePolicy(@NestRequest() req: ExRequest, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.validatePolicy(actor, policyId);
  }

  @Post('budget/policies/:policyId/approve')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async approvePolicy(
    @NestRequest() req: ExRequest,
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.approvePolicy(actor, policyId, body.reason ?? null);
  }

  @Post('budget/policies/:policyId/publish')
  @HttpCode(200)
  @Roles(POLICY, OPS)
  async publishPolicy(@NestRequest() req: ExRequest, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.publishPolicy(actor, policyId);
  }

  // ------------------------------------------------------------ commitments

  @Get('budget/commitments')
  @Roles(READ, OPS)
  async commitments(
    @NestRequest() req: ExRequest,
    @Query('bookId') bookId?: string,
    @Query('sourceType') sourceType?: string,
    @Query('sourceDocumentId') sourceDocumentId?: string,
    @Query('status') status?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listCommitments(actor, { bookId, sourceType, sourceDocumentId, status });
  }

  @Get('budget/commitments/:commitmentId')
  @Roles(READ, OPS)
  async commitment(@NestRequest() req: ExRequest, @Param('commitmentId', ParseUUIDPipe) commitmentId: string) {
    const actor = await this.actors.resolve(req);
    return this.svc.getCommitment(actor, commitmentId);
  }

  @Post('budget/commitments/reserve')
  @HttpCode(200)
  @Roles(RESERVE, OPS)
  async reserve(@NestRequest() req: ExRequest, @Body() body: ReserveDto) {
    const actor = await this.actors.resolve(req, body.bookId);
    return this.svc.reserve(actor, body);
  }

  @Post('budget/commitments/:commitmentId/release')
  @HttpCode(200)
  @Roles(RELEASE, OPS)
  async release(
    @NestRequest() req: ExRequest,
    @Param('commitmentId', ParseUUIDPipe) commitmentId: string,
    @Body() body: ReleaseDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.release(actor, commitmentId, body.note ?? null);
  }

  // ------------------------------------------------------------- exceptions

  @Get('budget/exceptions')
  @Roles(READ, OPS)
  async exceptions(@NestRequest() req: ExRequest, @Query('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.listExceptions(actor, bookId);
  }

  @Post('budget/exceptions')
  @HttpCode(200)
  @Roles(EXC_REQ, OPS)
  async requestException(@NestRequest() req: ExRequest, @Body() body: ExceptionDto) {
    const actor = await this.actors.resolve(req, body.bookId);
    return this.svc.requestException(actor, body);
  }

  @Post('budget/exceptions/:exceptionId/approve')
  @HttpCode(200)
  @Roles(EXC_APP, OPS)
  async approveException(
    @NestRequest() req: ExRequest,
    @Param('exceptionId', ParseUUIDPipe) exceptionId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.approveException(actor, exceptionId, body.reason ?? null);
  }

  // -------------------------------------------------------------- transfers

  @Post('budget/transfers')
  @HttpCode(200)
  @Roles(TRANSFER, OPS)
  async createTransfer(@NestRequest() req: ExRequest, @Body() body: TransferDto) {
    const actor = await this.actors.resolve(req);
    return this.svc.createTransfer(actor, body);
  }

  @Post('budget/transfers/:transferId/approve')
  @HttpCode(200)
  @Roles(TRANSFER, OPS)
  async approveTransfer(
    @NestRequest() req: ExRequest,
    @Param('transferId', ParseUUIDPipe) transferId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req);
    return this.svc.approveTransfer(actor, transferId, body.reason ?? null);
  }

  // --------------------------------------------------------------- reports

  @Get('budget/report/vs-actual')
  @Roles(READ, OPS)
  async budgetVsActual(
    @NestRequest() req: ExRequest,
    @Query('bookId', ParseUUIDPipe) bookId: string,
    @Query('planId', ParseUUIDPipe) planId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.svc.budgetVsActual(actor, bookId, planId);
  }
}
