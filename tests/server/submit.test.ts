import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { LATE_SECONDS_INTO_DAY, winScore } from '../../src/server/services/best';
import { savePostConfig } from '../../src/server/services/config';
import { RATE_LIMIT_MAX } from '../../src/server/services/rateLimit';
import { defaultNameFor } from '../../src/server/services/names';
import { handleSubmit, type SubmitHook } from '../../src/server/services/submit';
import {
  bestResultSchema,
  errorResponseSchema,
  initResponseSchema,
  leaderboardResponseSchema,
  renameResponseSchema,
  submitResponseSchema,
  type BestResult,
} from '../../src/shared/api';
import { checkName } from '../../src/shared/rules/nameFilter';
import { requireLevel } from '../../src/shared/levels';
import { secondsIntoDay } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { encodeLeaderboardScore } from '../../src/shared/rules/score';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type {
  PartType,
  PuzzleConfig,
  RaftDesign,
  RunSummary,
} from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis, type RedisMethod } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Integration tests for POST /api/submit (task 4.5): the Hono app built with
// the fakes and driven through app.request().

// Monday 2026-01-05: Level 1 with the Logs twist and a Budget of 60.
const DAY = '2026-01-05';
const DAY_MS = Date.UTC(2026, 0, 5, 15, 30, 15);
const POST = 't3_post1';
const USER = 't2_player';
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);

type LogEntry = { level: 'info' | 'warn' | 'error'; message: string; detail: unknown };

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

/** Sinks at once: (0 delivered, 57 saved). */
const SINKER = design([['plank', 3, 0]], [['bunny-1', 3, 1]]);
/** Success with one bunny: (1, 27). */
const ONE_BUNNY = design(BOAT, [['bunny-1', 3, 2]]);
/** The Level 1 Reference_Solution: (2, 27). */
const REFERENCE = LEVEL.referenceSolutions.default;
/** Cheaper success: (2, 38). */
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

function serverSummary(d: RaftDesign, config: PuzzleConfig = CONFIG): RunSummary {
  return summarize(simulate(d, resolveWorld(LEVEL, config)));
}

function setup(context: Partial<RequestContext> = {}) {
  const clock = createManualClock(DAY_MS);
  const redis = new FakeRedis({ now: clock.now });
  const reddit = new FakeReddit();
  const ctx: RequestContext = {
    postId: POST,
    userId: USER,
    subredditName: 'boat_yard_dev',
    ...context,
  };
  const logs: LogEntry[] = [];
  const log: Logger = {
    info: (message, detail) => logs.push({ level: 'info', message, detail }),
    warn: (message, detail) => logs.push({ level: 'warn', message, detail }),
    error: (message, detail) => logs.push({ level: 'error', message, detail }),
  };
  const deps: ServerDeps = {
    redis,
    reddit,
    context: () => ctx,
    now: clock.now,
    log,
    sleep: async () => {},
  };
  const app = createApp(deps);

  const post = (body: unknown) =>
    app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  /** Submits a design with a matching clientSummary. */
  const submit = (d: RaftDesign, extra: Record<string, unknown> = {}) =>
    post({ design: d, clientSummary: serverSummary(d), ...extra });

  return { app, deps, redis, reddit, clock, ctx, logs, post, submit };
}

async function ready(context: Partial<RequestContext> = {}) {
  const env = setup(context);
  await savePostConfig(env.redis, POST, CONFIG);
  return env;
}

async function json(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return body;
}

async function okBody(response: Response) {
  expect(response.status).toBe(200);
  return submitResponseSchema.parse(await json(response));
}

async function errorBody(response: Response) {
  return errorResponseSchema.parse(await json(response));
}

async function storedBest(redis: FakeRedis, userId = USER): Promise<BestResult | undefined> {
  const raw = await redis.hGet(keys.postBest(POST), userId);
  return raw === undefined ? undefined : bestResultSchema.parse(JSON.parse(raw));
}

const rateKey = (ms: number) => keys.rateLimit(USER, Math.floor(ms / 60_000));

