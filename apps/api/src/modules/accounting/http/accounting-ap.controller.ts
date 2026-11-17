/**
 * WP-05 STEP B — THE AP HTTP SURFACE (`FL-024`). Thin controllers only: each route
 * resolves the actor through `AccountingRequestActorResolver` and delegates to
 * `AccountingPartyService` / `AccountingApService` / `AccountingApQueryService`. No
 * accounting logic, no SQL, no ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.party.*` / `financial.ap.*`, seeded by migration
 * 20261116120100; every route also requires `financial.ledger.operations`, the
 * book-scope admission the resolver enforces):
 *   party.read / ap.read        → lists, detail, balances, aging, statement
 *   party.manage                → party create/deactivate
 *   ap.manage                   → invoice draft/submit/void + invoice posting
 *   ap.approve                  → invoice/payment approval (SoD-01 inside the service)
 *   ap.payment.execute          → payment draft/submit/void + posting (SOD-05)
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
  Put,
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
import { AccountingPartyService } from '../posting/accounting-party.service';
import { AccountingApService } from '../posting/accounting-ap.service';
import { AccountingApQueryService } from '../posting/accounting-ap-query.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^-?\d+(\.\d{1,4})?$/;
const PARTY_KINDS = ['CUSTOMER', 'SUPPLIER', 'OTHER'];
const PAYMENT_METHODS = ['CASH', 'TRANSFER', 'CHEQUE', 'CARD'];

/* ----------------------------------- DTOs ----------------------------------- */

class DimensionDto {
  @IsUUID() levelIdentityId!: string;
  @IsUUID() valueId!: string;
  @IsInt() @Min(1) levelOrdinal!: number;
}

class CreatePartyDto {
  @IsIn(PARTY_KINDS) kind!: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsUUID() controlAccountIdentityId!: string;
  @IsOptional() @IsString() @MaxLength(100) sourceType?: string;
  @IsOptional() @IsString() @MaxLength(200) sourceId?: string;
  @IsOptional() @IsString() @MaxLength(10) currencyCode?: string;
  @IsOptional() @IsString() @MaxLength(200) paymentTerms?: string;
  @IsOptional() @Matches(AMOUNT) creditLimit?: string;
}

class InvoiceLineDto {
  @IsUUID() accountIdentityId!: string;
  @IsOptional() @IsUUID() purchaseLineId?: string;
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
  @IsOptional() @IsString() @MaxLength(100) supplierRef?: string;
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

class CreatePaymentDto {
  @IsUUID() partyId!: string;
  @IsIn(PAYMENT_METHODS) method!: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
  @Matches(DAY) businessDate!: string;
  @Matches(AMOUNT) amount!: string;
  @IsString() @MinLength(3) @MaxLength(10) currencyCode!: string;
  @IsUUID() counterAccountIdentityId!: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AllocationDto)
  allocations?: AllocationDto[];
}

class ApplyPaymentAllocationDto {
  @IsUUID() invoiceId!: string;
  @Matches(AMOUNT) amount!: string;
}

class ApproveDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

class ListQueryDto {
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsIn(PARTY_KINDS) kind?: 'CUSTOMER' | 'SUPPLIER' | 'OTHER';
  @IsOptional() @Matches(DAY) asOf?: string;
}

/* --------------------------------- Parties ---------------------------------- */

@Controller('accounting/gl/books/:bookId/ap/parties')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingApPartyController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly parties: AccountingPartyService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_PARTY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.parties.list(actor, bookId, q.kind) };
  }

  @Get(':partyId')
  @Roles(Permissions.FINANCIAL_PARTY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { party: await this.parties.get(actor, bookId, partyId) };
  }

  @Post()
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_PARTY_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreatePartyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { partyId: await this.parties.create(actor, bookId, body) };
  }

  @Post(':partyId/deactivate')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_PARTY_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async deactivate(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.parties.deactivate(actor, bookId, partyId);
    return { deactivated: true };
  }
}

