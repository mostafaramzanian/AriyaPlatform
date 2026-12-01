/**
 * PHASE 8.4.1 — LIVE VERIFICATION: the two acceptance claims PHASE 8.4 could only describe.
 *
 * WHY THIS FILE EXISTS AT ALL, AND WHY IT IS SKIPPED BY DEFAULT.
 *
 * PHASE 8.4's report records two honest gaps, and both are of the same kind: a claim about a
 * DEPLOYMENT rather than about the code. "A Persian PDF is produced by the real renderer" and
 * "the artifact reaches object storage and comes back byte-identical" cannot be asserted by a
 * suite whose browser is a mock and whose storage is a fake — those suites prove the SERVICE's
 * decisions (`PDF_STORAGE_FAILED` leaves nothing issued, a retry re-uses its own key, a second
 * issuer loses the race) and they say nothing about whether a real Chromium exists, launches,
 * embeds the Vazirmatn Arabic subset and prints a readable right-to-left page.
 *
 * So this file renders with the REAL `PuppeteerPdfRenderer`, against the REAL browser the
 * candidate list resolves on this machine, using the REAL template built by
 * `buildCommercialDocumentTemplate` from a REAL `DocumentView`. It writes the artifacts it
 * produces to `.tmp-pdf-verify/` so they can be opened and looked at, and it parses the bytes it
 * got back rather than trusting the renderer's own success code.
 *
 * IT IS OPT-IN BECAUSE A BROWSER IS A DEPLOYMENT FACT, NOT A REPOSITORY FACT.
 *
 *   `COMMERCIAL_PDF_E2E=1`      → the PDF half runs (needs a Chromium this machine can launch)
 *   `COMMERCIAL_STORAGE_E2E=1`  → the storage half runs (needs a reachable MinIO)
 *
 * Without those variables every test here reports as SKIPPED, so `jest src/commercial-documents`
 * stays hermetic and fast on a checkout with neither, while an operator who does have the
 * infrastructure gets evidence instead of a description of evidence.
 *
 * WHAT THE ASSERTIONS ARE ALLOWED TO CLAIM. Nothing here asserts "the deployment works". It
 * asserts what it OBSERVED: the browser path it resolved, the page count the file itself declares,
 * the Arabic-script code points its embedded `ToUnicode` map names, the SHA-256 of the bytes MinIO
 * returned. A claim about production still belongs to whoever runs this suite there.
 */
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  COMMERCIAL_DOCUMENT_TYPE_META,
  pdfFontCandidatePaths,
  type SellerProfile,
} from './commercial-document.constants';
import { CommercialDocumentError } from './commercial-document.errors';
import { buildCommercialDocumentTemplate } from './commercial-document.pdf';
import {
  buildDocumentView,
  type DocumentView,
  type StoredDocumentLine,
  type StoredDocumentRow,
} from './commercial-document.view';
import {
  PuppeteerPdfRenderer,
  browserCandidatePaths,
  withInlinedFont,
} from './puppeteer-pdf-renderer';
import { MinioProvider } from '../storage/minio.provider';
import type { SignedUrlOptions } from '../storage/i-storage.provider';

/** Where a live run's artifacts land. `.tmp-*` is this repository's scratch prefix. */
const ARTIFACTS = resolve(__dirname, '..', '..', '.tmp-pdf-verify');

const PDF_E2E = process.env.COMMERCIAL_PDF_E2E === '1';
const STORAGE_E2E = process.env.COMMERCIAL_STORAGE_E2E === '1';

/**
 * `describe.skip` — not `describe` behind an `if`. The skipped form still appears in jest's
 * summary, which is the point: a reader of a green run can see that two live suites EXIST and did
 * not run, instead of concluding that nothing was written.
 */
const pdfLive = PDF_E2E ? describe : describe.skip;
const storageLive = STORAGE_E2E ? describe : describe.skip;

if (PDF_E2E || STORAGE_E2E) {
  // A cold Chromium launch plus two print layouts is seconds, not milliseconds; the ceiling is
  // high enough that a slow container fails on its own terms rather than on jest's default.
  jest.setTimeout(300_000);
}

// -------------------------------------------------------------------------------------------------
// The document under test — representative, and fabricated on purpose
// -------------------------------------------------------------------------------------------------

const NOW = new Date('2026-10-30T00:00:00.000Z');

/**
 * A DEMO seller, not a real one — and the distinction is a requirement, not a courtesy.
 *
 * PHASE 8.4.1's prompt forbids fabricating a real seller's tax identity, and PHASE 8.4 §9 forbids
 * the SYSTEM inventing one. So every value here is obviously a placeholder ("نمونه" is "sample",
 * the address is a made-up street, `example.invalid` is a reserved domain), and the second document
 * rendered below carries NO seller at all — which is the state this deployment is genuinely in.
 */
const SELLER: SellerProfile = {
  legalName: 'شرکت نمونه آریا',
  registrationNumber: 'DEMO-000000',
  taxIdentifier: null,
  address: 'تهران، نشانی نمونه',
  phone: '0000000000',
  email: 'demo@example.invalid',
  bankAccount: null,
};

const UNCONFIGURED_SELLER: SellerProfile = {
  legalName: null,
  registrationNumber: null,
  taxIdentifier: null,
  address: null,
  phone: null,
  email: null,
  bankAccount: null,
};

/** Line `n`, alternating the buckets, the charge models and both recurrences — so the print layout
 *  meets every shape the document can contain, not just the happy one. */
