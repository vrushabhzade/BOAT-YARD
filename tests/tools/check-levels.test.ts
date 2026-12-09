import { describe, expect, it } from 'vitest';
import {
  checkLevels,
  formatProblems,
  goldenDiff,
  goldenEntries,
  LEVEL_COUNT,
  readGolden,
  readLevelFiles,
  writeGolden,
  type LevelFile,
} from '../../tools/check-levels';
import { checkerCombos, TWISTS as CHECK_TWISTS } from '../../src/shared/rules/rotation';
import { LEVELS } from '../../src/shared/levels';
import type { PlacedPart, RaftDesign } from '../../src/shared/sim/types';

// Req 10.1–10.7: the Level_Checker runs as part of `npm test`.
//
// Golden file: tests/golden/levels.json holds { level, twist, bonus, outcome,
// endTick } for every Level × twist × bonus combination, and the
// "matches the golden file" test compares the current runs with it exactly.
// A failure there means the Simulation or a Level changed the outcome or
// arrival Tick of a reference voyage. If the change is intended, regenerate
// the file and review its diff:
//
//   bash:        UPDATE_GOLDEN=1 npm run check:levels
//   PowerShell:  $env:UPDATE_GOLDEN='1'; npm run check:levels; Remove-Item Env:UPDATE_GOLDEN

function shippedFile(name: string): Record<string, unknown> {
  const file = readLevelFiles().find((f) => f.file === name);
  if (file === undefined) throw new Error(`${name} not found`);
  // A fresh deep copy so each test can mutate it.
  const copy: unknown = JSON.parse(JSON.stringify(file.json));
  if (typeof copy !== 'object' || copy === null || Array.isArray(copy)) {
    throw new Error(`${name} is not an object`);
  }
  return { ...copy };
}

function level1(): Record<string, unknown> {
  return shippedFile('level-1.json');
}

function withReference(design: RaftDesign): LevelFile {
  const json = level1();
  return {
    file: 'level-1.json',
    json: { ...json, referenceSolutions: { default: design } },
  };
}

/** Every shipped file as a fresh copy, with `change` applied to one of them. */
function shippedSetWith(
  name: string,
  change: (json: Record<string, unknown>) => Record<string, unknown>,
): LevelFile[] {
  return readLevelFiles().map((f) => ({
    file: f.file,
    json: f.file === name ? change(shippedFile(f.file)) : shippedFile(f.file),
  }));
}

