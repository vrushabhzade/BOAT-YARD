import { PART_STATS } from '../sim/constants';
import type { PartType } from '../sim/types';

/** Anything with a list of typed Parts (a RaftDesign or a subset of one). */
export type CostedDesign = {
  parts: ReadonlyArray<{ type: PartType }>;
};

/** Total Part cost from the shared constants table (Req 8.2). */
export function partCost(design: CostedDesign): number {
  let total = 0;
  for (const part of design.parts) {
    total += PART_STATS[part.type].cost;
  }
  return total;
}

/** Money_Saved = Budget − total Part cost (Req 8.2). Negative when over budget. */
export function moneySaved(design: CostedDesign, budget: number): number {
  return budget - partCost(design);
}

/**
 * The fields that make up a Score (Req 8.3). RunResult and RunSummary both fit.
 * Everything else, including bonusAchieved, is ignored by ranking (Req 7.9).
 */
export type Rankable = { delivered: number; moneySaved: number };

/**
 * Orders two results by Score: Passengers delivered descending, then
 * Money_Saved descending (Req 8.3). Returns 1 when `a` ranks higher, -1 when
 * `b` ranks higher and 0 when they are equal.
 */
export function compareResults(a: Rankable, b: Rankable): -1 | 0 | 1 {
  if (a.delivered !== b.delivered) return a.delivered > b.delivered ? 1 : -1;
  if (a.moneySaved !== b.moneySaved)
    return a.moneySaved > b.moneySaved ? 1 : -1;
  return 0;
}

export type NextBest<T> = { best: T; improved: boolean };

/**
 * Best_Result update for records that carry their Score through an accessor,
 * such as a stored `{ design, summary, ... }` record (`(r) => r.summary`).
 * The incoming record replaces the stored one only when it ranks strictly
 * higher (Req 8.4, 8.5). With nothing stored, the incoming record becomes the
 * best and `improved` is true.
 */
export function nextBestBy<T>(
  stored: T | undefined,
  incoming: T,
  rank: (record: T) => Rankable
): NextBest<T> {
  if (stored === undefined) return { best: incoming, improved: true };
  if (compareResults(rank(incoming), rank(stored)) > 0) {
    return { best: incoming, improved: true };
  }
  return { best: stored, improved: false };
}

/** `nextBestBy` for records that are themselves Rankable (RunResult, RunSummary). */
export function nextBest<T extends Rankable>(
  stored: T | undefined,
  incoming: T
): NextBest<T> {
  return nextBestBy(stored, incoming, (record) => record);
}

// Leaderboard encoding (design: "Leaderboard score").
// score = delivered × 1e10 + saved × 1e5 + (99_999 − secondsIntoDay)
// With every field capped at 99_999 the maximum is just under 1e15 < 2^53, so
// the value is an exact integer in a Redis sorted-set score.

const DELIVERED_FACTOR = 10_000_000_000;
const SAVED_FACTOR = 100_000;
const FIELD_MAX = 99_999;
/** Last second of a UTC day. Late entries never reach the day leaderboard. */
export const MAX_SECONDS_INTO_DAY = 86_399;
export const MAX_DELIVERED = FIELD_MAX;
export const MAX_SAVED = FIELD_MAX;

export type LeaderboardScore = {
  delivered: number;
  saved: number;
  secondsIntoDay: number;
};

function assertIntInRange(name: string, value: number, max: number): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(
      `${name} must be an integer in [0, ${max}], got ${value}`
    );
  }
}

/**
 * Packs a Score and submission time into one sorted-set number (Req 13.2).
 * Higher is better: more delivered, then more saved, then earlier submission.
 * `saved` is never negative for a validated design because validation
 * rejects any design whose cost exceeds the Budget.
 */
export function encodeLeaderboardScore(
  delivered: number,
  saved: number,
  secondsIntoDay: number
): number {
  assertIntInRange('delivered', delivered, MAX_DELIVERED);
  assertIntInRange('saved', saved, MAX_SAVED);
  assertIntInRange('secondsIntoDay', secondsIntoDay, MAX_SECONDS_INTO_DAY);
  return (
    delivered * DELIVERED_FACTOR +
    saved * SAVED_FACTOR +
    (FIELD_MAX - secondsIntoDay)
  );
}

/** Inverse of encodeLeaderboardScore. Throws RangeError for values it cannot produce. */
export function decodeLeaderboardScore(n: number): LeaderboardScore {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(
      `leaderboard score must be a non-negative safe integer, got ${n}`
    );
  }
  const delivered = Math.trunc(n / DELIVERED_FACTOR);
  const rest = n % DELIVERED_FACTOR;
  const saved = Math.trunc(rest / SAVED_FACTOR);
  const secondsIntoDay = FIELD_MAX - (rest % SAVED_FACTOR);
  assertIntInRange('delivered', delivered, MAX_DELIVERED);
  assertIntInRange('secondsIntoDay', secondsIntoDay, MAX_SECONDS_INTO_DAY);
  return { delivered, saved, secondsIntoDay };
}
