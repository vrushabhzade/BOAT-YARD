import type { z } from 'zod';
import {
  commentPreviewResponseSchema,
  commentResponseSchema,
  errorResponseSchema,
  ghostsResponseSchema,
  type CommentPreviewResponse,
  type CommentRequest,
  type CommentResponse,
  initResponseSchema,
  leaderboardResponseSchema,
  modActionResponseSchema,
  modQueueResponseSchema,
  renameResponseSchema,
  reportResponseSchema,
  settingsResponseSchema,
  submitResponseSchema,
  type AwardHolder,
  type GhostsResponse,
  type InitResponse,
  type LeaderboardResponse,
  type ModActionRequest,
  type ModActionResponse,
  type ModQueueResponse,
  type RenameRequest,
  type ReportRequest,
  type ReportResponse,
  type SettingsRequest,
  type SubmitRequest,
  type SubmitResponse,
} from '../shared/api';
import type { Cell } from '../shared/sim/types';

// Calls to the Boat Yard server. In a Devvit web view, relative `/api/...`
// requests go to this app's server with the post and user context attached.

/** The subset of `fetch` the Client uses; injectable for tests. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type InitResult =
  | { ok: true; init: InitResponse }
  | { ok: false; code: string; status: number };

export type InitLoader = () => Promise<InitResult>;

const browserFetch: FetchLike = (input, init) => fetch(input, init);

async function readJson(response: Response): Promise<unknown> {
  try {
    const json: unknown = await response.json();
    return json;
  } catch {
    return undefined;
  }
}

/**
 * GET /api/init. Never throws: network errors, non-2xx responses and bodies
 * that fail the shared schema all become `{ ok: false, code }`.
 */
export async function fetchInit(fetchFn: FetchLike = browserFetch): Promise<InitResult> {
  let response: Response;
  try {
    response = await fetchFn('/api/init', { headers: { Accept: 'application/json' } });
  } catch {
    return { ok: false, code: 'network_error', status: 0 };
  }

  const json = await readJson(response);
  if (!response.ok) {
    const error = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      code: error.success ? error.data.code : 'http_error',
      status: response.status,
    };
  }

  const parsed = initResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'bad_response', status: response.status };
  }
  return { ok: true, init: parsed.data };
}

/** The production loader used by App. */
export const loadInit: InitLoader = () => fetchInit();

export type SubmitResult =
  | { ok: true; data: SubmitResponse }
  | {
      ok: false;
      code: string;
      status: number;
      /** Seconds until the rate-limit window resets (429 only). */
      retryAfter?: number;
      /** Cells named by a rejected design (400 only). */
      cells?: Cell[];
    };

export type RunSubmitter = (body: SubmitRequest) => Promise<SubmitResult>;

/**
 * POST /api/submit. Never throws: network errors, non-2xx responses and
 * bodies that fail the shared schema all become `{ ok: false, code }`.
 */
export async function submitRun(
  body: SubmitRequest,
  fetchFn: FetchLike = browserFetch
): Promise<SubmitResult> {
  let response: Response;
  try {
    response = await fetchFn('/api/submit', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: 'network_error', status: 0 };
  }

  const json = await readJson(response);
  if (!response.ok) {
    const error = errorResponseSchema.safeParse(json);
    if (!error.success) {
      return { ok: false, code: 'http_error', status: response.status };
    }
    const { code, retryAfter, cells } = error.data;
    return {
      ok: false,
      code,
      status: response.status,
      ...(retryAfter === undefined ? {} : { retryAfter }),
      ...(cells === undefined ? {} : { cells }),
    };
  }

  const parsed = submitResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'bad_response', status: response.status };
  }
  return { ok: true, data: parsed.data };
}

/** The production submitter used by App. */
export const defaultSubmitRun: RunSubmitter = (body) => submitRun(body);

export type RenameResult =
  | { ok: true; name: string }
  | {
      ok: false;
      code: string;
      status: number;
      /** For name_rejected: the Name_Filter reason. */
      message?: string;
    };

export type BoatRenamer = (body: RenameRequest) => Promise<RenameResult>;

/**
 * POST /api/name. Never throws: network errors, non-2xx responses and
 * bodies that fail the shared schema all become `{ ok: false, code }`.
 */
