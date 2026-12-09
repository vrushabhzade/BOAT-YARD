import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import type { UserId } from '../../src/server/ports';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { resolveEntry } from '../../src/server/services/entries';
import { removeEntry } from '../../src/server/services/moderation';
import { defaultNameFor } from '../../src/server/services/names';
import { setUsernameSetting } from '../../src/server/services/players';
import {
  errorResponseSchema,
  ghostsResponseSchema,
  type GhostsResponse,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { dayNumber } from '../../src/shared/rules/dates';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// GET /api/ghosts (task 6.10, Req 15.1-15.3, 15.5, 18.4) through the Hono
// app built with the fakes. Level 1 on Monday 2026-01-05. Scores:
// SMALL 2 delivered / 38 saved, REF 2 / 27, ONE_BUNNY 1 / 49, so the ranking
// is SMALL, REF (earlier first), ONE_BUNNY.

const DAY = '2026-01-05';
const POST = 't3_ghosts';
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);
const WORLD = resolveWorld(LEVEL, CONFIG);

const bunny = (n: 1 | 2, col: number, row = 2) => ({ id: `bunny-${n}`, col, row });
const REF: RaftDesign = LEVEL.referenceSolutions.default;
const SMALL: RaftDesign = {
  v: 1,
  parts: [
    { type: 'barrel', col: 3, row: 0 },
    { type: 'barrel', col: 4, row: 0 },
    { type: 'plank', col: 3, row: 1 },
    { type: 'plank', col: 4, row: 1 },
  ],
  passengers: [bunny(1, 3), bunny(2, 4)],
};
const ONE_BUNNY: RaftDesign = {
  v: 1,
  parts: [
    { type: 'barrel', col: 3, row: 0 },
    { type: 'plank', col: 3, row: 1 },
  ],
  passengers: [bunny(1, 3)],
};
/** Two planks cannot float two bunnies: a Failure. */
const SINKER: RaftDesign = {
  v: 1,
  parts: [
    { type: 'plank', col: 3, row: 0 },
    { type: 'plank', col: 4, row: 0 },
  ],
  passengers: [bunny(1, 3, 1), bunny(2, 4, 1)],
};

const A: UserId = 't2_alice';
const B: UserId = 't2_bob';
const C: UserId = 't2_carol';
const D: UserId = 't2_dave';
const E: UserId = 't2_erin';

function at(hour: number, minute = 0, dayOffset = 0): number {
  return (dayNumber(DAY) + dayOffset) * 86_400_000 + hour * 3_600_000 + minute * 60_000;
}

async function setup() {
  const clock = createManualClock(at(9));
  const redis = new FakeRedis({ now: clock.now });
  const reddit = new FakeReddit();
  const ctx: RequestContext = { postId: POST, userId: A, subredditName: 'boat_yard_dev' };
  const errors: string[] = [];
  const log: Logger = { info: () => {}, warn: () => {}, error: (m) => errors.push(m) };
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

  const as = (userId: string | undefined) => {
    ctx.userId = userId;
  };

  const play = async (userId: string, design: RaftDesign, nowMs: number) => {
    as(userId);
    clock.set(nowMs);
    const response = await app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ design, clientSummary: summarize(simulate(design, WORLD)) }),
    });
    expect(response.status).toBe(200);
  };

  const raw = async (viewer: string | undefined) => {
    as(viewer);
    const response = await app.request('/api/ghosts');
    return { status: response.status, text: await response.text() };
  };

  const ghosts = async (viewer: string): Promise<GhostsResponse> => {
    const { status, text } = await raw(viewer);
    expect(status).toBe(200);
    return ghostsResponseSchema.parse(JSON.parse(text));
  };

  /** A: REF at 9:00, B: SMALL at 10:00, C: ONE_BUNNY at 11:00. */
  const seedThree = async () => {
    await play(A, REF, at(9));
    await play(B, SMALL, at(10));
    await play(C, ONE_BUNNY, at(11));
  };

  return { app, redis, deps, clock, ctx, errors, as, play, raw, ghosts, seedThree };
}

const errorCode = (text: string) => errorResponseSchema.parse(JSON.parse(text)).code;
const labels = (body: GhostsResponse) => body.ghosts.map((g) => g.label);

