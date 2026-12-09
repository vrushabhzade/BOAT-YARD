// Level_Checker (Req 10.1–10.7). Validates every Level file against the
// Level schema and proves each Level is winnable: the applicable
// Reference_Solution must be a valid design within Budget and must end with
// Success under every Daily_Twist × Bonus combination the Level can get.
//
// Run it with `npm run check:levels` (or as part of `npm test`, through
// tests/tools/check-levels.test.ts).
//
// Checks:
// - Per file: valid JSON, the zod Level schema (every violation with its
//   field path), the file name matches the id (level-{id}.json).
// - Per combination from `checkerCombos` (every (twist, bonus) pair
//   `resolvePuzzle` can assign): the twist override or the default
//   Reference_Solution passes validateDesign for that combination's config,
//   which includes cost ≤ that combination's Budget, and ends with Success.
//   Failures name the Level, twist, bonus and Failure_Reason.
// - Across files: the recorded difficulty increases strictly with the Level
//   id, and no id appears twice.
// - Complete set (when checking the shipped directory, or with
//   `{ complete: true }`): exactly 7 files, level-1.json … level-7.json.
//
// The golden file tests/golden/levels.json records { level, twist, bonus,
// outcome, endTick } for every combination. The checker test compares the
// current runs with it exactly, so any change to the Simulation that moves a
// reference voyage by one Tick is visible in review. See
// tests/tools/check-levels.test.ts for how to update it.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { bonusTypeSchema, twistSchema } from '../src/shared/api';
import { isLevelId } from '../src/shared/levels/index';
import { parseLevel } from '../src/shared/levels/schema';
import { checkerCombos, configFor, TWISTS } from '../src/shared/rules/rotation';
import { partCost } from '../src/shared/rules/score';
import { validateDesign } from '../src/shared/rules/validate';
import { simulate } from '../src/shared/sim/simulate';
import type {
  BonusType,
  FailureReason,
  Level,
  RaftDesign,
  Twist,
} from '../src/shared/sim/types';
import { resolveWorld } from '../src/shared/sim/world';

export const LEVELS_DIR = fileURLToPath(
  new URL('../src/shared/levels/', import.meta.url),
);

export const GOLDEN_PATH = fileURLToPath(
  new URL('../tests/golden/levels.json', import.meta.url),
);

/** Number of shipped Levels, one per weekday (Req 10.1). */
export const LEVEL_COUNT = 7;

/** Placeholder day for checker configs; the seed depends only on (Level, twist). */
const CHECK_DAY = '1970-01-01';

/** A Level file as read from disk: its file name and decoded JSON. */
export type LevelFile = { file: string; json: unknown; jsonError?: string };

export type CheckProblem = {
  file: string;
  level?: number;
  twist?: Twist;
  bonus?: BonusType;
  /** Field path for schema violations. */
  path?: string;
  message: string;
};

/** One Reference_Solution run under one (twist, bonus) combination. */
export type CheckRun = {
  file: string;
  level: number;
  twist: Twist;
  bonus: BonusType;
  /** Which Reference_Solution was used: the twist override or the default. */
  reference: Twist | 'default';
  cost: number;
  budget: number;
  outcome: 'success' | 'failure' | 'invalid';
  reason?: FailureReason;
  endTick?: number;
};

export type CheckReport = {
  ok: boolean;
  problems: CheckProblem[];
  runs: CheckRun[];
};

export type CheckOptions = {
  /**
   * Also require the complete shipped set: exactly level-1.json …
   * level-7.json. Defaults to true when checking the shipped directory and
   * false when explicit files are passed.
   */
  complete?: boolean;
};

/** Reads every `level-*.json` file in `dir`, sorted by file name. */
export function readLevelFiles(dir: string = LEVELS_DIR): LevelFile[] {
  return readdirSync(dir)
    .filter((name) => /^level-\d+\.json$/.test(name))
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), 'utf8');
      try {
        const json: unknown = JSON.parse(text);
        return { file, json };
      } catch (error) {
        return { file, json: undefined, jsonError: String(error) };
      }
    });
}

