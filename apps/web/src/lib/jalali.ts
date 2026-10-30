/**
 * Jalali (Persian / Solar Hijri) calendar conversion and formatting.
 *
 * The conversion core is the standard Jalaali algorithm (the same math as
 * `jalaali-js`, public domain): exact for years −61 to 3177, no `Intl` quirks
 * and no dependency. Wire values stay Gregorian `YYYY-MM-DD` — the same shape
 * `type="date"` produced and every API expects — this module only changes how
 * the day is PRESENTED and PICKED.
 *
 * `fa-IR` digits in the UI; the parser also accepts ASCII digits.
 */

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const EN_DIGITS_RE = /[0-9]/g;
const FA_DIGITS_RE = /[۰-۹]/g;

export function toFaDigits(value: string | number): string {
  return String(value).replace(EN_DIGITS_RE, (d) => FA_DIGITS[Number(d)]);
}

export function toEnDigits(value: string): string {
  return value.replace(FA_DIGITS_RE, (d) => String(FA_DIGITS.indexOf(d)));
}

/* ------------------------------------------------------------------------- */
/* Conversion core (jalaali algorithm)                                        */
/* ------------------------------------------------------------------------- */

const div = (a: number, b: number) => ~~(a / b);
const mod = (a: number, b: number) => a - ~~(a / b) * b;

function jalCal(jy: number): { leap: number; gy: number; march: number } {
  const breaks = [
    -61, 9, 38, 199, 426, 686, 756, 818, 1111, 1181, 1210, 1635, 2060, 2097, 2192,
    2262, 2324, 2394, 2456, 3178,
  ];
  const bl = breaks.length;
  const gy = jy + 621;
  let leapJ = -14;
  let jp = breaks[0];
  let jump = 0;
  for (let i = 1; i < bl; i += 1) {
    const jm = breaks[i];
    jump = jm - jp;
    if (jy < jm) break;
    leapJ = leapJ + div(jump, 33) * 8 + div(mod(jump, 33), 4);
    jp = jm;
  }
  let n = jy - jp;
  leapJ = leapJ + div(n, 33) * 8 + div(mod(n, 33) + 3, 4);
  if (mod(jump, 33) === 4 && jump - n === 4) leapJ += 1;
  const leapG = div(gy, 4) - div((div(gy, 100) + 1) * 3, 4) - 150;
  const march = 20 + leapJ - leapG;
  if (jump - n < 6) n = n - jump + div(jump + 4, 33) * 33;
  let leap = mod(mod(n + 1, 33) - 1, 4);
  if (leap === -1) leap = 4;
  return { leap, gy, march };
}

function g2d(gy: number, gm: number, gd: number): number {
  let d =
    div((gy + div(gm - 8, 6) + 100100) * 1461, 4) +
    div(153 * mod(gm + 9, 12) + 2, 5) +
    gd -
    34840408;
  d = d - div(div(gy + 100100 + div(gm - 8, 6), 100) * 3, 4) + 752;
  return d;
}

function d2g(jdn: number): { gy: number; gm: number; gd: number } {
  let j = 4 * jdn + 139361631;
  j = j + div(div(4 * jdn + 183187720, 146097) * 3, 4) * 4 - 3908;
  const i = div(mod(j, 1461), 4) * 5 + 308;
  const gd = div(mod(i, 153), 5) + 1;
  const gm = mod(div(i, 153), 12) + 1;
  const gy = div(j, 1461) - 100100 + div(8 - gm, 6);
  return { gy, gm, gd };
}

function j2d(jy: number, jm: number, jd: number): number {
  const r = jalCal(jy);
  return g2d(r.gy, 3, r.march) + (jm - 1) * 31 - div(jm, 7) * (jm - 7) + jd - 1;
}

function d2j(jdn: number): { jy: number; jm: number; jd: number } {
  const gy = d2g(jdn).gy;
  let jy = gy - 621;
  const r = jalCal(jy);
  const jdn1f = g2d(gy, 3, r.march);
  let jd = jdn - jdn1f;
  if (jd < 0) {
    jy -= 1;
    jd += isLeapJalaliYear(jy) ? 366 : 365;
  }
  const jm = jd <= 185 ? 1 + div(jd, 31) : 7 + div(jd - 186, 30);
  const jd2 = jd <= 185 ? 1 + mod(jd, 31) : 1 + mod(jd - 186, 30);
  return { jy, jm, jd: jd2 };
}

/* ------------------------------------------------------------------------- */
/* Public API                                                                 */
/* ------------------------------------------------------------------------- */

