// fast-check generators for ResolvedWorlds (design: Testing Strategy,
// "arbCalmWorld produces a ResolvedWorld with zero waves, wind, current and
// logs").
//
// Worlds are small on purpose: short rivers and tickLimit 60–400 keep each
// Voyage cheap enough for 100+ property runs. Every force and amplitude stays
// well below the 1e6 bound assumed by the overflow notes in constants.ts.

import * as fc from 'fast-check';
import { PASSENGER_KINDS } from '../../src/shared/sim/constants';
import { resolveWorld } from '../../src/shared/sim/world';
import type {
  BonusType,
  Level,
  LevelId,
  LogSpawn,
  PassengerKind,
  PuzzleConfig,
  RaftDesign,
  RapidsSegment,
  ResolvedWorld,
  RosterEntry,
  Twist,
  WindGust,
} from '../../src/shared/sim/types';
import { arbDesign } from './arbitraries';

const TWISTS: readonly Twist[] = ['wind', 'rapids', 'logs', 'low_budget'];
const BONUSES: readonly BonusType[] = ['cake_dry', 'full_house', 'speedy'];
const LEVEL_IDS: readonly LevelId[] = [1, 2, 3, 4, 5, 6, 7];

export type WorldOptions = {
  /** Passenger kinds the roster may contain (default: every kind). */
  kinds?: readonly PassengerKind[];
  tickLimit?: { min: number; max: number };
  riverLength?: { min: number; max: number };
  /** Range for both the Budget and the low Budget (default 3–200; min must be ≥ 3). */
  budget?: { min: number; max: number };
};

/** 1–6 roster entries with unique ids such as `elephant2`. */
export function arbRoster(
  kinds: readonly PassengerKind[] = PASSENGER_KINDS,
): fc.Arbitrary<RosterEntry[]> {
  return fc
    .array(fc.constantFrom(...kinds), { minLength: 1, maxLength: 6 })
    .map((list) => list.map((kind, i) => ({ id: `${kind}${i}`, kind })));
}

const arbGusts = (tickLimit: number): fc.Arbitrary<WindGust[]> =>
  fc.array(
    fc
      .record({
        from: fc.integer({ min: 0, max: tickLimit }),
        length: fc.integer({ min: 1, max: 200 }),
        strength: fc.integer({ min: -5000, max: 5000 }),
      })
      .map(({ from, length, strength }) => ({ from, to: from + length, strength })),
    { maxLength: 4 },
  );

const arbSegments = (riverLength: number): fc.Arbitrary<RapidsSegment[]> =>
  fc.array(
    fc
      .record({
        x0: fc.integer({ min: 0, max: riverLength }),
        length: fc.integer({ min: 1, max: 6 }),
        ampMul: fc.integer({ min: 1, max: 3 }),
        currentAdd: fc.integer({ min: -2000, max: 4000 }),
      })
      .map(({ x0, length, ampMul, currentAdd }) => ({
        x0,
        x1: x0 + length,
        ampMul,
        currentAdd,
      })),
    { maxLength: 3 },
  );

const arbLogs = (tickLimit: number, riverLength: number): fc.Arbitrary<LogSpawn[]> =>
  fc.array(
    fc.record({
      spawnTick: fc.integer({ min: 0, max: tickLimit }),
      x: fc.integer({ min: 0, max: riverLength }),
    }),
    { maxLength: 3 },
  );

type TwistLists = {
  gusts: WindGust[];
  segments: RapidsSegment[];
  logs: LogSpawn[];
};

type Env = {
  baseWind: number;
  current: number;
  waves: Level['waves'];
};

