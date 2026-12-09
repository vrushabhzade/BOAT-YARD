import {
  collectErrors,
  ENTRY_UNKNOWN,
  modActionRequestSchema,
  NOT_MODERATOR,
  reportRequestSchema,
  SELF_REPORT,
  type ErrorResponse,
  type ModActionResponse,
  type ModQueueItem,
  type ModQueueResponse,
  type ReportResponse,
} from '../../shared/api';
import type { RemovedSet } from '../../shared/rules/select';
import type { ServerDeps } from '../deps';
import type { RedisPort, UserId } from '../ports';
import { isKeyId, keys, modQueueMember, parseModQueueMember } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { loadBest } from './best';
import { entryIdFor, resolveEntry } from './entries';
import { boatNameOf, loadRemoved as loadRemovedSet } from './leaderboard';
import { labelsFor } from './players';
import { checkRateLimit } from './rateLimit';

// Reporting and moderation (Req 18.1-18.5).
//
// Reporting. A player reports another player's entry on the current post by
// its opaque entryId (services/entries.ts). `report:{postId}:{userId}` is a
// hash reporterId → report time; the report and the queue write run in one
// transaction watching that hash, so a reporter counts once per entry
// however often they tap (Req 18.2). A report from a new reporter puts the
// entry in `modqueue` (member `{postId}:{userId}`, score the first report
// time) unless it is already queued, which keeps the earliest time, or
// already removed. Reports are limited to REPORT_RATE_LIMIT per player per
// minute, counted apart from submissions.
//
// Moderation. Every moderation route checks the caller's permissions first,
// with the documented getUserById → getModPermissionsForSubreddit call,
// before it reads or writes anything (Req 18.3, 18.5). The check runs once
// per request.
// - The queue lists the oldest reports first. Moderators see the same public
//   label as players (anonymous unless the player opted in), the Boat_Name,
//   the report count and the stored result: the Boat_Name is what can be
//   offensive, and Display_Name_Opt_In stays in force for everyone.
// - Remove marks the entry in `post:{postId}:removed` and takes it off the
//   queue. Leaderboards, Awards and Ghost_Boats (services/ghosts.ts) skip
//   removed entries at read time (Req 18.4); `isRemoved` and `loadRemoved`
//   here are the helpers for the community features.
// - Dismiss takes the entry off the queue only. The report hash is kept as
//   a record, so the players who already reported it cannot queue it again;
//   a report from a new player queues it again.

/** Moderator permissions that allow moderation (design "Verified platform facts"). */
export const MOD_PERMISSIONS: readonly string[] = ['all', 'posts'];

/** Reports allowed per player per minute. */
export const REPORT_RATE_LIMIT = 20;

/** Entries returned by GET /api/mod/queue. */
export const MOD_QUEUE_LIMIT = 50;

function isUserId(value: string): value is UserId {
  return value.startsWith('t2_') && isKeyId(value);
}

export type ModCheck =
  | { ok: true; userId: UserId; subredditName: string; permissions: string[] }
  | { ok: false; status: 401 | 403; body: ErrorResponse };

/**
 * The documented moderator check: getUserById(context.userId), then
 * getModPermissionsForSubreddit(context.subredditName), accepting `all` or
 * `posts`. Logged-out callers get 401; everyone else who is not a
 * moderator, including when the check itself fails, gets 403.
 */
export async function checkModerator(deps: ServerDeps): Promise<ModCheck> {
  const { userId, subredditName } = deps.context();
  if (userId === undefined || !isUserId(userId)) {
    return { ok: false, status: 401, body: { code: 'not_logged_in' } };
  }
  if (subredditName === undefined || subredditName === '') {
    return { ok: false, status: 403, body: { code: NOT_MODERATOR } };
  }
  try {
    const user = await deps.reddit.getUserById(userId);
    const permissions = user
      ? await user.getModPermissionsForSubreddit(subredditName)
      : [];
    if (!permissions.some((p) => MOD_PERMISSIONS.includes(p))) {
      return { ok: false, status: 403, body: { code: NOT_MODERATOR } };
    }
    return { ok: true, userId, subredditName, permissions: [...permissions] };
  } catch (error) {
    deps.log.error('moderation: moderator check failed', { error });
    return { ok: false, status: 403, body: { code: NOT_MODERATOR } };
  }
}

/** True when the caller is a moderator of the current subreddit. */
export async function isModerator(deps: ServerDeps): Promise<boolean> {
  return (await checkModerator(deps)).ok;
}

