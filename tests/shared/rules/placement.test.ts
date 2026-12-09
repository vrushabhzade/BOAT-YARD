import { describe, expect, it } from 'vitest';
import {
  removeAt,
  tryPlaceCake,
  tryPlacePart,
  tryPlacePassenger,
  type PlaceResult,
} from '../../../src/shared/rules/placement';
import { moneySaved, partCost } from '../../../src/shared/rules/score';
import {
  validateDesign,
  type RulesConfig,
  type RulesLevel,
} from '../../../src/shared/rules/validate';
import type { RaftDesign } from '../../../src/shared/sim/types';

const level: RulesLevel = {
  roster: [
    { id: 'bun1', kind: 'bunny' },
    { id: 'duck1', kind: 'duck' },
  ],
};
const cfg: RulesConfig = { budget: 20, bonus: 'full_house' };
const cakeCfg: RulesConfig = { budget: 20, bonus: 'cake_dry' };
const empty: RaftDesign = { v: 1, parts: [], passengers: [] };

function placed(result: PlaceResult): RaftDesign {
  if (!('design' in result)) {
    throw new Error(`expected placement, got ${result.rejected}`);
  }
  return result.design;
}

/** Planks at (0,0) and (1,0), bunny on (0,1). Cost 6. */
const twoPlanks: RaftDesign = {
  v: 1,
  parts: [
    { type: 'plank', col: 0, row: 0 },
    { type: 'plank', col: 1, row: 0 },
  ],
  passengers: [{ id: 'bun1', col: 0, row: 1 }],
};

describe('partCost and moneySaved (Req 8.2)', () => {
  it('sums the constants-table costs', () => {
    const design: RaftDesign = {
      ...twoPlanks,
      parts: [
        ...twoPlanks.parts,
        { type: 'barrel', col: 2, row: 0 },
        { type: 'sail', col: 1, row: 1 },
      ],
    };
    expect(partCost(design)).toBe(3 + 3 + 8 + 6);
    expect(moneySaved(design, 30)).toBe(10);
    expect(partCost(empty)).toBe(0);
    expect(moneySaved(empty, 12)).toBe(12);
  });
});

describe('tryPlacePart', () => {
  it('places a Part in an empty cell without changing the input (Req 1.2)', () => {
    const next = placed(tryPlacePart(empty, { col: 3, row: 0 }, 'plank', cfg));
    expect(next.parts).toEqual([{ type: 'plank', col: 3, row: 0 }]);
    expect(empty.parts).toEqual([]);
  });

  it('allows disconnected Parts while building (Launch-time rule)', () => {
    const next = placed(
      tryPlacePart(twoPlanks, { col: 6, row: 0 }, 'plank', cfg)
    );
    expect(validateDesign(next, cfg, level)).toMatchObject({
      code: 'disconnected',
    });
  });

  it('rejects out-of-bounds and occupied cells', () => {
    expect(tryPlacePart(empty, { col: 8, row: 0 }, 'plank', cfg)).toEqual({
      rejected: 'grid_bounds',
    });
    expect(tryPlacePart(twoPlanks, { col: 1, row: 0 }, 'barrel', cfg)).toEqual({
      rejected: 'duplicate_cell',
    });
    expect(tryPlacePart(twoPlanks, { col: 0, row: 1 }, 'plank', cfg)).toEqual({
      rejected: 'passenger_unsupported',
    });
    const withCake: RaftDesign = { ...twoPlanks, cake: { col: 1, row: 1 } };
    expect(
      tryPlacePart(withCake, { col: 1, row: 1 }, 'plank', cakeCfg)
    ).toEqual({
      rejected: 'passenger_unsupported',
    });
  });

  it('rejects a Sail without a Plank or Sail beneath (Req 1.8)', () => {
    expect(tryPlacePart(empty, { col: 0, row: 0 }, 'sail', cfg)).toEqual({
      rejected: 'sail_unsupported',
    });
    const onPlank = placed(
      tryPlacePart(twoPlanks, { col: 1, row: 1 }, 'sail', cfg)
    );
    expect(
      placed(tryPlacePart(onPlank, { col: 1, row: 2 }, 'sail', cfg)).parts
    ).toHaveLength(4);
  });

  it('rejects over-budget placements and reports the excess (Req 1.5)', () => {
    // Cost 6 + barrel 8 = 14 fits in 14; another plank would be 17 (excess 3).
    const tight: RulesConfig = { budget: 14, bonus: 'speedy' };
    const full = placed(
      tryPlacePart(twoPlanks, { col: 2, row: 0 }, 'barrel', tight)
    );
    expect(tryPlacePart(full, { col: 3, row: 0 }, 'plank', tight)).toEqual({
      rejected: 'over_budget',
      excess: 3,
    });
  });
});

