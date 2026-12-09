import { CELL, GRID_COLS, GRID_ROWS } from '../../shared/sim/constants';
import type { Cell } from '../../shared/sim/types';

// Canvas layout (design: "Layout (canvas/layout.ts)"). Pure and DOM-free so
// it can be tested in Node; observeSize and currentDpr are the only DOM
// touch points and both guard against missing APIs.
//
// All values are CSS pixels unless named "backing". The Grid is centred
// horizontally. At the 360 px minimum width (Req 22.1) cells are 44 px and the
// side padding is 4 px: 8 × 44 + 2 × 4 = 360.

/** Smallest Grid cell: the 44 px touch target (Req 22.3). */
export const MIN_CELL_PX = 44;
/** Largest Grid cell, so wide screens do not get a giant raft. */
export const MAX_CELL_PX = 64;
/** Horizontal space reserved around the Grid: 4 px on each side. */
export const LAYOUT_GUTTER_PX = 8;
/** Backing-store scale is capped to keep memory use reasonable on 4× screens. */
export const MAX_DPR = 3;

/** Sky above the Grid, in cells: room for tilting, cheering and sail tops. */
const SKY_CELLS = 1;
/** Water below the bottom of row 0, in cells: room to show a sinking raft. */
const DEPTH_CELLS = 1.25;
/** Share of any extra height given to the sky; the rest goes to the water. */
const EXTRA_SKY_SHARE = 0.6;

export type Layout = {
  /** Canvas CSS size. */
  width: number;
  height: number;
  /** Device pixel ratio used for the backing store, in (0, MAX_DPR]. */
  dpr: number;
  /** Canvas backing-store size in device pixels. */
  backingWidth: number;
  backingHeight: number;
  cellSize: number;
  /** Horizontal padding on each side of the Grid; total horizontal padding is 2 × paddingX. */
  paddingX: number;
  gridWidth: number;
  gridHeight: number;
  /** Top-left corner of the Grid in the Build view. */
  gridLeft: number;
  gridTop: number;
  /** Still waterline: the middle of row 0 in the Build view. */
  waterlineY: number;
  /** River viewport above the still waterline (sky and banks). */
  skyHeight: number;
  /** River viewport below the still waterline. */
  waterDepth: number;
};

export type Size = { width: number; height: number };

function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

/** Grid cell size for a viewport width: clamp(floor((width − 8) / 8), 44, 64). */
export function cellSizeFor(width: number): number {
  const w = Math.max(0, Math.floor(finiteOr(width, 0)));
  const raw = Math.floor((w - LAYOUT_GUTTER_PX) / GRID_COLS);
  return Math.min(MAX_CELL_PX, Math.max(MIN_CELL_PX, raw));
}

/** Smallest canvas height that fits the sky, the Grid and the water at a cell size. */
export function minCanvasHeight(cellSize: number): number {
  return (
    SKY_CELLS * cellSize +
    GRID_ROWS * cellSize +
    Math.round(DEPTH_CELLS * cellSize)
  );
}

/**
 * Layout for a canvas `width` CSS px wide. `height` is the space available
 * for the canvas; it is raised to the minimum that fits the Grid. `dpr` is
 * clamped to (0, MAX_DPR] and defaults to 1. Widths below 360 px still get
 * 44 px cells (the touch-target minimum wins) and overflow.
 */
export function computeLayout(
  width: number,
  height?: number,
  dpr?: number
): Layout {
  const w = Math.max(0, Math.floor(finiteOr(width, 0)));
  const cellSize = cellSizeFor(w);
  const gridWidth = GRID_COLS * cellSize;
  const gridHeight = GRID_ROWS * cellSize;
  const paddingX = Math.max(0, Math.floor((w - gridWidth) / 2));

  const minHeight = minCanvasHeight(cellSize);
  const h = Math.max(minHeight, Math.floor(finiteOr(height, minHeight)));
  const extra = h - minHeight;
  const gridTop = SKY_CELLS * cellSize + Math.round(extra * EXTRA_SKY_SHARE);
  const waterlineY = gridTop + gridHeight - cellSize / 2;

  const rawDpr = finiteOr(dpr, 1);
  const scale = rawDpr > 0 ? Math.min(rawDpr, MAX_DPR) : 1;

  return {
    width: w,
    height: h,
    dpr: scale,
    backingWidth: Math.max(1, Math.round(w * scale)),
    backingHeight: Math.max(1, Math.round(h * scale)),
    cellSize,
    paddingX,
    gridWidth,
    gridHeight,
    gridLeft: paddingX,
    gridTop,
    waterlineY,
    skyHeight: waterlineY,
    waterDepth: h - waterlineY,
  };
}

/** CSS px rectangle of a Grid cell in the Build view. Row 0 is the bottom row. */
export function cellToPx(
  layout: Layout,
  cell: Cell
): { x: number; y: number; size: number } {
  return {
    x: layout.gridLeft + cell.col * layout.cellSize,
    y: layout.gridTop + (GRID_ROWS - 1 - cell.row) * layout.cellSize,
    size: layout.cellSize,
  };
}

/** Grid cell under a CSS px point in the Build view, or null outside the Grid. */
export function pxToCell(layout: Layout, x: number, y: number): Cell | null {
  const col = Math.floor((x - layout.gridLeft) / layout.cellSize);
  const rowFromTop = Math.floor((y - layout.gridTop) / layout.cellSize);
  if (
    !Number.isFinite(col) ||
    !Number.isFinite(rowFromTop) ||
    col < 0 ||
    col >= GRID_COLS ||
    rowFromTop < 0 ||
    rowFromTop >= GRID_ROWS
  ) {
    return null;
  }
  return { col, row: GRID_ROWS - 1 - rowFromTop };
}

/** Simulation micro-cells to CSS px (a length, not a position). */
export function microToPx(layout: Layout, micro: number): number {
  return (micro * layout.cellSize) / CELL;
}

/** CSS px to the nearest whole micro-cell (a length, not a position). */
export function pxToMicro(layout: Layout, px: number): number {
  return Math.round((px * CELL) / layout.cellSize);
}

/** The browser's device pixel ratio, or 1 outside a browser. */
export function currentDpr(): number {
  if (typeof window === 'undefined') return 1;
  const ratio = window.devicePixelRatio;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

/**
 * Calls `onSize` with the element's content size now and whenever it
 * changes. Uses ResizeObserver, or window resize events when it is
 * unavailable. Returns a function that stops observing.
 */
export function observeSize(
  element: Element,
  onSize: (size: Size) => void
): () => void {
  if (typeof ResizeObserver === 'undefined') {
    const report = () => {
      const rect = element.getBoundingClientRect();
      onSize({ width: rect.width, height: rect.height });
    };
    report();
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('resize', report);
    return () => window.removeEventListener('resize', report);
  }
  const observer = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    onSize({
      width: entry.contentRect.width,
      height: entry.contentRect.height,
    });
  });
  observer.observe(element);
  return () => observer.disconnect();
}
