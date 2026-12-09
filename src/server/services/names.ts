import {
  collectErrors,
  NAME_REJECTED,
  renameRequestSchema,
  type BestResult,
  type ErrorResponse,
  type RenameResponse,
} from '../../shared/api';
import {
  checkName,
  defaultName,
  normalizeName,
  type NameRejection,
} from '../../shared/rules/nameFilter';
import { fnv1a } from '../../shared/sim/prng';
import type { ServerDeps } from '../deps';
import { isKeyId } from '../redis/keys';
import { renameBest } from './best';

// Boat_Names on the Server (Req 16.2-16.6).
//
// Submissions: the request `name`, else the design's own `name`, is run
// through the Name_Filter. A name that is empty after normalisation counts as
// "not entered". A rejected name fails the whole submission with
// 400 name_rejected and stores nothing, so the Client can ask for another
// name while the design stays as it is (Req 16.5); the Client runs the same
// filter first, so this only happens for tampered or stale input. With no
// name entered, an improving record keeps the name of the record it replaces,
// or gets a generated default (Req 16.6).
//
// POST /api/name renames the stored Best_Result boat. Leaderboard rows and
// Award holders read the name from that record at response time, so a
// rename shows everywhere at once.

export type RequestedName =
  | { kind: 'none' }
  | { kind: 'name'; name: string }
  | { kind: 'rejected'; reason: NameRejection };

/** Classifies a Boat_Name sent by the Client. */
export function resolveRequestedName(raw: string | undefined): RequestedName {
  if (raw === undefined || normalizeName(raw) === '') return { kind: 'none' };
  const checked = checkName(raw);
  return checked.ok
    ? { kind: 'name', name: checked.name }
    : { kind: 'rejected', reason: checked.reason };
}

/** The generated default Boat_Name of a player on a post, stable per pair. */
export function defaultNameFor(userId: string, postId: string): string {
  return defaultName(fnv1a(`${userId}:${postId}`));
}

/** The 400 body for a rejected Boat_Name. */
export function nameRejectedBody(reason: NameRejection): ErrorResponse {
  return { code: NAME_REJECTED, message: reason };
}

export type RenameOutcome =
  | { status: 200; body: RenameResponse }
  | { status: 400 | 401 | 404 | 503; body: ErrorResponse };

/**
 * POST /api/name `{ name }`. Needs a logged-in user (401) on a Boat Yard post
 * (400 post_missing) with a stored Best_Result (404 no_best). A rejected name
 * is 400 name_rejected with the reason as `message`; Redis errors are 503.
 */
export async function handleRename(
  deps: ServerDeps,
  rawBody: string
): Promise<RenameOutcome> {
  const { userId, postId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      status: 401,
      body: { code: 'not_logged_in', message: 'Log in to Reddit to name your boat.' },
    };
  }
  if (postId === undefined || !isKeyId(postId)) {
    return {
      status: 400,
      body: {
        code: 'post_missing',
        message: 'This endpoint must be called from a Boat Yard post.',
      },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { code: 'bad_request', message: 'Body is not JSON.' } };
  }
  const parsed = renameRequestSchema.safeParse(json);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        code: 'bad_request',
        message: collectErrors(parsed.error)
          .map((e) => `${e.path}: ${e.message}`)
          .join('; '),
      },
    };
  }

  const checked = checkName(parsed.data.name);
  if (!checked.ok) return { status: 400, body: nameRejectedBody(checked.reason) };

  let renamed: BestResult | undefined;
  try {
    renamed = await renameBest(deps.redis, postId, userId, checked.name, deps.log);
  } catch (error) {
    deps.log.error('name: Redis failure during rename', { postId, userId, error });
    return {
      status: 503,
      body: { code: 'storage_unavailable', message: 'Saving is temporarily unavailable.' },
    };
  }
  if (renamed === undefined) {
    return {
      status: 404,
      body: { code: 'no_best', message: 'Launch a raft first, then name it.' },
    };
  }
  return { status: 200, body: { name: checked.name } };
}
