/**
 * PHASE SEARCH-CORRESPONDENCE-6: THE ONLY CODE IN THIS REPOSITORY THAT OPENS A ZIP CONTAINER.
 *
 * WHAT THIS FILE IS. A standard `.docx` is an OPC (Open Packaging Conventions) package: a ZIP container holding XML
 * parts and relationship files. The mission's first security requirement is that a valid `.docx` NAME is not proof of
 * a valid package, and that a valid ZIP is not proof of a DOCX — so before a single `<w:t>` is read, this module
 * decides three separate things, in order of cost:
 *
 *   1. IS THE CONTAINER A ZIP AT ALL, and is its CENTRAL DIRECTORY consistent? Every entry's name, method, sizes,
 *      offset and CRC are read from the directory the package carries; nothing is trusted from the local headers
 *      until the two agree.
 *   2. IS EACH ENTRY ACCEPTABLE? A traversal or absolute name, a duplicate part, an encrypted entry, an unknown
 *      compression method, an oversized entry and an over-expanding entry are each refused BY NAME, so an operator
 *      can tell "hostile" from "corrupt" from "unsupported".
 *   3. IS THE PACKAGE STRUCTURALLY A WORD DOCUMENT? `[Content_Types].xml`, `_rels/.rels`, the `officeDocument`
 *      relationship, and the main part whose content type must be the wordprocessingml main type — and NOT a
 *      macro-enabled or template one.
 *
 * WHY NOTHING IS EVER EXTRACTED TO DISK. The whole package is processed from bounded memory, because the alternative
 * — unpacking to a temporary directory — would put an attacker's chosen names into a filesystem and make cleanup a
 * correctness requirement rather than an implementation detail. `MAX_DOCX_CONTENT_BYTES` (3 MiB) is the ceiling on
 * the input, the central directory is walked in place, and only the THREE parts this phase reads are ever inflated.
 *
 * WHY ONLY THREE PARTS. `[Content_Types].xml`, `_rels/.rels` and the main document. That is a deliberate allowlist,
 * not an optimisation: `word/media/*` images, `word/_rels/document.xml.rels`, headers, footers, footnotes and
 * embedded objects are never inflated, so a decompression bomb in one of them costs nothing at all. What cannot be
 * reached cannot be exploited, which is a stronger statement than "the parser is configured safely".
 *
 * WHY THE ZIP LAYER IS WRITTEN HERE RATHER THAN TAKEN FROM A LIBRARY. `jszip` and `unzipper` are both already in this
 * repository's dependency tree (through `docx` and `exceljs`), and neither was chosen, for reasons that are specific
 * rather than stylistic:
 *
 *   * NEITHER ENFORCES A DECOMPRESSION BOUND. `jszip` inflates an entry whole; this module needs the runtime itself
 *     to stop, and `node:zlib`'s `inflateRawSync(buffer, { maxOutputLength })` does exactly that — it throws
 *     `ERR_BUFFER_TOO_LARGE` instead of allocating, and that measurement is in the phase's spec.
 *   * NEITHER REPORTS WHAT THE MISSION NEEDS. Entry names, methods, declared sizes, expansion ratios and CRCs all
 *     have to be judged BEFORE inflation, and the only place those facts exist is the central directory — so it has
 *     to be read anyway. Once it is read, a library adds a second opinion about the same bytes, not a safer one.
 *   * BOTH ARE WRITERS' TRANSITIVE DEPENDENCIES. Reading attacker-supplied archives with a writer's own archive
 *     stack is exactly the accidental exposure the phase's dependency policy forbids.
 *
 * WHAT IS DELIBERATELY NOT SUPPORTED, and each is reported rather than guessed at: ZIP64 (a package above 4 GiB
 * cannot exist inside this phase's 3 MiB ceiling, so a ZIP64 marker means the header is lying), multi-disk archives,
 * any compression method other than STORE and DEFLATE, and encrypted entries.
 *
 * THE LIMITS ARE AN INPUT, NOT AMBIENT STATE. Every function here takes its bounds as an argument, which is what lets
 * a spec lower `maxEntries` to three and prove the refusal without building a 513-entry fixture — and which keeps
 * this module free of any runtime sibling import, so the worker thread can load it without loading the application.
 */
import { inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { DOCX_PACKAGE_LIMITS, MAX_DOCX_CONTENT_BYTES } from './docx-extraction-contract';
import type { DocxExtractionFailure } from './docx-extraction-contract';

/**
 * THE BOUNDS THIS READER IS HANDED.
 *
 * Deliberately a structural type with no defaults: the production values live in `DOCX_PACKAGE_LIMITS` (one place,
 * one spec against each), and passing them in is what makes "the same validator with tighter bounds" testable. A
 * default here would be a second copy of a security constant.
 */
export interface DocxPackageLimits {
  /** The largest input this reader will open at all. Checked first, on the measured length. */
  readonly maxPackageBytes: number;
  readonly maxEntries: number;
  readonly maxEntryUncompressedBytes: number;
  readonly maxInflatedBytes: number;
  readonly maxCompressionRatio: number;
  readonly maxPartNameLength: number;
  readonly maxRelationships: number;
  readonly maxXmlElements: number;
}

/** The bounded refusal every function in this module returns instead of throwing. */
export interface DocxPackageFailure {
  readonly ok: false;
  readonly failure: DocxExtractionFailure;
}

/** Shorthand, so a refusal reads as one line at its call site. */
function refuse(failure: DocxExtractionFailure): DocxPackageFailure {
  return { ok: false, failure };
}

/**
 * The production bounds, assembled from the contract's constants.
 *
 * THE ONE TRANSLATION between this reader's argument names and `DOCX_PACKAGE_LIMITS`'s declarations. A default value in
 * `DocxPackageLimits` would be a second copy of a security constant; a factory with an override map is a single copy
 * plus the ability for a spec to tighten one bound and prove the refusal without building a 513-entry fixture.
 */
export function standardDocxPackageLimits(
  overrides: Partial<DocxPackageLimits> = {}
): DocxPackageLimits {
  return {
    maxPackageBytes: MAX_DOCX_CONTENT_BYTES,
    maxEntries: DOCX_PACKAGE_LIMITS.MAX_ENTRIES,
    maxEntryUncompressedBytes: DOCX_PACKAGE_LIMITS.MAX_ENTRY_UNCOMPRESSED_BYTES,
    maxInflatedBytes: DOCX_PACKAGE_LIMITS.MAX_INFLATED_BYTES,
    maxCompressionRatio: DOCX_PACKAGE_LIMITS.MAX_COMPRESSION_RATIO,
    maxPartNameLength: DOCX_PACKAGE_LIMITS.MAX_PART_NAME_LENGTH,
    maxRelationships: DOCX_PACKAGE_LIMITS.MAX_RELATIONSHIPS,
    maxXmlElements: DOCX_PACKAGE_LIMITS.MAX_XML_ELEMENTS,
    ...overrides,
  };
}

/* ---------------------------------------------------------------------------------------------------------
 * THE ZIP CENTRAL DIRECTORY
 * ------------------------------------------------------------------------------------------------------ */

/** The ZIP end-of-central-directory signature. */
const EOCD_SIGNATURE = 0x06054b50;

/** The ZIP central-directory file header signature. */
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;

/** The ZIP local file header signature. */
const LOCAL_HEADER_SIGNATURE = 0x04034b50;

/** The fixed sizes of the three structures this reader walks, in bytes. */
const EOCD_FIXED_BYTES = 22;
const CENTRAL_DIRECTORY_FIXED_BYTES = 46;
const LOCAL_HEADER_FIXED_BYTES = 30;

/** The largest possible ZIP comment, which is how far back the end record may be. */
const MAX_ZIP_COMMENT_BYTES = 0xffff;

/** STORE (no compression). The only method whose sizes must be identical. */
const METHOD_STORE = 0;

/** DEFLATE. The only compressing method this phase reads. */
const METHOD_DEFLATE = 8;

/** The OLE/Compound File Binary signature — a legacy `.doc`, or an encrypted Office package. */
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/**
 * One entry of the central directory, as the package declares it.
 *
 * NOTHING HERE IS TRUSTED YET. The sizes are the package's own CLAIM, checked against the declared ceilings before
 * anything is inflated, and re-verified against the inflated bytes afterwards. That is the whole point of reading the
 * directory first: a size is a fact to be checked, not a budget to be spent.
 */
export interface DocxZipEntry {
  readonly name: string;
  /** The lower-case name, which is how OPC part names are compared. */
  readonly key: string;
  readonly method: number;
  readonly flags: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/** A successfully walked directory. */
export interface DocxZipDirectory {
  readonly ok: true;
  readonly entries: readonly DocxZipEntry[];
  /** Keyed by LOWER-CASE part name, because OPC compares part names case-insensitively. */
  readonly byKey: ReadonlyMap<string, DocxZipEntry>;
  /** Directory entries (`name/`) that were skipped rather than refused. Never parts. */
  readonly skippedDirectories: number;
}

export type DocxZipResult = DocxZipDirectory | DocxPackageFailure;

/**
 * The ONE part-name rule, applied to BOTH inputs that can name a part — a ZIP entry and a relationship target.
 *
 * WHY ONE RULE. A traversal can arrive through either door: an entry named `../../etc/passwd`, or a relationship
 * target pointing at one. Applying the same predicate to both is what makes "no name in this package can address
 * anything outside it" a property of the code rather than of two functions that happen to agree today.
 *
 * THE ALLOWED ALPHABET IS DELIBERATELY NARROW. OPC part names are URI paths, and a standard DOCX uses only ASCII
 * letters, digits, `.`, `-`, `_` and `/` plus the bracketed `[Content_Types].xml`. Anything else — a backslash (a
 * Windows separator and the classic traversal smuggler), a colon (a drive or a scheme), a percent sign (an encoding,
 * and therefore an ambiguity), a space, a control character, a non-ASCII byte — is refused rather than decoded. A
 * package that needs one of those is a package whose provenance nobody can vouch for, and the honest answer is to
 * index no content from it while its FILE NAME keeps working.
 */
export function isAcceptablePartName(name: string, maxLength: number): boolean {
  if (typeof name !== 'string') return false;
  if (name.length === 0 || name.length > maxLength) return false;
  // A separator at either end is not a part: `/a` is absolute and `a/` is a directory.
  if (name.startsWith('/') || name.endsWith('/')) return false;
  // `//` is an empty segment, which two OPC readers can disagree about. Refused rather than normalised.
  if (name.includes('//')) return false;

  for (const segment of name.split('/')) {
    // `.` and `..` are traversal, however they are spelled.
    if (segment === '.' || segment === '..' || segment.length === 0) return false;
  }

  return /^[A-Za-z0-9._\-[\]/]+$/.test(name);
}

/**
 * CRC-32 (the ZIP polynomial, reflected), computed over the inflated bytes.
 *
 * WHY THIS IS HERE RATHER THAN LEFT TO A LIBRARY. The CRC in the central directory is the only integrity signal a
 * package carries about its own content, and a mismatch means the bytes about to be handed to an XML parser are not
 * the bytes the producer wrote. Verifying it costs one linear pass over a part that is already in memory.
 */
export function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ byte) & 0xff];
  }

  return (crc ^ 0xffffffff) >>> 0;
}

