/**
 * PHASE 8B — THE INVENTORY VALUATION HTTP SURFACE (`FL-034`). Thin controller
 * only: every route resolves the actor through `AccountingRequestActorResolver`
 * and delegates to `AccountingInventoryService`. No valuation logic, no SQL,
 * no ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.inventoryval.*`, seeded by migration
 * 20261122130000; every route also requires `financial.ledger.operations`):
 *   read            → policies/layers/balances/runs/GRNI/reconcile lists
 *   post            → receipts, issues, write-offs, GRNI clearing
 *   policy.manage   → create + validate policies
 *   policy.approve  → approve + publish policies (SoD inside the service)
 *   run.calculate   → create/calculate/validate runs
 *   run.approve     → approve runs
 *   run.execute     → post runs (reconciliation journal)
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
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingInventoryService } from '../posting/accounting-inventory.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^\d+(\.\d{1,4})?$/;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class CreatePolicyDto {
  @IsIn(['FIFO', 'WEIGHTED_AVERAGE']) method!: 'FIFO' | 'WEIGHTED_AVERAGE';
  @Matches(DAY) effectiveFrom!: string;
  @IsOptional() @Matches(DAY) effectiveTo?: string;
  @IsUUID() inventoryAccountId!: string;
  @IsUUID() grniAccountId!: string;
  @IsUUID() cogsAccountId!: string;
  @IsUUID() writeOffAccountId!: string;
  @IsOptional() @IsUUID() purchaseVarianceAccountId?: string;
  @IsOptional() @IsUUID() supplierClaimAccountId?: string;
  @IsOptional() @IsString() @MaxLength(500) changeReason?: string;
}

class ReceiptDto {
  @IsUUID() movementId!: string;
  @IsUUID() itemId!: string;
  @IsUUID() warehouseId!: string;
  @Matches(AMOUNT) quantity!: string;
  @Matches(AMOUNT) unitCost!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsString() @MaxLength(64) sourceType?: string;
  @IsOptional() @IsString() @MaxLength(64) sourceId?: string;
  @IsOptional() @IsUUID() receiptLineId?: string;
  @IsOptional() @IsUUID() purchaseLineId?: string;
  @IsOptional() @IsUUID() purchaseDocumentId?: string;
}

class IssueDto {
  @IsUUID() movementId!: string;
  @IsUUID() itemId!: string;
  @IsUUID() warehouseId!: string;
  @Matches(AMOUNT) quantity!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsString() @MaxLength(64) sourceType?: string;
  @IsOptional() @IsString() @MaxLength(64) sourceId?: string;
  @IsOptional() @IsIn(['COGS', 'WRITE_OFF']) expense?: 'COGS' | 'WRITE_OFF';
}

class CreateRunDto {
  @IsUUID() periodId!: string;
  @Matches(DAY) businessDate!: string;
}

class GrniClearDto {
  @IsUUID() apInvoiceId!: string;
  @IsUUID() apInvoiceLineId!: string;
  @Matches(AMOUNT) invoiceAmount!: string;
}

class GrniMatchDto {
  @IsUUID() apInvoiceId!: string;
  @IsUUID() apInvoiceLineId!: string;
  @Matches(AMOUNT) quantity!: string;
  @Matches(AMOUNT) invoiceAmount!: string;
}

class ReasonDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ApCreditNoteDto {
  @IsOptional() @IsUUID() purchaseReturnId?: string;
  @IsOptional() @IsUUID() returnMovementId?: string;
  @IsUUID() apInvoiceId!: string;
  @IsUUID() apInvoiceLineId!: string;
  @Matches(AMOUNT) amount!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsString() @MaxLength(128) supplierRef?: string;
}

@Controller('accounting/gl/books/:bookId/inventory')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingInventoryController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly inv: AccountingInventoryService
  ) {}

  /* ---------------------------------------------------------- policies */

  @Post('policies')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POLICY_MANAGE, OPS)
  async createPolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: CreatePolicyDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.createPolicy(actor, bookId, body);
  }

  @Get('policies')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async policies(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listPolicies(actor, bookId);
  }

  @Post('policies/:policyId/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POLICY_MANAGE, OPS)
  async validatePolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.validatePolicy(actor, bookId, policyId);
  }

  @Post('policies/:policyId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POLICY_APPROVE, OPS)
  async approvePolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string, @Body() body: ReasonDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.approvePolicy(actor, bookId, policyId, body.reason ?? null);
  }

  @Post('policies/:policyId/publish')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POLICY_APPROVE, OPS)
  async publishPolicy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('policyId', ParseUUIDPipe) policyId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.publishPolicy(actor, bookId, policyId);
  }

  /* --------------------------------------------------- receipts + issues */

  @Post('receipts')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async postReceipt(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: ReceiptDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.postReceipt(actor, bookId, body);
  }

  @Post('issues')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async postIssue(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: IssueDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.postIssue(actor, bookId, body);
  }

  @Get('layers')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async layers(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Query('itemId') itemId?: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listLayers(actor, bookId, itemId);
  }

  @Get('balances')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async balances(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listBalances(actor, bookId);
  }

  /* ------------------------------------------------------------------ GRNI */

  @Get('grni')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async grni(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Query('status') status?: string, @Query('purchaseLineId') purchaseLineId?: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listGrni(actor, bookId, status, purchaseLineId);
  }

  @Get('grni/:grniId/matches')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async grniMatches(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('grniId', ParseUUIDPipe) grniId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listGrniMatches(actor, bookId, grniId);
  }

  @Post('grni/:grniId/match')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async matchGrni(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('grniId', ParseUUIDPipe) grniId: string, @Body() body: GrniMatchDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.matchGrni(actor, bookId, grniId, body);
  }

  @Post('grni/:grniId/clear')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async clearGrni(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('grniId', ParseUUIDPipe) grniId: string, @Body() body: GrniClearDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.clearGrni(actor, bookId, grniId, body);
  }

  /* ---------------------------------------------------- purchase returns */

  @Get('purchase-returns')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async purchaseReturns(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('grniAccrualId') grniAccrualId?: string,
    @Query('apInvoiceId') apInvoiceId?: string,
    @Query('status') status?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listPurchaseReturns(actor, bookId, { grniAccrualId, apInvoiceId, status });
  }

  @Post('purchase-returns/credit-notes')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async registerApCreditNote(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: ApCreditNoteDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.registerApCreditNote(actor, bookId, body);
  }

  /* ------------------------------------------------------------------ runs */

  @Post('runs')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_RUN_CALCULATE, OPS)
  async createRun(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() body: CreateRunDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.createRun(actor, bookId, body);
  }

  @Get('runs')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async runs(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.listRuns(actor, bookId);
  }

  @Get('runs/:runId')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async run(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.getRun(actor, bookId, runId);
  }

  @Post('runs/:runId/calculate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_RUN_CALCULATE, OPS)
  async calculate(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.calculateRun(actor, bookId, runId);
  }

  @Post('runs/:runId/validate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_RUN_CALCULATE, OPS)
  async validate(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.validateRun(actor, bookId, runId);
  }

  @Post('runs/:runId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_RUN_APPROVE, OPS)
  async approve(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('runId', ParseUUIDPipe) runId: string, @Body() body: ReasonDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.approveRun(actor, bookId, runId, body.reason ?? null);
  }

  @Post('runs/:runId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_RUN_EXECUTE, OPS)
  async post(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('runId', ParseUUIDPipe) runId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.postRun(actor, bookId, runId);
  }

  @Get('reconcile')
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_READ, OPS)
  async reconcile(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.inv.reconcile(actor, bookId);
  }
}
