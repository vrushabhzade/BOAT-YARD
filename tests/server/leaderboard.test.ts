import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { UNNAMED_BOAT } from '../../src/server/services/leaderboard';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import {
  errorResponseSchema,
  leaderboardResponseSchema,
  submitResponseSchema,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { secondsIntoDay } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { encodeLeaderboardScore } from '../../src/shared/rules/score';
import { rankOf, selectPublic } from '../../src/shared/rules/select';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { PartType, RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Integration tests for the Daily_Leaderboard (task 6.1): the submit hook
// writing `day:{day}:lb` and GET /api/leaderboard, through the Hono app
// built with the fakes.

// Monday 2026-01-05: Level 1, Budget 60.
const DAY = '2026-01-05';
const DAY_MS = Date.UTC(2026, 0, 5, 10, 0, 0);
const POST = 't3_post1';
const USER = 't2_player';
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);
const LB = keys.dayLeaderboard(DAY);

function design(
  parts: Array<[PartType, number, number]>,
  passengers: Array<[string, number, number]>
): RaftDesign {
  return {
    v: 1,
    parts: parts.map(([type, col, row]) => ({ type, col, row })),
    passengers: passengers.map(([id, col, row]) => ({ id, col, row })),
  };
}

const BOAT = [
  ['barrel', 2, 0],
  ['barrel', 3, 0],
  ['barrel', 4, 0],
  ['plank', 2, 1],
  ['plank', 3, 1],
  ['plank', 4, 1],
] satisfies Array<[PartType, number, number]>;

/** Failure: (0, 57). */
const SINKER = design([['plank', 3, 0]], [['bunny-1', 3, 1]]);
/** Success: (1, 27). */
const ONE_BUNNY = design(BOAT, [['bunny-1', 3, 2]]);
/** Success: (2, 27). */
const REFERENCE = LEVEL.referenceSolutions.default;
/** Success: (2, 38). */
const CHEAP = design(
  [
    ['barrel', 2, 0],
    ['barrel', 3, 0],
    ['plank', 2, 1],
    ['plank', 3, 1],
  ],
  [
    ['bunny-1', 2, 2],
    ['bunny-2', 3, 2],
  ]
);

const summaryOf = (d: RaftDesign) => summarize(simulate(d, resolveWorld(LEVEL, CONFIG)));

async function ready(context: Partial<RequestContext> = {}) {
  const clock = createManualClock(DAY_MS);
  const redis = new FakeRedis({ now: clock.now });
  const ctx: RequestContext = {
    postId: POST,
    userId: USER,
    subredditName: 'boat_yard_dev',
    ...context,
  };
  const errors: string[] = [];
  const log: Logger = {
    info: () => {},
    warn: () => {},
    error: (message) => errors.push(message),
  };
  const deps: ServerDeps = {
    redis,
    reddit: new FakeReddit(),
    context: () => ctx,
    now: clock.now,
    log,
    sleep: async () => {},
  };
  const app = createApp(deps);
  await savePostConfig(redis, POST, CONFIG);

  const submitAs = async (userId: string, d: RaftDesign, name?: string) => {
    ctx.userId = userId;
    const response = await app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: d,
        clientSummary: summaryOf(d),
        ...(name === undefined ? {} : { name }),
      }),
    });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    return submitResponseSchema.parse(body);
  };

  const board = async (viewer: string | undefined) => {
    ctx.userId = viewer;
    const response = await app.request('/api/leaderboard');
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  const okBoard = async (viewer: string | undefined) => {
    const { status, body } = await board(viewer);
    expect(status).toBe(200);
    return leaderboardResponseSchema.parse(body);
  };

  return { redis, clock, ctx, errors, submitAs, board, okBoard };
}

const player = (n: number) => `t2_p${String(n).padStart(2, '0')}`;

