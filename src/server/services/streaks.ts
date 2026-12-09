import type { StreakView } from '../../shared/api';
import { puzzleDayOf } from '../../shared/rules/dates';
import { applyStreakSuccess, readStreak } from '../../shared/rules/streak';
import type { ServerDeps } from '../deps';
import { keys } from '../redis/keys';
import { commit, skip, withTransaction } from '../redis/tx';
import { loadPlayer, parsePlayer } from './players';
import type { SubmitHook } from './submit';

// Streaks (Req 12.2-12.8).
//
// Only a verified Success submitted during its post's Puzzle_Day counts. The
// update is one optimistic transaction on `player:{userId}`: read the
// profile, apply applyStreakSuccess, and write only when it changed. A second
// Success on a day that is already counted (lastSuccessDay === day) changes
// nothing, so concurrent submissions from one player raise the Streak at
// most once per Puzzle_Day: the first commit makes every other attempt
// conflict, and their retry reads the counted day and skips (Req 12.8).
//
// The profile also holds showUsername and username; the update keeps every
// other field of the stored JSON (players.ts parses leniently).

/**
 * Attempts for the Streak transaction. Streak writes conflict at most once
 * per day, so the extra attempts only cover other writers of the profile
 * (the opt-in setting, task 6.7).
 */
export const STREAK_TX_ATTEMPTS = 5;

type StreakDeps = Pick<ServerDeps, 'redis' | 'log'>;

/** The player's Streak as shown on `todayDay` (Req 12.6). Read-only. */
export async function loadStreak(
  deps: StreakDeps,
  userId: string,
  todayDay: string
): Promise<StreakView> {
  return readStreak(await loadPlayer(deps.redis, userId, deps.log), todayDay);
}

/**
 * Records a verified Success on Puzzle_Day `day`, submitted on `todayDay`,
 * and returns the Streak as shown on `todayDay`. A late Success
 * (`day !== todayDay`) writes nothing (Req 12.7). Throws on Redis errors and
 * TransactionConflictError after STREAK_TX_ATTEMPTS conflicts.
 */
export async function applySuccess(
  deps: StreakDeps,
  userId: string,
  day: string,
  todayDay: string
): Promise<StreakView> {
  if (day !== todayDay) return loadStreak(deps, userId, todayDay);
  const key = keys.player(userId);
  return withTransaction<StreakView>(
    deps.redis,
    [key],
    async (client) => {
      const profile = parsePlayer(await client.get(key), { userId }, deps.log);
      const next = applyStreakSuccess(profile, day, todayDay);
      const view = readStreak(next, todayDay);
      if (next === profile) return skip(view);
      return commit(view, async (tx) => {
        await tx.set(key, JSON.stringify(next));
      });
    },
    { maxAttempts: STREAK_TX_ATTEMPTS }
  );
}

/**
 * Submit hook: an on-day Success updates the Streak; any other verified
 * submission (a Failure or a late run) returns the current Streak without
 * writing, so the response always carries the player's Streak.
 */
export const streakHook: SubmitHook = async (deps, submission) => {
  const { userId, config, onDay, record } = submission;
  if (onDay && record.summary.outcome === 'success') {
    // `onDay` was decided against the submission time; use the Puzzle_Day
    // as "today" so a run that finishes just after midnight still counts.
    const streak = await applySuccess(deps, userId, config.puzzleDay, config.puzzleDay);
    return { streak };
  }
  return { streak: await loadStreak(deps, userId, puzzleDayOf(deps.now())) };
};