describe('tryPlacePassenger', () => {
  it('places a roster Passenger above a Plank (Req 3.2)', () => {
    const next = placed(
      tryPlacePassenger(twoPlanks, { col: 1, row: 1 }, 'duck1', level)
    );
    expect(next.passengers).toEqual([
      { id: 'bun1', col: 0, row: 1 },
      { id: 'duck1', col: 1, row: 1 },
    ]);
  });

  it('moves an already-placed Passenger instead of duplicating it', () => {
    const next = placed(
      tryPlacePassenger(twoPlanks, { col: 1, row: 1 }, 'bun1', level)
    );
    expect(next.passengers).toEqual([{ id: 'bun1', col: 1, row: 1 }]);
  });

  it('rejects unknown ids, missing Plank support and occupied cells (Req 3.3)', () => {
    expect(
      tryPlacePassenger(twoPlanks, { col: 1, row: 1 }, 'tiger', level)
    ).toEqual({
      rejected: 'unknown_passenger',
    });
    expect(
      tryPlacePassenger(twoPlanks, { col: 1, row: 2 }, 'duck1', level)
    ).toEqual({
      rejected: 'passenger_unsupported',
    });
    expect(
      tryPlacePassenger(twoPlanks, { col: 1, row: 0 }, 'duck1', level)
    ).toEqual({
      rejected: 'passenger_unsupported',
    });
    expect(
      tryPlacePassenger(twoPlanks, { col: 0, row: 1 }, 'duck1', level)
    ).toEqual({
      rejected: 'passenger_unsupported',
    });
    expect(
      tryPlacePassenger(twoPlanks, { col: 0, row: 4 }, 'duck1', level)
    ).toEqual({
      rejected: 'grid_bounds',
    });
  });
});

describe('tryPlaceCake', () => {
  it('uses the Passenger placement rule and needs the cake_dry Bonus', () => {
    expect(tryPlaceCake(twoPlanks, { col: 1, row: 1 }, cfg)).toEqual({
      rejected: 'cake_not_allowed',
    });
    expect(tryPlaceCake(twoPlanks, { col: 0, row: 1 }, cakeCfg)).toEqual({
      rejected: 'passenger_unsupported',
    });
    const next = placed(tryPlaceCake(twoPlanks, { col: 1, row: 1 }, cakeCfg));
    expect(next.cake).toEqual({ col: 1, row: 1 });
    expect(validateDesign(next, cakeCfg, level)).toEqual({ ok: true });
  });
});

describe('removeAt', () => {
  it('returns a tapped Passenger to the dock (Req 3.4)', () => {
    expect(removeAt(twoPlanks, { col: 0, row: 1 }).passengers).toEqual([]);
  });

  it('removes a Part and the Passenger standing on it (Req 1.3)', () => {
    const next = removeAt(twoPlanks, { col: 0, row: 0 });
    expect(next.parts).toEqual([{ type: 'plank', col: 1, row: 0 }]);
    expect(next.passengers).toEqual([]);
  });

  it('cascades to Sails that lose support and to the Cake', () => {
    const design: RaftDesign = {
      v: 1,
      parts: [
        { type: 'plank', col: 0, row: 0 },
        { type: 'plank', col: 1, row: 0 },
        { type: 'sail', col: 1, row: 1 },
        { type: 'sail', col: 1, row: 2 },
      ],
      passengers: [{ id: 'bun1', col: 0, row: 1 }],
      cake: { col: 0, row: 1 },
      name: 'Tester',
    };
    const next = removeAt(design, { col: 1, row: 0 });
    expect(next.parts).toEqual([{ type: 'plank', col: 0, row: 0 }]);
    expect(next.passengers).toEqual([{ id: 'bun1', col: 0, row: 1 }]);
    expect(next.name).toBe('Tester');
    const noCake = removeAt({ ...design, passengers: [] }, { col: 0, row: 0 });
    expect(noCake.cake).toBeUndefined();
  });

  it('leaves the design unchanged when the cell is empty', () => {
    expect(removeAt(twoPlanks, { col: 5, row: 3 })).toEqual(twoPlanks);
  });
});
