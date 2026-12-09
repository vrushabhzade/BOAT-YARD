// Narrow views of the Devvit `redis` and `reddit` clients that the server
// services depend on. The real clients and the in-memory test fakes in
// `tests/fakes` both satisfy these types, so services never need casts.
//
// `RealClientsSatisfyPorts` at the bottom fails to compile if a Devvit
// upgrade changes a signature in a way the real clients no longer satisfy.
import type {
  ModeratorPermission,
  RedditClient,
  RedisClient,
  SetOptions,
  TxClientLike,
  ZMember,
  ZRangeOptions,
  reddit,
  redis,
} from '@devvit/web/server';

export type { ModeratorPermission, SetOptions, ZMember, ZRangeOptions };

// ---------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------

/** Commands the services use on the plain (non-transaction) client. */
export type RedisCommand =
  | 'get'
  | 'set'
  | 'del'
  | 'exists'
  | 'incrBy'
  | 'expire'
  | 'hGet'
  | 'hSet'
  | 'hSetNX'
  | 'hGetAll'
  | 'hDel'
  | 'zAdd'
  | 'zRange'
  | 'zRank'
  | 'zScore'
  | 'zRem'
  | 'zCard';

/**
 * Write commands available on a transaction client. Reads are left out on
 * purpose: on the real `TxClientLike` every command resolves to the client
 * itself, not to the value, so reads must go through `RedisPort` (after
 * `watch`, a read through the plain client is still covered by the watch).
 */
export type RedisTxCommand =
  | 'set'
  | 'del'
  | 'incrBy'
  | 'expire'
  | 'hSet'
  | 'hSetNX'
  | 'hDel'
  | 'zAdd'
  | 'zRem';

type TxCommandFn<K extends RedisTxCommand | 'watch'> = (
  ...args: Parameters<TxClientLike[K]>
) => Promise<unknown>;

/**
 * Transaction client returned by `RedisPort.watch`.
 *
 * `exec` is typed `unknown[] | null`. The real client is typed `any[]` and
 * builds its result from the server's reply array, so a conflict (a watched
 * key changed) surfaces as an array that does not hold one reply per queued
 * command (in practice `[]`) or as a thrown error. Redis itself replies nil,
 * and the Devvit docs check `result !== null`. Callers must treat null,
 * a short array and a thrown error as "not committed".
 */
export type RedisTxPort = { [K in RedisTxCommand]: TxCommandFn<K> } & {
  watch: TxCommandFn<'watch'>;
  unwatch: () => Promise<unknown>;
  multi: () => Promise<void>;
  exec: () => Promise<unknown[] | null>;
  discard: () => Promise<void>;
};

export type RedisPort = Pick<RedisClient, RedisCommand> & {
  watch: (...keys: string[]) => Promise<RedisTxPort>;
};

// ---------------------------------------------------------------------------
// Reddit
// ---------------------------------------------------------------------------

export type PostId = `t3_${string}`;
export type CommentId = `t1_${string}`;
export type UserId = `t2_${string}`;

export type SubmitCustomPostInput = Parameters<
  RedditClient['submitCustomPost']
>[0];
export type SubmitCommentInput = Parameters<RedditClient['submitComment']>[0];

export type PostRef = { readonly id: PostId };

export type CommentRef = {
  readonly id: CommentId;
  distinguish: (makeSticky?: boolean) => Promise<void>;
  delete: () => Promise<void>;
};

export type UserRef = {
  readonly id: UserId;
  readonly username: string;
  getModPermissionsForSubreddit: (
    subredditName: string
  ) => Promise<ModeratorPermission[]>;
};

/**
 * Reddit API subset used by the services. Call these as methods on the port
 * object (`port.submitComment(...)`): the real client's methods need `this`.
 */
export type RedditPort = {
  submitCustomPost: (opts: SubmitCustomPostInput) => Promise<PostRef>;
  submitComment: (opts: SubmitCommentInput) => Promise<CommentRef>;
  getCommentById: (id: CommentId) => Promise<CommentRef>;
  getUserById: (id: UserId) => Promise<UserRef | undefined>;
  getCurrentUser: () => Promise<UserRef | undefined>;
  getCurrentUsername: () => Promise<string | undefined>;
};

// ---------------------------------------------------------------------------
// Compile-time proof that the real clients satisfy the ports
// ---------------------------------------------------------------------------

type AssertAssignable<Actual extends Expected, Expected> = [Actual, Expected];

export type RealClientsSatisfyPorts = [
  AssertAssignable<typeof redis, RedisPort>,
  AssertAssignable<TxClientLike, RedisTxPort>,
  AssertAssignable<typeof reddit, RedditPort>,
];