describe('POST /api/submit: verified Best_Result storage', () => {
  it('stores the Server result for a first Success and adds it to wins', async () => {
    const { redis, submit } = await ready();
    const body = await okBody(await submit(REFERENCE));

    const summary = serverSummary(REFERENCE);
    expect(summary.outcome).toBe('success');
    const expected: BestResult = {
      design: { v: 1, parts: REFERENCE.parts, passengers: REFERENCE.passengers },
      summary,
      name: 'Creek Hopper',
      submittedAt: DAY_MS,
      onDay: true,
    };
    expect(body).toEqual({
      summary,
      best: expected,
      improved: true,
      streak: { current: 1, longest: 1 },
      rank: 1,
    });
    expect(await storedBest(redis)).toEqual(expected);
    expect(await redis.zScore(keys.postWins(POST), USER)).toBe(
      encodeLeaderboardScore(2, 27, secondsIntoDay(DAY_MS))
    );
  });

  it('allows unlimited launches and replaces the best only when strictly higher', async () => {
    const { redis, clock, submit } = await ready();
    // Scores: SINKER (0,57), ONE_BUNNY (1,27), REFERENCE (2,27), CHEAP (2,38).
    const cycle = [SINKER, ONE_BUNNY, SINKER, REFERENCE, ONE_BUNNY, CHEAP, REFERENCE, SINKER];
    const improved: boolean[] = [];
    for (let i = 0; i < 25; i++) {
      const d = cycle[i % cycle.length] ?? SINKER;
      const body = await okBody(await submit(d));
      expect(body.summary).toEqual(serverSummary(d));
      improved.push(body.improved);
      clock.advance(1000);
    }
    // Only the first SINKER, ONE_BUNNY, REFERENCE and CHEAP improve.
    expect(improved.flatMap((value, i) => (value ? [i] : []))).toEqual([0, 1, 3, 5]);

    const best = await storedBest(redis);
    expect(best?.summary).toEqual(serverSummary(CHEAP));
    expect(best?.submittedAt).toBe(DAY_MS + 5000);
    expect(await redis.zRange(keys.postWins(POST), 0, -1)).toEqual([
      { member: USER, score: encodeLeaderboardScore(2, 38, secondsIntoDay(DAY_MS + 5000)) },
    ]);
  });

  it('keeps the stored best for an equal or lower result (Req 8.5)', async () => {
    const { redis, clock, submit } = await ready();
    await okBody(await submit(REFERENCE));
    const before = await storedBest(redis);

    clock.advance(60_000);
    const equal = await okBody(await submit(REFERENCE, { name: 'Other Name' }));
    expect(equal.improved).toBe(false);
    expect(equal.best).toEqual(before);

    const lower = await okBody(await submit(SINKER));
    expect(lower.improved).toBe(false);
    expect(lower.summary.outcome).toBe('failure');
    expect(lower.best).toEqual(before);
    expect(await storedBest(redis)).toEqual(before);
  });

  it('stores a first Failure as the best but never adds it to wins', async () => {
    const { redis, submit } = await ready();
    const body = await okBody(await submit(SINKER));
    expect(body.improved).toBe(true);
    expect(body.best.summary.outcome).toBe('failure');
    expect((await storedBest(redis))?.summary).toEqual(serverSummary(SINKER));
    expect(redis.keys()).not.toContain(keys.postWins(POST));
  });

  it('keeps wins per player and each player’s best separate', async () => {
    const { redis, ctx, submit } = await ready();
    await okBody(await submit(REFERENCE));
    ctx.userId = 't2_other';
    await okBody(await submit(SINKER));
    ctx.userId = 't2_third';
    await okBody(await submit(CHEAP));

    expect((await redis.zRange(keys.postWins(POST), 0, -1)).map((m) => m.member)).toEqual([
      USER,
      't2_third',
    ]);
    expect((await storedBest(redis, 't2_other'))?.summary.outcome).toBe('failure');
  });

  it('marks a submission after the Puzzle_Day as late and ranks it last in wins', async () => {
    const { redis, clock, submit } = await ready();
    clock.set(Date.UTC(2026, 0, 6, 9, 0));
    const body = await okBody(await submit(REFERENCE));
    expect(body.best.onDay).toBe(false);
    expect(await redis.zScore(keys.postWins(POST), USER)).toBe(
      encodeLeaderboardScore(2, 27, LATE_SECONDS_INTO_DAY)
    );
    expect(winScore(body.best)).toBe(encodeLeaderboardScore(2, 27, 86_399));
  });

  it('returns the stored best from /api/init', async () => {
    const { app, submit } = await ready();
    const { best } = await okBody(await submit(REFERENCE));
    const init = initResponseSchema.parse(await json(await app.request('/api/init')));
    expect(init.best).toEqual(best);
    expect(init.hasSuccess).toBe(true);
  });

});

