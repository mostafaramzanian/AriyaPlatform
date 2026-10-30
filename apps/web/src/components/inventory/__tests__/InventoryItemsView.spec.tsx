import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { InventoryItemsView } from '../InventoryItemsView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  addItemUnit,
  fetchItem,
  fetchItems,
  fetchItemsOverview,
  setItemStatus,
  updateItem,
  type InventoryItem,
  type ItemsOverview,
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
  fetchItems: jest.fn(),
  fetchItemsOverview: jest.fn(),
  fetchItem: jest.fn(),
  addItemUnit: jest.fn(),
  setItemStatus: jest.fn(),
  updateItem: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchItemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;
const fetchOverviewMock = fetchItemsOverview as jest.MockedFunction<typeof fetchItemsOverview>;
const fetchItemMock = fetchItem as jest.MockedFunction<typeof fetchItem>;
const addUnitMock = addItemUnit as jest.MockedFunction<typeof addItemUnit>;
const setStatusMock = setItemStatus as jest.MockedFunction<typeof setItemStatus>;
const updateMock = updateItem as jest.MockedFunction<typeof updateItem>;

/**
 * PHASE W1-UI (Stitch port): the SKU register (`/admin/inventory/items`).
 *
 * The strip is `GET …/items/overview` — the cards are NEVER a sum over the page
 * the table happens to be standing on. The «وضعیت» filter reaches the server as
 * `status` (an INACTIVE pick is what `activeOnly` can never express), and the
 * detail sheet is the design's unit-ratio panel fed by `fetchItem`.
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

function itemFixture(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'it-1',
    sku: 'QAVIS-ITEM-1',
    name: 'کالای آزمون QA — الف',
    description: null,
    itemType: 'STOCKED',
    baseUnit: 'عدد',
    trackingMode: 'NONE',
    expiryTracked: false,
    status: 'ACTIVE',
    units: [],
    createdAt: '2026-10-18T08:00:00.000Z',
    updatedAt: '2026-10-18T08:00:00.000Z',
    ...over,
  };
}

/** THE STRIP THE SERVER SENDS (`/inventory/items/overview`). */
function overviewFixture(over: Partial<ItemsOverview> = {}): ItemsOverview {
  return {
    items: { total: 2840, active: 2715, inactive: 125 },
    types: [{ itemType: 'STOCKED', count: 2840 }],
    multiUnit: 842,
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  grant(['inventory.read', 'inventory.manage']);
  authMock.mockReturnValue(authState());
  fetchItemsMock.mockResolvedValue({ items: [itemFixture()], total: 1 });
  fetchOverviewMock.mockResolvedValue(overviewFixture());
  fetchItemMock.mockResolvedValue(itemFixture());
});

it('renders the register cells from the list row: sku, name, type, unit, tracking, status', async () => {
  render(<InventoryItemsView />);

  const row = await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');
  expect(within(row).getByText('QAVIS-ITEM-1')).toBeInTheDocument();
  expect(within(row).getByText('کالای آزمون QA — الف')).toBeInTheDocument();
  expect(within(row).getByTestId('inventory-item-type-STOCKED')).toBeInTheDocument();
  expect(within(row).getByText('عدد')).toBeInTheDocument();
  expect(within(row).getByText('بدون ردیابی')).toBeInTheDocument();
  expect(within(row).getByTestId('inventory-item-status-ACTIVE')).toBeInTheDocument();
});

it('renders the four KPI cards from the overview read, not from the page rows', async () => {
  render(<InventoryItemsView />);

  await waitFor(() => expect(fetchOverviewMock).toHaveBeenCalled());
  expect(await screen.findByTestId('inventory-item-kpi-active')).toHaveTextContent(
    toPersianDigits(2715)
  );
  expect(screen.getByTestId('inventory-item-kpi-multiunit')).toHaveTextContent(toPersianDigits(842));
  expect(screen.getByTestId('inventory-item-kpi-inactive')).toHaveTextContent(toPersianDigits(125));
  expect(screen.getByTestId('inventory-item-kpi-type')).toHaveTextContent('۱۰۰');
});

it('keeps the table standing with «—» cards when the overview read fails', async () => {
  fetchOverviewMock.mockRejectedValue(new Error('down'));
  render(<InventoryItemsView />);

  expect(await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-item-kpi-active')).toHaveTextContent('—');
});

it('sends type, status and search to the server — INACTIVE is a status pick', async () => {
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 25 })
    )
  );

  await userEvent.click(screen.getByTestId('inventory-item-type-filter'));
  await userEvent.click(screen.getByTestId('inventory-item-type-filter-option-SERVICE'));
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenLastCalledWith(expect.objectContaining({ itemType: 'SERVICE' }))
  );

  await userEvent.click(screen.getByTestId('inventory-item-status-filter'));
  await userEvent.click(screen.getByTestId('inventory-item-status-filter-option-INACTIVE'));
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'INACTIVE' }))
  );

  await userEvent.type(screen.getByTestId('inventory-item-search'), 'QAVIS');
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'QAVIS' }))
  );
});

