import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CoreApiError } from '@/lib/core-http';
import { CommerceSupplierPicker } from '../CommerceSupplierPicker';

jest.mock('@/lib/supplier-api', () => ({
  fetchSuppliers: jest.fn(),
}));

const { fetchSuppliers: fetchSuppliersMock } = jest.requireMock('@/lib/supplier-api') as {
  fetchSuppliers: jest.Mock;
};

const supplier = {
  id: 'sup-1',
  entityType: 'LEGAL',
  name: 'آریا',
  companyName: 'شرکت پخش البرز',
  status: 'ACTIVE',
  createdAt: '2026-10-17T00:00:00.000Z',
};

describe('CommerceSupplierPicker', () => {
  beforeEach(() => {
    fetchSuppliersMock.mockReset();
  });

  it('issues NO request until the user types a query', () => {
    render(<CommerceSupplierPicker selectedId="" onSelect={jest.fn()} />);

    expect(screen.getByTestId('supplier-picker')).toBeInTheDocument();
    expect(fetchSuppliersMock).not.toHaveBeenCalled();
  });

  it('searches ACTIVE suppliers server-side and copies the chosen id into the field', async () => {
    fetchSuppliersMock.mockResolvedValue({ items: [supplier], total: 1 });
    const onSelect = jest.fn();
    render(<CommerceSupplierPicker selectedId="" onSelect={onSelect} />);

    await userEvent.type(screen.getByTestId('supplier-picker-search'), 'پخش');

    // The debounced search is a REAL server search, always scoped to ACTIVE rows…
    await waitFor(() => expect(fetchSuppliersMock).toHaveBeenCalledTimes(1));
    expect(fetchSuppliersMock).toHaveBeenCalledWith({
      search: 'پخش',
      status: 'ACTIVE',
      pageSize: 20,
    });
    const option = await screen.findByTestId('supplier-picker-option-sup-1');
    expect(option).toHaveTextContent('شرکت پخش البرز');

    // …and choosing a row hands its id back to the opaque purchase field.
    await userEvent.click(option);
    expect(onSelect).toHaveBeenCalledWith('sup-1');
    // The results collapse so the form is not left under a dropdown.
    await waitFor(() =>
      expect(screen.queryByTestId('supplier-picker-results')).not.toBeInTheDocument()
    );
  });

  it('shows the empty state for a query with no ACTIVE match', async () => {
    fetchSuppliersMock.mockResolvedValue({ items: [], total: 0 });
    render(<CommerceSupplierPicker selectedId="" onSelect={jest.fn()} />);

    await userEvent.type(screen.getByTestId('supplier-picker-search'), 'ناموجود');

    expect(await screen.findByTestId('supplier-picker-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('supplier-picker-results')).not.toBeInTheDocument();
  });

  it('degrades to a visible error — never a crash — when the directory is unreachable', async () => {
    fetchSuppliersMock.mockRejectedValue(new CoreApiError('FORBIDDEN', 403));
    render(<CommerceSupplierPicker selectedId="" onSelect={jest.fn()} />);

    await userEvent.type(screen.getByTestId('supplier-picker-search'), 'پخش');

    expect(await screen.findByTestId('supplier-picker-error')).toHaveTextContent('FORBIDDEN');
    expect(screen.queryByTestId('supplier-picker-results')).not.toBeInTheDocument();
  });
});
