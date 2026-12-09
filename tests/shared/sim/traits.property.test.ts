import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  GRID_COLS,
  PANIC_WETNESS,
  PASSENGER_GRIP,
  SLIDE_TICKS,
} from '../../../src/shared/sim/constants';
import {
  centreOfMassX,
  loadsOf,
  passengerWeightsFor,
} from '../../../src/shared/sim/physics';
import { validateDesign } from '../../../src/shared/rules/validate';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  Cell,
  Frame,
  PassengerKind,
  RaftDesign,
  ResolvedWorld,
  RunResult,
} from '../../../src/shared/sim/types';
import { arbTraitScenario } from '../../gen/arbTraitWorld';
import type { Scenario } from '../../gen/arbWorld';

// Trait properties over full Voyages (design: Correctness Properties 8, 9
// and the cat-leap case of Property 3).
//
// Scenarios (tests/gen/arbTraitWorld.ts) mix random designs and wide, stable
// deck rafts in worlds with duck/cat-heavy rosters, real waves (so cats get
// wet) and wander intervals of 10-60 Ticks (so ducks move several times
// within the 200-400 Tick limit). Each property also checks that the Trait
// it covers actually acts in a fair share of runs.
//
// Slide Ticks are reconstructed from the frames with the slide rule itself:
// a Passenger's timer counts consecutive frames with |theta| strictly above
// its grip and a slide is attempted when the timer reaches SLIDE_TICKS
// (then resets). Slides are applied after the physics step and the Traits,
// and nothing after the physics step changes theta, so the frame's theta is
// the theta the slide rule saw.

const RUNS = { numRuns: 100 };

function framesOf(result: RunResult): Frame[] {
  if (!result.frames) throw new Error('frames were not recorded');
  return result.frames;
}

const lively: fc.Arbitrary<Scenario> = arbTraitScenario();

/** Checks the design is valid for the world, then simulates with frames. */
function voyage({ world, design }: Scenario): RunResult {
  expect(validateDesign(design, world.config, world.level)).toEqual({ ok: true });
  return simulate(design, world, { frames: true });
}

function key(cell: Cell): string {
  return `${cell.col},${cell.row}`;
}

/** Spray-exposed cells per Req 6.2: column 0, column 7 and row 1. */
function exposed(cell: Cell): boolean {
  return cell.col === 0 || cell.col === GRID_COLS - 1 || cell.row === 1;
}

function isWanderTick(tick: number, interval: number): boolean {
  return tick > 0 && tick % interval === 0;
}

function kindsOf(world: ResolvedWorld): Map<string, PassengerKind> {
  return new Map(world.level.roster.map((r) => [r.id, r.kind]));
}

/**
 * For each Passenger id, the set of Ticks on which the slide rule attempted
 * a slide. Timers only run while the Passenger is aboard at the end of the
 * Tick, plus the Tick it leaves the raft.
 */
function slideTicks(
  design: RaftDesign,
  frames: readonly Frame[],
  kinds: ReadonlyMap<string, PassengerKind>,
): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const p of design.passengers) {
    const kind = kinds.get(p.id);
    if (!kind) throw new Error(`unknown passenger ${p.id}`);
    const grip = PASSENGER_GRIP[kind];
    const ticks = new Set<number>();
    let timer = 0;
    for (const f of frames) {
      timer = Math.abs(f.theta) > grip ? timer + 1 : 0;
      if (timer >= SLIDE_TICKS) {
        ticks.add(f.tick);
        timer = 0;
      }
      if (!f.passengers.some((q) => q.id === p.id)) break;
    }
    out.set(p.id, ticks);
  }
  return out;
}

/** The Passenger's cell at the end of the previous Tick (the design cell before Tick 0). */
function previousCell(
  design: RaftDesign,
  frames: readonly Frame[],
  index: number,
  id: string,
): Cell | undefined {
  const source = index === 0 ? design.passengers : frames[index - 1]?.passengers;
  const p = source?.find((q) => q.id === id);
  return p ? { col: p.col, row: p.row } : undefined;
}