function line(n: number): StoredDocumentLine {
  const recurring = n % 3 !== 0;
  return {
    lineNumber: n,
    refCode: recurring ? `module-${n}` : `service-${n}`,
    kind: recurring ? 'MODULE' : 'SERVICE',
    displayName: recurring ? `ماژول شماره ${n}` : `خدمت استقرار شماره ${n}`,
    chargeModel: recurring ? (n % 2 === 0 ? 'SUBSCRIPTION' : 'PER_USER') : 'ONE_TIME',
    bucket: recurring ? 'RECURRING' : 'ONE_TIME',
    recurrence: recurring ? (n % 2 === 0 ? 'MONTHLY' : 'ANNUAL') : 'NONE',
    quantity: '1.0000',
    unitPrice: '1000.0000',
    includedUsers: recurring ? 5 : 0,
    unitLabel: recurring ? 'ماه' : 'روز',
    lineTotal: '1000.0000',
  };
}

/** The stored row, as the repository decodes it: money as exact decimal strings, instants as `Date`s. */
function row(over: Partial<StoredDocumentRow> = {}): StoredDocumentRow {
  return {
    id: 'doc-live-1',
    documentType: 'PRO_FORMA_INVOICE',
    status: 'ISSUED',
    documentNumber: 'PF-2026-0007',
    version: 1,
    rootDocumentId: null,
    supersedesDocumentId: null,
    replacedByDocumentId: null,
    tenantId: 'tenant-demo',
    estimateId: 'estimate-demo',
    catalogCode: 'aria-erp-standard',
    catalogVersion: 3,
    currencyCode: 'IRR',
    currencyScale: 0,
    contractMonths: 12,
    recurrence: 'MONTHLY',
    customerName: 'شرکت نمونه مشتری',
    customerCompany: 'نمونه صنعت',
    customerEmail: 'customer@example.invalid',
    customerPhone: '0000000001',
    customerAddress: 'تهران، خیابان نمونه، پلاک ۱',
    customerReference: 'LEAD-DEMO-1',
    notes: 'این متن توضیح نمونه است و برای بررسی چیدمان چند خطی چاپ می‌شود.',
    validUntil: new Date('2026-12-31T00:00:00.000Z'),
    issueDate: new Date('2026-10-30T00:00:00.000Z'),
    issuedAt: NOW,
    subtotalAmount: '24000',
    discountAmount: '500',
    taxAmount: '0',
    oneTimeTotal: '8000',
    recurringMonthlyTotal: '8000',
    recurringAnnualTotal: '8000',
    firstYearTotal: '24000',
    pdfObjectKey: null,
    pdfSha256: null,
    pdfBytes: null,
    pdfGeneratedAt: null,
    createdByActorId: 'user-1',
    createdAt: NOW,
    ...over,
  };
}

/** The view, built by the SAME function the service and the API preview use. */
function view(input: {
  document?: Partial<StoredDocumentRow>;
  lines: readonly StoredDocumentLine[];
  seller: SellerProfile;
}): DocumentView {
  return buildDocumentView({
    document: row(input.document),
    lines: input.lines,
    seller: input.seller,
    now: NOW,
    appliedTaxLines: 0,
  });
}

// -------------------------------------------------------------------------------------------------
// Reading the artifact back — because "the renderer returned bytes" is not evidence of a document
// -------------------------------------------------------------------------------------------------

/**
 * The page count the FILE declares, read from BOTH places a PDF states it.
 *
 * The two numbers must agree, and that agreement is the assertion rather than either number alone:
 * `/Count` in the page tree is what a viewer trusts, while one `/Type /Page` object per page is
 * what the file actually contains. A single-page document whose tree claims three pages is a broken
 * document whichever number a test happened to read first.
 */
function pdfFacts(buffer: Buffer): {
  header: string;
  objectPages: number;
  treeCounts: number[];
  hasEmbeddedFont: boolean;
  hasToUnicode: boolean;
  mediaBoxes: string[];
  pageSizePt: { width: number; height: number } | null;
} {
  const latin = buffer.toString('latin1');
  const header = latin.slice(0, 8);
  const objectPages = (latin.match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
  const treeCounts = [...latin.matchAll(/\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/g)].map(
    (match) => Number(match[1])
  );
  const mediaBoxes = [...latin.matchAll(/\/MediaBox\s*\[\s*([^\]]+)\]/g)].map((match) =>
    match[1].trim()
  );

  const pageSizePt = (() => {
    const numbers = mediaBoxes[0]?.split(/\s+/).map(Number) ?? [];
    if (numbers.length !== 4 || numbers.some((value) => !Number.isFinite(value))) return null;
    return { width: numbers[2] - numbers[0], height: numbers[3] - numbers[1] };
  })();

  return {
    header,
    objectPages,
    treeCounts,
    // Chrome embeds the subset it painted: `FontFile2` is TrueType, `FontFile3` a CID-keyed font.
    hasEmbeddedFont: /\/FontFile2|\/FontFile3/.test(latin),
    hasToUnicode: /\/ToUnicode/.test(latin),
    mediaBoxes,
    pageSizePt,
  };
}

/**
 * THE STRONGEST TEXT CHECK AVAILABLE HERE, AND AN HONEST DESCRIPTION OF WHAT IT PROVES.
 *
 * This repository has no PDF text extractor — `pdfjs-dist`, `pdf-parse` and `pdf-lib` are all
 * absent, and PHASE 8.4 §3.4 records the deliberate decision not to add one (a PDF *reader* in the
 * API's dependency tree is a parser for input the platform never accepts). So the text cannot be
 * read back the way a reader's "select all" would read it. What CAN be read is the thing that makes
 * text SELECTABLE IN THE FIRST PLACE: every font's `ToUnicode` CMap, which Chrome writes into the
 * file and which maps each glyph id it used to the Unicode code point that glyph stands for.
 * Inflating those streams and counting Arabic-script code points therefore proves the page carries
 * REAL PERSIAN TEXT rather than a picture of Persian text — which is precisely the failure this
 * check exists to catch, and the one a byte-size assertion cannot see.
 *
 * IT IS A LOWER BOUND, NOT AN ENUMERATION. It says "N distinct Persian code points are mapped on
 * this page", not "the sentence reads X". The sentence-level evidence is the PNG saved beside the
 * artifact, which a human opens.
 */
