// Property tests for the design rules (task 1.4).
// Properties 11, 14 and 15 from the design's Correctness Properties.

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  removeAt,
  tryPlaceCake,
  tryPlacePart,
  tryPlacePassenger,
} from '../../../src/shared/rules/placement';
import { moneySaved, partCost } from '../../../src/shared/rules/score';
import {
  cellKey,
  connectedComponents,
  isPartType,
  LAUNCH_TIME_RULES,
  partMap,
  sailSupported,
  standSupported,
  validateDesign,
  type DesignInput,
  type RuleCode,
  type RulesConfig,
} from '../../../src/shared/rules/validate';
import {
  GRID_COLS,
  GRID_ROWS,
  PART_STATS,
  PART_TYPES,
} from '../../../src/shared/sim/constants';
import type {
  BonusType,
  Cell,
  PartType,
  PlacedPart,
  RaftDesign,
} from '../../../src/shared/sim/types';
import { calmLevel } from '../../fixtures/calmLevel';
import {
  ALL_RULE_CODES,
  arbCells,
  arbDesign,
  arbInvalidDesign,
} from '../../gen/arbitraries';

const RUNS = { numRuns: 200 };
const level = calmLevel;
const BONUSES: readonly BonusType[] = ['cake_dry', 'full_house', 'speedy'];
const EMPTY: RaftDesign = { v: 1, parts: [], passengers: [] };

// ---------------------------------------------------------------------------
// Generators

/** Budgets small enough to hit over_budget often, large enough for a Plank. */
const arbCfg: fc.Arbitrary<RulesConfig> = fc.record({
  budget: fc.integer({ min: 3, max: 120 }),
  bonus: fc.constantFrom(...BONUSES),
});

const arbPartType: fc.Arbitrary<PartType> = fc.constantFrom(...PART_TYPES);

const arbGridCell: fc.Arbitrary<Cell> = fc.record({
  col: fc.integer({ min: 0, max: GRID_COLS - 1 }),
  row: fc.integer({ min: 0, max: GRID_ROWS - 1 }),
});

/** Mostly in-bounds cells, with a one-cell border outside the Grid. */
const arbAnyCell: fc.Arbitrary<Cell> = fc.oneof(
  { weight: 9, arbitrary: arbGridCell },
  {
    weight: 1,
    arbitrary: fc.record({
      col: fc.integer({ min: -1, max: GRID_COLS }),
      row: fc.integer({ min: -1, max: GRID_ROWS }),
    }),
  }
);

/** Converts a DesignInput whose Part types are all known into a RaftDesign. */
function toRaftDesign(input: DesignInput): RaftDesign | null {
  const parts: PlacedPart[] = [];
  for (const p of input.parts) {
    if (!isPartType(p.type)) return null;
    parts.push({ type: p.type, col: p.col, row: p.row });
  }
  const design: RaftDesign = {
    v: 1,
    parts,
    passengers: input.passengers.map((p) => ({ ...p })),
  };
  if (input.cake !== undefined) design.cake = { ...input.cake };
  return design;
}

type EditOp =
  | { kind: 'part'; cell: Cell; type: PartType }
  | { kind: 'passenger'; cell: Cell; id: string }
  | { kind: 'cake'; cell: Cell }
  | { kind: 'remove'; cell: Cell };

const arbEditOp: fc.Arbitrary<EditOp> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant<'part'>('part'),
      cell: arbGridCell,
      type: arbPartType,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant<'passenger'>('passenger'),
      cell: arbGridCell,
      id: fc.constantFrom(...level.roster.map((r) => r.id)),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant<'cake'>('cake'),
      cell: arbGridCell,
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant<'remove'>('remove'),
      cell: arbGridCell,
    }),
  }
);

/** Applies one Build-screen edit, keeping the design when it is rejected. */
function applyEdit(design: RaftDesign, op: EditOp, cfg: RulesConfig): RaftDesign {
  const result =
    op.kind === 'part'
      ? tryPlacePart(design, op.cell, op.type, cfg)
      : op.kind === 'passenger'
        ? tryPlacePassenger(design, op.cell, op.id, level)
        : op.kind === 'cake'
          ? tryPlaceCake(design, op.cell, cfg)
          : { design: removeAt(design, op.cell) };
  return 'design' in result ? result.design : design;
}

/** Designs reachable from the empty Grid by a sequence of Build edits. */
function arbEdited(cfg: RulesConfig): fc.Arbitrary<RaftDesign> {
  return fc
    .array(arbEditOp, { maxLength: 40 })
    .map((ops) => ops.reduce((d, op) => applyEdit(d, op, cfg), EMPTY));
}

