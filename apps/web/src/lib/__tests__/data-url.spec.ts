import { bytesFromDataUrl, fileFromDataUrl } from '../data-url';

/**
 * A DRAWN SIGNATURE IS BYTES THE PAGE ALREADY HOLDS — DECODING IT MUST NOT BECOME A REQUEST.
 *
 * The defect this suite locks down: the composer turned `canvas.toDataURL()` into a `File` with
 * `await fetch(dataUrl)`. A `data:` URL is decoded by the browser, but it is still a FETCH, so it is
 * still evaluated against the page's CSP `connect-src` — which the platform publishes as
 * `'self' ws: wss:` and which therefore blocks `data:`. On the public tunnel the "ذخیره امضا" modal
 * reported `NetworkError when attempting to fetch resource.` while the API, the reverse proxy and the
 * object store saw NOTHING. The guarantees below are what keep that from coming back:
 *   1. decoding is byte-exact (the API sniffs the PNG magic bytes, so a re-encode would be a bug),
 *   2. the result is a real `File` that a multipart upload accepts,
 *   3. NOTHING here calls `fetch` — the page must not need a CSP permission to read its own bytes.
 */

/** A 1×1 PNG — the smallest faithful stand-in for a canvas dump (`toDataURL('image/png')`). */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
const PNG_DATA_URL = `data:image/png;base64,${PNG_BASE64}`;
/** The 8-byte PNG signature the API validates before it accepts an upload. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe('bytesFromDataUrl / fileFromDataUrl', () => {
  it('decodes the payload byte-exactly, preserving the PNG signature', () => {
    const { bytes, mimeType } = bytesFromDataUrl(PNG_DATA_URL);

    expect(mimeType).toBe('image/png');
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes.slice(0, 8))).toEqual(PNG_MAGIC);
    // A length check is what catches an off-by-one or a string/byte mix-up inside the decoder.
    expect(bytes.length).toBe(atob(PNG_BASE64).length);
  });

  it('builds a File the multipart upload accepts, with the type taken from the URL', () => {
    const file = fileFromDataUrl(PNG_DATA_URL);

    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('signature.png');
    expect(file.type).toBe('image/png');
    expect(file.size).toBe(atob(PNG_BASE64).length);
  });

  it('honours an explicit file name and a media type that is not PNG', () => {
    const file = fileFromDataUrl('data:image/jpeg;base64,/9j/4AAQ', 'avatar.jpg');

    expect(file.name).toBe('avatar.jpg');
    expect(file.type).toBe('image/jpeg');
    // `/9j/4AAQ` is the start of every JFIF file and decodes to exactly six bytes; the byte-level
    // check is what proves the base64 padding was neither dropped nor counted as a byte.
    expect(file.size).toBe(6);
    expect(Array.from(bytesFromDataUrl('data:image/jpeg;base64,/9j/4AAQ').bytes)).toEqual([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10,
    ]);
  });

  it('never calls fetch — the page must not need a CSP connect-src entry for its own bytes', () => {
    const fetchSpy = jest.fn(() => {
      throw new Error('fetch() must not be used to decode a data: URL');
    });
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch;

    try {
      const file = fileFromDataUrl(PNG_DATA_URL);

      // The decode happened in-process: the File carries the PNG's bytes and nothing was requested.
      expect(file.size).toBe(atob(PNG_BASE64).length);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });

  it('survives a line-wrapped base64 payload', () => {
    const wrapped = `${PNG_BASE64.slice(0, 40)}\n${PNG_BASE64.slice(40, 80)}\r\n${PNG_BASE64.slice(80)}`;
    const { bytes } = bytesFromDataUrl(`data:image/png;base64,${wrapped}`);
    expect(Array.from(bytes.slice(0, 8))).toEqual(PNG_MAGIC);
  });

  it('decodes a percent-encoded (non-base64) payload byte-exactly, UTF-8 included', () => {
    // «سلام» in UTF-8 is d8 b3 d9 84 d8 a7 d9 85 — two bytes per Persian letter. This is the case
    // that a string round trip (`decodeURIComponent` + `TextEncoder`) would silently get wrong.
    const { bytes, mimeType } = bytesFromDataUrl('data:text/plain,%D8%B3%D9%84%D8%A7%D9%85');

    expect(mimeType).toBe('text/plain');
    expect(Array.from(bytes)).toEqual([0xd8, 0xb3, 0xd9, 0x84, 0xd8, 0xa7, 0xd9, 0x85]);
  });

  it('refuses a malformed percent-escape in a non-base64 payload', () => {
    expect(() => bytesFromDataUrl('data:text/plain,broken%2')).toThrow(
      'data: URL payload has a malformed percent-escape.'
    );
  });

  it('refuses a value that is not a data: URL, instead of turning it into a hidden request', () => {
    for (const notData of [
      'https://example.test/signature.png',
      'blob:http://localhost/1234',
      '/api/v1/correspondence/signatures/me',
      '',
    ]) {
      expect(() => bytesFromDataUrl(notData)).toThrow(
        'Only a data: URL can be decoded here; use fetch for a real URL.'
      );
    }
  });

  it('refuses a malformed data: URL instead of returning empty bytes', () => {
    expect(() => bytesFromDataUrl('data:image/png')).toThrow(
      'Malformed data: URL (no comma separating header and payload).'
    );
  });

  it('refuses an invalid base64 payload with an actionable message', () => {
    expect(() => bytesFromDataUrl('data:image/png;base64,!!!!')).toThrow(
      'data: URL payload is not valid base64.'
    );
  });

  it('falls back to a generic media type when the URL declares none', () => {
    const { bytes, mimeType } = bytesFromDataUrl('data:;base64,' + PNG_BASE64);
    expect(mimeType).toBe('application/octet-stream');
    expect(Array.from(bytes.slice(0, 8))).toEqual(PNG_MAGIC);
  });
});
