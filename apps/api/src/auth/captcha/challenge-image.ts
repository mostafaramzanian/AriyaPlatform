import { deflateSync } from 'zlib';

/**
 * THE LOGIN CHALLENGE'S IMAGE, RENDERED AS PIXELS INSTEAD OF AS TEXT.
 *
 * WHAT WAS WRONG. The challenge was an SVG whose answer was written into it as six `<text>` elements:
 *
 *     <text ...>K</text><text ...>7</text>...
 *
 * The answer was also only ever stored server-side as a keyed HMAC, so the service *behaved* as if the
 * answer were secret — but the document handed to the browser contained it verbatim. One
 * `document.querySelector('svg').textContent` (or a plain `curl` of the challenge endpoint) recovered
 * it without ever rendering a pixel. The bot protection was reading the answer out loud.
 *
 * WHY A RASTER IS THE FIX AND NOT AN OBFUSCATION. There is no longer anything to read: the glyphs are
 * turned into pixels HERE, on the server, from a bitmap font, and the only textual thing that crosses the
 * wire is a base64 PNG. Scrambling the SVG (rotating it, splitting it into paths, base64-ing the text)
 * would have been obfuscation — the answer would still have been in the document, merely encoded, and
 * encoding is not a secret. This file contains no `<text>`, no font file, and no string of the answer.
 *
 * WHAT IT IS NOT. A raster challenge is a cost, not a wall: an OCR pass, or a template match against a
 * small bitmap font, raises the price of automation without making it impossible, and that limitation is
 * recorded rather than hidden. Server-verified third-party bot protection (Cloudflare Turnstile) is the
 * stronger mechanism and is the recommended next step; it is NOT in place because it needs an account, a
 * site/secret key pair, and a Content-Security-Policy allowance for an external script origin — none of
 * which exist in this deployment. See the acceptance report's remaining blockers.
 *
 * NO DEPENDENCY. There is no image library in this workspace (`sharp`, `canvas` and `resvg` are all
 * absent), so the PNG is encoded here: `zlib.deflateSync` for the pixel stream and a CRC32 table for the
 * chunk framing. 176x56 truecolour with filter 0 on every scanline — the simplest legal encoder, which is
 * also the one least likely to be subtly wrong.
 */

/** 5x7 glyphs for the challenge alphabet. `#` is ink, `.` is background. */
const GLYPH_ROWS: Record<string, readonly string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.###.'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '2': ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  '3': ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
};

/** Exported for the spec that proves every character the service can choose has a glyph. */
export function glyphFor(character: string): readonly string[] | undefined {
  return GLYPH_ROWS[character];
}

export const GLYPH_WIDTH = 5;
export const GLYPH_HEIGHT = 7;

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

/** One PNG chunk: length, type, data, CRC over (type + data). */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

/**
 * Encodes an RGB buffer as a PNG: 8 bits per channel, colour type 2 (truecolour), no interlace, and the
 * "none" filter on every scanline (a filter byte of 0 in front of each row is the whole per-row framing).
 */
export function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // colour type: truecolour
  header.writeUInt8(0, 10); // compression method: deflate
  header.writeUInt8(0, 11); // filter method
  header.writeUInt8(0, 12); // interlace: none

  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgb.copy(raw, rowStart + 1, y * stride, y * stride + stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The obsidian canvas the rest of the login surface is drawn on. */
const CANVAS_WIDTH = 176;
const CANVAS_HEIGHT = 56;
const BACKGROUND: readonly [number, number, number] = [0x0b, 0x0f, 0x19];
const BORDER: readonly [number, number, number] = [0x33, 0x41, 0x55];
const INK_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0x7d, 0xd3, 0xfc],
  [0x60, 0xa5, 0xfa],
  [0xa5, 0xb4, 0xfc],
  [0x22, 0xd3, 0xee],
  [0x93, 0xc5, 0xfd],
];

/** Seam for tests: a caller may supply the randomness, so a render can be repeated exactly. */
export type RandomInt = (maxExclusive: number) => number;

export interface RenderOptions {
  randomInt?: RandomInt;
}

