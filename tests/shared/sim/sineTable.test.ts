import { describe, expect, it } from 'vitest';
import {
  SINE_SCALE,
  SINE_TABLE,
  SINE_TABLE_SIZE,
  sinLookup,
} from '../../../src/shared/sim/sineTable';
import { generateSineTable } from '../../../tools/gen-sine';

describe('sine table', () => {
  it('has 4096 integer entries', () => {
    expect(SINE_TABLE_SIZE).toBe(4096);
    expect(SINE_TABLE).toHaveLength(4096);
    expect(SINE_TABLE.every((v) => Number.isSafeInteger(v))).toBe(true);
  });

  it('matches the generator output exactly', () => {
    expect([...SINE_TABLE]).toEqual(generateSineTable());
  });

  it('is within 1 unit of Math.sin at every index', () => {
    for (let i = 0; i < SINE_TABLE_SIZE; i++) {
      const direct = Math.round(
        Math.sin((2 * Math.PI * i) / SINE_TABLE_SIZE) * SINE_SCALE,
      );
      expect(Math.abs(sinLookup(i) - direct)).toBeLessThanOrEqual(1);
    }
  });

  it('has exact odd symmetry sin(-x) = -sin(x)', () => {
    for (let i = -SINE_TABLE_SIZE; i <= SINE_TABLE_SIZE; i++) {
      expect(sinLookup(-i) + sinLookup(i)).toBe(0);
    }
  });

  it('hits the exact peaks and zeros', () => {
    expect(sinLookup(0)).toBe(0);
    expect(sinLookup(1024)).toBe(SINE_SCALE);
    expect(sinLookup(2048)).toBe(0);
    expect(sinLookup(3072)).toBe(-SINE_SCALE);
    expect(SINE_TABLE.some((v) => Object.is(v, -0))).toBe(false);
  });

  it('wraps any integer index modulo the table size', () => {
    expect(sinLookup(4096 + 5)).toBe(sinLookup(5));
    expect(sinLookup(-4096 * 3 + 100)).toBe(sinLookup(100));
    expect(sinLookup(-1)).toBe(sinLookup(4095));
  });
});
