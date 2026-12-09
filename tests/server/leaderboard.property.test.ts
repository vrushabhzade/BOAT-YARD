import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { parseStoredBest } from '../../src/server/services/best';
import {
  boatNameOf,
  loadOwnRank,
  readLeaderboard,
} from '../../src/server/services/leaderboard';
import type { BestResult } from '../../src/shared/api';
import { anonymousLabel } from '../../src/shared/rules/publicLabel';
import { requireLevel } from '../../src/shared/levels';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import {
  decodeLeaderboardScore,
  encodeLeaderboardScore,
} from '../../src/shared/rules/score';
import {
  rankOf,
  selectPublic,
  type PublicEntry,
} from '../../src/shared/rules/select';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import { resolveWorld } from '../../src/shared/sim/world';
import { FakeRedis } from '../fakes/fakeRedis';

// Feature: boat-yard, Property 23: Public listing selection
//
// Service half: readLeaderboard and loadOwnRank read only a bounded slice of
// `day:{day}:lb` (the first limit + |removed| members, the members tied with
// the last of them, and the members tied with the viewer). For any day zset
// of 0..30 players with frequent equal scores, any removal hash (including
// ids that have no entry) and any viewer, the rows they return equal
// selectPublic over the whole zset, and the own rank equals rankOf over it.
//
// **Validates: Requirements 13.3, 13.4, 13.6, 15.2, 15.3, 18.4, 24.2**

const DAY = '2026-01-05';
const POST = 't3_prop23';
const LB = keys.dayLeaderboard(DAY);
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);
const DESIGN = LEVEL.referenceSolutions.default;
const SUMMARY = summarize(simulate(DESIGN, resolveWorld(LEVEL, CONFIG)));

const idOf = (n: number) => `t2_q${n}`;
const arbId = fc.integer({ min: 0, max: 40 }).map(idOf);

/** Valid encoded scores over a narrow range so ties are frequent. */
const arbScore = fc
  .record({
    delivered: fc.integer({ min: 0, max: 2 }),
    saved: fc.integer({ min: 0, max: 2 }),
    secondsIntoDay: fc.constantFrom(0, 7, 86_399),
  })
  .map(({ delivered, saved, secondsIntoDay }) =>
    encodeLeaderboardScore(delivered, saved, secondsIntoDay)
  );

type Player = {
  userId: string;
  score: number;
  boatName: string | undefined;
  hasBest: boolean;
};

type Case = {
  players: Player[];
  removed: string[];
  viewer: string | undefined;
  limit: 3 | 10;
};

const arbPlayers: fc.Arbitrary<Player[]> = fc
  .uniqueArray(
    fc.record({
      n: fc.integer({ min: 0, max: 40 }),
      score: arbScore,
      hasBest: fc.boolean(),
      boatName: fc.option(fc.stringMatching(/^[A-Z][a-z]{2,10}$/), {
        nil: undefined,
      }),
    }),
    { selector: (p) => p.n, maxLength: 30 }
  )
  .map((rows) => rows.map(({ n, ...rest }) => ({ userId: idOf(n), ...rest })));

const arbCase: fc.Arbitrary<Case> = arbPlayers.chain((players) => {
  const present = players.map((p) => p.userId);
  const arbMaybePresent =
    present.length > 0
      ? fc.oneof(
          { weight: 3, arbitrary: fc.constantFrom(...present) },
          { weight: 1, arbitrary: arbId }
        )
      : arbId;
  return fc.record({
    players: fc.constant(players),
    removed: fc.uniqueArray(arbMaybePresent, { maxLength: 15 }),
    viewer: fc.option(arbMaybePresent, { nil: undefined, freq: 6 }),
    limit: fc.constantFrom<3 | 10>(3, 10),
  });
});

function bestFor(player: Player): BestResult {
  return {
    design: DESIGN,
    summary: SUMMARY,
    ...(player.boatName === undefined ? {} : { name: player.boatName }),
    submittedAt: Date.UTC(2026, 0, 5, 9, 0, 0),
    onDay: true,
  };
}

async function seed(c: Case): Promise<FakeRedis> {
  const redis = new FakeRedis();
  if (c.players.length > 0) {
    await redis.zAdd(
      LB,
      ...c.players.map((p) => ({ member: p.userId, score: p.score }))
    );
  }
  const bests = c.players.filter((p) => p.hasBest);
  if (bests.length > 0) {
    await redis.hSet(
      keys.postBest(POST),
      Object.fromEntries(
        bests.map((p) => [p.userId, JSON.stringify(bestFor(p))])
      )
    );
  }
  if (c.removed.length > 0) {
    await redis.hSet(
      keys.postRemoved(POST),
      Object.fromEntries(c.removed.map((id) => [id, '1']))
    );
  }
  return redis;
}

describe('Property 23: Public listing selection (Daily_Leaderboard service)', () => {
  it('readLeaderboard and loadOwnRank agree with selectPublic and rankOf over the whole zset', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const redis = await seed(c);
        const errors: string[] = [];
        const log: Logger = {
          info: () => {},
          warn: () => {},
          error: (message) => errors.push(message),
        };
        const removed = new Set(c.removed);
        const all: PublicEntry[] = c.players.map((p) => ({
          userId: p.userId,
          score: p.score,
          success: true,
        }));
        const byId = new Map(c.players.map((p) => [p.userId, p]));

        const body = await readLeaderboard(
          { redis, log },
          POST,
          DAY,
          c.viewer,
          c.limit
        );

        const expectedRows = selectPublic(all, { removed, limit: c.limit });
        expect(body.puzzleDay).toBe(DAY);
        expect(body.entries).toEqual(
          expectedRows.map((row, i) => {
            const player = byId.get(row.userId);
            const record =
              player?.hasBest === true
                ? parseStoredBest(
                    JSON.stringify(bestFor(player)),
                    { postId: POST, userId: row.userId },
                    log
                  )
                : undefined;
            const { delivered, saved } = decodeLeaderboardScore(row.score);
            return {
              rank: i + 1,
              label: anonymousLabel(row.userId),
              boatName: boatNameOf(record),
              delivered,
              moneySaved: saved,
              isYou: row.userId === c.viewer,
            };
          })
        );

        const expectedRank =
          c.viewer === undefined ? null : rankOf(all, c.viewer, removed);
        expect(body.you?.rank ?? null).toBe(expectedRank);
        if (c.viewer !== undefined) {
          const own = await loadOwnRank(redis, DAY, c.viewer, removed);
          expect(own?.rank ?? null).toBe(expectedRank);
          if (own !== null) expect(own.score).toBe(byId.get(c.viewer)?.score);
        }
        expect(errors).toEqual([]);
      }),
      { numRuns: 200 }
    );
  }, 120_000);
});
