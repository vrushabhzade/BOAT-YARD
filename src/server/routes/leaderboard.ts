import type { Context } from 'hono';
import {
  LEADERBOARD_SIZE,
  type ErrorResponse,
  type LeaderboardResponse,
} from '../../shared/api';
import type { PuzzleConfig } from '../../shared/sim/types';
import type { ServerDeps } from '../deps';
import { isKeyId } from '../redis/keys';
import { loadPostConfig } from '../services/config';
import { readLeaderboard } from '../services/leaderboard';

// GET /api/leaderboard (Req 13.3): the top rows of the post's Puzzle_Day
// leaderboard and the caller's own rank. Logged-out callers get the rows and
// `you: null`. The day comes from the post's stored config only (Req 9.5).

export function leaderboardHandler(deps: ServerDeps) {
  return async (c: Context) => {
    const { postId, userId } = deps.context();
    if (postId === undefined || !isKeyId(postId)) {
      const body: ErrorResponse = {
        code: 'post_missing',
        message: 'This endpoint must be called from a Boat Yard post.',
      };
      return c.json(body, 400);
    }
    const viewer = userId !== undefined && isKeyId(userId) ? userId : undefined;

    let config: PuzzleConfig | undefined;
    let body: LeaderboardResponse | undefined;
    try {
      config = await loadPostConfig(deps.redis, postId, deps.log);
      if (config !== undefined) {
        // Logged-in viewers get report ids on other players' rows (Req 18.1).
        body = await readLeaderboard(
          deps,
          postId,
          config.puzzleDay,
          viewer,
          LEADERBOARD_SIZE,
          { entryIds: viewer !== undefined }
        );
      }
    } catch (error) {
      deps.log.error('leaderboard: Redis read failed', { postId, error });
      const failure: ErrorResponse = {
        code: 'storage_unavailable',
        message: 'The leaderboard is temporarily unavailable.',
      };
      return c.json(failure, 503);
    }
    if (config === undefined || body === undefined) {
      deps.log.error('leaderboard: no PuzzleConfig stored for post', { postId });
      const missing: ErrorResponse = {
        code: 'config_missing',
        message: "This puzzle can't load.",
      };
      return c.json(missing, 404);
    }
    return c.json(body, 200);
  };
}
