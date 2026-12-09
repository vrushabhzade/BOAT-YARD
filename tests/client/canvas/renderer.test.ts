import { describe, expect, it } from 'vitest';
import { computeLayout } from '../../../src/client/canvas/layout';
import {
  GRAIN_SIZE,
  createGrainPattern,
  jitterRect,
  paintGrain,
} from '../../../src/client/canvas/paper';
import {
  type PassengerPose,
  drawCake,
  drawPassenger,
} from '../../../src/client/canvas/passengers';
import { drawPart } from '../../../src/client/canvas/raft';
import {
  type CanvasTarget,
  type Scene,
  cameraFor,
  createRenderer,
  creakWobble,
  interpolatePose,
} from '../../../src/client/canvas/renderer';
import {
  CELL,
  PART_TYPES,
  PASSENGER_KINDS,
} from '../../../src/shared/sim/constants';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  Frame,
  PlacedPart,
  RaftDesign,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import {
  allArgsFinite,
  createFakeCtx,
  type FakeCtx,
} from '../../fakes/fakeCanvas';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

const world = resolveWorld(calmLevel, calmConfig);

/** Every Part type, every roster Passenger kind and the cake (drawing does not need a valid design). */
const showcase: RaftDesign = {
  v: 1,
  parts: [
    ...[0, 1, 2, 3, 4, 5, 6].map((col): PlacedPart => ({
      type: 'barrel',
      col,
      row: 0,
    })),
    ...[0, 1, 2, 3, 4, 5, 6].map((col): PlacedPart => ({
      type: 'plank',
      col,
      row: 1,
    })),
    { type: 'sail', col: 6, row: 2 },
    { type: 'sail', col: 6, row: 3 },
  ],
  passengers: [
    { id: 'b1', col: 0, row: 2 },
    { id: 'd1', col: 1, row: 2 },
    { id: 'c1', col: 2, row: 2 },
    { id: 'e1', col: 3, row: 2 },
  ],
  cake: { col: 5, row: 2 },
};

function target(
  ctx: FakeCtx | null
): CanvasTarget & { style: { width: string; height: string } } {
  return {
    width: 300,
    height: 150,
    style: { width: '', height: '' },
    getContext: () => ctx,
  };
}

function scene(design: RaftDesign, extra: Partial<Scene> = {}): Scene {
  return { world, design, reducedMotion: false, ...extra };
}

function recordedFrames(): Frame[] {
  const result = simulate(calmDesign, world, { frames: true });
  if (!result.frames || result.frames.length === 0)
    throw new Error('no frames');
  return result.frames;
}

function expectBalanced(ctx: FakeCtx): void {
  expect(ctx.depth()).toBe(0);
  expect(ctx.minDepth()).toBe(0);
  expect(allArgsFinite(ctx.calls)).toBe(true);
}

