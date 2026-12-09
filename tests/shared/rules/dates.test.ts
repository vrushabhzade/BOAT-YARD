import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayNumber,
  fromDayNumber,
  isoWeekKey,
  isoWeekNumber,
  isPuzzleDay,
  puzzleDayOf,
  secondsIntoDay,
  weekdayIndex,
} from '../../../src/shared/rules/dates';

describe('isPuzzleDay', () => {
  it('accepts real calendar dates, including leap days', () => {
    expect(isPuzzleDay('2026-01-01')).toBe(true);
    expect(isPuzzleDay('2024-02-29')).toBe(true);
    expect(isPuzzleDay('2000-02-29')).toBe(true);
    expect(isPuzzleDay('1970-01-01')).toBe(true);
  });

  it('rejects malformed strings, impossible dates and non-strings', () => {
    for (const bad of [
      '2023-02-29',
      '1900-02-29',
      '2026-13-01',
      '2026-00-10',
      '2026-04-31',
      '2026-01-00',
      '2026-1-01',
      '26-01-01',
      '2026-01-01T00:00:00Z',
      ' 2026-01-01',
      '',
    ]) {
      expect(isPuzzleDay(bad), bad).toBe(false);
    }
    expect(isPuzzleDay(20260101)).toBe(false);
    expect(isPuzzleDay(undefined)).toBe(false);
  });
});

describe('dayNumber and fromDayNumber', () => {
  it('maps the epoch to 0 and known dates to their day counts', () => {
    expect(dayNumber('1970-01-01')).toBe(0);
    expect(dayNumber('1969-12-31')).toBe(-1);
    expect(dayNumber('2000-03-01')).toBe(11_017);
    expect(dayNumber('2026-01-01')).toBe(Date.UTC(2026, 0, 1) / 86_400_000);
  });

  it('round trips', () => {
    for (const day of ['1970-01-01', '2024-02-29', '2025-12-31', '0000-03-01', '9999-12-31']) {
      expect(fromDayNumber(dayNumber(day))).toBe(day);
    }
  });

  it('throws RangeError on bad input', () => {
    expect(() => dayNumber('2023-02-29')).toThrow(RangeError);
    expect(() => fromDayNumber(1.5)).toThrow(RangeError);
    expect(() => fromDayNumber(dayNumber('9999-12-31') + 1)).toThrow(RangeError);
  });
});

describe('puzzleDayOf', () => {
  it('returns the UTC date of the instant', () => {
    expect(puzzleDayOf(0)).toBe('1970-01-01');
    expect(puzzleDayOf(-1)).toBe('1969-12-31');
    expect(puzzleDayOf(Date.UTC(2026, 0, 1, 0, 0, 0))).toBe('2026-01-01');
    expect(puzzleDayOf(Date.UTC(2025, 11, 31, 23, 59, 59, 999))).toBe('2025-12-31');
    expect(puzzleDayOf(Date.UTC(2024, 1, 29, 12))).toBe('2024-02-29');
  });

  it('throws RangeError on a non-finite instant', () => {
    expect(() => puzzleDayOf(Number.NaN)).toThrow(RangeError);
    expect(() => puzzleDayOf(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('secondsIntoDay', () => {
  it('is 0 at midnight and 86399 at 23:59:59', () => {
    expect(secondsIntoDay(Date.UTC(2026, 0, 1, 0, 0, 0))).toBe(0);
    expect(secondsIntoDay(Date.UTC(2026, 0, 1, 23, 59, 59))).toBe(86_399);
    expect(secondsIntoDay(Date.UTC(2026, 0, 1, 23, 59, 59, 999))).toBe(86_399);
    expect(secondsIntoDay(Date.UTC(2026, 0, 1, 1, 2, 3, 500))).toBe(3723);
    expect(secondsIntoDay(-1)).toBe(86_399);
  });
});

describe('addDays', () => {
  it('crosses month, year and leap-day boundaries', () => {
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2023-02-28', 1)).toBe('2023-03-01');
    expect(addDays('2026-03-15', 0)).toBe('2026-03-15');
    expect(addDays('2026-01-01', 365)).toBe('2027-01-01');
  });

  it('throws RangeError on a bad day or a non-integer offset', () => {
    expect(() => addDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addDays('2026-01-01', 0.5)).toThrow(RangeError);
  });
});

describe('weekdayIndex', () => {
  it('uses Monday = 0 through Sunday = 6', () => {
    expect(weekdayIndex('1970-01-01')).toBe(3); // Thursday
    expect(weekdayIndex('1969-12-29')).toBe(0); // Monday, before the epoch
    expect(weekdayIndex('2024-12-30')).toBe(0); // Monday
    expect(weekdayIndex('2026-01-01')).toBe(3); // Thursday
    expect(weekdayIndex('2021-01-03')).toBe(6); // Sunday
    expect(weekdayIndex('2024-02-29')).toBe(3); // Thursday
  });
});

describe('isoWeekKey and isoWeekNumber', () => {
  it('handles ISO week-year boundaries', () => {
    expect(isoWeekKey('2026-01-01')).toBe('2026-W01');
    expect(isoWeekKey('2026-01-04')).toBe('2026-W01');
    expect(isoWeekKey('2026-01-05')).toBe('2026-W02');
    expect(isoWeekKey('2024-12-30')).toBe('2025-W01');
    expect(isoWeekKey('2021-01-03')).toBe('2020-W53');
    expect(isoWeekKey('2020-12-31')).toBe('2020-W53');
    expect(isoWeekKey('2027-01-01')).toBe('2026-W53');
    expect(isoWeekKey('2027-01-04')).toBe('2027-W01');
    expect(isoWeekKey('2008-12-29')).toBe('2009-W01');
  });

  it('returns the week number alone', () => {
    expect(isoWeekNumber('2026-01-05')).toBe(2);
    expect(isoWeekNumber('2021-01-03')).toBe(53);
    expect(isoWeekNumber('2024-12-30')).toBe(1);
  });

  it('changes between Sunday and the following Monday only', () => {
    expect(isoWeekKey('2026-03-08')).toBe(isoWeekKey('2026-03-02'));
    expect(isoWeekKey('2026-03-09')).not.toBe(isoWeekKey('2026-03-08'));
  });
});
