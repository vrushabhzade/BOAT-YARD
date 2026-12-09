import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CAKE_WEIGHT,
  CELL,
  GRID_COLS,
  PART_STATS,
  PASSENGER_STATS,
  SINK_PERMILLE,
  WARN_PERMILLE,
  WARN_TILT_PERMILLE,
} from '../../../src/shared/sim/constants';
import { partCost } from '../../../src/shared/rules/score';
import { validateDesign } from '../../../src/shared/rules/validate';
import { FAILURE_PRIORITY } from '../../../src/shared/sim/outcome';
import { simulate, summarize } from '../../../src/shared/sim/simulate';
import type {
  Frame,
  PassengerKind,
  PlacedPart,
  RaftDesign,
  ResolvedWorld,
  RunResult,
} from '../../../src/shared/sim/types';
import { arbDesign } from '../../gen/arbitraries';
import { arbCalmWorld, arbWorld, withDesign, type Scenario } from '../../gen/arbWorld';

const RUNS = { numRuns: 100 };

function framesOf(result: RunResult): Frame[] {
  if (!result.frames) throw new Error('frames were not recorded');
  return result.frames;
}

function lastFrame(result: RunResult): Frame {
  const frame = framesOf(result).at(-1);
  if (!frame) throw new Error('no frames recorded');
  return frame;
}

function frontOffset(design: RaftDesign): number {
  return (Math.max(0, ...design.parts.map((p) => p.col)) + 1) * CELL;
}

/** Σ fully-submerged buoyancy and Σ weight of Parts, Passengers and Cake, in weight units. */
function buoyancyAndWeight(
  design: RaftDesign,
  world: ResolvedWorld,
): { buoyancy: number; weight: number } {
  const kinds = new Map(world.level.roster.map((r) => [r.id, r.kind]));
  let buoyancy = 0;
  let weight = design.cake ? CAKE_WEIGHT : 0;
  for (const part of design.parts) {
    buoyancy += PART_STATS[part.type].buoyancy;
    weight += PART_STATS[part.type].weight;
  }
  for (const p of design.passengers) {
    const kind = kinds.get(p.id);
    if (kind) weight += PASSENGER_STATS[kind].weight;
  }
  return { buoyancy, weight };
}

/** Left-right mirror: column c → 7 − c for Parts, Passengers and the Cake. */
function mirror(design: RaftDesign): RaftDesign {
  const flip = (col: number): number => GRID_COLS - 1 - col;
  const out: RaftDesign = {
    v: 1,
    parts: design.parts.map((p) => ({ ...p, col: flip(p.col) })),
    passengers: design.passengers.map((p) => ({ ...p, col: flip(p.col) })),
  };
  if (design.cake) out.cake = { col: flip(design.cake.col), row: design.cake.row };
  return out;
}

/** Enough Ticks for a slowly sinking raft to reach the Sank threshold. */
const SINK_TICK_LIMIT = 6000;

/**
 * Mirror-symmetric under-buoyant designs in calm water. Parts fill columns
 * 4−k..3+k in rows 0..h−1 (Barrels only below the top row, mirrored), and
 * Passengers stand on row h in mirrored pairs of the same kind. With equal
 * weight on both sides theta stays exactly 0, so neither tilt nor slides can
 * end the Voyage before it sinks. The world's roster and Budget are set to fit
 * the design.
 */
