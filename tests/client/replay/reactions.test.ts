import { describe, expect, it } from 'vitest';
import {
  type PassengerPose,
  drawPassenger,
} from '../../../src/client/canvas/passengers';
import {
  SEASICK_OSC_WINDOW,
  SEASICK_THETA,
  SEASICK_WINDOW,
  computeReactions,
  overThreshold,
  poseMapFor,
  reactionForFrame,
  seasickFlags,
} from '../../../src/client/replay/reactions';
import { LEVELS } from '../../../src/shared/levels';
import { configFor } from '../../../src/shared/rules/rotation';
import { simulate } from '../../../src/shared/sim/simulate';
import { PASSENGER_KINDS } from '../../../src/shared/sim/constants';
import type {
  Frame,
  PlacedPassenger,
  RunResult,
  Twist,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { createFakeCtx } from '../../fakes/fakeCanvas';

const ABOARD: PlacedPassenger[] = [
  { id: 'b1', col: 2, row: 1 },
  { id: 'b2', col: 5, row: 1 },
];

function frame(tick: number, theta = 0, warn = false): Frame {
  return {
    tick,
    x: tick * 1000,
    y: 0,
    theta,
    comX: 4_000_000,
    passengers: ABOARD,
    warn,
    submersionPermille: 300,
    wetness: {},
    cakeWetness: 0,
    seasick: false,
    logs: [],
  };
}

/** `n` frames, alternating ±amp/2 so every full window has peak-to-peak `amp`. */
function rocking(n: number, amp: number, from = 0): Frame[] {
  return Array.from({ length: n }, (_, i) =>
    frame(from + i, (i % 2 === 0 ? 1 : -1) * (amp / 2))
  );
}

function calm(n: number, from = 0): Frame[] {
  return Array.from({ length: n }, (_, i) => frame(from + i));
}

const SUCCESS: Pick<RunResult, 'outcome'> = { outcome: 'success' };
const FAILURE: Pick<RunResult, 'outcome'> = { outcome: 'failure' };

describe('computeReactions precedence', () => {
  it('returns nothing for no frames', () => {
    expect(computeReactions([], SUCCESS)).toEqual([]);
    expect(computeReactions([], FAILURE)).toEqual([]);
    expect(reactionForFrame([], 0, SUCCESS)).toBe('idle');
  });

  it('is idle on calm frames without warnings', () => {
    expect(computeReactions(calm(50), FAILURE)).toEqual(
      new Array<PassengerPose>(50).fill('idle')
    );
  });

  it('cheers only on the final frame of a Success', () => {
    const frames = calm(40);
    const poses = computeReactions(frames, SUCCESS);
    expect(poses[39]).toBe('cheer');
    expect(poses.filter((p) => p === 'cheer')).toHaveLength(1);
    expect(computeReactions([frame(0)], SUCCESS)).toEqual(['cheer']);
  });

  it('never cheers on a Failure', () => {
    const frames = [...calm(30), frame(30, 0, true)];
    const poses = computeReactions(frames, FAILURE);
    expect(poses).not.toContain('cheer');
    expect(poses[30]).toBe('worried');
  });

  it('is worried exactly on warn frames before arrival', () => {
    const warnAt = new Set([3, 4, 10, 19]);
    const frames = calm(20).map((f) => ({ ...f, warn: warnAt.has(f.tick) }));
    const poses = computeReactions(frames, SUCCESS);
    poses.forEach((pose, i) => {
      if (i === 19) expect(pose).toBe('cheer');
      else expect(pose).toBe(warnAt.has(i) ? 'worried' : 'idle');
    });
  });

  it('prefers worried over seasick', () => {
    const frames = rocking(400, SEASICK_THETA * 2);
    const plain = computeReactions(frames, FAILURE);
    expect(plain[300]).toBe('seasick');
    const warned = frames.map((f, i) => (i === 300 ? { ...f, warn: true } : f));
    const poses = computeReactions(warned, FAILURE);
    expect(poses[300]).toBe('worried');
    expect(poses[299]).toBe('seasick');
    expect(poses[301]).toBe('seasick');
  });

  it('reactionForFrame agrees with the precomputed timeline', () => {
    const frames = [...rocking(300, SEASICK_THETA * 2), frame(300, 0, true)];
    const all = computeReactions(frames, SUCCESS);
    for (const i of [0, 150, 260, 299, 300, 999]) {
      expect(reactionForFrame(frames, i, SUCCESS)).toBe(all[i] ?? 'idle');
      expect(reactionForFrame(frames, i, SUCCESS, all)).toBe(all[i] ?? 'idle');
    }
  });
});

describe('seasick boundary', () => {
  // The first full oscillation window ends at frame OSC_WINDOW − 1. From
  // there, frames are over threshold; the SEASICK_WINDOW-th consecutive one
  // is not yet seasick ("more than 2 s"), the next one is.
  const firstOver = SEASICK_OSC_WINDOW - 1;
  const lastNotSick = firstOver + SEASICK_WINDOW - 1;

  it('needs more than SEASICK_WINDOW consecutive over-threshold frames', () => {
    const frames = rocking(lastNotSick + 2, SEASICK_THETA + 2);
    const over = overThreshold(frames);
    expect(over[firstOver - 1]).toBe(false);
    expect(over[firstOver]).toBe(true);
    const sick = seasickFlags(frames);
    expect(sick.slice(0, lastNotSick + 1).every((s) => !s)).toBe(true);
    expect(sick[lastNotSick + 1]).toBe(true);
    const poses = computeReactions(frames, FAILURE);
    expect(poses[lastNotSick]).toBe('idle');
    expect(poses[lastNotSick + 1]).toBe('seasick');
  });

  it('is not seasick when the oscillation equals the threshold', () => {
    const frames = rocking(600, SEASICK_THETA);
    expect(overThreshold(frames).some(Boolean)).toBe(false);
    expect(computeReactions(frames, FAILURE)).not.toContain('seasick');
  });

  it('restarts the count when the oscillation drops below the threshold', () => {
    // Rough water, one full calm window, then rough water again.
    // Each rough half-swing (1.5 × threshold) alone exceeds the threshold
    // against a calm frame, so the seam frames are over threshold too.
    const frames = [
      ...rocking(260, SEASICK_THETA * 3),
      ...calm(SEASICK_OSC_WINDOW, 260),
      ...rocking(300, SEASICK_THETA * 3, 260 + SEASICK_OSC_WINDOW),
    ];
    const over = overThreshold(frames);
    const sick = seasickFlags(frames);
    expect(sick[259]).toBe(true);
    const calmEnd = 260 + SEASICK_OSC_WINDOW - 1;
    expect(over[calmEnd]).toBe(false);
    expect(sick[calmEnd]).toBe(false);
    // The rough water after the calm stretch is over threshold from its first
    // frame (the window then spans calm and rough frames), so the next
    // seasick frame is SEASICK_WINDOW + 1 frames later.
    expect(over[calmEnd + 1]).toBe(true);
    expect(sick[calmEnd + SEASICK_WINDOW]).toBe(false);
    expect(sick[calmEnd + SEASICK_WINDOW + 1]).toBe(true);
  });

  it('matches a brute-force window over irregular tilts', () => {
    const thetas = Array.from(
      { length: 700 },
      (_, i) => ((i * 7919) % 1000) * 120 - 60_000 + (i > 350 ? 0 : 30_000)
    );
    const frames = thetas.map((t, i) =>
      frame(i, Math.trunc(t / (i % 5 === 0 ? 1 : 3)))
    );
    const expected = frames.map((_, i) => {
      if (i < SEASICK_OSC_WINDOW - 1) return false;
      const w = frames
        .slice(i - SEASICK_OSC_WINDOW + 1, i + 1)
        .map((f) => f.theta);
      return Math.max(...w) - Math.min(...w) > SEASICK_THETA;
    });
    expect(overThreshold(frames)).toEqual(expected);
  });
});

describe('poseMapFor', () => {
  it('gives every Passenger aboard the pose and nobody else', () => {
    expect(poseMapFor(frame(0), 'worried')).toEqual({
      b1: 'worried',
      b2: 'worried',
    });
    expect(poseMapFor({ passengers: [] }, 'cheer')).toEqual({});
  });
});

describe('reactions on a real Voyage', () => {
  const level = LEVELS.find((l) => l.id === 1);

  it('Level 1 rapids makes Passengers seasick and the arrival cheers', () => {
    expect(level).toBeDefined();
    if (!level) return;
    const bonus = level.bonuses[0];
    expect(bonus).toBeDefined();
    if (!bonus) return;
    const twists: Twist[] = ['rapids', 'wind'];
    for (const twist of twists) {
      const world = resolveWorld(
        level,
        configFor(level, '2026-01-05', twist, bonus)
      );
      const design =
        level.referenceSolutions[twist] ?? level.referenceSolutions.default;
      const result = simulate(design, world, { frames: true });
      const frames = result.frames ?? [];
      const poses = computeReactions(frames, result);
      expect(poses).toHaveLength(frames.length);
      if (result.outcome === 'success')
        expect(poses[poses.length - 1]).toBe('cheer');
      if (twist === 'rapids') expect(poses).toContain('seasick');
      else expect(poses).not.toContain('seasick');
      // Reactions are a pure function of the timeline.
      expect(computeReactions(frames, result)).toEqual(poses);
    }
  });
});

describe('pose drawings', () => {
  it('draws each pose differently for every kind', () => {
    const poses: PassengerPose[] = ['idle', 'cheer', 'worried', 'seasick'];
    for (const kind of PASSENGER_KINDS) {
      const drawn = poses.map((pose) => {
        const ctx = createFakeCtx();
        drawPassenger(ctx, kind, 0, 0, 44, { pose, grain: null });
        return JSON.stringify(ctx.calls);
      });
      expect(new Set(drawn).size).toBe(poses.length);
    }
  });
});
