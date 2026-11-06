/**
 * TEST-ONLY: DETERMINISTIC PDF FIXTURES, WRITTEN BYTE BY BYTE SO THAT NOTHING OUTSIDE THIS REPOSITORY IS NEEDED
 * TO PRODUCE THEM.
 *
 * WHY A WRITER LIVES IN THE TEST TREE. The phase under test reads other people's PDFs, so its specs need PDFs with
 * KNOWN properties: a selectable text layer with exactly these characters, a page that carries only an image, a
 * document that declares more pages than the ceiling, a body truncated mid-object. The two easy ways to get those
 * were both rejected for a stated reason:
 *
 *   * CHROME / PUPPETEER. This repository already renders PDFs with it (`commercial-documents`), but the browser
 *     binary is NOT installed on this machine and downloading one during a test run would make the suite depend on
 *     the network. Worse, a browser chooses its own encodings and orderings per version, so a fixture would
 *     silently change shape on an upgrade.
 *   * A COMMITTED BINARY BLOB. Unreadable in review, unexplainable in a failure message, and impossible to vary
 *     per test.
 *
 * Writing the objects here makes each fixture EXACTLY as strong as the claim being tested: a real cross-reference
 * table, a real object graph, a real `Type0` font with a real `ToUnicode` CMap, and a real content stream of `Tj`
 * operators. The one thing simplified is the glyph data — the font is NOT embedded — and that is deliberate and
 * stated: text-layer extraction reads a document's ENCODING and `ToUnicode` mapping, never its outlines, so a
 * non-embedded CID font is a legal structure (ISO 32000 permits it) whose text layer is as real as any other. What
 * this builder therefore proves is exactly the claim the phase makes, and nothing about rasterization, which the
 * phase does not do.
 *
 * RIGHT-TO-LEFT TEXT IS STORED IN VISUAL ORDER, as every real RTL producer stores it. `visualOrder()` below does
 * that conversion, and the specs assert the ROUND TRIP: what the parser hands back for a Persian line is the
 * logical characters that went in. That assertion is the actual proof of the reading-order claim; a fixture that
 * cheated by storing logical order would pass while a real Persian PDF failed.
 */
import { createHash } from 'node:crypto';

/** Strong right-to-left characters: Hebrew, Arabic, Syriac, Thaana, Arabic Extended and the presentation forms. */
const RTL_CHARACTER =
  /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

/** Arabic-Indic and Persian digits. They are right-to-left CONTEXT but left-to-right INTERNALLY. */
const ARABIC_DIGIT = /[\u0660-\u0669\u06F0-\u06F9]/;

type CharacterDirection = 'RTL' | 'LTR' | 'DIGITS';

/**
 * The direction class of one character.
 *
 * DIGITS ARE TESTED FIRST, AND THE ORDER IS THE WHOLE POINT. Persian (U+06F0–U+06F9) and Arabic-Indic
 * (U+0660–U+0669) digits both sit INSIDE the Arabic block that `RTL_CHARACTER` matches, so a right-to-left test
 * that ran first classified them as RTL, reversed their characters, and wrote the number into the content stream
 * backwards. Measured, not predicted: with the old order `۱۲۳۴۵` was stored as `۵۴۳۲۱` and the parser faithfully
 * returned what the stream held, which is why the round trip produced a reversed number while the ASCII case
 * (`1405`) round-tripped correctly. Digits are left-to-right INTERNALLY inside right-to-left context, exactly as
 * the Unicode bidirectional algorithm says, so they keep their characters and only their TOKEN moves.
 */
function directionOf(character: string): CharacterDirection {
  if (ARABIC_DIGIT.test(character)) return 'DIGITS';
  if (RTL_CHARACTER.test(character)) return 'RTL';

  return 'LTR';
}

/**
 * True when a line's first STRONG character is right-to-left, which makes the line's base direction RTL.
 *
 * A digit is not strong: it takes the direction of the text around it. Neither is a neutral such as a bracket, a
 * quote or a dash. Both are therefore skipped rather than allowed to decide the paragraph — which is what lets a
 * line like `(۱۴۰۵) بند اصلاحی` be written in the visual order a real producer would use, instead of being left in
 * logical order and coming back reversed from the parser.
 */
function isRightToLeftLine(line: string): boolean {
  for (const character of line) {
    if (/\s/.test(character)) continue;

    const direction = directionOf(character);
    if (direction === 'DIGITS') continue;
    // A left-to-right NEUTRAL (punctuation, a symbol) does not decide the base direction either.
    if (direction === 'LTR' && !/\p{L}/u.test(character)) continue;

    return direction === 'RTL';
  }

  return false;
}