/** The table half of `crc32`, built once. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;

    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    table[index] = value >>> 0;
  }

  return table;
})();

/** True when the bytes begin with the OLE/Compound File signature. */
export function hasOleSignature(bytes: Buffer): boolean {
  return (
    bytes.length >= OLE_SIGNATURE.length &&
    bytes.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE)
  );
}

/** True when the bytes begin with a ZIP local file header. */
export function hasZipSignature(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === LOCAL_HEADER_SIGNATURE;
}

/**
 * The offset of the end-of-central-directory record, or `-1`.
 *
 * THE COMMENT LENGTH IS THE DISAMBIGUATOR, and that is what makes this precise rather than lucky. A ZIP comment may
 * contain any bytes, including a fake end record; a decoy is therefore only ambiguous if it happens to be followed by
 * exactly the right number of bytes of padding. Requiring `at + 22 + commentLength === bytes.length` selects the
 * record that really does end the file, so a decoy cannot win.
 */
export function findEndOfCentralDirectory(bytes: Buffer): number {
  if (bytes.length < EOCD_FIXED_BYTES) return -1;

  const earliest = Math.max(0, bytes.length - EOCD_FIXED_BYTES - MAX_ZIP_COMMENT_BYTES);

  for (let at = bytes.length - EOCD_FIXED_BYTES; at >= earliest; at -= 1) {
    if (bytes.readUInt32LE(at) !== EOCD_SIGNATURE) continue;
    if (at + EOCD_FIXED_BYTES + bytes.readUInt16LE(at + 20) === bytes.length) return at;
  }

  return -1;
}

/**
 * Walks the central directory and returns every entry the package declares — or the reason it will not be walked.
 *
 * NOTHING IS INFLATED HERE. That is the entire security property this function exists to provide: every judgement it
 * makes is made from the DIRECTORY, so a hostile package costs a bounded table read and nothing else. A refusal
 * therefore happens before the first byte of a decompression bomb is touched.
 *
 * WHAT IT REFUSES, AND WHY EACH ONE IS A REFUSAL RATHER THAN A SKIP:
 *
 *   * NO END RECORD, OR A TRUNCATED ONE — the file is not a ZIP archive, or it was cut short. Neither becomes a
 *     document by guessing.
 *   * MULTI-DISK, OR ZIP64 — the sizes and offsets in this directory would be 32-bit placeholders whose real values
 *     live in a structure this phase does not read. Reading a placeholder as a size is exactly how a bound is
 *     bypassed, so the container is refused instead. A package above 4 GiB cannot be inside this phase's 3 MiB input
 *     ceiling anyway, which is why this costs no legitimate file.
 *   * A COUNT, SIZE OR OFFSET DISAGREEING WITH THE DIRECTORY — two readers would disagree about the same bytes, and
 *     the difference is the exploit.
 *   * AN ENCRYPTED ENTRY — no key exists here and none will be guessed.
 *   * A NAME THAT IS A TRAVERSAL, AN ABSOLUTE PATH, A DUPLICATE, OR OUTSIDE THE OPC ALPHABET — see
 *     `isAcceptablePartName`. Duplicates are compared CASE-INSENSITIVELY because OPC part names are, so
 *     `[Content_Types].xml` and `[content_types].xml` in one package is an ambiguity, not two parts.
 *   * AN OVERSIZED OR OVER-EXPANDING ENTRY — refused from its DECLARED numbers, before inflation, which is the only
 *     moment at which refusing a bomb is free.
 *
 * A DIRECTORY ENTRY (a name ending in `/`) IS SKIPPED, NOT REFUSED, and that is a deliberate asymmetry: it cannot be
 * a part, it carries no bytes, and some producers emit them. Skipping keeps a legitimate package readable; it is
 * counted so the report can say it happened.
 */
