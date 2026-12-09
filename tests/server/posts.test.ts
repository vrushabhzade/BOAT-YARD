import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/server/deps';
import type { RedditPort, SubmitCustomPostInput } from '../../src/server/ports';
import { keys } from '../../src/server/redis/keys';
import {
  CLAIM_TTL_MS,
  dailyPostTitle,
  ensureDailyPost,
  postUrl,
  type DailyPostDeps,
} from '../../src/server/services/posts';
import { parsePuzzleConfig } from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import {
  createManualClock,
  FakeRedis,
  runInterleaved,
} from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// ensureDailyPost (task 4.3): claim, create, record, release on failure.
// Property 19 (concurrency under every interleaving) is task 4.4.

const DAY = '2026-01-05';
const DAY_KEY = keys.dayPost(DAY);
const SUBREDDIT = 'boat_yard_dev';

type LogEntry = { level: 'info' | 'error'; message: string };

function setup(reddit: RedditPort = new FakeReddit()) {
  const clock = createManualClock(Date.UTC(2026, 0, 5, 0, 0, 1));
  const redis = new FakeRedis({ now: clock.now });
  const logs: LogEntry[] = [];
  const log: Logger = {
    info: (message) => logs.push({ level: 'info', message }),
    error: (message) => logs.push({ level: 'error', message }),
  };
  let sleeps = 0;
  const deps: DailyPostDeps = {
    redis,
    reddit,
    now: clock.now,
    log,
    sleep: async () => {
      sleeps++;
    },
  };
  return { deps, redis, clock, logs, sleeps: () => sleeps };
}

/** A RedditPort whose submitCustomPost runs `submit`; the rest is delegated. */
function redditWithSubmit(
  base: FakeReddit,
  submit: (
    opts: SubmitCustomPostInput
  ) => ReturnType<RedditPort['submitCustomPost']>
): RedditPort {
  return {
    submitCustomPost: submit,
    submitComment: (opts) => base.submitComment(opts),
    getCommentById: (id) => base.getCommentById(id),
    getUserById: (id) => base.getUserById(id),
    getCurrentUser: () => base.getCurrentUser(),
    getCurrentUsername: () => base.getCurrentUsername(),
  };
}

describe('dailyPostTitle and postUrl', () => {
  it('formats the title with the day, Level number and Level title', () => {
    expect(dailyPostTitle(DAY, requireLevel(1))).toBe(
      'Boat Yard · 2026-01-05 · Level 1: Calm Creek'
    );
  });

  it('builds the permalink without the t3_ prefix', () => {
    expect(postUrl(SUBREDDIT, 't3_abc')).toBe(
      'https://www.reddit.com/r/boat_yard_dev/comments/abc/'
    );
  });
});

