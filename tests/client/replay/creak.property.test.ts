import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CREAK_LEAD_FRAMES,
  CREAK_LEAD_MS,
  creakSchedule,
  positionAt,
  warnRunBeforeLast,
  type DisplaySchedule,
} from '../../../src/client/replay/creak';
import { frameAt, TICK_MS } from '../../../src/client/replay/player';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  FailureReason,
  PassengerKind,
  RunResult,
} from '../../../src/shared/sim/types';
import { arbCalmWorld, arbWorld, withDesign } from '../../gen/arbWorld';

const RUNS = { numRuns: 100 };
/** Sampling step for whole-schedule sweeps; shorter than any displayed frame. */
const SWEEP_MS = 4;
/** Each property sweeps replays of up to 3000 frames (50 s of display time). */
const TIMEOUT_MS = 60_000;

type WarnFrame = { warn: boolean };
type Outcome = RunResult['outcome'];
type FailureResult = Pick<RunResult, 'outcome' | 'reason' | 'endTick'>;

const REASONS: readonly FailureReason[] = [
  'sank',
  'tipped_over',
  'passenger_fell',
  'out_of_time',
];

/**
 * Synthetic Failure frame sequences of 1–3000 frames. Warn flags come from
 * random ranges (none, single-frame flickers, long runs) plus a warn run of
 * chosen length ending `gap` frames before the failure frame, so the run
 * lengths around MIN_SLOW_FRAMES and CREAK_LEAD_FRAMES are hit often and
 * "warn, but not at the end" cases appear when gap > 0.
 */
const arbFailureFrames: fc.Arbitrary<{ frames: WarnFrame[]; result: FailureResult }> =
  fc
    .integer({ min: 1, max: 3000 })
    .chain((n) =>
      fc.record({
        n: fc.constant(n),
        ranges: fc.array(
          fc.tuple(fc.nat({ max: n - 1 }), fc.integer({ min: 1, max: 200 })),
          { maxLength: 6 },
        ),
        tail: fc.oneof(
          fc.constant(0),
          fc.integer({ min: 1, max: 120 }),
          fc.constantFrom(1, 23, 24, 25, 47, 48, 49),
        ),
        gap: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 5 })),
        lastWarn: fc.boolean(),
        reason: fc.constantFrom(...REASONS),
      }),
    )
    .map(({ n, ranges, tail, gap, lastWarn, reason }) => {
      const last = n - 1;
      const warn = new Array<boolean>(n).fill(false);
      for (const [from, len] of ranges) {
        for (let i = from; i < Math.min(n, from + len); i++) warn[i] = true;
      }
      const tailEnd = last - gap; // exclusive
      for (let i = Math.max(0, tailEnd - tail); i < tailEnd; i++) warn[i] = true;
      for (let i = Math.max(0, tailEnd); i < last; i++) warn[i] = false;
      if (n > 0) warn[last] = lastWarn;
      return {
        frames: warn.map((w) => ({ warn: w })),
        result: { outcome: 'failure', reason, endTick: last },
      };
    });

/** Synthetic Success frame sequences with random warn ranges. */
const arbSuccessFrames: fc.Arbitrary<WarnFrame[]> = fc
  .integer({ min: 1, max: 3000 })
  .chain((n) =>
    fc.record({
      n: fc.constant(n),
      ranges: fc.array(
        fc.tuple(fc.nat({ max: n - 1 }), fc.integer({ min: 1, max: 200 })),
        { maxLength: 6 },
      ),
    }),
  )
  .map(({ n, ranges }) =>
    Array.from({ length: n }, (_, i) => ({
      warn: ranges.some(([from, len]) => i >= from && i < from + len),
    })),
  );

/** Real Voyages; the heavy calm worlds fail often (sinking or tipping). */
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

/**
 * Property 26 on a Failure: the creak is active for every display time in
 * [durationMs − 0.8 s, durationMs) while the failure frame is not yet shown,
 * and the failure frame appears (finished, without creak) from durationMs on.
 */
function assertCreakLeadIn(schedule: DisplaySchedule, frames: readonly WarnFrame[]): void {
  const n = frames.length;
  const last = n - 1;
  const end = schedule.durationMs;
  const leadStart = end - CREAK_LEAD_MS;

  expect(schedule.leadIn).toBe(warnRunBeforeLast(frames) < CREAK_LEAD_FRAMES);
  expect(end).toBeGreaterThanOrEqual(CREAK_LEAD_MS);

  const samples: number[] = [leadStart, end - 1e-6, end - 0.001];
  for (let t = leadStart; t < end; t += 1) samples.push(t);
  for (const t of samples) {
    if (t < leadStart || t >= end) continue;
    const pos = positionAt(schedule, t);
    // With a single frame the lead-in is a creaking hold on that frame.
    const frameOk = n > 1 ? pos.index < last : pos.index === 0;
    if (!pos.creak || pos.finished || !frameOk) {
      expect.fail(`no creak lead-in at t=${t} of ${end}: ${JSON.stringify(pos)}`);
    }
  }

  for (const t of [end, end + 1, end + 1000]) {
    expect(positionAt(schedule, t)).toStrictEqual({
      index: last,
      alpha: 0,
      finished: true,
      creak: false,
    });
  }
}

