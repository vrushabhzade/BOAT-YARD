import { SINK_PERMILLE, WARN_PERMILLE, WARN_TILT_PERMILLE } from './constants';
import type { FailureReason } from './types';

// Outcome checks (design: "Per-Tick step", steps 8 and 9). All comparisons
// are on integers; the tilt fractions are cross-multiplied instead of divided.

/** The failure conditions evaluated at the end of one Tick. */
export type FailureFlags = {
  /** Submersion at or above SINK_PERMILLE. */
  sank: boolean;
  /** |theta| strictly above the Level tilt limit. */
  tipped: boolean;
  /** A Passenger left the raft during this Tick. */
  fell: boolean;
  /** This is the last Tick allowed by the Level (tickLimit − 1). */
  timeout: boolean;
};

/** Failure_Reason priority when several conditions hold in one Tick (Req 5.6). */
export const FAILURE_PRIORITY: readonly FailureReason[] = Object.freeze([
  'sank',
  'tipped_over',
  'passenger_fell',
  'out_of_time',
]);

/**
 * Returns the first true flag in the order sank, tipped_over,
 * passenger_fell, out_of_time, or undefined when no failure condition holds.
 */
export function resolveFailure(flags: FailureFlags): FailureReason | undefined {
  if (flags.sank) return 'sank';
  if (flags.tipped) return 'tipped_over';
  if (flags.fell) return 'passenger_fell';
  if (flags.timeout) return 'out_of_time';
  return undefined;
}

/** Sank: submersion‰ ≥ 950 (Req 5.2). */
export function isSunk(submersionPermille: number): boolean {
  return submersionPermille >= SINK_PERMILLE;
}

/** Tipped_Over: |theta| > tiltLimit (Req 5.3). */
export function isTipped(theta: number, tiltLimit: number): boolean {
  return Math.abs(theta) > tiltLimit;
}

/**
 * Warning_State (Req 5.9): submersion‰ ≥ 712 or |theta| ≥ 75% of the tilt
 * limit, computed as |theta| × 1000 ≥ tiltLimit × 750.
 */
export function isWarning(
  submersionPermille: number,
  theta: number,
  tiltLimit: number,
): boolean {
  return (
    submersionPermille >= WARN_PERMILLE ||
    Math.abs(theta) * 1000 >= tiltLimit * WARN_TILT_PERMILLE
  );
}