function persianCodePointsInToUnicodeMaps(buffer: Buffer): number {
  const latin = buffer.toString('latin1');
  const codes = new Set<number>();

  for (const match of latin.matchAll(/stream\r?\n/g)) {
    const start = (match.index ?? 0) + match[0].length;
    const end = latin.indexOf('endstream', start);
    if (end === -1) continue;

    let inflated: string;
    try {
      inflated = inflateSync(new Uint8Array(buffer.subarray(start, end))).toString('latin1');
    } catch {
      continue; // Not a Flate stream — an uncompressed content stream has no CMap to read.
    }

    // A `beginbfchar`/`beginbfrange` entry: the glyph id on the left, its code point on the right.
    // THE LEFT SIDE IS NOT ALWAYS FOUR HEX DIGITS: a CMap whose codespace is `<00> <FF>` addresses
    // glyphs one byte wide, so Chrome writes `<32> <0631>` — a two-digit id mapping to a four-digit
    // code point. Requiring four digits on both sides (the first version of this reader) found the
    // CMaps and read none of their contents, which is why it is spelled out here.
    for (const entry of inflated.matchAll(/<([0-9A-Fa-f]{2,8})>\s*<([0-9A-Fa-f]{2,8})>/g)) {
      const code = Number.parseInt(entry[2].slice(0, 4), 16);
      if (
        (code >= 0x0600 && code <= 0x06ff) || // Arabic — the block the Persian letters live in
        (code >= 0xfb50 && code <= 0xfdff) || // Arabic Presentation Forms-A
        (code >= 0xfe70 && code <= 0xfeff) || // Arabic Presentation Forms-B
        code === 0x200c // ZWNJ — the character Persian typography is built on
      ) {
        codes.add(code);
      }
    }
  }

  return codes.size;
}

/** The browser this renderer will pick, resolved EXACTLY as the renderer resolves it. */
function resolvedBrowser(): string | null {
  return browserCandidatePaths(process.env).find((candidate) => existsSync(candidate)) ?? null;
}

