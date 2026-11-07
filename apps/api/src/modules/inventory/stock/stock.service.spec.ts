import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { StockService, DuplicatePostingError, InsufficientStockError } from './stock.service';
import type { InventoryActor } from '../inventory-actor';

/**
 * Phase W1: the stock rules, proven against the service's REAL orchestration —
 * a faked repository and audit spy, the house pattern. The important answers:
 * idempotency translates P2002 to 409, the guarded decrement refuses over-issue,
 * a transfer never touches the destination before dispatch, and tracking
 * policies are enforced.
 */

const actor: InventoryActor = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  requestId: 'req-1',
  ip: null,
  userAgent: null,
};

const ITEM = {
  id: 'item-1',
  tenantId: 'tenant-1',
  sku: 'SKU-1',
  name: 'Bolt M8',
  description: null,
  itemType: 'STOCKED' as const,
  baseUnit: 'عدد',
  trackingMode: 'NONE' as const,
  expiryTracked: false,
  status: 'ACTIVE' as const,
  createdByUserId: 'u',
  updatedByUserId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  units: [],
};

const WAREHOUSE = {
  id: 'wh-1',
  tenantId: 'tenant-1',
  code: 'WH-01',
  name: 'Main',
  description: null,
  address: null,
  status: 'ACTIVE' as const,
  createdByUserId: 'u',
  updatedByUserId: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  locations: [],
  movements: [],
  balances: [],
  outboundTransfers: [],
  inboundTransfers: [],
  issues: [],
  adjustments: [],
  counts: [],
};

function p2002(): Error {
  return Object.assign(new Error('unique violation'), { code: 'P2002' });
}

