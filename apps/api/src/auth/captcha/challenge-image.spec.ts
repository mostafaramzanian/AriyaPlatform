import { inflateSync } from 'zlib';
import { CaptchaService } from './captcha.service';
import {
  renderChallengePng,
  glyphFor,
  CHALLENGE_IMAGE_WIDTH,
  CHALLENGE_IMAGE_HEIGHT,
} from './challenge-image';

/**
 * THE CHALLENGE IMAGE'S CONTRACT — and the regression that matters most: NOTHING IN IT SPELLS THE ANSWER.
 *
 * The defect being closed was not "the image is ugly" or "OCR is too easy"; it was that the response to
 * `POST /auth/captcha/challenge` CONTAINED THE ANSWER as `<text>` nodes, so the bot protection could be
 * defeated by reading the response instead of solving it. These tests render real images and look at the
 * bytes, because that is the only place the difference between "secret" and "published" shows up.
 */

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Walks the PNG chunk framing, which is also how a malformed encoder is caught. */
function readChunks(png: Buffer): Array<{ type: string; data: Buffer }> {
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    chunks.push({ type, data: png.subarray(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }
  return chunks;
}

/** Deterministic randomness: always the first branch, so a render is reproducible inside a test. */
const noRandom = () => 0;

describe('challenge image', () => {
  it('produces a well-formed PNG of the size the login frame reserves', () => {
    const png = renderChallengePng('K7F3QM', { randomInt: noRandom });

    expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    const chunks = readChunks(png);
    expect(chunks.map((chunk) => chunk.type)).toEqual(['IHDR', 'IDAT', 'IEND']);

    const ihdr = chunks[0].data;
    expect(ihdr.readUInt32BE(0)).toBe(CHALLENGE_IMAGE_WIDTH);
    expect(ihdr.readUInt32BE(4)).toBe(CHALLENGE_IMAGE_HEIGHT);
    expect(ihdr.readUInt8(8)).toBe(8); // bit depth
    expect(ihdr.readUInt8(9)).toBe(2); // colour type: truecolour
  });

  it('inflates to exactly one filter byte plus an RGB triple per pixel', () => {
    const png = renderChallengePng('K7F3QM', { randomInt: noRandom });
    const idat = readChunks(png).find((chunk) => chunk.type === 'IDAT');
    expect(idat).toBeDefined();

    const raw = inflateSync(idat!.data);
    const stride = 1 + CHALLENGE_IMAGE_WIDTH * 3;
    expect(raw.length).toBe(CHALLENGE_IMAGE_HEIGHT * stride);
    // Filter 0 (none) in front of every scanline, which is what the encoder promises.
    for (let row = 0; row < CHALLENGE_IMAGE_HEIGHT; row++) {
      expect(raw[row * stride]).toBe(0);
    }
  });

  it('NEVER CONTAINS THE ANSWER — not as text, not as markup, not in the base64', () => {
    const answer = 'K7F3QM';
    const png = renderChallengePng(answer, { randomInt: noRandom });
    const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

    // The old implementation failed every one of these.
    expect(png.toString('latin1')).not.toContain(answer);
    expect(png.toString('latin1')).not.toContain('<text');
    expect(png.toString('latin1')).not.toContain('svg');
    expect(dataUrl).not.toContain(answer);
    // The individual glyphs are absent too, so a single-character leak would still fail.
    for (const character of answer) {
      expect(png.toString('latin1').includes(`>${character}<`)).toBe(false);
    }
  });

  it('draws ink: two different answers do not render the same image', () => {
    const first = renderChallengePng('K7F3QM', { randomInt: noRandom });
    const second = renderChallengePng('222222', { randomInt: noRandom });
    expect(first.equals(second)).toBe(false);

    const idat = readChunks(first).find((chunk) => chunk.type === 'IDAT')!;
    const raw = inflateSync(idat.data);
    const distinct = new Set<string>();
    for (let i = 0; i < raw.length; i += 3) distinct.add(`${raw[i]},${raw[i + 1]},${raw[i + 2]}`);
    // Background, border and at least one ink colour: a blank canvas would have one or two.
    expect(distinct.size).toBeGreaterThan(3);
  });

  it('has a glyph for every character the service can choose, so a challenge is always readable', () => {
    // The alphabet lives in the service and the bitmaps live in the renderer. A mismatch would draw an
    // invisible character — an unsolvable challenge, appearing only at random, which is the worst kind.
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (const character of alphabet) {
      const glyph = glyphFor(character);
      expect(Array.isArray(glyph)).toBe(true);
      expect(glyph).toHaveLength(7);
      for (const row of glyph!) expect(row).toHaveLength(5);
      expect(glyph!.join('')).toContain('#');
    }
    // The ambiguous glyphs the alphabet deliberately excludes are genuinely absent.
    expect(glyphFor('I')).toBeUndefined();
    expect(glyphFor('O')).toBeUndefined();
    expect(glyphFor('0')).toBeUndefined();
    expect(glyphFor('1')).toBeUndefined();
  });

  it('serves the challenge as a PNG data URL, not as markup', async () => {
    // The service-level contract the login form depends on: `<img src={image}>` has to be enough.
    const redis = {
      set: jest.fn(async (_key: string, _value: string, _mode: string, _ttl: number) => 'OK'),
      eval: jest.fn(),
    };
    const service = new CaptchaService(redis as never);

    const challenge = await service.createChallenge();
    expect(challenge.image.startsWith('data:image/png;base64,')).toBe(true);
    expect(challenge.image).not.toContain('<svg');
    expect(challenge.image).not.toContain('<text');

    const base64 = challenge.image.replace('data:image/png;base64,', '');
    expect(Buffer.from(base64, 'base64').subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);

    // What the server stores is a keyed verifier and an attempt budget — never the answer.
    const stored = redis.set.mock.calls[0][1] as string;
    expect(stored).toContain('"h"');
    expect(stored).not.toContain('svg');
    expect(stored.length).toBeLessThan(120);
  });
});
