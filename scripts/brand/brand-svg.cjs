#!/usr/bin/env node
/**
 * brand-svg.cjs — the Aria brand SVGs, built from the canonical geometry module.
 *
 * WHY THIS IS A SCRIPT AND NOT HAND-WRITTEN FILES
 * The mark is needed in five shapes (symbol, Latin lockup, Persian lockup,
 * monochrome, app icon) that all have to stay identical to each other and to the
 * React component. Hand-maintaining five copies of the same paths is exactly how
 * the brand drifted before. So the geometry lives once, in
 * `apps/web/src/components/brand/aria-mark.ts`, and every artefact is DERIVED
 * from it here. Re-running the generator is idempotent: same input -> same bytes.
 *
 * Node 24 strips TypeScript types on `require`, so this CommonJS script can
 * consume the same `.ts` module the app imports — no duplicated constants, no
 * generated copy to go stale.
 *
 * GRADIENT IDS
 * Every generated file takes an `idPrefix`, because SVG ids are document-global:
 * two inlined marks on one page would otherwise share `#aria-o` and the second
 * would silently inherit the first one's gradient.
 *
 * FONTS IN THE LOCKUP FILES
 * The lockups use `<text>` with a Vazirmatn-first stack. A machine that has no
 * Vazirmatn substitutes a fallback face — acceptable for docs, e-mail and print,
 * which is what these files are for. Anything IN the product renders the lockup
 * as real HTML text (`AriaLogo.tsx`), where the bundled webfont is guaranteed.
 */
const path = require('path');

const WEB = path.resolve(__dirname, '..', '..', 'apps', 'web');
const mark = require(path.join(WEB, 'src', 'components', 'brand', 'aria-mark.ts'));

const { ARIA_BRAND, ARIA_BRAND_COLORS: C } = mark;

const FONT_STACK =
  "Vazirmatn, 'Vazirmatn Variable', ui-sans-serif, system-ui, sans-serif";

/**
 * Tone steps per surface. The A is dark on light surfaces and light on dark
 * ones; the orbit stays blue->cyan on both, brightened on dark so it does not
 * sink into a navy background. The fold is a black shade in both cases: on a
 * white ribbon it reads as a crease, on a navy one as a shadowed face.
 */
const SURFACES = {
  light: {
    aFrom: C.navy,
    aTo: '#0E3F96',
    foldOpacity: 0.12,
    orbitFrom: '#22B8F0',
    orbitMid: C.royal,
    orbitTo: C.cyan,
    module: C.cyan,
    sparkle: C.cyan,
    glow: C.cyan,
  },
  dark: {
    aFrom: C.white,
    aTo: '#C9DCFF',
    foldOpacity: 0.1,
    orbitFrom: '#38C6FF',
    orbitMid: '#1E7BFF',
    orbitTo: '#4BE3FF',
    module: '#22D3F5',
    sparkle: '#7FE9FF',
    glow: '#4BE3FF',
  },
};

const surfaceOf = (name) => {
  const s = SURFACES[name];
  if (!s) throw new Error(`unknown surface: ${name}`);
  return s;
};

/** `<defs>` for one rendered mark. */
function defs(idPrefix, surface) {
  const s = surfaceOf(surface);
  return `<defs>
    <linearGradient id="${idPrefix}-a" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${s.aFrom}"/>
      <stop offset="1" stop-color="${s.aTo}"/>
    </linearGradient>
    <linearGradient id="${idPrefix}-o" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0" stop-color="${s.orbitFrom}"/>
      <stop offset="0.45" stop-color="${s.orbitMid}"/>
      <stop offset="1" stop-color="${s.orbitTo}"/>
    </linearGradient>
    <radialGradient id="${idPrefix}-g">
      <stop offset="0" stop-color="${s.glow}" stop-opacity="0.5"/>
      <stop offset="1" stop-color="${s.glow}" stop-opacity="0"/>
    </radialGradient>
  </defs>`;
}

/**
 * The mark body, in `ARIA_MARK_VIEWBOX` coordinates. Draw order is the design:
 * A, then its fold crease, then the module motif in the counter, then the orbit
 * ribbon ON TOP of the A (that overlap is the whole gesture), then the sparkle.
 */
function markGroup(idPrefix, surface) {
  const s = surfaceOf(surface);
  const modules = mark.ARIA_MARK_MODULES.map(
    (m) =>
      `<rect x="${m.x}" y="${m.y}" width="${m.size}" height="${m.size}" rx="${m.radius}" fill="${s.module}"/>`,
  ).join('');
  const { x, y } = mark.ARIA_MARK_SPARKLE_AT;
  return `<g>
    <path d="${mark.ARIA_MARK_CHEVRON_PATH}" fill="url(#${idPrefix}-a)"/>
    <path d="${mark.ARIA_MARK_FOLD_PATH}" fill="#000000" fill-opacity="${s.foldOpacity}"/>
    ${modules}
    <path d="${mark.ARIA_MARK_ORBIT_PATH}" fill="url(#${idPrefix}-o)"/>
    <circle cx="${x}" cy="${y}" r="30" fill="url(#${idPrefix}-g)"/>
    <path d="${mark.ARIA_MARK_SPARKLE_PATH}" transform="translate(${x} ${y})" fill="${s.sparkle}"/>
  </g>`;
}

/** A standalone symbol file: the mark alone, transparent background. */
function symbolSvg({ idPrefix = 'aria-symbol', surface = 'light' } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.ARIA_MARK_VIEWBOX}" role="img" aria-label="${esc(ARIA_BRAND.nameFa)}">
  <title>Aria</title>