/**
 * Converts one LOGICAL line into the VISUAL order a real producer stores.
 *
 * WHAT IT DOES, EXACTLY: splits the line on single spaces; if the line's first strong character is
 * right-to-left, it REVERSES THE ORDER OF THE TOKENS and reverses the CHARACTERS of every right-to-left token.
 * Tokens that begin with a Latin letter or a digit keep their characters and their internal order, which is what
 * makes `MAINT-1405` come back from a PDF as `MAINT-1405` rather than `5041-TNIAM`.
 *
 * WHY TOKENS AND NOT RUNS. This transform has to be its own INVERSE, because the parser applies the same
 * reordering when it reads the document back. A run-based version is not: the space between two runs swaps sides
 * when the runs are reversed, so the second application segments the line differently and reverses the wrong
 * things — measured, not predicted: a run-based version turned `۱۲۳۴۵` into `۵۴۳۲۱` on the round trip. A
 * token-based version is an involution (token order reverses twice, and every right-to-left token reverses twice),
 * which is exactly the property the specs assert.
 *
 * WHAT IT DOES NOT DO: the full Unicode bidirectional algorithm. Bracket mirroring, double spaces and neutrals
 * between two left-to-right tokens are not modelled, because no fixture needs them and a half-implemented bidi
 * would be a source of false confidence. `visualOrder` is applied only to fixtures this file builds, never to a
 * document.
 */
export function visualOrder(line: string): string {
  if (!isRightToLeftLine(line)) return line;

  return line
    .split(' ')
    .reverse()
    .map((token) =>
      token.length > 0 && directionOf(token[0]) === 'RTL' ? [...token].reverse().join('') : token
    )
    .join(' ');
}

/** One page of a fixture: its lines, already logical. */
export type PdfFixturePage = readonly string[];

/** A rendered object: either a direct body or a stream whose length is computed. */
type PdfObject = string | { stream: string };

/** Four-digit uppercase hexadecimal, the form used inside CMaps. */
function hex4(value: number): string {
  return value.toString(16).padStart(4, '0').toUpperCase();
}

/** Serializes objects, a cross-reference table and a trailer into a real PDF byte sequence. */
function assemble(objects: readonly PdfObject[], trailerEntries: string): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;

  const push = (value: string | Buffer): void => {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value, 'latin1');
    chunks.push(buffer);
    length += buffer.length;
  };

  // A binary comment on the second line: the marker that tells a transfer agent the file is not text.
  push('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n');

  objects.forEach((object, index) => {
    offsets[index + 1] = length;

    if (typeof object === 'object') {
      const body = Buffer.from(object.stream, 'latin1');
      push(`${index + 1} 0 obj\n<< /Length ${body.length} >>\nstream\n`);
      push(body);
      push('\nendstream\nendobj\n');
    } else {
      push(`${index + 1} 0 obj\n${object}\nendobj\n`);
    }
  });

  const startxref = length;
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    table += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }

  push(table);
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailerEntries}>>\n`);
  push(`startxref\n${startxref}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

/**
 * Builds a PDF whose text layer contains EXACTLY these characters, in this page order.
 *
 * The same font object is shared by every page; each page gets its own content stream, its own `Tj` per line and
 * its own vertical position, so a line break survives extraction as a line break.
 */
