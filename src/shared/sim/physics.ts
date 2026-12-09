import {
  CAKE_WEIGHT,
  CELL,
  GRID_CENTRE,
  GRID_ROWS,
  PART_STATS,
  PASSENGER_STATS,
  PHYSICS,
} from './constants';
import { clamp, mulDiv } from './fixed';
import { SINE_SCALE, SINE_TABLE_SIZE, sinLookup } from './sineTable';
import {
  advanceLogs,
  contactLogs,
  currentAt,
  frontOffsetOf,
  logImpulse,
  spawnLogs,
  waveAmpAt,
  windAt,
  type ActiveLog,
} from './twists';
import type {
  Cell,
  Level,
  PartType,
  PlacedPart,
  PlacedPassenger,
  RaftDesign,
  ResolvedWorld,
} from './types';

// Twist environment functions live in twists.ts; re-exported for callers of
// this module.
export { currentAt, windAt } from './twists';

// Integer-only physics step (design: "Per-Tick step", steps 1-6).
//
// Every value is an integer. Products go through mulDiv, which truncates
// toward zero; truncation toward zero keeps mirrored inputs exactly negated,
// and every lever arm is measured from the Grid centre so columns c and 7 − c
// have exactly opposite arms. Overflow bounds are listed next to PHYSICS in
// constants.ts.
//
// Steps 7 (traits.ts and slides.ts) and 8-9 (outcome and warning, task 1.8) are not
// part of this module. Logs (twists.ts) spawn at the start of the step, a
// first contact halves vx and tips the nose down after steps 4-5, and the
// logs drift downstream in step 6.

const MICRO = 1_000_000;
const HALF_CELL = CELL / 2;

/** Dynamic raft state between Ticks. Never mutated; stepPhysics returns a new one. */
export type RaftState = {
  /** Index of the next Tick to simulate. */
  tick: number;
  /** World position of the Grid's left edge (rear of column 0), micro-cells. */
  x: number;
  /** Bottom of row 0 relative to the still waterline, micro-cells, + is up. */
  y: number;
  /** Tilt in µrad, + is nose (high column) up. */
  theta: number;
  /** Micro-cells per Tick. */
  vx: number;
  vy: number;
  /** µrad per Tick. */
  omega: number;
  /** Centre of mass used by the last step, micro-cells from the Grid's left edge. */
  comX: number;
  /** Σ submerged depth × 1000 / (parts × CELL) from the last step. */
  submersionPermille: number;
  parts: readonly PlacedPart[];
  /** Passengers still aboard and their current cells. */
  passengers: readonly PlacedPassenger[];
  cake?: Cell;
  /** Roster id → weight. */
  passengerWeights: Readonly<Record<string, number>>;
  wetness: Readonly<Record<string, number>>;
  cakeWetness: number;
  /** Passenger id → consecutive Ticks over its grip (used by task 1.8). */
  slideTimers: Readonly<Record<string, number>>;
  /** Spawned logs: centre positions (micro-cells) and whether each was hit. */
  logs: readonly ActiveLog[];
};

/** Something with weight standing in a Grid cell: a Part, Passenger or the Cake. */
export type Load = { col: number; row: number; weight: number };

export type Env = {
  /** Signed wind force per Sail, F units (+ pushes forward). */
  wind: number;
  /** Current force on the raft, F units. */
  current: number;
  /** Water surface height at the queried x, micro-cells relative to the still waterline. */
  wave: number;
};

// ---------------------------------------------------------------- geometry

/** Lever arm of a column's centre from the Grid centre, micro-cells. Exactly antisymmetric: arm(c) = −arm(7 − c). */
export function cellArm(col: number): number {
  return (2 * col + 1) * HALF_CELL - GRID_CENTRE;
}

/** Every weighted item on the raft. */
export function loadsOf(
  parts: readonly PlacedPart[],
  passengers: readonly PlacedPassenger[],
  passengerWeights: Readonly<Record<string, number>>,
  cake?: Cell,
): Load[] {
  const loads: Load[] = parts.map((p) => ({
    col: p.col,
    row: p.row,
    weight: PART_STATS[p.type].weight,
  }));
  for (const p of passengers) {
    loads.push({ col: p.col, row: p.row, weight: passengerWeights[p.id] ?? 0 });
  }
  if (cake) {
    loads.push({ col: cake.col, row: cake.row, weight: CAKE_WEIGHT });
  }
  return loads;
}

export function totalWeight(loads: readonly Load[]): number {
  let total = 0;
  for (const load of loads) {
    total += load.weight;
  }
  return total;
}

/**
 * Horizontal centre of mass in micro-cells from the Grid's left edge,
 * truncated toward the Grid centre. The Grid centre when there is no weight.
 */