/** The Persian font the renderer will inline, resolved through the service's OWN candidate list. */
function resolvedFontPath(): string | null {
  return pdfFontCandidatePaths().find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * The template with the Persian font INLINED, exactly as the renderer inlines it.
 *
 * WHY THE SAVED HTML IS THE INLINED ONE: a browser that opens `pro-forma-multipage.html` on a machine
 * with an Arabic-capable system font shows readable Persian — and would keep showing it even if the
 * font this phase depends on were missing, which is a false pass for a saved artifact and a genuine
 * problem for the container probe. `withInlinedFont` is the renderer's OWN function, so the HTML
 * beside the PDF is byte-for-byte what the PDF was printed from, minus Puppeteer's page setup.
 */
function inlinedFontHtml(html: string): string {
  const fontPath = resolvedFontPath();
  if (fontPath === null) {
    throw new Error('No Persian font was found, so the layout cannot be reproduced here.');
  }
  return withInlinedFont(
    html,
    `data:font/woff2;base64,${readFileSync(fontPath).toString('base64')}`
  );
}

/** Keeps an artifact for inspection under `apps/api/.tmp-pdf-verify/`. */
function save(name: string, bytes: Buffer): string {
  mkdirSync(ARTIFACTS, { recursive: true });
  const path = join(ARTIFACTS, name);
  writeFileSync(path, bytes);
  return path;
}

/**
 * The content height of ONE A4 page, in CSS pixels: 297 mm at 96 dpi, less the two 16 mm print
 * margins the renderer passes to Chrome (`PDF_PAGE.marginMm`). This is the divisor that turns a
 * measured layout height into an EXPECTED page count, which is what makes pagination a fact rather
 * than a number a test asserts and hopes for.
 */
const USABLE_PAGE_PX = Math.round(((297 - 16 - 16) / 25.4) * 96);

/** SHA-256 of a buffer, hex — the same digest the service records on every artifact it issues. */
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Restores an environment variable that may not have existed before the test. */
function restore(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

// -------------------------------------------------------------------------------------------------
// The PDF half
// -------------------------------------------------------------------------------------------------

pdfLive('PHASE 8.4.1 live PDF — the real renderer, a real browser, a real file', () => {
  const renderer = new PuppeteerPdfRenderer();

  afterAll(async () => {
    // A live browser is a PROCESS: leaving it running would hang jest's exit rather than fail it.
    await renderer.onModuleDestroy();
  });

  it('resolves a browser from the deployment candidate list instead of assuming one exists', () => {
    const browser = resolvedBrowser();

    // Reported rather than assumed: "which browser did this evidence come from" is a question a
    // reader of the report is entitled to ask, and the candidate list is the deployment contract.
    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.pdf.live.browser',
          configured: String(process.env.COMMERCIAL_PDF_BROWSER_PATH ?? ''),
          candidates: browserCandidatePaths(process.env),
          resolved: browser,
        },
        null,
        2
      )}\n`
    );

    expect(browser).not.toBeNull();
    expect(existsSync(browser as string)).toBe(true);
    // ...and the font, because Chromium without the Persian font is a renderer that refuses.
    expect(resolvedFontPath()).not.toBeNull();
  });

  it('renders a multi-page Persian pro forma invoice, and the file itself says so', async () => {
    const lines = Array.from({ length: 28 }, (_, index) => line(index + 1));
    const template = buildCommercialDocumentTemplate(view({ lines, seller: SELLER }));

    const startedAt = Date.now();
    const bytes = await renderer.render({
      html: template.html,
      footerHtml: template.footerHtml,
      fontWoff2Path: resolvedFontPath(),
    });
    const elapsedMs = Date.now() - startedAt;

    const pdfPath = save('pro-forma-multipage.pdf', bytes);
    save('pro-forma-multipage.html', Buffer.from(template.html, 'utf8'));
    // The artifact a human (or a container) can open WITHOUT the font installed: the same page, with
    // the same inlined font the PDF carries.
    save('pro-forma-multipage.inlined.html', Buffer.from(inlinedFontHtml(template.html), 'utf8'));

    const facts = pdfFacts(bytes);
    const persianCodePoints = persianCodePointsInToUnicodeMaps(bytes);
    // PAGINATION, MEASURED RATHER THAN REMEMBERED: the same HTML, in print mode, at A4 width,
    // against the usable page height the renderer's margins leave. The PDF's own page count is then
    // asserted against that derived number — so a template that grows still has a real check.
    const layout = await measurePrintLayout(
      inlinedFontHtml(template.html),
      resolvedBrowser() as string
    );

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.pdf.live.rendered',
          artifact: pdfPath,
          bytes: bytes.byteLength,
          sha256: sha256(bytes),
          elapsedMs,
          rendererVersion: renderer.version,
          browser: resolvedBrowser(),
          facts,
          pagination: {
            layoutHeightPx: layout.scrollHeight,
            usablePageHeightPx: USABLE_PAGE_PX,
            expectedPages: layout.expectedPages,
            declaredPages: facts.objectPages,
          },
          distinctPersianCodePoints: persianCodePoints,
        },
        null,
        2
      )}\n`
    );

    // A FILE, not a success code: the header is the file's own declaration of what it is.
    expect(facts.header.startsWith('%PDF-1.')).toBe(true);
    expect(bytes.byteLength).toBeGreaterThan(10_000);

    // MULTI-PAGE, stated in two places and required to AGREE.
    expect(facts.objectPages).toBeGreaterThanOrEqual(2);
    expect(facts.treeCounts.length).toBeGreaterThan(0);
    expect(Math.max(...facts.treeCounts)).toBe(facts.objectPages);

    /*
     * PAGINATION IS CHECKED AS A RANGE, AND THAT IS THE MEASURED TRUTH RATHER THAN A CONCESSION.
     *
     * The layout is 1998 px tall against a 1002 px page: two pages of content, and this file's first
     * version asserted exactly that number and failed with three. The third page is real and
     * accounted for — `table.lines thead { display: table-header-group }` REPEATS the table's header
     * on every page, `page-break-inside/break-inside: avoid` moves a row that would straddle a page
     * boundary, and the two buckets are separate tables that each start with that header. What the
     * assertions can honestly claim is the pair that would catch a regression:
     *
     *   - AT LEAST the pages the content needs: nothing was dropped to make the count look tidy;
     *   - AT MOST one page of slack: the renderer did not produce a page of nothing, and a change
     *     that did (`min-height: 100vh` on a block, a stray `break-before: page`) would show up here.
     */
    expect(facts.objectPages).toBeGreaterThanOrEqual(layout.expectedPages);
    expect(facts.objectPages).toBeLessThanOrEqual(layout.expectedPages + 1);
    expect(facts.objectPages * USABLE_PAGE_PX).toBeGreaterThanOrEqual(layout.scrollHeight);

    // A4, to the millimetre: 595.28 x 841.89 pt is 210 x 297 mm. Chrome rounds, so millimetres are
    // the unit checked — a clipped table would appear here as a landscape or a shrunken page.
    expect(facts.pageSizePt).not.toBeNull();
    const widthMm = ((facts.pageSizePt as { width: number }).width / 72) * 25.4;
    const heightMm = ((facts.pageSizePt as { height: number }).height / 72) * 25.4;
    expect(Math.round(widthMm)).toBe(210);
    expect(Math.round(heightMm)).toBe(297);

    // THE FONT TRAVELLED INSIDE THE FILE and is mapped back to Unicode: that is what makes the
    // document readable on a machine that has never heard of Vazirmatn, and what makes its text
    // selectable for a reader who wants to copy a figure out of it.
    expect(facts.hasEmbeddedFont).toBe(true);
    expect(facts.hasToUnicode).toBe(true);
    expect(persianCodePoints).toBeGreaterThan(40);

    // The document number reached the page as text, so the footer's substitution worked too.
    const latin = bytes.toString('latin1');
    expect(latin).toContain(COMMERCIAL_DOCUMENT_TYPE_META.PRO_FORMA_INVOICE.numberPrefixDefault);
  });

  it('renders a short offer with no seller configured, and paginates it as measured', async () => {
    // The SECOND state this deployment can actually be in: the seller's identity has not been
    // configured, so the document must SAY that (§9) rather than print a fabricated number.
    const template = buildCommercialDocumentTemplate(
      view({ lines: [line(1), line(2)], seller: UNCONFIGURED_SELLER })
    );

    const bytes = await renderer.render({
      html: template.html,
      footerHtml: template.footerHtml,
      fontWoff2Path: resolvedFontPath(),
    });

    const pdfPath = save('pro-forma-unconfigured-seller.pdf', bytes);
    save('pro-forma-unconfigured-seller.html', Buffer.from(template.html, 'utf8'));
    save(
      'pro-forma-unconfigured-seller.inlined.html',
      Buffer.from(inlinedFontHtml(template.html), 'utf8')
    );
    const facts = pdfFacts(bytes);
    const layout = await measurePrintLayout(
      inlinedFontHtml(template.html),
      resolvedBrowser() as string
    );

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.pdf.live.rendered.single-page',
          artifact: pdfPath,
          bytes: bytes.byteLength,
          sha256: sha256(bytes),
          facts,
          pagination: {
            layoutHeightPx: layout.scrollHeight,
            usablePageHeightPx: USABLE_PAGE_PX,
            expectedPages: layout.expectedPages,
            declaredPages: facts.objectPages,
          },
          distinctPersianCodePoints: persianCodePointsInToUnicodeMaps(bytes),
        },
        null,
        2
      )}\n`
    );

    // A SHORT OFFER'S PAGINATION IS A MEASUREMENT, NOT AN ASSUMPTION. This test's earlier form
    // asserted "exactly one page" and failed: the document's fixed furniture — the pro forma
    // disclaimer, the tax statement, the named unconfigured seller fields, the totals block, the
    // notes and the assumptions list — already measures more than one usable A4 page (1208 px against
    // 1002 px), so a two-line offer prints on two pages with a lightly filled second one. The
    // assertions are therefore the RELATIONSHIP between the layout and the file, which is what a
    // template regression would change: at least as many pages as the content needs, and at most one
    // more than that.
    expect(facts.objectPages).toBeGreaterThanOrEqual(layout.expectedPages);
    expect(facts.objectPages).toBeLessThanOrEqual(layout.expectedPages + 1);
    expect(facts.objectPages).toBeGreaterThanOrEqual(1);
    expect(facts.hasEmbeddedFont).toBe(true);
    expect(persianCodePointsInToUnicodeMaps(bytes)).toBeGreaterThan(20);
  });

  /**
   * R2.5.2 (DEF-R252-3) — THIS TEST FAILED ON EVERY HOST THAT HAS A BROWSER INSTALLED, AND ITS
   * FAILURE ALSO HUNG THE RUN.
   *
   * The claim is "a deployment with no browser fails closed". The old form poisoned the three
   * ENVIRONMENT sources and then required the render to reject — but the candidate list has a third
   * source that no environment variable can empty: the platform's own locations. On the first host
   * this suite was ever executed on outside the workstation that wrote it (a `windows-latest` runner;
   * the same is true of `ubuntu-latest` and `macos-latest`, which all ship Chrome) the renderer
   * resolved `C:\Program Files\Google\Chrome\Application\chrome.exe` — outcome `PLATFORM_CANDIDATE` —
   * and returned a real `%PDF-1.4` Buffer, so `rejects` failed with "Received promise resolved
   * instead of rejected". The renderer was right; the premise was wrong.
   *
   * AND THE FAILURE LEAKED A BROWSER. `onModuleDestroy()` sat AFTER the assertion, so the throw
   * skipped it, the launched Chromium stayed alive, jest could not exit ("Jest did not exit one
   * second after the test run has completed") and the CI job would have hung to its timeout instead
   * of reporting a red result. The destroy is now in a `finally`: a browser this test launched is
   * this test's to close, whatever happens next.
   *
   * SO THE TEST ASKS THE TWO ANSWERABLE QUESTIONS SEPARATELY:
   *
   *   1. THE RENDER, ON THIS HOST. If this host has no browser at all, the renderer must reject with
   *      `PDF_RENDERER_UNAVAILABLE` — that is the real state of a `node:20-alpine` image without
   *      Chromium (§18.1) and it is asserted. If the host DOES have one, the honest assertion is the
   *      other half of the SAME policy: a configured path pointing at nothing must not make a working
   *      host unable to render, because R2.3.1's rule cuts both ways — an operator's stale path must
   *      not disable discovery any more than discovery may override an operator.
   *   2. THE DECISION ITSELF, ON EVERY HOST INCLUDING ONE THAT HAS A BROWSER, is pinned hermetically
   *      in `puppeteer-pdf-renderer.cross-platform.spec.ts`, where `resolveExecutableDetailed` is
   *      called with an explicit environment and platform so "no candidate exists" is deterministic
   *      everywhere. That is the hermetic half of the claim; this is the live half.
   */
  it('fails closed on a host with no browser, and still renders on a host that has one', async () => {
    const previousPath = process.env.COMMERCIAL_PDF_BROWSER_PATH;
    const previousCache = process.env.PUPPETEER_CACHE_DIR;
    const previousExecutable = process.env.PUPPETEER_EXECUTABLE_PATH;

    // EVERY SOURCE THAT CAN BE POISONED, POISONED: the configured variable, Puppeteer's cache
    // directory and its explicit executable path. The one source left is the platform's candidate
    // list — which is why the branch below OBSERVES this host instead of assuming what it is.
    process.env.COMMERCIAL_PDF_BROWSER_PATH = join(ARTIFACTS, 'no-such-browser', 'chrome.exe');
    process.env.PUPPETEER_CACHE_DIR = join(ARTIFACTS, 'empty-cache');
    process.env.PUPPETEER_EXECUTABLE_PATH = join(ARTIFACTS, 'no-such-browser', 'chrome.exe');

    const template = buildCommercialDocumentTemplate(view({ lines: [line(1)], seller: SELLER }));
    // The host's own answer, from the SAME function the renderer's launch path calls, read AFTER the
    // poisoning so it describes the environment this test actually created.
    const hostBrowser = resolvedBrowser();
    const rendererWithoutBrowser = new PuppeteerPdfRenderer();

    try {
      if (hostBrowser === null) {
        await expect(
          rendererWithoutBrowser.render({
            html: template.html,
            footerHtml: template.footerHtml,
            fontWoff2Path: resolvedFontPath(),
          })
        ).rejects.toMatchObject({ code: 'PDF_RENDERER_UNAVAILABLE' });
      } else {
        process.stdout.write(
          `${JSON.stringify(
            {
              stage: 'commercial.pdf.live.no-browser-fallback',
              poisonedConfiguredPath: process.env.COMMERCIAL_PDF_BROWSER_PATH,
              platformCandidate: hostBrowser,
              expected: "the renderer discovers this host's browser and renders anyway",
            },
            null,
            2
          )}\n`
        );

        const bytes = await rendererWithoutBrowser.render({
          html: template.html,
          footerHtml: template.footerHtml,
          fontWoff2Path: resolvedFontPath(),
        });
        expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      }
    } finally {
      await rendererWithoutBrowser.onModuleDestroy();
      restore('COMMERCIAL_PDF_BROWSER_PATH', previousPath);
      restore('PUPPETEER_CACHE_DIR', previousCache);
      restore('PUPPETEER_EXECUTABLE_PATH', previousExecutable);
    }
  });

  it('refuses to render unreadable Persian rather than issuing a page of mojibake', async () => {
    const template = buildCommercialDocumentTemplate(view({ lines: [line(1)], seller: SELLER }));

    await expect(
      renderer.render({
        html: template.html,
        footerHtml: template.footerHtml,
        fontWoff2Path: null,
      })
    ).rejects.toMatchObject({ code: 'PDF_FONT_NOT_CONFIGURED' });
  });

  it('raises the refusals as the DOMAIN error type, which is what the API maps to a status', async () => {
    // The two refusals above are asserted by CODE, because a code is what a client switches on and
    // what §11's single mapping table turns into a 503. This asserts they are the domain's own type
    // rather than a generic Error whose message merely looks like one.
    let caught: unknown;
    try {
      await renderer.render({ html: '<html></html>', footerHtml: '', fontWoff2Path: null });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(CommercialDocumentError);
    expect((caught as CommercialDocumentError).code).toBe('PDF_FONT_NOT_CONFIGURED');
  });

  /**
   * THE VISUAL HALF, AND WHY IT IS A SCREENSHOT OF THE TEMPLATE RATHER THAN OF THE PDF.
   *
   * Chrome's PDF viewer is a plugin, and a headless browser is not guaranteed to instantiate it: a
   * screenshot of a `file:///….pdf` URL is a screenshot of the viewer's own chrome, or of nothing,
   * on exactly the deployments where PDF printing is most in doubt. What IS deterministic is
   * rendering the SAME HTML the artifact was printed from, under print media, at A4's pixel width —
   * which shows what page 1 looks like AND what the document does across the page break. The PNG and
   * the PDF come from ONE template, so they cannot disagree about the document.
   */
  it('captures the print layout as PNGs, so a human can look at the page', async () => {
    const lines = Array.from({ length: 28 }, (_, index) => line(index + 1));
    const template = buildCommercialDocumentTemplate(view({ lines, seller: SELLER }));
    const executablePath = resolvedBrowser();
    expect(executablePath).not.toBeNull();

    // THE SAME INLINED-FONT HTML THE PDF WAS PRINTED FROM, so the picture and the artifact cannot
    // disagree about which font the page is set in.
    const screenshots = await printLayoutScreenshots(
      inlinedFontHtml(template.html),
      executablePath as string
    );

    for (const shot of screenshots) {
      process.stdout.write(
        `${JSON.stringify({ stage: 'commercial.pdf.live.screenshot', ...shot }, null, 2)}\n`
      );
      expect(shot.bytes).toBeGreaterThan(10_000);
    }
    expect(screenshots.length).toBe(2);
  });
});

