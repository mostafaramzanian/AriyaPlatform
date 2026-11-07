import { csvCell, csvRow, neutralizeCsvFormula } from '../csv';

/**
 * FL-3 — the CSV output boundary. These are the payloads that decide whether a
 * downloaded report is data or an executed formula in the operator's spreadsheet.
 */
describe('neutralizeCsvFormula — a spreadsheet must never evaluate a data cell', () => {
  it.each([
    ['=1+1', "'=1+1"],
    ['+1', "'+1"],
    ['-1', "'-1"],
    ['@SUM(A1:A9)', "'@SUM(A1:A9)"],
    // The classic exfiltration payload, in both of its shapes.
    [`=cmd|'/C calc'!A0`, `'=cmd|'/C calc'!A0`],
    ['=HYPERLINK("http://evil.example","click")', `'=HYPERLINK("http://evil.example","click")`],
    // A marker and nothing else still begins a formula.
    ['+ ', "'+ "],
  ])('prefixes %p', (input, expected) => {
    expect(neutralizeCsvFormula(input)).toBe(expected);
  });

  it.each([
    ['=1+1', "'=1+1"], // a leading space
    ['\t+1', "'\t+1"], // a tab
    ['\r@x', "'\r@x"], // CR
    ['\u0000=x', "'\u0000=x"], // NUL
    ['\u001f-x', "'\u001f-x"], // the last C0 control
    ['\u00a0=x', "'\u00a0=x"], // NBSP
    ['\u3000=x', "'\u3000=x"], // ideographic space
    ['\ufeff=x', "'\ufeff=x"], // BOM
  ])('sees through a %p prefix', (input, expected) => {
    expect(neutralizeCsvFormula(input)).toBe(expected);
  });

  it.each([
    ['عادی', 'ordinary Persian text'],
    ['SUP-2026-0001', 'a supplier reference'],
    ['مرکز هزینه برنامه‌ریزی', 'a cost center'],
    ['a=b', 'an equals sign that is not first'],
    ['۱۲۳۴', 'Persian digits'],
    ['- ', 'this one DOES begin with a marker — asserted in the table above'],
  ])('leaves %p untouched (%s)', (input, label) => {
    if (label.endsWith('above')) {
      expect(neutralizeCsvFormula(input)).toBe(`'${input}`);
      return;
    }
    expect(neutralizeCsvFormula(input)).toBe(input);
  });
});

describe('csvCell — quoting that survives delimiters, quotes and Unicode', () => {
  it('quotes every cell, so a comma inside a value cannot create a column', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
  });

  it('doubles an embedded quote rather than letting it close the field', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    // A value that itself BEGINS with a literal quote cannot start a formula either:
    // the doubled quote makes the spreadsheet read the cell as text, leading `"` and
    // all — which is why this case needs no `'` prefix, and why the assertion records
    // the exact bytes rather than "looks safe".
    expect(csvCell('"=1+1"')).toBe('"""=1+1"""');
  });

  it('neutralises BEFORE quoting — the marker is still the first character Excel sees', () => {
    expect(csvCell('=cmd')).toBe(`"'=cmd"`);
  });

  it('preserves Persian text and its digits exactly', () => {
    expect(csvCell('عودت کالای آسیب دیده')).toBe('"عودت کالای آسیب دیده"');
    expect(csvCell('۱۲۳۴')).toBe('"۱۲۳۴"');
  });

  it('renders null/undefined as an empty cell and keeps numbers readable', () => {
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(0)).toBe('"0"');
    // A negative number cannot be told apart from a formula start, so it is
    // neutralised too — the digits and the sign survive verbatim.
    expect(csvCell(-20)).toBe(`"'-20"`);
  });
});

describe('csvRow — one row, one boundary', () => {
  it('joins cells with commas and applies the same protection to each', () => {
    expect(csvRow(['doc-1', 'CASH', '=1+1', 30, null])).toBe('"doc-1","CASH","\'=1+1","30",""');
  });
});