// Replay player (Req 19.4, 19.5): plays recorded Simulation frames at 60
// Ticks per simulated second. Playback position comes from elapsed
// wall-clock time, not from the number of animation frames, so a 120 Hz
// display and a 30 Hz one finish the Voyage in the same time. Between two
// Ticks the raft is interpolated with `alpha`.
//
// Framework-free: the clock and the animation-frame scheduler are
// injectable so tests can drive it deterministically. An optional
// ReplayTiming replaces the plain 60 Ticks per second mapping, which is how
// the creak lead-in from replay/creak.ts slows down the end of a failure.

export const TICKS_PER_SECOND = 60;
/** Display time of one Tick at normal speed. */
export const TICK_MS = 1000 / TICKS_PER_SECOND;
/** How long the last frame stays on screen before onDone. */
export const DEFAULT_HOLD_MS = 600;

export type FramePosition = {
  /** Frame to draw, 0 .. frameCount − 1. */
  index: number;
  /** Progress from `index` toward `index + 1`, in [0, 1). 0 on the last frame. */
  alpha: number;
  /** True once the last frame is reached. */
  finished: boolean;
};

/**
 * Playback position after `elapsedMs` of a replay with `frameCount` frames.
 * Frame i is shown at i × TICK_MS; the last frame is reached at
 * (frameCount − 1) × TICK_MS. Negative or non-finite times count as 0.
 */
export function frameAt(elapsedMs: number, frameCount: number): FramePosition {
  if (!Number.isFinite(frameCount) || frameCount <= 0) {
    return { index: 0, alpha: 0, finished: true };
  }
  const last = Math.floor(frameCount) - 1;
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  const ticks = (elapsed * TICKS_PER_SECOND) / 1000;
  if (ticks >= last) return { index: last, alpha: 0, finished: true };
  const index = Math.floor(ticks);
  return { index, alpha: ticks - index, finished: false };
}

/** Total playback time including the final hold, in ms. */
export function replayDurationMs(
  frameCount: number,
  holdMs: number = DEFAULT_HOLD_MS
): number {
  if (!Number.isFinite(frameCount) || frameCount <= 0) return 0;
  // Multiply before dividing so whole seconds stay exact (60 Ticks → 1000 ms).
  const lastFrameMs = ((Math.floor(frameCount) - 1) * 1000) / TICKS_PER_SECOND;
  return lastFrameMs + Math.max(0, holdMs);
}

export type RafLike = (callback: (timeMs: number) => void) => number;
export type CafLike = (handle: number) => void;

/** A playback position plus whether the creak cue is active there (Req 20.1, 20.2). */
export type TimedPosition = FramePosition & { creak: boolean };

/**
 * Maps display time to a frame position. The default timing is frameAt
 * (60 Ticks per second, no creak); replay/creak.ts builds one with a
 * slow-motion creak lead-in before a failure.
 */
export type ReplayTiming = {
  /** Display time at which the last frame is reached, before the final hold. */
  durationMs: number;
  positionAt(elapsedMs: number): TimedPosition;
};

/** Extra detail for each drawn frame. */
export type FrameInfo = {
  /** The creak cue is active on this display frame. */
  creak: boolean;
  /** Display time since play(), in ms; drives the creak animation. */
  elapsedMs: number;
};

export type ReplayPlayerOptions<F> = {
  frames: readonly F[];
  /**
   * Draw `frames[index]`, moved toward `next` by `alpha` when `next` is given.
   * Called when the position changes, and on every display frame while the
   * creak cue is active so its animation keeps moving.
   */
  onFrame: (index: number, alpha: number, next: F | undefined, info: FrameInfo) => void;
  /** Called exactly once, after the final hold or on skip(). Never after stop(). */
  onDone: () => void;
  /** Final-frame hold in ms (default DEFAULT_HOLD_MS). */
  holdMs?: number;
  /** Display timing; defaults to plain 60 Ticks per second playback. */
  timing?: ReplayTiming;
  /** Clock in ms; defaults to performance.now() or Date.now(). */
  now?: () => number;
  /**
   * Scheduler pair; both must be given to take effect. Defaults to
   * requestAnimationFrame, or a 16 ms timer outside a browser.
   */
  raf?: RafLike;
  caf?: CafLike;
};

