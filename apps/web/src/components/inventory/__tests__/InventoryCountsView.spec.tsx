import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { InventoryCountsView } from '../InventoryCountsView';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  cancelCount,
  trashCount,
  fetchCount,
  fetchCounts,
  fetchCountsOverview,
  fetchItems,
  fetchWarehouses,
  postCount,
  type InventoryCount,
  type InventoryCountsOverview,
  type InventoryCountSummary,
  type InventoryItem,
  type InventoryWarehouse,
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
  fetchCounts: jest.fn(),
  fetchCountsOverview: jest.fn(),
  fetchCount: jest.fn(),
  createCount: jest.fn(),
  enterCountLine: jest.fn(),
  postCount: jest.fn(),
  cancelCount: jest.fn(),
  trashCount: jest.fn(),
  // The real lookups hook reads these two, exactly as the stock-view spec does.
  fetchWarehouses: jest.fn(),
  fetchItems: jest.fn(),
}));

const permissionsMock = useCorePermissions as jest.MockedFunction<typeof useCorePermissions>;
const authMock = useAuth as jest.MockedFunction<typeof useAuth>;
const fetchCountsMock = fetchCounts as jest.MockedFunction<typeof fetchCounts>;
const fetchCountMock = fetchCount as jest.MockedFunction<typeof fetchCount>;
const fetchWarehousesMock = fetchWarehouses as jest.MockedFunction<typeof fetchWarehouses>;
const fetchItemsMock = fetchItems as jest.MockedFunction<typeof fetchItems>;
const postCountMock = postCount as jest.MockedFunction<typeof postCount>;
const cancelCountMock = cancelCount as jest.MockedFunction<typeof cancelCount>;
const trashCountMock = trashCount as jest.MockedFunction<typeof trashCount>;
const fetchOverviewMock = fetchCountsOverview as jest.MockedFunction<typeof fetchCountsOverview>;

/**
 * PHASE W1-UI: the stock-count workspace (`/home/inventory/counts`).
 *
 * WHAT THESE SPECS ARE FOR — THE TWO SHAPES OF A COUNT.
 *
 * `GET /inventory/stock-counts` returns count HEADERS: each row carries
 * `lineCount` and NO `lines`; only `GET /inventory/stock-counts/:id` carries the
 * lines. The page used to type the list row as a full count and mount the detail
 * dialog with it, so the first render read `local.lines.filter(...)` on an
 * undefined `lines` and the whole route died with
 * `can't access property "filter", local.lines is undefined`.
 *
 * The fixtures therefore mirror the server exactly — a header fixture carries no
 * `lines` key at all — and the specs pin that the dialog is only ever mounted
 * AFTER the detail read answers, that the «تعداد ردیف» column reads the header
 * count, and that a failed detail read leaves the list standing.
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

function itemFixture(): InventoryItem {
  return {
    id: 'it-1',
    sku: 'SKU-1',
    name: 'کالای آزمون',
    description: null,
    itemType: 'STOCKED',
    baseUnit: 'عدد',
    trackingMode: 'NONE',
    expiryTracked: false,
    status: 'ACTIVE',
    createdAt: '2026-10-18T08:00:00.000Z',
    updatedAt: '2026-10-18T08:00:00.000Z',
  };
}

function warehouseFixture(): InventoryWarehouse {
  return {
    id: 'wh-1',
    code: 'WH-MAIN',
    name: 'انبار مرکزی',
    description: null,
    address: null,
    status: 'ACTIVE',
    createdAt: '2026-10-18T08:00:00.000Z',
    updatedAt: '2026-10-18T08:00:00.000Z',
  };
}

/**
 * THE LIST ROW THE SERVER ACTUALLY SENDS: a header with `lineCount` and NO
 * `lines`. Deliberately not an `InventoryCount` — the compiler refuses that now,
 * which is the point of the split.
 */
