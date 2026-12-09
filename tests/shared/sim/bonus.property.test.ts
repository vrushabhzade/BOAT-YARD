// Feature: boat-yard, Property 10: Bonus consistency
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { partCost } from '../../../src/shared/rules/score';
import { validateDesign } from '../../../src/shared/rules/validate';
import { CAKE_WET_LIMIT, GRID_COLS } from '../../../src/shared/sim/constants';
import { simulate } from '../../../src/shared/sim/simulate';
import type {
  BonusType,
  Cell,
  Frame,
  Level,
  PlacedPart,
  RaftDesign,
  ResolvedWorld,
  RosterEntry,
  RunResult,
} from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { arbWorld, withDesign, type Scenario } from '../../gen/arbWorld';
import { calmConfig, calmLevel } from '../../fixtures/calmLevel';

// Property 10 (cake_dry half, Req 7.8): with the cake_dry Bonus,
// bonusAchieved is true exactly when the Voyage succeeds, a Cake was placed
// and the Cake's wetness stayed strictly below CAKE_WET_LIMIT in every
// frame. The Score half of Property 10 (Req 7.9) is covered in task 1.11.
//
// Scenario sources:
// - cake voyages: wide, stable deck rafts (Barrels under Planks, like the
//   calm fixture) carried to the Far_Dock by a current, with or without a
//   Cake on the deck row. The Cake sits on an edge column of the raft (col 0
//   or col 7 when the raft spans it, so it is spray-exposed) or in the
//   sheltered middle. Waves range from calm to a 0.4-cell swell, so some
//   runs keep the Cake dry and some soak it past the limit;
// - random designs from arbDesign in arbWorld with the Bonus forced to
//   cake_dry (arbDesign places a Cake in about half of them);
// - random designs under the other Bonuses, which never carry a Cake.

const RUNS = { numRuns: 150 };

function framesOf(result: RunResult): Frame[] {
  if (!result.frames) throw new Error('frames were not recorded');
  return result.frames;
}

/** Checks the design is valid for the world, then simulates with frames. */
function voyage({ world, design }: Scenario): RunResult {
  expect(validateDesign(design, world.config, world.level)).toEqual({ ok: true });
  return simulate(design, world, { frames: true });
}

/** The expected cake_dry outcome, computed from the frames. */
function expectedCakeDry(design: RaftDesign, result: RunResult): boolean {
  return (
    result.outcome === 'success' &&
    design.cake !== undefined &&
    framesOf(result).every((f) => f.cakeWetness < CAKE_WET_LIMIT)
  );
}

function expectMonotonicWetness(frames: readonly Frame[]): void {
  let previous = 0;
  for (const frame of frames) {
    expect(frame.cakeWetness).toBeGreaterThanOrEqual(previous);
    previous = frame.cakeWetness;
  }
}

// ------------------------------------------------------------ generators

type DeckShape = {
  lo: number;
  width: number;
  /** Index into the deck columns for the Cake, or null for no Cake. */
  cakeIndex: number | null;
  current: number;
  waves: Level['waves'];
};

const roster: RosterEntry[] = [
  { id: 'b1', kind: 'bunny' },
  { id: 'b2', kind: 'bunny' },
];

function deckScenario(s: DeckShape): Scenario {
  const cols = Array.from({ length: s.width }, (_, i) => s.lo + i);
  const parts: PlacedPart[] = [
    ...cols.map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
    ...cols.map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
  ];
  const first = cols[1] ?? s.lo;
  const second = cols[s.width - 2] ?? s.lo;
  const design: RaftDesign = {
    v: 1,
    parts,
    passengers: [
      { id: 'b1', col: first, row: 2 },
      { id: 'b2', col: second, row: 2 },
    ],
  };
  const cakeCol = s.cakeIndex === null ? undefined : cols[s.cakeIndex];
  if (cakeCol !== undefined) {
    const cake: Cell = { col: cakeCol, row: 2 };
    design.cake = cake;
  }
  const budget = Math.max(calmLevel.budget, partCost(design));
  const level: Level = {
    ...calmLevel,
    roster,
    current: s.current,
    waves: s.waves,
    tiltLimit: 800_000,
    budget,
    bonuses: ['cake_dry'],
  };
  const world = resolveWorld(level, {
    ...calmConfig,
    twist: 'logs',
    bonus: 'cake_dry',
    budget,
  });
  return { world, design };
}

