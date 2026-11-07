#!/usr/bin/env node
/**
 * generate-brand-assets.cjs — writes every derived Aria brand asset.
 *
 *   node scripts/brand/generate-brand-assets.cjs
 *
 * WHAT IT WRITES (all of it derived; nothing here is hand-edited afterwards)
 *   apps/web/public/brand/*.svg      symbol, Latin lockup, Persian lockup, mono
 *                                    (+ dark-background variants)
 *   apps/web/public/icon.svg         the favicon the app and manifest point at
 *   apps/web/public/icon-192.png     PWA icon, full-bleed so a maskable crop is safe
 *   apps/web/public/icon-512.png     PWA icon, full-bleed
 *   apps/web/public/apple-touch-icon.png  iOS home-screen icon (no alpha)
 *   apps/web/public/og-image.png     social card, 1200x630, with real Vazirmatn
 *
 * WHY PUPPETEER RATHER THAN A CANVAS LIBRARY
 * The social card contains PERSIAN text, which has to shape and join correctly.
 * Chrome already does that (with the app's own bundled webfont, embedded below as
 * base64 so the render needs no network), and puppeteer is already a devDependency
 * used by the project's other browser checks. Adding `sharp`/`canvas` for this one
 * task would be a second, redundant rasteriser.
 *
 * IDEMPOTENCE
 * Output is a pure function of `aria-mark.ts` + this file: no timestamps, no
 * random ids, no environment values. Re-running it over a clean tree is a no-op
 * in `git status`, which is what makes it safe to run inside the review loop.
 */
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

const { FONT_STACK, symbolSvg, iconTileSvg, lockupSvg, persianLockupSvg, monochromeSvg } =
  require('./brand-svg.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const PUBLIC = path.join(ROOT, 'apps', 'web', 'public');
const BRAND = path.join(PUBLIC, 'brand');

const written = [];

function writeFile(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, 'utf8');
  written.push([file.replace(ROOT + path.sep, '').replace(/\\/g, '/'), `${contents.length}b`]);
}

/** The .svg fleet. Each entry is `[relative path, contents]`. */
function svgAssets() {
  return [
    ['brand/aria-symbol.svg', symbolSvg({ idPrefix: 'aria-symbol', surface: 'light' })],
    ['brand/aria-symbol-dark.svg', symbolSvg({ idPrefix: 'aria-symbol-d', surface: 'dark' })],
    ['brand/aria-logo-horizontal.svg', lockupSvg({ idPrefix: 'aria-lockup', surface: 'light' })],
    [
      'brand/aria-logo-horizontal-dark.svg',
      lockupSvg({ idPrefix: 'aria-lockup-d', surface: 'dark' }),
    ],
    ['brand/aria-logo-persian.svg', persianLockupSvg({ idPrefix: 'aria-lockup-fa', surface: 'light' })],
    [
      'brand/aria-logo-persian-dark.svg',
      persianLockupSvg({ idPrefix: 'aria-lockup-fa-d', surface: 'dark' }),
    ],
    ['brand/aria-logo-monochrome.svg', monochromeSvg()],
    // `icon.svg` keeps its historical path: layout.tsx, manifest.json and every
    // cached favicon request already point at it, so the artwork moves and the URL
    // does not.
    ['icon.svg', iconTileSvg({ idPrefix: 'aria-favicon', size: 512, radius: 112 })],
  ];
}

const FONT_DIR = path.join(ROOT, 'node_modules', '@fontsource-variable', 'vazirmatn', 'files');

/**
 * The social card carries PERSIAN type, so the webfont has to be present in the
 * render: headless Chrome has no Persian face of its own and would draw tofu.
 * Both subset files of the variable font are inlined as base64 and registered
 * under the SAME family name with disjoint `unicode-range`s — the standard way to
 * union two subsets into one family. Nothing is fetched at render time.
 */
