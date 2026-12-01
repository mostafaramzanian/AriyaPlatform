import { inflateRawSync } from 'node:zlib';
import {
  ZIP_MAX_ENTRIES,
  ZipArchive,
  ZipArchiveLimitError,
  assertEntryPath,
  crc32,
} from './zip-archive';

/**
 * R2.2 — the archive format, proven by an INDEPENDENT READER.
 *
 * Writing a ZIP writer and then reading its output back with the same code proves only that the code
 * is self-consistent. The reader here is `jszip` — an implementation this repository already carries
 * (as a dependency of `exceljs` and `docx`) and that this suite uses **as a test-only reader**: it is
 * not a dependency of `apps/api`, and nothing in production imports it. If it can open the archive
 * and hand back the exact bytes, the central directory, the CRCs and the deflate streams are right.
 *
 * The one thing a reader cannot prove is determinism; that is asserted by building the same archive
 * twice and comparing, and by pinning the timestamp that would otherwise make it vary.
 */
const FIXED = new Date(Date.UTC(2026, 11, 1, 8, 30, 0));

/** The end-of-central-directory record must END the file — exactly 22 bytes from the tail. */
const hasEocd = (zip: Buffer) =>
  zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) === zip.length - 22;

describe('ZipArchive (R2.2)', () => {
  it('computes the standard CRC-32 vector', () => {
    expect(crc32(Buffer.from('123456789', 'latin1'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it('produces an archive a third-party reader can open, with the exact bytes back', async () => {
    const { default: JSZip } = await import('jszip');
    const archive = new ZipArchive(FIXED);
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 1, projectCount: 2 }), 'utf8');
    const body = Buffer.from('%PDF-1.7\nsecond file\n', 'latin1');

    archive.add('Manifest.json', manifest);
    archive.add('Projects/PRJ-0001/Project-Dossier.pdf', body);
    const bytes = archive.finish();

    expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(hasEocd(bytes)).toBe(true);
    expect(archive.entryCount).toBe(2);
    expect(archive.uncompressedBytes).toBe(manifest.length + body.length);

    const reopened = await JSZip.loadAsync(bytes);
    expect(Object.keys(reopened.files).sort()).toEqual([
      'Manifest.json',
      'Projects/PRJ-0001/Project-Dossier.pdf',
    ]);
    expect(await reopened.file('Manifest.json')!.async('nodebuffer')).toEqual(manifest);
    expect(
      await reopened.file('Projects/PRJ-0001/Project-Dossier.pdf')!.async('nodebuffer')
    ).toEqual(body);
  });

  it('is byte-for-byte deterministic for the same input, and varies only with the timestamp', () => {
    const build = (stamp: Date) => {
      const archive = new ZipArchive(stamp);
      archive.add('a.txt', Buffer.from('the same text', 'utf8'));
      archive.add('b.txt', Buffer.from('more text', 'utf8'));
      return archive.finish();
    };

    expect(build(FIXED).equals(build(FIXED))).toBe(true);
    expect(build(FIXED).equals(build(new Date(Date.UTC(2027, 0, 2))))).toBe(false);
  });

  it('keeps a UTF-8 file name intact for a reader (the flag bit, not a transliteration)', async () => {
    const { default: JSZip } = await import('jszip');
    const archive = new ZipArchive(FIXED);
    const name = 'Projects/PRJ-0002/اسناد-پروژه/قرارداد.pdf';
    archive.add(name, Buffer.from('%PDF-1.7 fa', 'latin1'));

    const reopened = await JSZip.loadAsync(archive.finish());
    expect(Object.keys(reopened.files)).toEqual([name]);
  });

  it('deflates text, stores what does not get smaller, and both reopen identically', async () => {
    const { default: JSZip } = await import('jszip');
    const repetitive = Buffer.from('aria dossier '.repeat(500), 'utf8');

    const compressed = new ZipArchive(FIXED);
    compressed.add('text.txt', repetitive);
    const compressedBytes = compressed.finish();
    expect(compressedBytes.length).toBeLessThan(repetitive.length);

    const stored = new ZipArchive(FIXED);
    stored.add('text.txt', repetitive, { compression: 'STORE' });
    const storedBytes = stored.finish();
    expect(storedBytes.length).toBeGreaterThan(compressedBytes.length);

    for (const bytes of [compressedBytes, storedBytes]) {
      const reopened = await JSZip.loadAsync(bytes);
      expect(await reopened.file('text.txt')!.async('nodebuffer')).toEqual(repetitive);
    }
  });

  it('writes a standard raw-DEFLATE stream that zlib itself inflates', () => {
    const payload = Buffer.from('x'.repeat(4096), 'utf8');
    const archive = new ZipArchive(FIXED);
    archive.add('x.txt', payload);
    const bytes = archive.finish();

    /* Local header is 30 bytes + name; method 8 means the body is raw deflate. */
    const nameLength = bytes.readUInt16LE(26);
    const compressedSize = bytes.readUInt32LE(18);
    expect(bytes.readUInt16LE(8)).toBe(8);
    const body = bytes.subarray(30 + nameLength, 30 + nameLength + compressedSize);
    expect(inflateRawSync(body)).toEqual(payload);
  });

  describe('paths it refuses (write-only, so Zip Slip has no extraction to reach)', () => {
    it.each([['..'], ['a/../../b'], ['/absolute'], ['C:/drive'], ['a\\b'], [''], ['./hidden']])(
      'refuses %p',
      (path) => {
        expect(() => assertEntryPath(path)).toThrow(ZipArchiveLimitError);
      }
    );

    it('refuses a control character in a path', () => {
      expect(() => assertEntryPath(`a${String.fromCharCode(0)}b`)).toThrow(ZipArchiveLimitError);
    });

    it('refuses a duplicate path rather than letting a reader pick one', () => {
      const archive = new ZipArchive(FIXED);
      archive.add('Manifest.json', Buffer.from('{}'));
      expect(() => archive.add('Manifest.json', Buffer.from('{}'))).toThrow(ZipArchiveLimitError);
    });
  });

  it('refuses to grow past its entry budget, and refuses to be reused after finish()', () => {
    const archive = new ZipArchive(FIXED);
    for (let i = 0; i < ZIP_MAX_ENTRIES; i++) archive.add(`f/${i}.txt`, Buffer.from('x'));
    expect(() => archive.add('one-too-many.txt', Buffer.from('x'))).toThrow(/ZIP_TOO_MANY_ENTRIES/);

    /* An archive whose hash goes into a manifest must not be able to grow after the hash is taken. */
    const small = new ZipArchive(FIXED);
    small.add('a.txt', Buffer.from('a'));
    small.finish();
    expect(() => small.add('b.txt', Buffer.from('b'))).toThrow(/ZIP_ALREADY_FINISHED/);
    expect(() => small.finish()).toThrow(/ZIP_ALREADY_FINISHED/);
  });

  it('produces a valid empty archive (the central directory is still there)', () => {
    const bytes = new ZipArchive(FIXED).finish();
    expect(bytes.length).toBe(22);
    expect(hasEocd(bytes)).toBe(true);
  });
});
