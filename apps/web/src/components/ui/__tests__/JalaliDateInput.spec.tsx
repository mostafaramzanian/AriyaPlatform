import * as React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { JalaliDateInput } from '../jalali-date-input';

function Harness({ initial = '', min, max }: { initial?: string; min?: string; max?: string }) {
  const [value, setValue] = React.useState(initial);
  return (
    <div>
      <JalaliDateInput
        id="d"
        data-testid="d"
        value={value}
        min={min}
        max={max}
        onChange={(e) => setValue(e.target.value)}
      />
      <output data-testid="out">{value}</output>
    </div>
  );
}

describe('JalaliDateInput', () => {
  it('renders the Jalali equivalent of the ISO value', () => {
    render(<Harness initial="2024-03-20" />);
    expect(screen.getByTestId('d')).toHaveValue('۱۴۰۳/۰۱/۰۱');
  });

  it('emits the ISO day when a Jalali date is typed', async () => {
    render(<Harness />);
    const input = screen.getByTestId('d');
    await userEvent.type(input, '1403/08/15');
    expect(screen.getByTestId('out')).toHaveTextContent('2024-11-05');
  });

  it('passes a pasted Gregorian ISO day through unchanged', async () => {
    render(<Harness />);
    await userEvent.type(screen.getByTestId('d'), '2026-05-01');
    expect(screen.getByTestId('out')).toHaveTextContent('2026-05-01');
  });

  it('keeps an unparseable draft without emitting, then reverts on blur', async () => {
    render(<Harness initial="2024-03-20" />);
    const input = screen.getByTestId('d');
    await userEvent.clear(input);
    await userEvent.type(input, 'garbage');
    expect(screen.getByTestId('out')).toHaveTextContent('2024-03-20');
    fireEvent.blur(input);
    expect(input).toHaveValue('۱۴۰۳/۰۱/۰۱');
  });

  it('picks a day from the calendar grid and converts it', async () => {
    render(<Harness initial="2024-03-20" />);
    await userEvent.click(screen.getByTestId('d'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'ماه' })).toHaveValue('1');
    expect(screen.getByRole('combobox', { name: 'سال' })).toHaveValue('1403');
    await userEvent.click(screen.getByRole('button', { name: '۲' }));
    expect(screen.getByTestId('out')).toHaveTextContent('2024-03-21');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('jumps to another year and month through the selects', async () => {
    render(<Harness initial="2024-03-20" />);
    await userEvent.click(screen.getByTestId('d'));
    await screen.findByRole('dialog');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'سال' }), '1400');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'ماه' }), '10');
    await userEvent.click(screen.getByRole('button', { name: '۱۰' }));
    // 1400/10/10 → 2021-12-31
    expect(screen.getByTestId('out')).toHaveTextContent('2021-12-31');
  });

  it('disables days before min', async () => {
    render(<Harness initial="2024-03-21" min="2024-03-21" />);
    await userEvent.click(screen.getByTestId('d'));
    await screen.findByRole('dialog');
    expect(screen.getByRole('button', { name: '۱' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '۲' })).toBeEnabled();
  });
});
