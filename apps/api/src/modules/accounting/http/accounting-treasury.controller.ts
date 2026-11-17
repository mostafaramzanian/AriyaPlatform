/**
 * PHASE 6 — THE TREASURY HTTP SURFACE. Thin controllers only: every route resolves
 * the actor through `AccountingRequestActorResolver` (tenant + book scope,
 * server-side) and delegates to the treasury services. No posting, no SQL here.
 *
 * PERMISSION MAP (`financial.treasury.*`, seeded 20261119130000; book-scope
 * admission is enforced by the actor resolver, and each route's grant stands on
 * its own under the guard's any-of rule exactly as the AP/AR surface does):
 *   treasury.read            → every GET
 *   treasury.account.manage  → account create + status
 *   payment.manage/approve/execute, receipt.*, transfer.*  → lifecycle triplet
 *   check.manage             → register + transitions
 *   statement.import         → CSV import
 *   reconcile.manage         → create/match/classify/reject/submit
 *   reconcile.approve        → independent sign-off
 *   petty.manage / petty.approve → fund & voucher lifecycle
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
import { AccountingTreasuryService } from '../posting/accounting-treasury.service';
import { AccountingTreasuryBankService } from '../posting/accounting-treasury-bank.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^-?\d+(\.\d{1,4})?$/;
const METHODS = ['CASH', 'TRANSFER', 'CHEQUE', 'CARD'];

class CreateAccountDto {
  @IsIn(['CASH', 'BANK']) kind!: 'CASH' | 'BANK';
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(10) currency!: string;
  @IsUUID() glAccountIdentityId!: string;
  @IsOptional() @IsString() @MaxLength(200) bankName?: string;
  @IsOptional() @IsString() @MaxLength(100) branch?: string;
  @IsOptional() @IsString() @MaxLength(60) iban?: string;
  @IsOptional() @IsString() @MaxLength(60) accountNumber?: string;
  @IsOptional() @IsString() @MaxLength(30) cardNumber?: string;
  @IsOptional() @IsString() @MaxLength(200) externalRef?: string;
  @IsOptional() @Matches(AMOUNT) overdraftLimit?: string;
}

class AccountStatusDto {
  @IsIn(['ACTIVE', 'INACTIVE']) status!: 'ACTIVE' | 'INACTIVE';
}

class CreateDocDto {
  @IsUUID() treasuryAccountId!: string;
  @IsIn(METHODS) method!: 'CASH' | 'TRANSFER' | 'CHEQUE' | 'CARD';
  @Matches(AMOUNT) amount!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @Matches(DAY) documentDate?: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsString() @MaxLength(200) counterpartyName?: string;
  @IsOptional() @IsUUID() partyId?: string;
  @IsOptional() @IsUUID() linkedDocId?: string;
  @IsOptional() @IsUUID() counterpartyAccountId?: string;
}

class CreateTransferDto {
  @IsUUID() sourceAccountId!: string;
  @IsUUID() destinationAccountId!: string;
  @Matches(AMOUNT) amount!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @Matches(AMOUNT) feeAmount?: string;
  @IsOptional() @IsUUID() feeAccountIdentityId?: string;
}

class RegisterCheckDto {
  @IsUUID() treasuryAccountId!: string;
  @IsIn(['ISSUED', 'RECEIVED']) direction!: 'ISSUED' | 'RECEIVED';
  @IsOptional() @IsString() @MaxLength(40) series?: string;
  @IsString() @IsNotEmpty() @MaxLength(40) number!: string;
  @IsString() @IsNotEmpty() @MaxLength(200) beneficiary!: string;
  @Matches(AMOUNT) amount!: string;
  @IsString() @IsNotEmpty() @MaxLength(10) currency!: string;
  @Matches(DAY) issueDate!: string;
  @IsOptional() @Matches(DAY) dueDate?: string;
  @IsOptional() @IsString() @MaxLength(200) checkRequestId?: string;
}

class CheckTransitionDto {
  @IsIn(['DELIVERED', 'DEPOSITED', 'CLEARED', 'RETURNED', 'CANCELLED'])
  toStatus!: 'DELIVERED' | 'DEPOSITED' | 'CLEARED' | 'RETURNED' | 'CANCELLED';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsUUID() contraAccountIdentityId?: string;
}

class StatementRowDto {
  @Matches(DAY) transactionDate!: string;
  @IsOptional() @Matches(DAY) valueDate?: string;
  @Matches(AMOUNT) amount!: string;
  @IsIn(['DEBIT', 'CREDIT']) direction!: 'DEBIT' | 'CREDIT';
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsString() @IsNotEmpty() @MaxLength(200) dedupKey!: string;
}

class ImportStatementDto {
  @IsUUID() treasuryAccountId!: string;
  @Matches(DAY) periodStart!: string;
  @Matches(DAY) periodEnd!: string;
  @Matches(AMOUNT) openingBalance!: string;
  @Matches(AMOUNT) closingBalance!: string;
  @IsString() @IsNotEmpty() @MaxLength(40) formatVersion!: string;
  @IsOptional() @IsString() @MaxLength(200) fileName?: string;
  @IsArray() @ValidateNested({ each: true }) @Type(() => StatementRowDto) rows!: StatementRowDto[];
}

class CreateReconciliationDto {
  @IsUUID() treasuryAccountId!: string;
  @IsUUID() statementId!: string;
}

class ManualMatchDto {
  @IsUUID() lineId!: string;
  @IsUUID() journalLineId!: string;
}

class LineIdDto {
  @IsUUID() lineId!: string;
}

class ClassifyDto {
  @IsUUID() lineId!: string;
  @IsIn(['TIMING', 'BANK_ERROR', 'FEE', 'INTEREST', 'OTHER'])
  classification!: 'TIMING' | 'BANK_ERROR' | 'FEE' | 'INTEREST' | 'OTHER';
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
  @IsOptional() @IsUUID() contraAccountIdentityId?: string;
}

class RejectDto {
  @IsUUID() lineId!: string;
  @IsString() @IsNotEmpty() @MaxLength(500) reason!: string;
}

class CreateFundDto {
  @IsString() @IsNotEmpty() @MaxLength(200) name!: string;
  @IsString() @IsNotEmpty() custodianUserId!: string;
  @IsUUID() treasuryAccountId!: string;
  @Matches(AMOUNT) floatAmount!: string;
}

class CreateVoucherDto {
  @IsUUID() fundId!: string;
  @IsIn(['EXPENSE', 'REPLENISHMENT', 'VARIANCE']) kind!: 'EXPENSE' | 'REPLENISHMENT' | 'VARIANCE';
  @IsString() @IsNotEmpty() @MaxLength(500) description!: string;
  @Matches(AMOUNT) amount!: string;
  @Matches(DAY) businessDate!: string;
  @IsOptional() @IsUUID() accountIdentityId?: string;
  @IsOptional() @IsUUID() sourceAccountId?: string;
}

type DocTable = 'treasuryPayment' | 'treasuryReceipt' | 'treasuryTransfer';

@Controller('accounting/gl/books/:bookId/treasury')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingTreasuryController {
  constructor(
    private readonly treasury: AccountingTreasuryService,
    private readonly bank: AccountingTreasuryBankService,
    private readonly actors: AccountingRequestActorResolver
  ) {}

  // ---------------------------------------------------------- accounts

  @Get('accounts')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listAccounts(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Query('kind') kind?: 'CASH' | 'BANK') {
    const actor = await this.actors.resolve(req, bookId);
    return this.treasury.listAccounts(actor, bookId, kind);
  }

  @Post('accounts')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_ACCOUNT_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createAccount(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateAccountDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.treasury.createAccount(actor, bookId, dto) };
  }

  @Put('accounts/:id/status')
  @Roles(Permissions.FINANCIAL_TREASURY_ACCOUNT_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async setAccountStatus(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AccountStatusDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.treasury.setAccountStatus(actor, bookId, id, dto.status);
    return { status: dto.status };
  }

  // ---------------------------------------------------------- documents

  private docRoutes(table: DocTable, base: string) {
    const t = this;
    return {
      list: async (req: ExRequest, bookId: string) => t.treasury.listDocuments(await t.actors.resolve(req, bookId), bookId, table),
      create: async (req: ExRequest, bookId: string, dto: CreateDocDto) => ({
        id: await t.treasury.createDocument(await t.actors.resolve(req, bookId), bookId, table, dto),
      }),
      act: async (req: ExRequest, bookId: string, id: string, action: 'submit' | 'approve' | 'execute') => {
        const actor = await t.actors.resolve(req, bookId);
        if (action === 'submit') await t.treasury.submitDocument(actor, bookId, table, id);
        else if (action === 'approve') await t.treasury.approveDocument(actor, bookId, table, id);
        else return t.treasury.executeDocument(actor, bookId, table, id);
        return { status: action === 'submit' ? 'SUBMITTED' : 'APPROVED' };
      },
    };
  }

  @Get('payments')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listPayments(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    return this.docRoutes('treasuryPayment', 'payments').list(req, bookId);
  }

  @Post('payments')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_PAYMENT_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createPayment(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateDocDto) {
    return this.docRoutes('treasuryPayment', 'payments').create(req, bookId, dto);
  }

  @Post('payments/:id/:action')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_TREASURY_PAYMENT_MANAGE,
    Permissions.FINANCIAL_TREASURY_PAYMENT_APPROVE,
    Permissions.FINANCIAL_TREASURY_PAYMENT_EXECUTE,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async actPayment(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Param('action') action: 'submit' | 'approve' | 'execute') {
    return this.docRoutes('treasuryPayment', 'payments').act(req, bookId, id, action);
  }

  @Get('receipts')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listReceipts(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    return this.docRoutes('treasuryReceipt', 'receipts').list(req, bookId);
  }

  @Post('receipts')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_RECEIPT_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createReceipt(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateDocDto) {
    return this.docRoutes('treasuryReceipt', 'receipts').create(req, bookId, dto);
  }

  @Post('receipts/:id/:action')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_TREASURY_RECEIPT_MANAGE,
    Permissions.FINANCIAL_TREASURY_RECEIPT_APPROVE,
    Permissions.FINANCIAL_TREASURY_RECEIPT_EXECUTE,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async actReceipt(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Param('action') action: 'submit' | 'approve' | 'execute') {
    return this.docRoutes('treasuryReceipt', 'receipts').act(req, bookId, id, action);
  }

  @Get('transfers')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listTransfers(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    return this.docRoutes('treasuryTransfer', 'transfers').list(req, bookId);
  }

  @Post('transfers')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_TRANSFER_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createTransfer(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateTransferDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.treasury.createTransfer(actor, bookId, dto) };
  }

  @Post('transfers/:id/:action')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_TREASURY_TRANSFER_MANAGE,
    Permissions.FINANCIAL_TREASURY_TRANSFER_APPROVE,
    Permissions.FINANCIAL_TREASURY_TRANSFER_EXECUTE,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async actTransfer(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Param('action') action: 'submit' | 'approve' | 'execute') {
    return this.docRoutes('treasuryTransfer', 'transfers').act(req, bookId, id, action);
  }

  // ---------------------------------------------------------- cheques

  @Get('checks')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listChecks(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.listChecks(actor, bookId);
  }

  @Post('checks')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_CHECK_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async registerCheck(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: RegisterCheckDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.bank.registerCheck(actor, bookId, dto) };
  }

  @Post('checks/:id/transition')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_CHECK_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async transitionCheck(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CheckTransitionDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.transitionCheck(actor, bookId, id, dto.toStatus, dto.note ?? null, dto.contraAccountIdentityId);
    return { status: dto.toStatus };
  }

  // ---------------------------------------------------------- statements

  @Get('statements')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listStatements(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.listStatements(actor, bookId);
  }

  @Get('statements/:id')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async getStatement(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.getStatement(actor, bookId, id);
  }

  @Post('statements/import')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_STATEMENT_IMPORT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async importStatement(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: ImportStatementDto) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.importStatement(actor, bookId, dto);
  }

  // ---------------------------------------------------------- reconciliations

  @Get('reconciliations')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listReconciliations(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.listReconciliations(actor, bookId);
  }

  @Post('reconciliations')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createReconciliation(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateReconciliationDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.bank.createReconciliation(actor, bookId, dto) };
  }

  @Post('reconciliations/:id/auto-match')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async autoMatch(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.autoMatch(actor, bookId, id);
  }

  @Post('reconciliations/:id/match')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async manualMatch(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ManualMatchDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.manualMatch(actor, bookId, id, dto.lineId, dto.journalLineId);
    return { matched: true };
  }

  @Post('reconciliations/:id/unmatch')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async unmatch(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LineIdDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.unmatch(actor, bookId, id, dto.lineId);
    return { unmatched: true };
  }

  @Post('reconciliations/:id/classify')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async classify(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ClassifyDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.classifyLine(actor, bookId, id, dto.lineId, {
      classification: dto.classification,
      reason: dto.reason,
      contraAccountIdentityId: dto.contraAccountIdentityId,
    });
    return { classified: true };
  }

  @Post('reconciliations/:id/reject-line')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async rejectLine(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.rejectLine(actor, bookId, id, dto.lineId, dto.reason);
    return { rejected: true };
  }

  @Post('reconciliations/:id/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submitReconciliation(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.submitReconciliation(actor, bookId, id);
    return { status: 'SUBMITTED' };
  }

  @Post('reconciliations/:id/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_TREASURY_RECONCILE_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approveReconciliation(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req, bookId);
    await this.bank.approveReconciliation(actor, bookId, id);
    return { status: 'APPROVED' };
  }

  // ---------------------------------------------------------- petty cash

  @Get('petty/funds')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listFunds(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.listFunds(actor, bookId);
  }

  @Post('petty/funds')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_PETTY_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createFund(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateFundDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.bank.createFund(actor, bookId, dto) };
  }

  @Get('petty/vouchers')
  @Roles(Permissions.FINANCIAL_TREASURY_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async listVouchers(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Query('fundId') fundId?: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.bank.listVouchers(actor, bookId, fundId);
  }

  @Post('petty/vouchers')
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_TREASURY_PETTY_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createVoucher(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Body() dto: CreateVoucherDto) {
    const actor = await this.actors.resolve(req, bookId);
    return { id: await this.bank.createVoucher(actor, bookId, dto) };
  }

  @Post('petty/vouchers/:id/:action')
  @HttpCode(200)
  @Roles(
    Permissions.FINANCIAL_TREASURY_PETTY_MANAGE,
    Permissions.FINANCIAL_TREASURY_PETTY_APPROVE,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async actVoucher(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string, @Param('id', ParseUUIDPipe) id: string, @Param('action') action: 'submit' | 'approve' | 'post') {
    const actor = await this.actors.resolve(req, bookId);
    if (action === 'submit') { await this.bank.submitVoucher(actor, bookId, id); return { status: 'SUBMITTED' }; }
    if (action === 'approve') { await this.bank.approveVoucher(actor, bookId, id); return { status: 'APPROVED' }; }
    return this.bank.postVoucher(actor, bookId, id);
  }
}
