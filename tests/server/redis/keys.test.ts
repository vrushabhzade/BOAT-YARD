import { describe, expect, it } from 'vitest';
import {
  isKeyId,
  keys,
  modQueueMember,
  parseModQueueMember,
} from '../../../src/server/redis/keys';

// Redis key builders (design "Redis keys" table) and their input checks.

describe('keys', () => {
  it('builds every key in the design table', () => {
    expect(keys.dayPost('2026-01-05')).toBe('day:2026-01-05:post');
    expect(keys.postConfig('t3_abc')).toBe('post:t3_abc:config');
    expect(keys.postBest('t3_abc')).toBe('post:t3_abc:best');
    expect(keys.postWins('t3_abc')).toBe('post:t3_abc:wins');
    expect(keys.dayLeaderboard('2026-01-05')).toBe('day:2026-01-05:lb');
    expect(keys.dayAward('2026-01-05', 'cheapest')).toBe('day:2026-01-05:award:cheapest');
    expect(keys.dayAward('2026-01-05', 'fastest')).toBe('day:2026-01-05:award:fastest');
    expect(keys.dayAward('2026-01-05', 'fewest')).toBe('day:2026-01-05:award:fewest');
    expect(keys.player('t2_u1')).toBe('player:t2_u1');
    expect(keys.postRemoved('t3_abc')).toBe('post:t3_abc:removed');
    expect(keys.report('t3_abc', 't2_u1')).toBe('report:t3_abc:t2_u1');
    expect(keys.modqueue()).toBe('modqueue');
    expect(keys.postThread('t3_abc')).toBe('post:t3_abc:thread');
    expect(keys.rateLimit('t2_u1', 29_467_200)).toBe('rl:t2_u1:29467200');
    expect(keys.weekVoyage('2026-W02')).toBe('week:2026-W02:voyage');
    expect(keys.dayVoyageContrib('2026-01-05')).toBe('day:2026-01-05:voyageContrib');
    expect(keys.dayVote('2026-01-05')).toBe('day:2026-01-05:vote');
    expect(keys.dayVoteCounts('2026-01-05')).toBe('day:2026-01-05:voteCounts');
    expect(modQueueMember('t3_abc', 't2_u1')).toBe('t3_abc:t2_u1');
    expect(keys.postEntries('t3_abc')).toBe('post:t3_abc:entries');
    expect(keys.postEntryIds('t3_abc')).toBe('post:t3_abc:entryIds');
    expect(keys.reportRateLimit('t2_u1', 29_467_200)).toBe('rlr:t2_u1:29467200');
  });

  it('parses modqueue members back into post and user', () => {
    expect(parseModQueueMember(modQueueMember('t3_abc', 't2_u1'))).toEqual({
      postId: 't3_abc',
      userId: 't2_u1',
    });
    for (const bad of ['t3_abc', 't3_a:t2_b:c', ':t2_b', 't3_a:', 't3_a:t2 b']) {
      expect(parseModQueueMember(bad)).toBeUndefined();
    }
  });

  it.each(['', 't3_a:b', 't2_x*', 'post id', 'a'.repeat(65), 't3_é'])(
    'rejects the id %j',
    (bad) => {
      expect(isKeyId(bad)).toBe(false);
      expect(() => keys.postConfig(bad)).toThrow(RangeError);
      expect(() => keys.player(bad)).toThrow(RangeError);
      expect(() => keys.report('t3_ok', bad)).toThrow(RangeError);
      expect(() => modQueueMember(bad, 't2_ok')).toThrow(RangeError);
    }
  );

  it.each(['2026-1-05', '2026-02-30', '2026-01-05:x', '', '*'])(
    'rejects the Puzzle_Day %j',
    (bad) => {
      expect(() => keys.dayPost(bad)).toThrow(RangeError);
      expect(() => keys.dayLeaderboard(bad)).toThrow(RangeError);
      expect(() => keys.dayAward(bad, 'fastest')).toThrow(RangeError);
    }
  );

  it('rejects bad minutes and ISO weeks', () => {
    expect(() => keys.rateLimit('t2_u1', -1)).toThrow(RangeError);
    expect(() => keys.rateLimit('t2_u1', 1.5)).toThrow(RangeError);
    expect(() => keys.weekVoyage('2026-2')).toThrow(RangeError);
    expect(() => keys.weekVoyage('2026-W02:x')).toThrow(RangeError);
  });
});
