/**
 * WP-05 STEP C — THE AR HTTP SURFACE (`FL-027`). Thin controllers only: each route
 * resolves the actor through `AccountingRequestActorResolver` and delegates to
 * `AccountingArService` / `AccountingArQueryService`. No accounting logic, no SQL,
 * no ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.ar.*`, seeded by migration 20261116140100; every route
 * also requires `financial.ledger.operations`, the book-scope admission):
 *   ar.read                    → lists, detail, balances, aging, statement, unapplied
 *   ar.manage                  → invoice draft/submit/void + invoice posting
 *   ar.approve                 → invoice/receipt approval (SoD-01 inside the service)
 *   ar.receipt.execute         → receipt draft/submit/void/post + apply allocation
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
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingArService } from '../posting/accounting-ar.service';
import { AccountingArQueryService } from '../posting/accounting-ar-query.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^-?\d+(\.\d{1,4})?$/;
const RECEIPT_METHODS = ['CASH', 'TRANSFER', 'CHEQUE', 'CARD'];

/* ----------------------------------- DTOs ----------------------------------- */

class DimensionDto {
  @IsUUID() levelIdentityId!: string;
  @IsUUID() valueId!: string;
  @IsInt() @Min(1) levelOrdinal!: number;
}

class InvoiceLineDto {
  @IsUUID() accountIdentityId!: string;
  @Matches(AMOUNT) amount!: string;
  @IsOptional() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @Matches(AMOUNT) quantity?: string;
  @IsOptional() @Matches(AMOUNT) unitPrice?: string;
  @IsOptional() @IsString() @MaxLength(50) taxCode?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => DimensionDto)
  dimensions?: DimensionDto[];
}

class CreateInvoiceDto {
  @IsUUID() partyId!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) invoiceNumber!: string;
  @IsOptional() @IsString() @MaxLength(100) customerRef?: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @Matches(DAY) dueDate?: string;
  @IsString() @MinLength(3) @MaxLength(10) currencyCode!: string;
  @IsOptional() @IsBoolean() pricesIncludeTax?: boolean;
  @IsArray() @ValidateNested({ each: true }) @Type(() => InvoiceLineDto)
  lines!: InvoiceLineDto[];
}

class AllocationDto {
  @IsUUID() invoiceId!: string;
  @Matches(AMOUNT) amount!: string;
}

class CreateReceiptDto {
  @IsUUID() partyId!: string;
  @IsIn(RECEIPT_METHODS) method!: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
  @Matches(DAY) businessDate!: string;
  @Matches(AMOUNT) amount!: string;
  @IsString() @MinLength(3) @MaxLength(10) currencyCode!: string;
  @IsUUID() counterAccountIdentityId!: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AllocationDto)
  allocations?: AllocationDto[];
}

class ApplyAllocationDto {
  @IsUUID() invoiceId!: string;
  @Matches(AMOUNT) amount!: string;
}

class ApproveDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ListQueryDto {
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @Matches(DAY) asOf?: string;
}

/* --------------------------------- Invoices --------------------------------- */

@Controller('accounting/gl/books/:bookId/ar/invoices')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingArInvoiceController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly ar: AccountingArService,
    private readonly query: AccountingArQueryService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      items: await this.query.listInvoices(actor, bookId, {
        partyId: q.partyId,
        status: q.status,
      }),
    };
  }

  @Get(':invoiceId')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { invoice: await this.query.getInvoice(actor, bookId, invoiceId) };
  }

  @Post()
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_AR_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreateInvoiceDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { invoiceId: await this.ar.createInvoice(actor, bookId, body) };
  }

  @Post(':invoiceId/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submit(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.submitInvoice(actor, bookId, invoiceId);
    return { submitted: true };
  }

  @Post(':invoiceId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: ApproveDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.approveInvoice(actor, bookId, invoiceId, body.reason ?? null);
    return { approved: true };
  }

  @Post(':invoiceId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.postInvoice(actor, bookId, invoiceId);
    return { posted: true };
  }

  @Post(':invoiceId/void')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async void(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.voidInvoice(actor, bookId, invoiceId);
    return { voided: true };
  }
}

/* --------------------------------- Receipts --------------------------------- */

@Controller('accounting/gl/books/:bookId/ar/receipts')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingArReceiptController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly ar: AccountingArService,
    private readonly query: AccountingArQueryService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listReceipts(actor, bookId, { partyId: q.partyId, status: q.status }) };
  }

  @Get(':receiptId')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { receipt: await this.query.getReceipt(actor, bookId, receiptId) };
  }

  @Post()
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_AR_RECEIPT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreateReceiptDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { receiptId: await this.ar.createReceipt(actor, bookId, body) };
  }

  @Post(':receiptId/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_RECEIPT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submit(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.submitReceipt(actor, bookId, receiptId);
    return { submitted: true };
  }

  @Post(':receiptId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Body() body: ApproveDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.approveReceipt(actor, bookId, receiptId, body.reason ?? null);
    return { approved: true };
  }

  @Post(':receiptId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_RECEIPT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.postReceipt(actor, bookId, receiptId);
    return { posted: true };
  }

  /**
   * `AC-AR-02` — surrender part of a POSTED receipt's unapplied remainder to a
   * posted invoice of the same customer. Subledger-only; no journal row.
   */
  @Post(':receiptId/allocations')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_AR_RECEIPT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async applyAllocation(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string,
    @Body() body: ApplyAllocationDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.applyReceiptAllocation(actor, bookId, receiptId, body.invoiceId, body.amount);
    return { allocated: true };
  }

  @Post(':receiptId/void')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AR_RECEIPT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async void(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('receiptId', ParseUUIDPipe) receiptId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ar.voidReceipt(actor, bookId, receiptId);
    return { voided: true };
  }
}

/* ------------------------------ Balances / aging ----------------------------- */

@Controller('accounting/gl/books/:bookId/ar')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingArReportController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly query: AccountingArQueryService,
    private readonly ar: AccountingArService
  ) {}

  @Get('parties/:partyId/balance')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async balance(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.partyBalance(actor, bookId, partyId);
  }

  @Get('parties/:partyId/statement')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async statement(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.statement(actor, bookId, partyId) };
  }

  /** `AC-AR-04` — subledger-to-GL reconciliation for one customer. */
  @Get('parties/:partyId/reconcile')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reconcileParty(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.reconcileParty(actor, bookId, partyId);
  }

  /** `AC-AR-02` — the explicit unapplied-receipt / customer-advance list. */
  @Get('unapplied')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async unapplied(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listUnappliedReceipts(actor, bookId, { partyId: q.partyId }) };
  }

  @Get('aging')
  @Roles(Permissions.FINANCIAL_AR_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async aging(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { buckets: await this.query.aging(actor, bookId, { partyId: q.partyId, asOf: q.asOf }) };
  }

  /** `FL-028` recovery surface — finalize APPROVED docs whose key already posted. */
  @Post('reconcile')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reconcile(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.ar.reconcilePostingStates(actor, bookId);
  }
}
