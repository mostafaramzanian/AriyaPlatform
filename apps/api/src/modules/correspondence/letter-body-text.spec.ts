import {
  LETTER_SEARCH_CHUNK_CHARS,
  extractLetterBodyText,
  planLetterSearchChunks,
} from './letter-body-text';
import { MAX_SEARCH_CONTENT_FIELD_LENGTH } from '../../platform/search-source/search-source.contract';
import {
  MAX_LETTER_SEARCH_CHUNKS,
  letterChunkEntityId,
  letterChunkRemovalIds,
  parseLetterChunkEntityId,
} from './letter-search-passages';

/**
 * PHASE SEARCH-CORRESPONDENCE-2: THE HTML-TO-TEXT EXTRACTOR AND THE PASSAGE ARITHMETIC.
 *
 * WHAT THESE TESTS ARE FOR. Everything downstream — the index, the snippet, the passage count, the removal
 * range — is a function of two pure things: what the body READS as, and how that text is cut. A fault here is
 * not cosmetic: indexing markup makes a tag searchable, indexing hidden content discloses text a reader never
 * sees, and cutting text wrongly makes the last paragraph of a long letter unfindable. Each is asserted below,
 * in the direction that matters, with the payload ALWAYS present next to the readable sentence — an extractor
 * that returned nothing would pass a one-sided test, so "the readable sentence survives" is asserted too.
 */

/** The sentence a reader sees; every fixture keeps it beside the payload that must be excluded. */
const READABLE = 'صورت‌جلسه هیئت مدیره درباره بودجه سال آینده';

