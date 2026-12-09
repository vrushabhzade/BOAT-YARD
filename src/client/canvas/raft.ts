import { GRID_COLS, GRID_ROWS } from '../../shared/sim/constants';
import type { Cell, PartType, PlacedPart } from '../../shared/sim/types';
import type { Ctx2D } from './context';
import {
  cachedJitterRect,
  cachedShape,
  hashSeed,
  jitterPoints,
  paperEllipse,
  paperPolygon,
  paperShape,
} from './paper';
import { PALETTE } from './palette';

// Part shapes. Coordinates are in "raft space": the origin is the left edge
// of the Grid at the bottom of row 0, x grows right, y grows down (canvas
// convention), so row r spans y ∈ [−(r + 1) × size, −r × size].

export type PartDrawOptions = {
  grain: CanvasPattern | null;
  /** Visual seed so jitter differs between posts but not between frames. */
  seed: number;
};

/** Top-left corner of a cell in raft space. */
export function cellOrigin(cell: Cell, size: number): { x: number; y: number } {
  return { x: cell.col * size, y: -(cell.row + 1) * size };
}

function shadowFor(size: number): number {
  return Math.max(1, Math.round(size * 0.05));
}

function drawPlank(
  ctx: Ctx2D,
  x: number,
  y: number,
  size: number,
  seed: number,
  grain: CanvasPattern | null
): void {
  const jitter = size * 0.025;
  const boardH = size * 0.46;
  const shadow = shadowFor(size);
  for (let i = 0; i < 2; i++) {
    const top = y + size * 0.04 + i * (boardH + size * 0.02);
    paperPolygon(
      ctx,
      cachedJitterRect(
        x + 0.5,
        top,
        size - 1,
        boardH,
        hashSeed(seed, 'board', i),
        jitter
      ),
      {
        fill: PALETTE.plank,
        shadow,
        grain,
      }
    );
    // Wood grain line and two nails.
    ctx.strokeStyle = PALETTE.plankGrain;
    ctx.lineWidth = Math.max(1, size * 0.03);
    ctx.beginPath();
    ctx.moveTo(x + size * 0.15, top + boardH * 0.5);
    ctx.quadraticCurveTo(
      x + size * 0.5,
      top + boardH * 0.3,
      x + size * 0.85,
      top + boardH * 0.55
    );
    ctx.stroke();
    ctx.fillStyle = PALETTE.plankEdge;
    for (const nx of [0.12, 0.88]) {
      ctx.beginPath();
      ctx.arc(
        x + size * nx,
        top + boardH * 0.5,
        Math.max(1, size * 0.03),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
  }
}

function drawBarrel(
  ctx: Ctx2D,
  x: number,
  y: number,
  size: number,
  seed: number,
  grain: CanvasPattern | null
): void {
  // A barrel lying on its side: a wide rounded body with dark hoops.
  const inset = size * 0.04;
  const left = x + inset;
  const right = x + size - inset;
  const top = y + size * 0.08;
  const bottom = y + size - size * 0.04;
  const bulge = size * 0.12;
  const mid = (top + bottom) / 2;
  // Corners and side bulges, nudged once per Barrel like a hand-cut edge.
  const outline = cachedShape(`barrel:${x}:${y}:${size}:${seed}`, () =>
    jitterPoints(
      [
        { x: left + bulge, y: top },
        { x: right - bulge, y: top },
        { x: right + bulge * 0.4, y: mid },
        { x: right - bulge, y: bottom },
        { x: left + bulge, y: bottom },
        { x: left - bulge * 0.4, y: mid },
      ],
      hashSeed(seed, 'barrel-edge'),
      size * 0.02
    )
  );
  paperShape(
    ctx,
    (c) => {
      const [tl, tr, rMid, br, bl, lMid] = outline;
      if (!tl || !tr || !rMid || !br || !bl || !lMid) return;
      c.beginPath();
      c.moveTo(tl.x, tl.y);
      c.lineTo(tr.x, tr.y);
      c.quadraticCurveTo(rMid.x, rMid.y, br.x, br.y);
      c.lineTo(bl.x, bl.y);
      c.quadraticCurveTo(lMid.x, lMid.y, tl.x, tl.y);
      c.closePath();
    },
    { fill: PALETTE.barrel, shadow: shadowFor(size), grain }
  );
  ctx.fillStyle = PALETTE.barrelShine;
  ctx.fillRect(
    left + bulge,
    top + (bottom - top) * 0.18,
    right - left - 2 * bulge,
    (bottom - top) * 0.12
  );
  ctx.strokeStyle = PALETTE.barrelHoop;
  ctx.lineWidth = Math.max(1.5, size * 0.06);
  for (const hx of [0.3, 0.7]) {
    const hoopX = x + size * hx;
    ctx.beginPath();
    ctx.moveTo(hoopX, top + 1);
    ctx.quadraticCurveTo(
      hoopX + size * 0.04,
      (top + bottom) / 2,
      hoopX,
      bottom - 1
    );
    ctx.stroke();
  }
}

function drawSail(
  ctx: Ctx2D,
  x: number,
  y: number,
  size: number,
  seed: number,
  grain: CanvasPattern | null
): void {
  const mastX = x + size * 0.32;
  // Mast runs the full cell height so stacked Sails join up.
  ctx.fillStyle = PALETTE.mast;
  ctx.fillRect(mastX - size * 0.04, y, size * 0.08, size);
  const top = y + size * 0.08;
  const bottom = y + size * 0.9;
  // Hand-cut corners: the tip, clew and foot of the sail, plus the belly
  // control point, nudged once per Sail and cached across frames.
  const points = cachedShape(`sail:${x}:${y}:${size}:${seed}`, () =>
    jitterPoints(
      [
        { x: mastX + size * 0.05, y: top },
        { x: x + size * 0.92, y: bottom },
        { x: mastX + size * 0.05, y: bottom },
        { x: x + size * 0.82, y: y + size * 0.4 },
      ],
      hashSeed(seed, 'sail-edge'),
      size * 0.025
    )
  );
  paperShape(
    ctx,
    (c) => {
      c.beginPath();
      const [a, b, d, belly] = points;
      if (!a || !b || !d || !belly) return;
      c.moveTo(a.x, a.y);
      c.quadraticCurveTo(belly.x, belly.y, b.x, b.y);
      c.lineTo(d.x, d.y);
      c.closePath();
    },
    { fill: PALETTE.sail, shadow: shadowFor(size), grain }
  );
  // One jaunty stripe; its tilt varies a little per Sail.
  const tilt = ((hashSeed(seed, 'stripe') % 7) - 3) * 0.004 * size;
  ctx.strokeStyle = PALETTE.sailStripe;
  ctx.lineWidth = Math.max(2, size * 0.08);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(mastX + size * 0.09, y + size * 0.62 + tilt);
  ctx.lineTo(x + size * 0.66, y + size * 0.66 - tilt);
  ctx.stroke();
}

/** Draws one Part with its cell's top-left corner at (x, y). */
export function drawPart(
  ctx: Ctx2D,
  type: PartType,
  x: number,
  y: number,
  size: number,
  seed: number,
  grain: CanvasPattern | null
): void {
  switch (type) {
    case 'plank':
      drawPlank(ctx, x, y, size, seed, grain);
      return;
    case 'barrel':
      drawBarrel(ctx, x, y, size, seed, grain);
      return;
    case 'sail':
      drawSail(ctx, x, y, size, seed, grain);
      return;
  }
}

/**
 * Draws every Part in raft space. Barrels and Planks first, then Sails, so a
 * mast never hides under a neighbouring board's shadow.
 */
export function drawParts(
  ctx: Ctx2D,
  parts: readonly PlacedPart[],
  size: number,
  opts: PartDrawOptions
): void {
  const ordered = [
    ...parts.filter((p) => p.type !== 'sail'),
    ...parts.filter((p) => p.type === 'sail'),
  ];
  for (const part of ordered) {
    const { x, y } = cellOrigin(part, size);
    drawPart(
      ctx,
      part.type,
      x,
      y,
      size,
      hashSeed(opts.seed, part.type, part.col, part.row),
      opts.grain
    );
  }
}

/** A floating log, centred at (cx, cy). */
export function drawLog(
  ctx: Ctx2D,
  cx: number,
  cy: number,
  size: number,
  grain: CanvasPattern | null
): void {
  const len = size * 1.4;
  const r = size * 0.2;
  paperShape(
    ctx,
    (c) => {
      c.beginPath();
      c.moveTo(cx - len / 2, cy - r);
      c.lineTo(cx + len / 2, cy - r);
      c.quadraticCurveTo(cx + len / 2 + r, cy, cx + len / 2, cy + r);
      c.lineTo(cx - len / 2, cy + r);
      c.closePath();
    },
    { fill: PALETTE.log, shadow: shadowFor(size), grain }
  );
  paperEllipse(ctx, cx - len / 2, cy, r * 0.7, r, {
    fill: PALETTE.logEnd,
    edge: false,
  });
}

/** Faint Grid cell outlines in screen space; (left, top) is the Grid's top-left corner. */
export function drawGridGuides(
  ctx: Ctx2D,
  left: number,
  top: number,
  size: number
): void {
  ctx.save();
  ctx.strokeStyle = PALETTE.gridLine;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 0; c <= GRID_COLS; c++) {
    ctx.moveTo(left + c * size + 0.5, top);
    ctx.lineTo(left + c * size + 0.5, top + GRID_ROWS * size);
  }
  for (let r = 0; r <= GRID_ROWS; r++) {
    ctx.moveTo(left, top + r * size + 0.5);
    ctx.lineTo(left + GRID_COLS * size, top + r * size + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

export type CreakMarkOptions = {
  /** Display time in ms; moves the marks when `animate` is on. */
  phaseMs: number;
  /** False under reduced motion: the marks stay still (Req 22.7). */
  animate: boolean;
};

/**
 * Creak cue on the raft (Req 20.1): short strain lines fanning out from both
 * ends of the raft's top edge, in raft space. Still under reduced motion, so
 * the cue is visible without any shaking.
 */
export function drawCreakMarks(
  ctx: Ctx2D,
  parts: readonly PlacedPart[],
  size: number,
  opts: CreakMarkOptions
): void {
  if (parts.length === 0) return;
  let minCol = GRID_COLS;
  let maxCol = -1;
  let maxRow = 0;
  for (const part of parts) {
    minCol = Math.min(minCol, part.col);
    maxCol = Math.max(maxCol, part.col);
    maxRow = Math.max(maxRow, part.row);
  }
  const top = -(maxRow + 1) * size;
  const pulse = opts.animate ? Math.sin(opts.phaseMs * 0.025) : 0;
  const reach = size * (0.26 + 0.06 * pulse);
  ctx.save();
  ctx.strokeStyle = PALETTE.strain;
  ctx.lineWidth = Math.max(1.5, size * 0.05);
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const edgeX = side < 0 ? minCol * size : (maxCol + 1) * size;
    const startX = edgeX + side * size * 0.06;
    for (let i = 0; i < 3; i++) {
      const angle = (-0.9 + i * 0.6) * (Math.PI / 4);
      ctx.beginPath();
      ctx.moveTo(startX, top + size * 0.2);
      ctx.lineTo(
        startX + side * Math.cos(angle) * reach,
        top + size * 0.2 + Math.sin(angle) * reach
      );
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Tinted outlines over the given cells (e.g. disconnected Parts), screen space. */
export function drawCellHighlights(
  ctx: Ctx2D,
  cells: readonly Cell[],
  left: number,
  top: number,
  size: number
): void {
  if (cells.length === 0) return;
  ctx.save();
  ctx.lineWidth = 3;
  for (const cell of cells) {
    const x = left + cell.col * size;
    const y = top + (GRID_ROWS - 1 - cell.row) * size;
    ctx.fillStyle = PALETTE.highlight;
    ctx.fillRect(x + 2, y + 2, size - 4, size - 4);
    ctx.strokeStyle = PALETTE.highlightEdge;
    ctx.beginPath();
    ctx.rect(x + 2, y + 2, size - 4, size - 4);
    ctx.stroke();
  }
  ctx.restore();
}
