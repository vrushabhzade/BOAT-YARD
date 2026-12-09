import { CELL } from './constants';
import { fnv1a } from './prng';
import type { Level, PuzzleConfig, ResolvedWorld } from './types';

/**
 * Combines a Level with one day's PuzzleConfig into everything a Voyage
 * needs. Only the active twist's parameter list is non-empty, so the physics
 * step can apply gusts, rapids and logs unconditionally.
 *
 * The seed depends only on (levelId, twist), so the Level_Checker can cover
 * every world a post can ever produce. The Budget is derived from the Level
 * (lowBudget under the Low_Budget twist), never taken from Client input.
 */
export function resolveWorld(level: Level, cfg: PuzzleConfig): ResolvedWorld {
  if (level.id !== cfg.levelId) {
    throw new RangeError(
      `resolveWorld: level ${level.id} does not match config level ${cfg.levelId}`,
    );
  }
  return {
    level,
    config: cfg,
    seed: fnv1a(`${cfg.levelId}:${cfg.twist}`),
    budget: cfg.twist === 'low_budget' ? level.lowBudget : level.budget,
    farDock: level.riverLength * CELL,
    gusts: cfg.twist === 'wind' ? level.twists.wind.gusts : [],
    rapids: cfg.twist === 'rapids' ? level.twists.rapids.segments : [],
    logs: cfg.twist === 'logs' ? level.twists.logs.logs : [],
  };
}
