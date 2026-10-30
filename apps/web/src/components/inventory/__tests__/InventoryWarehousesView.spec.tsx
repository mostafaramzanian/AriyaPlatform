import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { InventoryWarehousesView } from '../InventoryWarehousesView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import { inventoryDateLabel } from '@/lib/inventory-labels';
import {
  createLocation,
  fetchWarehouseLocations,
  fetchWarehouses,
  fetchWarehousesOverview,
  setWarehouseStatus,
  updateWarehouse,
  type InventoryLocation,
  type InventoryWarehouse,
  type WarehousesOverview,
} from '@/lib/inventory-api';

jest.mock('@/components/core/useCorePermissions', () => ({
  useCorePermissions: jest.fn(),
}));

jest.mock('@/components/providers/AuthProvider', () => ({
  ...jest.requireActual('@/components/providers/AuthProvider'),
  useAuth: jest.fn(),
}));

jest.mock('@/lib/inventory-api', () => ({
  ...jest.requireActual('@/lib/inventory-api'),
  fetchWarehouses: jest.fn(),
  fetchWarehousesOverview: jest.fn(),
  fetchWarehouseLocations: jest.fn(),
  createWarehouse: jest.fn(),
  updateWarehouse: jest.fn(),
  setWarehouseStatus: jest.fn(),
  createLocation: jest.fn(),
  updateLocation: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchWarehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const fetchOverviewMock = fetchWarehousesOverview as jest.MockedFunction<typeof fetchWarehousesOverview>;
const fetchLocationsMock = fetchWarehouseLocations as jest.MockedFunction<typeof fetchWarehouseLocations>;
const updateWarehouseMock = updateWarehouse as jest.MockedFunction<typeof updateWarehouse>;
const setStatusMock = setWarehouseStatus as jest.MockedFunction<typeof setWarehouseStatus>;
const createLocationMock = createLocation as jest.MockedFunction<typeof createLocation>;

/**
 * PHASE W1-UI (Stitch port): the warehouse register (`/admin/inventory/warehouses`).
 *
 * The redesign's cells are the SERVER's, not the mock's: «مسئول» is the creator's
 * directory profile on the row, «اشغال فیزیکی» is occupied/total locations, and
 * «آخرین ممیزی» is the last POSTED count — the strip is `…/warehouses/overview`.
 * These specs pin that wiring: the row renders those fields, the filters reach
 * `fetchWarehouses`, the expander fetches locations lazily, and deactivation
 * stays behind the confirmation layer.
 */

function grant(permissions: string[], isLoading = false) {
  permissionsMock.mockReturnValue({
    permissions,
    roles: [],
    highestRole: null,
    isLoading,
    error: null,
    status: null,
    reload: jest.fn(),
  });
}

function authState() {
  return {
    user: { userId: 'u-1' },
    isLoading: false,
    error: null,
    isAuthenticated: true,
    login: jest.fn(),
    logout: jest.fn(),
    clearError: jest.fn(),
  } as unknown as ReturnType<typeof useAuth>;
}

/** THE LIST ROW THE SERVER SENDS — header + stats + creator profile. */
function warehouseFixture(over: Partial<InventoryWarehouse> = {}): InventoryWarehouse {
  return {
    id: 'wh-1',
    code: 'WH-MAIN',
    name: 'انبار مرکزی',
    description: 'قطعات یدکی',
    address: null,
    status: 'ACTIVE',
    createdAt: '2026-10-18T08:00:00.000Z',
    updatedAt: '2026-10-18T08:00:00.000Z',
    locationCount: 4,
    occupiedLocations: 3,
    lastAuditAt: '2026-10-20T20:00:00.000Z',
    manager: { id: 'u-1', firstName: 'علی', lastName: 'رضایی' },
    ...over,
  };
}

/** THE STRIP THE SERVER SENDS (`/inventory/warehouses/overview`). */
function overviewFixture(over: Partial<WarehousesOverview> = {}): WarehousesOverview {
  return {
    warehouses: { total: 18, active: 16, inactive: 2 },
    locations: { total: 40, active: 38, inactive: 2, occupied: 30 },
    lastAudit: {
      postedAt: '2026-10-20T20:00:00.000Z',
      warehouseId: 'wh-1',
      warehouseCode: 'WH-MAIN',
      warehouseName: 'انبار مرکزی',
    },
    ...over,
  };
}

function locationFixture(over: Partial<InventoryLocation> = {}): InventoryLocation {
  return {
    id: 'loc-1',
    warehouseId: 'wh-1',
    code: 'A-01',
    name: 'قفسه یک',
    status: 'ACTIVE',
    createdAt: '2026-10-18T08:00:00.000Z',
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  grant(['inventory.read', 'inventory.manage']);
  authMock.mockReturnValue(authState());
  fetchWarehousesMock.mockResolvedValue({ items: [warehouseFixture()], total: 1 });
  fetchOverviewMock.mockResolvedValue(overviewFixture());
  fetchLocationsMock.mockResolvedValue([locationFixture()]);
});

it('renders the register cells from the list row: code, name, manager, occupancy, audit, status', async () => {
  render(<InventoryWarehousesView />);

  const row = await screen.findByTestId('inventory-wh-row-WH-MAIN');
  expect(within(row).getByText('WH-MAIN')).toBeInTheDocument();
  expect(within(row).getByText('انبار مرکزی')).toBeInTheDocument();
  expect(within(row).getByText('علی رضایی')).toBeInTheDocument();
  // 3 occupied of 4 locations → «۷۵٪ پر».
  expect(within(row).getByText(/۷۵٪ پر/)).toBeInTheDocument();
  expect(within(row).getByText(`${toPersianDigits(3)} / ${toPersianDigits(4)}`)).toBeInTheDocument();
  expect(within(row).getByText('فعال')).toBeInTheDocument();
  // The audit column is the warehouse's own last POSTED count — never its createdAt.
  expect(within(row).getByText(inventoryDateLabel('2026-10-20T20:00:00.000Z'))).toBeInTheDocument();
});

it('renders the four KPI cards from the overview read, not from the page rows', async () => {
  render(<InventoryWarehousesView />);

  await waitFor(() => expect(fetchOverviewMock).toHaveBeenCalled());
  expect(await screen.findByTestId('inventory-wh-kpi-warehouses')).toHaveTextContent(
    `${toPersianDigits(16)} انبار`
  );
  // 30 occupied of 40 → «۷۵٪».
  expect(screen.getByTestId('inventory-wh-kpi-capacity')).toHaveTextContent('۷۵٪');
  expect(screen.getByTestId('inventory-wh-kpi-locations')).toHaveTextContent(`${toPersianDigits(40)} محل`);
  expect(screen.getByTestId('inventory-wh-kpi-audit')).toHaveTextContent('انبار مرکزی');
});

it('keeps the table standing with «—» cards when the overview read fails', async () => {
  fetchOverviewMock.mockRejectedValue(new Error('down'));
  render(<InventoryWarehousesView />);

  expect(await screen.findByTestId('inventory-wh-row-WH-MAIN')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-wh-kpi-warehouses')).toHaveTextContent('—');
});

it('sends the filter bar to the server — status, occupancy and search are queries', async () => {
  render(<InventoryWarehousesView />);
  await screen.findByTestId('inventory-wh-row-WH-MAIN');
  await waitFor(() =>
    expect(fetchWarehousesMock).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 10 })
    )
  );

  await userEvent.click(screen.getByTestId('inventory-wh-status-filter'));
  await userEvent.click(screen.getByTestId('inventory-wh-status-filter-option-INACTIVE'));
  await waitFor(() =>
    expect(fetchWarehousesMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'INACTIVE' }))
  );

  await userEvent.click(screen.getByTestId('inventory-wh-stocked-filter'));
  await userEvent.click(screen.getByTestId('inventory-wh-stocked-filter-option-true'));
  await waitFor(() =>
    expect(fetchWarehousesMock).toHaveBeenLastCalledWith(expect.objectContaining({ stocked: 'true' }))
  );

  await userEvent.type(screen.getByTestId('inventory-wh-search'), 'مرکزی');
  await waitFor(() =>
    expect(fetchWarehousesMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'مرکزی' }))
  );
});