/** The design the checker runs for a twist: its override, else the default. */
export function referenceFor(
  level: Level,
  twist: Twist,
): { reference: Twist | 'default'; design: RaftDesign } {
  const override = level.referenceSolutions[twist];
  return override === undefined
    ? { reference: 'default', design: level.referenceSolutions.default }
    : { reference: twist, design: override };
}

function checkLevel(file: string, level: Level, report: CheckReport): void {
  const id = level.id;
  if (!isLevelId(id)) {
    // The schema already limits id to 1..7; kept so the type narrows.
    report.problems.push({ file, level: id, path: 'id', message: 'id must be 1..7' });
    return;
  }
  const expectedFile = `level-${id}.json`;
  if (file !== expectedFile) {
    report.problems.push({
      file,
      level: id,
      path: 'id',
      message: `Level id ${id} must be stored in ${expectedFile}`,
    });
  }
  for (const { twist, bonus, budget } of checkerCombos(level)) {
    const cfg = configFor(level, CHECK_DAY, twist, bonus);
    const { reference, design } = referenceFor(level, twist);
    const cost = partCost(design);
    const base = { file, level: id, twist, bonus, reference, cost, budget };
    const where = { file, level: id, twist, bonus };
    const label = `Level ${id}, twist ${twist}, bonus ${bonus}, ${reference} Reference_Solution`;

    const valid = validateDesign(design, cfg, level);
    if (!valid.ok) {
      const message =
        valid.code === 'over_budget'
          ? `${label}: cost ${cost} exceeds budget ${budget}`
          : `${label}: invalid design (${valid.code})`;
      report.problems.push({ ...where, message });
      report.runs.push({ ...base, outcome: 'invalid' });
      continue;
    }

    const result = simulate(design, resolveWorld(level, cfg));
    if (result.outcome === 'success') {
      report.runs.push({ ...base, outcome: 'success', endTick: result.endTick });
      continue;
    }
    const reason = result.reason ?? 'out_of_time';
    report.problems.push({
      ...where,
      message: `${label}: failed with ${reason} at Tick ${result.endTick}`,
    });
    report.runs.push({
      ...base,
      outcome: 'failure',
      reason,
      endTick: result.endTick,
    });
  }
}

/** Duplicate ids and difficulty that does not increase strictly with the id (Req 10.6). */
function checkDifficulty(
  parsed: ReadonlyArray<{ file: string; level: Level }>,
  report: CheckReport,
): void {
  const sorted = [...parsed].sort((a, b) => a.level.id - b.level.id);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev === undefined || cur === undefined) continue;
    if (cur.level.id === prev.level.id) {
      report.problems.push({
        file: cur.file,
        level: cur.level.id,
        path: 'id',
        message: `Level id ${cur.level.id} is also used by ${prev.file}`,
      });
      continue;
    }
    if (cur.level.difficulty <= prev.level.difficulty) {
      report.problems.push({
        file: cur.file,
        level: cur.level.id,
        path: 'difficulty',
        message:
          `Level ${cur.level.id} difficulty ${cur.level.difficulty} must be greater than ` +
          `Level ${prev.level.id} difficulty ${prev.level.difficulty}`,
      });
    }
  }
}

/** Exactly level-1.json … level-7.json (Req 10.1). */
function checkCompleteSet(files: readonly LevelFile[], report: CheckReport): void {
  const names = new Set(files.map((f) => f.file));
  const expected = Array.from({ length: LEVEL_COUNT }, (_, i) => `level-${i + 1}.json`);
  const missing = expected.filter((name) => !names.has(name));
  const extra = [...names].filter((name) => !expected.includes(name)).sort();
  if (missing.length > 0) {
    report.problems.push({
      file: '(levels)',
      message: `Missing Level files: ${missing.join(', ')}`,
    });
  }
  if (extra.length > 0) {
    report.problems.push({
      file: '(levels)',
      message: `Unexpected Level files: ${extra.join(', ')} (exactly ${LEVEL_COUNT} Levels ship)`,
    });
  }
}

/**
 * Checks the given Level files, or every `level-*.json` file in the shipped
 * Levels directory. `ok` is true exactly when `problems` is empty.
 */
