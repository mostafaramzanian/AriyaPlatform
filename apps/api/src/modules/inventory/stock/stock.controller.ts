import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Request as ExRequest } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { Roles } from '../../../auth/decorators/roles.decorator';
import { Permissions } from '../../../auth/rbac/constants/permissions';
import { ModuleEntitlementGuard } from '../../../platform/entitlement/module-entitlement.guard';
import {
  RequiresFeature,
  RequiresModule,
} from '../../../platform/entitlement/entitlement.contract';
import { INVENTORY_FEATURE, INVENTORY_MODULE_ID } from '../inventory.constants';
import { resolveInventoryActor } from '../inventory-actor';
import { StockService } from './stock.service';
import {
  CreateAdjustmentDto,
  CreateIssueDto,
  CreateStockCountDto,
  CreateTransferDto,
  EnterCountLineDto,
  ListBalancesQueryDto,
  ListCountsQueryDto,
  ListMovementsQueryDto,
  ListTransfersQueryDto,
  PostReceiptDto,
  ReverseMovementDto,
  StockOverviewQueryDto,
} from './stock.dto';
import { InventoryPageQueryDto } from '../inventory.dto';

/**
 * Phase W1: the stock routes — the ledger read, the balance read, and every
 * posting act.
 *
 * PERMISSIONS: `inventory.read` for every GET; `inventory.manage` for
 * receipts, issues, adjustments, reversals, transfers and count data-entry;
 * `inventory.approve` for posting a count's variances — the act that writes
 * financial-effect ledger rows from another person's count, so the counter
 * and the poster are not the same privilege.
 *
 * NO `PATCH`, `PUT` or `DELETE` EXISTS on the ledger: a posted movement is
 * corrected by `POST …/movements/:id/reverse`, never by editing it. There is
 * no route that writes a balance directly — balances are derived.
 */
@Controller('inventory')
@RequiresModule(INVENTORY_MODULE_ID)
@RequiresFeature(INVENTORY_MODULE_ID, INVENTORY_FEATURE.STOCK)
@UseGuards(ModuleEntitlementGuard)
@UseGuards(JwtAuthGuard)
export class StockController {
  constructor(private readonly stock: StockService) {}

  // ---- reads ---------------------------------------------------------------

  /**
   * THE DASHBOARD'S ONE READ. Kept on THIS controller because every figure it
   * aggregates is a stock-ledger fact, and the stock feature is the entitlement it
   * is gated on (`INVENTORY_FEATURE.STOCK`, inherited from the class). It takes no
   * query parameters on purpose: the scope is the caller's tenant, and a filterable
   * dashboard aggregate is a report, not a dashboard.
   */
  @Get('stats')
  @Roles(Permissions.INVENTORY_READ)
  stats(@Request() req: ExRequest) {
    const actor = resolveInventoryActor(req);
    return this.stock.stats(actor);
  }

  /**
   * THE STOCK SCREEN'S KPI STRIP. A DIFFERENT QUESTION FROM `stats` ABOVE, and it takes
   * query parameters for exactly that reason: `stats` is the tenant-wide dashboard, while
   * this read describes THE VIEW the balances table is showing — pass it the same
   * `warehouseId`/`search` the table was asked for and the four figures belong to the rows
   * underneath. `inventory.read`, like every other read on this controller.
   */
  @Get('stock/overview')
  @Roles(Permissions.INVENTORY_READ)
  overview(@Request() req: ExRequest, @Query() query: StockOverviewQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.overview(actor, query);
  }

  @Get('stock/balances')
  @Roles(Permissions.INVENTORY_READ)
  balances(@Request() req: ExRequest, @Query() query: ListBalancesQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listBalances(actor, query, query.page ?? 1, query.pageSize ?? 50);
  }

  @Get('stock/movements')
  @Roles(Permissions.INVENTORY_READ)
  movements(@Request() req: ExRequest, @Query() query: ListMovementsQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listMovements(actor, query, query.page ?? 1, query.pageSize ?? 50);
  }

