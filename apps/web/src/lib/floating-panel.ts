/**
 * One geometry for every floating surface on the platform.
 *
 * A dropdown, a menu, a picker and a tooltip all hang off a control, and every one of them
 * used to be placed with a single hard-coded direction (`top-full mt-2`) and a hard-coded
 * horizontal anchor (`end-0`). That is fine mid-page and wrong at the edges: a control near
 * the bottom of the screen opened its surface off the bottom edge, and a control near the
 * wrong end of an RTL row opened its surface past the side edge. A device report on the
 * letter composer showed both at once — the "ذخیره به عنوان پیشنویس" bubble hung over the
 * sticky action bar and out of the viewport.
 *
 * This module is the arithmetic ONLY: given the anchor, the surface and the viewport, it
 * answers which side has room, how tall the surface may be on that side, and how far it has
 * to be nudged sideways to stay inside the screen. `GlobalTooltip` and `DropdownPanel` both
 * call it, so the platform cannot drift into two different answers.
 *
 * Horizontal reasoning is intentionally direction-agnostic: nothing here knows about
 * `start`/`end` or `dir="rtl"`. It works on real rectangles, which is the only thing that
 * cannot be fooled by the writing direction.
 */

/** Smallest gap the platform keeps between a surface and the viewport edge. */
export const PANEL_EDGE = 8;

/** Smallest gap the platform keeps between a surface and its anchor. */
export const PANEL_GAP = 8;

export interface SurfaceRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface SurfaceSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface SideRequest {
  anchor: SurfaceRect;
  /** The height the surface WANTS. The chosen side may cap it lower. */
  panelHeight: number;
  viewport: ViewportSize;
  gap?: number;
  edge?: number;
  /** Forces a side. A bar pinned to the bottom of the screen opens upward on purpose. */
  prefer?: 'below' | 'above';
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * The viewport a surface must live inside.
 *
 * `documentElement.clientWidth/Height` is the content box — it already excludes the
 * scrollbar, so a surface never ends up under it. jsdom reports 0 for both (it has no
 * layout), and the window measurement is the correct fallback there.
 */
export function readViewport(): ViewportSize {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  return {
    width: root?.clientWidth || (typeof window === 'undefined' ? 0 : window.innerWidth),
    height: root?.clientHeight || (typeof window === 'undefined' ? 0 : window.innerHeight),
  };
}

/** Room left between the anchor and the viewport edge on one side, gaps already removed. */
export function roomForSide(
  side: 'below' | 'above',
  anchor: SurfaceRect,
  viewport: ViewportSize,
  gap: number = PANEL_GAP,
  edge: number = PANEL_EDGE
): number {
  const raw = side === 'below' ? viewport.height - anchor.bottom : anchor.top;
  return Math.max(0, raw - gap - edge);
}

/**
 * Which side of the anchor can hold the surface.
 *
 * Below is the platform default and stays the default whenever it fits. Failing that, the
 * surface flips above — and if NEITHER side fits, it stays on the roomier one and the caller
 * caps its height there (`maxHeightFor`), so an over-long menu scrolls instead of running off
 * the screen. `prefer` exists for a surface that must open a specific way.
 */
export function chooseSide(request: SideRequest): 'below' | 'above' {
  const { anchor, panelHeight, viewport, prefer } = request;
  if (prefer) return prefer;

  const gap = request.gap ?? PANEL_GAP;
  const edge = request.edge ?? PANEL_EDGE;
  const roomBelow = roomForSide('below', anchor, viewport, gap, edge);
  const roomAbove = roomForSide('above', anchor, viewport, gap, edge);

  if (roomBelow >= panelHeight) return 'below';
  if (roomAbove >= panelHeight) return 'above';
  return roomAbove > roomBelow ? 'above' : 'below';
}

/** How tall the surface may be on the side it was placed on. */
export function maxHeightFor(side: 'below' | 'above', request: SideRequest): number {
  return roomForSide(side, request.anchor, request.viewport, request.gap, request.edge);
}

/**
 * The horizontal nudge that brings a laid-out surface back inside the viewport.
 *
 * A surface is placed by CSS (which knows nothing about the viewport) or is centred on its
 * anchor; either way it can overhang an edge, and the overhang is invisible to the author
 * because it depends on the screen. The returned value is the exact `translate` to apply:
 * negative moves the surface left, positive moves it right, `0` means it already fits.
 */
export function clampShift(
  rect: SurfaceRect,
  viewportWidth: number,
  edge: number = PANEL_EDGE
): number {
  if (viewportWidth <= 0) return 0;
  if (rect.left < edge) return edge - rect.left;
  if (rect.right > viewportWidth - edge) return viewportWidth - edge - rect.right;
  return 0;
}

export interface TooltipRequest {
  anchor: SurfaceRect;
  size: SurfaceSize;
  viewport: ViewportSize;
  gap?: number;
  edge?: number;
}

export interface TooltipPlacement {
  x: number;
  y: number;
  below: boolean;
  maxWidth: number;
}

/**
 * Placement of a fixed-position bubble (the platform tooltip).
 *
 * The bubble is centred on its control, clamped inside the viewport on BOTH axes, and flips
 * above the control when the space below cannot hold it. The vertical clamp is what fixes
 * the device report: without it a bubble anchored to a control in the sticky action bar was
 * painted at `anchor.bottom + 8` — past the bottom edge of the screen, i.e. cut in half.
 * `maxWidth` is returned so the caller can render a bubble that is guaranteed to fit.
 */
export function placeTooltip(request: TooltipRequest): TooltipPlacement {
  const edge = request.edge ?? PANEL_EDGE;
  const gap = request.gap ?? PANEL_GAP;
  const maxWidth = Math.max(Math.min(request.size.width, request.viewport.width - edge * 2), 1);
  const width = Math.min(request.size.width, maxWidth);
  const height = request.size.height;

  const below =
    chooseSide({
      anchor: request.anchor,
      panelHeight: height,
      viewport: request.viewport,
      gap,
      edge,
    }) === 'below';

  const centred = request.anchor.left + request.anchor.width / 2 - width / 2;
  const x = clamp(centred, edge, request.viewport.width - width - edge);
  const wanted = below ? request.anchor.bottom + gap : request.anchor.top - gap - height;
  const y = clamp(wanted, edge, request.viewport.height - height - edge);

  return { x, y, below, maxWidth };
}

/**
 * The size to assume for a bubble the browser has not laid out yet.
 *
 * Used as a first guess (jsdom has no layout, and a bubble is measured before its first
 * paint). The bubble is a single `nowrap` line capped at 280px, so the guess is the real
 * geometry: ~7px per Persian glyph, line-height 1.7 on 11px text plus the vertical padding.
 */
export function estimateTooltipSize(text: string, maxWidth: number = 280): SurfaceSize {
  const width = Math.min(Math.max(text.length * 7 + 24, 40), maxWidth);
  return { width, height: 31 };
}
