import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Logger, RequestContext, ServerDeps } from '../../src/server/deps';
import type { UserId } from '../../src/server/ports';
import { keys } from '../../src/server/redis/keys';
import {
  COMMENT_RATE_LIMIT,
  COMMENT_RATE_WINDOW_MS,
  commentBoatName,
  ensureResultsThread,
  escapeMarkdown,
  RESULTS_THREAD_TEXT,
  scoreCommentText,
} from '../../src/server/services/comments';
import { savePostConfig } from '../../src/server/services/config';
import { defaultNameFor } from '../../src/server/services/names';
import {
  commentPreviewResponseSchema,
  commentResponseSchema,
  errorResponseSchema,
  type BestResult,
} from '../../src/shared/api';
import { requireLevel } from '../../src/shared/levels';
import { dayNumber } from '../../src/shared/rules/dates';
import { resolvePuzzle } from '../../src/shared/rules/rotation';
import { simulate, summarize } from '../../src/shared/sim/simulate';
import type { RaftDesign } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { createManualClock, FakeRedis, runInterleaved } from '../fakes/fakeRedis';
import { FakeReddit } from '../fakes/fakeReddit';

// Score_Comments (task 6.11, Req 17.2, 17.3, 17.5-17.7) through the Hono app
// built with the fakes. Level 1 on Monday 2026-01-05.

const DAY = '2026-01-05';
const POST = 't3_comments';
const SUBREDDIT = 'boat_yard_dev';
const LEVEL = requireLevel(1);
const CONFIG = resolvePuzzle(DAY);
const WORLD = resolveWorld(LEVEL, CONFIG);
const REF: RaftDesign = LEVEL.referenceSolutions.default;
const REF_SUMMARY = summarize(simulate(REF, WORLD));

const A: UserId = 't2_alice';

type LogEntry = { level: 'info' | 'warn' | 'error'; message: string };

function at(hour: number): number {
  return dayNumber(DAY) * 86_400_000 + hour * 3_600_000;
}

async function setup() {
  const clock = createManualClock(at(9));
  const redis = new FakeRedis({ now: clock.now });
  const reddit = new FakeReddit();
  reddit.setCurrentUser({ id: A, username: 'alice_rafts' });
  const ctx: RequestContext = { postId: POST, userId: A, subredditName: SUBREDDIT };
  const logs: LogEntry[] = [];
  const log: Logger = {
    info: (message) => logs.push({ level: 'info', message }),
    warn: (message) => logs.push({ level: 'warn', message }),
    error: (message) => logs.push({ level: 'error', message }),
  };
  const deps: ServerDeps = {
    redis,
    reddit,
    context: () => ctx,
    now: clock.now,
    log,
    sleep: async () => {},
  };
  const app = createApp(deps);
  await savePostConfig(redis, POST, CONFIG);

  const request = async (path: string, init?: RequestInit) => {
    const response = await app.request(path, init);
    const json: unknown = await response.json();
    return { status: response.status, json };
  };
  const postRaw = (path: string, body: string) =>
    request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  const postJson = (path: string, body: unknown) => postRaw(path, JSON.stringify(body));

  /** Stores a verified Best_Result through the real submit route. */
  const play = async (name?: string) => {
    const { status } = await postJson('/api/submit', {
      design: REF,
      clientSummary: REF_SUMMARY,
      ...(name === undefined ? {} : { name }),
    });
    expect(status).toBe(200);
  };

  const preview = async () => {
    const { status, json } = await request('/api/comment/preview');
    expect(status).toBe(200);
    return commentPreviewResponseSchema.parse(json).text;
  };

  const errorCode = (json: unknown) => errorResponseSchema.parse(json).code;

  return { deps, redis, reddit, ctx, clock, logs, request, postRaw, postJson, play, preview, errorCode };
}

