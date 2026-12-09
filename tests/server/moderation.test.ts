import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import type { UserId } from '../../src/server/ports';
import { keys, modQueueMember } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { entryIdFor, resolveEntry } from '../../src/server/services/entries';
import { REPORT_RATE_LIMIT } from '../../src/server/services/moderation';
import { defaultNameFor } from '../../src/server/services/names';
import {
  errorResponseSchema,
  initResponseSchema,
  leaderboardResponseSchema,
  modActionResponseSchema,
  modQueueResponseSchema,
  reportResponseSchema,
  submitResponseSchema,
  type EntryId,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { dayNumber } from '../../src/shared/rules/dates';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis, runInterleaved } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Reporting and moderation (task 6.9, Req 18.1-18.5) through the Hono app
// built with the fakes. Level 1 on Monday 2026-01-05. Designs (from the
// Awards tests): REF is the Reference_Solution, SMALL is the fastest and
// ONE_BUNNY is the cheapest and smallest, with one Passenger.
// Ghost_Boat exclusion of removed entries is tested in ghosts.test.ts.

const DAY = '2026-01-05';
const POST = 't3_mod';
const SUBREDDIT = 'boat_yard_dev';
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

const A: UserId = 't2_alice';
const B: UserId = 't2_bob';
const C: UserId = 't2_carol';
const MOD: UserId = 't2_mod';

function at(hour: number, minute = 0): number {
  return dayNumber(DAY) * 86_400_000 + hour * 3_600_000 + minute * 60_000;
}

async function setup() {
  const clock = createManualClock(at(9));
  const redis = new FakeRedis({ now: clock.now });
  const reddit = new FakeReddit();
  reddit.addUser({ id: MOD, username: 'mod_person' });
  reddit.setModerator(MOD, ['posts'], SUBREDDIT);
  reddit.addUser({ id: A, username: 'alice_rafts' });
  const ctx: RequestContext = { postId: POST, userId: A, subredditName: SUBREDDIT };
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

  const post = async (path: string, body: unknown) => {
    const response = await app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json: unknown = await response.json();
    return { status: response.status, json };
  };

  const play = async (userId: string, design: RaftDesign, nowMs: number) => {
    as(userId);
    clock.set(nowMs);
    const { status } = await post('/api/submit', {
      design,
      clientSummary: summarize(simulate(design, WORLD)),
    });
    expect(status).toBe(200);
  };

  const board = async (viewer: string | undefined) => {
    as(viewer);
    const response = await app.request('/api/leaderboard');
    expect(response.status).toBe(200);
    return leaderboardResponseSchema.parse(await response.json());
  };

  const init = async (viewer: string | undefined) => {
    as(viewer);
    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    return initResponseSchema.parse(await response.json());
  };

  /** `target`'s entry id as `viewer` sees it on the leaderboard. */
  const entryOf = async (target: string, viewer: string): Promise<EntryId> => {
    const body = await board(viewer);
    const row = body.entries.find((e) => e.label === anonymousLabel(target));
    if (row?.entryId === undefined) throw new Error(`no entry id for ${target}`);
    return row.entryId;
  };

  const report = async (reporter: string | undefined, entryId: string) => {
    as(reporter);
    return post('/api/report', { entryId });
  };

  const queue = async () => {
    as(MOD);
    const response = await app.request('/api/mod/queue');
    expect(response.status).toBe(200);
    return modQueueResponseSchema.parse(await response.json()).items;
  };

  const modAction = async (action: 'remove' | 'dismiss', entryId: string, userId: string = MOD) => {
    as(userId);
    return post(`/api/mod/${action}`, { postId: POST, entryId });
  };

  /** A, B and C each have an on-day Success; B holds Fastest, C the others. */
  const seedThree = async () => {
    await play(A, REF, at(9));
    await play(B, SMALL, at(10));
    await play(C, ONE_BUNNY, at(11));
  };

  return {
    app, redis, reddit, clock, ctx, errors, as, post, play, board, init,
    entryOf, report, queue, modAction, seedThree,
  };
}

