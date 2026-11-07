import { act, render, screen, fireEvent } from '@testing-library/react';

import { estimateTooltipSize, readViewport } from '@/lib/floating-panel';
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

/**
 * A `pointerover` that actually carries a `pointerType` (jsdom has no `PointerEvent`, and the
 * event constructor silently drops unknown init keys — the property has to be defined).
 */
function pointerOver(el: Element, pointerType: string) {
  const event = new MouseEvent('pointerover', { bubbles: true, composed: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  act(() => {
    el.dispatchEvent(event);
  });
}

/** A laid-out rectangle for a control, without a browser to lay anything out. */
function domRect(box: { top: number; bottom: number; left: number; width: number }): DOMRect {
  return {
    top: box.top,
    bottom: box.bottom,
    left: box.left,
    right: box.left + box.width,
    width: box.width,
    height: box.bottom - box.top,
    x: box.left,
    y: box.top,
    toJSON: () => ({}),
  } as DOMRect;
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
      {/* A plain text field: its label must never bubble on hover or focus. */}
      <input type="search" aria-label="جست‌وجوی سراسری" />
      {/* The same field asking for the press-and-hold variant instead. */}
      <input type="search" aria-label="راهنمای نگه‌داشتن" data-tip-hold="1200" />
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
    // The key and the focus it causes land in the same tick, exactly as a Tab does.
    fireEvent.keyDown(document, { key: 'Tab' });
    fireEvent.focusIn(screen.getByRole('button', { name: 'برداشتن از بایگانی' }));
    advance(400);

    expect(screen.getByRole('tooltip')).toHaveTextContent('برداشتن از بایگانی');
  });

  /**
   * Device QA: "نمایش منو" painted itself over the page EVERY time the mobile sidebar
   * closed. The drawer stays mounted (it has to, to slide), so `CoreShell` hands focus back
   * to the hamburger by hand on close; the provider saw that `focusin`, waited its 350ms and
   * showed the hamburger's own label — which then had nothing to dismiss it, because focus
   * stayed on the trigger.
   */
  it('stays quiet when a control is handed focus without a key (drawer close)', () => {
    render(<Fixture />);
    fireEvent.focusIn(screen.getByRole('button', { name: 'برداشتن از بایگانی' }));

    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    // No timer left pending either: the bubble must not arrive late.
    advance(5000);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('ignores a focus change that arrives long after the last navigation key', () => {
    render(<Fixture />);
    fireEvent.keyDown(document, { key: 'Tab' });
    advance(1500);
    fireEvent.focusIn(screen.getByRole('button', { name: 'برداشتن از بایگانی' }));
    advance(400);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  /**
   * Device QA (Galaxy A55, 392px): tapping the header magnifier focused the field and
   * the provider then painted the field's own aria-label over the panel it had just
   * opened — a bubble that stayed for the whole typing session. A focusable text entry
   * is not an icon-only affordance, so it must stay silent.
   */
  it('never bubbles the label of a text field, on hover or on focus', () => {
    render(<Fixture />);
    const field = screen.getByRole('searchbox', { name: 'جست‌وجوی سراسری' });

    fireEvent.pointerOver(field);
    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.focusIn(field);
    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows a data-tip-hold hint only while the press is held', () => {
    render(<Fixture />);
    const field = screen.getByRole('searchbox', { name: 'راهنمای نگه‌داشتن' });

    fireEvent.pointerDown(field);
    // The hold delay is longer than the hover delay: a press alone shows nothing yet.
    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    advance(900);
    expect(screen.getByRole('tooltip')).toHaveTextContent('راهنمای نگه‌داشتن');

    // Releasing the finger ends the hint with it.
    fireEvent.pointerUp(field);
    advance(150);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('never shows a hold hint from a tap or from focus alone', () => {
    render(<Fixture />);
    const field = screen.getByRole('searchbox', { name: 'راهنمای نگه‌داشتن' });

    // A tap is press + release, then the focus it produces — neither may reveal it.
    fireEvent.pointerDown(field);
    fireEvent.pointerUp(field);
    fireEvent.focusIn(field);
    advance(2000);

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  /**
   * Device report (Galaxy A55, 392px): an icon's own label stayed parked over the surface it
   * described, on top of the letter composer's sticky action bar. A finger fires `pointerover`
   * exactly like a mouse does — but it never fires `pointerout`, so the control stays hovered
   * for the rest of the tap and nothing could take the bubble down again. A hover tip belongs
   * to a mouse; a finger gets the press-and-hold hint or keyboard focus.
   */
  it('never opens a hover tip from a finger or a pen', () => {
    render(<Fixture />);
    const btn = screen.getByRole('button', { name: 'برداشتن از بایگانی' });

    pointerOver(btn, 'touch');
    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    pointerOver(btn, 'pen');
    advance(400);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // The SAME control from a mouse still gets its hint: the rule is the pointer, not the button.
    pointerOver(btn, 'mouse');
    advance(400);
    expect(screen.getByRole('tooltip')).toHaveTextContent('برداشتن از بایگانی');
  });

  /**
   * The other half of that report: the bubble itself hung off the bottom edge of the screen.
   * A control in a sticky bar has almost no room below it, so the bubble must flip ABOVE it —
   * and whatever the numbers work out to, it must land inside the viewport.
   */
  it('flips above a control that sits on the bottom edge of the screen', () => {
    render(<Fixture />);
    const viewport = readViewport();
    const label = 'برداشتن از بایگانی';
    const btn = screen.getByRole('button', { name: label });
    jest
      .spyOn(btn, 'getBoundingClientRect')
      .mockReturnValue(
        domRect({ top: viewport.height - 52, bottom: viewport.height - 8, left: 150, width: 100 })
      );

    fireEvent.pointerOver(btn);
    advance(400);

    const bubble = screen.getByRole('tooltip');
    const top = Number.parseFloat(bubble.style.top);
    // `data-below` is the arrow/animation direction: absent means it opened upward.
    expect(bubble).not.toHaveAttribute('data-below');
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + estimateTooltipSize(label).height).toBeLessThanOrEqual(viewport.height - 8);
  });

  it('nudges the bubble back inside the screen when its control sits on a side edge', () => {
    render(<Fixture />);
    const viewport = readViewport();
    const btn = screen.getByRole('button', { name: 'برداشتن از بایگانی' });
    jest
      .spyOn(btn, 'getBoundingClientRect')
      .mockReturnValue(domRect({ top: 100, bottom: 140, left: 0, width: 22 }));

    fireEvent.pointerOver(btn);
    advance(400);

    const bubble = screen.getByRole('tooltip');
    const left = Number.parseFloat(bubble.style.left);
    const maxWidth = Number.parseFloat(bubble.style.maxWidth);

    expect(left).toBe(8);
    expect(left + maxWidth).toBeLessThanOrEqual(viewport.width - 8);
  });
});
