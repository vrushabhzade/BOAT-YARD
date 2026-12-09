import { describe, expect, it } from 'vitest';
import {
  CELL,
  PASSENGER_GRIP,
  SINK_PERMILLE,
  SLIDE_TICKS,
  WARN_PERMILLE,
} from '../../../src/shared/sim/constants';
import {
  FAILURE_PRIORITY,
  isWarning,
  resolveFailure,
  type FailureFlags,
} from '../../../src/shared/sim/outcome';
import { initialState, type RaftState } from '../../../src/shared/sim/physics';
import { applySlides, gripsFor } from '../../../src/shared/sim/slides';
import { simulate, summarize } from '../../../src/shared/sim/simulate';
import { resolveWorld } from '../../../src/shared/sim/world';
import type {
  Frame,
  Level,
  PlacedPart,
  RaftDesign,
  ResolvedWorld,
  RunResult,
} from '../../../src/shared/sim/types';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

function world(level: Partial<Level> = {}): ResolvedWorld {
  return resolveWorld({ ...calmLevel, ...level }, calmConfig);
}

function framesOf(result: RunResult): Frame[] {
  if (!result.frames) throw new Error('frames were not recorded');
  return result.frames;
}

/** calmDesign carried by a current: arrives at endTick 1102 on the 12-cell river. */
const flowing = world({ current: 600 });

/** Barrels under cols 0-3, Planks across all 8 columns, elephant on the overhang. */
const overhang: RaftDesign = {
  v: 1,
  parts: [
    ...[0, 1, 2, 3].map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
    ...[0, 1, 2, 3, 4, 5, 6, 7].map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
  ],
  passengers: [{ id: 'e1', col: 7, row: 2 }],
};

/** Three Planks (buoyancy 18) carrying their own weight 12 plus an elephant (16). */
const sinker: RaftDesign = {
  v: 1,
  parts: [0, 1, 2].map((col): PlacedPart => ({ type: 'plank', col, row: 0 })),
  passengers: [{ id: 'e1', col: 1, row: 1 }],
};

describe('resolveFailure (Req 5.6)', () => {
  it('returns exactly one reason by priority for all 16 flag combinations', () => {
    for (let mask = 0; mask < 16; mask++) {
      const flags: FailureFlags = {
        sank: (mask & 1) !== 0,
        tipped: (mask & 2) !== 0,
        fell: (mask & 4) !== 0,
        timeout: (mask & 8) !== 0,
      };
      const ordered = [flags.sank, flags.tipped, flags.fell, flags.timeout];
      const first = ordered.findIndex(Boolean);
      const reason = resolveFailure(flags);
      if (first === -1) {
        expect(reason).toBeUndefined();
      } else {
        expect(reason).toBe(FAILURE_PRIORITY[first]);
      }
    }
  });

  it('lists the priority order sank, tipped_over, passenger_fell, out_of_time', () => {
    expect(FAILURE_PRIORITY).toEqual(['sank', 'tipped_over', 'passenger_fell', 'out_of_time']);
  });
});

describe('isWarning (Req 5.9)', () => {
  it('switches on at 712‰ submersion and at 75% of the tilt limit', () => {
    expect(isWarning(WARN_PERMILLE - 1, 0, 600_000)).toBe(false);
    expect(isWarning(WARN_PERMILLE, 0, 600_000)).toBe(true);
    expect(isWarning(0, 449_999, 600_000)).toBe(false);
    expect(isWarning(0, 450_000, 600_000)).toBe(true);
    expect(isWarning(0, -450_000, 600_000)).toBe(true);
  });
});

