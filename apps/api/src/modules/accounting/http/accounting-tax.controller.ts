/**
 * PHASE 7A — THE TAX HTTP SURFACE (`FL-032`). Thin controller only: every route
 * resolves the actor through `AccountingRequestActorResolver` and delegates to
 * `AccountingTaxService`. No tax logic, no SQL, no ledger write exists in this
 * file.
 *
 * PERMISSION MAP (`financial.tax.*`, seeded by migration 20261120110000; every
 * route also requires `financial.ledger.operations`, the book-scope admission
 * the resolver enforces):
 *   tax.read     → policy list/detail
 *   tax.manage   → create, validate, publish, archive
 *   tax.approve  → approval (SoD: creator ≠ approver, inside the service)
 *   tax.report   → input/output/net tax report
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
  IsArray,
  IsBoolean,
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
import { AccountingTaxService } from '../posting/accounting-tax.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d+(\.\d{1,6})?$/;
const TAX_SIDES = ['INPUT', 'OUTPUT', 'BOTH'];
const TAX_KINDS = ['STANDARD', 'REDUCED', 'ZERO_RATED', 'EXEMPT', 'OUTSIDE_SCOPE', 'WITHHOLDING'];

class TaxCodeDto {
  @IsString() @IsNotEmpty() @MaxLength(50) code!: string;
  @IsOptional() @IsString() @MaxLength(200) title?: string;
  @IsIn(TAX_SIDES) side!: 'INPUT' | 'OUTPUT' | 'BOTH';
  @IsIn(TAX_KINDS)
  kind!: 'STANDARD' | 'REDUCED' | 'ZERO_RATED' | 'EXEMPT' | 'OUTSIDE_SCOPE' | 'WITHHOLDING';
  @Matches(RATE) rate!: string;
  @IsOptional() @IsBoolean() recoverable?: boolean;
  @IsOptional() @IsUUID() accountIdentityId?: string;
  @IsOptional() @IsUUID() withholdingAccountId?: string;
  @IsString() @IsNotEmpty() @MaxLength(50) reportingClass!: string;
}

class CreateTaxPolicyDto {
  @Matches(DAY) effectiveFrom!: string;
  @IsOptional() @Matches(DAY) effectiveTo?: string;
  @IsOptional() @IsString() @MaxLength(100) jurisdiction?: string;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => TaxCodeDto)
  codes!: TaxCodeDto[];
}

class ApproveTaxPolicyDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

@Controller('accounting/gl/books/:bookId/tax')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingTaxController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly tax: AccountingTaxService
  ) {}

  @Get('policies')
  @Roles(Permissions.FINANCIAL_TAX_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { policies: await this.tax.listPolicies(actor, bookId) };
  }

  @Post('policies')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TAX_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreateTaxPolicyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    const policy = await this.tax.createPolicy(actor, bookId, body);
    return { policyId: policy.id };
  }

  @Get('policies/:policyId')
  @Roles(Permissions.FINANCIAL_TAX_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { policy: await this.tax.getPolicy(actor, bookId, policyId) };
  }

  @Post('policies/:policyId/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TAX_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async validate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.tax.validatePolicy(actor, bookId, policyId);
    return { validated: true };
  }

  @Post('policies/:policyId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TAX_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Body() body: ApproveTaxPolicyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.tax.approvePolicy(actor, bookId, policyId, body.reason ?? null);
    return { approved: true };
  }

  @Post('policies/:policyId/publish')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TAX_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async publish(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.tax.publishPolicy(actor, bookId, policyId);
    return { published: true };
  }

  @Post('policies/:policyId/archive')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TAX_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async archive(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('policyId', ParseUUIDPipe) policyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.tax.archivePolicy(actor, bookId, policyId);
    return { archived: true };
  }

  @Get('report')
  @Roles(Permissions.FINANCIAL_TAX_REPORT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async report(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('from') from: string,
    @Query('to') to: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { report: await this.tax.report(actor, bookId, { from, to }) };
  }
}
