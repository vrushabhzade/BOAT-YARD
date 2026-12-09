import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeReactions,
  reactionForFrame,
} from '../../../src/client/replay/reactions';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  Frame,
  PassengerKind,
  RunResult,
} from '../../../src/shared/sim/types';
import { arbCalmWorld, arbWorld, withDesign } from '../../gen/arbWorld';

const RUNS = { numRuns: 100 };

function framesOf(result: RunResult): Frame[] {
  return result.frames ?? [];
}

// Varied worlds paired with valid designs, plus calm worlds with heavy
// rosters, small Budgets and tight tilt limits. The second kind is often
// under-buoyant or lopsided, so many runs pass through Warning_State frames.
const heavy: readonly PassengerKind[] = ['elephant', 'elephant', 'bunny', 'cat'];
const scenarios = fc.oneof(
  withDesign(arbWorld()),
  withDesign(
    arbCalmWorld({
      kinds: heavy,
      tickLimit: { min: 120, max: 300 },
      riverLength: { min: 9, max: 12 },
      budget: { min: 3, max: 30 },
    }),
  ),
);

describe('Reaction properties', () => {
  // Feature: boat-yard, Property 5: Warning marks and worried pose
  it('Property 5: Passengers look worried exactly on warn frames before arrival', () => {
    let runs = 0;
    let runsWithWarn = 0;
    fc.assert(
      fc.property(
        scenarios,
        fc.nat(),
        ({ world, design }, pick) => {
          const result = simulate(design, world, { frames: true });
          const frames = framesOf(result);
          const poses = computeReactions(frames, result);
          const last = frames.length - 1;
          const success = result.outcome === 'success';

          runs++;
          if (frames.some((f) => f.warn)) runsWithWarn++;

          expect(poses).toHaveLength(frames.length);
          frames.forEach((frame, i) => {
            const arrival = success && i === last;
            expect(poses[i] === 'worried').toBe(frame.warn && !arrival);
            if (frame.warn) expect(poses[i]).not.toBe('seasick');
          });

          if (success && frames.length > 0) {
            expect(poses[last]).toBe('cheer');
          }
          if (!success) expect(poses).not.toContain('cheer');

          if (frames.length > 0) {
            const i = pick % frames.length;
            expect(reactionForFrame(frames, i, result)).toBe(poses[i]);
            expect(reactionForFrame(frames, i, result, poses)).toBe(poses[i]);
          }
        },
      ),
      RUNS,
    );
    // Coverage: the property must be exercised on runs that do warn.
    expect(runs).toBeGreaterThanOrEqual(RUNS.numRuns);
    expect(runsWithWarn / runs).toBeGreaterThan(0.2);
  });
});