describe('POST /api/submit: Boat_Names (Req 16.2-16.6)', () => {
  it('stores the normalised request name over the design name', async () => {
    const { redis, submit } = await ready();
    const body = await okBody(
      await submit({ ...ONE_BUNNY, name: 'Design Name' }, { name: '  The   Ark  ' })
    );
    expect(body.best.name).toBe('The Ark');
    expect(body.best.design.name).toBeUndefined();
    expect((await storedBest(redis))?.name).toBe('The Ark');
  });

  it.each([
    ['too_long', 'x'.repeat(25)],
    ['blocked', 'Sh1t Raft'],
    ['link', 'reddit.com'],
    ['mention', 'u/someone'],
    ['bad_chars', 'Raft 🚣'],
  ])('rejects a %s name with 400 name_rejected and stores nothing', async (reason, name) => {
    const { redis, submit } = await ready();
    const response = await submit(REFERENCE, { name });
    expect(response.status).toBe(400);
    expect(await errorBody(response)).toEqual({ code: 'name_rejected', message: reason });
    expect(redis.calls.filter((c) => c.method === 'hSet' || c.method === 'zAdd')).toEqual([]);
    expect(redis.keys()).not.toContain(keys.postBest(POST));
  });

  it('rejects a bad name carried only by the design', async () => {
    const { submit } = await ready();
    const response = await submit({ ...REFERENCE, name: 'www.boats.example' });
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('name_rejected');
  });

  it('assigns the generated default name when no name is entered', async () => {
    const { redis, submit } = await ready();
    const unnamed: RaftDesign = { v: 1, parts: REFERENCE.parts, passengers: REFERENCE.passengers };
    const body = await okBody(await submit(unnamed, { name: '   ' }));
    const expected = defaultNameFor(USER, POST);
    expect(body.best.name).toBe(expected);
    expect(checkName(expected)).toEqual({ ok: true, name: expected });
    expect((await storedBest(redis))?.name).toBe(expected);
  });

  it('keeps the stored name for a later unnamed improvement, and a new name replaces it', async () => {
    const { clock, submit } = await ready();
    await okBody(await submit(SINKER, { name: 'Leaky Tub' }));
    clock.advance(1000);
    const improved = await okBody(await submit(ONE_BUNNY));
    expect(improved.improved).toBe(true);
    expect(improved.best.name).toBe('Leaky Tub');

    clock.advance(1000);
    const renamed = await okBody(await submit(CHEAP, { name: 'Swift Tub' }));
    expect(renamed.best.name).toBe('Swift Tub');
  });

  it('leaves the stored name alone when a named run does not improve (Req 8.5)', async () => {
    const { submit } = await ready();
    await okBody(await submit(CHEAP, { name: 'First Name' }));
    const worse = await okBody(await submit(SINKER, { name: 'Second Name' }));
    expect(worse.improved).toBe(false);
    expect(worse.best.name).toBe('First Name');
  });
});

