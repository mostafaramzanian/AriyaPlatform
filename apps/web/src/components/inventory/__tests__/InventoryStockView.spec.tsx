import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { InventoryStockView } from '../InventoryStockView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchBalances,
  fetchItems,
  fetchReconciliation,
  fetchStockOverview,
  fetchWarehouseLocations,
  fetchWarehouses,
  postReceipt,
} from '@/lib/inventory-api';
import { CoreApiError } from '@/lib/core-http';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/inventory-api', () => ({
  ...jest.requireActual('@/lib/inventory-api'),
  fetchBalances: jest.fn(),
  fetchReconciliation: jest.fn(),
  fetchStockOverview: jest.fn(),
  fetchWarehouseLocations: jest.fn(),
  fetchWarehouses: jest.fn(),
  fetchItems: jest.fn(),
  postReceipt: jest.fn(),
  createIssue: jest.fn(),
  createAdjustment: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const balancesMock = fetchBalances as jest.MockedFunction<typeof fetchBalances>;
const reconMock = fetchReconciliation as jest.MockedFunction<typeof fetchReconciliation>;
const overviewMock = fetchStockOverview as jest.MockedFunction<typeof fetchStockOverview>;
const locationsMock = fetchWarehouseLocations as jest.MockedFunction<typeof fetchWarehouseLocations>;
const warehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const itemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;
const receiptMock = postReceipt as jest.MockedFunction<typeof postReceipt>;

const WAREHOUSE = {
  id: 'wh-1',
  code: 'WH-MAIN',
  name: 'انبار مرکزی',
  description: null,
  address: null,
  status: 'ACTIVE' as const,
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2025-01-01T00:00:00.000Z',
};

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

