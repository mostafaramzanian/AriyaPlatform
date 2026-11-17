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
  Request,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  RequiresFeature,
  RequiresModule,
} from '../../../platform/entitlement/entitlement.contract';
import { FINANCIAL_FEATURE, FINANCIAL_MODULE_ID } from '../financial.constants';
import { resolveFinancialActor } from '../financial-actor';
import { FINANCIAL_POLICY_AREAS } from '../policy/financial-policy';
import {
  FinancialAccountingRulesService,
  type FinancialBookSubject,
} from './accounting-rules.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AREA_KEYS = FINANCIAL_POLICY_AREAS.map((area) => area.key);

/**
 * The mapping tree is validated by `normalizeAccountingRulesInput` (a typed, closed allowlist), so the
 * DTO only fixes the envelope; `mappings` is kept as an array the domain normaliser walks.
 */
export class UpsertAccountingRulesDto {
  @IsIn(AREA_KEYS)
  areaKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ruleContractVersion?: string;

  @IsUUID()
  chartVersionId!: string;

  @IsArray()
  mappings!: unknown[];

  @IsOptional()
  @Matches(DAY)
  effectiveTo?: string;

  @IsOptional()
  @Matches(DAY)
  returnToTenantFrom?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class PublishAccountingRulesDto {
  @Matches(DAY)
  effectiveFrom!: string;
}

export class EffectivePolicyQueryDto {
  @IsIn(AREA_KEYS)
  areaKey!: string;

  @Matches(DAY)
  businessDate!: string;
}

export class BookListQueryDto {
  @IsOptional()
  @IsUUID()
  afterBookId?: string;
}

function subjectOf(req: ExRequest): FinancialBookSubject {
  return {
    actor: resolveFinancialActor(req),
    claims: (req as ExRequest & { user?: { claims?: unknown } }).user?.claims ?? null,
  };
}

const READ = [
  Permissions.FINANCIAL_SETTINGS_READ,
  Permissions.FINANCIAL_SETTINGS_MANAGE,
  Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
];
const MANAGE = Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE;

/**
 * FL-015 — the `ACCOUNTING_RULES` routes. Tenant versions live under `accounting-rules/versions`; Book
 * versions under `books/:bookId/accounting-rules/versions`, where `:bookId` is an Accounting book id
 * that Accounting resolves (identity, tenant, status, chart, access) BEFORE any Financial row is read.
 * The lifecycle acts call the ONE settings lifecycle with the resolved scope; approval is the existing
 * four-eyes act.
 */
@Controller('financial/settings')
@RequiresModule(FINANCIAL_MODULE_ID)
@RequiresFeature(FINANCIAL_MODULE_ID, FINANCIAL_FEATURE.CHECK_REQUEST)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class FinancialAccountingRulesController {
  constructor(private readonly rules: FinancialAccountingRulesService) {}

  /* ------------------------------- Tenant ------------------------------- */

  @Get('accounting-rules/versions')
  @Roles(...READ)
  async listTenant(@Request() req: ExRequest) {
    return { items: await this.rules.list(subjectOf(req).actor, null) };
  }

  @Get('accounting-rules/versions/:id')
  @Roles(...READ)
  async getTenant(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return { version: await this.rules.get(subjectOf(req).actor, null, id) };
  }

  @Post('accounting-rules/versions')
  @HttpCode(201)
  @Roles(MANAGE)
  async createTenant(@Request() req: ExRequest, @Body() body: UpsertAccountingRulesDto) {
    const subject = subjectOf(req);
    return {
      version: await this.rules.createDraft(
        subject,
        null,
        body.areaKey,
        body,
        body,
        body.notes ?? null
      ),
    };
  }

  @Put('accounting-rules/versions/:id')
  @Roles(MANAGE)
  async updateTenant(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpsertAccountingRulesDto
  ) {
    const subject = subjectOf(req);
    return {
      version: await this.rules.updateDraft(subject, null, id, body, body, body.notes ?? null),
    };
  }

  @Post('accounting-rules/versions/:id/validate')
  @HttpCode(200)
  @Roles(MANAGE)
  async validateTenant(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return { version: await this.rules.validate(subjectOf(req), null, id) };
  }

  @Post('accounting-rules/versions/:id/approve')
  @HttpCode(200)
  @Roles(MANAGE)
  async approveTenant(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return { version: await this.rules.approve(subjectOf(req), null, id) };
  }

  @Post('accounting-rules/versions/:id/publish')
  @HttpCode(200)
  @Roles(MANAGE)
  async publishTenant(
    @Request() req: ExRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PublishAccountingRulesDto
  ) {
    return { version: await this.rules.publish(subjectOf(req), null, id, body.effectiveFrom) };
  }

  @Post('accounting-rules/versions/:id/archive')
  @HttpCode(200)
  @Roles(MANAGE)
  async archiveTenant(@Request() req: ExRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return { version: await this.rules.archive(subjectOf(req), null, id) };
  }

  /* -------------------------------- Books -------------------------------- */

  @Get('books')
  @Roles(...READ)
  async listBooks(@Request() req: ExRequest, @Query() query: BookListQueryDto) {
    return this.rules.listBooks(subjectOf(req), query.afterBookId);
  }

  @Get('books/:bookId/effective-policy')
  @Roles(...READ)
  async effective(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Query() query: EffectivePolicyQueryDto
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'READ');
    return this.rules.effective(subject, book, query.areaKey, query.businessDate);
  }