describe('POST /api/name', () => {
  const rename = (app: ReturnType<typeof setup>['app'], body: unknown) =>
    app.request('/api/name', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('renames the stored Best_Result boat and the leaderboard shows it', async () => {
    const { app, redis, submit } = await ready();
    const saved = await okBody(await submit(REFERENCE));
    const response = await rename(app, { name: '  Moby   Barge ' });
    expect(response.status).toBe(200);
    expect(renameResponseSchema.parse(await json(response))).toEqual({ name: 'Moby Barge' });

    const stored = await storedBest(redis);
    expect(stored).toEqual({ ...saved.best, name: 'Moby Barge' });
    const board = leaderboardResponseSchema.parse(
      await json(await app.request('/api/leaderboard'))
    );
    expect(board.entries.map((e) => e.boatName)).toEqual(['Moby Barge']);
  });

  it('returns 404 no_best before any run is stored', async () => {
    const { app, redis } = await ready();
    const response = await rename(app, { name: 'Early Bird' });
    expect(response.status).toBe(404);
    expect((await errorBody(response)).code).toBe('no_best');
    expect(redis.keys()).not.toContain(keys.postBest(POST));
  });

  it('rejects a filtered name with the reason and keeps the stored name', async () => {
    const { app, redis, submit } = await ready();
    await okBody(await submit(REFERENCE));
    const before = await storedBest(redis);
    const response = await rename(app, { name: 'F.u.c.k Boat' });
    expect(response.status).toBe(400);
    expect(await errorBody(response)).toEqual({ code: 'name_rejected', message: 'blocked' });
    expect(await storedBest(redis)).toEqual(before);
  });

  it.each([
    ['an unknown field', { name: 'Ark', extra: 1 }],
    ['a missing name', {}],
    ['not JSON', '{name:'],
  ])('returns 400 bad_request for %s', async (_label, body) => {
    const { app } = await ready();
    const response = await rename(app, body);
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('bad_request');
  });

  it('returns 401 without a logged-in user', async () => {
    const { app } = await ready({ userId: undefined });
    const response = await rename(app, { name: 'Ark' });
    expect(response.status).toBe(401);
    expect((await errorBody(response)).code).toBe('not_logged_in');
  });

  it('returns 503 when Redis fails', async () => {
    const { app, redis, submit } = await ready();
    await okBody(await submit(REFERENCE));
    redis.failNext('hGet');
    const response = await rename(app, { name: 'Ark' });
    expect(response.status).toBe(503);
    expect((await errorBody(response)).code).toBe('storage_unavailable');
  });
});

describe('POST /api/submit: the Server trusts only itself', () => {
  it('rejects a body carrying config values and stores nothing', async () => {
    const { redis, post } = await ready();
    const response = await post({
      design: CHEAP,
      clientSummary: serverSummary(CHEAP),
      config: { ...CONFIG, budget: 999 },
    });
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('bad_request');
    expect(redis.keys().sort()).toEqual([keys.postConfig(POST), rateKey(DAY_MS)].sort());
  });

  it('stores the Server result when the clientSummary lies, and logs the mismatch', async () => {
    const { redis, logs, post } = await ready();
    const lie: RunSummary = {
      outcome: 'success',
      endTick: 10,
      delivered: 2,
      cost: 0,
      moneySaved: 60,
      partCount: 1,
      bonusAchieved: true,
    };
    const body = await okBody(await post({ design: SINKER, clientSummary: lie }));
    const truth = serverSummary(SINKER);
    expect(body.summary).toEqual(truth);
    expect((await storedBest(redis))?.summary).toEqual(truth);
    expect(redis.keys()).not.toContain(keys.postWins(POST));

    const mismatches = logs.filter((l) => l.message === 'mismatch');
    expect(mismatches).toEqual([
      {
        level: 'warn',
        message: 'mismatch',
        detail: { postId: POST, userId: USER, client: lie, server: truth },
      },
    ]);
  });

  it('logs no mismatch when the clientSummary agrees', async () => {
    const { logs, submit } = await ready();
    await okBody(await submit(REFERENCE));
    expect(logs.filter((l) => l.message === 'mismatch')).toEqual([]);
  });

  it('validates against the stored Low_Budget config', async () => {
    const { redis, post } = setup();
    // Monday 2026-01-12: Level 1 with Low_Budget, Budget 40.
    const lowConfig = resolvePuzzle('2026-01-12');
    expect(lowConfig.budget).toBe(40);
    await savePostConfig(redis, POST, lowConfig);
    const pricey = design(
      [
        ['barrel', 1, 0],
        ['barrel', 2, 0],
        ['barrel', 3, 0],
        ['barrel', 4, 0],
        ['barrel', 5, 0],
        ['plank', 3, 1],
      ],
      [['bunny-1', 3, 2]]
    );
    const response = await post({ design: pricey, clientSummary: serverSummary(SINKER) });
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('over_budget');
  });
});

describe('POST /api/submit: rejected requests store nothing', () => {
  it('returns 401 without a logged-in user and touches no Redis key', async () => {
    const { redis, submit } = await ready({ userId: undefined });
    const callsBefore = redis.calls.length;
    const response = await submit(REFERENCE);
    expect(response.status).toBe(401);
    expect((await errorBody(response)).code).toBe('not_logged_in');
    expect(redis.calls.length).toBe(callsBefore);
    expect(redis.keys()).toEqual([keys.postConfig(POST)]);
  });

  it.each([undefined, 't3_bad:id'])('returns 400 post_missing for the postId %j', async (postId) => {
    const { redis, submit } = await ready({ postId });
    const response = await submit(REFERENCE);
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('post_missing');
    expect(redis.keys()).toEqual([keys.postConfig(POST)]);
  });

  it.each([
    ['not json', '{design:'],
    ['a missing clientSummary', JSON.stringify({ design: REFERENCE })],
    ['an unknown field', JSON.stringify({ design: REFERENCE, clientSummary: serverSummary(REFERENCE), cheat: 1 })],
  ])('returns 400 bad_request for %s', async (_label, raw) => {
    const { redis, post } = await ready();
    const response = await post(raw);
    expect(response.status).toBe(400);
    expect((await errorBody(response)).code).toBe('bad_request');
    expect(redis.keys().sort()).toEqual([keys.postConfig(POST), rateKey(DAY_MS)].sort());
  });

  const invalid: Array<[string, RaftDesign, Array<{ col: number; row: number }> | undefined]> = [
    ['no_parts', design([], [['bunny-1', 3, 1]]), undefined],
    ['grid_bounds', design([['plank', 8, 0]], [['bunny-1', 8, 1]]), [{ col: 8, row: 0 }, { col: 8, row: 1 }]],
    ['unknown_passenger', design([['plank', 3, 0]], [['cat-9', 3, 1]]), [{ col: 3, row: 1 }]],
    ['sail_unsupported', design([['barrel', 3, 0], ['sail', 3, 1], ['plank', 4, 0]], [['bunny-1', 4, 1]]), [{ col: 3, row: 1 }]],
    ['passenger_unsupported', design([['barrel', 3, 0]], [['bunny-1', 3, 1]]), [{ col: 3, row: 1 }]],
    [
      'disconnected',
      design([['plank', 1, 0], ['plank', 5, 0], ['plank', 6, 0]], [['bunny-1', 5, 1]]),
      [{ col: 1, row: 0 }],
    ],
    ['no_passengers', design([['plank', 3, 0]], []), undefined],
    [
      'over_budget',
      design(
        [0, 1, 2, 3, 4, 5, 6, 7].map((col): [PartType, number, number] => ['barrel', col, 0]).concat([['plank', 0, 1]]),
        [['bunny-1', 0, 2]]
      ),
      undefined,
    ],
  ];

  it.each(invalid)('returns 400 %s with the cells and stores nothing', async (code, d, cells) => {
    const { redis, post } = await ready();
    const response = await post({ design: d, clientSummary: serverSummary(SINKER) });
    expect(response.status).toBe(400);
    const body = await errorBody(response);
    expect(body.code).toBe(code);
    expect(body.cells).toEqual(cells);
    expect(redis.keys().sort()).toEqual([keys.postConfig(POST), rateKey(DAY_MS)].sort());
    expect(redis.calls.filter((c) => c.method === 'hSet' || c.method === 'zAdd')).toEqual([]);
  });

  it('returns 404 config_missing when the post has no stored config', async () => {
    const { redis, submit } = setup();
    const response = await submit(REFERENCE);
    expect(response.status).toBe(404);
    expect((await errorBody(response)).code).toBe('config_missing');
    expect(redis.keys()).toEqual([rateKey(DAY_MS)]);
  });

  it('returns 409 level_mismatch when the shipped Level changed since the post was made', async () => {
    const { redis, logs, submit } = setup();
    await savePostConfig(redis, POST, { ...CONFIG, levelHash: 'L1-00000000' });
    const response = await submit(REFERENCE);
    expect(response.status).toBe(409);
    expect((await errorBody(response)).code).toBe('level_mismatch');
    expect(logs.some((l) => l.level === 'error')).toBe(true);
    expect(redis.keys()).not.toContain(keys.postBest(POST));
  });
});

describe('POST /api/submit: rate limit (Req 9.7)', () => {
  it('rejects the 31st submission in a minute with retryAfter, then allows the next minute', async () => {
    const { redis, clock, submit } = await ready();
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      expect((await submit(SINKER)).status).toBe(200);
    }
    clock.advance(10_000); // 15:30:25, 35 s before the window ends
    const limited = await submit(REFERENCE);
    expect(limited.status).toBe(429);
    expect(await errorBody(limited)).toMatchObject({ code: 'rate_limited', retryAfter: 35 });
    // The rejected run stored nothing.
    expect((await storedBest(redis))?.summary.outcome).toBe('failure');

    clock.set(Date.UTC(2026, 0, 5, 15, 31, 0));
    expect((await okBody(await submit(REFERENCE))).improved).toBe(true);
  });

  it('counts malformed submissions too', async () => {
    const { post, submit } = await ready();
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      expect((await post('garbage')).status).toBe(400);
    }
    expect((await submit(REFERENCE)).status).toBe(429);
  });

  it('sets the 120 s expiry on the first submission of a window', async () => {
    const { redis, submit } = await ready();
    await submit(SINKER);
    await submit(SINKER);
    expect(redis.calls.filter((c) => c.method === 'expire')).toEqual([
      { method: 'expire', args: [rateKey(DAY_MS), 120], tx: false },
    ]);
  });
});