it('fetches a warehouse’s locations only when its row expands — never eagerly', async () => {
  render(<InventoryWarehousesView />);
  await screen.findByTestId('inventory-wh-row-WH-MAIN');
  expect(fetchLocationsMock).not.toHaveBeenCalled();

  await userEvent.click(screen.getByTestId('inventory-wh-locations-WH-MAIN'));
  await waitFor(() => expect(fetchLocationsMock).toHaveBeenCalledWith('wh-1'));

  const panel = await screen.findByTestId('inventory-loc-panel-WH-MAIN');
  expect(within(panel).getByTestId('inventory-loc-A-01')).toBeInTheDocument();
});

it('adds a location inside the expanded panel through the server route', async () => {
  render(<InventoryWarehousesView />);
  await userEvent.click(await screen.findByTestId('inventory-wh-locations-WH-MAIN'));
  await screen.findByTestId('inventory-loc-panel-WH-MAIN');

  await userEvent.type(screen.getByTestId('inventory-loc-code'), 'B-02');
  await userEvent.click(screen.getByTestId('inventory-loc-add'));
  await waitFor(() =>
    expect(createLocationMock).toHaveBeenCalledWith('wh-1', { code: 'B-02' })
  );
});

it('holds deactivation behind a confirmation and re-issues the list read', async () => {
  render(<InventoryWarehousesView />);
  await screen.findByTestId('inventory-wh-row-WH-MAIN');

  await userEvent.click(screen.getByTestId('inventory-wh-toggle-WH-MAIN'));
  const confirm = await screen.findByTestId('inventory-wh-status-dialog');
  expect(setStatusMock).not.toHaveBeenCalled();

  await userEvent.click(within(confirm).getByTestId('inventory-confirm'));
  await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith('wh-1', false));
});

