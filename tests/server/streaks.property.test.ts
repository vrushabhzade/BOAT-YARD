import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger, ServerDeps } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { applySuccess } from '../../src/server/services/streaks';
import { handleSubmit } from '../../src/server/services/submit';
import { requireLevel } from '../../src/shared/levels';
import { addDays, dayNumber } from '../../src/shared/rules/dates';
import { configFor, resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import { resolveWorld } from '../../src/shared/sim/world';
import {
  FakeRedis,
  runInterleaved,
  type ExecConflictMode,
} from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';
import { arbDay } from '../gen/arbDay';

// Feature: boat-yard, Property 21: Streak update is at most once per day under concurrency
//
// For any number of concurrent on-day Success submissions from 1 to 5 by one
// player on one Puzzle_Day, run under any interleaving on the fake Redis, the
// stored Streak increases by at most 1 compared with its value before that
// day. The tests check the stronger statement that the stored profile equals
// the result of a single Success (reference model below) and that every other
// profile field is kept.
//
// Rejections: none are expected, and the tests require every call to
// succeed. Per player and day at most one Streak transaction commits (after
// it, every retry reads lastSuccessDay === day and skips), so each caller
// conflicts at most once and needs at most 2 of its STREAK_TX_ATTEMPTS (5)
// attempts. The same reasoning holds for the Best_Result transaction in
// level B: only the first identical result improves the best.
//
// **Validates: Requirements 12.8**

const USER = 't2_prop21';
const LEVEL = requireLevel(1);
/** Level 1 with the twist and bonus of Monday 2026-01-05, which its Reference_Solution beats. */
const BASE = resolvePuzzle('2026-01-05');
const WINNING = LEVEL.referenceSolutions.default;
const MAX_STEPS = 2_000;

/** The profile fields this test controls; `note` stands for unknown fields. */
type StoredProfile = {
  streak: number;
  longest: number;
  lastSuccessDay?: string;
  showUsername: boolean;
  username?: string;
  note?: string;
};

type LastDay = 'yesterday' | 'same' | 'gap' | 'absent';

type ProfileSeed = {
  last: LastDay;
  gap: number;
  streak: number;
  extraLongest: number;
  showUsername: boolean;
  username: string | undefined;
  note: string | undefined;
};

const arbProfileSeed: fc.Arbitrary<ProfileSeed> = fc.record({
  last: fc.constantFrom<LastDay>('yesterday', 'same', 'gap', 'absent'),
  gap: fc.integer({ min: 2, max: 400 }),
  streak: fc.nat({ max: 1000 }),
  extraLongest: fc.nat({ max: 1000 }),
  showUsername: fc.boolean(),
  username: fc.option(fc.stringMatching(/^[a-z_]{3,12}$/), { nil: undefined }),
  note: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
});

/** Builds the stored profile for `day` from a seed (longest ≥ streak). */
function profileFor(seed: ProfileSeed, day: string): StoredProfile {
  const lastSuccessDay =
    seed.last === 'yesterday'
      ? addDays(day, -1)
      : seed.last === 'same'
        ? day
        : seed.last === 'gap'
          ? addDays(day, -seed.gap)
          : undefined;
  return {
    streak: seed.streak,
    longest: seed.streak + seed.extraLongest,
    ...(lastSuccessDay === undefined ? {} : { lastSuccessDay }),
    showUsername: seed.showUsername,
    ...(seed.username === undefined ? {} : { username: seed.username }),
    ...(seed.note === undefined ? {} : { note: seed.note }),
  };
}

type Case = {
  day: string;
  /** undefined: the player has no stored profile. */
  initial: StoredProfile | undefined;
  callCount: number;
  seed: number;
  conflict: ExecConflictMode;
};

const arbCase: fc.Arbitrary<Case> = fc
  .record({
    day: arbDay(),
    profile: fc.option(arbProfileSeed, { nil: undefined, freq: 5 }),
    callCount: fc.integer({ min: 1, max: 5 }),
    seed: fc.integer({ min: 0, max: 0x7fff_ffff }),
    conflict: fc.constantFrom<ExecConflictMode>('empty', 'null', 'throw'),
  })
  .map(({ day, profile, callCount, seed, conflict }) => ({
    day,
    initial: profile === undefined ? undefined : profileFor(profile, day),
    callCount,
    seed,
    conflict,
  }));

/**
 * Reference model: the profile after one on-day Success on `day`. A day that
 * is already counted changes nothing; a Success the day after the last one
 * extends the Streak; anything else restarts it at 1.
 */
function expectedAfterOneSuccess(initial: StoredProfile | undefined, day: string): StoredProfile {
  const before = initial ?? { streak: 0, longest: 0, showUsername: false };
  if (before.lastSuccessDay === day) return before;
  const continues =
    before.lastSuccessDay !== undefined &&
    dayNumber(before.lastSuccessDay) === dayNumber(day) - 1;
  const streak = continues ? before.streak + 1 : 1;
  return { ...before, streak, longest: Math.max(before.longest, streak), lastSuccessDay: day };
}

type Env = {
  redis: FakeRedis;
  errors: string[];
  log: Logger;
};

async function setup(c: Case): Promise<Env & { initialRaw: string | undefined }> {
  const redis = new FakeRedis({ execConflict: c.conflict });
  const errors: string[] = [];
  const log: Logger = {
    info: () => {},
    warn: () => {},
    error: (message) => errors.push(message),
  };
  const initialRaw = c.initial === undefined ? undefined : JSON.stringify(c.initial);
  if (initialRaw !== undefined) await redis.set(keys.player(USER), initialRaw);
  return { redis, errors, log, initialRaw };
}

async function storedProfile(redis: FakeRedis): Promise<unknown> {
  const raw = await redis.get(keys.player(USER));
  return raw === undefined ? undefined : JSON.parse(raw);
}

/** Checks the stored profile against the reference model and the property bound. */
async function checkStored(
  env: Env & { initialRaw: string | undefined },
  c: Case
): Promise<StoredProfile> {
  const expected = expectedAfterOneSuccess(c.initial, c.day);
  const raw = await env.redis.get(keys.player(USER));
  if (c.initial?.lastSuccessDay === c.day) {
    // Already counted: the profile text is not even rewritten.
    expect(raw).toBe(env.initialRaw);
  } else {
    expect(await storedProfile(env.redis)).toEqual(expected);
  }
  // Property 21 as stated: at most +1 over the value before the day.
  expect(expected.streak - (c.initial?.streak ?? 0)).toBeLessThanOrEqual(1);
  expect(env.errors).toEqual([]);
  return expected;
}

describe('Property 21: Streak update is at most once per day under concurrency', () => {
  it('applySuccess: concurrent on-day Successes give the single-Success profile', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const env = await setup(c);
        const tasks = Array.from({ length: c.callCount }, () => (client: FakeRedis) =>
          applySuccess({ redis: client, log: env.log }, USER, c.day, c.day)
        );
        const { results } = await runInterleaved(env.redis, tasks, { seed: c.seed }, {
          maxSteps: MAX_STEPS,
        });

        const expected = await checkStored(env, c);
        const view = { current: expected.streak, longest: expected.longest };
        for (const result of results) {
          expect(result).toEqual({ status: 'fulfilled', value: view });
        }
      }),
      { numRuns: 200 }
    );
  }, 120_000);

  it('handleSubmit: concurrent winning submissions on the Puzzle_Day raise the Streak at most once', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const env = await setup(c);
        const postId = `t3_p21${c.day.replaceAll('-', '')}`;
        const config = configFor(LEVEL, c.day, BASE.twist, BASE.bonus);
        await savePostConfig(env.redis, postId, config);
        const clientSummary = summarize(simulate(WINNING, resolveWorld(LEVEL, config)));
        expect(clientSummary.outcome).toBe('success');
        const body = JSON.stringify({ design: WINNING, clientSummary });
        const noon = dayNumber(c.day) * 86_400_000 + 12 * 3_600_000;

        const tasks = Array.from({ length: c.callCount }, () => (client: FakeRedis) => {
          const deps: ServerDeps = {
            redis: client,
            reddit: new FakeReddit(),
            context: () => ({ postId, userId: USER, subredditName: 'boat_yard_dev' }),
            now: () => noon,
            log: env.log,
            sleep: async () => {},
          };
          return handleSubmit(deps, body);
        });
        const { results } = await runInterleaved(env.redis, tasks, { seed: c.seed }, {
          maxSteps: MAX_STEPS,
        });

        const expected = await checkStored(env, c);
        const view = { current: expected.streak, longest: expected.longest };
        let improved = 0;
        for (const result of results) {
          expect(result.status).toBe('fulfilled');
          if (result.status !== 'fulfilled') continue;
          expect(result.value.status).toBe(200);
          if (result.value.status !== 200) continue;
          expect(result.value.body.streak).toEqual(view);
          if (result.value.body.improved) improved++;
        }
        // Identical results: exactly one submission stores the Best_Result.
        expect(improved).toBe(1);
      }),
      { numRuns: 100 }
    );
  }, 300_000);
});
