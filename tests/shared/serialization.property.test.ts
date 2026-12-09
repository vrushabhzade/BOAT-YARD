import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  createGameStorage,
  createMemoryStore,
  type KeyValueStore,
} from '../../src/client/storage';
import { formatPath, parseDesign } from '../../src/shared/api';
import { parseLevel } from '../../src/shared/levels/schema';
import type { PuzzleConfig, RaftDesign } from '../../src/shared/sim/types';
import { calmConfig, calmLevel } from '../fixtures/calmLevel';
import { withChange } from '../fixtures/mutate';
import { arbDesign } from '../gen/arbitraries';
import { arbLevel, arbStructuralDesign } from '../gen/arbLevel';

// Property 16 covers three round trips: design JSON, Level schema and
// client storage save/load.

const NUM_RUNS = { numRuns: 200 };

const cakeConfig: PuzzleConfig = { ...calmConfig, bonus: 'cake_dry' };

/** Rule-valid designs from arbDesign, with and without the optional fields. */
function arbValidDesign(): fc.Arbitrary<RaftDesign> {
  return fc
    .tuple(
      fc.oneof(
        arbDesign(calmLevel, calmConfig),
        arbDesign(calmLevel, cakeConfig)
      ),
      fc.option(fc.string({ maxLength: 100 }), { nil: undefined })
    )
    .map(([design, name]) => {
      if (name === undefined) return design;
      const named: RaftDesign = { ...design, name };
      return named;
    });
}

function jsonRoundTrip(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

type JsonPath = Array<string | number>;

/** Every non-root path in a JSON value, for containers and leaves alike. */
function collectPaths(
  value: unknown,
  prefix: JsonPath,
  out: JsonPath[]
): JsonPath[] {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      const path = [...prefix, i];
      out.push(path);
      collectPaths(item, path, out);
    });
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const path = [...prefix, key];
      out.push(path);
      collectPaths(item, path, out);
    }
  }
  return out;
}

function valueAt(root: unknown, path: JsonPath): unknown {
  let target: unknown = root;
  for (const key of path) {
    if (typeof target !== 'object' || target === null) return undefined;
    target = Reflect.get(target, key);
  }
  return target;
}

/** JSON values whose type differs from `current` (number, string, array, object). */
function wrongTypeValues(current: unknown): unknown[] {
  if (typeof current === 'number') return ['7', true, null, [], {}];
  if (typeof current === 'string') return [7, true, null, [], {}];
  if (Array.isArray(current)) return ['x', 3, true, null, {}];
  return ['x', 3, true, null, []];
}

describe('Property 16: Serialization round trips', () => {
  // Feature: boat-yard, Property 16: Serialization round trips
  it('parseDesign of a valid design after a JSON round trip deep-equals it', () => {
    fc.assert(
      fc.property(arbValidDesign(), (design) => {
        expect(parseDesign(jsonRoundTrip(design))).toStrictEqual({
          ok: true,
          design,
        });
      }),
      NUM_RUNS
    );
  });

  // Feature: boat-yard, Property 16: Serialization round trips
  it('parseDesign round trips structurally valid designs that break game rules', () => {
    fc.assert(
      fc.property(arbStructuralDesign(), (design) => {
        expect(parseDesign(jsonRoundTrip(design))).toStrictEqual({
          ok: true,
          design,
        });
      }),
      NUM_RUNS
    );
  });

  // Feature: boat-yard, Property 16: Serialization round trips
  it('storage saveDesign then loadDesign returns the design unchanged', () => {
    fc.assert(
      fc.property(
        arbValidDesign(),
        fc.string({ minLength: 1, maxLength: 20 }),
        (design, postId) => {
          const backing = createMemoryStore();
          createGameStorage(() => backing).saveDesign(postId, design);
          // A fresh instance has no session cache, so this reads the backing store.
          expect(
            createGameStorage(() => backing).loadDesign(postId)
          ).toStrictEqual(design);
        }
      ),
      NUM_RUNS
    );
  });

  // Feature: boat-yard, Property 16: Serialization round trips
  it('storage round trips through the in-memory fallback when localStorage throws', () => {
    const throwing: KeyValueStore = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    fc.assert(
      fc.property(
        arbValidDesign(),
        fc.string({ minLength: 1, maxLength: 20 }),
        fc.boolean(),
        (design, postId, providerThrows) => {
          const store = createGameStorage(() => {
            if (providerThrows) throw new Error('SecurityError');
            return throwing;
          });
          store.saveDesign(postId, design);
          expect(store.loadDesign(postId)).toStrictEqual(design);
        }
      ),
      NUM_RUNS
    );
  });

  // Feature: boat-yard, Property 16: Serialization round trips
  it('parseLevel of a valid Level after a JSON round trip deep-equals it', () => {
    fc.assert(
      fc.property(arbLevel(), (level) => {
        expect(parseLevel(jsonRoundTrip(level))).toStrictEqual({
          ok: true,
          level,
        });
      }),
      NUM_RUNS
    );
  });

  // Feature: boat-yard, Property 16: Serialization round trips
  it('parseLevel rejects a Level with one field of the wrong type and reports its path', () => {
    fc.assert(
      fc.property(
        arbLevel(),
        fc.nat(),
        fc.nat(),
        (level, pathPick, valuePick) => {
          const json = jsonRoundTrip(level);
          const paths = collectPaths(json, [], []);
          const path = paths[pathPick % paths.length];
          if (path === undefined) throw new Error('a Level always has fields');
          const candidates = wrongTypeValues(valueAt(json, path));
          const next = candidates[valuePick % candidates.length];

          const result = parseLevel(withChange(json, path, next));

          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.errors.map((e) => e.path)).toContain(
              formatPath(path)
            );
          }
        }
      ),
      NUM_RUNS
    );
  });
});
