// Feature: boat-yard, Property 22: Award reducer
//
// **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.5, 14.7**
//
// offerAwards is driven directly with synthetic verified submissions instead
// of real voyages: award values and submission seconds come from small
// ranges so ties are common, and Failures and late runs are mixed in.
//
// Reference model, per Award kind:
// - only on-day Successes qualify;
// - each player keeps the minimum (value, secondsIntoDay) over their
//   qualifying submissions (strictly lower replaces, so an equal key keeps
//   the earlier one, which is indistinguishable here);
// - the holder is the argmin over non-removed players of
//   (value, secondsIntoDay, userId). The last tie-break mirrors Redis, which
//   orders equal scores by member in byte order. The userIds below are
//   ASCII, so JavaScript `<` on strings is the same order.

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import {
  AWARD_TX_ATTEMPTS,
  awardHolders,
  offerAwards,
  type AwardOffer,
} from '../../src/server/services/awards';
import type { AwardKind, BestResult } from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { AWARD_KINDS, awardValue } from '../../src/shared/rules/awards';
import { addDays, dayNumber } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import type { PuzzleConfig, RunSummary } from '../../src/shared/sim/types';
import { FakeRedis, runInterleaved } from '../fakes/fakeRedis';
import { arbFailureSummary } from '../gen/arbRunSummary';

const DAY = '2026-01-05';
const POST = 't3_award_prop';
const CONFIG: PuzzleConfig = resolvePuzzle(DAY);
const DESIGN = requireLevel(1).referenceSolutions.default;
const DAY_START_MS = dayNumber(DAY) * 86_400_000;
const NEXT_DAY_START_MS = dayNumber(addDays(DAY, 1)) * 86_400_000;

/** ASCII userIds, including prefixes of each other to exercise member order. */
const USERS = ['t2_a', 't2_ab', 't2_b', 't2_c', 't2_z9', 't2_Z'] as const;

const quietLog: Logger = { info: () => {}, warn: () => {}, error: () => {} };

type Submission = {
  userId: string;
  summary: RunSummary;
  seconds: number;
  onDay: boolean;
};

/** A Success whose Award values come from small ranges, so ties are common. */
const arbSmallSuccess: fc.Arbitrary<RunSummary> = fc
  .record({
    cost: fc.integer({ min: 0, max: 4 }),
    endTick: fc.integer({ min: 0, max: 4 }),
    partCount: fc.integer({ min: 1, max: 4 }),
    delivered: fc.integer({ min: 1, max: 3 }),
    moneySaved: fc.integer({ min: 0, max: 10 }),
    bonusAchieved: fc.boolean(),
  })
  .map((fields): RunSummary => ({ outcome: 'success', ...fields }));

