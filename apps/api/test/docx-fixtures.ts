/**
 * TEST-ONLY: DETERMINISTIC DOCX FIXTURES, WRITTEN BYTE BY BYTE SO THAT NOTHING OUTSIDE THIS REPOSITORY IS NEEDED TO
 * PRODUCE THEM — and so that a package can be built to be WRONG in exactly one way.
 *
 * WHY A PACKAGE WRITER LIVES IN THE TEST TREE. The phase under test opens other people's packages and refuses what it
 * cannot read safely, so its specs need packages with KNOWN properties: a document whose last table's last cell holds
 * an exact phrase, a package that declares a macro-enabled content type, an entry named `../escape.txt`, two entries
 * whose names differ only by case, an entry whose declared size is a lie. `pdf-fixtures.ts` already states the rule this
 * file follows: a committed binary blob is unreadable in review, unexplainable in a failure message and impossible to
 * vary per test, and a library-written fixture silently changes shape when the library's version changes.
 *
 * WHY NOT THE `docx` WRITER. It emits a well-formed, minimal, macro-free package and can produce none of the hostile
 * shapes that are most of what this phase's reader exists to refuse. A fixture set that could only express valid input
 * would test the happy path and leave every refusal to a hand-edited binary.
 *
 * EVERY FIXTURE IS DETERMINISTIC. Fixed timestamps, fixed order, no compression options beyond raw deflate with default
 * settings, so the same call produces the same bytes on every machine and every run.
 */
import { deflateRawSync } from 'node:zlib';

/**
 * THE CRC-32 TABLE, built once.
 *
 * A ZIP entry's CRC is checked by the reader against the bytes it inflated, so a fixture with a wrong CRC would fail for
 * a reason that has nothing to do with the test. The polynomial is the standard one (reflected `0xEDB88320`), which is
 * what every ZIP producer uses.
 */
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;

    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    table[index] = value >>> 0;
  }

  return table;
})();

/** The CRC-32 of a buffer, as ZIP writes it. */
export function crc32(data: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** One part of a package: an OPC part name and its bytes, exactly as they will be stored. */
export interface DocxPackagePart {
  /** The name as OPC writes it: forward slashes, no leading slash, e.g. `word/document.xml`. */
  readonly name: string;
  readonly data: Buffer;
}

/** Options a spec uses to make ONE thing wrong with an otherwise valid package. */
export interface DocxZipOptions {
  /** Deflate the entries instead of storing them. On by default, because that is what a producer does. */
  readonly deflate?: boolean;
  /** Entry names that are written verbatim, overriding parts with the same name. Used for hostile names. */
  readonly hostileNames?: readonly string[];
}

/** Writes one local file header, which the reader cross-checks against the central directory. */
function writeLocalHeader(
  name: Buffer,
  method: number,
  crc: number,
  compressedSize: number,
  uncompressedSize: number
): Buffer {
  const header = Buffer.alloc(30);

  header.writeUInt32LE(0x04034b50, 0); // signature
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(0, 10); // modification time: fixed, so fixtures are byte-stable
  header.writeUInt16LE(0x0021, 12); // modification date: 1980-01-01, the ZIP epoch
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(uncompressedSize, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28); // extra field length

  return Buffer.concat([header, name]);
}

/** Writes one central-directory entry. */
function writeCentralEntry(
  name: Buffer,
  method: number,
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  localHeaderOffset: number
): Buffer {
  const entry = Buffer.alloc(46);

  entry.writeUInt32LE(0x02014b50, 0); // signature
  entry.writeUInt16LE(20, 4); // version made by
  entry.writeUInt16LE(20, 6); // version needed
  entry.writeUInt16LE(0, 8); // flags
  entry.writeUInt16LE(method, 10);
  entry.writeUInt16LE(0, 12);
  entry.writeUInt16LE(0x0021, 14);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(compressedSize, 20);
  entry.writeUInt32LE(uncompressedSize, 24);
  entry.writeUInt16LE(name.length, 28);
  entry.writeUInt16LE(0, 30); // extra length
  entry.writeUInt16LE(0, 32); // comment length
  entry.writeUInt16LE(0, 34); // disk number start
  entry.writeUInt16LE(0, 36); // internal attributes
  entry.writeUInt32LE(0, 38); // external attributes
  entry.writeUInt32LE(localHeaderOffset, 42);

  return Buffer.concat([entry, name]);
}

/**
 * Builds a ZIP container from named parts, in the order given.
 *
 * THE ORDER IS THE CALLER'S, deliberately: a fixture that needs two entries with the same name (a duplicate-part refusal)
 * or two names differing only by case cannot be expressed by an object literal, and this writer must not silently
 * de-duplicate the very thing a spec is testing.
 */
export function buildZip(
  entries: readonly DocxPackagePart[],
  options: DocxZipOptions = {}
): Buffer {
  const deflate = options.deflate ?? true;
  const names = [...entries.map((entry) => entry.name), ...(options.hostileNames ?? [])];

  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  names.forEach((name) => {
    const source =
      entries.find((entry) => entry.name === name)?.data ??
      // A hostile name is a name only: its content is irrelevant, and giving it a real body would make a spec that reads
      // it look like it succeeded.
      Buffer.alloc(0);

    const nameBytes = Buffer.from(name, 'utf8');
    const stored = deflate ? deflateRawSync(source) : source;
    const method = deflate ? 8 : 0;
    const body = deflate ? stored : source;
    const crc = crc32(source);

    const local = writeLocalHeader(nameBytes, method, crc, body.length, source.length);

    localChunks.push(local, body);
    centralChunks.push(
      writeCentralEntry(nameBytes, method, crc, body.length, source.length, offset)
    );

    offset += local.length + body.length;
  });

  const centralDirectory = Buffer.concat(centralChunks);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4); // this disk
  end.writeUInt16LE(0, 6); // disk with the directory
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localChunks, centralDirectory, end]);
}

