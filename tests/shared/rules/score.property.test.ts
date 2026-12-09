import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compareResults,
  decodeLeaderboardScore,
  encodeLeaderboardScore,
  nextBest,
  nextBestBy,
  MAX_DELIVERED,
  MAX_SAVED,
  MAX_SECONDS_INTO_DAY,
  type LeaderboardScore,
  type Rankable,
} from '../../../src/shared/rules/score';
import type { RunSummary } from '../../../src/shared/sim/types';
import { arbDelivered, arbMoneySaved, arbRunSummary } from '../../gen/arbRunSummary';

const RUNS = { numRuns: 200 };

/** Reference Score order: lexicographic on (delivered, moneySaved). */
function refCompare(a: Rankable, b: Rankable): -1 | 0 | 1 {
  const da = a.delivered - b.delivered;
  if (da !== 0) return da > 0 ? 1 : -1;
  const sa = a.moneySaved - b.moneySaved;
  if (sa !== 0) return sa > 0 ? 1 : -1;
  return 0;
}

/** Reference leaderboard order: Score, then earlier submission ranks higher. */
function refCompareTriple(a: LeaderboardScore, b: LeaderboardScore): -1 | 0 | 1 {
  const score = refCompare(
    { delivered: a.delivered, moneySaved: a.saved },
    { delivered: b.delivered, moneySaved: b.saved }
  );
  if (score !== 0) return score;
  if (a.secondsIntoDay !== b.secondsIntoDay) {
    return a.secondsIntoDay < b.secondsIntoDay ? 1 : -1;
  }
  return 0;
}

function sign(n: number): -1 | 0 | 1 {
  if (n > 0) return 1;
  if (n < 0) return -1;
  return 0;
}

/** Mixed small/full range so equal fields occur often. */
const arbSecondsIntoDay = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: 0, max: 5 }) },
  { weight: 1, arbitrary: fc.integer({ min: 0, max: MAX_SECONDS_INTO_DAY }) }
);

/** delivered can be 0 in a triple (the encoder accepts it). */
const arbTripleDelivered = fc.oneof(fc.constant(0), arbDelivered);

const arbTriple: fc.Arbitrary<LeaderboardScore> = fc.record(
  {
    delivered: arbTripleDelivered,
    saved: arbMoneySaved,
    secondsIntoDay: arbSecondsIntoDay,
  },
  { noNullPrototype: true }
);

describe('Property 12: Ranking order and leaderboard encoding', () => {
  it('compareResults is reflexive', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 8.3**
    fc.assert(
      fc.property(arbRunSummary, (a) => {
        expect(compareResults(a, a)).toBe(0);
        expect(compareResults(a, { ...a })).toBe(0);
      }),
      RUNS
    );
  });

  it('compareResults is antisymmetric', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 8.3**
    fc.assert(
      fc.property(arbRunSummary, arbRunSummary, (a, b) => {
        // `0 - x` avoids comparing -0 with 0.
        expect(compareResults(a, b)).toBe(0 - compareResults(b, a));
      }),
      RUNS
    );
  });

  it('compareResults is transitive', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 8.3**
    fc.assert(
      fc.property(arbRunSummary, arbRunSummary, arbRunSummary, (a, b, c) => {
        if (compareResults(a, b) >= 0 && compareResults(b, c) >= 0) {
          expect(compareResults(a, c)).toBeGreaterThanOrEqual(0);
        }
        if (compareResults(a, b) > 0 && compareResults(b, c) >= 0) {
          expect(compareResults(a, c)).toBe(1);
        }
      }),
      RUNS
    );
  });

  it('compareResults orders by delivered, then moneySaved', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 8.3**
    fc.assert(
      fc.property(arbRunSummary, arbRunSummary, (a, b) => {
        expect(compareResults(a, b)).toBe(refCompare(a, b));
      }),
      RUNS
    );
  });

  it('decode(encode(triple)) returns the same triple', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 13.2**
    fc.assert(
      fc.property(arbTriple, (t) => {
        const n = encodeLeaderboardScore(t.delivered, t.saved, t.secondsIntoDay);
        expect(Number.isSafeInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(decodeLeaderboardScore(n)).toStrictEqual(t);
      }),
      RUNS
    );
  });

  it('encoded scores order by Score, then earlier submission', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 13.2**
    fc.assert(
      fc.property(arbTriple, arbTriple, (t1, t2) => {
        const e1 = encodeLeaderboardScore(t1.delivered, t1.saved, t1.secondsIntoDay);
        const e2 = encodeLeaderboardScore(t2.delivered, t2.saved, t2.secondsIntoDay);
        expect(sign(e1 - e2)).toBe(refCompareTriple(t1, t2));
      }),
      RUNS
    );
  });

  it('encoding agrees with compareResults on summaries submitted at the same time', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 8.3, 13.2**
    fc.assert(
      fc.property(arbRunSummary, arbRunSummary, arbSecondsIntoDay, (a, b, s) => {
        const ea = encodeLeaderboardScore(a.delivered, a.moneySaved, s);
        const eb = encodeLeaderboardScore(b.delivered, b.moneySaved, s);
        expect(sign(ea - eb)).toBe(compareResults(a, b));
      }),
      RUNS
    );
  });

  it('rejects encoder inputs outside the valid ranges', () => {
    // Feature: boat-yard, Property 12: Ranking order and leaderboard encoding
    // **Validates: Requirements 13.2**
    const arbBad = fc.oneof(
      fc.integer({ min: -1_000, max: -1 }),
      fc.double({ noInteger: true, noDefaultInfinity: true, noNaN: true })
    );
    fc.assert(
      fc.property(arbTriple, fc.integer({ min: 0, max: 2 }), arbBad, (t, field, bad) => {
        const args: [number, number, number] = [t.delivered, t.saved, t.secondsIntoDay];
        args[field] = bad;
        expect(() => encodeLeaderboardScore(...args)).toThrow(RangeError);
      }),
      RUNS
    );
    expect(() => encodeLeaderboardScore(MAX_DELIVERED + 1, 0, 0)).toThrow(RangeError);
    expect(() => encodeLeaderboardScore(0, MAX_SAVED + 1, 0)).toThrow(RangeError);
  });
});

