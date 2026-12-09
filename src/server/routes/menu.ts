import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import type { ServerDeps } from '../deps';
import { ensureTodaysPost, postUrl } from '../services/posts';

// Menu item endpoints, mounted at /internal/menu. devvit.json limits the
// items to moderators (`forUserType: "moderator"`).

export function createMenuRoutes(deps: ServerDeps): Hono {
  const menu = new Hono();

  // "Create today's Boat Yard post" (Req 11.7): the same idempotent logic as
  // the scheduler task. The request body (MenuItemRequest) is not needed.
  menu.post('/create-post', async (c) => {
    const run = await ensureTodaysPost(deps, 'menu');
    if (!run.ok) {
      const body: UiResponse = {
        showToast:
          run.reason === 'no_subreddit'
            ? 'No subreddit in this context'
            : "Could not create today's post",
      };
      return c.json(body, run.reason === 'no_subreddit' ? 400 : 500);
    }

    const { result, subredditName } = run;
    if (result.status === 'in_progress') {
      const body: UiResponse = {
        showToast: "Today's post is being created. Try again in a minute.",
      };
      return c.json(body, 200);
    }
    const body: UiResponse = {
      navigateTo: postUrl(subredditName, result.postId),
      showToast:
        result.status === 'created'
          ? {
              text: "Today's Boat Yard post was created",
              appearance: 'success',
            }
          : "Today's Boat Yard post already exists",
    };
    return c.json(body, 200);
  });

  return menu;
}