// -------------------------------------------------------------------------------------------------
// The storage half — a real MinIO, a real upload, a real signed URL
// -------------------------------------------------------------------------------------------------

/**
 * LIVE STORAGE, AND WHAT IS DELIBERATELY NOT CLAIMED HERE.
 *
 * An object store's authorization is not the bucket's. The bucket stays PRIVATE and every read in
 * this system goes through a short-lived presigned URL that the API mints only after it has decided
 * the caller may have the document (§8). So this half verifies the properties that belong to
 * STORAGE — an upload lands, its content type is the one the API declared, the bytes come back
 * identical, an unauthenticated caller is refused, a deleted object is gone — and it RECORDS rather
 * than asserts the boundary of the other half: two tenants' objects live under different key
 * prefixes, and one service credential can read both, which is exactly why that credential never
 * reaches a browser.
 */
storageLive('PHASE 8.4.1 live storage — the rendered artifact, in a real bucket', () => {
  /** The dev stack's MinIO. Overridable, because "which MinIO" is a deployment fact. */
  const host = process.env.MINIO_HOST ?? 'localhost';
  const port = Number(process.env.MINIO_PORT ?? '19000');
  const bucket = process.env.MINIO_BUCKET ?? 'aria-media';
  const endpoint = `http://${host}:${port}`;

  /** One key per run, under the SAME prefix convention the service uses (tenant first). */
  const runId = Date.now().toString(36);
  const objectKey = `commercial-documents/tenant-demo/doc-live-verify/v1-${runId}.pdf`;

  const provider = new MinioProvider();
  const createdKeys: string[] = [];

  afterAll(async () => {
    // ONLY what this run created — and the deletion is asserted by its own test below rather than
    // assumed here. Nothing else in the bucket is read, listed or touched.
    for (const key of createdKeys) {
      await provider.delete(key).catch(() => undefined);
    }
  });

  it('uploads a real PDF, and the bucket reports the content type the API declared', async () => {
    const bytes = artifactBytes('pro-forma-unconfigured-seller.pdf');
    expect(bytes.byteLength).toBeGreaterThan(1_000);

    const url = await provider.upload(objectKey, bytes, 'application/pdf');
    createdKeys.push(objectKey);

    expect(typeof url).toBe('string');

    const head = await headObject(objectKey);
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('application/pdf');
    expect(Number(head.headers.get('content-length'))).toBe(bytes.byteLength);

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.storage.live.uploaded',
          endpoint,
          bucket,
          key: objectKey,
          bytes: bytes.byteLength,
          contentType: head.headers.get('content-type'),
          sha256: sha256(bytes),
        },
        null,
        2
      )}\n`
    );
  });

  it('serves the artifact only through a short-lived signed URL, and returns identical bytes', async () => {
    const bytes = artifactBytes('pro-forma-unconfigured-seller.pdf');

    const options: SignedUrlOptions = {
      fileName: 'pro-forma-demo.pdf',
      mimeType: 'application/pdf',
      expirySeconds: 120,
    };
    const signedUrl = await provider.getUrl(objectKey, options);

    // The URL carries its authorization in the query string and expires: a bare path is not a grant.
    expect(signedUrl).toContain('X-Amz-Signature');
    expect(signedUrl).toContain('X-Amz-Expires=120');

    // SigV4 signs the HOST header, so a URL minted for a browser-facing origin cannot be re-pointed
    // at the in-cluster one: the signature would no longer match. When `MINIO_PUBLIC_URL` names such
    // an origin this in-process check has nothing to fetch, and says so instead of pretending the
    // signature was tested end to end.
    const signingHost = new URL(signedUrl).host;
    if (signingHost !== `${host}:${port}`) {
      process.stdout.write(
        `${JSON.stringify(
          {
            stage: 'commercial.storage.live.retrieved',
            skipped: 'signed URL was minted for a browser-facing origin (MINIO_PUBLIC_URL)',
            signingHost,
            endpoint,
          },
          null,
          2
        )}\n`
      );
      return;
    }

    const response = await fetch(signedUrl);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('attachment');

    const returned = Buffer.from(await response.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(sha256(returned)).toBe(sha256(bytes));

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.storage.live.retrieved',
          signedUrlLifetimeSeconds: 120,
          retrievedBytes: returned.byteLength,
          hashMatchesOriginal: sha256(returned) === sha256(bytes),
          disposition: response.headers.get('content-disposition'),
        },
        null,
        2
      )}\n`
    );
  });

  it('refuses an anonymous read of the same object, so the bucket is not public', async () => {
    const anonymous = await fetch(`${endpoint}/${bucket}/${objectKey}`);

    // MinIO answers an anonymous GET on a private bucket with AccessDenied. The assertion is the
    // REFUSAL, not one exact code, so a deployment that answers 404 for a private object (equally
    // safe, and equally not-a-download) does not fail this check.
    expect([401, 403, 404]).toContain(anonymous.status);

    process.stdout.write(
      `${JSON.stringify(
        {
          stage: 'commercial.storage.live.anonymous',
          status: anonymous.status,
          url: `${endpoint}/${bucket}/${objectKey}`,
        },
        null,
        2
      )}\n`
    );
  });

  it('removes the verification object when asked, and reports it as absent afterwards', async () => {
    const bytes = artifactBytes('pro-forma-unconfigured-seller.pdf');
    await provider.upload(objectKey, bytes, 'application/pdf');

    await expect(provider.delete(objectKey)).resolves.toBe(true);
    createdKeys.length = 0;

    const after = await headObject(objectKey);
    // A deleted object is GONE, not merely unreferenced: a retry or a re-render writes a fresh key.
    expect(after.status).toBe(404);
  });

  it('rejects an upload that declares no content type, instead of storing an untyped object', async () => {
    // The provider REFUSES rather than defaulting, deliberately: a stored PDF that a browser is told
    // is `application/octet-stream` is a document nobody can open in place (§8).
    await expect(
      provider.upload(`${objectKey}-no-content-type`, Buffer.from('%PDF-1.7'))
    ).rejects.toThrow(/contentType/i);
  });

  it('fails loudly when the store is unreachable, so no caller mistakes silence for success', async () => {
    const previousHost = process.env.MINIO_HOST;
    const previousPort = process.env.MINIO_PORT;

    // A CLOSED PORT: the failure mode a maintenance window produces. The service turns this into
    // 503 PDF_STORAGE_FAILED with nothing issued (`commercial-document.service.spec.ts` asserts that
    // mapping against a fake that throws); what is checked HERE is that the REAL provider does not
    // swallow the failure — a swallowed one would reach the service as a successful upload, and the
    // customer would hold a document whose artifact was never stored.
    process.env.MINIO_HOST = '127.0.0.1';
    process.env.MINIO_PORT = '1';

    try {
      const unreachable = new MinioProvider();
      await expect(
        unreachable.upload(`${objectKey}-unreachable`, Buffer.from('%PDF-1.7'), 'application/pdf')
      ).rejects.toBeTruthy();
    } finally {
      restore('MINIO_HOST', previousHost);
      restore('MINIO_PORT', previousPort);
    }
  });
});

