/**
 * PHASE 8.4 §7: the PDF renderer as a PORT, and the only thing the service knows about rendering.
 *
 * WHY A PORT AND NOT A PUPPETEER CALL IN THE SERVICE. Two reasons, and neither is architectural
 * taste:
 *
 *   1. THE SERVICE MUST BE TESTABLE WITHOUT A BROWSER. Every security property of this phase —
 *      "an unauthorized caller cannot download the artifact", "a retry does not create a second
 *      issued document", "storage failure leaves no half-issued document" — is a property of the
 *      SERVICE. If the service imported Puppeteer directly, every one of those tests would need a
 *      Chromium process, and the tests that actually guard the money would be the slowest and least
 *      run. A fake renderer returns a fixed buffer and the service's properties are asserted
 *      directly.
 *
 *   2. THE RENDERER IS THE PART MOST LIKELY TO MOVE. §7 asks for the smallest reliable deployment
 *      design and leaves open a dedicated rendering process if the browser does not fit the API
 *      image. That decision is reversible only if nothing but the module's provider list names the
 *      implementation — which is what this port buys.
 *
 * WHAT THE PORT DELIBERATELY DOES NOT EXPOSE: no URL, no template path, no browser options, no
 * `waitForNetworkIdle`. A caller hands over HTML it built from a document view and gets bytes back.
 * Everything else about how those bytes are produced is the implementation's business, so a caller
 * cannot ask the renderer to fetch a URL or to run a script.
 */

/** The Nest injection token. One implementation per process, chosen by the module. */
export const PDF_RENDERER = 'PDF_RENDERER';

export interface PdfRenderRequest {
  /** The complete HTML document. Built by `commercial-document.pdf.ts` from a `DocumentView`. */
  html: string;
  /**
   * The page footer, as a fragment, printed on EVERY page.
   *
   * IT IS BUILT BY THE TEMPLATE, NOT BY THE RENDERER, because its text belongs to the document
   * ("صفحه ۱ از ۳" and the document number) and the renderer is not allowed to know what a document
   * number is. The renderer's half of the contract is the two class names Chrome substitutes:
   * `pageNumber` and `totalPages`.
   */
  footerHtml: string;
  /**
   * Where the Persian font lives, or `null` when none was found.
   *
   * IT IS A PATH AND NOT A URL, ON PURPOSE. The implementation inlines the file as a `data:` URI, so
   * the rendering browser never fetches anything — not the file, not a CDN, not a font service. A
   * `null` here is a REFUSAL and not a degradation: see `PDF_FONT_NOT_CONFIGURED`.
   */
  fontWoff2Path: string | null;
}

export interface PdfRenderer {
  /** The implementation's own version, recorded on every artifact it produces. */
  readonly version: string;
  /**
   * Renders the document and returns the PDF bytes.
   *
   * THE IMPLEMENTATION MUST THROW `CommercialDocumentError` — `PDF_FONT_NOT_CONFIGURED`,
   * `PDF_RENDERER_UNAVAILABLE` or `PDF_RENDER_FAILED` — rather than returning an empty buffer or a
   * partially rendered page. A caller that received bytes has received a document it can hash.
   */
  render(request: PdfRenderRequest): Promise<Buffer>;
}