export function centreOfMassX(loads: readonly Load[]): number {
  const weight = totalWeight(loads);
  if (weight === 0) {
    return GRID_CENTRE;
  }
  let moment = 0;
  for (const load of loads) {
    moment += load.weight * cellArm(load.col);
  }
  return GRID_CENTRE + mulDiv(moment, 1, weight);
}

/** Moment of inertia about the centre of mass, weight × milli-cells². */
export function inertiaAbout(loads: readonly Load[], comArm: number): number {
  let inertia = 0;
  for (const load of loads) {
    const armMilli = mulDiv(cellArm(load.col) - comArm, 1, 1000);
    inertia += load.weight * (armMilli * armMilli + PHYSICS.INERTIA_BASE);
  }
  return inertia;
}

/** Roster id → Passenger weight for a Level. */
export function passengerWeightsFor(level: Level): Record<string, number> {
  const weights: Record<string, number> = {};
  for (const entry of level.roster) {
    weights[entry.id] = PASSENGER_STATS[entry.kind].weight;
  }
  return weights;
}

// ------------------------------------------------------------- environment

/**
 * Water surface height at river position x (micro-cells) and Tick:
 * amp(x) × sin((x × k / CELL + tick × w + seedPhase) steps) with the integer
 * sine table. amp(x) includes the Rapids multiplier (twists.ts).
 */
export function waveAt(world: ResolvedWorld, x: number, tick: number): number {
  const { k, w } = world.level.waves;
  const amplitude = waveAmpAt(world, x);
  if (amplitude === 0) {
    return 0;
  }
  const index =
    mulDiv(x, k, CELL) + tick * w + (world.seed % SINE_TABLE_SIZE);
  return mulDiv(amplitude, sinLookup(index), SINE_SCALE);
}

/** Step 1: wind and current for the raft, wave height at x. */
export function envAt(world: ResolvedWorld, x: number, tick: number): Env {
  return {
    wind: windAt(world, tick),
    current: currentAt(world, x),
    wave: waveAt(world, x, tick),
  };
}

// --------------------------------------------------------------- buoyancy

/** Bottom of a Part with the small-angle tilt approximation, micro-cells. */
export function partBottom(
  y: number,
  row: number,
  arm: number,
  theta: number,
): number {
  return y + row * CELL + mulDiv(arm, theta, MICRO);
}

/** Submerged depth of a one-cell Part, clamped to [0, CELL]. */
export function submergedDepth(waterLevel: number, bottom: number): number {
  return clamp(waterLevel - bottom, 0, CELL);
}

/** Buoyant force of a Part in F units for a submerged depth. */
export function partBuoyancy(type: PartType, sub: number): number {
  return mulDiv(PART_STATS[type].buoyancy * PHYSICS.FORCE_SCALE, sub, CELL);
}

// ------------------------------------------------------------------ sails

/** Forward thrust in F units from sailCount Sails, proportional to the signed wind (Req 2.4). */
export function sailThrust(wind: number, sailCount: number): number {
  return mulDiv(wind * sailCount, PHYSICS.THRUST, 1000);
}

/**
 * Tipping torque (weight × micro-cells) from one Sail in `row`, proportional
 * to the wind and the Sail's height above the waterline row (Req 2.5).
 * Forward wind pushes the top of the raft forward, so the nose dips
 * (negative torque).
 */
export function sailTipTorque(wind: number, row: number): number {
  return mulDiv(-wind, row * PHYSICS.TIP, 1);
}

// ------------------------------------------------------------------ state

/** Total still-water buoyancy (F) and submerged depth with the raft level at height y. */
function stillWater(
  parts: readonly PlacedPart[],
  y: number,
): { buoyancy: number; sub: number } {
  let buoyancy = 0;
  let sub = 0;
  for (const part of parts) {
    const depth = submergedDepth(0, y + part.row * CELL);
    buoyancy += partBuoyancy(part.type, depth);
    sub += depth;
  }
  return { buoyancy, sub };
}

function submersionPermille(sub: number, partCount: number): number {
  return partCount === 0 ? 0 : mulDiv(sub, 1000, partCount * CELL);
}

/**
 * Highest y at which still-water buoyancy carries the weight (binary search
 * over integers). A raft that cannot float starts at the waterline (y = 0)
 * and sinks from there.
 */