export interface JalaliDate {
  jy: number;
  jm: number;
  jd: number;
}

export const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
] as const;

/** Jalali week starts on Saturday (JS `getDay() === 6`). */
export const JALALI_WEEKDAY_NAMES = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'] as const;

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** `YYYY-MM-DD` → Jalali parts, or null when the value is not an ISO day. */
export function jalaliFromIso(iso: string | null | undefined): JalaliDate | null {
  if (!iso) return null;
  const m = ISO_RE.exec(iso);
  if (!m) return null;
  const gy = Number(m[1]);
  const gm = Number(m[2]);
  const gd = Number(m[3]);
  const date = new Date(Date.UTC(gy, gm - 1, gd));
  if (date.getUTCFullYear() !== gy || date.getUTCMonth() !== gm - 1 || date.getUTCDate() !== gd) {
    return null;
  }
  return d2j(g2d(gy, gm, gd));
}

/** Jalali parts → `YYYY-MM-DD`, or null when the Jalali day does not exist. */
export function isoFromJalali(jy: number, jm: number, jd: number): string | null {
  if (!Number.isInteger(jy) || !Number.isInteger(jm) || !Number.isInteger(jd)) return null;
  if (jm < 1 || jm > 12 || jd < 1 || jd > jalaliMonthLength(jy, jm)) return null;
  const { gy, gm, gd } = d2g(j2d(jy, jm, jd));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${gy}-${pad(gm)}-${pad(gd)}`;
}

/** `leap === 0` is the jalaali marker for a 366-day year. */
export function isLeapJalaliYear(jy: number): boolean {
  return jalCal(jy).leap === 0;
}

/** Days in a Jalali month: 31 for 1–6, 30 for 7–11, 29/30 (leap) for Esfand. */
export function jalaliMonthLength(jy: number, jm: number): number {
  if (jm <= 6) return 31;
  if (jm <= 11) return 30;
  return isLeapJalaliYear(jy) ? 30 : 29;
}

/** `YYYY-MM-DD` → `۱۴۰۳/۰۸/۱۵`. Returns the input untouched when invalid. */
export function formatJalali(iso: string | null | undefined): string {
  const j = jalaliFromIso(iso);
  if (!j) return iso ?? '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return toFaDigits(`${j.jy}/${pad(j.jm)}/${pad(j.jd)}`);
}

/** `YYYY-MM-DD` → `۱۵ آبان ۱۴۰۳`. Returns the input untouched when invalid. */
export function formatJalaliLong(iso: string | null | undefined): string {
  const j = jalaliFromIso(iso);
  if (!j) return iso ?? '';
  return `${toFaDigits(j.jd)} ${JALALI_MONTH_NAMES[j.jm - 1]} ${toFaDigits(j.jy)}`;
}

/**
 * Parses `1403/08/15` (fa or en digits, `/`, `-` or `.` separators, single-digit
 * parts allowed) into `YYYY-MM-DD`. Returns null when unparseable or out of range.
 */
export function parseJalaliText(text: string): string | null {
  const m = /^(\d{3,4})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{1,2})$/.exec(
    toEnDigits(text.trim()),
  );
  if (!m) return null;
  const year = Number(m[1]);
  // A year past the plausible Jalali range is a pasted/typed Gregorian ISO day —
  // accept it as-is so `2026-05-01` never becomes a nonsense Jalali year. The
  // passthrough demands the full `YYYY-MM-DD` shape: a half-typed `2026-09-1`
  // must NOT fire `2026-09-01` on the wire before the last digit lands.
  if (year > 1700) {
    if (m[2].length !== 2 || m[3].length !== 2) return null;
    const iso = `${m[1]}-${m[2]}-${m[3]}`;
    return jalaliFromIso(iso) ? iso : null;
  }
  return isoFromJalali(year, Number(m[2]), Number(m[3]));
}

/** Today's Jalali date, in the machine's local timezone. */
export function todayJalali(): JalaliDate {
  const now = new Date();
  return d2j(g2d(now.getFullYear(), now.getMonth() + 1, now.getDate()));
}

/** Weekday index of a Jalali day (0 = شنبه … 6 = جمعه). */
export function jalaliWeekday(jy: number, jm: number, jd: number): number {
  const { gy, gm, gd } = d2g(j2d(jy, jm, jd));
  // JS getUTCDay: 0=Sun … 6=Sat. Rebase so Saturday = 0.
  return (new Date(Date.UTC(gy, gm - 1, gd)).getUTCDay() + 1) % 7;
}
