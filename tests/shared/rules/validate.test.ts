import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  connectedComponents,
  disconnectedCells,
  validateDesign,
  type DesignInput,
  type RuleCode,
  type RulesConfig,
  type RulesLevel,
} from '../../../src/shared/rules/validate';
import type { RaftDesign } from '../../../src/shared/sim/types';
import {
  ALL_RULE_CODES,
  arbDesign,
  arbInvalidDesign,
} from '../../gen/arbitraries';

// Small local roster and config; the full Level fixture belongs to task 1.5.
const level: RulesLevel = {
  roster: [
    { id: 'bun1', kind: 'bunny' },
    { id: 'bun2', kind: 'bunny' },
    { id: 'duck1', kind: 'duck' },
  ],
};
const cfg: RulesConfig = { budget: 40, bonus: 'full_house' };
const cakeCfg: RulesConfig = { budget: 40, bonus: 'cake_dry' };

/** Planks at (0..2, 0), sail on (2, 1), bunny on (0, 1). Cost 15. */
const base: RaftDesign = {
  v: 1,
  parts: [
    { type: 'plank', col: 0, row: 0 },
    { type: 'plank', col: 1, row: 0 },
    { type: 'plank', col: 2, row: 0 },
    { type: 'sail', col: 2, row: 1 },
  ],
  passengers: [{ id: 'bun1', col: 0, row: 1 }],
};

function codeOf(
  design: DesignInput,
  config: RulesConfig = cfg
): RuleCode | 'ok' {
  const result = validateDesign(design, config, level);
  return result.ok ? 'ok' : result.code;
}

describe('validateDesign', () => {
  it('accepts a valid design', () => {
    expect(validateDesign(base, cfg, level)).toEqual({ ok: true });
  });

  it('rejects an empty design with no_parts (Req 1.9)', () => {
    const emptyDesign: RaftDesign = { v: 1, parts: [], passengers: [] };
    expect(validateDesign(emptyDesign, cfg, level)).toEqual({
      ok: false,
      code: 'no_parts',
    });
  });

  it('reports grid_bounds with the offending cells', () => {
    const result = validateDesign(
      { ...base, parts: [...base.parts, { type: 'plank', col: 8, row: 0 }] },
      cfg,
      level
    );
    expect(result).toEqual({
      ok: false,
      code: 'grid_bounds',
      cells: [{ col: 8, row: 0 }],
    });
    expect(
      codeOf({ ...base, passengers: [{ id: 'bun1', col: 0, row: 4 }] })
    ).toBe('grid_bounds');
    expect(codeOf({ ...base, cake: { col: 0.5, row: 1 } }, cakeCfg)).toBe(
      'grid_bounds'
    );
  });

  it('reports unknown_part for a type outside the constants table', () => {
    expect(
      codeOf({
        ...base,
        parts: [...base.parts, { type: 'mast', col: 3, row: 0 }],
      })
    ).toBe('unknown_part');
  });

  it('reports duplicate_cell for two Parts in one cell', () => {
    expect(
      codeOf({
        ...base,
        parts: [...base.parts, { type: 'barrel', col: 1, row: 0 }],
      })
    ).toBe('duplicate_cell');
  });

  it('reports unknown_passenger and duplicate_passenger', () => {
    expect(
      codeOf({ ...base, passengers: [{ id: 'tiger', col: 0, row: 1 }] })
    ).toBe('unknown_passenger');
    expect(
      codeOf({
        ...base,
        passengers: [
          { id: 'bun1', col: 0, row: 1 },
          { id: 'bun1', col: 1, row: 1 },
        ],
      })
    ).toBe('duplicate_passenger');
  });

  it('allows the Cake only when the Bonus is cake_dry', () => {
    const withCake: RaftDesign = { ...base, cake: { col: 1, row: 1 } };
    expect(codeOf(withCake, cfg)).toBe('cake_not_allowed');
    expect(codeOf(withCake, cakeCfg)).toBe('ok');
  });

  it('reports sail_unsupported for a Sail in row 0 or above a Barrel (Req 1.8)', () => {
    expect(
      codeOf({
        ...base,
        parts: [...base.parts, { type: 'sail', col: 3, row: 0 }],
      })
    ).toBe('sail_unsupported');
    const onBarrel: RaftDesign = {
      ...base,
      parts: [
        { type: 'plank', col: 0, row: 0 },
        { type: 'barrel', col: 1, row: 0 },
        { type: 'sail', col: 1, row: 1 },
      ],
    };
    expect(validateDesign(onBarrel, cfg, level)).toEqual({
      ok: false,
      code: 'sail_unsupported',
      cells: [{ col: 1, row: 1 }],
    });
    // A Sail on top of a Sail is supported.
    expect(
      codeOf({
        ...base,
        parts: [...base.parts, { type: 'sail', col: 2, row: 2 }],
      })
    ).toBe('ok');
  });

  it('reports passenger_unsupported for every bad stand (Req 3.2, 3.3)', () => {
    // Not above a Plank.
    expect(
      codeOf({ ...base, passengers: [{ id: 'bun1', col: 0, row: 2 }] })
    ).toBe('passenger_unsupported');
    // In row 0 (nothing beneath).
    expect(
      codeOf({ ...base, passengers: [{ id: 'bun1', col: 4, row: 0 }] })
    ).toBe('passenger_unsupported');
    // In a cell holding a Part.
    expect(
      codeOf({ ...base, passengers: [{ id: 'bun1', col: 2, row: 1 }] })
    ).toBe('passenger_unsupported');
    // Above a Barrel.
    expect(
      codeOf({
        ...base,
        parts: [{ type: 'barrel', col: 0, row: 0 }, ...base.parts.slice(1)],
      })
    ).toBe('passenger_unsupported');
    // Two occupants in one cell.
    expect(
      codeOf(
        {
          ...base,
          passengers: [
            { id: 'bun1', col: 0, row: 1 },
            { id: 'bun2', col: 0, row: 1 },
          ],
        },
        cfg
      )
    ).toBe('passenger_unsupported');
    expect(codeOf({ ...base, cake: { col: 0, row: 1 } }, cakeCfg)).toBe(
      'passenger_unsupported'
    );
  });

  it('reports disconnected with the cells outside the largest group (Req 1.7)', () => {
    const result = validateDesign(
      { ...base, parts: [...base.parts, { type: 'plank', col: 5, row: 0 }] },
      cfg,
      level
    );
    expect(result).toEqual({
      ok: false,
      code: 'disconnected',
      cells: [{ col: 5, row: 0 }],
    });
  });

  it('reports no_passengers when nobody boards (Req 3.5)', () => {
    expect(codeOf({ ...base, passengers: [] })).toBe('no_passengers');
  });

  it('reports over_budget only when the cost exceeds the Budget', () => {
    expect(codeOf(base, { budget: 15, bonus: 'speedy' })).toBe('ok');
    expect(codeOf(base, { budget: 14, bonus: 'speedy' })).toBe('over_budget');
  });

  it('follows the documented order when several rules break', () => {
    // no_parts beats the now-unsupported Passenger.
    expect(codeOf({ ...base, parts: [] })).toBe('no_parts');
    // sail_unsupported beats disconnected and over_budget.
    expect(
      codeOf(
        { ...base, parts: [...base.parts, { type: 'sail', col: 6, row: 0 }] },
        { budget: 1, bonus: 'speedy' }
      )
    ).toBe('sail_unsupported');
  });
});