export function readZipDirectory(bytes: Buffer, limits: DocxPackageLimits): DocxZipResult {
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) return refuse('docx_package_invalid');

  const diskNumber = bytes.readUInt16LE(eocd + 4);
  const directoryDisk = bytes.readUInt16LE(eocd + 6);
  const entriesOnDisk = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const directorySize = bytes.readUInt32LE(eocd + 12);
  const directoryOffset = bytes.readUInt32LE(eocd + 16);

  // ZIP64, stated first because every field below would otherwise be a placeholder.
  if (
    totalEntries === 0xffff ||
    entriesOnDisk === 0xffff ||
    directorySize === 0xffffffff ||
    directoryOffset === 0xffffffff
  ) {
    return refuse('docx_unsupported_feature');
  }

  if (diskNumber !== 0 || directoryDisk !== 0) return refuse('docx_unsupported_feature');
  if (entriesOnDisk !== totalEntries) return refuse('docx_package_invalid');
  if (totalEntries > limits.maxEntries) return refuse('docx_limit_exceeded');

  // The directory must live strictly inside the file, before the record that describes it.
  if (directoryOffset + directorySize > eocd) return refuse('docx_package_invalid');

  const directoryEnd = directoryOffset + directorySize;
  const entries: DocxZipEntry[] = [];
  const byKey = new Map<string, DocxZipEntry>();
  let skippedDirectories = 0;
  let at = directoryOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (at + CENTRAL_DIRECTORY_FIXED_BYTES > directoryEnd) return refuse('docx_package_invalid');
    if (bytes.readUInt32LE(at) !== CENTRAL_DIRECTORY_SIGNATURE) {
      return refuse('docx_package_invalid');
    }

    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const declaredCrc = bytes.readUInt32LE(at + 16);
    const compressedSize = bytes.readUInt32LE(at + 20);
    const uncompressedSize = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const localHeaderOffset = bytes.readUInt32LE(at + 42);

    const nextAt = at + CENTRAL_DIRECTORY_FIXED_BYTES + nameLength + extraLength + commentLength;
    if (nameLength === 0 || nextAt > directoryEnd) return refuse('docx_package_invalid');

    const nameStart = at + CENTRAL_DIRECTORY_FIXED_BYTES;
    const nameBytes = bytes.subarray(nameStart, nameStart + nameLength);

    // A ZIP64 SIZE OR OFFSET, signalled per entry. Same reasoning as the directory-level check.
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      return refuse('docx_unsupported_feature');
    }

    // Encrypted entries: the classic flag, the "strong encryption" flag, and the masked-local-header flag.
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || (flags & 0x2000) !== 0) {
      return refuse('docx_encrypted');
    }

    // "Compressed patched data" — a modifier no OOXML producer emits and no reader here implements.
    if ((flags & 0x0020) !== 0) return refuse('docx_unsupported_feature');

    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      return refuse('docx_unsupported_feature');
    }

    // ASCII only, and the same alphabet `isAcceptablePartName` accepts. Checked on the BYTES so a multi-byte name
    // cannot be smuggled past a `toString()` that would silently replace it.
    for (const byte of nameBytes) {
      if (byte === 0 || byte > 0x7f) return refuse('docx_entry_rejected');
    }

    const name = nameBytes.toString('latin1');

    if (name.endsWith('/')) {
      // A directory entry. Not a part, carries no bytes, and cannot be read — skipped and counted.
      skippedDirectories += 1;
      at = nextAt;
      continue;
    }

    if (!isAcceptablePartName(name, limits.maxPartNameLength)) return refuse('docx_entry_rejected');

    const key = name.toLowerCase();
    // OPC compares part names case-insensitively, so two spellings of one name are ONE ambiguous part.
    if (byKey.has(key)) return refuse('docx_entry_rejected');

    if (uncompressedSize > limits.maxEntryUncompressedBytes) return refuse('docx_entry_rejected');

    // A non-empty entry that claims nothing compressed is a lie about its own structure.
    if (compressedSize === 0 && uncompressedSize > 0) return refuse('docx_package_invalid');

    if (compressedSize > 0 && uncompressedSize / compressedSize > limits.maxCompressionRatio) {
      return refuse('docx_entry_rejected');
    }

    if (localHeaderOffset + LOCAL_HEADER_FIXED_BYTES > bytes.length) {
      return refuse('docx_package_invalid');
    }

    const entry: DocxZipEntry = {
      name,
      key,
      method,
      flags,
      crc32: declaredCrc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    };

    entries.push(entry);
    byKey.set(key, entry);
    at = nextAt;
  }

  return { ok: true, entries, byKey, skippedDirectories };
}

/** One inflated part. */
export type DocxPartResult = { readonly ok: true; readonly data: Buffer } | DocxPackageFailure;

/**
 * Inflates ONE entry, under a declared allowance — the only place in this module where bytes are expanded.
 *
 * FOUR INDEPENDENT CHECKS, AND EACH ONE STOPS A DIFFERENT LIE:
 *
 *   1. THE LOCAL HEADER MUST AGREE WITH THE DIRECTORY. The method, and the name, are read a second time from the
 *      local header and compared. A package whose directory says one thing and whose data says another is the oldest
 *      archive ambiguity there is, and the two readers that disagree about it are the attacker's two victims.
 *   2. THE ALLOWANCE IS ENFORCED BEFORE THE INFLATE, and then ENFORCED BY THE RUNTIME. The declared size is compared
 *      first; `inflateRawSync(…, { maxOutputLength })` then refuses to build more than that, so a header that lied
 *      about its size produces `ERR_BUFFER_TOO_LARGE` instead of an allocation. This is the measurement that decided
 *      against `jszip`: a limit that is only checked afterwards is not a limit.
 *   3. THE INFLATED LENGTH MUST EQUAL THE DECLARED LENGTH. Truncated deflate streams are detected here rather than
 *      surfacing as malformed XML.
 *   4. THE CRC MUST MATCH. The only integrity signal the package carries about its own content.
 *
 * AN ENCRYPTED LOCAL HEADER IS REFUSED TOO, even though the directory already said it was not encrypted — because
 * the point of checking twice is that the two are read independently.
 */
