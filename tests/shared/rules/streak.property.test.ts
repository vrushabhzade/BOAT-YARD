// Feature: boat-yard, Property 20: Streak model equivalence

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { dayNumber, fromDayNumber } from '../../../src/shared/rules/dates';
import {
  applyStreakSuccess,
  readStreak,
  type StreakProfile,
} from '../../../src/shared/rules/streak';
import { arbDay, arbDayNumber } from '../../gen/arbDay';

const RUNS = { numRuns: 300 };

/** One verified Success: the post's Puzzle_Day and the Puzzle_Day it was submitted on. */
type SuccessEvent = { successDay: string; submittedOnDay: string };

type Step = { gap: number; lateBy: number };

/**
 * Chronologically ordered Success events. Wall-clock submission days never go
 * backwards (gaps of 0 to 3 days, so repeats on one day are common). Each event
 * is on-day (lateBy 0) or late by 1 to 5 days, i.e. submitted to an older post.
 */
function arbEvents(): fc.Arbitrary<SuccessEvent[]> {
  const arbStep: fc.Arbitrary<Step> = fc.record({
    gap: fc.integer({ min: 0, max: 3 }),
    lateBy: fc.oneof(
      { weight: 3, arbitrary: fc.constant(0) },
      { weight: 1, arbitrary: fc.integer({ min: 1, max: 5 }) },
    ),
  });
  return fc
    .tuple(arbDayNumber(), fc.array(arbStep, { minLength: 0, maxLength: 40 }))
    .map(([start, steps]) => {
      let submitted = start;
      return steps.map((step) => {
        submitted += step.gap;
        return {
          successDay: fromDayNumber(submitted - step.lateBy),
          submittedOnDay: fromDayNumber(submitted),
        };
      });
    });
}

type Model = { current: number; longest: number; lastSuccessDay?: string };

/** Reference model built only from the set of on-day success days. */
function model(events: SuccessEvent[]): Model {
  const days = [
    ...new Set(
      events.filter((e) => e.successDay === e.submittedOnDay).map((e) => dayNumber(e.successDay)),
    ),
  ].sort((a, b) => a - b);
  let current = 0;
  let longest = 0;
  let prev: number | undefined;
  for (const d of days) {
    current = prev !== undefined && d === prev + 1 ? current + 1 : 1;
    longest = Math.max(longest, current);
    prev = d;
  }
  return prev === undefined ? { current, longest } : { current, longest, lastSuccessDay: fromDayNumber(prev) };
}

function fold(events: SuccessEvent[]): StreakProfile {
  let profile: StreakProfile = { streak: 0, longest: 0 };
  for (const e of events) {
    profile = applyStreakSuccess(profile, e.successDay, e.submittedOnDay);
  }
  return profile;
}

describe('Property 20: Streak model equivalence', () => {
  it('folding applyStreakSuccess over Success events matches the reference model', () => {
    // **Validates: Requirements 12.2, 12.3, 12.4, 12.5**
    fc.assert(
      fc.property(arbEvents(), (events) => {
        const profile = fold(events);
        const expected = model(events);
        expect(profile.streak).toBe(expected.current);
        expect(profile.longest).toBe(expected.longest);
        expect(profile.lastSuccessDay).toBe(expected.lastSuccessDay);
      }),
      RUNS,
    );
  });

  it('late Successes and repeat Successes on a counted day change nothing', () => {
    // **Validates: Requirements 12.2, 12.7**
    fc.assert(
      fc.property(arbEvents(), (events) => {
        let profile: StreakProfile = { streak: 0, longest: 0 };
        for (const e of events) {
          const snapshot = { ...profile };
          const next = applyStreakSuccess(profile, e.successDay, e.submittedOnDay);
          const late = e.successDay !== e.submittedOnDay;
          const repeat = profile.lastSuccessDay === e.successDay;
          if (late || repeat) {
            expect(next).toBe(profile);
          } else {
            expect(next).not.toBe(profile);
            expect(next.lastSuccessDay).toBe(e.successDay);
          }
          expect(profile).toEqual(snapshot);
          profile = next;
        }
      }),
      RUNS,
    );
  });

  it('readStreak shows the stored Streak only on the last success day or the day after', () => {
    // **Validates: Requirements 12.6**
    fc.assert(
      fc.property(arbEvents(), fc.integer({ min: 0, max: 6 }), (events, wait) => {
        const profile = fold(events);
        const lastSubmitted = events.at(-1)?.submittedOnDay ?? '2025-01-01';
        const today = fromDayNumber(dayNumber(lastSubmitted) + wait);
        const view = readStreak(profile, today);
        expect(view.longest).toBe(profile.longest);
        const last = profile.lastSuccessDay;
        if (last === undefined) {
          expect(view.current).toBe(0);
        } else {
          const alive = dayNumber(today) <= dayNumber(last) + 1;
          expect(view.current).toBe(alive ? profile.streak : 0);
        }
      }),
      RUNS,
    );
  });

  it('readStreak returns current 0 for any profile whose last success is before yesterday', () => {
    // **Validates: Requirements 12.6**
    fc.assert(
      fc.property(
        arbDay(),
        fc.integer({ min: 1, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 30 }),
        (last, streak, extra, wait) => {
          const profile: StreakProfile = { streak, longest: streak + extra, lastSuccessDay: last };
          const today = fromDayNumber(dayNumber(last) + wait);
          expect(readStreak(profile, today)).toEqual({
            current: wait <= 1 ? streak : 0,
            longest: streak + extra,
          });
        },
      ),
      RUNS,
    );
  });
});
