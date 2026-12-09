import type { Ctx2D, Point } from './context';
import type { Layout } from './layout';
import {
  cachedJitterRect,
  grainOverlay,
  hashSeed,
  makeRng,
  paperEllipse,
  paperPolygon,
} from './paper';
import { PALETTE } from './palette';

// River scenery: sky, distant banks, water layers and the two docks. All
// functions draw in screen space (CSS px). World positions are converted with
// `worldToScreenX`, which keeps the camera at the Grid's left edge.

export type RiverView = {
  layout: Layout;
  /** Camera position in world CSS px; world x = cameraPx is drawn at layout.gridLeft. */
  cameraPx: number;
  /** When false (reduced motion) background layers stay still. */
  parallax: boolean;
  seed: number;
  grain: CanvasPattern | null;
};

/** Spacing of water-surface samples in CSS px. */
export const SURFACE_STEP_PX = 8;

export function worldToScreenX(view: RiverView, worldPx: number): number {
  return view.layout.gridLeft + worldPx - view.cameraPx;
}

/** Screen x of every water-surface sample: 0, step, 2·step, … up to past the right edge. */
export function surfaceSampleXs(layout: Layout): number[] {
  const count = Math.ceil(layout.width / SURFACE_STEP_PX) + 1;
  const xs: number[] = [];
  for (let i = 0; i <= count; i++) xs.push(i * SURFACE_STEP_PX);
  return xs;
}

function parallaxOffset(view: RiverView, factor: number): number {
  return view.parallax ? view.cameraPx * factor : 0;
}

export function drawSky(ctx: Ctx2D, view: RiverView): void {
  const { layout } = view;
  const sky = ctx.createLinearGradient(0, 0, 0, layout.waterlineY);
  sky.addColorStop(0, PALETTE.skyTop);
  sky.addColorStop(1, PALETTE.skyBottom);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, layout.width, layout.waterlineY + 1);
  // The whole backdrop is one sheet of paper: one cached-pattern fill.
  if (view.grain) {
    ctx.beginPath();
    ctx.rect(0, 0, layout.width, layout.waterlineY + 1);
    grainOverlay(ctx, view.grain, 0.3);
  }

  const cs = layout.cellSize;
  const sunX = layout.width - cs * 1.2;
  const sunY = Math.max(cs * 0.6, layout.waterlineY * 0.22);
  paperEllipse(ctx, sunX, sunY, cs * 0.62, cs * 0.62, {
    fill: PALETTE.sunGlow,
    edge: false,
  });
  paperEllipse(ctx, sunX, sunY, cs * 0.45, cs * 0.45, {
    fill: PALETTE.sun,
    shadow: 2,
    grain: view.grain,
  });

  // Clouds drift slowly with the camera.
  const period = cs * 6;
  const offset = parallaxOffset(view, 0.1);
  const first = Math.floor(offset / period) - 1;
  const last = Math.floor((offset + layout.width) / period) + 1;
  for (let i = first; i <= last; i++) {
    const rng = makeRng(hashSeed(view.seed, 'cloud', i));
    if (rng() < 0.35) continue;
    const cx = i * period - offset + rng() * period * 0.5;
    const cy = cs * (0.35 + rng() * 0.5);
    const w = cs * (0.6 + rng() * 0.5);
    for (let puff = 0; puff < 3; puff++) {
      paperEllipse(
        ctx,
        cx + (puff - 1) * w * 0.55,
        cy - (puff === 1 ? w * 0.18 : 0),
        w * 0.5,
        w * 0.3,
        { fill: PALETTE.cloud, shadow: 2, grain: view.grain }
      );
    }
  }
}

function hillPoints(
  left: number,
  width: number,
  base: number,
  height: number,
  seed: number
): Point[] {
  const rng = makeRng(seed);
  const points: Point[] = [{ x: left, y: base + 2 }];
  const steps = 6;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const bump = Math.sin(t * Math.PI);
    points.push({
      x: left + width * t,
      y: base - height * bump * (0.85 + rng() * 0.3),
    });
  }
  points.push({ x: left + width, y: base + 2 });
  return points;
}