export function readZipEntry(
  bytes: Buffer,
  entry: DocxZipEntry,
  allowance: number
): DocxPartResult {
  const at = entry.localHeaderOffset;
  if (at + LOCAL_HEADER_FIXED_BYTES > bytes.length) return refuse('docx_package_invalid');
  if (bytes.readUInt32LE(at) !== LOCAL_HEADER_SIGNATURE) return refuse('docx_package_invalid');

  const localFlags = bytes.readUInt16LE(at + 6);
  const localMethod = bytes.readUInt16LE(at + 8);
  const nameLength = bytes.readUInt16LE(at + 26);
  const extraLength = bytes.readUInt16LE(at + 28);

  if ((localFlags & 0x0001) !== 0) return refuse('docx_encrypted');
  if (localMethod !== entry.method) return refuse('docx_package_invalid');

  const nameStart = at + LOCAL_HEADER_FIXED_BYTES;
  const nameEnd = nameStart + nameLength;
  const dataStart = nameEnd + extraLength;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataEnd > bytes.length) return refuse('docx_package_invalid');
  if (bytes.subarray(nameStart, nameEnd).toString('latin1') !== entry.name) {
    return refuse('docx_package_invalid');
  }

  if (entry.uncompressedSize > allowance) return refuse('docx_limit_exceeded');

  const compressed = bytes.subarray(dataStart, dataEnd);
  let inflated: Buffer;

  if (entry.method === METHOD_STORE) {
    // STORE must be a byte-for-byte copy: a size mismatch here is a structural lie, not a compression choice.
    if (entry.compressedSize !== entry.uncompressedSize) return refuse('docx_package_invalid');
    inflated = compressed;
  } else {
    try {
      inflated = inflateRawSync(compressed, {
        // BOTH BOUNDS, AND THE LARGER OF THEM IS THE ONE THE RUNTIME KNOWS. `maxOutputLength` is the declaration
        // that makes this call unable to allocate more than the limit, whatever the stream contains.
        maxOutputLength: Math.max(Math.min(entry.uncompressedSize, allowance), 1),
      });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;

      return refuse(
        code === 'ERR_BUFFER_TOO_LARGE' ? 'docx_limit_exceeded' : 'docx_package_invalid'
      );
    }
  }

  if (inflated.length !== entry.uncompressedSize) return refuse('docx_package_invalid');
  if (crc32(inflated) !== entry.crc32) return refuse('docx_package_invalid');

  return { ok: true, data: inflated };
}

/* ---------------------------------------------------------------------------------------------------------
 * THE XML PARTS THIS PACKAGE READER ITSELF MUST UNDERSTAND
 *
 * Three parts are read, and two of them are read by THIS module because they decide what the third one is:
 * `[Content_Types].xml` says what each part is, and `_rels/.rels` says which part is the document. Only the third —
 * the main document — is handed to the WordprocessingML reader in `docx-wordprocessingml.ts`.
 *
 * THE XML PARSER IS `saxes`, DECLARED AS A DIRECT DEPENDENCY OF THIS WORKSPACE rather than borrowed from the
 * dependency tree of a writer. Its properties are the reason it was chosen, and each is a property of the library
 * rather than of a configuration this phase could forget to apply:
 *
 *   * IT HAS NO DTD PROCESSING AND NO ENTITY DEFINITIONS. A `<!DOCTYPE ...>` is reported as an event and refused
 *     below; an `&entity;` reference is an ERROR unless it is one of the five XML predefined entities or a numeric
 *     character reference. The phase's spec feeds it a billion-laughs document and asserts that it refuses — the
 *     expansion never happens because the definitions are never stored.
 *   * IT CANNOT REACH ANYTHING. There is no filesystem access, no network access, and no resolver hook. It parses a
 *     string and reports events. Nothing in the package can make it fetch a template, an image or a stylesheet.
 *   * IT IS NOT A REGEX. It is a real SAX state machine (the one `jsdom` and `exceljs` use), so the input is tokenised
 *     the way XML defines it rather than the way a pattern hopes it is.
 *
 * `xmlns: false` IS DELIBERATE. With namespace processing ON, the parser would reject a prefix bound in an ancestor
 * element it is not tracking and would rewrite every name; with it OFF, names arrive exactly as the document spells
 * them (`w:t`, `w:rPr`, `mc:AlternateContent`), which is what the extraction policy is written in terms of and what
 * makes a prefixed name in a hand-built document indistinguishable from one a producer wrote.
 * ------------------------------------------------------------------------------------------------------ */

/** The content-type map's part name, as OPC spells it. */
const CONTENT_TYPES_PART = '[Content_Types].xml';

/** The package-level relationships part. */
const PACKAGE_RELATIONSHIPS_PART = '_rels/.rels';

/** The relationship type that names the main document part. */
const OFFICE_DOCUMENT_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** The ONLY content type a main document part may declare for this phase to read it. */
const WORD_MAIN_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

/** What a macro-enabled package declares instead. Matched as a fragment, in lower case. */
const MACRO_ENABLED_FRAGMENT = 'macroenabled';

/** The part that carries a VBA project in a macro-enabled package. */
const VBA_PROJECT_SUFFIX = 'vbaproject.bin';

