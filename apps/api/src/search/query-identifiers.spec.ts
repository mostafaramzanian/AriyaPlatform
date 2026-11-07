import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractQueryIdentifiers } from './query-identifiers';
import { MAX_QUERY_IDENTIFIERS } from './search.constants';
// The OWNER of the ticket identifier contract, imported directly: it is a plain constant with no
// decorator metadata. HR's copy is compared as SOURCE TEXT instead (see the drift guard) so this unit
// suite stays free of `class-validator` wiring.
import { TRACKING_NUMBER_PATTERN } from '../support/tracking-number.util';
import { normalizeSearchText } from './persian-normalize';

/**
 * The EXACT-IDENTIFIER extraction: which codes a query names, and the phrase the index is matched
 * with.
 *
 * The case at the top is the one this phase exists for — «کد پرسنلی E-1042» — and the assertions
 * below it are the reason the mechanism is allowed to exist at all: it must recognise the codes it
 * claims to recognise, it must NOT recognise numbers, words and fragments, and it must produce the
 * token phrase the index actually stores.
 */
describe('extractQueryIdentifiers', () => {
  it('finds the code inside the Persian sentence that reproduced the defect', () => {
    const identifiers = extractQueryIdentifiers('کد پرسنلی E-1042');

    expect(identifiers).toEqual([
      { format: 'hr-code', canonical: 'E-1042', normalizedPhrase: 'e 1042' },
    ]);
  });

  it('produces the SAME tokens the indexer stored for that code', () => {
    // The invariant the whole arm rests on: the phrase is `normalizeSearchText` of the code, not a
    // second idea of what its tokens are. If these ever disagree, the phrase query silently matches
    // nothing and the defect comes back with no test failing.
    const [identifier] = extractQueryIdentifiers('E-1042');

    expect(identifier.normalizedPhrase).toBe(normalizeSearchText('E-1042'));
    expect(normalizeSearchText('E-1042')).toBe('e 1042');
  });

  it('finds the code with the identifier BEFORE or AFTER the describing words', () => {
    expect(extractQueryIdentifiers('کد کارمند E-1042').map((id) => id.canonical)).toEqual(['E-1042']);
    expect(extractQueryIdentifiers('E-1042 درخواست مرخصی').map((id) => id.canonical)).toEqual([
      'E-1042',
    ]);
  });

  describe('spelling variants all reach ONE canonical code and ONE phrase', () => {
    // Every spelling a keyboard, a paste or a Persian font produces for the same code. The canonical
    // form is what the HR contract stores; the phrase is what the index holds for it.
    const variants = [
      'E-1042',
      'e-1042',
      'E.1042',
      'E/1042',
      'E_1042',
      'E – 1042', // en dash with the spaces people type around it
      'E\u20101042', // U+2010 HYPHEN
      'E\u20111042', // U+2011 NON-BREAKING HYPHEN
      'E\u20131042', // U+2013 EN DASH
      'E\u20141042', // U+2014 EM DASH
      'E\u22121042', // U+2212 MINUS SIGN
      'E-۱۰۴۲', // Persian-Indic digits
      'E-١٠٤٢', // Arabic-Indic digits
    ];

    for (const variant of variants) {
      it(`«${variant}»`, () => {
        expect(extractQueryIdentifiers(`کد پرسنلی ${variant}`)).toEqual([
          { format: 'hr-code', canonical: 'E-1042', normalizedPhrase: 'e 1042' },
        ]);
      });
    }
  });

  it('recognises the ticket tracking number format, prefix required', () => {
    expect(extractQueryIdentifiers('TK-ABCDEFGHJK')).toEqual([
      { format: 'ticket-tracking-number', canonical: 'TK-ABCDEFGHJK', normalizedPhrase: 'tk abcdefghjk' },
    ]);
    expect(extractQueryIdentifiers('تیکت tk-0123456789 را ببین').map((id) => id.canonical)).toEqual([
      'TK-0123456789',
    ]);
    // THE NARROWING, asserted: the owner's `normalizeTrackingNumber` would supply `TK-` here, and a
    // search box must not invent a code out of ten characters somebody typed.
    expect(extractQueryIdentifiers('abcdefghjk')).toEqual([]);
  });

  describe('does NOT turn words, numbers or fragments into identifiers', () => {
    const notIdentifiers = [
      '1042', // a bare number — the case the brief names explicitly
      '۸۸۸۸۸', // Persian digits, folded to 88888, still no letter
      '2026-03-01', // a date: code shape, no letter
      '192.168.1.1', // an address: code shape, no letter
      'کد پرسنلی', // the describing words themselves
      'annual',
      'APPROVED',
      'E',
      'E-', // a shape with nothing after the separator
      '-1042',
      'E 1042', // a SPACE, not a code separator: the contract rejects interior whitespace
      'http://example.com/path',
      'user@example.com',
      '',
    ];

    for (const query of notIdentifiers) {
      it(`«${query}» yields nothing`, () => {
        expect(extractQueryIdentifiers(query)).toEqual([]);
      });
    }
  });

  it('de-duplicates spellings of one code and keeps the order of appearance', () => {
    expect(extractQueryIdentifiers('E-1042 e-1042 E.1042 TK-ABCDEFGHJK').map((id) => id.canonical)).toEqual([
      'E-1042',
      'TK-ABCDEFGHJK',
    ]);
  });

  it(`caps the extraction at ${MAX_QUERY_IDENTIFIERS} identifiers`, () => {
    const query = 'E-1001 E-1002 E-1003 E-1004 E-1005';

    expect(extractQueryIdentifiers(query)).toHaveLength(MAX_QUERY_IDENTIFIERS);
    // Deterministic: the FIRST candidates in the text, every time.
    expect(extractQueryIdentifiers(query).map((id) => id.canonical)).toEqual([
      'E-1001',
      'E-1002',
      'E-1003',
    ]);
  });

  it('is total: no input throws, including non-strings and empty values', () => {
    expect(extractQueryIdentifiers('')).toEqual([]);
    expect(extractQueryIdentifiers('   ')).toEqual([]);
    expect(extractQueryIdentifiers(undefined as unknown as string)).toEqual([]);
    expect(extractQueryIdentifiers('E-1042', 0)).toEqual([]);
  });

  // -----------------------------------------------------------------------------------------------
  // PHASE IDENTIFIER-HARDENING, part 1: SEPARATOR-FREE HR CODES.
  //
  // The owner contract never required a separator — `HR_EMPLOYEE_CODE_PATTERN` is
  // `^[A-Z0-9][A-Z0-9._/-]{0,63}$`, and the dash is one character among the ones it ADMITS — so
  // `AB12`, `EMP2026` and `A1` are personnel numbers HR itself stores. The scanner used to demand a
  // separator and therefore could not see them at all; these cases pin that they are now recognised,
  // WITHOUT pinning "any alphanumeric token is a code" (part 2 below is the other half of that
  // bargain, and both halves are needed for the change to be safe).
  // -----------------------------------------------------------------------------------------------
  describe('separator-free HR codes', () => {
    const contiguous = ['AB12', 'EMP2026', 'A1'];

    for (const code of contiguous) {
      it(`«${code}» alone is a code, with its own single token as the phrase`, () => {
        // Judged by the OWNER's grammar, not by a copy of it: if HR ever tightened the pattern, this
        // example would have to be replaced rather than silently kept.
        expect(hrCodePatternOfOwner().test(code)).toBe(true);

        expect(extractQueryIdentifiers(code)).toEqual([
          { format: 'hr-code', canonical: code, normalizedPhrase: normalizeSearchText(code) },
        ]);
      });

      it(`«کد پرسنلی ${code}» — the Persian cue — names the same code`, () => {
        expect(extractQueryIdentifiers(`کد پرسنلی ${code}`)).toEqual([
          { format: 'hr-code', canonical: code, normalizedPhrase: normalizeSearchText(code) },
        ]);
      });

      it(`«کد پرسنلی ${code} درخواست مرخصی» — cue, code, then more words`, () => {
        // The realistic Persian sentence: the describing words come BEFORE the code, and the request
        // vocabulary AFTER it. The code does not have to be the last token.
        expect(extractQueryIdentifiers(`کد پرسنلی ${code} درخواست مرخصی`).map((id) => id.canonical))
          .toEqual([code]);
      });

      it(`«${code.toLowerCase()}» — case is not part of a code`, () => {
        expect(extractQueryIdentifiers(code.toLowerCase())).toEqual([
          { format: 'hr-code', canonical: code, normalizedPhrase: normalizeSearchText(code) },
        ]);
      });
    }

    it('converts Persian digits inside a separator-free code', () => {
      // `AB۱۲` is what a Persian keyboard produces for `AB12`; the stored code is ASCII.
      expect(extractQueryIdentifiers('کد پرسنلی AB۱۲')).toEqual([
        { format: 'hr-code', canonical: 'AB12', normalizedPhrase: 'ab12' },
      ]);
    });

    it('accepts the English cues too', () => {
      expect(extractQueryIdentifiers('employee code AB12').map((id) => id.canonical)).toEqual(['AB12']);
      expect(extractQueryIdentifiers('personnel EMP2026').map((id) => id.canonical)).toEqual([
        'EMP2026',
      ]);
      expect(extractQueryIdentifiers('code a1').map((id) => id.canonical)).toEqual(['A1']);
    });

    it('accepts the ZWNJ and Arabic spellings of the Persian cue', () => {
      // `کدپرسنلی` (ZWNJ deleted by the normalizer) and `كد پرسنلي` (Arabic kaf + yeh) fold to the
      // same cue tokens, so the cue set has ONE spelling to maintain.
      for (const query of ['کد\u200Cپرسنلی AB12', 'كد پرسنلي AB12', 'کد AB12']) {
        expect({ query, codes: extractQueryIdentifiers(query).map((id) => id.canonical) }).toEqual({
          query,
          codes: ['AB12'],
        });
      }
    });

    it('needs NO cue for a separator spelling — those are unchanged', () => {
      expect(extractQueryIdentifiers('E-1042 درخواست مرخصی').map((id) => id.canonical)).toEqual([
        'E-1042',
      ]);
      expect(extractQueryIdentifiers('E.1042').map((id) => id.canonical)).toEqual(['E-1042']);
    });
  });

  // -----------------------------------------------------------------------------------------------
  // PHASE IDENTIFIER-HARDENING, part 2: THE AMBIGUITY RULE.
  //
  // A separator-free candidate has the same SHAPE as an ordinary word with a number in it, so the
  // scanner refuses to guess: it accepts one only when the query IS the code, or when a cue stands
  // immediately before it. The cost of that rule is asserted here rather than hoped for, and so is
  // the fact that a wrongly-accepted token can add nothing but one lexical path — the constraint it
  // implies is scoped to the namespace that DECLARED the format.
  // -----------------------------------------------------------------------------------------------
  describe('code-shaped words that are NOT codes', () => {
    it('refuses an ordinary alphanumeric term in a sentence', () => {
      for (const query of ['Office365 costs', '3D printing', 'printer 3D', 'AB12 درخواست مرخصی']) {
        expect({ query, codes: extractQueryIdentifiers(query) }).toEqual({ query, codes: [] });
      }
    });

    it('accepts it when the query IS the token — and only for its own domain', () => {
      // THE DOCUMENTED DISAMBIGUATION: nothing else could be meant, so the whole query is read as a
      // code. `OFFICE365` then constrains the HR namespace and nothing else, because `hr-code` is the
      // format that namespace declared.
      expect(extractQueryIdentifiers('Office365')).toEqual([
        { format: 'hr-code', canonical: 'OFFICE365', normalizedPhrase: 'office365' },
      ]);
      expect(extractQueryIdentifiers('3D').map((id) => id.canonical)).toEqual(['3D']);
    });

    it('requires the cue to be ADJACENT, not merely present', () => {
      // «و» stands between the cue and the second token: the cue belongs to `AB12`, not to `OFFICE365`.
      expect(extractQueryIdentifiers('کد AB12 و OFFICE365').map((id) => id.canonical)).toEqual(['AB12']);
    });

    it('a near miss is a DIFFERENT token, not a shorter code', () => {
      // The phrase query is built from the whole token, and these two tokenize differently — which is
      // the property `phraseto_tsquery('simple', ...)` relies on in the database.
      expect(extractQueryIdentifiers('AB120').map((id) => id.canonical)).toEqual(['AB120']);
      expect(normalizeSearchText('AB12')).not.toBe(normalizeSearchText('AB120'));
    });
  });

  describe('a code inside an address is not a code', () => {
    it('masks URLs and email addresses before the scan', () => {
      // MEASURED DEFECT, now closed: `http://example.com/AB12` used to parse as the HR code
      // `EXAMPLE-COM-AB12`, because the separator rule happily folded the dots and the slash.
      for (const query of [
        'http://example.com/AB12',
        'https://example.com/E-1042',
        'user123@example.com',
        'www.example.com/AB12',
      ]) {
        expect({ query, codes: extractQueryIdentifiers(query) }).toEqual({ query, codes: [] });
      }
    });

    it('the same code typed beside an address is still found', () => {
      expect(extractQueryIdentifiers('کد پرسنلی AB12 http://example.com/x')).toEqual([
        { format: 'hr-code', canonical: 'AB12', normalizedPhrase: 'ab12' },
      ]);
    });
  });

  describe('the mirrored contracts still agree with the files that own them', () => {
    // THE DRIFT GUARD. `query-identifiers.ts` carries copies of these two grammars so that platform
    // search needs no import from HR or from Support at runtime. A copy is only legitimate while it
    // says the same thing, so the examples are asserted against the OWNER's pattern as well as
    // against the extraction: widening `HR_CODE_PATTERN` means adding rows here, which is exactly
    // the review this guard is meant to force.
    const hrShaped = ['E-1042', 'FIN-01', 'FIN/SUB_01.D', 'AB-1', 'E.1042', 'AB12', 'EMP2026', 'A1'];
    const notHrShaped = ['FIN 01', '-FIN', 'fin'];

    for (const code of hrShaped) {
      it(`HR accepts «${code}» and so does the extractor`, () => {
        expect(hrCodePatternOfOwner().test(code)).toBe(true);
        expect(extractQueryIdentifiers(code).map((id) => id.format)).toEqual(['hr-code']);
      });
    }

    for (const code of notHrShaped) {
      it(`HR rejects «${code}» and so does the extractor`, () => {
        expect(hrCodePatternOfOwner().test(code)).toBe(false);
        expect(extractQueryIdentifiers(code)).toEqual([]);
      });
    }

    it('accepts only codes of the shape HR would also store, character for character', () => {
      // THE DRIFT GUARD, stated as source text. `query-identifiers.ts` carries a COPY of the grammar
      // so platform search needs no runtime import from HR — and a copy is only legitimate while it
      // says exactly the same thing. `organization.dto.ts` is a decorated DTO module, so its pattern
      // is read from source rather than imported: the thing under guard is the grammar, not the DTO.
      expect(literalOf(hrDtoSource(), 'HR_CODE_PATTERN')).toBe('/^[A-Z0-9][A-Z0-9._/-]{0,63}$/');
      expect(literalOf(mirrorSource(), 'HR_CODE_PATTERN')).toBe(
        literalOf(hrDtoSource(), 'HR_CODE_PATTERN')
      );
      expect(literalOf(mirrorSource(), 'TICKET_TRACKING_NUMBER_PATTERN')).toBe(
        literalOf(trackingNumberSource(), 'TRACKING_NUMBER_PATTERN')
      );
    });

    it('still refuses the codes the HR grammar alone would admit', () => {
      // The SECOND condition the extractor adds, stated as a test: the grammar admits bare numbers
      // and words, and an identifier candidate may not be one of those.
      expect(hrCodePatternOfOwner().test('1042')).toBe(true);
      expect(hrCodePatternOfOwner().test('ANNUAL')).toBe(true);
      expect(extractQueryIdentifiers('1042')).toEqual([]);
      expect(extractQueryIdentifiers('ANNUAL')).toEqual([]);
    });

    for (const trackingNumber of ['TK-ABCDEFGHJK', 'TK-0123456789']) {
      it(`Support accepts «${trackingNumber}» and so does the extractor`, () => {
        expect(TRACKING_NUMBER_PATTERN.test(trackingNumber)).toBe(true);
        expect(extractQueryIdentifiers(trackingNumber).map((id) => id.format)).toEqual([
          'ticket-tracking-number',
        ]);
      });
    }

    it('rejects a tracking number Support would reject and a prefix Support would have to add', () => {
      expect(TRACKING_NUMBER_PATTERN.test('TK-SHORT')).toBe(false);
      expect(extractQueryIdentifiers('TK-SHORT')).toEqual([]);

      // The owner's lookup would rescue this by supplying `TK-`; a search box must not.
      expect(TRACKING_NUMBER_PATTERN.test('ABCDEFGHJK')).toBe(false);
      expect(extractQueryIdentifiers('ABCDEFGHJK')).toEqual([]);
    });
  });
});

