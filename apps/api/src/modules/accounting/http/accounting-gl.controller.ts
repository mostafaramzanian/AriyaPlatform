/**
 * WP-05 / `FL-022` — THE GL HTTP SURFACE. Thin controllers only: each route resolves the actor
 * through `AccountingRequestActorResolver` (tenant from request context, permissions from
 * `PermissionSource`, book scope derived — never caller-supplied) and delegates to the owning
 * service. No accounting logic, no SQL, no ledger write exists in this file.
 *
 * PERMISSION MAP (`financial.ledger.*`, seeded by migration 20261114120100):
 *   read           → lists, detail, trial balance, statements, posting results
 *   draft          → draft create/edit/void
 *   approve        → submit+approve acts (the service's own maker-checker still decides)
 *   post           → posting a draft/approved entry through the writer
 *   reverse/adjust → correction acts
 *   opening.manage / opening.approve → the opening document lifecycle
 *   period.manage / period.close / period.lock / period.reopen → period administration
 *   audit.read     → posting-result inquiry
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
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { Request as ExRequest } from 'express';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingJournalService } from '../posting/accounting-journal.service';
import { AccountingPostingWriter } from '../posting/accounting-post-writer.service';
import { AccountingGlQueryService } from '../posting/accounting-gl-query.service';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingApprovalsService } from '../posting/accounting-approvals.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AMOUNT = /^-?\d+(\.\d{1,4})?$/;
const ENTRY_STATUSES = ['DRAFT', 'SUBMITTED', 'APPROVED', 'POSTED', 'REVERSED', 'VOID'];

export class GlLineDimensionDto {
  @IsUUID()
  levelIdentityId!: string;

  @IsUUID()
  valueId!: string;

  @IsInt()
  @Min(1)
  @Max(6)
  levelOrdinal!: number;
}

export class GlLineDto {
  @IsUUID()
  accountIdentityId!: string;

  @Matches(AMOUNT)
  debit!: string;

  @Matches(AMOUNT)
  credit!: string;

  @IsOptional()
  @IsInt()
  lineNo?: number;

  @IsOptional()
  @IsString()
  @MaxLength(3)
  currencyCode?: string;

  @IsOptional()
  @Matches(AMOUNT)
  foreignAmount?: string;

  @IsOptional()
  @Matches(AMOUNT)
  rate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  partyRef?: string;

  /**
   * Phase 8C — analytical dimension assignments on this line. Server-side rule
   * matrix decides REQUIRED/OPTIONAL/FORBIDDEN; these are only the stated values.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GlLineDimensionDto)
  dimensions?: GlLineDimensionDto[];
}

export class CreateEntryDto {
  @IsUUID()
  bookId!: string;

  @IsUUID()
  journalId!: string;

  @Matches(DAY)
  businessDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  idempotencyKey!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GlLineDto)
  lines!: GlLineDto[];
}

export class UpdateEntryDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GlLineDto)
  lines?: GlLineDto[];
}

export class ReasonDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class ReverseDto extends ReasonDto {
  @Matches(DAY)
  businessDate!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  idempotencyKey!: string;

  @IsOptional()
  @IsUUID()
  journalId?: string;
}

export class AdjustDto extends ReasonDto {
  @Matches(DAY)
  businessDate!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  idempotencyKey!: string;

  @IsUUID()
  approvalId!: string;

  @IsOptional()
  @IsUUID()
  journalId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ruleVersion?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => GlLineDto)
  lines!: GlLineDto[];
}

export class ApproveAdjustmentDto {
  @IsString()
  preparedByUserId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class OpeningDraftDto {
  @IsUUID()
  fiscalYearId!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningLineDto)
  lines!: OpeningLineDto[];
}

export class OpeningLineDto {
  @IsUUID()
  accountIdentityId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  dimensionKey?: string;

  @Matches(AMOUNT)
  debit!: string;

  @Matches(AMOUNT)
  credit!: string;
}

export class OpeningPostDto {
  @IsUUID()
  fiscalYearId!: string;

  @IsUUID()
  journalId!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  idempotencyKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ruleVersion?: string;
}

export class ReopenApprovalDto {
  @IsString()
  preparedByUserId!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class EntryListQueryDto {
  @IsOptional()
  @IsIn(ENTRY_STATUSES)
  status?: string;

  @IsOptional()
  @IsUUID()
  periodId?: string;

  @IsOptional()
  @IsUUID()
  journalId?: string;

  @IsOptional()
  @Matches(DAY)
  fromDate?: string;

  @IsOptional()
  @Matches(DAY)
  toDate?: string;

  @IsOptional()
  @IsString()
  beforeEntryNumber?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

const linesOf = (lines: GlLineDto[]) =>
  lines.map((l) => ({
    accountIdentityId: l.accountIdentityId,
    debit: l.debit,
    credit: l.credit,
    lineNo: l.lineNo,
    currencyCode: l.currencyCode ?? null,
    foreignAmount: l.foreignAmount ?? null,
    rate: l.rate ?? null,
    partyRef: l.partyRef ?? null,
    dimensions: l.dimensions?.map((d) => ({
      levelIdentityId: d.levelIdentityId,
      valueId: d.valueId,
      levelOrdinal: d.levelOrdinal,
    })),
  }));

/* ---------------------------------- Journal ---------------------------------- */

