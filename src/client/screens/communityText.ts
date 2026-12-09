import type {
  AwardHolder,
  AwardKind,
  LeaderboardEntry,
  LeaderboardResponse,
} from '../../shared/api';
import { AWARD_KINDS } from '../../shared/rules/awards';
import { voyageSeconds } from './resultModel';

// Pure text and row helpers for the Daily_Leaderboard and Award cards
// (Req 13.3, 14.8), kept out of the components so they can be unit tested.

/** Award titles, in the order the cards list them. */
export const AWARD_TITLES: Readonly<Record<AwardKind, string>> = Object.freeze({
  cheapest: 'Cheapest',
  fastest: 'Fastest',
  fewest: 'Fewest parts',
});

export const AWARD_UNCLAIMED_TEXT = 'Not yet claimed';
export const LEADERBOARD_EMPTY_TEXT = 'No one has crossed yet today — be the first!';
export const LEADERBOARD_ERROR_TEXT = "Couldn't load the leaderboard. Try again later.";
/** Award card heading; old posts name their Puzzle_Day. */
export function awardsHeading(isToday: boolean, puzzleDay: string): string {
  return isToday ? "Today's awards" : `Awards · ${puzzleDay}`;
}

/** Leaderboard heading; old posts name their Puzzle_Day. */
export function leaderboardHeading(isToday: boolean, puzzleDay: string): string {
  return isToday ? "Today's leaderboard" : `Leaderboard · ${puzzleDay}`;
}

/** Boat_Name shown for holders stored before Boat_Names existed. */
export const UNNAMED_BOAT = 'Unnamed raft';

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * The Award value as shown: Part cost for Cheapest, Ticks to the Far_Dock as
 * simulated seconds for Fastest (same rounding as the Result screen's voyage
 * time), and Part count for Fewest parts.
 */
export function awardValueText(kind: AwardKind, value: number): string {
  switch (kind) {
    case 'cheapest':
      return `Cost ${value}`;
    case 'fastest':
      return voyageSeconds(value);
    case 'fewest':
      return plural(value, 'part', 'parts');
  }
}

export type AwardSlot = { kind: AwardKind; holder: AwardHolder | undefined };

/** One slot per Award in the order cheapest, fastest, fewest; unheld Awards have no holder. */
export function awardSlots(holders: readonly AwardHolder[]): AwardSlot[] {
  return AWARD_KINDS.map((kind) => ({
    kind,
    holder: holders.find((holder) => holder.kind === kind),
  }));
}

/** "#3" */
export function rankText(rank: number): string {
  return `#${rank}`;
}

/** "Your rank: #3" */
export function yourRankText(rank: number): string {
  return `Your rank: ${rankText(rank)}`;
}

/** Score line of a row, e.g. "2 delivered · 27 saved". */
export function scoreText(delivered: number, moneySaved: number): string {
  return `${delivered} delivered · ${moneySaved} saved`;
}

/** A row as the leaderboard lists it. */
export type LeaderboardRow = LeaderboardEntry;

export type LeaderboardRows = {
  /** The top rows, best first, as the Server sent them. */
  top: LeaderboardRow[];
  /**
   * The viewer's own row when they rank outside the top rows; null when
   * they are in the top rows, logged out or not on the leaderboard.
   */
  own: LeaderboardRow | null;
};

/**
 * Splits a leaderboard response into the top rows and, when the viewer is
 * ranked but not among them, their own row built from `you`. The viewer's
 * own Boat_Name is not part of `you`, so it comes from their Best_Result.
 */
export function leaderboardRows(
  response: LeaderboardResponse,
  ownLabel: string,
  ownBoatName: string | undefined
): LeaderboardRows {
  const { entries, you } = response;
  if (you === null || entries.some((entry) => entry.isYou)) {
    return { top: entries, own: null };
  }
  return {
    top: entries,
    own: {
      rank: you.rank,
      label: ownLabel,
      boatName: ownBoatName ?? UNNAMED_BOAT,
      delivered: you.delivered,
      moneySaved: you.moneySaved,
      isYou: true,
    },
  };
}