describe('POST /api/submit: Redis failures (Req 23.6)', () => {
  const failingMethods: RedisMethod[] = ['incrBy', 'get', 'watch', 'hGet'];
  it.each(failingMethods)(
    'returns 503 storage_unavailable when %s fails',
    async (method) => {
      const { redis, logs, submit } = await ready();
      redis.failNext(method);
      const response = await submit(REFERENCE);
      expect(response.status).toBe(503);
      expect((await errorBody(response)).code).toBe('storage_unavailable');
      expect(logs.some((l) => l.level === 'error')).toBe(true);
      expect(redis.keys()).not.toContain(keys.postBest(POST));
    }
  );

  it('returns 503 when the best-result transaction keeps conflicting', async () => {
    const { redis, submit } = await ready();
    // Every exec reports "not committed" (the throwing form of a conflict).
    redis.failWhen((call) =>
      call.method === 'exec' ? new Error('transaction aborted') : undefined
    );
    const response = await submit(REFERENCE);
    expect(response.status).toBe(503);
    expect((await errorBody(response)).code).toBe('storage_unavailable');
    expect(await redis.hGet(keys.postBest(POST), USER)).toBeUndefined();
  });

  it('retries a single conflict and succeeds', async () => {
    const { redis, submit } = await ready();
    redis.failNext('exec');
    const body = await okBody(await submit(REFERENCE));
    expect(body.improved).toBe(true);
    expect((await storedBest(redis))?.summary.outcome).toBe('success');
  });

  it('works again after Redis recovers', async () => {
    const { redis, submit } = await ready();
    redis.failNext('hGet');
    expect((await submit(REFERENCE)).status).toBe(503);
    expect((await okBody(await submit(REFERENCE))).improved).toBe(true);
  });
});

