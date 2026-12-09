import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import {
  awardHolders,
  HOLDER_PAGE_SIZE,
  offerAwards,
} from '../../src/server/services/awards';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import { savePostConfig } from '../../src/server/services/config';
import { defaultNameFor } from '../../src/server/services/names';
import { initResponseSchema, type AwardKind, type BestResult } from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { decodeAwardKey } from '../../src/shared/rules/awards';
import { addDays, dayNumber } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { PuzzleConfig, RaftDesign, RunSummary } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis, runInterleaved } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Awards (task 6.3): offers through POST /api/submit, holders through
// GET /api/init, and the service functions directly. Every post uses the
// Level 1 config of Monday 2026-01-05 (twist logs).
//
// Verified Level 1 Successes used below (cost, endTick, partCount):
//   REF        33, 983, 6
//   SMALL      22, 957, 4   fastest
//   ONE_BUNNY  11, 1041, 2  cheapest and fewest, but only 1 Passenger
// SINKER sinks.

const DAY = '2026-01-05';
const POST = 't3_awards';
const LEVEL = requireLevel(1);
const CONFIG: PuzzleConfig = resolvePuzzle(DAY);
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
const SINKER: RaftDesign = {
  v: 1,
  parts: [
    { type: 'plank', col: 2, row: 0 },
    { type: 'plank', col: 3, row: 0 },
    { type: 'plank', col: 4, row: 0 },
    { type: 'plank', col: 5, row: 0 },
  ],
  passengers: [bunny(1, 3, 1), bunny(2, 4, 1)],
};

function summaryOf(design: RaftDesign): RunSummary {
  return summarize(simulate(design, WORLD));
}

/** Epoch ms of DAY (or `day`) at hour:minute UTC. */
function at(hour: number, minute = 0, day = DAY): number {
  return dayNumber(day) * 86_400_000 + hour * 3_600_000 + minute * 60_000;
}

const A = 't2_alice';
const B = 't2_bob';
const C = 't2_carol';

function setup() {
  const clock = createManualClock(at(9));
  const redis = new FakeRedis({ now: clock.now });
  const ctx: RequestContext = { postId: POST, userId: A, subredditName: 'boat_yard_dev' };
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

  /** Submits `design` as `userId` at `nowMs` through POST /api/submit. */
  const play = async (userId: string, design: RaftDesign, nowMs: number, name?: string) => {
    await savePostConfig(redis, POST, CONFIG);
    ctx.userId = userId;
    clock.set(nowMs);
    const response = await app.request('/api/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        design,
        clientSummary: summaryOf(design),
        ...(name === undefined ? {} : { name }),
      }),
    });
    expect(response.status).toBe(200);
  };

  /** Holder userId and value per Award. */
  const holders = async (): Promise<Partial<Record<AwardKind, [string, number]>>> => {
    const out: Partial<Record<AwardKind, [string, number]>> = {};
    for (const h of await awardHolders(deps, DAY, POST)) out[h.kind] = [h.userId, h.value];
    return out;
  };

  /** The player's stored key for one Award, decoded. */
  const entry = async (kind: AwardKind, userId: string) => {
    const score = await redis.zScore(keys.dayAward(DAY, kind), userId);
    return score === undefined ? undefined : decodeAwardKey(score);
  };

  const remove = async (userId: string) => {
    await redis.hSet(keys.postRemoved(POST), { [userId]: '1' });
  };

  return { app, deps, redis, clock, ctx, errors, play, holders, entry, remove };
}

function record(design: RaftDesign, submittedAt: number, onDay = true): BestResult {
  return { design, summary: summaryOf(design), submittedAt, onDay };
}

describe('the Level 1 designs used here', () => {
  it('have the expected outcomes and values', () => {
    expect(summaryOf(REF)).toMatchObject({ outcome: 'success', cost: 33, endTick: 983, partCount: 6 });
    expect(summaryOf(SMALL)).toMatchObject({ outcome: 'success', cost: 22, endTick: 957, partCount: 4 });
    expect(summaryOf(ONE_BUNNY)).toMatchObject({
      outcome: 'success',
      cost: 11,
      endTick: 1041,
      partCount: 2,
    });
    expect(summaryOf(SINKER).outcome).toBe('failure');
  });
});