const code = (json: unknown) => errorResponseSchema.parse(json).code;
const ACTIONS: ReadonlyArray<'remove' | 'dismiss'> = ['remove', 'dismiss'];

describe('entry ids in public responses (Req 18.1)', () => {
  it("are given for other players' rows and holders, never for your own or when logged out", async () => {
    const env = await setup();
    await env.seedThree();

    const asA = await env.board(A);
    for (const row of asA.entries) {
      if (row.isYou) expect(row.entryId).toBeUndefined();
      else expect(row.entryId).toMatch(/^e_[0-9a-f]{24}$/);
    }
    // Stable across requests and viewers.
    const again = await env.board(C);
    const bobA = asA.entries.find((e) => e.label === anonymousLabel(B))?.entryId;
    const bobC = again.entries.find((e) => e.label === anonymousLabel(B))?.entryId;
    expect(bobA).toBeDefined();
    expect(bobC).toBe(bobA);

    const loggedOut = await env.board(undefined);
    expect(loggedOut.entries.every((e) => e.entryId === undefined)).toBe(true);

    const initA = await env.init(A);
    expect(initA.awards.every((h) => h.entryId !== undefined && !h.isYou)).toBe(true);
    const initC = await env.init(C);
    for (const h of initC.awards) {
      expect(h.entryId === undefined).toBe(h.isYou);
    }
    expect((await env.init(undefined)).awards.every((h) => h.entryId === undefined)).toBe(true);
  });

  it('never put a userId in a public response', async () => {
    const env = await setup();
    await env.seedThree();
    env.as(A);
    const text = await (await env.app.request('/api/leaderboard')).text();
    const initText = await (await env.app.request('/api/init')).text();
    for (const id of [B, C]) {
      expect(text).not.toContain(id);
      expect(initText).not.toContain(id);
    }
  });

  it('agree when assigned concurrently', async () => {
    for (const seed of [1, 2, 3, 4]) {
      const redis = new FakeRedis();
      const { results } = await runInterleaved(
        redis,
        [0, 1, 2].map(() => (client: FakeRedis) => entryIdFor(client, POST, B)),
        { seed }
      );
      const ids = results.map((r) => (r.status === 'fulfilled' ? r.value : 'rejected'));
      expect(new Set(ids).size).toBe(1);
      const [id] = ids;
      if (id === undefined || id === 'rejected') throw new Error('assignment failed');
      expect(await resolveEntry(redis, POST, id)).toBe(B);
    }
  });
});

