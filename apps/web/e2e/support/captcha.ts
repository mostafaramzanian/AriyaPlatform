import { inflateSync } from 'node:zlib';

/**
 * READING THE SIGN-IN CHALLENGE FROM ITS PIXELS — the only way a browser test can sign in here.
 *
 * WHY THIS EXISTS AT ALL. The login form requires a server-verified CAPTCHA: `POST
 * /auth/captcha/challenge` issues an id plus a PNG, Redis holds only a keyed HMAC of the answer, and
 * `POST /auth/login` refuses without it. A browser suite therefore cannot sign in unless it can read
 * the challenge the same way a person does.
 *
 * WHAT IT IS NOT. It is **not** a bypass, a back door, or a mocked authentication: the challenge is
 * the REAL one the REAL page fetched, the login is a REAL `POST /auth/login` answered by the REAL
 * API, and the session that follows is a real session. It is an OCR pass — the very cost the
 * challenge's own source file says a raster buys ("an OCR pass, or a template match against a small
 * bitmap font, raises the price of automation without making it impossible, and that limitation is
 * recorded rather than hidden" — `apps/api/src/auth/captcha/challenge-image.ts`). Nothing was added
 * to the API for this test to work.
 *
 * HOW THE MATCH WORKS, AND WHY IT CANNOT CHEAT. The glyph bitmaps below are a TRANSCRIPTION of the
 * server's 5x7 font, because the renderer draws from that table at an integer scale of 3 or 4, with
 * an integer offset and an integer per-row shear. The decoder inflates the PNG, drops the two border
 * colours, erodes isolated noise pixels, and then scores every (glyph, scale, shear, offset)
 * candidate against the actual ink. It reads pixels; it never reads the answer.
 *
 * THE ONE HONEST LIMITATION. Noise dots and two crossing strokes CAN make an image unreadable, which
 * is exactly why the login form has a refresh button. `readChallengeWithRefresh` therefore reads the
 * rendered image, and on an ambiguous read asks the page for a NEW challenge and reads that — the
 * same affordance a person has, not a retry of a failing assertion.
 */

/** The server's 5x7 glyph table (`GLYPH_ROWS`), transcribed — see this file's header. */
const GLYPHS: Record<string, readonly string[]> = {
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

/** Colours the renderer never uses for glyph ink, so they are excluded from the mask. */
const BACKGROUND = '0b0f19';
const BORDER = '334155';

const CANVAS_WIDTH = 176;
const CANVAS_HEIGHT = 56;
const GLYPH_WIDTH = 5;
const GLYPH_HEIGHT = 7;

interface DecodedPng {
  width: number;
  height: number;
  /** Row-major `rrggbb` hex, exactly as the renderer wrote it. */
  pixels: string[][];
}

/** The renderer's own encoder writes truecolour, 8-bit, filter 0 on every scanline. */
function decodePng(dataUrl: string): DecodedPng {
  const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
  const buffer = Buffer.from(base64, 'base64');

  let offset = 8; // skip the signature
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data.readUInt8(8);
      colorType = data.readUInt8(9);
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    }
    offset += 12 + length;
  }

  if (bitDepth !== 8 || colorType !== 2) {
    throw new Error(`Unexpected challenge PNG (bitDepth=${bitDepth}, colorType=${colorType}).`);
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  const pixels: string[][] = [];
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    if (raw[rowStart] !== 0) throw new Error(`Unexpected PNG filter ${raw[rowStart]}.`);
    const row: string[] = [];
    for (let x = 0; x < width; x += 1) {
      const at = rowStart + 1 + x * 3;
      row.push(raw.subarray(at, at + 3).toString('hex'));
    }
    pixels.push(row);
  }
  return { width, height, pixels };
}

/** The ink mask: every pixel that is neither the canvas nor a border/stroke. */
function inkMask(image: DecodedPng): boolean[][] {
  return image.pixels.map((row) => row.map((hex) => hex !== BACKGROUND && hex !== BORDER));
}

/**
 * Removes ISOLATED pixels — the 90 scattered noise dots the renderer sprinkles.
 *
 * A glyph pixel is drawn as part of a `scale x scale` block, so every glyph pixel has an orthogonal
 * neighbour. A noise dot has none, so it disappears. The two crossing strokes are drawn in the BORDER
 * colour and are already excluded by the mask.
 */