describe('Level_Checker on the shipped Levels', () => {
  const report = checkLevels();

  it('reports no problems', () => {
    expect(formatProblems(report.problems)).toBe('');
    expect(report.ok).toBe(true);
  });

  it('finds exactly level-1.json … level-7.json (Req 10.1)', () => {
    expect(readLevelFiles().map((f) => f.file)).toEqual(
      Array.from({ length: LEVEL_COUNT }, (_, i) => `level-${i + 1}.json`),
    );
    expect(LEVELS.map((l) => l.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('records strictly increasing difficulty starting at 1 (Req 10.6)', () => {
    const difficulties = LEVELS.map((l) => l.difficulty);
    expect(difficulties[0]).toBe(1);
    for (let i = 1; i < difficulties.length; i++) {
      expect(difficulties[i]).toBeGreaterThan(difficulties[i - 1] ?? Infinity);
    }
  });

  it('runs every twist × bonus combination of every Level and each one succeeds within budget', () => {
    const expectedRuns = LEVELS.flatMap((level) =>
      checkerCombos(level).map(({ twist, bonus }) => ({ level: level.id, twist, bonus })),
    );
    expect(report.runs.map(({ level, twist, bonus }) => ({ level, twist, bonus }))).toEqual(
      expectedRuns,
    );
    for (const run of report.runs) {
      expect(run.outcome).toBe('success');
      expect(run.cost).toBeLessThanOrEqual(run.budget);
    }
    const level1Runs = report.runs.filter((r) => r.level === 1);
    expect(level1Runs.map((r) => r.twist)).toEqual(
      CHECK_TWISTS.flatMap((t) => [t, t]),
    );
    expect(new Set(level1Runs.map((r) => r.bonus))).toEqual(
      new Set(['full_house', 'cake_dry']),
    );
  });

  it('keeps every reference voyage well inside the Tick limit', () => {
    for (const level of LEVELS) {
      const ticks = report.runs
        .filter((r) => r.level === level.id)
        .map((r) => r.endTick ?? Infinity);
      expect(Math.max(...ticks) * 3).toBeLessThanOrEqual(level.tickLimit * 2);
    }
  });

  it('matches the golden file tests/golden/levels.json', () => {
    const entries = goldenEntries(report.runs);
    if (process.env.UPDATE_GOLDEN === '1') writeGolden(entries);
    expect(goldenDiff(entries, readGolden())).toEqual([]);
    expect(readGolden()).toStrictEqual(entries);
  });
});

describe('Level_Checker on broken Levels', () => {
  it('reports every schema violation with the file name and field path (Req 10.2)', () => {
    const json = level1();
    const broken: LevelFile = {
      file: 'level-1.json',
      json: {
        ...json,
        tickLimit: 'long',
        roster: [{ id: 'bunny-1', kind: 'dragon' }],
        extra: true,
      },
    };
    const report = checkLevels([broken]);
    expect(report.ok).toBe(false);
    expect(report.runs).toEqual([]);
    const paths = report.problems.map((p) => p.path);
    expect(paths).toEqual(
      expect.arrayContaining(['tickLimit', 'roster[0].kind', 'extra']),
    );
    for (const p of report.problems) expect(p.file).toBe('level-1.json');
  });

  it('reports invalid JSON', () => {
    const report = checkLevels([
      { file: 'level-1.json', json: undefined, jsonError: 'Unexpected token' },
    ]);
    expect(report.ok).toBe(false);
    expect(report.problems[0]?.message).toContain('Invalid JSON');
  });

  it('fails a sinking Reference_Solution with the Level, twist, bonus and Failure_Reason (Req 10.4)', () => {
    // Two Planks (buoyancy 12) carrying their own weight 8 plus two bunnies (8).
    const sinker: RaftDesign = {
      v: 1,
      parts: [0, 1].map((col): PlacedPart => ({ type: 'plank', col, row: 0 })),
      passengers: [
        { id: 'bunny-1', col: 0, row: 1 },
        { id: 'bunny-2', col: 1, row: 1 },
      ],
    };
    const report = checkLevels([withReference(sinker)]);
    expect(report.ok).toBe(false);
    expect(report.problems).toHaveLength(8);
    for (const twist of CHECK_TWISTS) {
      const problem = report.problems.find((p) => p.twist === twist);
      expect(problem?.level).toBe(1);
      expect(problem?.message).toContain('Level 1');
      expect(problem?.message).toContain(`twist ${twist}`);
      expect(problem?.message).toContain(`bonus ${problem?.bonus ?? ''}`);
      expect(problem?.message).toContain('sank');
    }
    expect(report.runs.every((r) => r.reason === 'sank')).toBe(true);
  });

  it('fails a Reference_Solution that exceeds a combination budget (Req 10.5)', () => {
    // Four Barrels and four Planks: cost 44, within budget 60 but over lowBudget 40.
    const pricey: RaftDesign = {
      v: 1,
      parts: [
        ...[2, 3, 4, 5].map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
        ...[2, 3, 4, 5].map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
      ],
      passengers: [
        { id: 'bunny-1', col: 2, row: 2 },
        { id: 'bunny-2', col: 5, row: 2 },
      ],
    };
    const report = checkLevels([withReference(pricey)]);
    expect(report.ok).toBe(false);
    expect(report.problems.map((p) => p.twist)).toEqual(['low_budget', 'low_budget']);
    expect(report.problems[0]?.message).toContain('cost 44 exceeds budget 40');
    expect(report.runs.filter((r) => r.outcome === 'success')).toHaveLength(6);
  });

  it('uses a per-twist override instead of the default for that twist', () => {
    const json = level1();
    const refs = json.referenceSolutions;
    if (typeof refs !== 'object' || refs === null) throw new Error('no refs');
    const empty: RaftDesign = { v: 1, parts: [], passengers: [] };
    const report = checkLevels([
      {
        file: 'level-1.json',
        json: { ...json, referenceSolutions: { ...refs, rapids: empty } },
      },
    ]);
    expect(report.problems.map((p) => p.twist)).toEqual(['rapids', 'rapids']);
    expect(report.problems[0]?.message).toContain('invalid design (no_parts)');
    expect(report.runs.find((r) => r.twist === 'rapids')?.reference).toBe('rapids');
  });

  it('reports a Level stored under the wrong file name', () => {
    const report = checkLevels([{ file: 'level-2.json', json: level1() }]);
    expect(report.problems).toEqual([
      expect.objectContaining({ file: 'level-2.json', path: 'id' }),
    ]);
  });

  it('requires exactly 7 Level files for the complete set (Req 10.1)', () => {
    const files = readLevelFiles();
    const missing = checkLevels(
      files.filter((f) => f.file !== 'level-7.json'),
      { complete: true },
    );
    expect(missing.ok).toBe(false);
    expect(formatProblems(missing.problems)).toContain('Missing Level files: level-7.json');

    const extra = checkLevels([...files, { file: 'level-8.json', json: level1() }], {
      complete: true,
    });
    expect(formatProblems(extra.problems)).toContain('Unexpected Level files: level-8.json');
    // The copied Level 1 also clashes with the real Level 1.
    expect(extra.problems).toContainEqual(
      expect.objectContaining({ file: 'level-8.json', path: 'id' }),
    );

    // Explicit files are a partial set unless complete is requested.
    expect(checkLevels([{ file: 'level-1.json', json: level1() }]).ok).toBe(true);
  });

  it('fails when difficulty does not increase strictly (Req 10.6)', () => {
    const report = checkLevels(
      shippedSetWith('level-3.json', (json) => ({ ...json, difficulty: 2 })),
    );
    expect(report.problems).toEqual([
      expect.objectContaining({ file: 'level-3.json', level: 3, path: 'difficulty' }),
    ]);
    expect(report.problems[0]?.message).toContain(
      'Level 3 difficulty 2 must be greater than Level 2 difficulty 2',
    );
  });
});

describe('golden comparison', () => {
  it('names the combination whose outcome or end Tick moved', () => {
    const golden = goldenEntries(checkLevels([{ file: 'level-1.json', json: level1() }]).runs);
    const moved = golden.map((e, i) =>
      i === 0 && e.endTick !== null ? { ...e, endTick: e.endTick + 1 } : e,
    );
    const first = golden[0];
    if (first === undefined || first.endTick === null) throw new Error('no golden entry');
    expect(goldenDiff(moved, golden)).toEqual([
      `Level 1, twist wind, bonus cake_dry: golden success at Tick ${first.endTick}, now success at Tick ${first.endTick + 1}`,
    ]);
    expect(goldenDiff(golden.slice(1), golden)).toEqual([
      `Level 1, twist wind, bonus cake_dry: in golden (success at Tick ${first.endTick}) but not run`,
    ]);
  });

  it('sorts entries by Level, rotation twist order and bonus', () => {
    const entries = goldenEntries(checkLevels().runs);
    const keys = entries.map((e): [number, number, string] => [
      e.level,
      CHECK_TWISTS.indexOf(e.twist),
      e.bonus,
    ]);
    const sorted = [...keys].sort(
      (a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]),
    );
    expect(keys).toEqual(sorted);
  });
});
