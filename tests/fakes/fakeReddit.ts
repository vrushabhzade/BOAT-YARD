// In-memory fake of the Reddit API subset in `RedditPort`. It records every
// post, comment and distinguish call, returns ids shaped like real ones
// (`t3_fake1`, `t1_fake1`), stubs users and moderator permissions, and
// supports failure injection per method.
import type {
  CommentId,
  CommentRef,
  ModeratorPermission,
  PostId,
  PostRef,
  RedditPort,
  SubmitCommentInput,
  SubmitCustomPostInput,
  UserId,
  UserRef,
} from '../../src/server/ports';

export type RedditMethod = keyof RedditPort | 'distinguish' | 'deleteComment';

export type RedditCall = { method: RedditMethod; args: readonly unknown[] };

export type RedditFailureRule = (call: RedditCall) => Error | undefined;

export type RecordedPost = { id: PostId; opts: SubmitCustomPostInput };

export type RecordedComment = {
  id: CommentId;
  opts: SubmitCommentInput;
  /** Parent post or comment id. */
  parentId: SubmitCommentInput['id'];
  /** Markdown text, or undefined for a rich-text comment. */
  text: string | undefined;
  runAs: 'USER' | 'APP';
  /** Set once `distinguish` succeeds. */
  distinguished: { sticky: boolean } | undefined;
};

export type FakeUserInit = { id: UserId; username: string };

const ANY_SUBREDDIT = '*';

export class FakeReddit implements RedditPort {
  readonly posts: RecordedPost[] = [];
  readonly comments: RecordedComment[] = [];
  readonly distinguishCalls: Array<{
    commentId: CommentId;
    makeSticky: boolean;
  }> = [];
  readonly calls: RedditCall[] = [];

  private readonly users = new Map<UserId, FakeUserInit>();
  /** userId → subreddit name (or '*') → permissions. */
  private readonly modPermissions = new Map<
    UserId,
    Map<string, ModeratorPermission[]>
  >();
  private readonly rules: RedditFailureRule[] = [];
  private readonly oneShot: Array<{
    method: RedditMethod | '*';
    error: Error;
  }> = [];
  private currentUserId: UserId | undefined;
  private nextPost = 1;
  private nextComment = 1;

  // --- test controls ------------------------------------------------------

  addUser(user: FakeUserInit): void {
    this.users.set(user.id, user);
  }

  /** Sets the calling user (registering them), or logs out with undefined. */
  setCurrentUser(user: FakeUserInit | undefined): void {
    if (user) this.addUser(user);
    this.currentUserId = user?.id;
  }

  /**
   * Grants moderator permissions. Without `subredditName` they apply to every
   * subreddit. Pass `[]` to make the user a non-moderator again.
   */
  setModerator(
    userId: UserId,
    permissions: ModeratorPermission[],
    subredditName: string = ANY_SUBREDDIT
  ): void {
    const bySubreddit =
      this.modPermissions.get(userId) ??
      new Map<string, ModeratorPermission[]>();
    bySubreddit.set(subredditName, [...permissions]);
    this.modPermissions.set(userId, bySubreddit);
  }

  failNext(
    method: RedditMethod | '*',
    error: Error = new Error(`injected ${method} failure`)
  ): void {
    this.oneShot.push({ method, error });
  }

  /** Adds a persistent failure rule; returns a function that removes it. */
  failWhen(rule: RedditFailureRule): () => void {
    this.rules.push(rule);
    return () => {
      const index = this.rules.indexOf(rule);
      if (index >= 0) this.rules.splice(index, 1);
    };
  }

  clearFailures(): void {
    this.rules.length = 0;
    this.oneShot.length = 0;
  }

  private check(method: RedditMethod, args: readonly unknown[]): void {
    const call = { method, args };
    this.calls.push(call);
    const index = this.oneShot.findIndex(
      (f) => f.method === '*' || f.method === method
    );
    if (index >= 0) {
      const [failure] = this.oneShot.splice(index, 1);
      if (failure) throw failure.error;
    }
    for (const rule of this.rules) {
      const error = rule(call);
      if (error) throw error;
    }
  }

  private userRef(user: FakeUserInit): UserRef {
    return {
      id: user.id,
      username: user.username,
      getModPermissionsForSubreddit: async (subredditName) => {
        const bySubreddit = this.modPermissions.get(user.id);
        const permissions =
          bySubreddit?.get(subredditName) ??
          bySubreddit?.get(ANY_SUBREDDIT) ??
          [];
        return [...permissions];
      },
    };
  }

  private commentRef(id: CommentId): CommentRef {
    return {
      id,
      distinguish: async (makeSticky?: boolean) => {
        const sticky = makeSticky === true;
        this.check('distinguish', [id, makeSticky]);
        this.distinguishCalls.push({ commentId: id, makeSticky: sticky });
        const recorded = this.comments.find((c) => c.id === id);
        if (recorded) recorded.distinguished = { sticky };
      },
      delete: async () => {
        this.check('deleteComment', [id]);
        const index = this.comments.findIndex((c) => c.id === id);
        if (index >= 0) this.comments.splice(index, 1);
      },
    };
  }

  // --- RedditPort ---------------------------------------------------------

  async submitCustomPost(opts: SubmitCustomPostInput): Promise<PostRef> {
    this.check('submitCustomPost', [opts]);
    const id: PostId = `t3_fake${this.nextPost++}`;
    this.posts.push({ id, opts });
    return { id };
  }

  async submitComment(opts: SubmitCommentInput): Promise<CommentRef> {
    this.check('submitComment', [opts]);
    const id: CommentId = `t1_fake${this.nextComment++}`;
    this.comments.push({
      id,
      opts,
      parentId: opts.id,
      text: 'text' in opts ? opts.text : undefined,
      runAs: opts.runAs ?? 'APP',
      distinguished: undefined,
    });
    return this.commentRef(id);
  }

  async getCommentById(id: CommentId): Promise<CommentRef> {
    this.check('getCommentById', [id]);
    if (!this.comments.some((c) => c.id === id)) {
      throw new Error(`FakeReddit: comment ${id} not found`);
    }
    return this.commentRef(id);
  }

  async getUserById(id: UserId): Promise<UserRef | undefined> {
    this.check('getUserById', [id]);
    const user = this.users.get(id);
    return user ? this.userRef(user) : undefined;
  }

  async getCurrentUser(): Promise<UserRef | undefined> {
    this.check('getCurrentUser', []);
    const user = this.currentUserId
      ? this.users.get(this.currentUserId)
      : undefined;
    return user ? this.userRef(user) : undefined;
  }

  async getCurrentUsername(): Promise<string | undefined> {
    this.check('getCurrentUsername', []);
    return this.currentUserId
      ? this.users.get(this.currentUserId)?.username
      : undefined;
  }
}