describe('POST /api/report (Req 18.2)', () => {
  it('records one report per reporter per entry and queues the entry once', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);

    env.clock.set(at(12));
    const first = await env.report(A, bob);
    expect(first.status).toBe(200);
    expect(reportResponseSchema.parse(first.json)).toEqual({ reported: true, alreadyReported: false });

    env.clock.set(at(12, 5));
    const second = await env.report(A, bob);
    expect(reportResponseSchema.parse(second.json)).toEqual({ reported: true, alreadyReported: true });

    expect(await env.redis.hGetAll(keys.report(POST, B))).toEqual({ [A]: String(at(12)) });
    expect(await env.redis.zRange(keys.modqueue(), 0, -1, { by: 'rank' })).toEqual([
      { member: modQueueMember(POST, B), score: at(12) },
    ]);
  });

  it('counts every distinct reporter and keeps the first report time', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    env.clock.set(at(12));
    await env.report(A, bob);
    env.clock.set(at(13));
    expect((await env.report(C, bob)).status).toBe(200);

    const items = await env.queue();
    expect(items).toEqual([
      {
        postId: POST,
        entryId: bob,
        label: anonymousLabel(B),
        boatName: defaultNameFor(B, POST),
        reports: 2,
        firstReportedAt: at(12),
        summary: summarize(simulate(SMALL, WORLD)),
      },
    ]);
  });

  it('rejects reporting your own boat with 400 and stores nothing', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    const { status, json } = await env.report(B, bob);
    expect(status).toBe(400);
    expect(code(json)).toBe('self_report');
    expect(await env.redis.hGetAll(keys.report(POST, B))).toEqual({});
    expect(env.redis.keys()).not.toContain(keys.modqueue());
  });

  it('answers 404 for an unknown entry and 400 for a malformed body', async () => {
    const env = await setup();
    await env.seedThree();
    const unknown = await env.report(A, `e_${'0'.repeat(24)}`);
    expect(unknown.status).toBe(404);
    expect(code(unknown.json)).toBe('entry_unknown');
    expect((await env.report(A, B)).status).toBe(400);
    expect((await env.post('/api/report', { entryId: `e_${'0'.repeat(24)}`, extra: 1 })).status).toBe(400);
    expect(env.redis.keys()).not.toContain(keys.modqueue());
  });

  it('rejects a logged-out caller with 401 without touching Redis', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    const before = env.redis.calls.length;
    const { status, json } = await env.report(undefined, bob);
    expect(status).toBe(401);
    expect(code(json)).toBe('not_logged_in');
    expect(env.redis.calls.length).toBe(before);
  });

  it(`allows ${REPORT_RATE_LIMIT} reports a minute, then answers 429`, async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    env.clock.set(at(12));
    for (let i = 0; i < REPORT_RATE_LIMIT; i++) {
      expect((await env.report(A, bob)).status).toBe(200);
    }
    const limited = await env.report(A, bob);
    expect(limited.status).toBe(429);
    expect(code(limited.json)).toBe('rate_limited');
    // Submissions have their own limit.
    await env.play(A, REF, at(12));
  });

  it('records a report on a removed entry without queuing it again', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    await env.report(A, bob);
    expect((await env.modAction('remove', bob)).status).toBe(200);
    expect(reportResponseSchema.parse((await env.report(C, bob)).json).alreadyReported).toBe(false);
    expect(await env.queue()).toEqual([]);
  });
});

describe('moderator permission checks (Req 18.3, 18.5)', () => {
  it('rejects non-moderators with 403 and logged-out callers with 401, before any Redis access', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    await env.report(A, bob);
    const before = env.redis.calls.length;

    for (const caller of [A, C]) {
      env.as(caller);
      const q = await env.app.request('/api/mod/queue');
      expect(q.status).toBe(403);
      expect(code(await q.json())).toBe('not_moderator');
      for (const action of ACTIONS) {
        const r = await env.modAction(action, bob, caller);
        expect(r.status).toBe(403);
        expect(code(r.json)).toBe('not_moderator');
      }
    }
    env.as(undefined);
    expect((await env.app.request('/api/mod/queue')).status).toBe(401);
    env.as(undefined);
    expect((await env.post('/api/mod/remove', { postId: POST, entryId: bob })).status).toBe(401);

    expect(env.redis.calls.length).toBe(before);
    expect(await env.redis.hGetAll(keys.postRemoved(POST))).toEqual({});
    expect(await env.redis.zCard(keys.modqueue())).toBe(1);
  });

  it('rejects a moderator without posts or all permission, and a failed check', async () => {
    const env = await setup();
    env.reddit.setModerator(A, ['wiki'], SUBREDDIT);
    env.as(A);
    expect((await env.app.request('/api/mod/queue')).status).toBe(403);

    env.reddit.failNext('getUserById');
    env.as(MOD);
    expect((await env.app.request('/api/mod/queue')).status).toBe(403);
    expect(env.errors).toContain('moderation: moderator check failed');

    env.reddit.setModerator(A, ['all'], SUBREDDIT);
    env.as(A);
    expect((await env.app.request('/api/mod/queue')).status).toBe(200);
  });

  it('reports isModerator in GET /api/init', async () => {
    const env = await setup();
    expect((await env.init(MOD)).isModerator).toBe(true);
    expect((await env.init(A)).isModerator).toBe(false);
    const callsBefore = env.reddit.calls.length;
    expect((await env.init(undefined)).isModerator).toBe(false);
    expect(env.reddit.calls.length).toBe(callsBefore);
  });
});

