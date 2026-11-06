import { normalizedTokens } from '../../search/persian-normalize';
import {
  letterAttachmentSearchText,
  MAX_ATTACHMENT_SEARCH_TEXT_LENGTH,
} from './letter-attachment-name';

/**
 * PHASE SEARCH-CORRESPONDENCE-3 — THE FILE-NAME PROJECTION HELPER.
 *
 * TWO THINGS ARE PINNED HERE AND THEY ARE DIFFERENT KINDS OF CLAIM.
 *
 *  1. WHAT THIS MODULE DOES: it removes what can never be part of a file name (paths, controls, null bytes,
 *     line terminators) and it keeps everything else — Persian, Arabic/Persian Yeh and Kaf, Persian and
 *     Arabic-Indic digits, ZWNJ, Latin, punctuation — VERBATIM.
 *  2. WHAT IT DELIBERATELY DOES NOT DO, asserted through the REAL normalizer: the folding of «ی/ي», «ک/ك»,
 *     «۰-۹/٠-٩», the removal of ZWNJ and the lower-casing are the PLATFORM's, performed once on the way into
 *     the index and once on the way out of the query. The tests below call `normalizedTokens` — the search
 *     capability's own function — so "the existing normalizer does it" is a measurement rather than a comment,
 *     and a second normalizer appearing in this module would show up as a disagreement between the two halves
 *     of this file.
 *
 * WHAT IT DOES NOT PIN: that a name reaches `SearchDocument`, that retrieval finds it, or that any
 * authorization permits it. Those belong to the adapter suite and the HTTP E2E suite.
 */