function headerFixture(over: Partial<InventoryCountSummary> = {}): InventoryCountSummary {
  return {
    id: 'c-1',
    warehouseId: 'wh-1',
    status: 'OPEN',
    note: null,
    lineCount: 2,
    countedLines: 0,
    varianceLines: 0,
    counter: { id: 'u-1', firstName: 'علی', lastName: 'رضایی' },
    createdByUserId: 'u-1',
    postedByUserId: null,
    postedAt: null,
    createdAt: '2026-10-20T09:30:00.000Z',
    ...over,
  };
}

/** THE STRIP THE SERVER SENDS (`/inventory/stock/stock-counts/overview`). */
function overviewFixture(over: Partial<InventoryCountsOverview> = {}): InventoryCountsOverview {
  return {
    sessions: { total: 17, open: 1, posted: 8, cancelled: 8 },
    accuracy: { countedLines: 20, matchedLines: 19, percent: 95 },
    variance: { net: -24, surplusLines: 12, shortageLines: 36 },
    lastPosted: {
      postedAt: '2026-10-20T20:00:00.000Z',
      warehouseId: 'wh-1',
      warehouseCode: 'WH-MAIN',
      warehouseName: 'انبار مرکزی',
    },
    ...over,
  };
}

/** THE DETAIL READ (`/inventory/stock-counts/:id`): the only shape with lines. */
function detailFixture(over: Partial<InventoryCount> = {}): InventoryCount {
  return {
    id: 'c-1',
    warehouseId: 'wh-1',
    status: 'OPEN',
    note: null,
    postedAt: null,
    createdAt: '2026-10-20T09:30:00.000Z',
    lines: [
      {
        id: 'l-1',
        countId: 'c-1',
        itemId: 'it-1',
        locationId: 'loc-1',
        expectedQty: '10',
        countedQty: null,
        variance: null,
        movementId: null,
        item: itemFixture(),
      },
      {
        id: 'l-2',
        countId: 'c-1',
        itemId: 'it-1',
        locationId: 'loc-2',
        expectedQty: '4',
        countedQty: '4',
        variance: '0',
        movementId: null,
        item: itemFixture(),
      },
    ],
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  grant(['inventory.read', 'inventory.manage', 'inventory.approve']);
  authMock.mockReturnValue(authState());
  fetchWarehousesMock.mockResolvedValue({ items: [warehouseFixture()], total: 1 });
  fetchItemsMock.mockResolvedValue({ items: [itemFixture()], total: 1 });
  fetchCountsMock.mockResolvedValue({ items: [headerFixture()], total: 1 });
  fetchOverviewMock.mockResolvedValue(overviewFixture());
  fetchCountMock.mockResolvedValue(detailFixture());
});

it('lists counts from headers: the row count comes from the server, not from `lines`', async () => {
  render(<InventoryCountsView />);

  const row = await screen.findByTestId('inventory-count-c-1');
  // `lineCount: 2` renders as «۲» — before this split the column read
  // `c.lines?.length ?? 0` on rows the server never sends lines for, so every
  // count claimed «۰» rows.
  expect(within(row).getByText(`${toPersianDigits(2)} ردیف`)).toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-status-OPEN')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-table')).toBeInTheDocument();
});

it('opens the dialog only after the detail read lands — a header row never seeds it', async () => {
  let answer: (count: InventoryCount) => void = () => undefined;
  fetchCountMock.mockImplementation(
    () =>
      new Promise<InventoryCount>((resolve) => {
        answer = resolve;
      })
  );

  render(<InventoryCountsView />);
  await userEvent.click(await screen.findByTestId('inventory-count-open-c-1'));

  expect(fetchCountMock).toHaveBeenCalledWith('c-1');
  // THE REGRESSION: while only the header row exists there is no dialog — the
  // old code mounted it with that row and crashed on `local.lines.filter`.
  expect(screen.queryByTestId('inventory-count-detail-dialog')).not.toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-open-c-1')).toBeDisabled();
  expect(screen.getByTestId('inventory-count-open-c-1')).toHaveTextContent('در حال دریافت...');

  answer(detailFixture());

  await waitFor(() =>
    expect(screen.getByTestId('inventory-count-detail-dialog')).toBeInTheDocument()
  );
  const lines = screen.getByTestId('inventory-count-lines');
  expect(within(lines).getAllByText('SKU-1 — کالای آزمون')).toHaveLength(2);
  const uncounted = within(screen.getByTestId('inventory-count-line-l-1'));
  expect(uncounted.getByTestId('inventory-count-input-l-1')).toBeInTheDocument();
  expect(uncounted.getByTestId('inventory-count-enter-l-1')).toBeInTheDocument();
  // `l-2` is already counted, so it offers no input — only its badge.
  const counted = within(screen.getByTestId('inventory-count-line-l-2'));
  expect(counted.queryByTestId('inventory-count-input-l-2')).not.toBeInTheDocument();
  expect(counted.getByText(/ثبت\u200c?شده/)).toBeInTheDocument();
  // One uncounted line out of two, and the approve control is present because
  // the caller holds `inventory.approve`.
  expect(screen.getByTestId('inventory-count-post')).toHaveTextContent(toPersianDigits(1));
});