describe('Score_Comment text (Req 17.6)', () => {
  const record = (summary: BestResult['summary']): BestResult => ({
    design: REF,
    summary,
    name: 'Soggy Tub',
    submittedAt: at(9),
    onDay: true,
  });

  it('describes a Success from the verified summary, name and day', () => {
    expect(scoreCommentText(record(REF_SUMMARY), 'Soggy Tub', DAY)).toBe(
      `🛶 "Soggy Tub" delivered ${REF_SUMMARY.delivered} passengers with ${REF_SUMMARY.moneySaved} to spare on Boat Yard ${DAY}.`
    );
  });

  it('describes a Failure with its reason', () => {
    const failed = record({ ...REF_SUMMARY, outcome: 'failure', reason: 'sank', delivered: 0 });
    expect(scoreCommentText(failed, 'Soggy Tub', DAY)).toBe(
      `🛶 "Soggy Tub" tried Boat Yard ${DAY}, but the raft sank! Back to the yard.`
    );
  });

  it('escapes Markdown in the Boat_Name', () => {
    expect(escapeMarkdown('Go! *Fast*_~[x](y)')).toBe('Go\\! \\*Fast\\*\\_\\~\\[x\\]\\(y\\)');
  });

  it('falls back to the default name when the stored name no longer passes the filter', () => {
    const bad = { ...record(REF_SUMMARY), name: 'see www.spam.com' };
    expect(commentBoatName(bad, A, POST)).toBe(defaultNameFor(A, POST));
    expect(commentBoatName(record(REF_SUMMARY), A, POST)).toBe('Soggy Tub');
  });
});

describe('GET /api/comment/preview', () => {
  it('needs a logged-in player with a Best_Result', async () => {
    const t = await setup();
    t.ctx.userId = undefined;
    const loggedOut = await t.request('/api/comment/preview');
    expect(loggedOut.status).toBe(401);

    t.ctx.userId = A;
    const none = await t.request('/api/comment/preview');
    expect(none.status).toBe(404);
    expect(t.errorCode(none.json)).toBe('no_best');
  });

  it('returns the text built from the stored Best_Result', async () => {
    const t = await setup();
    await t.play('My Raft');
    expect(await t.preview()).toBe(
      `🛶 "My Raft" delivered 2 passengers with ${REF_SUMMARY.moneySaved} to spare on Boat Yard ${DAY}.`
    );
    expect(t.reddit.comments).toEqual([]);
  });
});

