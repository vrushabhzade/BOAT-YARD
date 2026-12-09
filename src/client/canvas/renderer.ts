import { CELL } from '../../shared/sim/constants';
import { waveAt } from '../../shared/sim/physics';
import type {
  Cell,
  Frame,
  PassengerKind,
  PlacedPart,
  PlacedPassenger,
  RaftDesign,
  ResolvedWorld,
} from '../../shared/sim/types';
import type { Ctx2D } from './context';
import { type Layout, microToPx, pxToMicro } from './layout';
import {
  browserTextureFactory,
  createGrainPattern,
  hashSeed,
  type TextureFactory,
} from './paper';
import { drawCake, drawPassenger, type PassengerPose } from './passengers';
import {
  cellOrigin,
  drawCellHighlights,
  drawCreakMarks,
  drawGridGuides,
  drawLog,
  drawParts,
} from './raft';
import {
  drawBanks,
  drawDock,
  drawSky,
  drawWaterBack,
  drawWaterFront,
  type RiverView,
  surfaceSampleXs,
} from './river';

// Side-view renderer for the Build view and Replay frames. It only reads
// the scene and frames; nothing here can affect the Simulation (Req 21.5).
//
// World → screen: the camera is a world x (micro-cells) drawn at the Grid's
// left edge. In the Build view the camera is 0 and the raft sits still in the
// Grid with the still waterline through the middle of row 0. In a Replay the
// camera follows the raft's x until the Far_Dock comes into view, and the
// raft is drawn at the frame's y and theta (rotated about its centre of mass,
// + theta lifts the nose, i.e. high columns).

export type Scene = {
  world: ResolvedWorld;
  design: RaftDesign;
  /** Disables the decorative ripple and parallax (Req 22.7). */
  reducedMotion: boolean;
  /** Milliseconds from any start time; animates the Build-view ripple. */
  timeMs?: number;
  /** Cells to tint, e.g. disconnected Parts (Build view only). */
  highlights?: readonly Cell[];
  /** Faint Grid outlines (Build view only, default true). */
  showGrid?: boolean;
  /** Passenger id → pose; missing ids are 'idle'. */
  poses?: Readonly<Record<string, PassengerPose>>;
  /** Pose for every Passenger without an entry in `poses` (default 'idle'). */
  defaultPose?: PassengerPose;
  /**
   * Replay only: the creak cue is active (Req 20.1, 20.2). The raft wobbles
   * slightly and shows strain lines; under reduced motion only the still
   * strain lines are drawn.
   */
  creak?: boolean;
  /** Display time in ms that drives the creak wobble. */
  creakPhaseMs?: number;
};

/** Peak creak wobble, in radians (about 0.7°). */
export const CREAK_WOBBLE_RAD = 0.012;

/** Extra raft rotation for the creak wobble; 0 when off or under reduced motion. */
export function creakWobble(scene: Scene): number {
  if (!scene.creak || scene.reducedMotion) return 0;
  return Math.sin((scene.creakPhaseMs ?? 0) * 0.045) * CREAK_WOBBLE_RAD;
}

/** Raft placement for drawing: micro-cells and µrad, possibly fractional when interpolated. */
export type RaftPose = { x: number; y: number; theta: number };

/** Length of each dock, in cells. */
export const DOCK_CELLS = 3;

/** Linear interpolation from frame `a` toward `b` by alpha ∈ [0, 1]; `a` alone when `b` is missing. */
export function interpolatePose(
  a: Frame,
  b: Frame | undefined,
  alpha = 0
): RaftPose {
  const t = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 0));
  if (!b || t === 0) return { x: a.x, y: a.y, theta: a.theta };
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    theta: a.theta + (b.theta - a.theta) * t,
  };
}

/**
 * Camera world x (micro-cells) for a raft at `raftX`: the raft stays at the
 * Grid's left edge until the end of the Far_Dock reaches the right edge of
 * the screen, then the camera stops.
 */
export function cameraFor(
  layout: Layout,
  raftX: number,
  farDock: number
): number {
  const visible = pxToMicro(layout, layout.width - layout.gridLeft);
  const max = Math.max(0, farDock + DOCK_CELLS * CELL - visible);
  return Math.min(raftX, max);
}

const kindsByWorld = new WeakMap<ResolvedWorld, Map<string, PassengerKind>>();

