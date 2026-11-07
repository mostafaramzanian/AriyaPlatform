import { render, screen } from '@testing-library/react';

import { readViewport } from '@/lib/floating-panel';
import { DropdownPanel } from '../dropdown-panel';

/**
 * THE PLATFORM-WIDE DROPDOWN GUARD.
 *
 * Every menu on the platform is a `DropdownPanel`, and every one of them used to be placed by
 * CSS alone — which knows where the trigger is and nothing about where the screen ends. These
 * tests pin the three things the panel now guarantees itself: it flips above a trigger that has
 * no room below it (the reported defect: a control in a sticky action bar), it is capped to the
 * room the chosen side really has, and it is nudged back inside the viewport sideways.
 *
 * jsdom has no layout, so the geometry is supplied: rectangles are keyed by `data-rect`, and a
 * panel's `offsetParent` (its positioned trigger wrapper, in the real DOM) is emulated by the
 * closest ancestor carrying `data-rect="anchor"`.
 */

const rects: Record<string, DOMRect> = {};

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

function Harness({
  open,
  fixed,
  className,
}: {
  open: boolean;
  fixed?: boolean;
  className?: string;
}) {
  return (
    <div className="relative" data-rect="anchor">
      <button type="button">trigger</button>
      <DropdownPanel
        open={open}
        data-rect="panel"
        data-testid="panel"
        style={fixed ? { position: 'fixed' } : undefined}
        className={className ?? 'absolute end-0 z-20 mt-2 w-52 overflow-hidden rounded-xl'}
      >
        <span>آیتم</span>
      </DropdownPanel>
    </div>
  );
}

beforeEach(() => {
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const key = this.getAttribute('data-rect');
    return (key && rects[key]) || domRect({ top: 0, bottom: 0, left: 0, width: 0 });
  });

  // jsdom leaves `offsetParent` null (nothing is positioned in its model): the panel's anchor is
  // the wrapper it is rendered in, exactly as in the browser.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest?.('[data-rect="anchor"]') ?? null;
    },
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'offsetParent');
  for (const key of Object.keys(rects)) delete rects[key];
});

describe('DropdownPanel', () => {
  it('flips above a trigger that has no room below it', () => {
    const viewport = readViewport();
    const anchorTop = viewport.height - 60;
    rects.anchor = domRect({ top: anchorTop, bottom: viewport.height - 8, left: 700, width: 40 });
    // A 200px menu under the trigger, i.e. 140px past the bottom edge of the screen.
    rects.panel = domRect({
      top: viewport.height - 56,
      bottom: viewport.height + 144,
      left: 700,
      width: 208,
    });

    render(<Harness open />);

    const panel = screen.getByTestId('panel');
    expect(panel.className).toContain('bottom-full');
    expect(panel.className).toContain('top-auto');
    expect(panel.style.transformOrigin).toBe('bottom');
    // Capped to the room above, which is what makes an over-long menu scroll instead of overflow.
    expect(panel.style.maxHeight).toBe(`${anchorTop - 8 - 8}px`);
  });

  it('stays below and uncapped when the trigger has room below it', () => {
    const viewport = readViewport();
    rects.anchor = domRect({ top: 100, bottom: 140, left: 100, width: 40 });
    rects.panel = domRect({ top: 145, bottom: 245, left: 100, width: 208 });

    render(<Harness open />);

    const panel = screen.getByTestId('panel');
    expect(panel.className).not.toContain('bottom-full');
    expect(panel.style.transformOrigin).toBe('top');
    expect(panel.style.maxHeight).toBe(`${viewport.height - 140 - 8 - 8}px`);
  });

  it('nudges a panel back inside the viewport sideways', () => {
    const viewport = readViewport();
    rects.anchor = domRect({ top: 100, bottom: 140, left: 100, width: 40 });
    // 900 → 1300 on a 1024px screen: 276px of the menu hang off the right edge.
    rects.panel = domRect({ top: 145, bottom: 245, left: 900, width: 400 });

    render(<Harness open />);

    const panel = screen.getByTestId('panel');
    expect(panel.style.translate).toBe(`${viewport.width - 8 - 1300}px 0`);
  });

  it('leaves a fixed panel alone (the mobile sheets are pinned on purpose)', () => {
    const viewport = readViewport();
    rects.anchor = domRect({
      top: viewport.height - 60,
      bottom: viewport.height - 8,
      left: 700,
      width: 40,
    });
    rects.panel = domRect({
      top: viewport.height - 300,
      bottom: viewport.height,
      left: 0,
      width: viewport.width,
    });

    render(<Harness open fixed />);

    const panel = screen.getByTestId('panel');
    expect(panel.className).not.toContain('bottom-full');
    expect(panel.style.maxHeight).toBe('');
    expect(panel.style.translate).toBe('');
  });

  it('respects a panel the caller already opens upward', () => {
    const anchorTop = 400;
    rects.anchor = domRect({ top: anchorTop, bottom: anchorTop + 44, left: 100, width: 40 });
    // `bottom-full mb-2`: the panel sits ABOVE the trigger, so the room ABOVE is the cap —
    // measuring it against the room below would cap the wrong side of the screen.
    rects.panel = domRect({
      top: anchorTop - 8 - 300,
      bottom: anchorTop - 8,
      left: 100,
      width: 208,
    });

    render(<Harness open className="absolute end-0 bottom-full mb-2 z-20 w-52" />);

    const panel = screen.getByTestId('panel');
    expect(panel.style.maxHeight).toBe(`${anchorTop - 8 - 8}px`);
    expect(panel.style.transformOrigin).toBe('bottom');
  });

  it('always carries the shared viewport bounds, and can scroll inside them', () => {
    rects.anchor = domRect({ top: 100, bottom: 140, left: 100, width: 40 });
    rects.panel = domRect({ top: 145, bottom: 245, left: 100, width: 208 });

    render(<Harness open />);

    const panel = screen.getByTestId('panel');
    expect(panel.className).toContain('max-w-[calc(100vw-1rem)]');
    // Inline, because the caller's `overflow-hidden` wins any class-based `overflow-y`.
    expect(panel.style.overflowY).toBe('auto');
  });
});
