import { CAKE_WET_LIMIT, CELL, LOGS, PHYSICS } from './constants';
import { mulDiv } from './fixed';
import type {
  BonusType,
  Level,
  PlacedPart,
  RaftDesign,
  RapidsSegment,
  ResolvedWorld,
} from './types';

// Daily_Twists and Bonus goals (Req 7.2-7.4, 7.8, 7.9).
//
// resolveWorld fills only the active twist's list, so every function here can
// run unconditionally: with another twist active the lists are empty and the
// functions return the Level's base values.
//
// Wind (Req 7.2): windAt adds the strength of every gust whose half-open Tick
// range [from, to) contains the Tick: `from` is the first gusty Tick and `to`
// the first calm one again. Wind acts only through Sails (thrust and tipping
// torque in physics.ts), so a raft without Sails ignores it.
//
// Rapids (Req 7.3): a segment covers the half-open river range
// [x0 × CELL, x1 × CELL) micro-cells. Inside it the wave amplitude is
// multiplied by ampMul and currentAdd is added to the current. The raft's
// current is sampled at the Grid centre; each Part's wave is sampled at its
// own column centre, and so is spray.
//
// Logs (Req 7.4): log i spawns on Tick spawnTick at river position x × CELL
// (its centre). From then on it floats downstream: every Tick, after the
// contact check, its centre moves by mulDiv(currentAt(centre), LOGS.DRIFT,
// PHYSICS.DRAG) micro-cells (half of a bare raft's settling speed with
// DRIFT = 500). The raft touches a log while its front edge (the right edge
// of the highest Part column, as for arrival) lies within the log's width,
// [centre − WIDTH/2, centre + WIDTH/2], measured with the positions at the
// start of the Tick. The first contact with each log halves vx (truncated
// toward zero) and subtracts LOGS.TIP from omega (a nose-down impulse) before
// integration. A log that was hit is marked and never pushes again, but keeps
// floating so the Replay can still draw it. A log that spawns behind the
// front edge is never touched. Speeds stay far below WIDTH per Tick, so the
// front edge cannot skip over a log between two Ticks.
//
// Bonus goals (Req 7.8, 7.9): evaluated once when the Voyage ends. A Failure
// never earns a Bonus. bonusAchieved never changes delivered, cost or
// moneySaved, so it cannot affect the Score.
// - cake_dry: the Cake was placed and its wetness stayed strictly below
//   CAKE_WET_LIMIT on every Tick.
// - full_house: every roster Passenger was loaded.
// - speedy: the raft arrived by Tick level.speedyTicks (inclusive); false
//   when the Level has no speedyTicks.

const HALF_LOG = LOGS.WIDTH / 2;

/** A spawned log. `index` is its position in world.logs. */
export type ActiveLog = { index: number; x: number; hit: boolean };

// ------------------------------------------------------------- wind/rapids

/** The rapids segment containing river position x (micro-cells), if any. */
export function rapidsAt(
  world: ResolvedWorld,
  x: number,
): RapidsSegment | undefined {
  return world.rapids.find((s) => x >= s.x0 * CELL && x < s.x1 * CELL);
}

/** Wave amplitude at river position x: the Level amplitude, times ampMul inside rapids. */
export function waveAmpAt(world: ResolvedWorld, x: number): number {
  const amp = world.level.waves.amp;
  const segment = rapidsAt(world, x);
  return segment ? amp * segment.ampMul : amp;
}

/** Base wind plus every gust active at this Tick (gusts are empty unless the Wind twist is active). */
export function windAt(world: ResolvedWorld, tick: number): number {
  let wind = world.level.baseWind;
  for (const gust of world.gusts) {
    if (tick >= gust.from && tick < gust.to) {
      wind += gust.strength;
    }
  }
  return wind;
}

/** Level current plus the rapids boost when x (micro-cells) is inside a rapids segment. */
export function currentAt(world: ResolvedWorld, x: number): number {
  return world.level.current + (rapidsAt(world, x)?.currentAdd ?? 0);
}

// -------------------------------------------------------------------- logs

/** Distance from the Grid's left edge to the raft's front edge, micro-cells. */
export function frontOffsetOf(parts: readonly PlacedPart[]): number {
  let max = 0;
  for (const part of parts) {
    if (part.col > max) max = part.col;
  }
  return (max + 1) * CELL;
}

/** Drift of a log centred at x this Tick, micro-cells. */
export function logDrift(world: ResolvedWorld, x: number): number {
  return mulDiv(currentAt(world, x), LOGS.DRIFT, PHYSICS.DRAG);
}

/** Adds the logs whose spawnTick is this Tick, in world.logs order. */
export function spawnLogs(
  logs: readonly ActiveLog[],
  world: ResolvedWorld,
  tick: number,
): readonly ActiveLog[] {
  let next: ActiveLog[] | undefined;
  world.logs.forEach((spawn, index) => {
    if (spawn.spawnTick === tick) {
      next ??= [...logs];
      next.push({ index, x: spawn.x * CELL, hit: false });
    }
  });
  return next ?? logs;
}

/** Whether a raft front edge at `front` touches a log centred at `logX`. */
export function touchesLog(front: number, logX: number): boolean {
  return front >= logX - HALF_LOG && front <= logX + HALF_LOG;
}

export type LogContact = {
  logs: readonly ActiveLog[];
  /** Logs hit for the first time this Tick. */
  hits: number;
};

/** Marks every not-yet-hit log the front edge touches this Tick. */
export function contactLogs(
  logs: readonly ActiveLog[],
  front: number,
): LogContact {
  let hits = 0;
  const next = logs.map((log) => {
    if (log.hit || !touchesLog(front, log.x)) return log;
    hits += 1;
    return { ...log, hit: true };
  });
  return hits === 0 ? { logs, hits } : { logs: next, hits };
}

/** Applies `hits` first-contact impulses: each halves vx and tips the nose down by LOGS.TIP. */
export function logImpulse(
  vx: number,
  omega: number,
  hits: number,
): { vx: number; omega: number } {
  let v = vx;
  let w = omega;
  for (let i = 0; i < hits; i++) {
    v = Math.trunc(v / 2);
    w -= LOGS.TIP;
  }
  return { vx: v, omega: w };
}

/** Moves every spawned log downstream by its drift. */
export function advanceLogs(
  logs: readonly ActiveLog[],
  world: ResolvedWorld,
): readonly ActiveLog[] {
  if (logs.length === 0) return logs;
  return logs.map((log) => ({ ...log, x: log.x + logDrift(world, log.x) }));
}

// ----------------------------------------------------------------- bonuses

export type BonusInput = {
  bonus: BonusType;
  level: Pick<Level, 'roster' | 'speedyTicks'>;
  design: Pick<RaftDesign, 'passengers' | 'cake'>;
  success: boolean;
  endTick: number;
  /** Highest Cake wetness over the Voyage (wetness never decreases, so the final value). */
  maxCakeWetness: number;
};

/** Whether the day's Bonus goal was achieved. Always false for a Failure. */
export function bonusAchieved(input: BonusInput): boolean {
  if (!input.success) return false;
  switch (input.bonus) {
    case 'cake_dry':
      return input.design.cake !== undefined && input.maxCakeWetness < CAKE_WET_LIMIT;
    case 'full_house': {
      const loaded = new Set(input.design.passengers.map((p) => p.id));
      return input.level.roster.every((entry) => loaded.has(entry.id));
    }
    case 'speedy':
      return (
        input.level.speedyTicks !== undefined &&
        input.endTick <= input.level.speedyTicks
      );
  }
}
