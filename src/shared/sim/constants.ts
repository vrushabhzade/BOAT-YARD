import type { PartType, PassengerKind, Trait } from './types';

// Initial values from the design; tuned during later tasks. The golden Level
// file (task 5.5) makes any change visible in review.

export const TICKS_PER_SECOND = 60;
export const GRID_COLS = 8;
export const GRID_ROWS = 4;

/** Micro-cells per Grid cell. */
export const CELL = 1_000_000;

/** Submersion at or above this (‰) is Sank. */
export const SINK_PERMILLE = 950;
/** Submersion at or above this (‰, 75% of SINK_PERMILLE) is Warning_State. */
export const WARN_PERMILLE = 712;
/** |theta| at or above this fraction (‰) of the tilt limit is Warning_State. */
export const WARN_TILT_PERMILLE = 750;

export type PartStats = {
  cost: number;
  weight: number;
  /** Buoyancy when fully submerged. */
  buoyancy: number;
};

export const PART_TYPES: readonly PartType[] = Object.freeze([
  'plank',
  'barrel',
  'sail',
]);

export const PART_STATS: Readonly<Record<PartType, Readonly<PartStats>>> =
  Object.freeze({
    plank: Object.freeze({ cost: 3, weight: 4, buoyancy: 6 }),
    barrel: Object.freeze({ cost: 8, weight: 3, buoyancy: 20 }),
    sail: Object.freeze({ cost: 6, weight: 2, buoyancy: 0 }),
  });

export type PassengerStats = { weight: number; trait: Trait | null };

export const PASSENGER_KINDS: readonly PassengerKind[] = Object.freeze([
  'bunny',
  'frog',
  'duck',
  'cat',
  'elephant',
]);

export const PASSENGER_STATS: Readonly<
  Record<PassengerKind, Readonly<PassengerStats>>
> = Object.freeze({
  bunny: Object.freeze({ weight: 4, trait: null }),
  frog: Object.freeze({ weight: 4, trait: null }),
  duck: Object.freeze({ weight: 2, trait: 'wandering' }),
  cat: Object.freeze({ weight: 4, trait: 'spray_shy' }),
  elephant: Object.freeze({ weight: 16, trait: 'heavy' }),
});

/**
 * Grip in µrad: a Passenger whose |theta| is strictly above its grip for
 * SLIDE_TICKS consecutive Ticks slides one cell downhill (task 1.8).
 * Initial values; Level tuning in task 5.5 may adjust them.
 */
export const PASSENGER_GRIP: Readonly<Record<PassengerKind, number>> =
  Object.freeze({
    bunny: 350_000,
    frog: 400_000,
    duck: 300_000,
    cat: 400_000,
    elephant: 450_000,
  });

/** Consecutive over-grip Ticks before a Passenger slides one cell. */
export const SLIDE_TICKS = 30;

/** Bonus cake: adds weight and tracks wetness, never counts as a Passenger. */
export const CAKE_WEIGHT = 2;

/**
 * Spray (task 5.1, Req 6.2). Each Tick a Spray_Shy Passenger (and the Cake)
 * in an exposed cell gains mulDiv(|wave height|, SPRAY_K, CELL) wetness,
 * where the wave height is in micro-cells at that cell's river position.
 * A 0.15-cell swell (amp 150_000) adds about 96 per Tick on average.
 */
export const SPRAY_K = 1000;

/**
 * A Spray_Shy Passenger leaps off when its wetness reaches this value
 * (Req 6.3): about 5 exposed seconds in a 0.15-cell swell.
 */
export const PANIC_WETNESS = 30_000;

/**
 * The Cake counts as dry for the cake_dry Bonus while its wetness stays
 * strictly below this value (evaluated in task 5.3).
 */
export const CAKE_WET_LIMIT = 20_000;

/**
 * Logs twist (task 5.3, Req 7.4). A log is a floating obstacle centred on its
 * river position.
 * - WIDTH: horizontal extent in micro-cells; the raft touches a log while its
 *   front edge lies within [centre − WIDTH/2, centre + WIDTH/2].
 * - DRIFT: a log floats downstream at mulDiv(current, DRIFT, PHYSICS.DRAG)
 *   micro-cells per Tick, i.e. DRIFT ‰ of the speed a bare raft settles at
 *   in that current (current × 1000 / DRAG). 500 is half that speed, so a
 *   raft riding the current catches up with logs ahead of it.
 * - TIP: nose-down angular impulse in µrad per Tick, subtracted from omega
 *   once per log on first contact (the raft's vx is also halved).
 */
export const LOGS = Object.freeze({
  WIDTH: CELL,
  DRIFT: 500,
  TIP: 8000,
});

/** Horizontal centre of the Grid in micro-cells; all lever arms are measured from here. */
export const GRID_CENTRE = (GRID_COLS * CELL) / 2;

/**
 * Physics tuning (task 1.7). Level tuning in task 5.5 may adjust these; the
 * golden Level file makes any change visible.
 *
 * Units:
 * - Force units (F): 1 weight unit = FORCE_SCALE F. Buoyancy, wind, current
 *   and drag are all in F so that truncation stays fine-grained.
 * - Torque: weight × micro-cells (equivalently F × milli-cells).
 * - Inertia: weight × milli-cells², so that squared arms stay small.
 * - Velocities: micro-cells per Tick and µrad per Tick.
 *
 * Overflow bounds (|a·b| must stay below 2^53 ≈ 9.0e15). With at most 32
 * Parts plus 6 loads, |arm| ≤ 8e6 µcells and |theta| ≤ MAX_THETA:
 * - arm × theta ≤ 8e6 × 1.6e6 ≈ 1.3e13
 * - buoyancy F × sub ≤ 2e4 × 1e6 = 2e10; B × arm ≤ 2e4 × 8e6 = 1.6e11
 * - |torque| ≤ 38 × 2e4 × 8e3 + sail terms ≈ 1e10; torque × K_R ≈ 6e13
 * - Fy × K_Y ≤ 6.4e5 × 5444 ≈ 3.5e9
 * - inertia ≤ 38 × 16 × (8e3)² ≈ 3.9e10 (a sum, not a product)
 * Wind, current and wave amplitude from Levels are expected below 1e6.
 */
export const PHYSICS = Object.freeze({
  /** F per weight unit. */
  FORCE_SCALE: 1000,
  /** Vertical gain: gravity in µcells/Tick² (≈ 9.8 m/s² for a 0.5 m cell). */
  K_Y: 5444,
  /** Rotational gain (same gravity constant; α[µrad/Tick²] = τ·K_R / I). */
  K_R: 5444,
  /** Horizontal gain: a[µcells/Tick²] = Fx·K_X / (weight × FORCE_SCALE). */
  K_X: 5444,
  /** Vertical velocity damping, ‰ per Tick. */
  DAMP_Y: 50,
  /** Angular velocity damping, ‰ per Tick. */
  DAMP_R: 50,
  /** Water drag: F_drag = vx × DRAG / 1000 (F per µcell/Tick, in ‰). */
  DRAG: 100,
  /** Forward thrust per Sail as ‰ of the wind force. */
  THRUST: 1000,
  /** Sail tipping torque per (wind F × Sail row), in weight·µcells. 1000 is the plain lever-arm value. */
  TIP: 5000,
  /** Own inertia of each Part and load in weight·milli-cells² (a 1-cell block: 1000²/12). */
  INERTIA_BASE: 83_333,
  /** Tilt is clamped to ±π/2 µrad; the raft has long since tipped over by then. */
  MAX_THETA: 1_570_796,
});
