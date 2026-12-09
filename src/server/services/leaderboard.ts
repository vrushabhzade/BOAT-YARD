import {
  LEADERBOARD_SIZE,
  type BestResult,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type LeaderboardYou,
} from '../../shared/api';
import { decodeLeaderboardScore } from '../../shared/rules/score';
import {
  removedFromHash,
  selectPublic,
  type PublicEntry,
  type RemovedSet,
} from '../../shared/rules/select';
import type { Logger, ServerDeps } from '../deps';
import type { RedisPort, ZMember } from '../ports';
import { keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { BEST_TX_ATTEMPTS, parseStoredBest, winScore } from './best';
import { entryIdsFor } from './entries';
import { labelsFor } from './players';
import type { SubmitHook } from './submit';

// Daily_Leaderboard (Req 13.1-13.6).
//
// `day:{day}:lb` is a zset userId → encoded leaderboard score
// (delivered, Money_Saved, earlier submission) holding each player's best
// on-day Success for that Puzzle_Day. Only a Success submitted during its
// Puzzle_Day is written (Req 13.1, 13.4); a late Best_Result never is
// (Req 13.5).
//
// Writing. After offerBest stores an improved on-day Success, the hook copies
// the stored best into the day zset inside a transaction that watches the
// post's best hash. The value written is read from the hash under that
// watch, so if a later improvement commits meanwhile the copy retries and
// writes the newer score. The zset therefore always ends at the score of the
// player's latest on-day best and never moves down: a worse resubmission does
// not improve the best and writes nothing.
//
// Reading. Moderator removals are stored per post (`post:{postId}:removed`),
// and the day's leaderboard is read together with the removal hash of the
// post being viewed, which is that day's Daily_Post. Removed entries are left
// out of the rows and do not take a rank (Req 13.6). Only a bounded slice of
// the zset is read:
// - Top rows: the first LEADERBOARD_SIZE + |removed| members by rank (enough
//   to hold LEADERBOARD_SIZE non-removed rows), plus every member tied with
//   the last one read, so the shared ordering (score descending, userId
//   ascending) in rules/select.ts can be applied exactly.
// - Own rank: counted from zRank, zCard and the members tied with the
//   player's score, minus removed members ranked ahead.
// - Labels: read from each listed player's profile at response time
//   (players.labelsFor), so a Display_Name_Opt_In change applies to existing
//   rows at once (Req 18.7, 18.8).

type LeaderboardDeps = Pick<ServerDeps, 'redis' | 'log'>;

/** Options of public listings (leaderboard rows and Award holders). */
export type ListingOptions = {
  /**
   * Attach report ids (services/entries.ts) to other players' entries. Set
   * for logged-in viewers only; assigning an id may write to Redis.
   */
  entryIds?: boolean;
};

/**
 * Boat_Name shown for a stored best. Every best stored through submit has a
 * filtered or generated name; the fallback covers records written before
 * Boat_Names existed.
 */
export const UNNAMED_BOAT = 'Unnamed raft';

export function boatNameOf(record: BestResult | undefined): string {
  return record?.name ?? UNNAMED_BOAT;
}

/** The players removed by a Moderator on `postId`. */
export async function loadRemoved(redis: RedisPort, postId: string): Promise<RemovedSet> {
  return removedFromHash(await redis.hGetAll(keys.postRemoved(postId)));
}

/**
 * Copies the player's stored best into `day:{day}:lb` when it is an on-day
 * Success ranking above the current entry. Returns true when it wrote.
 * Throws on Redis errors and TransactionConflictError.
 */
export async function recordOnDaySuccess(
  deps: LeaderboardDeps,
  postId: string,
  userId: string,
  day: string
): Promise<boolean> {
  const bestKey = keys.postBest(postId);
  const lbKey = keys.dayLeaderboard(day);
  return withTransaction<boolean>(
    deps.redis,
    [bestKey],
    async (client) => {
      const best = parseStoredBest(
        await client.hGet(bestKey, userId),
        { postId, userId },
        deps.log
      );
      // A late best is never added (Req 13.5); a Failure never ranks (13.4).
      if (best === undefined || !best.onDay || best.summary.outcome !== 'success') {
        return skip(false);
      }
      const score = winScore(best);
      const stored = await client.zScore(lbKey, userId);
      if (stored !== undefined && stored >= score) return skip(false);
      return commit(true, async (tx) => {
        await tx.zAdd(lbKey, { member: userId, score });
      });
    },
    { maxAttempts: BEST_TX_ATTEMPTS }
  );
}

function compareMember(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 1-based rank of `userId` on the day leaderboard among non-removed entries,
 * in the order of rules/select.ts, or null when the player has no entry or
 * was removed. Redis errors propagate.
 */
export async function loadOwnRank(
  redis: RedisPort,
  day: string,
  userId: string,
  removed: RemovedSet
): Promise<{ rank: number; score: number } | null> {
  if (removed.has(userId)) return null;
  const lbKey = keys.dayLeaderboard(day);
  const score = await redis.zScore(lbKey, userId);
  if (score === undefined) return null;
  // Sequential on purpose: this runs inside every submission, and the
  // concurrency tests' interleaving scheduler allows one pending command per
  // task.
  const ascending = await redis.zRank(lbKey, userId);
  if (ascending === undefined) return null;
  const size = await redis.zCard(lbKey);
  const tied = await redis.zRange(lbKey, score, score, { by: 'score' });

  // Redis orders ascending by (score, member), so the members after this one
  // are those with a higher score plus ties with a larger member.
  const tiedAfter = tied.filter((m) => compareMember(m.member, userId) > 0).length;
  const tiedBefore = tied.filter((m) => compareMember(m.member, userId) < 0).length;
  const higher = size - 1 - ascending - tiedAfter;
  // The public order puts ties with a smaller userId ahead.
  let ahead = Math.max(0, higher) + tiedBefore;

  for (const id of removed) {
    if (id === userId) continue;
    const s = await redis.zScore(lbKey, id);
    if (s === undefined) continue;
    if (s > score || (s === score && compareMember(id, userId) < 0)) ahead--;
  }
  return { rank: ahead + 1, score };
}

/**
 * Members that can make up the top `limit` non-removed rows: the first
 * `limit + |removed|` by rank, descending, plus every member tied with the
 * last of them. Also used by Ghost_Boats on `post:{postId}:wins`.
 */
export async function readTopCandidates(
  redis: RedisPort,
  lbKey: string,
  limit: number,
  removed: RemovedSet
): Promise<ZMember[]> {
  const want = limit + removed.size;
  if (want === 0) return [];
  const top = await redis.zRange(lbKey, 0, want - 1, { by: 'rank', reverse: true });
  const last = top[top.length - 1];
  if (top.length < want || last === undefined) return top;
  const tied = await redis.zRange(lbKey, last.score, last.score, { by: 'score' });
  const seen = new Set(top.map((m) => m.member));
  return [...top, ...tied.filter((m) => !seen.has(m.member))];
}

type Decoded = { delivered: number; moneySaved: number };

function decode(score: number, context: Record<string, unknown>, log: Logger): Decoded | undefined {
  try {
    const { delivered, saved } = decodeLeaderboardScore(score);
    return { delivered, moneySaved: saved };
  } catch {
    log.error('Daily_Leaderboard holds an invalid score; skipping it', { ...context, score });
    return undefined;
  }
}

type Candidate = PublicEntry & Decoded;

/**
 * The public Daily_Leaderboard for `day`, read with the removals of
 * `postId` (the day's Daily_Post): the top `limit` rows and, when
 * `viewerId` is given, the viewer's own rank and Score. Redis errors
 * propagate.
 */
export async function readLeaderboard(
  deps: LeaderboardDeps,
  postId: string,
  day: string,
  viewerId: string | undefined,
  limit: number = LEADERBOARD_SIZE,
  options: ListingOptions = {}
): Promise<LeaderboardResponse> {
  const { redis, log } = deps;
  const lbKey = keys.dayLeaderboard(day);
  const removed = await loadRemoved(redis, postId);

  const candidates: Candidate[] = [];
  for (const member of await readTopCandidates(redis, lbKey, limit, removed)) {
    const decoded = decode(member.score, { day, userId: member.member }, log);
    if (decoded === undefined) continue;
    candidates.push({ userId: member.member, score: member.score, success: true, ...decoded });
  }
  const rows = selectPublic(candidates, { removed, limit });

  const records = await Promise.all(
    rows.map((row) => redis.hGet(keys.postBest(postId), row.userId))
  );
  // Labels are resolved now, from each player's current setting (Req 18.8).
  const label = await labelsFor(deps, rows.map((row) => row.userId));
  // Report ids for other players' rows (Req 18.1).
  const entryIds = options.entryIds
    ? await entryIdsFor(
        redis,
        postId,
        rows.filter((row) => row.userId !== viewerId).map((row) => row.userId)
      )
    : undefined;
  const entries: LeaderboardEntry[] = rows.map((row, i) => {
    const entryId = entryIds?.get(row.userId);
    return {
      rank: i + 1,
      label: label(row.userId),
      boatName: boatNameOf(
        parseStoredBest(records[i], { postId, userId: row.userId }, log)
      ),
      delivered: row.delivered,
      moneySaved: row.moneySaved,
      isYou: row.userId === viewerId,
      ...(entryId === undefined ? {} : { entryId }),
    };
  });

  let you: LeaderboardYou | null = null;
  if (viewerId !== undefined) {
    const own = await loadOwnRank(redis, day, viewerId, removed);
    const decoded =
      own === null ? undefined : decode(own.score, { day, userId: viewerId }, log);
    if (own !== null && decoded !== undefined) {
      you = { rank: own.rank, ...decoded };
    }
  }

  return { puzzleDay: day, entries, you };
}

/**
 * Submit hook: an improved on-day Success is copied to the day leaderboard.
 * Every verified submission gets the player's current rank (or null).
 */
export const leaderboardHook: SubmitHook = async (deps, submission) => {
  const { postId, userId, config, onDay, improved, best } = submission;
  if (onDay && improved && best.summary.outcome === 'success') {
    await recordOnDaySuccess(deps, postId, userId, config.puzzleDay);
  }
  const removed = await loadRemoved(deps.redis, postId);
  const own = await loadOwnRank(deps.redis, config.puzzleDay, userId, removed);
  return own === null ? {} : { rank: own.rank };
};
