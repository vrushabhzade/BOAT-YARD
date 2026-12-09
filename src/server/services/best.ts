import { bestResultSchema, type BestResult } from '../../shared/api';
import {
  encodeLeaderboardScore,
  MAX_SECONDS_INTO_DAY,
  nextBestBy,
} from '../../shared/rules/score';
import { secondsIntoDay } from '../../shared/rules/dates';
import type { Logger } from '../deps';
import type { RedisPort } from '../ports';
import { keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';

// Best_Result storage (Req 8.4, 8.5, 12.1).
//
// `post:{postId}:best` is a hash userId → BestResult JSON. A new verified
// result replaces the stored one only when it ranks strictly higher
// (nextBestBy). The read and the write run in one optimistic transaction on
// the hash, so two concurrent submissions from one player cannot overwrite a
// better result with a worse one.
//
// `post:{postId}:wins` is a zset userId → leaderboard score of the player's
// best Success on the post, including Successes submitted after the
// Puzzle_Day (Ghost_Boats read it). It is written in the same MULTI as the
// best hash, and only when the best changes to a Success, so it always
// mirrors the stored best. A Failure can never replace a Success as best:
// every valid design carries at least one Passenger, so a Success always
// delivers more than a Failure's 0.
//
// The hash is shared by every player of the post, so an improvement by one
// player makes a concurrent improvement by another retry. Submissions that do
// not improve write nothing and never conflict.

/** Attempts for the best-result transaction (see the contention note above). */
export const BEST_TX_ATTEMPTS = 5;

/**
 * secondsIntoDay used in the wins score of a Success submitted after its
 * Puzzle_Day: the last second of the day, so a late entry ranks below every
 * on-day entry with the same Score.
 */
export const LATE_SECONDS_INTO_DAY = MAX_SECONDS_INTO_DAY;

/** Leaderboard score of a stored Success (wins zset and, later, `day:{day}:lb`). */
export function winScore(record: BestResult): number {
  const seconds = record.onDay
    ? secondsIntoDay(record.submittedAt)
    : LATE_SECONDS_INTO_DAY;
  return encodeLeaderboardScore(
    record.summary.delivered,
    record.summary.moneySaved,
    seconds
  );
}

/** Parses a stored record; unreadable values are logged and treated as absent. */
export function parseStoredBest(
  raw: string | undefined,
  context: { postId: string; userId: string },
  log?: Logger
): BestResult | undefined {
  if (raw === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    log?.error('Stored Best_Result is not JSON; it will be replaced', context);
    return undefined;
  }
  const parsed = bestResultSchema.safeParse(json);
  if (!parsed.success) {
    log?.error('Stored Best_Result is invalid; it will be replaced', context);
    return undefined;
  }
  return parsed.data;
}

/** The player's stored Best_Result for the post. Redis errors propagate. */
export async function loadBest(
  redis: RedisPort,
  postId: string,
  userId: string,
  log?: Logger
): Promise<BestResult | undefined> {
  const raw = await redis.hGet(keys.postBest(postId), userId);
  return parseStoredBest(raw, { postId, userId }, log);
}

export type BestUpdate = { best: BestResult; improved: boolean };

/**
 * The Boat_Name an improving record is stored with: its own name when the
 * player gave one, else the name of the record it replaces, else
 * `fallbackName` (a generated default, Req 16.6). Without a fallback an
 * unnamed record stays unnamed.
 */
function namedRecord(
  incoming: BestResult,
  stored: BestResult | undefined,
  fallbackName: string | undefined
): BestResult {
  if (incoming.name !== undefined) return incoming;
  const name = stored?.name ?? fallbackName;
  return name === undefined ? incoming : { ...incoming, name };
}

/**
 * Offers a verified result as the player's Best_Result. Returns the best after
 * the offer and whether it changed. A result that does not improve changes
 * nothing, including the stored Boat_Name (Req 8.5); renames go through
 * services/names.ts. Throws on Redis errors and TransactionConflictError
 * after BEST_TX_ATTEMPTS conflicts.
 */
export async function offerBest(
  redis: RedisPort,
  postId: string,
  userId: string,
  incoming: BestResult,
  log?: Logger,
  fallbackName?: string
): Promise<BestUpdate> {
  const bestKey = keys.postBest(postId);
  const winsKey = keys.postWins(postId);
  return withTransaction<BestUpdate>(
    redis,
    [bestKey],
    async (client) => {
      const stored = parseStoredBest(
        await client.hGet(bestKey, userId),
        { postId, userId },
        log
      );
      const next = nextBestBy(
        stored,
        namedRecord(incoming, stored, fallbackName),
        (record) => record.summary
      );
      if (!next.improved) return skip(next);
      return commit(next, async (tx) => {
        await tx.hSet(bestKey, { [userId]: JSON.stringify(next.best) });
        if (next.best.summary.outcome === 'success') {
          await tx.zAdd(winsKey, {
            member: userId,
            score: winScore(next.best),
          });
        }
      });
    },
    { maxAttempts: BEST_TX_ATTEMPTS }
  );
}

/**
 * Renames the player's stored Best_Result boat. Returns the renamed record,
 * or undefined when the player has no Best_Result on the post. The score and
 * the wins entry do not depend on the name, so only the hash is written.
 * Throws on Redis errors and TransactionConflictError.
 */
export async function renameBest(
  redis: RedisPort,
  postId: string,
  userId: string,
  name: string,
  log?: Logger
): Promise<BestResult | undefined> {
  const bestKey = keys.postBest(postId);
  return withTransaction<BestResult | undefined>(
    redis,
    [bestKey],
    async (client) => {
      const stored = parseStoredBest(
        await client.hGet(bestKey, userId),
        { postId, userId },
        log
      );
      if (stored === undefined) return skip(undefined);
      if (stored.name === name) return skip(stored);
      const renamed: BestResult = { ...stored, name };
      return commit(renamed, async (tx) => {
        await tx.hSet(bestKey, { [userId]: JSON.stringify(renamed) });
      });
    },
    { maxAttempts: BEST_TX_ATTEMPTS }
  );
}