describe('createRenderer', () => {
  it('sizes the backing store and CSS size on resize', () => {
    const canvas = target(createFakeCtx());
    const renderer = createRenderer(canvas, { textureFactory: () => null });
    const layout = computeLayout(390, 420, 2);
    renderer.resize(layout);
    expect(renderer.available).toBe(true);
    expect(renderer.layout).toBe(layout);
    expect(canvas.width).toBe(780);
    expect(canvas.height).toBe(840);
    expect(canvas.style.width).toBe('390px');
    expect(canvas.style.height).toBe('420px');
  });

  it('draws the Build view with every Part, Passenger kind and the cake', () => {
    const ctx = createFakeCtx();
    const renderer = createRenderer(target(ctx), {
      textureFactory: () => null,
    });
    renderer.resize(computeLayout(360, undefined, 2));
    renderer.drawBuild(
      scene(showcase, {
        timeMs: 1234,
        highlights: [{ col: 7, row: 0 }],
        poses: { b1: 'cheer', d1: 'worried', c1: 'seasick' },
      })
    );
    expect(ctx.calls[0]).toEqual({
      name: 'setTransform',
      args: [2, 0, 0, 2, 0, 0],
    });
    expect(ctx.calls.filter((c) => c.name === 'fill').length).toBeGreaterThan(
      50
    );
    expectBalanced(ctx);
  });

  it('draws the same Build view call-for-call twice (seeded visuals)', () => {
    const draw = () => {
      const ctx = createFakeCtx();
      const renderer = createRenderer(target(ctx), {
        textureFactory: () => null,
      });
      renderer.resize(computeLayout(430));
      renderer.drawBuild(scene(showcase, { timeMs: 500 }));
      return ctx.calls;
    };
    expect(draw()).toEqual(draw());
  });

  it('ignores time under reduced motion', () => {
    const draw = (timeMs: number) => {
      const ctx = createFakeCtx();
      const renderer = createRenderer(target(ctx), {
        textureFactory: () => null,
      });
      renderer.resize(computeLayout(360));
      renderer.drawBuild(scene(showcase, { timeMs, reducedMotion: true }));
      return ctx.calls;
    };
    expect(draw(0)).toEqual(draw(98_765));
  });

  it('draws recorded Simulation frames, with and without interpolation', () => {
    const frames = recordedFrames();
    const ctx = createFakeCtx();
    const renderer = createRenderer(target(ctx), {
      textureFactory: () => null,
    });
    renderer.resize(computeLayout(360, 480, 3));
    const picks = [0, Math.floor(frames.length / 2), frames.length - 1];
    for (const i of picks) {
      const frame = frames[i];
      if (!frame) throw new Error('missing frame');
      renderer.drawFrame(scene(calmDesign), frame);
      renderer.drawFrame(
        scene(calmDesign, { defaultPose: 'cheer' }),
        frame,
        0.5,
        frames[i + 1]
      );
    }
    expectBalanced(ctx);
  });

  it('rotates the raft by −theta so a nose-up tilt lifts the high columns', () => {
    const frames = recordedFrames();
    const base = frames[0];
    if (!base) throw new Error('missing frame');
    const tilted: Frame = { ...base, theta: 100_000, logs: [3 * CELL] };
    const ctx = createFakeCtx();
    const renderer = createRenderer(target(ctx), {
      textureFactory: () => null,
    });
    renderer.resize(computeLayout(360));
    renderer.drawFrame(scene(showcase), tilted);
    expect(ctx.calls.filter((c) => c.name === 'rotate')).toContainEqual({
      name: 'rotate',
      args: [-0.1],
    });
    expectBalanced(ctx);
  });

  it('draws the creak cue: wobble and strain lines, still lines only under reduced motion', () => {
    const frame = recordedFrames()[0];
    if (!frame) throw new Error('missing frame');
    const draw = (extra: Partial<Scene>) => {
      const ctx = createFakeCtx();
      const renderer = createRenderer(target(ctx), {
        textureFactory: () => null,
      });
      renderer.resize(computeLayout(360));
      renderer.drawFrame(scene(calmDesign, extra), frame);
      expectBalanced(ctx);
      return ctx.calls;
    };
    const rotations = (calls: FakeCtx['calls']) =>
      calls.filter((c) => c.name === 'rotate').length;
    const strokes = (calls: FakeCtx['calls']) =>
      calls.filter((c) => c.name === 'stroke').length;

    const plain = draw({});
    const creaking = draw({ creak: true, creakPhaseMs: 120 });
    expect(rotations(creaking)).toBe(rotations(plain) + 1);
    expect(strokes(creaking)).toBe(strokes(plain) + 6);
    expect(creakWobble(scene(calmDesign, { creak: true, creakPhaseMs: 120 }))).not.toBe(0);

    const still = (phase: number) =>
      draw({ creak: true, creakPhaseMs: phase, reducedMotion: true });
    expect(rotations(still(120))).toBe(rotations(draw({ reducedMotion: true })));
    expect(strokes(still(120))).toBe(
      strokes(draw({ reducedMotion: true })) + 6
    );
    expect(still(120)).toEqual(still(9_999));
  });

  it('is a no-op without a 2D context or before the first resize', () => {
    const none = createRenderer(target(null));
    expect(none.available).toBe(false);
    none.resize(computeLayout(360));
    none.drawBuild(scene(showcase));

    const ctx = createFakeCtx();
    const early = createRenderer(target(ctx), { textureFactory: () => null });
    early.drawBuild(scene(showcase));
    expect(ctx.calls).toEqual([]);
  });
});