describe('Daily_Leaderboard writes (Req 13.1, 13.4, 13.5)', () => {
  it('adds an on-day Success with its leaderboard score and returns the rank', async () => {
    const { redis, submitAs } = await ready();
    const body = await submitAs(USER, REFERENCE);
    expect(body.rank).toBe(1);
    expect(await redis.zRange(LB, 0, -1, { by: 'rank' })).toEqual([
      { member: USER, score: encodeLeaderboardScore(2, 27, secondsIntoDay(DAY_MS)) },
    ]);
  });

  it('does not add a late Best_Result (Req 13.5)', async () => {
    const { redis, clock, submitAs } = await ready();
    clock.set(Date.UTC(2026, 0, 6, 9, 0));
    const body = await submitAs(USER, REFERENCE);
    expect(body.improved).toBe(true);
    expect(body.best.onDay).toBe(false);
    expect(body.rank).toBeNull();
    // The late Success is still a win on the post (Ghost_Boats), but not on the day.
    expect(await redis.zScore(keys.postWins(POST), USER)).toBeDefined();
    expect(redis.keys()).not.toContain(LB);
  });

  it('keeps the on-day entry when a later late run improves the best', async () => {
    const { redis, clock, submitAs } = await ready();
    await submitAs(USER, ONE_BUNNY);
    const onDayScore = await redis.zScore(LB, USER);
    clock.set(Date.UTC(2026, 0, 6, 9, 0));
    const late = await submitAs(USER, CHEAP);
    expect(late.improved).toBe(true);
    expect(await redis.zScore(LB, USER)).toBe(onDayScore);
    expect(late.rank).toBe(1);
  });

  it('never adds a Failure (Req 13.4)', async () => {
    const { redis, submitAs } = await ready();
    const body = await submitAs(USER, SINKER);
    expect(body.best.summary.outcome).toBe('failure');
    expect(body.rank).toBeNull();
    expect(redis.keys()).not.toContain(LB);
  });

  it('raises the entry on improvement and keeps it on a worse resubmission', async () => {
    const { redis, clock, submitAs } = await ready();
    await submitAs(USER, REFERENCE);
    clock.advance(60_000);
    await submitAs(USER, CHEAP);
    const improvedScore = encodeLeaderboardScore(2, 38, secondsIntoDay(DAY_MS + 60_000));
    expect(await redis.zScore(LB, USER)).toBe(improvedScore);

    clock.advance(60_000);
    const worse = await submitAs(USER, REFERENCE);
    expect(worse.improved).toBe(false);
    expect(worse.rank).toBe(1);
    clock.advance(60_000);
    await submitAs(USER, SINKER);
    expect(await redis.zRange(LB, 0, -1, { by: 'rank' })).toEqual([
      { member: USER, score: improvedScore },
    ]);
  });
});

