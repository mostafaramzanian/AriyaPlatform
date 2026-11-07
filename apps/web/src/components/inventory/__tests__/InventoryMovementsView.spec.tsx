import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  InventoryMovementsView,
  movementLedgerCsv,
  pageWindow,
  periodWindow
} from '../InventoryMovementsView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchItems,
  fetchMovements,
  fetchMovementsOverview,
  fetchWarehouses,
  reverseMovement,
  type InventoryMovement,
  type InventoryMovementsOverview
} from '@/lib/inventory-api';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn()
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn()
}));

jest.mock('@/lib/inventory-api', () => ({
  ...jest.requireActual('@/lib/inventory-api'),
  fetchMovements: jest.fn(),
  fetchMovementsOverview: jest.fn(),
  reverseMovement: jest.fn(),
  fetchWarehouses: jest.fn(),
  fetchItems: jest.fn()
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const movementsMock = fetchMovements as jest.MockedFunction<typeof fetchMovements>;
const overviewMock = fetchMovementsOverview as jest.MockedFunction<typeof fetchMovementsOverview>;
const reverseMock = reverseMovement as jest.MockedFunction<typeof reverseMovement>;
const warehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const itemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;

const WAREHOUSE_MAIN = {
  id: 'wh-main',
  code: 'QAVIS-WH-A',
  name: 'انبار مرکزی',
  description: null,
  address: null,
  status: 'ACTIVE' as const,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z'
};

const WAREHOUSE_LINE = {
  ...WAREHOUSE_MAIN,
  id: 'wh-line',
  code: 'QAVIS-WH-B',
  name: 'انبار قطعات و ملزومات'
};

const ITEM_A = {
  id: 'item-1',
  sku: 'QAVIS-ITEM-1',
  name: 'کالای آزمون QA — الف',
  description: null,
  itemType: 'STOCKED' as const,
  baseUnit: 'عدد',
  trackingMode: 'NONE' as const,
  expiryTracked: false,
  status: 'ACTIVE' as const,
  units: [{ id: 'u-1', itemId: 'item-1', unit: 'حلقه', ratioToBase: '1' }],
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z'
};

const ITEM_B = {
  ...ITEM_A,
  id: 'item-2',
  sku: 'QAVIS-ITEM-2',
  name: 'کالای آزمون QA — ب',
  units: []
};

/**
 * The strip's own payload: a day of 184 rows against yesterday's 161 (→ +۱۴٪), ۹۲.۵ in and ۷۶ out
 * — a net of ۱۶.۵ — 3 corrections out of 184 (→ ۱.۶٪) and 6 warehouses that sent something. The
 * ledger Σ is zero, which is what a balanced append-only ledger ends up at.
 */
const OVERVIEW: InventoryMovementsOverview = {
  today: {
    total: 184,
    yesterday: 161,
    inboundQuantity: 92.5,
    outboundQuantity: -76,
    corrections: 3,
    sourceWarehouses: 6
  },
  ledger: { entries: 1402, netQuantity: 0 }
};

function movement(overrides: Partial<InventoryMovement> = {}): InventoryMovement {
  return {
    id: 'mov-1',
    kind: 'TRANSFER_IN',
    itemId: ITEM_A.id,
    warehouseId: WAREHOUSE_MAIN.id,
    locationId: '',
    quantity: '7',
    unit: 'عدد',
    baseQuantity: '7',
    lotNumber: null,
    serialNumber: null,
    expiryDate: null,
    sourceType: 'inventory.transfer',
    sourceId: '5ce29f8d-1c2a-4b7e-9f3d-1a2b3c4d5e6f',
    reversesMovementId: null,
    note: null,
    postedAt: '2026-10-21T22:58:00.000Z',
    createdAt: '2026-10-21T22:58:00.000Z',
    ...overrides
  };
}

function grantAll({ canRead = true, canManage = true } = {}) {
  permissionsMock.mockReturnValue({
    isLoading: false,
    error: null,
    permissions: [
      ...(canRead ? ['inventory.read'] : []),
      ...(canManage ? ['inventory.manage'] : [])
    ]
  } as ReturnType<typeof useCorePermissions>);
  authMock.mockReturnValue({ isAuthenticated: true } as ReturnType<typeof useAuth>);
}

beforeEach(() => {
  jest.clearAllMocks();
  warehousesMock.mockResolvedValue({ items: [WAREHOUSE_MAIN, WAREHOUSE_LINE], total: 2 });
  itemsMock.mockResolvedValue({ items: [ITEM_A, ITEM_B], total: 2 });
  overviewMock.mockResolvedValue(OVERVIEW);
  movementsMock.mockResolvedValue({ items: [movement()], total: 1 });
  reverseMock.mockResolvedValue(movement({ id: 'mov-reversal', kind: 'REVERSAL' }));
});

describe('InventoryMovementsView — the ledger', () => {
  it('shows the forbidden state and reads nothing without inventory.read', async () => {
    grantAll({ canRead: false, canManage: false });

    render(<InventoryMovementsView />);

    expect(await screen.findByText(/دسترسی به دفتر گردش/)).toBeInTheDocument();
    expect(movementsMock).not.toHaveBeenCalled();
    expect(overviewMock).not.toHaveBeenCalled();
  });

  /**
   * THE ZIP'S STRIP IS THE THING THAT HAD TO CHANGE: it printed ۱۸۴ / ۹۲ / ۷۶- / ۳ with invented
   * deltas over six hand-written rows. Here every figure is `GET
   * /inventory/stock/movements/overview`, and the proof that it is a READ rather than a count of
   * what is on screen is a table of ONE row standing under a strip that reports the whole day.
   */
  it('prints the strip from its own read, never from the page of rows', async () => {
    grantAll();

    render(<InventoryMovementsView />);

    const today = await screen.findByTestId('inventory-mov-kpi-today');
    expect(today).toHaveTextContent('۱۸۴');
    // The trend is today against YESTERDAY, both server counts: 184 vs 161 → ۱۴٪.
    expect(screen.getByTestId('inventory-mov-today-trend')).toHaveTextContent(
      '۱۴٪ افزایش نسبت به دیروز'
    );
    expect(screen.getByTestId('inventory-mov-kpi-inbound')).toHaveTextContent('۹۲.۵');
    expect(screen.getByTestId('inventory-mov-kpi-outbound')).toHaveTextContent('-۷۶');
    expect(screen.getByTestId('inventory-mov-source-warehouses')).toHaveTextContent('۶ انبار مبدأ');
    expect(screen.getByTestId('inventory-mov-kpi-corrections')).toHaveTextContent('۳');
    // Corrections over the day's own total, two counts from ONE payload: 3/184 → ۱.۶٪.
    expect(screen.getByTestId('inventory-mov-error-rate')).toHaveTextContent('۱.۶٪ نرخ اصلاح');
    // Σ ورودی + Σ خروجی = ۱۶.۵: the day does NOT balance, so the card may not say «تراز نرمال».
    expect(screen.getByTestId('inventory-mov-day-balance')).toHaveTextContent('تراز روز: ۱۶.۵');
    expect(overviewMock).toHaveBeenCalledTimes(1);

    // One row on screen; the strip still reports the ledger's own day. That is the whole difference
    // between a caption and a decoration.
    expect(await screen.findByTestId('inventory-mov-row-mov-1')).toBeInTheDocument();
  });

  it('says «تراز نرمال» only when the day really balances', async () => {
    grantAll();
    overviewMock.mockResolvedValue({
      ...OVERVIEW,
      today: { ...OVERVIEW.today, inboundQuantity: 76, outboundQuantity: -76 }
    });

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-day-balance')).toHaveTextContent('تراز نرمال');
  });

  it('says there is no baseline and no denominator instead of inventing either', async () => {
    grantAll();
    overviewMock.mockResolvedValue({
      today: {
        total: 0,
        yesterday: 0,
        inboundQuantity: 0,
        outboundQuantity: 0,
        corrections: 0,
        sourceWarehouses: 0
      },
      ledger: { entries: 0, netQuantity: 0 }
    });

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-today-trend')).toHaveTextContent(
      'بدون روز گذشته برای مقایسه'
    );
    expect(screen.getByTestId('inventory-mov-error-rate')).toHaveTextContent('بدون گردش امروز');
    expect(screen.getByTestId('inventory-mov-error-rate')).not.toHaveTextContent('NaN');
    // A ledger with nothing in it has a Σ of zero, and the closing card prints it.
    expect(screen.getByTestId('inventory-mov-ledger-balance')).toHaveTextContent('Σ کل دفتر');
  });

  it('survives a failed strip: the four cards fall back and the ledger keeps its rows', async () => {
    grantAll();
    overviewMock.mockRejectedValue(new Error('overview unavailable'));

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-row-mov-1')).toBeInTheDocument();
    expect(screen.getByTestId('inventory-mov-kpi-today')).toHaveTextContent('—');
    expect(screen.getByTestId('inventory-mov-today-trend')).toHaveTextContent('—');
    // No error banner for a strip: the rows are the screen, the strip is its caption.
    expect(screen.queryByTestId('inventory-mov-error')).not.toBeInTheDocument();
  });

  /**
   * A FILTER IS A SERVER QUERY, not a DOM hide: the ledger's own totals and its footer count what
   * the request asked for. And the strip is NOT re-read on a filter — its captions name today and
   * the ledger, so following the search box would let «کل تراکنش‌های امروز: ۰» stand over a table
   * full of rows.
   */
  it('hands the filter to the server and leaves the strip’s captions where they were', async () => {
    grantAll();
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');
    overviewMock.mockClear();

    await user.click(screen.getByTestId('inventory-mov-kind'));
    await user.click(await screen.findByRole('option', { name: 'خروج انتقال' }));

    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: 'TRANSFER_OUT', page: 1 })
      )
    );
    expect(overviewMock).not.toHaveBeenCalled();
  });

  it('sends the warehouse filter to the server too', async () => {
    grantAll();
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');

    await user.click(screen.getByTestId('inventory-mov-warehouse'));
    await user.click(await screen.findByRole('option', { name: /QAVIS-WH-B/ }));

    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ warehouseId: 'wh-line', page: 1 })
      )
    );
  });

  it('turns the period chip into a UTC window — the same «امروز» the server itself uses', async () => {
    grantAll();
    movementsMock.mockResolvedValue({
      items: Array.from({ length: 25 }, (_, index) => movement({ id: `mov-${index + 1}` })),
      total: 60
    });
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');
    expect(screen.getByTestId('inventory-mov-range')).toHaveTextContent('بدون محدودیت تاریخ');

    await user.click(screen.getByTestId('inventory-page-next'));
    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    );

    await user.click(screen.getByTestId('inventory-mov-period'));
    await user.click(await screen.findByRole('option', { name: 'امروز' }));

    // A filter is a new view: page one, and the window starts at the UTC midnight the API's own
    // «امروز» measures against.
    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, from: expect.stringMatching(/T00:00:00\.000Z$/) })
      )
    );
    expect(screen.getByTestId('inventory-mov-range')).toHaveTextContent('امروز');
  });

  it('debounces the search box into the server’s own predicate', async () => {
    grantAll();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');

    fireEvent.change(screen.getByTestId('inventory-mov-search'), {
      target: { value: 'QAVIS-ITEM-1' }
    });

    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'QAVIS-ITEM-1', page: 1 })
      )
    );
  });

  it('pages from the server and says which rows are on screen', async () => {
    grantAll();
    movementsMock.mockResolvedValue({
      items: Array.from({ length: 25 }, (_, index) => movement({ id: `mov-${index + 1}` })),
      total: 60
    });
    const user = userEvent.setup();

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-visible')).toHaveTextContent('۱');
    expect(screen.getByTestId('inventory-page-current')).toHaveTextContent('۱');
    // 60 rows over 25 a page: three numbers, no ellipsis, and the ends are the total's.
    expect(screen.getByTestId('inventory-page-3')).toBeInTheDocument();

    await user.click(screen.getByTestId('inventory-page-next'));

    await waitFor(() =>
      expect(movementsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, pageSize: 25 })
      )
    );
    expect(screen.getByTestId('inventory-mov-visible')).toHaveTextContent('۲۶');
    expect(screen.getByTestId('inventory-page-current')).toHaveTextContent('۲');
  });

  it('separates an empty ledger from a filtered miss', async () => {
    grantAll();
    movementsMock.mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-empty')).toHaveTextContent(
      'هنوز گردشی در دفتر ثبت نشده است'
    );

    await user.click(screen.getByTestId('inventory-mov-kind'));
    await user.click(await screen.findByRole('option', { name: 'اختلاف شمارش' }));

    await waitFor(() =>
      expect(screen.getByTestId('inventory-mov-empty')).toHaveTextContent(
        'گردشی با این فیلتر‌ها یافت نشد'
      )
    );
  });

  /**
   * THE ONE CORRECTIVE ACT, behind its own confirmation. Escape is the platform's dismissal rule
   * (docs/PLATFORM-POPUP-DISMISSAL.md) and dismissing it posts NOTHING — the ledger only gains a
   * row when the operator confirms.
   */
  it('confirms the reversal with the design’s own sentence, and posts only on confirm', async () => {
    grantAll();
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await user.click(await screen.findByTestId('inventory-mov-reverse-mov-1'));

    const dialog = await screen.findByTestId('inventory-reverse-dialog');
    expect(within(dialog).getByText(/برگشت داده می‌شود/)).toBeInTheDocument();
    expect(within(dialog).getByText(/کالای آزمون QA — الف/)).toBeInTheDocument();
    // The design prints the target record's identifier above the two buttons.
    expect(screen.getByTestId('inventory-mov-target-id')).toHaveTextContent('5ce29f8d');
    expect(dialog).toHaveTextContent('هر گردش فقط یک‌بار قابل برگشت است');

    await userEvent.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByTestId('inventory-reverse-dialog')).not.toBeInTheDocument()
    );
    expect(reverseMock).not.toHaveBeenCalled();

    movementsMock.mockClear();
    overviewMock.mockClear();
    await user.click(screen.getByTestId('inventory-mov-reverse-mov-1'));
    await user.click(await screen.findByTestId('inventory-confirm'));

    await waitFor(() => expect(reverseMock).toHaveBeenCalledWith('mov-1'));
    // The toast, then BOTH reads again: the ledger AND the strip it was measured against.
    expect(await screen.findByTestId('inventory-mov-feedback')).toHaveTextContent(
      'برگشت داده شد'
    );
    await waitFor(() => expect(movementsMock).toHaveBeenCalled());
    await waitFor(() => expect(overviewMock).toHaveBeenCalled());
  });

  it('surfaces the server’s refusal as a fact instead of pretending the row went away', async () => {
    grantAll();
    reverseMock.mockRejectedValue(new Error('این گردش قبلاً برگشت داده شده است.'));
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await user.click(await screen.findByTestId('inventory-mov-reverse-mov-1'));
    await user.click(await screen.findByTestId('inventory-confirm'));

    expect(await screen.findByTestId('inventory-mov-feedback')).toHaveTextContent(
      'قبلاً برگشت داده شده است'
    );
  });

  it('offers no corrective act without inventory.manage', async () => {
    grantAll({ canManage: false });
    movementsMock.mockResolvedValue({
      items: [movement(), movement({ id: 'mov-2', kind: 'TRANSFER_OUT', baseQuantity: '-7' })],
      total: 2
    });

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-mov-row-mov-1')).toBeInTheDocument();
    expect(screen.queryByTestId('inventory-mov-reverse-mov-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inventory-mov-reverse-mov-2')).not.toBeInTheDocument();
  });

  it('marks a reversal row and never offers to reverse a reversal', async () => {
    grantAll();
    movementsMock.mockResolvedValue({
      items: [
        movement({
          id: 'mov-reversal',
          kind: 'REVERSAL',
          baseQuantity: '-7',
          sourceType: 'inventory.reversal',
          reversesMovementId: 'mov-1'
        })
      ],
      total: 1
    });

    render(<InventoryMovementsView />);

    expect(await screen.findByTestId('inventory-kind-REVERSAL')).toHaveTextContent('برگشت ثبت');
    expect(screen.getByTestId('inventory-mov-reversal-mov-reversal')).toHaveTextContent('برگشت');
    expect(screen.getByText('ردیف معکوس — خودش برگشت‌پذیر نیست')).toBeInTheDocument();
    expect(screen.queryByTestId('inventory-mov-reverse-mov-reversal')).not.toBeInTheDocument();
  });

  it('prints the reversal query’s own labels for both legs of a transfer', async () => {
    grantAll();
    movementsMock.mockResolvedValue({
      items: [
        movement({ id: 'mov-in', kind: 'TRANSFER_IN', baseQuantity: '7', quantity: '7' }),
        movement({
          id: 'mov-out',
          kind: 'TRANSFER_OUT',
          baseQuantity: '-7',
          quantity: '-7',
          warehouseId: WAREHOUSE_LINE.id,
          sourceId: 'f342fbd6-0000-0000-0000-000000000000'
        })
      ],
      total: 2
    });

    render(<InventoryMovementsView />);

    const inbound = await screen.findByTestId('inventory-mov-row-mov-in');
    expect(inbound).toHaveTextContent('ورود انتقال');
    expect(inbound).toHaveTextContent('QAVIS-ITEM-1');
    expect(inbound).toHaveTextContent('QAVIS-WH-A');
    expect(inbound).toHaveTextContent('۷ عدد');
    expect(inbound).toHaveTextContent('انتقال · 5ce29f8d');
    // The design's sign rule: an inbound figure is tertiary, an outbound one is sky.
    expect(within(inbound).getByText(/۷\s*عدد/).className).toContain('text-[var(--im-grnt)]');

    const outbound = screen.getByTestId('inventory-mov-row-mov-out');
    expect(outbound).toHaveTextContent('خروج انتقال');
    expect(outbound).toHaveTextContent('QAVIS-WH-B');
    expect(within(outbound).getByText(/۷\s*عدد/)).toBeInTheDocument();
    expect(within(outbound).getByText(/۷\s*عدد/).className).toContain('text-[var(--im-cynt)]');
    expect(outbound).toHaveTextContent('انتقال · f342fbd6');
  });

  it('exports the page it is showing, and says so', async () => {
    grantAll();
    const createObjectURL = jest.fn(() => 'blob:inventory-ledger');
    const revokeObjectURL = jest.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');

    await user.click(screen.getByTestId('inventory-mov-export'));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:inventory-ledger');
    expect(await screen.findByTestId('inventory-mov-feedback')).toHaveTextContent(
      'خروجی CSV از ۱ ردیف همین صفحه ساخته شد.'
    );
  });

  it('re-reads BOTH the ledger and the strip on a refresh', async () => {
    grantAll();
    const user = userEvent.setup();

    render(<InventoryMovementsView />);
    await screen.findByTestId('inventory-mov-row-mov-1');
    movementsMock.mockClear();
    overviewMock.mockClear();

    await user.click(screen.getByTestId('inventory-mov-refresh'));

    await waitFor(() => expect(movementsMock).toHaveBeenCalled());
    await waitFor(() => expect(overviewMock).toHaveBeenCalled());
  });

  /**
   * THE MODULE'S نیم‌فاصله CONVENTION, pinned here the way the transfer spec pins it: a compound
   * word is written with ZWNJ (U+200C), never glued. The ledger screen is the last of the six
   * inventory surfaces to be re-cut, and it had none of it — this test is what stops that from
   * silently coming back.
   */
  it('prints the module’s نیم‌فاصله convention instead of glued compounds', async () => {
    grantAll();

    render(<InventoryMovementsView />);

    const shell = await screen.findByTestId('inventory-movements-shell');
    const text = shell.textContent ?? '';
    const zwnj = '\u200C';
    expect(text).toContain(`تراکنش${zwnj}های امروز`);
    expect(text).toContain(`تازه${zwnj}سازی`);
    expect(text).toContain(`همگام${zwnj}سازی لحظه${zwnj}ای انبار‌ها`);
    expect(text).toContain(`همه بازه${zwnj}ها`);
    expect(text).toContain(`ثبت${zwnj}شده`);
    expect(text).toContain(`فقط-افزودنی`);
    // The glued forms a previous cut of this module was criticised for must not return.
    expect(text).not.toContain('تازهسازی');
    expect(text).not.toContain('همگامسازی');
    expect(text).not.toContain('تراکنشها ');
  });
});

