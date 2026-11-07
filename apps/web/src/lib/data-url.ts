/**
 * DECODING A `data:` URL LOCALLY — BECAUSE `fetch()` ON ONE IS A NETWORK REQUEST THE BROWSER REFUSES.
 *
 * THE DEFECT THIS REPLACES. The signature drawing surface produces its result as
 * `canvas.toDataURL('image/png')`, and the composer converted that string back into a `File` with
 * `await fetch(dataUrl)`. A `data:` URL is decoded by the browser itself, so it looks like a
 * harmless local operation — but it is still a FETCH, and every fetch is evaluated against the
 * page's Content-Security-Policy `connect-src` directive. This platform's edge publishes
 * `connect-src 'self' ws: wss:` deliberately (every browser call it makes is same-origin), and
 * `data:` is not in that list, so the request is BLOCKED before a socket is ever opened.
 *
 * MEASURED CONSEQUENCE, staging tunnel, Firefox: `TypeError: NetworkError when attempting to fetch
 * resource.` — shown verbatim by the «ذخیره امضا» modal, with NO request in the edge access log, NO
 * request in the API log and no error from the API at all. `next dev` serves no CSP, which is
 * precisely why the same code worked locally and failed through the public URL: the failure was
 * never in the API, the reverse proxy or the object store, and no amount of API-side debugging could
 * have found it.
 *
 * WHY NOT WIDEN THE POLICY INSTEAD. Adding `data:` to `connect-src` would authorize every script on
 * the page to start requests to `data:` URLs — a permanent policy relaxation bought to accommodate a
 * bug — and it would buy nothing: a signature image is bytes the page ALREADY HOLDS, so there is no
 * transport to authorize. Decoding in-process removes the dependency on any CSP, any proxy and any
 * browser's fetch behaviour, and it is faster (no URL parse, no blob hop, no base64 round trip
 * through the fetch pipeline).
 *
 * WHAT THIS MODULE IS NOT. It is not a general-purpose URL loader and it deliberately handles only
 * the `data:` scheme: any other value is refused loudly rather than silently turning into a request
 * whose target the caller did not think about.
 */

/**
 * The media type of a `data:` URL, lower-cased, with any `;base64` parameter removed.
 *
 * `data:` URLs are `data:[<mediatype>][;base64],<data>`; a missing media type means
 * `text/plain;charset=US-ASCII` per RFC 2397, but for the one caller here (a PNG canvas dump) an
 * absent type is far more likely to be a malformed URL than a text file, so it is refused.
 */
function mediaTypeOf(header: string): string {
  const raw = header.slice('data:'.length);
  const semi = raw.indexOf(';');
  return (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
}

/**
 * Percent-encoded payload → bytes, byte-exactly.
 *
 * `decodeURIComponent` is deliberately NOT used here: it returns a STRING, whose characters would be
 * re-encoded by whatever consumes them next, so a UTF-8 payload (`%D8%B3` — the two bytes 0xD8 0xB3)
 * would take a detour through UTF-16 and could come back different. A data URL payload is a byte
 * string, so it is parsed as one: every `%XX` is a byte and every other character is its own ASCII
 * byte. (`TextEncoder` would work in a browser but is ABSENT in the jsdom test environment, and a
 * decoder that only works where it is convenient is not a decoder.)
 */
function bytesFromPercentEncoded(payload: string): Uint8Array {
  const bytes: number[] = [];

  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload[i];
    if (ch !== '%') {
      bytes.push(ch.charCodeAt(0) & 0xff);
      continue;
    }

    const hex = payload.slice(i + 1, i + 3);
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
      throw new Error('data: URL payload has a malformed percent-escape.');
    }
    bytes.push(parseInt(hex, 16));
    i += 2;
  }

  return new Uint8Array(bytes);
}

/**
 * Base64 → bytes, without assuming the input is clean.
 *
 * `atob` tolerates whitespace inside its argument and throws on a character outside the alphabet, so
 * the payload is stripped of whitespace first (a line-wrapped dump is legal) and a malformed body is
 * turned into a message a person can act on instead of `InvalidCharacterError`.
 */
function bytesFromBase64(payload: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(payload.replace(/\s+/g, ''));
  } catch {
    throw new Error('data: URL payload is not valid base64.');
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * The bytes of a `data:` URL, decoded in-process — no `fetch`, therefore no CSP directive applies.
 *
 * @param dataUrl a `data:<mediatype>[;base64],<payload>` URL. Anything else throws: this function
 *                exists to keep non-network bytes off the fetch pipeline, so silently accepting a
 *                `blob:` or `http(s):` URL (both of which genuinely are requests, and `blob:` is
 *                equally absent from `connect-src`) would move the same defect somewhere else.
 */
export function bytesFromDataUrl(dataUrl: string): { bytes: Uint8Array; mimeType: string } {
  const value = (dataUrl ?? '').trim();
  if (!value.startsWith('data:')) {
    throw new Error('Only a data: URL can be decoded here; use fetch for a real URL.');
  }

  const comma = value.indexOf(',');
  if (comma < 0) {
    throw new Error('Malformed data: URL (no comma separating header and payload).');
  }

  const header = value.slice(0, comma);
  const payload = value.slice(comma + 1);
  const mimeType = mediaTypeOf(header) || 'application/octet-stream';

  const bytes = /;base64$/i.test(header)
    ? bytesFromBase64(payload)
    : bytesFromPercentEncoded(payload);

  return { bytes, mimeType };
}

/**
 * A `File` built from a `data:` URL — the drop-in replacement for `fetch(dataUrl)` + `blob()`.
 *
 * The default name is the one the drawing surface has always used, and the type is taken from the
 * URL's own header rather than declared here: the API sniffs the magic bytes anyway
 * (`CorrespondenceSignatureService`), so a wrong type here could only ever mislead the person
 * looking at the failed request, never change what the server accepts.
 */
export function fileFromDataUrl(dataUrl: string, fileName = 'signature.png'): File {
  const { bytes, mimeType } = bytesFromDataUrl(dataUrl);

  /*
   * WHY THIS IS NOT THE ONE-LINER `new File([bytes], ...)`. `BlobPart` accepts
   * `ArrayBufferView<ArrayBuffer>`, while a `Uint8Array` is typed over `ArrayBufferLike` — which
   * includes `SharedArrayBuffer` — so the one-liner does not compile under `strict`. Copying into a
   * fresh `ArrayBuffer` is the type-correct way to state what is true anyway: the File owns its bytes
   * rather than viewing a buffer the decoder still holds, and the copy is a few kilobytes that never
   * leave the machine (which is the entire point of this module).
   */
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);

  return new File([buffer], fileName, { type: mimeType });
}