describe('Awards through POST /api/submit', () => {
  it('gives each Award to the right player (Req 14.2-14.4)', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    await env.play(B, SMALL, at(10));
    await env.play(C, ONE_BUNNY, at(11));
    expect(await env.holders()).toEqual({
      cheapest: [C, 11],
      fastest: [B, 957],
      fewest: [C, 2],
    });
  });

  it('keeps the earlier submission on a tie (Req 14.5)', async () => {
    const env = setup();
    await env.play(B, SMALL, at(9, 30));
    await env.play(A, SMALL, at(10));
    expect(await env.holders()).toEqual({
      cheapest: [B, 22],
      fastest: [B, 957],
      fewest: [B, 4],
    });
  });

  it('never lets a Failure or a late Success qualify', async () => {
    const env = setup();
    await env.play(A, SINKER, at(9));
    await env.play(B, ONE_BUNNY, at(1, 0, addDays(DAY, 1)));
    expect(env.redis.keys().filter((k) => k.includes(':award:'))).toEqual([]);
    expect(await env.holders()).toEqual({});
  });

  it("replaces a player's entry only with a strictly better one", async () => {
    const env = setup();
    await env.play(A, SMALL, at(9));
    // REF is worse on every Award: nothing changes, not even the time.
    await env.play(A, REF, at(10));
    expect(await env.entry('cheapest', A)).toEqual({ value: 22, secondsIntoDay: 9 * 3600 });
    expect(await env.entry('fastest', A)).toEqual({ value: 957, secondsIntoDay: 9 * 3600 });
    // An equal run later keeps the earlier time.
    await env.play(A, SMALL, at(11));
    expect(await env.entry('fewest', A)).toEqual({ value: 4, secondsIntoDay: 9 * 3600 });
    // ONE_BUNNY is cheaper and smaller, though slower and below the
    // Best_Result by Score: it replaces only the Cheapest and Fewest entries.
    await env.play(A, ONE_BUNNY, at(12));
    expect(await env.entry('cheapest', A)).toEqual({ value: 11, secondsIntoDay: 12 * 3600 });
    expect(await env.entry('fastest', A)).toEqual({ value: 957, secondsIntoDay: 9 * 3600 });
    expect(await env.entry('fewest', A)).toEqual({ value: 2, secondsIntoDay: 12 * 3600 });
  });

  it('reassigns an Award when a Moderator removes its holder (Req 14.7)', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    await env.play(B, SMALL, at(10));
    await env.play(C, ONE_BUNNY, at(11));
    await env.remove(C);
    expect(await env.holders()).toEqual({
      cheapest: [B, 22],
      fastest: [B, 957],
      fewest: [B, 4],
    });
    await env.remove(B);
    expect(await env.holders()).toEqual({
      cheapest: [A, 33],
      fastest: [A, 983],
      fewest: [A, 6],
    });
    await env.remove(A);
    expect(await env.holders()).toEqual({});
  });

  it('runs each Award update in a transaction on its zset (Req 14.6)', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    const watched = env.redis.calls
      .filter((c) => c.method === 'watch')
      .map((c) => c.args)
      .filter((args) => args.some((k) => typeof k === 'string' && k.includes(':award:')));
    expect(watched).toEqual([
      [keys.dayAward(DAY, 'cheapest')],
      [keys.dayAward(DAY, 'fastest')],
      [keys.dayAward(DAY, 'fewest')],
    ]);
  });
});

describe('awardHolders', () => {
  it('pages past more removed entries than one page holds', async () => {
    const env = setup();
    const removed: Record<string, string> = {};
    for (let i = 0; i < HOLDER_PAGE_SIZE + 3; i++) {
      const userId = `t2_u${String(i).padStart(2, '0')}`;
      await offerAwards(env.deps, { userId, config: CONFIG, record: record(ONE_BUNNY, at(9, i)), onDay: true });
      removed[userId] = '1';
    }
    await offerAwards(env.deps, { userId: B, config: CONFIG, record: record(REF, at(20)), onDay: true });
    await env.redis.hSet(keys.postRemoved(POST), removed);
    expect(await env.holders()).toEqual({ cheapest: [B, 33], fastest: [B, 983], fewest: [B, 6] });
  });

  it("uses the Boat_Name from the holder's Best_Result", async () => {
    const env = setup();
    await env.play(B, SMALL, at(9), 'Swift Tub');
    const [cheapest] = await awardHolders(env.deps, DAY, POST);
    expect(cheapest).toEqual({ kind: 'cheapest', userId: B, value: 22, boatName: 'Swift Tub' });
  });
});

