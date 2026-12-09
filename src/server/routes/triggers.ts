import { Hono } from 'hono';
import type { TriggerResponse } from '@devvit/web/shared';
import type { ServerDeps } from '../deps';
import { ensureTodaysPost } from '../services/posts';

// Trigger endpoints, mounted at /internal/triggers.

export function createTriggerRoutes(deps: ServerDeps): Hono {
  const triggers = new Hono();

  // A fresh install gets today's post right away instead of waiting for the
  // next 00:00 UTC scheduler run. A failure is logged by ensureTodaysPost and
  // still answers 200: the scheduler and the menu item can create the post
  // later, and a failed trigger should not get in the way of the install.
  triggers.post('/on-app-install', async (c) => {
    await ensureTodaysPost(deps, 'install');
    const body: TriggerResponse = {};
    return c.json(body, 200);
  });

  return triggers;
}
