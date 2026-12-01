import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';
import {
  ZIP_MAX_ENTRIES,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES,
  ZipArchive,
} from './zip-archive';

/**
 * R2.5.1 — THE 256 MiB CEILING, MEASURED AT ITS EXACT EDGE RATHER THAN DESCRIBED.
 *
 * R2.2 declared `ZIP_MAX_TOTAL_BYTES = 256 * 1024 * 1024` and R2.2..R2.5 tested the writer's
 * SHAPE (CRC, determinism, paths, the entry budget) but never its byte ceiling: every existing
 * test used fragments of a few bytes, so the one number a "bounded archive" promise actually
 * rests on was never executed. R2.5 recorded that as an open gate and it is closed here.
 *
 * WHAT "THE CEILING" TURNS OUT TO MEAN — read off `add()`, not assumed:
 *
 *     if (data.length > ZIP_MAX_ENTRY_BYTES)     throw ZIP_ENTRY_TOO_LARGE
 *     if (this.central.length >= ZIP_MAX_ENTRIES) throw ZIP_TOO_MANY_ENTRIES
 *     if (this.rawBytes + data.length > ZIP_MAX_TOTAL_BYTES) throw ZIP_TOO_LARGE
 *
 * `rawBytes` accumulates `data.length` — the UNCOMPRESSED length of everything offered to `add()`.
 * So the cap binds **cumulative uncompressed input bytes**. It does NOT bind the finished
 * archive's size, and the at-limit case below asserts that difference explicitly: a STORE package
 * of exactly 256 MiB of input finishes LARGER than 256 MiB, because the local headers, the central
 * directory and the end record are not part of the ceiling. A reader who assumed "the file will
 * never exceed 256 MiB" would be wrong by a few hundred bytes, and now the suite says so.
 *
 * THE ORDER OF THE THREE CHECKS IS ALSO A FACT WORTH PINNING. The per-entry check runs FIRST, so
 * an entry of 64 MiB + 1 reports `ZIP_ENTRY_TOO_LARGE` and never reaches the total-byte check:
 * it is impossible to cross the 256 MiB ceiling with a single `add()`. Four whole 64 MiB entries
 * are needed to sit exactly on it (`4 * ZIP_MAX_ENTRY_BYTES === ZIP_MAX_TOTAL_BYTES`, asserted),
 * which is why every boundary case here is four entries.
 *
 * THE READER IS INDEPENDENT OF THE WRITER. `verifyArchive` below walks the EOCD, the central
 * directory and each local header by hand and checks every entry with `node:zlib`'s `crc32` — a
 * C implementation this repository does not own. It deliberately does NOT use `jszip` (which
 * `zip-archive.spec.ts` already uses for the small-archive shape tests): a 256 MiB archive is
 * exactly the input a general-purpose archiver holds several copies of, and the point of this
 * suite is to measure the writer, not a library's memory profile.
 *
 * MEMORY, STATED BECAUSE IT IS PART OF THE MEASUREMENT. `BLOCK` is ONE 64 MiB allocation, reused
 * by every case and by every one of the four entries (the writer keeps a reference, it does not
 * copy), and `SHORT` is a `subarray` VIEW of it, so the "one byte below" case allocates nothing.
 * The largest transient is the `Buffer.concat` in `finish()` (~256 MiB).
 */

/** `node:zlib.crc32` (Node >= 22.2) — typed locally so an older @types/node cannot hide it. */
const nodeCrc32 = (zlib as unknown as { crc32?: (data: Uint8Array) => number }).crc32;

const MIB = 1024 * 1024;
const ENTRY = ZIP_MAX_ENTRY_BYTES; // 67,108,864
const LIMIT = ZIP_MAX_TOTAL_BYTES; // 268,435,456

/** The pinned DOS timestamp, so two builds of the same input are byte-for-byte identical. */
const FIXED = new Date(Date.UTC(2026, 11, 1, 8, 30, 0));

/** ONE allocation for the whole suite: 64 MiB of a value DEFLATE cannot shrink, so STORE is used. */
const BLOCK = Buffer.alloc(ENTRY, 0x41);
/** A view, not a copy: the exact "one byte below the per-entry maximum" entry. */
const SHORT = BLOCK.subarray(0, ENTRY - 1);
/** A cheap view for the determinism case, which does not need to be 256 MiB to be meaningful. */
const SMALL = BLOCK.subarray(0, 8 * MIB);

const PATHS = ['bulk/0.bin', 'bulk/1.bin', 'bulk/2.bin', 'bulk/3.bin'];

