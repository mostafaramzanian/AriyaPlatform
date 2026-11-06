import sanitizeHtml from 'sanitize-html';
import { MAX_SEARCH_CONTENT_FIELD_LENGTH } from '../../platform/search-source/search-source.contract';

/**
 * PHASE SEARCH-CORRESPONDENCE-2: THE LETTER BODY, AS READABLE TEXT.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The letter body is stored as SANITIZED RICH TEXT (`Letter.bodyHtml`). Global Search indexes text, and
 * the one thing this module must never do is index MARKUP: a tag is not a word, an attribute value is
 * not content, and a `<style>` block is not a sentence. So the body is converted to its READABLE TEXT
 * here, once, by ONE implementation that both the projection and the authorized snippet use — two
 * extractors would be two answers to "what does this letter say", and the index would disagree with the
 * snippet the user is shown.
 *
 * THE PARSER IS `sanitize-html`, WHICH THIS APP ALREADY DEPENDS ON
 * --------------------------------------------------------------
 * No regular expression parses HTML here. `sanitize-html` is already a declared dependency of `apps/api`
 * (`package.json`) and is the repository's approved HTML sanitizer; this file is its first consumer.
 * `xss` — the other approved sanitizer, used by `correspondence-sanitize.util.ts` — cannot do this job:
 * it has no per-element filter, so it cannot drop an element AND its content while keeping the
 * document's structure, and it cannot preserve paragraph boundaries.
 *
 * TWO PASSES, AND WHY THE SPLIT IS LOAD-BEARING
 * --------------------------------------------
 * Every "drop this element and everything inside it" rule lives in PASS 1, because that is the only pass
 * whose output describes CONTENT. Pass 2 has no policy at all: it converts the surviving document's
 * block structure into line breaks and then removes the remaining tags. Keeping them apart is what makes
 * the exclusion rules testable on their own — an element that survived pass 1 is visible in a test as
 * its own text, not as an unexplained absence.
 *
 * PASS 1 (POLICY). The tag allowlist is deliberately GENEROUS — every standard flow/phrase element —
 * because `sanitize-html` only runs `exclusiveFilter` for tags it is allowed to keep (a disallowed tag
 * takes a short-circuit path that returns before the filter is consulted). A narrow allowlist would
 * therefore silently DISABLE the hidden-element filter for exactly the tags most likely to carry
 * `hidden`, `aria-hidden` or `style="display:none"`. The pass is still not a rendering policy: its output
 * is never shown to anyone, and pass 2 removes every tag it lets through.
 *
 * WHAT IS EXCLUDED, AND WHY EACH ONE
 * ----------------------------------
 *   * `script` / `style` / `title` — their CONTENT is source code or metadata, never readable prose
 *     (`nonTextTags` drops the content, not just the tags);
 *   * `noscript`, `template`, `iframe`, `svg`, `math`, `canvas`, `object`, `embed` — embedded or
 *     non-rendered subtrees; `svg`/`math` carry text nodes that are not the letter's words;
 *   * form controls (`input`, `select`, `textarea`, `option`, `button`, `datalist`, `output`,
 *     `progress`, `meter`) — a control's value is application state, never body text;
 *   * media elements (`video`, `audio`, `source`, `track`, `map`, `picture`) — no readable prose;
 *   * any element whose attributes say it is not presented: `hidden` with a value, `aria-hidden="true"`,
 *     `type="hidden"`, or a `style` declaring `display:none` / `visibility:hidden`;
 *   * HTML comments — dropped by the parser itself (a comment is not an element);
 *   * attributes in general: `alt`, `title`, `aria-label`, `data-*`, event handlers and `src`/`href`
 *     never become text. An `img` contributes NOTHING but its surroundings, which is the honest reading
 *     of a letter whose picture is a separate attachment.
 *
 * A MEASURED LIMITATION OF THE PARSER, STATED RATHER THAN HIDDEN
 * -------------------------------------------------------------
 * `sanitize-html` drops attributes with an EMPTY value before `exclusiveFilter` sees the element, so a
 * VALUELESS `<div hidden>` is indistinguishable from `<div>` at that point (`hidden="hidden"` IS caught).
 * That gap cannot be reached through this module's write path: every `bodyHtml` write goes through
 * `sanitizeLetterBody`, whose allowlist permits only `href`/`target`/`rel`, `src`/`alt` and a validated
 * `text-align` — no `hidden` attribute can be stored (`correspondence-sanitize.util.ts`, and the two and
 * only two write paths in `correspondence.service.ts`: `createDraft` and `updateDraft`). The unit spec
 * pins the behaviour, so a future change to the sanitizer or to the write path is a test failure rather
 * than a silent widening.
 *
 * WHAT SURVIVES, AND HOW STRUCTURE IS KEPT
 * ---------------------------------------
 * Paragraph, line, list-item, heading, blockquote, table-row and table-CELL boundaries become line
 * breaks, so two unrelated paragraphs never concatenate into one token (`…پایان` + `شروع…` staying apart
 * is the whole point) and a table's cells stay in document order, one per line. Persian and Arabic text,
 * ZWNJ, Persian/Arabic-Indic digits, Latin words, amounts and punctuation are preserved verbatim:
 * normalization is the SEARCH pipeline's job (`buildSearchText`), and this file must not pre-empt it.
 *
 * DETERMINISTIC BY CONSTRUCTION: a pure function of the input string — no clock, no locale, no
 * configuration, no randomness. The same body always yields the same text, which is what lets the
 * projection be compared and the index be re-built idempotently.
 */
