import { act, render, screen, fireEvent } from '@testing-library/react';

import { GlobalTooltip } from '../GlobalTooltip';

/**
 * The delegated tooltip: icon-only controls surface their aria-label, text
 * buttons are skipped, `data-tip` overrides, `data-tip-off` opts out, and the
 * bubble also opens on keyboard focus.
 */
function advance(ms: number) {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

function Fixture() {
  return (
    <div>
      <button type="button" aria-label="برداشتن از بایگانی">
        <svg data-testid="icon" />
      </button>
      <button type="button" aria-label="نباید نمایش داده شود">
        متن دکمه
      </button>
      <span data-tip="راهنمای سفارشی">حلقه</span>
      <button type="button" aria-label="خاموش" data-tip-off>
        <svg />
      </button>
      <GlobalTooltip />
    </div>
  );
}

describe('GlobalTooltip', () => {
  it('shows the aria-label of an icon-only button after the hover delay', () => {
    render(<Fixture />);
    fireEvent.pointerOver(screen.getByRole('button', { name: 'برداشتن از بایگانی' }));

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    advance(400);

    expect(screen.getByRole('tooltip')).toHaveTextContent('برداشتن از بایگانی');
  });

  it('hides on pointer out', () => {
    render(<Fixture />);
    const btn = screen.getByRole('button', { name: 'برداشتن از بایگانی' });
    fireEvent.pointerOver(btn);
    advance(400);
    fireEvent.pointerOut(btn);
    advance(150);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('skips buttons that already show visible text', () => {
    render(<Fixture />);
    fireEvent.pointerOver(screen.getByRole('button', { name: 'نباید نمایش داده شود' }));
    advance(400);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('honours data-tip on arbitrary elements', () => {
    render(<Fixture />);
    fireEvent.pointerOver(screen.getByText('حلقه'));
    advance(400);

    expect(screen.getByRole('tooltip')).toHaveTextContent('راهنمای سفارشی');
  });

  it('honours the data-tip-off opt-out', () => {
    render(<Fixture />);
    fireEvent.pointerOver(screen.getByRole('button', { name: 'خاموش' }));
    advance(400);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('also opens on keyboard focus for accessibility parity', () => {
    render(<Fixture />);
    fireEvent.focusIn(screen.getByRole('button', { name: 'برداشتن از بایگانی' }));
    advance(400);

    expect(screen.getByRole('tooltip')).toHaveTextContent('برداشتن از بایگانی');
  });
});
