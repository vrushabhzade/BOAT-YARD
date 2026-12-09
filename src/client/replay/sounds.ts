import type { Frame, RunResult } from '../../shared/sim/types';
import type { SoundName } from '../audio';

// Splash and cheer cues for the Replay (design: "Audio"; Req 21.2, 21.5).
// A pure function of the recorded Run_Result timeline, like reactions.ts and
// creak.ts: it reads frames and the outcome and never feeds back into the
// Simulation. The creak has its own gate in creak.ts.
//
// - splash: on the first frame from which a Passenger aboard in the previous
//   frame is missing (it fell into the river), and on the final frame of a
//   Sank or Tipped_Over failure (the raft goes under or over). At most one
//   splash per frame.
// - cheer: on the final frame of a Success, the arrival at the Far_Dock,
//   which is also the frame where every delivered Passenger cheers.

export type SoundCue = { frame: number; sound: SoundName };

type CueFrame = Pick<Frame, 'passengers'>;

/** Failure reasons whose final frame splashes. */
const SPLASH_ENDINGS: ReadonlySet<RunResult['reason']> = new Set([
  'sank',
  'tipped_over',
]);

/** Cues sorted by frame index. */
export type CueResult = {
  outcome: RunResult['outcome'];
  reason?: RunResult['reason'] | undefined;
};

export function soundCues(
  frames: readonly CueFrame[],
  result: CueResult
): SoundCue[] {
  const cues: SoundCue[] = [];
  const last = frames.length - 1;
  if (last < 0) return cues;
  for (let i = 1; i <= last; i++) {
    const now = new Set(frames[i]?.passengers.map((p) => p.id));
    const fell = frames[i - 1]?.passengers.some((p) => !now.has(p.id));
    if (fell) cues.push({ frame: i, sound: 'splash' });
  }
  if (result.outcome === 'success') {
    cues.push({ frame: last, sound: 'cheer' });
  } else if (
    SPLASH_ENDINGS.has(result.reason) &&
    cues.at(-1)?.frame !== last
  ) {
    cues.push({ frame: last, sound: 'splash' });
  }
  return cues;
}

export type SoundCuePlayer = {
  /**
   * Called with the frame index drawn on each display frame; returns the
   * sounds whose cue frame has now been reached, each exactly once. Indexes
   * only move forward in a Replay, so jumping ahead fires every skipped cue.
   */
  update(index: number): SoundName[];
};

export function createSoundCuePlayer(cues: readonly SoundCue[]): SoundCuePlayer {
  let next = 0;
  return {
    update(index) {
      const due: SoundName[] = [];
      for (let cue = cues[next]; cue && cue.frame <= index; cue = cues[next]) {
        due.push(cue.sound);
        next++;
      }
      return due;
    },
  };
}