describe('connectedComponents', () => {
  it('groups edge-adjacent cells only (Req 1.6)', () => {
    const components = connectedComponents([
      { col: 0, row: 0 },
      { col: 1, row: 1 }, // diagonal to (0,0): not connected
      { col: 1, row: 0 },
      { col: 5, row: 3 },
      { col: 1, row: 0 }, // duplicate counted once
    ]);
    expect(components).toEqual([
      [
        { col: 0, row: 0 },
        { col: 1, row: 0 },
        { col: 1, row: 1 },
      ],
      [{ col: 5, row: 3 }],
    ]);
  });

  it('returns no components for no cells', () => {
    expect(connectedComponents([])).toEqual([]);
    expect(disconnectedCells([])).toEqual([]);
  });

  it('keeps the first group in scan order on a size tie', () => {
    expect(
      disconnectedCells([
        { col: 6, row: 0 },
        { col: 0, row: 0 },
      ])
    ).toEqual([{ col: 6, row: 0 }]);
  });
});

describe('generators (sanity)', () => {
  it('arbDesign samples validate ok', () => {
    const tinyCfg: RulesConfig = { budget: 3, bonus: 'speedy' };
    for (const config of [cfg, cakeCfg, tinyCfg]) {
      for (const design of fc.sample(arbDesign(level, config), 50)) {
        expect(validateDesign(design, config, level)).toEqual({ ok: true });
      }
    }
  });

  it('arbInvalidDesign can produce every RuleCode', () => {
    for (const code of ALL_RULE_CODES) {
      const config = code === 'cake_not_allowed' ? cfg : cakeCfg;
      const samples = fc.sample(arbInvalidDesign(level, config, [code]), 10);
      expect(samples.length).toBe(10);
      for (const sample of samples) {
        expect(sample.expected).toBe(code);
        expect(codeOf(sample.design, config)).toBe(code);
      }
    }
  });
});
