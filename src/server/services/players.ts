import { z } from 'zod';
import {
  collectErrors,
  settingsRequestSchema,
  USERNAME_UNAVAILABLE,
  type ErrorResponse,
  type SettingsResponse,
} from '../../shared/api';
import { isPuzzleDay } from '../../shared/rules/dates';
import { isValidUsername, publicLabel } from '../../shared/rules/publicLabel';
import type { Logger, ServerDeps } from '../deps';
import type { RedisPort } from '../ports';
import { isKeyId, keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';

// The player profile stored as JSON at `player:{userId}` (design Redis keys):
// `{ streak, longest, lastSuccessDay?, showUsername, username? }`.
//
// Parsing is lenient so that one bad field never costs a player the rest of
// the profile: each known field falls back to its default when it is missing
// or invalid, and unknown fields are kept, so the Streak writer
// (streaks.ts) and the settings writer below never drop each other's data.
// A new player has showUsername off (Req 18.6).
//
// Username privacy (Req 18.7, 18.8):
// - `username` is stored only while showUsername is on. Opting in resolves
//   it on the Server (context.username, else reddit.getCurrentUsername());
//   a username sent by the Client is never used. Opting out deletes it, so
//   no personal data is kept for players who do not want it shown.
// - Public labels are resolved when a response is built (labelsFor), never
//   stored with leaderboard rows or Award entries, so a change of the
//   setting applies to every existing public entry at once.

export const playerSchema = z.looseObject({
  streak: z.int().min(0).catch(0),
  longest: z.int().min(0).catch(0),
  lastSuccessDay: z.string().refine(isPuzzleDay).optional().catch(undefined),
  showUsername: z.boolean().catch(false),
  username: z.string().optional().catch(undefined),
});

export type PlayerRecord = z.infer<typeof playerSchema>;

/** The profile of a player with nothing stored. */
export function defaultPlayer(): PlayerRecord {
  return { streak: 0, longest: 0, showUsername: false };
}

/**
 * Parses stored profile text. Missing text gives the defaults; text that is
 * not a JSON object is logged and also gives the defaults.
 */
export function parsePlayer(
  raw: string | undefined,
  context: { userId: string },
  log?: Logger
): PlayerRecord {
  if (raw === undefined) return defaultPlayer();
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    log?.error('Stored player profile is not JSON; using defaults', context);
    return defaultPlayer();
  }
  const parsed = playerSchema.safeParse(json);
  if (!parsed.success) {
    log?.error('Stored player profile is not an object; using defaults', context);
    return defaultPlayer();
  }
  return parsed.data;
}

/** The player's stored profile, or the defaults. Redis errors propagate. */
export async function loadPlayer(
  redis: RedisPort,
  userId: string,
  log?: Logger
): Promise<PlayerRecord> {
  const raw = await redis.get(keys.player(userId));
  return parsePlayer(raw, { userId }, log);
}

// ---------------------------------------------------------------------------
// Public labels
// ---------------------------------------------------------------------------

/** The public label of a player with profile `profile`. */
export function labelOf(userId: string, profile: PlayerRecord): string {
  return publicLabel(userId, profile.showUsername, profile.username);
}

/** Returns the public label of a userId; anonymous for unknown ids. */
export type LabelLookup = (userId: string) => string;

/**
 * Reads the profiles of `userIds` and returns their public labels. Reads run
 * one at a time (the concurrency tests' scheduler allows one pending command
 * per task). A missing or unreadable profile gives the anonymous label.
 * Redis errors propagate.
 */
export async function labelsFor(
  deps: Pick<ServerDeps, 'redis' | 'log'>,
  userIds: Iterable<string>
): Promise<LabelLookup> {
  const labels = new Map<string, string>();
  for (const userId of userIds) {
    if (labels.has(userId)) continue;
    labels.set(userId, labelOf(userId, await loadPlayer(deps.redis, userId, deps.log)));
  }
  return (userId) => labels.get(userId) ?? publicLabel(userId, false);
}

