import {
  PHONE_DIGITS_MAX,
  canonicalPhone,
  canonicalPhoneMatches,
  phoneLookupSuffix,
  toLatinDigits,
} from './phone-identity';

/**
 * PHONE IDENTITY — the matching rules behind the recovery screen's SMS channel.
 *
 * WHAT THESE TESTS PIN, and why each one is falsifiable:
 *
 *  1. the FOUR spellings of one Iranian number canonicalise to one string. Without this, a person
 *     whose profile an administrator filled in as «0912-345-6789» could not recover their account by
 *     typing «+989123456789» — and the failure would be silent, because the endpoint answers the same
 *     neutral sentence either way;
 *  2. a number that is not dialable is `null`, never a best effort: a code sent to a number assembled
 *     by a tolerant parser goes to whoever owns the fragments;
 *  3. a number that identifies TWO accounts matches NEITHER. That is the security-relevant case — a
 *     shared office line must not receive one colleague's reset code — so it is asserted directly
 *     rather than left to the caller.
 */
describe('phone-identity', () => {
  describe('canonicalPhone', () => {
    const CANONICAL = '+989123456789';

    it.each([
      ['national form with the trunk zero', '09123456789'],
      ['national form without it', '9123456789'],
      ['country code, no plus', '989123456789'],
      ['international access prefix', '00989123456789'],
      ['a leading plus', '+989123456789'],
      ['spaces a person types', '0912 345 6789'],
      ['dashes and parentheses', '+98 (912) 345-6789'],
      ['Persian numerals, as the design’s placeholder shows them', '۰۹۱۲۳۴۵۶۷۸۹'],
      ['Arabic-Indic numerals', '٠٩١٢٣٤٥٦٧٨٩'],
    ])('collapses %s onto the same number', (_label, typed) => {
      expect(canonicalPhone(typed)).toBe(CANONICAL);
    });

    it('leaves a foreign number alone rather than re-homing it', () => {
      expect(canonicalPhone('+1 415 555 2671')).toBe('+14155552671');
      expect(canonicalPhone('+442071838750')).toBe('+442071838750');
    });

    it('canonicalises a national landline too — the column stores any dialable number', () => {
      expect(canonicalPhone('02188776655')).toBe('+982188776655');
    });

    it.each([
      ['empty', ''],
      ['blank', '   '],
      ['letters', 'not-a-number'],
      ['too short', '12345'],
      ['longer than E.164 allows', '1'.repeat(PHONE_DIGITS_MAX + 1)],
    ])('refuses %s instead of guessing', (_label, value) => {
      expect(canonicalPhone(value)).toBeNull();
    });

    it('treats a missing number as missing', () => {
      expect(canonicalPhone(null)).toBeNull();
      expect(canonicalPhone(undefined)).toBeNull();
    });
  });

  describe('toLatinDigits', () => {
    it('converts both numeral systems glyph by glyph and leaves the rest untouched', () => {
      expect(toLatinDigits('۰۹۱۲-ABC-٠٩١٢')).toBe('0912-ABC-0912');
    });
  });

  describe('phoneLookupSuffix', () => {
    it('narrows on the last four digits of the canonical number', () => {
      expect(phoneLookupSuffix('۰۹۱۲ ۳۴۵ ۶۷۸۹')).toBe('6789');
    });

    it('refuses to narrow on something that is not a number', () => {
      expect(phoneLookupSuffix('nope')).toBeNull();
    });
  });

  describe('canonicalPhoneMatches', () => {
    const stored = (phone: string | null) => ({ id: phone ?? 'none', phone });

    it('matches whatever spelling the column happens to hold', () => {
      const rows = [stored('0912 345 6789'), stored('+989120000000')];

      expect(canonicalPhoneMatches(rows, '+989123456789')?.phone).toBe('0912 345 6789');
    });

    it('matches NOTHING when two accounts share the number', () => {
      const rows = [stored('09123456789'), stored('+98 912 345 6789')];

      expect(canonicalPhoneMatches(rows, '989123456789')).toBeNull();
    });

    it('matches nothing when the number is absent from the candidates', () => {
      expect(canonicalPhoneMatches([stored('09125550000')], '09123456789')).toBeNull();
    });

    it('ignores candidates with no number at all', () => {
      expect(canonicalPhoneMatches([stored(null)], '09123456789')).toBeNull();
    });

    it('matches nothing for an unusable input, even against a full list', () => {
      expect(canonicalPhoneMatches([stored('09123456789')], 'abc')).toBeNull();
    });
  });
});
