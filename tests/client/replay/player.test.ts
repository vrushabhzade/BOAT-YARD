import { describe, expect, it } from 'vitest';
import {
  createReplayPlayer,
  DEFAULT_HOLD_MS,
  frameAt,
  replayDurationMs,
  TICK_MS,
} from '../../../src/client/replay/player';

describe('frameAt', () => {
  it('advances 60 frames per second of elapsed time', () => {
    expect(frameAt(0, 100)).toStrictEqual({ index: 0, alpha: 0, finished: false });
    expect(frameAt(1000, 100)).toStrictEqual({ index: 60, alpha: 0, finished: false });
    expect(frameAt(500, 100).index).toBe(30);
  });

  it('reports the fraction between two frames as alpha', () => {
    const pos = frameAt(TICK_MS * 10.25, 100);
    expect(pos.index).toBe(10);
    expect(pos.alpha).toBeCloseTo(0.25, 9);
    expect(pos.finished).toBe(false);
  });

  it('stops on the last frame with alpha 0', () => {
    expect(frameAt(TICK_MS * 9, 10)).toStrictEqual({ index: 9, alpha: 0, finished: true });
    expect(frameAt(1e9, 10)).toStrictEqual({ index: 9, alpha: 0, finished: true });
  });

  it('treats negative and non-finite times as 0 and empty replays as finished', () => {
    expect(frameAt(-50, 10)).toStrictEqual({ index: 0, alpha: 0, finished: false });
    expect(frameAt(Number.NaN, 10)).toStrictEqual({ index: 0, alpha: 0, finished: false });
    expect(frameAt(0, 0)).toStrictEqual({ index: 0, alpha: 0, finished: true });
    expect(frameAt(0, 1)).toStrictEqual({ index: 0, alpha: 0, finished: true });
  });
});

/** Manual clock and animation-frame queue. */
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
    pending: () => queue.size,
    /** Moves the clock forward and runs the callbacks queued before the move. */
    advance(ms: number) {
      time += ms;
      const due = [...queue.entries()];
      queue.clear();
      for (const [, cb] of due) cb(time);
    },
  };
}

type Call = { index: number; alpha: number; next: number | undefined };

function setup(frameCount: number, holdMs?: number) {
  const clock = fakeClock();
  const frames = Array.from({ length: frameCount }, (_, i) => i);
  const calls: Call[] = [];
  let done = 0;
  const player = createReplayPlayer({
    frames,
    onFrame: (index, alpha, next) => calls.push({ index, alpha, next }),
    onDone: () => {
      done++;
    },
    ...(holdMs !== undefined ? { holdMs } : {}),
    now: clock.now,
    raf: clock.raf,
    caf: clock.caf,
  });
  return { clock, calls, player, doneCount: () => done };
}

describe('createReplayPlayer', () => {
  it('draws frame 0 on play and follows elapsed time, not animation-frame count', () => {
    const { clock, calls, player } = setup(121);
    player.play();
    expect(calls).toStrictEqual([{ index: 0, alpha: 0, next: undefined }]);

    // One slow 500 ms display frame jumps straight to Tick 30.
    clock.advance(500);
    expect(calls.at(-1)?.index).toBe(30);

    // Many fast display frames add up to the same 60 Ticks per second.
    for (let i = 0; i < 25; i++) clock.advance(20);
    expect(calls.at(-1)?.index).toBe(60);
  });

  it('interpolates toward the next frame with alpha', () => {
    const { clock, calls, player } = setup(10);
    player.play();
    clock.advance(TICK_MS * 2.5);
    const last = calls.at(-1);
    expect(last?.index).toBe(2);
    expect(last?.alpha).toBeCloseTo(0.5, 9);
    expect(last?.next).toBe(3);
  });

  it('holds the final frame before calling onDone once', () => {
    const { clock, calls, player, doneCount } = setup(61, 600);
    player.play();
    clock.advance(1000); // last frame (Tick 60) reached
    expect(calls.at(-1)).toStrictEqual({ index: 60, alpha: 0, next: undefined });
    expect(doneCount()).toBe(0);
    clock.advance(599);
    expect(doneCount()).toBe(0);
    clock.advance(1);
    expect(doneCount()).toBe(1);
    expect(player.state).toBe('done');
    expect(clock.pending()).toBe(0);
    // The last frame is drawn once, not on every held display frame.
    expect(calls.filter((c) => c.index === 60)).toHaveLength(1);
  });

  it('uses the default hold when none is given', () => {
    const { clock, player, doneCount } = setup(61);
    player.play();
    clock.advance(1000 + DEFAULT_HOLD_MS - 1);
    expect(doneCount()).toBe(0);
    clock.advance(1);
    expect(doneCount()).toBe(1);
    expect(replayDurationMs(61)).toBeCloseTo(1000 + DEFAULT_HOLD_MS, 9);
  });

  it('skip calls onDone immediately and exactly once', () => {
    const { clock, player, doneCount } = setup(600);
    player.play();
    clock.advance(100);
    player.skip();
    expect(doneCount()).toBe(1);
    expect(clock.pending()).toBe(0);
    player.skip();
    clock.advance(60_000);
    expect(doneCount()).toBe(1);
  });

  it('skip before play also ends the replay once', () => {
    const { player, doneCount } = setup(10);
    player.skip();
    player.play();
    expect(doneCount()).toBe(1);
  });

  it('stop cancels playback without calling onDone', () => {
    const { clock, calls, player, doneCount } = setup(600);
    player.play();
    clock.advance(100);
    const drawn = calls.length;
    player.stop();
    expect(clock.pending()).toBe(0);
    clock.advance(60_000);
    player.skip();
    expect(doneCount()).toBe(0);
    expect(calls).toHaveLength(drawn);
    expect(player.state).toBe('stopped');
  });

  it('finishes an empty replay at once', () => {
    const { calls, player, doneCount } = setup(0);
    player.play();
    expect(calls).toHaveLength(0);
    expect(doneCount()).toBe(1);
  });
});