export async function renameBoat(
  body: RenameRequest,
  fetchFn: FetchLike = browserFetch
): Promise<RenameResult> {
  let response: Response;
  try {
    response = await fetchFn('/api/name', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: 'network_error', status: 0 };
  }

  const json = await readJson(response);
  if (!response.ok) {
    const error = errorResponseSchema.safeParse(json);
    if (!error.success) {
      return { ok: false, code: 'http_error', status: response.status };
    }
    const { code, message } = error.data;
    return {
      ok: false,
      code,
      status: response.status,
      ...(message === undefined ? {} : { message }),
    };
  }

  const parsed = renameResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'bad_response', status: response.status };
  }
  return { ok: true, name: parsed.data.name };
}

/** The production renamer used by App. */
export const defaultRenameBoat: BoatRenamer = (body) => renameBoat(body);

export type SettingsResult =
  | { ok: true; showUsername: boolean }
  | { ok: false; code: string; status: number };

export type SettingsUpdater = (body: SettingsRequest) => Promise<SettingsResult>;

/**
 * POST /api/settings. Never throws: network errors, non-2xx responses and
 * bodies that fail the shared schema all become `{ ok: false, code }`.
 */
export async function updateSettings(
  body: SettingsRequest,
  fetchFn: FetchLike = browserFetch
): Promise<SettingsResult> {
  let response: Response;
  try {
    response = await fetchFn('/api/settings', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, code: 'network_error', status: 0 };
  }

  const json = await readJson(response);
  if (!response.ok) {
    const error = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      code: error.success ? error.data.code : 'http_error',
      status: response.status,
    };
  }

  const parsed = settingsResponseSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'bad_response', status: response.status };
  }
  return { ok: true, showUsername: parsed.data.showUsername };
}

/** The production settings updater used by App. */
export const defaultUpdateSettings: SettingsUpdater = (body) => updateSettings(body);

// ---------------------------------------------------------------------------
// Reporting and moderation (Req 18.1-18.5)
// ---------------------------------------------------------------------------

/** Result of a call whose success body is `T`. */
export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; status: number };

/**
 * Sends one request and checks the answer against `schema`. Never throws:
 * network errors, non-2xx responses and bodies that fail the schema all
 * become `{ ok: false, code }`.
 */
async function callApi<T>(
  path: string,
  init: RequestInit,
  schema: z.ZodType<T>,
  fetchFn: FetchLike
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetchFn(path, init);
  } catch {
    return { ok: false, code: 'network_error', status: 0 };
  }
  const json = await readJson(response);
  if (!response.ok) {
    const error = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      code: error.success ? error.data.code : 'http_error',
      status: response.status,
    };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, code: 'bad_response', status: response.status };
  }
  return { ok: true, data: parsed.data };
}

