/**
 * PHASE SEARCH-CORRESPONDENCE-11 — the official letter date as searchable text.
 *
 * WHAT THIS FILE PINS, AND WHY EACH ITEM IS A CONTRACT RATHER THAN A CONVENIENCE
 * -----------------------------------------------------------------------------
 *  1. THE ROUND TRIP. `letterDateToInstant` is the one function that stores `Letter.letterDate`, so the text this
 *     module projects from that instant must name the SAME Jalali day the composer accepted and the card prints.
 *     That is the whole feature: a user reads a date on a letter and searches for it.
 *  2. THE TIME ZONE BOUNDARY. The stored instant is `00:00 Asia/Tehran`, which is 20:30 UTC of the PREVIOUS
 *     Gregorian day. Two instants ninety minutes apart are ONE JALALI DAY apart, and reading the day in UTC would
 *     shift the projection one day early for a third of the year.
 *  3. THE DISTINCT SPELLINGS. `1405/04/10` and `1405/4/10` are both indexed (a human writes either), and
 *     `1405/12/29` is indexed ONCE because the two spellings coincide.
 *  4. THE TOKENS. The index and the query path run the SAME normalizer, so the Persian-digit form the card renders
 *     and the Latin-digit form the API stores converge — and a DIFFERENT day in the same month does not match.
 *  5. `null` FOR NO DATE. A draft states no date, and a passage with blank text is refused by the platform's own
 *     CHECK, so "no date" must mean "no passage" rather than "an empty row".
 *
 * WHAT IS NOT PROVEN HERE: that a row reaches `SearchDocument`, that real PostgreSQL retrieval finds a date, or
 * that the HTTP search surface answers it — those belong to `letter-search-source.service.spec.ts` (the mapper and
 * the adapter) and `test/correspondence-search-source.e2e-spec.ts` (real PostgreSQL + pgvector and real HTTP).
 */

import { normalizeSearchText } from '../../search/persian-normalize';
import { letterDateToInstant } from './correspondence.service';
import { letterDateSearchText } from './letter-date-text';

describe('letterDateSearchText — the official letter date as searchable text', () => {
  it('round-trips the day the API STORED, in the canonical key and the compact spelling', () => {
    // The composer sends `1405/04/10`, `letterDateToInstant` stores midnight Tehran of that day, and the card
    // prints the same day back. Search must index that value and no other.
    expect(letterDateSearchText(letterDateToInstant('1405/04/10'))).toBe('1405/04/10 1405/4/10');
    expect(letterDateSearchText(letterDateToInstant('1405/04/09'))).toBe('1405/04/09 1405/4/9');
  });

  it('reads the day in Asia/Tehran, where two instants 90 minutes apart are ONE JALALI DAY apart', () => {
    // The stored instant is MIDNIGHT in Tehran (+03:30), i.e. 20:30 UTC of the PREVIOUS Gregorian day.
    const midnight = letterDateToInstant('1405/04/10') as Date;
    expect(midnight.toISOString()).toBe('2026-06-30T20:30:00.000Z');

    // 90 minutes earlier is still the PREVIOUS Jalali day — `19:00Z` is `22:30` of 1405/04/09 in Tehran. A UTC read
    // would project ONE day for both instants, a wrong date that looks like a data defect rather than a bug.
    expect(letterDateSearchText(new Date('2026-06-30T19:00:00.000Z'))).toBe('1405/04/09 1405/4/9');
    expect(letterDateSearchText(midnight)).toBe('1405/04/10 1405/4/10');
  });

  it('indexes ONE spelling when the month and the day are both two-digit', () => {
    expect(letterDateSearchText(letterDateToInstant('1405/12/29'))).toBe('1405/12/29');
    expect(letterDateSearchText(letterDateToInstant('1405/01/01'))).toBe('1405/01/01 1405/1/1');
  });

  it('answers `null` for a letter that states no date, and for a value that is not a usable Date', () => {
    expect(letterDateSearchText(null)).toBeNull();
    expect(letterDateSearchText(undefined)).toBeNull();
    expect(letterDateSearchText(new Date('not-a-date'))).toBeNull();
    // A `string` is not a `Date`. The function is TOTAL on purpose: it runs inside a lifecycle hook that must not
    // fail a committed correspondence write because one column read unexpectedly.
    expect(letterDateSearchText('1405/04/10' as unknown as Date)).toBeNull();
  });

  it('is pure and deterministic: the same instant always yields the same text', () => {
    // This is what makes a re-projection an IDEMPOTENT UPSERT: the second refresh writes the same value into the
    // same row instead of minting a second passage or claiming a version the letter never had.
    const official = letterDateToInstant('1405/04/10') as Date;

    expect(letterDateSearchText(new Date(official.getTime()))).toBe(letterDateSearchText(official));
  });

  it('produces tokens the ONE normalizer keeps as the day numbers, in every digit script', () => {
    // THE CLAIM THE LEXICAL ARM DEPENDS ON. Both halves of the search run `normalizeSearchText`, so the printed
    // date (Persian digits) and the stored key (Latin digits) converge on one token sequence.
    const official = letterDateToInstant('1405/04/10') as Date;
    const persianDigits = '\u06F1\u06F4\u06F0\u06F5/\u06F0\u06F4/\u06F1\u06F0'; // ۱۴۰۵/۰۴/۱۰

    const indexed = normalizeSearchText(letterDateSearchText(official) as string);
    expect(indexed).toBe('1405 04 10 1405 4 10');

    const tokens = new Set(indexed.split(' '));
    // What `plainto_tsquery` does: EVERY token of the query must be present in the passage.
    const matches = (query: string) =>
      normalizeSearchText(query)
        .split(' ')
        .every((token) => tokens.has(token));

    expect(matches(persianDigits)).toBe(true);
    expect(matches('1405/04/10')).toBe(true);
    expect(matches('1405/4/10')).toBe(true);
    // A DIFFERENT day in the same month is NOT a match: `05` is not a token of this passage.
    expect(matches('1405/05/10')).toBe(false);
  });
});
