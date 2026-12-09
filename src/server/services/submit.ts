import {
  collectErrors,
  submitRequestSchema,
  type BestResult,
  type ErrorResponse,
  type StreakView,
  type SubmitResponse,
} from '../../shared/api';
import { canonicalJson, getLevel, LEVEL_HASHES } from '../../shared/levels';
import { puzzleDayOf } from '../../shared/rules/dates';
import { validateDesign } from '../../shared/rules/validate';
import { simulate, summarize } from '../../shared/sim/simulate';
import type {
  Level,
  PuzzleConfig,
  RaftDesign,
  RunSummary,
} from '../../shared/sim/types';
import { resolveWorld } from '../../shared/sim/world';
import { logWarn, type ServerDeps } from '../deps';
import { isKeyId } from '../redis/keys';
import { offerBest } from './best';
import { loadPostConfig } from './config';
import { defaultNameFor, nameRejectedBody, resolveRequestedName } from './names';
import { checkRateLimit } from './rateLimit';
import { streakHook } from './streaks';
import { awardsHook } from './awards';
import { leaderboardHook } from './leaderboard';

// POST /api/submit (Req 8.1, 8.4, 8.5, 9.1-9.7, 12.1, 23.6).
//
// Steps, in order:
// 1. Auth: a logged-in user (401 not_logged_in) on a Boat Yard post
//    (400 post_missing).
// 2. Rate limit: 30 per player per minute window (429 rate_limited with
//    retryAfter). Counted before parsing, so malformed bodies count too.
// 3. Parse: JSON, then the strict zod SubmitRequest schema (400 bad_request).
//    The schema is strict, so a Client-sent `config` field is rejected.
//    Then the Boat_Name goes through the Name_Filter (services/names.ts):
//    a rejected name is 400 name_rejected and nothing is stored.
// 4. Config: only the Redis copy (404 config_missing). The shipped Level must
//    still be the one the post was created with (409 level_mismatch).
// 5. Validate against that config and Level (400 with the RuleCode and
//    cells). Nothing is stored for an invalid design.
// 6. Simulate on the Server; only this result is stored. A differing
//    clientSummary is logged as a mismatch.
// 7. Best_Result and wins (services/best.ts).
// 8. SUBMIT_HOOKS: Streaks (services/streaks.ts); later tasks plug the
//    Daily_Leaderboard (6.1) and Awards (6.3) in here.
//
// Launches are unlimited (Req 8.1): only the rate limit can refuse a valid
// design. Any Redis failure, including a transaction that keeps conflicting,
// returns 503 storage_unavailable and is logged; the Client keeps its local
// result (Req 23.6). Errors thrown by hooks map the same way, even though the
// Best_Result is already stored by then.

/** Everything a hook needs about one verified submission. */
export type VerifiedSubmission = {
  postId: string;
  userId: string;
  config: PuzzleConfig;
  level: Level;
  /**
   * The record built from this submission (stored only if it improved). Its
   * `name` is the entered name only; `best.name` is the stored Boat_Name.
   */
  record: BestResult;
  /** The player's Best_Result after this submission. */
  best: BestResult;
  improved: boolean;
  /** True when submitted during the post's Puzzle_Day. */
  onDay: boolean;
};

/** Fields a hook may add to the response. Later hooks override earlier ones. */
export type SubmitHookResult = { streak?: StreakView; rank?: number };

/**
 * Runs after the Best_Result is stored. Throw to fail the request with 503;
 * Redis errors should simply propagate.
 */
export type SubmitHook = (
  deps: ServerDeps,
  submission: VerifiedSubmission
) => Promise<SubmitHookResult>;

/**
 * Hooks run in order for every verified submission. Each hook checks its own
 * conditions (for example `onDay` and a Success outcome).
 * TODO(6.1): Daily_Leaderboard. TODO(6.3): Awards.
 */
export const SUBMIT_HOOKS: readonly SubmitHook[] = [streakHook, leaderboardHook, awardsHook];

export type SubmitErrorStatus = 400 | 401 | 404 | 409 | 429 | 503;

export type SubmitOutcome =
  | { status: 200; body: SubmitResponse }
  | { status: SubmitErrorStatus; body: ErrorResponse };

function fail(status: SubmitErrorStatus, body: ErrorResponse): SubmitOutcome {
  return { status, body };
}

/** Thrown by `storage` so the top level can answer 503. */
class StorageFailure extends Error {
  constructor(stage: string, cause: unknown) {
    super(`Redis failure during ${stage}`, { cause });
    this.name = 'StorageFailure';
  }
}

async function storage<T>(
  deps: ServerDeps,
  stage: string,
  detail: Record<string, unknown>,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    deps.log.error(`submit: ${stage} failed`, { ...detail, error });
    throw new StorageFailure(stage, error);
  }
}

const MAX_REPORTED_PARSE_ERRORS = 5;

/** The design as stored: without its own name, which is kept on the record. */
function storedDesign(design: RaftDesign): RaftDesign {
  const { name, ...rest } = design;
  return rest;
}

function buildRecord(
  design: RaftDesign,
  summary: RunSummary,
  name: string | undefined,
  submittedAt: number,
  onDay: boolean
): BestResult {
  return {
    design: storedDesign(design),
    summary,
    ...(name === undefined ? {} : { name }),
    submittedAt,
    onDay,
  };
}