describe('cameraFor and interpolatePose', () => {
  const layout = computeLayout(360);

  it('follows the raft, never past the end of the Far_Dock', () => {
    expect(cameraFor(layout, 0, world.farDock)).toBe(0);
    expect(cameraFor(layout, 2 * CELL, world.farDock)).toBe(2 * CELL);
    const stop = cameraFor(layout, 100 * CELL, world.farDock);
    expect(stop).toBeLessThan(100 * CELL);
    expect(cameraFor(layout, 200 * CELL, world.farDock)).toBe(stop);
  });

  it('interpolates x, y and theta between frames', () => {
    const frames = recordedFrames();
    const a = frames[0];
    if (!a) throw new Error('missing frame');
    const b: Frame = { ...a, x: a.x + 1000, y: a.y - 200, theta: a.theta + 50 };
    expect(interpolatePose(a, b, 0.5)).toEqual({
      x: a.x + 500,
      y: a.y - 100,
      theta: a.theta + 25,
    });
    expect(interpolatePose(a, undefined, 0.5)).toEqual({
      x: a.x,
      y: a.y,
      theta: a.theta,
    });
    expect(interpolatePose(a, b, 7)).toEqual({
      x: b.x,
      y: b.y,
      theta: b.theta,
    });
  });
});

describe('shape helpers', () => {
  it('draws every Part type, Passenger kind and pose without errors', () => {
    const ctx = createFakeCtx();
    for (const type of PART_TYPES) drawPart(ctx, type, 0, -44, 44, 7, null);
    const poses: PassengerPose[] = ['idle', 'cheer', 'worried', 'seasick'];
    for (const kind of PASSENGER_KINDS) {
      for (const pose of poses) {
        drawPassenger(ctx, kind, 0, -88, 44, { pose, grain: null, facing: -1 });
      }
    }
    drawCake(ctx, 0, -88, 44, null);
    expectBalanced(ctx);
  });

  it('jitters edges deterministically within the requested amount', () => {
    const a = jitterRect(10, 20, 40, 30, 99, 2, 3);
    expect(a).toEqual(jitterRect(10, 20, 40, 30, 99, 2, 3));
    expect(a).not.toEqual(jitterRect(10, 20, 40, 30, 100, 2, 3));
    expect(a).toHaveLength(12);
    for (const p of a) {
      expect(p.x).toBeGreaterThanOrEqual(8);
      expect(p.x).toBeLessThanOrEqual(52);
      expect(p.y).toBeGreaterThanOrEqual(18);
      expect(p.y).toBeLessThanOrEqual(52);
    }
  });

  it('paints a seeded grain tile and builds a pattern from the factory surface', () => {
    const tile = createFakeCtx();
    paintGrain(tile, GRAIN_SIZE, 1);
    expect(
      tile.calls.filter((c) => c.name === 'fillRect').length
    ).toBeGreaterThan(100);
    const again = createFakeCtx();
    paintGrain(again, GRAIN_SIZE, 1);
    expect(again.calls).toEqual(tile.calls);

    const targetCtx = createFakeCtx();
    expect(createGrainPattern(targetCtx, () => null, 1)).toBeNull();
    expect(targetCtx.calls).toEqual([]);
  });
});
