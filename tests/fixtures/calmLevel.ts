import type {
  Level,
  PlacedPart,
  PuzzleConfig,
  RaftDesign,
} from '../../src/shared/sim/types';

// Minimal calm Level for Simulation tests: no waves, no wind, no current and
// no twist parameters, so any motion comes only from the raft itself.
// The roster covers every Trait for later trait tests.

/**
 * Row 0: six Barrels (cols 0-5). Row 1: six Planks on top. Two bunnies stand
 * on the Planks in row 2. Cost 6×8 + 6×3 = 66.
 */
export const calmDesign: RaftDesign = {
  v: 1,
  parts: [
    ...[0, 1, 2, 3, 4, 5].map((col): PlacedPart => ({ type: 'barrel', col, row: 0 })),
    ...[0, 1, 2, 3, 4, 5].map((col): PlacedPart => ({ type: 'plank', col, row: 1 })),
  ],
  passengers: [
    { id: 'b1', col: 1, row: 2 },
    { id: 'b2', col: 4, row: 2 },
  ],
};

export const calmLevel: Level = {
  id: 1,
  title: 'Test Calm Water',
  difficulty: 1,
  riverLength: 12,
  tickLimit: 1800,
  tiltLimit: 600_000,
  budget: 200,
  lowBudget: 150,
  baseWind: 0,
  current: 0,
  waves: { amp: 0, k: 0, w: 0 },
  roster: [
    { id: 'b1', kind: 'bunny' },
    { id: 'b2', kind: 'bunny' },
    { id: 'd1', kind: 'duck' },
    { id: 'c1', kind: 'cat' },
    { id: 'e1', kind: 'elephant' },
  ],
  wanderInterval: 60,
  twists: {
    wind: { gusts: [] },
    rapids: { segments: [] },
    logs: { logs: [] },
  },
  bonuses: ['full_house'],
  referenceSolutions: { default: calmDesign },
};

/** 2026-01-05 is a Monday, matching Level 1 in the weekday rotation. */
export const calmConfig: PuzzleConfig = {
  v: 1,
  puzzleDay: '2026-01-05',
  levelId: 1,
  levelHash: 'test-calm',
  twist: 'wind',
  bonus: 'full_house',
  budget: calmLevel.budget,
};
