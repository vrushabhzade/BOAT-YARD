import type { InitLoader } from '../../src/client/api';
import type { InitResponse } from '../../src/shared/api';
import { levelHash, requireLevel } from '../../src/shared/levels';
import type { Level, PuzzleConfig } from '../../src/shared/sim/types';

// Level 1 with the Rapids twist and the Full house Bonus, standing in for the
// config that /api/init returns in production. Used by the component tests.

export const LOCAL_POST_ID = 't3_local';

const level: Level = requireLevel(1);

export const LOCAL_PUZZLE: Readonly<{ config: PuzzleConfig; level: Level }> =
  Object.freeze({
    level,
    config: {
      v: 1,
      puzzleDay: '2026-01-05',
      levelId: 1,
      levelHash: levelHash(level),
      twist: 'rapids',
      bonus: 'full_house',
      budget: level.budget,
    },
  });

export function localInitResponse(
  overrides: Partial<InitResponse> = {}
): InitResponse {
  return {
    postId: LOCAL_POST_ID,
    config: LOCAL_PUZZLE.config,
    isToday: true,
    best: null,
    streak: { current: 0, longest: 0 },
    awards: [],
    showUsername: false,
    isModerator: false,
    hasSuccess: false,
    loggedIn: true,
    ...overrides,
  };
}

/** An InitLoader that resolves immediately with the local Level 1 puzzle. */
export const localInit: InitLoader = async () => ({
  ok: true,
  init: localInitResponse(),
});
