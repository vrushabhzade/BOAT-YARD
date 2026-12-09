import { describe, expect, it } from 'vitest';
import {
  MAX_DPR,
  cellSizeFor,
  cellToPx,
  computeLayout,
  microToPx,
  minCanvasHeight,
  pxToCell,
  pxToMicro,
} from '../../../src/client/canvas/layout';
import { CELL, GRID_COLS, GRID_ROWS } from '../../../src/shared/sim/constants';

describe('computeLayout', () => {
  it.each([
    // width, cellSize, paddingX
    [360, 44, 4],
    [390, 47, 7],
    [430, 52, 7],
    [768, 64, 128],
    [1200, 64, 344],
  ])(
    'width %i gives %i px cells and %i px side padding',
    (width, cell, pad) => {
      const layout = computeLayout(width);
      expect(layout.cellSize).toBe(cell);
      expect(layout.paddingX).toBe(pad);
      expect(layout.gridLeft).toBe(pad);
      expect(layout.gridWidth).toBe(GRID_COLS * cell);
      expect(layout.gridHeight).toBe(GRID_ROWS * cell);
      expect(layout.cellSize).toBeGreaterThanOrEqual(44);
      expect(layout.gridWidth + 2 * layout.paddingX).toBeLessThanOrEqual(width);
      expect(layout.width).toBe(width);
    }
  );

  it('matches clamp(floor((width − 8) / 8), 44, 64)', () => {
    expect(cellSizeFor(359)).toBe(44);
    // floor(520 / 8) = 65, capped at 64.
    expect(cellSizeFor(528)).toBe(64);
    expect(cellSizeFor(519)).toBe(63);
    expect(cellSizeFor(0)).toBe(44);
    expect(cellSizeFor(Number.NaN)).toBe(44);
  });

  it('uses the minimum height by default and puts the waterline mid row 0', () => {
    const layout = computeLayout(360);
    expect(layout.height).toBe(minCanvasHeight(44));
    expect(layout.height).toBe(44 + 4 * 44 + 55);
    expect(layout.gridTop).toBe(44);
    expect(layout.waterlineY).toBe(layout.gridTop + layout.gridHeight - 22);
    expect(layout.skyHeight + layout.waterDepth).toBe(layout.height);
  });

  it('raises a too-small height and shares extra height between sky and water', () => {
    expect(computeLayout(360, 100).height).toBe(minCanvasHeight(44));
    const tall = computeLayout(360, 400);
    expect(tall.height).toBe(400);
    expect(tall.gridTop).toBe(
      44 + Math.round((400 - minCanvasHeight(44)) * 0.6)
    );
    expect(tall.gridTop + tall.gridHeight).toBeLessThan(tall.height);
  });

  it('scales the backing store by the device pixel ratio, capped at MAX_DPR', () => {
    const two = computeLayout(360, undefined, 2);
    expect(two.dpr).toBe(2);
    expect(two.backingWidth).toBe(720);
    expect(two.backingHeight).toBe(two.height * 2);

    const four = computeLayout(360, undefined, 4);
    expect(four.dpr).toBe(MAX_DPR);
    expect(four.backingWidth).toBe(360 * MAX_DPR);

    expect(computeLayout(360, undefined, 0).dpr).toBe(1);
    expect(computeLayout(360, undefined, Number.NaN).dpr).toBe(1);
    expect(computeLayout(360, undefined, 1.5).backingWidth).toBe(540);
  });
});

describe('cell and pixel mapping', () => {
  const layouts = [
    computeLayout(360),
    computeLayout(430, 500, 2),
    computeLayout(1200),
  ];

  it('maps every cell to its rectangle and back', () => {
    for (const layout of layouts) {
      for (let col = 0; col < GRID_COLS; col++) {
        for (let row = 0; row < GRID_ROWS; row++) {
          const rect = cellToPx(layout, { col, row });
          expect(rect.size).toBe(layout.cellSize);
          expect(pxToCell(layout, rect.x, rect.y)).toEqual({ col, row });
          expect(
            pxToCell(layout, rect.x + rect.size / 2, rect.y + rect.size / 2)
          ).toEqual({ col, row });
          expect(
            pxToCell(
              layout,
              rect.x + rect.size - 0.01,
              rect.y + rect.size - 0.01
            )
          ).toEqual({ col, row });
        }
      }
    }
  });

  it('puts row 0 at the bottom of the Grid', () => {
    const layout = computeLayout(360);
    expect(cellToPx(layout, { col: 0, row: 0 }).y).toBe(
      layout.gridTop + 3 * layout.cellSize
    );
    expect(cellToPx(layout, { col: 0, row: 3 }).y).toBe(layout.gridTop);
  });

  it('returns null outside the Grid', () => {
    const layout = computeLayout(360);
    expect(pxToCell(layout, layout.gridLeft - 1, layout.gridTop)).toBeNull();
    expect(
      pxToCell(layout, layout.gridLeft + layout.gridWidth, layout.gridTop)
    ).toBeNull();
    expect(pxToCell(layout, layout.gridLeft, layout.gridTop - 1)).toBeNull();
    expect(
      pxToCell(layout, layout.gridLeft, layout.gridTop + layout.gridHeight)
    ).toBeNull();
    expect(pxToCell(layout, Number.NaN, 0)).toBeNull();
  });

  it('converts micro-cells to px and back', () => {
    for (const layout of layouts) {
      expect(microToPx(layout, CELL)).toBe(layout.cellSize);
      for (const micro of [
        0,
        1,
        -1,
        123_457,
        CELL,
        -7 * CELL + 3,
        40 * CELL + 999_999,
      ]) {
        expect(pxToMicro(layout, microToPx(layout, micro))).toBe(micro);
      }
      for (const px of [0, 0.5, 13.25, layout.cellSize * 3.7]) {
        expect(microToPx(layout, pxToMicro(layout, px))).toBeCloseTo(px, 4);
      }
    }
  });
});