export function checkLevels(
  files?: readonly LevelFile[],
  opts: CheckOptions = {},
): CheckReport {
  const list = files ?? readLevelFiles();
  const complete = opts.complete ?? files === undefined;
  const report: CheckReport = { ok: true, problems: [], runs: [] };
  if (list.length === 0) {
    report.problems.push({ file: '(none)', message: 'No Level files found' });
  }
  if (complete) checkCompleteSet(list, report);
  const parsedLevels: Array<{ file: string; level: Level }> = [];
  for (const { file, json, jsonError } of list) {
    if (jsonError !== undefined) {
      report.problems.push({ file, path: '(root)', message: `Invalid JSON: ${jsonError}` });
      continue;
    }
    const parsed = parseLevel(json);
    if (!parsed.ok) {
      for (const error of parsed.errors) {
        report.problems.push({ file, path: error.path, message: error.message });
      }
      continue;
    }
    parsedLevels.push({ file, level: parsed.level });
    checkLevel(file, parsed.level, report);
  }
  checkDifficulty(parsedLevels, report);
  report.ok = report.problems.length === 0;
  return report;
}

/** One line per problem, e.g. `level-1.json [roster[0].kind]: Invalid option`. */
export function formatProblems(problems: readonly CheckProblem[]): string {
  return problems
    .map((p) => `${p.file}${p.path === undefined ? '' : ` [${p.path}]`}: ${p.message}`)
    .join('\n');
}

// ------------------------------------------------------------------ golden

/** One golden line: the outcome and end Tick of one Level × twist × bonus run. */
export type GoldenEntry = {
  level: number;
  twist: Twist;
  bonus: BonusType;
  outcome: CheckRun['outcome'];
  /** Arrival or failure Tick; null for an invalid Reference_Solution. */
  endTick: number | null;
};

const goldenEntrySchema = z.strictObject({
  level: z.int(),
  twist: twistSchema,
  bonus: bonusTypeSchema,
  outcome: z.enum(['success', 'failure', 'invalid']),
  endTick: z.int().nullable(),
});

const goldenSchema = z.array(goldenEntrySchema);

function twistIndex(twist: Twist): number {
  return TWISTS.indexOf(twist);
}

/** Golden entries for a set of runs, sorted by level, rotation twist order, then bonus. */
export function goldenEntries(runs: readonly CheckRun[]): GoldenEntry[] {
  return runs
    .map((run) => ({
      level: run.level,
      twist: run.twist,
      bonus: run.bonus,
      outcome: run.outcome,
      endTick: run.endTick ?? null,
    }))
    .sort(
      (a, b) =>
        a.level - b.level ||
        twistIndex(a.twist) - twistIndex(b.twist) ||
        a.bonus.localeCompare(b.bonus),
    );
}

/** Reads the golden file; throws with the field path when it is malformed. */
export function readGolden(path: string = GOLDEN_PATH): GoldenEntry[] {
  const json: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const parsed = goldenSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Malformed golden file ${path}: ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Writes the golden file, one entry per line for readable diffs. */
export function writeGolden(entries: readonly GoldenEntry[], path: string = GOLDEN_PATH): void {
  const body = entries.map((e) => `  ${JSON.stringify(e)}`).join(',\n');
  writeFileSync(path, `[\n${body}\n]\n`, 'utf8');
}

function entryKey(e: GoldenEntry): string {
  return `Level ${e.level}, twist ${e.twist}, bonus ${e.bonus}`;
}

function entryValue(e: GoldenEntry): string {
  return e.endTick === null ? e.outcome : `${e.outcome} at Tick ${e.endTick}`;
}

/** Human-readable differences between current and golden entries; empty when equal. */
export function goldenDiff(
  actual: readonly GoldenEntry[],
  expected: readonly GoldenEntry[],
): string[] {
  const want = new Map(expected.map((e) => [entryKey(e), e]));
  const got = new Map(actual.map((e) => [entryKey(e), e]));
  const diffs: string[] = [];
  for (const [key, e] of got) {
    const g = want.get(key);
    if (g === undefined) {
      diffs.push(`${key}: not in golden (now ${entryValue(e)})`);
    } else if (entryValue(g) !== entryValue(e)) {
      diffs.push(`${key}: golden ${entryValue(g)}, now ${entryValue(e)}`);
    }
  }
  for (const [key, g] of want) {
    if (!got.has(key)) diffs.push(`${key}: in golden (${entryValue(g)}) but not run`);
  }
  return diffs;
}
