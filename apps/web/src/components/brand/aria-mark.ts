/**
 * The Aria mark — canonical geometry and colour, in one place.
 *
 * WHY THIS FILE EXISTS
 * The mark was previously drawn three times, differently: a rounded tile with a
 * bare «آ» in the marketing header, a `Sparkles` icon in the platform sidebar,
 * and a separate hand-written `icon.svg` for the favicon. Every new surface had
 * to re-invent it, so the three drifted apart. This module is the single source
 * of truth: `AriaLogo.tsx` renders it for the app, and
 * `scripts/brand/generate-brand-assets.cjs` emits the standalone `.svg` files
 * (app icon, OG image, e-mail/docs) from the SAME strings.
 *
 * WHY IT IS DATA AND NOT JSX
 * A generator script outside the React tree has to read it too, so it holds
 * plain strings in a 256×256 coordinate space — no JSX, no imports, no
 * component API. Anything that can import or read JavaScript can use it.
 *
 * DESIGN NOTES (what each part is, and why it is drawn this way)
 * - `chevron` is the A: a folded ribbon, flat-bottomed, with an intentionally
 *   open V counter. It carries NO crossbar because the module motif sits in
 *   that space, exactly as the approved reference image shows.
 * - `modules` is the 2×2 four-square motif: the platform's "many products, one
 *   system" idea. It lives in the A's counter, so the mark reads as a whole.
 * - `orbit` is the ribbon that sweeps from lower-left to upper-right, in front
 *   of the A: the "connected platform" gesture. It is a closed crescent (two
 *   arcs) rather than a fat stroke, so it can taper to a fine tail on the left
 *   and a point at the sparkle on the right.
 * - `sparkle` is the four-point star at the orbit's head.
 *
 * Every coordinate below is in the `ARIA_MARK_VIEWBOX` space. Nothing here is
 * size-dependent: the renderers scale the viewBox, so the artwork is identical
 * at 16px (favicon) and 1200px (OG image).
 */

/** Coordinate space shared by every consumer of this module. */
export const ARIA_MARK_VIEWBOX = '0 0 256 256';

/**
 * Brand colour language. These are the SEMANTIC source of the palette; the
 * oklch channel triplets in `src/styles/globals.css` are derived from them (see
 * `.tmp-brand/hex2oklch.cjs`), and the comments there point back here.
 */
export const ARIA_BRAND_COLORS = {
  /** Deep navy — the brand's dark surface and primary text colour. */
  navy: '#071A45',
  /** Primary blue — the main action colour. */
  blue: '#0755D9',
  /** Royal blue — the mid tone of the orbit ribbon and of dark-mode actions. */
  royal: '#126BEE',
  /** Cyan — the accent. Reserved for the mark and meaningful emphasis. */
  cyan: '#05CFF0',
  /** Paper white. */
  white: '#FFFFFF',
} as const;

export type AriaBrandColor = keyof typeof ARIA_BRAND_COLORS;

/**
 * The brand's WORDING, next to its artwork.
 *
 * This is a spec, not a label: "آریا سیستم" and "پلتفرم هوش سازمانی" were the old
 * parent identity, and the words have to move together with the mark or the brand
 * is half-changed. Keeping them here means the sweep that replaces them, the SVG
 * lockups, the metadata and the components all read ONE source, so they cannot
 * drift apart the way the three hand-made marks did.
 *
 * The ZWNJs are written as escapes (`\u200c`) on purpose: `کسب‌وکار` needs a
 * zero-width non-joiner, the character is invisible, and a plain space here would
 * look identical in review and render wrongly.
 */
export const ARIA_BRAND = {
  nameEn: 'Aria',
  nameFa: 'آریا',
  descriptorEn: 'Business Platform',
  descriptorFa: 'پلتفرم یکپارچه کسب\u200cوکار',
} as const;

/**
 * The ribbon A. One closed path: outer edges down the two legs, across the flat
 * bottoms, then back up the inner edges to the apex — which is what leaves the
 * V counter open for the module motif.
 *
 * The inner apex (`128 108`) is not decorative: it sets how wide the counter is
 * at every height below it, and the module grid below has to fit inside that
 * width at its TOP row, which is the narrowest part it occupies. Moving the apex
 * up narrows the counter and the squares start to poke through the legs; that is
 * why the apex sits this low in a mark whose base is at y=226.
 */
export const ARIA_MARK_CHEVRON_PATH = 'M128 32 L228 226 L186 226 L128 108 L70 226 L28 226 Z';

/**
 * The fold facet: the right leg of the ribbon, drawn again with a low-opacity
 * shade on top. Two tone steps are what make the A read as folded paper rather
 * than as a flat chevron. It shares the apex and the flat bottom with
 * `ARIA_MARK_CHEVRON_PATH` by construction, so the two can never drift into a
 * visible seam.
 */
export const ARIA_MARK_FOLD_PATH = 'M128 32 L228 226 L186 226 L128 108 Z';

/**
 * The 2×2 module motif, centred in the A's counter. Each square is the same
 * size and corner radius; the gap matches the radius so the grid reads as one
 * object rather than four. The grid is deliberately 38 units wide inside a
 * counter whose narrowest occupied row is ~43 wide, so the squares sit inside
 * the A with clearance instead of touching the legs.
 */
export const ARIA_MARK_MODULES = [
  { x: 109, y: 152, size: 17, radius: 5 },
  { x: 130, y: 152, size: 17, radius: 5 },
  { x: 109, y: 173, size: 17, radius: 5 },
  { x: 130, y: 173, size: 17, radius: 5 },
] as const;

/**
 * The orbit ribbon: a crescent with a POINTED tail at the lower left and a point
 * at the sparkle. Two arcs, closed, so it can be filled with the brand gradient —
 * a stroke would give a constant width and lose the taper that makes the mark
 * read as motion rather than as a ring. Start and end are the same coordinate
 * (`2 198`), which is what produces the cusp at the tail.
 */
export const ARIA_MARK_ORBIT_PATH =
  'M2 198 C44 216 100 214 154 192 C200 174 236 146 254 110 C234 172 172 214 100 226 C60 230 22 214 2 198 Z';

/** The four-point star at the orbit's head (28×28, centred on 0,0). */
export const ARIA_MARK_SPARKLE_PATH =
  'M0 -14 L3.4 -3.4 L14 0 L3.4 3.4 L0 14 L-3.4 3.4 L-14 0 L-3.4 -3.4 Z';

/** Where the sparkle sits, in viewBox coordinates — on the orbit's head. */
export const ARIA_MARK_SPARKLE_AT = { x: 250, y: 106 } as const;
