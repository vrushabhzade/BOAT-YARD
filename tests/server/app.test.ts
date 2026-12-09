import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext } from '../../src/server/deps';
import { keys } from '../../src/server/redis/keys';
import { savePostConfig } from '../../src/server/services/config';
import { errorResponseSchema, initResponseSchema } from '../../src/shared/api';
import { LEVEL_HASHES } from '../../src/shared/levels';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { createManualClock, FakeRedis } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Integration tests for the server (tasks 3.3 and 4.3): the Hono app built
// with fakes and driven through app.request().

const DAY = '2026-01-05';
const DAY_MS = Date.UTC(2026, 0, 5, 15, 30);
const POST = 't3_post1';

function setup(context: Partial<RequestContext> = {}) {
  const redis = new FakeRedis();
  const reddit = new FakeReddit();
  const clock = createManualClock(DAY_MS);
  const ctx: RequestContext = {
    postId: POST,
    userId: 't2_player',
    subredditName: 'boat_yard_dev',
    ...context,
  };
  const logs: Array<{ level: 'info' | 'error'; message: string }> = [];
  const log: Logger = {
    info: (message) => logs.push({ level: 'info', message }),
    error: (message) => logs.push({ level: 'error', message }),
  };
  const app = createApp({
    redis,
    reddit,
    context: () => ctx,
    now: clock.now,
    log,
    sleep: async () => {},
  });
  return { app, redis, reddit, clock, ctx, logs };
}

async function json(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return body;
}

async function errorCode(response: Response): Promise<string> {
  return errorResponseSchema.parse(await json(response)).code;
}

describe('GET /api/init', () => {
  it('returns the PuzzleConfig stored for the post with player placeholders', async () => {
    const { app, redis } = setup();
    const config = resolvePuzzle(DAY);
    await savePostConfig(redis, POST, config);

    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await json(response));
    expect(body).toEqual({
      postId: POST,
      config,
      isToday: true,
      best: null,
      streak: { current: 0, longest: 0 },
      awards: [],
      showUsername: false,
      isModerator: false,
      hasSuccess: false,
      loggedIn: true,
    });
  });

  it('sets isToday from the injected clock', async () => {
    const { app, redis, clock } = setup();
    await savePostConfig(redis, POST, resolvePuzzle(DAY));

    clock.set(Date.UTC(2026, 0, 5, 23, 59, 59, 999));
    expect(
      initResponseSchema.parse(await json(await app.request('/api/init')))
        .isToday
    ).toBe(true);

    clock.set(Date.UTC(2026, 0, 6, 0, 0, 0));
    expect(
      initResponseSchema.parse(await json(await app.request('/api/init')))
        .isToday
    ).toBe(false);
  });

  it('still returns the config without a logged-in user, with loggedIn false', async () => {
    const { app, redis } = setup({ userId: undefined });
    await savePostConfig(redis, POST, resolvePuzzle(DAY));
    const writesBefore = redis.calls.length;

    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await json(response));
    expect(body.loggedIn).toBe(false);
    expect(body.config.levelId).toBe(1);
    // Only reads happened: the config and the public Award holders.
    expect(
      new Set(redis.calls.slice(writesBefore).map((c) => c.method))
    ).toEqual(new Set(['get', 'hGetAll', 'zRange']));
  });

  it('returns 404 config_missing when the post has no stored config', async () => {
    const { app, redis, logs } = setup();
    const response = await app.request('/api/init');
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('config_missing');
    expect(redis.keys()).toEqual([]);
    expect(logs.some((l) => l.level === 'error')).toBe(true);
  });

  it('treats an unreadable stored config as missing', async () => {
    const { app, redis } = setup();
    await redis.set(keys.postConfig(POST), '{"v":1,"levelId":9}');
    const response = await app.request('/api/init');
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe('config_missing');
  });

  it('ignores config values sent by the Client', async () => {
    const { app, redis } = setup();
    const config = resolvePuzzle(DAY);
    await savePostConfig(redis, POST, config);
    const response = await app.request('/api/init?budget=999&levelId=7', {
      headers: { 'X-Config': JSON.stringify({ ...config, budget: 999 }) },
    });
    expect(initResponseSchema.parse(await json(response)).config).toEqual(
      config
    );
  });

  it.each([undefined, 't3_bad:id'])(
    'returns 400 for the postId %j',
    async (postId) => {
      const { app } = setup({ postId });
      const response = await app.request('/api/init');
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe('post_missing');
    }
  );

  it('returns 503 storage_unavailable when the config read fails', async () => {
    const { app, redis } = setup();
    await savePostConfig(redis, POST, resolvePuzzle(DAY));
    redis.failNext('get');
    const response = await app.request('/api/init');
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe('storage_unavailable');
  });

  it('returns the config with empty player data and storageUnavailable when the Best_Result read fails', async () => {
    const { app, redis, logs } = setup();
    const config = resolvePuzzle(DAY);
    await savePostConfig(redis, POST, config);
    redis.failNext('hGet');
    const response = await app.request('/api/init');
    expect(response.status).toBe(200);
    const body = initResponseSchema.parse(await json(response));
    expect(body).toMatchObject({
      config,
      best: null,
      streak: { current: 0, longest: 0 },
      hasSuccess: false,
      loggedIn: true,
      storageUnavailable: true,
    });
    expect(logs.some((l) => l.level === 'error')).toBe(true);
  });
});

