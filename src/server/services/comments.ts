import {
  COMMENT_FAILED,
  commentRequestSchema,
  CONFIRM_REQUIRED,
  NO_BEST,
  THREAD_BUSY,
  type BestResult,
  type CommentPreviewResponse,
  type CommentResponse,
  type ErrorResponse,
} from '../../shared/api';
import { checkName } from '../../shared/rules/nameFilter';
import type { FailureReason } from '../../shared/sim/types';
import { logWarn, type Logger, type ServerDeps } from '../deps';
import type { CommentId, CommentRef, PostId, RedisPort } from '../ports';
import { isKeyId, keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { loadBest } from './best';
import { loadPostConfig } from './config';
import { defaultNameFor } from './names';

// Score_Comments (Req 17.1-17.7), following the Devvit user-actions rules:
// a comment is posted only after an explicit tap and a confirmed preview,
// it is posted by the user (`runAs: 'USER'`), and it is a reply to one
// stickied Results_Thread comment per post. No game function depends on it.
//
// Results_Thread. `post:{postId}:thread` holds nothing, a claim
// `claim:{ms}` (with a TTL) while one request creates the thread, or the
// thread's comment id. It uses the same claim pattern as the Daily_Post
// (services/posts.ts): the winner of a transaction on the key posts the app
// comment on the post, stickies it with `distinguish(true)` and records the
// id; a sticky failure is logged and the thread stays unstickied
// (docs/platform-notes.md: unverified for the app account). If the comment
// cannot be posted, the claim is released (only while it is still ours) so a
// later request can retry. Requests that find another request's claim wait
// and re-check, then give up with ThreadBusyError. If a claim expired during
// a very slow submit and another thread got recorded first, the later
// thread is deleted and the recorded one is used, so the post converges on
// one thread.
//
// POST /api/comment `{ confirm: true }`. The body carries nothing else: the
// text comes only from the player's verified Best_Result on the post, its
// Boat_Name (run through the Name_Filter again, falling back to the
// generated default) and the post's Puzzle_Day from the Redis config
// (Req 17.6). GET /api/comment/preview returns the same text, so the player
// confirms exactly what gets posted.
//
// Spam limit: COMMENT_RATE_LIMIT confirmed comment requests per player per
// post per COMMENT_RATE_WINDOW_MS (fixed window). It is counted before the
// Reddit call, so failed attempts count too. Commenting the same Best_Result
// twice is allowed within the limit: a player may have deleted the first one.

/** Text of the app's Results_Thread comment. */
export const RESULTS_THREAD_TEXT =
  'Boat Yard results — reply with your raft! Tap "Comment my result" in the game to share yours.';

/** Marks a claim value in `post:{postId}:thread`. */
export const THREAD_CLAIM_PREFIX = 'claim:';
/** A claim older than this expires, so a crashed request cannot block the thread. */
export const THREAD_CLAIM_TTL_MS = 2 * 60 * 1000;
/** Re-checks of another request's claim before giving up. */
export const THREAD_WAIT_ATTEMPTS = 10;
/** Delay between those re-checks. 10 × 300 ms waits up to 3 s. */
export const THREAD_WAIT_MS = 300;

/** Confirmed comment requests allowed per player per post per window. */
export const COMMENT_RATE_LIMIT = 3;
export const COMMENT_RATE_WINDOW_MS = 10 * 60 * 1000;
const COMMENT_RATE_KEY_TTL_S = (2 * COMMENT_RATE_WINDOW_MS) / 1000;

/** Thrown when another request still holds the Results_Thread claim. */
export class ThreadBusyError extends Error {
  constructor(postId: string) {
    super(`Results_Thread of ${postId} is still being created`);
    this.name = 'ThreadBusyError';
  }
}

/** Thrown when Reddit refused a comment; the cause is the Reddit error. */
export class RedditCommentError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'RedditCommentError';
  }
}

function isPostId(value: string): value is PostId {
  return value.startsWith('t3_') && isKeyId(value);
}

function isCommentId(value: string): value is CommentId {
  return value.startsWith('t1_') && isKeyId(value);
}

// ---------------------------------------------------------------------------
// Comment text
// ---------------------------------------------------------------------------

