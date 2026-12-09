import type { AwardKind } from '../../shared/api';
import { isPuzzleDay } from '../../shared/rules/dates';

// Every Redis key the Server uses (design "Redis keys" table). Building keys
// only through these functions keeps the layout in one place, and the input
// checks stop a crafted id (for example one containing ':') from reaching
// another player's or another post's keys.

/** Reddit thing ids such as `t3_abc123` and `t2_xyz`: letters, digits, `_`. */
const ID_PATTERN = /^[A-Za-z0-9_]{1,64}$/;
const ISO_WEEK_PATTERN = /^\d{4}-W\d{2}$/;
const AWARD_KINDS: readonly AwardKind[] = ['cheapest', 'fastest', 'fewest'];

/** True when `value` can be used as a post or user id inside a key. */
export function isKeyId(value: string): boolean {
  return ID_PATTERN.test(value);
}

function id(value: string, label: string): string {
  if (!isKeyId(value)) {
    throw new RangeError(`Invalid ${label} for a Redis key: ${JSON.stringify(value)}`);
  }
  return value;
}

function day(value: string): string {
  if (!isPuzzleDay(value)) {
    throw new RangeError(`Invalid Puzzle_Day for a Redis key: ${JSON.stringify(value)}`);
  }
  return value;
}

function isoWeek(value: string): string {
  if (!ISO_WEEK_PATTERN.test(value)) {
    throw new RangeError(`Invalid ISO week for a Redis key: ${JSON.stringify(value)}`);
  }
  return value;
}

function awardKind(value: AwardKind): AwardKind {
  if (!AWARD_KINDS.includes(value)) {
    throw new RangeError(`Invalid Award kind for a Redis key: ${JSON.stringify(value)}`);
  }
  return value;
}

function minute(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid minute for a Redis key: ${value}`);
  }
  return value;
}

export const keys = {
  /** string: `claim:{ts}` while being created, then the Daily_Post id. */
  dayPost: (d: string) => `day:${day(d)}:post`,
  /** string: PuzzleConfig JSON, the Server's source of truth for the post. */
  postConfig: (postId: string) => `post:${id(postId, 'postId')}:config`,
  /** hash: userId → Best_Result JSON. */
  postBest: (postId: string) => `post:${id(postId, 'postId')}:best`,
  /** zset: userId → leaderboard score for every Success, including late ones. */
  postWins: (postId: string) => `post:${id(postId, 'postId')}:wins`,
  /** zset: userId → leaderboard score for on-day Successes only. */
  dayLeaderboard: (d: string) => `day:${day(d)}:lb`,
  /** zset: userId → ascending Award key. */
  dayAward: (d: string, kind: AwardKind) => `day:${day(d)}:award:${awardKind(kind)}`,
  /** string: player profile JSON (Streak, opt-in, username). */
  player: (userId: string) => `player:${id(userId, 'userId')}`,
  /** hash: userId → `1` for entries removed by a Moderator. */
  postRemoved: (postId: string) => `post:${id(postId, 'postId')}:removed`,
  /** hash: reporterId → report time, one per reported entry. */
  report: (postId: string, userId: string) =>
    `report:${id(postId, 'postId')}:${id(userId, 'userId')}`,
  /** zset: `{postId}:{userId}` → first report time. */
  modqueue: () => 'modqueue',
  /**
   * hash: opaque entryId → userId. Public responses identify another
   * player's entry only by its entryId (services/moderation.ts), so raw
   * userIds never leave the Server.
   */
  postEntries: (postId: string) => `post:${id(postId, 'postId')}:entries`,
  /** hash: userId → entryId, the reverse of `postEntries`. */
  postEntryIds: (postId: string) => `post:${id(postId, 'postId')}:entryIds`,
  /** string: report counter for one minute, expires after 120 s. */
  reportRateLimit: (userId: string, m: number) =>
    `rlr:${id(userId, 'userId')}:${minute(m)}`,
  /** string: Results_Thread comment id or a claim. */
  postThread: (postId: string) => `post:${id(postId, 'postId')}:thread`,
  /** string: Score_Comment counter of one player on one post for one 10-minute window. */
  commentRateLimit: (postId: string, userId: string, w: number) =>
    `rlc:${id(postId, 'postId')}:${id(userId, 'userId')}:${minute(w)}`,
  /** string: submission counter for one minute, expires after 120 s. */
  rateLimit: (userId: string, m: number) => `rl:${id(userId, 'userId')}:${minute(m)}`,
  /** string: weekly shared voyage total (optional feature). */
  weekVoyage: (week: string) => `week:${isoWeek(week)}:voyage`,
  /** hash: userId → `1` once the player contributed that day (optional feature). */
  dayVoyageContrib: (d: string) => `day:${day(d)}:voyageContrib`,
  /** hash: userId → chosen Passenger (optional feature). */
  dayVote: (d: string) => `day:${day(d)}:vote`,
  /** hash: Passenger → vote count (optional feature). */
  dayVoteCounts: (d: string) => `day:${day(d)}:voteCounts`,
};

/** Member name of an entry in the `modqueue` sorted set. */
export function modQueueMember(postId: string, userId: string): string {
  return `${id(postId, 'postId')}:${id(userId, 'userId')}`;
}

/** The post and user of a `modqueue` member, or undefined when malformed. */
export function parseModQueueMember(
  member: string
): { postId: string; userId: string } | undefined {
  const parts = member.split(':');
  if (parts.length !== 2) return undefined;
  const [postId = '', userId = ''] = parts;
  if (!isKeyId(postId) || !isKeyId(userId)) return undefined;
  return { postId, userId };
}
