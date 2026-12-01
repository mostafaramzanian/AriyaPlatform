import { deflateRawSync } from 'node:zlib';

/**
 * A deterministic, bounded, WRITE-ONLY ZIP writer (R2.2).
 *
 * WHY THIS EXISTS INSTEAD OF A LIBRARY. The repository's ZIP-capable packages (`jszip`,
 * `archiver`, `zip-stream`) arrive transitively through `exceljs` and `docx`; none is a declared
 * dependency of `apps/api`, and a dossier package must not become the first production consumer of
 * a package nobody declared. The format needed here is small and completely specified — stored or
 * deflated entries, no ZIP64, no encryption, no streaming from disk — and the properties that
 * matter for a *document package* are ones a general-purpose archiver makes hard to state:
 *
 *   · DETERMINISTIC BYTES. Every entry gets the same fixed DOS timestamp unless a caller supplies
 *     one, entries are written in insertion order, and DEFLATE runs with fixed options. The same
 *     input therefore produces the same archive, byte for byte, which is what makes a manifest hash
 *     meaningful and an artifact reproducible.
 *
 *   · BOUNDED BY CONSTRUCTION. The entry count and the total uncompressed size are checked before
 *     anything is appended, and a violation throws instead of growing the process's heap. The
 *     caller cannot "forget" to check.
 *
 *   · WRITE-ONLY, SO NO ZIP-SLIP SURFACE. Nothing is ever extracted. The archive is assembled from
 *     paths this process generates; `assertEntryPath` still refuses absolute paths, drive letters,
 *     `..` segments and control characters, because a path is later READ by a human being and by
 *     whatever tool they open it with.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: ZIP64 (>4 GiB or >65535 entries), data descriptors, comments,
 * extra fields, encryption, directory entries. Each is refused explicitly rather than silently
 * mishandled.
 */

/** Refused before a byte is written: the archive would be unreadable, not merely large. */
export class ZipArchiveLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipArchiveLimitError';
  }
}

export const ZIP_MAX_ENTRIES = 4_000;
export const ZIP_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const ZIP_MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** The DOS epoch used when a caller does not pin a timestamp: 1980-01-01 00:00:00, the format's floor. */
const DOS_EPOCH = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE 802.3), the checksum every ZIP reader verifies. Exported so a test can pin it. */
export function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

interface DosStamp {
  time: number;
  date: number;
}

/**
 * A DOS timestamp. Years are clamped to the format's range (1980–2107) rather than wrapped: a
 * wrapped date is a silently wrong date, and this archive is evidence.
 */