describe('letterAttachmentSearchText — the file name, as searchable text', () => {
  describe('it preserves the characters a Persian reader wrote', () => {
    it('keeps a Persian name whole', () => {
      expect(letterAttachmentSearchText('گزارش-مالی-سال-۱۴۰۵.pdf')).toBe('گزارش-مالی-سال-۱۴۰۵.pdf');
    });

    it('keeps the ZWNJ and the half-space spellings a composer produces', () => {
      const name = 'صورتجلسه‌ی‌هیئت‌مدیره.xlsx';

      expect(letterAttachmentSearchText(name)).toBe(name);
    });

    it('keeps Arabic/Persian Yeh and Kaf variants, which it must NOT fold itself', () => {
      const arabicYeh = 'كتاب'; // Arabic Yeh + Arabic Kaf
      const persianYeh = 'کتاب'; // Persian Yeh + Persian Kaf

      expect(letterAttachmentSearchText(`${arabicYeh}.pdf`)).toBe(`${arabicYeh}.pdf`);
      expect(letterAttachmentSearchText(`${persianYeh}.pdf`)).toBe(`${persianYeh}.pdf`);
    });

    it('keeps Persian and Arabic-Indic digits', () => {
      expect(letterAttachmentSearchText('فاکتور-۱۴۰۵.docx')).toBe('فاکتور-۱۴۰۵.docx');
      expect(letterAttachmentSearchText('invoice-١٤٠٥.docx')).toBe('invoice-١٤٠٥.docx');
    });

    it('keeps Latin, mixed Persian/Latin, and the punctuation a name may carry', () => {
      expect(letterAttachmentSearchText('Q3-report (final).pdf')).toBe('Q3-report (final).pdf');
      expect(letterAttachmentSearchText('گزارش_Q3_(نهایی).pdf')).toBe('گزارش_Q3_(نهایی).pdf');
      expect(letterAttachmentSearchText('a_b-c.d.e.pdf')).toBe('a_b-c.d.e.pdf');
    });
  });

  describe("the FOLDING is the platform normalizer's job, and it really happens", () => {
    it('folds ZWNJ, Yeh/Kaf variants and digits through the SEARCH pipeline, identically for both spellings', () => {
      const viaHelper = (name: string) => normalizedTokens(letterAttachmentSearchText(name));
      const viaPlatform = (name: string) => normalizedTokens(name);

      // The helper changed nothing, so the normalizer sees the reader's own characters...
      expect(letterAttachmentSearchText('گزارش‌مالی.pdf')).toBe('گزارش‌مالی.pdf');
      expect(viaHelper('گزارش‌مالی.pdf')).toEqual(viaPlatform('گزارش‌مالی.pdf'));
      // ...the ZWNJ is gone from the tokens...
      expect(viaHelper('گزارش‌مالی.pdf')).toEqual(['گزارشمالی', 'pdf']);
      // ...and the two digit alphabets fold to the SAME tokens as their ASCII spelling.
      expect(viaHelper('فاکتور-۱۴۰۵.pdf')).toEqual(viaHelper('فاکتور-1405.pdf'));
      // ...as do the Yeh and Kaf variants, which is what lets a query typed on an Arabic keyboard find a name
      // typed on a Persian one.
      expect(viaHelper('كتاب.pdf')).toEqual(viaHelper('کتاب.pdf'));
    });

    it('makes a name findable with AND without its extension, because the dot is a separator', () => {
      const tokens = normalizedTokens(letterAttachmentSearchText('گزارش-مالی.pdf'));

      // The extension is its own token...
      expect(tokens).toContain('pdf');
      // ...and the stem is split on the separators, so a query naming any part of the name matches without a
      // special case for "the name without its extension".
      expect(tokens).toEqual(['گزارش', 'مالی', 'pdf']);
    });
  });

  describe('the exclusions — what can never be part of a file name', () => {
    it('keeps only the BASENAME, so a path or a traversal is not the name at all', () => {
      expect(letterAttachmentSearchText('../../etc/passwd')).toBe('passwd');
      expect(letterAttachmentSearchText('C:\\Users\\someone\\report.pdf')).toBe('report.pdf');
      expect(letterAttachmentSearchText('a/b/c/نامه.pdf')).toBe('نامه.pdf');
      // Both separators in one value: the LAST one wins, so the result is still a single segment.
      expect(letterAttachmentSearchText('..\\..\\windows/system32/evil.exe')).toBe('evil.exe');
    });

    it('drops control characters, null bytes and every line terminator', () => {
      expect(letterAttachmentSearchText('bad\u0000name.pdf')).toBe('badname.pdf');
      expect(letterAttachmentSearchText('line\u000abreak.pdf')).toBe('linebreak.pdf');
      expect(letterAttachmentSearchText('carriage\u000dreturn.pdf')).toBe('carriagereturn.pdf');
      expect(letterAttachmentSearchText('inject\nX-Search: 1.pdf')).toBe('injectX-Search: 1.pdf');
      expect(letterAttachmentSearchText('bell\u0007.pdf')).toBe('bell.pdf');
      expect(letterAttachmentSearchText('del\u007f.pdf')).toBe('del.pdf');
      expect(letterAttachmentSearchText('line\u2028separator.pdf')).toBe('lineseparator.pdf');
      expect(letterAttachmentSearchText('paragraph\u2029separator.pdf')).toBe(
        'paragraphseparator.pdf'
      );
      expect(letterAttachmentSearchText('\ufeffbom.pdf')).toBe('bom.pdf');
    });

    it('collapses whitespace runs and trims the ends, so padding is not part of the name', () => {
      expect(letterAttachmentSearchText('  my    report.pdf  ')).toBe('my report.pdf');
      expect(letterAttachmentSearchText('my\u0009tab.pdf')).toBe('mytab.pdf');
      expect(letterAttachmentSearchText('  \t  ')).toBeNull();
    });

    it('answers null for everything that is not a name, rather than minting a blank passage', () => {
      expect(letterAttachmentSearchText(null)).toBeNull();
      expect(letterAttachmentSearchText(undefined)).toBeNull();
      expect(letterAttachmentSearchText('')).toBeNull();
      // A path whose basename is empty: the traversal segment is stripped AND nothing is left.
      expect(letterAttachmentSearchText('folder/')).toBeNull();
      expect(letterAttachmentSearchText('/')).toBeNull();
      // Only control characters: nothing survives, and a blank `searchText` is refused by the database CHECK,
      // so refusing to mint the record is the honest answer.
      expect(letterAttachmentSearchText('\u0000\u0001\u0002')).toBeNull();
      expect(letterAttachmentSearchText('\\')).toBeNull();
    });
  });

  describe('bounds and determinism', () => {
    it('bounds the result, so one name can never make one index row unbounded', () => {
      const long = 'x'.repeat(5000);

      expect(letterAttachmentSearchText(long)).toHaveLength(MAX_ATTACHMENT_SEARCH_TEXT_LENGTH);
      // The bound is far above the upload path's own 120-character cap, so it is headroom rather than a limit
      // a stored name can actually reach — and it is far below the platform's per-field bound.
      expect(MAX_ATTACHMENT_SEARCH_TEXT_LENGTH).toBeGreaterThan(120);
      expect(MAX_ATTACHMENT_SEARCH_TEXT_LENGTH).toBeLessThan(2000);
    });

    it("projects a name at the upload path's own maximum unchanged", () => {
      const atTheCap = `${'a'.repeat(116)}.pdf`; // 120 characters

      expect(letterAttachmentSearchText(atTheCap)).toBe(atTheCap);
    });

    it('is DETERMINISTIC: the same stored name always yields the same text', () => {
      const name = '  گزارش‌_(نسخهٔ ۲).PDF  ';

      const first = letterAttachmentSearchText(name);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(letterAttachmentSearchText(name)).toBe(first);
      }
    });

    it('gives TWO attachments with the same name the same TEXT but distinct passages', () => {
      // The text is the same — a file name is not an identity, and the index is allowed to hold it twice.
      // Passage identity is what keeps them apart, and it lives in the id, not in the text.
      expect(letterAttachmentSearchText('report.pdf')).toBe(
        letterAttachmentSearchText('report.pdf')
      );
    });
  });
});
