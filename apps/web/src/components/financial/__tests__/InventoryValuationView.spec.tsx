import { act, fireEvent, render, screen } from '@testing-library/react';
import InventoryValuationView from '../accounting/InventoryValuationView';
import { useAccountingBooks } from '../accounting/accounting-ui';
import * as api from '@/lib/inventory-valuation-api';

jest.mock('../accounting/accounting-ui', () => ({
  ...jest.requireActual('../accounting/accounting-ui'),
  useAccountingBooks: jest.fn(),
  useAccounts: () => [],
  usePermissions: () => ({ can: () => true }),
}));
jest.mock('@/lib/inventory-valuation-api');

const books = jest.mocked(useAccountingBooks);
const balances = jest.mocked(api.fetchInventoryBalances);

function selectBook(bookId: string) {
  books.mockReturnValue({
    bookId,
    books: ['book-a', 'book-b'].map((id) => ({
      id,
      legalEntityId: 'entity',
      framework: 'IFRS',
      status: 'ACTIVE',
      functionalCurrencyCode: 'IRR',
    })),
    setBookId: jest.fn(),
    loading: false,
    error: null,
    forbidden: false,
    retry: jest.fn(),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  selectBook('book-a');
  jest.mocked(api.fetchInventoryPolicies).mockResolvedValue({ items: [] });
  jest.mocked(api.fetchInventoryLayers).mockResolvedValue({ items: [] });
  jest.mocked(api.fetchInventoryRuns).mockResolvedValue({ items: [] });
  jest.mocked(api.fetchInventoryGrni).mockResolvedValue({ items: [] });
  jest.mocked(api.fetchInventoryReconciliation).mockResolvedValue({ configured: false });
  balances.mockResolvedValue({ items: [] });
});

describe('Inventory valuation book-owned client state', () => {
  it('does not carry an unfinished receipt draft into another book', async () => {
    const { rerender } = render(<InventoryValuationView />);
    fireEvent.click(screen.getByTestId('inv-tab-receipts'));
    const movement = await screen.findByLabelText('شناسه حرکت');
    fireEvent.change(movement, { target: { value: 'unfinished-book-a-movement' } });
    expect(movement).toHaveValue('unfinished-book-a-movement');

    selectBook('book-b');
    rerender(<InventoryValuationView />);
    fireEvent.click(screen.getByTestId('inv-tab-receipts'));
    expect(await screen.findByLabelText('شناسه حرکت')).toHaveValue('');
    expect(balances).toHaveBeenCalledWith('book-b');
  });

  it('ignores a late response from the previous book', async () => {
    let resolvePrevious!: (value: { items: api.InventoryBalance[] }) => void;
    const previous = new Promise<{ items: api.InventoryBalance[] }>((resolve) => {
      resolvePrevious = resolve;
    });
    balances.mockImplementation((book) =>
      book === 'book-a'
        ? previous
        : Promise.resolve({
            items: [
              { itemId: 'current-book-item', warehouseId: 'warehouse', quantity: '1', value: '10' },
            ],
          })
    );
    const { rerender } = render(<InventoryValuationView />);
    selectBook('book-b');
    rerender(<InventoryValuationView />);
    fireEvent.click(screen.getByTestId('inv-tab-layers'));
    expect(await screen.findByText('current-book-item')).toBeInTheDocument();

    await act(async () => {
      resolvePrevious({
        items: [
          { itemId: 'previous-book-item', warehouseId: 'warehouse', quantity: '9', value: '90' },
        ],
      });
      await previous;
    });
    expect(screen.queryByText('previous-book-item')).not.toBeInTheDocument();
    expect(screen.getByText('current-book-item')).toBeInTheDocument();
  });
});
