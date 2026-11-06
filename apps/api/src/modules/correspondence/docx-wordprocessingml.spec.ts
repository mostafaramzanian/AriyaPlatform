/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE WORDprocessingML TEXT READER.
 *
 * WHAT THESE SPECS PROVE, AND WHY EACH PROOF IS SHAPED THE WAY IT IS. The reader's job is a PARTITION of everything a
 * document contains: some of it is the letter, and the rest is machinery, hidden content, or text that is only visible in
 * a view this phase does not index. A spec that asserted "the letter's text comes out" would pass while the partition
 * leaked, so every negative case here asserts the ABSENCE of a unique token that exists in exactly one place in the
 * fixture — and the positive cases assert the PRESENCE of a token from the same document, so an absence cannot be
 * explained by "the whole extraction failed".
 *
 * THE DECISIVE CASE IS THE LAST ONE IN THE DOCUMENT. A reader that walked only the first table, or that stopped one cell
 * early, or that dropped the final row, would satisfy every other assertion in this file. `LAST_TABLE_CELL` is in the
 * last cell of the last row of a NESTED table at the END of the body, and the spec asserts both that the token is
 * present and that it is in the final line of the extracted text.
 */
import {
  DOCX_SENTINELS,
  ZERO_WIDTH_NON_JOINER,
  buildCanonicalBody,
  buildCanonicalDocx,
  expectedCanonicalText,
  wmlCell,
  wmlDeletedRun,
  wmlHiddenRun,
  wmlParagraph,
  wmlRawCell,
  wmlRow,
  wmlRun,
  wmlTable,
  wmlTextParagraph,
} from '../../../test/docx-fixtures';
import { readDocxPackage, standardDocxPackageLimits } from './docx-ooxml-package';
import { extractWordprocessingmlText, standardDocxTextLimits } from './docx-wordprocessingml';

/** Extracts the main document part from a package, asserting on the way that the package read succeeded. */
function documentBytesOf(packageBytes: Buffer): Buffer {
  const read = readDocxPackage(packageBytes, standardDocxPackageLimits());

  if (!read.ok) throw new Error(`the fixture package did not read: ${read.failure}`);

  return read.contents.documentXml;
}

/** Extracts the text of a body, through the real package reader, at the standard bounds. */
function textOfBody(body: string): string {
  const result = extractWordprocessingmlText(
    documentBytesOf(buildCanonicalDocx({ body })),
    standardDocxTextLimits()
  );

  if (!result.ok) throw new Error(`extraction refused: ${result.failure}`);

  return result.document.text;
}

/** The refusal a body produces, asserting that it does produce one. */
function failureOfBody(body: string, limits = standardDocxTextLimits()): string {
  const result = extractWordprocessingmlText(documentBytesOf(buildCanonicalDocx({ body })), limits);

  if (result.ok)
    throw new Error(`extraction succeeded where it should not: ${result.document.text}`);

  return result.failure;
}

/**
 * The refusal produced by an ARBITRARY `word/document.xml` part.
 *
 * A DTD has to be fed to the reader directly: the package reader would reject it first, and the point of the case is that
 * the TEXT reader refuses it too — the same policy, in the same engine, on the part it is given.
 */
function failureOfBodyFromXml(documentXml: string): string {
  const result = extractWordprocessingmlText(
    Buffer.from(documentXml, 'utf8'),
    standardDocxTextLimits()
  );

  if (result.ok)
    throw new Error(`extraction succeeded where it should not: ${result.document.text}`);

  return result.failure;
}

const CANONICAL = standardDocxTextLimits();