/* ---------------------------------------------------------------------------------------------------------
 * THE WORD DOCUMENT ITSELF
 * ------------------------------------------------------------------------------------------------------ */

/**
 * THE TOKENS A SPEC SEARCHES FOR, AND WHY EACH ONE IS A SINGLE IMPROBABLE WORD.
 *
 * A test that looks for "the sentence" cannot tell a quotation from an accident. Each sentinel below appears in EXACTLY
 * one place in the fixture, so "this token is findable" and "this token is not" are statements about one location, and a
 * failure names the location rather than a paragraph. The Latin tokens are deliberate as well: the Search pipeline's
 * normalizer keeps them intact, so a lexical query for one of them is a query for that exact location.
 */
export const DOCX_SENTINELS = {
  /** A visible body paragraph. The positive control: if this is not findable, nothing is. */
  BODY: 'VazirmatnLetterOpening3341',
  /** A visible table cell in the FIRST row of the FIRST table. */
  FIRST_TABLE_CELL: 'KarimanFirstRowCell5512',
  /** THE DECISIVE ONE: a visible cell that is the LAST CELL of the LAST ROW of the LAST TABLE in the document. */
  LAST_TABLE_CELL: 'AxiomLastCellTarget7731',
  /** A visible table cell that sits between the two tables, so the last table is not also the only one. */
  MIDDLE_PARAGRAPH: 'MiyanePeyvastParagraph8802',
  /** Text a reader never sees: a run whose `w:rPr` carries `w:vanish`. */
  HIDDEN_RUN: 'ZahirNahiddenRun4417',
  /** Text a reader never sees: a whole hidden paragraph (hidden run AND hidden paragraph mark). */
  HIDDEN_PARAGRAPH: 'ZahirNaparagraph6620',
  /** Text a reader never sees: a tracked deletion (`w:del`). */
  DELETED_REVISION: 'HadfShodeDeleted9022',
  /** Text a reader never sees: a comment body, which lives in `word/comments.xml`. */
  COMMENT: 'NazareCommentToken3345',
  /** Text a reader never sees: a field INSTRUCTION (`w:instrText`). */
  FIELD_INSTRUCTION: 'MERGEFIELDInternalOnly7788',
  /** Text a reader never sees: a hyperlink's TARGET, which is an attribute of the relationship, not content. */
  HYPERLINK_TARGET: 'hidden-link-target-9988',
  /** Text a reader never sees: a header part. */
  HEADER: 'SarSafheHeader6612',
  /** Text a reader never sees: a footnote part. */
  FOOTNOTE: 'PayanNeviseFootnote4490',
  /** Text a reader never sees: a text box inside a drawing. */
  TEXT_BOX: 'JabeMatniTextBox2201',
  /** Text a reader never sees: an embedded object part. */
  EMBEDDED: 'ZamimeObjectEmbedded5560',
  /** The hyperlink's DISPLAY text, which IS visible and therefore IS findable. */
  HYPERLINK_DISPLAY: 'PeyvandLinkDisplay1170',
  /** A Persian phrase carrying a ZERO-WIDTH NON-JOINER, used to prove the character survives extraction. */
  ZWNJ_PHRASE: 'می\u200cخواهم',
} as const;