describe('Trait properties', () => {
  // Feature: boat-yard, Property 8: Passenger occupancy invariant
  it('Property 8: Passengers stand on Planks, never share a cell, move only on wander or slide Ticks, and comX matches the cells', () => {
    let runsWithDuckMove = 0;
    fc.assert(
      fc.property(lively, (scenario) => {
        const { world, design } = scenario;
        const frames = framesOf(voyage(scenario));
        const kinds = kindsOf(world);
        const weights = passengerWeightsFor(world.level);
        const slides = slideTicks(design, frames, kinds);
        const planks = new Set(
          design.parts.filter((p) => p.type === 'plank').map((p) => key(p)),
        );
        const interval = world.level.wanderInterval;
        let duckMoved = false;

        frames.forEach((f, i) => {
          // Plank support and unique cells (Cake included).
          const cells = new Set<string>();
          for (const p of f.passengers) {
            expect(planks.has(key({ col: p.col, row: p.row - 1 }))).toBe(true);
            expect(cells.has(key(p))).toBe(false);
            cells.add(key(p));
          }
          if (f.cake) {
            expect(cells.has(key(f.cake))).toBe(false);
          }

          // Moves happen only on wander Ticks (ducks) or slide Ticks.
          for (const p of f.passengers) {
            const prev = previousCell(design, frames, i, p.id);
            if (!prev) throw new Error(`${p.id} reappeared at Tick ${f.tick}`);
            expect(p.row).toBe(prev.row);
            const dCol = p.col - prev.col;
            const slid = slides.get(p.id)?.has(f.tick) === true;
            const wanders = kinds.get(p.id) === 'duck' && isWanderTick(f.tick, interval);
            if (wanders) {
              // One wander step, plus at most one slide step in the same Tick.
              expect(Math.abs(dCol)).toBeLessThanOrEqual(slid ? 2 : 1);
              if (dCol !== 0) duckMoved = true;
            } else if (slid) {
              const downhill = f.theta > 0 ? -1 : 1;
              expect([0, downhill]).toContain(dCol);
            } else {
              expect(dCol).toBe(0);
            }
          }

          // Centre of mass from this Frame's cells.
          expect(f.comX).toBe(
            centreOfMassX(loadsOf(design.parts, f.passengers, weights, f.cake)),
          );
        });
        if (duckMoved) runsWithDuckMove += 1;
      }),
      RUNS,
    );
    // Coverage sanity: ducks really wander in a fair share of runs (about
    // 15% of runs in sampling).
    expect(runsWithDuckMove).toBeGreaterThanOrEqual(5);
  });

  // Feature: boat-yard, Property 9: Spray exposure
  it('Property 9: a cat stays dry until it has stood in an exposed cell, and its wetness never decreases', () => {
    let runsWithWetCat = 0;
    fc.assert(
      fc.property(lively, (scenario) => {
        const { world, design } = scenario;
        const frames = framesOf(voyage(scenario));
        const kinds = kindsOf(world);
        let wetCat = false;
        for (const cat of design.passengers.filter((p) => kinds.get(p.id) === 'cat')) {
          // Spray at Tick t judges the cell the cat held at the end of Tick
          // t − 1 (cats never wander), so exposure "so far" includes the
          // design cell and the frames before t.
          let exposedSoFar = exposed(cat);
          let last = 0;
          for (const f of frames) {
            const wet = f.wetness[cat.id] ?? 0;
            expect(wet).toBeGreaterThanOrEqual(last);
            last = wet;
            if (!exposedSoFar) expect(wet).toBe(0);
            const here = f.passengers.find((p) => p.id === cat.id);
            if (here && exposed(here)) exposedSoFar = true;
            if (wet > 0) wetCat = true;
          }
        }
        if (wetCat) runsWithWetCat += 1;
      }),
      RUNS,
    );
    // Coverage sanity: cats really get wet in a fair share of runs.
    expect(runsWithWetCat).toBeGreaterThanOrEqual(5);
  });

  // Feature: boat-yard, Property 3: Outcome consistency (cat leap case)
  it('Property 3: a fallen cat either slid off or reached the panic wetness', () => {
    let leaps = 0;
    fc.assert(
      fc.property(lively, (scenario) => {
        const { world, design } = scenario;
        const result = voyage(scenario);
        if (result.reason !== 'passenger_fell') return;
        const id = result.fellPassengerId;
        if (id === undefined) throw new Error('passenger_fell without fellPassengerId');
        const frames = framesOf(result);
        const end = frames.at(-1);
        if (!end) throw new Error('no frames recorded');
        const kinds = kindsOf(world);
        expect(end.passengers.map((p) => p.id)).not.toContain(id);

        const slid = slideTicks(design, frames, kinds).get(id)?.has(result.endTick) === true;
        if (kinds.get(id) !== 'cat') {
          // Only cats leap; every other fall is a slide-off.
          expect(slid).toBe(true);
          return;
        }
        // Cats never wander, so the cat fell from its previous cell.
        expect(result.fellFrom).toEqual(
          previousCell(design, frames, frames.length - 1, id),
        );
        const wet = end.wetness[id] ?? 0;
        const panicked = wet >= PANIC_WETNESS;
        expect(slid || panicked).toBe(true);
        if (panicked) {
          // It would have leapt a Tick earlier otherwise.
          const before = frames.at(-2)?.wetness[id] ?? 0;
          expect(before).toBeLessThan(PANIC_WETNESS);
          leaps += 1;
        }
      }),
      { numRuns: 200 },
    );
    // Coverage sanity: the leap case is actually exercised (cat falls are
    // about 9% of runs in sampling).
    expect(leaps).toBeGreaterThanOrEqual(1);
  });
});
