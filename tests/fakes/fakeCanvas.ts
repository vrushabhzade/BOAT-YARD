import type { Ctx2D } from '../../src/client/canvas/context';

// A recording stand-in for CanvasRenderingContext2D, enough for the
// renderer's drawing calls in a Node test environment.

export type CanvasCall = { name: string; args: unknown[] };

export type FakeCtx = Ctx2D & {
  calls: CanvasCall[];
  /** Current save() nesting depth; negative means an unmatched restore(). */
  depth: () => number;
  minDepth: () => number;
};

export function createFakeCtx(): FakeCtx {
  const calls: CanvasCall[] = [];
  let depth = 0;
  let minDepth = 0;
  const rec =
    (name: string) =>
    (...args: unknown[]): void => {
      calls.push({ name, args });
    };
  return {
    calls,
    depth: () => depth,
    minDepth: () => minDepth,
    save: () => {
      calls.push({ name: 'save', args: [] });
      depth += 1;
    },
    restore: () => {
      calls.push({ name: 'restore', args: [] });
      depth -= 1;
      minDepth = Math.min(minDepth, depth);
    },
    beginPath: rec('beginPath'),
    closePath: rec('closePath'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    quadraticCurveTo: rec('quadraticCurveTo'),
    bezierCurveTo: rec('bezierCurveTo'),
    arc: rec('arc'),
    ellipse: rec('ellipse'),
    rect: rec('rect'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    fillRect: rec('fillRect'),
    clearRect: rec('clearRect'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    scale: rec('scale'),
    setTransform: rec('setTransform'),
    createLinearGradient: (...args: unknown[]) => {
      calls.push({ name: 'createLinearGradient', args });
      return { addColorStop: rec('addColorStop') };
    },
    createPattern: (...args: unknown[]) => {
      calls.push({ name: 'createPattern', args });
      return null;
    },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
  };
}

/** True when every numeric argument of every recorded call is finite. */
export function allArgsFinite(calls: readonly CanvasCall[]): boolean {
  return calls.every((call) =>
    call.args.every((arg) => typeof arg !== 'number' || Number.isFinite(arg))
  );
}