describe('extractWordprocessingmlText', () => {
  describe('the canonical document', () => {
    it('produces exactly the visible text, in document order', () => {
      const document = extractWordprocessingmlText(
        documentBytesOf(buildCanonicalDocx()),
        CANONICAL
      );

      expect(document.ok).toBe(true);
      if (!document.ok) return;

      expect(document.document.text).toBe(expectedCanonicalText());
    });

    it('finds the phrase in the LAST cell of the LAST table', () => {
      const document = extractWordprocessingmlText(
        documentBytesOf(buildCanonicalDocx()),
        CANONICAL
      );

      expect(document.ok).toBe(true);
      if (!document.ok) return;

      const lines = document.document.text.split('\n');

      expect(lines.at(-1)).toContain(DOCX_SENTINELS.LAST_TABLE_CELL);
      expect(document.document.text.match(/AxiomLastCellTarget7731/g)).toHaveLength(1);
    });

    it('counts the structure it walked without revealing it', () => {
      const document = extractWordprocessingmlText(
        documentBytesOf(buildCanonicalDocx()),
        CANONICAL
      );

      expect(document.ok).toBe(true);
      if (!document.ok) return;

      // Three tables: the first one, the outer table of the second, and the nested table inside one of its cells.
      expect(document.document.tableCount).toBe(3);
      // Cells: 2 + 2 in the first table, 2 + 1 in the outer second table, 2 + 2 in the nested one.
      expect(document.document.tableCellCount).toBe(11);
      // Sixteen paragraphs produce text: six outside the tables and ten inside their cells. The count is a count of
      // PARAGRAPHS, not of lines, which is why it exceeds the ten lines of `expectedCanonicalText`.
      expect(document.document.paragraphCount).toBe(16);
      expect(document.document.textChars).toBeGreaterThan(0);
      expect(document.document.textChars).toBeLessThanOrEqual(document.document.text.length);
    });

    it.each([
      ['a hidden run', DOCX_SENTINELS.HIDDEN_RUN],
      ['a whole hidden paragraph', DOCX_SENTINELS.HIDDEN_PARAGRAPH],
      ['a tracked deletion', DOCX_SENTINELS.DELETED_REVISION],
      ['a field instruction', DOCX_SENTINELS.FIELD_INSTRUCTION],
      ['a hyperlink target', DOCX_SENTINELS.HYPERLINK_TARGET],
      ['a header', DOCX_SENTINELS.HEADER],
      ['a footnote', DOCX_SENTINELS.FOOTNOTE],
      ['a text box', DOCX_SENTINELS.TEXT_BOX],
      ['an embedded object', DOCX_SENTINELS.EMBEDDED],
    ])('never reads %s', (_label, token) => {
      expect(textOfBody(buildCanonicalBody())).not.toContain(token);
    });

    it.each([
      ['the opening paragraph', DOCX_SENTINELS.BODY],
      ['a first-table cell', DOCX_SENTINELS.FIRST_TABLE_CELL],
      ['a paragraph between the tables', DOCX_SENTINELS.MIDDLE_PARAGRAPH],
      ['a hyperlink display text', DOCX_SENTINELS.HYPERLINK_DISPLAY],
    ])('reads %s', (_label, token) => {
      expect(textOfBody(buildCanonicalBody())).toContain(token);
    });

    it('keeps a ZWNJ, because it is a character the letter contains', () => {
      const text = textOfBody(buildCanonicalBody());

      expect(text).toContain(DOCX_SENTINELS.ZWNJ_PHRASE);
      expect(text).toContain(`می${ZERO_WIDTH_NON_JOINER}خواهم`);
    });

    it('is deterministic: the same bytes produce the same text', () => {
      expect(textOfBody(buildCanonicalBody())).toBe(textOfBody(buildCanonicalBody()));
    });
  });
});

