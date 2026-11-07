import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { TRASH_HANDLERS } from '../../../trash/trash-handler.contract';
import { TrashService } from '../../../trash/trash.service';
import type {
  InventoryItem,
  MovementsOverview,
  StockAdjustment,
  StockCount,
  StockIssue,
  StockMovement,
  StockOverview,
  StockStats,
  StockTransfer,
  TransfersOverview,
} from './stock-types';
import type { Warehouse } from '../warehouse/warehouse-types';
import type { InventoryActor } from '../inventory-actor';
import { InventoryAuditGateway } from '../inventory-audit.gateway';
import { InventoryIdentityGateway } from '../inventory-identity.gateway';
import { INVENTORY_AUDIT_RESOURCE } from '../inventory.constants';
import { InventoryUnitOfWork } from '../database/inventory-transaction';
import { ItemRepository } from '../item/item.repository';
import { InventoryChangeFanout } from '../inventory-realtime';
import { Optional } from '@nestjs/common';
import { WarehouseRepository } from '../warehouse/warehouse.repository';
import { StockRepository } from './stock.repository';
import {
  absQuantity,
  addQuantity,
  compareQuantity,
  isZeroQuantity,
  multiplyQuantity,
  negateQuantity,
  quantityFromNumber,
} from './quantity-math';

/**
 * Phase W1: every stock business rule.
 *
 * OWNERSHIP, AS EVERY COMMERCE/FINANCIAL SERVICE STATES IT
 * -------------------------------------------------------
 * The service orchestrates; `StockRepository`, `ItemRepository` and
 * `WarehouseRepository` own the statements; `InventoryUnitOfWork` is the only
 * transaction. Validation happens BEFORE the unit of work opens for reads
 * that cannot change between them (item exists and is stocked, warehouse is
 * active, unit is declared) and INSIDE it for anything concurrent (the
 * balance decrement carries its guard in the predicate — the only correct
 * place for an availability check).
 *
 * THE INVARIANTS, STATED
 * ----------------------
 *   - A movement and its balance delta commit together or not at all (uow).
 *   - A ledger row posts ONCE per (sourceType, sourceId, kind): the unique
 *     index turns a retry into a P2002 → 409, never a second movement.
 *   - A decrement posts only when `onHand >= qty` holds inside the update —
 *     negative stock is structurally impossible, and concurrent over-issue is
 *     answered with 409 by the loser.
 *   - A reversal is a REVERSAL row plus the opposite delta; the unique index
 *     on `reversesMovementId` compensates a movement at most once.
 *   - An issue cannot exceed available stock. `available = onHand - reserved
 *     - blocked`, and with reservations not yet implemented `onHand` is the
 *     whole guard — stated here so the contract change is visible when
 *     reservations land.
 *   - A transfer never increases destination stock at request creation:
 *     DISPATCH decrements the source (in-transit), RECEIVE increments the
 *     destination — quantity is conserved between the two ledger rows.
 *
 * THE OPAQUE SOURCE REFERENCE
 * ---------------------------
 * `sourceType`/`sourceId` come from the caller — e.g. a Commerce integration
 * posting `('commerce.receipt', <receipt id>)`. Inventory deliberately does
 * NOT validate the referenced operation inside another module's database:
 * there is no cross-database FK and none is invented. The posting caller owns
 * that validation; Inventory owns the guarantee that the reference posts at
 * most once.
 */

