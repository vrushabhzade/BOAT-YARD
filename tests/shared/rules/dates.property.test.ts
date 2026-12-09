// Feature: boat-yard, Property 18: Puzzle day and rotation coverage (date part)
//
// The rotation part of Property 18 is added in task 4.2. `Date` is used here
// only as an independent oracle; the code under test never reads it.

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayNumber,
  fromDayNumber,
  isPuzzleDay,
  isoWeekKey,
  isoWeekNumber,
  puzzleDayOf,
  secondsIntoDay,
  weekdayIndex,
} from '../../../src/shared/rules/dates';
import { arbDay, arbDayNumber, arbInstant } from '../../gen/arbDay';

const RUNS = { numRuns: 300 };
const MS_PER_DAY = 86_400_000;

function oracleDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function oracleMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** Monday = 0 through Sunday = 6, from `Date`. */
function oracleWeekday(day: string): number {
  return (new Date(oracleMs(day)).getUTCDay() + 6) % 7;
}

/**
 * Independent ISO 8601 week oracle: week 1 is the week containing 4 January,
 * and a day belongs to the ISO year of its week's Thursday.
 */
function oracleIsoWeek(day: string): { isoYear: number; week: number } {
  const ms = oracleMs(day);
  const thursdayMs = ms + (3 - oracleWeekday(day)) * MS_PER_DAY;
  const isoYear = new Date(thursdayMs).getUTCFullYear();
  const jan4Ms = Date.UTC(isoYear, 0, 4);
  const jan4Weekday = (new Date(jan4Ms).getUTCDay() + 6) % 7;
  const week1MondayMs = jan4Ms - jan4Weekday * MS_PER_DAY;
  const mondayMs = ms - oracleWeekday(day) * MS_PER_DAY;
  return { isoYear, week: Math.round((mondayMs - week1MondayMs) / (7 * MS_PER_DAY)) + 1 };
}

describe('Property 18 (date part): Puzzle day and ISO week', () => {
  it('puzzleDayOf matches the UTC date and secondsIntoDay matches the UTC clock', () => {
    // **Validates: Requirements 11.2**
    fc.assert(
      fc.property(arbInstant(), (ms) => {
        const day = puzzleDayOf(ms);
        expect(day).toBe(oracleDay(ms));
        expect(isPuzzleDay(day)).toBe(true);
        const d = new Date(ms);
        const expected = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
        expect(secondsIntoDay(ms)).toBe(expected);
      }),
      RUNS,
    );
  });

  it('dayNumber, fromDayNumber and addDays agree with each other and with Date', () => {
    // **Validates: Requirements 11.2, 12.3, 12.4**
    fc.assert(
      fc.property(arbDayNumber(), fc.integer({ min: -800, max: 800 }), (n, offset) => {
        const day = fromDayNumber(n);
        expect(dayNumber(day)).toBe(n);
        expect(day).toBe(oracleDay(n * MS_PER_DAY));
        const moved = addDays(day, offset);
        expect(dayNumber(moved)).toBe(n + offset);
        expect(moved).toBe(oracleDay((n + offset) * MS_PER_DAY));
        expect(addDays(moved, -offset)).toBe(day);
      }),
      RUNS,
    );
  });

  it('weekdayIndex is Monday = 0 through Sunday = 6', () => {
    // **Validates: Requirements 11.2**
    fc.assert(
      fc.property(arbDay(), (day) => {
        expect(weekdayIndex(day)).toBe(oracleWeekday(day));
      }),
      RUNS,
    );
  });

  it('isoWeekNumber is in 1..53, matches an independent oracle and agrees with isoWeekKey', () => {
    // **Validates: Requirements 25.3**
    fc.assert(
      fc.property(arbDay(), (day) => {
        const week = isoWeekNumber(day);
        expect(week).toBeGreaterThanOrEqual(1);
        expect(week).toBeLessThanOrEqual(53);
        const oracle = oracleIsoWeek(day);
        expect(week).toBe(oracle.week);
        expect(isoWeekKey(day)).toBe(`${oracle.isoYear}-W${String(oracle.week).padStart(2, '0')}`);
      }),
      RUNS,
    );
  });

  it('isoWeekKey changes between consecutive days exactly when the later day is a Monday', () => {
    // **Validates: Requirements 25.3**
    fc.assert(
      fc.property(arbDay(), (day) => {
        const next = addDays(day, 1);
        const changed = isoWeekKey(day) !== isoWeekKey(next);
        expect(changed).toBe(weekdayIndex(next) === 0);
        if (changed) expect(weekdayIndex(day)).toBe(6);
      }),
      RUNS,
    );
  });
});
