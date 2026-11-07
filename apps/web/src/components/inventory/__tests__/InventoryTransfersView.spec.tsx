import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { InventoryTransfersView } from '../InventoryTransfersView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  cancelTransfer,
  createTransfer,
  dispatchTransfer,
  fetchItems,
  fetchTransfers,
  fetchTransfersOverview,
  fetchWarehouseLocations,
  fetchWarehouses,
  receiveTransfer,
  type InventoryTransfer,
} from '@/lib/inventory-api';
import { inventoryTransferStatusLabel } from '@/lib/inventory-labels';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/inventory-api', () => ({
  ...jest.requireActual('@/lib/inventory-api'),
  fetchTransfers: jest.fn(),
  fetchTransfersOverview: jest.fn(),
  createTransfer: jest.fn(),
  dispatchTransfer: jest.fn(),
  receiveTransfer: jest.fn(),
  cancelTransfer: jest.fn(),
  fetchWarehouses: jest.fn(),
  fetchItems: jest.fn(),
  fetchWarehouseLocations: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const transfersMock = fetchTransfers as jest.MockedFunction<typeof fetchTransfers>;
const overviewMock = fetchTransfersOverview as jest.MockedFunction<typeof fetchTransfersOverview>;
const createMock = createTransfer as jest.MockedFunction<typeof createTransfer>;
const dispatchMock = dispatchTransfer as jest.MockedFunction<typeof dispatchTransfer>;
const receiveMock = receiveTransfer as jest.MockedFunction<typeof receiveTransfer>;
const cancelMock = cancelTransfer as jest.MockedFunction<typeof cancelTransfer>;
const warehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const itemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;
const locationsMock = fetchWarehouseLocations as jest.MockedFunction<typeof fetchWarehouseLocations>;

const WAREHOUSE_MAIN = {
  id: 'wh-main',
  code: 'WH-MAIN',
  name: 'انبار مرکزی',
  description: null,
  address: null,
  status: 'ACTIVE' as const,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
};

const WAREHOUSE_LINE = { ...WAREHOUSE_MAIN, id: 'wh-line', code: 'WH-LINE', name: 'انبار خط تولید' };

const ITEM = {
  id: 'item-1',
  sku: 'ITEM-001',
  name: 'کابل شبکه',
  description: null,
  itemType: 'STOCKED' as const,
  baseUnit: 'متر',
  trackingMode: 'NONE' as const,
  expiryTracked: false,
  status: 'ACTIVE' as const,
  units: [{ id: 'u-1', itemId: 'item-1', unit: 'حلقه', ratioToBase: '100' }],
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
};

/** The strip's own payload: 148 transfers, and four counts that PARTITION that total. */
const OVERVIEW = {
  total: 148,
  thisMonth: 27,
  lastMonth: 24,
  draft: 4,
  inTransit: 27,
  received: 117,
  cancelled: 0,
};

function transfer(overrides: Partial<InventoryTransfer> = {}): InventoryTransfer {
  return {
    id: 'tr-1',
    itemId: ITEM.id,
    quantity: '8.0000',
    unit: 'عدد',
    baseQuantity: '8.0000',
    lotNumber: null,
    serialNumber: null,
    fromWarehouseId: WAREHOUSE_MAIN.id,
    fromLocationId: '',
    toWarehouseId: WAREHOUSE_LINE.id,
    toLocationId: '',
    status: 'DRAFT',
    note: null,
    dispatchedAt: null,
    receivedAt: null,
    cancelledAt: null,
    createdAt: '2026-10-14T09:30:00.000Z',
    ...overrides,
  };
}