function makeDeps() {
  const stock = {
    findMovement: jest.fn(),
    listMovements: jest.fn(),
    listBalances: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    findBalance: jest.fn().mockResolvedValue(null),
    ledgerSums: jest.fn().mockResolvedValue([]),
    listAllBalances: jest.fn().mockResolvedValue([]),
    overview: jest.fn().mockResolvedValue({
      items: { total: 0, active: 0, stocked: 0, registeredToday: 0 },
      cells: { total: 0, holding: 0, shortage: 0 },
      quantities: { onHand: '0', reserved: '0', blocked: '0' },
      issues: { total: 0 },
    }),
    appendMovement: jest.fn().mockImplementation((_tx, data) =>
      Promise.resolve({
        id: `mov-${data.kind}`,
        ...data,
        postedAt: new Date(),
        createdAt: new Date(),
      })
    ),
    addToBalance: jest.fn().mockResolvedValue({}),
    subtractFromBalance: jest.fn().mockResolvedValue({ count: 1 }),
    subtractBlockedFromBalance: jest.fn(),
    createTransfer: jest.fn().mockImplementation((_t, data) =>
      Promise.resolve({
        id: 'transfer-1',
        tenantId: 'tenant-1',
        status: 'DRAFT',
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
    ),
    findTransfer: jest.fn(),
    listTransfers: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    transfersOverview: jest.fn().mockResolvedValue({
      total: 0,
      thisMonth: 0,
      lastMonth: 0,
      draft: 0,
      inTransit: 0,
      received: 0,
      cancelled: 0,
    }),
    movementsOverview: jest.fn().mockResolvedValue({
      today: {
        total: 0,
        yesterday: 0,
        inboundQuantity: '0',
        outboundQuantity: '0',
        corrections: 0,
        sourceWarehouses: 0,
      },
      ledger: { entries: 0, netQuantity: '0' },
    }),
    setTransferStatus: jest.fn().mockResolvedValue({ count: 1 }),
    softDeleteTransfer: jest.fn().mockResolvedValue({ count: 1 }),
    restoreTrashedTransfer: jest.fn().mockResolvedValue({ count: 1 }),
    findTrashedTransfer: jest.fn(),
    listTrashedTransfers: jest.fn().mockResolvedValue([]),
    createIssue: jest
      .fn()
      .mockImplementation((_t, data) =>
        Promise.resolve({ id: 'issue-1', ...data, createdAt: new Date() })
      ),
    listIssues: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    createAdjustment: jest
      .fn()
      .mockImplementation((_t, data) =>
        Promise.resolve({ id: 'adj-1', ...data, createdAt: new Date() })
      ),
    listAdjustments: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    createCount: jest.fn(),
    findCount: jest.fn(),
    listCounts: jest.fn().mockResolvedValue({ items: [], total: 0 }),
    enterCounted: jest.fn().mockResolvedValue({ count: 1 }),
    markCountLinePosted: jest.fn().mockResolvedValue({ count: 1 }),
    setCountStatus: jest.fn().mockResolvedValue({ count: 1 }),
    linkIssueMovement: jest.fn().mockResolvedValue({ count: 1 }),
    linkAdjustmentMovement: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const items = {
    findById: jest.fn().mockResolvedValue(ITEM),
    findBySku: jest.fn(),
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    setStatus: jest.fn(),
    addUnit: jest.fn(),
    findUnit: jest.fn().mockResolvedValue(null),
  };
  const warehouses = {
    findById: jest.fn().mockResolvedValue(WAREHOUSE),
    findByCode: jest.fn(),
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    setStatus: jest.fn(),
    hasStock: jest.fn().mockResolvedValue(false),
    hasOpenTransfer: jest.fn().mockResolvedValue(false),
    listLocations: jest.fn(),
    findLocation: jest.fn(),
    findLocationByCode: jest.fn(),
    findLocationInWarehouse: jest.fn(),
    createLocation: jest.fn(),
    updateLocation: jest.fn(),
    locationHasStock: jest.fn().mockResolvedValue(false),
  };
  const uow = {
    run: jest.fn().mockImplementation(async (work: (tx: object) => Promise<unknown>) => work({})),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  // The identity port — a read-side rendering aid; specs stand it up empty so a
  // count row's «مسئول شمارش» resolves to `counter: null` unless a spec seeds it.
  const identity = { profilesFor: jest.fn().mockResolvedValue(new Map()) };
  const service = new StockService(
    stock as never,
    items as never,
    warehouses as never,
    uow as never,
    audit as never,
    identity as never
  );
  return { service, stock, items, warehouses, uow, audit, identity };
}

describe('StockService — receipts', () => {
  it('posts a receipt as a ledger row plus a balance increment inside one unit of work', async () => {
    const { service, stock, audit } = makeDeps();
    const movement = await service.postReceipt(actor, {
      itemId: 'item-1',
      warehouseId: 'wh-1',
      quantity: 10,
      unit: 'عدد',
      sourceType: 'commerce.receipt',
      sourceId: 'receipt-9',
    });
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'RECEIPT',
        sourceType: 'commerce.receipt',
        sourceId: 'receipt-9',
        baseQuantity: '10.0000',
      })
    );
    expect(stock.addToBalance).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      '10.0000'
    );
    expect(audit.record).toHaveBeenCalled();
    expect(movement.kind).toBe('RECEIPT');
  });

  it('translates a duplicate posting attempt into a 409, never a second movement', async () => {
    const { service, stock } = makeDeps();
    stock.appendMovement.mockRejectedValueOnce(p2002());
    await expect(
      service.postReceipt(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 10,
        unit: 'عدد',
        sourceType: 'commerce.receipt',
        sourceId: 'receipt-9',
      })
    ).rejects.toBeInstanceOf(DuplicatePostingError);
  });

  it('refuses an undeclared unit — never silently reinterprets it', async () => {
    const { service, items } = makeDeps();
    items.findUnit.mockResolvedValueOnce(null);
    await expect(
      service.postReceipt(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 2,
        unit: 'کارتن',
        sourceType: 'commerce.receipt',
        sourceId: 'receipt-1',
      })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(items.findUnit).toHaveBeenCalledWith('tenant-1', 'item-1', 'کارتن');
  });

  it('converts through the declared ratio into base quantity', async () => {
    const { service, stock, items } = makeDeps();
    items.findUnit.mockResolvedValueOnce({ ratioToBase: '12' });
    await service.postReceipt(actor, {
      itemId: 'item-1',
      warehouseId: 'wh-1',
      quantity: 2,
      unit: 'کارتن',
      sourceType: 'commerce.receipt',
      sourceId: 'receipt-2',
    });
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ baseQuantity: '24.0000' })
    );
  });

  it('refuses a NON_STOCKED item outright', async () => {
    const { service, items } = makeDeps();
    items.findById.mockResolvedValueOnce({ ...ITEM, itemType: 'NON_STOCKED' });
    await expect(
      service.postReceipt(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 1,
        unit: 'عدد',
        sourceType: 'x',
        sourceId: 'y',
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces lot tracking', async () => {
    const { service, items } = makeDeps();
    items.findById.mockResolvedValueOnce({ ...ITEM, trackingMode: 'LOT' });
    await expect(
      service.postReceipt(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 1,
        unit: 'عدد',
        sourceType: 'x',
        sourceId: 'y',
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces serial tracking with quantity exactly one', async () => {
    const { service, items } = makeDeps();
    items.findById.mockResolvedValueOnce({ ...ITEM, trackingMode: 'SERIAL' });
    await expect(
      service.postReceipt(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 5,
        unit: 'عدد',
        serialNumber: 'SN-1',
        sourceType: 'x',
        sourceId: 'y',
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('StockService — issues', () => {
  it('refuses an over-issue when the guarded decrement finds no stock', async () => {
    const { service, stock } = makeDeps();
    stock.subtractFromBalance.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.createIssue(actor, {
        itemId: 'item-1',
        warehouseId: 'wh-1',
        quantity: 100,
        unit: 'عدد',
        issuedTo: 'تولید',
      })
    ).rejects.toBeInstanceOf(InsufficientStockError);
  });

  it('posts a NEGATIVE quantity ledger row and links the issue to it', async () => {
    const { service, stock } = makeDeps();
    await service.createIssue(actor, {
      itemId: 'item-1',
      warehouseId: 'wh-1',
      quantity: 3,
      unit: 'عدد',
      issuedTo: 'تولید',
    });
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'ISSUE', quantity: '-3.0000', sourceType: 'inventory.issue' })
    );
    expect(stock.linkIssueMovement).toHaveBeenCalled();
  });
});

describe('StockService — transfers', () => {
  it('does not touch destination stock at creation', async () => {
    const { service, stock } = makeDeps();
    await service.createTransfer(actor, {
      itemId: 'item-1',
      fromWarehouseId: 'wh-1',
      toWarehouseId: 'wh-2',
      quantity: 5,
      unit: 'عدد',
    });
    expect(stock.addToBalance).not.toHaveBeenCalled();
    expect(stock.appendMovement).not.toHaveBeenCalled();
  });

  it('dispatch decrements the source, posts TRANSFER_OUT and flips status in one tx', async () => {
    const { service, stock } = makeDeps();
    stock.findTransfer.mockResolvedValueOnce({
      id: 'transfer-1',
      status: 'DRAFT',
      itemId: 'item-1',
      quantity: '5',
      baseQuantity: '5',
      unit: 'عدد',
      fromWarehouseId: 'wh-1',
      fromLocationId: '',
      toWarehouseId: 'wh-2',
      toLocationId: '',
      lotNumber: null,
      serialNumber: null,
      note: null,
    });
    const result = await service.dispatchTransfer(actor, 'transfer-1');
    expect(stock.subtractFromBalance).toHaveBeenCalled();
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'TRANSFER_OUT', sourceId: 'transfer-1' })
    );
    expect(stock.setTransferStatus).toHaveBeenCalledWith(
      expect.anything(),
      'tenant-1',
      'transfer-1',
      'DRAFT',
      expect.objectContaining({ status: 'DISPATCHED' })
    );
    expect(result.status).toBe('DISPATCHED');
  });

  it('receive posts TRANSFER_IN and increments the destination', async () => {
    const { service, stock } = makeDeps();
    stock.findTransfer.mockResolvedValueOnce({
      id: 'transfer-1',
      status: 'DISPATCHED',
      itemId: 'item-1',
      quantity: '5',
      baseQuantity: '5',
      unit: 'عدد',
      fromWarehouseId: 'wh-1',
      fromLocationId: '',
      toWarehouseId: 'wh-2',
      toLocationId: '',
      lotNumber: null,
      serialNumber: null,
      note: null,
    });
    const result = await service.receiveTransfer(actor, 'transfer-1');
    expect(stock.addToBalance).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ warehouseId: 'wh-2' }),
      '5'
    );
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'TRANSFER_IN' })
    );
    expect(result.status).toBe('RECEIVED');
  });

  it('refuses to cancel an in-transit transfer — the stock is physically moving', async () => {
    const { service, stock } = makeDeps();
    stock.findTransfer.mockResolvedValueOnce({ id: 't1', status: 'DISPATCHED' });
    await expect(service.cancelTransfer(actor, 't1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('StockService — reversals and counts', () => {
  it('a reversal posts a compensating row, never edits the original', async () => {
    const { service, stock } = makeDeps();
    stock.findMovement.mockResolvedValueOnce({
      id: 'mov-1',
      kind: 'RECEIPT',
      itemId: 'item-1',
      warehouseId: 'wh-1',
      locationId: '',
      quantity: '10',
      baseQuantity: '10',
      unit: 'عدد',
      lotNumber: null,
      serialNumber: null,
      expiryDate: null,
    });
    await service.reverseMovement(actor, 'mov-1');
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: 'REVERSAL',
        reversesMovementId: 'mov-1',
        quantity: '-10.0000',
      })
    );
    expect(stock.subtractFromBalance).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ warehouseId: 'wh-1' }),
      '10.0000'
    );
  });

  it('a REVERSAL row is not itself reversible', async () => {
    const { service, stock } = makeDeps();
    stock.findMovement.mockResolvedValueOnce({ id: 'm2', kind: 'REVERSAL' });
    await expect(service.reverseMovement(actor, 'm2')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('posts only non-zero variances and flips the count OPEN→POSTED guarded', async () => {
    const { service, stock } = makeDeps();
    stock.findCount.mockResolvedValue({
      id: 'count-1',
      tenantId: 'tenant-1',
      warehouseId: 'wh-1',
      status: 'OPEN',
      lines: [
        {
          id: 'l1',
          itemId: 'item-1',
          locationId: '',
          expectedQty: '10',
          countedQty: '8',
          variance: '-2.0000',
          movementId: null,
          item: ITEM,
        },
        {
          id: 'l2',
          itemId: 'item-2',
          locationId: '',
          expectedQty: '5',
          countedQty: '5',
          variance: '0',
          movementId: null,
          item: ITEM,
        },
      ],
    });
    await service.postCount(actor, 'count-1');
    expect(stock.appendMovement).toHaveBeenCalledTimes(1);
    expect(stock.appendMovement).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'COUNT_VARIANCE', quantity: '-2.0000' })
    );
    expect(stock.setCountStatus).toHaveBeenCalledWith(
      expect.anything(),
      'tenant-1',
      'count-1',
      'OPEN',
      expect.objectContaining({ status: 'POSTED' })
    );
  });

  it('refuses to post a count with uncounted lines', async () => {
    const { service, stock } = makeDeps();
    stock.findCount.mockResolvedValueOnce({
      id: 'count-1',
      status: 'OPEN',
      warehouseId: 'wh-1',
      lines: [{ id: 'l1', countedQty: null }],
    });
    await expect(service.postCount(actor, 'count-1')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('StockService — reconciliation and availability', () => {
  it('available = onHand - reserved - blocked, computed server-side', async () => {
    const { service, stock } = makeDeps();
    stock.listBalances.mockResolvedValueOnce({
      items: [
        {
          tenantId: 'tenant-1',
          itemId: 'item-1',
          warehouseId: 'wh-1',
          locationId: '',
          onHand: '10',
          reserved: '2',
          blocked: '1',
          updatedAt: new Date(),
        },
      ],
      total: 1,
    });
    const result = await service.listBalances(actor, {}, 1, 50);
    expect(result.items[0].available).toBe('7.0000');
  });

  it('reconciliation reports drift honestly', async () => {
    const { service, stock } = makeDeps();
    stock.ledgerSums.mockResolvedValueOnce([
      { itemId: 'item-1', warehouseId: 'wh-1', locationId: '', sum: '10' },
    ]);
    stock.listAllBalances.mockResolvedValueOnce([
      {
        tenantId: 'tenant-1',
        itemId: 'item-1',
        warehouseId: 'wh-1',
        locationId: '',
        onHand: '9',
        reserved: '0',
        blocked: '0',
        updatedAt: new Date(),
      },
    ]);
    const result = await service.reconcile(actor);
    expect(result.balanced).toBe(0);
    expect(result.drifted).toHaveLength(1);
    expect(result.drifted[0].drift).toBe('-1.0000');
  });
});

describe('StockService — the stock screen’s KPI strip', () => {
  /**
   * The strip above the ledger is a READ of one scope: `GET stock/overview`. These three tests
   * pin the two things a KPI gets wrong silently — the arithmetic the service does itself on
   * the repository's aggregate, and the scope it hands down to the database so the figures and
   * the rows under them cannot describe different views. The third is the empty tenant, where
   * a `null` sum has to become a number a stylesheet can print.
   */
  it('computes available from the repository’s aggregate, never from a page of rows', async () => {
    const { service, stock } = makeDeps();
    stock.overview.mockResolvedValueOnce({
      items: { total: 1494, active: 1490, stocked: 1480, registeredToday: 12 },
      cells: { total: 7, holding: 6, shortage: 1 },
      quantities: { onHand: '1500.0000', reserved: '80.0000', blocked: '6.0000' },
      issues: { total: 5 },
    });

    const overview = await service.overview(actor, {});

    expect(overview.quantities).toEqual({
      onHand: 1500,
      reserved: 80,
      blocked: 6,
      available: 1414,
    });
    // The counts are the repository's answer, untouched — including `items.*`, which is the
    // tenant's item master and is deliberately NOT narrowed by the screen's filter.
    expect(overview.items).toEqual({
      total: 1494,
      active: 1490,
      stocked: 1480,
      registeredToday: 12,
    });
    expect(overview.cells).toEqual({ total: 7, holding: 6, shortage: 1 });
    expect(overview.issues).toEqual({ total: 5 });
  });

  it('hands the strip’s filter down, so the numbers describe the rows beneath them', async () => {
    const { service, stock } = makeDeps();

    await service.overview(actor, { warehouseId: 'wh-1', search: 'بلبرینگ' });

    expect(stock.overview).toHaveBeenCalledWith('tenant-1', {
      warehouseId: 'wh-1',
      search: 'بلبرینگ',
    });
  });

  it('answers an empty view with numbers, not NaN', async () => {
    const { service } = makeDeps();
    const overview = await service.overview(actor, { warehouseId: 'wh-empty' });
    expect(overview.quantities).toEqual({ onHand: 0, reserved: 0, blocked: 0, available: 0 });
  });
});

describe('StockService — the transfers screen’s KPI strip', () => {
  /**
   * The strip above the transfer register is a READ of one scope: `GET stock/transfers/overview`.
   * Its four cards are month and status FACTS, not properties of the register's filter, so these
   * tests pin what a KPI gets wrong silently — the scope it is allowed to describe, and the
   * arithmetic its captions rest on. The last two are the honesty cases: the four status counts
   * must partition `total` (which is what lets the screen check the strip against itself), and an
   * empty tenant must answer zeros that a stylesheet can print rather than `NaN`.
   */
  it('hands down the tenant and nothing else — a caption may not describe a filtered page', async () => {
    const { service, stock } = makeDeps();

    await service.transfersOverview(actor);

    // ONE argument, because the repository read has no filter parameter: the trend caption cannot
    // be narrowed by the chip the user clicked, so it can never contradict the rows below it.
    expect(stock.transfersOverview).toHaveBeenCalledTimes(1);
    expect(stock.transfersOverview).toHaveBeenCalledWith('tenant-1');
    expect(stock.transfersOverview.mock.calls[0]).toHaveLength(1);
  });

  it('returns the repository’s counts untouched — every figure is a count, not a decimal', async () => {
    const { service, stock } = makeDeps();
    stock.transfersOverview.mockResolvedValueOnce({
      total: 148,
      thisMonth: 27,
      lastMonth: 24,
      draft: 4,
      inTransit: 27,
      received: 117,
      cancelled: 0,
    });

    const overview = await service.transfersOverview(actor);

    expect(overview).toEqual({
      total: 148,
      thisMonth: 27,
      lastMonth: 24,
      draft: 4,
      inTransit: 27,
      received: 117,
      cancelled: 0,
    });
    // No decimal egress, so no conversion step: what the database counted is what the cards print.
    expect(typeof overview.total).toBe('number');
  });

  it('returns four status counts that partition the total', async () => {
    const { service, stock } = makeDeps();
    stock.transfersOverview.mockResolvedValueOnce({
      total: 13,
      thisMonth: 5,
      lastMonth: 2,
      draft: 3,
      inTransit: 4,
      received: 5,
      cancelled: 1,
    });

    const overview = await service.transfersOverview(actor);

    expect(overview.draft + overview.inTransit + overview.received + overview.cancelled).toBe(
      overview.total
    );
  });

  it('answers an empty register with zeros, not NaN', async () => {
    const { service } = makeDeps();

    const overview = await service.transfersOverview(actor);

    expect(overview).toEqual({
      total: 0,
      thisMonth: 0,
      lastMonth: 0,
      draft: 0,
      inTransit: 0,
      received: 0,
      cancelled: 0,
    });
    // THE HONESTY CASE: the delivered card divides by `total`, so a bare `received / total` here
    // would print «NaN٪» on an empty register — which is why that card guards `total === 0` and
    // says «بدون انتقال ثبت‌شده» instead. This pins the denominator the guard exists to protect.
    expect(Number.isNaN(overview.received / overview.total)).toBe(true);
  });
});

describe('StockService — the ledger screen’s KPI strip', () => {
  /**
   * `GET inventory/stock/movements/overview` is the strip above the ledger TABLE, and the four
   * cards' honesty rests on two things this boundary owns: the SCOPE (tenant-only, so a caption
   * naming «امروز» cannot be narrowed by the search box) and the ONE conversion the wire needs
   * (the `Decimal(18,4)` Σ text → numbers, because a percentage and a formatter cannot compute
   * with the storage format). The list read next door takes the screen's filters; the strip must
   * not — that difference is what the first test pins.
   */
  it('hands down the tenant and nothing else — a caption may not describe a filtered page', async () => {
    const { service, stock } = makeDeps();

    await service.movementsOverview(actor);

    expect(stock.movementsOverview).toHaveBeenCalledTimes(1);
    expect(stock.movementsOverview).toHaveBeenCalledWith('tenant-1');
    expect(stock.movementsOverview.mock.calls[0]).toHaveLength(1);
  });

  it('converts the three Σ figures to numbers and leaves every count untouched', async () => {
    const { service, stock } = makeDeps();
    stock.movementsOverview.mockResolvedValueOnce({
      today: {
        total: 184,
        yesterday: 161,
        inboundQuantity: '92.5000',
        outboundQuantity: '-76.0000',
        corrections: 3,
        sourceWarehouses: 6,
      },
      ledger: { entries: 1402, netQuantity: '240.0000' },
    });

    const overview = await service.movementsOverview(actor);

    expect(overview).toEqual({
      today: {
        total: 184,
        yesterday: 161,
        inboundQuantity: 92.5,
        outboundQuantity: -76,
        corrections: 3,
        sourceWarehouses: 6,
      },
      ledger: { entries: 1402, netQuantity: 240 },
    });
    // Decimal(18,4) leaves the system HERE: the card formats a number, never a string still
    // carrying the storage format's trailing zeros.
    expect(typeof overview.today.inboundQuantity).toBe('number');
    expect(typeof overview.today.outboundQuantity).toBe('number');
    expect(typeof overview.ledger.netQuantity).toBe('number');
  });

  it('reads an empty day as zeros the cards can print, not as NaN', async () => {
    const { service } = makeDeps();

    const overview = await service.movementsOverview(actor);

    expect(overview.today).toEqual({
      total: 0,
      yesterday: 0,
      inboundQuantity: 0,
      outboundQuantity: 0,
      corrections: 0,
      sourceWarehouses: 0,
    });
    expect(overview.ledger).toEqual({ entries: 0, netQuantity: 0 });
    // The «نرخ خطا» pill divides by `today.total`, so the guard the screen needs is this one: an
    // unguarded division would print «NaN٪» on the first load of a brand-new tenant.
    expect(Number.isNaN(overview.today.corrections / overview.today.total)).toBe(true);
  });

  it('forwards the ledger’s own filters and paging to the repository', async () => {
    const { service, stock } = makeDeps();

    await service.listMovements(
      actor,
      {
        kind: 'TRANSFER_OUT',
        warehouseId: 'wh-1',
        search: 'QAVIS-ITEM-1',
        from: '2026-10-19T00:00:00.000Z',
      },
      2,
      25
    );

    // The screen's search box and period chip are the SERVER's predicates — a filter applied in
    // the DOM would hide rows that the ledger's own totals still count.
    expect(stock.listMovements).toHaveBeenCalledWith(
      'tenant-1',
      expect.objectContaining({
        kind: 'TRANSFER_OUT',
        warehouseId: 'wh-1',
        search: 'QAVIS-ITEM-1',
        from: '2026-10-19T00:00:00.000Z',
      }),
      2,
      25
    );
  });
});

describe('StockService — StockCount trash (central Trash)', () => {
  const COUNT = { id: 'cnt-1', tenantId: 'tenant-1', status: 'OPEN', note: 'n' };

  it('soft-deletes an OPEN count, audits and registers the trash card', async () => {
    const { service, stock, audit } = makeDeps();
    const trash = { registerDeleted: jest.fn().mockResolvedValue(undefined) };
    (service as any).trash = trash;
    stock.findCount = jest.fn().mockResolvedValue({ ...COUNT });
    (stock as any).softDeleteCount = jest.fn().mockResolvedValue({ count: 1 });

    await service.deleteCount(actor, 'cnt-1');

    expect((stock as any).softDeleteCount).toHaveBeenCalledWith('tenant-1', 'cnt-1', actor.userId);
    expect(audit.record).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ action: 'inventory.count.trash', resourceId: 'cnt-1' })
    );
    expect(trash.registerDeleted).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: 'tenant-1' }),
      expect.objectContaining({ entityType: 'STOCK_COUNT_OPEN', entityId: 'cnt-1' })
    );
  });

  it('refuses POSTED and CANCELLED counts — ledger evidence is irreversible', async () => {
    const { service, stock } = makeDeps();
    (stock as any).softDeleteCount = jest.fn();
    for (const status of ['POSTED', 'CANCELLED']) {
      stock.findCount = jest.fn().mockResolvedValueOnce({ ...COUNT, status });
      await expect(service.deleteCount(actor, 'c2')).rejects.toBeInstanceOf(ConflictException);
    }
    expect((stock as any).softDeleteCount).not.toHaveBeenCalled();
  });

  it('a count the tenant cannot see is a 404 and never reaches the delete write', async () => {
    const { service, stock } = makeDeps();
    stock.findCount = jest.fn().mockResolvedValue(null);
    (stock as any).softDeleteCount = jest.fn();
    await expect(service.deleteCount(actor, 'c3')).rejects.toBeInstanceOf(NotFoundException);
    expect((stock as any).softDeleteCount).not.toHaveBeenCalled();
  });

  it('a lost post/delete race is a 409 — the guarded update returned count 0', async () => {
    const { service, stock } = makeDeps();
    stock.findCount = jest.fn().mockResolvedValue({ ...COUNT });
    (stock as any).softDeleteCount = jest.fn().mockResolvedValue({ count: 0 });
    await expect(service.deleteCount(actor, 'cnt-1')).rejects.toBeInstanceOf(ConflictException);
  });
});