function arbSymmetricUnderBuoyant(): fc.Arbitrary<Scenario> {
  const shape = fc.record({
    k: fc.integer({ min: 1, max: 4 }),
    h: fc.integer({ min: 1, max: 3 }),
    barrels: fc.array(fc.integer({ min: 0, max: 3 }).map((n) => n === 0), {
      minLength: 12,
      maxLength: 12,
    }),
    pairs: fc.array(fc.constantFrom<PassengerKind>('elephant', 'bunny', 'frog', 'cat'), {
      minLength: 1,
      maxLength: 4,
    }),
  });
  const calm = arbCalmWorld({
    tickLimit: { min: SINK_TICK_LIMIT, max: SINK_TICK_LIMIT },
    riverLength: { min: GRID_COLS + 1, max: GRID_COLS + 4 },
  });
  return fc
    .tuple(calm, shape)
    .map(([base, { k, h, barrels, pairs }]): Scenario => {
      const parts: PlacedPart[] = [];
      let next = 0;
      for (let row = 0; row < h; row++) {
        for (let col = 4 - k; col < 4; col++) {
          const barrel = row < h - 1 && barrels[next] === true;
          next += 1;
          const type = barrel ? 'barrel' : 'plank';
          parts.push({ type, col, row }, { type, col: GRID_COLS - 1 - col, row });
        }
      }
      const used = pairs.slice(0, k);
      const roster = used.flatMap((kind, i) => [
        { id: `${kind}${i}a`, kind },
        { id: `${kind}${i}b`, kind },
      ]);
      const passengers = used.flatMap((kind, i) => [
        { id: `${kind}${i}a`, col: 4 - k + i, row: h },
        { id: `${kind}${i}b`, col: 3 + k - i, row: h },
      ]);
      const design: RaftDesign = { v: 1, parts, passengers };
      const budget = partCost(design);
      const world: ResolvedWorld = {
        ...base,
        level: { ...base.level, roster },
        budget,
        config: { ...base.config, budget },
      };
      return { world, design };
    })
    .filter(({ world, design }) => {
      const { buoyancy, weight } = buoyancyAndWeight(design, world);
      return buoyancy < weight;
    });
}

/** Varied worlds paired with valid designs. */
const scenarios = withDesign(arbWorld());