describe('ensureDailyPost', () => {
  it('creates one post with the resolved config and records it', async () => {
    const reddit = new FakeReddit();
    const { deps, redis, clock } = setup(reddit);

    const result = await ensureDailyPost(deps, SUBREDDIT, DAY);
    const config = resolvePuzzle(DAY);
    expect(result).toEqual({ status: 'created', postId: 't3_fake1', config });

    expect(reddit.posts).toHaveLength(1);
    const opts = reddit.posts[0]?.opts;
    expect(opts).toMatchObject({
      subredditName: SUBREDDIT,
      title: 'Boat Yard · 2026-01-05 · Level 1: Calm Creek',
      entry: 'default',
      postData: config,
    });
    expect(parsePuzzleConfig(opts?.postData)).toEqual({ ok: true, config });

    expect(await redis.get(DAY_KEY)).toBe('t3_fake1');
    expect(
      JSON.parse((await redis.get(keys.postConfig('t3_fake1'))) ?? 'null')
    ).toEqual(config);

    // The recorded post id does not keep the claim's TTL.
    clock.advance(CLAIM_TTL_MS * 2);
    expect(await redis.get(DAY_KEY)).toBe('t3_fake1');
  });

  it('returns the existing post without calling Reddit again', async () => {
    const reddit = new FakeReddit();
    const { deps } = setup(reddit);
    await ensureDailyPost(deps, SUBREDDIT, DAY);
    const callsAfterFirst = reddit.calls.length;

    expect(await ensureDailyPost(deps, SUBREDDIT, DAY)).toEqual({
      status: 'exists',
      postId: 't3_fake1',
    });
    expect(reddit.calls).toHaveLength(callsAfterFirst);
    expect(reddit.posts).toHaveLength(1);
  });

  it('releases the claim when submitCustomPost fails so a later run succeeds', async () => {
    const reddit = new FakeReddit();
    const { deps, redis, logs } = setup(reddit);
    reddit.failNext('submitCustomPost', new Error('reddit down'));

    await expect(ensureDailyPost(deps, SUBREDDIT, DAY)).rejects.toThrow(
      'reddit down'
    );
    expect(await redis.get(DAY_KEY)).toBeUndefined();
    expect(redis.keys()).toEqual([]);
    expect(logs.some((l) => l.level === 'error')).toBe(true);

    const retry = await ensureDailyPost(deps, SUBREDDIT, DAY);
    expect(retry).toMatchObject({ status: 'created', postId: 't3_fake1' });
    expect(reddit.posts).toHaveLength(1);
  });

  it("does not delete another run's claim when its own submit fails", async () => {
    const base = new FakeReddit();
    let redisRef: FakeRedis | undefined;
    const reddit = redditWithSubmit(base, async () => {
      // While this run waits on Reddit, its claim expires and another run claims.
      await redisRef?.set(DAY_KEY, 'claim:other-run');
      throw new Error('slow and failed');
    });
    const { deps, redis } = setup(reddit);
    redisRef = redis;

    await expect(ensureDailyPost(deps, SUBREDDIT, DAY)).rejects.toThrow(
      'slow and failed'
    );
    expect(await redis.get(DAY_KEY)).toBe('claim:other-run');
  });

  it('stores the config but keeps the day key when the claim was lost during submit', async () => {
    const base = new FakeReddit();
    let redisRef: FakeRedis | undefined;
    const reddit = redditWithSubmit(base, async (opts) => {
      await redisRef?.set(DAY_KEY, 't3_other');
      return base.submitCustomPost(opts);
    });
    const { deps, redis, logs } = setup(reddit);
    redisRef = redis;

    const result = await ensureDailyPost(deps, SUBREDDIT, DAY);
    expect(result).toMatchObject({ status: 'created', postId: 't3_fake1' });
    expect(await redis.get(DAY_KEY)).toBe('t3_other');
    expect(await redis.get(keys.postConfig('t3_fake1'))).toBeDefined();
    expect(
      logs.some((l) => l.level === 'error' && /second post/.test(l.message))
    ).toBe(true);
  });

  it('waits on a live claim and returns in_progress when it never resolves', async () => {
    const reddit = new FakeReddit();
    const { deps, redis, sleeps } = setup(reddit);
    await redis.set(DAY_KEY, 'claim:123');

    expect(
      await ensureDailyPost(deps, SUBREDDIT, DAY, { waitAttempts: 3 })
    ).toEqual({
      status: 'in_progress',
    });
    expect(sleeps()).toBe(3);
    expect(reddit.posts).toEqual([]);
    expect(await redis.get(DAY_KEY)).toBe('claim:123');
  });

  it('takes over once a stale claim expires', async () => {
    const reddit = new FakeReddit();
    const { deps, redis, clock } = setup(reddit);
    await redis.set(DAY_KEY, 'claim:crashed', {
      expiration: new Date(clock.now() + CLAIM_TTL_MS),
    });
    clock.advance(CLAIM_TTL_MS + 1000);

    expect(await ensureDailyPost(deps, SUBREDDIT, DAY)).toMatchObject({
      status: 'created',
    });
    expect(await redis.get(DAY_KEY)).toBe('t3_fake1');
  });

  it('refuses to act on an unexpected stored value', async () => {
    const reddit = new FakeReddit();
    const { deps, redis } = setup(reddit);
    await redis.set(DAY_KEY, 'garbage');
    await expect(ensureDailyPost(deps, SUBREDDIT, DAY)).rejects.toThrow(
      /Unexpected value/
    );
    expect(reddit.posts).toEqual([]);
  });

  it('rejects an invalid day before touching Redis or Reddit', async () => {
    const reddit = new FakeReddit();
    const { deps, redis } = setup(reddit);
    await expect(
      ensureDailyPost(deps, SUBREDDIT, '2026-13-01')
    ).rejects.toThrow(RangeError);
    expect(redis.calls).toEqual([]);
    expect(reddit.calls).toEqual([]);
  });

  it('gives two concurrent runs the same post id with one submit', async () => {
    const reddit = new FakeReddit();
    const { deps, redis } = setup(reddit);
    const run = (client: FakeRedis) =>
      ensureDailyPost({ ...deps, redis: client }, SUBREDDIT, DAY);

    const { results } = await runInterleaved(redis, [run, run], { seed: 7 });
    const ids = results.map((r) =>
      r.status === 'fulfilled' && 'postId' in r.value
        ? r.value.postId
        : undefined
    );
    expect(ids).toEqual(['t3_fake1', 't3_fake1']);
    expect(reddit.posts).toHaveLength(1);
  });
});
