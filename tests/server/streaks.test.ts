import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { parsePlayer } from '../../src/server/services/players';
import { applySuccess } from '../../src/server/services/streaks';
import {
  errorResponseSchema,
  initResponseSchema,
  submitResponseSchema,
  type StreakView,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { addDays, dayNumber } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { PuzzleConfig, RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis, runInterleaved } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Streak service (task 4.7): applySuccess on its own and the Streak flow
// through POST /api/submit and GET /api/init, on the fakes with a manual
// clock. Every post uses the Level 1 config of Monday 2026-01-05 with its
// Puzzle_Day moved, so the Level 1 Reference_Solution succeeds on any day.

const MONDAY = '2026-01-05';
const USER = 't2_player';
const LEVEL = requireLevel(1);
const BASE_CONFIG = resolvePuzzle(MONDAY);
const SUCCESS = LEVEL.referenceSolutions.default;
const SINKER: RaftDesign = {
  v: 1,
  parts: [{ type: 'plank', col: 3, row: 0 }],
  passengers: [{ id: 'bunny-1', col: 3, row: 1 }],
};

function configFor(day: string): PuzzleConfig {
  return { ...BASE_CONFIG, puzzleDay: day };
}

/** Epoch ms of `day` at the given UTC hour. */
function at(day: string, hour = 12): number {
  return dayNumber(day) * 86_400_000 + hour * 3_600_000;
}

function postIdFor(day: string): string {
  return `t3_${day.replaceAll('-', '')}`;
}

type LogEntry = { level: string; message: string };

function setup() {
  const clock = createManualClock(at(MONDAY));
  const redis = new FakeRedis({ now: clock.now });
  const ctx: RequestContext = {
    postId: undefined,
    userId: USER,
    subredditName: 'boat_yard_dev',
  };
  const logs: LogEntry[] = [];
  const log: Logger = {
    info: (message) => logs.push({ level: 'info', message }),
    warn: (message) => logs.push({ level: 'warn', message }),
    error: (message) => logs.push({ level: 'error', message }),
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

  /** Opens the post of `postDay` at `nowMs` (the post is created if needed). */
  const open = async (postDay: string, nowMs: number) => {
    const postId = postIdFor(postDay);
    await savePostConfig(redis, postId, configFor(postDay));
    ctx.postId = postId;
    clock.set(nowMs);
  };

  /** Submits `design` to the post of `postDay` at `nowMs` (default: noon of that day). */
  const play = async (postDay: string, design: RaftDesign, nowMs = at(postDay)) => {
    await open(postDay, nowMs);
    const clientSummary = summarize(simulate(design, resolveWorld(LEVEL, configFor(postDay))));
    const response = await app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ design, clientSummary }),
    });
    return response;
  };

  const streakOf = async (postDay: string, design: RaftDesign, nowMs?: number) => {
    const response = await play(postDay, design, nowMs);
    expect(response.status).toBe(200);
    const body = submitResponseSchema.parse(await response.json());
    return body.streak;
  };

  /** The Streak /api/init shows at `nowMs`. */
  const initStreak = async (nowMs: number): Promise<StreakView> => {
    await open(MONDAY, nowMs);
    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    return initResponseSchema.parse(await response.json()).streak;
  };

  const profile = async (): Promise<unknown> => {
    const raw = await redis.get(keys.player(USER));
    return raw === undefined ? undefined : JSON.parse(raw);
  };

  const playerWrites = () =>
    redis.calls.filter((c) => c.method === 'set' && c.args[0] === keys.player(USER)).length;

  return { app, deps, redis, clock, ctx, logs, open, play, streakOf, initStreak, profile, playerWrites };
}

const D1 = MONDAY;
const D2 = addDays(D1, 1);
const D3 = addDays(D1, 2);
const D5 = addDays(D1, 4);

