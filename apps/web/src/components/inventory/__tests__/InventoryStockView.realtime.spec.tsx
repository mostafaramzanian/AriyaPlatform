import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Phase 7.16.2 — row 2 of the Phase 7.16 smallest-test plan: the CONSUMER leg for
 * the inventory registers, proven on `InventoryStockView` as the plan's named
 * REPRESENTATIVE of the seven `'shared'`-channel inventory views.
 *
 * The PRODUCER half is already proven (`inventory-realtime.spec.ts`:
 * `inventory.changed` to `inventory.read` holders minus the actor, silent with no
 * audience, a resolver failure never failing the committed write). This spec
 * proves the other half: a REAL frame on the socket makes the REAL register re-run
 * its OWN authorized reads over the SAME filters and repaint — no reload, no
 * permission bypass, no second read for a replayed frame.
 *
 * The payload used here is the exact one `inventory-realtime.ts:43` publishes:
 * `{ entity, id }` with `entity` from `'stock' | 'item' | 'warehouse' | 'count' | 'transfer'`.
 *
 * FALSIFICATION: every case below is driven by the `sharedVersion` dep on the
 * view's three fetch effects (`InventoryStockView.tsx:205,228,252`). Delete that
 * dep and the frame never causes a read, so the re-read assertions fail.
 */

jest.mock('@/lib/auth-api', () => ({
  getAccessToken: jest.fn(() => 'token'),
  isTokenExpired: jest.fn(() => false),
  refreshAccessToken: jest.fn(async () => 'token'),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/admin/inventory/stock',
}));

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
}));

import { InventoryStockView } from '../InventoryStockView';
import { RESYNC_STAGGER_MS, RealtimeProvider } from '../../providers/RealtimeProvider';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import {
  fetchBalances,
  fetchItems,
  fetchReconciliation,
  fetchStockOverview,
  fetchWarehouseLocations,
  fetchWarehouses,
} from '@/lib/inventory-api';

/** The same fake transport every other realtime consumer spec drives. */
class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(): void {}
  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }
  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  emit(event: string, data: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ event, data }) });
  }
}

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const balancesMock = fetchBalances as jest.MockedFunction<typeof fetchBalances>;
const reconMock = fetchReconciliation as jest.MockedFunction<typeof fetchReconciliation>;
const overviewMock = fetchStockOverview as jest.MockedFunction<typeof fetchStockOverview>;
const locationsMock = fetchWarehouseLocations as jest.MockedFunction<typeof fetchWarehouseLocations>;
const warehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const itemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;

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

/** One server-derived balance row; the figures are the SERVER's, rendered verbatim. */
function balance(onHand: string, available: string) {
  return {
    tenantId: 't-1',
    itemId: ITEM.id,
    warehouseId: WAREHOUSE.id,
    locationId: 'loc-1',
    onHand,
    reserved: '4',
    blocked: '2',
    available,
    updatedAt: '2025-01-05T10:00:00.000Z',
  };
}

function grant(permissions: string[]) {
  authMock.mockReturnValue({ isAuthenticated: true } as unknown as ReturnType<typeof useAuth>);
  permissionsMock.mockReturnValue({
    permissions,
    isLoading: false,
    error: null,
  } as unknown as ReturnType<typeof useCorePermissions>);
  warehousesMock.mockResolvedValue({ items: [WAREHOUSE], total: 1 });
  itemsMock.mockResolvedValue({ items: [ITEM], total: 1 });
  reconMock.mockResolvedValue({ checked: 1, balanced: 1, drifted: [] });
  overviewMock.mockResolvedValue({
    items: { total: 1494, active: 1490, stocked: 1480, registeredToday: 12 },
    cells: { total: 7, holding: 7, shortage: 0 },
    quantities: { onHand: 1500, reserved: 80, blocked: 6, available: 1414 },
    issues: { total: 5 },
  });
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

/** Mounts the real register inside the real provider and opens the socket. */
async function mountStock(): Promise<FakeWebSocket> {
  await act(async () => {
    render(
      <RealtimeProvider>
        <InventoryStockView />
      </RealtimeProvider>,
    );
  });
  await act(async () => {}); // let connect() resolve the token
  const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  await act(async () => {
    ws.open();
  });
  // Socket OPEN bumps every channel once (the reconnect-resync contract), and that resync is
  // delivered in TWO bounded waves (Phase 7.24 / F-724-10). Every baseline below is taken after
  // BOTH waves have landed, never between them — a wave arriving mid-test would look like a
  // second, unexplained read.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, RESYNC_STAGGER_MS + 10));
  });
  return ws;
}