describe('simulate outcomes', () => {
  it('a raft carried by the current reaches the Far_Dock with every Passenger (Req 5.1, 5.7)', () => {
    const result = simulate(calmDesign, flowing, { frames: true });
    expect(result.outcome).toBe('success');
    expect(result).not.toHaveProperty('reason');
    expect(result.delivered).toBe(calmDesign.passengers.length);
    expect(result.endTick).toBeLessThan(calmLevel.tickLimit);
    const frames = framesOf(result);
    const front = 6 * CELL;
    const end = frames[frames.length - 1];
    const before = frames[frames.length - 2];
    expect((end?.x ?? 0) + front).toBeGreaterThanOrEqual(flowing.farDock);
    expect((before?.x ?? 0) + front).toBeLessThan(flowing.farDock);
    expect(end?.passengers).toHaveLength(2);
  });

  it('an overloaded raft sinks (Req 5.2, 5.8)', () => {
    const result = simulate(sinker, world(), { frames: true });
    expect(result.outcome).toBe('failure');
    expect(result.reason).toBe('sank');
    expect(result.delivered).toBe(0);
    const end = framesOf(result).at(-1);
    expect(end?.submersionPermille).toBeGreaterThanOrEqual(SINK_PERMILLE);
  });

  it('a lopsided raft tips over under the default tilt limit (Req 5.3)', () => {
    const result = simulate(overhang, world(), { frames: true });
    expect(result.reason).toBe('tipped_over');
    expect(result.delivered).toBe(0);
    expect(Math.abs(framesOf(result).at(-1)?.theta ?? 0)).toBeGreaterThan(calmLevel.tiltLimit);
  });

  it('with a wide tilt limit the elephant slides off the low end (Req 5.4)', () => {
    const result = simulate(overhang, world({ tiltLimit: 1_500_000 }), { frames: true });
    expect(result.reason).toBe('passenger_fell');
    expect(result.fellPassengerId).toBe('e1');
    expect(result.fellFrom).toEqual({ col: 7, row: 2 });
    expect(result.delivered).toBe(0);
    const frames = framesOf(result);
    expect(frames.at(-1)?.passengers).toEqual([]);
    // The fall needs SLIDE_TICKS consecutive Ticks over the elephant's grip.
    const over = frames.filter((f) => Math.abs(f.theta) > PASSENGER_GRIP.elephant);
    expect(over.length).toBeGreaterThanOrEqual(SLIDE_TICKS);
  });

  it('a raft with no current runs out of time on the last Tick (Req 5.5, 5.8)', () => {
    const result = simulate(calmDesign, world({ tickLimit: 120 }));
    expect(result).toEqual({
      outcome: 'failure',
      reason: 'out_of_time',
      endTick: 119,
      delivered: 0,
      cost: 66,
      moneySaved: calmLevel.budget - 66,
      partCount: 12,
      bonusAchieved: false,
    });
  });

  it('arriving on the last Tick counts as a Failure; one Tick more is a Success', () => {
    const arrival = simulate(calmDesign, flowing).endTick;
    const tight = simulate(calmDesign, world({ current: 600, tickLimit: arrival + 1 }));
    expect(tight.outcome).toBe('failure');
    expect(tight.reason).toBe('out_of_time');
    expect(tight.endTick).toBe(arrival);
    const roomy = simulate(calmDesign, world({ current: 600, tickLimit: arrival + 2 }));
    expect(roomy.outcome).toBe('success');
    expect(roomy.endTick).toBe(arrival);
  });

  it('reports cost, money saved and part count from the design and world budget (Req 8.2)', () => {
    const low = resolveWorld(calmLevel, { ...calmConfig, twist: 'low_budget' });
    const result = simulate(sinker, low);
    expect(result.cost).toBe(9);
    expect(result.moneySaved).toBe(calmLevel.lowBudget - 9);
    expect(result.partCount).toBe(3);
  });
});

describe('simulate frames and determinism (Req 4.6, 5.9)', () => {
  it('records frames only when requested, one per Tick, without changing the summary', () => {
    const plain = simulate(calmDesign, flowing);
    const recorded = simulate(calmDesign, flowing, { frames: true });
    expect(plain).not.toHaveProperty('frames');
    expect(summarize(recorded)).toEqual(plain);
    const frames = framesOf(recorded);
    expect(frames).toHaveLength(recorded.endTick + 1);
    frames.forEach((f, i) => expect(f.tick).toBe(i));
    expect(JSON.parse(JSON.stringify(plain))).toEqual(plain);
  });

  it('produces deeply equal results on repeated runs', () => {
    const level: Partial<Level> = {
      current: 400,
      baseWind: 100,
      waves: { amp: 150_000, k: 300, w: 40 },
    };
    const designs = [calmDesign, overhang, sinker];
    for (const design of designs) {
      const a = simulate(design, world(level), { frames: true });
      const b = simulate(design, world(level), { frames: true });
      expect(a).toEqual(b);
    }
  });

  it('marks warn exactly when submersion or tilt reaches its warning threshold', () => {
    const cases: Array<[RaftDesign, ResolvedWorld]> = [
      [overhang, world({ tiltLimit: 1_500_000 })],
      [sinker, world()],
      [calmDesign, flowing],
    ];
    for (const [design, w] of cases) {
      const frames = framesOf(simulate(design, w, { frames: true }));
      for (const f of frames) {
        const expected =
          f.submersionPermille >= WARN_PERMILLE ||
          Math.abs(f.theta) * 4 >= w.level.tiltLimit * 3;
        expect(f.warn).toBe(expected);
      }
    }
    const overFrames = framesOf(simulate(overhang, world(), { frames: true }));
    expect(overFrames.some((f) => f.warn)).toBe(true);
    expect(overFrames[0]?.warn).toBe(false);
  });
});

