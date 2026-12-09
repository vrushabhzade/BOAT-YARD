import { describe, expect, it } from 'vitest';
import {
  CREAK_LEAD_FRAMES,
  CREAK_LEAD_MS,
  CREAK_SOUND_GAP_MS,
  createCreakSoundGate,
  creakSchedule,
  MIN_SLOW_FRAMES,
  positionAt,
  scheduleTiming,
  warnRunBeforeLast,
  type DisplaySchedule,
} from '../../../src/client/replay/creak';
import {
  createReplayPlayer,
  frameAt,
  TICK_MS,
} from '../../../src/client/replay/player';

type WarnFrame = { warn: boolean };

/** `count` frames with warn set on the given index ranges [from, to). */
function framesWith(
  count: number,
  warnRanges: Array<[number, number]> = []
): WarnFrame[] {
  return Array.from({ length: count }, (_, i) => ({
    warn: warnRanges.some(([a, b]) => i >= a && i < b),
  }));
}

/** Display time at which the last (failure) frame is first shown. */
function failureShownAt(schedule: DisplaySchedule): number {
  return schedule.durationMs;
}

/** Creak flag sampled every millisecond over [fromMs, toMs). */
function creakSamples(
  schedule: DisplaySchedule,
  fromMs: number,
  toMs: number
): boolean[] {
  const out: boolean[] = [];
  for (let t = Math.max(0, fromMs); t < toMs; t += 1) {
    out.push(positionAt(schedule, t).creak);
  }
  return out;
}

