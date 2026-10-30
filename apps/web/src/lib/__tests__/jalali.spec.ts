import {
  formatJalali,
  formatJalaliLong,
  isoFromJalali,
  jalaliFromIso,
  jalaliMonthLength,
  jalaliWeekday,
  parseJalaliText,
  toEnDigits,
  toFaDigits,
} from '../jalali';

describe('jalali conversion', () => {
  it('converts Nowruz both ways', () => {
    expect(jalaliFromIso('2024-03-20')).toEqual({ jy: 1403, jm: 1, jd: 1 });
    expect(jalaliFromIso('2025-03-21')).toEqual({ jy: 1404, jm: 1, jd: 1 });
    expect(isoFromJalali(1403, 1, 1)).toBe('2024-03-20');
    expect(isoFromJalali(1404, 1, 1)).toBe('2025-03-21');
  });

  it('converts mid-year and leap Esfand correctly', () => {
    expect(jalaliFromIso('2024-05-20')).toEqual({ jy: 1403, jm: 2, jd: 31 });
    // 1403 is a leap year: Esfand has 30 days → 1403/12/30 = 2025-03-20.
    expect(isoFromJalali(1403, 12, 30)).toBe('2025-03-20');
    expect(jalaliMonthLength(1403, 12)).toBe(30);
    expect(jalaliMonthLength(1404, 12)).toBe(29);
    expect(isoFromJalali(1404, 12, 30)).toBeNull();
    expect(isoFromJalali(1404, 12, 29)).toBe('2026-03-20');
  });

  it('round-trips every day of months 7–12 (the year\'s second half)', () => {
    // Regression: d2j previously used `mod(k, 30)` for months 7+ instead of
    // `mod(k - 186, 30)`, shifting every second-half date by +6 days.
    expect(jalaliFromIso('2026-09-23')).toEqual({ jy: 1405, jm: 7, jd: 1 });
    expect(jalaliFromIso('2026-10-02')).toEqual({ jy: 1405, jm: 7, jd: 10 });
    expect(jalaliFromIso('2026-03-20')).toEqual({ jy: 1404, jm: 12, jd: 29 });
    for (let jy = 1402; jy <= 1406; jy += 1) {
      for (let jm = 1; jm <= 12; jm += 1) {
        for (let jd = 1; jd <= jalaliMonthLength(jy, jm); jd += 1) {
          const iso = isoFromJalali(jy, jm, jd);
          expect(jalaliFromIso(iso)).toEqual({ jy, jm, jd });
        }
      }
    }
  });

  it('rejects impossible Gregorian and Jalali days', () => {
    expect(jalaliFromIso('2024-02-30')).toBeNull();
    expect(jalaliFromIso('not-a-date')).toBeNull();
    expect(jalaliFromIso(null)).toBeNull();
    expect(isoFromJalali(1403, 13, 1)).toBeNull();
    expect(isoFromJalali(1403, 7, 31)).toBeNull();
    expect(isoFromJalali(1403, 0, 10)).toBeNull();
  });

  it('formats and parses Persian text', () => {
    expect(formatJalali('2024-03-20')).toBe('۱۴۰۳/۰۱/۰۱');
    expect(formatJalaliLong('2024-03-20')).toBe('۱ فروردین ۱۴۰۳');
    expect(formatJalali('')).toBe('');
    expect(parseJalaliText('۱۴۰۳/۱/۱')).toBe('2024-03-20');
    expect(parseJalaliText('1403-1-1')).toBe('2024-03-20');
    expect(parseJalaliText('1403.13.01')).toBeNull();
    expect(parseJalaliText('garbage')).toBeNull();
  });

  it('computes the Saturday-first weekday', () => {
    // 1403/01/01 (2024-03-20) was a Wednesday → index 4 (شنبه=0).
    expect(jalaliWeekday(1403, 1, 1)).toBe(4);
    // 1404/01/01 (2025-03-21) was a Friday → index 6.
    expect(jalaliWeekday(1404, 1, 1)).toBe(6);
  });

  it('converts digits both ways', () => {
    expect(toFaDigits('1403/08/15')).toBe('۱۴۰۳/۰۸/۱۵');
    expect(toEnDigits('۱۴۰۳/۰۸/۱۵')).toBe('1403/08/15');
  });
});