// ---------------------------------------------------------------------------
// Display_Name_Opt_In
// ---------------------------------------------------------------------------

/** Attempts for the settings transaction; it shares the key with Streaks. */
export const PLAYER_TX_ATTEMPTS = 5;

export type UsernameSetting = { show: true; username: string } | { show: false };

/** The profile with the setting applied; unknown fields are kept. */
export function withUsernameSetting(
  profile: PlayerRecord,
  setting: UsernameSetting
): PlayerRecord {
  if (setting.show) return { ...profile, showUsername: true, username: setting.username };
  const next: PlayerRecord = { ...profile, showUsername: false };
  delete next.username;
  return next;
}

/**
 * Stores Display_Name_Opt_In for `userId` in one transaction on
 * `player:{userId}`, keeping the Streak and any other field. Writes nothing
 * when the stored setting already matches. Returns the stored profile.
 * Throws on Redis errors and TransactionConflictError.
 */
export async function setUsernameSetting(
  deps: Pick<ServerDeps, 'redis' | 'log'>,
  userId: string,
  setting: UsernameSetting
): Promise<PlayerRecord> {
  const key = keys.player(userId);
  return withTransaction<PlayerRecord>(
    deps.redis,
    [key],
    async (client) => {
      const profile = parsePlayer(await client.get(key), { userId }, deps.log);
      const next = withUsernameSetting(profile, setting);
      if (
        profile.showUsername === next.showUsername &&
        profile.username === next.username
      ) {
        return skip(profile);
      }
      return commit(next, async (tx) => {
        await tx.set(key, JSON.stringify(next));
      });
    },
    { maxAttempts: PLAYER_TX_ATTEMPTS }
  );
}

/**
 * The logged-in player's Reddit username, from the request context or else
 * the Reddit API. Undefined when neither gives a valid username; a failed
 * API call is logged and also gives undefined.
 */
export async function resolveUsername(deps: ServerDeps): Promise<string | undefined> {
  const fromContext = deps.context().username;
  if (fromContext !== undefined && isValidUsername(fromContext)) return fromContext;
  try {
    const fromApi = await deps.reddit.getCurrentUsername();
    if (fromApi !== undefined && isValidUsername(fromApi)) return fromApi;
  } catch (error) {
    deps.log.error('settings: reading the current username failed', { error });
  }
  return undefined;
}

export type SettingsOutcome =
  | { status: 200; body: SettingsResponse }
  | { status: 400 | 401 | 409 | 503; body: ErrorResponse };

/**
 * POST /api/settings `{ showUsername }`. Needs a logged-in user (401).
 * Turning it on needs a username the Server can read (409
 * username_unavailable, nothing stored). Redis errors are 503.
 */
export async function handleSettings(
  deps: ServerDeps,
  rawBody: string
): Promise<SettingsOutcome> {
  const { userId } = deps.context();
  if (userId === undefined || !isKeyId(userId)) {
    return {
      status: 401,
      body: { code: 'not_logged_in', message: 'Log in to Reddit to change this setting.' },
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { code: 'bad_request', message: 'Body is not JSON.' } };
  }
  const parsed = settingsRequestSchema.safeParse(json);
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

  let setting: UsernameSetting = { show: false };
  if (parsed.data.showUsername) {
    const username = await resolveUsername(deps);
    if (username === undefined) {
      return {
        status: 409,
        body: {
          code: USERNAME_UNAVAILABLE,
          message: "Couldn't read your Reddit username, so it stays hidden.",
        },
      };
    }
    setting = { show: true, username };
  }

  let stored: PlayerRecord;
  try {
    stored = await setUsernameSetting(deps, userId, setting);
  } catch (error) {
    deps.log.error('settings: Redis failure', { userId, error });
    return {
      status: 503,
      body: { code: 'storage_unavailable', message: 'Saving is temporarily unavailable.' },
    };
  }
  return { status: 200, body: { showUsername: stored.showUsername } };
}