it('keeps the list standing when the detail read fails — no empty dialog', async () => {
  fetchCountMock.mockRejectedValue(new Error('دریافت جزئیات شمارش ناموفق بود.'));

  render(<InventoryCountsView />);
  await userEvent.click(await screen.findByTestId('inventory-count-open-c-1'));

  await waitFor(() =>
    expect(screen.getByTestId('inventory-count-error')).toHaveTextContent(
      'دریافت جزئیات شمارش ناموفق بود.'
    )
  );
  expect(screen.queryByTestId('inventory-count-detail-dialog')).not.toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-table')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-open-c-1')).toBeEnabled();
});

/**
 * THE POST GUARD — the defect the browser QA sweep caught on the live route.
 *
 * «ثبت نهایی» is the ONE irreversible action on this screen: it appends «اختلاف شمارش»
 * movements and rewrites on-hand. The page carried a fully-worded
 * `InventoryConfirmDialog` wired to `open={postTarget !== null}`, but `setPostTarget` was
 * only ever called with `null`, so that layer was unreachable dead code while
 * `CountDetailDialog` sent `postCount` straight from the button's own click handler — an
 * unconfirmed ledger correction, in a module where every other irreversible action
 * (status change, movement reverse, transfer dispatch/receive/cancel) is confirmed.
 *
 * The sheet now RAISES the layer and the request leaves from the layer's own button.
 */
it('holds the post behind a confirmation layer — the approve click alone sends nothing', async () => {
  const seed = detailFixture();
  // Every line counted, so the approve control is live rather than disabled on
  // outstanding rows.
  fetchCountMock.mockResolvedValue({
    ...seed,
    lines: [{ ...seed.lines[0], countedQty: '8', variance: '-2' }, seed.lines[1]],
  });

  render(<InventoryCountsView />);
  await userEvent.click(await screen.findByTestId('inventory-count-open-c-1'));

  const post = await screen.findByTestId('inventory-count-post');
  expect(post).toBeEnabled();
  expect(postCountMock).not.toHaveBeenCalled();

  await userEvent.click(post);

  // THE REGRESSION: this click used to BE the ledger write, with no second step.
  const confirm = await screen.findByTestId('inventory-count-post-dialog');
  expect(postCountMock).not.toHaveBeenCalled();
  // The sheet — and the figures entered on it — stays standing behind the layer.
  expect(screen.getByTestId('inventory-count-detail-dialog')).toBeInTheDocument();

  await userEvent.click(within(confirm).getByTestId('inventory-confirm'));

  await waitFor(() => expect(postCountMock).toHaveBeenCalledWith('c-1'));
  // Posted: the sheet closes — its own copy of the session would otherwise keep reading
  // OPEN — and the outcome is reported on the list.
  await waitFor(() =>
    expect(screen.queryByTestId('inventory-count-detail-dialog')).not.toBeInTheDocument()
  );
  expect(screen.queryByTestId('inventory-count-post-dialog')).not.toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-feedback')).toHaveTextContent(
    '\u0634\u0645\u0627\u0631\u0634 \u062b\u0628\u062a'
  );
});

