import type { Frame, RunResult } from '../../shared/sim/types';
import {
  frameAt,
  TICKS_PER_SECOND,
  type ReplayTiming,
  type TimedPosition,
} from './player';

// Creak cue (Req 20.1, 20.2). A pure function of the recorded frames and the
// outcome that turns them into a display schedule: which frame position is
// shown at each moment of display time, and whether the creak cue (sound and
// raft animation) is active there.
//
// Normal playback is 60 Ticks per second with the creak active on frames
// marked Warning_State (`frame.warn`). The failure frame is the last frame.
// If it is preceded by fewer than CREAK_LEAD_FRAMES consecutive warn frames
// (0.8 s at normal speed), the schedule ends with a slow-motion lead-in: the
// last max(warnRun, MIN_SLOW_FRAMES) frames before the failure frame are
// stretched over CREAK_LEAD_MS with the creak forced on. So in every Failure
// replay the creak is active for at least 0.8 s of display time immediately
// before the failure frame appears. Success replays and failures already
// preceded by a long enough warn run play at normal speed.
//
// The schedule is a list of segments covering [0, durationMs). Segments
// before the lead-in run at normal speed on the unshifted timeline, so frame
// i is shown at i × 1000 / 60 ms exactly as in frameAt. Display positions
// for any time come from positionAt. On a Failure, positionAt reports the
// creak for every t in [durationMs − leadMs, durationMs) (creakFromMs), so
// float rounding at the lead-in start cannot open a gap.

/** Minimum creak display time before the failure frame (Req 20.2). */
export const CREAK_LEAD_MS = 800;
/** Warn frames at normal speed that already cover CREAK_LEAD_MS. */
export const CREAK_LEAD_FRAMES = Math.ceil(
  (CREAK_LEAD_MS * TICKS_PER_SECOND) / 1000
);
/** Fewest frames the slow-motion lead-in replays (when available): half speed. */
export const MIN_SLOW_FRAMES = 24;
/** Minimum display time between two creak sounds. */
export const CREAK_SOUND_GAP_MS = 700;

export type DisplaySegment = {
  /** Display time span [startMs, endMs). */
  startMs: number;
  endMs: number;
  /** Frame positions shown at startMs and approached at endMs. */
  fromFrame: number;
  toFrame: number;
  /** Creak cue active throughout the segment. */
  creak: boolean;
  /** Frames per normal Tick of display time: 1 normal, below 1 slow motion, 0 a hold. */
  speed: number;
};

export type DisplaySchedule = {
  frameCount: number;
  /** Display time at which the last frame is reached. */
  durationMs: number;
  segments: readonly DisplaySegment[];
  /** True when the last segment is the slow-motion creak lead-in. */
  leadIn: boolean;
  /** Creak state once the last frame is shown: off at the failure moment. */
  finalCreak: boolean;
  /**
   * Display time from which the creak is forced on until the last frame is
   * shown: durationMs − leadMs on a Failure, Infinity otherwise. It closes the
   * floating-point gap at the lead-in start (frame i is shown at
   * i × 1000 / 60, which can round a hair after durationMs − leadMs).
   */
  creakFromMs: number;
};

export type CreakScheduleOptions = {
  /** Minimum creak time before the failure frame (default CREAK_LEAD_MS). */
  leadMs?: number;
  /** Fewest frames the lead-in replays (default MIN_SLOW_FRAMES). */
  minSlowFrames?: number;
};

type ScheduleFrame = Pick<Frame, 'warn'>;

function frameMs(frames: number): number {
  // Multiply before dividing so whole seconds stay exact, as in replayDurationMs.
  return (frames * 1000) / TICKS_PER_SECOND;
}

/** Consecutive warn frames immediately before the last frame. */
export function warnRunBeforeLast(frames: readonly ScheduleFrame[]): number {
  const last = frames.length - 1;
  let run = 0;
  while (run < last && frames[last - 1 - run]?.warn === true) run++;
  return run;
}

/** Normal-speed segments for frames [0, end), one per run of equal warn flags. */
function normalSegments(
  frames: readonly ScheduleFrame[],
  end: number
): DisplaySegment[] {
  const segments: DisplaySegment[] = [];
  let from = 0;
  while (from < end) {
    const creak = frames[from]?.warn === true;
    let to = from + 1;
    while (to < end && (frames[to]?.warn === true) === creak) to++;
    segments.push({
      startMs: frameMs(from),
      endMs: frameMs(to),
      fromFrame: from,
      toFrame: to,
      creak,
      speed: 1,
    });
    from = to;
  }
  return segments;
}