function grantAll() {
  authMock.mockReturnValue({ isAuthenticated: true } as never);
  permissionsMock.mockReturnValue({
    permissions: ['inventory.read', 'inventory.manage'],
    isLoading: false,
    error: null,
  } as never);
  warehousesMock.mockResolvedValue({ items: [WAREHOUSE], total: 1 });
  itemsMock.mockResolvedValue({ items: [ITEM], total: 1 });
  reconMock.mockResolvedValue({ checked: 1, balanced: 1, drifted: [] });
  overviewMock.mockResolvedValue({
    items: { total: 1494, active: 1490, stocked: 1480, registeredToday: 12 },
    cells: { total: 7, holding: 7, shortage: 0 },
    quantities: { onHand: 1500, reserved: 80, blocked: 6, available: 1414 },
    issues: { total: 5 },
  });
  // Locations are read PER WAREHOUSE by the view — one request per distinct warehouse on
  // screen, never one per row — and resolve the ids the rows carry into printed codes.
  locationsMock.mockResolvedValue([
    {
      id: 'loc-1',
      warehouseId: WAREHOUSE.id,
      code: 'B-12-04',
      name: null,
      status: 'ACTIVE',
      createdAt: '2025-01-01T00:00:00.000Z',
    },
  ]);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('InventoryStockView', () => {
  it('renders the forbidden state when inventory.read is absent', async () => {
    authMock.mockReturnValue({ isAuthenticated: true } as never);
    permissionsMock.mockReturnValue({ permissions: [], isLoading: false, error: null } as never);

    render(<InventoryStockView />);

    expect(await screen.findByText(/دسترسی به موجودی انبار/)).toBeInTheDocument();
    expect(balancesMock).not.toHaveBeenCalled();
  });

  it('renders server-derived balances with computed available quantities', async () => {
    grantAll();
    balancesMock.mockResolvedValue({
      items: [
        {
          tenantId: 't-1',
          itemId: ITEM.id,
          warehouseId: WAREHOUSE.id,
          locationId: '',
          onHand: '24',
          reserved: '4',
          blocked: '2',
          available: '18',
          updatedAt: '2025-01-05T10:00:00.000Z',
        },
      ],
      total: 1,
    });

    render(<InventoryStockView />);

    const row = await screen.findByTestId('inventory-balance-ITEM-001');
    expect(row).toHaveTextContent('کابل شبکه');
    expect(row).toHaveTextContent('WH-MAIN');
    expect(row).toHaveTextContent('۲۴');
    // available is the SERVER'S figure, rendered verbatim — not computed here.
    expect(screen.getByTestId('inventory-balance-ITEM-001')).toHaveTextContent('۱۸');
  });

  it('renders the KPI strip and the row’s location code from their own scoped reads', async () => {
    grantAll();
    balancesMock.mockResolvedValue({
      items: [
        {
          tenantId: 't-1',
          itemId: ITEM.id,
          warehouseId: WAREHOUSE.id,
          locationId: 'loc-1',
          onHand: '24',
          reserved: '4',
          blocked: '2',
          available: '18',
          updatedAt: '2025-01-05T10:00:00.000Z',
        },
      ],
      total: 1,
    });

    render(<InventoryStockView />);

    // The strip is the SERVER'S aggregate for the whole filtered scope — 1494 items and 1414
    // available — not a sum of the single row the table happens to be showing.
    const strip = await screen.findByTestId('inventory-stock-kpis');
    expect(strip).toHaveTextContent('۱۴۹۴');
    expect(strip).toHaveTextContent('۱۴۱۴');
    expect(screen.getByTestId('inventory-kpi-items')).toHaveTextContent('۱۲');
    expect(screen.getByTestId('inventory-kpi-shortage')).toHaveTextContent('۰');
    // One strip read, carrying the table's own two filters (both empty at first paint).
    expect(overviewMock).toHaveBeenCalledWith({ warehouseId: undefined, search: undefined });

    // The row's location comes over as an id; the code the zip prints is resolved from ONE
    // read per distinct warehouse on screen, and the id is never shown to a user.
    const row = await screen.findByTestId('inventory-balance-ITEM-001');
    await waitFor(() => expect(row).toHaveTextContent('B-12-04'));
    expect(locationsMock).toHaveBeenCalledWith(WAREHOUSE.id);
  });

  it('shows the drift banner when reconciliation reports discrepancies', async () => {
    grantAll();
    reconMock.mockResolvedValue({
      checked: 2,
      balanced: 1,
      drifted: [
        {
          itemId: ITEM.id,
          warehouseId: WAREHOUSE.id,
          locationId: '',
          ledger: '20',
          stored: '24',
          drift: '-4',
          balanced: false,
        },
      ],
    });
    balancesMock.mockResolvedValue({ items: [], total: 0 });

    render(<InventoryStockView />);

    const banner = await screen.findByTestId('inventory-drift-banner');
    expect(banner).toHaveTextContent('انحراف دفتر گردش');
    expect(banner).toHaveTextContent('دفتر ۲۰');
    expect(banner).toHaveTextContent('ذخیره ۲۴');
  });

  it('posts a receipt with a stable idempotency key and blocks a double submit', async () => {
    grantAll();
    balancesMock.mockResolvedValue({ items: [], total: 0 });
    let resolveReceipt: (() => void) | undefined;
    receiptMock.mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof postReceipt>>>((resolve) => {
          resolveReceipt = () => resolve({} as Awaited<ReturnType<typeof postReceipt>>);
        })
    );

    render(<InventoryStockView />);

    await userEvent.click(await screen.findByTestId('inventory-post-receipt'));

    // The posting dialog requires real selections — the pickers are listbox
    // triggers, so choose each option from the opened list.
    await userEvent.click(await screen.findByTestId('inventory-posting-item'));
    await userEvent.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await userEvent.click(await screen.findByTestId('inventory-posting-wh'));
    await userEvent.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await userEvent.type(screen.getByTestId('inventory-posting-qty'), '5');
    await userEvent.click(await screen.findByTestId('inventory-posting-unit'));
    await userEvent.click(await screen.findByRole('option', { name: /متر \(واحد پایه\)/ }));

    const submit = screen.getByTestId('inventory-posting-submit');
    await userEvent.click(submit);
    // A second click while the request is in flight must not fire a second post.
    await userEvent.click(submit).catch(() => undefined);

    await waitFor(() => expect(receiptMock).toHaveBeenCalledTimes(1));
    const call = receiptMock.mock.calls[0][0];
    expect(call).toMatchObject({
      itemId: ITEM.id,
      warehouseId: WAREHOUSE.id,
      quantity: 5,
      unit: 'متر',
      sourceType: 'manual.receipt',
    });
    // The minted sourceId is a uuid — the idempotency key for this dialog instance.
    expect(call.sourceId).toMatch(/^[0-9a-f-]{36}$/);

    resolveReceipt?.();
  });

  it('surfaces the server refusal verbatim on a rejected posting', async () => {
    grantAll();
    balancesMock.mockResolvedValue({ items: [], total: 0 });
    receiptMock.mockRejectedValue(new CoreApiError('موجودی کافی نیست.', 409));

    render(<InventoryStockView />);

    await userEvent.click(await screen.findByTestId('inventory-post-receipt'));
    await userEvent.click(await screen.findByTestId('inventory-posting-item'));
    await userEvent.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await userEvent.click(await screen.findByTestId('inventory-posting-wh'));
    await userEvent.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await userEvent.type(screen.getByTestId('inventory-posting-qty'), '5');
    await userEvent.click(await screen.findByTestId('inventory-posting-unit'));
    await userEvent.click(await screen.findByRole('option', { name: /متر \(واحد پایه\)/ }));
    await userEvent.click(screen.getByTestId('inventory-posting-submit'));

    expect(await screen.findByTestId('inventory-posting-error')).toHaveTextContent(
      'موجودی کافی نیست.'
    );
  });

  /**
   * THE PLATFORM POPUP RULE (docs/PLATFORM-POPUP-DISMISSAL.md) on the posting dialog — plus
   * the half that must NOT happen: once the posting has been sent, neither Escape nor a
   * backdrop click may abandon it.
   */
  it('closes the posting dialog on Escape/backdrop, and neither while the post is in flight', async () => {
    grantAll();
    balancesMock.mockResolvedValue({ items: [], total: 0 });

    render(<InventoryStockView />);

    const dialogId = 'inventory-posting-receipt';
    const openPosting = async () => {
      await userEvent.click(await screen.findByTestId('inventory-post-receipt'));
      return screen.findByTestId(dialogId);
    };

    // Escape.
    await openPosting();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId(dialogId)).not.toBeInTheDocument());

    // The empty backdrop dismisses; a click inside the panel never does.
    const dialog = await openPosting();
    await userEvent.click(screen.getByTestId('inventory-posting-qty'));
    expect(screen.getByTestId(dialogId)).toBeInTheDocument();
    fireEvent.click(dialog);
    await waitFor(() => expect(screen.queryByTestId(dialogId)).not.toBeInTheDocument());

    // In flight: the request is held open, so both paths must be inert.
    let resolveReceipt: (() => void) | undefined;
    receiptMock.mockImplementation(
      () =>
        new Promise<Awaited<ReturnType<typeof postReceipt>>>((resolve) => {
          resolveReceipt = () => resolve({} as Awaited<ReturnType<typeof postReceipt>>);
        })
    );

    await openPosting();
    await userEvent.click(await screen.findByTestId('inventory-posting-item'));
    await userEvent.click(await screen.findByRole('option', { name: /ITEM-001/ }));
    await userEvent.click(await screen.findByTestId('inventory-posting-wh'));
    await userEvent.click(await screen.findByRole('option', { name: /WH-MAIN/ }));
    await userEvent.type(screen.getByTestId('inventory-posting-qty'), '5');
    await userEvent.click(await screen.findByTestId('inventory-posting-unit'));
    await userEvent.click(await screen.findByRole('option', { name: /متر \(واحد پایه\)/ }));
    await userEvent.click(screen.getByTestId('inventory-posting-submit'));
    await waitFor(() => expect(receiptMock).toHaveBeenCalledTimes(1));

    await userEvent.keyboard('{Escape}');
    fireEvent.click(screen.getByTestId(dialogId));
    expect(screen.getByTestId(dialogId)).toBeInTheDocument();
    expect(receiptMock).toHaveBeenCalledTimes(1);

    resolveReceipt?.();
    await waitFor(() => expect(screen.queryByTestId(dialogId)).not.toBeInTheDocument());
  });
});