it('cancel on the post layer sends nothing and leaves the session workable', async () => {
  const seed = detailFixture();
  fetchCountMock.mockResolvedValue({
    ...seed,
    lines: [{ ...seed.lines[0], countedQty: '8', variance: '-2' }, seed.lines[1]],
  });

  render(<InventoryCountsView />);
  await userEvent.click(await screen.findByTestId('inventory-count-open-c-1'));
  await userEvent.click(await screen.findByTestId('inventory-count-post'));
  const confirm = await screen.findByTestId('inventory-count-post-dialog');

  await userEvent.click(
    within(confirm).getByRole('button', { name: '\u0627\u0646\u0635\u0631\u0627\u0641' })
  );

  await waitFor(() =>
    expect(screen.queryByTestId('inventory-count-post-dialog')).not.toBeInTheDocument()
  );
  expect(postCountMock).not.toHaveBeenCalled();
  // Nothing was written, so the session is still OPEN, the sheet is still standing and
  // the approve control can be raised again.
  expect(screen.getByTestId('inventory-count-detail-dialog')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-post')).toBeEnabled();
});

it('a refused post closes the sheet and reports on the list, not behind it', async () => {
  const seed = detailFixture();
  fetchCountMock.mockResolvedValue({
    ...seed,
    lines: [{ ...seed.lines[0], countedQty: '8', variance: '-2' }, seed.lines[1]],
  });
  const refusal = 'کسر موجودی مجاز نیست — پس از ثبت نهایی برگشت لازم است.';
  postCountMock.mockRejectedValue(new Error(refusal));

  render(<InventoryCountsView />);
  await userEvent.click(await screen.findByTestId('inventory-count-open-c-1'));
  await userEvent.click(await screen.findByTestId('inventory-count-post'));
  await userEvent.click(
    within(await screen.findByTestId('inventory-count-post-dialog')).getByTestId(
      'inventory-confirm'
    )
  );

  // The message has to land where it can be READ — behind the sheet it would be invisible.
  await waitFor(() =>
    expect(screen.getByTestId('inventory-count-feedback')).toHaveTextContent(refusal)
  );
  expect(screen.queryByTestId('inventory-count-detail-dialog')).not.toBeInTheDocument();
  expect(screen.queryByTestId('inventory-count-post-dialog')).not.toBeInTheDocument();
});

// ---------------------------------------------------------------------------
// THE REDESIGN — strip, filter bar, variance-rate cell, «توقف جلسه»
// ---------------------------------------------------------------------------

it('renders the four KPI cards from the overview read, not from the page rows', async () => {
  render(<InventoryCountsView />);

  await waitFor(() => expect(fetchOverviewMock).toHaveBeenCalled());
  expect(await screen.findByTestId('inventory-count-kpi-sessions')).toHaveTextContent(
    toPersianDigits(17)
  );
  expect(screen.getByTestId('inventory-count-kpi-accuracy')).toHaveTextContent('۹۵٪');
  expect(screen.getByTestId('inventory-count-kpi-variance')).toHaveTextContent('۲۴-');
  expect(screen.getByTestId('inventory-count-kpi-last')).toHaveTextContent('انبار مرکزی');
});

it('keeps the table standing with «—» cards when the overview read fails', async () => {
  fetchOverviewMock.mockRejectedValue(new Error('down'));
  render(<InventoryCountsView />);

  expect(await screen.findByTestId('inventory-count-c-1')).toBeInTheDocument();
  expect(screen.getByTestId('inventory-count-kpi-sessions')).toHaveTextContent('—');
});

it('sends the filter bar to the server — it never filters the page it has', async () => {
  render(<InventoryCountsView />);
  await screen.findByTestId('inventory-count-c-1');
  await waitFor(() =>
    expect(fetchCountsMock).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 10 }))
  );

  await userEvent.click(screen.getByTestId('inventory-count-status-filter'));
  await userEvent.click(screen.getByTestId('inventory-count-status-filter-option-POSTED'));
  await waitFor(() =>
    expect(fetchCountsMock).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'POSTED' }))
  );

  await userEvent.click(screen.getByTestId('inventory-count-warehouse-filter'));
  await userEvent.click(screen.getByTestId('inventory-count-warehouse-filter-option-wh-1'));
  await waitFor(() =>
    expect(fetchCountsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ warehouseId: 'wh-1' })
    )
  );

  await userEvent.type(screen.getByTestId('inventory-count-search'), 'مرکزی');
  await waitFor(() =>
    expect(fetchCountsMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'مرکزی' }))
  );
});