/** Thrown to unwind a saxes walk when a bound is crossed. Never escapes this module. */
class XmlAbort extends Error {}

/** One element as `walkXml` reports it. Attributes are raw names, because namespace processing is off. */
export interface DocxXmlElement {
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
}

/** What a handler reports: `null` to continue, or the failure to refuse with. */
export type DocxXmlHandler = (element: DocxXmlElement) => DocxExtractionFailure | null;

/**
 * The events a walk may observe.
 *
 * `onElement` IS REQUIRED, because every walk in this phase refuses something on sight and there is no such thing as a
 * walk with no policy. `onClose` and `onText` exist for the DOCUMENT reader, which needs the characters and the closing
 * tags to build lines — and they are part of THIS type so that the document reader cannot grow a second parser with a
 * second, weaker set of refusals. There is one engine, one policy, one spec.
 */
export interface DocxXmlWalkHandlers {
  readonly onElement: DocxXmlHandler;
  readonly onClose?: (name: string) => void;
  readonly onText?: (text: string) => void;
}

/**
 * Walks one XML part, refusing everything this phase will not parse.
 *
 * THE FOUR REFUSALS ARE ALL POLICY, NOT FALLBACKS:
 *   * a DTD (`<!DOCTYPE …>`) is refused rather than ignored, because its only purpose in an OOXML part is to define
 *     entities, and entity definitions are the mechanism of every XML expansion attack;
 *   * a parse error is refused rather than repaired — a part whose tags do not balance is a part two readers can
 *     disagree about;
 *   * a CDATA section is refused rather than silently skipped. `w:t` text inside CDATA would be VISIBLE TEXT THIS
 *     PHASE WOULD DROP, and dropping it silently is exactly the "indexed a prefix and called it complete" failure
 *     this pipeline forbids. Nothing in a standard DOCX uses CDATA;
 *   * a UTF-16 byte-order mark is refused, because every part of a standard DOCX is UTF-8 and decoding the other
 *     encoding as UTF-8 would produce mojibake that parses.
 *
 * Returns `null` when the walk completed.
 *
 * THIS IS THE ONLY XML ENGINE IN THIS PHASE. `[Content_Types].xml` and `_rels/.rels` observe elements only; the main
 * document observes elements, closing tags and text. All four refusals below apply to all three parts, which is why the
 * document reader calls this function rather than starting its own parser.
 */
export function walkXml(
  xml: Buffer,
  limits: Pick<DocxPackageLimits, 'maxXmlElements'>,
  handlers: DocxXmlWalkHandlers
): DocxPackageFailure | null {
  if (xml.length >= 2) {
    const utf16 = (xml[0] === 0xff && xml[1] === 0xfe) || (xml[0] === 0xfe && xml[1] === 0xff);

    if (utf16) return refuse('docx_unsupported_feature');
  }

  let failure: DocxPackageFailure | null = null;
  let elements = 0;

  const abort = (reason: DocxExtractionFailure): never => {
    failure = refuse(reason);
    throw new XmlAbort();
  };

  const parser = new SaxesParser({ xmlns: false });

  parser.on('error', () => abort('docx_xml_invalid'));
  parser.on('doctype', () => abort('docx_xml_invalid'));
  parser.on('cdata', () => abort('docx_unsupported_feature'));
  parser.on('opentag', (tag) => {
    elements += 1;
    if (elements > limits.maxXmlElements) abort('docx_limit_exceeded');

    const problem = handlers.onElement({
      name: tag.name,
      attributes: tag.attributes as Readonly<Record<string, string>>,
    });

    if (problem !== null) abort(problem);
  });

  // THE TWO OPTIONAL EVENTS ARE WIRED ONLY WHEN THE CALLER ASKED FOR THEM, so the two XML-map readers keep exactly the
  // behaviour they had: element names, and nothing else.
  if (handlers.onClose) {
    const onClose = handlers.onClose;
    parser.on('closetag', (tag) => onClose(tag.name));
  }

  if (handlers.onText) {
    const onText = handlers.onText;
    parser.on('text', (text) => onText(text));
  }

  try {
    parser.write(xml.toString('utf8')).close();

    return null;
  } catch (error) {
    if (error instanceof XmlAbort) return failure;

    return refuse('docx_xml_invalid');
  }
}

/**
 * The content-type map, as this phase needs it: what each extension means, what each named part means, and whether
 * anything in the package is macro-enabled.
 *
 * WHY THE MACRO FLAG IS A PROPERTY OF THE MAP RATHER THAN A SEPARATE CHECK. A `.docm` declares its macro-enabled main
 * type HERE, and may also declare macro-enabled types for other parts; reading the whole map once and asking it a
 * question is what makes "this package is macro-enabled" a single decision instead of a search for a string.
 */
export interface DocxContentTypes {
  /** Extension (lower case, no dot) to content type. */
  readonly defaults: ReadonlyMap<string, string>;
  /** Part name (lower case, leading slash removed) to content type. */
  readonly overrides: ReadonlyMap<string, string>;
  /** True when ANY declaration in the package is a macro-enabled content type. */
  readonly declaresMacroEnabled: boolean;
}