describe('applySlides', () => {
  const w = world();
  const grips = gripsFor(calmLevel);
  const grip = PASSENGER_GRIP.bunny;

  function tilted(design: RaftDesign, theta: number): RaftState {
    return { ...initialState(design, w), theta };
  }

  function repeat(state: RaftState, times: number): ReturnType<typeof applySlides> {
    let result = applySlides(state, grips);
    for (let i = 1; i < times; i++) result = applySlides(result.state, grips);
    return result;
  }

  it('slides a Passenger one cell downhill after SLIDE_TICKS Ticks over its grip', () => {
    // theta > 0: nose up, so both bunnies slide toward lower columns.
    const start = tilted(calmDesign, grip + 1);
    const almost = repeat(start, SLIDE_TICKS - 1);
    expect(almost.state.passengers).toEqual(calmDesign.passengers);
    expect(almost.state.slideTimers.b2).toBe(SLIDE_TICKS - 1);
    const slid = applySlides(almost.state, grips);
    expect(slid.falls).toEqual([]);
    expect(slid.state.passengers).toEqual([
      { id: 'b1', col: 0, row: 2 },
      { id: 'b2', col: 3, row: 2 },
    ]);
    // Mirrored tilt slides the other way.
    const mirrored = repeat(tilted(calmDesign, -(grip + 1)), SLIDE_TICKS);
    expect(mirrored.state.passengers).toEqual([
      { id: 'b1', col: 2, row: 2 },
      { id: 'b2', col: 5, row: 2 },
    ]);
    expect(slid.state.slideTimers.b2).toBe(0);
  });

  it('does not slide at exactly the grip and resets the timer when tilt eases', () => {
    const atGrip = repeat(tilted(calmDesign, grip), SLIDE_TICKS * 2);
    expect(atGrip.state.passengers).toEqual(calmDesign.passengers);
    const half = repeat(tilted(calmDesign, -(grip + 1)), 10);
    const eased = applySlides({ ...half.state, theta: 0 }, grips);
    expect(eased.state.slideTimers.b1).toBe(0);
  });

  it('a slide is blocked by another Passenger, and off the Grid is a fall', () => {
    const crowded: RaftDesign = {
      ...calmDesign,
      passengers: [
        { id: 'b1', col: 0, row: 2 },
        { id: 'b2', col: 1, row: 2 },
      ],
    };
    // Nose up: b1 at col 0 slides off the rear. b2 is processed after b1
    // has left, so it moves into col 0.
    const result = repeat(tilted(crowded, grip + 1), SLIDE_TICKS);
    expect(result.falls).toEqual([{ id: 'b1', from: { col: 0, row: 2 } }]);
    expect(result.state.passengers).toEqual([{ id: 'b2', col: 0, row: 2 }]);

    // Nose down: b1 at col 0 is processed first and is blocked by b2 at
    // col 1; b2 then slides into col 2.
    const down = repeat(tilted(crowded, -(grip + 1)), SLIDE_TICKS);
    expect(down.falls).toEqual([]);
    expect(down.state.passengers).toEqual([
      { id: 'b1', col: 0, row: 2 },
      { id: 'b2', col: 2, row: 2 },
    ]);
  });

  it('stays put when the downhill cell holds a Part', () => {
    const walled: RaftDesign = {
      v: 1,
      parts: [
        { type: 'plank', col: 0, row: 0 },
        { type: 'plank', col: 1, row: 0 },
        { type: 'plank', col: 0, row: 1 },
      ],
      passengers: [{ id: 'b1', col: 1, row: 1 }],
    };
    const result = repeat(tilted(walled, grip + 1), SLIDE_TICKS);
    expect(result.falls).toEqual([]);
    expect(result.state.passengers).toEqual([{ id: 'b1', col: 1, row: 1 }]);
  });

  it('falls when the downhill cell is empty with no Plank beneath', () => {
    const edge: RaftDesign = {
      v: 1,
      parts: [
        { type: 'barrel', col: 0, row: 0 },
        { type: 'plank', col: 1, row: 0 },
      ],
      passengers: [{ id: 'b1', col: 1, row: 1 }],
    };
    const result = repeat(tilted(edge, grip + 1), SLIDE_TICKS);
    expect(result.falls).toEqual([{ id: 'b1', from: { col: 1, row: 1 } }]);
    expect(result.state.passengers).toEqual([]);
  });
});
