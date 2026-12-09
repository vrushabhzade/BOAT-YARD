import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { RequestContext } from '../../src/server/deps';
import { savePostConfig } from '../../src/server/services/config';
import { errorResponseSchema } from '../../src/shared/api';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import {
  diagInfoSchema,
  distinguishProbeSchema,
  execProbeSchema,
} from '../../src/shared/diag';
import { createManualClock, FakeRedis, type ExecConflictMode } from '../fakes/fakeRedis';
import { FakeReddit, type FakeUserInit } from '../fakes/fakeReddit';

// TEMPORARY (task 3.4): tests for the moderator-only playtest diagnostics.
// TODO: remove with src/server/routes/diag.ts.

const POST = 't3_post1';
const MOD: FakeUserInit = { id: 't2_mod', username: 'boat_mod' };
const ROUTES: ReadonlyArray<[string, string]> = [
  ['GET', '/api/diag'],
  ['POST', '/api/diag/exec-probe'],
  ['POST', '/api/diag/distinguish'],
];
const MODES: readonly ExecConflictMode[] = ['empty', 'null', 'throw'];

function setup(
  options: { moderator?: boolean; execConflict?: ExecConflictMode; context?: Partial<RequestContext> } = {}
) {
  const redis = new FakeRedis(
    options.execConflict === undefined ? {} : { execConflict: options.execConflict }
  );
  const reddit = new FakeReddit();
  reddit.setCurrentUser(MOD);
  if (options.moderator ?? true) reddit.setModerator(MOD.id, ['all'], 'boat_yard_dev');
  const ctx: RequestContext = {
    postId: POST,
    userId: MOD.id,
    subredditName: 'boat_yard_dev',
    postData: { levelId: 1, puzzleDay: '2026-01-05' },
    username: MOD.username,
    appVersion: '0.0.1',
    ...options.context,
  };
  const app = createApp({
    redis,
    reddit,
    context: () => ctx,
    now: createManualClock(Date.UTC(2026, 0, 5)).now,
    log: { info: () => {}, error: () => {} },
  });
  return { app, redis, reddit };
}

async function json(response: Response): Promise<unknown> {
  const body: unknown = await response.json();
  return body;
}

describe('/api/diag', () => {
  it('returns 403 for a non-moderator and 401 without a user', async () => {
    const notMod = setup({ moderator: false });
    for (const [method, path] of ROUTES) {
      const response = await notMod.app.request(path, { method });
      expect(response.status).toBe(403);
      expect(errorResponseSchema.parse(await json(response)).code).toBe('not_moderator');
    }
    expect(notMod.reddit.comments).toEqual([]);

    const loggedOut = setup({ context: { userId: undefined } });
    expect((await loggedOut.app.request('/api/diag')).status).toBe(401);
  });

  it('reports the server context, postData and username for a moderator', async () => {
    const { app, redis } = setup();
    await savePostConfig(redis, POST, resolvePuzzle('2026-01-05'));
    const response = await app.request('/api/diag');
    expect(response.status).toBe(200);
    const body = diagInfoSchema.parse(await json(response));
    expect(body.context).toEqual({
      postId: POST,
      userId: MOD.id,
      subredditName: 'boat_yard_dev',
      username: MOD.username,
      appVersion: '0.0.1',
      postDataPresent: true,
      postData: { levelId: 1, puzzleDay: '2026-01-05' },
    });
    expect(body.getCurrentUsername).toEqual({ ok: true, value: MOD.username });
    expect(body.modPermissions).toEqual(['all']);
    expect(body.redisConfigPresent).toBe(true);
  });

  it.each(MODES)(
    'describes exec for a commit and for a conflict (fake mode %s) and cleans up',
    async (mode) => {
      const { app, redis } = setup({ execConflict: mode });
      const response = await app.request('/api/diag/exec-probe', { method: 'POST' });
      expect(response.status).toBe(200);
      const body = execProbeSchema.parse(await json(response));
      expect(body.control.kind).toBe('array');
      expect(body.controlValue).toBe('control');
      expect(body.txTreatsControlAsCommitted).toBe(true);
      expect(body.conflict.kind).toBe(
        mode === 'empty' ? 'array' : mode === 'null' ? 'null' : 'threw'
      );
      expect(body.conflictValue).toBe('outside');
      expect(body.txTreatsConflictAsCommitted).toBe(false);
      expect(redis.keys()).toEqual([]);
    }
  );

  it('posts a comment as the app, stickies it and deletes it', async () => {
    const { app, reddit } = setup();
    const response = await app.request('/api/diag/distinguish', { method: 'POST' });
    expect(response.status).toBe(200);
    const body = distinguishProbeSchema.parse(await json(response));
    expect(body.submitComment.ok).toBe(true);
    expect(body.distinguish).toEqual({ ok: true, value: 'distinguished and stickied' });
    expect(body.deleteComment).toEqual({ ok: true, value: 'deleted' });
    expect(reddit.distinguishCalls).toEqual([{ commentId: 't1_fake1', makeSticky: true }]);
    const submit = reddit.calls.find((c) => c.method === 'submitComment');
    expect(submit?.args[0]).toMatchObject({ id: POST });
    expect(submit?.args[0]).not.toHaveProperty('runAs');
    expect(reddit.comments).toEqual([]);
  });

  it('reports a distinguish failure and still deletes the comment', async () => {
    const { app, reddit } = setup();
    reddit.failNext('distinguish', new Error('403 Forbidden'));
    const body = distinguishProbeSchema.parse(
      await json(await app.request('/api/diag/distinguish', { method: 'POST' }))
    );
    expect(body.distinguish).toEqual({ ok: false, error: 'Error: 403 Forbidden' });
    expect(body.deleteComment.ok).toBe(true);
    expect(reddit.comments).toEqual([]);
  });
});
