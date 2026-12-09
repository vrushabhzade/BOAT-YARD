import type { AwardHolder, AwardKind, EntryId } from '../../shared/api';
import {
  AWARD_KINDS,
  awardCandidateKey,
  decodeAwardKey,
} from '../../shared/rules/awards';
import { secondsIntoDay } from '../../shared/rules/dates';
import type { ServerDeps } from '../deps';
import { keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { loadBest } from './best';
import { entryIdsFor } from './entries';
import type { ListingOptions } from './leaderboard';
import { labelsFor, type LabelLookup } from './players';
import type { SubmitHook, VerifiedSubmission } from './submit';

// Daily Awards: Cheapest, Fastest and Fewest_Parts (Req 14.1-14.7).
//
// Each Award is the sorted set `day:{day}:award:{kind}`, member userId, score
// awardCandidateKey (value × 100_000 + secondsIntoDay, ascending). A player
// keeps one entry per Award: the lowest key over all of their verified
// on-day Successes. That entry can come from a submission that is not their
// Best_Result by Score; Awards look at every verified on-day Success, so a
// cheap 1-Passenger raft can win Cheapest while a full raft is the player's
// Best_Result.
//
// Offering (Req 14.1, 14.6): only a verified Success submitted during its
// Puzzle_Day qualifies; Failures and late runs never write. For each Award,
// one optimistic transaction on its zset reads the player's current key and
// writes the new one only when it is strictly lower. A strictly-lower rule
// keeps the earlier of two equal entries (Req 14.5). Concurrent offers from
// one player commit one at a time and each retry re-reads the key, so the
// stored key is always the minimum of every offer.
//
// The holder (Req 14.7): the lowest-keyed member that is not in
// `post:{postId}:removed`. Removal never touches the zsets, so a removed
// holder is skipped at read time and the Award passes to the next qualifying
// Success, and the entry would come back if the removal were ever undone.

/**
 * Attempts per Award transaction. The zset is shared by every player of the
 * day, so concurrent improvements by different players conflict and retry.
 */
export const AWARD_TX_ATTEMPTS = 5;

/** Members read per page while looking for the first non-removed holder. */
export const HOLDER_PAGE_SIZE = 10;

type AwardDeps = Pick<ServerDeps, 'redis' | 'log'>;

export type AwardOffer = Pick<VerifiedSubmission, 'userId' | 'config' | 'record' | 'onDay'>;

/** True when the submission can hold an Award: an on-day verified Success. */
export function qualifiesForAwards(offer: Pick<AwardOffer, 'record' | 'onDay'>): boolean {
  return offer.onDay && offer.record.summary.outcome === 'success';
}

/**
 * Offers one verified submission to the three Awards of its Puzzle_Day.
 * Returns the Awards whose entry for the player changed (empty for a Failure,
 * a late run, or a run that is not strictly better). Throws on Redis errors
 * and TransactionConflictError after AWARD_TX_ATTEMPTS conflicts.
 */
export async function offerAwards(deps: AwardDeps, offer: AwardOffer): Promise<AwardKind[]> {
  if (!qualifiesForAwards(offer)) return [];
  const { userId, config, record } = offer;
  const seconds = secondsIntoDay(record.submittedAt);
  const updated: AwardKind[] = [];
  for (const kind of AWARD_KINDS) {
    const key = keys.dayAward(config.puzzleDay, kind);
    const candidate = awardCandidateKey(kind, record.summary, seconds);
    const changed = await withTransaction<boolean>(
      deps.redis,
      [key],
      async (client) => {
        const stored = await client.zScore(key, userId);
        if (stored !== undefined && stored <= candidate) return skip(false);
        return commit(true, async (tx) => {
          await tx.zAdd(key, { member: userId, score: candidate });
        });
      },
      { maxAttempts: AWARD_TX_ATTEMPTS }
    );
    if (changed) updated.push(kind);
  }
  return updated;
}

/** Submit hook: offers every verified submission to the Awards. */
export const awardsHook: SubmitHook = async (deps, submission) => {
  await offerAwards(deps, submission);
  return {};
};

/** One Award holder as stored, before the public view is built. */
export type AwardHolderEntry = {
  kind: AwardKind;
  userId: string;
  value: number;
  boatName?: string;
};

/** The lowest-keyed member of the Award zset that is not removed. */
async function firstHolder(
  deps: AwardDeps,
  key: string,
  removed: Readonly<Record<string, string>>
): Promise<{ member: string; score: number } | undefined> {
  for (let start = 0; ; start += HOLDER_PAGE_SIZE) {
    const page = await deps.redis.zRange(key, start, start + HOLDER_PAGE_SIZE - 1, {
      by: 'rank',
    });
    for (const entry of page) {
      if (!Object.hasOwn(removed, entry.member)) return entry;
    }
    if (page.length < HOLDER_PAGE_SIZE) return undefined;
  }
}

/**
 * The current holder of each Award for Puzzle_Day `day`, skipping entries a
 * Moderator removed from post `postId` (Req 14.7). Awards nobody holds are
 * left out; the rest come in the order cheapest, fastest, fewest. The
 * Boat_Name is the one on the holder's stored Best_Result for the post.
 * Redis errors propagate.
 */
export async function awardHolders(
  deps: AwardDeps,
  day: string,
  postId: string
): Promise<AwardHolderEntry[]> {
  const removed = await deps.redis.hGetAll(keys.postRemoved(postId));
  const holders: AwardHolderEntry[] = [];
  const names = new Map<string, string | undefined>();
  for (const kind of AWARD_KINDS) {
    const entry = await firstHolder(deps, keys.dayAward(day, kind), removed);
    if (entry === undefined) continue;
    const userId = entry.member;
    if (!names.has(userId)) {
      const best = await loadBest(deps.redis, postId, userId, deps.log);
      names.set(userId, best?.name);
    }
    const boatName = names.get(userId);
    holders.push({
      kind,
      userId,
      value: decodeAwardKey(entry.score).value,
      ...(boatName === undefined ? {} : { boatName }),
    });
  }
  return holders;
}

/**
 * Public view of the holders for the player `viewerId` (undefined when
 * logged out), labelled by `label`.
 */
export function publicAwards(
  holders: readonly AwardHolderEntry[],
  viewerId: string | undefined,
  label: LabelLookup,
  entryIds?: ReadonlyMap<string, EntryId>
): AwardHolder[] {
  return holders.map((holder) => {
    const isYou = viewerId !== undefined && holder.userId === viewerId;
    const entryId = isYou ? undefined : entryIds?.get(holder.userId);
    return {
      kind: holder.kind,
      label: label(holder.userId),
      ...(holder.boatName === undefined ? {} : { boatName: holder.boatName }),
      value: holder.value,
      isYou,
      ...(entryId === undefined ? {} : { entryId }),
    };
  });
}

/**
 * The public Award holders of Puzzle_Day `day` on post `postId`, with labels
 * read from the holders' current Display_Name_Opt_In (Req 14.8, 18.8).
 * Redis errors propagate.
 */
export async function readPublicAwards(
  deps: AwardDeps,
  day: string,
  postId: string,
  viewerId: string | undefined,
  options: ListingOptions = {}
): Promise<AwardHolder[]> {
  const holders = await awardHolders(deps, day, postId);
  const label = await labelsFor(deps, holders.map((holder) => holder.userId));
  // Report ids for other players' holdings (Req 18.1).
  const entryIds = options.entryIds
    ? await entryIdsFor(
        deps.redis,
        postId,
        holders.map((holder) => holder.userId).filter((userId) => userId !== viewerId)
      )
    : undefined;
  return publicAwards(holders, viewerId, label, entryIds);
}
