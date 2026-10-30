/**
 * CSV output boundary — the ONE place a cell becomes CSV text (finding FL-3).
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * A downloaded CSV is opened in Excel / LibreOffice / Google Sheets, and those
 * products EVALUATE a cell whose first significant character is `=`, `+`, `-` or `@`
 * (the classic CSV/Lotus formula-injection vector). Most of the values in these
 * exports are written by people — a purchase document's cost center, a return's
 * reason, a supplier reference, a BOM title, a resolved actor name — so "it is only
 * text" is not something the FILE FORMAT guarantees on its own.
 *
 * The protection is applied once, here, at the output boundary, instead of being
 * re-implemented (or forgotten) at each writer:
 *
 *   1. `neutralizeCsvFormula` prefixes a single quote when the cell's first
 *      NON-whitespace, NON-control character is a formula marker. The prefix is what
 *      makes the spreadsheet store the whole cell as literal text. The stored value is
 *      otherwise untouched: nothing is truncated, rewritten or dropped.
 *   2. `csvCell` then quotes the field and doubles any embedded quote, so commas,
 *      newlines and Persian/Unicode text survive the round trip intact.
 *
 * Both steps are deliberately ORDERED this way: neutralise, then quote — a value that
 * begins with a marker inside a quoted field is still a formula to Excel.
 *
 * NUMBERS THAT LOOK LIKE MARKERS. `csvCell(-5)` yields `"'-5"`: the format cannot tell
 * a negative number from the beginning of a formula, so the conservative treatment
 * applies to both, and the digits (with their sign) are preserved verbatim for the
 * reader. This is the same trade-off the purchase-history export has shipped with.
 *
 * WHERE IT IS USED. The web app's four CSV writers: the purchase list, the purchase
 * history export, the BOM list and the BOM change list. The API generates no CSV at
 * all — its report exports are XLSX/DOCX produced server-side with typed OOXML string
 * cells — so this module is the boundary for every CSV the product produces.
 */
const FORMULA_MARKER = /^[\s\u0000-\u001f]*[=+\-@]/;

/** Prefixes a formula-looking cell with `'`; leaves ordinary text exactly as it was. */
export function neutralizeCsvFormula(value: string): string {
  return FORMULA_MARKER.test(value) ? `'${value}` : value;
}

/** One quoted, formula-safe CSV cell. `null`/`undefined` render as an empty cell. */
export function csvCell(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  return `"${neutralizeCsvFormula(text).replace(/"/g, '""')}"`;
}

/** One CSV row: every cell through `csvCell`, joined by commas. */
export function csvRow(cells: readonly (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(',');
}