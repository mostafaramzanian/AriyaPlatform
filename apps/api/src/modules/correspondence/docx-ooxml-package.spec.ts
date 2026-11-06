/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE ZIP/OOXML PACKAGE READER.
 *
 * WHAT THESE SPECS PROVE. That a document named `.docx` is opened only when its CONTAINER and its OOXML STRUCTURE both
 * say so, and that every way of failing that check is reported as its own machine code rather than as "invalid file".
 * The cases are grouped the way the reader is ordered — container, entries, package structure, limits — because that is
 * also the order in which an operator has to think about a refusal.
 *
 * THE HOSTILE FIXTURES ARE BUILT, NOT EDITED. Every refusal below is produced by a package the fixture writer was asked
 * to construct with one thing wrong with it, or by patching one field of a valid package's bytes, so the case under test
 * is the only difference from a package that reads successfully.
 */
import {
  DOCX_SENTINELS,
  buildCanonicalDocx,
  buildCanonicalParts,
  buildContentTypesXml,
  buildPackageRelationshipsXml,
  buildZip,
} from '../../../test/docx-fixtures';
import { readDocxPackage, standardDocxPackageLimits } from './docx-ooxml-package';

const LIMITS = standardDocxPackageLimits();

/** The refusal a package produces, asserting that it produces one. */
function failureOf(bytes: Buffer, limits = LIMITS): string {
  const result = readDocxPackage(bytes, limits);

  if (result.ok) throw new Error('the package read where it should have been refused');

  return result.failure;
}

/** The end-of-central-directory record's offset. The fixture writer emits no archive comment, so it is the last 22
 * bytes — which is what makes byte surgery below a single, explainable edit. */
function eocdOffset(zip: Buffer): number {
  return zip.length - 22;
}

/** The central directory's offset, as the end record declares it. */
function centralOffset(zip: Buffer): number {
  return zip.readUInt32LE(eocdOffset(zip) + 16);
}

/** The offset of the `index`-th entry's local file header, read from the central directory. */
function localHeaderOffsetOf(zip: Buffer, index: number): number {
  let at = centralOffset(zip);

  for (let position = 0; position < index; position += 1) {
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }

  return zip.readUInt32LE(at + 42);
}

/** A copy of a buffer with one byte changed, so a compensation of a single field is visible at its call site. */
function patched(zip: Buffer, offset: number, value: number, width: 1 | 2 | 4 = 1): Buffer {
  const copy = Buffer.from(zip);

  if (width === 1) copy.writeUInt8(value, offset);
  else if (width === 2) copy.writeUInt16LE(value, offset);
  else copy.writeUInt32LE(value, offset);

  return copy;
}