export function buildTextPdf(pages: readonly PdfFixturePage[]): Buffer {
  const fontObjectNumber = 3;
  const pageObjectNumbers = pages.map((_, index) => 4 + index * 2);
  const cmapObjectNumber = 4 + pages.length * 2;

  const objects: PdfObject[] = [];
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] =
    `<< /Type /Pages /Kids [${pageObjectNumbers.map((number) => `${number} 0 R`).join(' ')}] ` +
    `/Count ${pages.length} >>`;
  objects[2] =
    `<< /Type /Font /Subtype /Type0 /BaseFont /AriaFixtureArabic /Encoding /Identity-H ` +
    `/DescendantFonts [${cmapObjectNumber + 1} 0 R] /ToUnicode ${cmapObjectNumber} 0 R >>`;

  // CID 1..n are assigned to the distinct characters of the document in first-seen order, so the CMap is as small
  // as the text it describes and every mapping in it is a real one.
  const codeByCharacter = new Map<string, number>();
  const characterByCode: string[] = [''];

  const encode = (character: string): string => {
    let code = codeByCharacter.get(character);
    if (code === undefined) {
      characterByCode.push(character);
      code = characterByCode.length - 1;
      codeByCharacter.set(character, code);
    }

    return hex4(code);
  };

  pages.forEach((lines, pageIndex) => {
    const pageObjectNumber = pageObjectNumbers[pageIndex];
    objects[pageObjectNumber - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
      `/Resources << /Font << /F1 ${fontObjectNumber} 0 R >> >> /Contents ${pageObjectNumber + 1} 0 R >>`;

    const operators = ['BT', '/F1 12 Tf', '14 TL', '72 780 Td'];
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) operators.push('0 -20 Td');
      operators.push(`<${[...visualOrder(line)].map(encode).join('')}> Tj`);
    });
    operators.push('ET');

    objects[pageObjectNumber] = { stream: operators.join('\n') };
  });

  const mappings: string[] = [];
  for (let code = 1; code < characterByCode.length; code += 1) {
    mappings.push(`<${hex4(code)}> <${hex4(characterByCode[code].codePointAt(0) ?? 0x20)}>`);
  }

  const mappingBlocks: string[] = [];
  for (let at = 0; at < mappings.length; at += 100) {
    const slice = mappings.slice(at, at + 100);
    mappingBlocks.push(`${slice.length} beginbfchar\n${slice.join('\n')}\nendbfchar`);
  }

  objects[cmapObjectNumber - 1] = {
    stream: [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<0000> <FFFF>',
      'endcodespacerange',
      ...mappingBlocks,
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end',
      '',
    ].join('\n'),
  };

  // The descendant CIDFont, deliberately NOT embedded — see this file's header for why that is honest here.
  objects[cmapObjectNumber] =
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AriaFixtureArabic ' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ' +
    `/FontDescriptor ${cmapObjectNumber + 1} 0 R /DW 500 /CIDToGIDMap /Identity >>`;
  objects[cmapObjectNumber + 1] =
    '<< /Type /FontDescriptor /FontName /AriaFixtureArabic /Flags 4 ' +
    '/FontBBox [-200 -300 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>';

  return assemble(objects, '');
}

/**
 * Builds a PDF whose single page carries an IMAGE and no text at all — the "scanned document" shape.
 *
 * The image is a real `XObject /Image` with a real (tiny) pixel stream, drawn by a real `Do` operator. A reader
 * with no text layer cannot produce text from it, which is exactly the state the phase must report instead of
 * guessing at OCR.
 */
export function buildImageOnlyPdf(pageCount = 1): Buffer {
  const objects: PdfObject[] = [];
  const pageObjectNumbers = Array.from({ length: pageCount }, (_, index) => 4 + index * 2);
  const imageObjectNumber = 4 + pageCount * 2;

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] =
    `<< /Type /Pages /Kids [${pageObjectNumbers.map((number) => `${number} 0 R`).join(' ')}] ` +
    `/Count ${pageCount} >>`;

  pageObjectNumbers.forEach((pageObjectNumber, pageIndex) => {
    objects[pageObjectNumber - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
      `/Resources << /XObject << /Im1 ${imageObjectNumber} 0 R >> >> /Contents ${pageObjectNumber + 1} 0 R >>`;

    objects[pageObjectNumber] = {
      stream: `q 200 0 0 200 72 ${600 - pageIndex * 10} cm /Im1 Do Q`,
    };
  });

  // A 2x2 RGB image: 12 bytes of pixel data, stored uncompressed so the fixture has no decoder dependency.
  const pixels = Buffer.from([255, 255, 255, 0, 0, 0, 0, 0, 0, 255, 255, 255]).toString('latin1');
  objects[imageObjectNumber - 1] =
    '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB ' +
    '/BitsPerComponent 8 /Length 12 >>\nstream\n' +
    pixels +
    '\nendstream';

  return assembleImage(objects);
}

/**
 * `assemble`, but for objects whose stream is already framed.
 *
 * The image object above has to emit its own `stream`/`endstream` keywords because an `XObject /Image` dictionary
 * carries more than `/Length`; folding that into `assemble`'s two shapes would make the common case harder to read
 * than this one exception is worth.
 */
function assembleImage(objects: readonly PdfObject[]): Buffer {
  const framed = objects.map((object) => (typeof object === 'object' ? object.stream : object));

  return assembleRaw(framed);
}