${defs(idPrefix, surface)}
${markGroup(idPrefix, surface)}
</svg>
`;
}

/**
 * The app icon: a navy tile with the mark inset to `markScale`, so a maskable
 * crop (circle or squircle) can never clip the artwork. `radius` rounds the tile
 * for the favicon and in-app use; the PNG rasters pass 0 to stay full-bleed.
 */
function iconTileSvg({ idPrefix = 'aria-icon', size = 512, radius = 112, markScale = 0.7 } = {}) {
  const inset = (size * (1 - markScale)) / 2;
  const scale = (size * markScale) / 256;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(ARIA_BRAND.nameFa)}">
  <title>Aria</title>
  <defs>
    <linearGradient id="${idPrefix}-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0B2A6E"/>
      <stop offset="0.55" stop-color="${C.navy}"/>
      <stop offset="1" stop-color="#04102C"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${radius}" fill="url(#${idPrefix}-bg)"/>
  <rect x="1.5" y="1.5" width="${size - 3}" height="${size - 3}" rx="${Math.max(radius - 1.5, 0)}"
        fill="none" stroke="${C.cyan}" stroke-opacity="0.28" stroke-width="3"/>
${defs(`${idPrefix}-m`, 'dark')}
  <g transform="translate(${inset} ${inset}) scale(${scale})">
${markGroup(`${idPrefix}-m`, 'dark')}
  </g>
</svg>
`;

}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One line of lockup text. Kept in one place so both lockups set type the same. */
function lockupText({ x, y, size, weight, fill, letterSpacing, anchor = 'start', content }) {
  return `<text x="${x}" y="${y}" font-family="${FONT_STACK}" font-size="${size}" font-weight="${weight}"
        fill="${fill}" letter-spacing="${letterSpacing}" text-anchor="${anchor}">${esc(content)}</text>`;
}

/**
 * The Latin horizontal lockup: symbol, `Aria`, `BUSINESS PLATFORM`. The wordmark
 * is live text, so it can be re-set without redrawing anything.
 */
function lockupSvg({ idPrefix = 'aria-lockup', surface = 'light' } = {}) {
  const wordFill = surface === 'dark' ? C.white : C.navy;
  const subFill = surface === 'dark' ? '#B6C7E8' : '#4A5B7C';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 256" role="img" aria-label="${esc(`${ARIA_BRAND.nameEn} — ${ARIA_BRAND.descriptorEn}`)}">
  <title>${esc(`${ARIA_BRAND.nameEn} — ${ARIA_BRAND.descriptorEn}`)}</title>
${defs(idPrefix, surface)}
${markGroup(idPrefix, surface)}
${lockupText({ x: 300, y: 140, size: 104, weight: 700, fill: wordFill, letterSpacing: -2, content: ARIA_BRAND.nameEn })}
${lockupText({ x: 304, y: 190, size: 25, weight: 600, fill: subFill, letterSpacing: 6, content: ARIA_BRAND.descriptorEn.toUpperCase() })}
</svg>
`;
}

/**
 * The Persian lockup. It is RTL, so the symbol sits on the RIGHT and the text is
 * end-anchored against it — mirroring the Latin file, not translating it.
 */
// NOTE: the mark's translate is load-bearing. Its own box runs 2..280, so 404 puts
// the right edge at 684 inside a 700-wide canvas. The first version used a 660-wide
// canvas — edge at 682 — which cut the sparkle glow off at the viewBox boundary.
// `measure-lockups.cjs` asserts it.
function persianLockupSvg({ idPrefix = 'aria-lockup-fa', surface = 'light' } = {}) {
  const wordFill = surface === 'dark' ? C.white : C.navy;
  const subFill = surface === 'dark' ? '#B6C7E8' : '#4A5B7C';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 256" role="img" aria-label="${esc(`${ARIA_BRAND.nameFa} — ${ARIA_BRAND.descriptorFa}`)}">
  <title>${esc(`${ARIA_BRAND.nameFa} — ${ARIA_BRAND.descriptorFa}`)}</title>
${defs(idPrefix, surface)}
  <g transform="translate(404 0)">
${markGroup(idPrefix, surface)}
  </g>
${lockupText({ x: 384, y: 138, size: 96, weight: 700, fill: wordFill, letterSpacing: 0, anchor: 'end', content: ARIA_BRAND.nameFa })}
${lockupText({ x: 384, y: 186, size: 30, weight: 600, fill: subFill, letterSpacing: 0, anchor: 'end', content: ARIA_BRAND.descriptorFa })}
</svg>
`;
}

/**
 * Monochrome: one ink for restricted environments (single-colour print, engraved
 * marks, a favicon that must follow `currentColor`). The fold is dropped on
 * purpose — a shaded facet is meaningless when there is only one ink.
 */
function monochromeSvg({ fill = C.navy } = {}) {
  const modules = mark.ARIA_MARK_MODULES.map(
    (m) =>
      `<rect x="${m.x}" y="${m.y}" width="${m.size}" height="${m.size}" rx="${m.radius}" fill="${fill}"/>`,
  ).join('');
  const { x, y } = mark.ARIA_MARK_SPARKLE_AT;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${mark.ARIA_MARK_VIEWBOX}" role="img" aria-label="${esc(ARIA_BRAND.nameFa)}">
  <title>Aria</title>
  <path d="${mark.ARIA_MARK_CHEVRON_PATH}" fill="${fill}"/>
  ${modules}
  <path d="${mark.ARIA_MARK_ORBIT_PATH}" fill="${fill}"/>
  <path d="${mark.ARIA_MARK_SPARKLE_PATH}" transform="translate(${x} ${y})" fill="${fill}"/>
</svg>
`;
}

module.exports = {
  FONT_STACK,
  SURFACES,
  symbolSvg,
  iconTileSvg,
  lockupSvg,
  persianLockupSvg,
  monochromeSvg,
};