describe('GET /api/leaderboard (Req 13.2, 13.3, 13.6)', () => {
  /**
   * 12 players, submitted p12 first and p01 last, one second apart:
   * p12-p09 ONE_BUNNY (1, 27), p08-p05 REFERENCE (2, 27), p04-p01 CHEAP (2, 38).
   */
  async function twelvePlayers() {
    const env = await ready();
    for (let n = 12; n >= 1; n--) {
      const d = n >= 9 ? ONE_BUNNY : n >= 5 ? REFERENCE : CHEAP;
      await env.submitAs(player(n), d, `Boat ${n}`);
      env.clock.advance(1000);
    }
    return env;
  }

  // Delivered, then Money_Saved, then the earlier submission.
  const ORDER = [4, 3, 2, 1, 8, 7, 6, 5, 12, 11, 10, 9].map(player);

  it('returns the top 10 in order with labels, names and Scores', async () => {
    const { okBoard } = await twelvePlayers();
    const body = await okBoard(player(4));
    expect(body.puzzleDay).toBe(DAY);
    expect(body.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(body.entries.map((e) => e.boatName)).toEqual(
      ORDER.slice(0, 10).map((id) => `Boat ${Number(id.slice(4))}`)
    );
    expect(body.entries.map((e) => e.label)).toEqual(ORDER.slice(0, 10).map((id) => anonymousLabel(id)));
    expect(body.entries[0]).toMatchObject({ delivered: 2, moneySaved: 38, isYou: true });
    expect(body.entries[4]).toMatchObject({ delivered: 2, moneySaved: 27, isYou: false });
    expect(body.entries[8]).toMatchObject({ delivered: 1, moneySaved: 27 });
    expect(body.you).toEqual({ rank: 1, delivered: 2, moneySaved: 38 });
  });

  it('returns the own rank and Score of a player outside the top 10', async () => {
    const { okBoard } = await twelvePlayers();
    const body = await okBoard(player(9));
    expect(body.entries).toHaveLength(10);
    expect(body.entries.some((e) => e.isYou)).toBe(false);
    expect(body.you).toEqual({ rank: 12, delivered: 1, moneySaved: 27 });
  });

  it('gives logged-out callers the rows and no own rank', async () => {
    const { okBoard } = await twelvePlayers();
    const body = await okBoard(undefined);
    expect(body.entries).toHaveLength(10);
    expect(body.entries.every((e) => !e.isYou)).toBe(true);
    expect(body.you).toBeNull();
  });

  it('excludes removed entries from the rows and from every rank (Req 13.6)', async () => {
    const { redis, okBoard, submitAs } = await twelvePlayers();
    await redis.hSet(keys.postRemoved(POST), { [player(4)]: '1', [player(7)]: '1' });

    const expected = ORDER.filter((id) => id !== player(4) && id !== player(7));
    const body = await okBoard(player(9));
    expect(body.entries.map((e) => e.label)).toEqual(expected.slice(0, 10).map((id) => anonymousLabel(id)));
    expect(body.you).toEqual({ rank: 10, delivered: 1, moneySaved: 27 });
    expect(body.entries[9]?.isYou).toBe(true);

    expect((await okBoard(player(4))).you).toBeNull();
    // The submit response uses the same ranking.
    expect((await submitAs(player(9), SINKER)).rank).toBe(10);
    expect((await submitAs(player(4), SINKER)).rank).toBeNull();
  });

  it('breaks equal scores by userId and agrees with the shared selection rules', async () => {
    const { redis, okBoard } = await ready();
    const score = encodeLeaderboardScore(2, 30, 100);
    const ids = Array.from({ length: 14 }, (_, i) => player(14 - i));
    await redis.zAdd(
      LB,
      ...ids.map((member, i) => ({ member, score: i < 2 ? score + 1 : score }))
    );
    const removed = new Set([player(1), player(13), player(5)]);
    await redis.hSet(
      keys.postRemoved(POST),
      Object.fromEntries([...removed].map((id) => [id, '1']))
    );

    const all = ids.map((userId, i) => ({
      userId,
      score: i < 2 ? score + 1 : score,
      success: true,
    }));
    const expectedTop = selectPublic(all, { removed, limit: 10 }).map((e) => anonymousLabel(e.userId));
    for (const viewer of [player(2), player(9), player(12), player(14), player(1)]) {
      const body = await okBoard(viewer);
      expect(body.entries.map((e) => e.label)).toEqual(expectedTop);
      expect(body.entries.every((e) => e.boatName === UNNAMED_BOAT)).toBe(true);
      expect(body.you?.rank ?? null).toBe(rankOf(all, viewer, removed));
    }
  });

  it('answers 400 without a post and 404 without a stored config', async () => {
    const env = await ready({ postId: undefined });
    const missingPost = await env.board(USER);
    expect(missingPost.status).toBe(400);
    expect(errorResponseSchema.parse(missingPost.body).code).toBe('post_missing');

    const other = await ready({ postId: 't3_unknown' });
    const missingConfig = await other.board(USER);
    expect(missingConfig.status).toBe(404);
    expect(errorResponseSchema.parse(missingConfig.body).code).toBe('config_missing');
  });

  it('answers 503 when Redis fails', async () => {
    const { redis, board, errors } = await twelvePlayers();
    redis.failNext('hGetAll');
    const failed = await board(USER);
    expect(failed.status).toBe(503);
    expect(errorResponseSchema.parse(failed.body).code).toBe('storage_unavailable');
    expect(errors).toContain('leaderboard: Redis read failed');
  });
});