describe('POST /api/comment', () => {
  it('posts nothing without exactly { confirm: true } (Req 17.3)', async () => {
    const t = await setup();
    await t.play('My Raft');
    for (const body of [
      '',
      'not json',
      '{}',
      '{"confirm":false}',
      '{"confirm":"true"}',
      '{"confirm":true,"text":"Buy my stuff"}',
    ]) {
      const { status, json } = await t.postRaw('/api/comment', body);
      expect(status).toBe(400);
      expect(t.errorCode(json)).toBe('confirm_required');
    }
    expect(t.reddit.comments).toEqual([]);
    expect(await t.redis.get(keys.postThread(POST))).toBeUndefined();
  });

  it('rejects a logged-out caller and a player without a Best_Result', async () => {
    const t = await setup();
    t.ctx.userId = undefined;
    expect((await t.postJson('/api/comment', { confirm: true })).status).toBe(401);
    t.ctx.userId = A;
    const none = await t.postJson('/api/comment', { confirm: true });
    expect(none.status).toBe(404);
    expect(t.errorCode(none.json)).toBe('no_best');
    expect(t.reddit.comments).toEqual([]);
  });

  it('creates and stickies the Results_Thread once and replies to it as the user with the previewed text (Req 17.2, 17.5)', async () => {
    const t = await setup();
    await t.play('My Raft');
    const text = await t.preview();

    const first = await t.postJson('/api/comment', { confirm: true });
    expect(first.status).toBe(200);
    const second = await t.postJson('/api/comment', { confirm: true });
    expect(second.status).toBe(200);

    const [thread, ...replies] = t.reddit.comments;
    expect(thread).toMatchObject({
      parentId: POST,
      runAs: 'APP',
      text: RESULTS_THREAD_TEXT,
      distinguished: { sticky: true },
    });
    expect(t.reddit.comments.filter((c) => c.parentId === POST)).toHaveLength(1);
    expect(replies).toHaveLength(2);
    for (const reply of replies) {
      expect(reply).toMatchObject({ parentId: thread?.id, runAs: 'USER', text });
    }
    expect(commentResponseSchema.parse(first.json).commentId).toBe(replies[0]?.id);
    expect(await t.redis.get(keys.postThread(POST))).toBe(thread?.id);
  });

  it('keeps working with an unstickied thread when distinguish fails', async () => {
    const t = await setup();
    await t.play();
    t.reddit.failNext('distinguish', new Error('not allowed'));

    const { status } = await t.postJson('/api/comment', { confirm: true });
    expect(status).toBe(200);
    const [thread, reply] = t.reddit.comments;
    expect(thread?.distinguished).toBeUndefined();
    expect(reply).toMatchObject({ parentId: thread?.id, runAs: 'USER' });
    expect(t.logs.some((l) => l.level === 'warn' && /unstickied/.test(l.message))).toBe(true);
  });

  it('returns 502 and releases the claim when the thread cannot be created (Req 17.7)', async () => {
    const t = await setup();
    await t.play();
    t.reddit.failNext('submitComment', new Error('reddit down'));

    const failed = await t.postJson('/api/comment', { confirm: true });
    expect(failed.status).toBe(502);
    expect(t.errorCode(failed.json)).toBe('comment_failed');
    expect(t.reddit.comments).toEqual([]);
    expect(await t.redis.get(keys.postThread(POST))).toBeUndefined();

    const retry = await t.postJson('/api/comment', { confirm: true });
    expect(retry.status).toBe(200);
    expect(t.reddit.comments).toHaveLength(2);
  });

  it('returns 502 and keeps the thread when the reply fails', async () => {
    const t = await setup();
    await t.play();
    const stop = t.reddit.failWhen((call) => {
      const [opts] = call.args;
      return call.method === 'submitComment' &&
        typeof opts === 'object' &&
        opts !== null &&
        'runAs' in opts &&
        opts.runAs === 'USER'
        ? new Error('user comment refused')
        : undefined;
    });

    const failed = await t.postJson('/api/comment', { confirm: true });
    stop();
    expect(failed.status).toBe(502);
    expect(t.errorCode(failed.json)).toBe('comment_failed');
    expect(t.reddit.comments).toHaveLength(1);
    expect(await t.redis.get(keys.postThread(POST))).toBe(t.reddit.comments[0]?.id);
  });

  it(`allows ${COMMENT_RATE_LIMIT} comments per player per post every 10 minutes`, async () => {
    const t = await setup();
    await t.play();
    for (let i = 0; i < COMMENT_RATE_LIMIT; i++) {
      expect((await t.postJson('/api/comment', { confirm: true })).status).toBe(200);
    }
    const limited = await t.postJson('/api/comment', { confirm: true });
    expect(limited.status).toBe(429);
    expect(errorResponseSchema.parse(limited.json).retryAfter).toBeGreaterThan(0);
    expect(t.reddit.comments.filter((c) => c.runAs === 'USER')).toHaveLength(COMMENT_RATE_LIMIT);

    t.clock.advance(COMMENT_RATE_WINDOW_MS);
    expect((await t.postJson('/api/comment', { confirm: true })).status).toBe(200);
  });

  it('returns 503 when Redis fails', async () => {
    const t = await setup();
    await t.play();
    t.redis.failNext('get', new Error('redis down'));
    const { status, json } = await t.postJson('/api/comment', { confirm: true });
    expect(status).toBe(503);
    expect(t.errorCode(json)).toBe('storage_unavailable');
    expect(t.reddit.comments).toEqual([]);
  });
});

describe('ensureResultsThread under concurrency (Req 17.5)', () => {
  it('creates exactly one thread for concurrent requests under any interleaving', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const t = await setup();
      const run = (client: FakeRedis) =>
        ensureResultsThread({ ...t.deps, redis: client }, POST, { waitAttempts: 1000 });
      const { results } = await runInterleaved(t.redis, [run, run, run], { seed });

      const ids = results.map((r) => (r.status === 'fulfilled' ? r.value : undefined));
      const threads = t.reddit.comments.filter((c) => c.parentId === POST);
      expect(threads, `seed ${seed}`).toHaveLength(1);
      expect(ids, `seed ${seed}`).toEqual([threads[0]?.id, threads[0]?.id, threads[0]?.id]);
      expect(threads[0]?.distinguished).toEqual({ sticky: true });
      expect(await t.redis.get(keys.postThread(POST))).toBe(threads[0]?.id);
    }
  });
});