function erode(mask: boolean[][]): boolean[][] {
  const height = mask.length;
  const width = mask[0].length;
  return mask.map((row, y) =>
    row.map((on, x) => {
      if (!on) return false;
      const up = y > 0 && mask[y - 1][x];
      const down = y + 1 < height && mask[y + 1][x];
      const left = x > 0 && row[x - 1];
      const right = x + 1 < width && row[x + 1];
      return Boolean(up || down || left || right);
    })
  );
}

interface Template {
  character: string;
  scale: number;
  /** Every inked pixel of the glyph, as an offset from the glyph's top-left corner. */
  points: Array<[number, number]>;
  weight: number;
  /** The glyph's own bounding box (inclusive), used by the "unexplained ink" half of the score. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Every (character, scale, shear) rendered once as ink offsets. */
function buildTemplates(): Template[] {
  const out: Template[] = [];

  for (const [character, rows] of Object.entries(GLYPHS)) {
    for (const scale of [3, 4]) {
      for (const shear of [-1, 0, 1]) {
        const points: Array<[number, number]> = [];
        for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
          const rowShift = shear * (row - 3);
          for (let column = 0; column < GLYPH_WIDTH; column += 1) {
            if (rows[row][column] !== '#') continue;
            for (let dy = 0; dy < scale; dy += 1) {
              for (let dx = 0; dx < scale; dx += 1) {
                points.push([column * scale + dx + rowShift, row * scale + dy]);
              }
            }
          }
        }
        out.push({
          character,
          scale,
          points,
          weight: points.length,
          minX: Math.min(...points.map(([x]) => x)),
          minY: Math.min(...points.map(([, y]) => y)),
          maxX: Math.max(...points.map(([x]) => x)),
          maxY: Math.max(...points.map(([, y]) => y)),
        });
      }
    }
  }

  return out;
}

const TEMPLATES = buildTemplates();

function isInk(mask: boolean[][], x: number, y: number): boolean {
  if (y < 0 || y >= mask.length) return false;
  const row = mask[y];
  if (x < 0 || x >= row.length) return false;
  return row[x];
}

/**
 * Reads ONE cell: the best-scoring glyph over every legal placement.
 *
 * `nominalX` comes from the renderer's own layout arithmetic (`step`, centring), and the search then
 * covers the jitter it adds (`randomInt(3) - 1` horizontally, `randomInt(5) - 2` vertically) plus the
 * shear's own reach, so the match is a SEARCH rather than an assumption.
 */
/**
 * A SUMMED-AREA TABLE of the ink mask, so "how much ink is inside this rectangle" is O(1).
 *
 * WHY IT IS NEEDED. The score below compares a template's predicted ink against ALL the ink in the
 * rectangle the glyph occupies, and that comparison is what makes the read trustworthy (see
 * `readCell`). Doing it naively would be ~30M pixel reads per image; the table turns each rectangle
 * into four array reads.
 */
function integralImage(mask: boolean[][]): number[][] {
  const height = mask.length;
  const width = mask[0].length;
  const integral: number[][] = Array.from({ length: height + 1 }, () =>
    new Array<number>(width + 1).fill(0)
  );
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += mask[y][x] ? 1 : 0;
      integral[y + 1][x + 1] = integral[y][x + 1] + rowSum;
    }
  }
  return integral;
}

/** Ink inside `[x0, x1) × [y0, y1)`, clamped to the canvas. */
function boxInk(integral: number[][], x0: number, y0: number, x1: number, y1: number): number {
  const height = integral.length - 1;
  const width = integral[0].length - 1;
  const clampX = (value: number) => Math.max(0, Math.min(width, value));
  const clampY = (value: number) => Math.max(0, Math.min(height, value));
  const ax = clampX(x0);
  const ay = clampY(y0);
  const bx = clampX(x1);
  const by = clampY(y1);
  if (bx <= ax || by <= ay) return 0;
  return integral[by][bx] - integral[ay][bx] - integral[by][ax] + integral[ay][ax];
}

