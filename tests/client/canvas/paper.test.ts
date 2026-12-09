// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  GRAIN_SIZE,
  SHADOW_LAYERS,
  cachedJitterRect,
  createGrainPattern,
  grainTile,
  jitterRect,
  paperShape,
  type TextureFactory,
} from '../../../src/client/canvas/paper';
import { drawPassenger } from '../../../src/client/canvas/passengers';
import { computeLayout } from '../../../src/client/canvas/layout';
import {
  type CanvasTarget,
  createRenderer,
} from '../../../src/client/canvas/renderer';
import { simulate } from '../../../src/shared/sim/simulate';
import { resolveWorld } from '../../../src/shared/sim/world';
import { createFakeCtx, type FakeCtx } from '../../fakes/fakeCanvas';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

// Paper-craft finish (task 8.2, Req 21.1): the grain tile is generated once
// and shared, jittered outlines are seeded and cached so edges never flicker,
// shadows are layered flat fills, and cheering Passengers get still confetti.

function countingFactory(): { factory: TextureFactory; made: () => number } {
  let made = 0;
  const factory: TextureFactory = (width, height) => {
    made++;
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    return { source, ctx: createFakeCtx() };
  };
  return { factory, made: () => made };
}

function target(ctx: FakeCtx): CanvasTarget {
  return { width: 300, height: 150, getContext: () => ctx };
}

const fills = (ctx: FakeCtx) => ctx.calls.filter((c) => c.name === 'fill').length;

describe('paper grain', () => {
  it('paints the tile once per factory and seed, shared by every renderer', () => {
    const { factory, made } = countingFactory();
    const first = grainTile(factory, 42);
    expect(made()).toBe(1);
    expect(grainTile(factory, 42)).toBe(first);
    expect(made()).toBe(1);
    grainTile(factory, 43);
    expect(made()).toBe(2);

    const a = createFakeCtx();
    const b = createFakeCtx();
    createGrainPattern(a, factory, 42);
    createGrainPattern(b, factory, 42);
    expect(made()).toBe(2);
    // Each target context gets its own pattern from the shared tile.
    for (const ctx of [a, b]) {
      expect(ctx.calls).toEqual([
        { name: 'createPattern', args: [first?.source, 'repeat'] },
      ]);
    }
  });

  it('never repaints the grain while frames are drawn', () => {
    const { factory, made } = countingFactory();
    const ctx = createFakeCtx();
    const renderer = createRenderer(target(ctx), {
      textureFactory: factory,
      grainSeed: 777,
    });
    renderer.resize(computeLayout(360));
    const world = resolveWorld(calmLevel, calmConfig);
    const frames = simulate(calmDesign, world, { frames: true }).frames ?? [];
    for (const frame of frames.slice(0, 30)) {
      renderer.drawFrame({ world, design: calmDesign, reducedMotion: false }, frame);
    }
    expect(made()).toBe(1);
    expect(ctx.calls.filter((c) => c.name === 'createPattern')).toHaveLength(1);
    expect(GRAIN_SIZE).toBeGreaterThan(0);
  });
});

describe('jittered edges', () => {
  it('are computed once and reused, with the same points as jitterRect', () => {
    const a = cachedJitterRect(3, 4, 50, 20, 1234, 1.5, 3);
    const b = cachedJitterRect(3, 4, 50, 20, 1234, 1.5, 3);
    expect(b).toBe(a);
    expect(a).toEqual(jitterRect(3, 4, 50, 20, 1234, 1.5, 3));
    expect(cachedJitterRect(3, 4, 50, 20, 1235, 1.5, 3)).not.toEqual(a);
  });

  it('give identical raft and dock outlines on consecutive frames', () => {
    const world = resolveWorld(calmLevel, calmConfig);
    const frame = simulate(calmDesign, world, { frames: true }).frames?.[10];
    if (!frame) throw new Error('missing frame');
    const draw = () => {
      const ctx = createFakeCtx();
      const renderer = createRenderer(target(ctx), { textureFactory: () => null });
      renderer.resize(computeLayout(360));
      renderer.drawFrame({ world, design: calmDesign, reducedMotion: false }, frame);
      return ctx.calls;
    };
    expect(draw()).toEqual(draw());
  });
});

describe('layered shadows', () => {
  it('draws every shadow layer under the fill, and none without a shadow', () => {
    const trace = (c: FakeCtx) => {
      c.beginPath();
      c.rect(0, 0, 10, 10);
    };
    const shadowed = createFakeCtx();
    paperShape(shadowed, () => trace(shadowed), { fill: '#fff', shadow: 2 });
    expect(fills(shadowed)).toBe(SHADOW_LAYERS.length + 1);
    expect(shadowed.calls.filter((c) => c.name === 'translate')).toEqual(
      SHADOW_LAYERS.map((l) => ({ name: 'translate', args: [2 * l.dx, 2 * l.dy] }))
    );
    expect(shadowed.depth()).toBe(0);

    const flat = createFakeCtx();
    paperShape(flat, () => trace(flat), { fill: '#fff' });
    expect(fills(flat)).toBe(1);
  });
});

describe('cheer confetti (Req 21.2)', () => {
  it('appears only when cheering, is seeded, and does not move', () => {
    const draw = (pose: 'idle' | 'cheer', seed: number) => {
      const ctx = createFakeCtx();
      drawPassenger(ctx, 'bunny', 0, -44, 44, { pose, grain: null, seed });
      return ctx;
    };
    const idle = draw('idle', 5);
    expect(JSON.stringify(draw('idle', 6).calls)).toBe(JSON.stringify(idle.calls));
    const cheer = draw('cheer', 5);
    expect(cheer.calls).toEqual(draw('cheer', 5).calls);
    expect(cheer.calls).not.toEqual(draw('cheer', 6).calls);
    expect(cheer.depth()).toBe(0);
  });
});
