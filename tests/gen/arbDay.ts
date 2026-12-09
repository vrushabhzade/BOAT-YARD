// fast-check generators for Puzzle_Days and instants (design: Testing Strategy,
// "arbDay produces dates from 2025 to 2035").

import * as fc from 'fast-check';
import { dayNumber, fromDayNumber } from '../../src/shared/rules/dates';

/** Day number of 2025-01-01, the first day `arbDay` can produce. */
export const FIRST_DAY_NUMBER = dayNumber('2025-01-01');
/** Day number of 2035-12-31, the last day `arbDay` can produce. */
export const LAST_DAY_NUMBER = dayNumber('2035-12-31');

const MS_PER_DAY = 86_400_000;

/** A day number (days since 1970-01-01) from 2025-01-01 to 2035-12-31. */
export function arbDayNumber(): fc.Arbitrary<number> {
  return fc.integer({ min: FIRST_DAY_NUMBER, max: LAST_DAY_NUMBER });
}

/** A `YYYY-MM-DD` Puzzle_Day from 2025-01-01 to 2035-12-31. */
export function arbDay(): fc.Arbitrary<string> {
  return arbDayNumber().map(fromDayNumber);
}

/** An integer epoch-millisecond instant from 2025-01-01T00:00:00.000Z to 2035-12-31T23:59:59.999Z. */
export function arbInstant(): fc.Arbitrary<number> {
  return fc.integer({
    min: FIRST_DAY_NUMBER * MS_PER_DAY,
    max: (LAST_DAY_NUMBER + 1) * MS_PER_DAY - 1,
  });
}