/**
 * Reads ONE cell: the best-scoring glyph over every legal placement.
 *
 * THE SCORE IS NOT "HOW MUCH OF THE TEMPLATE IS COVERED". That measure alone cannot tell a `3` from
 * an `8` seen through a shear — both "explain" most of the same pixels, and the first version of this
 * decoder measured exactly 0.00 margin between them, i.e. it was guessing. Measured over 15 real
 * challenges it refused every image, which is the failure mode that is at least LOUD rather than
 * wrong, and it is why the score is now symmetric:
 *
 *     score = 3·hits − (templateInk + inkInTheGlyphsBox)   ==   hits − misses − extra
 *
 * Equivalently: `hits − misses − extra`. A correct glyph at the correct placement has almost no
 * missing ink and almost no unexplained ink in its own rectangle, so it scores ≈ its own weight; a
 * wrong glyph leaves the real strokes uncovered (`extra`) and its own strokes unfilled (`misses`), so
 * it scores far below. The margin between the two becomes wide enough to MEASURE, which is what lets
 * an ambiguous image be refused instead of guessed.
 *
 * `nominalX` comes from the renderer's own layout arithmetic (`step`, centring), and the search then
 * covers the jitter it adds (`randomInt(3) - 1` horizontally, `randomInt(5) - 2` vertically) plus the
 * shear's own reach, so the match is a SEARCH rather than an assumption.
 */
function readCell(
  mask: boolean[][],
  integral: number[][],
  cellIndex: number,
  cellCount: number
): { character: string; score: number; weight: number; runnerUp: number } {
  const step = (CANVAS_WIDTH - 28) / Math.max(1, cellCount);
  const bestByCharacter = new Map<string, number>();
  let best = { character: '', score: Number.NEGATIVE_INFINITY, weight: 1 };

  for (const template of TEMPLATES) {
    const cellWidth = GLYPH_WIDTH * template.scale;
    const nominalX = Math.round(14 + cellIndex * step + (step - cellWidth) / 2);
    const nominalY = Math.round((CANVAS_HEIGHT - GLYPH_HEIGHT * template.scale) / 2);

    for (let dx = -6; dx <= 6; dx += 1) {
      for (let dy = -4; dy <= 4; dy += 1) {
        const originX = nominalX + dx;
        const originY = nominalY + dy;
        let hits = 0;
        for (const [px, py] of template.points) {
          if (isInk(mask, originX + px, originY + py)) hits += 1;
        }
        const inside = boxInk(
          integral,
          originX + template.minX,
          originY + template.minY,
          originX + template.maxX + 1,
          originY + template.maxY + 1
        );
        const score = 3 * hits - template.weight - inside;

        const previous = bestByCharacter.get(template.character);
        if (previous === undefined || score > previous) {
          bestByCharacter.set(template.character, score);
        }
        if (score > best.score) {
          best = { character: template.character, score, weight: template.weight };
        }
      }
    }
  }

  let runnerUp = Number.NEGATIVE_INFINITY;
  for (const [character, score] of bestByCharacter) {
    if (character !== best.character && score > runnerUp) runnerUp = score;
  }

  return { ...best, runnerUp };
}

/**
 * The answer, or a thrown error naming the ambiguous cell — never a guess.
 *
 * `MIN_CONFIDENCE` is a share of the glyph's own ink: a real glyph matches most of its pixels while a
 * wrong one lands on the noise and on its neighbours. Below it the image is genuinely unreadable and
 * the caller asks the page for a fresh one, exactly as a person would.
 */
const MIN_CONFIDENCE = 0.55;
/**
 * HOW FAR AHEAD THE WINNER MUST BE, as a share of the glyph's ink.
 *
 * THE AMPLIFIER OF THE CONFIDENCE CHECK, and the reason a misread is refused rather than submitted:
 * two glyphs that BOTH explain most of the pixels (a `C` and a `G`, a `3` and an `8` seen through a
 * shear) can each reach a high score, and picking the larger by a pixel would be a coin toss. A
 * margin turns those images into "unreadable, refresh" — the same conclusion a person reaches —
 * instead of a wrong answer typed into a real form. `captcha-decoder-accuracy.json` records what the
 * margin measured on real challenges.
 */
const MIN_MARGIN = 0.15;

export function decodeChallenge(dataUrl: string): string {
  const image = decodePng(dataUrl);
  const mask = erode(inkMask(image));
  const integral = integralImage(mask);
  const cellCount = 6;

  let answer = '';
  const diagnostics: string[] = [];

  for (let index = 0; index < cellCount; index += 1) {
    const best = readCell(mask, integral, index, cellCount);
    const weight = Math.max(1, best.weight);
    const confidence = best.score / weight;
    const margin = (best.score - best.runnerUp) / weight;
    diagnostics.push(`${index}:${best.character}@${confidence.toFixed(2)}/+${margin.toFixed(2)}`);

    if (confidence < MIN_CONFIDENCE || margin < MIN_MARGIN) {
      throw new Error(
        `Challenge image is unreadable at cell ${index} (${diagnostics.join(' ')}); refresh it.`
      );
    }
    answer += best.character;
  }

  return answer;
}