/** Serializes already-complete object bodies (each including any `stream`/`endstream` framing). */
function assembleRaw(bodies: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;

  const push = (value: string | Buffer): void => {
    const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value, 'latin1');
    chunks.push(buffer);
    length += buffer.length;
  };

  push('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n');

  bodies.forEach((body, index) => {
    offsets[index + 1] = length;
    push(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });

  const startxref = length;
  let table = `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= bodies.length; index += 1) {
    table += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }

  push(table);
  push(`trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`);

  return Buffer.concat(chunks);
}

/* ---------------------------------------------------------------------------------------------------------
 * THE HOSTILE SHAPES
 * ------------------------------------------------------------------------------------------------------ */

/**
 * Bytes that announce a PDF and are not one.
 *
 * Deliberately NOT a truncated valid file: pdf.js recovers from a damaged cross-reference table, so truncation
 * would prove nothing and could even extract text successfully — which is correct behaviour, not a fixture. What
 * this returns is a header followed by content that contains no object graph at all, so every reader must refuse
 * it.
 */
export function buildCorruptPdf(): Buffer {
  return Buffer.from(`%PDF-1.7\n${'no objects here '.repeat(40)}`, 'latin1');
}

/** The 32-byte padding string of the PDF standard security handler (ISO 32000-1, Algorithm 2). */
const PASSWORD_PADDING = Buffer.from(
  '28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a',
  'hex'
);

/** MD5, the hash the revision-2 security handler is defined in terms of. */
function md5(data: Buffer): Buffer {
  return createHash('md5').update(data).digest();
}

/** The handler's padding rule: the password, then the padding string, truncated to 32 bytes. */
function padPassword(password: string): Buffer {
  return Buffer.concat([Buffer.from(password, 'latin1'), PASSWORD_PADDING]).subarray(0, 32);
}

/**
 * RC4, implemented here because Node no longer ships it.
 *
 * It is used for ONE purpose in this repository: to build a fixture that a conforming reader must refuse without
 * a password. No product code decrypts anything.
 */
function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Array.from({ length: 256 }, (_, index) => index);
  let j = 0;

  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i] + key[i % key.length]) % 256;
    [state[i], state[j]] = [state[j], state[i]];
  }

  const output = Buffer.alloc(data.length);
  let i = 0;
  j = 0;

  for (let at = 0; at < data.length; at += 1) {
    i = (i + 1) % 256;
    j = (j + state[i]) % 256;
    [state[i], state[j]] = [state[j], state[i]];
    output[at] = data[at] ^ state[(state[i] + state[j]) % 256];
  }

  return output;
}

/**
 * Builds a GENUINELY ENCRYPTED PDF — revision 2 of the standard security handler, RC4, a non-empty user password.
 *
 * WHY GENUINE RATHER THAN A DECORATIVE `/Encrypt` ENTRY. The claim under test is that a protected document is
 * refused and reported, not that a parser ignores an unused dictionary. So the cross-reference table, the
 * `/Encrypt` dictionary, the `/O` and `/U` values, the file key and the encrypted content stream are all computed
 * per ISO 32000-1 — which means a reader that does NOT implement decryption cannot read this file either, and the
 * fixture cannot pass for the wrong reason.
 *
 * The text is ASCII because a simple `Helvetica` font with `WinAnsiEncoding` is used: the fixture is about the
 * protection path, not about script handling, and a second CMap would only obscure it.
 */
export function buildEncryptedPdf(text = 'PROTECTED7'): Buffer {
  // A NON-EMPTY user password is the whole point: with an empty one the parser would decrypt successfully.
  const userPassword = 'fixture-user-password';
  const ownerPassword = 'fixture-owner-password';
  const permissions = -1;
  const fileIdentifier = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');

  const paddedUser = padPassword(userPassword);
  const paddedOwner = padPassword(ownerPassword);

  // Algorithm 3 (revision 2): O = RC4(MD5(padded owner password)[0..4], padded user password).
  const o = rc4(md5(paddedOwner).subarray(0, 5), paddedUser);

  // Algorithm 2 (revision 2): the file key, 5 bytes.
  const permissionBytes = Buffer.alloc(4);
  permissionBytes.writeInt32LE(permissions, 0);
  const fileKey = md5(Buffer.concat([paddedUser, o, permissionBytes, fileIdentifier])).subarray(
    0,
    5
  );

  // Algorithm 5 (revision 2): U = RC4(file key, padded user password).
  const u = rc4(fileKey, paddedUser);

  // Algorithm 1: the per-object key, derived from the file key, the object number and the generation number.
  const contentObjectNumber = 4;
  const objectKey = md5(
    Buffer.concat([
      fileKey,
      Buffer.from([
        contentObjectNumber & 0xff,
        (contentObjectNumber >> 8) & 0xff,
        (contentObjectNumber >> 16) & 0xff,
        0,
        0,
      ]),
    ])
  ).subarray(0, Math.min(fileKey.length + 5, 16));

  const plainContent = `BT /F1 12 Tf 72 780 Td (${text}) Tj ET`;
  const encryptedContent = rc4(objectKey, Buffer.from(plainContent, 'latin1')).toString('latin1');

  const objects: PdfObject[] = [];
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objects[2] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ' +
    '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>';
  objects[3] = { stream: encryptedContent };
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[5] =
    `<< /Filter /Standard /V 1 /R 2 /O <${o.toString('hex')}> /U <${u.toString('hex')}> ` +
    `/P ${permissions} >>`;

  return assemble(
    objects,
    `/Encrypt 6 0 R /ID [<${fileIdentifier.toString('hex')}> <${fileIdentifier.toString('hex')}>] `
  );
}