describe('the layout contract', () => {
  it('joins a row of two cells with ` | `, never by concatenation', () => {
    const body = wmlTable([wmlRow([wmlCell('Cell A'), wmlCell('Cell B')])]);

    expect(textOfBody(body)).toBe('Cell A | Cell B');
  });

  it('joins several paragraphs of one cell with a space, keeping the row on one line', () => {
    const body = wmlTable([
      wmlRow([wmlRawCell(wmlTextParagraph('first') + wmlTextParagraph('second')), wmlCell('next')]),
    ]);

    expect(textOfBody(body)).toBe('first second | next');
  });

  it('flattens a nested table into its cell, in place', () => {
    const inner = wmlTable([wmlRow([wmlCell('inner one'), wmlCell('inner two')])]);
    const body = wmlTable([wmlRow([wmlCell('outer'), wmlRawCell(inner)])]);

    expect(textOfBody(body)).toBe('outer | inner one | inner two');
  });

  it('separates paragraphs with a newline and drops empty ones', () => {
    const body =
      wmlTextParagraph('') + wmlParagraph('') + wmlTextParagraph('one') + wmlTextParagraph('two');

    expect(textOfBody(body)).toBe('one\ntwo');
  });

  it('renders a tab as one space and a break as a newline', () => {
    const body =
      '<w:p><w:r><w:t>before</w:t><w:tab/><w:t>after</w:t><w:br/><w:t>next</w:t></w:r></w:p>';

    expect(textOfBody(body)).toBe('before after\nnext');
  });

  it('does NOT turn a TAB STOP DEFINITION into a space', () => {
    const body =
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' +
      `${wmlRun('after the tab stop')}</w:p>`;

    expect(textOfBody(body)).toBe('after the tab stop');
  });

  it('keeps text inside a tracked insertion and a moved-to block', () => {
    const body =
      '<w:p><w:ins w:id="2" w:author="fixture"><w:r><w:t>inserted</w:t></w:r></w:ins>' +
      '<w:moveTo w:id="3" w:author="fixture"><w:r><w:t>moved here</w:t></w:r></w:moveTo></w:p>';

    expect(textOfBody(body)).toBe('insertedmoved here');
  });

  it('drops a tracked move-away and an AlternateContent fallback', () => {
    const body =
      '<w:p><w:moveFrom w:id="4" w:author="fixture"><w:r><w:t>moved away</w:t></w:r></w:moveFrom>' +
      '<w:r><w:t>kept</w:t></w:r></w:p>' +
      '<w:p><mc:AlternateContent><mc:Fallback><w:r><w:t>fallback text</w:t></w:r></mc:Fallback>' +
      '</mc:AlternateContent></w:p>';

    expect(textOfBody(body)).toBe('kept');
  });

  it('treats `w:vanish w:val="false"` as VISIBLE, because that is what it means', () => {
    const body = '<w:p><w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>shown</w:t></w:r></w:p>';

    expect(textOfBody(body)).toBe('shown');
  });

  it('keeps a visible run that follows a hidden one in the same paragraph', () => {
    const body = `<w:p>${wmlHiddenRun('hidden')}${wmlRun('shown')}</w:p>`;

    expect(textOfBody(body)).toBe('shown');
  });
});

describe('refusals', () => {
  it('reports docx_no_text when every paragraph is hidden', () => {
    expect(failureOfBody(wmlParagraph(wmlHiddenRun('hidden')))).toBe('docx_no_text');
  });

  it('reports docx_no_text when every paragraph is a deletion', () => {
    expect(failureOfBody(wmlParagraph(wmlDeletedRun('deleted')))).toBe('docx_no_text');
  });

  it('refuses a document whose text crosses the character ceiling', () => {
    const body = wmlTextParagraph('a'.repeat(50)) + wmlTextParagraph('b'.repeat(50));

    expect(failureOfBody(body, standardDocxTextLimits({ maxTextChars: 60 }))).toBe(
      'docx_limit_exceeded'
    );
  });

  it('refuses a document whose element count crosses the ceiling', () => {
    expect(
      failureOfBody(buildCanonicalBody(), standardDocxTextLimits({ maxXmlElements: 10 }))
    ).toBe('docx_limit_exceeded');
  });

  it('refuses a part that carries a DTD, rather than expanding anything', () => {
    const attack =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]>' +
      '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&lol;</w:t></w:r></w:p></w:body></w:document>';

    expect(failureOfBodyFromXml(attack)).toBe('docx_xml_invalid');
  });

  it('refuses a CDATA section instead of silently dropping the text inside it', () => {
    const body = '<w:p><w:r><w:t><![CDATA[visible but unreadable]]></w:t></w:r></w:p>';

    expect(failureOfBody(body)).toBe('docx_unsupported_feature');
  });

  it('refuses a UTF-16 part, because every part of a standard DOCX is UTF-8', () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('<w:document><w:body/></w:document>', 'utf16le'),
    ]);

    const result = extractWordprocessingmlText(utf16, standardDocxTextLimits());

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.failure).toBe('docx_unsupported_feature');
  });

  it('refuses unbalanced markup rather than guessing', () => {
    expect(failureOfBody('<w:p><w:r><w:t>unclosed</w:r></w:p>')).toBe('docx_xml_invalid');
  });
});
