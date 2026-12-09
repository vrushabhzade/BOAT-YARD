import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_CELL_PX,
  MIN_CELL_PX,
  cellToPx,
  computeLayout,
} from '../../../src/client/canvas/layout';
import { GRID_COLS, GRID_ROWS } from '../../../src/shared/sim/constants';

// Feature: boat-yard, Property 27: Touch targets
// **Validates: Requirements 22.3**

const RUNS = { numRuns: 300 };

/** Viewport widths from 360 to 1200 CSS px, integer or fractional. */
const arbWidth = fc.oneof(
  fc.integer({ min: 360, max: 1200 }),
  fc.double({ min: 360, max: 1200, noNaN: true, noDefaultInfinity: true })
);

/** Any height the caller might pass, including none, zero and tiny values. */
const arbHeight = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(0, 1, 0.5),
  fc.integer({ min: 0, max: 2000 }),
  fc.double({ min: 0, max: 2000, noNaN: true, noDefaultInfinity: true })
);

/** Device pixel ratios from 1 to 3, including fractional ones such as 1.5 and 2.625. */
const arbDpr = fc.oneof(
  fc.constant(undefined),
  fc.constantFrom(1, 1.5, 2, 2.625, 3),
  fc.double({ min: 1, max: 3, noNaN: true, noDefaultInfinity: true })
);

const allCells = Array.from({ length: GRID_COLS * GRID_ROWS }, (_, i) => ({
  col: i % GRID_COLS,
  row: Math.floor(i / GRID_COLS),
}));

describe('Property 27: Touch targets', () => {
  it('keeps Grid cells at least 44 px and the Grid inside the viewport width', () => {
    fc.assert(
      fc.property(arbWidth, arbHeight, arbDpr, (width, height, dpr) => {
        const layout = computeLayout(width, height, dpr);

        expect(layout.cellSize).toBeGreaterThanOrEqual(MIN_CELL_PX);
        expect(layout.cellSize).toBeGreaterThanOrEqual(44);
        expect(layout.cellSize).toBeLessThanOrEqual(MAX_CELL_PX);
        expect(Number.isInteger(layout.cellSize)).toBe(true);
        expect(layout.gridWidth).toBe(GRID_COLS * layout.cellSize);
        expect(layout.paddingX).toBeGreaterThanOrEqual(0);
        expect(layout.gridWidth + 2 * layout.paddingX).toBeLessThanOrEqual(width);
        expect(layout.width).toBeLessThanOrEqual(width);

        for (const cell of allCells) {
          const rect = cellToPx(layout, cell);
          expect(rect.size).toBeGreaterThanOrEqual(44);
          expect(rect.x).toBeGreaterThanOrEqual(0);
          expect(rect.x + rect.size).toBeLessThanOrEqual(layout.width);
          expect(rect.y).toBeGreaterThanOrEqual(0);
          expect(rect.y + rect.size).toBeLessThanOrEqual(layout.height);
        }
      }),
      RUNS
    );
  });
});
