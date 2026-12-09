// Raft_Design rules shared by the Client (Build screen) and the Server
// (submission verification). Requirements 1.2–1.9, 3.2, 3.3, 3.5, 9.1, 9.2.

import { GRID_COLS, GRID_ROWS, PART_TYPES } from '../sim/constants';
import type {
  Cell,
  Level,
  PartType,
  PlacedPart,
  PlacedPassenger,
  PuzzleConfig,
} from '../sim/types';
import { partCost } from './score';

export type RuleCode =
  | 'grid_bounds'
  | 'unknown_part'
  | 'duplicate_cell'
  | 'disconnected'
  | 'sail_unsupported'
  | 'passenger_unsupported'
  | 'unknown_passenger'
  | 'duplicate_passenger'
  | 'no_passengers'
  | 'no_parts'
  | 'over_budget'
  | 'cake_not_allowed';

/**
 * The fixed order in which validateDesign checks the rules. A design that
 * breaks several rules reports the first one in this list, so a design that
 * breaks exactly one rule always reports that rule's code.
 *
 * Structural checks come first (they make later checks meaningless), then
 * placement rules, then the Launch-time rules (disconnected, no_passengers)
 * and finally the Budget.
 */
export const RULE_ORDER: readonly RuleCode[] = Object.freeze([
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
 * Rules that the Build screen allows while editing but that block Launch.
 * tryPlacePart and tryPlacePassenger never reject for these.
 */
export const LAUNCH_TIME_RULES: readonly RuleCode[] = Object.freeze([
  'disconnected',
  'no_passengers',
  'no_parts',
]);

/** The parts of a PuzzleConfig the rules read. A full PuzzleConfig fits. */
export type RulesConfig = Pick<PuzzleConfig, 'budget' | 'bonus'>;
/** The parts of a Level the rules read. A full Level fits. */
export type RulesLevel = Pick<Level, 'roster'>;

/**
 * Input accepted by validateDesign. It is wider than RaftDesign (Part type is
 * any string) so that untrusted data with an unknown Part type can be
 * reported as `unknown_part`. Every RaftDesign is a DesignInput.
 */
export type DesignInput = {
  parts: ReadonlyArray<{ type: string; col: number; row: number }>;
  passengers: ReadonlyArray<PlacedPassenger>;
  cake?: Cell | undefined;
};

export type ValidationResult =
  { ok: true } | { ok: false; code: RuleCode; cells?: Cell[] };

export function cellKey(cell: Cell): string {
  return `${cell.col},${cell.row}`;
}

export function inBounds(cell: Cell): boolean {
  return (
    Number.isInteger(cell.col) &&
    Number.isInteger(cell.row) &&
    cell.col >= 0 &&
    cell.col < GRID_COLS &&
    cell.row >= 0 &&
    cell.row < GRID_ROWS
  );
}

export function isPartType(type: string): type is PartType {
  return PART_TYPES.some((t) => t === type);
}

/** Scan order: row ascending, then column ascending. */
export function compareCells(a: Cell, b: Cell): number {
  return a.row - b.row || a.col - b.col;
}

function toCell(cell: Cell): Cell {
  return { col: cell.col, row: cell.row };
}

/**
 * Groups occupied cells into edge-connected components (Req 1.6). Duplicate
 * cells are counted once. Cells inside each component are in scan order and
 * components are ordered by their first cell in scan order.
 */
export function connectedComponents(cells: ReadonlyArray<Cell>): Cell[][] {
  const byKey = new Map<string, Cell>();
  for (const cell of cells) {
    const key = cellKey(cell);
    if (!byKey.has(key)) byKey.set(key, toCell(cell));
  }
  const sorted = [...byKey.values()].sort(compareCells);
  const seen = new Set<string>();
  const components: Cell[][] = [];
  for (const start of sorted) {
    const startKey = cellKey(start);
    if (seen.has(startKey)) continue;
    seen.add(startKey);
    const component: Cell[] = [];
    const queue: Cell[] = [start];
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      if (cur === undefined) break;
      component.push(cur);
      const neighbours: Cell[] = [
        { col: cur.col - 1, row: cur.row },
        { col: cur.col + 1, row: cur.row },
        { col: cur.col, row: cur.row - 1 },
        { col: cur.col, row: cur.row + 1 },
      ];
      for (const n of neighbours) {
        const key = cellKey(n);
        const found = byKey.get(key);
        if (found !== undefined && !seen.has(key)) {
          seen.add(key);
          queue.push(found);
        }
      }
    }
    components.push(component.sort(compareCells));
  }
  return components;
}

/**
 * Cells that are not part of the main group. The main group is the largest
 * component; on a tie, the one whose first cell comes first in scan order.
 * Returned in scan order. Empty when all cells are connected.
 */
export function disconnectedCells(cells: ReadonlyArray<Cell>): Cell[] {
  const components = connectedComponents(cells);
  let mainIndex = 0;
  components.forEach((component, i) => {
    const main = components[mainIndex];
    if (main !== undefined && component.length > main.length) mainIndex = i;
  });
  return components
    .filter((_, i) => i !== mainIndex)
    .flat()
    .sort(compareCells);
}

/** True when the cell directly below `cell` holds a Part of one of `types`. */
function supportedBy(
  partAt: ReadonlyMap<string, string>,
  cell: Cell,
  types: readonly string[]
): boolean {
  const below = partAt.get(cellKey({ col: cell.col, row: cell.row - 1 }));
  return below !== undefined && types.includes(below);
}

/** Sails need a Plank or Sail directly beneath (Req 1.8). */
export function sailSupported(
  partAt: ReadonlyMap<string, string>,
  cell: Cell
): boolean {
  return supportedBy(partAt, cell, ['plank', 'sail']);
}

/** Passengers and the Cake need a Plank directly beneath (Req 3.2). */
export function standSupported(
  partAt: ReadonlyMap<string, string>,
  cell: Cell
): boolean {
  return supportedBy(partAt, cell, ['plank']);
}

/** Map from cell key to Part type. Later duplicates do not overwrite. */
export function partMap(
  parts: ReadonlyArray<{ type: string; col: number; row: number }>
): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of parts) {
    const key = cellKey(part);
    if (!map.has(key)) map.set(key, part.type);
  }
  return map;
}

