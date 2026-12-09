import { requireLevel } from '../../shared/levels';
import { puzzleDayOf } from '../../shared/rules/dates';
import { resolvePuzzle } from '../../shared/rules/rotation';
import type { Level, PuzzleConfig } from '../../shared/sim/types';
import type { Logger, ServerDeps } from '../deps';
import type { PostId, PostRef, RedditPort, RedisPort } from '../ports';
import { isKeyId, keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { queuePostConfig } from './config';

// Idempotent Daily_Post creation (Req 11.3-11.7, 11.11). The scheduler task,
// the moderator menu item and the install trigger all call ensureDailyPost.
//
// `day:{day}:post` holds nothing, a claim `claim:{ms}` while one run creates
// the post, or the post id once it exists.
//
// 1. Claim: inside a transaction on the key, a run that finds it empty sets
//    its claim (with a TTL so a crashed run cannot block the day forever).
//    Only one concurrent run can commit; the others see the claim on retry.
// 2. Create: the claim holder calls `submitCustomPost` with the resolved
//    PuzzleConfig as post data.
// 3. Record: one MULTI writes `post:{postId}:config` and replaces the claim
//    with the post id. Both keys are written together, so "the day points at
//    a post" always implies "that post has its config". A run that lost its
//    claim (the TTL ran out during a very slow submit) still stores its
//    post's config but leaves the day key alone, and logs the duplicate.
// 4. Failure: if `submitCustomPost` throws, the claim is deleted, but only if
//    it is still this run's claim, so a later run can retry. The error is
//    rethrown for the route to report.
//
// A run that finds another run's claim waits and re-checks (it does not
// create a post), so concurrent callers all return the same post id. If the
// claim holder fails and releases its claim, a waiting run takes over.
//
// Remaining gap: if Redis fails in step 3, the post exists but is not
// recorded. The claim then expires after CLAIM_TTL_MS and a later menu or
// install run would create a second post. The error is logged loudly.

/** Marks a claim value in `day:{day}:post`. */
export const CLAIM_PREFIX = 'claim:';
/** A claim older than this expires, so a crashed run cannot block the day. */
export const CLAIM_TTL_MS = 10 * 60 * 1000;
/** How many times a run re-checks another run's claim before giving up. */
export const DEFAULT_WAIT_ATTEMPTS = 20;
/** Delay between those re-checks. 20 × 500 ms waits up to 10 s. */
export const DEFAULT_WAIT_MS = 500;

const TEXT_FALLBACK =
  'Boat Yard is a daily raft-building puzzle. Open this post in the Reddit app or on reddit.com to play.';

export type DailyPostDeps = {
  redis: RedisPort;
  reddit: RedditPort;
  now: () => number;
  log: Logger;
  sleep?: (ms: number) => Promise<void>;
};

export type EnsureDailyPostOptions = {
  /** Re-checks of another run's claim before returning `in_progress`. */
  waitAttempts?: number;
  waitMs?: number;
};

export type EnsureDailyPostResult =
  | { status: 'created'; postId: PostId; config: PuzzleConfig }
  | { status: 'exists'; postId: PostId }
  /** Another run still holds the claim after every re-check. */
  | { status: 'in_progress' };

/** Daily_Post title, for example `Boat Yard · 2026-01-05 · Level 1: Calm Creek`. */
export function dailyPostTitle(day: string, level: Level): string {
  return `Boat Yard · ${day} · Level ${level.id}: ${level.title}`;
}

/** Permalink of a post; Reddit URLs use the id without its `t3_` prefix. */
export function postUrl(subredditName: string, postId: string): string {
  const bare = postId.startsWith('t3_') ? postId.slice(3) : postId;
  return `https://www.reddit.com/r/${encodeURIComponent(subredditName)}/comments/${encodeURIComponent(bare)}/`;
}

function isPostId(value: string): value is PostId {
  return value.startsWith('t3_') && isKeyId(value);
}

type DayPostValue =
  | { kind: 'empty' }
  | { kind: 'claim'; claim: string }
  | { kind: 'post'; postId: PostId };

function parseDayPostValue(day: string, raw: string | undefined): DayPostValue {
  if (raw === undefined) return { kind: 'empty' };
  if (raw.startsWith(CLAIM_PREFIX)) return { kind: 'claim', claim: raw };
  if (isPostId(raw)) return { kind: 'post', postId: raw };
  // Never written by this code. Refuse rather than risk a second post.
  throw new Error(
    `Unexpected value in ${keys.dayPost(day)}: ${JSON.stringify(raw)}`
  );
}

type ClaimOutcome =
  | { kind: 'exists'; postId: PostId }
  | { kind: 'claimed'; claim: string }
  | { kind: 'busy' };

async function claimDay(
  redis: RedisPort,
  day: string,
  nowMs: number
): Promise<ClaimOutcome> {
  const key = keys.dayPost(day);
  return withTransaction<ClaimOutcome>(redis, [key], async (client) => {
    const current = parseDayPostValue(day, await client.get(key));
    switch (current.kind) {
      case 'post':
        return skip({ kind: 'exists', postId: current.postId });
      case 'claim':
        return skip({ kind: 'busy' });
      case 'empty': {
        const claim = `${CLAIM_PREFIX}${nowMs}`;
        return commit({ kind: 'claimed', claim }, async (tx) => {
          await tx.set(key, claim, {
            expiration: new Date(nowMs + CLAIM_TTL_MS),
          });
        });
      }
    }
  });
}

/** Stores the config and points the day at the post, in one MULTI. */
async function recordPost(
  deps: DailyPostDeps,
  day: string,
  claim: string,
  postId: PostId,
  config: PuzzleConfig
): Promise<void> {
  const key = keys.dayPost(day);
  await withTransaction(deps.redis, [key], async (client) => {
    const current = parseDayPostValue(day, await client.get(key));
    // 'empty' means our claim expired and nobody else claimed since.
    const ours =
      current.kind === 'empty' ||
      (current.kind === 'claim' && current.claim === claim);
    if (!ours) {
      deps.log.error(
        'Daily post claim was lost before the post was recorded; a second post may exist',
        { day, postId, current }
      );
    }
    return commit(undefined, async (tx) => {
      await queuePostConfig(tx, postId, config);
      // A plain SET also drops the claim's TTL.
      if (ours) await tx.set(key, postId);
    });
  });
}

/** Deletes the claim if it is still ours. Never throws. */
async function releaseClaim(
  deps: DailyPostDeps,
  day: string,
  claim: string
): Promise<void> {
  const key = keys.dayPost(day);
  try {
    await withTransaction(deps.redis, [key], async (client) => {
      if ((await client.get(key)) !== claim) return skip(undefined);
      return commit(undefined, async (tx) => {
        await tx.del(key);
      });
    });
  } catch (error) {
    deps.log.error('Releasing the daily post claim failed; it will expire', {
      day,
      error,
    });
  }
}

async function createClaimedPost(
  deps: DailyPostDeps,
  subredditName: string,
  day: string,
  claim: string,
  config: PuzzleConfig,
  level: Level
): Promise<EnsureDailyPostResult> {
  let post: PostRef;
  try {
    post = await deps.reddit.submitCustomPost({
      subredditName,
      title: dailyPostTitle(day, level),
      entry: 'default',
      postData: config,
      textFallback: { text: TEXT_FALLBACK },
    });
  } catch (error) {
    deps.log.error('Creating the daily post failed; releasing the claim', {
      day,
      subredditName,
      error,
    });
    await releaseClaim(deps, day, claim);
    throw error;
  }

  try {
    await recordPost(deps, day, claim, post.id, config);
  } catch (error) {
    deps.log.error(
      'Daily post was created but recording it in Redis failed; it has no stored config',
      { day, postId: post.id, error }
    );
    throw error;
  }

  deps.log.info('Created daily post', {
    day,
    postId: post.id,
    levelId: config.levelId,
    twist: config.twist,
  });
  return { status: 'created', postId: post.id, config };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Makes sure the Daily_Post for `day` exists, creating it at most once per
 * day across concurrent and repeated runs. Throws when the day is invalid,
 * when Redis fails, or when `submitCustomPost` fails (after releasing the
 * claim).
 */
export async function ensureDailyPost(
  deps: DailyPostDeps,
  subredditName: string,
  day: string,
  options: EnsureDailyPostOptions = {}
): Promise<EnsureDailyPostResult> {
  const config = resolvePuzzle(day);
  const level = requireLevel(config.levelId);
  const waitAttempts = options.waitAttempts ?? DEFAULT_WAIT_ATTEMPTS;
  const waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  const sleep = deps.sleep ?? defaultSleep;

  // Fast path for the common case: the post already exists.
  const known = parseDayPostValue(day, await deps.redis.get(keys.dayPost(day)));
  if (known.kind === 'post') return { status: 'exists', postId: known.postId };

  for (let waited = 0; ; waited++) {
    const outcome = await claimDay(deps.redis, day, deps.now());
    if (outcome.kind === 'exists') {
      return { status: 'exists', postId: outcome.postId };
    }
    if (outcome.kind === 'claimed') {
      return createClaimedPost(
        deps,
        subredditName,
        day,
        outcome.claim,
        config,
        level
      );
    }
    if (waited >= waitAttempts) return { status: 'in_progress' };
    await sleep(waitMs);
  }
}

export type DailyPostRun =
  | { ok: true; subredditName: string; result: EnsureDailyPostResult }
  | { ok: false; reason: 'no_subreddit' | 'failed' };

/**
 * Runs ensureDailyPost for today's Puzzle_Day in the request's subreddit.
 * Used by the scheduler, menu and trigger routes. Logs failures.
 */
export async function ensureTodaysPost(
  deps: ServerDeps,
  source: string
): Promise<DailyPostRun> {
  const { subredditName } = deps.context();
  if (subredditName === undefined || subredditName === '') {
    deps.log.error('Daily post: no subreddit in the request context', {
      source,
    });
    return { ok: false, reason: 'no_subreddit' };
  }
  const day = puzzleDayOf(deps.now());
  try {
    const result = await ensureDailyPost(deps, subredditName, day);
    deps.log.info('Daily post checked', { source, day, ...result });
    return { ok: true, subredditName, result };
  } catch (error) {
    deps.log.error('Daily post failed', { source, day, subredditName, error });
    return { ok: false, reason: 'failed' };
  }
}
