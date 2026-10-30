import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { CoreSelect } from '../CoreSelect';

const OPTIONS = [
  { value: '', label: 'همه' },
  { value: 'a', label: 'گزینهٔ الف' },
  { value: 'b', label: 'گزینهٔ ب' },
];

function Controlled({ initial = '' }: { initial?: string }) {
  const [value, setValue] = React.useState(initial);
  return (
    <CoreSelect
      ariaLabel="فیلتر"
      value={value}
      onChange={setValue}
      options={OPTIONS}
      testId="select"
    />
  );
}

describe('CoreSelect', () => {
  it('opens an animated listbox on click and commits the picked option', async () => {
    const user = userEvent.setup();
    render(<Controlled />);

    const trigger = screen.getByTestId('select');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: 'گزینهٔ ب' }));
    expect(trigger).toHaveTextContent('گزینهٔ ب');
  });

  it('navigates with the keyboard: ArrowDown opens, arrows move, Enter commits', async () => {
    const user = userEvent.setup();
    render(<Controlled initial="a" />);

    const trigger = screen.getByTestId('select');
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // The roving highlight starts on the CURRENT selection ('a' is index 1).
    expect(trigger.getAttribute('aria-activedescendant')).toContain('-opt-1');

    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(trigger).toHaveTextContent('گزینهٔ ب');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on Escape and on pointerdown outside', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Controlled />
        <button type="button">outside</button>
      </div>
    );

    const trigger = screen.getByTestId('select');
    await user.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    await user.click(trigger);
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'outside' }));
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('carries the value in a hidden input for native form submits', () => {
    render(
      <CoreSelect
        name="status"
        value="a"
        onChange={() => {}}
        options={OPTIONS}
        ariaLabel="وضعیت"
      />
    );
    const input = document.querySelector('input[name="status"]');
    expect(input).toHaveValue('a');
  });
});