function dosStamp(when: Date): DosStamp {
  const year = Math.min(Math.max(when.getUTCFullYear(), 1980), 2107);
  const date = ((year - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();
  const time =
    (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
  return { time, date };
}

/**
 * The one place an archive path is accepted.
 *
 * A path that escapes its own folder is the classic Zip-Slip shape, and it is rejected here even
 * though this writer never extracts anything: a reader who opens the archive should not find
 * `../../etc/passwd` inside it.
 */
export function assertEntryPath(path: string): string {
  if (typeof path !== 'string' || path.length === 0)
    throw new ZipArchiveLimitError('ZIP_PATH_EMPTY');
  if (path.length > 512) throw new ZipArchiveLimitError('ZIP_PATH_TOO_LONG');
  /* eslint-disable-next-line no-control-regex -- the control characters ARE the thing being refused */
  if (/[\u0000-\u001f\u007f]/.test(path))
    throw new ZipArchiveLimitError('ZIP_PATH_CONTROL_CHARACTER');
  if (path.startsWith('/') || path.startsWith('\\')) {
    throw new ZipArchiveLimitError('ZIP_PATH_ABSOLUTE');
  }
  if (/^[A-Za-z]:/.test(path)) throw new ZipArchiveLimitError('ZIP_PATH_DRIVE_LETTER');
  if (path.includes('\\')) throw new ZipArchiveLimitError('ZIP_PATH_BACKSLASH');
  /* `..` anywhere as a segment, and a leading/trailing separator would produce an empty segment. */
  if (path.split('/').some((segment) => segment === '..' || segment === '.' || segment === '')) {
    throw new ZipArchiveLimitError('ZIP_PATH_TRAVERSAL');
  }
  return path;
}

const CRC32_SENTINEL = crc32(Buffer.from('123456789', 'latin1'));
if (CRC32_SENTINEL !== 0xcbf43926) {
  /* Fail at import, not at the first archive: a wrong CRC table produces files every reader rejects. */
  throw new ZipArchiveLimitError('ZIP_CRC32_TABLE_INVALID');
}

export interface ZipAddOptions {
  /** This entry's timestamp. Defaults to the archive's pinned timestamp, not to "now". */
  mtime?: Date;
  /**
   * `DEFLATE` (default) deflates and keeps the smaller of the two bodies — a PDF is already
   * compressed, so storing it verbatim is usually the smaller archive. `STORE` never deflates.
   */
  compression?: 'STORE' | 'DEFLATE';
}

interface CentralRecord {
  name: Buffer;
  crc: number;
  compressed: number;
  uncompressed: number;
  method: number;
  stamp: DosStamp;
  offset: number;
}

/**
 * The builder. `add()` as many times as needed, then `finish()` once.
 *
 * IT IS NOT REUSABLE AFTER `finish()`: the returned buffer is what gets hashed into a manifest, and
 * an archive that could grow afterwards would make that hash a lie.
 */
export class ZipArchive {
  private readonly chunks: Buffer[] = [];
  private readonly central: CentralRecord[] = [];
  private readonly names = new Set<string>();
  private offset = 0;
  private rawBytes = 0;
  private finished = false;

  constructor(private readonly defaultTimestamp: Date = DOS_EPOCH) {}

  get entryCount(): number {
    return this.central.length;
  }

  /** The total UNCOMPRESSED size — the number the caller's budget is about. */
  get uncompressedBytes(): number {
    return this.rawBytes;
  }

  add(path: string, data: Buffer, options: ZipAddOptions = {}): void {
    if (this.finished) throw new ZipArchiveLimitError('ZIP_ALREADY_FINISHED');

    const name = assertEntryPath(path);
    if (this.names.has(name)) throw new ZipArchiveLimitError('ZIP_PATH_DUPLICATE');
    if (data.length > ZIP_MAX_ENTRY_BYTES) throw new ZipArchiveLimitError('ZIP_ENTRY_TOO_LARGE');
    if (this.central.length >= ZIP_MAX_ENTRIES)
      throw new ZipArchiveLimitError('ZIP_TOO_MANY_ENTRIES');
    if (this.rawBytes + data.length > ZIP_MAX_TOTAL_BYTES)
      throw new ZipArchiveLimitError('ZIP_TOO_LARGE');

    let method = 0;
    let body = data;
    if ((options.compression ?? 'DEFLATE') === 'DEFLATE' && data.length > 0) {
      const deflated = deflateRawSync(data, { level: 9 });
      if (deflated.length < data.length) {
        method = 8;
        body = deflated;
      }
    }

    const nameBuffer = Buffer.from(name, 'utf8');
    const stamp = dosStamp(options.mtime ?? this.defaultTimestamp);
    const crc = crc32(data);

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); // local file header signature
    header.writeUInt16LE(20, 4); // version needed: 2.0 (deflate)
    header.writeUInt16LE(0x0800, 6); // general purpose flags: bit 11 = UTF-8 names
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(stamp.time, 10);
    header.writeUInt16LE(stamp.date, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuffer.length, 26);
    header.writeUInt16LE(0, 28); // extra field length

    const offset = this.offset;
    this.chunks.push(header, nameBuffer, body);
    this.offset += header.length + nameBuffer.length + body.length;
    this.rawBytes += data.length;
    this.names.add(name);
    this.central.push({
      name: nameBuffer,
      crc,
      compressed: body.length,
      uncompressed: data.length,
      method,
      stamp,
      offset,
    });
  }

  /** The archive bytes: the concatenated locals, the central directory, the end record. */
  finish(): Buffer {
    if (this.finished) throw new ZipArchiveLimitError('ZIP_ALREADY_FINISHED');

    const centralOffset = this.offset;
    let centralSize = 0;

    for (const record of this.central) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0); // central directory header signature
      header.writeUInt16LE(20, 4); // version made by
      header.writeUInt16LE(20, 6); // version needed
      header.writeUInt16LE(0x0800, 8);
      header.writeUInt16LE(record.method, 10);
      header.writeUInt16LE(record.stamp.time, 12);
      header.writeUInt16LE(record.stamp.date, 14);
      header.writeUInt32LE(record.crc, 16);
      header.writeUInt32LE(record.compressed, 20);
      header.writeUInt32LE(record.uncompressed, 24);
      header.writeUInt16LE(record.name.length, 28);
      header.writeUInt16LE(0, 30); // extra
      header.writeUInt16LE(0, 32); // comment
      header.writeUInt16LE(0, 34); // disk number
      header.writeUInt16LE(0, 36); // internal attributes
      header.writeUInt32LE(0, 38); // external attributes
      header.writeUInt32LE(record.offset, 42);
      this.chunks.push(header, record.name);
      centralSize += header.length + record.name.length;
    }

    if (centralOffset + centralSize > 0xffffffff) {
      throw new ZipArchiveLimitError('ZIP_NEEDS_ZIP64');
    }

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); // end of central directory signature
    end.writeUInt16LE(0, 4); // this disk
    end.writeUInt16LE(0, 6); // disk with the central directory
    end.writeUInt16LE(this.central.length, 8);
    end.writeUInt16LE(this.central.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralOffset, 16);
    end.writeUInt16LE(0, 20); // comment length

    this.chunks.push(end);
    this.finished = true;
    return Buffer.concat(this.chunks);
  }
}
