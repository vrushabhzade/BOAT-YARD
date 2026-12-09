// Feature: boat-yard, Property 19: Idempotent daily post creation
//
// For any number of ensureDailyPost(day) calls from 1 to 6, run under any
// interleaving on the fake Redis with a succeeding Reddit fake, exactly one
// submitCustomPost call happens for that day, every call returns the same
// postId, and post:{postId}:config holds the resolved PuzzleConfig.
//
// **Validates: Requirements 11.3, 11.4, 11.5**
//
// Every exec-conflict signal the real client can produce ('empty', 'null',
// 'throw') is covered. `sleep` resolves at once, as `runInterleaved` needs,
// so a waiting run re-checks the claim on its next scheduled step.

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/server/deps';
import type { PostId } from '../../src/server/ports';
import { keys } from '../../src/server/redis/keys';
import { TransactionConflictError } from '../../src/server/redis/tx';
import {
  ensureDailyPost,
  type DailyPostDeps,
  type EnsureDailyPostResult,
} from '../../src/server/services/posts';
import { parsePuzzleConfig } from '../../src/shared/api';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import {
  FakeRedis,
  runInterleaved,
  type ExecConflictMode,
} from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';
import { arbDay } from '../gen/arbDay';

const RUNS = { numRuns: 100 };
const SUBREDDIT = 'boat_yard_dev';
const START_MS = Date.UTC(2026, 0, 5, 0, 0, 1);

const arbCallCount = fc.integer({ min: 1, max: 6 });
const arbSeed = fc.integer({ min: 0, max: 0xffff_ffff });
const arbMode = fc.constantFrom<ExecConflictMode>('empty', 'null', 'throw');

type Harness = {
  redis: FakeRedis;
  reddit: FakeReddit;
  errors: string[];
  deps: DailyPostDeps;
};

function harness(mode: ExecConflictMode): Harness {
  // Each read advances the clock by 1 ms, so every run's claim value is distinct.
  let t = START_MS;
  const now = (): number => t++;
  const redis = new FakeRedis({ now, execConflict: mode });
  const reddit = new FakeReddit();
  const errors: string[] = [];
  const log: Logger = {
    info: () => {},
    error: (message) => errors.push(message),
  };
  const deps: DailyPostDeps = {
    redis,
    reddit,
    now,
    log,
    sleep: () => Promise.resolve(),
  };
  return { redis, reddit, errors, deps };
}

async function runConcurrently(
  h: Harness,
  day: string,
  callCount: number,
  seed: number
): Promise<PromiseSettledResult<EnsureDailyPostResult>[]> {
  const run = (client: FakeRedis): Promise<EnsureDailyPostResult> =>
    ensureDailyPost({ ...h.deps, redis: client }, SUBREDDIT, day);
  const tasks = Array.from({ length: callCount }, () => run);
  const { results } = await runInterleaved(h.redis, tasks, { seed });
  return results;
}

function postIdOf(result: EnsureDailyPostResult): PostId | undefined {
  return result.status === 'in_progress' ? undefined : result.postId;
}

/** The day key points at `postId` and its stored config is the resolved one. */
async function expectRecorded(
  h: Harness,
  day: string,
  postId: PostId
): Promise<void> {
  expect(await h.redis.get(keys.dayPost(day))).toBe(postId);
  const stored = await h.redis.get(keys.postConfig(postId));
  expect(stored).toBeDefined();
  const parsed = parsePuzzleConfig(JSON.parse(stored ?? 'null'));
  expect(parsed).toStrictEqual({ ok: true, config: resolvePuzzle(day) });
  // No claim or other key is left behind.
  expect(h.redis.keys().sort()).toStrictEqual(
    [keys.dayPost(day), keys.postConfig(postId)].sort()
  );
}

describe('Property 19: Idempotent daily post creation', () => {
  it('creates exactly one post and every concurrent call returns its id', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCallCount,
        arbSeed,
        arbDay(),
        arbMode,
        async (callCount, seed, day, mode) => {
          const h = harness(mode);
          const results = await runConcurrently(h, day, callCount, seed);

          expect(h.reddit.posts).toHaveLength(1);
          const post = h.reddit.posts[0];
          if (post === undefined) throw new Error('no post recorded');
          expect(post.opts.postData).toStrictEqual(resolvePuzzle(day));

          const values = results.map((r) => {
            if (r.status === 'rejected') throw r.reason;
            return r.value;
          });
          expect(values.filter((v) => v.status === 'created')).toHaveLength(1);
          for (const value of values) {
            expect(['created', 'exists']).toContain(value.status);
            expect(postIdOf(value)).toBe(post.id);
          }

          await expectRecorded(h, day, post.id);
          expect(h.errors).toStrictEqual([]);
        }
      ),
      RUNS
    );
  });

  it('never calls Reddit when the day already has a post', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCallCount,
        arbSeed,
        arbDay(),
        arbMode,
        async (callCount, seed, day, mode) => {
          const h = harness(mode);
          const existing: PostId = 't3_existing';
          await h.redis.set(keys.dayPost(day), existing);
          await h.redis.set(
            keys.postConfig(existing),
            JSON.stringify(resolvePuzzle(day))
          );

          const results = await runConcurrently(h, day, callCount, seed);

          expect(h.reddit.calls).toStrictEqual([]);
          for (const r of results) {
            if (r.status === 'rejected') throw r.reason;
            expect(r.value).toStrictEqual({ status: 'exists', postId: existing });
          }
          await expectRecorded(h, day, existing);
        }
      ),
      RUNS
    );
  });

  it('recovers from one failed submit with a single post and no leftover claim', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbCallCount,
        arbSeed,
        arbDay(),
        arbMode,
        async (callCount, seed, day, mode) => {
          const h = harness(mode);
          const injected = new Error('reddit down');
          h.reddit.failNext('submitCustomPost', injected);

          const results = await runConcurrently(h, day, callCount, seed);

          // Exactly one run hits the injected failure. Other runs either
          // return the post or, after repeated contention on the day key,
          // fail with TransactionConflictError (a 503 for the caller).
          const rejected = results.flatMap((r) =>
            r.status === 'rejected' ? [r.reason] : []
          );
          expect(rejected.filter((e) => e === injected)).toHaveLength(1);
          for (const error of rejected) {
            if (error !== injected) {
              expect(error).toBeInstanceOf(TransactionConflictError);
            }
          }
          expect(h.reddit.posts.length).toBeLessThanOrEqual(1);

          // A later run (the next menu tap or cron run) completes the day.
          const after = await ensureDailyPost(h.deps, SUBREDDIT, day);
          expect(h.reddit.posts).toHaveLength(1);
          const post = h.reddit.posts[0];
          if (post === undefined) throw new Error('no post recorded');
          expect(postIdOf(after)).toBe(post.id);

          for (const r of results) {
            if (r.status === 'fulfilled') {
              expect(['created', 'exists']).toContain(r.value.status);
              expect(postIdOf(r.value)).toBe(post.id);
            }
          }
          await expectRecorded(h, day, post.id);
        }
      ),
      RUNS
    );
  });
});
