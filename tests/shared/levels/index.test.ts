import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  getLevel,
  isLevelId,
  LEVEL_HASHES,
  LEVELS,
  levelHash,
  requireLevel,
} from '../../../src/shared/levels/index';
import { partCost } from '../../../src/shared/rules/score';
import type { LevelId } from '../../../src/shared/sim/types';

const ALL_IDS: LevelId[] = [1, 2, 3, 4, 5, 6, 7];

describe('shipped Levels', () => {
  it('include Level 1, Calm Creek, with two bunnies and difficulty 1', () => {
    const level = requireLevel(1);
    expect(level.title).toBe('Calm Creek');
    expect(level.difficulty).toBe(1);
    expect(level.roster.map((r) => r.kind)).toEqual(['bunny', 'bunny']);
    expect(level.lowBudget).toBeLessThanOrEqual(level.budget);
  });

  it('are ordered by id and looked up by id', () => {
    expect(LEVELS.map((l) => l.id)).toEqual([...LEVELS.map((l) => l.id)].sort((a, b) => a - b));
    for (const id of ALL_IDS) {
      const level = getLevel(id);
      if (level !== undefined) expect(level.id).toBe(id);
      expect(LEVEL_HASHES[id]).toBe(level === undefined ? undefined : levelHash(level));
    }
  });

  it('ship all 7 Levels with the planned titles and rosters (Req 10.1)', () => {
    expect(LEVELS).toHaveLength(7);
    for (const id of ALL_IDS) {
      expect(getLevel(id)).toBeDefined();
      expect(requireLevel(id).id).toBe(id);
      expect(LEVEL_HASHES[id]).toMatch(new RegExp(`^L${id}-`));
    }
    const plan = LEVELS.map((l) => [l.title, l.roster.map((r) => r.kind).sort()]);
    expect(plan).toEqual([
      ['Calm Creek', ['bunny', 'bunny']],
      ['Duck Pond', ['bunny', 'duck', 'duck', 'duck']],
      ['Kitty Crossing', ['bunny', 'cat', 'duck']],
      ['Elephant Ferry', ['bunny', 'bunny', 'elephant']],
      ['Breezy Bend', ['cat', 'elephant', 'frog']],
      ['Rocky Run', ['cat', 'duck', 'duck', 'elephant']],
      ['Grand Delta', ['bunny', 'cat', 'duck', 'duck', 'elephant']],
    ]);
  });

  it('get harder: tilt limits and budget headroom shrink, rivers lengthen', () => {
    for (let i = 1; i < LEVELS.length; i++) {
      const prev = LEVELS[i - 1];
      const cur = LEVELS[i];
      if (prev === undefined || cur === undefined) throw new Error('missing Level');
      expect(cur.tiltLimit).toBeLessThan(prev.tiltLimit);
      expect(cur.riverLength).toBeGreaterThanOrEqual(prev.riverLength);
      expect(cur.lowBudget - partCost(cur.referenceSolutions.low_budget ?? cur.referenceSolutions.default))
        .toBeLessThan(
          prev.lowBudget -
            partCost(prev.referenceSolutions.low_budget ?? prev.referenceSolutions.default),
        );
    }
  });


  it('isLevelId accepts exactly 1..7', () => {
    expect([0, 1, 4, 7, 8, 1.5, -1].map(isLevelId)).toEqual([
      false, true, true, true, false, false, false,
    ]);
  });
});

describe('levelHash', () => {
  const level = requireLevel(1);

  it('pins Level 1 so an edit to the shipped file is noticed', () => {
    // Shipped Level files are never edited (old posts keep their rules).
    // If this fails, add a new Level instead of editing level-1.json.
    expect(levelHash(level)).toBe('L1-34148143');
  });

  it('ignores object key order', () => {
    const reordered: unknown = Object.fromEntries(Object.entries(level).reverse());
    expect(canonicalJson(reordered)).toBe(canonicalJson(level));
  });

  it('changes when any field changes', () => {
    expect(levelHash({ ...level, budget: level.budget + 1 })).not.toBe(levelHash(level));
    expect(
      levelHash({ ...level, waves: { ...level.waves, amp: level.waves.amp + 1 } }),
    ).not.toBe(levelHash(level));
  });

  it('canonicalJson sorts keys at every depth and keeps array order', () => {
    expect(canonicalJson({ b: [2, { d: 1, c: 0 }], a: 'x', u: undefined })).toBe(
      '{"a":"x","b":[2,{"c":0,"d":1}]}',
    );
  });
});