/** Roster id → kind, built once per world rather than on every frame. */
function rosterKinds(world: ResolvedWorld): Map<string, PassengerKind> {
  const hit = kindsByWorld.get(world);
  if (hit) return hit;
  const kinds = new Map(
    world.level.roster.map((entry) => [entry.id, entry.kind])
  );
  kindsByWorld.set(world, kinds);
  return kinds;
}

function riverView(
  layout: Layout,
  scene: Scene,
  cameraPx: number,
  grain: CanvasPattern | null
): RiverView {
  return {
    layout,
    cameraPx,
    parallax: !scene.reducedMotion,
    seed: scene.world.seed,
    grain,
  };
}

/** Draws Parts, Passengers and the cake in raft space (origin: Grid left edge, bottom of row 0). */
function drawRaftContents(
  ctx: Ctx2D,
  layout: Layout,
  scene: Scene,
  parts: readonly PlacedPart[],
  passengers: readonly PlacedPassenger[],
  cake: Cell | undefined,
  grain: CanvasPattern | null
): void {
  const size = layout.cellSize;
  drawParts(ctx, parts, size, { grain, seed: scene.world.seed });
  const kinds = rosterKinds(scene.world);
  for (const passenger of passengers) {
    const kind = kinds.get(passenger.id);
    if (!kind) continue;
    const { x, y } = cellOrigin(passenger, size);
    drawPassenger(ctx, kind, x, y, size, {
      pose: scene.poses?.[passenger.id] ?? scene.defaultPose ?? 'idle',
      grain,
      seed: hashSeed(scene.world.seed, 'passenger', passenger.id),
    });
  }
  if (cake) {
    const { x, y } = cellOrigin(cake, size);
    drawCake(ctx, x, y, size, grain);
  }
}

function drawDocks(
  ctx: Ctx2D,
  view: RiverView,
  layout: Layout,
  farDock: number
): void {
  drawDock(ctx, view, microToPx(layout, -DOCK_CELLS * CELL), 0, 'start');
  drawDock(
    ctx,
    view,
    microToPx(layout, farDock),
    microToPx(layout, farDock + DOCK_CELLS * CELL),
    'far'
  );
}

/** Calm decorative ripple for the Build view, in CSS px. */
function ripple(layout: Layout, x: number, timeMs: number): number {
  const cs = layout.cellSize;
  return (
    Math.sin(x * 0.045 + timeMs * 0.0016) * cs * 0.04 +
    Math.sin(x * 0.11 - timeMs * 0.0023) * cs * 0.02
  );
}

/** Build view: the still Grid with the raft at rest on calm water. */
export function paintBuild(
  ctx: Ctx2D,
  layout: Layout,
  scene: Scene,
  grain: CanvasPattern | null
): void {
  ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
  ctx.clearRect(0, 0, layout.width, layout.height);
  const view = riverView(layout, scene, 0, grain);
  const xs = surfaceSampleXs(layout);
  const time = scene.reducedMotion ? 0 : (scene.timeMs ?? 0);
  const ys = xs.map(
    (x) =>
      layout.waterlineY + (scene.reducedMotion ? 0 : ripple(layout, x, time))
  );

  drawSky(ctx, view);
  drawBanks(ctx, view);
  drawWaterBack(ctx, view, xs, ys);
  drawDocks(ctx, view, layout, scene.world.farDock);
  if (scene.showGrid !== false) {
    drawGridGuides(ctx, layout.gridLeft, layout.gridTop, layout.cellSize);
  }

  ctx.save();
  ctx.translate(layout.gridLeft, layout.gridTop + layout.gridHeight);
  drawRaftContents(
    ctx,
    layout,
    scene,
    scene.design.parts,
    scene.design.passengers,
    scene.design.cake,
    grain
  );
  ctx.restore();

  drawWaterFront(ctx, view, xs, ys);
  drawCellHighlights(
    ctx,
    scene.highlights ?? [],
    layout.gridLeft,
    layout.gridTop,
    layout.cellSize
  );
}

/**
 * Replay view for one recorded frame. With `next` and `alpha`, the raft is
 * drawn part-way between the two frames; Passengers, logs and water use `frame`.
 */