/**
 * Reads `[Content_Types].xml`.
 *
 * EVERY DECLARATION MUST BE COMPLETE. A `Default` without an extension or a content type, an `Override` without a part
 * name, and a repeated declaration of the same key are all refused rather than resolved by "last one wins" — because
 * the two readers that would disagree about which declaration wins are exactly the two an attacker needs.
 */
export function readContentTypes(
  xml: Buffer,
  limits: Pick<DocxPackageLimits, 'maxXmlElements'>
): { readonly ok: true; readonly contentTypes: DocxContentTypes } | DocxPackageFailure {
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  let declaresMacroEnabled = false;

  const problem = walkXml(xml, limits, {
    onElement: (element) => {
      const contentType = element.attributes['ContentType'];

      if (
        typeof contentType === 'string' &&
        contentType.toLowerCase().includes(MACRO_ENABLED_FRAGMENT)
      ) {
        declaresMacroEnabled = true;
      }

      if (element.name === 'Default') {
        const extension = element.attributes['Extension'];

        if (!isNonEmptyString(extension) || !isNonEmptyString(contentType)) {
          return 'docx_content_type_invalid';
        }

        const key = extension.trim().toLowerCase();
        if (defaults.has(key)) return 'docx_package_invalid';
        defaults.set(key, contentType.trim());

        return null;
      }

      if (element.name === 'Override') {
        const partName = element.attributes['PartName'];

        if (!isNonEmptyString(partName) || !isNonEmptyString(contentType)) {
          return 'docx_content_type_invalid';
        }

        const key = stripLeadingSlash(partName.trim()).toLowerCase();
        if (!isAcceptablePartName(key, Number.MAX_SAFE_INTEGER)) return 'docx_content_type_invalid';
        if (overrides.has(key)) return 'docx_package_invalid';
        overrides.set(key, contentType.trim());

        return null;
      }

      return null;
    },
  });

  if (problem) return problem;

  return { ok: true, contentTypes: { defaults, overrides, declaresMacroEnabled } };
}

/** One relationship as `_rels/.rels` declares it. */
export interface DocxRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  /** `External` when the target is outside the package. Empty when the attribute is absent (the normal case). */
  readonly targetMode: string;
}

/**
 * Reads a relationships part.
 *
 * ONLY THE DECLARATIONS ARE READ — nothing is followed, and nothing is resolved. That is the whole reason the
 * relationship walk is safe: a `TargetMode="External"` relationship is recorded as an external RELATIONSHIP and never
 * as a thing to fetch, so an external template, image or attached document cannot cause a request, a read or a
 * failure. The one relationship this phase acts on is the `officeDocument` one, and it is required to be internal.
 */
export function readRelationships(
  xml: Buffer,
  limits: Pick<DocxPackageLimits, 'maxXmlElements' | 'maxRelationships'>
): { readonly ok: true; readonly relationships: readonly DocxRelationship[] } | DocxPackageFailure {
  const relationships: DocxRelationship[] = [];

  const problem = walkXml(xml, limits, {
    onElement: (element) => {
      if (element.name !== 'Relationship') return null;

      const id = element.attributes['Id'];
      const type = element.attributes['Type'];
      const target = element.attributes['Target'];

      if (!isNonEmptyString(id) || !isNonEmptyString(type) || !isNonEmptyString(target)) {
        return 'docx_package_invalid';
      }

      relationships.push({
        id: id.trim(),
        type: type.trim(),
        target: target.trim(),
        targetMode: (element.attributes['TargetMode'] ?? '').trim(),
      });

      if (relationships.length > limits.maxRelationships) return 'docx_limit_exceeded';

      return null;
    },
  });

  if (problem) return problem;

  return { ok: true, relationships };
}

/** A non-empty, non-blank string — the shape every required XML attribute has to have. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Removes ONE leading slash, which is how OPC writes a part name inside a relationship target. */
function stripLeadingSlash(value: string): string {
  return value.startsWith('/') ? value.slice(1) : value;
}

/**
 * The three parts this phase reads, plus the counts a sanitized log line and the phase's evidence may quote.
 *
 * IT CARRIES NO PACKAGE OBJECT AND NO ENTRY TABLE. The caller gets the main document's BYTES and the facts it needs to
 * describe the package; it does not get a handle it could use to read a fourth part. That is the allowlist stated as a
 * return type rather than as a promise.
 */
export interface DocxPackageContents {
  readonly contentTypes: DocxContentTypes;
  readonly relationships: readonly DocxRelationship[];
  /** The main document part's name, exactly as the package spells it. Never a path, never a storage key. */
  readonly documentPartName: string;
  readonly documentXml: Buffer;
  readonly entryCount: number;
  /** The total of the parts this reader inflated, which is what the inflated-bytes budget was spent on. */
  readonly inflatedBytes: number;
  readonly skippedDirectories: number;
}

export type DocxPackageResult =
  { readonly ok: true; readonly contents: DocxPackageContents } | DocxPackageFailure;

