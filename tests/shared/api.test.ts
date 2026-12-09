import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import {
  cellSchema,
  formatPath,
  parseDesign,
  parsePuzzleConfig,
  placedPartSchema,
  placedPassengerSchema,
  puzzleConfigSchema,
  raftDesignSchema,
  runSummarySchema,
  submitRequestSchema,
} from '../../src/shared/api';
import type {
  Cell,
  PlacedPart,
  PlacedPassenger,
  PuzzleConfig,
  RaftDesign,
  RunSummary,
} from '../../src/shared/sim/types';
import { calmConfig, calmDesign } from '../fixtures/calmLevel';
import { REMOVE, withChange } from '../fixtures/mutate';

const summary: RunSummary = {
  outcome: 'failure',
  reason: 'sank',
  endTick: 120,
  delivered: 0,
  cost: 66,
  moneySaved: 134,
  partCount: 12,
  bonusAchieved: false,
};

function errorPaths(json: unknown): string[] {
  const result = parseDesign(json);
  if (result.ok) {
    throw new Error('expected parseDesign to fail');
  }
  return result.errors.map((e) => e.path);
}

describe('schema types', () => {
  it('match the hand-written Simulation types exactly', () => {
    expectTypeOf<z.infer<typeof cellSchema>>().toEqualTypeOf<Cell>();
    expectTypeOf<z.infer<typeof placedPartSchema>>().toEqualTypeOf<PlacedPart>();
    expectTypeOf<z.infer<typeof placedPassengerSchema>>().toEqualTypeOf<PlacedPassenger>();
    expectTypeOf<z.infer<typeof raftDesignSchema>>().toEqualTypeOf<RaftDesign>();
    expectTypeOf<z.infer<typeof puzzleConfigSchema>>().toEqualTypeOf<PuzzleConfig>();
    expectTypeOf<z.infer<typeof runSummarySchema>>().toEqualTypeOf<RunSummary>();
  });
});

describe('formatPath', () => {
  it('uses dots for keys and brackets for indexes', () => {
    expect(formatPath(['twists', 'wind', 'gusts', 0, 'strength'])).toBe(
      'twists.wind.gusts[0].strength',
    );
    expect(formatPath([0, 'id'])).toBe('[0].id');
    expect(formatPath([])).toBe('(root)');
  });
});

describe('parseDesign', () => {
  const withCakeAndName: RaftDesign = {
    ...calmDesign,
    cake: { col: 3, row: 2 },
    name: 'Bunny Barge',
  };

  it.each([
    ['the calm reference design', calmDesign],
    ['a design with cake and name', withCakeAndName],
    ['an empty design (rules are checked by validateDesign)', { v: 1, parts: [], passengers: [] }],
  ])('accepts %s and survives a JSON round trip', (_label, design) => {
    const result = parseDesign(JSON.parse(JSON.stringify(design)));
    expect(result).toEqual({ ok: true, design });
  });

  it.each([
    [['v'], 2, 'v'],
    [['parts', 0, 'type'], 'mast', 'parts[0].type'],
    [['parts', 1, 'col'], 1.5, 'parts[1].col'],
    [['parts', 1, 'row'], '0', 'parts[1].row'],
    [['passengers', 0, 'id'], '', 'passengers[0].id'],
    [['passengers'], REMOVE, 'passengers'],
    [['cake'], { col: 1 }, 'cake.row'],
    [['name'], 42, 'name'],
    [['parts', 0, 'colour'], 'red', 'parts[0].colour'],
    [['extra'], true, 'extra'],
  ])('rejects a change at %j and reports %s', (path, value, expected) => {
    expect(errorPaths(withChange(calmDesign, path, value))).toContain(expected);
  });

  it('rejects a null cake', () => {
    expect(errorPaths(withChange(calmDesign, ['cake'], null))).toContain('cake');
  });

  it('rejects non-objects', () => {
    expect(errorPaths('design')).toEqual(['(root)']);
    expect(errorPaths([])).toEqual(['(root)']);
  });
});

describe('parsePuzzleConfig', () => {
  it('accepts the calm config', () => {
    expect(parsePuzzleConfig(calmConfig)).toEqual({ ok: true, config: calmConfig });
  });

  it('rejects an unknown level id and a malformed day', () => {
    const json = withChange(withChange(calmConfig, ['levelId'], 8), ['puzzleDay'], '5 Jan');
    const result = parsePuzzleConfig(json);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((e) => e.path)).toEqual(
        expect.arrayContaining(['levelId', 'puzzleDay']),
      );
    }
  });
});

describe('submitRequestSchema', () => {
  it('accepts a design with a client summary and optional name', () => {
    const body = { design: calmDesign, name: 'Raft', clientSummary: summary };
    expect(submitRequestSchema.safeParse(body).success).toBe(true);
  });

  it('rejects client-sent config values', () => {
    const body = { design: calmDesign, clientSummary: summary, config: calmConfig };
    expect(submitRequestSchema.safeParse(body).success).toBe(false);
  });
});
