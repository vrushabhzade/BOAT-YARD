import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { loadPlayer } from '../../src/server/services/players';
import {
  errorResponseSchema,
  initResponseSchema,
  leaderboardResponseSchema,
  settingsResponseSchema,
  USERNAME_UNAVAILABLE,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Username privacy (task 6.7, Req 18.6-18.8): POST /api/settings, the
// showUsername flag in GET /api/init, and labels resolved at read time in
// GET /api/leaderboard, through the Hono app built with the fakes.

// Monday 2026-01-05: Level 1.
const DAY = '2026-01-05';
const DAY_MS = Date.UTC(2026, 0, 5, 10, 0, 0);
const POST = 't3_privacy';
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);
const REFERENCE: RaftDesign = LEVEL.referenceSolutions.default;

const ALICE = 't2_alice';
const BOB = 't2_bob';

async function setup() {
  const clock = createManualClock(DAY_MS);
  const redis = new FakeRedis({ now: clock.now });
  const reddit = new FakeReddit();
  const ctx: RequestContext = {
    postId: POST,
    userId: ALICE,
    subredditName: 'boat_yard_dev',
    username: 'alice_rafts',
  };
  const errors: string[] = [];
  const log: Logger = {
    info: () => {},
    warn: () => {},
    error: (message) => errors.push(message),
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
  await savePostConfig(redis, POST, CONFIG);

  const settings = async (body: unknown) => {
    const response = await app.request('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json: unknown = await response.json();
    return { status: response.status, json };
  };

  const init = async () => {
    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    return initResponseSchema.parse(await response.json());
  };

  const submitReference = async () => {
    const response = await app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design: REFERENCE,
        clientSummary: summarize(simulate(REFERENCE, resolveWorld(LEVEL, CONFIG))),
      }),
    });
    expect(response.status).toBe(200);
  };

  const boardLabels = async () => {
    const response = await app.request('/api/leaderboard');
    expect(response.status).toBe(200);
    return leaderboardResponseSchema.parse(await response.json()).entries.map((e) => e.label);
  };

  return { app, redis, reddit, ctx, errors, settings, init, submitReference, boardLabels };
}

describe('Display_Name_Opt_In defaults (Req 18.6)', () => {
  it('is off for a new player, and init stores nothing', async () => {
    const env = await setup();
    expect((await env.init()).showUsername).toBe(false);
    expect(await env.redis.get(keys.player(ALICE))).toBeUndefined();
  });

  it('init reports the stored setting after a change', async () => {
    const env = await setup();
    expect((await env.init()).showUsername).toBe(false);
    expect(await env.settings({ showUsername: true })).toEqual({
      status: 200,
      json: { showUsername: true },
    });
    expect((await env.init()).showUsername).toBe(true);
    expect(await env.settings({ showUsername: false })).toEqual({
      status: 200,
      json: { showUsername: false },
    });
    expect((await env.init()).showUsername).toBe(false);
  });
});

describe('leaderboard labels follow the current setting (Req 18.7, 18.8)', () => {
  it('turns existing rows from anonymous to the username and back', async () => {
    const env = await setup();
    await env.submitReference();
    env.ctx.userId = BOB;
    env.ctx.username = 'bob_rafts';
    await env.submitReference();

    // Bob looks at the board; Alice's row was written before any change.
    expect(await env.boardLabels()).toEqual([anonymousLabel(ALICE), anonymousLabel(BOB)]);

    env.ctx.userId = ALICE;
    env.ctx.username = 'alice_rafts';
    expect((await env.settings({ showUsername: true })).status).toBe(200);
    env.ctx.userId = BOB;
    env.ctx.username = 'bob_rafts';
    expect(await env.boardLabels()).toEqual(['alice_rafts', anonymousLabel(BOB)]);

    // A logged-out viewer sees the same public labels.
    env.ctx.userId = undefined;
    env.ctx.username = undefined;
    expect(await env.boardLabels()).toEqual(['alice_rafts', anonymousLabel(BOB)]);

    env.ctx.userId = ALICE;
    expect((await env.settings({ showUsername: false })).status).toBe(200);
    expect(await env.boardLabels()).toEqual([anonymousLabel(ALICE), anonymousLabel(BOB)]);
  });
});

