import type { Frame, RunResult } from '../../shared/sim/types';
import type { PassengerPose } from '../canvas/passengers';

// Passenger reactions (Req 21.2-21.5). A pure function of the recorded
// Run_Result timeline: it reads frames and the outcome and returns one pose
// per frame for every Passenger aboard. Nothing here feeds back into the
// Simulation, so reactions can never change the outcome (Req 21.5).
//
// Precedence per frame: cheer > worried > seasick > idle.
// - cheer: the last frame of a Success, i.e. the arrival at the Far_Dock.
//   The Replay holds that frame, so the cheer lasts through the final hold.
// - worried: the frame is marked Warning_State (`frame.warn`).
// - seasick: the tilt has kept oscillating hard for more than 2 simulated
//   seconds (see below).
//
// Seasick definition. The oscillation at frame i is the peak-to-peak tilt
// max(theta) − min(theta) over the trailing window of SEASICK_OSC_WINDOW
// frames [i − 119, i]. Frame i is "over threshold" when the window is full
// (i ≥ 119) and that oscillation is strictly greater than SEASICK_THETA.
// Frame i is seasick when more than SEASICK_WINDOW consecutive frames,
// ending at i, are over threshold: the 120th consecutive over-threshold frame
// is not yet seasick, the 121st is. Frame.seasick from the Simulation is not
// used.
//
// Threshold choice. SEASICK_THETA = 80_000 µrad (about 4.6°) peak-to-peak.
// Measured on Level 1's Reference_Solution: the wind, logs and low_budget
// runs peak at about 58_000 µrad peak-to-peak (never seasick), while the
// rapids run reaches about 222_000 and stays above 80_000 for over 600
// consecutive Ticks (seasick for most of the rapids).

/** Peak-to-peak tilt, in µrad, above which a 120-frame window counts as rough. */
export const SEASICK_THETA = 80_000;
/** Frames in the trailing window used to measure tilt oscillation (2 s). */
export const SEASICK_OSC_WINDOW = 120;
/** Over-threshold frames must last more than this many Ticks (2 s). */
export const SEASICK_WINDOW = 120;

export type Reaction = PassengerPose;

type ReactionFrame = Pick<Frame, 'theta' | 'warn'>;

/**
 * Per frame, whether the trailing-window tilt oscillation exceeds
 * SEASICK_THETA. O(n) using monotonic deques for the sliding max and min.
 */
export function overThreshold(
  frames: readonly Pick<Frame, 'theta'>[]
): boolean[] {
  const out: boolean[] = new Array<boolean>(frames.length).fill(false);
  const maxQ: number[] = [];
  const minQ: number[] = [];
  let maxHead = 0;
  let minHead = 0;
  const theta = (i: number): number => frames[i]?.theta ?? 0;
  for (let i = 0; i < frames.length; i++) {
    const t = theta(i);
    while (maxQ.length > maxHead && theta(maxQ[maxQ.length - 1] ?? 0) <= t) {
      maxQ.pop();
    }
    maxQ.push(i);
    while (minQ.length > minHead && theta(minQ[minQ.length - 1] ?? 0) >= t) {
      minQ.pop();
    }
    minQ.push(i);
    const start = i - SEASICK_OSC_WINDOW + 1;
    while ((maxQ[maxHead] ?? i) < start) maxHead++;
    while ((minQ[minHead] ?? i) < start) minHead++;
    if (start >= 0) {
      const osc = theta(maxQ[maxHead] ?? i) - theta(minQ[minHead] ?? i);
      out[i] = osc > SEASICK_THETA;
    }
  }
  return out;
}

/** Per frame, whether every Passenger aboard looks seasick (Req 21.4). */
export function seasickFlags(
  frames: readonly Pick<Frame, 'theta'>[]
): boolean[] {
  const over = overThreshold(frames);
  let run = 0;
  return over.map((isOver) => {
    run = isOver ? run + 1 : 0;
    return run > SEASICK_WINDOW;
  });
}

/** One pose per frame for every Passenger aboard, by the precedence above. */
export function computeReactions(
  frames: readonly ReactionFrame[],
  result: Pick<RunResult, 'outcome'>
): Reaction[] {
  const seasick = seasickFlags(frames);
  const last = frames.length - 1;
  return frames.map((frame, i): Reaction => {
    if (result.outcome === 'success' && i === last) return 'cheer';
    if (frame.warn) return 'worried';
    if (seasick[i]) return 'seasick';
    return 'idle';
  });
}

/**
 * Pose for frame `index`. Pass `precomputed` from computeReactions to avoid
 * recomputing the whole timeline; an index outside the frames is 'idle'.
 */
export function reactionForFrame(
  frames: readonly ReactionFrame[],
  index: number,
  result: Pick<RunResult, 'outcome'>,
  precomputed?: readonly Reaction[]
): Reaction {
  const reactions = precomputed ?? computeReactions(frames, result);
  return reactions[index] ?? 'idle';
}

/** Scene `poses` map: every Passenger aboard in `frame` gets `pose`. */
export function poseMapFor(
  frame: Pick<Frame, 'passengers'>,
  pose: Reaction
): Record<string, PassengerPose> {
  const map: Record<string, PassengerPose> = {};
  for (const passenger of frame.passengers) map[passenger.id] = pose;
  return map;
}
