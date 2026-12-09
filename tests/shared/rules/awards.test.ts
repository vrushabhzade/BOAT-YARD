import { describe, expect, it } from 'vitest';
import {
  AWARD_KINDS,
  AWARD_VALUE_FACTOR,
  awardCandidateKey,
  awardValue,
  decodeAwardKey,
  encodeAwardKey,
  MAX_AWARD_VALUE,
} from '../../../src/shared/rules/awards';
import { MAX_SECONDS_INTO_DAY } from '../../../src/shared/rules/score';

// Award sort keys (task 6.3): value × 100_000 + secondsIntoDay, ascending.

const SUMMARY = { cost: 22, endTick: 957, partCount: 4 };

describe('awardValue', () => {
  it('reads cost, endTick and partCount for the three Awards', () => {
    expect(AWARD_KINDS).toEqual(['cheapest', 'fastest', 'fewest']);
    expect(awardValue('cheapest', SUMMARY)).toBe(22);
    expect(awardValue('fastest', SUMMARY)).toBe(957);
    expect(awardValue('fewest', SUMMARY)).toBe(4);
  });
});

describe('awardCandidateKey', () => {
  it('packs the value above the submission time', () => {
    expect(awardCandidateKey('cheapest', SUMMARY, 3_600)).toBe(22 * AWARD_VALUE_FACTOR + 3_600);
    expect(awardCandidateKey('fastest', SUMMARY, 0)).toBe(95_700_000);
    expect(awardCandidateKey('fewest', SUMMARY, MAX_SECONDS_INTO_DAY)).toBe(486_399);
  });

  it('orders by value first, so a lower value submitted later still wins', () => {
    const cheapLate = awardCandidateKey('cheapest', { ...SUMMARY, cost: 21 }, MAX_SECONDS_INTO_DAY);
    const dearEarly = awardCandidateKey('cheapest', SUMMARY, 0);
    expect(cheapLate).toBeLessThan(dearEarly);
  });

  it('orders equal values by submission time, earlier first (Req 14.5)', () => {
    expect(awardCandidateKey('fewest', SUMMARY, 10)).toBeLessThan(
      awardCandidateKey('fewest', SUMMARY, 11)
    );
  });

  it('stays a safe integer at the largest inputs', () => {
    const key = encodeAwardKey(MAX_AWARD_VALUE, MAX_SECONDS_INTO_DAY);
    expect(Number.isSafeInteger(key)).toBe(true);
    expect(key).toBeLessThan(1e14);
  });

  it.each([
    [-1, 0],
    [1.5, 0],
    [MAX_AWARD_VALUE + 1, 0],
    [Number.NaN, 0],
    [0, -1],
    [0, 0.5],
    [0, MAX_SECONDS_INTO_DAY + 1],
  ])('rejects value %d with secondsIntoDay %d', (value, seconds) => {
    expect(() => encodeAwardKey(value, seconds)).toThrow(RangeError);
  });

  it('rejects an out-of-range summary field', () => {
    expect(() => awardCandidateKey('fastest', { ...SUMMARY, endTick: -3 }, 0)).toThrow(RangeError);
  });
});

describe('decodeAwardKey', () => {
  it.each([
    [0, 0],
    [22, 3_600],
    [957, MAX_SECONDS_INTO_DAY],
    [MAX_AWARD_VALUE, MAX_SECONDS_INTO_DAY],
  ])('round-trips value %d at second %d', (value, secondsIntoDay) => {
    expect(decodeAwardKey(encodeAwardKey(value, secondsIntoDay))).toEqual({ value, secondsIntoDay });
  });

  it.each([-1, 1.5, 99_999, Number.MAX_SAFE_INTEGER, Number.POSITIVE_INFINITY])(
    'rejects %d, which encodeAwardKey cannot produce',
    (key) => {
      expect(() => decodeAwardKey(key)).toThrow(RangeError);
    }
  );
});
