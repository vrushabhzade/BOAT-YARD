import { Hono } from 'hono';
import { z } from 'zod';
import type { ErrorResponse } from '../../shared/api';
import {
  errorText,
  type DiagInfo,
  type DistinguishProbe,
  type ExecOutcome,
  type ExecProbe,
  type Probe,
} from '../../shared/diag';
import type { ServerDeps } from '../deps';
import type { CommentRef, PostId, RedisPort } from '../ports';
import { isKeyId, keys } from '../redis/keys';
import { checkModerator } from '../services/moderation';

// TEMPORARY (task 3.4): moderator-only playtest diagnostics, mounted at
// /api/diag. They answer the platform questions recorded in
// docs/platform-notes.md from one playtest session.
// TODO: remove this file, its mount in routes/api.ts, src/shared/diag.ts and
// the client Diagnostics panel in task 3.5 or 4.x.

const STICKY_TEST_TEXT =
  'Boat Yard diagnostics: sticky test (deleted automatically)';

function isPostId(value: string): value is PostId {
  return value.startsWith('t3_') && isKeyId(value);
}

const jsonValue = z.json();

/** A JSON-safe copy of `value`, or its string form when it is not JSON. */
function toJson(value: unknown): z.infer<typeof jsonValue> {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return null;
    const parsed = jsonValue.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : String(value);
  } catch {
    return String(value);
  }
}

async function probe(run: () => Promise<unknown>): Promise<Probe> {
  try {
    return { ok: true, value: toJson(await run()) };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

async function describeExec(run: () => Promise<unknown>): Promise<ExecOutcome> {
  try {
    const result = await run();
    if (result === null) return { kind: 'null' };
    if (Array.isArray(result)) {
      return {
        kind: 'array',
        length: result.length,
        json: JSON.stringify(toJson(result)),
      };
    }
    return {
      kind: 'other',
      type: result === undefined ? 'undefined' : typeof result,
      json: JSON.stringify(toJson(result)) ?? 'undefined',
    };
  } catch (error) {
    return { kind: 'threw', error: errorText(error) };
  }
}

/** Mirrors the commit check in redis/tx.ts for one queued command. */
function txWouldCommit(outcome: ExecOutcome): boolean {
  return outcome.kind === 'array' && outcome.length >= 1;
}

async function runExecProbe(redis: RedisPort, key: string): Promise<ExecProbe> {
  await redis.del(key);

  const control = await describeExec(async () => {
    const tx = await redis.watch(key);
    await tx.multi();
    await tx.set(key, 'control');
    return tx.exec();
  });
  const controlValue = (await redis.get(key)) ?? null;

  const conflict = await describeExec(async () => {
    const tx = await redis.watch(key);
    await redis.set(key, 'outside');
    await tx.multi();
    await tx.set(key, 'inside');
    return tx.exec();
  });
  const conflictValue = (await redis.get(key)) ?? null;

  await redis.del(key);
  return {
    control,
    controlValue,
    conflict,
    conflictValue,
    txTreatsControlAsCommitted: txWouldCommit(control),
    txTreatsConflictAsCommitted: txWouldCommit(conflict),
  };
}

export function createDiagRoutes(deps: ServerDeps): Hono {
  const diag = new Hono();

  diag.get('/', async (c) => {
    const mod = await checkModerator(deps);
    if (!mod.ok) return c.json(mod.body, mod.status);

    const ctx = deps.context();
    let redisConfigPresent = false;
    if (ctx.postId !== undefined && isKeyId(ctx.postId)) {
      try {
        redisConfigPresent =
          (await deps.redis.get(keys.postConfig(ctx.postId))) !== undefined;
      } catch (error) {
        deps.log.error('diag: Redis read failed', { error });
      }
    }

    const body: DiagInfo = {
      context: {
        postId: ctx.postId ?? null,
        userId: ctx.userId ?? null,
        subredditName: ctx.subredditName ?? null,
        username: ctx.username ?? null,
        appVersion: ctx.appVersion ?? null,
        postDataPresent: ctx.postData !== undefined && ctx.postData !== null,
        postData: ctx.postData === undefined ? null : toJson(ctx.postData),
      },
      getCurrentUsername: await probe(() => deps.reddit.getCurrentUsername()),
      getCurrentUser: await probe(async () => {
        const user = await deps.reddit.getCurrentUser();
        return user ? { id: user.id, username: user.username } : null;
      }),
      modPermissions: mod.permissions,
      redisConfigPresent,
    };
    deps.log.info('diag: info', body);
    return c.json(body, 200);
  });

  diag.post('/exec-probe', async (c) => {
    const mod = await checkModerator(deps);
    if (!mod.ok) return c.json(mod.body, mod.status);
    try {
      const body = await runExecProbe(deps.redis, `diag:exec-probe:${mod.userId}`);
      deps.log.info('diag: exec probe', body);
      return c.json(body, 200);
    } catch (error) {
      deps.log.error('diag: exec probe failed', { error });
      const body: ErrorResponse = { code: 'storage_unavailable', message: errorText(error) };
      return c.json(body, 503);
    }
  });

  diag.post('/distinguish', async (c) => {
    const mod = await checkModerator(deps);
    if (!mod.ok) return c.json(mod.body, mod.status);
    const { postId } = deps.context();
    if (postId === undefined || !isPostId(postId)) {
      const body: ErrorResponse = { code: 'post_missing' };
      return c.json(body, 400);
    }

    // Submitted without runAs, so it posts as the app account.
    let created: CommentRef | undefined;
    let submitComment: Probe;
    try {
      created = await deps.reddit.submitComment({ id: postId, text: STICKY_TEST_TEXT });
      submitComment = { ok: true, value: { id: created.id } };
    } catch (error) {
      submitComment = { ok: false, error: errorText(error) };
    }
    const comment = created;
    const skipped: Probe = { ok: false, error: 'skipped: no comment was created' };
    const body: DistinguishProbe = {
      submitComment,
      distinguish: comment
        ? await probe(async () => {
            await comment.distinguish(true);
            return 'distinguished and stickied';
          })
        : skipped,
      deleteComment: comment
        ? await probe(async () => {
            await comment.delete();
            return 'deleted';
          })
        : skipped,
    };
    deps.log.info('diag: distinguish probe', body);
    return c.json(body, 200);
  });

  return diag;
}