/** The players a Moderator removed from `postId`. Redis errors propagate. */
export async function loadRemoved(redis: RedisPort, postId: string): Promise<RemovedSet> {
  return loadRemovedSet(redis, postId);
}

/** True when a Moderator removed `userId`'s entry on `postId`. */
export async function isRemoved(
  redis: RedisPort,
  postId: string,
  userId: string
): Promise<boolean> {
  return (await redis.hGet(keys.postRemoved(postId), userId)) !== undefined;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/**
 * Records one report of `userId`'s entry on `postId` by `reporterId`.
 * Returns true when the reporter had already reported it (nothing changes).
 * Throws on Redis errors and TransactionConflictError.
 */
export async function recordReport(
  deps: Pick<ServerDeps, 'redis' | 'now'>,
  postId: string,
  userId: string,
  reporterId: string
): Promise<boolean> {
  const reportKey = keys.report(postId, userId);
  const member = modQueueMember(postId, userId);
  return withTransaction<boolean>(deps.redis, [reportKey], async (client) => {
    if ((await client.hGet(reportKey, reporterId)) !== undefined) return skip(true);
    const removed = await isRemoved(client, postId, userId);
    const queued = (await client.zScore(keys.modqueue(), member)) !== undefined;
    const now = deps.now();
    return commit(false, async (tx) => {
      await tx.hSet(reportKey, { [reporterId]: String(now) });
      if (!removed && !queued) {
        await tx.zAdd(keys.modqueue(), { member, score: now });
      }
    });
  });
}

type Outcome<T> =
  | { status: 200; body: T }
  | { status: 400 | 401 | 403 | 404 | 429 | 503; body: ErrorResponse };

function parseBody(rawBody: string): { ok: true; json: unknown } | { ok: false; body: ErrorResponse } {
  try {
    const json: unknown = JSON.parse(rawBody);
    return { ok: true, json };
  } catch {
    return { ok: false, body: { code: 'bad_request', message: 'Body is not JSON.' } };
  }
}

function badRequest(error: Parameters<typeof collectErrors>[0]): ErrorResponse {
  return {
    code: 'bad_request',
    message: collectErrors(error)
      .map((e) => `${e.path}: ${e.message}`)
      .join('; '),
  };
}

const STORAGE_UNAVAILABLE: ErrorResponse = {
  code: 'storage_unavailable',
  message: 'Saving is temporarily unavailable.',
};

const UNKNOWN_ENTRY: ErrorResponse = {
  code: ENTRY_UNKNOWN,
  message: 'That boat could not be found.',
};

/**
 * POST /api/report `{ entryId }`. Needs a logged-in user (401) and the post
 * (400). Unknown entries are 404, the player's own entry is 400
 * self_report, and too many reports in a minute are 429.
 */
export async function handleReport(
  deps: ServerDeps,
  rawBody: string
): Promise<Outcome<ReportResponse>> {
  const { userId, postId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      status: 401,
      body: { code: 'not_logged_in', message: 'Log in to Reddit to report a boat.' },
    };
  }
  if (postId === undefined || !isKeyId(postId)) {
    return {
      status: 400,
      body: { code: 'post_missing', message: 'This endpoint must be called from a Boat Yard post.' },
    };
  }
  const body = parseBody(rawBody);
  if (!body.ok) return { status: 400, body: body.body };
  const parsed = reportRequestSchema.safeParse(body.json);
  if (!parsed.success) return { status: 400, body: badRequest(parsed.error) };

  try {
    const limit = await checkRateLimit(
      deps.redis,
      userId,
      deps.now(),
      REPORT_RATE_LIMIT,
      keys.reportRateLimit
    );
    if (!limit.ok) {
      return {
        status: 429,
        body: { code: 'rate_limited', message: 'Slow down a moment.', retryAfter: limit.retryAfter },
      };
    }
    const target = await resolveEntry(deps.redis, postId, parsed.data.entryId);
    if (target === undefined) return { status: 404, body: UNKNOWN_ENTRY };
    if (target === userId) {
      return { status: 400, body: { code: SELF_REPORT, message: "You can't report your own boat." } };
    }
    const alreadyReported = await recordReport(deps, postId, target, userId);
    if (!alreadyReported) deps.log.info('report: entry reported', { postId, entryId: parsed.data.entryId });
    return { status: 200, body: { reported: true, alreadyReported } };
  } catch (error) {
    deps.log.error('report: Redis failure', { postId, error });
    return { status: 503, body: STORAGE_UNAVAILABLE };
  }
}