function fail(code: RuleCode, cells?: Cell[]): ValidationResult {
  if (cells === undefined || cells.length === 0) return { ok: false, code };
  return { ok: false, code, cells: cells.map(toCell).sort(compareCells) };
}

/**
 * Validates a design against the Grid, Part types, connection rule, Sail
 * support, roster, Passenger placement and Budget (Req 9.1). Checks run in
 * RULE_ORDER and the first broken rule is returned, with the offending cells
 * where the rule has any.
 */
export function validateDesign(
  design: DesignInput,
  cfg: RulesConfig,
  level: RulesLevel
): ValidationResult {
  const occupants: Cell[] = design.passengers.map(toCell);
  if (design.cake !== undefined) occupants.push(toCell(design.cake));

  // grid_bounds: any Part, Passenger or Cake outside the 8x4 Grid.
  const outside = [...design.parts.map(toCell), ...occupants].filter(
    (cell) => !inBounds(cell)
  );
  if (outside.length > 0) return fail('grid_bounds', outside);

  // unknown_part
  const unknown = design.parts.filter((p) => !isPartType(p.type));
  if (unknown.length > 0) return fail('unknown_part', unknown);

  const typedParts: PlacedPart[] = [];
  for (const p of design.parts) {
    if (isPartType(p.type)) {
      typedParts.push({ type: p.type, col: p.col, row: p.row });
    }
  }

  // duplicate_cell: two Parts in one cell.
  const seenParts = new Set<string>();
  const dupCells: Cell[] = [];
  for (const part of typedParts) {
    const key = cellKey(part);
    if (seenParts.has(key)) dupCells.push(part);
    seenParts.add(key);
  }
  if (dupCells.length > 0) return fail('duplicate_cell', dupCells);

  // unknown_passenger
  const rosterIds = new Set(level.roster.map((r) => r.id));
  const strangers = design.passengers.filter((p) => !rosterIds.has(p.id));
  if (strangers.length > 0) return fail('unknown_passenger', strangers);

  // duplicate_passenger
  const seenIds = new Set<string>();
  const dupPassengers: Cell[] = [];
  for (const p of design.passengers) {
    if (seenIds.has(p.id)) dupPassengers.push(p);
    seenIds.add(p.id);
  }
  if (dupPassengers.length > 0) {
    return fail('duplicate_passenger', dupPassengers);
  }

  // cake_not_allowed
  if (design.cake !== undefined && cfg.bonus !== 'cake_dry') {
    return fail('cake_not_allowed', [design.cake]);
  }

  // no_parts (Req 1.9)
  if (typedParts.length === 0) return fail('no_parts');

  const partAt = partMap(typedParts);

  // sail_unsupported (Req 1.8)
  const badSails = typedParts.filter(
    (p) => p.type === 'sail' && !sailSupported(partAt, p)
  );
  if (badSails.length > 0) return fail('sail_unsupported', badSails);

  // passenger_unsupported (Req 3.2, 3.3): each Passenger or the Cake must be
  // in an empty cell (no Part, no other occupant) directly above a Plank.
  const seenOccupants = new Set<string>();
  const badStands: Cell[] = [];
  for (const cell of occupants) {
    const key = cellKey(cell);
    if (
      partAt.has(key) ||
      seenOccupants.has(key) ||
      !standSupported(partAt, cell)
    ) {
      badStands.push(cell);
    }
    seenOccupants.add(key);
  }
  if (badStands.length > 0) return fail('passenger_unsupported', badStands);

  // disconnected (Req 1.6, 1.7)
  const loose = disconnectedCells(typedParts);
  if (loose.length > 0) return fail('disconnected', loose);

  // no_passengers (Req 3.5)
  if (design.passengers.length === 0) return fail('no_passengers');

  // over_budget (Req 1.5)
  if (partCost({ parts: typedParts }) > cfg.budget) return fail('over_budget');

  return { ok: true };
}
