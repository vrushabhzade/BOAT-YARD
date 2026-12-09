import type { AwardKind } from '../api';
import { MAX_SECONDS_INTO_DAY } from './score';

// Award sort keys (Req 14.2-14.5, design "Award holders").
//
// Each Award is one sorted set per Puzzle_Day, read ascending: the lowest key
// holds the Award. The key packs the Award value and the submission time:
//
//   key = value × 100_000 + secondsIntoDay
//
// so a lower value always wins, and on equal values the earlier submission
// wins (Req 14.5). secondsIntoDay is at most 86_399 < 100_000, so the time
// never spills into the value digits. With value capped at MAX_AWARD_VALUE
// the key stays below 1e14 < 2^53 and is an exact integer score.
//
// Two entries with the same value submitted in the same second get equal
// keys. Redis orders equal scores by member, lexicographically, so the
// holder is then the lower userId string. That is deterministic, and it is
// the only case where the Award is not decided by (value, time).

export const AWARD_KINDS: readonly AwardKind[] = ['cheapest', 'fastest', 'fewest'];

/** Multiplier that separates the value digits from the time digits. */
export const AWARD_VALUE_FACTOR = 100_000;

/** Largest Award value that can be encoded (far above any real cost, Tick count or Part count). */
export const MAX_AWARD_VALUE = 999_999_999;

/** The Run summary fields the Awards are decided on. */
export type AwardSource = { cost: number; endTick: number; partCount: number };

/**
 * The value an Award compares (lower is better): Part cost for Cheapest
 * (Req 14.2), Ticks to reach the Far_Dock for Fastest (Req 14.3) and Part
 * count for Fewest_Parts (Req 14.4).
 */
export function awardValue(kind: AwardKind, summary: AwardSource): number {
  switch (kind) {
    case 'cheapest':
      return summary.cost;
    case 'fastest':
      return summary.endTick;
    case 'fewest':
      return summary.partCount;
  }
}

function assertIntInRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer in [0, ${max}], got ${value}`);
  }
}

/** Packs an Award value and a submission time into one ascending sort key. */
export function encodeAwardKey(value: number, secondsIntoDay: number): number {
  assertIntInRange('Award value', value, MAX_AWARD_VALUE);
  assertIntInRange('secondsIntoDay', secondsIntoDay, MAX_SECONDS_INTO_DAY);
  return value * AWARD_VALUE_FACTOR + secondsIntoDay;
}

export type AwardKey = { value: number; secondsIntoDay: number };

/** Inverse of encodeAwardKey. Throws RangeError for numbers it cannot produce. */
export function decodeAwardKey(key: number): AwardKey {
  if (!Number.isSafeInteger(key) || key < 0) {
    throw new RangeError(`Award key must be a non-negative safe integer, got ${key}`);
  }
  const value = Math.trunc(key / AWARD_VALUE_FACTOR);
  const secondsIntoDay = key % AWARD_VALUE_FACTOR;
  assertIntInRange('Award value', value, MAX_AWARD_VALUE);
  assertIntInRange('secondsIntoDay', secondsIntoDay, MAX_SECONDS_INTO_DAY);
  return { value, secondsIntoDay };
}

/**
 * Sort key of one verified Success for one Award (lower is better). Throws
 * RangeError when the value or the time is out of range.
 */
export function awardCandidateKey(
  kind: AwardKind,
  summary: AwardSource,
  secondsIntoDay: number
): number {
  return encodeAwardKey(awardValue(kind, summary), secondsIntoDay);
}