/** The ZWNJ itself, named so a spec does not have to spell an invisible character. */
export const ZERO_WIDTH_NON_JOINER = '\u200c';

/** Escapes the five characters XML reserves. A fixture that wrote raw `&` would produce a part the parser refuses. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** One run of visible text. */
export function wmlRun(text: string): string {
  return `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

/** One run of text with `w:vanish` in its own `w:rPr`: hidden in every normal view. */
export function wmlHiddenRun(text: string): string {
  return `<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

/** One run carrying a tracked DELETION: present in the package, absent from the document a reader sees. */
export function wmlDeletedRun(text: string): string {
  return `<w:del w:id="1" w:author="fixture" w:date="2024-01-01T00:00:00Z"><w:r><w:delText xml:space="preserve">${escapeXml(text)}</w:delText></w:r></w:del>`;
}

/** One run carrying a field INSTRUCTION: machine state, never prose. */
export function wmlFieldInstruction(text: string): string {
  return `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escapeXml(text)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>۱</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
}

/** A visible paragraph whose paragraph MARK is hidden, which is how a producer writes a wholly hidden paragraph. */
export function wmlHiddenParagraph(text: string): string {
  return `<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>${wmlHiddenRun(text)}</w:p>`;
}

/** A paragraph of visible text. */
export function wmlParagraph(inner: string): string {
  return `<w:p>${inner}</w:p>`;
}

/** A paragraph whose text is one visible run. */
export function wmlTextParagraph(text: string): string {
  return wmlParagraph(wmlRun(text));
}

/** A tracking comment anchored in the body. Its BODY lives in `word/comments.xml`, which this phase never opens. */
export function wmlCommentedParagraph(text: string): string {
  return `<w:p><w:commentRangeStart w:id="0"/>${wmlRun(text)}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`;
}

/** A hyperlink whose DISPLAY text is visible while its target exists only in the relationships part. */
export function wmlHyperlink(displayText: string, relationshipId: string): string {
  return `<w:p><w:hyperlink r:id="${relationshipId}">${wmlRun(displayText)}</w:hyperlink></w:p>`;
}

/** A drawing containing a text box. The text box IS visible to a reader and is a DECLARED LIMITATION of this phase. */
export function wmlTextBox(text: string): string {
  return (
    '<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><wps:wsp><wps:txbx>' +
    `<w:txbxContent>${wmlTextParagraph(text)}</w:txbxContent>` +
    '</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
  );
}

/** A table cell holding one visible paragraph of text. */
export function wmlCell(text: string): string {
  return `<w:tc>${wmlTextParagraph(text)}</w:tc>`;
}

/** A table cell holding raw block content (nested tables, several paragraphs), for the nesting case. */
export function wmlRawCell(blockXml: string): string {
  return `<w:tc>${blockXml}</w:tc>`;
}

/** A table row from already-rendered cells. */
export function wmlRow(cells: readonly string[]): string {
  return `<w:tr>${cells.join('')}</w:tr>`;
}

/** A table from already-rendered rows. */
export function wmlTable(rows: readonly string[]): string {
  return `<w:tbl>${rows.join('')}</w:tbl>`;
}

/**
 * THE CANONICAL FIXTURE DOCUMENT.
 *
 * ONE DOCUMENT, EVERY PROPERTY THE PHASE CLAIMS, IN A FIXED ORDER — visible prose, a hyperlink whose display text is
 * visible, a first table, a paragraph between tables, and a SECOND, NESTED table whose LAST CELL OF ITS LAST ROW holds
 * `DOCX_SENTINELS.LAST_TABLE_CELL`. Around them sit the shapes the phase must not read: a hidden run, a hidden
 * paragraph, a tracked deletion, a comment anchor, a field instruction, and a text box — plus, in the package itself, a
 * header part, a footnote part, an embedded object and a relationship whose target is a URL.
 *
 * WHY EVERY NEGATIVE IS IN THE SAME DOCUMENT RATHER THAN IN ITS OWN FIXTURE. Because the risk being tested is not "can
 * the reader refuse this shape", it is "does the reader accidentally read this shape while reading a normal document".
 * A separate fixture would let a bug hide in the interaction, which is exactly where it would live.
 */
export function buildCanonicalBody(): string {
  const firstTable = wmlTable([
    wmlRow([wmlCell(DOCX_SENTINELS.FIRST_TABLE_CELL), wmlCell('1100')]),
    wmlRow([wmlCell('دوم'), wmlCell('2200')]),
  ]);

  const nestedTable = wmlTable([
    wmlRow([wmlCell('بیرونی'), wmlCell('بیرونی دو')]),
    wmlRow([
      wmlRawCell(
        wmlTable([
          wmlRow([wmlCell('درونی یک'), wmlCell('درونی دو')]),
          wmlRow([wmlCell('درونی سه'), wmlCell(DOCX_SENTINELS.LAST_TABLE_CELL)]),
        ])
      ),
    ]),
  ]);

  return [
    wmlTextParagraph(DOCX_SENTINELS.BODY),
    wmlTextParagraph(`${DOCX_SENTINELS.ZWNJ_PHRASE} و می\u200cخواهم`),
    wmlHyperlink(DOCX_SENTINELS.HYPERLINK_DISPLAY, 'rIdLink1'),
    wmlParagraph(wmlHiddenRun(DOCX_SENTINELS.HIDDEN_RUN)),
    wmlHiddenParagraph(DOCX_SENTINELS.HIDDEN_PARAGRAPH),
    wmlParagraph(wmlDeletedRun(DOCX_SENTINELS.DELETED_REVISION)),
    wmlCommentedParagraph('متن دارای نظر'),
    wmlParagraph(wmlFieldInstruction(DOCX_SENTINELS.FIELD_INSTRUCTION)),
    wmlTextBox(DOCX_SENTINELS.TEXT_BOX),
    firstTable,
    wmlTextParagraph(DOCX_SENTINELS.MIDDLE_PARAGRAPH),
    nestedTable,
  ].join('');
}

/**
 * A `word/document.xml` part around a body.
 *
 * THE NAMESPACE DECLARATIONS ARE ALL PRESENT because a real part declares them, and the reader parses names verbatim
 * (`xmlns: false`), so a fixture that omitted them would still parse but would not resemble a producer's output.
 */
export function buildDocumentXml(body: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document ' +
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"' +
    '>' +
    `<w:body>${body}<w:sectPr/></w:body>` +
    '</w:document>'
  );
}

/* ---------------------------------------------------------------------------------------------------------
 * THE PACKAGE AROUND IT
 * ------------------------------------------------------------------------------------------------------ */

/** The content type a valid Word main document declares. */
const MAIN_DOCUMENT_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

/** The `officeDocument` relationship type. */
const OFFICE_DOCUMENT_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** A URL relationship type, used for the hyperlink whose target must never be read. */
const HYPERLINK_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';

/** Options a spec uses to build a package that is wrong in exactly one way. */
export interface DocxPackageOptions {
  /** The document body. Defaults to the canonical fixture. */
  readonly body?: string;
  /** The main document part's NAME. Defaults to `word/document.xml`; a spec may move it to prove the relationship
   * resolution rather than a hard-coded path. */
  readonly documentPartName?: string;
  /** Extra parts, written after the ones the phase reads: a header, a footnote part, an embedded object. */
  readonly extraParts?: readonly DocxPackagePart[];
  /** Replace the whole content-type map, for the macro-enabled and missing-type cases. */
  readonly contentTypesXml?: string;
  /** Replace the whole package relationships part. */
  readonly packageRelationshipsXml?: string;
  /** Replace the document part's BYTES, for a part that is not valid UTF-8, or not well-formed XML at all. */
  readonly documentPartBytes?: Buffer;
  /** Deflate the entries. On by default. */
  readonly deflate?: boolean;
}

/** The content-type map a valid package declares. */
export function buildContentTypesXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/word/document.xml" ContentType="${MAIN_DOCUMENT_CONTENT_TYPE}"/>` +
    '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
    '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
    '</Types>'
  );
}