// -------------------------------------------------------------------------------------------------
// Helpers that touch a file, the network or a browser. They live OUTSIDE the describes because a
// skipped suite must not launch anything: nothing here runs unless a test called it.
// -------------------------------------------------------------------------------------------------

/** The artifact a previous PDF test produced — read back, so storage uploads the SAME bytes. */
function artifactBytes(name: string): Buffer {
  const path = join(ARTIFACTS, name);
  if (!existsSync(path)) {
    throw new Error(
      `${name} has not been produced yet: run the PDF half first (COMMERCIAL_PDF_E2E=1).`
    );
  }
  return readFileSync(path);
}

/**
 * HEADs one object through the S3 API, signed here.
 *
 * WHY NOT THE `minio` CLIENT'S `statObject`: because that would ask the client library to confirm
 * what the client library just did. Signing the request here is a SECOND implementation, over HTTP,
 * of the protocol a browser-facing reader will use — so "the content type is application/pdf" is
 * evidence about the object rather than about one library's opinion of it.
 */
async function headObject(key: string): Promise<Response> {
  return signedRequest({
    method: 'HEAD',
    host: process.env.MINIO_HOST ?? 'localhost',
    port: Number(process.env.MINIO_PORT ?? '19000'),
    bucket: process.env.MINIO_BUCKET ?? 'aria-media',
    key,
    accessKey: process.env.MINIO_ACCESS_KEY ?? 'minioadmin',
    secretKey: process.env.MINIO_SECRET_KEY ?? 'minioadmin',
  });
}