describe('POST /api/settings', () => {
  it('rejects a logged-out caller with 401 and stores nothing', async () => {
    const env = await setup();
    env.ctx.userId = undefined;
    const { status, json } = await env.settings({ showUsername: true });
    expect(status).toBe(401);
    expect(errorResponseSchema.parse(json).code).toBe('not_logged_in');
    expect(env.redis.keys()).toEqual([keys.postConfig(POST)]);
  });

  it('answers 409 and keeps the setting off when no username can be read', async () => {
    const env = await setup();
    env.ctx.username = undefined; // and the fake Reddit has no current user
    const { status, json } = await env.settings({ showUsername: true });
    expect(status).toBe(409);
    expect(errorResponseSchema.parse(json).code).toBe(USERNAME_UNAVAILABLE);
    expect(await env.redis.get(keys.player(ALICE))).toBeUndefined();
    expect((await env.init()).showUsername).toBe(false);
  });

  it('falls back to reddit.getCurrentUsername() without context.username', async () => {
    const env = await setup();
    env.ctx.username = undefined;
    env.reddit.setCurrentUser({ id: ALICE, username: 'alice_api' });
    expect((await env.settings({ showUsername: true })).status).toBe(200);
    expect(await loadPlayer(env.redis, ALICE)).toMatchObject({
      showUsername: true,
      username: 'alice_api',
    });
  });

  it('answers 409 when the Reddit API call fails, and logs it', async () => {
    const env = await setup();
    env.ctx.username = undefined;
    env.reddit.failNext('getCurrentUsername');
    expect((await env.settings({ showUsername: true })).status).toBe(409);
    expect(env.errors).toContain('settings: reading the current username failed');
  });

  it('never accepts a username from the Client', async () => {
    const env = await setup();
    const { status } = await env.settings({ showUsername: true, username: 'someone_else' });
    expect(status).toBe(400);
    expect(await env.redis.get(keys.player(ALICE))).toBeUndefined();
  });

  it('rejects bodies that are not { showUsername: boolean }', async () => {
    const env = await setup();
    expect((await env.settings({ showUsername: 'yes' })).status).toBe(400);
    expect((await env.settings({})).status).toBe(400);
    const response = await env.app.request('/api/settings', { method: 'POST', body: '{nope' });
    expect(response.status).toBe(400);
  });

  it('keeps the Streak and unknown fields, and deletes the username on opt-out', async () => {
    const env = await setup();
    const stored = {
      streak: 3,
      longest: 9,
      lastSuccessDay: '2026-01-04',
      showUsername: false,
      future: { a: 1 },
    };
    await env.redis.set(keys.player(ALICE), JSON.stringify(stored));

    expect((await env.settings({ showUsername: true })).status).toBe(200);
    const on: unknown = JSON.parse((await env.redis.get(keys.player(ALICE))) ?? 'null');
    expect(on).toEqual({ ...stored, showUsername: true, username: 'alice_rafts' });

    expect((await env.settings({ showUsername: false })).status).toBe(200);
    const off: unknown = JSON.parse((await env.redis.get(keys.player(ALICE))) ?? 'null');
    expect(off).toEqual(stored);
    expect((await env.init()).streak).toEqual({ current: 3, longest: 9 });
  });

  it('writes the profile inside a transaction on player:{userId}', async () => {
    const env = await setup();
    expect((await env.settings({ showUsername: true })).status).toBe(200);
    const watched = env.redis.calls.filter((c) => c.method === 'watch').map((c) => c.args);
    expect(watched).toEqual([[keys.player(ALICE)]]);
  });

  it('answers 503 when Redis fails', async () => {
    const env = await setup();
    env.redis.failWhen((call) => (call.method === 'watch' ? new Error('redis down') : undefined));
    const { status, json } = await env.settings({ showUsername: true });
    expect(status).toBe(503);
    expect(settingsResponseSchema.safeParse(json).success).toBe(false);
    expect(errorResponseSchema.parse(json).code).toBe('storage_unavailable');
  });
});
