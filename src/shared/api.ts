import { z } from 'zod';
import type { PuzzleConfig, RaftDesign } from './sim/types';

// Request/response schemas shared by the Client and the Server, plus
// structural parsing of Raft_Designs (Req 9.1). Game-rule checks
// (bounds, connectivity, Budget, roster) live in rules/validate.ts.
//
// The schemas are written without type annotations so that tests can check,
// at compile time, that their inferred types equal the hand-written types in
// sim/types.ts. The parse functions below also return those types directly,
// which fails to compile if a schema drifts.

// ---------------------------------------------------------------------------
// Parse results and error paths
// ---------------------------------------------------------------------------

export type ParseError = {
  /** Dotted/bracket field path, e.g. `twists.wind.gusts[0].strength`. */
  path: string;
  message: string;
};

/** Formats a zod issue path as `a.b[0].c`; the empty path is `(root)`. */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const key of path) {
    if (typeof key === 'number') {
      out += `[${key}]`;
    } else {
      const name = String(key);
      out += out === '' ? name : `.${name}`;
    }
  }
  return out === '' ? '(root)' : out;
}

/** One ParseError per issue; unknown keys get one error per key. */
export function collectErrors(error: z.ZodError): ParseError[] {
  const errors: ParseError[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        errors.push({
          path: formatPath([...issue.path, key]),
          message: 'Unknown field',
        });
      }
    } else {
      errors.push({ path: formatPath(issue.path), message: issue.message });
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Shared enums and small shapes
// ---------------------------------------------------------------------------

export const partTypeSchema = z.enum(['plank', 'barrel', 'sail']);
export const twistSchema = z.enum(['wind', 'rapids', 'logs', 'low_budget']);
export const bonusTypeSchema = z.enum(['cake_dry', 'full_house', 'speedy']);
export const failureReasonSchema = z.enum([
  'sank',
  'tipped_over',
  'passenger_fell',
  'out_of_time',
]);
export const passengerKindSchema = z.enum([
  'bunny',
  'frog',
  'duck',
  'cat',
  'elephant',
]);
export const levelIdSchema = z.literal([1, 2, 3, 4, 5, 6, 7]);

/** Upper bounds that only limit payload size; tighter rules are in validateDesign. */
const MAX_ITEMS = 32;
const MAX_ID_LENGTH = 32;
const MAX_RAW_NAME_LENGTH = 100;
/** Boat_Name length limit after normalisation (Req 16.1). */
export const MAX_BOAT_NAME_LENGTH = 24;

export const cellSchema = z.strictObject({ col: z.int(), row: z.int() });

export const placedPartSchema = z.strictObject({
  type: partTypeSchema,
  col: z.int(),
  row: z.int(),
});

export const placedPassengerSchema = z.strictObject({
  id: z.string().min(1).max(MAX_ID_LENGTH),
  col: z.int(),
  row: z.int(),
});

// ---------------------------------------------------------------------------
// Raft_Design
// ---------------------------------------------------------------------------

export const raftDesignSchema = z.strictObject({
  v: z.literal(1),
  parts: z.array(placedPartSchema).max(MAX_ITEMS),
  passengers: z.array(placedPassengerSchema).max(MAX_ITEMS),
  cake: cellSchema.exactOptional(),
  name: z.string().max(MAX_RAW_NAME_LENGTH).exactOptional(),
});

export type DesignParseResult =
  | { ok: true; design: RaftDesign }
  | { ok: false; errors: ParseError[] };

/** Structural parse of an untrusted Raft_Design (already JSON-decoded). */
export function parseDesign(json: unknown): DesignParseResult {
  const result = raftDesignSchema.safeParse(json);
  if (!result.success) {
    return { ok: false, errors: collectErrors(result.error) };
  }
  return { ok: true, design: result.data };
}

// ---------------------------------------------------------------------------
// Puzzle_Config and Run summaries
// ---------------------------------------------------------------------------

export const puzzleConfigSchema = z.strictObject({
  v: z.literal(1),
  puzzleDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  levelId: levelIdSchema,
  levelHash: z.string().min(1),
  twist: twistSchema,
  bonus: bonusTypeSchema,
  budget: z.int().min(0),
});

export type ConfigParseResult =
  | { ok: true; config: PuzzleConfig }
  | { ok: false; errors: ParseError[] };

/** Parses a PuzzleConfig read from Redis or post data. */
export function parsePuzzleConfig(json: unknown): ConfigParseResult {
  const result = puzzleConfigSchema.safeParse(json);
  if (!result.success) {
    return { ok: false, errors: collectErrors(result.error) };
  }
  return { ok: true, config: result.data };
}

export const runSummarySchema = z.strictObject({
  outcome: z.enum(['success', 'failure']),
  reason: failureReasonSchema.exactOptional(),
  fellPassengerId: z.string().max(MAX_ID_LENGTH).exactOptional(),
  fellFrom: cellSchema.exactOptional(),
  endTick: z.int().min(0),
  delivered: z.int().min(0),
  cost: z.int().min(0),
  moneySaved: z.int(),
  partCount: z.int().min(0),
  bonusAchieved: z.boolean(),
});

// ---------------------------------------------------------------------------
// API payloads
// ---------------------------------------------------------------------------

/** POST /api/submit. `clientSummary` is used only for mismatch logging. */
export const submitRequestSchema = z.strictObject({
  design: raftDesignSchema,
  name: z.string().max(MAX_RAW_NAME_LENGTH).exactOptional(),
  clientSummary: runSummarySchema,
});
export type SubmitRequest = z.infer<typeof submitRequestSchema>;

/** A player's stored Best_Result for one Daily_Post. */
export const bestResultSchema = z.strictObject({
  design: raftDesignSchema,
  summary: runSummarySchema,
  /**
   * Boat_Name, filtered by the Name_Filter or generated (Req 16.6). Every
   * record stored since task 6.5 has one; records stored earlier may not.
   * The stored `design` never carries its own `name`.
   */
  name: z.string().min(1).max(MAX_BOAT_NAME_LENGTH).exactOptional(),
  /** Epoch milliseconds of the submission. */
  submittedAt: z.int().min(0),
  /** True when submitted during the post's Puzzle_Day. */
  onDay: z.boolean(),
});
export type BestResult = z.infer<typeof bestResultSchema>;

export const streakSchema = z.strictObject({
  current: z.int().min(0),
  longest: z.int().min(0),
});
export type StreakView = z.infer<typeof streakSchema>;

export const awardKindSchema = z.enum(['cheapest', 'fastest', 'fewest']);
export type AwardKind = z.infer<typeof awardKindSchema>;

/**
 * Opaque id of one player's entry (their boat on one post), used to report
 * it (Req 18.1, 18.2). It is random and resolved only on the Server, so it
 * reveals nothing about the player (services/moderation.ts).
 */
export const entryIdSchema = z.string().regex(/^e_[0-9a-f]{24}$/);
export type EntryId = z.infer<typeof entryIdSchema>;

/** Public view of one Award holder (Req 14.8). */
export const awardHolderSchema = z.strictObject({
  kind: awardKindSchema,
  /** Public label (anonymous unless the holder opted in). */
  label: z.string(),
  /**
   * The holder's Boat_Name, from their stored Best_Result. Absent only for
   * records stored before Boat_Names existed.
   */
  boatName: z.string().exactOptional(),
  /** Part cost (cheapest), Ticks to the Far_Dock (fastest) or Part count (fewest). */
  value: z.int().min(0),
  /** True when the holder is the requesting player. */
  isYou: z.boolean(),
  /**
   * Report id of another player's entry. Present only when the viewer is
   * logged in and is not the holder.
   */
  entryId: entryIdSchema.exactOptional(),
});
export type AwardHolder = z.infer<typeof awardHolderSchema>;

/** GET /api/init */
export const initResponseSchema = z.strictObject({
  postId: z.string(),
  config: puzzleConfigSchema,
  /** True while the post's Puzzle_Day is the current UTC day. */
  isToday: z.boolean(),
  best: bestResultSchema.nullable(),
  streak: streakSchema,
  awards: z.array(awardHolderSchema),
  showUsername: z.boolean(),
  isModerator: z.boolean(),
  hasSuccess: z.boolean(),
  /** False when no Reddit user is logged in: play stays local, saving is hidden. */
  loggedIn: z.boolean(),
  /**
   * True when the config loaded but saved data could not be read: the
   * player's best and streak, or the Award holders, are empty and the Client
   * shows the saving banner (Req 23.6). Absent otherwise.
   */
  storageUnavailable: z.boolean().exactOptional(),
});
export type InitResponse = z.infer<typeof initResponseSchema>;

/** POST /api/submit response. */
export const submitResponseSchema = z.strictObject({
  summary: runSummarySchema,
  best: bestResultSchema,
  improved: z.boolean(),
  /** The player's Streak after this submission; null until task 4.7 fills it in. */
  streak: streakSchema.nullable(),
  /**
   * 1-based Daily_Leaderboard rank of the player's on-day entry (removed
   * entries excluded), or null when the player is not on the leaderboard.
   */
  rank: z.int().min(1).nullable(),
});
export type SubmitResponse = z.infer<typeof submitResponseSchema>;

/** One public Daily_Leaderboard row (Req 13.3). */
export const leaderboardEntrySchema = z.strictObject({
  /** 1-based rank among non-removed on-day Successes. */
  rank: z.int().min(1),
  /** Public label (anonymous unless the player opted in). */
  label: z.string(),
  boatName: z.string(),
  delivered: z.int().min(0),
  moneySaved: z.int().min(0),
  /** True for the requesting player's own row. */
  isYou: z.boolean(),
  /**
   * Report id of another player's row. Present only when the viewer is
   * logged in and the row is not their own.
   */
  entryId: entryIdSchema.exactOptional(),
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;

/** The requesting player's own place on the Daily_Leaderboard. */
export const leaderboardYouSchema = z.strictObject({
  rank: z.int().min(1),
  delivered: z.int().min(0),
  moneySaved: z.int().min(0),
});
export type LeaderboardYou = z.infer<typeof leaderboardYouSchema>;

/** GET /api/leaderboard */
export const leaderboardResponseSchema = z.strictObject({
  /** Puzzle_Day the leaderboard belongs to. */
  puzzleDay: z.string(),
  /** Top entries, best first (at most LEADERBOARD_SIZE). */
  entries: z.array(leaderboardEntrySchema),
  /** Null when logged out or not on the leaderboard. */
  you: leaderboardYouSchema.nullable(),
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;

/** POST /api/name: renames the player's Best_Result boat (Req 16.1). */
export const renameRequestSchema = z.strictObject({
  name: z.string().max(MAX_RAW_NAME_LENGTH),
});
export type RenameRequest = z.infer<typeof renameRequestSchema>;

/** POST /api/name response: the stored, normalised name. */
export const renameResponseSchema = z.strictObject({
  name: z.string().min(1).max(MAX_BOAT_NAME_LENGTH),
});
export type RenameResponse = z.infer<typeof renameResponseSchema>;

/** Error code for a Boat_Name the Name_Filter rejects; `message` holds the reason. */
export const NAME_REJECTED = 'name_rejected';

/** Why the Name_Filter rejected a Boat_Name (rules/nameFilter.ts). */
export const nameRejectionSchema = z.enum([
  'empty',
  'too_long',
  'bad_chars',
  'link',
  'mention',
  'blocked',
]);
export type NameRejection = z.infer<typeof nameRejectionSchema>;

/** POST /api/settings: Display_Name_Opt_In (Req 18.6-18.8). */
export const settingsRequestSchema = z.strictObject({
  showUsername: z.boolean(),
});
export type SettingsRequest = z.infer<typeof settingsRequestSchema>;

/** POST /api/settings response: the stored setting. */
export const settingsResponseSchema = z.strictObject({
  showUsername: z.boolean(),
});
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/**
 * Error code (409) when the player asked to show their username but the
 * Server could not read it; the setting stays as it was.
 */
export const USERNAME_UNAVAILABLE = 'username_unavailable';

/** Rows returned by GET /api/leaderboard (Req 13.3). */
export const LEADERBOARD_SIZE = 10;

// ---------------------------------------------------------------------------
// Ghost_Boats (Req 15.1-15.6)
// ---------------------------------------------------------------------------

/** Ghost_Boats returned by GET /api/ghosts (Req 15.2). */
export const GHOST_LIMIT = 3;

/** Error code (403) of GET /api/ghosts before the player has a Success (Req 15.1). */
export const NO_SUCCESS = 'no_success';

/** One other player's successful raft (Req 15.2, 15.5). */
export const ghostBoatSchema = z.strictObject({
  /** Report id of the entry (Req 18.1); never the owner's userId. */
  entryId: entryIdSchema,
  boatName: z.string(),
  delivered: z.int().min(0),
  moneySaved: z.int().min(0),
  /** Public label: the username only when the owner opted in (Req 15.5). */
  label: z.string(),
  /** The raft, replayed locally on the Client (Req 15.4). */
  design: raftDesignSchema,
});
export type GhostBoat = z.infer<typeof ghostBoatSchema>;

/** GET /api/ghosts */
export const ghostsResponseSchema = z.strictObject({
  /** Best first, at most GHOST_LIMIT. */
  ghosts: z.array(ghostBoatSchema).max(GHOST_LIMIT),
  /** True when other qualifying rafts exist beyond the ones returned. */
  more: z.boolean(),
});
export type GhostsResponse = z.infer<typeof ghostsResponseSchema>;

// ---------------------------------------------------------------------------
// Reporting and moderation (Req 18.1-18.5)
// ---------------------------------------------------------------------------

/** POST /api/report: reports another player's entry on the current post. */
export const reportRequestSchema = z.strictObject({ entryId: entryIdSchema });
export type ReportRequest = z.infer<typeof reportRequestSchema>;

/** POST /api/report response. */
export const reportResponseSchema = z.strictObject({
  reported: z.literal(true),
  /** True when this player had already reported the entry; nothing changed. */
  alreadyReported: z.boolean(),
});
export type ReportResponse = z.infer<typeof reportResponseSchema>;

/** Error codes of POST /api/report. */
export const ENTRY_UNKNOWN = 'entry_unknown';
export const SELF_REPORT = 'self_report';
/** Error code (403) for moderation calls from a non-moderator (Req 18.5). */
export const NOT_MODERATOR = 'not_moderator';

const postIdSchema = z.string().regex(/^t3_[A-Za-z0-9_]{1,61}$/);

/** One reported entry in the Moderator review queue (Req 18.3). */
export const modQueueItemSchema = z.strictObject({
  postId: postIdSchema,
  entryId: entryIdSchema,
  /** Public label: moderators see the same anonymous label as players. */
  label: z.string(),
  boatName: z.string(),
  /** Number of distinct players who reported the entry. */
  reports: z.int().min(0),
  /** Epoch milliseconds of the first report in the queue. */
  firstReportedAt: z.int().min(0),
  /** The entry's stored Best_Result summary, or null when none is stored. */
  summary: runSummarySchema.nullable(),
});
export type ModQueueItem = z.infer<typeof modQueueItemSchema>;

/** GET /api/mod/queue */
export const modQueueResponseSchema = z.strictObject({
  items: z.array(modQueueItemSchema),
});
export type ModQueueResponse = z.infer<typeof modQueueResponseSchema>;

/** POST /api/mod/remove and POST /api/mod/dismiss */
export const modActionRequestSchema = z.strictObject({
  postId: postIdSchema,
  entryId: entryIdSchema,
});
export type ModActionRequest = z.infer<typeof modActionRequestSchema>;

export const modActionResponseSchema = z.strictObject({
  action: z.enum(['removed', 'dismissed']),
});
export type ModActionResponse = z.infer<typeof modActionResponseSchema>;

// ---------------------------------------------------------------------------
// Score_Comments (Req 17.1-17.7)
// ---------------------------------------------------------------------------

/**
 * POST /api/comment. The body must be exactly `{ confirm: true }`, sent only
 * after the player confirmed the preview (Req 17.3). The comment text is
 * built on the Server from verified data, so the body carries nothing else.
 */
export const commentRequestSchema = z.strictObject({ confirm: z.literal(true) });
export type CommentRequest = z.infer<typeof commentRequestSchema>;

/** POST /api/comment response: the posted reply's id. */
export const commentResponseSchema = z.strictObject({
  commentId: z.string().regex(/^t1_[A-Za-z0-9_]+$/),
});
export type CommentResponse = z.infer<typeof commentResponseSchema>;

/** GET /api/comment/preview: the exact text POST /api/comment would post. */
export const commentPreviewResponseSchema = z.strictObject({ text: z.string().min(1) });
export type CommentPreviewResponse = z.infer<typeof commentPreviewResponseSchema>;

/** Error code (400) when POST /api/comment lacks `{ confirm: true }`. */
export const CONFIRM_REQUIRED = 'confirm_required';
/** Error code (404) when the player has no Best_Result on the post. */
export const NO_BEST = 'no_best';
/** Error code (502) when Reddit refused the comment (Req 17.7). */
export const COMMENT_FAILED = 'comment_failed';
/** Error code (503) when another request is still creating the Results_Thread. */
export const THREAD_BUSY = 'thread_busy';

/** Error body for every non-2xx API response (design Error Handling table). */
export const errorResponseSchema = z.strictObject({
  code: z.string(),
  message: z.string().exactOptional(),
  /** Cells to highlight for a rejected design. */
  cells: z.array(cellSchema).exactOptional(),
  /** Seconds until the rate-limit window resets. */
  retryAfter: z.int().min(0).exactOptional(),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