const arbSubmission: fc.Arbitrary<Submission> = fc.record({
  userId: fc.constantFrom(...USERS),
  summary: fc.oneof(
    { weight: 4, arbitrary: arbSmallSuccess },
    { weight: 1, arbitrary: arbFailureSummary }
  ),
  // Seconds are made non-decreasing below; small steps force equal times.
  seconds: fc.integer({ min: 0, max: 2 }),
  onDay: fc.oneof({ weight: 5, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
});

/** Submissions in chronological order: seconds are a running sum of the steps. */
function arbSubmissions(maxLength: number): fc.Arbitrary<Submission[]> {
  return fc.array(arbSubmission, { minLength: 0, maxLength }).map((subs) => {
    let seconds = 0;
    return subs.map((sub) => {
      seconds += sub.seconds;
      return { ...sub, seconds };
    });
  });
}

const arbRemoved: fc.Arbitrary<string[]> = fc.subarray([...USERS]);

function toOffer(sub: Submission): AwardOffer {
  // A late run is submitted after its Puzzle_Day ended.
  const base = sub.onDay ? DAY_START_MS : NEXT_DAY_START_MS;
  const record: BestResult = {
    design: DESIGN,
    summary: sub.summary,
    submittedAt: base + sub.seconds * 1000,
    onDay: sub.onDay,
  };
  return { userId: sub.userId, config: CONFIG, record, onDay: sub.onDay };
}

type ModelEntry = { userId: string; value: number; seconds: number };

function lessThan(a: ModelEntry, b: ModelEntry): boolean {
  if (a.value !== b.value) return a.value < b.value;
  if (a.seconds !== b.seconds) return a.seconds < b.seconds;
  return a.userId < b.userId;
}

/** Each player's minimum (value, seconds) for one Award over qualifying submissions. */
function modelEntries(kind: AwardKind, subs: readonly Submission[]): ModelEntry[] {
  const best = new Map<string, ModelEntry>();
  for (const sub of subs) {
    if (!sub.onDay || sub.summary.outcome !== 'success') continue;
    const candidate = { userId: sub.userId, value: awardValue(kind, sub.summary), seconds: sub.seconds };
    const stored = best.get(sub.userId);
    if (stored === undefined || lessThan(candidate, stored)) best.set(sub.userId, candidate);
  }
  return [...best.values()];
}

/** Expected holder (userId, value) per Award, skipping removed players. */
function modelHolders(
  subs: readonly Submission[],
  removed: ReadonlySet<string>
): Partial<Record<AwardKind, [string, number]>> {
  const out: Partial<Record<AwardKind, [string, number]>> = {};
  for (const kind of AWARD_KINDS) {
    let holder: ModelEntry | undefined;
    for (const entry of modelEntries(kind, subs)) {
      if (removed.has(entry.userId)) continue;
      if (holder === undefined || lessThan(entry, holder)) holder = entry;
    }
    if (holder !== undefined) out[kind] = [holder.userId, holder.value];
  }
  return out;
}

async function actualHolders(redis: FakeRedis): Promise<Partial<Record<AwardKind, [string, number]>>> {
  const out: Partial<Record<AwardKind, [string, number]>> = {};
  for (const h of await awardHolders({ redis, log: quietLog }, DAY, POST)) {
    out[h.kind] = [h.userId, h.value];
  }
  return out;
}

/**
 * Checks the holders for the initial removed set, then repeatedly removes a
 * current holder (rotating through the kinds) and checks again, until no
 * Award has a holder.
 */
async function checkHoldersWithRemovals(
  redis: FakeRedis,
  subs: readonly Submission[],
  initiallyRemoved: readonly string[]
): Promise<void> {
  const removed = new Set(initiallyRemoved);
  if (removed.size > 0) {
    await redis.hSet(keys.postRemoved(POST), Object.fromEntries([...removed].map((u) => [u, '1'])));
  }
  for (let step = 0; ; step++) {
    const expected = modelHolders(subs, removed);
    expect(await actualHolders(redis)).toEqual(expected);
    const held = AWARD_KINDS.map((kind) => expected[kind]).filter((h) => h !== undefined);
    const next = held[step % Math.max(held.length, 1)];
    if (next === undefined) break;
    removed.add(next[0]);
    await redis.hSet(keys.postRemoved(POST), { [next[0]]: '1' });
  }
}

describe('Property 22: Award reducer', () => {
  it('holders equal the argmin over non-removed on-day Successes, also after removals', async () => {
    await fc.assert(
      fc.asyncProperty(arbSubmissions(12), arbRemoved, async (subs, removed) => {
        const redis = new FakeRedis();
        for (const sub of subs) await offerAwards({ redis, log: quietLog }, toOffer(sub));
        // Failures and late runs never create an Award entry.
        if (modelEntries('cheapest', subs).length === 0) {
          expect(redis.keys().filter((k) => k.includes(':award:'))).toEqual([]);
        }
        await checkHoldersWithRemovals(redis, subs, removed);
      }),
      { numRuns: 200 }
    );
  });

  // Every concurrent offer must succeed. On one Award zset, an attempt only
  // fails when another offer commits a write to it in between, and each
  // offer writes each zset at most once. With at most AWARD_TX_ATTEMPTS
  // concurrent offers, an offer loses at most AWARD_TX_ATTEMPTS − 1 times
  // and its last attempt commits. Larger bursts may run out of attempts,
  // which the design maps to 503 (Error Handling: transaction contention).
  it('gives the same holders when the offers run concurrently', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbSubmissions(AWARD_TX_ATTEMPTS),
        arbRemoved,
        fc.integer({ min: 0, max: 0xffff_ffff }),
        async (subs, removed, seed) => {
          const redis = new FakeRedis();
          const { results } = await runInterleaved(
            redis,
            subs.map((sub) => (client: FakeRedis) => offerAwards({ redis: client, log: quietLog }, toOffer(sub))),
            { seed }
          );
          for (const result of results) expect(result.status).toBe('fulfilled');
          await checkHoldersWithRemovals(redis, subs, removed);
        }
      ),
      { numRuns: 100 }
    );
  });
});