/** Deck rafts of width 6-8 with two bunnies and an optional Cake, in calm to wavy water. */
const arbCakeVoyage: fc.Arbitrary<Scenario> = fc
  .integer({ min: 6, max: GRID_COLS })
  .chain((width) =>
    fc.record({
      lo: fc.integer({ min: 0, max: GRID_COLS - width }),
      width: fc.constant(width),
      // Bunnies stand on deck indices 1 and width − 2; the Cake takes an edge
      // index (exposed when the raft reaches col 0 or col 7) or a middle one.
      cakeIndex: fc.oneof(
        fc.constant(null),
        fc.constantFrom(0, width - 1),
        fc.integer({ min: 2, max: width - 3 }),
      ),
      current: fc.integer({ min: 1500, max: 3000 }),
      waves: fc.record({
        amp: fc.oneof(fc.constant(0), fc.integer({ min: 30_000, max: 400_000 })),
        k: fc.integer({ min: 0, max: 10 }),
        w: fc.integer({ min: 10, max: 60 }),
      }),
    }),
  )
  .map(deckScenario);

function withBonus(world: ResolvedWorld, bonus: BonusType): ResolvedWorld {
  return {
    ...world,
    level: { ...world.level, bonuses: [bonus] },
    config: { ...world.config, bonus },
  };
}

/** Random designs in varied worlds with the cake_dry Bonus. */
const arbRandomCakeDry: fc.Arbitrary<Scenario> = withDesign(
  arbWorld().map((world) => withBonus(world, 'cake_dry')),
);

/** Random designs in varied worlds under the other Bonuses. */
const arbOtherBonus: fc.Arbitrary<Scenario> = withDesign(
  arbWorld().filter((world) => world.config.bonus !== 'cake_dry'),
);

// ----------------------------------------------------------------- tests

describe('Property 10: Bonus consistency (cake_dry)', () => {
  it('cake voyages: bonusAchieved ⇔ success ∧ Cake placed ∧ every frame below the limit', () => {
    const coverage = { achieved: 0, soaked: 0, noCake: 0, failed: 0 };
    fc.assert(
      fc.property(arbCakeVoyage, (scenario) => {
        const result = voyage(scenario);
        const frames = framesOf(result);
        expectMonotonicWetness(frames);
        expect(result.bonusAchieved).toBe(expectedCakeDry(scenario.design, result));
        if (result.bonusAchieved) {
          expect(result.outcome).toBe('success');
          expect(scenario.design.cake).toBeDefined();
          expect(frames.every((f) => f.cakeWetness < CAKE_WET_LIMIT)).toBe(true);
        }
        if (result.outcome === 'failure') {
          expect(result.bonusAchieved).toBe(false);
          coverage.failed += 1;
        } else if (scenario.design.cake === undefined) {
          coverage.noCake += 1;
        } else if (result.bonusAchieved) {
          coverage.achieved += 1;
        } else {
          coverage.soaked += 1;
        }
      }),
      RUNS,
    );
    // Both sides of the Bonus must actually happen.
    expect(coverage.achieved).toBeGreaterThan(0);
    expect(coverage.soaked).toBeGreaterThan(0);
    expect(coverage.noCake).toBeGreaterThan(0);
  });

  it('random designs: bonusAchieved ⇔ success ∧ Cake placed ∧ every frame below the limit', () => {
    fc.assert(
      fc.property(arbRandomCakeDry, (scenario) => {
        const result = voyage(scenario);
        expectMonotonicWetness(framesOf(result));
        expect(result.bonusAchieved).toBe(expectedCakeDry(scenario.design, result));
        if (result.outcome === 'failure') expect(result.bonusAchieved).toBe(false);
      }),
      RUNS,
    );
  });

  it('other Bonuses: no Cake, no Cake wetness, and the cake_dry rule never applies', () => {
    fc.assert(
      fc.property(arbOtherBonus, (scenario) => {
        const { world, design } = scenario;
        expect(design.cake).toBeUndefined();
        const result = voyage(scenario);
        expect(framesOf(result).every((f) => f.cakeWetness === 0)).toBe(true);
        const success = result.outcome === 'success';
        const loaded = new Set(design.passengers.map((p) => p.id));
        const expected =
          world.config.bonus === 'full_house'
            ? success && world.level.roster.every((r) => loaded.has(r.id))
            : success &&
              world.level.speedyTicks !== undefined &&
              result.endTick <= world.level.speedyTicks;
        expect(result.bonusAchieved).toBe(expected);
      }),
      RUNS,
    );
  });
});
