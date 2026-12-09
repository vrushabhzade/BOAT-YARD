// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommentPreviewLoader,
  InitLoader,
  RunSubmitter,
  ScoreCommenter,
} from '../../../src/client/api';
import { fetchCommentPreview, postScoreComment } from '../../../src/client/api';
import { App } from '../../../src/client/App';
import {
  COMMENT_NOTE,
  COMMENT_POSTED,
  type Notify,
  type ToastMessage,
} from '../../../src/client/screens/CommentResult';
import type { BestResult, InitResponse } from '../../../src/shared/api';
import { simulate, summarize } from '../../../src/shared/sim/simulate';
import { resolveWorld } from '../../../src/shared/sim/world';
import { LOCAL_PUZZLE, localInitResponse } from '../../fixtures/localPuzzle';
import {
  buildLevel1Reference,
  installDomStubs,
  launchAndSkip,
  resetClientStorage,
  silentSubmit,
  tapPlay,
  UI_FLOW_TIMEOUT_MS,
} from './harness';

// The tests' tsconfig resolves @devvit/web/client without the `browser`
// condition, so the spy is held here instead of imported from the module.
const showToast = vi.hoisted(() => vi.fn());
vi.mock('@devvit/web/client', async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, showToast };
});

// "Comment my result" on the Client (task 6.11, Req 17.1-17.4, 17.7): a
// separate button for a logged-in player with a Best_Result, a preview of
// the exact text with a note, Post comment / Cancel, and error handling that
// keeps the player on the Result screen.

const REF = LOCAL_PUZZLE.level.referenceSolutions.default;
const WORLD = resolveWorld(LOCAL_PUZZLE.level, LOCAL_PUZZLE.config);
const SUMMARY = summarize(simulate(REF, WORLD));
const BEST: BestResult = { design: REF, summary: SUMMARY, name: 'My Raft', submittedAt: 0, onDay: true };
const PREVIEW_TEXT = '🛶 "My Raft" delivered 2 passengers with 27 to spare on Boat Yard 2026-01-05.';

/** The Server saved the run; BEST stays the Best_Result. */
const savedSubmit: RunSubmitter = async () => ({
  ok: true,
  data: { summary: SUMMARY, best: BEST, improved: false, streak: { current: 1, longest: 1 }, rank: 1 },
});
/** Saving failed, so no Best_Result is known. */
const failedSubmit: RunSubmitter = async () => ({
  ok: false,
  code: 'storage_unavailable',
  status: 503,
});

type RenderOptions = {
  init?: Partial<InitResponse>;
  submitRun?: RunSubmitter;
  loadCommentPreview?: CommentPreviewLoader;
  postComment?: ScoreCommenter;
  notify?: Notify;
};

function renderApp({
  init = { best: BEST },
  submitRun = savedSubmit,
  loadCommentPreview = async () => ({ ok: true, data: { text: PREVIEW_TEXT } }),
  postComment = async () => ({ ok: true, data: { commentId: 't1_reply' } }),
  notify,
}: RenderOptions) {
  const loadInit: InitLoader = async () => ({ ok: true, init: localInitResponse(init) });
  render(
    <App
      loadInit={loadInit}
      submitRun={submitRun}
      diagnostics={null}
      loadCommentPreview={loadCommentPreview}
      postComment={postComment}
      {...(notify === undefined ? {} : { notify })}
    />
  );
}

async function reachResult(user: ReturnType<typeof userEvent.setup>) {
  await tapPlay(user);
  await buildLevel1Reference(user);
  await launchAndSkip(user);
  expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
}

const commentButton = () => screen.queryByRole('button', { name: /Comment my result/ });
const findCommentButton = () => screen.findByRole('button', { name: /Comment my result/ });

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
  showToast.mockClear();
});

afterEach(() => {
  cleanup();
  resetClientStorage();
});

describe('Comment my result button (Req 17.1, 17.4)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('is hidden when logged out, without a Best_Result or while saving', async () => {
    const user = userEvent.setup();
    renderApp({ init: { best: null }, submitRun: failedSubmit });
    await reachResult(user);
    await screen.findByText(/Saving is temporarily unavailable/);
    expect(commentButton()).toBeNull();
    // Retry and Menu still work without commenting.
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    cleanup();
    resetClientStorage();

    renderApp({ init: { best: BEST, loggedIn: false } });
    await reachResult(user);
    expect(commentButton()).toBeNull();
    cleanup();
    resetClientStorage();

    // A save still in flight: the preview could show an outdated best.
    renderApp({ init: { best: BEST }, submitRun: silentSubmit });
    await reachResult(user);
    expect(screen.getByText('Saving your result…')).toBeTruthy();
    expect(commentButton()).toBeNull();
  });

  it('is its own control, separate from Retry, Menu and Ghost boats', async () => {
    const user = userEvent.setup();
    renderApp({ init: { best: BEST, hasSuccess: true } });
    await reachResult(user);
    const button = await findCommentButton();
    expect(button.textContent).toBe('💬 Comment my result');
    for (const name of ['Retry', 'Menu', /Ghost boats/]) {
      expect(screen.getByRole('button', { name })).not.toBe(button);
    }
  });
});

