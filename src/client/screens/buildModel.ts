import {
  removeAt,
  tryPlaceCake,
  tryPlacePart,
  tryPlacePassenger,
} from '../../shared/rules/placement';
import { moneySaved, partCost } from '../../shared/rules/score';
import { validateDesign, type RuleCode } from '../../shared/rules/validate';
import type {
  Cell,
  Level,
  PartType,
  PassengerKind,
  PuzzleConfig,
  RaftDesign,
  RosterEntry,
} from '../../shared/sim/types';
import { ruleHint, SELECT_FIRST_HINT, type HintParams } from '../hints';
import { restorableName } from '../names';

// Pure Build-screen logic, kept out of the React component so it can be
// tested without a DOM (component tests come in task 2.6).

export type Selection =
  | { kind: 'part'; type: PartType }
  | { kind: 'passenger'; id: string }
  | { kind: 'cake' };

export type TapResult = {
  design: RaftDesign;
  /** Hint for a rejected tap, or null when the tap changed the design. */
  hint: string | null;
  /** The rule that rejected the tap, when any. */
  rejected: RuleCode | null;
};

export function emptyDesign(): RaftDesign {
  return { v: 1, parts: [], passengers: [] };
}

function sameCell(a: Cell, b: Cell): boolean {
  return a.col === b.col && a.row === b.row;
}

export type CellContent =
  | { kind: 'empty' }
  | { kind: 'part'; type: PartType }
  | { kind: 'passenger'; id: string }
  | { kind: 'cake' };

export function contentAt(design: RaftDesign, cell: Cell): CellContent {
  const passenger = design.passengers.find((p) => sameCell(p, cell));
  if (passenger) return { kind: 'passenger', id: passenger.id };
  if (design.cake !== undefined && sameCell(design.cake, cell)) {
    return { kind: 'cake' };
  }
  const part = design.parts.find((p) => sameCell(p, cell));
  if (part) return { kind: 'part', type: part.type };
  return { kind: 'empty' };
}

/**
 * Handles a tap on a Grid cell. An occupied cell is cleared with removeAt
 * (Req 1.3, 3.4). An empty cell receives the selected item (Req 1.2, 3.2);
 * a rejection returns the design unchanged with a Hint (Req 1.5, 1.8, 3.3).
 */
export function tapCell(
  design: RaftDesign,
  cell: Cell,
  selection: Selection | null,
  config: PuzzleConfig,
  level: Level
): TapResult {
  if (contentAt(design, cell).kind !== 'empty') {
    return { design: removeAt(design, cell), hint: null, rejected: null };
  }
  if (selection === null) {
    return { design, hint: SELECT_FIRST_HINT, rejected: null };
  }
  const result =
    selection.kind === 'part'
      ? tryPlacePart(design, cell, selection.type, config)
      : selection.kind === 'passenger'
        ? tryPlacePassenger(design, cell, selection.id, level)
        : tryPlaceCake(design, cell, config);
  if ('design' in result) {
    return { design: result.design, hint: null, rejected: null };
  }
  const params: HintParams =
    result.excess !== undefined
      ? { excess: result.excess }
      : { subject: selection.kind === 'cake' ? 'cake' : 'passenger' };
  return {
    design,
    hint: ruleHint(result.rejected, params),
    rejected: result.rejected,
  };
}

/** Roster entries still at the start dock, in roster order. */
export function dockedPassengers(
  design: RaftDesign,
  level: Level
): RosterEntry[] {
  const aboard = new Set(design.passengers.map((p) => p.id));
  return level.roster.filter((entry) => !aboard.has(entry.id));
}

/**
 * Selection after a tap. A Passenger or the Cake that just boarded is no
 * longer at the dock, so the next docked Passenger is selected, or the last
 * Part type when the dock is empty.
 */