function buildWorld(
  r: {
    levelId: LevelId;
    tickLimit: number;
    riverLength: number;
    tiltLimit: number;
    budgets: [number, number];
    roster: RosterEntry[];
    wanderInterval: number;
    twist: Twist;
    bonus: BonusType;
    gusts: WindGust[];
    segments: RapidsSegment[];
    logs: LogSpawn[];
  },
  env: Env,
): ResolvedWorld {
  const [a, b] = r.budgets;
  const level: Level = {
    id: r.levelId,
    title: 'Generated',
    difficulty: r.levelId,
    riverLength: r.riverLength,
    tickLimit: r.tickLimit,
    tiltLimit: r.tiltLimit,
    budget: Math.max(a, b),
    lowBudget: Math.min(a, b),
    baseWind: env.baseWind,
    current: env.current,
    waves: env.waves,
    roster: r.roster,
    wanderInterval: r.wanderInterval,
    twists: {
      wind: { gusts: r.gusts },
      rapids: { segments: r.segments },
      logs: { logs: r.logs },
    },
    bonuses: [r.bonus],
    referenceSolutions: { default: { v: 1, parts: [], passengers: [] } },
  };
  const cfg: PuzzleConfig = {
    v: 1,
    puzzleDay: '2026-01-05',
    levelId: r.levelId,
    levelHash: 'generated',
    twist: r.twist,
    bonus: r.bonus,
    budget: r.twist === 'low_budget' ? level.lowBudget : level.budget,
  };
  return resolveWorld(level, cfg);
}

function arbShape(
  opts: WorldOptions,
  twistLists: boolean,
): fc.Arbitrary<Parameters<typeof buildWorld>[0]> {
  const tick = opts.tickLimit ?? { min: 60, max: 400 };
  const river = opts.riverLength ?? { min: 1, max: 10 };
  const budget = opts.budget ?? { min: 3, max: 200 };
  return fc
    .record({
      levelId: fc.constantFrom(...LEVEL_IDS),
      tickLimit: fc.integer(tick),
      riverLength: fc.integer(river),
      tiltLimit: fc.integer({ min: 100_000, max: 1_500_000 }),
      // Both budgets cover at least one Plank, so arbDesign always applies.
      budgets: fc.tuple(fc.integer(budget), fc.integer(budget)),
      roster: arbRoster(opts.kinds),
      wanderInterval: fc.integer({ min: 1, max: 120 }),
      twist: fc.constantFrom(...TWISTS),
      bonus: fc.constantFrom(...BONUSES),
    })
    .chain((r) =>
      (twistLists
        ? fc.record({
            gusts: arbGusts(r.tickLimit),
            segments: arbSegments(r.riverLength),
            logs: arbLogs(r.tickLimit, r.riverLength),
          })
        : fc.constant<TwistLists>({ gusts: [], segments: [], logs: [] })
      ).map((lists) => ({ ...r, ...lists })),
    );
}

/**
 * Worlds with varied waves, base wind, current, gusts, rapids and logs, under
 * any Daily_Twist and Bonus. Logs spawn and push the raft only when the
 * twist is `logs` (resolveWorld empties the list otherwise).
 */
export function arbWorld(opts: WorldOptions = {}): fc.Arbitrary<ResolvedWorld> {
  const env: fc.Arbitrary<Env> = fc.record({
    baseWind: fc.integer({ min: -3000, max: 3000 }),
    current: fc.integer({ min: -1000, max: 5000 }),
    waves: fc.record({
      amp: fc.integer({ min: 0, max: 400_000 }),
      k: fc.integer({ min: 0, max: 400 }),
      w: fc.integer({ min: 0, max: 80 }),
    }),
  });
  return fc
    .tuple(arbShape(opts, true), env)
    .map(([shape, e]) => buildWorld(shape, e));
}

/** Worlds with zero waves, wind and current and empty twist lists. */
export function arbCalmWorld(opts: WorldOptions = {}): fc.Arbitrary<ResolvedWorld> {
  return arbShape(opts, false).map((shape) =>
    buildWorld(shape, {
      baseWind: 0,
      current: 0,
      waves: { amp: 0, k: 0, w: 0 },
    }),
  );
}

export type Scenario = { world: ResolvedWorld; design: RaftDesign };

/** A world paired with a valid design for that world's roster, Budget and Bonus. */
export function withDesign(
  worlds: fc.Arbitrary<ResolvedWorld>,
): fc.Arbitrary<Scenario> {
  return worlds.chain((world) =>
    arbDesign(world.level, { budget: world.budget, bonus: world.config.bonus }).map(
      (design) => ({ world, design }),
    ),
  );
}
