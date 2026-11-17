/**
 * WP-05 / `FL-022` — GL ADMINISTRATION & INQUIRY ROUTES: fiscal years, periods (admin transitions),
 * opening balance documents, books/registers listing, trial balance, account statement, and
 * posting-result inquiry. Same contract as `accounting-gl.controller.ts`: resolve the actor
 * server-side, delegate to the owning service, never write accounting logic here.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseFilters,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { Request as ExRequest } from 'express';
import { IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested, IsArray } from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingAdvanceService } from '../posting/accounting-advance.service';
import { AccountingGlQueryService } from '../posting/accounting-gl-query.service';
import { AccountingPeriodAdminService } from '../posting/accounting-period-admin.service';
import { AccountingOpeningService } from '../posting/accounting-opening.service';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import {
  OpeningDraftDto,
  OpeningPostDto,
  ReopenApprovalDto,
  ReasonDto,
} from './accounting-gl.controller';

/* ------------------------------- Books & registers ------------------------------- */

@Controller('accounting/gl')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingGlBooksController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly query: AccountingGlQueryService
  ) {}

  @Get('books')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async books(@NestRequest() req: ExRequest) {
    const actor = await this.actors.resolve(req);
    return { items: await this.query.listBooks(actor) };
  }

  @Get('books/:bookId/registers')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async registers(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listRegisters(actor, bookId) };
  }

  /** Step D — the book's posting-capable accounts (projection read; the line pickers' source). */
  @Get('books/:bookId/accounts')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async accounts(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listAccounts(actor, bookId) };
  }
}

/* ----------------------------------- Periods ----------------------------------- */

@Controller('accounting/gl/books/:bookId')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingGlPeriodsController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly query: AccountingGlQueryService,
    private readonly periods: AccountingPeriodAdminService
  ) {}

  @Get('fiscal-years')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async years(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listFiscalYears(actor, bookId) };
  }

  @Get('periods')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('fiscalYearId') fiscalYearId?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { items: await this.query.listPeriods(actor, bookId, fiscalYearId) };
  }

  @Post('periods/:periodId/close')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_PERIOD_CLOSE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async close(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('periodId', ParseUUIDPipe) periodId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { period: await this.periods.close(actor, bookId, periodId) };
  }

  @Post('periods/:periodId/lock')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_PERIOD_LOCK, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async lock(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('periodId', ParseUUIDPipe) periodId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { period: await this.periods.lock(actor, bookId, periodId) };
  }

  @Post('periods/:periodId/reopen-approvals')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_PERIOD_REOPEN, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approveReopen(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('periodId', ParseUUIDPipe) periodId: string,
    @Body() body: ReopenApprovalDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.periods.approveReopen(actor, bookId, periodId, body.preparedByUserId, body.reason);
  }

  @Post('periods/:periodId/reopen')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_PERIOD_REOPEN, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reopen(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('periodId', ParseUUIDPipe) periodId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { period: await this.periods.reopen(actor, bookId, periodId, body.reason) };
  }
}

/* --------------------------------- Opening balance --------------------------------- */

@Controller('accounting/gl/books/:bookId/opening-balance')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingGlOpeningController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly opening: AccountingOpeningService
  ) {}

  @Get(':fiscalYearId')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async read(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('fiscalYearId', ParseUUIDPipe) fiscalYearId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { document: await this.opening.read(actor, bookId, fiscalYearId) };
  }

  @Put()
  @Roles(Permissions.FINANCIAL_LEDGER_OPENING_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async upsertDraft(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: OpeningDraftDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      document: await this.opening.upsertDraft(actor, bookId, {
        fiscalYearId: body.fiscalYearId,
        lines: body.lines,
      }),
    };
  }

  @Post(':fiscalYearId/reconcile')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_OPENING_MANAGE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reconcile(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('fiscalYearId', ParseUUIDPipe) fiscalYearId: string,
    @Body() body: { difference?: string }
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      document: await this.opening.reconcile(actor, bookId, fiscalYearId, body.difference),
    };
  }

  @Post(':fiscalYearId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_OPENING_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('fiscalYearId', ParseUUIDPipe) fiscalYearId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { document: await this.opening.approve(actor, bookId, fiscalYearId) };
  }

  @Post(':fiscalYearId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_POST, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('fiscalYearId', ParseUUIDPipe) fiscalYearId: string,
    @Body() body: OpeningPostDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      document: await this.opening.post(actor, bookId, {
        fiscalYearId,
        journalId: body.journalId,
        idempotencyKey: body.idempotencyKey,
        ruleVersion: body.ruleVersion,
      }),
    };
  }
}

/* ------------------------------------ Reports ------------------------------------ */

@Controller('accounting/gl/books/:bookId')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingGlReportsController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly query: AccountingGlQueryService
  ) {}

  @Get('trial-balance')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_REPORT_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async trialBalance(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('periodId', ParseUUIDPipe) periodId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.trialBalance(actor, bookId, periodId);
  }

  @Get('accounts/:accountIdentityId/statement')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_REPORT_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async statement(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('accountIdentityId', ParseUUIDPipe) accountIdentityId: string,
    @Query('periodId') periodId?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.accountStatement(actor, bookId, accountIdentityId, periodId);
  }

  @Get('posting-results')
  @Roles(Permissions.FINANCIAL_LEDGER_AUDIT_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async postingResults(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query('limit') limit?: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    const n = Math.min(Math.max(parseInt(limit ?? '50', 10) || 50, 1), 200);
    return { items: await this.query.listPostingResults(actor, bookId, n) };
  }

  @Get('posting-results/:idempotencyKey')
  @Roles(Permissions.FINANCIAL_LEDGER_AUDIT_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async postingResult(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('idempotencyKey') idempotencyKey: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { result: await this.query.getPostingResult(actor, bookId, idempotencyKey) };
  }
}

/* ------------------------- Advance classification (Step E) ------------------------- */

class AdvancePolicyDto {
  @IsUUID()
  customerAdvanceAccountId!: string;
  @IsUUID()
  supplierAdvanceAccountId!: string;
}

@Controller('accounting/gl/books/:bookId')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingAdvanceController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly advance: AccountingAdvanceService
  ) {}

  /** Step E — the effective (latest) policy, or 404-ish absence signal. */
  @Get('advance-classification-policy')
  @Roles(
    Permissions.FINANCIAL_LEDGER_READ,
    Permissions.FINANCIAL_REPORT_READ,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async policy(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return { policy: await this.advance.getPolicy(actor, bookId) };
  }

  /** Step E — versioned policy write. Book-scoped; chart-validated in the service. */
  @Put('advance-classification-policy')
  @Roles(Permissions.FINANCIAL_LEDGER_ADMINISTER, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async setPolicy(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: AdvancePolicyDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { policy: await this.advance.setPolicy(actor, bookId, body) };
  }

  /**
   * Step E — the classified advance report: trade vs advance per party, mapped accounts,
   * and the subledger↔GL identity per row. `ACCOUNTING_REQUIRES_CONFIGURATION` when the
   * book carries no policy.
   */
  @Get('advance-classification')
  @Roles(
    Permissions.FINANCIAL_LEDGER_READ,
    Permissions.FINANCIAL_REPORT_READ,
    Permissions.FINANCIAL_LEDGER_OPERATIONS
  )
  async report(@NestRequest() req: ExRequest, @Param('bookId', ParseUUIDPipe) bookId: string) {
    const actor = await this.actors.resolve(req, bookId);
    return this.advance.report(actor, bookId);
  }
}