  /**
   * THE LEDGER SCREEN'S KPI STRIP. A DIFFERENT QUESTION FROM `movements` ABOVE, and it takes NO
   * query parameters for exactly that reason: `movements` answers one PAGE of the filtered
   * register, while the four cards describe today and the ledger itself. Handing the strip the
   * table's filter would turn «کل تراکنش‌های امروز» into a function of the search box, which is
   * the class of lie the stock strip's filter-sharing contract exists to prevent.
   *
   * The path is LITERAL and its sibling is EXACT (`stock/movements` is not a prefix match), so
   * this route can never be read as an id — it does not depend on declaration order.
   */
  @Get('stock/movements/overview')
  @Roles(Permissions.INVENTORY_READ)
  movementsOverview(@Request() req: ExRequest) {
    const actor = resolveInventoryActor(req);
    return this.stock.movementsOverview(actor);
  }

  @Get('stock/reconciliation')
  @Roles(Permissions.INVENTORY_READ)
  reconciliation(@Request() req: ExRequest, @Query('warehouseId') warehouseId?: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.reconcile(actor, warehouseId);
  }

  // ---- postings ------------------------------------------------------------

  @Post('stock/receipts')
  @Roles(Permissions.INVENTORY_MANAGE)
  postReceipt(@Request() req: ExRequest, @Body() dto: PostReceiptDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.postReceipt(actor, dto);
  }

  @Post('stock/issues')
  @Roles(Permissions.INVENTORY_MANAGE)
  createIssue(@Request() req: ExRequest, @Body() dto: CreateIssueDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.createIssue(actor, dto);
  }

  @Get('stock/issues')
  @Roles(Permissions.INVENTORY_READ)
  listIssues(@Request() req: ExRequest, @Query() query: InventoryPageQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listIssues(actor, {}, query.page ?? 1, query.pageSize ?? 50);
  }

  @Post('stock/adjustments')
  @Roles(Permissions.INVENTORY_MANAGE)
  createAdjustment(@Request() req: ExRequest, @Body() dto: CreateAdjustmentDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.createAdjustment(actor, dto);
  }

  @Get('stock/adjustments')
  @Roles(Permissions.INVENTORY_READ)
  listAdjustments(@Request() req: ExRequest, @Query() query: InventoryPageQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listAdjustments(actor, {}, query.page ?? 1, query.pageSize ?? 50);
  }

  @Post('stock/movements/:id/reverse')
  @Roles(Permissions.INVENTORY_MANAGE)
  reverse(
    @Request() req: ExRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReverseMovementDto
  ) {
    const actor = resolveInventoryActor(req);
    return this.stock.reverseMovement(actor, id, dto.note);
  }

  // ---- transfers -----------------------------------------------------------

  /**
   * The transfer register. `status` is the design's own filter vocabulary (the four chips
   * above the table) and it is applied by the DATABASE — the screen never filters a page of
   * rows it already has, which would report a count that only describes page one.
   */
  @Get('transfers')
  @Roles(Permissions.INVENTORY_READ)
  listTransfers(@Request() req: ExRequest, @Query() query: ListTransfersQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listTransfers(
      actor,
      { status: query.status },
      query.page ?? 1,
      query.pageSize ?? 50
    );
  }

  /**
   * THE TRANSFERS SCREEN'S KPI STRIP — and WHY ITS PATH IS PREFIXED WITH `stock/`.
   *
   * Every figure is a fact about this ledger's transfer register, and the feature that gates
   * this controller (`INVENTORY_FEATURE.STOCK`) is the one it belongs to. The prefix is not
   * cosmetic: `transfers/:id` is a UUID route in this same controller, so a sibling literal
   * (`transfers/overview`) would only resolve while it stayed declared ABOVE it — a route whose
   * correctness depends on declaration order is a trap left for the next edit. `stock/...` cannot
   * collide with any id.
   *
   * It takes NO query parameters: the strip is a month/status pulse of the register, not a
   * filtered view (see `StockService.transfersOverview`).
   */
  @Get('stock/transfers/overview')
  @Roles(Permissions.INVENTORY_READ)
  transfersOverview(@Request() req: ExRequest) {
    const actor = resolveInventoryActor(req);
    return this.stock.transfersOverview(actor);
  }

  @Post('transfers')
  @Roles(Permissions.INVENTORY_MANAGE)
  createTransfer(@Request() req: ExRequest, @Body() dto: CreateTransferDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.createTransfer(actor, dto);
  }