describe('Streak through POST /api/submit', () => {
  it('starts at 1 on a first on-day Success and stores a default profile', async () => {
    const env = setup();
    expect(await env.streakOf(D1, SUCCESS)).toEqual({ current: 1, longest: 1 });
    expect(await env.profile()).toEqual({
      streak: 1,
      longest: 1,
      lastSuccessDay: D1,
      showUsername: false,
    });
  });

  it('grows to 2 with a Success on the next day', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    expect(await env.streakOf(D2, SUCCESS)).toEqual({ current: 2, longest: 2 });
  });

  it('restarts at 1 after a gap and keeps the longest', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    await env.streakOf(D2, SUCCESS);
    expect(await env.streakOf(D5, SUCCESS)).toEqual({ current: 1, longest: 2 });
    expect(await env.initStreak(at(D5, 18))).toEqual({ current: 1, longest: 2 });
  });

  it('leaves the Streak unchanged for a second Success on the same day', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    expect(await env.streakOf(D1, SUCCESS, at(D1, 20))).toEqual({ current: 1, longest: 1 });
    expect(env.playerWrites()).toBe(1);
  });

  it('leaves the Streak unchanged for a late Success (Req 12.7)', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    // The day-1 post again, on day 3: the Best_Result may change, the Streak not.
    expect(await env.streakOf(D1, SUCCESS, at(D3, 9))).toEqual({ current: 0, longest: 1 });
    expect(env.playerWrites()).toBe(1);
    expect(await env.profile()).toMatchObject({ streak: 1, lastSuccessDay: D1 });
  });

  it('never starts a Streak from a late Success', async () => {
    const env = setup();
    expect(await env.streakOf(D1, SUCCESS, at(D2, 1))).toEqual({ current: 0, longest: 0 });
    expect(await env.profile()).toBeUndefined();
  });

  it('leaves the Streak unchanged for a Failure and still reports it', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    expect(await env.streakOf(D2, SINKER)).toEqual({ current: 1, longest: 1 });
    expect(env.playerWrites()).toBe(1);
  });

  it('keeps the other profile fields when updating', async () => {
    const env = setup();
    await env.redis.set(
      keys.player(USER),
      JSON.stringify({
        streak: 2,
        longest: 4,
        lastSuccessDay: addDays(D1, -1),
        showUsername: true,
        username: 'raft_fan',
        future: { a: 1 },
      })
    );
    expect(await env.streakOf(D1, SUCCESS)).toEqual({ current: 3, longest: 4 });
    expect(await env.profile()).toEqual({
      streak: 3,
      longest: 4,
      lastSuccessDay: D1,
      showUsername: true,
      username: 'raft_fan',
      future: { a: 1 },
    });
  });

  it('returns 503 when the Streak read fails, with the Best_Result already stored', async () => {
    const env = setup();
    env.redis.failWhen((call) =>
      call.method === 'get' && call.args[0] === keys.player(USER)
        ? new Error('redis down')
        : undefined
    );
    const response = await env.play(D1, SUCCESS);
    expect(response.status).toBe(503);
    expect(errorResponseSchema.parse(await response.json()).code).toBe('storage_unavailable');
    expect(await env.redis.hGet(keys.postBest(postIdFor(D1)), USER)).toBeDefined();
    expect(env.logs.some((l) => l.level === 'error')).toBe(true);
  });
});

describe('Streak in GET /api/init', () => {
  it('shows the Streak on the success day and the next day, then 0 (Req 12.6)', async () => {
    const env = setup();
    await env.streakOf(D1, SUCCESS);
    expect(await env.initStreak(at(D1, 23))).toEqual({ current: 1, longest: 1 });
    expect(await env.initStreak(at(D2, 23))).toEqual({ current: 1, longest: 1 });
    expect(await env.initStreak(at(D3, 0))).toEqual({ current: 0, longest: 1 });
  });

  it('shows 0 for a new player and for a logged-out request', async () => {
    const env = setup();
    expect(await env.initStreak(at(D1))).toEqual({ current: 0, longest: 0 });
    await env.streakOf(D1, SUCCESS);
    env.ctx.userId = undefined;
    expect(await env.initStreak(at(D1))).toEqual({ current: 0, longest: 0 });
  });

  it('keeps the puzzle playable with storageUnavailable when the profile read fails', async () => {
    const env = setup();
    await env.open(D1, at(D1));
    await env.streakOf(D1, SUCCESS);
    env.redis.failWhen((call) =>
      call.method === 'get' && call.args[0] === keys.player(USER)
        ? new Error('redis down')
        : undefined
    );
    const response = await env.app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await response.json());
    expect(body).toMatchObject({
      best: null,
      streak: { current: 0, longest: 0 },
      hasSuccess: false,
      storageUnavailable: true,
    });
  });
});

describe('applySuccess', () => {
  it('writes nothing for a late Success and returns the current view', async () => {
    const env = setup();
    expect(await applySuccess(env.deps, USER, D1, D2)).toEqual({ current: 0, longest: 0 });
    expect(env.redis.keys()).toEqual([]);
  });

  it.each([1, 2, 3, 4, 5])(
    'raises the Streak once for concurrent Successes on one day (seed %i)',
    async (seed) => {
      const env = setup();
      await env.redis.set(
        keys.player(USER),
        JSON.stringify({ streak: 4, longest: 4, lastSuccessDay: addDays(D1, -1), showUsername: false })
      );
      const { results } = await runInterleaved(
        env.redis,
        [0, 1, 2, 3].map(() => (client: FakeRedis) =>
          applySuccess({ redis: client, log: env.deps.log }, USER, D1, D1)
        ),
        { seed }
      );
      for (const result of results) {
        expect(result).toEqual({ status: 'fulfilled', value: { current: 5, longest: 5 } });
      }
      expect(await env.profile()).toMatchObject({ streak: 5, longest: 5, lastSuccessDay: D1 });
    }
  );
});

describe('parsePlayer', () => {
  it('returns the defaults for missing or non-object values and logs the bad ones', () => {
    const logs: string[] = [];
    const log: Logger = { info: () => {}, error: (message) => logs.push(message) };
    const defaults = { streak: 0, longest: 0, showUsername: false };
    expect(parsePlayer(undefined, { userId: USER }, log)).toEqual(defaults);
    expect(parsePlayer('{not json', { userId: USER }, log)).toEqual(defaults);
    expect(parsePlayer('[1,2]', { userId: USER }, log)).toEqual(defaults);
    expect(logs).toHaveLength(2);
  });

  it('replaces only the invalid fields and keeps the rest', () => {
    const parsed = parsePlayer(
      JSON.stringify({
        streak: -3,
        longest: 7,
        lastSuccessDay: '2026-02-30',
        showUsername: 'yes',
        username: 'raft_fan',
      }),
      { userId: USER }
    );
    expect(parsed).toMatchObject({ streak: 0, longest: 7, showUsername: false, username: 'raft_fan' });
    expect(parsed.lastSuccessDay).toBeUndefined();
  });
});