it('prints the variance rate chip for a posted session and «در انتظار» for an open one', async () => {
  fetchCountsMock.mockResolvedValue({
    items: [
      headerFixture(),
      headerFixture({ id: 'c-2', status: 'POSTED', countedLines: 4, varianceLines: 1 }),
    ],
    total: 2,
  });
  render(<InventoryCountsView />);

  const posted = await screen.findByTestId('inventory-count-c-2');
  // 1 variance line of 4 counted → «۲۵٪ مغایرت».
  expect(posted).toHaveTextContent('۲۵٪ مغایرت');
  expect(screen.getByTestId('inventory-count-c-1')).toHaveTextContent('در انتظار ورود داده');
});

describe('inventory counts — central-trash delete (OPEN only)', () => {
  it('shows the trash action on OPEN rows for inventory.manage and hides it elsewhere', async () => {
    fetchCountsMock.mockResolvedValue({
      items: [
        headerFixture({ id: 'c-1', status: 'OPEN' }),
        headerFixture({ id: 'c-2', status: 'POSTED', countedLines: 2, varianceLines: 0 }),
        headerFixture({ id: 'c-3', status: 'CANCELLED' }),
      ],
      total: 3,
    });
    render(<InventoryCountsView />);
    await screen.findByTestId('inventory-count-c-1');
    expect(screen.getByTestId('inventory-count-trash-c-1')).toBeInTheDocument();
    expect(screen.queryByTestId('inventory-count-trash-c-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inventory-count-trash-c-3')).not.toBeInTheDocument();
  });

  it('confirms before calling DELETE, then shows feedback and refreshes the list', async () => {
    trashCountMock.mockResolvedValue(undefined);
    render(<InventoryCountsView />);
    await userEvent.click(await screen.findByTestId('inventory-count-trash-c-1'));
    const dialog = await screen.findByTestId('inventory-count-trash-dialog');
    expect(dialog).toHaveTextContent('سطل زباله');
    expect(trashCountMock).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByTestId('inventory-confirm'));
    await waitFor(() => expect(trashCountMock).toHaveBeenCalledWith('c-1'));
    await waitFor(() =>
      expect(screen.getByTestId('inventory-count-feedback')).toHaveTextContent('سطل زباله')
    );
    await waitFor(() => expect(fetchCountsMock.mock.calls.length).toBeGreaterThan(1));
  });

  it('surfaces an API failure (e.g. 409 state-changed) as feedback without pretending', async () => {
    trashCountMock.mockRejectedValue(
      new Error('Count is POSTED; only an OPEN count can be moved to trash.')
    );
    render(<InventoryCountsView />);
    await userEvent.click(await screen.findByTestId('inventory-count-trash-c-1'));
    await userEvent.click(
      within(await screen.findByTestId('inventory-count-trash-dialog')).getByTestId(
        'inventory-confirm'
      )
    );
    await waitFor(() =>
      expect(screen.getByTestId('inventory-count-feedback')).toHaveTextContent('OPEN')
    );
  });
});

it('holds «توقف جلسه» behind a confirmation and never posts a ledger row', async () => {
  render(<InventoryCountsView />);

  await userEvent.click(await screen.findByTestId('inventory-count-stop-c-1'));
  const confirm = await screen.findByTestId('inventory-count-cancel-dialog');
  expect(cancelCountMock).not.toHaveBeenCalled();

  await userEvent.click(within(confirm).getByTestId('inventory-confirm'));
  await waitFor(() => expect(cancelCountMock).toHaveBeenCalledWith('c-1'));
  await waitFor(() =>
    expect(screen.getByTestId('inventory-count-feedback')).toHaveTextContent('لغو')
  );
});
