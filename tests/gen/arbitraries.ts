// fast-check generators for Raft_Designs (design: Testing Strategy).
//
// The generators take only the parts of a Level and PuzzleConfig the rules
// read, so a full Level / PuzzleConfig or a small local fixture both work.
// Designs are built from a fast-check integer seed with the shared seeded
// PRNG, so every sample is reproducible from the fast-check seed.

import * as fc from 'fast-check';
import {
  GRID_COLS,
  GRID_ROWS,
  PART_STATS,
  PART_TYPES,
} from '../../src/shared/sim/constants';
import { nextInt, seedPrng } from '../../src/shared/sim/prng';
import type {
  Cell,
  PartType,
  PlacedPart,
  PlacedPassenger,
  RaftDesign,
} from '../../src/shared/sim/types';
import { partCost } from '../../src/shared/rules/score';
import {
  cellKey,
  partMap,
  sailSupported,
  standSupported,
  type DesignInput,
  type RuleCode,
  type RulesConfig,
  type RulesLevel,
} from '../../src/shared/rules/validate';

type Rng = { int: (maxExclusive: number) => number };

function makeRng(seed: number): Rng {
  let state = seedPrng(seed);
  return {
    int(maxExclusive: number): number {
      const step = nextInt(state, maxExclusive);
      state = step.state;
      return step.value;
    },
  };
}

function pick<T>(rng: Rng, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[rng.int(items.length)];
}

const ALL_CELLS: readonly Cell[] = Object.freeze(
  Array.from({ length: GRID_COLS * GRID_ROWS }, (_, i) => ({
    col: i % GRID_COLS,
    row: Math.floor(i / GRID_COLS),
  }))
);

function neighbours(cell: Cell): Cell[] {
  return [
    { col: cell.col - 1, row: cell.row },
    { col: cell.col + 1, row: cell.row },
    { col: cell.col, row: cell.row - 1 },
    { col: cell.col, row: cell.row + 1 },
  ];
}

function occupiedKeys(design: DesignInput): Set<string> {
  const keys = new Set(design.passengers.map(cellKey));
  if (design.cake !== undefined) keys.add(cellKey(design.cake));
  return keys;
}

/** In-bounds cells holding no Part and no Passenger or Cake. */
function emptyCells(design: DesignInput): Cell[] {
  const parts = partMap(design.parts);
  const occupied = occupiedKeys(design);
  return ALL_CELLS.filter(
    (c) => !parts.has(cellKey(c)) && !occupied.has(cellKey(c))
  );
}

/** Empty cells that touch a Part along an edge. */
function frontier(design: DesignInput): Cell[] {
  const parts = partMap(design.parts);
  return emptyCells(design).filter((c) =>
    neighbours(c).some((n) => parts.has(cellKey(n)))
  );
}

/**
 * Builds a valid Raft_Design from a seed:
 * 1. a Plank seed cell in rows 0–2, with the cell above reserved for the
 *    first Passenger;
 * 2. grows a connected set of Planks and Barrels through edge neighbours;
 * 3. adds up to 2 Sails, only on cells with a Plank or Sail beneath;
 * 4. loads 1..roster.length roster Passengers on Plank-supported empty cells;
 * 5. adds the Cake on a supported cell sometimes when the Bonus is cake_dry.
 * Every Part is added only if the cost stays within the Budget.
 *
 * Preconditions: `cfg.budget` covers one Plank and the roster is not empty.
 */