function postInit(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export type ReportResult = ApiResult<ReportResponse>;
export type EntryReporter = (body: ReportRequest) => Promise<ReportResult>;

/** POST /api/report. Never throws. */
export function reportEntry(
  body: ReportRequest,
  fetchFn: FetchLike = browserFetch
): Promise<ReportResult> {
  return callApi('/api/report', postInit(body), reportResponseSchema, fetchFn);
}

/** The production reporter. */
export const defaultReportEntry: EntryReporter = (body) => reportEntry(body);

// ---------------------------------------------------------------------------
// Daily_Leaderboard and Awards (Req 13.3, 14.8)
// ---------------------------------------------------------------------------

export type LeaderboardResult = ApiResult<LeaderboardResponse>;
export type LeaderboardLoader = () => Promise<LeaderboardResult>;

/** GET /api/leaderboard: top rows and, when logged in, the caller's rank. Never throws. */
export function fetchLeaderboard(fetchFn: FetchLike = browserFetch): Promise<LeaderboardResult> {
  return callApi(
    '/api/leaderboard',
    { headers: { Accept: 'application/json' } },
    leaderboardResponseSchema,
    fetchFn
  );
}

/** The production leaderboard loader. */
export const defaultLoadLeaderboard: LeaderboardLoader = () => fetchLeaderboard();

export type AwardsResult = ApiResult<AwardHolder[]>;
export type AwardsLoader = () => Promise<AwardsResult>;

/**
 * Reads the current Award holders through GET /api/init, which already
 * returns them, so no extra server route is needed. A response flagged
 * `storageUnavailable` may carry an empty list because the read failed, so
 * it counts as a failure and the caller keeps the holders it has. Never
 * throws.
 */
export function awardsFromInit(loadInitFn: InitLoader): AwardsLoader {
  return async () => {
    let result: InitResult;
    try {
      result = await loadInitFn();
    } catch {
      return { ok: false, code: 'network_error', status: 0 };
    }
    if (!result.ok) return { ok: false, code: result.code, status: result.status };
    if (result.init.storageUnavailable === true) {
      return { ok: false, code: 'storage_unavailable', status: 200 };
    }
    return { ok: true, data: result.init.awards };
  };
}

// ---------------------------------------------------------------------------
// Ghost_Boats (Req 15.1-15.6)
// ---------------------------------------------------------------------------

export type GhostsResult = ApiResult<GhostsResponse>;
export type GhostsLoader = () => Promise<GhostsResult>;

/** GET /api/ghosts. Never throws; 403 no_success before the player's first Success. */
export function fetchGhosts(fetchFn: FetchLike = browserFetch): Promise<GhostsResult> {
  return callApi(
    '/api/ghosts',
    { headers: { Accept: 'application/json' } },
    ghostsResponseSchema,
    fetchFn
  );
}

/** The production Ghost_Boats loader. */
export const defaultLoadGhosts: GhostsLoader = () => fetchGhosts();

export type ModQueueResult = ApiResult<ModQueueResponse>;
export type ModQueueLoader = () => Promise<ModQueueResult>;

/** GET /api/mod/queue. Never throws. */
export function fetchModQueue(fetchFn: FetchLike = browserFetch): Promise<ModQueueResult> {
  return callApi(
    '/api/mod/queue',
    { headers: { Accept: 'application/json' } },
    modQueueResponseSchema,
    fetchFn
  );
}

/** The production queue loader. */
export const defaultLoadModQueue: ModQueueLoader = () => fetchModQueue();

export type ModActionResult = ApiResult<ModActionResponse>;
export type ModActor = (
  action: 'remove' | 'dismiss',
  body: ModActionRequest
) => Promise<ModActionResult>;

/** POST /api/mod/remove or /api/mod/dismiss. Never throws. */
export function moderateEntry(
  action: 'remove' | 'dismiss',
  body: ModActionRequest,
  fetchFn: FetchLike = browserFetch
): Promise<ModActionResult> {
  return callApi(`/api/mod/${action}`, postInit(body), modActionResponseSchema, fetchFn);
}

/** The production moderation actor. */
export const defaultModerate: ModActor = (action, body) => moderateEntry(action, body);

// ---------------------------------------------------------------------------
// Score_Comments (Req 17.1-17.7)
// ---------------------------------------------------------------------------

export type CommentPreviewResult = ApiResult<CommentPreviewResponse>;
export type CommentPreviewLoader = () => Promise<CommentPreviewResult>;

/** GET /api/comment/preview: the exact text that would be posted. Never throws. */
export function fetchCommentPreview(
  fetchFn: FetchLike = browserFetch
): Promise<CommentPreviewResult> {
  return callApi(
    '/api/comment/preview',
    { headers: { Accept: 'application/json' } },
    commentPreviewResponseSchema,
    fetchFn
  );
}

/** The production preview loader. */
export const defaultLoadCommentPreview: CommentPreviewLoader = () => fetchCommentPreview();

export type CommentPostResult = ApiResult<CommentResponse>;
export type ScoreCommenter = () => Promise<CommentPostResult>;

/**
 * POST /api/comment `{ confirm: true }`. Call it only after the player
 * confirmed the preview (Req 17.3). Never throws.
 */
export function postScoreComment(fetchFn: FetchLike = browserFetch): Promise<CommentPostResult> {
  const body: CommentRequest = { confirm: true };
  return callApi('/api/comment', postInit(body), commentResponseSchema, fetchFn);
}

/** The production commenter. */
export const defaultPostScoreComment: ScoreCommenter = () => postScoreComment();
