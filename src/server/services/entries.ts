import { entryIdSchema, type EntryId } from '../../shared/api';
import type { RedisPort } from '../ports';
import { isKeyId, keys } from '../redis/keys';

// Opaque entry ids for reporting (Req 18.1, 18.2).
//
// An entry is one player's boat on one post. Public responses must let a
// player report another player's entry without learning who that player is:
// a raw userId (t2_…) can be resolved to a username through the Reddit API,
// which would undo Display_Name_Opt_In (Req 18.7). A hash of the userId would
// not help either, since anyone can hash a known userId and match it.
//
// So each entry gets a random id, `e_` plus 24 hex digits (96 bits), stored
// both ways per post:
//   post:{postId}:entries   entryId → userId (resolves a report)
//   post:{postId}:entryIds  userId → entryId (keeps the id stable)
// Ids are assigned lazily, the first time an entry is listed to a logged-in
// viewer. The forward mapping is written before the reverse one is claimed
// with hSetNX, so concurrent assignments for one player agree on the
// claimed id, and a losing id is only an unused alias that still resolves to
// the right player.

const ENTRY_ID_BYTES = 12;

/** A fresh random entry id. */
export function newEntryId(): EntryId {
  const bytes = new Uint8Array(ENTRY_ID_BYTES);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `e_${hex}`;
}

/** True when `value` has the shape of an entry id. */
export function isEntryId(value: string): value is EntryId {
  return entryIdSchema.safeParse(value).success;
}

/** The entry id already assigned to `userId` on `postId`, if any. */
export async function lookupEntryId(
  redis: RedisPort,
  postId: string,
  userId: string
): Promise<EntryId | undefined> {
  const stored = await redis.hGet(keys.postEntryIds(postId), userId);
  return stored !== undefined && isEntryId(stored) ? stored : undefined;
}

/**
 * The entry id of `userId` on `postId`, assigning one when the player has
 * none. Redis errors propagate.
 */
export async function entryIdFor(
  redis: RedisPort,
  postId: string,
  userId: string,
  makeId: () => EntryId = newEntryId
): Promise<EntryId> {
  const reverseKey = keys.postEntryIds(postId);
  const stored = await redis.hGet(reverseKey, userId);
  if (stored !== undefined && isEntryId(stored)) return stored;

  const id = makeId();
  await redis.hSet(keys.postEntries(postId), { [id]: userId });
  if (stored !== undefined) {
    // A malformed stored id is replaced outright.
    await redis.hSet(reverseKey, { [userId]: id });
    return id;
  }
  if ((await redis.hSetNX(reverseKey, userId, id)) === 1) return id;
  // Another request claimed an id first; use that one.
  const winner = await redis.hGet(reverseKey, userId);
  return winner !== undefined && isEntryId(winner) ? winner : id;
}

/**
 * Entry ids for `userIds` on `postId`, assigned where missing. Runs one
 * player at a time (the concurrency tests' scheduler allows one pending
 * command per task). Redis errors propagate.
 */
export async function entryIdsFor(
  redis: RedisPort,
  postId: string,
  userIds: Iterable<string>
): Promise<ReadonlyMap<string, EntryId>> {
  const ids = new Map<string, EntryId>();
  for (const userId of userIds) {
    if (ids.has(userId)) continue;
    ids.set(userId, await entryIdFor(redis, postId, userId));
  }
  return ids;
}

/** The userId behind `entryId` on `postId`, or undefined when unknown. */
export async function resolveEntry(
  redis: RedisPort,
  postId: string,
  entryId: EntryId
): Promise<string | undefined> {
  const userId = await redis.hGet(keys.postEntries(postId), entryId);
  return userId !== undefined && isKeyId(userId) ? userId : undefined;
}