// ---------------------------------------------------------------------------
// Moderator review
// ---------------------------------------------------------------------------

/**
 * The oldest `limit` reported entries in the queue. Malformed members are
 * logged and skipped. Callers must have checked moderator permissions.
 * Redis errors propagate.
 */
export async function listQueue(
  deps: Pick<ServerDeps, 'redis' | 'log'>,
  limit: number = MOD_QUEUE_LIMIT
): Promise<ModQueueItem[]> {
  const { redis, log } = deps;
  if (limit <= 0) return [];
  const members = await redis.zRange(keys.modqueue(), 0, limit - 1, { by: 'rank' });
  const entries: Array<{ postId: string; userId: string; firstReportedAt: number }> = [];
  for (const member of members) {
    const parsed = parseModQueueMember(member.member);
    if (parsed === undefined || !parsed.postId.startsWith('t3_')) {
      log.error('moderation: malformed queue member; skipping it', { member: member.member });
      continue;
    }
    entries.push({ ...parsed, firstReportedAt: Math.max(0, Math.trunc(member.score)) });
  }

  const label = await labelsFor(deps, entries.map((e) => e.userId));
  const items: ModQueueItem[] = [];
  for (const entry of entries) {
    const { postId, userId } = entry;
    const reports = Object.keys(await redis.hGetAll(keys.report(postId, userId))).length;
    const best = await loadBest(redis, postId, userId, log);
    items.push({
      postId,
      entryId: await entryIdFor(redis, postId, userId),
      label: label(userId),
      boatName: boatNameOf(best),
      reports,
      firstReportedAt: entry.firstReportedAt,
      summary: best?.summary ?? null,
    });
  }
  return items;
}

/**
 * Removes `userId`'s entry on `postId`: marks it removed, then takes it off
 * the queue. Both writes are idempotent, so a failed call can be retried.
 */
export async function removeEntry(redis: RedisPort, postId: string, userId: string): Promise<void> {
  await redis.hSet(keys.postRemoved(postId), { [userId]: '1' });
  await redis.zRem(keys.modqueue(), [modQueueMember(postId, userId)]);
}

/** Takes `userId`'s entry on `postId` off the queue; the reports are kept. */
export async function dismissEntry(redis: RedisPort, postId: string, userId: string): Promise<void> {
  await redis.zRem(keys.modqueue(), [modQueueMember(postId, userId)]);
}

/** GET /api/mod/queue */
export async function handleModQueue(deps: ServerDeps): Promise<Outcome<ModQueueResponse>> {
  const mod = await checkModerator(deps);
  if (!mod.ok) return { status: mod.status, body: mod.body };
  try {
    return { status: 200, body: { items: await listQueue(deps) } };
  } catch (error) {
    deps.log.error('moderation: queue read failed', { error });
    return { status: 503, body: STORAGE_UNAVAILABLE };
  }
}

export type ModAction = 'remove' | 'dismiss';

/** POST /api/mod/remove and POST /api/mod/dismiss `{ postId, entryId }`. */
export async function handleModAction(
  deps: ServerDeps,
  action: ModAction,
  rawBody: string
): Promise<Outcome<ModActionResponse>> {
  const mod = await checkModerator(deps);
  if (!mod.ok) return { status: mod.status, body: mod.body };

  const body = parseBody(rawBody);
  if (!body.ok) return { status: 400, body: body.body };
  const parsed = modActionRequestSchema.safeParse(body.json);
  if (!parsed.success) return { status: 400, body: badRequest(parsed.error) };
  const { postId, entryId } = parsed.data;

  try {
    const userId = await resolveEntry(deps.redis, postId, entryId);
    if (userId === undefined) return { status: 404, body: UNKNOWN_ENTRY };
    if (action === 'remove') {
      await removeEntry(deps.redis, postId, userId);
    } else {
      await dismissEntry(deps.redis, postId, userId);
    }
    deps.log.info(`moderation: entry ${action === 'remove' ? 'removed' : 'dismissed'}`, {
      postId,
      entryId,
      moderator: mod.userId,
    });
    return { status: 200, body: { action: action === 'remove' ? 'removed' : 'dismissed' } };
  } catch (error) {
    deps.log.error('moderation: action failed', { postId, action, error });
    return { status: 503, body: STORAGE_UNAVAILABLE };
  }
}