/**
 * Start designs for the editing properties: designs that break no rule other
 * than the Launch-time rules (disconnected, no_passengers, no_parts) and,
 * for the `disconnected` mutation, possibly the Budget. The no_parts
 * mutation from arbInvalidDesign is not used because it also hides
 * passenger_unsupported; the true empty design stands in for it.
 */
function arbStart(cfg: RulesConfig): fc.Arbitrary<RaftDesign> {
  return fc.oneof(
    arbDesign(level, cfg),
    arbDesign(level, cfg).map((d): RaftDesign => ({ ...d, passengers: [] })),
    arbInvalidDesign(level, cfg, ['disconnected'])
      .map((c) => toRaftDesign(c.design))
      .filter((d): d is RaftDesign => d !== null),
    fc.constant(EMPTY),
    arbEdited(cfg)
  );
}

function isLaunchTime(code: RuleCode): boolean {
  return LAUNCH_TIME_RULES.includes(code);
}

/** Every cell holding a Part, a Passenger or the Cake. */
function usedCells(design: RaftDesign): Cell[] {
  const cells: Cell[] = [
    ...design.parts.map((p) => ({ col: p.col, row: p.row })),
    ...design.passengers.map((p) => ({ col: p.col, row: p.row })),
  ];
  if (design.cake !== undefined) cells.push(design.cake);
  return cells;
}

function sameCell(a: Cell, b: Cell): boolean {
  return a.col === b.col && a.row === b.row;
}

// ---------------------------------------------------------------------------
// Property 11

describe('Property 11: Cost and money saved', () => {
  const arbParts = fc.array(
    fc.record({
      type: arbPartType,
      col: fc.integer({ min: 0, max: GRID_COLS - 1 }),
      row: fc.integer({ min: 0, max: GRID_ROWS - 1 }),
    }),
    { maxLength: 40 }
  );

  it('partCost sums table costs and moneySaved = budget − partCost', () => {
    // Feature: boat-yard, Property 11: Cost and money saved
    fc.assert(
      fc.property(
        fc.oneof(
          arbParts,
          arbCfg.chain((cfg) => arbDesign(level, cfg).map((d) => d.parts))
        ),
        fc.integer({ min: -10_000, max: 10_000 }),
        (parts, budget) => {
          // Reference: count of each type times that type's cost.
          let expected = 0;
          for (const type of PART_TYPES) {
            const count = parts.filter((p) => p.type === type).length;
            expected += count * PART_STATS[type].cost;
          }
          expect(partCost({ parts })).toBe(expected);
          expect(moneySaved({ parts }, budget)).toBe(budget - expected);
        }
      ),
      RUNS
    );
  });
});

// ---------------------------------------------------------------------------
// Property 14