describe('Simulation properties', () => {
  // Feature: boat-yard, Property 1: Simulation determinism
  it('Property 1: repeated runs, with or without frames, give equal results', () => {
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const a = simulate(design, world, { frames: true });
        const b = simulate(design, world, { frames: true });
        const plain = simulate(design, world);
        expect(summarize(a)).toEqual(summarize(b));
        expect(summarize(a)).toEqual(plain);
        expect(plain).not.toHaveProperty('frames');
        expect(framesOf(a)).toEqual(framesOf(b));
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 2: Termination with a single outcome
  it('Property 2: ends within tickLimit with exactly one outcome', () => {
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const result = simulate(design, world, { frames: true });
        const { tickLimit } = world.level;
        expect(result.endTick).toBeGreaterThanOrEqual(0);
        expect(result.endTick).toBeLessThan(tickLimit);
        expect(framesOf(result)).toHaveLength(result.endTick + 1);
        if (result.outcome === 'success') {
          expect(result).not.toHaveProperty('reason');
        } else {
          expect(result.outcome).toBe('failure');
          expect(FAILURE_PRIORITY).toContain(result.reason);
        }
        if (result.reason === 'out_of_time') {
          expect(result.endTick).toBe(tickLimit - 1);
        }
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 3: Outcome consistency (without trait cases)
  it('Property 3: the final frame matches the outcome', () => {
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const result = simulate(design, world, { frames: true });
        const end = lastFrame(result);
        const aboard = end.passengers.map((p) => p.id).sort();
        switch (result.reason) {
          case undefined:
            expect(result.outcome).toBe('success');
            expect(end.x + frontOffset(design)).toBeGreaterThanOrEqual(world.farDock);
            expect(aboard).toEqual(design.passengers.map((p) => p.id).sort());
            break;
          case 'sank':
            expect(end.submersionPermille).toBeGreaterThanOrEqual(SINK_PERMILLE);
            break;
          case 'tipped_over':
            expect(Math.abs(end.theta)).toBeGreaterThan(world.level.tiltLimit);
            break;
          case 'passenger_fell':
            expect(result.fellPassengerId).toBeDefined();
            expect(aboard).not.toContain(result.fellPassengerId);
            expect(design.passengers.map((p) => p.id)).toContain(result.fellPassengerId);
            break;
          case 'out_of_time':
            expect(result.endTick).toBe(world.level.tickLimit - 1);
            break;
        }
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 4: Delivered count
  it('Property 4: delivered is the loaded Passenger count on Success and 0 on Failure', () => {
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const result = simulate(design, world);
        // The Cake is not in design.passengers, so it never counts.
        const expected = result.outcome === 'success' ? design.passengers.length : 0;
        expect(result.delivered).toBe(expected);
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 5: Warning marks and worried pose (warn half)
  it('Property 5: warn is set exactly at the submersion or tilt warning threshold', () => {
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const tiltLimit = world.level.tiltLimit;
        for (const f of framesOf(simulate(design, world, { frames: true }))) {
          const expected =
            f.submersionPermille >= WARN_PERMILLE ||
            Math.abs(f.theta) * 1000 >= tiltLimit * WARN_TILT_PERMILLE;
          expect(f.warn).toBe(expected);
        }
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 6: Insufficient buoyancy sinks (mirror-symmetric designs)
  it('Property 6: a mirror-symmetric calm-water raft with less buoyancy than weight sinks', () => {
    fc.assert(
      fc.property(arbSymmetricUnderBuoyant(), ({ world, design }) => {
        expect(validateDesign(design, world.config, world.level)).toEqual({ ok: true });
        const result = simulate(design, world);
        expect(result.outcome).toBe('failure');
        expect(result.reason).toBe('sank');
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 6: Insufficient buoyancy sinks (any design)
  it('Property 6: any calm-water raft with less buoyancy than weight fails by sinking, tipping or a fall', () => {
    // Heavy rosters and small Budgets make under-buoyant designs common. The
    // river is longer than the Grid, so the raft cannot arrive at Tick 0.
    const heavy: readonly PassengerKind[] = ['elephant', 'elephant', 'bunny', 'cat'];
    const sinking = arbCalmWorld({
      kinds: heavy,
      tickLimit: { min: SINK_TICK_LIMIT, max: SINK_TICK_LIMIT },
      riverLength: { min: GRID_COLS + 1, max: GRID_COLS + 4 },
      budget: { min: 3, max: 30 },
    }).chain((world) =>
      arbDesign(world.level, { budget: world.budget, bonus: world.config.bonus })
        .filter((design) => {
          const { buoyancy, weight } = buoyancyAndWeight(design, world);
          return buoyancy < weight;
        })
        .map((design) => ({ world, design })),
    );
    fc.assert(
      fc.property(sinking, ({ world, design }) => {
        const result = simulate(design, world);
        expect(result.outcome).toBe('failure');
        expect(['sank', 'tipped_over', 'passenger_fell']).toContain(result.reason);
      }),
      RUNS,
    );
  });

  // Feature: boat-yard, Property 7: Mirror symmetry of tilt
  it('Property 7: the mirrored design has negated tilt and equal height at every Tick', () => {
    const calm = withDesign(
      arbCalmWorld({
        kinds: ['bunny', 'frog', 'cat', 'elephant'],
        riverLength: { min: GRID_COLS + 1, max: GRID_COLS + 4 },
      }),
    );
    fc.assert(
      fc.property(calm, ({ world, design }) => {
        const a = simulate(design, world, { frames: true });
        const b = simulate(mirror(design), world, { frames: true });
        expect(b.outcome).toBe(a.outcome);
        expect(b.reason).toBe(a.reason);
        expect(b.endTick).toBe(a.endTick);
        const fa = framesOf(a);
        const fb = framesOf(b);
        expect(fb).toHaveLength(fa.length);
        fa.forEach((frame, i) => {
          const other = fb[i];
          if (!other) throw new Error(`missing mirrored frame ${i}`);
          // `+ 0` folds −0 into +0.
          expect(other.theta + 0).toBe(-frame.theta + 0);
          expect(other.y).toBe(frame.y);
        });
      }),
      RUNS,
    );
  });
});