describe('extractLetterBodyText — readable text, never markup', () => {
  it('handles an absent, empty or blank body without inventing content', () => {
    expect(extractLetterBodyText(null)).toBe('');
    expect(extractLetterBodyText(undefined)).toBe('');
    expect(extractLetterBodyText('')).toBe('');
    expect(extractLetterBodyText('<p></p><br>   ')).toBe('');
  });

  it('keeps a simple Persian paragraph verbatim, including ZWNJ and Persian digits', () => {
    expect(extractLetterBodyText('<p>می‌رود ۱۴۰۵</p>')).toBe('می‌رود ۱۴۰۵');
  });

  it('separates paragraphs so two unrelated sentences never become one token', () => {
    expect(extractLetterBodyText('<p>پایان بند اول</p><p>شروع بند دوم</p>')).toBe(
      'پایان بند اول\nشروع بند دوم'
    );
  });

  it('keeps headings and list items as their own lines', () => {
    expect(extractLetterBodyText('<h2>عنوان</h2><ul><li>یک</li><li>دو</li></ul>')).toBe(
      'عنوان\nیک\nدو'
    );
  });

  it('keeps table cells in document order, one per line', () => {
    expect(
      extractLetterBodyText(
        '<table><tr><td>الف</td><td>ب</td></tr><tr><td>ج</td><td>د</td></tr></table>'
      )
    ).toBe('الف\nب\nج\nد');
  });

  it('decodes entities to the characters the reader sees', () => {
    expect(extractLetterBodyText('<p>A &amp; B &lt;x&gt; &quot;q&quot;</p>')).toBe('A & B <x> "q"');
  });

  it('keeps Latin words and amounts inside Persian prose', () => {
    expect(extractLetterBodyText('<p>مبلغ 12,500,000 IRR پرداخت شد</p>')).toBe(
      'مبلغ 12,500,000 IRR پرداخت شد'
    );
  });

  it('never indexes script, style, comment or noscript content', () => {
    const body =
      `<p>${READABLE}</p>` +
      "<script>var secret='PAYLOAD-SCRIPT';</script>" +
      "<style>.a{content:'PAYLOAD-STYLE'}</style>" +
      '<!-- PAYLOAD-COMMENT -->' +
      '<noscript>PAYLOAD-NOSCRIPT</noscript>';

    const text = extractLetterBodyText(body);

    expect(text).toBe(READABLE);
    for (const payload of [
      'PAYLOAD-SCRIPT',
      'PAYLOAD-STYLE',
      'PAYLOAD-COMMENT',
      'PAYLOAD-NOSCRIPT',
    ]) {
      expect(text).not.toContain(payload);
    }
  });

  it('never indexes an element that is not presented to a reader', () => {
    const body =
      `<p>${READABLE}</p>` +
      '<div hidden="hidden">PAYLOAD-HIDDEN</div>' +
      '<div style="display: none">PAYLOAD-DISPLAY</div>' +
      '<span aria-hidden="true">PAYLOAD-ARIA</span>';

    const text = extractLetterBodyText(body);

    expect(text).toContain(READABLE);
    for (const payload of ['PAYLOAD-HIDDEN', 'PAYLOAD-DISPLAY', 'PAYLOAD-ARIA']) {
      expect(text).not.toContain(payload);
    }
  });

  it('never indexes element metadata: no alt text, no title, no attributes', () => {
    const text = extractLetterBodyText(
      '<p>متن <img src="x.png" alt="PAYLOAD-ALT" title="PAYLOAD-TITLE"> پایان</p>'
    );

    expect(text).toBe('متن پایان');
  });

  it('never indexes an embedded data-URL payload', () => {
    const text = extractLetterBodyText(
      `<p>${READABLE}</p><img src="data:image/png;base64,PAYLOAD-DATAURL">`
    );

    expect(text).toBe(READABLE);
  });

  it('survives malformed markup without losing the text inside it', () => {
    expect(extractLetterBodyText('<p>بدون بستن <b>پررنگ <div>بلوک')).toBe('بدون بستن پررنگ\nبلوک');
  });

  it('is deterministic: the same body always yields the same text', () => {
    const body = `<p>${READABLE}</p><table><tr><td>۱</td><td>۲</td></tr></table>`;

    const first = extractLetterBodyText(body);
    expect(extractLetterBodyText(body)).toBe(first);
    expect(extractLetterBodyText(body)).toBe(first);
  });

  it('produces plain text with no angle brackets for a full rich-text body', () => {
    const text = extractLetterBodyText(
      '<h1>گزارش</h1><p><strong>مهم</strong> و <em>فوری</em></p><ul><li>الف</li></ul>'
    );

    expect(text).not.toContain('<');
    expect(text).not.toContain('>');
    expect(text).toBe('گزارش\nمهم و فوری\nالف');
  });
  describe('planLetterSearchChunks — complete lexical coverage', () => {
    it('is empty for empty text and single for text inside one window', () => {
      expect(planLetterSearchChunks('')).toEqual([]);
      expect(planLetterSearchChunks('یک بند')).toEqual(['یک بند']);
    });

    it('keeps the platform constant and the chunk size pinned together', () => {
      expect(LETTER_SEARCH_CHUNK_CHARS).toBe(MAX_SEARCH_CONTENT_FIELD_LENGTH);
    });

    it('never emits a window longer than the platform bound', () => {
      const long = Array.from({ length: 200 }, (_, index) => `بند شماره ${index}`).join('\n');
      const windows = planLetterSearchChunks(long);

      expect(windows.length).toBeGreaterThan(1);
      for (const window of windows) {
        expect(window.length).toBeLessThanOrEqual(LETTER_SEARCH_CHUNK_CHARS);
        expect(window.length).toBeGreaterThan(0);
      }
    });

    it('loses no words: the windows rejoin into the same text', () => {
      const long = Array.from({ length: 300 }, (_, index) => `ردیف ${index} گزارش مالی`).join('\n');
      const windows = planLetterSearchChunks(long);
      const squash = (text: string) => text.replace(/\s+/gu, ' ').trim();

      expect(squash(windows.join(' '))).toBe(squash(long));
      // ...and the LAST line is in the LAST window: the property a prefix-only index would fail.
      expect(windows[windows.length - 1]).toContain('ردیف 299');
    });

    it('hard-splits a single unbroken run rather than dropping it', () => {
      const windows = planLetterSearchChunks('x'.repeat(LETTER_SEARCH_CHUNK_CHARS * 2 + 7));

      expect(windows).toHaveLength(3);
      expect(windows.join('')).toHaveLength(LETTER_SEARCH_CHUNK_CHARS * 2 + 7);
    });

    it('covers the database maximum (200 000 characters) inside the passage ceiling', () => {
      // `Letter_bodyHtml_len` refuses a longer body, so this is the worst case the schema can produce.
      const maximum = 'متن '.repeat(50_000);
      expect(maximum.length).toBe(200_000);
      const windows = planLetterSearchChunks(maximum);

      expect(windows.length).toBeLessThanOrEqual(MAX_LETTER_SEARCH_CHUNKS);
      expect(windows.length).toBe(100);
    });

    it('is deterministic', () => {
      const text = 'الف\nب\nج'.repeat(500);

      expect(planLetterSearchChunks(text)).toEqual(planLetterSearchChunks(text));
    });
  });

  describe('passage identity', () => {
    it('mints, parses and round-trips a passage id', () => {
      const id = letterChunkEntityId('2b1c0d3e-0000-4000-8000-000000000001', 7);

      expect(id).toBe('2b1c0d3e-0000-4000-8000-000000000001#7');
      expect(parseLetterChunkEntityId(id)).toEqual({
        letterId: '2b1c0d3e-0000-4000-8000-000000000001',
        chunkIndex: 7,
      });
    });

    it('refuses an id it did not mint, so authorization can fail closed on it', () => {
      for (const foreign of [
        'letter-1',
        'letter-1#',
        '#3',
        'letter-1#x',
        'letter-1#-1',
        'letter 1#0',
        `letter-1#${MAX_LETTER_SEARCH_CHUNKS}`,
      ]) {
        expect(parseLetterChunkEntityId(foreign)).toBeNull();
      }
    });

    it('names the whole possible range for removal, in order and without duplicates', () => {
      const ids = letterChunkRemovalIds('letter-1');

      expect(ids).toHaveLength(MAX_LETTER_SEARCH_CHUNKS);
      expect(new Set(ids).size).toBe(MAX_LETTER_SEARCH_CHUNKS);
      expect(ids[0]).toBe('letter-1#0');
      expect(ids[ids.length - 1]).toBe(`letter-1#${MAX_LETTER_SEARCH_CHUNKS - 1}`);
    });
  });
});
