// fast-check generators for RunSummary values (design: Testing Strategy,
// Properties 10, 12 and 13).
//
// Summaries are internally consistent with the Simulation's contract:
// - Success has no reason, delivers at least one Passenger and may achieve
//   the Bonus.
// - Failure has exactly one reason, delivers 0 and never achieves the Bonus.
// - Only passenger_fell carries fellPassengerId and fellFrom.
// - moneySaved is in [0, MAX_SAVED], since validation rejects over-budget
//   designs.
//
// Score fields mix small ranges (so ties are common) with the full encodable
// range (so boundaries are covered).

import * as fc from 'fast-check';
import { MAX_DELIVERED, MAX_SAVED } from '../../src/shared/rules/score';
import type { FailureReason, RunSummary } from '../../src/shared/sim/types';

const FAILURE_REASONS: readonly FailureReason[] = [
  'sank',
  'tipped_over',
  'passenger_fell',
  'out_of_time',
];

/** Grid size and the largest Tick limit used by any Level. */
const GRID_COLS = 8;
const GRID_ROWS = 4;
const MAX_TICK = 10_000;
const MAX_COST = 1_000;

/** Small values make ties likely; the full range covers encoding limits. */
function arbMixedInt(min: number, smallMax: number, max: number) {
  return fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min, max: smallMax }) },
    { weight: 1, arbitrary: fc.integer({ min, max }) }
  );
}

export const arbDelivered = arbMixedInt(1, 5, MAX_DELIVERED);
export const arbMoneySaved = arbMixedInt(0, 20, MAX_SAVED);

/** Fields shared by Success and Failure summaries. */
const arbCommon = fc.record({
  endTick: fc.integer({ min: 0, max: MAX_TICK - 1 }),
  cost: fc.integer({ min: 0, max: MAX_COST }),
  moneySaved: arbMoneySaved,
  partCount: fc.integer({ min: 1, max: GRID_COLS * GRID_ROWS }),
});

export const arbSuccessSummary: fc.Arbitrary<RunSummary> = fc
  .tuple(arbCommon, arbDelivered, fc.boolean())
  .map(([common, delivered, bonusAchieved]) => ({
    outcome: 'success',
    ...common,
    delivered,
    bonusAchieved,
  }));

export const arbFailureSummary: fc.Arbitrary<RunSummary> = fc
  .tuple(
    arbCommon,
    fc.constantFrom(...FAILURE_REASONS),
    fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/),
    fc.integer({ min: 0, max: GRID_COLS - 1 }),
    fc.integer({ min: 1, max: GRID_ROWS - 1 })
  )
  .map(([common, reason, fellId, col, row]): RunSummary => {
    const base: RunSummary = {
      outcome: 'failure',
      reason,
      ...common,
      delivered: 0,
      bonusAchieved: false,
    };
    if (reason !== 'passenger_fell') return base;
    return { ...base, fellPassengerId: fellId, fellFrom: { col, row } };
  });

/** Any consistent RunSummary, Success or Failure. */
export const arbRunSummary: fc.Arbitrary<RunSummary> = fc.oneof(
  arbSuccessSummary,
  arbFailureSummary
);
