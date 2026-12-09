import { Hono } from 'hono';
import type { ServerDeps } from './deps';
import { createApiRoutes } from './routes/api';
import { createMenuRoutes } from './routes/menu';
import { createSchedulerRoutes } from './routes/scheduler';
import { createTriggerRoutes } from './routes/triggers';

// The Hono app with its platform dependencies injected. index.ts serves it
// with the real Devvit clients; tests call `app.request()` with fakes.
//
// Routers are bound to variables before mounting: the devvit.json smoke test
// reconstructs route paths from `x.route('/prefix', router)` in the source.

export function createApp(deps: ServerDeps): Hono {
  const app = new Hono();
  const internal = new Hono();

  const api = createApiRoutes(deps);
  const menu = createMenuRoutes(deps);
  const triggers = createTriggerRoutes(deps);
  const scheduler = createSchedulerRoutes(deps);

  internal.route('/menu', menu);
  internal.route('/triggers', triggers);
  internal.route('/scheduler', scheduler);

  app.route('/api', api);
  app.route('/internal', internal);

  return app;
}