/** The package relationships a valid package declares. */
export function buildPackageRelationshipsXml(target = 'word/document.xml'): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${OFFICE_DOCUMENT_RELATIONSHIP}" Target="${target}"/>` +
    '</Relationships>'
  );
}

/** The document-level relationships, which the phase NEVER opens — including the hyperlink whose target is a URL. */
function buildDocumentRelationshipsXml(): string {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rIdLink1" Type="${HYPERLINK_RELATIONSHIP}" ` +
    `Target="https://example.invalid/${DOCX_SENTINELS.HYPERLINK_TARGET}" TargetMode="External"/>` +
    '</Relationships>'
  );
}

/**
 * THE PARTS OF THE CANONICAL PACKAGE, in a fixed order.
 *
 * The header, the footnote part and the embedded object are REAL PARTS WITH REAL TEXT, not comments claiming they exist:
 * if this reader ever followed a relationship or opened a fourth part, these are what would leak into the index.
 */
export function buildCanonicalParts(options: DocxPackageOptions = {}): DocxPackagePart[] {
  const body = options.body ?? buildCanonicalBody();
  const documentPartName = options.documentPartName ?? 'word/document.xml';

  const contentTypes =
    options.contentTypesXml ??
    // THE `Override` FOR A MOVED DOCUMENT PART WOULD BE WRONG, so a spec that moves the part supplies its own map.
    buildContentTypesXml().replace(
      '<Override PartName="/word/document.xml"',
      `<Override PartName="/${documentPartName}"`
    );

  return [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    {
      name: '_rels/.rels',
      data: Buffer.from(
        options.packageRelationshipsXml ?? buildPackageRelationshipsXml(documentPartName),
        'utf8'
      ),
    },
    {
      name: documentPartName,
      data: options.documentPartBytes ?? Buffer.from(buildDocumentXml(body), 'utf8'),
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: Buffer.from(buildDocumentRelationshipsXml(), 'utf8'),
    },
    {
      name: 'word/header1.xml',
      data: Buffer.from(buildDocumentXml(wmlTextParagraph(DOCX_SENTINELS.HEADER)), 'utf8'),
    },
    {
      name: 'word/footnotes.xml',
      data: Buffer.from(buildDocumentXml(wmlTextParagraph(DOCX_SENTINELS.FOOTNOTE)), 'utf8'),
    },
    {
      name: 'word/embeddings/oleObject1.bin',
      data: Buffer.from(DOCX_SENTINELS.EMBEDDED, 'utf8'),
    },
    ...(options.extraParts ?? []),
  ];
}