/** Two rows of rolling paper hills behind the river. */
export function drawBanks(ctx: Ctx2D, view: RiverView): void {
  const { layout } = view;
  const cs = layout.cellSize;
  const base = layout.waterlineY;
  const rows = [
    {
      factor: 0.25,
      period: cs * 4.5,
      height: cs * 1.3,
      fill: PALETTE.hillFar,
      key: 'far',
    },
    {
      factor: 0.5,
      period: cs * 3.2,
      height: cs * 0.7,
      fill: PALETTE.hillNear,
      key: 'near',
    },
  ];
  for (const row of rows) {
    const offset = parallaxOffset(view, row.factor);
    const first = Math.floor(offset / row.period) - 1;
    const last = Math.floor((offset + layout.width) / row.period) + 1;
    for (let i = first; i <= last; i++) {
      const seed = hashSeed(view.seed, 'hill', row.key, i);
      const left = i * row.period - offset - row.period * 0.4;
      const height = row.height * (0.6 + makeRng(seed)() * 0.4);
      paperPolygon(
        ctx,
        hillPoints(left, row.period * 1.8, base, height, seed),
        {
          fill: row.fill,
          shadow: 2,
          grain: view.grain,
        }
      );
    }
  }
  ctx.fillStyle = PALETTE.bankGrass;
  ctx.fillRect(
    0,
    base - Math.max(2, cs * 0.06),
    layout.width,
    Math.max(2, cs * 0.06) + 1
  );
}

function traceSurface(
  ctx: Ctx2D,
  xs: readonly number[],
  ys: readonly number[],
  dy: number,
  bottom: number
): void {
  ctx.beginPath();
  const firstX = xs[0] ?? 0;
  const lastX = xs[xs.length - 1] ?? 0;
  ctx.moveTo(firstX, bottom);
  xs.forEach((x, i) => {
    ctx.lineTo(x, (ys[i] ?? bottom) + dy);
  });
  ctx.lineTo(lastX, bottom);
  ctx.closePath();
}

/** Water behind the raft: the surface layer and darker depth bands. `ys` are surface heights at `xs`. */
export function drawWaterBack(
  ctx: Ctx2D,
  view: RiverView,
  xs: readonly number[],
  ys: readonly number[]
): void {
  const { layout } = view;
  const bottom = layout.height;
  const depth = ctx.createLinearGradient(0, layout.waterlineY, 0, bottom);
  depth.addColorStop(0, PALETTE.waterBack);
  depth.addColorStop(0.6, PALETTE.waterMid);
  depth.addColorStop(1, PALETTE.waterDeep);
  traceSurface(ctx, xs, ys, 0, bottom);
  ctx.fillStyle = depth;
  ctx.fill();
  grainOverlay(ctx, view.grain, 0.25);
}

/**
 * Translucent water in front of the raft so submerged Parts look underwater,
 * plus a foam line along the surface.
 */
export function drawWaterFront(
  ctx: Ctx2D,
  view: RiverView,
  xs: readonly number[],
  ys: readonly number[]
): void {
  const { layout } = view;
  const lift = Math.max(1, layout.cellSize * 0.04);
  traceSurface(ctx, xs, ys, lift, layout.height);
  ctx.fillStyle = PALETTE.waterFront;
  ctx.fill();

  ctx.save();
  ctx.strokeStyle = PALETTE.foam;
  ctx.lineWidth = Math.max(2, layout.cellSize * 0.05);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  xs.forEach((x, i) => {
    const y = (ys[i] ?? layout.waterlineY) + lift;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

/**
 * A wooden dock between world px `fromPx` and `toPx`, standing on posts in
 * the water. Skipped when entirely off screen.
 */
export function drawDock(
  ctx: Ctx2D,
  view: RiverView,
  fromPx: number,
  toPx: number,
  key: string
): void {
  const { layout } = view;
  const left = worldToScreenX(view, fromPx);
  const right = worldToScreenX(view, toPx);
  if (right < 0 || left > layout.width) return;
  const cs = layout.cellSize;
  const deckTop = layout.waterlineY - cs * 0.55;
  const deckH = cs * 0.28;
  const postW = cs * 0.16;
  const seed = hashSeed(view.seed, 'dock', key);

  ctx.fillStyle = PALETTE.dockPost;
  const span = right - left;
  const posts = Math.max(2, Math.round(span / cs) + 1);
  for (let i = 0; i < posts; i++) {
    const px = left + postW / 2 + ((span - postW * 2) * i) / (posts - 1);
    ctx.fillRect(px, deckTop + deckH, postW, layout.height - deckTop);
  }
  // The deck outline is jittered in dock-local coordinates so the cached
  // points stay valid while the camera scrolls.
  ctx.save();
  ctx.translate(left, deckTop);
  paperPolygon(
    ctx,
    cachedJitterRect(0, 0, span, deckH, seed, cs * 0.02, 4),
    {
      fill: PALETTE.dockTop,
      shadow: Math.max(1, Math.round(cs * 0.05)),
      grain: view.grain,
    }
  );
  ctx.restore();
  ctx.fillStyle = PALETTE.dockSide;
  ctx.fillRect(left, deckTop + deckH * 0.7, span, deckH * 0.3);
}