describe('GET /api/ghosts access (Req 15.1)', () => {
  it('answers 403 no_success before the player has a Success, and 401 when logged out', async () => {
    const env = await setup();
    await env.seedThree();

    const none = await env.raw(D);
    expect(none.status).toBe(403);
    expect(errorCode(none.text)).toBe('no_success');

    await env.play(D, SINKER, at(12));
    const failed = await env.raw(D);
    expect(failed.status).toBe(403);
    expect(errorCode(failed.text)).toBe('no_success');

    const loggedOut = await env.raw(undefined);
    expect(loggedOut.status).toBe(401);
  });

  it('answers 404 when the post has no config and 400 without a post', async () => {
    const env = await setup();
    await env.seedThree();
    env.ctx.postId = 't3_other';
    expect((await env.raw(A)).status).toBe(404);
    env.ctx.postId = undefined;
    expect((await env.raw(A)).status).toBe(400);
  });

  it('counts a Success submitted after the Puzzle_Day', async () => {
    const env = await setup();
    await env.seedThree();
    await env.play(E, REF, at(9, 0, 1));
    const body = await env.ghosts(E);
    expect(labels(body)).toEqual([anonymousLabel(B), anonymousLabel(A), anonymousLabel(C)]);
    // And the late raft is a ghost for others.
    await env.play(D, REF, at(12));
    expect(labels(await env.ghosts(C))).toEqual([
      anonymousLabel(B),
      anonymousLabel(A),
      anonymousLabel(D),
    ]);
  });

  it('answers 503 when Redis fails', async () => {
    const env = await setup();
    await env.seedThree();
    env.redis.failWhen((call) => (call.method === 'zRange' ? new Error('redis down') : undefined));
    const { status, text } = await env.raw(A);
    expect(status).toBe(503);
    expect(errorCode(text)).toBe('storage_unavailable');
  });
});

describe('GET /api/ghosts selection (Req 15.2, 15.3, 18.4)', () => {
  it("returns other players' Successes best first, never the requester's own", async () => {
    const env = await setup();
    await env.seedThree();
    await env.play(D, SINKER, at(12)); // A Failure is never a ghost.

    const body = await env.ghosts(A);
    expect(body.more).toBe(false);
    expect(body.ghosts).toEqual([
      expect.objectContaining({
        label: anonymousLabel(B),
        boatName: defaultNameFor(B, POST),
        delivered: 2,
        moneySaved: 38,
        design: SMALL,
      }),
      expect.objectContaining({ label: anonymousLabel(C), delivered: 1, moneySaved: 49, design: ONE_BUNNY }),
    ]);
    // Report ids resolve to the owners.
    const owners = await Promise.all(body.ghosts.map((g) => resolveEntry(env.redis, POST, g.entryId)));
    expect(owners).toEqual([B, C]);
  });

  it('returns at most 3 and sets more when other rafts exist beyond them', async () => {
    const env = await setup();
    await env.seedThree();
    await env.play(D, REF, at(12));
    await env.play(E, REF, at(13));

    const asA = await env.ghosts(A);
    expect(labels(asA)).toEqual([anonymousLabel(B), anonymousLabel(D), anonymousLabel(E)]);
    expect(asA.more).toBe(true);

    const asE = await env.ghosts(E);
    expect(labels(asE)).toEqual([anonymousLabel(B), anonymousLabel(A), anonymousLabel(D)]);
    expect(asE.more).toBe(true);

    // With only three others and the requester among four, nothing is left over.
    const env2 = await setup();
    await env2.seedThree();
    await env2.play(D, REF, at(12));
    const asD = await env2.ghosts(D);
    expect(asD.ghosts).toHaveLength(3);
    expect(asD.more).toBe(false);
  });

  it('leaves out Moderator-removed entries and fills the gap from below', async () => {
    const env = await setup();
    await env.seedThree();
    await env.play(D, REF, at(12));
    await removeEntry(env.redis, POST, B);

    const body = await env.ghosts(A);
    expect(labels(body)).toEqual([anonymousLabel(D), anonymousLabel(C)]);
    expect(body.more).toBe(false);
    // The removed player still sees the others.
    expect(labels(await env.ghosts(B))).toEqual([
      anonymousLabel(A),
      anonymousLabel(D),
      anonymousLabel(C),
    ]);
  });

  it('skips a corrupt record, logs it and still returns three when possible', async () => {
    const env = await setup();
    await env.seedThree();
    await env.play(D, REF, at(12));
    await env.play(E, ONE_BUNNY, at(13));
    // Bob's record becomes unreadable while his wins entry stays on top.
    await env.redis.hSet(keys.postBest(POST), { [B]: '{"design":"nope"}' });

    const body = await env.ghosts(A);
    expect(labels(body)).toEqual([anonymousLabel(D), anonymousLabel(C), anonymousLabel(E)]);
    expect(env.errors).toContain('ghosts: wins entry without a readable Best_Result; skipping it');
  });
});

describe('GET /api/ghosts privacy (Req 15.5, 18.7)', () => {
  it('shows the username only for owners who opted in, and never a userId', async () => {
    const env = await setup();
    await env.seedThree();
    await setUsernameSetting(env.deps, B, { show: true, username: 'bob_boats' });

    const { text } = await env.raw(A);
    const body = ghostsResponseSchema.parse(JSON.parse(text));
    expect(labels(body)).toEqual(['bob_boats', anonymousLabel(C)]);
    for (const id of [A, B, C]) expect(text).not.toContain(id);

    await setUsernameSetting(env.deps, B, { show: false });
    expect(labels(await env.ghosts(A))).toEqual([anonymousLabel(B), anonymousLabel(C)]);
  });
});
