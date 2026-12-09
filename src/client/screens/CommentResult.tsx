import { useState } from 'react';
import type {
  CommentPostResult,
  CommentPreviewLoader,
  CommentPreviewResult,
  ScoreCommenter,
} from '../api';
import { BUTTON, IDLE } from './ui';

// "Comment my result" on the Result screen (Req 17.1-17.3, 17.7), following
// the Devvit user-actions rules: its own button, never combined with Retry,
// Ghost boats or anything else; the tap only loads a preview of the exact
// text the Server will post, with a note that it is posted from the
// player's Reddit account; only "Post comment" sends it. Cancel sends
// nothing. A failure shows a message here and a toast, and the player stays
// on the Result screen. Nothing else in the game depends on commenting
// (Req 17.4).

/** A toast as `showToast` from @devvit/web/client takes it. */
export type ToastMessage = { text: string; appearance?: 'neutral' | 'success' };
export type Notify = (toast: ToastMessage) => void;

export const COMMENT_NOTE =
  "This will post a comment from your Reddit account as a reply in this post's results thread.";
export const COMMENT_POSTED = 'Comment posted';

export type CommentResultProps = {
  loadPreview: CommentPreviewLoader;
  postComment: ScoreCommenter;
  notify: Notify;
};

type CommentState =
  | { kind: 'idle'; error: string | null }
  | { kind: 'loading' }
  | { kind: 'confirming'; text: string }
  | { kind: 'posting'; text: string }
  | { kind: 'done' };

type Failure = Extract<CommentPreviewResult | CommentPostResult, { ok: false }>;

/** Message for a failed preview or post. */
function commentErrorText(result: Failure): string {
  switch (result.code) {
    case 'not_logged_in':
      return 'Log in to Reddit to comment your result.';
    case 'no_best':
      return 'Launch a raft first, then share it.';
    case 'rate_limited':
      return "You've commented a lot just now. Try again in a few minutes.";
    case 'thread_busy':
      return 'The results thread is being set up. Try again in a moment.';
    case 'storage_unavailable':
      return 'Commenting is temporarily unavailable. Try again later.';
    default:
      return "Couldn't post your comment. Try again later.";
  }
}

const NETWORK_ERROR: Failure = { ok: false, code: 'network_error', status: 0 };

export function CommentResult({ loadPreview, postComment, notify }: CommentResultProps) {
  const [state, setState] = useState<CommentState>({ kind: 'idle', error: null });

  const fail = (result: Failure) => {
    const text = commentErrorText(result);
    setState({ kind: 'idle', error: text });
    notify({ text, appearance: 'neutral' });
  };

  const openPreview = () => {
    setState({ kind: 'loading' });
    void loadPreview()
      .catch((): CommentPreviewResult => NETWORK_ERROR)
      .then((result) => {
        if (result.ok) setState({ kind: 'confirming', text: result.data.text });
        else fail(result);
      });
  };

  const send = (text: string) => {
    setState({ kind: 'posting', text });
    void postComment()
      .catch((): CommentPostResult => NETWORK_ERROR)
      .then((result) => {
        if (result.ok) {
          setState({ kind: 'done' });
          notify({ text: COMMENT_POSTED, appearance: 'success' });
        } else {
          fail(result);
        }
      });
  };

  switch (state.kind) {
    case 'idle':
      return (
        <section aria-label="Comment" className="flex flex-col gap-1">
          <button type="button" className={`${BUTTON} ${IDLE}`} onClick={openPreview}>
            <span aria-hidden="true">💬 </span>Comment my result
          </button>
          {state.error === null ? null : (
            <p role="alert" className="text-sm font-semibold">
              {state.error}
            </p>
          )}
        </section>
      );
    case 'loading':
      return (
        <section aria-label="Comment">
          <p role="status">Preparing your comment…</p>
        </section>
      );
    case 'confirming':
    case 'posting': {
      const posting = state.kind === 'posting';
      return (
        <section
          role="group"
          aria-label="Confirm comment"
          className="flex flex-col gap-2 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
        >
          <p className="font-semibold">Your comment:</p>
          <blockquote
            data-testid="comment-preview"
            className="rounded border border-[#a86b32] bg-[#fffaf0] p-2 whitespace-pre-wrap"
          >
            {state.text}
          </blockquote>
          <p className="text-sm">{COMMENT_NOTE}</p>
          {posting ? <p role="status">Posting…</p> : null}
          <div className="flex gap-2">
            <button
              type="button"
              className={`${BUTTON} ${IDLE}`}
              disabled={posting}
              onClick={() => setState({ kind: 'idle', error: null })}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`${BUTTON} ${IDLE} flex-1`}
              disabled={posting}
              onClick={() => send(state.text)}
            >
              Post comment
            </button>
          </div>
        </section>
      );
    }
    case 'done':
      return (
        <section aria-label="Comment">
          <p role="status" className="font-semibold">
            Your comment was posted in the results thread.
          </p>
        </section>
      );
  }
}
