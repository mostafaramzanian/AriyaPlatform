import { fireEvent, render, screen } from '@testing-library/react';

import { SelectChevronTracker } from '../SelectChevronTracker';

function Fixture() {
  return (
    <div>
      <select data-testid="sel" aria-label="نمونه">
        <option>الف</option>
      </select>
      <button type="button">جای دیگر</button>
      <SelectChevronTracker />
    </div>
  );
}

describe('SelectChevronTracker', () => {
  it('toggles data-open on a primary mousedown and clears on change', () => {
    render(<Fixture />);
    const sel = screen.getByTestId('sel');

    fireEvent.mouseDown(sel, { button: 0 });
    expect(sel).toHaveAttribute('data-open');

    fireEvent.change(sel, { target: { value: 'الف' } });
    expect(sel).not.toHaveAttribute('data-open');
  });

  it('ignores non-primary mousedown so a right-click cannot stick the chevron', () => {
    render(<Fixture />);
    const sel = screen.getByTestId('sel');

    fireEvent.mouseDown(sel, { button: 2 });
    expect(sel).not.toHaveAttribute('data-open');
  });

  it('clears on focusout and Escape', () => {
    render(<Fixture />);
    const sel = screen.getByTestId('sel');

    fireEvent.mouseDown(sel, { button: 0 });
    expect(sel).toHaveAttribute('data-open');
    fireEvent.focusOut(sel);
    expect(sel).not.toHaveAttribute('data-open');

    fireEvent.keyDown(sel, { key: ' ', altKey: false });
    fireEvent.keyDown(sel, { key: 'ArrowDown', altKey: true });
    expect(sel).toHaveAttribute('data-open');
    fireEvent.keyDown(sel, { key: 'Escape' });
    expect(sel).not.toHaveAttribute('data-open');
  });

  it('re-asserts closed on click when the select lost the open state', () => {
    render(<Fixture />);
    const sel = screen.getByTestId('sel');

    // Simulate the stuck state: attribute set while focus moved elsewhere.
    sel.setAttribute('data-open', '');
    screen.getByRole('button').focus();
    fireEvent.click(sel);
    expect(sel).not.toHaveAttribute('data-open');
  });
});
