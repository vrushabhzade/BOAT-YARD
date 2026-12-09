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
} from '../../../src/shared/rules/score';
import type { RunSummary } from '../../../src/shared/sim/types';

function summary(overrides: Partial<RunSummary>): RunSummary {
  return {
    outcome: 'success',
    endTick: 600,
    delivered: 2,
    cost: 20,
    moneySaved: 10,
    partCount: 5,
    bonusAchieved: false,
    ...overrides,
  };
}

describe('compareResults (Req 8.3, 7.9)', () => {
  it('ranks more Passengers delivered higher', () => {
    const a = summary({ delivered: 3, moneySaved: 0 });
    const b = summary({ delivered: 2, moneySaved: 50 });
    expect(compareResults(a, b)).toBe(1);
    expect(compareResults(b, a)).toBe(-1);
  });

  it('breaks delivered ties by Money_Saved', () => {
    const a = summary({ delivered: 2, moneySaved: 12 });
    const b = summary({ delivered: 2, moneySaved: 11 });
    expect(compareResults(a, b)).toBe(1);
    expect(compareResults(b, a)).toBe(-1);
  });

  it('returns 0 for equal Scores regardless of other fields', () => {
    const a = summary({ endTick: 100, partCount: 3, cost: 5 });
    const b = summary({ endTick: 900, partCount: 9, cost: 99 });
    expect(compareResults(a, b)).toBe(0);
  });

  it('ignores bonusAchieved', () => {
    const a = summary({ bonusAchieved: true });
    const b = summary({ bonusAchieved: false });
    expect(compareResults(a, b)).toBe(0);
  });

  it('accepts the minimal structural type', () => {
    expect(
      compareResults(
        { delivered: 1, moneySaved: 0 },
        { delivered: 0, moneySaved: 99 }
      )
    ).toBe(1);
  });
});

describe('nextBest (Req 8.4, 8.5)', () => {
  it('takes the first result when nothing is stored', () => {
    const first = summary({ outcome: 'failure', reason: 'sank', delivered: 0 });
    expect(nextBest(undefined, first)).toEqual({ best: first, improved: true });
  });

  it('replaces the stored result only when strictly higher', () => {
    const stored = summary({ delivered: 2, moneySaved: 5 });
    const better = summary({ delivered: 2, moneySaved: 6 });
    const result = nextBest(stored, better);
    expect(result.best).toBe(better);
    expect(result.improved).toBe(true);
  });

  it('keeps the stored result on a tie', () => {
    const stored = summary({ delivered: 2, moneySaved: 5, endTick: 900 });
    const tie = summary({
      delivered: 2,
      moneySaved: 5,
      endTick: 100,
      bonusAchieved: true,
    });
    const result = nextBest(stored, tie);
    expect(result.best).toBe(stored);
    expect(result.improved).toBe(false);
  });

  it('keeps the stored result when the incoming one is lower', () => {
    const stored = summary({ delivered: 2, moneySaved: 5 });
    const worse = summary({
      outcome: 'failure',
      reason: 'tipped_over',
      delivered: 0,
      moneySaved: 30,
    });
    expect(nextBest(stored, worse)).toEqual({ best: stored, improved: false });
  });

  it('nextBestBy ranks wrapped records through the accessor', () => {
    type Stored = { name: string; summary: RunSummary };
    const stored: Stored = { name: 'old', summary: summary({ moneySaved: 5 }) };
    const incoming: Stored = {
      name: 'new',
      summary: summary({ moneySaved: 7 }),
    };
    const rank = (r: Stored) => r.summary;
    expect(nextBestBy(stored, incoming, rank)).toEqual({
      best: incoming,
      improved: true,
    });
    expect(nextBestBy(incoming, stored, rank)).toEqual({
      best: incoming,
      improved: false,
    });
  });
});

describe('leaderboard encoding (Req 13.2)', () => {
  it('encodes with the documented formula', () => {
    expect(encodeLeaderboardScore(3, 12, 0)).toBe(3 * 1e10 + 12 * 1e5 + 99_999);
    expect(encodeLeaderboardScore(0, 0, MAX_SECONDS_INTO_DAY)).toBe(
      99_999 - 86_399
    );
  });

  it('round-trips examples and boundary values', () => {
    const cases: Array<[number, number, number]> = [
      [0, 0, 0],
      [0, 0, MAX_SECONDS_INTO_DAY],
      [2, 15, 3_600],
      [MAX_DELIVERED, MAX_SAVED, 0],
      [MAX_DELIVERED, MAX_SAVED, MAX_SECONDS_INTO_DAY],
    ];
    for (const [delivered, saved, secondsIntoDay] of cases) {
      const n = encodeLeaderboardScore(delivered, saved, secondsIntoDay);
      expect(Number.isSafeInteger(n)).toBe(true);
      expect(decodeLeaderboardScore(n)).toEqual({
        delivered,
        saved,
        secondsIntoDay,
      });
    }
  });

  it('orders by delivered, then saved, then earlier submission', () => {
    expect(encodeLeaderboardScore(3, 0, MAX_SECONDS_INTO_DAY)).toBeGreaterThan(
      encodeLeaderboardScore(2, MAX_SAVED, 0)
    );
    expect(encodeLeaderboardScore(2, 11, MAX_SECONDS_INTO_DAY)).toBeGreaterThan(
      encodeLeaderboardScore(2, 10, 0)
    );
    expect(encodeLeaderboardScore(2, 10, 100)).toBeGreaterThan(
      encodeLeaderboardScore(2, 10, 101)
    );
  });

  it('rejects out-of-range or non-integer inputs', () => {
    expect(() => encodeLeaderboardScore(-1, 0, 0)).toThrow(RangeError);
    expect(() => encodeLeaderboardScore(MAX_DELIVERED + 1, 0, 0)).toThrow(
      RangeError
    );
    expect(() => encodeLeaderboardScore(1, -1, 0)).toThrow(RangeError);
    expect(() => encodeLeaderboardScore(1, MAX_SAVED + 1, 0)).toThrow(
      RangeError
    );
    expect(() => encodeLeaderboardScore(1, 0, -1)).toThrow(RangeError);
    expect(() =>
      encodeLeaderboardScore(1, 0, MAX_SECONDS_INTO_DAY + 1)
    ).toThrow(RangeError);
    expect(() => encodeLeaderboardScore(1.5, 0, 0)).toThrow(RangeError);
    expect(() => encodeLeaderboardScore(1, Number.NaN, 0)).toThrow(RangeError);
  });

  it('rejects values the encoder cannot produce', () => {
    expect(() => decodeLeaderboardScore(-1)).toThrow(RangeError);
    expect(() => decodeLeaderboardScore(1.5)).toThrow(RangeError);
    expect(() => decodeLeaderboardScore(Number.MAX_SAFE_INTEGER + 1)).toThrow(
      RangeError
    );
    // Low field below 99_999 − 86_399 would mean secondsIntoDay > 86_399.
    expect(() => decodeLeaderboardScore(0)).toThrow(RangeError);
    // delivered field above the cap.
    expect(() =>
      decodeLeaderboardScore((MAX_DELIVERED + 1) * 1e10 + 99_999)
    ).toThrow(RangeError);
  });
});