// ---------------------------------------------------------------------------
// THE PURE HALVES — the window the chip asks for, and the pager's own arithmetic
// ---------------------------------------------------------------------------

describe('the period window', () => {
  it('starts at the UTC midnight the API’s own «امروز» measures against', () => {
    const now = new Date('2026-10-22T10:42:00.000Z');

    expect(periodWindow('today', now)).toEqual({ from: '2026-10-22T00:00:00.000Z' });
    // «۷ روز گذشته» includes today: six days back, not seven.
    expect(periodWindow('7d', now)).toEqual({ from: '2026-10-16T00:00:00.000Z' });
    expect(periodWindow('30d', now)).toEqual({ from: '2026-09-23T00:00:00.000Z' });
    // «همه بازه‌ها» asks the server for no window at all, rather than for one it would then ignore.
    expect(periodWindow('all', now)).toEqual({});
  });
});

describe('the pager window', () => {
  it('is bounded, keeps both ends, and marks the gaps it skips', () => {
    expect(pageWindow(1, 3)).toEqual([1, 2, 3]);
    expect(pageWindow(1, 23)).toEqual([1, 2, 'gap', 23]);
    expect(pageWindow(12, 23)).toEqual([1, 'gap', 11, 12, 13, 'gap', 23]);
    expect(pageWindow(23, 23)).toEqual([1, 'gap', 22, 23]);
  });
});