/** Delivers `times` copies of one frame in a single commit, then settles. */
async function deliver(ws: FakeWebSocket, event: string, data: unknown, times = 1): Promise<void> {
  await act(async () => {
    for (let i = 0; i < times; i += 1) ws.emit(event, data);
  });
  await act(async () => {});
}

function reads(): number {
  return balancesMock.mock.calls.length;
}

describe('inventory.changed -> inventory register re-reads without a reload', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    // @ts-expect-error — the provider takes the global constructor.
    globalThis.WebSocket = FakeWebSocket;
    jest.clearAllMocks();
    grant(['inventory.read', 'inventory.manage']);
    balancesMock.mockResolvedValue({ items: [balance('24', '18')], total: 1 });
  });

  it('re-reads its own authorized reads on a frame and repaints the new quantity', async () => {
    const ws = await mountStock();
    expect(await screen.findByTestId('inventory-balance-ITEM-001')).toHaveTextContent('۲۴');
    const readsBefore = reads();
    const overviewBefore = overviewMock.mock.calls.length;
    const reconBefore = reconMock.mock.calls.length;

    // The posting is committed backend-side; the frame names the ROW, never the
    // balance — a repainted figure can only come from the authorized re-read.
    balancesMock.mockResolvedValue({ items: [balance('25', '19')], total: 1 });
    await deliver(ws, 'inventory.changed', { entity: 'stock', id: 'bal-1' });

    await waitFor(() =>
      expect(screen.getByTestId('inventory-balance-ITEM-001')).toHaveTextContent('۲۵'),
    );
    expect(balancesMock).toHaveBeenLastCalledWith({
      warehouseId: undefined,
      search: undefined,
      page: 1,
      pageSize: 25,
    });
    expect(reads()).toBe(readsBefore + 1);
    // The KPI strip and the reconciliation banner read the SAME shared scope, so
    // they re-read too: a new table must never sit under a stale strip.
    expect(overviewMock.mock.calls.length).toBe(overviewBefore + 1);
    expect(overviewMock).toHaveBeenLastCalledWith({ warehouseId: undefined, search: undefined });
    expect(reconMock.mock.calls.length).toBe(reconBefore + 1);
    expect(reconMock).toHaveBeenLastCalledWith(undefined);
  });

  it('keeps the selected warehouse filter while re-reading through it', async () => {
    const ws = await mountStock();
    await screen.findByTestId('inventory-balance-ITEM-001');

    await userEvent.click(screen.getByTestId('inventory-stock-warehouse'));
    await userEvent.click(screen.getByTestId('inventory-stock-warehouse-option-wh-1'));
    await waitFor(() =>
      expect(balancesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ warehouseId: 'wh-1', page: 1 }),
      ),
    );
    const readsBefore = reads();

    balancesMock.mockResolvedValue({ items: [balance('25', '19')], total: 1 });
    await deliver(ws, 'inventory.changed', { entity: 'stock', id: 'bal-2' });

    // Same warehouse, same page: a remount would have dropped back to «همه انبارها».
    await waitFor(() =>
      expect(balancesMock).toHaveBeenLastCalledWith({
        warehouseId: 'wh-1',
        search: undefined,
        page: 1,
        pageSize: 25,
      }),
    );
    expect(reads()).toBe(readsBefore + 1);
  });

  it('turns no frame into a read without inventory.read', async () => {
    // No read grant at all: the register is a closed door, and a live frame must
    // not become the side channel that opens it.
    grant([]);
    const ws = await mountStock();

    expect(await screen.findByText(/دسترسی به موجودی انبار/)).toBeInTheDocument();
    expect(balancesMock).not.toHaveBeenCalled();

    await deliver(ws, 'inventory.changed', { entity: 'stock', id: 'bal-1' });

    expect(balancesMock).not.toHaveBeenCalled();
    expect(overviewMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('inventory-stock-table')).not.toBeInTheDocument();
  });

  it('dedupes a replay, ignores foreign channels, and reads again for a new row', async () => {
    const ws = await mountStock();
    await screen.findByTestId('inventory-balance-ITEM-001');
    const readsBefore = reads();

    // Same row twice in one window: one replay key, one read.
    await deliver(ws, 'inventory.changed', { entity: 'stock', id: 'bal-1' }, 2);
    expect(reads()).toBe(readsBefore + 1);

    // `notification.created` bumps notifications + inbox — never `shared`, which
    // is the only channel this register listens to.
    await deliver(ws, 'notification.created', { id: 'n-1', title: 'اعلان تازه' });
    expect(reads()).toBe(readsBefore + 1);

    // A different row is a different fact and is delivered.
    await deliver(ws, 'inventory.changed', { entity: 'stock', id: 'bal-2' });
    expect(reads()).toBe(readsBefore + 2);
  });
});