/**
 * The tags pass 1 may keep so that pass 1 can INSPECT them. Anything outside this set is stripped with
 * its content KEPT (the parser's `discard` mode), which is the right default for an unknown inline tag:
 * `<custom>x</custom>` contributes `x`.
 */
const KNOWN_HTML_TAGS = [
  'a',
  'abbr',
  'address',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'blockquote',
  'br',
  'caption',
  'center',
  'cite',
  'code',
  'col',
  'colgroup',
  'data',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'fieldset',
  'figcaption',
  'figure',
  'font',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'i',
  'img',
  'input',
  'ins',
  'kbd',
  'label',
  'legend',
  'li',
  'main',
  'mark',
  'menu',
  'meter',
  'nav',
  'ol',
  'optgroup',
  'option',
  'output',
  'p',
  'picture',
  'pre',
  'progress',
  'q',
  'rp',
  'rt',
  'ruby',
  's',
  'samp',
  'section',
  'select',
  'small',
  'source',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'track',
  'u',
  'ul',
  'var',
  'video',
  'wbr',
] as const;

/**
 * Subtrees whose CONTENT is never readable body text. Supplied as `nonTextTags`, which removes the
 * element's text outright — the behaviour `correspondence-sanitize.util.ts` also relies on for
 * `script`/`style`.
 */
const NON_TEXT_TAGS = [
  'script',
  'style',
  'title',
  'textarea',
  'option',
  'noscript',
  'template',
  'iframe',
  'svg',
  'math',
  'canvas',
] as const;

/**
 * Elements dropped WITH their content by `exclusiveFilter`, by tag name: exactly the subtrees a reader of
 * the rendered letter never sees as prose.
 */
const NON_CONTENT_TAGS = new Set<string>([
  'script',
  'style',
  'title',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'canvas',
  'applet',
  'frameset',
  'select',
  'textarea',
  'input',
  'button',
  'option',
  'optgroup',
  'datalist',
  'output',
  'progress',
  'meter',
  'video',
  'audio',
  'source',
  'track',
  'map',
  'picture',
  'head',
  'meta',
  'link',
]);

/**
 * Tags whose PRESENCE ends a line. A table cell (`td`/`th`) ends a line too: cells are separate values,
 * and joining them into one run of words would assert a sentence the letter does not contain.
 */