export function buildValidDesign(
  seed: number,
  level: RulesLevel,
  cfg: RulesConfig
): RaftDesign {
  if (cfg.budget < PART_STATS.plank.cost) {
    throw new RangeError('buildValidDesign: budget cannot cover one Plank');
  }
  if (level.roster.length === 0) {
    throw new RangeError('buildValidDesign: roster is empty');
  }
  const rng = makeRng(seed);
  const start: Cell = { col: rng.int(GRID_COLS), row: rng.int(GRID_ROWS - 1) };
  const reserved: Cell = { col: start.col, row: start.row + 1 };
  const reservedKey = cellKey(reserved);
  const parts: PlacedPart[] = [{ type: 'plank', ...start }];
  const passengers: PlacedPassenger[] = [];
  let cost = PART_STATS.plank.cost;

  const tryAdd = (type: PartType, cell: Cell): boolean => {
    if (cost + PART_STATS[type].cost > cfg.budget) return false;
    parts.push({ type, col: cell.col, row: cell.row });
    cost += PART_STATS[type].cost;
    return true;
  };

  const targetParts = 1 + rng.int(10);
  while (parts.length < targetParts) {
    const options = frontier({ parts, passengers }).filter(
      (c) => cellKey(c) !== reservedKey
    );
    const cell = pick(rng, options);
    if (cell === undefined) break;
    const type: PartType = rng.int(3) === 0 ? 'barrel' : 'plank';
    if (!tryAdd(type, cell) && !tryAdd('plank', cell)) break;
  }

  const sailCount = rng.int(3);
  for (let i = 0; i < sailCount; i++) {
    const map = partMap(parts);
    const options = emptyCells({ parts, passengers }).filter(
      (c) => cellKey(c) !== reservedKey && sailSupported(map, c)
    );
    const cell = pick(rng, options);
    if (cell === undefined) break;
    tryAdd('sail', cell);
  }

  const ids = level.roster.map((r) => r.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const a = ids[i];
    const b = ids[j];
    if (a !== undefined && b !== undefined) {
      ids[i] = b;
      ids[j] = a;
    }
  }
  const loadCount = 1 + rng.int(ids.length);
  const map = partMap(parts);
  ids.slice(0, loadCount).forEach((id, i) => {
    const cell =
      i === 0
        ? reserved
        : pick(
            rng,
            emptyCells({ parts, passengers }).filter((c) =>
              standSupported(map, c)
            )
          );
    if (cell !== undefined) passengers.push({ id, ...cell });
  });

  const design: RaftDesign = { v: 1, parts, passengers };
  if (cfg.bonus === 'cake_dry' && rng.int(2) === 0) {
    const cell = pick(
      rng,
      emptyCells(design).filter((c) => standSupported(map, c))
    );
    if (cell !== undefined) design.cake = cell;
  }
  return design;
}

const arbSeed = fc.integer({ min: 0, max: 0x7fffffff });

/** Valid Raft_Designs for the given roster and config. */
export function arbDesign(
  level: RulesLevel,
  cfg: RulesConfig
): fc.Arbitrary<RaftDesign> {
  return arbSeed.map((seed) => buildValidDesign(seed, level, cfg));
}

export type InvalidDesignCase = { design: DesignInput; expected: RuleCode };

type Mutation = (
  d: RaftDesign,
  rng: Rng,
  level: RulesLevel,
  cfg: RulesConfig
) => DesignInput | null;

function looseCopy(d: RaftDesign): {
  parts: Array<{ type: string; col: number; row: number }>;
  passengers: PlacedPassenger[];
  cake?: Cell;
} {
  const copy: {
    parts: Array<{ type: string; col: number; row: number }>;
    passengers: PlacedPassenger[];
    cake?: Cell;
  } = {
    parts: d.parts.map((p) => ({ ...p })),
    passengers: d.passengers.map((p) => ({ ...p })),
  };
  if (d.cake !== undefined) copy.cake = { ...d.cake };
  return copy;
}

function anyCell(rng: Rng): Cell {
  return { col: rng.int(GRID_COLS), row: rng.int(GRID_ROWS) };
}

/**
 * One rule-breaking mutation per RuleCode. Each mutation starts from a valid
 * design and breaks only its own rule or rules later in RULE_ORDER, so
 * validateDesign reports exactly that code. A mutation returns null when it
 * cannot apply to the given design.
 */