it('opens the detail sheet and adds a conversion unit through the server route', async () => {
  fetchItemMock.mockResolvedValue(
    itemFixture({ units: [{ id: 'un-1', itemId: 'it-1', unit: 'بسته', ratioToBase: '12' }] })
  );
  render(<InventoryItemsView />);

  await userEvent.click(await screen.findByTestId('inventory-item-detail-QAVIS-ITEM-1'));
  const dialog = await screen.findByTestId('inventory-item-detail-dialog');
  expect(within(dialog).getByText('واحد پایه — نسبت ۱')).toBeInTheDocument();
  expect(within(dialog).getByTestId('inventory-unit-بسته')).toBeInTheDocument();

  await userEvent.type(within(dialog).getByTestId('inventory-unit-name'), 'کارتن');
  await userEvent.type(within(dialog).getByTestId('inventory-unit-ratio'), '24');
  await userEvent.click(within(dialog).getByTestId('inventory-unit-add'));
  await waitFor(() =>
    expect(addUnitMock).toHaveBeenCalledWith('it-1', { unit: 'کارتن', ratioToBase: 24 })
  );
});

it('holds deactivation behind a confirmation and sends nothing on the click alone', async () => {
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');

  await userEvent.click(screen.getByTestId('inventory-item-toggle-QAVIS-ITEM-1'));
  const confirm = await screen.findByTestId('inventory-item-status-dialog');
  expect(setStatusMock).not.toHaveBeenCalled();

  await userEvent.click(within(confirm).getByTestId('inventory-confirm'));
  await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith('it-1', false));
});

it('clears every filter from the empty state when the register comes back empty', async () => {
  fetchItemsMock.mockResolvedValue({ items: [], total: 0 });
  render(<InventoryItemsView />);

  // A filter is what makes the empty state offer «پاک کردن فیلترها».
  await userEvent.click(await screen.findByTestId('inventory-item-type-filter'));
  await userEvent.click(screen.getByTestId('inventory-item-type-filter-option-SERVICE'));
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenLastCalledWith(expect.objectContaining({ itemType: 'SERVICE' }))
  );

  await userEvent.click(await screen.findByTestId('inventory-item-clear-filters'));
  await waitFor(() =>
    expect(fetchItemsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: undefined, itemType: undefined, status: undefined })
    )
  );
});

it('edits an item through PATCH /inventory/items/:id and refetches the list', async () => {
  updateMock.mockResolvedValue(itemFixture({ name: 'کالای ویرایش‌شده' }));
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');

  await userEvent.click(screen.getByTestId('inventory-item-edit-QAVIS-ITEM-1'));
  const dialog = await screen.findByTestId('inventory-item-form-dialog');
  // Immutable server-side fields stay locked in edit mode.
  expect(within(dialog).getByTestId('inventory-item-form-sku')).toBeDisabled();
  expect(within(dialog).getByTestId('inventory-item-form-baseunit')).toBeDisabled();
  expect(within(dialog).getByTestId('inventory-item-form-name')).toHaveValue('کالای آزمون QA — الف');

  fetchItemsMock.mockClear();
  await userEvent.clear(within(dialog).getByTestId('inventory-item-form-name'));
  await userEvent.type(within(dialog).getByTestId('inventory-item-form-name'), 'کالای ویرایش‌شده');
  await userEvent.click(within(dialog).getByTestId('inventory-item-form-submit'));

  await waitFor(() =>
    expect(updateMock).toHaveBeenCalledWith(
      'it-1',
      expect.objectContaining({ name: 'کالای ویرایش‌شده' })
    )
  );
  // Success must re-read the register — not just trust the PATCH response.
  await waitFor(() => expect(fetchItemsMock).toHaveBeenCalled());
});

it('does not show a false success when the update fails', async () => {
  updateMock.mockRejectedValue(new Error('server rejected'));
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');

  await userEvent.click(screen.getByTestId('inventory-item-edit-QAVIS-ITEM-1'));
  const dialog = await screen.findByTestId('inventory-item-form-dialog');
  await userEvent.click(within(dialog).getByTestId('inventory-item-form-submit'));

  await waitFor(() => expect(updateMock).toHaveBeenCalled());
  expect(await screen.findByText('server rejected')).toBeInTheDocument();
});

it('export walks every filtered page, not just the first 200', async () => {
  fetchItemsMock
    .mockResolvedValueOnce({ items: [itemFixture()], total: 2 }) // the table's page
    .mockResolvedValueOnce({ items: [itemFixture()], total: 2 }) // export page 1
    .mockResolvedValueOnce({ items: [itemFixture({ id: 'it-2', sku: 'QAVIS-ITEM-2' })], total: 2 }); // export page 2
  const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const createUrlSpy = jest.fn(() => 'blob:mock');
  const revokeUrlSpy = jest.fn();
  Object.assign(URL, { createObjectURL: createUrlSpy, revokeObjectURL: revokeUrlSpy });
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');

  await userEvent.click(screen.getByTestId('inventory-item-export'));
  await waitFor(() => expect(clickSpy).toHaveBeenCalled());
  // The export re-issued the read at page 2 — the filtered total demanded it.
  expect(fetchItemsMock).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 200 }));
  clickSpy.mockRestore();
});

it('hides the management actions entirely without inventory.manage', async () => {
  grant(['inventory.read']);
  render(<InventoryItemsView />);
  await screen.findByTestId('inventory-item-row-QAVIS-ITEM-1');

  expect(screen.queryByTestId('inventory-item-create')).not.toBeInTheDocument();
  expect(screen.queryByTestId('inventory-item-toggle-QAVIS-ITEM-1')).not.toBeInTheDocument();
  // «جزئیات» is a read — it stays.
  expect(screen.getByTestId('inventory-item-detail-QAVIS-ITEM-1')).toBeInTheDocument();
});