@Controller('accounting/gl/books/:bookId/entries')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingGlJournalController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly journal: AccountingJournalService,
    private readonly writer: AccountingPostingWriter,
    private readonly query: AccountingGlQueryService,
    private readonly approvals: AccountingApprovalsService
  ) {}

  @Get()
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async list(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Query() q: EntryListQueryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      items: await this.query.listEntries(actor, bookId, {
        status: q.status,
        periodId: q.periodId,
        journalId: q.journalId,
        fromDate: q.fromDate ? new Date(`${q.fromDate}T00:00:00Z`) : undefined,
        toDate: q.toDate ? new Date(`${q.toDate}T00:00:00Z`) : undefined,
        beforeEntryNumber: q.beforeEntryNumber ? BigInt(q.beforeEntryNumber) : undefined,
        limit: q.limit ?? 50,
      }),
    };
  }

  @Get(':entryId')
  @Roles(Permissions.FINANCIAL_LEDGER_READ, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async get(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.query.getEntry(actor, bookId, entryId);
  }

  @Post()
  @HttpCode(201)
  @Roles(Permissions.FINANCIAL_LEDGER_DRAFT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async createDraft(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Body() body: CreateEntryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      entry: await this.journal.createDraft({
        actor,
        bookId,
        journalId: body.journalId,
        businessDate: new Date(`${body.businessDate}T00:00:00Z`),
        description: body.description ?? null,
        idempotencyKey: body.idempotencyKey,
        lines: linesOf(body.lines),
      }),
    };
  }

  @Put(':entryId')
  @Roles(Permissions.FINANCIAL_LEDGER_DRAFT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async updateDraft(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: UpdateEntryDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      entry: await this.journal.updateDraft({
        actor,
        bookId,
        entryId,
        description: body.description,
        lines: body.lines ? linesOf(body.lines) : undefined,
      }),
    };
  }

  @Post(':entryId/submit')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_DRAFT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async submit(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { entry: await this.journal.submit({ actor, bookId, entryId }) };
  }

  @Post(':entryId/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approve(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return { entry: await this.journal.approve({ actor, bookId, entryId }) };
  }

  @Post(':entryId/post')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_POST, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async post(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: { idempotencyKey: string }
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      posting: await this.journal.post({
        actor,
        bookId,
        entryId,
        idempotencyKey: body.idempotencyKey,
      }),
    };
  }

  @Post(':entryId/void')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_DRAFT, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async voidEntry(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ReasonDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      entry: await this.journal.voidEntry({ actor, bookId, entryId, reason: body.reason }),
    };
  }

  @Post(':entryId/reverse')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_REVERSE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async reverse(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ReverseDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      posting: await this.writer.reverse({
        actor,
        bookId,
        entryId,
        businessDate: new Date(`${body.businessDate}T00:00:00Z`),
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        journalId: body.journalId,
      }),
    };
  }

  @Post(':entryId/adjustments/approve')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_APPROVE, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async approveAdjustment(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: ApproveAdjustmentDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      approvalId: await this.approvals.recordAdjustmentApproval(
        actor,
        bookId,
        entryId,
        body.preparedByUserId,
        body.reason ?? null
      ),
    };
  }

  @Post(':entryId/adjust')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_LEDGER_ADJUST, Permissions.FINANCIAL_LEDGER_OPERATIONS)
  async adjust(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() body: AdjustDto
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return {
      posting: await this.writer.adjust({
        actor,
        bookId,
        entryId,
        businessDate: new Date(`${body.businessDate}T00:00:00Z`),
        reason: body.reason,
        idempotencyKey: body.idempotencyKey,
        description: body.description ?? null,
        journalId: body.journalId,
        ruleVersion: body.ruleVersion,
        approval: { approvalId: body.approvalId },
        lines: linesOf(body.lines),
      }),
    };
  }
}
