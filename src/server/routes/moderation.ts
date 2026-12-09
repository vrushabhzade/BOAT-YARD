import { Hono } from 'hono';
import type { ServerDeps } from '../deps';
import { handleModAction, handleModQueue } from '../services/moderation';

// Moderator review routes, mounted at /api/mod (Req 18.3-18.5). Every
// handler checks moderator permissions before it reads the body or Redis.

export function createModRoutes(deps: ServerDeps): Hono {
  const modRoutes = new Hono();

  modRoutes.get('/queue', async (c) => {
    const outcome = await handleModQueue(deps);
    return c.json(outcome.body, outcome.status);
  });

  modRoutes.post('/remove', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      rawBody = '';
    }
    const outcome = await handleModAction(deps, 'remove', rawBody);
    return c.json(outcome.body, outcome.status);
  });

  modRoutes.post('/dismiss', async (c) => {
    let rawBody: string;
    try {
      rawBody = await c.req.text();
    } catch {
      rawBody = '';
    }
    const outcome = await handleModAction(deps, 'dismiss', rawBody);
    return c.json(outcome.body, outcome.status);
  });

  return modRoutes;
}