describe('creakSchedule', () => {
  it('leaves a Success at normal speed with creak on warn frames only', () => {
    const frames = framesWith(300, [[100, 140]]);
    const schedule = creakSchedule(frames, { outcome: 'success' });
    expect(schedule.leadIn).toBe(false);
    expect(schedule.durationMs).toBeCloseTo(299 * TICK_MS, 9);
    for (let t = 0; t < schedule.durationMs + 500; t += 7.3) {
      const pos = positionAt(schedule, t);
      const plain = frameAt(t, frames.length);
      expect(pos.index).toBe(plain.index);
      expect(pos.alpha).toBe(plain.alpha);
      expect(pos.finished).toBe(plain.finished);
      expect(pos.creak).toBe(
        plain.finished ? false : frames[plain.index]?.warn === true
      );
    }
    expect(schedule.segments.map((s) => s.creak)).toStrictEqual([
      false,
      true,
      false,
    ]);
  });

  it('adds a slow-motion creak lead-in of at least 0.8 s before a failure with no warning', () => {
    const frames = framesWith(200);
    const schedule = creakSchedule(frames, { outcome: 'failure' });
    expect(schedule.leadIn).toBe(true);
    const lead = schedule.segments.at(-1);
    expect(lead?.creak).toBe(true);
    expect(lead?.toFrame).toBe(199);
    expect(lead?.fromFrame).toBe(199 - MIN_SLOW_FRAMES);
    expect(lead?.speed).toBeLessThan(1);

    const shown = failureShownAt(schedule);
    expect(creakSamples(schedule, shown - CREAK_LEAD_MS, shown)).not.toContain(
      false
    );
    // The failure frame appears exactly at the end of the lead-in, without creak.
    expect(positionAt(schedule, shown - 0.001).index).toBeLessThan(199);
    expect(positionAt(schedule, shown)).toStrictEqual({
      index: 199,
      alpha: 0,
      finished: true,
      creak: false,
    });
    // Before the lead-in, playback is unchanged.
    expect(positionAt(schedule, 1000)).toStrictEqual({
      ...frameAt(1000, frames.length),
      creak: false,
    });
  });

  it('stretches a short warn run so the creak still lasts 0.8 s', () => {
    // 30 warn frames (0.5 s) right before the failure.
    const frames = framesWith(200, [[169, 199]]);
    expect(warnRunBeforeLast(frames)).toBe(30);
    const schedule = creakSchedule(frames, { outcome: 'failure' });
    expect(schedule.leadIn).toBe(true);
    expect(schedule.segments.at(-1)?.fromFrame).toBe(169);
    const shown = failureShownAt(schedule);
    expect(creakSamples(schedule, shown - CREAK_LEAD_MS, shown)).not.toContain(
      false
    );
  });

  it('keeps normal speed when at least 0.8 s of warning already precedes the failure', () => {
    const frames = framesWith(200, [[199 - CREAK_LEAD_FRAMES, 199]]);
    const schedule = creakSchedule(frames, { outcome: 'failure' });
    expect(schedule.leadIn).toBe(false);
    expect(schedule.durationMs).toBeCloseTo(199 * TICK_MS, 9);
    const shown = failureShownAt(schedule);
    expect(
      creakSamples(schedule, shown - CREAK_LEAD_MS + 1, shown)
    ).not.toContain(false);
    for (const t of [0, 250, 1000, 3000]) {
      const pos = positionAt(schedule, t);
      const plain = frameAt(t, frames.length);
      expect([pos.index, pos.alpha]).toStrictEqual([plain.index, plain.alpha]);
    }
  });

  it('creaks on a hold when the failure is the only frame, and handles no frames', () => {
    const single = creakSchedule(framesWith(1), { outcome: 'failure' });
    expect(single.durationMs).toBe(CREAK_LEAD_MS);
    expect(positionAt(single, 400)).toStrictEqual({
      index: 0,
      alpha: 0,
      finished: false,
      creak: true,
    });
    expect(positionAt(single, CREAK_LEAD_MS).finished).toBe(true);

    const none = creakSchedule([], { outcome: 'failure' });
    expect(none.durationMs).toBe(0);
    expect(positionAt(none, 0)).toStrictEqual({
      index: 0,
      alpha: 0,
      finished: true,
      creak: false,
    });
  });

  it('moves forward through the lead-in without skipping back', () => {
    const frames = framesWith(120);
    const schedule = creakSchedule(frames, { outcome: 'failure' });
    let previous = -1;
    for (let t = 0; t <= schedule.durationMs; t += 3) {
      const pos = positionAt(schedule, t);
      const value = pos.index + pos.alpha;
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });
});

describe('createCreakSoundGate', () => {
  it('plays on the first creaking frame and then at most once per gap', () => {
    const gate = createCreakSoundGate();
    expect(gate.update(false, 0)).toBe(false);
    expect(gate.update(true, 100)).toBe(true);
    expect(gate.update(true, 100 + CREAK_SOUND_GAP_MS - 1)).toBe(false);
    expect(gate.update(true, 100 + CREAK_SOUND_GAP_MS)).toBe(true);
    expect(gate.update(false, 2000)).toBe(false);
    expect(gate.update(true, 2001)).toBe(true);
  });
});

describe('replay player with the creak schedule', () => {
  function fakeClock() {
    let time = 0;
    let nextId = 1;
    const queue = new Map<number, (t: number) => void>();
    return {
      now: () => time,
      raf: (cb: (t: number) => void) => {
        const id = nextId++;
        queue.set(id, cb);
        return id;
      },
      caf: (id: number) => {
        queue.delete(id);
      },
      advance(ms: number) {
        time += ms;
        const due = [...queue.values()];
        queue.clear();
        for (const cb of due) cb(time);
      },
    };
  }

  it('reports the creak flag, ends after the lead-in plus hold, and Skip ends at once', () => {
    const frames = framesWith(120);
    const schedule = creakSchedule(frames, { outcome: 'failure' });
    const clock = fakeClock();
    const creaks: boolean[] = [];
    let done = 0;
    const player = createReplayPlayer({
      frames,
      timing: scheduleTiming(schedule),
      holdMs: 100,
      onFrame: (_index, _alpha, _next, info) => creaks.push(info.creak),
      onDone: () => {
        done++;
      },
      now: clock.now,
      raf: clock.raf,
      caf: clock.caf,
    });
    player.play();
    expect(creaks).toStrictEqual([false]);
    // Normal speed would end at 119 frames ≈ 1983 ms; the lead-in adds time.
    clock.advance(schedule.durationMs - 10);
    expect(creaks.at(-1)).toBe(true);
    expect(done).toBe(0);
    clock.advance(10 + 98);
    expect(done).toBe(0);
    clock.advance(4);
    expect(done).toBe(1);

    const again = createReplayPlayer({
      frames,
      timing: scheduleTiming(schedule),
      onFrame: () => {},
      onDone: () => {
        done++;
      },
      now: clock.now,
      raf: clock.raf,
      caf: clock.caf,
    });
    again.play();
    clock.advance(schedule.durationMs - 50);
    again.skip();
    expect(done).toBe(2);
    expect(again.state).toBe('done');
  });
});