/**
 * Draws the answer into an RGB canvas and encodes it as a PNG.
 *
 * THE DISTORTION IS DELIBERATELY MILD, for the same reason the SVG's was: the defence is the unguessable
 * server-side answer, not a person squinting at a puzzle. What varies per character is its scale, its
 * vertical placement and a per-row horizontal shear (what the eye reads as "slightly slanted"), plus
 * noise dots and two faint crossing strokes. Legible at a glance, and uniform enough that a person never
 * has to guess which glyph a pixel cluster was meant to be.
 */
export function renderChallengePng(answer: string, options: RenderOptions = {}): Buffer {
  const randomInt = options.randomInt ?? ((max: number) => Math.floor(Math.random() * max));
  const canvas = Buffer.alloc(CANVAS_WIDTH * CANVAS_HEIGHT * 3);

  const put = (x: number, y: number, color: readonly [number, number, number]) => {
    if (x < 0 || y < 0 || x >= CANVAS_WIDTH || y >= CANVAS_HEIGHT) return;
    const offset = (y * CANVAS_WIDTH + x) * 3;
    canvas[offset] = color[0];
    canvas[offset + 1] = color[1];
    canvas[offset + 2] = color[2];
  };

  for (let y = 0; y < CANVAS_HEIGHT; y++) {
    for (let x = 0; x < CANVAS_WIDTH; x++) put(x, y, BACKGROUND);
  }
  for (let x = 0; x < CANVAS_WIDTH; x++) {
    put(x, 0, BORDER);
    put(x, CANVAS_HEIGHT - 1, BORDER);
  }
  for (let y = 0; y < CANVAS_HEIGHT; y++) {
    put(0, y, BORDER);
    put(CANVAS_WIDTH - 1, y, BORDER);
  }

  const step = (CANVAS_WIDTH - 28) / Math.max(1, answer.length);

  for (let index = 0; index < answer.length; index++) {
    const glyph = GLYPH_ROWS[answer[index]];
    if (!glyph) continue;

    const scale = 3 + randomInt(2); // 3 or 4 device pixels per glyph pixel
    const cellWidth = GLYPH_WIDTH * scale;
    const baseX = Math.round(14 + index * step + (step - cellWidth) / 2) + randomInt(3) - 1;
    const baseY = Math.round((CANVAS_HEIGHT - GLYPH_HEIGHT * scale) / 2) + randomInt(5) - 2;
    const shear = randomInt(3) - 1; // -1, 0 or 1 pixel of slant per glyph row
    const ink = INK_COLORS[randomInt(INK_COLORS.length)];

    for (let row = 0; row < GLYPH_HEIGHT; row++) {
      const line = glyph[row];
      const rowShift = shear * (row - 3);
      for (let column = 0; column < GLYPH_WIDTH; column++) {
        if (line[column] !== '#') continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            put(baseX + column * scale + dx + rowShift, baseY + row * scale + dy, ink);
          }
        }
      }
    }
  }

  // Noise: scattered lit pixels, never dense enough to hide a glyph.
  for (let i = 0; i < 90; i++) {
    put(
      randomInt(CANVAS_WIDTH),
      randomInt(CANVAS_HEIGHT),
      INK_COLORS[randomInt(INK_COLORS.length)]
    );
  }

  // Two faint crossing strokes, walked one pixel at a time: a perfectly straight line would be trivial
  // for an OCR pass to filter out, which is exactly what it must not be.
  for (let stroke = 0; stroke < 2; stroke++) {
    let y = 6 + randomInt(CANVAS_HEIGHT - 12);
    const drift = randomInt(3) - 1;
    for (let x = 4; x < CANVAS_WIDTH - 4; x++) {
      put(x, y, BORDER);
      y += drift;
      if (y < 2 || y > CANVAS_HEIGHT - 3) y -= drift * 2;
    }
  }

  return encodePng(CANVAS_WIDTH, CANVAS_HEIGHT, canvas);
}

/** The `image` field the endpoint returns: a PNG the browser can put straight into `<img src>`. */
export function renderChallengeDataUrl(answer: string, options: RenderOptions = {}): string {
  return `data:image/png;base64,${renderChallengePng(answer, options).toString('base64')}`;
}

export const CHALLENGE_IMAGE_WIDTH = CANVAS_WIDTH;
export const CHALLENGE_IMAGE_HEIGHT = CANVAS_HEIGHT;
