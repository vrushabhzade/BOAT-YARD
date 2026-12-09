import { describe, expect, it } from 'vitest';
import {
  createSoundCuePlayer,
  soundCues,
} from '../../../src/client/replay/sounds';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  FailureReason,
  Frame,
  PlacedPassenger,
  RaftDesign,
} from '../../../src/shared/sim/types';
import { LEVELS } from '../../../src/shared/levels';
import { configFor } from '../../../src/shared/rules/rotation';
import { resolveWorld } from '../../../src/shared/sim/world';

// Splash and cheer cues come from the Run_Result timeline (Req 21.2, 21.5).

type CueFrame = Pick<Frame, 'passengers'>;

const B1: PlacedPassenger = { id: 'b1', col: 2, row: 1 };
const B2: PlacedPassenger = { id: 'b2', col: 5, row: 1 };

function frames(...aboard: PlacedPassenger[][]): CueFrame[] {
  return aboard.map((passengers) => ({ passengers }));
}

describe('soundCues', () => {
  it('is empty without frames', () => {
    expect(soundCues([], { outcome: 'success' })).toEqual([]);
  });

  it('cheers once, on the arrival frame of a Success', () => {
    const run = frames([B1, B2], [B1, B2], [B1, B2]);
    expect(soundCues(run, { outcome: 'success' })).toEqual([
      { frame: 2, sound: 'cheer' },
    ]);
  });

  it('splashes on the frame a Passenger goes missing', () => {
    const run = frames([B1, B2], [B1, B2], [B1], [B1]);
    expect(
      soundCues(run, { outcome: 'failure', reason: 'passenger_fell' })
    ).toEqual([{ frame: 2, sound: 'splash' }]);
  });

  it('splashes once on the final frame of Sank and Tipped_Over', () => {
    const run = frames([B1], [B1], [B1]);
    const endings: FailureReason[] = ['sank', 'tipped_over'];
    for (const reason of endings) {
      expect(soundCues(run, { outcome: 'failure', reason })).toEqual([
        { frame: 2, sound: 'splash' },
      ]);
    }
    // A Passenger lost on that same final frame does not add a second splash.
    const both = frames([B1, B2], [B1]);
    expect(soundCues(both, { outcome: 'failure', reason: 'sank' })).toEqual([
      { frame: 1, sound: 'splash' },
    ]);
  });

  it('stays quiet for Out_of_Time with everyone aboard', () => {
    const run = frames([B1], [B1], [B1]);
    expect(
      soundCues(run, { outcome: 'failure', reason: 'out_of_time' })
    ).toEqual([]);
  });

  it('matches recorded Voyages: cheer on Success, splash on sinking', () => {
    const level = LEVELS.find((l) => l.id === 1);
    const bonus = level?.bonuses[0];
    if (!level || !bonus) throw new Error('Level 1 missing');
    const world = resolveWorld(
      level,
      configFor(level, '2026-01-05', 'wind', bonus)
    );
    const reference =
      level.referenceSolutions.wind ?? level.referenceSolutions.default;
    const success = simulate(reference, world, { frames: true });
    expect(success.outcome).toBe('success');
    const successFrames = success.frames ?? [];
    expect(soundCues(successFrames, success)).toEqual([
      { frame: successFrames.length - 1, sound: 'cheer' },
    ]);

    const first = reference.passengers[0];
    if (!first) throw new Error('reference design needs a passenger');
    const sinker: RaftDesign = {
      v: 1,
      parts: [{ type: 'plank', col: first.col, row: 0 }],
      passengers: [{ id: first.id, col: first.col, row: 1 }],
    };
    const sunk = simulate(sinker, world, { frames: true });
    expect(sunk.outcome).toBe('failure');
    const cues = soundCues(sunk.frames ?? [], sunk);
    expect(cues.map((c) => c.sound)).not.toContain('cheer');
    if (sunk.reason === 'sank' || sunk.reason === 'tipped_over') {
      expect(cues.at(-1)).toEqual({
        frame: (sunk.frames?.length ?? 0) - 1,
        sound: 'splash',
      });
    }
    // Pure: the same timeline gives the same cues.
    expect(soundCues(sunk.frames ?? [], sunk)).toEqual(cues);
  });
});

describe('createSoundCuePlayer', () => {
  const cues = soundCues(frames([B1, B2], [B1], [B1], [B1]), {
    outcome: 'failure',
    reason: 'sank',
  });

  it('fires each cue once when its frame is reached', () => {
    const player = createSoundCuePlayer(cues);
    expect(player.update(0)).toEqual([]);
    expect(player.update(1)).toEqual(['splash']);
    expect(player.update(1)).toEqual([]);
    expect(player.update(2)).toEqual([]);
    expect(player.update(3)).toEqual(['splash']);
    expect(player.update(3)).toEqual([]);
  });

  it('fires every passed cue when playback jumps ahead', () => {
    const player = createSoundCuePlayer(cues);
    expect(player.update(3)).toEqual(['splash', 'splash']);
    expect(player.update(9)).toEqual([]);
  });
});
