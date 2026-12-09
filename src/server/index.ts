import { serve } from '@hono/node-server';
import {
  context,
  createServer,
  getServerPort,
  reddit,
  redis,
} from '@devvit/web/server';
import { createApp } from './app';
import { consoleLogger } from './deps';

const app = createApp({
  redis,
  reddit,
  context: () => ({
    postId: context.postId,
    userId: context.userId,
    subredditName: context.subredditName,
    // Used by POST /api/settings (task 6.7) and /api/diag.
    username: context.username,
    // TEMPORARY (task 3.4): for /api/diag only.
    postData: context.postData,
    appVersion: context.appVersion,
  }),
  now: () => Date.now(),
  log: consoleLogger,
});

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});