const BLOCK_BOUNDARY_TAGS = new Set<string>([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'caption',
  'center',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

/** The only attributes pass 1 keeps, and only so `exclusiveFilter` can read them. */
const INSPECTED_ATTRIBUTES: readonly string[] = [
  'hidden',
  'style',
  'aria-hidden',
  'type',
  'src',
  'href',
];

/** `display:none` / `visibility:hidden`, in any casing, with any spacing around the colon. */
const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden/i;

/**
 * True when an element is not presented to a normal reader — the one rule that decides "drop this
 * subtree AND its text".
 *
 * `src`/`href` are inspected for `data:` because such a value is an embedded payload, never prose; the
 * rule is total rather than dependent on the tag that carries it.
 */
function isNonContentFrame(frame: { tag?: unknown; attribs?: Record<string, unknown> }): boolean {
  const tag = String(frame.tag ?? '').toLowerCase();
  if (NON_CONTENT_TAGS.has(tag)) return true;

  const attribs = frame.attribs ?? {};

  if (Object.prototype.hasOwnProperty.call(attribs, 'hidden')) return true;
  if (String(attribs['aria-hidden'] ?? '').toLowerCase() === 'true') return true;
  if (String(attribs.type ?? '').toLowerCase() === 'hidden') return true;
  if (typeof attribs.style === 'string' && HIDDEN_STYLE.test(attribs.style)) return true;

  for (const name of ['src', 'href'] as const) {
    const value = attribs[name];
    if (typeof value === 'string' && /^\s*data:/i.test(value)) return true;
  }

  return false;
}

/** `<br>`, `<br/>` and `<br />` — the shape pass 2 emits, matched on its OWN output, never on input. */
const BR_ELEMENT = /<br\s*\/?>/gi;

/**
 * The COMPLETE inverse of the escaping `sanitize-html` applies to text nodes.
 *
 * That is a closed set of exactly three entities, and the proof is short: the parser DECODES every
 * entity in the input (so `&nbsp;` arrives as U+00A0 and `&amp;` as `&`) and re-escapes only `&`, `<`
 * and `>` on output. A single-pass alternation is therefore total: the only `&…;` sequences that can
 * exist in the output are the three above, plus any the author typed literally, and those decode back to
 * exactly what the author wrote (`&lt;` typed as text arrives as `&amp;lt;` and becomes `&lt;`).
 */
function decodeSanitizerEscapes(text: string): string {
  return text.replace(/&(amp|lt|gt);/g, (_, entity: string) =>
    entity === 'amp' ? '&' : entity === 'lt' ? '<' : '>'
  );
}

/** Collapsible whitespace: ASCII spaces, NBSP, the Unicode space block and zero-width spaces. */
const COLLAPSIBLE_SPACE = /[\s\u00A0\u2000-\u200B]+/g;
/**
 * The letter body as readable text: lines of prose separated by exactly one `\n`.
 *
 * An empty, blank, null or undefined body yields `''` — never `'null'`, never a stray blank line.
 */
export function extractLetterBodyText(bodyHtml: string | null | undefined): string {
  if (typeof bodyHtml !== 'string' || bodyHtml.length === 0) return '';

  const policy = sanitizeHtml(bodyHtml, {
    allowedTags: [...KNOWN_HTML_TAGS],
    // Only the attributes the exclusion rules read survive pass 1 — and pass 2 removes them.
    allowedAttributes: { '*': [...INSPECTED_ATTRIBUTES] },
    disallowedTagsMode: 'discard',
    nonTextTags: [...NON_TEXT_TAGS],
    exclusiveFilter: isNonContentFrame,
  });

  if (policy.length === 0) return '';

  const shaped = sanitizeHtml(policy, {
    allowedTags: ['br'],
    allowedAttributes: {},
    disallowedTagsMode: 'discard',
    transformTags: {
      '*': (tagName) =>
        BLOCK_BOUNDARY_TAGS.has(tagName.toLowerCase())
          ? { tagName: 'br', attribs: {} }
          : { tagName, attribs: {} },
    },
  });

  const text = decodeSanitizerEscapes(shaped.replace(BR_ELEMENT, '\n'));

  // NFKC mirrors `sanitizeLetterBody`'s own normalization, so the indexed text is derived the way the
  // stored body was; ZWNJ (U+200C) is in no collapsible class and survives unchanged.
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(COLLAPSIBLE_SPACE, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .normalize('NFKC');
}

/**
 * How many characters of body text one projection row carries.
 *
 * IT IS THE PLATFORM'S OWN BOUND, NOT A NUMBER CHOSEN HERE. `SearchSourcePort` refuses a projection whose
 * text field exceeds `MAX_SEARCH_CONTENT_FIELD_LENGTH`, and that refusal is WHOLE-BATCH — so a locally
 * invented limit that happened to be larger would make the adapter project NOTHING for exactly the
 * letters that matter most. A unit test pins the two constants together.
 */
export const LETTER_SEARCH_CHUNK_CHARS = MAX_SEARCH_CONTENT_FIELD_LENGTH;

/**
 * Splits extracted body text into windows the projection contract accepts.
 *
 * NO TEXT IS DROPPED. Windows are cut at a line break when one is near, otherwise at a space, otherwise
 * (a single unbroken run longer than a window) at the window boundary; the separator at the cut is
 * replaced by the neighbouring window's edge, so `chunks.join(' ')` normalizes to the same words as the
 * input. Every paragraph is therefore searchable, including the last one — the property the phase's
 * long-body acceptance case depends on.
 *
 * Deterministic: the same text always yields the same windows, so a re-index is idempotent by content.
 */
export function planLetterSearchChunks(text: string): string[] {
  if (text.length === 0) return [];

  const windows: string[] = [];
  let current = '';

  const flush = () => {
    if (current.length > 0) {
      windows.push(current);
      current = '';
    }
  };

  for (const line of text.split('\n')) {
    // A single line longer than a window is hard-split; each piece is then its own line.
    for (const piece of splitLine(line, LETTER_SEARCH_CHUNK_CHARS)) {
      if (piece.length === 0) continue;

      const joined = current.length === 0 ? piece : `${current}\n${piece}`;
      if (joined.length <= LETTER_SEARCH_CHUNK_CHARS) {
        current = joined;
        continue;
      }

      flush();
      current = piece;
    }
  }

  flush();
  return windows;
}

/**
 * One line, cut into pieces no longer than `size`, preferring a space boundary in the last fifth of the
 * window so a word is rarely broken and never lost.
 */
function splitLine(line: string, size: number): string[] {
  if (line.length <= size) return [line];

  const pieces: string[] = [];
  let rest = line;

  while (rest.length > size) {
    const window = rest.slice(0, size);
    const floor = Math.floor(size * 0.8);
    const space = window.lastIndexOf(' ');
    const cut = space >= floor ? space : size;

    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^ /, '');
  }

  if (rest.length > 0) pieces.push(rest);
  return pieces;
}