/** The owning DTO's source — see the drift guard for why it is read and not imported. */
function hrDtoSource(): string {
  return readFileSync(join(__dirname, '..', 'modules', 'hr', 'dto', 'organization.dto.ts'), 'utf8');
}

/** The ticket contract's source, read for the same reason the HR one is. */
function trackingNumberSource(): string {
  return readFileSync(join(__dirname, '..', 'support', 'tracking-number.util.ts'), 'utf8');
}

/** This capability's own module, where the mirrored literals live. */
function mirrorSource(): string {
  return readFileSync(join(__dirname, 'query-identifiers.ts'), 'utf8');
}

/** `HR_CODE_PATTERN` as the owner wrote it, so the examples are judged by ITS grammar. */
function hrCodePatternOfOwner(): RegExp {
  const literal = literalOf(hrDtoSource(), 'HR_CODE_PATTERN');
  if (literal === null) throw new Error('HR_CODE_PATTERN not found in organization.dto.ts');

  const [, body = '', flags = ''] = /^\/(.*)\/([a-z]*)$/.exec(literal) ?? [];

  return new RegExp(body, flags);
}

/** `NAME = /.../flags;` from a TypeScript source. */
function literalOf(source: string, name: string): string | null {
  // GREEDY to the last `/` on the statement, because a regex body may itself contain `/`
  // (`[A-Z0-9._/-]` does) — a lazy match would cut the literal in half.
  const match = new RegExp(String.raw`${name}\s*=\s*\/(.*)\/([a-z]*);`).exec(source);

  return match === null ? null : `/${match[1]}/${match[2]}`;
}