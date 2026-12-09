import { addDays, dayNumber } from './dates';

/**
 * The Streak fields of a player profile. The stored `player:{userId}` JSON has
 * more fields (showUsername, username); the functions below keep them intact.
 */
export type StreakProfile = {
  streak: number;
  longest: number;
  lastSuccessDay?: string;
};

export type StreakView = { current: number; longest: number };

/**
 * Applies one verified Success to the profile (Req 12.2 to 12.5, 12.7).
 *
 * Only an on-day Success (`successDay === todayDay`) counts. A late Success, or
 * a second Success on a day that is already counted, returns the profile
 * unchanged. Otherwise the Streak grows by 1 when the last successful day was
 * the previous day and restarts at 1 when it was earlier or absent.
 * Pure: returns a new object and never mutates `profile`.
 */
export function applyStreakSuccess<T extends StreakProfile>(
  profile: T,
  successDay: string,
  todayDay: string,
): T {
  // Validates both days (throws RangeError on bad input).
  const yesterday = addDays(todayDay, -1);
  dayNumber(successDay);
  if (successDay !== todayDay) return profile;
  if (profile.lastSuccessDay === successDay) return profile;
  const streak = profile.lastSuccessDay === yesterday ? profile.streak + 1 : 1;
  return {
    ...profile,
    streak,
    longest: Math.max(profile.longest, streak),
    lastSuccessDay: successDay,
  };
}

/**
 * The Streak to show on `todayDay` (Req 12.6). The current Streak is 0 when the
 * last successful day is absent or earlier than the previous day.
 */
export function readStreak(profile: StreakProfile, todayDay: string): StreakView {
  const last = profile.lastSuccessDay;
  const alive = last !== undefined && dayNumber(last) >= dayNumber(todayDay) - 1;
  return { current: alive ? profile.streak : 0, longest: profile.longest };
}