/** A minimal SigV4 signer for one header-only request, scoped to a single object. */
async function signedRequest(input: {
  method: string;
  host: string;
  port: number;
  bucket: string;
  key: string;
  accessKey: string;
  secretKey: string;
}): Promise<Response> {
  const region = process.env.MINIO_REGION ?? 'us-east-1';
  const service = 's3';
  const now = new Date();
  const amzDate = `${now
    .toISOString()
    .replace(/[:-]|\.\d{3}/g, '')
    .slice(0, 15)}Z`;
  const dateStamp = amzDate.slice(0, 8);

  const canonicalUri = `/${input.bucket}/${input.key}`
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
    .replace(/%2F/g, '/');
  const hostHeader = `${input.host}:${input.port}`;
  const payloadHash = createHash('sha256').update('').digest('hex');
  const canonicalHeaders = `host:${hostHeader}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    input.method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    createHash('sha256').update(canonicalRequest).digest('hex'),
  ].join('\n');

  const hmac = (key: Buffer | string, value: string) =>
    createHmac('sha256', key).update(value).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${input.secretKey}`, dateStamp), region), service),
    'aws4_request'
  );
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  return fetch(`http://${hostHeader}${canonicalUri}`, {
    method: input.method,
    headers: {
      host: hostHeader,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  });
}

