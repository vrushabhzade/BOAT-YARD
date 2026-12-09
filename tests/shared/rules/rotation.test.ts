import { describe, expect, it } from 'vitest';
import { parsePuzzleConfig } from '../../../src/shared/api';
import { LEVEL_HASHES, LEVELS, levelHash } from '../../../src/shared/levels';
import {
  budgetFor,
  checkerCombos,
  configFor,
  resolvePuzzle,
  TWISTS,
  type LevelLookup,
} from '../../../src/shared/rules/rotation';
import type { BonusType, LevelId, Twist } from '../../../src/shared/sim/types';
import {
  fixtureLevel,
  lookupFrom,
  SEVEN_LEVELS as FIXTURES,
} from '../../fixtures/sevenLevels';

// Req 7.1, 7.5, 11.8, 11.9: the daily rotation. The rotation part of
// Property 18 is a property test in rotation.property.test.ts.

type WeekCase = [day: string, levelId: LevelId, twist: Twist, bonus: BonusType, budget: number];

const allSeven = lookupFrom(FIXTURES);

describe('resolvePuzzle with seven Levels', () => {
  // 2026-01-01 is a Thursday, so ISO week 1 of 2026 is 2025-12-29 to
  // 2026-01-04 and 2026-01-05 to 2026-01-11 is ISO week 2.
  // twist = TWISTS[(2 + weekday) % 4]; bonus = bonuses[2 % length].
  it.each<WeekCase>([
    // day, level, twist, bonus, budget
    ['2026-01-05', 1, 'logs', 'full_house', 210], // Mon: (2+0)%4=2; 2%1=0
    ['2026-01-06', 2, 'low_budget', 'cake_dry', 120], // Tue: 3; 2%2=0; lowBudget
    ['2026-01-07', 3, 'wind', 'speedy', 230], // Wed: 4%4=0; 2%3=2
    ['2026-01-08', 4, 'rapids', 'speedy', 240], // Thu: 5%4=1; 2%2=0
    ['2026-01-09', 5, 'logs', 'cake_dry', 250], // Fri: 6%4=2; 2%1=0
    ['2026-01-10', 6, 'low_budget', 'full_house', 160], // Sat: 7%4=3; 2%2=0; lowBudget
    ['2026-01-11', 7, 'wind', 'cake_dry', 270], // Sun: 8%4=0; 2%3=2
  ])('%s → Level %i, %s, %s, budget %i', (day, levelId, twist, bonus, budget) => {
    const cfg = resolvePuzzle(day, allSeven);
    const level = fixtureLevel(levelId);
    expect(cfg).toStrictEqual({
      v: 1,
      puzzleDay: day,
      levelId,
      levelHash: levelHash(level),
      twist,
      bonus,
      budget,
    });
    expect(parsePuzzleConfig(cfg)).toStrictEqual({ ok: true, config: cfg });
    expect(checkerCombos(level)).toContainEqual({ twist, bonus, budget });
  });

  it('uses the ISO week across a year boundary', () => {
    // Mon 2025-12-29 is in ISO week 1 of 2026: (1+0)%4=1 → rapids; 1%1=0.
    expect(resolvePuzzle('2025-12-29', allSeven)).toMatchObject({
      levelId: 1,
      twist: 'rapids',
      bonus: 'full_house',
      budget: 210,
    });
    // Thu 2026-12-31 is in ISO week 53 (2026 starts on a Thursday):
    // (53+3)%4=0 → wind; Level 4 bonuses[53%2=1] = cake_dry.
    expect(resolvePuzzle('2026-12-31', allSeven)).toMatchObject({
      levelId: 4,
      twist: 'wind',
      bonus: 'cake_dry',
      budget: 240,
    });
  });

  it('falls back to the highest available Level below the intended one', () => {
    // Thu → intended Level 4; only Levels 1 and 3 are available.
    const partial = lookupFrom(FIXTURES.filter((l) => l.id === 1 || l.id === 3));
    expect(resolvePuzzle('2026-01-08', partial).levelId).toBe(3);
  });

  it('rejects a lookup that returns a different Level id', () => {
    const wrong: LevelLookup = () => fixtureLevel(1);
    expect(() => resolvePuzzle('2026-01-08', wrong)).toThrow(RangeError);
  });

  it('throws RangeError when no Level is available', () => {
    expect(() => resolvePuzzle('2026-01-05', () => undefined)).toThrow(RangeError);
  });

  it.each(['2026-02-30', '2026-1-05', '', 'today'])(
    'throws RangeError for the invalid day %j',
    (day) => {
      expect(() => resolvePuzzle(day, allSeven)).toThrow(RangeError);
    },
  );
});