describe('POST /internal/menu/create-post', () => {
  it("creates today's post with the config in postData and stores it in Redis", async () => {
    const { app, redis, reddit, ctx } = setup({ postId: undefined });

    const response = await app.request('/internal/menu/create-post', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(200);

    expect(reddit.posts).toHaveLength(1);
    const [post] = reddit.posts;
    const config = resolvePuzzle(DAY);
    // 2026-01-05 is the Monday of ISO week 2.
    expect(config).toMatchObject({
      puzzleDay: DAY,
      levelId: 1,
      levelHash: LEVEL_HASHES[1],
      twist: 'logs',
      bonus: 'full_house',
      budget: 60,
    });
    expect(post?.opts).toMatchObject({
      subredditName: 'boat_yard_dev',
      title: `Boat Yard · ${DAY} · Level 1: Calm Creek`,
      entry: 'default',
      postData: config,
    });

    const postId = post?.id ?? '';
    expect(await redis.get(keys.dayPost(DAY))).toBe(postId);
    expect(
      JSON.parse((await redis.get(keys.postConfig(postId))) ?? 'null')
    ).toEqual(config);
    expect(await json(response)).toMatchObject({
      navigateTo: `https://www.reddit.com/r/boat_yard_dev/comments/${postId.slice(3)}/`,
      showToast: { appearance: 'success' },
    });

    // The new post loads through /api/init.
    ctx.postId = postId;
    const init = initResponseSchema.parse(
      await json(await app.request('/api/init'))
    );
    expect(init.config).toEqual(config);
    expect(init.postId).toBe(postId);
  });

  it('navigates to the existing post without creating another', async () => {
    const { app, reddit } = setup({ postId: undefined });
    await app.request('/internal/menu/create-post', { method: 'POST' });
    const response = await app.request('/internal/menu/create-post', {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    expect(reddit.posts).toHaveLength(1);
    expect(await json(response)).toEqual({
      navigateTo: 'https://www.reddit.com/r/boat_yard_dev/comments/fake1/',
      showToast: "Today's Boat Yard post already exists",
    });
  });

  it('shows a toast and leaves no claim when submitCustomPost fails', async () => {
    const { app, redis, reddit } = setup();
    reddit.failNext('submitCustomPost');
    const response = await app.request('/internal/menu/create-post', {
      method: 'POST',
    });
    expect(response.status).toBe(500);
    expect(await json(response)).toEqual({
      showToast: "Could not create today's post",
    });
    expect(redis.keys()).toEqual([]);
  });

  it('shows a toast while another run holds the claim', async () => {
    const { app, redis, reddit } = setup();
    await redis.set(keys.dayPost(DAY), `claim:${DAY_MS - 1000}`);
    const response = await app.request('/internal/menu/create-post', {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      showToast: "Today's post is being created. Try again in a minute.",
    });
    expect(reddit.posts).toEqual([]);
  });

  it('returns 400 without a subreddit in the context', async () => {
    const { app, reddit } = setup({ subredditName: undefined });
    const response = await app.request('/internal/menu/create-post', {
      method: 'POST',
    });
    expect(response.status).toBe(400);
    expect(reddit.posts).toEqual([]);
  });
});

describe('POST /internal/scheduler/daily-post', () => {
  const task = { method: 'POST', body: JSON.stringify({ name: 'daily-post' }) };

  it('creates the post for the UTC day of the run, then reports it exists', async () => {
    const { app, reddit, redis, clock } = setup({
      postId: undefined,
      userId: undefined,
    });
    // Three seconds after midnight UTC on Monday 2026-01-12.
    clock.set(Date.UTC(2026, 0, 12, 0, 0, 3));

    const first = await app.request('/internal/scheduler/daily-post', task);
    expect(first.status).toBe(200);
    expect(await json(first)).toEqual({
      status: 'ok',
      result: 'created',
      postId: 't3_fake1',
    });
    expect(reddit.posts.map((p) => p.opts.title)).toEqual([
      'Boat Yard · 2026-01-12 · Level 1: Calm Creek',
    ]);
    expect(await redis.get(keys.dayPost('2026-01-12'))).toBe('t3_fake1');
    expect(await redis.get(keys.dayPost(DAY))).toBeUndefined();

    const again = await app.request('/internal/scheduler/daily-post', task);
    expect(again.status).toBe(200);
    expect(await json(again)).toEqual({
      status: 'ok',
      result: 'exists',
      postId: 't3_fake1',
    });
    expect(reddit.posts).toHaveLength(1);
  });

  it('returns status error with 500 when creation fails', async () => {
    const { app, reddit, redis } = setup({
      postId: undefined,
      userId: undefined,
    });
    reddit.failNext('submitCustomPost');
    const response = await app.request('/internal/scheduler/daily-post', task);
    expect(response.status).toBe(500);
    expect(await json(response)).toEqual({ status: 'error' });
    expect(redis.keys()).toEqual([]);
  });
});

describe('POST /internal/triggers/on-app-install', () => {
  it("creates today's post", async () => {
    const { app, reddit, redis } = setup({ postId: undefined });
    const response = await app.request('/internal/triggers/on-app-install', {
      method: 'POST',
      body: JSON.stringify({ type: 'AppInstall' }),
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({});
    expect(reddit.posts).toHaveLength(1);
    expect(await redis.get(keys.dayPost(DAY))).toBe('t3_fake1');
  });

  it('still answers 200 and logs when creation fails', async () => {
    const { app, reddit, logs } = setup({ postId: undefined });
    reddit.failNext('submitCustomPost');
    const response = await app.request('/internal/triggers/on-app-install', {
      method: 'POST',
    });
    expect(response.status).toBe(200);
    expect(
      logs.some((l) => l.level === 'error' && l.message === 'Daily post failed')
    ).toBe(true);
  });
});
