import { describe, expect, it } from 'vitest';
import {
  fnv1a,
  nextInt,
  nextU32,
  seedPrng,
} from '../../../src/shared/sim/prng';

describe('fnv1a', () => {
  it('matches the published 32-bit FNV-1a test vectors', () => {
    expect(fnv1a('')).toBe(0x811c9dc5);
    expect(fnv1a('a')).toBe(0xe40c292c);
    expect(fnv1a('foobar')).toBe(0xbf9cf968);
  });

  it('distinguishes level and twist seeds', () => {
    expect(fnv1a('1:wind')).not.toBe(fnv1a('1:rapids'));
  });
});

describe('seeded PRNG', () => {
  it('is deterministic for a seed and produces unsigned 32-bit integers', () => {
    const run = (seed: number): number[] => {
      let state = seedPrng(seed);
      const out: number[] = [];
      for (let i = 0; i < 50; i++) {
        const step = nextU32(state);
        out.push(step.value);
        state = step.state;
      }
      return out;
    };
    const values = run(42);
    expect(run(42)).toEqual(values);
    expect(run(43)).not.toEqual(values);
    expect(
      values.every((v) => Number.isInteger(v) && v >= 0 && v < 2 ** 32),
    ).toBe(true);
  });

  it('nextInt stays within [0, max) and rejects invalid ranges', () => {
    let state = seedPrng(7);
    for (let i = 0; i < 200; i++) {
      const step = nextInt(state, 6);
      expect(step.value).toBeGreaterThanOrEqual(0);
      expect(step.value).toBeLessThan(6);
      state = step.state;
    }
    expect(() => nextInt(state, 0)).toThrow(RangeError);
    expect(() => nextInt(state, 2.5)).toThrow(RangeError);
  });
});