function grantAll({ canManage = true }: { canManage?: boolean } = {}) {
  authMock.mockReturnValue({ isAuthenticated: true } as never);
  permissionsMock.mockReturnValue({
    permissions: canManage ? ['inventory.read', 'inventory.manage'] : ['inventory.read'],
    isLoading: false,
    error: null,
  } as never);
  warehousesMock.mockResolvedValue({ items: [WAREHOUSE_MAIN, WAREHOUSE_LINE], total: 2 });
  itemsMock.mockResolvedValue({ items: [ITEM], total: 1 });
  locationsMock.mockResolvedValue([]);
  overviewMock.mockResolvedValue(OVERVIEW);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('InventoryTransfersView', () => {
  it('renders the forbidden state when inventory.read is absent', async () => {
    authMock.mockReturnValue({ isAuthenticated: true } as never);
    permissionsMock.mockReturnValue({ permissions: [], isLoading: false, error: null } as never);

    render(<InventoryTransfersView />);

    expect(await screen.findByText(/دسترسی به انتقالات انبار/)).toBeInTheDocument();
    expect(transfersMock).not.toHaveBeenCalled();
  });

  /**
   * THE ZIP'S STRIP IS THE THING THAT HAD TO CHANGE: it printed ۱۴۸ / ۲۷ / ۴ / ۱۱۷ with invented
   * deltas over six hard-coded rows. Here every figure comes from `GET
   * /inventory/stock/transfers/overview`, and the proof that it is a READ rather than a count of
   * what is on screen is a table of ONE row standing under a strip that says 27 in transit.
   */
  it('prints the strip from the overview read, never from the page of rows', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [transfer()], total: 1 });

    render(<InventoryTransfersView />);

    const month = await screen.findByTestId('inventory-transfer-kpi-month');
    expect(month).toHaveTextContent('۲۷');
    // The trend is this month against LAST month, both read from the server: 27 vs 24 → ۱۳٪.
    expect(month).toHaveTextContent('۱۳٪ نسبت به ماه گذشته');
    expect(screen.getByTestId('inventory-transfer-kpi-transit')).toHaveTextContent('۲۷');
    expect(screen.getByTestId('inventory-transfer-kpi-draft')).toHaveTextContent('۴');
    expect(screen.getByTestId('inventory-transfer-kpi-received')).toHaveTextContent('۱۱۷');
    // The delivered card divides two counts from the SAME payload, and says both of them.
    expect(screen.getByTestId('inventory-transfer-delivered-share')).toHaveTextContent(
      '۷۹٪ از ۱۴۸ انتقال ثبت‌شده'
    );

    // One row on screen; the strip still reports the register's own figure. That is the whole
    // difference between a caption and a decoration.
    expect(await screen.findByTestId('inventory-transfer-tr-1')).toBeInTheDocument();
    expect(screen.getByTestId('inventory-transfer-row-count')).toHaveTextContent('۱ مورد ثبت‌شده');
    expect(overviewMock).toHaveBeenCalledTimes(1);
  });

  it('says there is no baseline instead of inventing a trend when last month is empty', async () => {
    grantAll();
    overviewMock.mockResolvedValue({ ...OVERVIEW, thisMonth: 9, lastMonth: 0, total: 4 });
    transfersMock.mockResolvedValue({ items: [transfer()], total: 1 });

    render(<InventoryTransfersView />);

    const month = await screen.findByTestId('inventory-transfer-kpi-month');
    expect(month).toHaveTextContent('بدون ماه گذشته برای مقایسه');
    expect(month).not.toHaveTextContent('٪ نسبت به ماه گذشته');
  });

  /**
   * A KPI's caption names a STATUS. The chips filter the table by status. If the strip followed the
   * chip, «پیش‌نویس‌ها» would print ۰ while the user is looking at «در راه» — a caption
   * contradicting its own screen. So the chip goes to the SERVER for the table, and the strip is
   * left exactly where it was.
   */
  it('hands the chip to the server and leaves the captions on the unfiltered strip', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [transfer()], total: 1 });
    const user = userEvent.setup();

    render(<InventoryTransfersView />);
    await screen.findByTestId('inventory-transfer-tr-1');

    transfersMock.mockClear();
    await user.click(screen.getByTestId('inventory-transfer-filter-transit'));

    await waitFor(() =>
      expect(transfersMock).toHaveBeenLastCalledWith({
        status: 'DISPATCHED',
        page: 1,
        pageSize: 20,
      })
    );
    // A filter is a server query, not a DOM hide — and the strip is not re-read on it.
    expect(overviewMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('inventory-transfer-kpi-draft')).toHaveTextContent('۴');
    expect(screen.getByTestId('inventory-transfer-filter-transit')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('inventory-transfer-filter-all')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('returns to page one when a chip changes the view', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: Array.from({ length: 20 }, (_, index) => transfer({ id: `tr-${index + 1}` })),
      total: 45,
    });
    const user = userEvent.setup();

    render(<InventoryTransfersView />);
    await screen.findByTestId('inventory-transfer-tr-1');

    await user.click(screen.getByTestId('inventory-page-next'));
    await waitFor(() =>
      expect(transfersMock).toHaveBeenLastCalledWith({ status: undefined, page: 2, pageSize: 20 })
    );
    expect(screen.getByTestId('inventory-transfer-visible')).toHaveTextContent('۲۱');

    await user.click(screen.getByTestId('inventory-transfer-filter-draft'));
    await waitFor(() =>
      expect(transfersMock).toHaveBeenLastCalledWith({ status: 'DRAFT', page: 1, pageSize: 20 })
    );
    expect(screen.getByTestId('inventory-transfer-visible')).toHaveTextContent('۱');
  });

  it('separates an empty register from a filtered miss', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    const empty = await screen.findByTestId('inventory-transfer-empty');
    expect(empty).toHaveTextContent('هنوز انتقالی ثبت نشده است');
    // The first row is the only entry point a register with nothing in it has.
    expect(screen.getByTestId('inventory-transfer-first')).toBeInTheDocument();

    await user.click(screen.getByTestId('inventory-transfer-filter-received'));

    await waitFor(() =>
      expect(screen.getByTestId('inventory-transfer-empty')).toHaveTextContent(
        'با این وضعیت انتقالی یافت نشد'
      )
    );
    // A filtered miss must NOT offer to create the record it could not find — the register may be
    // full of transfers in other states.
    expect(screen.queryByTestId('inventory-transfer-first')).not.toBeInTheDocument();
  });

  /**
   * EVERY BUTTON A ROW OFFERS IS A TRANSITION THE SERVER ACCEPTS for that status — a «دریافت» on a
   * DRAFT is not merely hidden here, it is an act the API would refuse with 409. Without
   * inventory.manage there is no such button at all: the cell says what the row is waiting for.
   */
  it('offers no lifecycle act without inventory.manage, and says what the row is waiting for', async () => {
    grantAll({ canManage: false });
    transfersMock.mockResolvedValue({
      items: [
        transfer({ id: 'tr-draft', status: 'DRAFT' }),
        transfer({ id: 'tr-transit', status: 'DISPATCHED' }),
      ],
      total: 2,
    });

    render(<InventoryTransfersView />);

    expect(await screen.findByText('در انتظار اقدام انباردار')).toBeInTheDocument();
    expect(screen.getByText('در راه — در انتظار دریافت')).toBeInTheDocument();
    expect(screen.queryByTestId('inventory-transfer-dispatch-tr-draft')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inventory-transfer-cancel-tr-draft')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inventory-transfer-receive-tr-transit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inventory-transfer-create')).not.toBeInTheDocument();
  });

  it('dispatches a draft through the confirm dialog, then re-reads the table AND the strip', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: [transfer({ id: 'tr-draft', status: 'DRAFT' })],
      total: 1,
    });
    dispatchMock.mockResolvedValue(transfer({ id: 'tr-draft', status: 'DISPATCHED' }));
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    await user.click(await screen.findByTestId('inventory-transfer-dispatch-tr-draft'));
    const dialog = await screen.findByTestId('inventory-transfer-action-dialog');
    expect(dialog).toHaveTextContent('تایید ارسال حواله');
    // The consequence is stated BEFORE the act: the goods leave the source and belong to no shelf.
    expect(dialog).toHaveTextContent('در هیچ‌یک از دو انبار قابل استفاده نیست');

    await user.click(within(dialog).getByTestId('inventory-confirm'));

    await waitFor(() => expect(dispatchMock).toHaveBeenCalledWith('tr-draft'));
    expect(await screen.findByTestId('inventory-transfer-feedback')).toHaveTextContent(
      'انتقال ارسال شد'
    );
    // Both reads run again — a strip still describing the register as it was before the act would
    // be the caption contradicting the screen one more time.
    await waitFor(() => expect(transfersMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId('inventory-transfer-action-dialog')).not.toBeInTheDocument()
    );
  });

  it('receives an in-transit transfer — and «انصراف» is a dismissal, not an act', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: [transfer({ id: 'tr-transit', status: 'DISPATCHED' })],
      total: 1,
    });
    receiveMock.mockResolvedValue(transfer({ id: 'tr-transit', status: 'RECEIVED' }));
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    const openReceive = async () => {
      await user.click(await screen.findByTestId('inventory-transfer-receive-tr-transit'));
      return screen.findByTestId('inventory-transfer-action-dialog');
    };

    // Dismissal first: closing the sheet is not an act, so no POST may fire from it.
    const dismissed = await openReceive();
    expect(dismissed).toHaveTextContent('تایید دریافت در مقصد');
    await user.click(within(dismissed).getByRole('button', { name: 'انصراف' }));
    await waitFor(() =>
      expect(screen.queryByTestId('inventory-transfer-action-dialog')).not.toBeInTheDocument()
    );
    expect(receiveMock).not.toHaveBeenCalled();

    const dialog = await openReceive();
    expect(dialog).toHaveTextContent('قابل واگردانی مستقیم نیست');
    await user.click(within(dialog).getByTestId('inventory-confirm'));

    await waitFor(() => expect(receiveMock).toHaveBeenCalledWith('tr-transit'));
    expect(await screen.findByTestId('inventory-transfer-feedback')).toHaveTextContent(
      'انتقال دریافت شد'
    );
  });

  it('cancels a draft as its own POST, and the dialog says the ledger stays untouched', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: [transfer({ id: 'tr-draft', status: 'DRAFT' })],
      total: 1,
    });
    cancelMock.mockResolvedValue(transfer({ id: 'tr-draft', status: 'CANCELLED' }));
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    await user.click(await screen.findByTestId('inventory-transfer-cancel-tr-draft'));
    const dialog = await screen.findByTestId('inventory-transfer-action-dialog');
    expect(dialog).toHaveTextContent('لغو انتقال بین‌انباری');
    expect(dialog).toHaveTextContent('هیچ گردشی در دفتر ثبت نشده است');

    await user.click(within(dialog).getByTestId('inventory-confirm'));

    await waitFor(() => expect(cancelMock).toHaveBeenCalledWith('tr-draft'));
    expect(await screen.findByTestId('inventory-transfer-feedback')).toHaveTextContent(
      'انتقال لغو شد'
    );
  });

  /**
   * A FINISHED ROW HAS NO DOOR TO OFFER. The zip put a «سند رسید» link on its completed rows; this
   * module has no receipt document — the receipt IS the ledger posting the receive step wrote — so
   * the cell states what happened instead of opening a page that does not exist.
   */
  it('states what happened on a settled or closed row instead of offering a dead button', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: [
        transfer({ id: 'tr-received', status: 'RECEIVED' }),
        transfer({ id: 'tr-cancelled', status: 'CANCELLED' }),
      ],
      total: 2,
    });

    render(<InventoryTransfersView />);

    expect(await screen.findByTestId('inventory-transfer-settled-tr-received')).toHaveTextContent(
      'ثبت‌شده در دفتر کل'
    );
    expect(screen.getByTestId('inventory-transfer-closed-tr-cancelled')).toHaveTextContent(
      'بسته شده توسط اپراتور'
    );
    expect(screen.queryByTestId('inventory-transfer-receive-tr-received')).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('inventory-transfer-dispatch-tr-cancelled')
    ).not.toBeInTheDocument();
    // The pill is the module's single vocabulary, with the zip's «(ترانزیت)» kept for in-transit.
    expect(screen.getByTestId('inventory-transfer-status-RECEIVED')).toHaveTextContent(
      inventoryTransferStatusLabel('RECEIVED')
    );
    expect(screen.getByTestId('inventory-transfer-status-CANCELLED')).toHaveTextContent(
      inventoryTransferStatusLabel('CANCELLED')
    );
  });

  /**
   * THE CREATE SHEET. Two contracts: the browser refuses an incomplete transfer with the zip's own
   * sentence — nobody should wait for a round trip to learn a required field is missing — and a
   * complete one posts the unit the user DECLARED, never the base unit silently.
   */
  it('refuses an incomplete transfer in the browser, then posts the declared unit', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [], total: 0 });
    createMock.mockResolvedValue(transfer({ id: 'tr-new' }));
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    // The empty register's own entry point, so the new draft's first appearance is the register's.
    await user.click(await screen.findByTestId('inventory-transfer-first'));
    expect(await screen.findByTestId('inventory-transfer-form-dialog')).toBeInTheDocument();

    // Submitted directly, so this asserts the SERVICE'S gate rather than jsdom's native
    // constraint validation (the qty input is also `required` for a real browser).
    fireEvent.submit(document.getElementById('inventory-transfer-form') as HTMLFormElement);

    expect(await screen.findByTestId('inventory-transfer-form-error')).toHaveTextContent(
      'کالا، انبار مبدأ و مقصد، مقدار مثبت و واحد الزامی است.'
    );
    expect(createMock).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('inventory-transfer-form-item'));
    await user.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-from'));
    await user.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-to'));
    await user.click(await screen.findByRole('option', { name: /WH-LINE/ }));
    await user.type(screen.getByTestId('inventory-transfer-qty'), '8');
    await user.click(await screen.findByTestId('inventory-transfer-form-unit'));
    await user.click(await screen.findByRole('option', { name: /حلقه/ }));
    await user.type(screen.getByTestId('inventory-transfer-form-note'), 'حواله خط ۳');
    await user.click(screen.getByTestId('inventory-transfer-form-submit'));

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith({
        itemId: 'item-1',
        fromWarehouseId: 'wh-main',
        fromLocationId: undefined,
        toWarehouseId: 'wh-line',
        toLocationId: undefined,
        quantity: 8,
        unit: 'حلقه',
        note: 'حواله خط ۳',
      })
    );
    // A draft is not a state this screen may assume: the register re-reads with the strip, so the
    // row appears (or does not) because the server says so.
    await waitFor(() => expect(transfersMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('inventory-transfer-form-dialog')).not.toBeInTheDocument();
    expect(await screen.findByTestId('inventory-transfer-feedback')).toHaveTextContent(
      'به‌صورت پیش‌نویس ثبت شد'
    );
  });

  it('surfaces the server refusal on a rejected create, and keeps the sheet open', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [], total: 0 });
    createMock.mockRejectedValue(new Error('موجودی انبار مبدأ کافی نیست.'));
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    await user.click(await screen.findByTestId('inventory-transfer-first'));
    await user.click(await screen.findByTestId('inventory-transfer-form-item'));
    await user.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-from'));
    await user.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-to'));
    await user.click(await screen.findByRole('option', { name: /WH-LINE/ }));
    await user.type(screen.getByTestId('inventory-transfer-qty'), '9999');
    await user.click(await screen.findByTestId('inventory-transfer-form-unit'));
    await user.click(await screen.findByRole('option', { name: /متر \(واحد پایه\)/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-submit'));

    expect(await screen.findByTestId('inventory-transfer-form-error')).toHaveTextContent(
      'موجودی انبار مبدأ کافی نیست.'
    );
    // The refusals never close the sheet or clear the fields: what the user typed is still theirs.
    expect(screen.getByTestId('inventory-transfer-form-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('inventory-transfer-qty')).toHaveValue(9999);
  });

  /**
   * THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md) on the create sheet: Escape and the
   * empty backdrop dismiss it, and NEITHER does while the POST is in flight — an act that has
   * already left the browser may not be abandoned by a stray click.
   */
  it('dismisses the create sheet on Escape and backdrop, and neither while the POST is in flight', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();

    render(<InventoryTransfersView />);

    const sheetId = 'inventory-transfer-form-dialog';
    const openSheet = async () => {
      await user.click(await screen.findByTestId('inventory-transfer-create'));
      return screen.findByTestId(sheetId);
    };

    await openSheet();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId(sheetId)).not.toBeInTheDocument());

    // The empty backdrop dismisses; a click inside the panel never does.
    const sheet = await openSheet();
    await user.click(screen.getByTestId('inventory-transfer-qty'));
    expect(screen.getByTestId(sheetId)).toBeInTheDocument();
    fireEvent.click(sheet);
    await waitFor(() => expect(screen.queryByTestId(sheetId)).not.toBeInTheDocument());

    // In flight: the request is held open, so both paths must be inert.
    let resolveCreate: (() => void) | undefined;
    createMock.mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof createTransfer>>>((resolve) => {
          resolveCreate = () => resolve({} as Awaited<ReturnType<typeof createTransfer>>);
        })
    );

    await openSheet();
    await user.click(await screen.findByTestId('inventory-transfer-form-item'));
    await user.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-from'));
    await user.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-to'));
    await user.click(await screen.findByRole('option', { name: /WH-LINE/ }));
    await user.type(screen.getByTestId('inventory-transfer-qty'), '4');
    await user.click(await screen.findByTestId('inventory-transfer-form-unit'));
    await user.click(await screen.findByRole('option', { name: /متر \(واحد پایه\)/ }));
    await user.click(screen.getByTestId('inventory-transfer-form-submit'));
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));

    await user.keyboard('{Escape}');
    fireEvent.click(screen.getByTestId(sheetId));
    expect(screen.getByTestId(sheetId)).toBeInTheDocument();
    expect(createMock).toHaveBeenCalledTimes(1);

    resolveCreate?.();
    await waitFor(() => expect(screen.queryByTestId(sheetId)).not.toBeInTheDocument());
  });

  /**
   * THE ROUTE CELL prints the warehouse NAMES and CODES the master resolved — never the ids the
   * transfer carries — and a cancelled row keeps the same geometry struck through, which is how the
   * design says «this route never happened» without reaching for a second layout.
   */
  it('prints the route from the warehouse master, struck through on a cancelled row', async () => {
    grantAll();
    transfersMock.mockResolvedValue({
      items: [transfer({ id: 'tr-cancelled', status: 'CANCELLED' })],
      total: 1,
    });

    render(<InventoryTransfersView />);

    const row = await screen.findByTestId('inventory-transfer-tr-cancelled');
    expect(row).toHaveTextContent('انبار مرکزی');
    expect(row).toHaveTextContent('WH-MAIN');
    expect(row).toHaveTextContent('انبار خط تولید');
    expect(row).toHaveTextContent('WH-LINE');
    // Ids are for the API, codes for the operator: the raw id never reaches the screen.
    expect(row).not.toHaveTextContent('wh-main');
    expect(row).not.toHaveTextContent('wh-line');
    expect(row.querySelector('.line-through')).not.toBeNull();
  });

  /** The closing explainer is the screen's one statement of the mechanism — and it stays that. */
  it('explains who is debited, who is charged, and that in-transit stock belongs to no shelf', async () => {
    grantAll();
    transfersMock.mockResolvedValue({ items: [transfer()], total: 1 });

    render(<InventoryTransfersView />);

    const mechanism = await screen.findByTestId('inventory-transfer-mechanism');
    expect(mechanism).toHaveTextContent('سازوکار کسر و اضافه خودکار موجودی انبار‌ها');
    expect(mechanism).toHaveTextContent('انبار مبدأ — کسر');
    expect(mechanism).toHaveTextContent('انبار مقصد — شارژ');
  });
});