/** Backslash-escapes Markdown punctuation so a Boat_Name renders as plain text. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_~[\]()#>!<|^{}+=-]/g, (ch) => `\\${ch}`);
}

const FAILURE_PHRASES: Readonly<Record<FailureReason, string>> = Object.freeze({
  sank: 'the raft sank',
  tipped_over: 'the raft tipped over',
  passenger_fell: 'a passenger fell off',
  out_of_time: 'the raft ran out of time',
});

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Boat_Name used in a comment: the stored name if it still passes the
 * Name_Filter, else the player's generated default.
 */
export function commentBoatName(record: BestResult, userId: string, postId: string): string {
  if (record.name !== undefined) {
    const checked = checkName(record.name);
    if (checked.ok) return checked.name;
  }
  return defaultNameFor(userId, postId);
}

/**
 * Score_Comment text from verified data only (Req 17.6): the stored
 * Best_Result's summary, the filtered Boat_Name and the Puzzle_Day.
 */
export function scoreCommentText(record: BestResult, boatName: string, day: string): string {
  const name = `"${escapeMarkdown(boatName)}"`;
  const { summary } = record;
  if (summary.outcome === 'success') {
    const passengers = plural(summary.delivered, 'passenger', 'passengers');
    const saved = Math.max(0, summary.moneySaved);
    return `🛶 ${name} delivered ${passengers} with ${saved} to spare on Boat Yard ${day}.`;
  }
  const what =
    summary.reason === undefined ? 'the voyage did not finish' : FAILURE_PHRASES[summary.reason];
  return `🛶 ${name} tried Boat Yard ${day}, but ${what}! Back to the yard.`;
}

// ---------------------------------------------------------------------------
// Results_Thread
// ---------------------------------------------------------------------------

export type ThreadDeps = Pick<ServerDeps, 'redis' | 'reddit' | 'now' | 'log' | 'sleep'>;

export type ThreadOptions = { waitAttempts?: number; waitMs?: number };

type ThreadValue =
  | { kind: 'empty' }
  | { kind: 'claim'; claim: string }
  | { kind: 'thread'; commentId: CommentId };

function parseThreadValue(postId: string, raw: string | undefined): ThreadValue {
  if (raw === undefined) return { kind: 'empty' };
  if (raw.startsWith(THREAD_CLAIM_PREFIX)) return { kind: 'claim', claim: raw };
  if (isCommentId(raw)) return { kind: 'thread', commentId: raw };
  throw new Error(`Unexpected value in ${keys.postThread(postId)}: ${JSON.stringify(raw)}`);
}

type ClaimOutcome =
  | { kind: 'exists'; commentId: CommentId }
  | { kind: 'claimed'; claim: string }
  | { kind: 'busy' };

async function claimThread(redis: RedisPort, postId: string, nowMs: number): Promise<ClaimOutcome> {
  const key = keys.postThread(postId);
  return withTransaction<ClaimOutcome>(redis, [key], async (client) => {
    const current = parseThreadValue(postId, await client.get(key));
    switch (current.kind) {
      case 'thread':
        return skip({ kind: 'exists', commentId: current.commentId });
      case 'claim':
        return skip({ kind: 'busy' });
      case 'empty': {
        const claim = `${THREAD_CLAIM_PREFIX}${nowMs}`;
        return commit({ kind: 'claimed', claim }, async (tx) => {
          await tx.set(key, claim, { expiration: new Date(nowMs + THREAD_CLAIM_TTL_MS) });
        });
      }
    }
  });
}

/** Deletes the claim if it is still ours. Never throws. */
async function releaseThreadClaim(deps: ThreadDeps, postId: string, claim: string): Promise<void> {
  const key = keys.postThread(postId);
  try {
    await withTransaction(deps.redis, [key], async (client) => {
      if ((await client.get(key)) !== claim) return skip(undefined);
      return commit(undefined, async (tx) => {
        await tx.del(key);
      });
    });
  } catch (error) {
    deps.log.error('Releasing the Results_Thread claim failed; it will expire', { postId, error });
  }
}

/** Deletes a comment this request created but cannot use. Never throws. */
async function deleteQuietly(log: Logger, comment: CommentRef, postId: string): Promise<void> {
  try {
    await comment.delete();
  } catch (error) {
    log.error('Deleting a duplicate Results_Thread comment failed', {
      postId,
      commentId: comment.id,
      error,
    });
  }
}

/**
 * Records the thread id unless another thread was recorded first, in which
 * case that one wins. Returns the id to use.
 */