/** The canonical package, as bytes. */
export function buildCanonicalDocx(options: DocxPackageOptions = {}): Buffer {
  return buildZip(buildCanonicalParts(options), { deflate: options.deflate ?? true });
}

/**
 * A deterministic DOCX whose last table's last cell holds `DOCX_SENTINELS.LAST_TABLE_CELL`, and which also carries the
 * canonical package's header, footnote, hyperlink target and embedded object.
 */
export function buildLastCellDocx(body = buildCanonicalBody()): Buffer {
  return buildCanonicalDocx({ body });
}

/** The document text the canonical fixture MUST produce, asserted literally by the specs. */
export function expectedCanonicalText(): string {
  const rows = [
    DOCX_SENTINELS.BODY,
    `${DOCX_SENTINELS.ZWNJ_PHRASE} و می\u200cخواهم`,
    DOCX_SENTINELS.HYPERLINK_DISPLAY,
    'متن دارای نظر',
    '۱',
    `${DOCX_SENTINELS.FIRST_TABLE_CELL} | 1100`,
    'دوم | 2200',
    DOCX_SENTINELS.MIDDLE_PARAGRAPH,
    'بیرونی | بیرونی دو',
    `درونی یک | درونی دو درونی سه | ${DOCX_SENTINELS.LAST_TABLE_CELL}`,
  ];

  return rows.join('\n');
}