  @Get('books/:bookId/accounting-rules/versions')
  @Roles(...READ)
  async listBook(@Request() req: ExRequest, @Param('bookId', new ParseUUIDPipe()) bookId: string) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'READ');
    return { items: await this.rules.list(subject.actor, book) };
  }

  @Get('books/:bookId/accounting-rules/versions/:id')
  @Roles(...READ)
  async getBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'READ');
    return { version: await this.rules.get(subject.actor, book, id) };
  }

  @Post('books/:bookId/accounting-rules/versions')
  @HttpCode(201)
  @Roles(MANAGE)
  async createBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Body() body: UpsertAccountingRulesDto
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return {
      version: await this.rules.createDraft(
        subject,
        book,
        body.areaKey,
        body,
        body,
        body.notes ?? null
      ),
    };
  }

  @Put('books/:bookId/accounting-rules/versions/:id')
  @Roles(MANAGE)
  async updateBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpsertAccountingRulesDto
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return {
      version: await this.rules.updateDraft(subject, book, id, body, body, body.notes ?? null),
    };
  }

  @Post('books/:bookId/accounting-rules/versions/:id/validate')
  @HttpCode(200)
  @Roles(MANAGE)
  async validateBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return { version: await this.rules.validate(subject, book, id) };
  }

  @Post('books/:bookId/accounting-rules/versions/:id/approve')
  @HttpCode(200)
  @Roles(MANAGE)
  async approveBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return { version: await this.rules.approve(subject, book, id) };
  }

  @Post('books/:bookId/accounting-rules/versions/:id/publish')
  @HttpCode(200)
  @Roles(MANAGE)
  async publishBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PublishAccountingRulesDto
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return { version: await this.rules.publish(subject, book, id, body.effectiveFrom) };
  }

  @Post('books/:bookId/accounting-rules/versions/:id/archive')
  @HttpCode(200)
  @Roles(MANAGE)
  async archiveBook(
    @Request() req: ExRequest,
    @Param('bookId', new ParseUUIDPipe()) bookId: string,
    @Param('id', new ParseUUIDPipe()) id: string
  ) {
    const subject = subjectOf(req);
    const book = await this.rules.resolveBook(subject, bookId, 'MANAGE');
    return { version: await this.rules.archive(subject, book, id) };
  }
}
