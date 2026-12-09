import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { encodeLeaderboardScore } from '../../../src/shared/rules/score';
import {
  rankOf,
  selectPublic,
  type PublicEntry,
} from '../../../src/shared/rules/select';

// Feature: boat-yard, Property 23: Public listing selection
//
// For any set of entries with outcomes, a removed set, a requesting user and a
// limit in {3, 10}, `selectPublic` returns at most `limit` entries. The result
// contains only Success entries, never a removed entry and never the excluded
// user, is ordered by leaderboard score descending, and is a prefix of the
// full filtered ranking.
//
// The full filtered ranking is computed here by a reference model, written
// independently of rules/select.ts: keep Successes that are not removed, sort
// by score descending and then userId ascending (code-unit order).
//
// **Validates: Requirements 13.3, 13.4, 13.6, 15.2, 15.3, 18.4, 24.2**

type Row = PublicEntry & { tag: number };

/** Ids from a small pool so removed and excluded ids often hit entries. */
const idOf = (n: number) => `t2_u${n}`;
const arbId = fc.integer({ min: 0, max: 40 }).map(idOf);

/** Valid encoded scores over a narrow range so equal scores are frequent. */
const arbScore = fc
  .record({
    delivered: fc.integer({ min: 0, max: 3 }),
    saved: fc.integer({ min: 0, max: 3 }),
    secondsIntoDay: fc.constantFrom(0, 1, 3_600, 86_399),
  })
  .map(({ delivered, saved, secondsIntoDay }) =>
    encodeLeaderboardScore(delivered, saved, secondsIntoDay)
  );

const arbEntries: fc.Arbitrary<Row[]> = fc
  .uniqueArray(
    fc.record({
      n: fc.integer({ min: 0, max: 40 }),
      score: arbScore,
      success: fc.boolean(),
    }),
    { selector: (e) => e.n, maxLength: 30 }
  )
  .map((rows) =>
    rows.map(({ n, score, success }, tag) => ({
      userId: idOf(n),
      score,
      success,
      tag,
    }))
  );

type Case = {
  entries: Row[];
  removed: Set<string>;
  excludeUser: string | undefined;
  limit: 3 | 10;
};

const arbCase: fc.Arbitrary<Case> = arbEntries.chain((entries) => {
  const present = entries.map((e) => e.userId);
  // Ids drawn from the entries when there are any, plus arbitrary pool ids
  // that may not be in the entries at all.
  const arbMaybePresent =
    present.length > 0 ? fc.oneof(fc.constantFrom(...present), arbId) : arbId;
  return fc.record({
    entries: fc.constant(entries),
    removed: fc
      .uniqueArray(arbMaybePresent, { maxLength: 12 })
      .map((ids) => new Set(ids)),
    excludeUser: fc.option(arbMaybePresent, { nil: undefined }),
    limit: fc.constantFrom<3 | 10>(3, 10),
  });
});

function referenceRanking(
  entries: readonly Row[],
  removed: ReadonlySet<string>
): Row[] {
  const kept: Row[] = [];
  for (const e of entries) {
    if (e.success && !removed.has(e.userId)) kept.push(e);
  }
  return kept.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.userId < b.userId) return -1;
    return a.userId > b.userId ? 1 : 0;
  });
}

describe('Property 23: Public listing selection', () => {
  it('selectPublic returns the first `limit` entries of the filtered ranking', () => {
    fc.assert(
      fc.property(arbCase, ({ entries, removed, excludeUser, limit }) => {
        const snapshot = structuredClone(entries);
        const result = selectPublic(entries, {
          removed,
          limit,
          ...(excludeUser === undefined ? {} : { excludeUser }),
        });

        expect(result.length).toBeLessThanOrEqual(limit);
        for (const e of result) {
          expect(e.success).toBe(true);
          expect(removed.has(e.userId)).toBe(false);
          expect(e.userId).not.toBe(excludeUser);
        }
        for (let i = 1; i < result.length; i++) {
          const prev = result[i - 1];
          const cur = result[i];
          if (prev === undefined || cur === undefined) continue;
          expect(prev.score).toBeGreaterThanOrEqual(cur.score);
          if (prev.score === cur.score)
            expect(prev.userId < cur.userId).toBe(true);
        }

        const full = referenceRanking(entries, removed).filter(
          (e) => e.userId !== excludeUser
        );
        // Same objects, carried through unchanged, as a prefix of the full ranking.
        expect(result).toEqual(full.slice(0, limit));
        expect(result.map((e) => e.tag)).toEqual(
          full.slice(0, limit).map((e) => e.tag)
        );
        expect(entries).toEqual(snapshot);
      }),
      { numRuns: 300 }
    );
  });

  it('rankOf is the 1-based position in the filtered ranking, or null when not listable', () => {
    fc.assert(
      fc.property(arbCase, arbId, ({ entries, removed }, extraId) => {
        const ranking = referenceRanking(entries, removed);
        const ids = [
          ...new Set([...entries.map((e) => e.userId), ...removed, extraId]),
        ];
        for (const userId of ids) {
          const index = ranking.findIndex((e) => e.userId === userId);
          expect(rankOf(entries, userId, removed)).toBe(
            index < 0 ? null : index + 1
          );
        }
      }),
      { numRuns: 200 }
    );
  });
});
