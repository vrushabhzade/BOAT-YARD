import { describe, expect, it } from 'vitest';
import {
  BONUS_GOALS,
  BONUS_NAMES,
  bonusGoal,
  rosterKinds,
  speedySeconds,
  TRAITS,
  TWIST_EXPLANATIONS,
  TWIST_NAMES,
} from '../../../src/client/screens/puzzleText';
import { LEVELS } from '../../../src/shared/levels';
import { TWISTS } from '../../../src/shared/rules/rotation';
import {
  PASSENGER_KINDS,
  PASSENGER_STATS,
} from '../../../src/shared/sim/constants';
import type { BonusType } from '../../../src/shared/sim/types';

// Task 5.10: player-facing twist, Bonus and Trait text (Req 6.7, 7.6, 7.7).

const BONUSES: readonly BonusType[] = ['cake_dry', 'full_house', 'speedy'];

function isOneLine(text: string): boolean {
  return text.trim().length > 0 && !text.includes('\n');
}

describe('twist text', () => {
  it('has a name and a one-line explanation for every twist', () => {
    for (const twist of TWISTS) {
      expect(isOneLine(TWIST_NAMES[twist])).toBe(true);
      expect(isOneLine(TWIST_EXPLANATIONS[twist])).toBe(true);
    }
  });
});

describe('Bonus goal text', () => {
  it('has a name and a one-line goal for every Bonus on every shipped Level that offers it', () => {
    for (const bonus of BONUSES) {
      expect(isOneLine(BONUS_NAMES[bonus])).toBe(true);
    }
    for (const level of LEVELS) {
      for (const bonus of level.bonuses) {
        const goal = bonusGoal({ bonus }, level);
        expect(isOneLine(goal)).toBe(true);
        expect(goal.startsWith('Bonus: ')).toBe(true);
      }
    }
  });

  it('states whole seconds for speedy, rounded down so the stated time always earns it', () => {
    expect(speedySeconds(1750)).toBe(29);
    expect(speedySeconds(1800)).toBe(30);
    expect(speedySeconds(820)).toBe(13);
    expect(speedySeconds(30)).toBe(1);
    expect(BONUS_GOALS.speedy({ speedyTicks: 1150 })).toBe(
      'Bonus: arrive within 19 s.'
    );
    expect(BONUS_GOALS.speedy({})).toBe('Bonus: arrive as quickly as you can.');
  });
});

describe('Trait text', () => {
  it('has an icon, label and one-line description for every Passenger kind', () => {
    for (const kind of PASSENGER_KINDS) {
      const text = TRAITS[kind];
      expect(isOneLine(text.icon)).toBe(true);
      expect(isOneLine(text.label)).toBe(true);
      expect(isOneLine(text.description)).toBe(true);
    }
  });

  it('describes the Trait each kind has in the Simulation', () => {
    expect(PASSENGER_STATS.elephant.trait).toBe('heavy');
    expect(TRAITS.elephant.label).toBe('Heavy');
    // "weighs as much as four bunnies" must stay true if weights are retuned.
    expect(PASSENGER_STATS.elephant.weight).toBe(
      4 * PASSENGER_STATS.bunny.weight
    );
    expect(PASSENGER_STATS.cat.trait).toBe('spray_shy');
    expect(TRAITS.cat.label).toBe('Spray-shy');
    expect(PASSENGER_STATS.duck.trait).toBe('wandering');
    expect(TRAITS.duck.label).toBe('Wanders');
    for (const kind of ['bunny', 'frog'] as const) {
      expect(PASSENGER_STATS[kind].trait).toBeNull();
      expect(TRAITS[kind].description).toBe('Steady passenger.');
    }
  });

  it('lists the distinct roster kinds once each, in kind order', () => {
    const level7 = LEVELS.find((l) => l.id === 7);
    expect(level7).toBeDefined();
    if (!level7) return;
    // Roster: elephant, cat, duck, duck, bunny.
    expect(rosterKinds(level7)).toEqual(['bunny', 'duck', 'cat', 'elephant']);
  });
});