/**
 * Sweeps the whole schedule: the display position never moves backwards,
 * every frame index is shown, and outside the slow-motion lead-in the
 * position is exactly frameAt with the creak on warn frames only.
 */
function assertSweep(schedule: DisplaySchedule, frames: readonly WarnFrame[]): void {
  const n = frames.length;
  const last = n - 1;
  const end = schedule.durationMs;
  const lead = schedule.leadIn ? schedule.segments.at(-1) : undefined;
  const seen = new Set<number>();
  let previous = -1;

  const times: number[] = [];
  for (let t = 0; t < end; t += SWEEP_MS) times.push(t);
  times.push(end);

  for (const t of times) {
    const pos = positionAt(schedule, t);
    const value = pos.finished ? last : pos.index + pos.alpha;
    if (value < previous) {
      expect.fail(`went backwards at t=${t}: ${value} < ${previous}`);
    }
    previous = value;
    seen.add(pos.index);

    if (t >= end) {
      // From durationMs on, the last frame is shown (Property 26's end point).
      if (!pos.finished || pos.index !== last || pos.alpha !== 0) {
        expect.fail(`last frame not shown at t=${t}: ${JSON.stringify(pos)}`);
      }
      continue;
    }
    const plain = frameAt(t, n);
    if (lead === undefined || plain.index < lead.fromFrame) {
      if (
        pos.index !== plain.index ||
        pos.alpha !== plain.alpha ||
        pos.finished !== plain.finished
      ) {
        expect.fail(
          `differs from frameAt at t=${t}: ${JSON.stringify(pos)} vs ${JSON.stringify(plain)}`,
        );
      }
      // Creak on warn frames, and forced on in the last 0.8 s of a Failure.
      const expected =
        frames[pos.index]?.warn === true || t >= schedule.creakFromMs;
      if (!pos.finished && pos.creak !== expected) {
        expect.fail(`creak ${pos.creak} at t=${t}, frame ${pos.index}`);
      }
    }
  }
  expect(seen.size).toBe(n);
}

describe('Creak lead-in properties', () => {
  // Feature: boat-yard, Property 26: Creak lead-in
  it('Property 26: synthetic Failures creak for at least 0.8 s right before the failure frame', () => {
    fc.assert(
      fc.property(arbFailureFrames, ({ frames, result }) => {
        const schedule = creakSchedule(frames, result);
        assertCreakLeadIn(schedule, frames);
        assertSweep(schedule, frames);
      }),
      RUNS,
    );
  }, TIMEOUT_MS);

  // Feature: boat-yard, Property 26: Creak lead-in
  it('Property 26: Success schedules keep plain frameAt timing with creak on warn frames', () => {
    fc.assert(
      fc.property(arbSuccessFrames, (frames) => {
        const schedule = creakSchedule(frames, { outcome: 'success' });
        const last = frames.length - 1;
        expect(schedule.leadIn).toBe(false);
        expect(schedule.durationMs).toBeCloseTo(last * TICK_MS, 6);
        assertSweep(schedule, frames);
        expect(positionAt(schedule, schedule.durationMs).creak).toBe(
          frames[last]?.warn === true,
        );
      }),
      RUNS,
    );
  }, TIMEOUT_MS);

  // Feature: boat-yard, Property 26: Creak lead-in
  it('Property 26: simulated Voyages creak for at least 0.8 s before a failure', () => {
    const outcomes: Outcome[] = [];
    fc.assert(
      fc.property(scenarios, ({ world, design }) => {
        const result = simulate(design, world, { frames: true });
        const frames = result.frames ?? [];
        outcomes.push(result.outcome);
        expect(frames.length).toBeGreaterThan(0);
        const schedule = creakSchedule(frames, result);
        if (result.outcome === 'failure') {
          expect(frames.length - 1).toBe(result.endTick);
          assertCreakLeadIn(schedule, frames);
        } else {
          expect(schedule.leadIn).toBe(false);
        }
        assertSweep(schedule, frames);
      }),
      RUNS,
    );
    // Coverage: real failures must make up a fair share of the runs.
    const failures = outcomes.filter((o) => o === 'failure').length;
    expect(failures).toBeGreaterThanOrEqual(20);
  }, TIMEOUT_MS);
});