async function recordThread(
  deps: ThreadDeps,
  postId: string,
  claim: string,
  commentId: CommentId
): Promise<CommentId> {
  const key = keys.postThread(postId);
  return withTransaction<CommentId>(deps.redis, [key], async (client) => {
    const current = parseThreadValue(postId, await client.get(key));
    if (current.kind === 'thread') return skip(current.commentId);
    if (current.kind === 'claim' && current.claim !== claim) {
      deps.log.error('Results_Thread claim was lost before the thread was recorded', {
        postId,
        commentId,
      });
    }
    // A plain SET also drops the claim's TTL.
    return commit(commentId, async (tx) => {
      await tx.set(key, commentId);
    });
  });
}

async function createClaimedThread(
  deps: ThreadDeps,
  postId: PostId,
  claim: string
): Promise<CommentId> {
  let comment: CommentRef;
  try {
    // No runAs: the Results_Thread is the app account's comment.
    comment = await deps.reddit.submitComment({ id: postId, text: RESULTS_THREAD_TEXT });
  } catch (error) {
    deps.log.error('Creating the Results_Thread failed; releasing the claim', { postId, error });
    await releaseThreadClaim(deps, postId, claim);
    throw new RedditCommentError('Creating the Results_Thread failed', error);
  }

  try {
    await comment.distinguish(true);
  } catch (error) {
    logWarn(deps.log, 'Stickying the Results_Thread failed; it stays unstickied', {
      postId,
      commentId: comment.id,
      error,
    });
  }

  let recorded: CommentId;
  try {
    recorded = await recordThread(deps, postId, claim, comment.id);
  } catch (error) {
    deps.log.error('Recording the Results_Thread failed; deleting the comment', {
      postId,
      commentId: comment.id,
      error,
    });
    await deleteQuietly(deps.log, comment, postId);
    throw error;
  }
  if (recorded !== comment.id) {
    logWarn(deps.log, 'Another Results_Thread was recorded first; deleting this one', {
      postId,
      kept: recorded,
      deleted: comment.id,
    });
    await deleteQuietly(deps.log, comment, postId);
    return recorded;
  }
  deps.log.info('Created the Results_Thread', { postId, commentId: comment.id });
  return comment.id;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The Results_Thread comment id of `postId`, creating and stickying the
 * thread at most once across concurrent requests (Req 17.5). Throws
 * RedditCommentError when Reddit refuses the thread comment (after
 * releasing the claim), ThreadBusyError when another request still holds
 * the claim after every re-check, and Redis errors as they are.
 */
export async function ensureResultsThread(
  deps: ThreadDeps,
  postId: PostId,
  options: ThreadOptions = {}
): Promise<CommentId> {
  const waitAttempts = options.waitAttempts ?? THREAD_WAIT_ATTEMPTS;
  const waitMs = options.waitMs ?? THREAD_WAIT_MS;
  const sleep = deps.sleep ?? defaultSleep;

  const known = parseThreadValue(postId, await deps.redis.get(keys.postThread(postId)));
  if (known.kind === 'thread') return known.commentId;

  for (let waited = 0; ; waited++) {
    const outcome = await claimThread(deps.redis, postId, deps.now());
    if (outcome.kind === 'exists') return outcome.commentId;
    if (outcome.kind === 'claimed') return createClaimedThread(deps, postId, outcome.claim);
    if (waited >= waitAttempts) throw new ThreadBusyError(postId);
    await sleep(waitMs);
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

type Outcome<T> =
  | { status: 200; body: T }
  | { status: 400 | 401 | 404 | 429 | 502 | 503; body: ErrorResponse };

const STORAGE_UNAVAILABLE: ErrorResponse = {
  code: 'storage_unavailable',
  message: 'Saving is temporarily unavailable.',
};

type CommentSource =
  | { ok: true; userId: string; postId: PostId; text: string }
  | { ok: false; outcome: Outcome<never> };

/** Auth, post and the verified data the comment is built from. */
async function loadCommentSource(deps: ServerDeps): Promise<CommentSource> {
  const { userId, postId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      ok: false,
      outcome: {
        status: 401,
        body: { code: 'not_logged_in', message: 'Log in to Reddit to comment your result.' },
      },
    };
  }
  if (postId === undefined || !isPostId(postId)) {
    return {
      ok: false,
      outcome: {
        status: 400,
        body: { code: 'post_missing', message: 'This endpoint must be called from a Boat Yard post.' },
      },
    };
  }
  const config = await loadPostConfig(deps.redis, postId, deps.log);
  if (config === undefined) {
    deps.log.error('comment: no PuzzleConfig stored for post', { postId });
    return {
      ok: false,
      outcome: { status: 404, body: { code: 'config_missing', message: "This puzzle can't load." } },
    };
  }
  const best = await loadBest(deps.redis, postId, userId, deps.log);
  if (best === undefined) {
    return {
      ok: false,
      outcome: { status: 404, body: { code: NO_BEST, message: 'Launch a raft first.' } },
    };
  }
  const text = scoreCommentText(best, commentBoatName(best, userId, postId), config.puzzleDay);
  return { ok: true, userId, postId, text };
}

/** GET /api/comment/preview: the exact text POST /api/comment would post. */
export async function handleCommentPreview(
  deps: ServerDeps
): Promise<Outcome<CommentPreviewResponse>> {
  try {
    const source = await loadCommentSource(deps);
    if (!source.ok) return source.outcome;
    return { status: 200, body: { text: source.text } };
  } catch (error) {
    deps.log.error('comment preview: Redis failure', { error });
    return { status: 503, body: STORAGE_UNAVAILABLE };
  }
}

type RateCheck = { ok: true } | { ok: false; retryAfter: number };

async function checkCommentRate(
  redis: RedisPort,
  postId: string,
  userId: string,
  nowMs: number
): Promise<RateCheck> {
  const window = Math.floor(nowMs / COMMENT_RATE_WINDOW_MS);
  const key = keys.commentRateLimit(postId, userId, window);
  const count = await redis.incrBy(key, 1);
  if (count === 1) await redis.expire(key, COMMENT_RATE_KEY_TTL_S);
  if (count <= COMMENT_RATE_LIMIT) return { ok: true };
  const nextStart = (window + 1) * COMMENT_RATE_WINDOW_MS;
  return { ok: false, retryAfter: Math.max(1, Math.ceil((nextStart - nowMs) / 1000)) };
}

function isConfirmed(rawBody: string): boolean {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return false;
  }
  return commentRequestSchema.safeParse(json).success;
}

const COMMENT_FAILED_BODY: ErrorResponse = {
  code: COMMENT_FAILED,
  message: "Couldn't post your comment. Try again later.",
};

/**
 * POST /api/comment `{ confirm: true }`. Any other body is 400
 * confirm_required and posts nothing (Req 17.3). Needs a logged-in user
 * (401), the post (400), its config (404 config_missing) and a stored
 * Best_Result (404 no_best). Too many requests are 429; a Reddit failure is
 * 502 comment_failed (Req 17.7); Redis errors and a busy thread are 503.
 */
export async function handleComment(
  deps: ServerDeps,
  rawBody: string
): Promise<Outcome<CommentResponse>> {
  // Auth first, so a logged-out caller always gets 401.
  const { userId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      status: 401,
      body: { code: 'not_logged_in', message: 'Log in to Reddit to comment your result.' },
    };
  }
  if (!isConfirmed(rawBody)) {
    return {
      status: 400,
      body: { code: CONFIRM_REQUIRED, message: 'Confirm the comment preview first.' },
    };
  }

  let source: Extract<CommentSource, { ok: true }>;
  let threadId: CommentId;
  try {
    const loaded = await loadCommentSource(deps);
    if (!loaded.ok) return loaded.outcome;
    source = loaded;
    const limit = await checkCommentRate(deps.redis, source.postId, source.userId, deps.now());
    if (!limit.ok) {
      return {
        status: 429,
        body: { code: 'rate_limited', message: 'Slow down a moment.', retryAfter: limit.retryAfter },
      };
    }
    threadId = await ensureResultsThread(deps, source.postId);
  } catch (error) {
    if (error instanceof RedditCommentError) return { status: 502, body: COMMENT_FAILED_BODY };
    if (error instanceof ThreadBusyError) {
      return {
        status: 503,
        body: { code: THREAD_BUSY, message: 'The results thread is being set up. Try again in a moment.' },
      };
    }
    deps.log.error('comment: Redis failure', { error });
    return { status: 503, body: STORAGE_UNAVAILABLE };
  }

  try {
    const reply = await deps.reddit.submitComment({
      id: threadId,
      text: source.text,
      runAs: 'USER',
    });
    deps.log.info('comment: Score_Comment posted', {
      postId: source.postId,
      threadId,
      commentId: reply.id,
    });
    return { status: 200, body: { commentId: reply.id } };
  } catch (error) {
    deps.log.error('comment: posting the Score_Comment failed', {
      postId: source.postId,
      threadId,
      error,
    });
    return { status: 502, body: COMMENT_FAILED_BODY };
  }
}