/**
 * The layout's own height, measured in the SAME rendering mode the PDF is printed from.
 *
 * WHY THIS EXISTS: "how many pages should a document of this content produce" is answerable —
 * `contentHeight / usablePageHeight`, rounded up — and asserting the PDF's declared page count
 * against that derived number is a real check. Asserting it against a remembered constant ("a short
 * offer is one page") is not: it fails the day the template legitimately grows a paragraph, and it
 * says nothing when it passes.
 */
async function measurePrintLayout(
  html: string,
  executablePath: string
): Promise<{ scrollHeight: number; scrollWidth: number; expectedPages: number }> {
  const measured = await withPrintPage(html, executablePath, async (page) =>
    page.evaluate(() => ({
      scrollHeight: document.body.scrollHeight,
      scrollWidth: document.body.scrollWidth,
    }))
  );

  return {
    ...measured,
    expectedPages: Math.ceil(measured.scrollHeight / USABLE_PAGE_PX),
  };
}

/**
 * A page in print mode, for the two things this file needs from a browser: a MEASUREMENT and a
 * PICTURE.
 *
 * IT LAUNCHES ITS OWN BROWSER RATHER THAN REUSING THE RENDERER'S, on purpose. The renderer's
 * browser is configured for printing documents it must not trust (JavaScript off, every request
 * that is not a `data:` URI aborted); a screenshot needs a normal page load that may fetch the
 * inlined font. Sharing one browser would mean weakening the renderer's policy to take a picture.
 *
 * The viewport is A4 at 96 dpi, and `emulateMediaType('print')` is what makes the measurement and
 * the picture the SAME layout the PDF was printed from — the print stylesheet, not the screen one.
 */
/** The slice of Puppeteer's API these helpers use — declared locally, as the renderer does, so this
 *  file compiles on a checkout where `puppeteer` is not installed at all. */
interface PrintPage {
  setViewport(options: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
  }): Promise<void>;
  setContent(html: string, options: { waitUntil: 'load'; timeout: number }): Promise<void>;
  emulateMediaType(type: 'print'): Promise<void>;
  screenshot(options: {
    path?: string;
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number };
  }): Promise<Uint8Array>;
  evaluate<R>(work: () => R): Promise<R>;
  close(): Promise<void>;
}

interface PrintBrowser {
  newPage(): Promise<PrintPage>;
  close(): Promise<void>;
}

async function withPrintPage<T>(
  html: string,
  executablePath: string,
  work: (page: PrintPage) => Promise<T>
): Promise<T> {
  const puppeteer = (await import('puppeteer')) as unknown as {
    launch(options: Record<string, unknown>): Promise<PrintBrowser>;
  };
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    // The same sandbox decisions the renderer makes: this launch is container-shaped on any OS.
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });

  try {
    const page = await browser.newPage();
    // A4 at 96 dpi: 210 mm = 794 px, 297 mm = 1123 px.
    await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load', timeout: 60_000 });
    await page.emulateMediaType('print');
    return await work(page as unknown as PrintPage);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** The print layout, as PNGs: page one at A4's pixel size, then the whole document in one tall image
 *  so a human can see the tables, the totals row and the footer in a single view. */
async function printLayoutScreenshots(
  html: string,
  executablePath: string
): Promise<{ file: string; bytes: number; width: number; height: number }[]> {
  return withPrintPage(html, executablePath, async (page) => {
    const layout = await page.evaluate(() => ({
      scrollHeight: document.body.scrollHeight,
      scrollWidth: document.body.scrollWidth,
    }));

    const pageOne = save(
      'pro-forma-page-1.png',
      Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: 794, height: 1123 } }))
    );
    const everyPage = save(
      'pro-forma-all-pages.png',
      Buffer.from(await page.screenshot({ fullPage: true }))
    );

    return [
      { file: pageOne, bytes: readFileSync(pageOne).byteLength, width: 794, height: 1123 },
      {
        file: everyPage,
        bytes: readFileSync(everyPage).byteLength,
        width: layout.scrollWidth,
        height: layout.scrollHeight,
      },
    ];
  });
}
