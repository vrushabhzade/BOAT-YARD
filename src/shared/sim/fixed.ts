// Integer fixed-point helpers for the deterministic Simulation.
//
// `+ - *` on integers below 2^53 are exact in every JavaScript engine, and
// IEEE division is correctly rounded, so Math.trunc((a * b) / c) gives the
// same integer everywhere. While |a * b| stays within the safe integer range
// the result also equals the exact mathematical truncation.

let overflowChecks = false;

/**
 * Turns on the overflow and integer assertions in mulDiv. The test setup
 * enables them; production builds leave them off for speed.
 */
export function setOverflowChecks(enabled: boolean): void {
  overflowChecks = enabled;
}

/** a × b / c, truncated toward zero. Never returns -0. */
export function mulDiv(a: number, b: number, c: number): number {
  if (c === 0) {
    throw new RangeError('mulDiv: division by zero');
  }
  const product = a * b;
  if (overflowChecks) {
    if (
      !Number.isSafeInteger(a) ||
      !Number.isSafeInteger(b) ||
      !Number.isSafeInteger(c)
    ) {
      throw new RangeError(`mulDiv: non-integer input (${a}, ${b}, ${c})`);
    }
    if (Math.abs(product) > Number.MAX_SAFE_INTEGER) {
      throw new RangeError(`mulDiv: ${a} * ${b} exceeds 2^53`);
    }
  }
  // Adding 0 turns -0 into +0 so equal results stay deeply equal.
  return Math.trunc(product / c) + 0;
}

/** Limits value to the range [lo, hi]. */
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(Math.max(value, lo), hi);
}
