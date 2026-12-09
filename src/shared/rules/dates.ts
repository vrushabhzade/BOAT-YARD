/**
 * UTC calendar helpers for Puzzle_Days (Req 11.2, 11.8, 11.9, 12.3, 12.4, 12.6).
 *
 * A Puzzle_Day is a `YYYY-MM-DD` string for a UTC date. All arithmetic uses
 * integer day numbers (days since 1970-01-01) and never reads the clock or the
 * local time zone. Callers pass instants as epoch milliseconds.
 */

const MS_PER_DAY = 86_400_000;
const MS_PER_SECOND = 1000;
const MIN_YEAR = 0;
const MAX_YEAR = 9999;
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

type YMD = { year: number; month: number; day: number };

function parseDay(s: string): YMD | undefined {
  const match = DAY_PATTERN.exec(s);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return undefined;
  if (day < 1 || day > daysInMonth(year, month)) return undefined;
  return { year, month, day };
}

function requireDay(s: string): YMD {
  const ymd = parseDay(s);
  if (!ymd) throw new RangeError(`Invalid Puzzle_Day: ${JSON.stringify(s)}`);
  return ymd;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** True when `s` is a strict `YYYY-MM-DD` string naming a real calendar date. */
export function isPuzzleDay(s: unknown): s is string {
  return typeof s === 'string' && parseDay(s) !== undefined;
}

/** Days since 1970-01-01 (proleptic Gregorian calendar). */
export function dayNumber(day: string): number {
  const { year, month, day: d } = requireDay(day);
  // Howard Hinnant's days_from_civil, with March as the first month of the year.
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

/** Inverse of `dayNumber`. Throws RangeError outside years 0000 to 9999. */
export function fromDayNumber(n: number): string {
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`Day number must be a safe integer: ${n}`);
  }
  // Howard Hinnant's civil_from_days.
  const z = n + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) / 365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    throw new RangeError(`Day number ${n} is outside years ${MIN_YEAR} to ${MAX_YEAR}`);
  }
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;
}

function requireInstant(instantMs: number): void {
  if (!Number.isFinite(instantMs)) {
    throw new RangeError(`Instant must be a finite number of milliseconds: ${instantMs}`);
  }
}

/** The UTC Puzzle_Day containing the instant (Req 11.2). */
export function puzzleDayOf(instantMs: number): string {
  requireInstant(instantMs);
  return fromDayNumber(Math.floor(instantMs / MS_PER_DAY));
}

/** Whole seconds elapsed since 00:00:00 UTC of the instant's Puzzle_Day (0 to 86399). */
export function secondsIntoDay(instantMs: number): number {
  requireInstant(instantMs);
  const msIntoDay = instantMs - Math.floor(instantMs / MS_PER_DAY) * MS_PER_DAY;
  return Math.floor(msIntoDay / MS_PER_SECOND);
}

/** The Puzzle_Day `n` days after `day` (negative `n` goes back). */
export function addDays(day: string, n: number): string {
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`Day offset must be a safe integer: ${n}`);
  }
  return fromDayNumber(dayNumber(day) + n);
}

/** UTC weekday with Monday = 0 through Sunday = 6. */
export function weekdayIndex(day: string): number {
  // 1970-01-01 was a Thursday (index 3).
  const index = (dayNumber(day) + 3) % 7;
  return index < 0 ? index + 7 : index;
}

type IsoWeek = { isoYear: number; week: number };

function isoWeekOf(day: string): IsoWeek {
  const n = dayNumber(day);
  // The ISO week belongs to the year that contains its Thursday.
  const thursday = n - weekdayIndex(day) + 3;
  const isoYear = Number(fromDayNumber(thursday).slice(0, 4));
  const jan1 = dayNumber(`${pad(isoYear, 4)}-01-01`);
  return { isoYear, week: Math.floor((thursday - jan1) / 7) + 1 };
}

/** ISO 8601 week number (1 to 53). */
export function isoWeekNumber(day: string): number {
  return isoWeekOf(day).week;
}

/** ISO 8601 week key such as `2026-W02`, using the ISO week-numbering year. */
export function isoWeekKey(day: string): string {
  const { isoYear, week } = isoWeekOf(day);
  return `${pad(isoYear, 4)}-W${pad(week, 2)}`;
}
