import { Hono } from 'hono';
import type { TaskResponse } from '@devvit/web/server';
import type { ServerDeps } from '../deps';
import { ensureTodaysPost } from '../services/posts';

// Scheduler task endpoints, mounted at /internal/scheduler. devvit.json maps
// the `daily-post` cron task (`0 0 * * *`) here (Req 11.1, 11.2).

/** `TaskResponse` is `{}` today; the docs examples add `status`. */
export type DailyPostTaskResponse = TaskResponse & {
  status: 'ok' | 'error';
  result?: 'created' | 'exists' | 'in_progress';
  postId?: string;
};

export function createSchedulerRoutes(deps: ServerDeps): Hono {
  const scheduler = new Hono();

  // The request body (TaskRequest) carries nothing this task needs.
  scheduler.post('/daily-post', async (c) => {
    const run = await ensureTodaysPost(deps, 'scheduler');
    if (!run.ok) {
      const body: DailyPostTaskResponse = { status: 'error' };
      return c.json(body, 500);
    }
    const body: DailyPostTaskResponse = {
      status: 'ok',
      result: run.result.status,
      ...(run.result.status === 'in_progress'
        ? {}
        : { postId: run.result.postId }),
    };
    return c.json(body, 200);
  });

  return scheduler;
}