describe('Preview and confirm (Req 17.2, 17.3)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('shows the exact text and the note, and posts only after Post comment', async () => {
    const user = userEvent.setup();
    const posted: string[] = [];
    const toasts: ToastMessage[] = [];
    renderApp({
      postComment: async () => {
        posted.push('post');
        return { ok: true, data: { commentId: 't1_reply' } };
      },
      notify: (toast) => toasts.push(toast),
    });
    await reachResult(user);
    await user.click(await findCommentButton());

    const panel = await screen.findByRole('group', { name: 'Confirm comment' });
    expect(within(panel).getByTestId('comment-preview').textContent).toBe(PREVIEW_TEXT);
    expect(within(panel).getByText(COMMENT_NOTE)).toBeTruthy();
    expect(posted).toEqual([]);

    await user.click(within(panel).getByRole('button', { name: 'Post comment' }));
    expect(await screen.findByText(/Your comment was posted/)).toBeTruthy();
    expect(posted).toEqual(['post']);
    expect(toasts).toEqual([{ text: COMMENT_POSTED, appearance: 'success' }]);
    expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
  });

  it('Cancel posts nothing and brings the button back', async () => {
    const user = userEvent.setup();
    let posts = 0;
    renderApp({
      postComment: async () => {
        posts++;
        return { ok: true, data: { commentId: 't1_reply' } };
      },
    });
    await reachResult(user);
    await user.click(await findCommentButton());
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(posts).toBe(0);
    expect(commentButton()).toBeTruthy();
  });

  it('uses showToast from @devvit/web/client by default', async () => {
    const user = userEvent.setup();
    renderApp({});
    await reachResult(user);
    await user.click(await findCommentButton());
    await user.click(await screen.findByRole('button', { name: 'Post comment' }));
    await screen.findByText(/Your comment was posted/);
    expect(showToast).toHaveBeenCalledWith({ text: COMMENT_POSTED, appearance: 'success' });
  });
});

describe('Failure (Req 17.7)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('shows an error and a toast and stays on the Result screen', async () => {
    const user = userEvent.setup();
    const toasts: ToastMessage[] = [];
    renderApp({
      postComment: async () => ({ ok: false, code: 'comment_failed', status: 502 }),
      notify: (toast) => toasts.push(toast),
    });
    await reachResult(user);
    await user.click(await findCommentButton());
    await user.click(await screen.findByRole('button', { name: 'Post comment' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      "Couldn't post your comment. Try again later."
    );
    expect(toasts).toEqual([
      { text: "Couldn't post your comment. Try again later.", appearance: 'neutral' },
    ]);
    expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
    expect(commentButton()).toBeTruthy();
  });

  it('shows an error when the preview cannot load', async () => {
    const user = userEvent.setup();
    renderApp({
      loadCommentPreview: async () => ({ ok: false, code: 'rate_limited', status: 429 }),
      notify: () => {},
    });
    await reachResult(user);
    await user.click(await findCommentButton());
    expect((await screen.findByRole('alert')).textContent).toMatch(/Try again in a few minutes/);
    expect(screen.queryByRole('group', { name: 'Confirm comment' })).toBeNull();
  });
});

describe('comment API calls', () => {
  it('sends exactly { confirm: true } and parses the responses', async () => {
    const requests: Array<{ input: string; init: RequestInit | undefined }> = [];
    const result = await postScoreComment(async (input, init) => {
      requests.push({ input, init });
      return new Response(JSON.stringify({ commentId: 't1_abc' }), { status: 200 });
    });
    expect(result).toEqual({ ok: true, data: { commentId: 't1_abc' } });
    expect(requests[0]?.input).toBe('/api/comment');
    expect(requests[0]?.init?.method).toBe('POST');
    expect(requests[0]?.init?.body).toBe('{"confirm":true}');

    expect(
      await fetchCommentPreview(
        async () => new Response(JSON.stringify({ code: 'no_best' }), { status: 404 })
      )
    ).toEqual({ ok: false, code: 'no_best', status: 404 });
  });
});
