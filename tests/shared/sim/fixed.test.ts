import { describe, expect, it } from 'vitest';
import { clamp, mulDiv } from '../../../src/shared/sim/fixed';

describe('mulDiv', () => {
  it('truncates toward zero for every sign combination', () => {
    expect(mulDiv(7, 1, 2)).toBe(3);
    expect(mulDiv(-7, 1, 2)).toBe(-3);
    expect(mulDiv(7, -1, 2)).toBe(-3);
    expect(mulDiv(7, 1, -2)).toBe(-3);
    expect(mulDiv(-7, -1, -2)).toBe(-3);
    expect(mulDiv(5, 3, 4)).toBe(3);
    expect(mulDiv(-5, 3, 4)).toBe(-3);
  });

  it('is exactly negated for mirrored inputs', () => {
    expect(mulDiv(-123_456, 789, 1000)).toBe(-mulDiv(123_456, 789, 1000));
  });

  it('never returns -0', () => {
    expect(Object.is(mulDiv(-1, 1, 3), 0)).toBe(true);
    expect(Object.is(mulDiv(0, -5, 7), 0)).toBe(true);
  });

  it('matches exact BigInt truncation near the safe-integer limit', () => {
    const cases: Array<[number, number, number]> = [
      [94_906_265, 94_906_265, 3],
      [-94_906_265, 94_906_263, 7],
      [1_000_000, 9_007_199_254, 999_999],
      [2 ** 26 + 1, 2 ** 26 - 1, 1_000_003],
    ];
    for (const [a, b, c] of cases) {
      const exact = Number((BigInt(a) * BigInt(b)) / BigInt(c));
      expect(mulDiv(a, b, c)).toBe(exact);
    }
  });

  it('throws on overflow, non-integers and division by zero in test builds', () => {
    expect(() => mulDiv(2 ** 30, 2 ** 30, 1)).toThrow(RangeError);
    expect(() => mulDiv(1.5, 2, 1)).toThrow(RangeError);
    expect(() => mulDiv(1, 2, 0)).toThrow(RangeError);
  });
});

describe('clamp', () => {
  it('limits values to the range', () => {
    expect(clamp(-5, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(7, 0, 10)).toBe(7);
  });
});