describe('Property 14: Validation agreement', () => {
  it('valid designs from arbDesign validate ok', () => {
    // Feature: boat-yard, Property 14: Validation agreement
    fc.assert(
      fc.property(
        arbCfg.chain((cfg) =>
          fc.tuple(fc.constant(cfg), arbDesign(level, cfg))
        ),
        ([cfg, design]) => {
          expect(validateDesign(design, cfg, level)).toEqual({ ok: true });
        }
      ),
      RUNS
    );
  });

  it('each single-rule mutation reports its expected RuleCode', () => {
    // Feature: boat-yard, Property 14: Validation agreement
    const arbCase = fc.constantFrom(...ALL_RULE_CODES).chain((code) =>
      fc
        .record({
          // over_budget needs a Budget the Grid can exceed; cake_not_allowed
          // needs a Bonus other than cake_dry.
          budget: fc.integer({ min: 3, max: 60 }),
          bonus:
            code === 'cake_not_allowed'
              ? fc.constantFrom<BonusType>('full_house', 'speedy')
              : fc.constantFrom(...BONUSES),
        })
        .chain((cfg) =>
          fc.tuple(fc.constant(cfg), arbInvalidDesign(level, cfg, [code]))
        )
    );
    fc.assert(
      fc.property(arbCase, ([cfg, c]) => {
        const result = validateDesign(c.design, cfg, level);
        expect(result.ok ? 'ok' : result.code).toBe(c.expected);
      }),
      RUNS
    );
  });

  it('tryPlacePart accepts exactly when only Launch-time rules break', () => {
    // Feature: boat-yard, Property 14: Validation agreement
    const arbCase = arbCfg.chain((cfg) =>
      fc.tuple(fc.constant(cfg), arbStart(cfg), arbAnyCell, arbPartType)
    );
    fc.assert(
      fc.property(arbCase, ([cfg, start, cell, type]) => {
        const candidate: RaftDesign = {
          ...start,
          parts: [...start.parts, { type, col: cell.col, row: cell.row }],
        };
        const check = validateDesign(candidate, cfg, level);
        const blocking: RuleCode | null =
          check.ok || isLaunchTime(check.code) ? null : check.code;
        const newCost = partCost(candidate);
        const expectAccept = blocking === null && newCost <= cfg.budget;

        const result = tryPlacePart(start, cell, type, cfg);
        if ('design' in result) {
          expect(expectAccept).toBe(true);
          expect(result.design).toEqual(candidate);
        } else {
          expect(expectAccept).toBe(false);
          expect(result.rejected).toBe(blocking ?? 'over_budget');
          if (result.rejected === 'over_budget') {
            expect(result.excess).toBe(newCost - cfg.budget);
          }
        }
      }),
      RUNS
    );
  });

  it('removeAt never leaves a Passenger, Cake or Sail unsupported', () => {
    // Feature: boat-yard, Property 14: Validation agreement
    const arbCase = arbCfg.chain((cfg) =>
      arbStart(cfg).chain((start) => {
        const used = usedCells(start);
        const arbTap =
          used.length === 0
            ? arbGridCell
            : fc.oneof(fc.constantFrom(...used), arbGridCell);
        return fc.tuple(fc.constant(cfg), fc.constant(start), arbTap);
      })
    );
    fc.assert(
      fc.property(arbCase, ([cfg, start, cell]) => {
        const next = removeAt(start, cell);
        const partAt = partMap(next.parts);

        for (const p of next.passengers) {
          expect(partAt.has(cellKey(p))).toBe(false);
          expect(standSupported(partAt, p)).toBe(true);
        }
        if (next.cake !== undefined) {
          expect(partAt.has(cellKey(next.cake))).toBe(false);
          expect(standSupported(partAt, next.cake)).toBe(true);
        }
        for (const part of next.parts) {
          if (part.type === 'sail') {
            expect(sailSupported(partAt, part)).toBe(true);
          }
        }

        // Only Passengers already aboard remain, and the tapped thing is gone.
        const startIds = new Set(start.passengers.map((p) => p.id));
        for (const p of next.passengers) expect(startIds.has(p.id)).toBe(true);
        expect(usedCells(next).some((c) => sameCell(c, cell))).toBe(false);

        // Removing never introduces a rule break beyond the Launch-time rules
        // (and the Budget only when the start was already over it).
        const check = validateDesign(next, cfg, level);
        if (!check.ok && !isLaunchTime(check.code)) {
          expect(check.code).toBe('over_budget');
          expect(partCost(start)).toBeGreaterThan(cfg.budget);
        }
      }),
      RUNS
    );
  });
});

// ---------------------------------------------------------------------------
// Property 15

const STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** Reference partition: breadth-first flood fill over edge-adjacent cells. */
function floodFillPartition(cells: readonly Cell[]): string[][] {
  const remaining = new Set(cells.map((c) => `${c.col},${c.row}`));
  const groups: string[][] = [];
  for (const cell of cells) {
    const startKey = `${cell.col},${cell.row}`;
    if (!remaining.has(startKey)) continue;
    remaining.delete(startKey);
    const group: string[] = [];
    const queue: Cell[] = [cell];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) break;
      group.push(`${cur.col},${cur.row}`);
      for (const [dc, dr] of STEPS) {
        const next = { col: cur.col + dc, row: cur.row + dr };
        const key = `${next.col},${next.row}`;
        if (remaining.has(key)) {
          remaining.delete(key);
          queue.push(next);
        }
      }
    }
    groups.push(group);
  }
  return canonical(groups);
}

/** Order-insensitive form of a partition: sorted groups of sorted keys. */
function canonical(groups: readonly (readonly string[])[]): string[][] {
  return groups
    .map((g) => [...g].sort())
    .sort((a, b) => (a.join('|') < b.join('|') ? -1 : 1));
}

describe('Property 15: Connectivity matches flood fill', () => {
  it('connectedComponents partitions cells like a reference flood fill', () => {
    // Feature: boat-yard, Property 15: Connectivity matches flood fill
    const arbWithDuplicates = arbCells().chain((cells) =>
      fc.subarray(cells).map((extra) => [...cells, ...extra])
    );
    fc.assert(
      fc.property(arbWithDuplicates, (cells) => {
        const actual = canonical(
          connectedComponents(cells).map((g) => g.map(cellKey))
        );
        expect(actual).toEqual(floodFillPartition(cells));
      }),
      RUNS
    );
  });
});
