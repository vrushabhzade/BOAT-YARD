import { describe, expect, it } from 'vitest';
import {
  CELL,
  GRID_CENTRE,
  PART_STATS,
  PART_TYPES,
  PHYSICS,
  WARN_PERMILLE,
} from '../../../src/shared/sim/constants';
import {
  centreOfMassX,
  initialState,
  loadsOf,
  partBuoyancy,
  sailThrust,
  sailTipTorque,
  stepPhysics,
  submergedDepth,
  waveAt,
  windAt,
  type RaftState,
} from '../../../src/shared/sim/physics';
import { fnv1a } from '../../../src/shared/sim/prng';
import { resolveWorld } from '../../../src/shared/sim/world';
import type {
  Level,
  PlacedPart,
  PuzzleConfig,
  RaftDesign,
  ResolvedWorld,
  Twist,
} from '../../../src/shared/sim/types';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

function run(state: RaftState, world: ResolvedWorld, ticks: number): RaftState[] {
  const states: RaftState[] = [];
  let s = state;
  for (let i = 0; i < ticks; i++) {
    s = stepPhysics(s, world);
    states.push(s);
  }
  return states;
}

function last(states: RaftState[]): RaftState {
  const s = states[states.length - 1];
  if (!s) throw new Error('no states');
  return s;
}

function world(level: Level = calmLevel, cfg: PuzzleConfig = calmConfig): ResolvedWorld {
  return resolveWorld(level, cfg);
}

/** Barrels in row 0 and Planks in row 1 over the given columns. */
function deck(cols: number[]): PlacedPart[] {
  return [
    ...cols.map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
    ...cols.map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
  ];
}

const sailDesign: RaftDesign = {
  ...calmDesign,
  parts: [...calmDesign.parts, { type: 'sail', col: 2, row: 2 }],
};

describe('sail forces (Req 2.4, 2.5)', () => {
  it('thrust is proportional to wind and Sail count, with the sign of the wind', () => {
    for (const wind of [0, 50, 120, 400, -300]) {
      expect(sailThrust(wind, 0)).toBe(0);
      expect(sailThrust(wind, 1)).toBe(wind);
      expect(sailThrust(wind, 3)).toBe(3 * wind);
      expect(sailThrust(2 * wind, 2)).toBe(2 * sailThrust(wind, 2));
      expect(Math.sign(sailThrust(wind, 2))).toBe(Math.sign(wind));
    }
  });

  it('tipping torque grows with wind and with Sail height, dipping the nose for forward wind', () => {
    expect(sailTipTorque(0, 3)).toBe(0);
    expect(sailTipTorque(100, 2)).toBe(-100 * 2 * PHYSICS.TIP);
    expect(sailTipTorque(-100, 2)).toBe(100 * 2 * PHYSICS.TIP);
    const byWind = [100, 200, 400].map((w) => Math.abs(sailTipTorque(w, 2)));
    expect(byWind[0]).toBeLessThan(byWind[1] ?? 0);
    expect(byWind[1]).toBeLessThan(byWind[2] ?? 0);
    const byRow = [1, 2, 3].map((row) => Math.abs(sailTipTorque(200, row)));
    expect(byRow[0]).toBeLessThan(byRow[1] ?? 0);
    expect(byRow[1]).toBeLessThan(byRow[2] ?? 0);
    expect(sailTipTorque(200, 3)).toBe(3 * sailTipTorque(200, 1));
  });

  it('in a forward wind a Sail speeds the raft up and dips its nose', () => {
    const windy = world({ ...calmLevel, baseWind: 300 });
    const withSail = last(run(initialState(sailDesign, windy), windy, 240));
    const noSail = last(run(initialState(calmDesign, windy), windy, 240));
    expect(noSail.x).toBe(0);
    expect(withSail.x).toBeGreaterThan(0);
    expect(withSail.vx).toBeGreaterThan(0);
    expect(withSail.theta).toBeLessThan(0);
  });
});

describe('resolveWorld', () => {
  it('derives the seed from level id and twist', () => {
    const twists: Twist[] = ['wind', 'rapids', 'logs', 'low_budget'];
    for (const twist of twists) {
      const w = world(calmLevel, { ...calmConfig, twist });
      expect(w.seed).toBe(fnv1a(`1:${twist}`));
    }
  });

  it('uses lowBudget only under the Low_Budget twist', () => {
    expect(world(calmLevel, { ...calmConfig, twist: 'low_budget' }).budget).toBe(
      calmLevel.lowBudget,
    );
    expect(world(calmLevel, { ...calmConfig, twist: 'wind' }).budget).toBe(calmLevel.budget);
  });

  it('lists only the active twist parameters and sets the Far_Dock', () => {
    const level: Level = {
      ...calmLevel,
      twists: {
        wind: { gusts: [{ from: 10, to: 20, strength: 50 }] },
        rapids: { segments: [{ x0: 2, x1: 4, ampMul: 2, currentAdd: 100 }] },
        logs: { logs: [{ spawnTick: 5, x: 6 }] },
      },
    };
    const w = world(level, { ...calmConfig, twist: 'rapids' });
    expect(w.gusts).toEqual([]);
    expect(w.logs).toEqual([]);
    expect(w.rapids).toHaveLength(1);
    expect(w.farDock).toBe(calmLevel.riverLength * CELL);
    const windy = world(level, { ...calmConfig, twist: 'wind' });
    expect(windAt(windy, 9)).toBe(0);
    expect(windAt(windy, 10)).toBe(50);
    expect(windAt(windy, 20)).toBe(0);
  });

  it('rejects a config for a different level', () => {
    expect(() => world(calmLevel, { ...calmConfig, levelId: 2 })).toThrow(RangeError);
  });
});