/** The same structural check the Commerce repositories use — no generated-client
 * import in a service. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

export class InsufficientStockError extends ConflictException {
  constructor(itemId: string, warehouseId: string) {
    super(`Insufficient stock for item ${itemId} in warehouse ${warehouseId}.`);
  }
}

export class DuplicatePostingError extends ConflictException {
  constructor(sourceType: string, sourceId: string, kind: string) {
    super(
      `A ${kind} movement already exists for ${sourceType} ${sourceId}; the operation is idempotent and was not repeated.`
    );
  }
}

interface TrackingFields {
  lotNumber?: string;
  serialNumber?: string;
  expiryDate?: string;
}

@Injectable()
export class StockService {
  private readonly logger = new Logger(StockService.name);

  constructor(
    private readonly stock: StockRepository,
    private readonly items: ItemRepository,
    private readonly warehouses: WarehouseRepository,
    private readonly uow: InventoryUnitOfWork,
    private readonly audit: InventoryAuditGateway,
    private readonly identity: InventoryIdentityGateway,
    /** Live fan-out; optional so spec constructors stay positional-safe. */
    @Optional() private readonly fanout?: InventoryChangeFanout,
    /** Central Trash registry — optional like the other cross-module seams. */
    @Optional() private readonly trash?: TrashService,
    @Optional()
    @Inject(TRASH_HANDLERS)
    private readonly trashHandlers?: {
      register(t: string, h: import('../../../trash/trash-handler.contract').TrashHandler): void;
    }
  ) {}

  onModuleInit() {
    this.trashHandlers?.register('STOCK_COUNT_OPEN', {
      restore: async (actor, id) => {
        const res = await this.stock.restoreTrashedCount(actor.tenantId ?? '', id);
        if (res.count === 0) throw new NotFoundException('Count no longer restorable.');
      },
      preview: async (actor, id) => {
        const row = await this.stock.findTrashedCount(actor.tenantId ?? '', id);
        if (!row) throw new NotFoundException('Count no longer viewable.');
        return {
          warehouse: row.warehouse?.name ?? '',
          status: row.status,
          lineCount: row._count?.lines ?? 0,
          note: row.note ?? null,
          createdAt: row.createdAt,
        };
      },
      listTrashed: async (limit) => {
        const rows = await this.stock.listTrashedCounts(limit);
        return rows.map((r) => ({
          entityId: r.id,
          tenantId: r.tenantId,
          deletedById: r.deletedByUserId ?? null,
          title: `شمارش ${r.warehouse?.name ?? ''}`,
        }));
      },
    });
    this.trashHandlers?.register('STOCK_TRANSFER_DRAFT', {
      restore: async (actor, id) => {
        // A trashed DRAFT flips back through a guarded update — a second
        // restore or a foreign-tenant id sees count 0, not a silent unhide.
        const r = await this.stock.restoreTrashedTransfer(actor.tenantId ?? '', id);
        if (r.count === 0) throw new NotFoundException('Transfer no longer restorable.');
      },
      preview: async (actor, id) => {
        const row = await this.stock.findTrashedTransfer(actor.tenantId ?? '', id);
        if (!row) throw new NotFoundException('Transfer no longer viewable.');
        return {
          title: `انتقال ${row.item?.name ?? row.itemId}`,
          quantity: row.quantity.toString(),
          unit: row.unit,
          itemName: row.item?.name ?? row.itemId,
          fromWarehouse: row.fromWarehouse?.name ?? row.fromWarehouseId,
          toWarehouse: row.toWarehouse?.name ?? row.toWarehouseId,
          note: row.note,
          createdAt: row.createdAt,
        };
      },

      listTrashed: async (limit) => {
        const rows = await this.stock.listTrashedTransfers(limit);
        return rows.map((r) => ({
          entityId: r.id,
          tenantId: r.tenantId,
          deletedById: r.deletedByUserId ?? null,
          title: `انتقال ${r.item?.name ?? r.itemId}`,
        }));
      },
    });
  }

  // -------------------------------------------------------------------------
  // SHARED VALIDATION
  // -------------------------------------------------------------------------

  private async stockedItem(actor: InventoryActor, itemId: string): Promise<InventoryItem> {
    const item = await this.items.findById(actor.tenantId, itemId);
    if (!item) throw new NotFoundException('Item not found.');
    if (item.itemType !== 'STOCKED') {
      throw new BadRequestException(
        `Item ${item.sku} is ${item.itemType}; only STOCKED items appear on stock movements.`
      );
    }
    if (item.status !== 'ACTIVE') {
      throw new BadRequestException(`Item ${item.sku} is inactive.`);
    }
    return item;
  }

  private async activeWarehouse(actor: InventoryActor, warehouseId: string): Promise<Warehouse> {
    const warehouse = await this.warehouses.findById(actor.tenantId, warehouseId);
    if (!warehouse) throw new NotFoundException('Warehouse not found.');
    if (warehouse.status !== 'ACTIVE') {
      throw new BadRequestException(`Warehouse ${warehouse.code} is inactive.`);
    }
    return warehouse;
  }

  /** Returns the locationId the ledger stores ("" = warehouse-level). */
  private async locationKey(
    actor: InventoryActor,
    warehouseId: string,
    locationId: string | undefined
  ): Promise<string> {
    if (!locationId) return '';
    const location = await this.warehouses.findLocationInWarehouse(
      actor.tenantId,
      warehouseId,
      locationId
    );
    if (!location) {
      throw new NotFoundException('Location not found in the given warehouse.');
    }
    if (location.status !== 'ACTIVE') {
      throw new BadRequestException(`Location ${location.code} is inactive.`);
    }
    return location.id;
  }

  /** The ONLY conversion path: base unit ratio 1, else a declared ItemUnit. */
  private async baseQuantityOf(
    actor: InventoryActor,
    item: InventoryItem,
    quantity: string,
    unit: string
  ): Promise<string> {
    if (unit === item.baseUnit) return quantity;
    const declared = await this.items.findUnit(actor.tenantId, item.id, unit);
    if (!declared) {
      throw new BadRequestException(
        `Unit "${unit}" is not declared for item ${item.sku}; only the base unit or a governed ratio may move stock.`
      );
    }
    return multiplyQuantity(quantity, declared.ratioToBase.toString());
  }

  /** Tracking-policy checks every poster applies to a signed quantity. */
  private assertTracking(
    item: InventoryItem,
    fields: TrackingFields,
    quantity: string,
    inbound: boolean
  ) {
    if (item.trackingMode === 'LOT' && !fields.lotNumber?.trim()) {
      throw new BadRequestException(`Item ${item.sku} is lot-tracked; lotNumber is required.`);
    }
    if (item.trackingMode === 'SERIAL') {
      if (!fields.serialNumber?.trim()) {
        throw new BadRequestException(
          `Item ${item.sku} is serial-tracked; serialNumber is required.`
        );
      }
      if (compareQuantity(absQuantity(quantity), '1') !== 0) {
        throw new BadRequestException(
          `Item ${item.sku} is serial-tracked; each movement carries exactly one serial unit.`
        );
      }
    }
    if (item.expiryTracked && inbound && !fields.expiryDate?.trim()) {
      throw new BadRequestException(
        `Item ${item.sku} is expiry-tracked; expiryDate is required on inbound.`
      );
    }
  }

  private auditWrite(actor: InventoryActor, act: Parameters<InventoryAuditGateway['record']>[1]) {
    return this.audit.record(actor, act);
  }

  // -------------------------------------------------------------------------
  // RECEIPTS — inbound posting, idempotent on (sourceType, sourceId)
  // -------------------------------------------------------------------------

  async postReceipt(
    actor: InventoryActor,
    dto: {
      itemId: string;
      warehouseId: string;
      locationId?: string;
      quantity: number;
      unit: string;
      sourceType: string;
      sourceId: string;
      lotNumber?: string;
      serialNumber?: string;
      expiryDate?: string;
      note?: string;
    }
  ): Promise<StockMovement> {
    const item = await this.stockedItem(actor, dto.itemId);
    await this.activeWarehouse(actor, dto.warehouseId);
    const locationId = await this.locationKey(actor, dto.warehouseId, dto.locationId);
    const quantity = quantityFromNumber(dto.quantity);
    const baseQuantity = await this.baseQuantityOf(actor, item, quantity, dto.unit);
    this.assertTracking(item, dto, quantity, true);

    try {
      const movement = await this.uow.run(async (tx) => {
        const row = await this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: 'RECEIPT',
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity,
          unit: dto.unit,
          baseQuantity,
          lotNumber: dto.lotNumber,
          serialNumber: dto.serialNumber,
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null,
          sourceType: dto.sourceType,
          sourceId: dto.sourceId,
          note: dto.note,
          recordedByUserId: actor.userId,
        });
        await this.stock.addToBalance(
          tx,
          { tenantId: actor.tenantId, itemId: item.id, warehouseId: dto.warehouseId, locationId },
          baseQuantity
        );
        return row;
      });
      await this.auditWrite(actor, {
        action: 'inventory.stock.receipt',
        resource: INVENTORY_AUDIT_RESOURCE.MOVEMENT,
        resourceId: movement.id,
        newValue: {
          kind: movement.kind,
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity,
          unit: dto.unit,
          sourceType: dto.sourceType,
          sourceId: dto.sourceId,
        },
      });
      await this.fanout?.emit(actor, 'stock', movement.id);
      return movement;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicatePostingError(dto.sourceType, dto.sourceId, 'RECEIPT');
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // ISSUES — outbound posting with an in-predicate availability guard
  // -------------------------------------------------------------------------

  async createIssue(
    actor: InventoryActor,
    dto: {
      itemId: string;
      warehouseId: string;
      locationId?: string;
      quantity: number;
      unit: string;
      issuedTo: string;
      lotNumber?: string;
      serialNumber?: string;
      note?: string;
    }
  ): Promise<StockIssue> {
    const item = await this.stockedItem(actor, dto.itemId);
    await this.activeWarehouse(actor, dto.warehouseId);
    const locationId = await this.locationKey(actor, dto.warehouseId, dto.locationId);
    const quantity = quantityFromNumber(dto.quantity);
    const baseQuantity = await this.baseQuantityOf(actor, item, quantity, dto.unit);
    this.assertTracking(item, dto, quantity, false);

    const issue = await this.uow.run(async (tx) => {
      const cell = {
        tenantId: actor.tenantId,
        itemId: item.id,
        warehouseId: dto.warehouseId,
        locationId,
      };
      const decremented = await this.stock.subtractFromBalance(tx, cell, baseQuantity);
      if (decremented.count === 0) {
        throw new InsufficientStockError(item.id, dto.warehouseId);
      }
      const row = await this.stock.createIssue(
        actor.tenantId,
        {
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity,
          unit: dto.unit,
          baseQuantity,
          issuedTo: dto.issuedTo.trim(),
          lotNumber: dto.lotNumber,
          serialNumber: dto.serialNumber,
          note: dto.note,
          createdByUserId: actor.userId,
        },
        tx
      );
      const movement = await this.stock.appendMovement(tx, {
        tenantId: actor.tenantId,
        kind: 'ISSUE',
        itemId: item.id,
        warehouseId: dto.warehouseId,
        locationId,
        quantity: negateQuantity(quantity),
        unit: dto.unit,
        baseQuantity: negateQuantity(baseQuantity),
        lotNumber: dto.lotNumber,
        serialNumber: dto.serialNumber,
        sourceType: 'inventory.issue',
        sourceId: row.id,
        note: dto.note,
        recordedByUserId: actor.userId,
      });
      await this.stock.linkIssueMovement(tx, actor.tenantId, row.id, movement.id);
      return { ...row, movementId: movement.id };
    });
    await this.auditWrite(actor, {
      action: 'inventory.stock.issue',
      resource: INVENTORY_AUDIT_RESOURCE.ISSUE,
      resourceId: issue.id,
      newValue: {
        itemId: item.id,
        warehouseId: dto.warehouseId,
        quantity,
        unit: dto.unit,
        issuedTo: dto.issuedTo.trim(),
      },
    });
    await this.fanout?.emit(actor, 'stock', issue.id);
    return issue;
  }

  /**
   * Outbound posting for cross-context integration (Commerce receipt
   * compensations and dispatched supplier returns): the SAME guarded
   * decrement + idempotent append as `createIssue`, but the caller states the
   * business kind and the source reference — there is no issue record, the
   * source document IS the audit.
   *
   * `kind` is deliberately narrow: only outbound kinds a source document may
   * claim. Idempotency is the ledger's `(sourceType, sourceId, kind)` unique —
   * a retry with the same key answers 409 DuplicatePostingError, which the
   * integration layer reads as "already posted", not as a failure.
   */
  async postOutbound(
    actor: InventoryActor,
    dto: {
      itemId: string;
      warehouseId: string;
      locationId?: string;
      quantity: number;
      unit: string;
      kind: 'ISSUE' | 'SUPPLIER_RETURN';
      sourceType: string;
      sourceId: string;
      lotNumber?: string;
      serialNumber?: string;
      note?: string;
    }
  ): Promise<StockMovement> {
    const item = await this.stockedItem(actor, dto.itemId);
    await this.activeWarehouse(actor, dto.warehouseId);
    const locationId = await this.locationKey(actor, dto.warehouseId, dto.locationId);
    const quantity = quantityFromNumber(dto.quantity);
    const baseQuantity = await this.baseQuantityOf(actor, item, quantity, dto.unit);
    this.assertTracking(item, dto, quantity, false);

    try {
      const movement = await this.uow.run(async (tx) => {
        const cell = {
          tenantId: actor.tenantId,
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
        };
        const decremented = await this.stock.subtractFromBalance(tx, cell, baseQuantity);
        if (decremented.count === 0) {
          throw new InsufficientStockError(item.id, dto.warehouseId);
        }
        return this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: dto.kind,
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity: negateQuantity(quantity),
          unit: dto.unit,
          baseQuantity: negateQuantity(baseQuantity),
          lotNumber: dto.lotNumber,
          serialNumber: dto.serialNumber,
          sourceType: dto.sourceType,
          sourceId: dto.sourceId,
          note: dto.note,
          recordedByUserId: actor.userId,
        });
      });
      await this.auditWrite(actor, {
        action: `inventory.stock.${dto.kind === 'SUPPLIER_RETURN' ? 'supplier-return' : 'outbound'}`,
        resource: INVENTORY_AUDIT_RESOURCE.MOVEMENT,
        resourceId: movement.id,
        newValue: {
          kind: movement.kind,
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity,
          unit: dto.unit,
          sourceType: dto.sourceType,
          sourceId: dto.sourceId,
        },
      });
      await this.fanout?.emit(actor, 'stock', movement.id);
      return movement;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicatePostingError(dto.sourceType, dto.sourceId, dto.kind);
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // ADJUSTMENTS — signed, reason-coded, guarded on the negative side
  // -------------------------------------------------------------------------

  async createAdjustment(
    actor: InventoryActor,
    dto: {
      itemId: string;
      warehouseId: string;
      locationId?: string;
      quantity: number;
      unit: string;
      reason: StockAdjustment['reason'];
      lotNumber?: string;
      serialNumber?: string;
      note?: string;
    }
  ): Promise<StockAdjustment> {
    if (dto.quantity === 0) {
      throw new BadRequestException('An adjustment quantity of zero is not a correction.');
    }
    const item = await this.stockedItem(actor, dto.itemId);
    await this.activeWarehouse(actor, dto.warehouseId);
    const locationId = await this.locationKey(actor, dto.warehouseId, dto.locationId);
    const quantity = quantityFromNumber(dto.quantity);
    const baseQuantity = await this.baseQuantityOf(actor, item, quantity, dto.unit);
    this.assertTracking(item, dto, quantity, compareQuantity(quantity, '0') > 0);

    const adjustment = await this.uow.run(async (tx) => {
      const cell = {
        tenantId: actor.tenantId,
        itemId: item.id,
        warehouseId: dto.warehouseId,
        locationId,
      };
      if (compareQuantity(baseQuantity, '0') < 0) {
        const decremented = await this.stock.subtractFromBalance(
          tx,
          cell,
          absQuantity(baseQuantity)
        );
        if (decremented.count === 0) {
          throw new InsufficientStockError(item.id, dto.warehouseId);
        }
      } else {
        await this.stock.addToBalance(tx, cell, baseQuantity);
      }
      const row = await this.stock.createAdjustment(
        actor.tenantId,
        {
          itemId: item.id,
          warehouseId: dto.warehouseId,
          locationId,
          quantity,
          unit: dto.unit,
          baseQuantity,
          reason: dto.reason,
          note: dto.note,
          lotNumber: dto.lotNumber,
          serialNumber: dto.serialNumber,
          createdByUserId: actor.userId,
        },
        tx
      );
      const movement = await this.stock.appendMovement(tx, {
        tenantId: actor.tenantId,
        kind: 'ADJUSTMENT',
        itemId: item.id,
        warehouseId: dto.warehouseId,
        locationId,
        quantity,
        unit: dto.unit,
        baseQuantity,
        lotNumber: dto.lotNumber,
        serialNumber: dto.serialNumber,
        sourceType: 'inventory.adjustment',
        sourceId: row.id,
        note: `${dto.reason}${dto.note ? ` — ${dto.note}` : ''}`,
        recordedByUserId: actor.userId,
      });
      await this.stock.linkAdjustmentMovement(tx, actor.tenantId, row.id, movement.id);
      return { ...row, movementId: movement.id };
    });
    await this.auditWrite(actor, {
      action: 'inventory.stock.adjustment',
      resource: INVENTORY_AUDIT_RESOURCE.ADJUSTMENT,
      resourceId: adjustment.id,
      newValue: {
        itemId: item.id,
        warehouseId: dto.warehouseId,
        quantity,
        unit: dto.unit,
        reason: dto.reason,
      },
    });
    await this.fanout?.emit(actor, 'stock', adjustment.id);
    return adjustment;
  }

  // -------------------------------------------------------------------------
  // REVERSALS — a compensating row, never an edit
  // -------------------------------------------------------------------------

  async reverseMovement(
    actor: InventoryActor,
    movementId: string,
    note?: string
  ): Promise<StockMovement> {
    const original = await this.stock.findMovement(actor.tenantId, movementId);
    if (!original) throw new NotFoundException('Movement not found.');
    if (original.kind === 'REVERSAL') {
      throw new BadRequestException(
        'A reversal row is not itself reversed; correct the original act instead.'
      );
    }

    const quantity = original.quantity.toString();
    const baseQuantity = original.baseQuantity.toString();

    try {
      const reversal = await this.uow.run(async (tx) => {
        const cell = {
          tenantId: actor.tenantId,
          itemId: original.itemId,
          warehouseId: original.warehouseId,
          locationId: original.locationId,
        };
        const reversedBase = negateQuantity(baseQuantity);
        if (compareQuantity(reversedBase, '0') < 0) {
          const decremented = await this.stock.subtractFromBalance(
            tx,
            cell,
            absQuantity(reversedBase)
          );
          if (decremented.count === 0) {
            throw new InsufficientStockError(original.itemId, original.warehouseId);
          }
        } else {
          await this.stock.addToBalance(tx, cell, reversedBase);
        }
        return this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: 'REVERSAL',
          itemId: original.itemId,
          warehouseId: original.warehouseId,
          locationId: original.locationId,
          quantity: negateQuantity(quantity),
          unit: original.unit,
          baseQuantity: reversedBase,
          lotNumber: original.lotNumber,
          serialNumber: original.serialNumber,
          expiryDate: original.expiryDate,
          sourceType: 'inventory.reversal',
          sourceId: original.id,
          reversesMovementId: original.id,
          note: note ?? `Reversal of ${original.kind} ${original.id}`,
          recordedByUserId: actor.userId,
        });
      });
      await this.auditWrite(actor, {
        action: 'inventory.stock.reversal',
        resource: INVENTORY_AUDIT_RESOURCE.MOVEMENT,
        resourceId: reversal.id,
        newValue: { reversesMovementId: original.id, kind: original.kind },
      });
      await this.fanout?.emit(actor, 'stock', reversal.id);
      return reversal;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(
          'This movement is already compensated; a reversal posts at most once.'
        );
      }
      throw error;
    }
  }

  // -------------------------------------------------------------------------
  // TRANSFERS — in-transit is a state, not a shortcut
  // -------------------------------------------------------------------------

  async createTransfer(
    actor: InventoryActor,
    dto: {
      itemId: string;
      fromWarehouseId: string;
      fromLocationId?: string;
      toWarehouseId: string;
      toLocationId?: string;
      quantity: number;
      unit: string;
      lotNumber?: string;
      serialNumber?: string;
      note?: string;
    }
  ): Promise<StockTransfer> {
    const item = await this.stockedItem(actor, dto.itemId);
    await this.activeWarehouse(actor, dto.fromWarehouseId);
    await this.activeWarehouse(actor, dto.toWarehouseId);
    const fromLocationId = await this.locationKey(actor, dto.fromWarehouseId, dto.fromLocationId);
    const toLocationId = await this.locationKey(actor, dto.toWarehouseId, dto.toLocationId);
    if (dto.fromWarehouseId === dto.toWarehouseId && fromLocationId === toLocationId) {
      throw new BadRequestException('A transfer to the same warehouse cell is not a transfer.');
    }
    const quantity = quantityFromNumber(dto.quantity);
    const baseQuantity = await this.baseQuantityOf(actor, item, quantity, dto.unit);
    this.assertTracking(item, dto, quantity, false);

    const transfer = await this.stock.createTransfer(actor.tenantId, {
      itemId: item.id,
      quantity,
      unit: dto.unit,
      baseQuantity,
      lotNumber: dto.lotNumber,
      serialNumber: dto.serialNumber,
      fromWarehouseId: dto.fromWarehouseId,
      fromLocationId,
      toWarehouseId: dto.toWarehouseId,
      toLocationId,
      note: dto.note,
      createdByUserId: actor.userId,
    });
    await this.auditWrite(actor, {
      action: 'inventory.transfer.create',
      resource: INVENTORY_AUDIT_RESOURCE.TRANSFER,
      resourceId: transfer.id,
      newValue: {
        itemId: item.id,
        fromWarehouseId: dto.fromWarehouseId,
        toWarehouseId: dto.toWarehouseId,
        quantity,
        unit: dto.unit,
      },
    });
    await this.fanout?.emit(actor, 'transfer', transfer.id);
    return transfer;
  }

  /** DISPATCH: source decremented, TRANSFER_OUT posted, status → DISPATCHED —
   * all inside one transaction; destination is NOT touched. */
  async dispatchTransfer(actor: InventoryActor, transferId: string): Promise<StockTransfer> {
    const transfer = await this.stock.findTransfer(actor.tenantId, transferId);
    if (!transfer) throw new NotFoundException('Transfer not found.');
    if (transfer.status !== 'DRAFT') {
      throw new ConflictException(`Transfer is ${transfer.status}; only DRAFT can be dispatched.`);
    }

    try {
      await this.uow.run(async (tx) => {
        const decremented = await this.stock.subtractFromBalance(
          tx,
          {
            tenantId: actor.tenantId,
            itemId: transfer.itemId,
            warehouseId: transfer.fromWarehouseId,
            locationId: transfer.fromLocationId,
          },
          transfer.baseQuantity.toString()
        );
        if (decremented.count === 0) {
          throw new InsufficientStockError(transfer.itemId, transfer.fromWarehouseId);
        }
        await this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: 'TRANSFER_OUT',
          itemId: transfer.itemId,
          warehouseId: transfer.fromWarehouseId,
          locationId: transfer.fromLocationId,
          quantity: negateQuantity(transfer.quantity.toString()),
          unit: transfer.unit,
          baseQuantity: negateQuantity(transfer.baseQuantity.toString()),
          lotNumber: transfer.lotNumber,
          serialNumber: transfer.serialNumber,
          sourceType: 'inventory.transfer',
          sourceId: transfer.id,
          note: transfer.note,
          recordedByUserId: actor.userId,
        });
        const flipped = await this.stock.setTransferStatus(
          tx,
          actor.tenantId,
          transfer.id,
          'DRAFT',
          {
            status: 'DISPATCHED',
            dispatchedByUserId: actor.userId,
            dispatchedAt: new Date(),
          }
        );
        if (flipped.count === 0) {
          throw new ConflictException(
            'Transfer was concurrently dispatched; state was not repeated.'
          );
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicatePostingError('inventory.transfer', transfer.id, 'TRANSFER_OUT');
      }
      throw error;
    }
    await this.auditWrite(actor, {
      action: 'inventory.transfer.dispatch',
      resource: INVENTORY_AUDIT_RESOURCE.TRANSFER,
      resourceId: transfer.id,
      oldValue: { status: 'DRAFT' },
      newValue: { status: 'DISPATCHED' },
    });
    await this.fanout?.emit(actor, 'transfer', transfer.id);
    return { ...transfer, status: 'DISPATCHED' };
  }

  /** RECEIVE: destination incremented, TRANSFER_IN posted, status → RECEIVED. */
  async receiveTransfer(actor: InventoryActor, transferId: string): Promise<StockTransfer> {
    const transfer = await this.stock.findTransfer(actor.tenantId, transferId);
    if (!transfer) throw new NotFoundException('Transfer not found.');
    if (transfer.status !== 'DISPATCHED') {
      throw new ConflictException(
        `Transfer is ${transfer.status}; only DISPATCHED can be received.`
      );
    }

    try {
      await this.uow.run(async (tx) => {
        await this.stock.addToBalance(
          tx,
          {
            tenantId: actor.tenantId,
            itemId: transfer.itemId,
            warehouseId: transfer.toWarehouseId,
            locationId: transfer.toLocationId,
          },
          transfer.baseQuantity.toString()
        );
        await this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: 'TRANSFER_IN',
          itemId: transfer.itemId,
          warehouseId: transfer.toWarehouseId,
          locationId: transfer.toLocationId,
          quantity: transfer.quantity.toString(),
          unit: transfer.unit,
          baseQuantity: transfer.baseQuantity.toString(),
          lotNumber: transfer.lotNumber,
          serialNumber: transfer.serialNumber,
          sourceType: 'inventory.transfer',
          sourceId: transfer.id,
          note: transfer.note,
          recordedByUserId: actor.userId,
        });
        const flipped = await this.stock.setTransferStatus(
          tx,
          actor.tenantId,
          transfer.id,
          'DISPATCHED',
          {
            status: 'RECEIVED',
            receivedByUserId: actor.userId,
            receivedAt: new Date(),
          }
        );
        if (flipped.count === 0) {
          throw new ConflictException(
            'Transfer was concurrently received; state was not repeated.'
          );
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DuplicatePostingError('inventory.transfer', transfer.id, 'TRANSFER_IN');
      }
      throw error;
    }
    await this.auditWrite(actor, {
      action: 'inventory.transfer.receive',
      resource: INVENTORY_AUDIT_RESOURCE.TRANSFER,
      resourceId: transfer.id,
      oldValue: { status: 'DISPATCHED' },
      newValue: { status: 'RECEIVED' },
    });
    await this.fanout?.emit(actor, 'transfer', transfer.id);
    return { ...transfer, status: 'RECEIVED' };
  }

  async cancelTransfer(actor: InventoryActor, transferId: string): Promise<StockTransfer> {
    const transfer = await this.stock.findTransfer(actor.tenantId, transferId);
    if (!transfer) throw new NotFoundException('Transfer not found.');
    if (transfer.status !== 'DRAFT') {
      // A dispatched transfer is physically in transit; the honest cancel is a
      // return transfer after receipt, not a status flip that would orphan
      // the in-transit quantity.
      throw new ConflictException(
        `Transfer is ${transfer.status}; only a DRAFT can be cancelled — receive it first, then transfer back.`
      );
    }
    await this.uow.run(async (tx) => {
      const flipped = await this.stock.setTransferStatus(tx, actor.tenantId, transfer.id, 'DRAFT', {
        status: 'CANCELLED',
        cancelledAt: new Date(),
      });
      if (flipped.count === 0) {
        throw new ConflictException(
          'Transfer state changed concurrently; cancellation not repeated.'
        );
      }
    });
    await this.auditWrite(actor, {
      action: 'inventory.transfer.cancel',
      resource: INVENTORY_AUDIT_RESOURCE.TRANSFER,
      resourceId: transfer.id,
      oldValue: { status: 'DRAFT' },
      newValue: { status: 'CANCELLED' },
    });
    await this.fanout?.emit(actor, 'transfer', transfer.id);
    return { ...transfer, status: 'CANCELLED' };
  }

  /**
   * CENTRAL-TRASH SOFT DELETE — DRAFT transfers only. A draft never moved any
   * stock, so hiding it is reversible bookkeeping, not a ledger event; anything
   * past DRAFT is refused because it carries real TRANSFER_OUT/IN movements.
   * The guarded updateMany makes a concurrent dispatch-or-delete lose cleanly.
   * Cross-database note: TrashItem lives in core_db, so registration is a
   * post-commit best-effort call (same pattern as BLOG_POST) — the soft delete
   * itself is authoritative.
   */
  async deleteTransfer(actor: InventoryActor, transferId: string): Promise<void> {
    const transfer = await this.stock.findTransfer(actor.tenantId, transferId);
    if (!transfer) throw new NotFoundException('Transfer not found.');
    if (transfer.status !== 'DRAFT') {
      throw new ConflictException(
        `Transfer is ${transfer.status}; only a DRAFT can be moved to trash — cancel or finalize it first.`
      );
    }
    const res = await this.stock.softDeleteTransfer(actor.tenantId, transferId, actor.userId);
    if (res.count === 0) {
      throw new ConflictException('Transfer state changed concurrently; deletion not repeated.');
    }
    await this.auditWrite(actor, {
      action: 'inventory.transfer.trash',
      resource: INVENTORY_AUDIT_RESOURCE.TRANSFER,
      resourceId: transferId,
      newValue: { deletedAt: new Date() },
    });
    try {
      const item = await this.items.findById?.(actor.tenantId, transfer.itemId);
      // One immediate retry inside the request; the reconcile sweep is the
      // durable backstop if core_db stays unreachable.
      await this.trash?.registerDeleted(
        { userId: actor.userId ?? '', tenantId: actor.tenantId },
        {
          entityType: 'STOCK_TRANSFER_DRAFT',
          entityId: transferId,
          title: item?.name ? `انتقال ${item.name}` : `انتقال ${transfer.itemId}`,
        }
      );
    } catch (firstErr) {
      try {
        await this.trash?.registerDeleted(
          { userId: actor.userId ?? '', tenantId: actor.tenantId },
          {
            entityType: 'STOCK_TRANSFER_DRAFT',
            entityId: transferId,
            title: `انتقال ${transfer.itemId}`,
          }
        );
      } catch (err) {
        // Durable failure: deletedByUserId is persisted on the row itself, so
        // TrashReconcileService can re-register the card with correct
        // attribution on its next sweep — the deletion is never stranded.
        this.logger.warn(
          {
            transferId,
            tenantId: actor.tenantId,
            err: (err as Error).message ?? (firstErr as Error).message,
          },
          'TrashItem registration failed after retry — reconcile sweep will heal the card'
        );
      }
    }
    await this.fanout?.emit(actor, 'transfer', transferId);
  }

  // -------------------------------------------------------------------------
  // STOCK COUNTS — snapshot, count, post variances
  // -------------------------------------------------------------------------

  async createCount(
    actor: InventoryActor,
    dto: {
      warehouseId: string;
      note?: string;
      lines: Array<{ itemId: string; locationId?: string }>;
    }
  ): Promise<StockCount> {
    await this.activeWarehouse(actor, dto.warehouseId);
    const lines = [];
    const seen = new Set<string>();
    for (const line of dto.lines) {
      const item = await this.stockedItem(actor, line.itemId);
      const locationId = await this.locationKey(actor, dto.warehouseId, line.locationId);
      const key = `${item.id}|${locationId}`;
      if (seen.has(key)) {
        throw new BadRequestException(`Item ${item.sku} is counted twice in one session.`);
      }
      seen.add(key);
      const balance = await this.stock.findBalance(
        actor.tenantId,
        item.id,
        dto.warehouseId,
        locationId
      );
      lines.push({
        itemId: item.id,
        locationId,
        expectedQty: balance?.onHand.toString() ?? '0',
      });
    }
    const count = await this.stock.createCount(actor.tenantId, {
      warehouseId: dto.warehouseId,
      note: dto.note,
      createdByUserId: actor.userId,
      lines,
    });
    await this.auditWrite(actor, {
      action: 'inventory.count.create',
      resource: INVENTORY_AUDIT_RESOURCE.COUNT,
      resourceId: count.id,
      newValue: { warehouseId: dto.warehouseId, lineCount: lines.length },
    });
    await this.fanout?.emit(actor, 'count', count.id);
    return count;
  }

  async enterCountLine(
    actor: InventoryActor,
    countId: string,
    lineId: string,
    countedQty: number
  ): Promise<void> {
    const count = await this.stock.findCount(actor.tenantId, countId);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (count.status !== 'OPEN') {
      throw new ConflictException(`Count is ${count.status}; entries are closed.`);
    }
    const line = count.lines.find((l) => l.id === lineId);
    if (!line) throw new NotFoundException('Count line not found.');
    const counted = quantityFromNumber(countedQty);
    const variance = addQuantity(counted, negateQuantity(line.expectedQty.toString()));
    const updated = await this.stock.enterCounted(
      undefined,
      actor.tenantId,
      countId,
      lineId,
      counted,
      variance
    );
    if (updated.count === 0) {
      throw new ConflictException(
        'This line is already counted; a count entry is not editable — post a variance or start a recount.'
      );
    }
    await this.fanout?.emit(actor, 'count', countId);
  }

  /** POST: every non-zero variance becomes a COUNT_VARIANCE movement plus a
   * balance delta, inside one transaction; status flips OPEN→POSTED guarded. */
  async postCount(actor: InventoryActor, countId: string): Promise<StockCount> {
    const count = await this.stock.findCount(actor.tenantId, countId);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (count.status !== 'OPEN') {
      throw new ConflictException(`Count is ${count.status}; only OPEN can be posted.`);
    }
    const uncounted = count.lines.filter((l) => l.countedQty === null);
    if (uncounted.length > 0) {
      throw new BadRequestException(`${uncounted.length} line(s) are not yet counted.`);
    }

    await this.uow.run(async (tx) => {
      for (const line of count.lines) {
        const variance = line.variance!.toString();
        if (isZeroQuantity(variance)) {
          await this.stock.markCountLinePosted(tx, actor.tenantId, line.id, null);
          continue;
        }
        const movement = await this.stock.appendMovement(tx, {
          tenantId: actor.tenantId,
          kind: 'COUNT_VARIANCE',
          itemId: line.itemId,
          warehouseId: count.warehouseId,
          locationId: line.locationId,
          quantity: variance,
          unit: line.item.baseUnit,
          baseQuantity: variance,
          sourceType: 'inventory.count',
          sourceId: line.id,
          note: `Stock count ${count.id}`,
          recordedByUserId: actor.userId,
        });
        const cell = {
          tenantId: actor.tenantId,
          itemId: line.itemId,
          warehouseId: count.warehouseId,
          locationId: line.locationId,
        };
        if (compareQuantity(variance, '0') < 0) {
          const decremented = await this.stock.subtractFromBalance(tx, cell, absQuantity(variance));
          if (decremented.count === 0) {
            throw new InsufficientStockError(line.itemId, count.warehouseId);
          }
        } else {
          await this.stock.addToBalance(tx, cell, variance);
        }
        await this.stock.markCountLinePosted(tx, actor.tenantId, line.id, movement.id);
      }
      const flipped = await this.stock.setCountStatus(tx, actor.tenantId, count.id, 'OPEN', {
        status: 'POSTED',
        postedByUserId: actor.userId,
        postedAt: new Date(),
      });
      if (flipped.count === 0) {
        throw new ConflictException('Count was concurrently posted; variances were not reposted.');
      }
    });
    await this.auditWrite(actor, {
      action: 'inventory.count.post',
      resource: INVENTORY_AUDIT_RESOURCE.COUNT,
      resourceId: count.id,
      oldValue: { status: 'OPEN' },
      newValue: { status: 'POSTED' },
    });
    await this.fanout?.emit(actor, 'count', countId);
    return this.stock.findCount(actor.tenantId, countId) as Promise<StockCount>;
  }

  /**
   * CENTRAL-TRASH SOFT DELETE — OPEN counts only. An OPEN count has posted no
   * movements (snapshot lives inside its own lines, untouched by deleting the
   * header), so hiding the header is reversible bookkeeping. POSTED counts
   * created variance movements — irreversible, refused. The guarded updateMany
   * keeps a concurrent post/delete race honest.
   */
  async deleteCount(actor: InventoryActor, countId: string) {
    const count = await this.stock.findCount(actor.tenantId, countId);
    if (!count) throw new NotFoundException('Count not found.');
    if (count.status !== 'OPEN') {
      throw new ConflictException(
        `Count is ${count.status}; only an OPEN count can be moved to trash.`
      );
    }
    const res = await this.stock.softDeleteCount(actor.tenantId, countId, actor.userId ?? null);
    if (res.count === 0)
      throw new ConflictException('Count state changed concurrently; deletion not repeated.');
    await this.auditWrite(actor, {
      action: 'inventory.count.trash',
      resource: INVENTORY_AUDIT_RESOURCE.MOVEMENT,
      resourceId: countId,
      newValue: { deletedAt: new Date() },
    });
    try {
      await this.trash?.registerDeleted(
        { userId: actor.userId ?? '', tenantId: actor.tenantId },
        { entityType: 'STOCK_COUNT_OPEN', entityId: countId, title: 'شمارش موجودی' }
      );
    } catch {
      try {
        await this.trash?.registerDeleted(
          { userId: actor.userId ?? '', tenantId: actor.tenantId },
          { entityType: 'STOCK_COUNT_OPEN', entityId: countId, title: 'شمارش موجودی' }
        );
      } catch {
        /* reconcile sweep heals the card */
      }
    }
  }

  // -------------------------------------------------------------------------
  // READS
  // -------------------------------------------------------------------------

  listMovements(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listMovements']>[1],
    page: number,
    pageSize: number
  ) {
    return this.stock.listMovements(actor.tenantId, filters, page, pageSize);
  }

  async listBalances(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listBalances']>[1],
    page: number,
    pageSize: number
  ) {
    const result = await this.stock.listBalances(actor.tenantId, filters, page, pageSize);
    return {
      ...result,
      items: result.items.map((row) => ({
        ...row,
        // THE AVAILABILITY CONTRACT, DEFINED ONCE: available = onHand - reserved - blocked.
        available: addQuantity(
          addQuantity(row.onHand.toString(), negateQuantity(row.reserved.toString())),
          negateQuantity(row.blocked.toString())
        ),
      })),
    };
  }

  /**
   * THE STOCK SCREEN'S KPI STRIP — `GET /inventory/stock/overview`.
   *
   * THE ONE RULE THIS METHOD OWNS is `available = onHand − reserved − blocked`, computed
   * with the SAME two helpers the per-row contract above uses (`addQuantity` /
   * `negateQuantity`), so the strip's total and the rows under it are one definition read
   * twice rather than two implementations that can drift.
   *
   * `Decimal(18,4)` LEAVES THE SYSTEM HERE, converted once — exactly as in `stats` — because
   * the wire speaks numbers to a chart and to a formatter. The scope the repository applies
   * is the caller's tenant plus the view's own `warehouseId`/`search`, never a scope this
   * boundary invents.
   */
  async overview(
    actor: InventoryActor,
    filters: Parameters<StockRepository['overview']>[1]
  ): Promise<StockOverview> {
    const projection = await this.stock.overview(actor.tenantId, filters);
    const available = addQuantity(
      addQuantity(projection.quantities.onHand, negateQuantity(projection.quantities.reserved)),
      negateQuantity(projection.quantities.blocked)
    );
    return {
      ...projection,
      quantities: {
        onHand: Number(projection.quantities.onHand),
        reserved: Number(projection.quantities.reserved),
        blocked: Number(projection.quantities.blocked),
        available: Number(available),
      },
    };
  }

  listTransfers(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listTransfers']>[1],
    page: number,
    pageSize: number
  ) {
    return this.stock.listTransfers(actor.tenantId, filters, page, pageSize);
  }

  /**
   * THE TRANSFERS SCREEN'S KPI STRIP — `GET /inventory/stock/transfers/overview`.
   *
   * SCOPE: the actor's tenant, and nothing else. The strip's four captions are month and status
   * facts («کل انتقالات ماه جاری», «اقلام در حال ترانزیت», «پیشنویس‌های معلق ارسال», «تحویل
   * موفق»), not properties of a filter — a card reading «پیشنویس‌ها: ۰» while the table below it
   * was filtered to «در راه» would be a caption contradicting its own screen, which is the exact
   * class of lie the stock strip's filter-sharing contract exists to prevent. So this read takes
   * no filters (the same shape `stats` documents) and the four status counts always partition
   * `total`, so the strip stays checkable against itself.
   *
   * NO DECIMAL EGRESS, and therefore no conversion step: every figure is a `count`. That is why
   * this method is a pass-through where `overview` had to convert — there is no storage format
   * for a caller to re-parse, and inventing one would be a second definition of nothing.
   */
  async transfersOverview(actor: InventoryActor): Promise<TransfersOverview> {
    return this.stock.transfersOverview(actor.tenantId);
  }

  /**
   * THE LEDGER SCREEN'S KPI STRIP — `GET /inventory/stock/movements/overview`.
   *
   * SCOPE: the actor's tenant and nothing else. The strip's captions are facts about TODAY and
   * about the LEDGER («کل تراکنش‌های امروز», «اصلاحات و برگشت ثبت»), not properties of the
   * table's filter — a strip that followed the search box would print «کل تراکنش‌های امروز: ۰»
   * while the ledger underneath plainly held a day of rows. So this read takes no filters, the
   * same shape `transfersOverview` documents, and the screen stays free to filter its table.
   *
   * THE ONE THING THIS BOUNDARY OWNS IS THE `Decimal(18,4)` EGRESS: the three Σ figures leave the
   * datastore as strings and become numbers here, exactly once — a formatter and a percentage
   * cannot compute with the storage format. Every count arrives as a count and leaves as one.
   */
  async movementsOverview(actor: InventoryActor): Promise<MovementsOverview> {
    const projection = await this.stock.movementsOverview(actor.tenantId);
    return {
      ...projection,
      today: {
        ...projection.today,
        inboundQuantity: Number(projection.today.inboundQuantity),
        outboundQuantity: Number(projection.today.outboundQuantity),
      },
      ledger: {
        ...projection.ledger,
        netQuantity: Number(projection.ledger.netQuantity),
      },
    };
  }

  listIssues(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listIssues']>[1],
    page: number,
    pageSize: number
  ) {
    return this.stock.listIssues(actor.tenantId, filters, page, pageSize);
  }

  listAdjustments(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listAdjustments']>[1],
    page: number,
    pageSize: number
  ) {
    return this.stock.listAdjustments(actor.tenantId, filters, page, pageSize);
  }

  /**
   * THE COUNTS REGISTER — `GET /inventory/stock-counts`.
   *
   * EVERY ROW LEAVES WITH ITS «مسئول شمارش» RESOLVED, in ONE batched read for the
   * whole page — the identity projection is a rendering aid, so a person who left
   * (or a machine-context `system` row) resolves to `counter: null` and the screen
   * renders its own fallback rather than an error.
   */
  async listCounts(
    actor: InventoryActor,
    filters: Parameters<StockRepository['listCounts']>[1],
    page: number,
    pageSize: number
  ) {
    const result = await this.stock.listCounts(actor.tenantId, filters, page, pageSize);
    const profiles = await this.identity.profilesFor(
      result.items.map((row) => row.createdByUserId)
    );
    return {
      ...result,
      items: result.items.map((row) => ({
        ...row,
        counter: profiles.get(row.createdByUserId) ?? null,
      })),
    };
  }

  /**
   * THE COUNTS SCREEN'S KPI STRIP — `GET /inventory/stock/stock-counts/overview`.
   *
   * SCOPE: the actor's tenant and nothing else; the strip takes no filters, the same
   * shape `transfersOverview` documents, because its captions name lifecycle and
   * variance facts, not properties of the table's filter.
   *
   * `accuracy` is the match ratio over POSTED sessions' counted lines — `null` when
   * no posted line exists yet, so the card says «بدون داده» instead of printing ۱۰۰٪
   * on an empty denominator. `netVariance` is the Σ the datastore already computed;
   * this boundary is the one place it stops being a `Decimal(18,4)` string.
   */
  async countsOverview(actor: InventoryActor) {
    const projection = await this.stock.countsOverview(actor.tenantId);
    const byStatus = new Map(projection.grouped.map((g) => [g.status as string, g._count._all]));
    const countedLines = projection.matched + projection.surplus + projection.shortage;
    return {
      sessions: {
        total: projection.grouped.reduce((sum, g) => sum + g._count._all, 0),
        open: byStatus.get('OPEN') ?? 0,
        posted: byStatus.get('POSTED') ?? 0,
        cancelled: byStatus.get('CANCELLED') ?? 0,
      },
      accuracy: {
        countedLines,
        matchedLines: projection.matched,
        percent: countedLines > 0 ? (projection.matched / countedLines) * 100 : null,
      },
      variance: {
        net: Number(projection.netVariance ?? 0),
        surplusLines: projection.surplus,
        shortageLines: projection.shortage,
      },
      lastPosted: projection.lastPosted
        ? {
            postedAt: projection.lastPosted.postedAt,
            warehouseId: projection.lastPosted.warehouseId,
            warehouseCode: projection.lastPosted.warehouse?.code ?? null,
            warehouseName: projection.lastPosted.warehouse?.name ?? null,
          }
        : null,
    };
  }

  /**
   * CANCEL A COUNT SESSION — the design's «توقف جلسه» control.
   *
   * ONLY AN `OPEN` SESSION CAN BE CANCELLED: a POSTED one already wrote its variance
   * movements, and a CANCELLED one is terminal — the flip is guarded in the predicate
   * (`status: 'OPEN'`), so two concurrent cancels cannot both report success. Cancelling
   * writes NO ledger rows: a session that never posted only forfeits its entered figures.
   */
  async cancelCount(actor: InventoryActor, countId: string): Promise<StockCount> {
    const count = await this.stock.findCount(actor.tenantId, countId);
    if (!count) throw new NotFoundException('Stock count not found.');
    if (count.status !== 'OPEN') {
      throw new ConflictException(`Count is ${count.status}; only OPEN can be cancelled.`);
    }
    const flipped = await this.stock.setCountStatus(undefined, actor.tenantId, countId, 'OPEN', {
      status: 'CANCELLED',
    });
    if (flipped.count === 0) {
      throw new ConflictException('Count was concurrently closed; it was not cancelled twice.');
    }
    await this.auditWrite(actor, {
      action: 'inventory.count.cancel',
      resource: INVENTORY_AUDIT_RESOURCE.COUNT,
      resourceId: countId,
      oldValue: { status: 'OPEN' },
      newValue: { status: 'CANCELLED' },
    });
    return this.stock.findCount(actor.tenantId, countId) as Promise<StockCount>;
  }

  /**
   * THE WAREHOUSE DASHBOARD AGGREGATE — `GET /inventory/stats`.
   *
   * WHICH LAYER ANSWERS WHICH FIGURE, STATED HERE BECAUSE THE SPLIT IS THE DESIGN:
   *   - the layer counts are the datastore's business, and `StockRepository.stats`
   *     answers them as `count`/`groupBy` statements over this tenant's rows;
   *   - `alerts.driftedCells` is an ACCOUNTING RULE (Σ ledger versus the stored
   *     projection), and that rule already has exactly one implementation —
   *     `reconcile` below. Re-deriving it for the dashboard would create a second
   *     one, and two implementations of one rule eventually disagree, so this
   *     method calls `reconcile` and takes its `drifted.length`. The dashboard's
   *     alert card and the reconciliation screen therefore cannot report different
   *     numbers, because they are not different code.
   *     THE COST IS REAL AND DELIBERATE: a full-tenant reconciliation is the same
   *     read one click away on that screen, and it issues grouped statements, never
   *     a statement per cell. If a tenant ever grows past what one dashboard load
   *     should pay for, the fix belongs here — a cached figure or a narrower scope —
   *     and not in a second drift computation;
   *   - the donut's ordering and `share` ratio are presentation arithmetic on the
   *     Decimal strings the repository returns, so they belong to this boundary:
   *     the chart receives plain numbers and never has to parse a `Decimal`.
   *
   * `Decimal(18,4)` leaves the system HERE, converted once. Every figure that
   * stays an integer count is passed through untouched.
   */
  async stats(actor: InventoryActor): Promise<StockStats> {
    const [projection, reconciliation] = await Promise.all([
      this.stock.stats(actor.tenantId),
      this.reconcile(actor),
    ]);

    // Σ over the slices IS the denominator of every `share` in this response —
    // computed once, so the ratios of one chart always add up to the same whole.
    const slices = projection.distribution
      .map((cell) => ({ ...cell, onHand: Number(cell.onHand) }))
      // A non-finite or non-positive group contributes no share of anything: it
      // holds nothing to be a fraction OF, and a NaN reaching the chart's CSS would
      // paint nothing at all.
      .filter((cell) => Number.isFinite(cell.onHand) && cell.onHand > 0);
    const totalOnHand = slices.reduce((sum, cell) => sum + cell.onHand, 0);

    return {
      ...projection,
      alerts: { ...projection.alerts, driftedCells: reconciliation.drifted.length },
      distribution: slices
        // Heaviest first — a donut's first slice is its story — and the code
        // tie-break keeps two equal warehouses from swapping places between two
        // requests, which would make the legend flicker for no data reason.
        .sort((left, right) => right.onHand - left.onHand || left.code.localeCompare(right.code))
        .map((cell) => ({
          warehouseId: cell.warehouseId,
          code: cell.code,
          name: cell.name,
          onHand: cell.onHand,
          share: totalOnHand > 0 ? cell.onHand / totalOnHand : 0,
        })),
    };
  }

  findTransfer(actor: InventoryActor, id: string) {
    return this.stock.findTransfer(actor.tenantId, id);
  }

  findCount(actor: InventoryActor, id: string) {
    return this.stock.findCount(actor.tenantId, id);
  }

  /**
   * RECONCILIATION: recomputes Σ ledger per balance cell and compares it with
   * the stored projection. The ledger is the truth; a drifted row is reported
   * with both figures, never silently corrected from a read.
   */
  async reconcile(actor: InventoryActor, warehouseId?: string) {
    const [sums, balances] = await Promise.all([
      this.stock.ledgerSums(actor.tenantId, warehouseId),
      this.stock.listAllBalances(actor.tenantId, warehouseId),
    ]);
    const cells = new Map<
      string,
      { itemId: string; warehouseId: string; locationId: string; ledger: string; stored: string }
    >();
    for (const s of sums) {
      cells.set(`${s.itemId}|${s.warehouseId}|${s.locationId}`, {
        itemId: s.itemId,
        warehouseId: s.warehouseId,
        locationId: s.locationId,
        ledger: s.sum,
        stored: '0',
      });
    }
    for (const b of balances) {
      const key = `${b.itemId}|${b.warehouseId}|${b.locationId}`;
      const cell = cells.get(key) ?? {
        itemId: b.itemId,
        warehouseId: b.warehouseId,
        locationId: b.locationId,
        ledger: '0',
        stored: '0',
      };
      cell.stored = b.onHand.toString();
      cells.set(key, cell);
    }
    const rows = [...cells.values()].map((cell) => ({
      ...cell,
      drift: addQuantity(cell.stored, negateQuantity(cell.ledger)),
      balanced: compareQuantity(cell.stored, cell.ledger) === 0,
    }));
    return {
      checked: rows.length,
      balanced: rows.filter((r) => r.balanced).length,
      drifted: rows.filter((r) => !r.balanced),
    };
  }
}
