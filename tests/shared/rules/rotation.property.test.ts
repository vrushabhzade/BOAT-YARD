// Feature: boat-yard, Property 18: Puzzle day and rotation coverage
// Rotation part. The date part (puzzleDayOf, isoWeekKey) is in the dates
// property tests.
//
// **Validates: Requirements 7.1, 11.8, 11.9**

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parsePuzzleConfig } from '../../../src/shared/api';
import { LEVEL_HASHES, LEVELS, levelHash } from '../../../src/shared/levels';
import { addDays, isoWeekNumber, weekdayIndex } from '../../../src/shared/rules/dates';
import {
  checkerCombos,
  resolvePuzzle,
  TWISTS,
  type LevelLookup,
} from '../../../src/shared/rules/rotation';
import type { Level, PuzzleConfig } from '../../../src/shared/sim/types';
import { arbDay } from '../../gen/arbDay';
import { arbLevel } from '../../gen/arbLevel';
import { LEVEL_IDS, lookupFrom, SEVEN_LEVELS } from '../../fixtures/sevenLevels';

const RUNS = { numRuns: 100 };

/** Seven schema-valid arbitrary Levels with ids forced to 1..7 and random bonus lists. */
const arbArbitrarySeven: fc.Arbitrary<Level[]> = fc
  .array(arbLevel(), { minLength: LEVEL_IDS.length, maxLength: LEVEL_IDS.length })
  .map((levels) => levels.map((level, i) => ({ ...level, id: i + 1 })));

/** Either the fixed fixture Levels or seven arbitrary Levels. */
const arbSevenLevels: fc.Arbitrary<readonly Level[]> = fc.oneof(
  fc.constant(SEVEN_LEVELS),
  arbArbitrarySeven,
);

function requireFrom(lookup: LevelLookup, cfg: PuzzleConfig): Level {
  const level = lookup(cfg.levelId);
  if (level === undefined) {
    throw new Error(`Lookup has no Level ${cfg.levelId}`);
  }
  return level;
}

/** Shared checks: one twist from the rotation and a combo the Level_Checker covers. */
function expectCoveredCombo(cfg: PuzzleConfig, level: Level, day: string): void {
  expect(cfg.puzzleDay).toBe(day);
  expect(typeof cfg.twist).toBe('string');
  expect(TWISTS).toContain(cfg.twist);
  expect(cfg.twist).toBe(TWISTS[(isoWeekNumber(day) + weekdayIndex(day)) % TWISTS.length]);
  expect(level.bonuses).toContain(cfg.bonus);
  expect(checkerCombos(level)).toContainEqual({
    twist: cfg.twist,
    bonus: cfg.bonus,
    budget: cfg.budget,
  });
  expect(cfg.budget).toBe(cfg.twist === 'low_budget' ? level.lowBudget : level.budget);
  expect(parsePuzzleConfig(cfg)).toStrictEqual({ ok: true, config: cfg });
}

describe('Property 18 (rotation): resolvePuzzle with seven Levels', () => {
  it('assigns Level weekdayIndex + 1 and a (twist, bonus, budget) in checkerCombos', () => {
    fc.assert(
      fc.property(arbSevenLevels, arbDay(), (levels, day) => {
        const lookup = lookupFrom(levels);
        const cfg = resolvePuzzle(day, lookup);
        expect(cfg.levelId).toBe(weekdayIndex(day) + 1);
        const level = requireFrom(lookup, cfg);
        expect(cfg.levelHash).toBe(levelHash(level));
        expectCoveredCombo(cfg, level, day);
      }),
      RUNS,
    );
  });

  it('shows every Level exactly once in any Monday-to-Sunday week', () => {
    const lookup = lookupFrom(SEVEN_LEVELS);
    fc.assert(
      fc.property(arbDay(), (anyDay) => {
        const monday = addDays(anyDay, -weekdayIndex(anyDay));
        const ids = LEVEL_IDS.map((_, i) => resolvePuzzle(addDays(monday, i), lookup).levelId);
        expect(ids).toStrictEqual([...LEVEL_IDS]);
      }),
      RUNS,
    );
  });
});

describe('Property 18 (rotation): resolvePuzzle with the shipped Levels', () => {
  it('assigns the shipped Level weekdayIndex + 1 with a covered combo', () => {
    fc.assert(
      fc.property(arbDay(), (day) => {
        const cfg = resolvePuzzle(day);
        expect(cfg.levelId).toBe(weekdayIndex(day) + 1);
        const level = requireFrom((id) => LEVELS.find((l) => l.id === id), cfg);
        expect(cfg.levelHash).toBe(LEVEL_HASHES[cfg.levelId]);
        expectCoveredCombo(cfg, level, day);
      }),
      RUNS,
    );
  });
});