describe('buoyancy (Req 4.2)', () => {
  it('is zero above the water and maximal when fully submerged', () => {
    expect(submergedDepth(0, 10)).toBe(0);
    expect(submergedDepth(0, -2 * CELL)).toBe(CELL);
    expect(submergedDepth(0, -CELL / 4)).toBe(CELL / 4);
    for (const type of PART_TYPES) {
      expect(partBuoyancy(type, 0)).toBe(0);
      expect(partBuoyancy(type, CELL)).toBe(
        PART_STATS[type].buoyancy * PHYSICS.FORCE_SCALE,
      );
    }
  });
});

describe('centre of mass (Req 3.6)', () => {
  it('includes Parts and Passengers', () => {
    const weights = { b1: 4 };
    const parts: PlacedPart[] = [{ type: 'plank', col: 0, row: 1 }];
    expect(centreOfMassX(loadsOf(parts, [], weights))).toBe(CELL / 2);
    // Plank (4) at col 0 and bunny (4) at col 2 → centre at 1.5 cells.
    expect(
      centreOfMassX(loadsOf(parts, [{ id: 'b1', col: 2, row: 2 }], weights)),
    ).toBe((3 * CELL) / 2);
  });

  it('is recomputed from the current cells at the start of every Tick', () => {
    const w = world();
    const start = initialState(calmDesign, w);
    const moved: RaftState = {
      ...start,
      passengers: [
        { id: 'b1', col: 5, row: 2 },
        { id: 'b2', col: 4, row: 2 },
      ],
    };
    const next = stepPhysics(moved, w);
    const expected = centreOfMassX(
      loadsOf(moved.parts, moved.passengers, moved.passengerWeights),
    );
    expect(next.comX).toBe(expected);
    expect(next.comX).not.toBe(start.comX);
  });
});

describe('stepPhysics', () => {
  it('keeps a balanced raft afloat and level in calm water', () => {
    const w = world();
    const start = initialState(calmDesign, w);
    expect(start.y).toBeLessThan(0);
    for (const s of run(start, w, 600)) {
      expect(s.submersionPermille).toBeGreaterThan(0);
      expect(s.submersionPermille).toBeLessThan(WARN_PERMILLE);
      expect(s.theta).toBe(0);
      expect(Math.abs(s.y - start.y)).toBeLessThan(CELL / 100);
      expect(s.x).toBe(0);
    }
  });

  it('moves the raft forward with a positive current', () => {
    const w = world({ ...calmLevel, current: 600 });
    const states = run(initialState(calmDesign, w), w, 300);
    let prevX = 0;
    for (const s of states) {
      expect(s.x).toBeGreaterThanOrEqual(prevX);
      prevX = s.x;
    }
    expect(last(states).x).toBeGreaterThan(CELL);
    expect(last(states).vx).toBeGreaterThan(0);
  });

  it('tilts toward an off-centre heavy Passenger, exactly mirrored', () => {
    const w = world();
    const front: RaftDesign = {
      v: 1,
      parts: deck([1, 2, 3, 4, 5, 6]),
      passengers: [{ id: 'e1', col: 6, row: 2 }],
    };
    const rear: RaftDesign = { ...front, passengers: [{ id: 'e1', col: 1, row: 2 }] };
    const a = run(initialState(front, w), w, 300);
    const b = run(initialState(rear, w), w, 300);
    expect(last(a).theta).toBeLessThan(0);
    expect(last(b).theta).toBeGreaterThan(0);
    a.forEach((s, i) => {
      expect(b[i]?.theta).toBe(-s.theta);
      expect(b[i]?.y).toBe(s.y);
    });
    expect(Math.abs(last(a).theta)).toBeLessThan(calmLevel.tiltLimit);
  });

  it('is deterministic with waves, wind gusts and current', () => {
    const level: Level = {
      ...calmLevel,
      current: 400,
      baseWind: 100,
      waves: { amp: 150_000, k: 300, w: 40 },
      twists: { ...calmLevel.twists, wind: { gusts: [{ from: 60, to: 120, strength: 300 }] } },
    };
    const w = world(level);
    expect(waveAt(w, GRID_CENTRE, 0)).not.toBe(0);
    const a = run(initialState(sailDesign, w), w, 300);
    const b = run(initialState(sailDesign, w), w, 300);
    expect(a).toEqual(b);
    for (const s of a) {
      expect(Number.isSafeInteger(s.x + s.y + s.theta + s.vx + s.vy + s.omega)).toBe(true);
    }
  });

  it('does not mutate its input state', () => {
    const w = world({ ...calmLevel, current: 400, waves: { amp: 100_000, k: 200, w: 30 } });
    const start = initialState(sailDesign, w);
    const snapshot = structuredClone(start);
    const next = stepPhysics(start, w);
    expect(start).toEqual(snapshot);
    expect(next).not.toBe(start);
    expect(next.tick).toBe(start.tick + 1);
  });
});