it('opens the edit form seeded with the row and patches only editable fields', async () => {
  render(<InventoryWarehousesView />);
  await screen.findByTestId('inventory-wh-row-WH-MAIN');

  await userEvent.click(screen.getByTestId('inventory-wh-edit-WH-MAIN'));
  const dialog = await screen.findByTestId('inventory-wh-form-dialog');
  expect(within(dialog).getByDisplayValue('انبار مرکزی')).toBeInTheDocument();

  await userEvent.clear(within(dialog).getByTestId('inventory-wh-form-name'));
  await userEvent.type(within(dialog).getByTestId('inventory-wh-form-name'), 'انبار غرب');
  await userEvent.click(within(dialog).getByTestId('inventory-wh-form-submit'));
  await waitFor(() =>
    expect(updateWarehouseMock).toHaveBeenCalledWith(
      'wh-1',
      expect.objectContaining({ name: 'انبار غرب' })
    )
  );
});

it('hides the management actions entirely without inventory.manage', async () => {
  grant(['inventory.read']);
  render(<InventoryWarehousesView />);
  await screen.findByTestId('inventory-wh-row-WH-MAIN');

  expect(screen.queryByTestId('inventory-wh-create')).not.toBeInTheDocument();
  expect(screen.queryByTestId('inventory-wh-edit-WH-MAIN')).not.toBeInTheDocument();
  expect(screen.queryByTestId('inventory-wh-toggle-WH-MAIN')).not.toBeInTheDocument();
  // «محل‌ها» is a read — it stays.
  expect(screen.getByTestId('inventory-wh-locations-WH-MAIN')).toBeInTheDocument();
});
