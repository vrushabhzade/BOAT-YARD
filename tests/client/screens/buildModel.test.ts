import { describe, expect, it } from 'vitest';
import {
  budgetView,
  cellLabel,
  emptyDesign,
  launchStatus,
  nextSelection,
  passengerName,
  restorableDesign,
  tapCell,
} from '../../../src/client/screens/buildModel';
import type { PuzzleConfig, RaftDesign } from '../../../src/shared/sim/types';
import { calmConfig, calmDesign, calmLevel } from '../../fixtures/calmLevel';

const tight: PuzzleConfig = { ...calmConfig, budget: 10 };

describe('tapCell', () => {
  it('places the selected Part in an empty cell and removes it on a second tap', () => {
    const placed = tapCell(
      emptyDesign(),
      { col: 2, row: 0 },
      { kind: 'part', type: 'barrel' },
      calmConfig,
      calmLevel
    );
    expect(placed.design.parts).toStrictEqual([
      { type: 'barrel', col: 2, row: 0 },
    ]);
    expect(placed.hint).toBeNull();
    const removed = tapCell(
      placed.design,
      { col: 2, row: 0 },
      { kind: 'part', type: 'plank' },
      calmConfig,
      calmLevel
    );
    expect(removed.design.parts).toStrictEqual([]);
  });

  it('rejects an over-budget placement with the excess in the hint', () => {
    const one = tapCell(
      emptyDesign(),
      { col: 0, row: 0 },
      { kind: 'part', type: 'barrel' },
      tight,
      calmLevel
    );
    const two = tapCell(
      one.design,
      { col: 1, row: 0 },
      { kind: 'part', type: 'barrel' },
      tight,
      calmLevel
    );
    expect(two.rejected).toBe('over_budget');
    expect(two.design).toBe(one.design);
    expect(two.hint).toBe('That would go 6 over budget.');
  });

  it('rejects a Passenger that is not above a Plank', () => {
    const result = tapCell(
      emptyDesign(),
      { col: 0, row: 1 },
      { kind: 'passenger', id: 'b1' },
      calmConfig,
      calmLevel
    );
    expect(result.rejected).toBe('passenger_unsupported');
    expect(result.hint).toMatch(/^Passengers stand on planks/);
  });

  it('returns a tapped Passenger to the dock', () => {
    const result = tapCell(
      calmDesign,
      { col: 1, row: 2 },
      { kind: 'part', type: 'plank' },
      calmConfig,
      calmLevel
    );
    expect(result.design.passengers.map((p) => p.id)).toStrictEqual(['b2']);
    expect(result.design.parts).toHaveLength(calmDesign.parts.length);
  });
});

describe('nextSelection', () => {
  it('moves to the next docked Passenger after one boards', () => {
    const design: RaftDesign = {
      ...calmDesign,
      passengers: [{ id: 'b1', col: 1, row: 2 }],
    };
    expect(
      nextSelection({ kind: 'passenger', id: 'b1' }, design, calmLevel, 'plank')
    ).toStrictEqual({
      kind: 'passenger',
      id: 'b2',
    });
  });
});

describe('launchStatus', () => {
  it('blocks an empty design, a design without passengers and a disconnected design', () => {
    expect(launchStatus(emptyDesign(), calmConfig, calmLevel)).toMatchObject({
      ok: false,
      code: 'no_parts',
    });
    const noPassengers: RaftDesign = { ...calmDesign, passengers: [] };
    expect(launchStatus(noPassengers, calmConfig, calmLevel)).toMatchObject({
      ok: false,
      code: 'no_passengers',
      reason: 'At least one passenger must board.',
    });
    const loose: RaftDesign = {
      ...calmDesign,
      parts: [...calmDesign.parts, { type: 'plank', col: 7, row: 3 }],
    };
    expect(launchStatus(loose, calmConfig, calmLevel)).toMatchObject({
      ok: false,
      code: 'disconnected',
      cells: [{ col: 7, row: 3 }],
    });
  });

  it('allows a valid design', () => {
    expect(launchStatus(calmDesign, calmConfig, calmLevel)).toStrictEqual({
      ok: true,
    });
  });
});

describe('helpers', () => {
  it('reports cost and remaining budget', () => {
    expect(budgetView(calmDesign, calmConfig)).toStrictEqual({
      cost: 66,
      budget: 200,
      remaining: 134,
    });
  });

  it('drops restored designs the editor cannot fix', () => {
    const stranger: RaftDesign = {
      ...calmDesign,
      passengers: [{ id: 'zz', col: 1, row: 2 }],
    };
    expect(restorableDesign(stranger, calmConfig, calmLevel)).toStrictEqual(
      emptyDesign()
    );
    expect(restorableDesign(calmDesign, calmConfig, calmLevel)).toBe(
      calmDesign
    );
    expect(restorableDesign(null, calmConfig, calmLevel)).toStrictEqual(
      emptyDesign()
    );
  });

  it('labels cells and passengers', () => {
    expect(cellLabel(calmDesign, { col: 2, row: 1 }, calmLevel)).toBe(
      'Row 2, column 3: plank'
    );
    expect(cellLabel(calmDesign, { col: 1, row: 2 }, calmLevel)).toBe(
      'Row 3, column 2: Bunny 1'
    );
    expect(cellLabel(calmDesign, { col: 7, row: 3 }, calmLevel)).toBe(
      'Row 4, column 8: empty'
    );
    expect(passengerName('e1', calmLevel)).toBe('Elephant');
  });
});
