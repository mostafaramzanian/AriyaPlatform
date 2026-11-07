import {
  PANEL_EDGE,
  PANEL_GAP,
  chooseSide,
  clampShift,
  estimateTooltipSize,
  maxHeightFor,
  placeTooltip,
  readViewport,
  roomForSide,
  type SurfaceRect,
} from '../floating-panel';

/**
 * THE ARITHMETIC THAT KEEPS A SURFACE ON SCREEN.
 *
 * Every assertion here comes from a device report or a QA log: the composer's sticky action
 * bar (a control at the very bottom of the viewport), a 392px phone (a surface wider than
 * the screen), and the letter composer in `dir="rtl"` (a surface anchored to the wrong end).
 */

function rect(overrides: Partial<SurfaceRect> = {}): SurfaceRect {
  const base = { top: 100, right: 200, bottom: 140, left: 100, width: 100, height: 40 };
  return { ...base, ...overrides };
}

/** A control sitting in the composer's sticky bar: 44px tall, 8px above the bottom edge. */
function stickyBarControl(viewportHeight: number): SurfaceRect {
  return rect({ top: viewportHeight - 52, bottom: viewportHeight - 8, height: 44 });
}

describe('readViewport', () => {
  it('falls back to the window when the document has no layout (jsdom)', () => {
    // jsdom reports 0 for both, so this is the only path that runs under test.
    expect(readViewport()).toEqual({ width: window.innerWidth, height: window.innerHeight });
  });
});

describe('chooseSide', () => {
  const viewport = { width: 392, height: 800 };

  it('stays below when the surface fits below the anchor', () => {
    expect(chooseSide({ anchor: rect(), panelHeight: 200, viewport })).toBe('below');
  });

  it('flips above when only the space above can hold it', () => {
    expect(
      chooseSide({ anchor: rect({ top: 700, bottom: 744 }), panelHeight: 200, viewport })
    ).toBe('above');
  });

  it('stays on the roomier side when NEITHER side can hold it', () => {
    // The caller caps the height there, so the surface scrolls instead of overflowing.
    expect(
      chooseSide({ anchor: rect({ top: 600, bottom: 640 }), panelHeight: 900, viewport })
    ).toBe('above');
    expect(chooseSide({ anchor: rect({ top: 40, bottom: 80 }), panelHeight: 900, viewport })).toBe(
      'below'
    );
  });

  it('honours a forced side', () => {
    expect(chooseSide({ anchor: rect(), panelHeight: 20, viewport, prefer: 'above' })).toBe(
      'above'
    );
  });
});

describe('roomForSide / maxHeightFor', () => {
  const viewport = { width: 392, height: 800 };

  it('reports the space a side really has, minus the gaps', () => {
    const anchor = rect();
    expect(roomForSide('below', anchor, viewport)).toBe(800 - 140 - PANEL_GAP - PANEL_EDGE);
    expect(roomForSide('above', anchor, viewport)).toBe(100 - PANEL_GAP - PANEL_EDGE);
  });

  it('never reports a negative room, even with the anchor off-screen', () => {
    const anchor = rect({ top: 790, bottom: 830 });
    expect(roomForSide('below', anchor, viewport)).toBe(0);
    expect(maxHeightFor('below', { anchor, panelHeight: 100, viewport })).toBe(0);
  });
});

describe('clampShift', () => {
  it('leaves a surface that already fits alone', () => {
    expect(clampShift(rect({ left: 40, right: 340 }), 392)).toBe(0);
  });

  it('pushes a surface back when it overhangs the LEFT edge (RTL `end-0`)', () => {
    expect(clampShift(rect({ left: -53, right: 247 }), 1440)).toBe(61);
  });

  it('pulls a surface back when it overhangs the RIGHT edge', () => {
    // A `w-80` menu anchored to a control near the left of a 392px screen.
    expect(clampShift(rect({ left: 300, right: 400 }), 392)).toBe(392 - PANEL_EDGE - 400);
  });

  it('does nothing without a viewport to measure against', () => {
    expect(clampShift(rect({ left: -100, right: 100 }), 0)).toBe(0);
  });
});

describe('placeTooltip', () => {
  const viewport = { width: 392, height: 392 };

  it('centres the bubble on its control', () => {
    const anchor = rect({ left: 150, right: 250, width: 100 });
    const placement = placeTooltip({ anchor, size: { width: 120, height: 31 }, viewport });

    expect(placement.below).toBe(true);
    expect(placement.x).toBe(150 + 50 - 60);
    expect(placement.y).toBe(anchor.bottom + PANEL_GAP);
  });

  /**
   * The reported defect: a bubble anchored to a control in the sticky action bar was painted
   * at `anchor.bottom + 8` and the phone cut it in half. It must land ABOVE the control — and
   * inside the viewport.
   */
  it('flips above and stays inside when the control is at the bottom edge', () => {
    const anchor = stickyBarControl(viewport.height);
    const placement = placeTooltip({ anchor, size: { width: 200, height: 31 }, viewport });

    expect(placement.below).toBe(false);
    expect(placement.y).toBe(anchor.top - PANEL_GAP - 31);
    expect(placement.y).toBeGreaterThanOrEqual(PANEL_EDGE);
    expect(placement.y + 31).toBeLessThanOrEqual(viewport.height - PANEL_EDGE);
  });

  it('never lets the bubble hang off the bottom edge, even with no room on either side', () => {
    const anchor = rect({ top: 150, bottom: 194 });
    const placement = placeTooltip({ anchor, size: { width: 200, height: 300 }, viewport });

    expect(placement.y + 300).toBeLessThanOrEqual(viewport.height - PANEL_EDGE);
  });

  it('nudges the bubble back inside the LEFT edge of a narrow phone', () => {
    const anchor = rect({ left: 0, right: 22, width: 22 });
    const placement = placeTooltip({ anchor, size: { width: 280, height: 31 }, viewport });

    expect(placement.x).toBe(PANEL_EDGE);
    expect(placement.x + placement.maxWidth).toBeLessThanOrEqual(viewport.width - PANEL_EDGE);
  });

  it('nudges the bubble back inside the RIGHT edge of a narrow phone', () => {
    const anchor = rect({ left: 370, right: 392, width: 22 });
    const placement = placeTooltip({ anchor, size: { width: 280, height: 31 }, viewport });

    expect(placement.x + placement.maxWidth).toBeLessThanOrEqual(viewport.width - PANEL_EDGE);
  });

  it('caps the bubble width to the screen it is on', () => {
    const narrow = { width: 120, height: 392 };
    const anchor = rect({ left: 40, right: 80, width: 40 });
    const placement = placeTooltip({ anchor, size: { width: 280, height: 31 }, viewport: narrow });

    expect(placement.maxWidth).toBe(120 - PANEL_EDGE * 2);
  });
});

describe('estimateTooltipSize', () => {
  it('grows with the label and stops at the CSS cap', () => {
    const short = estimateTooltipSize('بستن');
    const long = estimateTooltipSize('ذخیره به عنوان پیشنویس');

    expect(short.width).toBeLessThan(long.width);
    expect(estimateTooltipSize('x'.repeat(200)).width).toBe(280);
  });
});