const MUTATIONS: Readonly<Record<RuleCode, Mutation>> = {
  grid_bounds: (d, rng) => {
    const out = looseCopy(d);
    const cell: Cell =
      rng.int(2) === 0
        ? { col: rng.int(2) === 0 ? -1 : GRID_COLS, row: rng.int(GRID_ROWS) }
        : { col: rng.int(GRID_COLS), row: rng.int(2) === 0 ? -1 : GRID_ROWS };
    out.parts.push({ type: pick(rng, PART_TYPES) ?? 'plank', ...cell });
    return out;
  },
  unknown_part: (d, rng) => {
    const out = looseCopy(d);
    const target = pick(rng, out.parts);
    if (target === undefined) return null;
    target.type = 'mast';
    return out;
  },
  duplicate_cell: (d, rng) => {
    const out = looseCopy(d);
    const target = pick(rng, d.parts);
    if (target === undefined) return null;
    const type = pick(rng, PART_TYPES) ?? 'plank';
    out.parts.push({ type, col: target.col, row: target.row });
    return out;
  },
  unknown_passenger: (d, rng, level) => {
    const out = looseCopy(d);
    const target = pick(rng, out.passengers);
    if (target === undefined) return null;
    const ids = new Set(level.roster.map((r) => r.id));
    let id = 'stowaway';
    while (ids.has(id)) id += '_';
    target.id = id;
    return out;
  },
  duplicate_passenger: (d, rng) => {
    const out = looseCopy(d);
    const target = pick(rng, d.passengers);
    if (target === undefined) return null;
    out.passengers.push({ id: target.id, ...anyCell(rng) });
    return out;
  },
  cake_not_allowed: (d, rng, _level, cfg) => {
    if (cfg.bonus === 'cake_dry') return null;
    const out = looseCopy(d);
    out.cake = anyCell(rng);
    return out;
  },
  no_parts: (d) => ({ ...looseCopy(d), parts: [] }),
  sail_unsupported: (d, rng) => {
    const out = looseCopy(d);
    const map = partMap(d.parts);
    const cell = pick(
      rng,
      ALL_CELLS.filter((c) => !map.has(cellKey(c)) && !sailSupported(map, c))
    );
    if (cell === undefined) return null;
    out.parts.push({ type: 'sail', ...cell });
    return out;
  },
  passenger_unsupported: (d, rng) => {
    const out = looseCopy(d);
    const target = pick(rng, out.passengers);
    if (target === undefined) return null;
    if (rng.int(2) === 0) {
      // Swap the Plank under the Passenger for a Barrel.
      for (const part of out.parts) {
        if (part.col === target.col && part.row === target.row - 1) {
          part.type = 'barrel';
        }
      }
    } else {
      // Move the Passenger onto a cell that holds a Part.
      const cell = pick(rng, d.parts);
      if (cell === undefined) return null;
      target.col = cell.col;
      target.row = cell.row;
    }
    return out;
  },
  disconnected: (d, rng) => {
    const out = looseCopy(d);
    const map = partMap(d.parts);
    const cell = pick(
      rng,
      emptyCells(d).filter(
        (c) => !neighbours(c).some((n) => map.has(cellKey(n)))
      )
    );
    if (cell === undefined) return null;
    out.parts.push({ type: 'plank', ...cell });
    return out;
  },
  no_passengers: (d) => ({ ...looseCopy(d), passengers: [] }),
  over_budget: (d, rng, _level, cfg) => {
    const parts: PlacedPart[] = d.parts.map((p) => ({ ...p }));
    const grown: RaftDesign = { ...d, parts };
    while (partCost(grown) <= cfg.budget) {
      const cell = pick(rng, frontier(grown));
      if (cell === undefined) return null;
      parts.push({ type: 'plank', ...cell });
    }
    const out = looseCopy(grown);
    return out;
  },
};

export const ALL_RULE_CODES: readonly RuleCode[] = Object.freeze([
  'grid_bounds',
  'unknown_part',
  'duplicate_cell',
  'unknown_passenger',
  'duplicate_passenger',
  'cake_not_allowed',
  'no_parts',
  'sail_unsupported',
  'passenger_unsupported',
  'disconnected',
  'no_passengers',
  'over_budget',
]);

/**
 * Applies one rule-breaking mutation to a valid design. Returns null when no
 * mutation from `codes` applies to the design built from `seed`.
 */
export function buildInvalidDesign(
  seed: number,
  choice: number,
  level: RulesLevel,
  cfg: RulesConfig,
  codes: readonly RuleCode[] = ALL_RULE_CODES
): InvalidDesignCase | null {
  const valid = buildValidDesign(seed, level, cfg);
  const rng = makeRng(choice);
  const start = rng.int(codes.length);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[(start + i) % codes.length];
    if (code === undefined) continue;
    const design = MUTATIONS[code](valid, rng, level, cfg);
    if (design !== null) return { design, expected: code };
  }
  return null;
}

/**
 * Designs that break exactly one rule, paired with the RuleCode that
 * validateDesign must report. `codes` limits which rules are broken.
 */
export function arbInvalidDesign(
  level: RulesLevel,
  cfg: RulesConfig,
  codes: readonly RuleCode[] = ALL_RULE_CODES
): fc.Arbitrary<InvalidDesignCase> {
  return fc
    .tuple(arbSeed, arbSeed)
    .map(([seed, choice]) =>
      buildInvalidDesign(seed, choice, level, cfg, codes)
    )
    .filter((c): c is InvalidDesignCase => c !== null);
}

/** Sets of distinct in-bounds Grid cells (0 to 32 cells). */
export function arbCells(): fc.Arbitrary<Cell[]> {
  return fc.uniqueArray(
    fc.record({
      col: fc.integer({ min: 0, max: GRID_COLS - 1 }),
      row: fc.integer({ min: 0, max: GRID_ROWS - 1 }),
    }),
    { selector: (c) => cellKey(c), maxLength: GRID_COLS * GRID_ROWS }
  );
}