describe('offerAwards under concurrency', () => {
  it.each([1, 2, 3, 4, 5, 6])('keeps every minimum under interleaving (seed %i)', async (seed) => {
    const env = setup();
    const offers = [
      { userId: A, record: record(REF, at(9)) },
      { userId: A, record: record(ONE_BUNNY, at(9, 5)) },
      { userId: A, record: record(SMALL, at(9, 10)) },
      { userId: B, record: record(SMALL, at(8)) },
    ];
    const { results } = await runInterleaved(
      env.redis,
      offers.map((offer) => (client: FakeRedis) =>
        offerAwards({ redis: client, log: env.deps.log }, { ...offer, config: CONFIG, onDay: true })
      ),
      { seed }
    );
    for (const result of results) expect(result.status).toBe('fulfilled');
    // Alice's best per Award, whatever order her offers committed in.
    expect(await env.entry('cheapest', A)).toEqual({ value: 11, secondsIntoDay: 9 * 3600 + 300 });
    expect(await env.entry('fastest', A)).toEqual({ value: 957, secondsIntoDay: 9 * 3600 + 600 });
    expect(await env.entry('fewest', A)).toEqual({ value: 2, secondsIntoDay: 9 * 3600 + 300 });
    expect(await env.holders()).toEqual({
      cheapest: [A, 11],
      fastest: [B, 957],
      fewest: [A, 2],
    });
  });
});

describe('Awards in GET /api/init', () => {
  it('shows the three holders with labels, Boat_Names and isYou (Req 14.8)', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    await env.play(B, SMALL, at(10), 'Swift Tub');
    await env.play(C, ONE_BUNNY, at(11));
    env.ctx.userId = B;
    const response = await env.app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await response.json());
    // C entered no name, so C's boat has its generated default (task 6.5).
    const cName = defaultNameFor(C, POST);
    // Other players' holdings carry a report id (task 6.9); one per player.
    const cEntry = body.awards[0]?.entryId;
    expect(cEntry).toMatch(/^e_[0-9a-f]{24}$/);
    expect(body.awards).toEqual([
      { kind: 'cheapest', label: anonymousLabel(C), boatName: cName, value: 11, isYou: false, entryId: cEntry },
      { kind: 'fastest', label: anonymousLabel(B), boatName: 'Swift Tub', value: 957, isYou: true },
      { kind: 'fewest', label: anonymousLabel(C), boatName: cName, value: 2, isYou: false, entryId: cEntry },
    ]);
    expect(body.storageUnavailable).toBeUndefined();
  });

  it('shows the holders to a logged-out viewer', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    env.ctx.userId = undefined;
    const body = initResponseSchema.parse(await (await env.app.request('/api/init')).json());
    expect(body.awards.map((a) => [a.kind, a.isYou])).toEqual([
      ['cheapest', false],
      ['fastest', false],
      ['fewest', false],
    ]);
  });

  it('keeps init working with storageUnavailable when the Award read fails', async () => {
    const env = setup();
    await env.play(A, REF, at(9));
    env.redis.failWhen((call) => (call.method === 'zRange' ? new Error('redis down') : undefined));
    const response = await env.app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ awards: [], storageUnavailable: true, hasSuccess: true });
    expect(env.errors).toContain('init: Award holders read failed');
  });

  it('labels holders by their current Display_Name_Opt_In (Req 18.7, 18.8)', async () => {
    const env = setup();
    await env.play(B, SMALL, at(9), 'Swift Tub');
    const labels = async () => {
      const response = await env.app.request('/api/init');
      const body = initResponseSchema.parse(await response.json());
      return body.awards.map((a) => a.label);
    };
    const setShow = async (showUsername: boolean) => {
      const response = await env.app.request('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ showUsername }),
      });
      expect(response.status).toBe(200);
    };

    env.ctx.userId = A;
    expect(await labels()).toEqual([anonymousLabel(B), anonymousLabel(B), anonymousLabel(B)]);

    env.ctx.userId = B;
    env.ctx.username = 'bob_rafts';
    await setShow(true);
    env.ctx.userId = A;
    env.ctx.username = undefined;
    expect(await labels()).toEqual(['bob_rafts', 'bob_rafts', 'bob_rafts']);

    env.ctx.userId = B;
    await setShow(false);
    env.ctx.userId = A;
    expect(await labels()).toEqual([anonymousLabel(B), anonymousLabel(B), anonymousLabel(B)]);
  });
});