export function paintFrame(
  ctx: Ctx2D,
  layout: Layout,
  scene: Scene,
  frame: Frame,
  grain: CanvasPattern | null,
  alpha = 0,
  next?: Frame
): void {
  ctx.setTransform(layout.dpr, 0, 0, layout.dpr, 0, 0);
  ctx.clearRect(0, 0, layout.width, layout.height);
  const { world } = scene;
  const pose = interpolatePose(frame, next, alpha);
  const camera = cameraFor(layout, pose.x, world.farDock);
  const view = riverView(layout, scene, microToPx(layout, camera), grain);
  const surfaceY = (worldMicro: number) =>
    layout.waterlineY -
    microToPx(layout, waveAt(world, Math.round(worldMicro), frame.tick));
  const xs = surfaceSampleXs(layout);
  const ys = xs.map((x) =>
    surfaceY(camera + pxToMicro(layout, x - layout.gridLeft))
  );

  drawSky(ctx, view);
  drawBanks(ctx, view);
  drawWaterBack(ctx, view, xs, ys);
  drawDocks(ctx, view, layout, world.farDock);
  for (const log of frame.logs) {
    drawLog(
      ctx,
      layout.gridLeft + microToPx(layout, log - camera),
      surfaceY(log),
      layout.cellSize,
      grain
    );
  }

  const pivot = microToPx(layout, frame.comX);
  ctx.save();
  ctx.translate(
    layout.gridLeft + microToPx(layout, pose.x - camera) + pivot,
    layout.waterlineY - microToPx(layout, pose.y)
  );
  // Canvas y points down, so a nose-up (+) tilt is a counter-clockwise rotation.
  ctx.rotate(-pose.theta / 1_000_000);
  const wobble = creakWobble(scene);
  if (wobble !== 0) ctx.rotate(wobble);
  ctx.translate(-pivot, 0);
  drawRaftContents(
    ctx,
    layout,
    scene,
    scene.design.parts,
    frame.passengers,
    frame.cake,
    grain
  );
  if (scene.creak) {
    drawCreakMarks(ctx, scene.design.parts, layout.cellSize, {
      phaseMs: scene.creakPhaseMs ?? 0,
      animate: !scene.reducedMotion,
    });
  }
  ctx.restore();

  drawWaterFront(ctx, view, xs, ys);
}

// ---------------------------------------------------------------- renderer

/** What the renderer needs from a canvas. An HTMLCanvasElement satisfies it. */
export type CanvasTarget = {
  width: number;
  height: number;
  style?: { width: string; height: string };
  getContext(contextId: '2d'): Ctx2D | null;
};

export type RendererOptions = {
  /** Offscreen surfaces for the paper grain; defaults to DOM canvases. */
  textureFactory?: TextureFactory;
  /** Seed for the paper grain texture. */
  grainSeed?: number;
};

export type Renderer = {
  /** False when the canvas has no 2D context; every draw is then a no-op. */
  readonly available: boolean;
  /** The layout from the last resize, or null before the first one. */
  readonly layout: Layout | null;
  /** Sets the backing store and CSS size; call before drawing and on every size change. */
  resize(layout: Layout): void;
  drawBuild(scene: Scene): void;
  drawFrame(scene: Scene, frame: Frame, alpha?: number, next?: Frame): void;
};

export function createRenderer(
  canvas: CanvasTarget,
  options: RendererOptions = {}
): Renderer {
  const ctx = canvas.getContext('2d');
  const grain = ctx
    ? createGrainPattern(
        ctx,
        options.textureFactory ?? browserTextureFactory,
        options.grainSeed ?? hashSeed('boat-yard', 'grain')
      )
    : null;
  let current: Layout | null = null;

  return {
    available: ctx !== null,
    get layout() {
      return current;
    },
    resize(layout) {
      current = layout;
      canvas.width = layout.backingWidth;
      canvas.height = layout.backingHeight;
      if (canvas.style) {
        canvas.style.width = `${layout.width}px`;
        canvas.style.height = `${layout.height}px`;
      }
    },
    drawBuild(scene) {
      if (!ctx || !current) return;
      paintBuild(ctx, current, scene, grain);
    },
    drawFrame(scene, frame, alpha = 0, next) {
      if (!ctx || !current) return;
      paintFrame(ctx, current, scene, frame, grain, alpha, next);
    },
  };
}
