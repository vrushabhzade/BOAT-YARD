// fast-check generators for schema-valid Level JSON and structurally valid
// Raft_Designs (design: Testing Strategy, Property 16).
//
// "Structurally valid" means the value passes the zod schemas in
// src/shared/api.ts and src/shared/levels/schema.ts. It does not mean the
// design obeys the game rules (bounds, connectivity, Budget, roster) or that
// the Level is winnable: those are checked by validateDesign and the
// Level_Checker.

import * as fc from 'fast-check';
import { bonusTypeSchema, partTypeSchema, twistSchema } from '../../src/shared/api';
import { PASSENGER_KINDS } from '../../src/shared/sim/constants';
import type {
  BonusType,
  Cell,
  Level,
  LogSpawn,
  PlacedPart,
  PlacedPassenger,
  RaftDesign,
  RapidsSegment,
  ReferenceSolutions,
  RosterEntry,
  WindGust,
} from '../../src/shared/sim/types';

/** Matches the size limits in raftDesignSchema. */
const MAX_ITEMS = 32;
const MAX_ID_LENGTH = 32;
const MAX_RAW_NAME_LENGTH = 100;

/** π/2 in µrad, the schema's upper bound for tiltLimit. */
const MAX_TILT_LIMIT = 1_570_796;

/**
 * fc.record may build null-prototype objects. Parsed JSON and zod output are
 * plain objects, so records that end up in a generated value must be plain
 * for toStrictEqual to compare them equal.
 */
const PLAIN = { noNullPrototype: true };

/** Any integer the schema accepts where it has no range (32-bit keeps sums safe). */
const anyInt = fc.integer();
const nonNegInt = fc.integer({ min: 0, max: 1_000_000_000 });
const positiveInt = fc.integer({ min: 1, max: 1_000_000_000 });

/**
 * Strings measured in UTF-16 code units, as zod's min/max length checks them.
 * The default fast-check unit generates one code unit per character.
 */
function arbText(minLength: number, maxLength: number): fc.Arbitrary<string> {
  return fc.string({ minLength, maxLength });
}

/** Grid-agnostic cell: any integers, because the schema checks only the type. */
export function arbAnyCell(): fc.Arbitrary<Cell> {
  return fc.record({ col: anyInt, row: anyInt }, PLAIN);
}

/**
 * Raft_Designs that pass raftDesignSchema, including designs that break game
 * rules (off-grid cells, unknown or duplicate ids, empty part lists). The
 * optional `cake` and `name` fields are present in some samples and absent
 * (not undefined) in others.
 */
export function arbStructuralDesign(): fc.Arbitrary<RaftDesign> {
  const part: fc.Arbitrary<PlacedPart> = fc.record(
    {
      type: fc.constantFrom(...partTypeSchema.options),
      col: anyInt,
      row: anyInt,
    },
    PLAIN
  );
  const passenger: fc.Arbitrary<PlacedPassenger> = fc.record(
    { id: arbText(1, MAX_ID_LENGTH), col: anyInt, row: anyInt },
    PLAIN
  );
  return fc
    .record({
      parts: fc.array(part, { maxLength: MAX_ITEMS }),
      passengers: fc.array(passenger, { maxLength: MAX_ITEMS }),
      cake: fc.option(arbAnyCell(), { nil: undefined }),
      name: fc.option(arbText(0, MAX_RAW_NAME_LENGTH), { nil: undefined }),
    })
    .map(({ parts, passengers, cake, name }) => {
      const design: RaftDesign = { v: 1, parts, passengers };
      if (cake !== undefined) design.cake = cake;
      if (name !== undefined) design.name = name;
      return design;
    });
}

const arbGust: fc.Arbitrary<WindGust> = fc
  .record({ from: nonNegInt, length: positiveInt, strength: anyInt }, PLAIN)
  .map(({ from, length, strength }) => ({ from, to: from + length, strength }));

