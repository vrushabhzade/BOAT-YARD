import { cellKey, partMap, standSupported } from '../rules/validate';
import {
  CELL,
  GRID_COLS,
  PANIC_WETNESS,
  PASSENGER_STATS,
  SPRAY_K,
} from './constants';
import { mulDiv } from './fixed';
import { waveAt, type RaftState } from './physics';
import type { Fall } from './slides';
import type { Cell, Level, PlacedPassenger, ResolvedWorld, Trait } from './types';

// Passenger Traits (design: "Per-Tick step", step 7; Req 6.1-6.6).
//
// - Heavy (elephant): only a weight. PASSENGER_STATS gives the elephant
//   16 against 4 for a Passenger without a Trait, and physics reads weights
//   through passengerWeightsFor, so nothing happens here (Req 6.1).
// - Wandering (duck), applyWander: on Ticks t > 0 with t % wanderInterval
//   === 0, each duck in design order tries the two cells beside it in the
//   same row. Duck number i (counting ducks only, in design order) tries
//   left then right when (i + t / wanderInterval) is even, and right then
//   left when it is odd, so ducks alternate directions without a PRNG. A
//   target must be on the Grid, hold no Part, Passenger or Cake, and have a
//   Plank directly beneath. The duck takes the first free target or stays
//   put when neither is free (Req 6.4, 6.5). Each move updates the
//   occupancy seen by later ducks in the same Tick.
// - Spray_Shy (cat), applySpray: a cell is exposed when it is in column 0,
//   column 7 or row 1 (the row directly above the waterline row 0). While a
//   cat occupies an exposed cell its wetness grows each Tick by
//   mulDiv(|wave|, SPRAY_K, CELL), where |wave| is the absolute water surface
//   height (micro-cells) from waveAt at the river position of that cell's
//   centre for this Tick. Calm water (amp 0) gives 0. Wetness never
//   decreases. A cat whose wetness reaches PANIC_WETNESS leaps off: it
//   leaves the raft and is reported as a fall from its cell (Req 6.2, 6.3).
//   The Cake gains wetness by the same rule but never leaves.
//
// Order within one Tick (simulate.ts): physics → wander → spray → slides →
// failure flags → arrival. Wandering before spray means a duck's move and a
// cat's exposure are judged on the same, final cells of the Tick; spray
// before slides means a cat that leapt cannot also slide. The physics step
// recomputes the centre of mass from the current cells at the start of every
// Tick, and simulate records each Frame's comX from that Frame's cells, so a
// duck move shows in the same Tick's Frame and drives the next Tick's
// torque (Req 6.6).

const HALF_CELL = CELL / 2;

/** Roster id → Trait (null for Passengers without one). */
export function traitsFor(level: Level): Record<string, Trait | null> {
  const traits: Record<string, Trait | null> = {};
  for (const entry of level.roster) {
    traits[entry.id] = PASSENGER_STATS[entry.kind].trait;
  }
  return traits;
}

/** Spray-exposed cells: the outermost columns and the row directly above the waterline row. */
export function isExposed(cell: Cell): boolean {
  return cell.col === 0 || cell.col === GRID_COLS - 1 || cell.row === 1;
}

/**
 * Wetness gained this Tick by something in `cell`: 0 unless the cell is
 * exposed, otherwise proportional to the absolute wave height at the cell's
 * river position.
 */
export function sprayGain(
  world: ResolvedWorld,
  raftX: number,
  cell: Cell,
  tick: number,
): number {
  if (!isExposed(cell)) return 0;
  const wave = waveAt(world, raftX + (2 * cell.col + 1) * HALF_CELL, tick);
  return mulDiv(Math.abs(wave), SPRAY_K, CELL);
}

/** Left then right, or right then left, for duck number duckIndex on interval Tick t. */
export function wanderOrder(
  duckIndex: number,
  tick: number,
  wanderInterval: number,
): readonly [number, number] {
  return (duckIndex + Math.trunc(tick / wanderInterval)) % 2 === 0
    ? [-1, 1]
    : [1, -1];
}

/** Whether Tick t is a Wandering move Tick. */
export function isWanderTick(tick: number, wanderInterval: number): boolean {
  return wanderInterval > 0 && tick > 0 && tick % wanderInterval === 0;
}

/** Moves Wandering Passengers on wander Ticks; returns the input state when nothing moves. */
export function applyWander(
  state: RaftState,
  traits: Readonly<Record<string, Trait | null>>,
  wanderInterval: number,
  tick: number,
): RaftState {
  if (!isWanderTick(tick, wanderInterval)) return state;
  if (!state.passengers.some((p) => traits[p.id] === 'wandering')) return state;

  const partAt = partMap(state.parts);
  const occupied = new Set<string>();
  for (const p of state.passengers) occupied.add(cellKey(p));
  if (state.cake) occupied.add(cellKey(state.cake));

  const passengers: PlacedPassenger[] = [];
  let duckIndex = 0;
  let moved = false;
  for (const p of state.passengers) {
    if (traits[p.id] !== 'wandering') {
      passengers.push(p);
      continue;
    }
    let next: PlacedPassenger = p;
    for (const dir of wanderOrder(duckIndex, tick, wanderInterval)) {
      const target = { col: p.col + dir, row: p.row };
      const key = cellKey(target);
      if (
        target.col >= 0 &&
        target.col < GRID_COLS &&
        !partAt.has(key) &&
        !occupied.has(key) &&
        standSupported(partAt, target)
      ) {
        occupied.delete(cellKey(p));
        occupied.add(key);
        next = { id: p.id, col: target.col, row: target.row };
        moved = true;
        break;
      }
    }
    passengers.push(next);
    duckIndex += 1;
  }
  return moved ? { ...state, passengers } : state;
}

export type SprayResult = {
  state: RaftState;
  /** Spray_Shy Passengers that leapt off this Tick, in design order. */
  falls: Fall[];
};

/** Adds spray wetness to Spray_Shy Passengers and the Cake; panicked Passengers leap off. */
export function applySpray(
  state: RaftState,
  world: ResolvedWorld,
  traits: Readonly<Record<string, Trait | null>>,
  tick: number,
): SprayResult {
  const falls: Fall[] = [];
  let wetness: Record<string, number> | undefined;
  const passengers: PlacedPassenger[] = [];
  for (const p of state.passengers) {
    if (traits[p.id] !== 'spray_shy') {
      passengers.push(p);
      continue;
    }
    const gain = sprayGain(world, state.x, p, tick);
    const wet = (state.wetness[p.id] ?? 0) + gain;
    if (gain > 0) {
      wetness ??= { ...state.wetness };
      wetness[p.id] = wet;
    }
    if (wet >= PANIC_WETNESS) {
      falls.push({ id: p.id, from: { col: p.col, row: p.row } });
    } else {
      passengers.push(p);
    }
  }
  const cakeGain = state.cake ? sprayGain(world, state.x, state.cake, tick) : 0;

  if (wetness === undefined && falls.length === 0 && cakeGain === 0) {
    return { state, falls };
  }
  return {
    state: {
      ...state,
      passengers: falls.length > 0 ? passengers : state.passengers,
      wetness: wetness ?? state.wetness,
      cakeWetness: state.cakeWetness + cakeGain,
    },
    falls,
  };
}
