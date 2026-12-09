import type { LevelLookup } from '../../src/shared/rules/rotation';
import type { BonusType, Level, LevelId } from '../../src/shared/sim/types';
import { calmLevel } from './calmLevel';

// Seven fixture Levels built from calmLevel, used by rotation tests so the
// rotation arithmetic is checked independently of the shipped Level data.
// Each has its own bonus list so the bonus rotation is visible.

export const FIXTURE_BONUSES: Readonly<Record<LevelId, BonusType[]>> = {
  1: ['full_house'],
  2: ['cake_dry', 'full_house'],
  3: ['full_house', 'cake_dry', 'speedy'],
  4: ['speedy', 'cake_dry'],
  5: ['cake_dry'],
  6: ['full_house', 'cake_dry'],
  7: ['speedy', 'full_house', 'cake_dry'],
};

export const LEVEL_IDS: readonly LevelId[] = [1, 2, 3, 4, 5, 6, 7];

/** Fixture Level `id`: budget 200 + 10·id, lowBudget 100 + 10·id. */
export function fixtureLevel(id: LevelId): Level {
  return {
    ...calmLevel,
    id,
    title: `Fixture ${id}`,
    difficulty: id,
    budget: 200 + 10 * id,
    lowBudget: 100 + 10 * id,
    bonuses: FIXTURE_BONUSES[id],
    speedyTicks: 900,
  };
}

export const SEVEN_LEVELS: readonly Level[] = LEVEL_IDS.map(fixtureLevel);

/** A LevelLookup over a list of Levels, matching by id. */
export function lookupFrom(levels: readonly Level[]): LevelLookup {
  return (id) => levels.find((level) => level.id === id);
}