export type PlayerState = 'idle' | 'playing' | 'done' | 'stopped';

export type ReplayPlayer = {
  /** Starts playback; draws frame 0 at once. No-op unless idle. */
  play(): void;
  /** Ends playback and calls onDone immediately, once. */
  skip(): void;
  /** Cancels playback without calling onDone. */
  stop(): void;
  readonly state: PlayerState;
};

function defaultNow(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now();
  }
  return Date.now();
}

function defaultRaf(): { raf: RafLike; caf: CafLike } {
  if (
    typeof requestAnimationFrame === 'function' &&
    typeof cancelAnimationFrame === 'function'
  ) {
    return {
      raf: (cb) => requestAnimationFrame(cb),
      caf: (handle) => cancelAnimationFrame(handle),
    };
  }
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let nextId = 1;
  return {
    raf: (cb) => {
      const id = nextId++;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          cb(defaultNow());
        }, 16)
      );
      return id;
    },
    caf: (handle) => {
      const timer = timers.get(handle);
      if (timer !== undefined) clearTimeout(timer);
      timers.delete(handle);
    },
  };
}

export function createReplayPlayer<F>(
  options: ReplayPlayerOptions<F>
): ReplayPlayer {
  const { frames, onFrame, onDone } = options;
  const holdMs = Math.max(0, options.holdMs ?? DEFAULT_HOLD_MS);
  const now = options.now ?? defaultNow;
  // A custom scheduler is used only as a raf/caf pair.
  const { raf, caf } =
    options.raf && options.caf
      ? { raf: options.raf, caf: options.caf }
      : defaultRaf();

  const frameCount = frames.length;
  const timing: ReplayTiming = options.timing ?? {
    durationMs: replayDurationMs(frameCount, 0),
    positionAt: (elapsedMs) => ({
      ...frameAt(elapsedMs, frameCount),
      creak: false,
    }),
  };
  const endMs = Math.max(0, timing.durationMs) + holdMs;
  let state: PlayerState = 'idle';
  let startMs = 0;
  let handle: number | null = null;
  let lastIndex = -1;
  let lastAlpha = -1;
  let lastCreak = false;

  function cancel(): void {
    if (handle !== null) caf(handle);
    handle = null;
  }

  function finish(): void {
    if (state === 'done' || state === 'stopped') return;
    cancel();
    state = 'done';
    onDone();
  }

  function draw(elapsedMs: number): boolean {
    const pos = timing.positionAt(elapsedMs);
    if (
      pos.index !== lastIndex ||
      pos.alpha !== lastAlpha ||
      pos.creak !== lastCreak ||
      pos.creak
    ) {
      lastIndex = pos.index;
      lastAlpha = pos.alpha;
      lastCreak = pos.creak;
      const next = pos.alpha > 0 ? frames[pos.index + 1] : undefined;
      onFrame(pos.index, pos.alpha, next, { creak: pos.creak, elapsedMs });
    }
    return pos.finished;
  }

  function step(): void {
    handle = null;
    if (state !== 'playing') return;
    const elapsed = now() - startMs;
    draw(elapsed);
    if (elapsed >= endMs) {
      finish();
      return;
    }
    handle = raf(step);
  }

  return {
    get state() {
      return state;
    },
    play() {
      if (state !== 'idle') return;
      state = 'playing';
      if (frames.length === 0) {
        finish();
        return;
      }
      startMs = now();
      draw(0);
      handle = raf(step);
    },
    skip() {
      finish();
    },
    stop() {
      if (state === 'done' || state === 'stopped') return;
      cancel();
      state = 'stopped';
    },
  };
}
