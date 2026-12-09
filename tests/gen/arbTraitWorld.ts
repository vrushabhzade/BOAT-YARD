// fast-check generators for Trait properties (Properties 8, 9 and the cat
// case of 3). Random designs from arbDesign usually end within a few dozen
// Ticks and rarely give a duck a free Plank-supported neighbour, so Traits
// would hardly ever act. These generators add:
// - lively worlds: arbWorld with duck/cat-heavy rosters, real waves, short
//   wander intervals and a river longer than the Grid;
// - deck scenarios: a wide, stable raft whose Passengers stand on one deck
//   row with gaps between them, so ducks can wander and cats on the edge
//   columns or on row 1 get sprayed for hundreds of Ticks.

import * as fc from 'fast-check';
import { partCost } from '../../src/shared/rules/score';
import { GRID_COLS } from '../../src/shared/sim/constants';
import type {
  PartType,
  PassengerKind,
  PlacedPart,
  PlacedPassenger,
  RaftDesign,
  ResolvedWorld,
  RosterEntry,
} from '../../src/shared/sim/types';
import { arbWorld, withDesign, type Scenario } from './arbWorld';

const TRAIT_KINDS: readonly PassengerKind[] = ['duck', 'duck', 'cat', 'cat', 'bunny'];

/** arbWorld with Trait-heavy rosters, waves of 0.15-0.4 cells, wander intervals 10-60 and a tilt limit of at least 0.8 rad. */
export function arbLivelyWorld(): fc.Arbitrary<ResolvedWorld> {
  return fc
    .tuple(
      arbWorld({
        kinds: TRAIT_KINDS,
        tickLimit: { min: 200, max: 400 },
        riverLength: { min: GRID_COLS + 1, max: GRID_COLS + 6 },
      }),
      fc.integer({ min: 10, max: 60 }),
      fc.record({
        amp: fc.integer({ min: 150_000, max: 400_000 }),
        k: fc.integer({ min: 0, max: 40 }),
        w: fc.integer({ min: 10, max: 80 }),
      }),
      fc.integer({ min: 800_000, max: 1_500_000 }),
    )
    .map(([world, wanderInterval, waves, tiltLimit]) => ({
      ...world,
      level: { ...world.level, wanderInterval, waves, tiltLimit },
    }));
}

type DeckShape = {
  lo: number;
  width: number;
  tall: boolean;
  base: PartType[];
  slots: number[];
  kinds: PassengerKind[];
};

function deckDesign(s: DeckShape): { design: RaftDesign; roster: RosterEntry[] } {
  const cols = Array.from({ length: s.width }, (_, i) => s.lo + i);
  const parts: PlacedPart[] = cols.map((col, i) => ({
    type: s.base[i] ?? 'barrel',
    col,
    row: 0,
  }));
  if (s.tall) {
    for (const col of cols) parts.push({ type: 'plank', col, row: 1 });
  }
  // Standing cells: row 2 over the upper deck, or row 1 over row-0 Planks.
  const standRow = s.tall ? 2 : 1;
  const standCols = s.tall
    ? cols
    : cols.filter((col) => parts.some((p) => p.col === col && p.row === 0 && p.type === 'plank'));
  const used = new Set<number>();
  const passengers: PlacedPassenger[] = [];
  const roster: RosterEntry[] = [];
  s.kinds.forEach((kind, i) => {
    if (standCols.length === 0) return;
    const col = standCols[(s.slots[i] ?? 0) % standCols.length];
    if (col === undefined || used.has(col)) return;
    used.add(col);
    const id = `${kind}${i}`;
    passengers.push({ id, col, row: standRow });
    roster.push({ id, kind });
  });
  return { design: { v: 1, parts, passengers }, roster };
}

/** Wide, stable rafts with Trait Passengers spread over one deck row, in lively worlds. */
export function arbDeckScenario(): fc.Arbitrary<Scenario> {
  const shape: fc.Arbitrary<DeckShape> = fc
    .integer({ min: 4, max: GRID_COLS })
    .chain((width) =>
      fc.record({
        lo: fc.integer({ min: 0, max: GRID_COLS - width }),
        width: fc.constant(width),
        tall: fc.boolean(),
        base: fc.array(fc.constantFrom<PartType>('barrel', 'barrel', 'plank'), {
          minLength: width,
          maxLength: width,
        }),
        slots: fc.array(fc.nat({ max: GRID_COLS - 1 }), { minLength: 4, maxLength: 4 }),
        kinds: fc.array(fc.constantFrom(...TRAIT_KINDS), { minLength: 1, maxLength: 4 }),
      }),
    );
  return fc
    .tuple(arbLivelyWorld(), shape)
    .map(([base, s]) => ({ base, ...deckDesign(s) }))
    .filter(({ design }) => design.passengers.length > 0)
    .map(({ base, design, roster }): Scenario => {
      const budget = Math.max(base.budget, partCost(design));
      return {
        design,
        world: {
          ...base,
          level: { ...base.level, roster },
          budget,
          config: { ...base.config, budget },
        },
      };
    });
}

/** Half random designs in lively worlds, half deck scenarios. */
export function arbTraitScenario(): fc.Arbitrary<Scenario> {
  return fc.oneof(withDesign(arbLivelyWorld()), arbDeckScenario());
}