/**
 * THE WHOLE PACKAGE READ, IN THE ORDER OF ITS COSTS — and in the order of its refusals.
 *
 * THE SEQUENCE IS THE DESIGN:
 *
 *   1. SIZE, on the measured length. Nothing is read from an object this phase will never open.
 *   2. OLE, before ZIP: a Compound File is a legacy `.doc` or an encrypted Office package, and calling it "not a ZIP"
 *      would send an operator looking for the wrong problem.
 *   3. ZIP SIGNATURE, then the CENTRAL DIRECTORY — the only part of a ZIP that can be judged without inflating.
 *   4. MACRO, from the entry NAMES, before any XML is parsed: a `vbaProject.bin` is decisive on its own, and reading it
 *      as an ordinary package first would mean parsing a file this phase has already decided to refuse. (The
 *      content-type check below repeats it, because a package can declare macro-enabled content without carrying the
 *      project, and both facts matter.)
 *   5. `[Content_Types].xml`, then `_rels/.rels`, each inflated under the remaining budget and parsed with DTD and
 *      entity refusal.
 *   6. THE MAIN PART, resolved FROM THE RELATIONSHIP rather than assumed, then its declared content type, then its
 *      bytes.
 *
 * STEP 6 IS THE ONE THAT MATTERS MOST FOR CORRECTNESS. The document part is not hard-coded to `word/document.xml`: the
 * package's own `officeDocument` relationship says where it is, exactly as a conforming reader does it, and the name it
 * resolves to is then required to be a part this directory declared AND to be declared as the wordprocessingml main
 * type. A package that puts an arbitrary XML file at `word/document.xml` while declaring it something else is refused,
 * and a package that puts a real document somewhere else is read — which is what the standards ask for.
 *
 * TWO RELATIONSHIPS NAMING A DOCUMENT ARE REFUSED AS AMBIGUOUS. A `.docx` has exactly one; a second is a package
 * whose two readers would each pick a different "the" document.
 */
export function readDocxPackage(bytes: Buffer, limits: DocxPackageLimits): DocxPackageResult {
  if (bytes.length > limits.maxPackageBytes) return refuse('docx_size_limit_exceeded');

  if (hasOleSignature(bytes)) return refuse('docx_ole_container');
  if (!hasZipSignature(bytes)) return refuse('docx_signature_missing');

  const directory = readZipDirectory(bytes, limits);
  if (!directory.ok) return directory;

  for (const entry of directory.entries) {
    if (entry.key.endsWith(VBA_PROJECT_SUFFIX)) return refuse('docx_macro_enabled');
  }

  // The remaining budget for the three parts this phase inflates. Spent as it goes, so a package cannot declare three
  // individually-acceptable parts whose SUM is unbounded.
  let remaining = limits.maxInflatedBytes;
  let inflatedBytes = 0;

  const readPart = (entry: DocxZipEntry): DocxPartResult => {
    const allowance = Math.min(limits.maxEntryUncompressedBytes, remaining);
    const part = readZipEntry(bytes, entry, allowance);

    if (part.ok) {
      remaining -= part.data.length;
      inflatedBytes += part.data.length;
    }

    return part;
  };

  const contentTypesEntry = directory.byKey.get(CONTENT_TYPES_PART.toLowerCase());
  if (!contentTypesEntry) return refuse('docx_part_missing');

  const contentTypesBytes = readPart(contentTypesEntry);
  if (!contentTypesBytes.ok) return contentTypesBytes;

  const contentTypes = readContentTypes(contentTypesBytes.data, limits);
  if (!contentTypes.ok) return contentTypes;

  // A package that DECLARES a macro-enabled content type is macro-enabled even if its project part is elsewhere.
  if (contentTypes.contentTypes.declaresMacroEnabled) return refuse('docx_macro_enabled');

  const relationshipsEntry = directory.byKey.get(PACKAGE_RELATIONSHIPS_PART.toLowerCase());
  if (!relationshipsEntry) return refuse('docx_part_missing');

  const relationshipsBytes = readPart(relationshipsEntry);
  if (!relationshipsBytes.ok) return relationshipsBytes;

  const relationships = readRelationships(relationshipsBytes.data, limits);
  if (!relationships.ok) return relationships;

  const documentRelationships = relationships.relationships.filter(
    (relationship) => relationship.type === OFFICE_DOCUMENT_RELATIONSHIP
  );

  if (documentRelationships.length === 0) return refuse('docx_part_missing');
  if (documentRelationships.length > 1) return refuse('docx_package_invalid');

  const documentRelationship = documentRelationships[0];

  // AN EXTERNAL OFFICE-DOCUMENT RELATIONSHIP IS REFUSED, not resolved: it would name something outside the package,
  // and this phase reads exactly one container.
  if (documentRelationship.targetMode.toLowerCase() === 'external') {
    return refuse('docx_unsupported_feature');
  }

  const documentPartName = stripLeadingSlash(documentRelationship.target);

  if (!isAcceptablePartName(documentPartName, limits.maxPartNameLength)) {
    return refuse('docx_package_invalid');
  }

  const documentType = contentTypes.contentTypes.overrides.get(documentPartName.toLowerCase());

  if (documentType !== WORD_MAIN_CONTENT_TYPE) return refuse('docx_content_type_invalid');

  const documentEntry = directory.byKey.get(documentPartName.toLowerCase());
  if (!documentEntry) return refuse('docx_part_missing');

  const documentXml = readPart(documentEntry);
  if (!documentXml.ok) return documentXml;

  return {
    ok: true,
    contents: {
      contentTypes: contentTypes.contentTypes,
      relationships: relationships.relationships,
      documentPartName,
      documentXml: documentXml.data,
      entryCount: directory.entries.length,
      inflatedBytes,
      skippedDirectories: directory.skippedDirectories,
    },
  };
}
