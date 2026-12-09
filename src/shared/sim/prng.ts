// Deterministic hashing and pseudo-random numbers using only 32-bit integer
// operations, which behave identically in every JavaScript engine.

/** 32-bit FNV-1a hash over the string's UTF-16 code units. Unsigned result. */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/** PRNG state: an unsigned 32-bit integer. */
export type PrngState = number;

export type PrngStep = { value: number; state: PrngState };

/** Creates a PRNG state from any integer seed. */
export function seedPrng(seed: number): PrngState {
  return seed >>> 0;
}

/** Mulberry32 step. Returns an unsigned 32-bit integer and the next state. */
export function nextU32(state: PrngState): PrngStep {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return { value: (t ^ (t >>> 14)) >>> 0, state: next };
}

/**
 * Integer in [0, maxExclusive). maxExclusive must be an integer from 1 to
 * 2^32. Uses modulo; the bias is negligible for the small ranges in use.
 */
export function nextInt(state: PrngState, maxExclusive: number): PrngStep {
  if (
    !Number.isInteger(maxExclusive) ||
    maxExclusive < 1 ||
    maxExclusive > 0x1_0000_0000
  ) {
    throw new RangeError(`nextInt: invalid maxExclusive ${maxExclusive}`);
  }
  const step = nextU32(state);
  return { value: step.value % maxExclusive, state: step.state };
}