describe('the CSV the toolbar builds', () => {
  it('carries the ledger’s own vocabulary and the FULL source id', () => {
    const csv = movementLedgerCsv(
      [movement()],
      new Map([[ITEM_A.id, ITEM_A]]),
      new Map([[WAREHOUSE_MAIN.id, WAREHOUSE_MAIN]])
    );
    const [header, row] = csv.split('\r\n');

    expect(header).toContain('"نوع گردش"');
    expect(header).toContain('"شناسه سند"');
    expect(header).toContain('"مقدار پایه"');
    expect(row).toContain('"ورود انتقال"');
    expect(row).toContain('"کالای آزمون QA — الف"');
    expect(row).toContain('"QAVIS-ITEM-1"');
    expect(row).toContain('"QAVIS-WH-A"');
    // The table prints eight characters of the source id; the export is what a reconciliation
    // needs, so it carries all of it.
    expect(row).toContain('"5ce29f8d-1c2a-4b7e-9f3d-1a2b3c4d5e6f"');
  });

  it('doubles a quote rather than letting one break the columns', () => {
    const csv = movementLedgerCsv([movement({ locationId: 'A"1' })], new Map(), new Map());

    expect(csv).toContain('"A""1"');
    expect(csv.split('\r\n')[1].split('","')).toHaveLength(12);
  });
});