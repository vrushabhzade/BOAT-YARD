// Public listing selection (Req 13.3, 13.4, 13.6, 15.2, 15.3, 18.4, 24.2).
//
// The Daily_Leaderboard, Ghost_Boats and the Parade all show a ranked list of
// other players' entries. They share one pure rule set:
//
// - only Success entries are listed (a Failure never ranks, Req 13.4);
// - entries a Moderator removed are never listed and never take a rank
//   (Req 13.6, 18.4);
// - an optional user (the requester, for Ghost_Boats) is left out;
// - the order is the encoded leaderboard score, descending, then userId
//   ascending, so equal scores still have one fixed order;
// - the result is the first `limit` entries of that full filtered ranking.

/** The fields the selection reads. Callers may carry any other fields along. */
export type PublicEntry = {
  userId: string;
  /** Encoded leaderboard score (score.ts encodeLeaderboardScore). */
  score: number;
  /** True for a Success. */
  success: boolean;
};

/** User ids removed by a Moderator. */
export type RemovedSet = ReadonlySet<string>;

export type SelectOptions = {
  /** Never list this user (the requester, for Ghost_Boats). */
  excludeUser?: string;
  removed: RemovedSet;
  /** Maximum number of entries returned; at least 0. */
  limit: number;
};

/**
 * Public ranking order: higher score first, then userId ascending (UTF-16
 * code-unit order, which equals byte order for Reddit's ASCII ids).
 */
export function comparePublic(a: PublicEntry, b: PublicEntry): number {
  if (a.score !== b.score) return a.score > b.score ? -1 : 1;
  if (a.userId === b.userId) return 0;
  return a.userId < b.userId ? -1 : 1;
}

/** True for an entry that may appear in a public listing. */
export function isListable(entry: PublicEntry, removed: RemovedSet): boolean {
  return entry.success && !removed.has(entry.userId);
}

/** Every listable entry in public ranking order. Does not modify `entries`. */
export function rankPublic<T extends PublicEntry>(
  entries: readonly T[],
  removed: RemovedSet
): T[] {
  return entries.filter((entry) => isListable(entry, removed)).sort(comparePublic);
}

/**
 * The first `limit` listable entries, leaving out `excludeUser`. Throws a
 * RangeError for a negative or non-integer limit.
 */
export function selectPublic<T extends PublicEntry>(
  entries: readonly T[],
  options: SelectOptions
): T[] {
  const { excludeUser, removed, limit } = options;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError(`limit must be a non-negative integer, got ${limit}`);
  }
  return rankPublic(entries, removed)
    .filter((entry) => entry.userId !== excludeUser)
    .slice(0, limit);
}

/**
 * 1-based rank of `userId` among the listable entries, or null when the user
 * has no listable entry (absent, removed or not a Success).
 */
export function rankOf(
  entries: readonly PublicEntry[],
  userId: string,
  removed: RemovedSet
): number | null {
  const index = rankPublic(entries, removed).findIndex((e) => e.userId === userId);
  return index < 0 ? null : index + 1;
}

/** Removed set from a Redis hash `userId → '1'` (any stored field counts). */
export function removedFromHash(hash: Readonly<Record<string, string>>): RemovedSet {
  return new Set(Object.keys(hash));
}
