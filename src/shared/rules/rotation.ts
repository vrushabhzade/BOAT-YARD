import { getLevel, isLevelId, levelHash } from '../levels/index';
import type {
  BonusType,
  Level,
  LevelId,
  PuzzleConfig,
  Twist,
} from '../sim/types';
import { isPuzzleDay, isoWeekNumber, weekdayIndex } from './dates';

// Daily rotation (Req 7.1, 7.5, 11.8, 11.9).
//
// - Level: by UTC weekday, Monday = Level 1 through Sunday = Level 7.
// - Daily_Twist: TWISTS[(isoWeekNumber + weekdayIndex) % 4], exactly one per day.
// - Bonus: level.bonuses[isoWeekNumber % level.bonuses.length].
// - Budget: the Level's lowBudget under Low_Budget, its budget otherwise.
//
// Every Level can receive every Daily_Twist, so `checkerCombos(level)` is the
// 4 twists crossed with that Level's bonuses. It contains every (twist, bonus)
// pair `resolvePuzzle` can produce for the Level, which is what lets the
// Level_Checker cover every config a post can ever have.

/** Daily_Twist rotation order. */
export const TWISTS: readonly Twist[] = ['wind', 'rapids', 'logs', 'low_budget'];

/** Level ids in weekday order: index 0 (Monday) is Level 1. */
const WEEKDAY_LEVELS: readonly LevelId[] = [1, 2, 3, 4, 5, 6, 7];

/** Looks up a shipped Level by id; undefined when it is not shipped. */
export type LevelLookup = (id: LevelId) => Level | undefined;

/** One (twist, bonus) combination with its effective Budget. */
export type CheckerCombo = { twist: Twist; bonus: BonusType; budget: number };

/** The effective Budget of a Level under a Daily_Twist (Req 7.5). */
export function budgetFor(level: Level, twist: Twist): number {
  return twist === 'low_budget' ? level.lowBudget : level.budget;
}

/**
 * Builds the PuzzleConfig for a Level, day, twist and bonus. Throws RangeError
 * for an invalid day, a Level id outside 1..7 or a bonus the Level does not
 * offer.
 */
export function configFor(
  level: Level,
  day: string,
  twist: Twist,
  bonus: BonusType,
): PuzzleConfig {
  if (!isPuzzleDay(day)) {
    throw new RangeError(`Invalid Puzzle_Day: ${JSON.stringify(day)}`);
  }
  const levelId = level.id;
  if (!isLevelId(levelId)) {
    throw new RangeError(`Level id must be 1..7, got ${levelId}`);
  }
  if (!level.bonuses.includes(bonus)) {
    throw new RangeError(`Level ${levelId} does not offer the ${bonus} bonus`);
  }
  return {
    v: 1,
    puzzleDay: day,
    levelId,
    levelHash: levelHash(level),
    twist,
    bonus,
    budget: budgetFor(level, twist),
  };
}

/** Every (twist, bonus) combination the rotation can assign to a Level, twist-major. */
export function checkerCombos(level: Level): CheckerCombo[] {
  return TWISTS.flatMap((twist) =>
    level.bonuses.map((bonus) => ({ twist, bonus, budget: budgetFor(level, twist) })),
  );
}

/** The Level id the rotation intends for a day (Monday = 1 … Sunday = 7). */
export function intendedLevelId(day: string): LevelId {
  const id = WEEKDAY_LEVELS[weekdayIndex(day)];
  if (id === undefined) {
    throw new RangeError(`No Level for weekday of ${day}`);
  }
  return id;
}

/**
 * Returns the intended Level, or when the lookup lacks it, the highest
 * available Level with a lower id.
 *
 * All 7 Levels ship and the Level_Checker fails unless exactly
 * level-1.json … level-7.json exist, so with the shipped Levels this always
 * returns the intended Level. The fallback is kept as a guard for injected
 * lookups (tests) and is never reached in production.
 */
function levelForDay(day: string, lookup: LevelLookup): Level {
  const intended = intendedLevelId(day);
  for (const id of WEEKDAY_LEVELS.filter((candidate) => candidate <= intended).reverse()) {
    const level = lookup(id);
    if (level === undefined) continue;
    if (level.id !== id) {
      throw new RangeError(`Level lookup for id ${id} returned Level ${level.id}`);
    }
    return level;
  }
  throw new RangeError(`No shipped Level at or below Level ${intended} for ${day}`);
}

function twistAt(index: number): Twist {
  const twist = TWISTS[index % TWISTS.length];
  if (twist === undefined) {
    throw new RangeError(`No Daily_Twist at rotation index ${index}`);
  }
  return twist;
}

/**
 * Resolves the PuzzleConfig for a Puzzle_Day. `lookup` defaults to the shipped
 * Levels; tests inject fixture Levels. Throws RangeError for an invalid day,
 * when no Level is available, or when the Level offers no bonuses.
 */
export function resolvePuzzle(day: string, lookup: LevelLookup = getLevel): PuzzleConfig {
  if (!isPuzzleDay(day)) {
    throw new RangeError(`Invalid Puzzle_Day: ${JSON.stringify(day)}`);
  }
  const level = levelForDay(day, lookup);
  const week = isoWeekNumber(day);
  const twist = twistAt(week + weekdayIndex(day));
  const bonus = level.bonuses[week % level.bonuses.length];
  if (bonus === undefined) {
    throw new RangeError(`Level ${level.id} offers no Bonus goals`);
  }
  return configFor(level, day, twist, bonus);
}
