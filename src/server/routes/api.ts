import { Hono } from 'hono';
import type {
  AwardHolder,
  BestResult,
  ErrorResponse,
  InitResponse,
  StreakView,
} from '../../shared/api';
import { puzzleDayOf } from '../../shared/rules/dates';
import { readStreak } from '../../shared/rules/streak';
import type { PuzzleConfig } from '../../shared/sim/types';
import type { ServerDeps } from '../deps';
import { isKeyId } from '../redis/keys';
import { readPublicAwards } from '../services/awards';
import { loadBest } from '../services/best';
import { handleComment, handleCommentPreview } from '../services/comments';
import { loadPostConfig } from '../services/config';
import { handleGhosts } from '../services/ghosts';
import { handleReport, isModerator } from '../services/moderation';
import { handleSettings, loadPlayer } from '../services/players';
import { handleRename } from '../services/names';
import { handleSubmit } from '../services/submit';
import { createDiagRoutes } from './diag';
import { leaderboardHandler } from './leaderboard';
import { createModRoutes } from './moderation';

// Player-facing API, mounted at /api. Every route reads the post from the
// Devvit request context; the config always comes from Redis (Req 9.5).

export function createApiRoutes(deps: ServerDeps): Hono {
  const api = new Hono();

  api.get('/init', async (c) => {
    const { postId, userId } = deps.context();
    if (postId === undefined || !isKeyId(postId)) {
      const body: ErrorResponse = {
        code: 'post_missing',
        message: 'This endpoint must be called from a Boat Yard post.',
      };
      return c.json(body, 400);
    }

    let config: PuzzleConfig | undefined;
    try {
      config = await loadPostConfig(deps.redis, postId, deps.log);
    } catch (error) {
      deps.log.error('init: Redis read failed', { postId, error });
      const body: ErrorResponse = { code: 'storage_unavailable' };
      return c.json(body, 503);
    }
    if (config === undefined) {
      deps.log.error('init: no PuzzleConfig stored for post', { postId });
      const body: ErrorResponse = {
        code: 'config_missing',
        message: "This puzzle can't load.",
      };
      return c.json(body, 404);
    }

    // The player's Best_Result (task 4.5) and Streak (task 4.7), shown for
    // the real current day (Req 12.6). Logged-out players have neither.
    // If these reads fail the puzzle stays playable: answer 200 with empty
    // player data and storageUnavailable (Req 23.6).
    // Display_Name_Opt_In comes from the same profile (Req 18.6: off for a
    // new player).
    const today = puzzleDayOf(deps.now());
    let best: BestResult | undefined;
    let streak: StreakView = { current: 0, longest: 0 };
    let showUsername = false;
    let storageUnavailable = false;
    if (userId !== undefined && isKeyId(userId)) {
      try {
        best = await loadBest(deps.redis, postId, userId, deps.log);
        const profile = await loadPlayer(deps.redis, userId, deps.log);
        streak = readStreak(profile, today);
        showUsername = profile.showUsername;
      } catch (error) {
        deps.log.error('init: player data read failed', { postId, error });
        best = undefined;
        streak = { current: 0, longest: 0 };
        showUsername = false;
        storageUnavailable = true;
      }
    }

    // Award holders of the post's Puzzle_Day (Req 14.8) are public, so
    // logged-out players see them too; logged-in players also get report
    // ids on other players' holdings (Req 18.1). A failed read leaves them
    // empty and sets storageUnavailable, like the player data above.
    const viewer = userId !== undefined && isKeyId(userId) ? userId : undefined;
    let awards: AwardHolder[];
    try {
      awards = await readPublicAwards(deps, config.puzzleDay, postId, viewer, {
        entryIds: viewer !== undefined,
      });
    } catch (error) {
      deps.log.error('init: Award holders read failed', { postId, error });
      awards = [];
      storageUnavailable = true;
    }

    // The ModReview screen is offered only to moderators (Req 18.3); the
    // mod routes check again on every call.
    const moderator = viewer === undefined ? false : await isModerator(deps);

    const body: InitResponse = {
      postId,
      config,
      isToday: config.puzzleDay === today,
      best: best ?? null,
      streak,
      awards,
      showUsername,
      isModerator: moderator,
      hasSuccess: best?.summary.outcome === 'success',
      loggedIn: userId !== undefined,
      ...(storageUnavailable ? { storageUnavailable: true } : {}),
    };
    return c.json(body, 200);
  });

  api.post('/submit', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      const body: ErrorResponse = { code: 'bad_request' };
      return c.json(body, 400);
    }
    const outcome = await handleSubmit(deps, rawBody);
    return c.json(outcome.body, outcome.status);
  });

  api.post('/name', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      const body: ErrorResponse = { code: 'bad_request' };
      return c.json(body, 400);
    }
    const outcome = await handleRename(deps, rawBody);
    return c.json(outcome.body, outcome.status);
  });

  api.post('/settings', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      const body: ErrorResponse = { code: 'bad_request' };
      return c.json(body, 400);
    }
    const outcome = await handleSettings(deps, rawBody);
    return c.json(outcome.body, outcome.status);
  });

  api.get('/leaderboard', leaderboardHandler(deps));

  // Ghost_Boats (Req 15.1-15.3): 403 no_success until the caller has a
  // Success on the post.
  api.get('/ghosts', async (c) => {
    const outcome = await handleGhosts(deps);
    return c.json(outcome.body, outcome.status);
  });

  // Score_Comments (Req 17.1-17.7): the preview shows the exact text, and
  // only an explicit `{ confirm: true }` posts it, as the user, in reply to
  // the post's Results_Thread.
  api.get('/comment/preview', async (c) => {
    const outcome = await handleCommentPreview(deps);
    return c.json(outcome.body, outcome.status);
  });

  api.post('/comment', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      const body: ErrorResponse = { code: 'bad_request' };
      return c.json(body, 400);
    }
    const outcome = await handleComment(deps, rawBody);
    return c.json(outcome.body, outcome.status);
  });

  api.post('/report', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      const body: ErrorResponse = { code: 'bad_request' };
      return c.json(body, 400);
    }
    const outcome = await handleReport(deps, rawBody);
    return c.json(outcome.body, outcome.status);
  });

  // Moderator review (Req 18.3-18.5).
  const modRoutes = createModRoutes(deps);
  api.route('/mod', modRoutes);

  // TEMPORARY (task 3.4): moderator-only playtest diagnostics.
  const diag = createDiagRoutes(deps);
  api.route('/diag', diag);

  return api;
}