interface CentralEntry {
  name: string;
  crc: number;
  compressed: number;
  uncompressed: number;
  method: number;
  offset: number;
}

/** The end-of-central-directory record must be the LAST 22 bytes of the file. */
function locateEocd(zip: Buffer): number {
  const at = zip.length - 22;
  if (at < 0 || zip.readUInt32LE(at) !== 0x06054b50) {
    throw new Error('no end-of-central-directory record at the tail of the archive');
  }
  return at;
}

/** Walk the central directory by its own recorded offsets — no library, no trust. */
function readCentralDirectory(zip: Buffer): CentralEntry[] {
  const eocd = locateEocd(zip);
  const count = zip.readUInt16LE(eocd + 10);
  let cursor = zip.readUInt32LE(eocd + 16);
  const entries: CentralEntry[] = [];

  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error(`bad central-directory signature at offset ${cursor}`);
    }
    const nameLength = zip.readUInt16LE(cursor + 28);
    const extraLength = zip.readUInt16LE(cursor + 30);
    const commentLength = zip.readUInt16LE(cursor + 32);
    entries.push({
      method: zip.readUInt16LE(cursor + 10),
      crc: zip.readUInt32LE(cursor + 16),
      compressed: zip.readUInt32LE(cursor + 20),
      uncompressed: zip.readUInt32LE(cursor + 24),
      name: zip.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8'),
      offset: zip.readUInt32LE(cursor + 42),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The stored bytes of one entry, located through the local header at the recorded offset. */
function readLocalBody(zip: Buffer, entry: CentralEntry): Buffer {
  const at = entry.offset;
  if (zip.readUInt32LE(at) !== 0x04034b50) {
    throw new Error(`bad local-file-header signature for ${entry.name} at offset ${at}`);
  }
  const nameLength = zip.readUInt16LE(at + 26);
  const extraLength = zip.readUInt16LE(at + 28);
  const start = at + 30 + nameLength + extraLength;
  return zip.subarray(start, start + entry.compressed);
}

/**
 * Opens the archive with the hand-written reader and requires every entry to be the exact bytes
 * that were offered, with a CRC this suite computed independently.
 */
function verifyArchive(
  zip: Buffer,
  expected: ReadonlyArray<{ name: string; bytes: Buffer }>
): void {
  const entries = readCentralDirectory(zip);
  expect(entries.map((entry) => entry.name)).toEqual(expected.map((item) => item.name));

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const body = readLocalBody(zip, entry);
    /*
     * ONE OBJECT COMPARISON PER ENTRY, not five separate assertions: the diff names the entry that
     * disagreed AND the field that disagreed, which is the diagnostic a five-assertion sequence
     * loses. This suite's `expect` takes no message argument (see `zip-archive.spec.ts`).
     */
    expect({
      name: entry.name,
      method: entry.method,
      uncompressed: entry.uncompressed,
      bodyLength: body.length,
      roundTrips: body.equals(expected[index].bytes),
      crc: entry.crc,
    }).toEqual({
      name: expected[index].name,
      method: 0,
      uncompressed: expected[index].bytes.length,
      bodyLength: expected[index].bytes.length,
      roundTrips: true,
      crc: nodeCrc32!(expected[index].bytes),
    });
  }
}

describe('ZipArchive — the byte ceiling at its exact edge (R2.5.1)', () => {
  jest.setTimeout(300_000);

  it('has a reader that is genuinely independent of the writer', () => {
    /* If the platform lost `node:zlib.crc32`, every CRC assertion below would be vacuous. */
    expect(typeof nodeCrc32).toBe('function');
    expect(nodeCrc32!(Buffer.from('123456789', 'latin1'))).toBe(0xcbf43926);
  });

  it('pins what the ceiling IS: cumulative uncompressed input, and 4 entries reach it exactly', () => {
    expect(LIMIT).toBe(256 * MIB);
    expect(ENTRY).toBe(64 * MIB);
    /* No rounding, no slack: the only way to sit on the ceiling is four whole entries. */
    expect(4 * ENTRY).toBe(LIMIT);
    expect(BLOCK.length).toBe(ENTRY);
    expect(SHORT.length).toBe(ENTRY - 1);
  });

  it('ACCEPTS one byte below the ceiling, and the archive reopens to the exact bytes', () => {
    const archive = new ZipArchive(FIXED);
    archive.add(PATHS[0], BLOCK, { compression: 'STORE' });
    archive.add(PATHS[1], BLOCK, { compression: 'STORE' });
    archive.add(PATHS[2], BLOCK, { compression: 'STORE' });
    archive.add(PATHS[3], SHORT, { compression: 'STORE' });

    expect(archive.entryCount).toBe(4);
    expect(archive.uncompressedBytes).toBe(LIMIT - 1);

    const zip = archive.finish();
    verifyArchive(zip, [
      { name: PATHS[0], bytes: BLOCK },
      { name: PATHS[1], bytes: BLOCK },
      { name: PATHS[2], bytes: BLOCK },
      { name: PATHS[3], bytes: SHORT },
    ]);
  });

  it('ACCEPTS exactly the ceiling, and the finished archive is LARGER than the ceiling', () => {
    const archive = new ZipArchive(FIXED);
    for (const path of PATHS) archive.add(path, BLOCK, { compression: 'STORE' });

    expect(archive.uncompressedBytes).toBe(LIMIT);

    const zip = archive.finish();
    verifyArchive(
      zip,
      PATHS.map((name) => ({ name, bytes: BLOCK }))
    );

    /*
     * THE SEMANTIC ASSERTION. The ceiling is on INPUT, not on the artifact: 4 local headers, the
     * central directory and the end record are outside it. A consumer that sizes a buffer or a
     * timeout from `ZIP_MAX_TOTAL_BYTES` alone is short by this much, and the number is now pinned.
     */
    expect(zip.length).toBeGreaterThan(LIMIT);
    expect(zip.length - LIMIT).toBeLessThan(64 * 1024);

    /* ZIP32 still describes it: 4 entries, no ZIP64 locator (0x07064b50) anywhere. */
    const eocd = locateEocd(zip);
    expect({
      entriesOnDisk: zip.readUInt16LE(eocd + 8),
      entriesTotal: zip.readUInt16LE(eocd + 10),
      zip64LocatorOffset: zip.indexOf(Buffer.from([0x50, 0x4b, 0x06, 0x07])),
    }).toEqual({ entriesOnDisk: 4, entriesTotal: 4, zip64LocatorOffset: -1 });
  });

  it('REFUSES one byte above the ceiling, and appends nothing to the archive', () => {
    const archive = new ZipArchive(FIXED);
    for (const path of PATHS) archive.add(path, BLOCK, { compression: 'STORE' });
    expect(archive.uncompressedBytes).toBe(LIMIT);

    expect(() => archive.add('bulk/one-byte-too-many.bin', Buffer.from('x'))).toThrow(
      /ZIP_TOO_LARGE/
    );

    /* A refusal that had already grown the archive would be a refusal that lied. */
    expect(archive.uncompressedBytes).toBe(LIMIT);
    expect(archive.entryCount).toBe(4);

    /* The archive still finishes, and still contains exactly the four accepted entries. */
    verifyArchive(
      archive.finish(),
      PATHS.map((name) => ({ name, bytes: BLOCK }))
    );
  });

  it('applies the per-entry ceiling SEPARATELY, and it is checked before the total', () => {
    const oversize = Buffer.alloc(ENTRY + 1, 0x41);

    const archive = new ZipArchive(FIXED);
    /* 64 MiB + 1 cannot be stored at all — reported as the ENTRY limit, not the total limit. */
    expect(() => archive.add('huge.bin', oversize, { compression: 'STORE' })).toThrow(
      /ZIP_ENTRY_TOO_LARGE/
    );
    /* ...and the archive is still empty and still usable, so the refusal left no trace. */
    expect(archive.entryCount).toBe(0);
    expect(archive.uncompressedBytes).toBe(0);
    expect(() => archive.add('huge.bin', BLOCK, { compression: 'STORE' })).not.toThrow();
    expect(archive.uncompressedBytes).toBe(ENTRY);
  });

  it('applies the entry-count ceiling SEPARATELY, one entry before the wall', () => {
    const archive = new ZipArchive(FIXED);
    for (let index = 0; index < ZIP_MAX_ENTRIES; index += 1) {
      archive.add(`count/${index}.txt`, Buffer.from('x'), { compression: 'STORE' });
    }
    expect(archive.entryCount).toBe(ZIP_MAX_ENTRIES);

    expect(() => archive.add('count/one-too-many.txt', Buffer.from('x'))).toThrow(
      /ZIP_TOO_MANY_ENTRIES/
    );
    expect(archive.entryCount).toBe(ZIP_MAX_ENTRIES);
  });

  it('is byte-for-byte deterministic at scale, so a manifest hash over a large package is true', () => {
    const build = () => {
      const archive = new ZipArchive(FIXED);
      for (const path of PATHS) archive.add(path, SMALL, { compression: 'STORE' });
      return createHash('sha256').update(archive.finish()).digest('hex');
    };
    expect(build()).toBe(build());
  });
});