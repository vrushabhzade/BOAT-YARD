import { fnv1a, nextU32, seedPrng } from '../../shared/sim/prng';
import type { Ctx2D, Point } from './context';
import { PALETTE } from './palette';

// Paper-craft helpers: a generated paper-grain texture, seeded jittered
// edges and layered drop shadows. All randomness comes from the shared
// seeded PRNG, so a shape looks the same on every frame and every device.

/** Returns floats in [0, 1) from a seeded Mulberry32 stream. */
export type Rng = () => number;

export function makeRng(seed: number): Rng {
  let state = seedPrng(seed);
  return () => {
    const step = nextU32(state);
    state = step.state;
    return step.value / 0x1_0000_0000;
  };
}

/** Stable 32-bit seed for a visual element from its identifying parts. */
export function hashSeed(...parts: ReadonlyArray<string | number>): number {
  return fnv1a(parts.join(':'));
}

/**
 * Points around a rectangle with every vertex nudged by up to `amount` px,
 * like a hand-cut paper edge. `steps` points per side (at least 1).
 */
export function jitterRect(
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number,
  amount: number,
  steps = 2
): Point[] {
  const n = Math.max(1, Math.floor(steps));
  const rng = makeRng(seed);
  const nudge = () => (rng() * 2 - 1) * amount;
  const points: Point[] = [];
  const corners: Point[] = [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
  for (let side = 0; side < 4; side++) {
    const a = corners[side];
    const b = corners[(side + 1) % 4];
    if (!a || !b) continue;
    for (let i = 0; i < n; i++) {
      const t = i / n;
      points.push({
        x: a.x + (b.x - a.x) * t + nudge(),
        y: a.y + (b.y - a.y) * t + nudge(),
      });
    }
  }
  return points;
}

/** Nudges each point by up to `amount` px with a seeded stream. */
export function jitterPoints(
  points: readonly Point[],
  seed: number,
  amount: number
): Point[] {
  const rng = makeRng(seed);
  return points.map((p) => ({
    x: p.x + (rng() * 2 - 1) * amount,
    y: p.y + (rng() * 2 - 1) * amount,
  }));
}

/** Most cached shapes kept before the cache starts over. */
export const SHAPE_CACHE_LIMIT = 1024;

const shapeCache = new Map<string, readonly Point[]>();

/**
 * Returns the points stored under `key`, building them with `build` the
 * first time. Jittered outlines are seeded, so building them again would give
 * the same points; caching just keeps per-frame work and allocations down
 * (design: "edges jittered by a seeded PRNG that is precomputed once"). Keys
 * must include everything the shape depends on. The cache is cleared when it
 * reaches SHAPE_CACHE_LIMIT entries, e.g. after many resizes.
 */
export function cachedShape(
  key: string,
  build: () => readonly Point[]
): readonly Point[] {
  const hit = shapeCache.get(key);
  if (hit) return hit;
  if (shapeCache.size >= SHAPE_CACHE_LIMIT) shapeCache.clear();
  const points = build();
  shapeCache.set(key, points);
  return points;
}

/** Number of cached shapes (for tests). */
export function shapeCacheSize(): number {
  return shapeCache.size;
}

/** jitterRect through cachedShape: computed once per distinct argument list. */
export function cachedJitterRect(
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number,
  amount: number,
  steps = 2
): readonly Point[] {
  return cachedShape(`rect:${x}:${y}:${w}:${h}:${seed}:${amount}:${steps}`, () =>
    jitterRect(x, y, w, h, seed, amount, steps)
  );
}

export function tracePolygon(ctx: Ctx2D, points: readonly Point[]): void {
  ctx.beginPath();
  points.forEach((p, i) => {
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
}

export type PaperStyle = {
  fill: string | CanvasGradient;
  /** Drop-shadow offset in px; 0 disables the shadow layer. */
  shadow?: number;
  /** Paper-grain pattern laid over the fill. */
  grain?: CanvasPattern | null;
  /** Light cut-edge stroke; omitted when false. */
  edge?: boolean;
};

/**
 * The two drop-shadow layers under a paper shape, as offsets in units of
 * PaperStyle.shadow: a wide faint one (paper lifted off the page) and a
 * tight darker one (the contact shadow). Both are flat fills, so they cost
 * no blur on a phone.
 */
export const SHADOW_LAYERS: ReadonlyArray<{
  dx: number;
  dy: number;
  color: string;
}> = Object.freeze([
  { dx: 1.1, dy: 1.8, color: PALETTE.shadowSoft },
  { dx: 0.6, dy: 1, color: PALETTE.shadow },
]);

/**
 * Draws a path as a piece of paper: layered offset shadows, the fill, a
 * faint grain overlay and a light cut edge. `trace` must begin a new path.
 */
export function paperShape(
  ctx: Ctx2D,
  trace: (ctx: Ctx2D) => void,
  style: PaperStyle
): void {
  const shadow = style.shadow ?? 0;
  if (shadow > 0) {
    for (const layer of SHADOW_LAYERS) {
      ctx.save();
      ctx.translate(shadow * layer.dx, shadow * layer.dy);
      trace(ctx);
      ctx.fillStyle = layer.color;
      ctx.fill();
      ctx.restore();
    }
  }
  trace(ctx);
  ctx.fillStyle = style.fill;
  ctx.fill();
  grainOverlay(ctx, style.grain ?? null, 0.35);
  if (style.edge !== false) {
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = PALETTE.paperEdge;
    ctx.stroke();
  }
}

/** A jittered paper polygon. */
export function paperPolygon(
  ctx: Ctx2D,
  points: readonly Point[],
  style: PaperStyle
): void {
  paperShape(ctx, (c) => tracePolygon(c, points), style);
}

/** A paper ellipse (ellipses are cut smoothly; no jitter). */
export function paperEllipse(
  ctx: Ctx2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  style: PaperStyle,
  rotation = 0
): void {
  paperShape(
    ctx,
    (c) => {
      c.beginPath();
      c.ellipse(
        cx,
        cy,
        Math.max(0, rx),
        Math.max(0, ry),
        rotation,
        0,
        Math.PI * 2
      );
    },
    style
  );
}

// ------------------------------------------------------------ paper grain

/** Side of the square grain tile in px. */
export const GRAIN_SIZE = 96;

/**
 * Paints a tileable paper-grain tile: a transparent base with seeded light
 * and dark specks and short fibres.
 */
export function paintGrain(ctx: Ctx2D, size: number, seed: number): void {
  const rng = makeRng(seed);
  ctx.clearRect(0, 0, size, size);
  const specks = Math.floor(size * size * 0.06);
  for (let i = 0; i < specks; i++) {
    const light = rng() < 0.5;
    ctx.fillStyle = light ? 'rgba(255,255,255,0.5)' : 'rgba(60,40,20,0.18)';
    ctx.fillRect(Math.floor(rng() * size), Math.floor(rng() * size), 1, 1);
  }
  const fibres = Math.floor(size * 0.4);
  ctx.lineWidth = 0.6;
  ctx.lineCap = 'round';
  for (let i = 0; i < fibres; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const angle = rng() * Math.PI * 2;
    const len = 2 + rng() * 5;
    ctx.strokeStyle =
      rng() < 0.5 ? 'rgba(255,255,255,0.4)' : 'rgba(60,40,20,0.12)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    ctx.stroke();
  }
}

/** An offscreen drawing surface: the image source for patterns and its context. */
export type TextureSurface = { source: CanvasImageSource; ctx: Ctx2D };

/** Creates offscreen surfaces; returns null when none is available. */
export type TextureFactory = (
  width: number,
  height: number
) => TextureSurface | null;

/** Offscreen canvas from the DOM; null outside a browser or without 2D support. */
export const browserTextureFactory: TextureFactory = (width, height) => {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  return { source: canvas, ctx };
};

const grainTiles = new WeakMap<TextureFactory, Map<number, TextureSurface>>();

/**
 * The painted grain tile for `seed`, generated once per factory and seed and
 * shared by every renderer (Build, Replay, snapshots). Null when the factory
 * has no surface; that result is not cached, so a later call may succeed.
 */
export function grainTile(
  factory: TextureFactory,
  seed: number
): TextureSurface | null {
  let bySeed = grainTiles.get(factory);
  const hit = bySeed?.get(seed);
  if (hit) return hit;
  const surface = factory(GRAIN_SIZE, GRAIN_SIZE);
  if (!surface) return null;
  paintGrain(surface.ctx, GRAIN_SIZE, seed);
  if (!bySeed) {
    bySeed = new Map();
    grainTiles.set(factory, bySeed);
  }
  bySeed.set(seed, surface);
  return surface;
}

/**
 * Turns the cached grain tile into a repeating pattern for `target`. Called
 * once per renderer, never per frame. Returns null when no offscreen surface
 * or pattern is available; drawing then simply skips the grain overlay.
 */
export function createGrainPattern(
  target: Ctx2D,
  factory: TextureFactory,
  seed: number
): CanvasPattern | null {
  const surface = grainTile(factory, seed);
  if (!surface) return null;
  return target.createPattern(surface.source, 'repeat');
}

/** Lays the grain pattern over the current path at `alpha`; no-op without grain. */
export function grainOverlay(
  ctx: Ctx2D,
  grain: CanvasPattern | null,
  alpha: number
): void {
  if (!grain) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = grain;
  ctx.fill();
  ctx.restore();
}
