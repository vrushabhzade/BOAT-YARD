import { describe, expect, it } from 'vitest';
import { validateDesign } from '../../../src/shared/rules/validate';
import {
  PANIC_WETNESS,
  PASSENGER_STATS,
} from '../../../src/shared/sim/constants';
import {
  centreOfMassX,
  initialState,
  loadsOf,
  passengerWeightsFor,
} from '../../../src/shared/sim/physics';
import { simulate } from '../../../src/shared/sim/simulate';
import {
  applyWander,
  isExposed,
  traitsFor,
  wanderOrder,
} from '../../../src/shared/sim/traits';
import type {
  Frame,
  Level,
  PlacedPart,
  RaftDesign,
  ResolvedWorld,
  RunResult,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { calmConfig, calmLevel } from '../../fixtures/calmLevel';

function world(level: Partial<Level> = {}): ResolvedWorld {
  return resolveWorld({ ...calmLevel, ...level }, calmConfig);
}

function framesOf(result: RunResult): Frame[] {
  if (!result.frames) throw new Error('frames were not recorded');
  return result.frames;
}

/** Uniform swell (k = 0): the whole raft heaves together, so waves add no tilt. */
const swell: Partial<Level> = { waves: { amp: 300_000, k: 0, w: 40 } };

/** Barrels in row 0 and Planks in row 1 across cols 0-5, with the given row-2 Passengers. */
function deck(passengers: RaftDesign['passengers'], cake?: RaftDesign['cake']): RaftDesign {
  const parts: PlacedPart[] = [
    ...[0, 1, 2, 3, 4, 5].map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
    ...[0, 1, 2, 3, 4, 5].map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
  ];
  return { v: 1, parts, passengers, ...(cake ? { cake } : {}) };
}

describe('Heavy (Req 6.1)', () => {
  it('an elephant weighs at least three times a Passenger without a Trait', () => {
    expect(PASSENGER_STATS.elephant.trait).toBe('heavy');
    expect(PASSENGER_STATS.bunny.trait).toBeNull();
    expect(PASSENGER_STATS.elephant.weight).toBeGreaterThanOrEqual(
      3 * PASSENGER_STATS.bunny.weight,
    );
    expect(passengerWeightsFor(calmLevel).e1).toBe(PASSENGER_STATS.elephant.weight);
  });
});

describe('Spray_Shy (Req 6.2, 6.3)', () => {
  it('exposed cells are column 0, column 7 and row 1', () => {
    expect(isExposed({ col: 0, row: 3 })).toBe(true);
    expect(isExposed({ col: 7, row: 2 })).toBe(true);
    expect(isExposed({ col: 3, row: 1 })).toBe(true);
    expect(isExposed({ col: 3, row: 2 })).toBe(false);
    expect(isExposed({ col: 6, row: 3 })).toBe(false);
  });

  it('a cat in an exposed cell gets wet in waves and leaps off at the panic threshold', () => {
    // Cat on the rear edge, bunny on the front edge for balance.
    const design = deck([
      { id: 'c1', col: 0, row: 2 },
      { id: 'b1', col: 5, row: 2 },
    ]);
    const result = simulate(design, world({ ...swell, tickLimit: 3000 }), { frames: true });
    expect(result.outcome).toBe('failure');
    expect(result.reason).toBe('passenger_fell');
    expect(result.fellPassengerId).toBe('c1');
    expect(result.fellFrom).toEqual({ col: 0, row: 2 });

    const frames = framesOf(result);
    const end = frames.at(-1);
    const before = frames.at(-2);
    expect(end?.wetness.c1).toBeGreaterThanOrEqual(PANIC_WETNESS);
    expect(before?.wetness.c1).toBeLessThan(PANIC_WETNESS);
    expect(end?.passengers.map((p) => p.id)).toEqual(['b1']);
    // Wetness never decreases, and the bunny never gets wet.
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]?.wetness.c1).toBeGreaterThanOrEqual(frames[i - 1]?.wetness.c1 ?? 0);
    }
    expect(frames.every((f) => f.wetness.b1 === 0)).toBe(true);
  });

  it('a cat in an unexposed cell stays dry in the same waves', () => {
    const design = deck([
      { id: 'c1', col: 2, row: 2 },
      { id: 'b1', col: 3, row: 2 },
    ]);
    const result = simulate(design, world({ ...swell, tickLimit: 600 }), { frames: true });
    expect(result.reason).toBe('out_of_time');
    expect(framesOf(result).every((f) => f.wetness.c1 === 0)).toBe(true);
  });

  it('calm water never wets an exposed cat', () => {
    const design = deck([
      { id: 'c1', col: 0, row: 2 },
      { id: 'b1', col: 5, row: 2 },
    ]);
    const result = simulate(design, world({ tickLimit: 600 }), { frames: true });
    expect(result.reason).toBe('out_of_time');
    expect(framesOf(result).every((f) => f.wetness.c1 === 0)).toBe(true);
  });

  it('the Cake gets wet by the same rule but never leaves the raft', () => {
    const design = deck(
      [
        { id: 'b1', col: 2, row: 2 },
        { id: 'b2', col: 3, row: 2 },
      ],
      { col: 0, row: 2 },
    );
    const result = simulate(design, world({ ...swell, tickLimit: 1200 }), { frames: true });
    expect(result.reason).toBe('out_of_time');
    const frames = framesOf(result);
    expect(frames.every((f) => f.cake?.col === 0 && f.cake.row === 2)).toBe(true);
    expect(frames.at(-1)?.cakeWetness).toBeGreaterThan(PANIC_WETNESS);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]?.cakeWetness).toBeGreaterThanOrEqual(frames[i - 1]?.cakeWetness ?? 0);
    }
  });
});

