import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { levelSchema, parseLevel } from '../../../src/shared/levels/schema';
import type { Level } from '../../../src/shared/sim/types';
import { calmLevel } from '../../fixtures/calmLevel';
import { REMOVE, withChange } from '../../fixtures/mutate';

function errorPaths(json: unknown): string[] {
  const result = parseLevel(json);
  if (result.ok) {
    throw new Error('expected parseLevel to fail');
  }
  return result.errors.map((e) => e.path);
}

// Level['referenceSolutions'] is written as an intersection, which
// expectTypeOf does not treat as equal to the equivalent flat object that zod
// infers. Flatten that one field before comparing.
type FlatRefs = {
  [K in keyof Level['referenceSolutions']]: Level['referenceSolutions'][K];
};
type FlatLevel = {
  [K in keyof Level]: K extends 'referenceSolutions' ? FlatRefs : Level[K];
};

describe('levelSchema', () => {
  it('infers exactly the Level type', () => {
    expectTypeOf<z.infer<typeof levelSchema>>().toEqualTypeOf<FlatLevel>();
    // And the two are mutually assignable without the flattening.
    expectTypeOf<z.infer<typeof levelSchema>>().toExtend<Level>();
    expectTypeOf<Level>().toExtend<z.infer<typeof levelSchema>>();
  });
});

describe('parseLevel', () => {
  it('accepts the calm fixture and returns it unchanged', () => {
    const result = parseLevel(JSON.parse(JSON.stringify(calmLevel)));
    expect(result).toEqual({ ok: true, level: calmLevel });
  });

  it.each([
    [['twists', 'wind', 'gusts'], [{ from: 0, to: 10, strength: 1.5 }], 'twists.wind.gusts[0].strength'],
    [['roster', 0, 'kind'], 'dog', 'roster[0].kind'],
    [['referenceSolutions', 'default'], REMOVE, 'referenceSolutions.default'],
    [['referenceSolutions', 'default', 'parts', 2, 'type'], 'mast', 'referenceSolutions.default.parts[2].type'],
    [['tickLimit'], 0, 'tickLimit'],
    [['id'], 8, 'id'],
    [['budget'], -1, 'budget'],
    [['bonuses', 0], 'golden_cake', 'bonuses[0]'],
    [['waves', 'amp'], '3', 'waves.amp'],
    [['roster', 1, 'id'], 'b1', 'roster[1].id'],
    [['twists', 'rapids', 'segments'], [{ x0: 5, x1: 5, ampMul: 2, currentAdd: 0 }], 'twists.rapids.segments[0].x1'],
    [['colour'], 'blue', 'colour'],
    [['waves', 'speed'], 1, 'waves.speed'],
  ])('rejects a change at %j and reports %s', (path, value, expected) => {
    expect(errorPaths(withChange(calmLevel, path, value))).toContain(expected);
  });

  it('rejects a lowBudget above the budget', () => {
    expect(errorPaths(withChange(calmLevel, ['lowBudget'], 201))).toEqual([
      'lowBudget',
    ]);
  });

  it('requires speedyTicks when the speedy bonus is offered', () => {
    const json = withChange(calmLevel, ['bonuses'], ['speedy']);
    expect(errorPaths(json)).toEqual(['speedyTicks']);
    expect(parseLevel(withChange(json, ['speedyTicks'], 900)).ok).toBe(true);
  });

  it('reports every violation, not just the first', () => {
    const json = withChange(withChange(calmLevel, ['title'], 7), ['wanderInterval'], 0.5);
    expect(errorPaths(json)).toEqual(expect.arrayContaining(['title', 'wanderInterval']));
  });

  it('reports a non-object at the root', () => {
    expect(errorPaths(null)).toEqual(['(root)']);
  });
});