export function creakSchedule(
  frames: readonly ScheduleFrame[],
  result: Pick<RunResult, 'outcome'>,
  options: CreakScheduleOptions = {}
): DisplaySchedule {
  const frameCount = frames.length;
  if (frameCount === 0) {
    return {
      frameCount,
      durationMs: 0,
      segments: [],
      leadIn: false,
      finalCreak: false,
      creakFromMs: Number.POSITIVE_INFINITY,
    };
  }
  const last = frameCount - 1;
  const failure = result.outcome === 'failure';
  const leadMs = Math.max(0, options.leadMs ?? CREAK_LEAD_MS);
  const leadFrames = Math.ceil((leadMs * TICKS_PER_SECOND) / 1000);
  const minSlow = Math.max(0, Math.floor(options.minSlowFrames ?? MIN_SLOW_FRAMES));
  const run = warnRunBeforeLast(frames);
  const leadIn = failure && leadMs > 0 && run < leadFrames;

  if (!leadIn) {
    const durationMs = frameMs(last);
    return {
      frameCount,
      durationMs,
      segments: normalSegments(frames, last),
      leadIn: false,
      finalCreak: !failure && frames[last]?.warn === true,
      creakFromMs: failure ? durationMs - leadMs : Number.POSITIVE_INFINITY,
    };
  }

  // Replays the warn run (or at least minSlow frames) in slow motion; with a
  // single frame the lead-in is a creaking hold on it.
  const span = Math.min(last, Math.max(run, minSlow));
  const from = last - span;
  const startMs = frameMs(from);
  const durMs = Math.max(leadMs, frameMs(span));
  const segments = normalSegments(frames, from);
  segments.push({
    startMs,
    endMs: startMs + durMs,
    fromFrame: from,
    toFrame: last,
    creak: true,
    speed: frameMs(span) / durMs,
  });
  const durationMs = startMs + durMs;
  return {
    frameCount,
    durationMs,
    segments,
    leadIn: true,
    finalCreak: false,
    creakFromMs: durationMs - leadMs,
  };
}

/** Creak flag of the normal-speed segment holding frame `index`. */
function creakAtFrame(schedule: DisplaySchedule, index: number): boolean {
  const { segments } = schedule;
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (!seg) break;
    if (index < seg.fromFrame) hi = mid - 1;
    else if (index >= seg.toFrame) lo = mid + 1;
    else return seg.creak;
  }
  return false;
}

/**
 * Display position at `elapsedMs` (negative or non-finite count as 0).
 * Outside the lead-in this is exactly frameAt plus the creak flag.
 */
export function positionAt(
  schedule: DisplaySchedule,
  elapsedMs: number
): TimedPosition {
  const { frameCount } = schedule;
  if (frameCount <= 0) {
    return { index: 0, alpha: 0, finished: true, creak: false };
  }
  const last = frameCount - 1;
  const t = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  // The last frame is shown from durationMs on. frameAt alone can land a
  // hair short there, since last × 1000 / 60 × 60 / 1000 may round below last.
  if (t >= schedule.durationMs) {
    return { index: last, alpha: 0, finished: true, creak: schedule.finalCreak };
  }
  const lead = schedule.leadIn ? schedule.segments.at(-1) : undefined;

  if (lead === undefined || t < lead.startMs) {
    const pos = frameAt(t, frameCount);
    // The last leadMs before the failure frame always creak (Req 20.2).
    const forced = t >= schedule.creakFromMs;
    if (lead === undefined) {
      return {
        ...pos,
        creak: pos.finished
          ? schedule.finalCreak
          : forced || creakAtFrame(schedule, pos.index),
      };
    }
    // Rounding at the lead-in boundary: show the lead-in's first frame.
    if (pos.index >= lead.fromFrame) {
      return { index: lead.fromFrame, alpha: 0, finished: false, creak: true };
    }
    return { ...pos, creak: forced || creakAtFrame(schedule, pos.index) };
  }

  if (t >= lead.endMs) {
    return { index: last, alpha: 0, finished: true, creak: schedule.finalCreak };
  }
  const progress = (t - lead.startMs) / (lead.endMs - lead.startMs);
  const pos = lead.fromFrame + (lead.toFrame - lead.fromFrame) * progress;
  if (pos >= lead.toFrame) {
    return { index: lead.toFrame, alpha: 0, finished: false, creak: true };
  }
  const index = Math.floor(pos);
  return { index, alpha: pos - index, finished: false, creak: true };
}

/** The schedule as ReplayTiming for createReplayPlayer. */
export function scheduleTiming(schedule: DisplaySchedule): ReplayTiming {
  return {
    durationMs: schedule.durationMs,
    positionAt: (elapsedMs) => positionAt(schedule, elapsedMs),
  };
}

export type CreakSoundGate = {
  /**
   * Called once per drawn display frame; true when a creak sound should
   * start now. Plays on the first creaking frame and then at most once per
   * `minGapMs` of display time while the creak lasts.
   */
  update(creak: boolean, elapsedMs: number): boolean;
};

export function createCreakSoundGate(
  minGapMs: number = CREAK_SOUND_GAP_MS
): CreakSoundGate {
  let lastPlayMs: number | null = null;
  return {
    update(creak, elapsedMs) {
      if (!creak) return false;
      if (lastPlayMs !== null && elapsedMs - lastPlayMs < minGapMs) {
        return false;
      }
      lastPlayMs = elapsedMs;
      return true;
    },
  };
}