describe('Wandering (Req 6.4, 6.5, 6.6)', () => {
  const traits = traitsFor(calmLevel);
  const interval = calmLevel.wanderInterval;

  it('alternates direction by duck index and interval number', () => {
    expect(wanderOrder(0, interval, interval)).toEqual([1, -1]);
    expect(wanderOrder(0, 2 * interval, interval)).toEqual([-1, 1]);
    expect(wanderOrder(1, interval, interval)).toEqual([-1, 1]);
  });

  it('moves only on interval Ticks, to the first free Plank-supported neighbour', () => {
    const design = deck([
      { id: 'd1', col: 2, row: 2 },
      { id: 'b1', col: 4, row: 2 },
    ]);
    const start = initialState(design, world());
    expect(applyWander(start, traits, interval, 0)).toBe(start);
    expect(applyWander(start, traits, interval, interval - 1)).toBe(start);
    // Interval 1 is odd for duck 0: right first.
    const first = applyWander(start, traits, interval, interval);
    expect(first.passengers).toEqual([
      { id: 'd1', col: 3, row: 2 },
      { id: 'b1', col: 4, row: 2 },
    ]);
    // Interval 2 is even: left first.
    const second = applyWander(first, traits, interval, 2 * interval);
    expect(second.passengers[0]).toEqual({ id: 'd1', col: 2, row: 2 });
    // Right is blocked by the bunny on interval 3, so the duck goes left.
    const blocked = applyWander(
      { ...start, passengers: [{ id: 'd1', col: 3, row: 2 }, { id: 'b1', col: 4, row: 2 }] },
      traits,
      interval,
      3 * interval,
    );
    expect(blocked.passengers[0]).toEqual({ id: 'd1', col: 2, row: 2 });
  });

  it('a boxed-in duck never moves over a long run (edge case)', () => {
    // Only the duck's own cell has a Plank beneath; its neighbours stand on Barrels.
    const design: RaftDesign = {
      v: 1,
      parts: [
        { type: 'barrel', col: 0, row: 0 },
        { type: 'barrel', col: 1, row: 0 },
        { type: 'barrel', col: 2, row: 0 },
        { type: 'barrel', col: 0, row: 1 },
        { type: 'plank', col: 1, row: 1 },
        { type: 'barrel', col: 2, row: 1 },
      ],
      passengers: [{ id: 'd1', col: 1, row: 2 }],
    };
    const w = world({ wanderInterval: 1, tickLimit: 3000 });
    expect(validateDesign(design, w.config, w.level)).toEqual({ ok: true });
    const result = simulate(design, w, { frames: true });
    expect(result.reason).toBe('out_of_time');
    const frames = framesOf(result);
    expect(frames).toHaveLength(3000);
    expect(frames.every((f) => f.passengers[0]?.col === 1 && f.passengers[0].row === 2)).toBe(
      true,
    );
  });

  it('a duck move updates the same Tick\'s Frame centre of mass', () => {
    const design = deck([
      { id: 'd1', col: 2, row: 2 },
      { id: 'b1', col: 4, row: 2 },
    ]);
    const w = world({ tickLimit: interval * 3 });
    const frames = framesOf(simulate(design, w, { frames: true }));
    const weights = passengerWeightsFor(w.level);
    const beforeMove = frames[interval - 1];
    const atMove = frames[interval];
    if (!beforeMove || !atMove) throw new Error('missing frames');
    expect(beforeMove.passengers[0]).toEqual({ id: 'd1', col: 2, row: 2 });
    expect(atMove.passengers[0]).toEqual({ id: 'd1', col: 3, row: 2 });
    expect(atMove.comX).toBeGreaterThan(beforeMove.comX);
    for (const f of [beforeMove, atMove]) {
      expect(f.comX).toBe(centreOfMassX(loadsOf(design.parts, f.passengers, weights)));
    }
  });
});