describe('submit hooks', () => {
  it('pass the verified submission and merge streak and rank into the response', async () => {
    const { deps } = await ready();
    const seen: Array<{ improved: boolean; onDay: boolean; outcome: string }> = [];
    const hooks: SubmitHook[] = [
      async (_deps, s) => {
        seen.push({ improved: s.improved, onDay: s.onDay, outcome: s.best.summary.outcome });
        return { streak: { current: 3, longest: 5 } };
      },
      async () => ({ rank: 1 }),
    ];
    const raw = JSON.stringify({ design: REFERENCE, clientSummary: serverSummary(REFERENCE) });
    const outcome = await handleSubmit(deps, raw, hooks);
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ streak: { current: 3, longest: 5 }, rank: 1 });
    expect(seen).toEqual([{ improved: true, onDay: true, outcome: 'success' }]);
  });

  it('map a hook failure to 503 after the best is stored', async () => {
    const { deps, redis } = await ready();
    const failing: SubmitHook = async () => {
      throw new Error('redis down');
    };
    const raw = JSON.stringify({ design: REFERENCE, clientSummary: serverSummary(REFERENCE) });
    const outcome = await handleSubmit(deps, raw, [failing]);
    expect(outcome.status).toBe(503);
    expect((await storedBest(redis))?.summary.outcome).toBe('success');
  });
});