async function runSubmit(
  deps: ServerDeps,
  rawBody: string,
  hooks: readonly SubmitHook[]
): Promise<SubmitOutcome> {
  // 1. Auth
  const { userId, postId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return fail(401, {
      code: 'not_logged_in',
      message: 'Log in to Reddit to save your result.',
    });
  }
  if (postId === undefined || !isKeyId(postId)) {
    return fail(400, {
      code: 'post_missing',
      message: 'This endpoint must be called from a Boat Yard post.',
    });
  }
  const detail = { postId, userId };
  const now = deps.now();

  // 2. Rate limit
  const limit = await storage(deps, 'rate limit', detail, () =>
    checkRateLimit(deps.redis, userId, now)
  );
  if (!limit.ok) {
    return fail(429, {
      code: 'rate_limited',
      message: 'Slow down a moment.',
      retryAfter: limit.retryAfter,
    });
  }

  // 3. Parse
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return fail(400, { code: 'bad_request', message: 'Body is not JSON.' });
  }
  const parsed = submitRequestSchema.safeParse(json);
  if (!parsed.success) {
    const errors = collectErrors(parsed.error).slice(0, MAX_REPORTED_PARSE_ERRORS);
    return fail(400, {
      code: 'bad_request',
      message: errors.map((e) => `${e.path}: ${e.message}`).join('; '),
    });
  }
  const request = parsed.data;

  // 3b. Boat_Name: the request name wins over the design's own name. A
  // rejected name stores nothing (Req 16.3-16.5).
  const requested = resolveRequestedName(request.name ?? request.design.name);
  if (requested.kind === 'rejected') {
    return fail(400, nameRejectedBody(requested.reason));
  }

  // 4. Config from Redis only, and the Level it was created with
  const config = await storage(deps, 'config read', detail, () =>
    loadPostConfig(deps.redis, postId, deps.log)
  );
  if (config === undefined) {
    deps.log.error('submit: no PuzzleConfig stored for post', detail);
    return fail(404, { code: 'config_missing', message: "This puzzle can't load." });
  }
  const level = getLevel(config.levelId);
  const shippedHash = LEVEL_HASHES[config.levelId];
  if (level === undefined || shippedHash !== config.levelHash) {
    deps.log.error('submit: post config does not match the shipped Level', {
      ...detail,
      levelId: config.levelId,
      stored: config.levelHash,
      shipped: shippedHash ?? null,
    });
    return fail(409, {
      code: 'level_mismatch',
      message: "This puzzle's Level is not available.",
    });
  }
  const world = resolveWorld(level, config);
  if (world.budget !== config.budget) {
    deps.log.error('submit: post config Budget does not match its Level', {
      ...detail,
      stored: config.budget,
      derived: world.budget,
    });
    return fail(409, {
      code: 'level_mismatch',
      message: "This puzzle's Level is not available.",
    });
  }

  // 5. Validate
  const validation = validateDesign(request.design, config, level);
  if (!validation.ok) {
    return fail(400, {
      code: validation.code,
      ...(validation.cells === undefined ? {} : { cells: validation.cells }),
    });
  }

  // 6. Simulate on the Server; the Client summary is only compared
  const summary = summarize(simulate(request.design, world));
  if (canonicalJson(request.clientSummary) !== canonicalJson(summary)) {
    logWarn(deps.log, 'mismatch', {
      postId,
      userId,
      client: request.clientSummary,
      server: summary,
    });
  }

  // 7. Best_Result and wins
  const onDay = config.puzzleDay === puzzleDayOf(now);
  const name = requested.kind === 'name' ? requested.name : undefined;
  const record = buildRecord(request.design, summary, name, now, onDay);
  // Without an entered name, an improving record keeps the stored name or
  // gets the player's generated default (Req 16.6).
  const update = await storage(deps, 'best result update', detail, () =>
    offerBest(
      deps.redis,
      postId,
      userId,
      record,
      deps.log,
      defaultNameFor(userId, postId)
    )
  );

  // 8. Hooks
  const submission: VerifiedSubmission = {
    postId,
    userId,
    config,
    level,
    record,
    best: update.best,
    improved: update.improved,
    onDay,
  };
  let streak: StreakView | null = null;
  let rank: number | null = null;
  for (const hook of hooks) {
    const added = await storage(deps, 'submit hook', detail, () =>
      hook(deps, submission)
    );
    if (added.streak !== undefined) streak = added.streak;
    if (added.rank !== undefined) rank = added.rank;
  }

  return {
    status: 200,
    body: {
      summary,
      best: update.best,
      improved: update.improved,
      streak,
      rank,
    },
  };
}

/**
 * Handles one submission. `rawBody` is the request body text. Never throws
 * for Redis failures (they become 503); other unexpected errors propagate.
 */
export async function handleSubmit(
  deps: ServerDeps,
  rawBody: string,
  hooks: readonly SubmitHook[] = SUBMIT_HOOKS
): Promise<SubmitOutcome> {
  try {
    return await runSubmit(deps, rawBody, hooks);
  } catch (error) {
    if (error instanceof StorageFailure) {
      return fail(503, {
        code: 'storage_unavailable',
        message: 'Saving is temporarily unavailable.',
      });
    }
    throw error;
  }
}
