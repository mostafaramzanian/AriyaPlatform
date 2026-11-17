/**
 * PHASE 8B — LANDED COST HTTP SURFACE (AC-COST-01). Thin controller only:
 * every route resolves the actor through `AccountingRequestActorResolver`
 * and delegates to `AccountingLandedCostService`. No allocation logic, no
 * SQL, no ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.landedcost.*`, seeded by migration
 * 20261127130000; every book-scoped route also requires
 * `financial.ledger.operations` via the actor resolver's book scope):
 *   read      → categories/policies/documents/allocations/reconcile lists
 *   manage    → categories, draft policies, document creation + submit
 *   validate  → policy validate, document validate + preview
 *   approve   → policy approve/publish, document approve (SoD inside)
 *   post      → document post (the financial effect)
 *   reconcile → clearing reconciliation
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
  ArrayMinSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingLandedCostService } from '../posting/accounting-landed-cost.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^\d+(\.\d{1,4})?$/;
const BASIS = /^\d+(\.\d{1,6})?$/;
const METHODS = ['QUANTITY', 'WEIGHT', 'VOLUME', 'PURCHASE_VALUE', 'DIRECT_ALLOCATION'] as const;
const READ = Permissions.FINANCIAL_LANDEDCOST_READ;
const MANAGE = Permissions.FINANCIAL_LANDEDCOST_MANAGE;
const VALIDATE = Permissions.FINANCIAL_LANDEDCOST_VALIDATE;
const APPROVE = Permissions.FINANCIAL_LANDEDCOST_APPROVE;
const POST = Permissions.FINANCIAL_LANDEDCOST_POST;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class CategoryDto {
  @IsString() @MaxLength(40) @IsNotEmpty() code!: string;
  @IsString() @MaxLength(200) @IsNotEmpty() title!: string;
  @IsBoolean() capitalizable!: boolean;
  @IsIn(METHODS) defaultMethod!: (typeof METHODS)[number];
  @IsOptional() @IsUUID() expenseAccountId?: string;
  @IsOptional() @IsIn(['NONE', 'RECOVERABLE', 'NON_RECOVERABLE'])
  taxTreatment?: 'NONE' | 'RECOVERABLE' | 'NON_RECOVERABLE';
}

class PolicyDto {
  @IsUUID() clearingAccountId!: string;
  @IsOptional() @IsUUID() cogsAdjustmentAccountId?: string;
  @Matches(DAY) effectiveFrom!: string;
  @IsOptional() @Matches(DAY) effectiveTo?: string;
  @IsOptional() @IsString() @MaxLength(500) changeReason?: string;
}

class LineDto {
  @IsUUID() categoryId!: string;
  @Matches(AMOUNT) amount!: string;
  @IsOptional() @IsIn(METHODS) method?: (typeof METHODS)[number];
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsUUID() expenseAccountId?: string;
}

class ReceiptTargetDto {
  @IsUUID() receiptMovementId!: string;
  @IsOptional() @Matches(BASIS) basisValue?: string;
}

class DocumentDto {
  @IsString() @MaxLength(60) @IsNotEmpty() documentNumber!: string;
  @IsOptional() @IsString() @MaxLength(128) supplierRef?: string;
  @IsOptional() @IsUUID() apInvoiceId?: string;
  @IsOptional() @IsUUID() apInvoiceLineId?: string;
  @IsOptional() @IsUUID() purchaseDocumentId?: string;
  @Matches(DAY) businessDate!: string;
  @IsString() @MaxLength(8) @IsNotEmpty() currencyCode!: string;
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => LineDto)
  lines!: LineDto[];
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => ReceiptTargetDto)
  receipts!: ReceiptTargetDto[];
}

class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

@Controller('accounting')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingLandedCostController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly lc: AccountingLandedCostService
  ) {}

  /* --------------------------------------------------------- categories */

  @Get('landed-cost/categories')
  @Roles(READ, OPS)
  async categories(@NestRequest() req: ExRequest) {
    const actor = await this.actors.resolve(req);
    return this.lc.listCategories(actor);
  }

  @Post('landed-cost/categories')
  @HttpCode(200)
  @Roles(MANAGE, OPS)
  async createCategory(@NestRequest() req: ExRequest, @Body() body: CategoryDto) {
    const actor = await this.actors.resolve(req);
    return this.lc.createCategory(actor, body);
  }

  /* ----------------------------------------------------------- policies */

  @Get('gl/books/:bookId/landed-cost/policies')
  @Roles(READ, OPS)
  async policies(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.listPolicies(actor, bookId);
  }

  @Post('gl/books/:bookId/landed-cost/policies')
  @HttpCode(200)
  @Roles(MANAGE, OPS)
  async createPolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: PolicyDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.createPolicy(actor, bookId, body);
  }

  @Post('gl/books/:bookId/landed-cost/policies/:policyId/validate')
  @HttpCode(200)
  @Roles(VALIDATE, MANAGE, OPS)
  async validatePolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.validatePolicy(actor, bookId, policyId);
  }

  @Post('gl/books/:bookId/landed-cost/policies/:policyId/approve')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async approvePolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string, @Body() body: ReasonDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.approvePolicy(actor, bookId, policyId, body.reason ?? null);
  }

  @Post('gl/books/:bookId/landed-cost/policies/:policyId/publish')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async publishPolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.publishPolicy(actor, bookId, policyId);
  }

  /* ---------------------------------------------------------- documents */

  @Get('gl/books/:bookId/landed-cost/documents')
  @Roles(READ, OPS)
  async documents(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Query('status') status?: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.listDocuments(actor, bookId, status);
  }

  @Post('gl/books/:bookId/landed-cost/documents')
  @HttpCode(200)
  @Roles(MANAGE, OPS)
  async createDocument(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: DocumentDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.createDocument(actor, bookId, body);
  }

  @Get('gl/books/:bookId/landed-cost/documents/:id')
  @Roles(READ, OPS)
  async document(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.getDocument(actor, bookId, id);
  }

  @Post('gl/books/:bookId/landed-cost/documents/:id/preview')
  @HttpCode(200)
  @Roles(READ, VALIDATE, OPS)
  async preview(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.previewDocument(actor, bookId, id);
  }

  @Post('gl/books/:bookId/landed-cost/documents/:id/submit')
  @HttpCode(200)
  @Roles(MANAGE, OPS)
  async submit(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.submitDocument(actor, bookId, id);
  }

  @Post('gl/books/:bookId/landed-cost/documents/:id/validate')
  @HttpCode(200)
  @Roles(VALIDATE, OPS)
  async validate(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.validateDocument(actor, bookId, id);
  }

  @Post('gl/books/:bookId/landed-cost/documents/:id/approve')
  @HttpCode(200)
  @Roles(APPROVE, OPS)
  async approve(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.approveDocument(actor, bookId, id, body.reason ?? null);
  }

  @Post('gl/books/:bookId/landed-cost/documents/:id/post')
  @HttpCode(200)
  @Roles(POST, OPS)
  async post(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.postDocument(actor, bookId, id);
  }

  /* ---------------------------------------------------------- reconcile */

  @Get('gl/books/:bookId/landed-cost/reconcile')
  @Roles(READ, Permissions.FINANCIAL_LANDEDCOST_RECONCILE, OPS)
  async reconcile(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.lc.reconcile(actor, bookId);
  }
}