/* --------------------------------- Invoices --------------------------------- */

@Controller('accounting/gl/books/:bookId/ap/invoices')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingApInvoiceController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly ap: AccountingApService,
    private readonly query: AccountingApQueryService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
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
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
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
  @Roles(Permissions.FINANCIAL_AP_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreateInvoiceDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { invoiceId: await this.ap.createInvoice(actor, bookId, body) };
  }

  @Post(':invoiceId/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submit(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.submitInvoice(actor, bookId, invoiceId);
    return { submitted: true };
  }

  @Post(':invoiceId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: ApproveDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.approveInvoice(actor, bookId, invoiceId, body.reason ?? null);
    return { approved: true };
  }

  @Post(':invoiceId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.postInvoice(actor, bookId, invoiceId);
    return { posted: true };
  }

  @Post(':invoiceId/void')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async void(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.voidInvoice(actor, bookId, invoiceId);
    return { voided: true };
  }
}

/* --------------------------------- Payments --------------------------------- */

@Controller('accounting/gl/books/:bookId/ap/payments')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingApPaymentController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly ap: AccountingApService,
    private readonly query: AccountingApQueryService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listPayments(actor, bookId, { partyId: q.partyId, status: q.status }) };
  }

  @Get(':paymentId')
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { payment: await this.query.getPayment(actor, bookId, paymentId) };
  }

  @Post()
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_AP_PAYMENT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async create(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreatePaymentDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { paymentId: await this.ap.createPayment(actor, bookId, body) };
  }

  @Post(':paymentId/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_PAYMENT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submit(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.submitPayment(actor, bookId, paymentId);
    return { submitted: true };
  }

  @Post(':paymentId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() body: ApproveDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.approvePayment(actor, bookId, paymentId, body.reason ?? null);
    return { approved: true };
  }

  @Post(':paymentId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_PAYMENT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.postPayment(actor, bookId, paymentId);
    return { posted: true };
  }

  /**
   * WP-05 STEP C (`FL-027`) — surrender part of a POSTED payment's unallocated
   * remainder to a posted invoice of the same supplier. Subledger-only; no
   * journal row. Closes the Step-B supplier-advance gap symmetric to `AC-AR-02`.
   */
  @Post(':paymentId/allocations')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_AP_PAYMENT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async applyAllocation(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() body: ApplyPaymentAllocationDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.applyPaymentAllocation(actor, bookId, paymentId, body.invoiceId, body.amount);
    return { allocated: true };
  }

  @Post(':paymentId/void')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_AP_PAYMENT_EXECUTE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async void(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    await this.ap.voidPayment(actor, bookId, paymentId);
    return { voided: true };
  }
}

/* ------------------------------ Balances / aging ----------------------------- */

@Controller('accounting/gl/books/:bookId/ap')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingApReportController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly query: AccountingApQueryService,
    private readonly ap: AccountingApService
  ) {}

  @Get('parties/:partyId/balance')
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async balance(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.partyBalance(actor, bookId, partyId);
  }

  @Get('parties/:partyId/statement')
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async statement(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('partyId', ParseUUIDPipe) partyId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.statement(actor, bookId, partyId) };
  }

  /** WP-05 STEP C — the explicit unapplied-payment / supplier-advance list. */
  @Get('unapplied')
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async unapplied(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listUnappliedPayments(actor, bookId, { partyId: q.partyId }) };
  }

  @Get('aging')
  @Roles(Permissions.FINANCIAL_AP_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async aging(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: ListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { buckets: await this.query.aging(actor, bookId, { partyId: q.partyId, asOf: q.asOf }) };
  }

  /** `FL-025` recovery surface — finalize APPROVED docs whose key already posted. */
  @Post('reconcile')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reconcile(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.ap.reconcilePostingStates(actor, bookId);
  }
}