  @Get('transfers/:id')
  @Roles(Permissions.INVENTORY_READ)
  findTransfer(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.findTransfer(actor, id);
  }

  @Post('transfers/:id/dispatch')
  @Roles(Permissions.INVENTORY_MANAGE)
  dispatchTransfer(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.dispatchTransfer(actor, id);
  }

  @Post('transfers/:id/receive')
  @Roles(Permissions.INVENTORY_MANAGE)
  receiveTransfer(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.receiveTransfer(actor, id);
  }

  /**
   * CENTRAL-TRASH DELETE — DRAFT transfers only. `DELETE` (not a `cancel` POST):
   * cancel is a business transition that keeps a CANCELLED row in the register;
   * this removes the draft from every operational view into Central Trash,
   * where a handler-based restore can bring it back. Same manage permission.
   */
  @Delete('transfers/:id')
  @Roles(Permissions.INVENTORY_MANAGE)
  deleteTransfer(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.deleteTransfer(actor, id);
  }

  @Post('transfers/:id/cancel')
  @Roles(Permissions.INVENTORY_MANAGE)
  cancelTransfer(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.cancelTransfer(actor, id);
  }

  // ---- stock counts ---------------------------------------------------------

  /**
   * The sessions register. `status`, `warehouseId` and `search` are the design's own
   * filter bar and are applied by the DATABASE — the screen never filters a page of
   * rows it already has, which would report a count that only describes page one.
   */
  @Get('stock-counts')
  @Roles(Permissions.INVENTORY_READ)
  listCounts(@Request() req: ExRequest, @Query() query: ListCountsQueryDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.listCounts(
      actor,
      { status: query.status, warehouseId: query.warehouseId, search: query.search },
      query.page ?? 1,
      query.pageSize ?? 50
    );
  }

  /**
   * THE COUNTS SCREEN'S KPI STRIP — and why its path is prefixed with `stock/`.
   * `stock-counts/:id` is a UUID route in this same controller, so a sibling literal
   * (`stock-counts/overview`) would only resolve while it stayed declared ABOVE it;
   * `stock/...` cannot collide with any id (the same trap `stock/transfers/overview`
   * documents). It takes NO query parameters: the strip is a lifecycle/variance pulse
   * of the register, not a filtered view.
   */
  @Get('stock/stock-counts/overview')
  @Roles(Permissions.INVENTORY_READ)
  countsOverview(@Request() req: ExRequest) {
    const actor = resolveInventoryActor(req);
    return this.stock.countsOverview(actor);
  }

  @Post('stock-counts')
  @Roles(Permissions.INVENTORY_MANAGE)
  createCount(@Request() req: ExRequest, @Body() dto: CreateStockCountDto) {
    const actor = resolveInventoryActor(req);
    return this.stock.createCount(actor, dto);
  }

  @Get('stock-counts/:id')
  @Roles(Permissions.INVENTORY_READ)
  findCount(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.findCount(actor, id);
  }

  @Post('stock-counts/:id/lines/:lineId/count')
  @Roles(Permissions.INVENTORY_MANAGE)
  enterCountLine(
    @Request() req: ExRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Body() dto: EnterCountLineDto
  ) {
    const actor = resolveInventoryActor(req);
    return this.stock.enterCountLine(actor, id, lineId, dto.countedQty);
  }

  @Post('stock-counts/:id/post')
  @Roles(Permissions.INVENTORY_APPROVE)
  postCount(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.postCount(actor, id);
  }

  @Delete('stock-counts/:id')
  @Roles(Permissions.INVENTORY_MANAGE)
  deleteCount(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.deleteCount(actor, id);
  }

  /**
   * «توقف جلسه»: closes an OPEN session without writing any ledger rows — a session
   * that never posted only forfeits its entered figures. `inventory.manage`, the same
   * privilege as count data-entry; posting a count's variances stays `approve`-only.
   */
  @Post('stock-counts/:id/cancel')
  @Roles(Permissions.INVENTORY_MANAGE)
  cancelCount(@Request() req: ExRequest, @Param('id', ParseUUIDPipe) id: string) {
    const actor = resolveInventoryActor(req);
    return this.stock.cancelCount(actor, id);
  }
}
