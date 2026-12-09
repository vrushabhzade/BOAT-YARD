import { describe, expect, it } from 'vitest';
import { validateDesign } from '../../../src/shared/rules/validate';
import { CAKE_WET_LIMIT } from '../../../src/shared/sim/constants';
import { simulate, summarize } from '../../../src/shared/sim/simulate';
import { bonusAchieved, type BonusInput } from '../../../src/shared/sim/twists';
import type {
  BonusType,
  Cell,
  Level,
  RaftDesign,
  ResolvedWorld,
  RosterEntry,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

// Bonus goals (Req 7.8, 7.9). Property 10 (cake_dry) is task 5.4.

const roster: RosterEntry[] = [
  { id: 'b1', kind: 'bunny' },
  { id: 'b2', kind: 'bunny' },
];

/** A gentle current carries calmDesign to the Far_Dock; a uniform swell (k = 0) adds spray without tilt. */
const voyage: Partial<Level> = {
  current: 2000,
  roster,
  waves: { amp: 300_000, k: 0, w: 40 },
};

function world(bonus: BonusType, level: Partial<Level> = {}): ResolvedWorld {
  return resolveWorld(
    { ...calmLevel, ...voyage, ...level, bonuses: [bonus] },
    { ...calmConfig, twist: 'logs', bonus },
  );
}

function withCake(cake: Cell): RaftDesign {
  return { ...calmDesign, cake };
}

describe('bonusAchieved', () => {
  const base: BonusInput = {
    bonus: 'full_house',
    level: { roster },
    design: { passengers: [{ id: 'b1', col: 1, row: 2 }, { id: 'b2', col: 4, row: 2 }] },
    success: true,
    endTick: 100,
    maxCakeWetness: 0,
  };

  it('a Failure never earns any Bonus', () => {
    const bonuses: BonusType[] = ['cake_dry', 'full_house', 'speedy'];
    for (const bonus of bonuses) {
      expect(
        bonusAchieved({
          ...base,
          bonus,
          success: false,
          level: { roster, speedyTicks: 1000 },
          design: { ...base.design, cake: { col: 2, row: 2 } },
        }),
      ).toBe(false);
    }
  });

  it('cake_dry needs a placed Cake strictly below the wetness limit', () => {
    const cake: BonusInput = {
      ...base,
      bonus: 'cake_dry',
      design: { ...base.design, cake: { col: 2, row: 2 } },
    };
    expect(bonusAchieved({ ...cake, maxCakeWetness: CAKE_WET_LIMIT - 1 })).toBe(true);
    expect(bonusAchieved({ ...cake, maxCakeWetness: CAKE_WET_LIMIT })).toBe(false);
    expect(bonusAchieved({ ...base, bonus: 'cake_dry' })).toBe(false);
  });

  it('full_house needs every roster Passenger loaded', () => {
    expect(bonusAchieved(base)).toBe(true);
    expect(
      bonusAchieved({ ...base, design: { passengers: [{ id: 'b1', col: 1, row: 2 }] } }),
    ).toBe(false);
  });

  it('speedy needs arrival by speedyTicks inclusive', () => {
    const speedy: BonusInput = { ...base, bonus: 'speedy' };
    expect(bonusAchieved({ ...speedy, level: { roster, speedyTicks: 100 } })).toBe(true);
    expect(bonusAchieved({ ...speedy, level: { roster, speedyTicks: 99 } })).toBe(false);
    expect(bonusAchieved(speedy)).toBe(false);
  });
});

describe('Bonus in simulate', () => {
  it('full_house: true with the whole roster aboard, false with one bunny left behind', () => {
    const full = simulate(calmDesign, world('full_house'));
    expect(full.outcome).toBe('success');
    expect(full.bonusAchieved).toBe(true);

    const one: RaftDesign = { ...calmDesign, passengers: [{ id: 'b1', col: 1, row: 2 }] };
    const partial = simulate(one, world('full_house'));
    expect(partial.outcome).toBe('success');
    expect(partial.bonusAchieved).toBe(false);
  });

  it('a failed Voyage never earns the Bonus', () => {
    const result = simulate(calmDesign, world('full_house', { tickLimit: 50 }));
    expect(result.reason).toBe('out_of_time');
    expect(result.bonusAchieved).toBe(false);
  });

  it('cake_dry: a Cake in a sheltered cell stays dry, one on the edge gets soaked', () => {
    const dryDesign = withCake({ col: 2, row: 2 });
    const wetDesign = withCake({ col: 0, row: 2 });
    const w = world('cake_dry');
    expect(validateDesign(dryDesign, w.config, w.level)).toEqual({ ok: true });
    expect(validateDesign(wetDesign, w.config, w.level)).toEqual({ ok: true });

    const dry = simulate(dryDesign, w, { frames: true });
    expect(dry.outcome).toBe('success');
    expect(dry.bonusAchieved).toBe(true);
    expect(dry.frames?.every((f) => f.cakeWetness < CAKE_WET_LIMIT)).toBe(true);

    const wet = simulate(wetDesign, w, { frames: true });
    expect(wet.outcome).toBe('success');
    expect(wet.frames?.at(-1)?.cakeWetness).toBeGreaterThanOrEqual(CAKE_WET_LIMIT);
    expect(wet.bonusAchieved).toBe(false);

    // No Cake at all: no cake_dry Bonus.
    const none = simulate(calmDesign, w);
    expect(none.outcome).toBe('success');
    expect(none.bonusAchieved).toBe(false);
  });

  it('speedy: arrival on the speedyTicks Tick counts, one Tick later does not', () => {
    const endTick = simulate(calmDesign, world('speedy')).endTick;
    expect(simulate(calmDesign, world('speedy', { speedyTicks: endTick })).bonusAchieved).toBe(
      true,
    );
    expect(
      simulate(calmDesign, world('speedy', { speedyTicks: endTick - 1 })).bonusAchieved,
    ).toBe(false);
    // A Level without speedyTicks never awards it.
    expect(simulate(calmDesign, world('speedy')).bonusAchieved).toBe(false);
  });

  it('the Bonus never changes the Voyage or the Score (Req 7.9)', () => {
    const won = summarize(simulate(calmDesign, world('full_house')));
    const missed = summarize(simulate(calmDesign, world('speedy', { speedyTicks: 1 })));
    expect(won.bonusAchieved).toBe(true);
    expect(missed.bonusAchieved).toBe(false);
    expect({ ...missed, bonusAchieved: true }).toEqual(won);
  });
});