describe('readDocxPackage', () => {
  describe('a valid package', () => {
    it('reads the document part and reports what it read', () => {
      const result = readDocxPackage(buildCanonicalDocx(), LIMITS);

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.contents.documentPartName).toBe('word/document.xml');
      expect(result.contents.documentXml.toString('utf8')).toContain(DOCX_SENTINELS.BODY);
      expect(result.contents.entryCount).toBe(7);
      expect(result.contents.inflatedBytes).toBeGreaterThan(0);
      expect(result.contents.skippedDirectories).toBe(0);
      expect(result.contents.relationships).toHaveLength(1);
      expect(result.contents.contentTypes.declaresMacroEnabled).toBe(false);
    });

    it('reads a STORED package as well as a deflated one', () => {
      const result = readDocxPackage(buildCanonicalDocx({ deflate: false }), LIMITS);

      expect(result.ok).toBe(true);
    });

    it('resolves the document part FROM THE RELATIONSHIP, not from a hard-coded name', () => {
      const result = readDocxPackage(
        buildCanonicalDocx({ documentPartName: 'word/letters/main.xml' }),
        LIMITS
      );

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.contents.documentPartName).toBe('word/letters/main.xml');
    });

    it('skips a directory entry instead of refusing the package', () => {
      const parts = [...buildCanonicalParts()];
      const withDirectory = buildZip([...parts, { name: 'word/', data: Buffer.alloc(0) }]);

      const result = readDocxPackage(withDirectory, LIMITS);

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.contents.skippedDirectories).toBe(1);
    });

    it('never exposes a handle to a part it did not read', () => {
      const result = readDocxPackage(buildCanonicalDocx(), LIMITS);

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // The returned object names the parts it read; it carries no entry table and no archive object.
      expect(Object.keys(result.contents).sort()).toEqual([
        'contentTypes',
        'documentPartName',
        'documentXml',
        'entryCount',
        'inflatedBytes',
        'relationships',
        'skippedDirectories',
      ]);
      expect(JSON.stringify(result.contents)).not.toContain(DOCX_SENTINELS.HEADER);
    });
  });

  describe('the container', () => {
    it('refuses a legacy .doc, which is an OLE compound file', () => {
      const ole = Buffer.concat([
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        Buffer.alloc(64),
      ]);

      expect(failureOf(ole)).toBe('docx_ole_container');
    });

    it('refuses anything that is not a ZIP at all', () => {
      expect(failureOf(Buffer.from('this is a letter, not a package', 'utf8'))).toBe(
        'docx_signature_missing'
      );
    });

    it('refuses a package larger than the ceiling, measured on the object', () => {
      expect(
        failureOf(buildCanonicalDocx(), standardDocxPackageLimits({ maxPackageBytes: 100 }))
      ).toBe('docx_size_limit_exceeded');
    });

    it('refuses a ZIP64 container rather than reading its placeholders as sizes', () => {
      const zip = buildCanonicalDocx();

      expect(failureOf(patched(zip, eocdOffset(zip) + 10, 0xffff, 2))).toBe(
        'docx_unsupported_feature'
      );
    });

    it('refuses a multi-disk archive', () => {
      const zip = buildCanonicalDocx();

      expect(failureOf(patched(zip, eocdOffset(zip) + 4, 1, 2))).toBe('docx_unsupported_feature');
    });

    it('refuses an end record that disagrees with itself about how many entries there are', () => {
      const zip = buildCanonicalDocx();

      expect(failureOf(patched(zip, eocdOffset(zip) + 8, 3, 2))).toBe('docx_package_invalid');
    });

    it('refuses a package with no end-of-central-directory record', () => {
      expect(failureOf(buildCanonicalDocx().subarray(0, 400))).toBe('docx_package_invalid');
    });
  });

  describe('the entries', () => {
    it('refuses a traversal name', () => {
      const bytes = buildZip([...buildCanonicalParts()], { hostileNames: ['../escape.txt'] });

      expect(failureOf(bytes)).toBe('docx_entry_rejected');
    });

    it('refuses an absolute name', () => {
      const bytes = buildZip([...buildCanonicalParts()], { hostileNames: ['/etc/passwd'] });

      expect(failureOf(bytes)).toBe('docx_entry_rejected');
    });

    it('refuses two entries with the same name, because OPC says that is an ambiguity', () => {
      const bytes = buildZip([...buildCanonicalParts()], { hostileNames: ['word/document.xml'] });

      expect(failureOf(bytes)).toBe('docx_entry_rejected');
    });

    it('refuses a duplicate that differs only by case', () => {
      const bytes = buildZip([...buildCanonicalParts()], { hostileNames: ['WORD/Document.xml'] });

      expect(failureOf(bytes)).toBe('docx_entry_rejected');
    });

    it('refuses an entry whose declared size is above the per-part ceiling', () => {
      expect(
        failureOf(
          buildCanonicalDocx(),
          standardDocxPackageLimits({ maxEntryUncompressedBytes: 40 })
        )
      ).toBe('docx_entry_rejected');
    });

    it('refuses a package with more entries than the ceiling allows', () => {
      expect(failureOf(buildCanonicalDocx(), standardDocxPackageLimits({ maxEntries: 2 }))).toBe(
        'docx_limit_exceeded'
      );
    });

    it('refuses an entry with an unknown compression method', () => {
      const zip = buildCanonicalDocx();

      expect(failureOf(patched(zip, centralOffset(zip) + 10, 12, 2))).toBe(
        'docx_unsupported_feature'
      );
    });

    it('refuses an encrypted entry', () => {
      const zip = buildCanonicalDocx();

      expect(failureOf(patched(zip, centralOffset(zip) + 8, 0x0001, 2))).toBe('docx_encrypted');
    });

    it('refuses a part whose CRC does not match the bytes it inflated', () => {
      const zip = buildCanonicalDocx();
      const crcOffset = centralOffset(zip) + 16;

      expect(failureOf(patched(zip, crcOffset, zip.readUInt32LE(crcOffset) ^ 0xff, 4))).toBe(
        'docx_package_invalid'
      );
    });

    it('refuses a local header that disagrees with the directory', () => {
      const zip = buildCanonicalDocx();
      // Entry 1 is `_rels/.rels`, which the reader inflates. Its DIRECTORY says DEFLATE; its local header is made to say
      // STORE. The two must agree before any byte is inflated.
      const localMethodOffset = localHeaderOffsetOf(zip, 1) + 8;

      expect(failureOf(patched(zip, localMethodOffset, 0, 2))).toBe('docx_package_invalid');
    });
  });

  describe('the package structure', () => {
    it('refuses a package carrying a VBA project, from the entry names alone', () => {
      const bytes = buildZip([
        ...buildCanonicalParts(),
        { name: 'word/vbaProject.bin', data: Buffer.from('macro', 'utf8') },
      ]);

      expect(failureOf(bytes)).toBe('docx_macro_enabled');
    });

    it('refuses a package that DECLARES a macro-enabled content type', () => {
      const contentTypesXml = buildContentTypesXml().replace(
        'wordprocessingml.document.main+xml',
        'wordprocessingml.document.macroEnabled.main+xml'
      );

      expect(failureOf(buildCanonicalDocx({ contentTypesXml }))).toBe('docx_macro_enabled');
    });

    it('refuses a package with no content-type map', () => {
      const parts = buildCanonicalParts().filter((part) => part.name !== '[Content_Types].xml');

      expect(failureOf(buildZip(parts))).toBe('docx_part_missing');
    });

    it('refuses a package with no package relationships', () => {
      const parts = buildCanonicalParts().filter((part) => part.name !== '_rels/.rels');

      expect(failureOf(buildZip(parts))).toBe('docx_part_missing');
    });

    it('refuses a package whose relationships name no document at all', () => {
      const packageRelationshipsXml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '</Relationships>';

      expect(failureOf(buildCanonicalDocx({ packageRelationshipsXml }))).toBe('docx_part_missing');
    });

    it('refuses TWO document relationships, because then "the" document is ambiguous', () => {
      const packageRelationshipsXml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>';

      expect(failureOf(buildCanonicalDocx({ packageRelationshipsXml }))).toBe(
        'docx_package_invalid'
      );
    });

    it('refuses an EXTERNAL document relationship instead of following it', () => {
      const packageRelationshipsXml =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="https://example.invalid/document.xml" TargetMode="External"/>' +
        '</Relationships>';

      expect(failureOf(buildCanonicalDocx({ packageRelationshipsXml }))).toBe(
        'docx_unsupported_feature'
      );
    });

    it('refuses a main part declared as something other than a Word document', () => {
      const contentTypesXml = buildContentTypesXml().replace(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
        'application/xml'
      );

      expect(failureOf(buildCanonicalDocx({ contentTypesXml }))).toBe('docx_content_type_invalid');
    });

    it('refuses a relationship that names a part the package does not contain', () => {
      expect(
        failureOf(
          buildCanonicalDocx({
            packageRelationshipsXml: buildPackageRelationshipsXml('word/absent.xml'),
          })
        )
      ).toBe('docx_content_type_invalid');
    });

    it('refuses a content-type map that is not well-formed XML', () => {
      expect(failureOf(buildCanonicalDocx({ contentTypesXml: '<Types><Default' }))).toBe(
        'docx_xml_invalid'
      );
    });

    it('refuses a content-type map that declares the same part twice', () => {
      const contentTypesXml = buildContentTypesXml().replace(
        '</Types>',
        '<Override PartName="/word/document.xml" ContentType="application/xml"/></Types>'
      );

      expect(failureOf(buildCanonicalDocx({ contentTypesXml }))).toBe('docx_package_invalid');
    });

    it('refuses a relationship part carrying a DTD, before it expands anything', () => {
      // The package reader parses `[Content_Types].xml` and `_rels/.rels`; the main document is parsed by the text
      // reader, which applies the same refusal (proved in `docx-wordprocessingml.spec.ts`).
      const packageRelationshipsXml =
        '<?xml version="1.0"?>' +
        '<!DOCTYPE Relationships [<!ENTITY a "b">]>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>';

      expect(failureOf(buildCanonicalDocx({ packageRelationshipsXml }))).toBe('docx_xml_invalid');
    });

    it('inflates exactly the three parts it reads, and nothing else', () => {
      const parts = buildCanonicalParts();
      const readNames = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'];
      const expectedInflated = readNames
        .map((name) => parts.find((part) => part.name === name)?.data.length ?? 0)
        .reduce((total, size) => total + size, 0);

      // An incompressible 5000-byte part: large enough that inflating it would be visible in the measurement, and
      // incompressible enough that its declared expansion ratio stays inside `MAX_COMPRESSION_RATIO`.
      const noise = Buffer.from(Array.from({ length: 5000 }, (_, index) => (index * 37) % 251));
      const bytes = buildCanonicalDocx({
        extraParts: [{ name: 'word/embeddings/noise.bin', data: noise }],
      });

      const result = readDocxPackage(bytes, LIMITS);

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.contents.entryCount).toBe(8);
      expect(result.contents.inflatedBytes).toBe(expectedInflated);
    });
  });
});
