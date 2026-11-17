/**
 * PHASE 8C — MANAGEMENT REPORT HTTP SURFACE (ADR-0009 D7). Thin controller:
 * resolves the actor, delegates to the report service. `financial.mgmtreport.read`
 * grants the read; `financial.ledger.operations` scopes the book.
 */
import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Request as NestRequest,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { IsOptional, IsUUID, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import { AccountingManagementReportService } from '../posting/accounting-management-report.service';

const READ = Permissions.FINANCIAL_MGMTREPORT_READ;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

class ActualsQuery {
  @IsOptional() @IsUUID() valueId?: string;
  @IsOptional() @IsUUID() periodId?: string;
  @IsOptional() @IsUUID('4', { each: true }) accountIds?: string[];
}

class LinesQuery {
  @IsOptional() @IsUUID() periodId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}

@Controller('accounting')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingManagementReportController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly reports: AccountingManagementReportService
  ) {}

  @Get('gl/books/:bookId/mgmt-reports/dimension/:levelIdentityId/actuals')
  @Roles(READ, OPS)
  async actuals(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('levelIdentityId', ParseUUIDPipe) levelIdentityId: string,
    @Query() query: ActualsQuery
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.reports.dimensionActuals(actor, bookId, levelIdentityId, query.valueId ?? null, {
      periodId: query.periodId,
      accountIds: Array.isArray(query.accountIds)
        ? query.accountIds
        : query.accountIds
          ? [query.accountIds]
          : undefined,
    });
  }

  @Get('gl/books/:bookId/mgmt-reports/dimension/:levelIdentityId/values/:valueId/lines')
  @Roles(READ, OPS)
  async lines(
    @NestRequest() req: ExRequest,
    @Param('bookId', ParseUUIDPipe) bookId: string,
    @Param('levelIdentityId', ParseUUIDPipe) levelIdentityId: string,
    @Param('valueId', ParseUUIDPipe) valueId: string,
    @Query() query: LinesQuery
  ) {
    const actor = await this.actors.resolve(req, bookId);
    return this.reports.dimensionJournalLines(actor, bookId, levelIdentityId, valueId, {
      periodId: query.periodId,
      limit: query.limit,
    });
  }
}
