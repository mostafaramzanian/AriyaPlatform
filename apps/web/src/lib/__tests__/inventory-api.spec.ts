import {
  fetchItems,
  updateItem,
  setItemStatus,
  addItemUnit,
  fetchWarehouses,
  fetchBalances,
  fetchCounts,
  postCount,
  cancelCount,
  reverseMovement,
} from '../inventory-api';
import { coreGet, corePatch, corePost } from '../core-http';

jest.mock('../core-http', () => ({
  ...jest.requireActual('../core-http'),
  coreGet: jest.fn(),
  corePost: jest.fn(),
  corePatch: jest.fn(),
}));

const getMock = coreGet as jest.MockedFunction<typeof coreGet>;
const postMock = corePost as jest.MockedFunction<typeof corePost>;
const patchMock = corePatch as jest.MockedFunction<typeof corePatch>;

/**
 * W1-API: the client's route/verb/query contract against the controllers under
 * `apps/api/src/modules/inventory/`. Booleans are the sharp edge — an explicit
 * `activeOnly=false` must survive serialization as the STRING "false", because
 * the server parses it back to a real `false` (item.dto.ts toOptionalBoolean).
 */

beforeEach(() => {
  jest.clearAllMocks();
  getMock.mockResolvedValue({ items: [], total: 0 });
  postMock.mockResolvedValue({});
  patchMock.mockResolvedValue({});
});

function lastGetUrl(): string {
  const calls = getMock.mock.calls;
  return calls[calls.length - 1][0];
}

it('serialises activeOnly=true and activeOnly=false as DISTINCT query strings', async () => {
  await fetchItems({ activeOnly: true });
  expect(lastGetUrl()).toContain('activeOnly=true');

  await fetchItems({ activeOnly: false });
  expect(lastGetUrl()).toContain('activeOnly=false');
});

it('omits activeOnly entirely when the status filter carries the meaning', async () => {
  await fetchItems({ status: 'INACTIVE' });
  expect(lastGetUrl()).toContain('status=INACTIVE');
  expect(lastGetUrl()).not.toContain('activeOnly');
});

it('passes search, itemType and paging through untouched', async () => {
  await fetchItems({ search: 'QAVIS-ITEM', itemType: 'SERVICE', page: 3, pageSize: 25 });
  const url = lastGetUrl();
  expect(url).toContain('search=QAVIS-ITEM');
  expect(url).toContain('itemType=SERVICE');
  expect(url).toContain('page=3');
  expect(url).toContain('pageSize=25');
});

it('PATCHes /inventory/items/:id with only the editable fields', async () => {
  await updateItem('it-9', { name: 'نام جدید', trackingMode: 'LOT' });
  expect(patchMock).toHaveBeenCalledWith('/inventory/items/it-9', {
    name: 'نام جدید',
    trackingMode: 'LOT',
  });
});

it('posts status transitions to the verb routes, never PATCH', async () => {
  await setItemStatus('it-1', false);
  expect(postMock).toHaveBeenCalledWith('/inventory/items/it-1/deactivate');
  await setItemStatus('it-1', true);
  expect(postMock).toHaveBeenCalledWith('/inventory/items/it-1/activate');
});

it('posts unit ratios to the item units route', async () => {
  await addItemUnit('it-1', { unit: 'کارتن', ratioToBase: 24 });
  expect(postMock).toHaveBeenCalledWith('/inventory/items/it-1/units', {
    unit: 'کارتن',
    ratioToBase: 24,
  });
});

it('sends the warehouse stocked filter as an explicit true/false string', async () => {
  await fetchWarehouses({ stocked: 'true' });
  expect(lastGetUrl()).toContain('stocked=true');
  await fetchWarehouses({ stocked: 'false' });
  expect(lastGetUrl()).toContain('stocked=false');
});

it('scopes balance reads to warehouseId, itemId and search', async () => {
  await fetchBalances({ warehouseId: 'wh-1', itemId: 'it-1', search: 'QAVIS' });
  const url = lastGetUrl();
  expect(url).toContain('/inventory/stock/balances?');
  expect(url).toContain('warehouseId=wh-1');
  expect(url).toContain('itemId=it-1');
  expect(url).toContain('search=QAVIS');
});

it('sends count filters (status, warehouseId, search) to the list route', async () => {
  await fetchCounts({ status: 'POSTED', warehouseId: 'wh-2', search: 'QAVIS' });
  const url = lastGetUrl();
  expect(url).toContain('/inventory/stock-counts?');
  expect(url).toContain('status=POSTED');
  expect(url).toContain('warehouseId=wh-2');
  expect(url).toContain('search=QAVIS');
});

it('posts count lifecycle transitions to their verb routes', async () => {
  await postCount('c-1');
  expect(postMock).toHaveBeenCalledWith('/inventory/stock-counts/c-1/post');
  await cancelCount('c-1');
  expect(postMock).toHaveBeenCalledWith('/inventory/stock-counts/c-1/cancel');
});

it('reverses a movement through the append-only reverse route', async () => {
  await reverseMovement('mv-1', 'اصلاح ثبت اشتباه');
  expect(postMock).toHaveBeenCalledWith('/inventory/stock/movements/mv-1/reverse', {
    note: 'اصلاح ثبت اشتباه',
  });
});
