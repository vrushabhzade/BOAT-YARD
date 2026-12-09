import { partCost } from '../rules/score';
import { bonusAchieved, frontOffsetOf } from './twists';
import { isSunk, isTipped, isWarning, resolveFailure } from './outcome';
import {
  centreOfMassX,
  initialState,
  loadsOf,
  stepPhysics,
  type RaftState,
} from './physics';
import { applySlides, gripsFor, type Fall } from './slides';
import { applySpray, applyWander, traitsFor } from './traits';
import type {
  Frame,
  RaftDesign,
  ResolvedWorld,
  RunResult,
  RunSummary,
} from './types';

// The fixed-Tick Voyage loop (Req 4.1, 4.6, 4.8, 5.1-5.9).
//
// `design` must already have passed validateDesign for this world's Level
// and config; simulate does not re-validate. For any validated design it
// terminates within level.tickLimit Ticks and never throws.
//
// Each Tick t = 0 .. tickLimit − 1:
// 1. stepPhysics (design steps 1-6).
// 2. Traits (traits.ts): Wandering moves, then Spray_Shy wetness, Cake
//    wetness and panic leaps.
// 3. Passenger slides and falls from sustained tilt (slides.ts).
// 4. Failure flags; resolveFailure picks one reason by priority. A cat leap
//    and a slide-off both count as a fall; when both happen in one Tick the
//    leap (processed first) is the reported fall.
// 5. Arrival, only when no failure holds: the front edge (the right edge of
//    the highest Part column) is at or past the Far_Dock. A Tick with both
//    a failure and arrival is a Failure; that includes arriving on the last
//    Tick, which reports out_of_time.
//
// Bonus (twists.ts bonusAchieved): evaluated once on Success from
// world.config.bonus; a Failure never earns it, and it never changes
// delivered, cost or moneySaved (Req 7.8, 7.9).
//
// Frames: when requested, one Frame per simulated Tick, recorded after
// steps 1-3, so frames[i].tick === i and the last Frame is the ending Tick.
// Each Frame's comX is computed from that Frame's cells, so a duck move or
// slide shows in the same Tick (Req 6.6).
// The start-dock state before Tick 0 is not a Frame; initialState() gives it.

export type SimulateOptions = { frames?: boolean };

function frameOf(state: RaftState, tick: number, warn: boolean): Frame {
  const comX = centreOfMassX(
    loadsOf(state.parts, state.passengers, state.passengerWeights, state.cake),
  );
  return {
    tick,
    x: state.x,
    y: state.y,
    theta: state.theta,
    comX,
    passengers: state.passengers.map((p) => ({
      id: p.id,
      col: p.col,
      row: p.row,
    })),
    ...(state.cake ? { cake: { col: state.cake.col, row: state.cake.row } } : {}),
    warn,
    submersionPermille: state.submersionPermille,
    wetness: { ...state.wetness },
    cakeWetness: state.cakeWetness,
    // Seasick is derived by the Client reactions (task 5.6).
    seasick: false,
    // Every spawned log, hit or not, so the Replay keeps drawing it.
    logs: state.logs.map((log) => log.x),
  };
}

/** Runs one Voyage of a validated design. Frames are recorded only when opts.frames is true. */
export function simulate(
  design: RaftDesign,
  world: ResolvedWorld,
  opts: SimulateOptions = {},
): RunResult {
  const level = world.level;
  const record = opts.frames === true;
  const frames: Frame[] = [];
  const grips = gripsFor(level);
  const traits = traitsFor(level);
  const frontOffset = frontOffsetOf(design.parts);
  const lastTick = Math.max(level.tickLimit, 1) - 1;

  const cost = partCost(design);
  const base = {
    cost,
    moneySaved: world.budget - cost,
    partCount: design.parts.length,
  };

  let state = initialState(design, world);
  // Cake wetness never decreases, but the maximum is tracked explicitly so
  // cake_dry means "below the limit on every Tick".
  let maxCakeWetness = state.cakeWetness;
  for (let t = 0; ; t++) {
    state = stepPhysics(state, world);
    state = applyWander(state, traits, level.wanderInterval, t);
    const sprayed = applySpray(state, world, traits, t);
    const slid = applySlides(sprayed.state, grips);
    state = slid.state;
    if (state.cakeWetness > maxCakeWetness) maxCakeWetness = state.cakeWetness;
    // A cat leap is processed before slides, so it is reported first.
    const fall: Fall | undefined = sprayed.falls[0] ?? slid.falls[0];

    const reason = resolveFailure({
      sank: isSunk(state.submersionPermille),
      tipped: isTipped(state.theta, level.tiltLimit),
      fell: fall !== undefined,
      timeout: t === lastTick,
    });
    const arrived =
      reason === undefined && state.x + frontOffset >= world.farDock;

    if (record) {
      frames.push(
        frameOf(
          state,
          t,
          isWarning(state.submersionPermille, state.theta, level.tiltLimit),
        ),
      );
    }

    if (reason !== undefined) {
      return {
        outcome: 'failure',
        reason,
        ...(reason === 'passenger_fell' && fall !== undefined
          ? { fellPassengerId: fall.id, fellFrom: fall.from }
          : {}),
        endTick: t,
        delivered: 0,
        ...base,
        bonusAchieved: false,
        ...(record ? { frames } : {}),
      };
    }
    if (arrived) {
      return {
        outcome: 'success',
        endTick: t,
        // Every loaded Passenger is still aboard: any fall ends the Voyage.
        delivered: design.passengers.length,
        ...base,
        bonusAchieved: bonusAchieved({
          bonus: world.config.bonus,
          level,
          design,
          success: true,
          endTick: t,
          maxCakeWetness,
        }),
        ...(record ? { frames } : {}),
      };
    }
  }
}

/** Drops the frames from a RunResult. */
export function summarize(result: RunResult): RunSummary {
  const { frames, ...summary } = result;
  return summary;
}
