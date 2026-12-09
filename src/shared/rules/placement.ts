// Build-screen editing operations (Req 1.2, 1.3, 1.5, 1.8, 3.2, 3.3, 3.4).
//
// These functions only reject placements that make the design invalid in a
// way the player cannot fix by adding more pieces. The Launch-time rules
// (disconnected, no_passengers, no_parts) are never a reason to reject here;
// validateDesign enforces them when the player taps Launch.

import type { Cell, PartType, PlacedPassenger, RaftDesign } from '../sim/types';
import { partCost } from './score';
import {
  cellKey,
  inBounds,
  partMap,
  sailSupported,
  standSupported,
  type RuleCode,
  type RulesConfig,
  type RulesLevel,
} from './validate';

export type PlaceResult =
  { design: RaftDesign } | { rejected: RuleCode; excess?: number };

function sameCell(a: Cell, b: Cell): boolean {
  return a.col === b.col && a.row === b.row;
}

/** Copies a design, replacing the listed fields. `cake: undefined` removes it. */
function rebuild(
  base: RaftDesign,
  parts: RaftDesign['parts'],
  passengers: PlacedPassenger[],
  cake: Cell | undefined
): RaftDesign {
  const next: RaftDesign = { v: 1, parts, passengers };
  if (cake !== undefined) next.cake = { col: cake.col, row: cake.row };
  if (base.name !== undefined) next.name = base.name;
  return next;
}

/**
 * Places one Part of `type` in `cell` (Req 1.2). Rejections, checked in the
 * same order as validateDesign:
 * - grid_bounds: the cell is outside the Grid
 * - duplicate_cell: the cell already holds a Part
 * - sail_unsupported: a Sail without a Plank or Sail directly beneath (Req 1.8)
 * - passenger_unsupported: a Passenger or the Cake stands in the cell
 * - over_budget: the new cost would exceed the Budget; `excess` is
 *   newCost − budget (Req 1.5)
 */
export function tryPlacePart(
  design: RaftDesign,
  cell: Cell,
  type: PartType,
  cfg: RulesConfig
): PlaceResult {
  if (!inBounds(cell)) return { rejected: 'grid_bounds' };
  const partAt = partMap(design.parts);
  if (partAt.has(cellKey(cell))) return { rejected: 'duplicate_cell' };
  if (type === 'sail' && !sailSupported(partAt, cell)) {
    return { rejected: 'sail_unsupported' };
  }
  const occupied =
    design.passengers.some((p) => sameCell(p, cell)) ||
    (design.cake !== undefined && sameCell(design.cake, cell));
  if (occupied) return { rejected: 'passenger_unsupported' };

  const parts = [...design.parts, { type, col: cell.col, row: cell.row }];
  const newCost = partCost({ parts });
  if (newCost > cfg.budget) {
    return { rejected: 'over_budget', excess: newCost - cfg.budget };
  }
  return {
    design: rebuild(design, parts, [...design.passengers], design.cake),
  };
}

/** Checks the Passenger placement rule for a cell, ignoring `self`. */
function standRejection(
  design: RaftDesign,
  cell: Cell,
  self: { passengerId?: string; cake?: boolean }
): RuleCode | null {
  if (!inBounds(cell)) return 'grid_bounds';
  const partAt = partMap(design.parts);
  if (partAt.has(cellKey(cell))) return 'passenger_unsupported';
  const otherPassenger = design.passengers.some(
    (p) => p.id !== self.passengerId && sameCell(p, cell)
  );
  const cakeThere =
    self.cake !== true &&
    design.cake !== undefined &&
    sameCell(design.cake, cell);
  if (otherPassenger || cakeThere) return 'passenger_unsupported';
  if (!standSupported(partAt, cell)) return 'passenger_unsupported';
  return null;
}

/**
 * Places the roster Passenger `id` in `cell` (Req 3.2, 3.3). A Passenger that
 * is already aboard moves to the new cell and keeps its list position.
 * Rejections: unknown_passenger (not in the roster), grid_bounds, and
 * passenger_unsupported (the cell holds a Part, another Passenger or the
 * Cake, or has no Plank directly beneath).
 */
export function tryPlacePassenger(
  design: RaftDesign,
  cell: Cell,
  id: string,
  level: RulesLevel
): PlaceResult {
  if (!level.roster.some((r) => r.id === id)) {
    return { rejected: 'unknown_passenger' };
  }
  const rejection = standRejection(design, cell, { passengerId: id });
  if (rejection !== null) return { rejected: rejection };

  const placed: PlacedPassenger = { id, col: cell.col, row: cell.row };
  const index = design.passengers.findIndex((p) => p.id === id);
  const passengers =
    index === -1
      ? [...design.passengers, placed]
      : design.passengers.map((p, i) => (i === index ? placed : p));
  return {
    design: rebuild(design, [...design.parts], passengers, design.cake),
  };
}

/**
 * Places (or moves) the Bonus Cake using the Passenger placement rule.
 * Rejects with cake_not_allowed unless today's Bonus is cake_dry.
 */
export function tryPlaceCake(
  design: RaftDesign,
  cell: Cell,
  cfg: RulesConfig
): PlaceResult {
  if (cfg.bonus !== 'cake_dry') return { rejected: 'cake_not_allowed' };
  const rejection = standRejection(design, cell, { cake: true });
  if (rejection !== null) return { rejected: rejection };
  return {
    design: rebuild(design, [...design.parts], [...design.passengers], cell),
  };
}

/**
 * Handles a tap on an occupied cell (Req 1.3, 3.4):
 * - a Passenger in the cell returns to the dock (it is dropped from
 *   `passengers`);
 * - otherwise the Cake in the cell is removed;
 * - otherwise the Part in the cell is removed, then every Sail that lost its
 *   Plank or Sail support is removed (repeating upward), then every Passenger
 *   and the Cake without a Plank directly beneath return to the dock.
 * Tapping an empty cell returns an unchanged copy. Connectivity is not
 * repaired; Launch reports `disconnected` instead.
 */
export function removeAt(design: RaftDesign, cell: Cell): RaftDesign {
  if (design.passengers.some((p) => sameCell(p, cell))) {
    return rebuild(
      design,
      [...design.parts],
      design.passengers.filter((p) => !sameCell(p, cell)),
      design.cake
    );
  }
  if (design.cake !== undefined && sameCell(design.cake, cell)) {
    return rebuild(
      design,
      [...design.parts],
      [...design.passengers],
      undefined
    );
  }
  if (!design.parts.some((p) => sameCell(p, cell))) {
    return rebuild(
      design,
      [...design.parts],
      [...design.passengers],
      design.cake
    );
  }

  let parts = design.parts.filter((p) => !sameCell(p, cell));
  for (;;) {
    const partAt = partMap(parts);
    const kept = parts.filter(
      (p) => p.type !== 'sail' || sailSupported(partAt, p)
    );
    if (kept.length === parts.length) break;
    parts = kept;
  }
  const partAt = partMap(parts);
  const passengers = design.passengers.filter((p) => standSupported(partAt, p));
  const cake =
    design.cake !== undefined && standSupported(partAt, design.cake)
      ? design.cake
      : undefined;
  return rebuild(design, parts, passengers, cake);
}