const arbSegment: fc.Arbitrary<RapidsSegment> = fc
  .record({
    x0: nonNegInt,
    length: positiveInt,
    ampMul: nonNegInt,
    currentAdd: anyInt,
  })
  .map(({ x0, length, ampMul, currentAdd }) => ({
    x0,
    x1: x0 + length,
    ampMul,
    currentAdd,
  }));

const arbLog: fc.Arbitrary<LogSpawn> = fc.record(
  { spawnTick: nonNegInt, x: nonNegInt },
  PLAIN
);

const arbRoster: fc.Arbitrary<RosterEntry[]> = fc.uniqueArray(
  fc.record(
    {
      id: arbText(1, MAX_ID_LENGTH),
      kind: fc.constantFrom(...PASSENGER_KINDS),
    },
    PLAIN
  ),
  { minLength: 1, maxLength: 6, selector: (entry) => entry.id }
);

const arbBonuses: fc.Arbitrary<BonusType[]> = fc.array(
  fc.constantFrom(...bonusTypeSchema.options),
  { minLength: 1, maxLength: 3 }
);

const arbReferenceSolutions: fc.Arbitrary<ReferenceSolutions> = fc
  .record({
    default: arbStructuralDesign(),
    overrides: fc.array(fc.option(arbStructuralDesign(), { nil: undefined }), {
      minLength: twistSchema.options.length,
      maxLength: twistSchema.options.length,
    }),
  })
  .map(({ default: base, overrides }) => {
    const refs: ReferenceSolutions = { default: base };
    twistSchema.options.forEach((twist, i) => {
      const override = overrides[i];
      if (override !== undefined) refs[twist] = override;
    });
    return refs;
  });

/**
 * Levels that pass levelSchema: integer fields within their ranges, unique
 * roster ids, gusts with `to > from`, rapids with `x1 > x0`,
 * `lowBudget <= budget`, `speedyTicks` whenever the `speedy` Bonus is offered
 * (and sometimes otherwise), and optional per-twist Reference_Solution
 * overrides.
 */
export function arbLevel(): fc.Arbitrary<Level> {
  return fc
    .record({
      id: fc.integer({ min: 1, max: 7 }),
      title: arbText(1, 60),
      difficulty: positiveInt,
      riverLength: positiveInt,
      tickLimit: positiveInt,
      tiltLimit: fc.integer({ min: 1, max: MAX_TILT_LIMIT }),
      budgets: fc.tuple(nonNegInt, nonNegInt),
      baseWind: anyInt,
      current: anyInt,
      waves: fc.record({ amp: nonNegInt, k: anyInt, w: anyInt }, PLAIN),
      roster: arbRoster,
      wanderInterval: positiveInt,
      gusts: fc.array(arbGust, { maxLength: 4 }),
      segments: fc.array(arbSegment, { maxLength: 4 }),
      logs: fc.array(arbLog, { maxLength: 4 }),
      bonuses: arbBonuses,
      speedyTicks: fc.option(positiveInt, { nil: undefined }),
      fallbackSpeedyTicks: positiveInt,
      referenceSolutions: arbReferenceSolutions,
    })
    .map((r) => {
      const level: Level = {
        id: r.id,
        title: r.title,
        difficulty: r.difficulty,
        riverLength: r.riverLength,
        tickLimit: r.tickLimit,
        tiltLimit: r.tiltLimit,
        budget: Math.max(...r.budgets),
        lowBudget: Math.min(...r.budgets),
        baseWind: r.baseWind,
        current: r.current,
        waves: r.waves,
        roster: r.roster,
        wanderInterval: r.wanderInterval,
        twists: {
          wind: { gusts: r.gusts },
          rapids: { segments: r.segments },
          logs: { logs: r.logs },
        },
        bonuses: r.bonuses,
        referenceSolutions: r.referenceSolutions,
      };
      const speedyTicks =
        r.speedyTicks ??
        (r.bonuses.includes('speedy') ? r.fallbackSpeedyTicks : undefined);
      if (speedyTicks !== undefined) level.speedyTicks = speedyTicks;
      return level;
    });
}