describe('resolvePuzzle with the shipped Levels', () => {
  it('resolves every weekday to its own shipped Level, so the fallback never triggers', () => {
    expect(LEVELS.map((l) => l.id)).toStrictEqual([1, 2, 3, 4, 5, 6, 7]);
    // ISO week 2 of 2026 runs Mon 2026-01-05 to Sun 2026-01-11.
    const days = ['05', '06', '07', '08', '09', '10', '11'].map((d) => `2026-01-${d}`);
    expect(days.map((day) => resolvePuzzle(day).levelId)).toStrictEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('builds the Sunday Level 7 config', () => {
    // Sun 2026-01-11, ISO week 2: (2+6)%4=0 → wind; Level 7 bonuses[2%3=2].
    const cfg = resolvePuzzle('2026-01-11');
    expect(cfg).toStrictEqual({
      v: 1,
      puzzleDay: '2026-01-11',
      levelId: 7,
      levelHash: LEVEL_HASHES[7],
      twist: 'wind',
      bonus: 'speedy',
      budget: 50,
    });
    expect(parsePuzzleConfig(cfg).ok).toBe(true);
  });

  it('uses the Level lowBudget under Low_Budget', () => {
    // Mon 2026-01-12, ISO week 3: (3+0)%4=3 → low_budget on Level 1.
    expect(resolvePuzzle('2026-01-12')).toMatchObject({
      levelId: 1,
      twist: 'low_budget',
      budget: 40,
    });
    // Tue 2026-01-06, ISO week 2: (2+1)%4=3 → low_budget on Level 2.
    expect(resolvePuzzle('2026-01-06')).toMatchObject({
      levelId: 2,
      twist: 'low_budget',
      budget: 45,
    });
  });
});

describe('checkerCombos', () => {
  it('crosses all four twists with the Level bonuses, twist-major, with per-twist budgets', () => {
    const level = fixtureLevel(2);
    expect(checkerCombos(level)).toStrictEqual([
      { twist: 'wind', bonus: 'cake_dry', budget: 220 },
      { twist: 'wind', bonus: 'full_house', budget: 220 },
      { twist: 'rapids', bonus: 'cake_dry', budget: 220 },
      { twist: 'rapids', bonus: 'full_house', budget: 220 },
      { twist: 'logs', bonus: 'cake_dry', budget: 220 },
      { twist: 'logs', bonus: 'full_house', budget: 220 },
      { twist: 'low_budget', bonus: 'cake_dry', budget: 120 },
      { twist: 'low_budget', bonus: 'full_house', budget: 120 },
    ]);
  });

  it('uses the rotation order wind, rapids, logs, low_budget', () => {
    expect(TWISTS).toStrictEqual(['wind', 'rapids', 'logs', 'low_budget']);
  });
});

describe('configFor', () => {
  it('builds a config with the twist budget', () => {
    const level = fixtureLevel(3);
    expect(configFor(level, '2026-01-07', 'low_budget', 'speedy')).toStrictEqual({
      v: 1,
      puzzleDay: '2026-01-07',
      levelId: 3,
      levelHash: levelHash(level),
      twist: 'low_budget',
      bonus: 'speedy',
      budget: 130,
    });
    expect(budgetFor(level, 'rapids')).toBe(230);
  });

  it('rejects an invalid day, an unknown Level id and a bonus the Level does not offer', () => {
    const level = fixtureLevel(1);
    expect(() => configFor(level, '2026-02-30', 'wind', 'full_house')).toThrow(RangeError);
    expect(() => configFor({ ...level, id: 8 }, '2026-01-05', 'wind', 'full_house')).toThrow(
      RangeError,
    );
    expect(() => configFor(level, '2026-01-05', 'wind', 'cake_dry')).toThrow(RangeError);
  });
});
