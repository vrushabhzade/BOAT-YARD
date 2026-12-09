import {
  GHOST_LIMIT,
  NO_SUCCESS,
  type BestResult,
  type ErrorResponse,
  type GhostBoat,
  type GhostsResponse,
} from '../../shared/api';
import { selectPublic, type RemovedSet } from '../../shared/rules/select';
import type { ServerDeps } from '../deps';
import { isKeyId, keys } from '../redis/keys';
import { loadBest, parseStoredBest } from './best';
import { loadPostConfig } from './config';
import { entryIdsFor } from './entries';
import { boatNameOf, loadRemoved, readTopCandidates } from './leaderboard';
import { labelsFor } from './players';

// Ghost_Boats (Req 15.1-15.6, 18.1).
//
// Who may look. Only a logged-in player whose stored Best_Result on this
// post is a Success (Req 15.1). Any Success counts, including one submitted
// after the Puzzle_Day: Ghost_Boats are a learning aid, not a ranking.
//
// Which boats. `post:{postId}:wins` holds every player's best Success on the
// post, on-day and late, scored like the leaderboard. The ghosts are the top
// GHOST_LIMIT of that ranking (score descending, then userId ascending, from
// rules/select.ts), leaving out the requester and Moderator-removed entries
// (Req 15.2, 15.3, 18.4). Taking the top is simple and deterministic: every
// player sees the same best rafts, which are the most useful to learn from.
// A variety pick (for example one per Score) was considered and left out.
//
// Reading. Only a bounded slice of the zset is read, like the leaderboard:
// GHOST_LIMIT + 1 (to tell whether more exist) + 1 (the requester) +
// |removed| members, plus ties with the last one. Each record is read from
// `post:{postId}:best` one at a time and parsed with the Best_Result
// schema, which includes the Raft_Design schema; an unreadable record, or
// one that is not a Success, is logged and skipped, and the slice is widened
// by the number skipped so it does not cost a ghost. Widening stops after
// MAX_READ_ROUNDS reads.
//
// Response. Boat_Name, Score, public label (username only with
// Display_Name_Opt_In, Req 15.5), the design for local replay (Req 15.4) and
// an opaque report id (Req 18.1). UserIds never leave the Server. `more` is
// true when other qualifying rafts exist beyond the ones returned.

/** Reads of the wins zset before giving up on widening past skipped records. */
export const MAX_READ_ROUNDS = 4;

type Picked = { userId: string; record: BestResult };

type GhostDeps = Pick<ServerDeps, 'redis' | 'log'>;

/**
 * The ghosts `viewerId` may see on `postId`, best first. Callers must have
 * checked that the viewer has a Success. Redis errors propagate.
 */
export async function readGhosts(
  deps: GhostDeps,
  postId: string,
  viewerId: string
): Promise<GhostsResponse> {
  const { redis, log } = deps;
  const winsKey = keys.postWins(postId);
  const bestKey = keys.postBest(postId);
  const removed: RemovedSet = await loadRemoved(redis, postId);

  // userId → parsed record, or null when skipped.
  const cache = new Map<string, BestResult | null>();
  const load = async (userId: string): Promise<BestResult | null> => {
    const cached = cache.get(userId);
    if (cached !== undefined) return cached;
    const record = parseStoredBest(await redis.hGet(bestKey, userId), { postId, userId }, log);
    let usable: BestResult | null = record ?? null;
    if (record === undefined) {
      log.error('ghosts: wins entry without a readable Best_Result; skipping it', {
        postId,
        userId,
      });
    } else if (record.summary.outcome !== 'success') {
      log.error('ghosts: wins entry is not a Success; skipping it', { postId, userId });
      usable = null;
    }
    cache.set(userId, usable);
    return usable;
  };

  let picked: Picked[] = [];
  let exhausted = false;
  let extra = 0;
  for (let round = 0; round < MAX_READ_ROUNDS; round++) {
    const limit = GHOST_LIMIT + 2 + extra;
    const members = await readTopCandidates(redis, winsKey, limit, removed);
    exhausted = members.length < limit + removed.size;
    const ranked = selectPublic(
      members.map((m) => ({ userId: m.member, score: m.score, success: true })),
      { excludeUser: viewerId, removed, limit: members.length }
    );

    picked = [];
    let skipped = 0;
    for (const candidate of ranked) {
      if (picked.length > GHOST_LIMIT) break;
      const record = await load(candidate.userId);
      if (record === null) skipped++;
      else picked.push({ userId: candidate.userId, record });
    }
    if (picked.length > GHOST_LIMIT || exhausted || skipped === 0) break;
    extra += skipped;
  }

  const shown = picked.slice(0, GHOST_LIMIT);
  const more = picked.length > GHOST_LIMIT || !exhausted;
  const userIds = shown.map((p) => p.userId);
  const label = await labelsFor(deps, userIds);
  const entryIds = await entryIdsFor(redis, postId, userIds);

  const ghosts: GhostBoat[] = [];
  for (const { userId, record } of shown) {
    const entryId = entryIds.get(userId);
    if (entryId === undefined) continue;
    ghosts.push({
      entryId,
      boatName: boatNameOf(record),
      delivered: record.summary.delivered,
      moneySaved: Math.max(0, record.summary.moneySaved),
      label: label(userId),
      design: record.design,
    });
  }
  return { ghosts, more: more && ghosts.length === GHOST_LIMIT };
}

export type GhostsOutcome =
  | { status: 200; body: GhostsResponse }
  | { status: 400 | 401 | 403 | 404 | 503; body: ErrorResponse };

/**
 * GET /api/ghosts. Needs a logged-in user (401), the post (400), its stored
 * config (404 config_missing) and a stored Success by the caller on the
 * post (403 no_success). Redis errors are 503.
 */
export async function handleGhosts(deps: ServerDeps): Promise<GhostsOutcome> {
  const { userId, postId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      status: 401,
      body: { code: 'not_logged_in', message: 'Log in to Reddit to see Ghost Boats.' },
    };
  }
  if (postId === undefined || !isKeyId(postId)) {
    return {
      status: 400,
      body: { code: 'post_missing', message: 'This endpoint must be called from a Boat Yard post.' },
    };
  }
  try {
    const config = await loadPostConfig(deps.redis, postId, deps.log);
    if (config === undefined) {
      deps.log.error('ghosts: no PuzzleConfig stored for post', { postId });
      return { status: 404, body: { code: 'config_missing', message: "This puzzle can't load." } };
    }
    const own = await loadBest(deps.redis, postId, userId, deps.log);
    if (own?.summary.outcome !== 'success') {
      return {
        status: 403,
        body: { code: NO_SUCCESS, message: 'Get your raft across first to see Ghost Boats.' },
      };
    }
    return { status: 200, body: await readGhosts(deps, postId, userId) };
  } catch (error) {
    deps.log.error('ghosts: Redis failure', { postId, error });
    return {
      status: 503,
      body: { code: 'storage_unavailable', message: 'Ghost Boats are temporarily unavailable.' },
    };
  }
}