export function nextSelection(
  selection: Selection | null,
  design: RaftDesign,
  level: Level,
  lastPart: PartType
): Selection | null {
  if (selection === null || selection.kind === 'part') return selection;
  const boarded =
    selection.kind === 'cake'
      ? design.cake !== undefined
      : design.passengers.some((p) => p.id === selection.id);
  if (!boarded) return selection;
  const next = dockedPassengers(design, level)[0];
  return next
    ? { kind: 'passenger', id: next.id }
    : { kind: 'part', type: lastPart };
}

export type LaunchStatus =
  { ok: true } | { ok: false; code: RuleCode; reason: string; cells: Cell[] };

/** Launch is enabled only for a design that passes validateDesign (Req 1.7, 1.9, 3.5). */
export function launchStatus(
  design: RaftDesign,
  config: PuzzleConfig,
  level: Level
): LaunchStatus {
  const result = validateDesign(design, config, level);
  if (result.ok) return { ok: true };
  return {
    ok: false,
    code: result.code,
    reason: ruleHint(result.code),
    cells: result.cells ?? [],
  };
}

export type BudgetView = { cost: number; budget: number; remaining: number };

/** Running cost and remaining Budget (Req 1.4). */
export function budgetView(
  design: RaftDesign,
  config: PuzzleConfig
): BudgetView {
  return {
    cost: partCost(design),
    budget: config.budget,
    remaining: moneySaved(design, config.budget),
  };
}

/**
 * Rule codes a restored design cannot carry: they come from stale or
 * tampered storage, and the Build screen gives no way to fix them.
 */
const UNRESTORABLE: readonly RuleCode[] = [
  'grid_bounds',
  'unknown_part',
  'duplicate_cell',
  'unknown_passenger',
  'duplicate_passenger',
  'cake_not_allowed',
];

/** The design to start the Build screen with: the saved one when usable, else empty (Req 19.2). */
export function restorableDesign(
  saved: RaftDesign | null,
  config: PuzzleConfig,
  level: Level
): RaftDesign {
  if (saved === null) return emptyDesign();
  const result = validateDesign(saved, config, level);
  if (!result.ok && UNRESTORABLE.includes(result.code)) return emptyDesign();
  // A stale or edited name the Name_Filter now rejects is dropped (Req 16.5).
  return restorableName(saved);
}

export const KIND_NAMES: Readonly<Record<PassengerKind, string>> = Object.freeze({
  bunny: 'Bunny',
  frog: 'Frog',
  duck: 'Duck',
  cat: 'Cat',
  elephant: 'Elephant',
});

export const KIND_ICONS: Readonly<Record<PassengerKind, string>> =
  Object.freeze({
    bunny: '🐰',
    frog: '🐸',
    duck: '🦆',
    cat: '🐱',
    elephant: '🐘',
  });

export const PART_NAMES: Readonly<Record<PartType, string>> = Object.freeze({
  plank: 'Plank',
  barrel: 'Barrel',
  sail: 'Sail',
});

/** Display name of a roster Passenger, numbered when the roster has several of a kind. */
export function passengerName(id: string, level: Level): string {
  const entry = level.roster.find((r) => r.id === id);
  if (!entry) return id;
  const sameKind = level.roster.filter((r) => r.kind === entry.kind);
  const name = KIND_NAMES[entry.kind];
  if (sameKind.length < 2) return name;
  return `${name} ${sameKind.indexOf(entry) + 1}`;
}

/** Accessible name of a Grid cell button, rows and columns counted from 1. */
export function cellLabel(
  design: RaftDesign,
  cell: Cell,
  level: Level
): string {
  const content = contentAt(design, cell);
  const where = `Row ${cell.row + 1}, column ${cell.col + 1}`;
  switch (content.kind) {
    case 'empty':
      return `${where}: empty`;
    case 'part':
      return `${where}: ${content.type}`;
    case 'passenger':
      return `${where}: ${passengerName(content.id, level)}`;
    case 'cake':
      return `${where}: cake`;
  }
}
