/**
 * PHASE 8A — THE INTEGRATION OBSERVABILITY SURFACE. Thin controller over
 * `AccountingIntegrationInboxService`: the durable inbox history (the
 * consumed view), the producer outbox history (the delivered view),
 * controlled replay and the manual tick. Every route resolves the actor
 * through `AccountingRequestActorResolver` — the same authorization seam
 * as every accounting HTTP surface — and holds no SQL and no logic.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request as NestRequest,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { AccountingPostingExceptionFilter } from './accounting-posting-exception.filter';
import { AccountingRequestActorResolver } from './accounting-request-actor';
import {
  AccountingIntegrationInboxService,
  INVENTORY_FINANCIAL_FEED,
  type InventoryFinancialFeed,
} from '../integration/accounting-integration-inbox.service';
import { AccountingIntegrationConsumerService } from '../integration/accounting-integration.consumer';

const READ = Permissions.FINANCIAL_INVENTORYVAL_READ;
const OPS = Permissions.FINANCIAL_LEDGER_OPERATIONS;

@Controller('accounting/integration/inventory')
@UseGuards(JwtAuthGuard)
@UseFilters(AccountingPostingExceptionFilter)
export class AccountingIntegrationController {
  constructor(
    private readonly actors: AccountingRequestActorResolver,
    private readonly inbox: AccountingIntegrationInboxService,
    private readonly consumer: AccountingIntegrationConsumerService,
    @Inject(INVENTORY_FINANCIAL_FEED) private readonly feed: InventoryFinancialFeed
  ) {}

  /** The consumed view — every delivered event and its financial outcome. */
  @Get('inbox')
  @Roles(READ, OPS)
  async listInbox(
    @NestRequest() req: ExRequest,
    @Query('status') status?: string,
    @Query('limit') limit?: string
  ) {
    const actor = await this.actors.resolve(req);
    return { items: await this.inbox.list(actor.tenantId, { status, limit: Number(limit) || 100 }) };
  }

  /** The producer view — outbox delivery state for the tenant's events. */
  @Get('outbox')
  @Roles(READ, OPS)
  async listOutbox(
    @NestRequest() req: ExRequest,
    @Query('status') status?: string,
    @Query('limit') limit?: string
  ) {
    const actor = await this.actors.resolve(req);
    return {
      items: await this.feed.history(actor.tenantId, { status, limit: Number(limit) || 100 }),
    };
  }

  /**
   * Event detail — the inbox row plus every frozen per-book delivery with its
   * pinned policy/method/chart context and its own status/attempts/error.
   */
  @Get('inbox/:id')
  @Roles(READ, OPS)
  async detail(@NestRequest() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = await this.actors.resolve(req);
    const detail = await this.inbox.detail(actor.tenantId, id);
    if (!detail) throw new NotFoundException({ code: 'INTEGRATION_EVENT_NOT_FOUND' });
    return detail;
  }

  /** Queue health — per-status delivery counts and oldest open wait. */
  @Get('health')
  @Roles(READ, OPS)
  async health(@NestRequest() req: ExRequest) {
    const actor = await this.actors.resolve(req);
    return { items: await this.inbox.health(actor.tenantId) };
  }

  /**
   * Controlled replay of non-posted deliveries — whole event or one named
   * book. Operator-only: an ordinary accounting preparer may never replay.
   * PROCESSED books are never reset, so no second financial effect is possible.
   */
  @Post('inbox/:id/requeue')
  @HttpCode(200)
  @Roles(OPS)
  async requeue(
    @NestRequest() req: ExRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { bookId?: string; reason?: string }
  ) {
    const actor = await this.actors.resolve(req);
    if (
      !(await this.inbox.requeue(actor.tenantId, id, {
        userId: actor.userId,
        reason: body?.reason ?? 'operator requeue',
      }, body?.bookId ?? null))
    ) {
      throw new NotFoundException({ code: 'INTEGRATION_EVENT_NOT_FOUND' });
    }
    return { requeued: true };
  }

  /** Quarantine — remove deliveries from every retry path until released. */
  @Post('inbox/:id/quarantine')
  @HttpCode(200)
  @Roles(OPS)
  async quarantine(
    @NestRequest() req: ExRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { bookId?: string; reason?: string }
  ) {
    const actor = await this.actors.resolve(req);
    if (
      !(await this.inbox.quarantine(actor.tenantId, id, {
        userId: actor.userId,
        reason: body?.reason ?? 'operator quarantine',
      }, body?.bookId ?? null))
    ) {
      throw new NotFoundException({ code: 'INTEGRATION_EVENT_NOT_FOUND' });
    }
    return { quarantined: true };
  }

  /** One manual delivery+processing cycle — the scheduler's work, on demand. */
  @Post('tick')
  @HttpCode(200)
  @Roles(Permissions.FINANCIAL_INVENTORYVAL_POST, OPS)
  async tick(@NestRequest() req: ExRequest) {
    await this.actors.resolve(req);
    return this.consumer.tick();
  }
}