export function equilibriumY(
  parts: readonly PlacedPart[],
  weight: number,
): number {
  const needed = weight * PHYSICS.FORCE_SCALE;
  let lo = -GRID_ROWS * CELL;
  let hi = 0;
  if (needed <= 0 || stillWater(parts, lo).buoyancy < needed) {
    return 0;
  }
  // Invariant: buoyancy(lo) ≥ needed > buoyancy(hi).
  while (hi - lo > 1) {
    const mid = lo + Math.trunc((hi - lo) / 2);
    if (stillWater(parts, mid).buoyancy >= needed) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** The raft at the start dock, level and at rest at its still-water equilibrium. */
export function initialState(
  design: RaftDesign,
  world: ResolvedWorld,
): RaftState {
  const passengerWeights = passengerWeightsFor(world.level);
  const loads = loadsOf(
    design.parts,
    design.passengers,
    passengerWeights,
    design.cake,
  );
  const y = equilibriumY(design.parts, totalWeight(loads));
  const wetness: Record<string, number> = {};
  const slideTimers: Record<string, number> = {};
  for (const p of design.passengers) {
    wetness[p.id] = 0;
    slideTimers[p.id] = 0;
  }
  return {
    tick: 0,
    x: 0,
    y,
    theta: 0,
    vx: 0,
    vy: 0,
    omega: 0,
    comX: centreOfMassX(loads),
    submersionPermille: submersionPermille(
      stillWater(design.parts, y).sub,
      design.parts.length,
    ),
    parts: design.parts,
    passengers: design.passengers,
    ...(design.cake ? { cake: design.cake } : {}),
    passengerWeights,
    wetness,
    cakeWetness: 0,
    slideTimers,
    logs: [],
  };
}

/**
 * Advances the raft by one Tick (steps 1-6 of the design). Pure: the input
 * state is not modified and the result shares its unchanged arrays.
 */
export function stepPhysics(state: RaftState, world: ResolvedWorld): RaftState {
  const t = state.tick;

  // Centre of mass from the current cells, so trait moves take effect at once.
  const loads = loadsOf(
    state.parts,
    state.passengers,
    state.passengerWeights,
    state.cake,
  );
  const weight = totalWeight(loads);
  const massF = Math.max(weight, 1) * PHYSICS.FORCE_SCALE;
  const comX = centreOfMassX(loads);
  const comArm = comX - GRID_CENTRE;

  // 1. Environment for the raft as a whole, measured at the Grid centre.
  const wind = windAt(world, t);
  const current = currentAt(world, state.x + GRID_CENTRE);

  // 2. Per-Part submersion and buoyancy; Sail tipping torque.
  let buoyancy = 0;
  let buoyancyTorque = 0;
  let subTotal = 0;
  let sailCount = 0;
  let sailTorque = 0;
  for (const part of state.parts) {
    const arm = cellArm(part.col) - comArm;
    const bottom = partBottom(state.y, part.row, arm, state.theta);
    const water = waveAt(world, state.x + (2 * part.col + 1) * HALF_CELL, t);
    const sub = submergedDepth(water, bottom);
    const force = partBuoyancy(part.type, sub);
    buoyancy += force;
    buoyancyTorque += mulDiv(force, arm, PHYSICS.FORCE_SCALE);
    subTotal += sub;
    if (part.type === 'sail') {
      sailCount += 1;
      sailTorque += sailTipTorque(wind, part.row);
    }
  }

  // 3. Vertical force and velocity.
  const fy = buoyancy - weight * PHYSICS.FORCE_SCALE;
  const vy =
    state.vy +
    mulDiv(fy, PHYSICS.K_Y, massF) -
    mulDiv(state.vy, PHYSICS.DAMP_Y, 1000);

  // 4. Torque about the centre of mass: buoyancy against weight, plus Sails.
  let weightTorque = 0;
  for (const load of loads) {
    weightTorque += load.weight * (cellArm(load.col) - comArm);
  }
  const torque = buoyancyTorque - weightTorque + sailTorque;
  const inertia = Math.max(inertiaAbout(loads, comArm), 1);
  const omega =
    state.omega +
    mulDiv(torque, PHYSICS.K_R, inertia) -
    mulDiv(state.omega, PHYSICS.DAMP_R, 1000);

  // 5. Forward force: current plus Sail thrust minus water drag.
  const fx =
    current +
    sailThrust(wind, sailCount) -
    mulDiv(state.vx, PHYSICS.DRAG, 1000);
  const vxFree = state.vx + mulDiv(fx, PHYSICS.K_X, massF);

  // Logs (twists.ts): spawn this Tick's logs, then a first contact with the
  // front edge at the start-of-Tick position halves vx and tips the nose down.
  const spawned = spawnLogs(state.logs, world, t);
  const contact = contactLogs(spawned, state.x + frontOffsetOf(state.parts));
  const { vx, omega: omegaHit } = logImpulse(vxFree, omega, contact.hits);

  // 6. Integrate (semi-implicit Euler) and let the logs drift.
  return {
    ...state,
    tick: t + 1,
    x: state.x + vx,
    y: state.y + vy,
    theta: clamp(state.theta + omegaHit, -PHYSICS.MAX_THETA, PHYSICS.MAX_THETA),
    vx,
    vy,
    omega: omegaHit,
    comX,
    submersionPermille: submersionPermille(subTotal, state.parts.length),
    logs: advanceLogs(contact.logs, world),
  };
}