function embeddedFontFace() {
  const face = (file, range) => {
    const b64 = fs.readFileSync(path.join(FONT_DIR, file)).toString('base64');
    return `@font-face{font-family:'Vazirmatn Variable';font-style:normal;font-weight:100 900;font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range};}`;
  };
  return [
    face(
      'vazirmatn-arabic-wght-normal.woff2',
      'U+0600-06FF,U+0750-077F,U+0870-088E,U+0890-0891,U+0898-08E1,U+08E3-08FF,U+200C-200E,U+2010-2011,U+204F,U+2E41,U+FB50-FDFF,U+FE70-FEFF',
    ),
    face(
      'vazirmatn-latin-wght-normal.woff2',
      'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    ),
  ].join('\n');
}

/** The 1200x630 social card: navy ground, cyan brand glow, Persian lockup. */
function ogHtml() {
  const mark = symbolSvg({ idPrefix: 'og-mark', surface: 'dark' });
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><style>
${embeddedFontFace()}
*{margin:0;padding:0;box-sizing:border-box}
svg{display:block;width:100%;height:100%}
body{width:1200px;height:630px;font-family:${FONT_STACK};overflow:hidden;color:#fff;
  display:flex;align-items:center;justify-content:center;gap:56px;padding:0 72px;
  background:
    radial-gradient(circle at 84% 20%, rgba(5,207,240,.20), transparent 46%),
    radial-gradient(circle at 10% 98%, rgba(18,107,238,.30), transparent 52%),
    linear-gradient(135deg,#0B2A6E 0%,#071A45 55%,#04102C 100%);}
.mark{width:296px;height:296px;flex:0 0 296px;filter:drop-shadow(0 18px 42px rgba(5,207,240,.22))}
.word{font-size:128px;font-weight:700;line-height:1;letter-spacing:-2px}
.desc{margin-top:16px;font-size:38px;font-weight:600;color:#C9DCFF}
.rule{margin-top:26px;width:300px;height:4px;border-radius:2px;
  background:linear-gradient(90deg,#05CFF0,#126BEE)}
.latin{margin-top:18px;font-size:21px;font-weight:600;letter-spacing:6px;color:#7FA6D9}
</style></head><body>
  <div class="mark">${mark}</div>
  <div>
    <div class="word">آریا</div>
    <div class="desc">پلتفرم یکپارچه کسب‌وکار</div>
    <div class="rule"></div>
    <div class="latin">ARIA · BUSINESS PLATFORM</div>
  </div>
</body></html>`;
}

/** Minimal page around an inline SVG so the raster is exactly `width x height`. */
function pageShell(inner) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent}
svg{display:block;width:100%;height:100%}
</style></head><body>${inner}</body></html>`;
}

function writeBinary(file, buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
  written.push([
    file.replace(ROOT + path.sep, '').replace(/\\/g, '/'),
    `${Math.round(buffer.length / 1024)}kb`,
  ]);
}

/**
 * Where the browser comes from.
 *
 * Same resolution the project's other browser checks use, and for the same
 * reason: the puppeteer cache on this machine holds no full Chrome download (only
 * a `chrome-headless-shell` build), so `puppeteer.launch()` on its own fails with
 * "Could not find Chrome". `CHROME_PATH` overrides for another host.
 */
function resolveChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate));
  if (!found) {
    throw new Error(
      'No Chrome binary found. Set CHROME_PATH to a chrome.exe before regenerating assets.',
    );
  }
  return found;
}

/**
 * The asset set, as a document a human can read without opening this script.
 * Kept next to the files because the "which logo goes where" question is asked at
 * the point of use, not in a wiki.
 */
function brandReadme() {
  return `# Aria brand assets

Generated. Do not hand-edit — change
\`apps/web/src/components/brand/aria-mark.ts\` (or \`scripts/brand/brand-svg.cjs\`)
and run:

\`\`\`
node scripts/brand/generate-brand-assets.cjs
\`\`\`

## Files

| File | Use it for |
| --- | --- |
| \`aria-symbol.svg\` | Light surfaces: docs, e-mail, decks. Mark only, no wordmark. |
| \`aria-symbol-dark.svg\` | Dark surfaces (navy backgrounds). |
| \`aria-logo-horizontal.svg\` | Light surfaces, where there is room for "Aria · BUSINESS PLATFORM". |
| \`aria-logo-horizontal-dark.svg\` | Same, on dark backgrounds. |
| \`aria-logo-persian.svg\` | The Persian lockup («آریا» / «پلتفرم یکپارچه کسب‌وکار»), RTL, symbol on the right. |
| \`aria-logo-persian-dark.svg\` | Same, on dark backgrounds. |
| \`aria-logo-monochrome.svg\` | One-ink environments: single-colour print, engraving, stencils. |

The app icon lives at \`public/icon.svg\` plus \`icon-192.png\`, \`icon-512.png\` and
\`apple-touch-icon.png\`; the social card is \`public/og-image.png\`.

## What NOT to use

- \`icon.svg\` and the PNG icons are SQUARE TILES. They are app icons, not logos:
  in a header or a lockup they carry a heavy navy block that fights the layout.
  Use the horizontal or Persian lockup there instead.
- Do not recolour or stretch the mark. \`aria-logo-monochrome.svg\` is the only
  file that is a single ink on purpose.

## In the product

Inside the app, do not reference these files: use \`AriaLogo\` from
\`@/components/brand/AriaLogo\`. It renders the mark inline from the same geometry
and sets the wordmark as real HTML text, so it follows the theme, stays selectable
and is announced correctly by screen readers.

## Fonts

The lockup \`.svg\` files set the wordmark as \`<text>\` with a Vazirmatn-first
stack, because a logo file must stay editable. A machine without Vazirmatn
substitutes a fallback face — acceptable for docs and print, which is why the
product itself never relies on these files.
`;
}

async function main() {
  for (const [relative, contents] of svgAssets()) writeFile(path.join(PUBLIC, relative), contents);

  const browser = await puppeteer.launch({
    headless: true,
    executablePath: resolveChrome(),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  });
  try {
    const page = await browser.newPage();

    const rasters = [
      ['icon-192.png', 192],
      ['icon-512.png', 512],
      ['apple-touch-icon.png', 180],
    ];
    for (const [name, size] of rasters) {
      // radius 0 => full-bleed: a maskable crop and iOS' own rounding both get the
      // whole canvas, and the mark never reaches the edge because `markScale`
      // insets it into the safe area.
      const svg = iconTileSvg({ idPrefix: `aria-${name.replace(/\W/g, '')}`, size, radius: 0 });
      await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
      await page.setContent(pageShell(svg), { waitUntil: 'load' });
      writeBinary(path.join(PUBLIC, name), await page.screenshot());
    }

    await page.setViewport({ width: 1200, height: 630, deviceScaleFactor: 1 });
    await page.setContent(ogHtml(), { waitUntil: 'load' });
    // Without this the card can be captured before the inlined webfont applies,
    // which is exactly the tofu case the embedding above exists to prevent.
    await page.evaluate(() => document.fonts.ready);
    writeBinary(path.join(PUBLIC, 'og-image.png'), await page.screenshot());
  } finally {
    await browser.close();
  }

  writeFile(path.join(BRAND, 'README.md'), brandReadme());

  console.log('ARIA brand assets regenerated:');
  for (const [file, size] of written) console.log(`  ${file.padEnd(48)} ${size}`);
  console.log(`FILES=${written.length}`);
}

main().catch((error) => {
  console.error('FAILED:', error);
  process.exit(1);
});