type Tagged = { index: number; summary: RunSummary };

describe('Property 13: Best result fold', () => {
  it('folding nextBest yields the first maximal result and flags strict improvements', () => {
    // Feature: boat-yard, Property 13: Best result fold
    // **Validates: Requirements 8.4, 8.5**
    fc.assert(
      fc.property(fc.array(arbRunSummary, { minLength: 1, maxLength: 20 }), (summaries) => {
        const records: Tagged[] = summaries.map((summary, index) => ({ index, summary }));
        const rank = (r: Tagged) => r.summary;

        let best: Tagged | undefined;
        const improvedFlags: boolean[] = [];
        for (const record of records) {
          const step = nextBestBy(best, record, rank);
          improvedFlags.push(step.improved);
          best = step.best;
        }

        // Reference: index of the first element achieving the maximum.
        let firstMax = 0;
        for (let i = 1; i < summaries.length; i++) {
          const candidate = summaries[i];
          const current = summaries[firstMax];
          if (candidate && current && refCompare(candidate, current) > 0) firstMax = i;
        }
        expect(best?.index).toBe(firstMax);

        // Reference: improved exactly when strictly higher than the previous best.
        const expectedFlags: boolean[] = [];
        let refBest: RunSummary | undefined;
        for (const s of summaries) {
          const improved = refBest === undefined || refCompare(s, refBest) > 0;
          expectedFlags.push(improved);
          if (improved) refBest = s;
        }
        expect(improvedFlags).toStrictEqual(expectedFlags);
        expect(improvedFlags[0]).toBe(true);
      }),
      RUNS
    );
  });

  it('nextBest keeps the identical stored object unless strictly beaten', () => {
    // Feature: boat-yard, Property 13: Best result fold
    // **Validates: Requirements 8.4, 8.5**
    fc.assert(
      fc.property(arbRunSummary, arbRunSummary, (stored, incoming) => {
        const step = nextBest(stored, incoming);
        if (compareResults(incoming, stored) > 0) {
          expect(step.best).toBe(incoming);
          expect(step.improved).toBe(true);
        } else {
          expect(step.best).toBe(stored);
          expect(step.improved).toBe(false);
        }
      }),
      RUNS
    );
  });
});

describe('Property 10: Bonus consistency (scoring half)', () => {
  it('results differing only in bonusAchieved compare equal and encode equally', () => {
    // Feature: boat-yard, Property 10: Bonus consistency
    // **Validates: Requirements 7.9**
    fc.assert(
      fc.property(arbRunSummary, arbSecondsIntoDay, (summary, s) => {
        const withBonus: RunSummary = { ...summary, bonusAchieved: true };
        const withoutBonus: RunSummary = { ...summary, bonusAchieved: false };
        expect(compareResults(withBonus, withoutBonus)).toBe(0);
        expect(compareResults(withoutBonus, withBonus)).toBe(0);
        expect(encodeLeaderboardScore(withBonus.delivered, withBonus.moneySaved, s)).toBe(
          encodeLeaderboardScore(withoutBonus.delivered, withoutBonus.moneySaved, s)
        );
        // A bonus-only difference never replaces a stored Best_Result.
        expect(nextBest(withoutBonus, withBonus).improved).toBe(false);
        expect(nextBest(withBonus, withoutBonus).improved).toBe(false);
      }),
      RUNS
    );
  });
});