describe('moderator actions (Req 18.4)', () => {
  it('remove hides the entry from the leaderboard, own rank and Awards', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    expect((await env.board(A)).entries.map((e) => e.label)).toContain(anonymousLabel(B));
    expect((await env.board(B)).you).not.toBeNull();
    const fastestBefore = (await env.init(A)).awards.find((h) => h.kind === 'fastest');
    expect(fastestBefore?.label).toBe(anonymousLabel(B));

    await env.report(A, bob);
    const removed = await env.modAction('remove', bob);
    expect(removed.status).toBe(200);
    expect(modActionResponseSchema.parse(removed.json)).toEqual({ action: 'removed' });
    expect(await env.redis.hGetAll(keys.postRemoved(POST))).toEqual({ [B]: '1' });
    expect(await env.queue()).toEqual([]);

    const after = await env.board(A);
    expect(after.entries.map((e) => e.label)).not.toContain(anonymousLabel(B));
    expect(after.entries.map((e) => e.rank)).toEqual([1, 2]);
    expect((await env.board(B)).you).toBeNull();

    // Fastest passes to the next qualifying Success: A's REF (983 Ticks).
    const awards = (await env.init(C)).awards;
    expect(awards.map((h) => [h.kind, h.label, h.value])).toEqual([
      ['cheapest', anonymousLabel(C), 11],
      ['fastest', anonymousLabel(A), 983],
      ['fewest', anonymousLabel(C), 2],
    ]);

    // Bob's later submissions get no rank either.
    env.as(B);
    env.clock.set(at(14));
    const { json } = await env.post('/api/submit', {
      design: SMALL,
      clientSummary: summarize(simulate(SMALL, WORLD)),
    });
    expect(submitResponseSchema.parse(json).rank).toBeNull();
  });

  it('dismiss takes the entry off the queue only', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    env.clock.set(at(12));
    await env.report(A, bob);

    const dismissed = await env.modAction('dismiss', bob);
    expect(modActionResponseSchema.parse(dismissed.json)).toEqual({ action: 'dismissed' });
    expect(await env.queue()).toEqual([]);
    expect((await env.board(A)).entries.map((e) => e.label)).toContain(anonymousLabel(B));
    expect(await env.redis.hGetAll(keys.postRemoved(POST))).toEqual({});

    // The same reporter cannot queue it again; a new reporter can.
    expect(reportResponseSchema.parse((await env.report(A, bob)).json).alreadyReported).toBe(true);
    expect(await env.queue()).toEqual([]);
    env.clock.set(at(13));
    await env.report(C, bob);
    expect((await env.queue()).map((i) => [i.entryId, i.reports, i.firstReportedAt])).toEqual([
      [bob, 2, at(13)],
    ]);
  });

  it('answers 404 for an unknown entry and 400 for a malformed body', async () => {
    const env = await setup();
    const unknown = await env.modAction('remove', `e_${'1'.repeat(24)}`);
    expect(unknown.status).toBe(404);
    expect(code(unknown.json)).toBe('entry_unknown');
    env.as(MOD);
    expect((await env.post('/api/mod/remove', { postId: 'nope', entryId: `e_${'1'.repeat(24)}` })).status).toBe(400);
    expect((await env.post('/api/mod/dismiss', {})).status).toBe(400);
  });

  it('answers 503 when Redis fails', async () => {
    const env = await setup();
    await env.seedThree();
    const bob = await env.entryOf(B, A);
    env.redis.failWhen((call) => (call.method === 'hSet' ? new Error('redis down') : undefined));
    const r = await env.modAction('remove', bob);
    expect(r.status).toBe(503);
    expect(code(r.json)).toBe('storage_unavailable');
  });
});
