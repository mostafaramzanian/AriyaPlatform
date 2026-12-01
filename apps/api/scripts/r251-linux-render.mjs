/**
 * R2.5.1 (Gate 2) — RENDER A REAL PDF ON REAL LINUX, WITH THE REAL COMPILED RENDERER.
 *
 * WHAT IS REAL HERE. The class is `apps/api/dist-r251/commercial-documents/puppeteer-pdf-renderer.js`
 * — the artifact `apps/api` actually ships, compiled by the same `tsc` the API is built with. The
 * browser is a distribution Chromium inside a Debian container. The operating system is Linux. The
 * font is the repository's own Vazirmatn Arabic subset, resolved by the repository's own resolver.
 * Nothing about the render is simulated.
 *
 * WHAT IS *NOT* DONE HERE, AND WHY. `npm ci` is not run inside the container. The workspace's
 * `node_modules` is mounted from the host and contains win32-native packages (Prisma engines,
 * native modules) that cannot execute on Linux. This script therefore touches only the parts of the
 * dependency graph that are platform-independent: the compiled renderer, `@nestjs/common`'s Logger,
 * and `puppeteer` (a pure-JS client). That is sufficient to answer the question Gate 2 asks — "does
 * the production renderer produce a real, parseable, multi-page Persian PDF on this operating
 * system?" — without pretending a full Linux dependency install happened.
 *
 * Usage:  node apps/api/scripts/r251-linux-render.mjs <repoRoot> <outDir>
 *
 * This file lives in `apps/api/scripts/` rather than in `.tmp-r251/linux-render/` (where it was first
 * written and executed) because `.tmp-r251/**` is gitignored: a harness nobody can re-run from a clean
 * checkout is not a committed harness. The render it produced is recorded in
 * `docs/reports/project-management-r2/R2.5.1-CROSS-PLATFORM-PDF-ACCEPTANCE.md` §3.
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = resolve(process.argv[2] ?? '/work');
const OUT = resolve(process.argv[3] ?? '/out');
mkdirSync(OUT, { recursive: true });

const { PuppeteerPdfRenderer } = require(
  resolve(ROOT, 'apps/api/dist-r251/commercial-documents/puppeteer-pdf-renderer.js')
);
const { resolveStatementPdfFontPath } = require(
  resolve(ROOT, 'apps/api/dist-r251/modules/accounting/statements/accounting-statement-pdf.font.js')
);

/** The codes the PDF must contain, and the strings an independent extractor will look for. */
const CODES = ['R251-LNX-001', 'R251-LNX-002', 'R251-LNX-003'];

/** The font is a RUNTIME fact, and the renderer refuses to render without it. */
const font = resolveStatementPdfFontPath();
if (!font) {
  throw new Error('PDF_FONT_NOT_CONFIGURED: no Vazirmatn Arabic subset was resolvable');
}

const esc = (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/* Enough rows to force several pages: a one-page document would not prove pagination works. */
const rows = Array.from({ length: 90 }, (_, index) => {
  const code = CODES[index % CODES.length];
  return `<tr><td>${index + 1}</td><td>${code}</td><td>پروژهٔ نمونهٔ ${index + 1}</td><td>${(
    (index + 1) * 1250
  ).toLocaleString('en-US')}</td></tr>`;
}).join('');

const html = `<!doctype html>
<html dir="rtl" lang="fa">
<head><meta charset="utf-8" /><title>R2.5.1 Linux render</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  body { font-family: 'Vazirmatn', sans-serif; font-size: 10pt; }
  h1 { font-size: 15pt; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #999; padding: 3px 5px; text-align: right; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
</style></head>
<body>
  <h1>پروندهٔ پروژه — R2.5.1 Gate 2 (Linux)</h1>
  <p>این سند با رندرکنندهٔ واقعی تولید شده است. کدهای کنترل: ${CODES.join(' ، ')}</p>
  <table><thead><tr><th>#</th><th>کد</th><th>نام</th><th>مبلغ</th></tr></thead>
  <tbody>${rows}</tbody></table>
</body></html>`;

const renderer = new PuppeteerPdfRenderer();
const started = Date.now();
let bytes;
try {
  bytes = await renderer.render({
    html,
    footerHtml: '<span class="pageNumber"></span> / <span class="totalPages"></span>',
    fontWoff2Path: font,
  });
} finally {
  await renderer.onModuleDestroy();
}

const path = resolve(OUT, 'linux-render.pdf');
writeFileSync(path, bytes);

const summary = {
  mission: 'R2.5.1',
  gate: 'G2-linux',
  platform: process.platform,
  arch: process.arch,
  release: (await import('node:os')).release(),
  nodeVersion: process.version,
  rendererArtifact: resolve(ROOT, 'apps/api/dist-r251/commercial-documents/puppeteer-pdf-renderer.js'),
  rendererVersion: renderer.version,
  browserPath: process.env.COMMERCIAL_PDF_BROWSER_PATH ?? process.env.PDF_BROWSER_PATH ?? '(puppeteer default)',
  fontPath: font,
  codes: CODES,
  pdf: {
    path,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    magic: bytes.subarray(0, 5).toString('latin1'),
    containsHtml: bytes.subarray(0, 2048).toString('latin1').toLowerCase().includes('<html'),
  },
  durationMs: Date.now() - started,
};
writeFileSync(resolve(OUT, 'linux-render.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
process.stdout.write(`${JSON.stringify(summary)}\n`);