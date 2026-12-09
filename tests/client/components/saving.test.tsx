// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InitLoader, RunSubmitter, SubmitResult } from '../../../src/client/api';
import { App } from '../../../src/client/App';
import type {
  BestResult,
  InitResponse,
  SubmitRequest,
  SubmitResponse,
} from '../../../src/shared/api';
import { simulate, summarize } from '../../../src/shared/sim/simulate';
import { resolveWorld } from '../../../src/shared/sim/world';
import { LOCAL_PUZZLE, localInitResponse } from '../../fixtures/localPuzzle';
import {
  buildLevel1Reference,
  installDomStubs,
  launchAndSkip,
  resetClientStorage,
  tapPlay,
} from './harness';

// Saving wired into the Client (task 4.9, Req 8.6, 12.9, 19.3, 23.6): every
// Launch replays locally at once and is submitted in parallel; the Server
// answer feeds the Result and Start screens and failures only show a banner.

function initWith(overrides: Partial<InitResponse> = {}): InitLoader {
  return async () => ({ ok: true, init: localInitResponse(overrides) });
}

function bestFrom(request: SubmitRequest): BestResult {
  return {
    design: request.design,
    summary: request.clientSummary,
    submittedAt: 1_000,
    onDay: true,
  };
}

function okResponse(
  request: SubmitRequest,
  overrides: Partial<SubmitResponse> = {}
): SubmitResult {
  return {
    ok: true,
    data: {
      summary: request.clientSummary,
      best: bestFrom(request),
      improved: true,
      streak: { current: 1, longest: 4 },
      rank: null,
      ...overrides,
    },
  };
}

/** A submitter whose calls are answered by hand. */
function manualSubmitter() {
  const calls: Array<{
    body: SubmitRequest;
    resolve: (result: SubmitResult) => void;
  }> = [];
  const submit: RunSubmitter = (body) =>
    new Promise((resolve) => {
      calls.push({ body, resolve });
    });
  return { submit, calls };
}

function call<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`no call ${index}`);
  return item;
}

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetClientStorage();
});

describe('saving after Launch', () => {
  it('submits the design and client summary and shows the Replay without waiting', async () => {
    const user = userEvent.setup();
    const { submit, calls } = manualSubmitter();
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);

    await tapPlay(user);
    await buildLevel1Reference(user);
    await user.click(screen.getByRole('button', { name: 'Launch!' }));

    // Replay is up although the Server has not answered.
    expect(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    ).toBeTruthy();
    expect(calls).toHaveLength(1);
    const { body } = call(calls, 0);
    expect(body.design.parts).toHaveLength(6);
    expect(body.design.passengers).toHaveLength(2);
    const world = resolveWorld(LOCAL_PUZZLE.level, LOCAL_PUZZLE.config);
    expect(body.clientSummary).toStrictEqual(summarize(simulate(body.design, world)));
    expect(body.clientSummary).not.toHaveProperty('frames');
    expect(body).not.toHaveProperty('config');

    await user.click(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    );
    expect(screen.getByText('Saving your result…')).toBeTruthy();
  });

  it('shows the Server summary, "New best!" and then the best and Streak on Start', async () => {
    const user = userEvent.setup();
    const { submit, calls } = manualSubmitter();
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);

    // Logged in with nothing saved yet.
    const progress = await screen.findByRole('region', { name: 'Your progress' });
    expect(progress.textContent).toContain('No best yet');
    expect(progress.textContent).toContain('Streak: 0 days');

    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(screen.getByText('Money saved: 27')).toBeTruthy();

    // The Server's numbers win if they ever differ from the local ones.
    const { body, resolve } = call(calls, 0);
    const serverSummary = { ...body.clientSummary, moneySaved: 30 };
    await act(async () => {
      resolve(
        okResponse(body, {
          summary: serverSummary,
          best: { ...bestFrom(body), summary: serverSummary },
        })
      );
    });
    expect(screen.getByText('New best!')).toBeTruthy();
    expect(screen.getByText('Money saved: 30')).toBeTruthy();
    const saving = screen.getByRole('region', { name: 'Saving' });
    expect(saving.textContent).toContain('Best: 2 passengers delivered · 30 saved');

    await user.click(screen.getByRole('button', { name: 'Menu' }));
    const after = screen.getByRole('region', { name: 'Your progress' });
    expect(after.textContent).toContain('Your best: 2 passengers delivered · 30 saved');
    expect(after.textContent).toContain('Streak: 1 day');
    expect(after.textContent).toContain('Longest: 4 days');
  });

  it('shows "Saved." when the run did not improve the best', async () => {
    const user = userEvent.setup();
    const submit: RunSubmitter = async (body) => okResponse(body, { improved: false });
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(await screen.findByText('Saved.')).toBeTruthy();
    expect(screen.queryByText('New best!')).toBeNull();
  });
});

describe('saving failures keep the game playable', () => {
  it('shows the storage banner on Start when init reports storageUnavailable, and Play still works', async () => {
    const user = userEvent.setup();
    const { submit } = manualSubmitter();
    render(
      <App
        loadInit={initWith({ storageUnavailable: true })}
        submitRun={submit}
        diagnostics={null}
      />
    );
    expect(await screen.findByText('Saving is temporarily unavailable.')).toBeTruthy();
    expect(screen.queryByText("This puzzle can't load")).toBeNull();
    await tapPlay(user);
    expect(screen.getByRole('group', { name: /^Build grid/ })).toBeTruthy();
  });

  it('shows the storage banner on Result and Start, and Retry and Play still work', async () => {
    const user = userEvent.setup();
    const submit = vi.fn<RunSubmitter>(async () => ({
      ok: false,
      code: 'storage_unavailable',
      status: 503,
    }));
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);

    expect(await screen.findByText('Saving is temporarily unavailable.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('button', { name: 'Launch!' })).toHaveProperty(
      'disabled',
      false
    );
    await launchAndSkip(user);
    expect(submit).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(screen.getByText('Saving is temporarily unavailable.')).toBeTruthy();
    await tapPlay(user);
    expect(screen.getByRole('group', { name: /^Build grid/ })).toBeTruthy();
  });

  it('shows "Slow down a moment" with the wait for a rate-limited run', async () => {
    const user = userEvent.setup();
    const submit: RunSubmitter = async () => ({
      ok: false,
      code: 'rate_limited',
      status: 429,
      retryAfter: 12,
    });
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(
      await screen.findByText('Slow down a moment. Try again in 12 s.')
    ).toBeTruthy();
    // The local result is still shown.
    expect(screen.getByText('Passengers delivered: 2')).toBeTruthy();
  });

  it('shows a generic message for other errors', async () => {
    const user = userEvent.setup();
    const submit: RunSubmitter = () => Promise.reject(new Error('boom'));
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(await screen.findByText("Couldn't save this run.")).toBeTruthy();
  });
});

describe('logged-out play', () => {
  it('never submits and shows the login hint on Start and Result', async () => {
    const user = userEvent.setup();
    const submit = vi.fn<RunSubmitter>();
    render(
      <App
        loadInit={initWith({ loggedIn: false })}
        submitRun={submit}
        diagnostics={null}
      />
    );
    const progress = await screen.findByRole('region', { name: 'Your progress' });
    expect(progress.textContent).toBe('Log in to save your best and streak.');
    expect(progress.textContent).not.toContain('Streak');

    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
    expect(
      within(screen.getByRole('region', { name: 'Saving' })).getByText(
        /Playing locally\. Log in to save your best and streak\./
      )
    ).toBeTruthy();
  });

  it('switches to local play when the Server answers not_logged_in', async () => {
    const user = userEvent.setup();
    const submit = vi.fn<RunSubmitter>(async () => ({
      ok: false,
      code: 'not_logged_in',
      status: 401,
    }));
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    expect(await screen.findByText(/Playing locally\./)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await launchAndSkip(user);
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe('out-of-order responses', () => {
  it('ignores a late answer for an earlier Launch', async () => {
    const user = userEvent.setup();
    const { submit, calls } = manualSubmitter();
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await launchAndSkip(user);
    expect(calls).toHaveLength(2);

    const second = call(calls, 1);
    await act(async () => {
      second.resolve(okResponse(second.body, { improved: false }));
    });
    expect(screen.getByText('Saved.')).toBeTruthy();

    const first = call(calls, 0);
    await act(async () => {
      first.resolve({ ok: false, code: 'storage_unavailable', status: 503 });
    });
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(screen.queryByText('Saving is temporarily unavailable.')).toBeNull();
  });

  it('keeps the newer "Saved." when a late "New best!" arrives for an earlier Launch', async () => {
    const user = userEvent.setup();
    const { submit, calls } = manualSubmitter();
    render(<App loadInit={initWith()} submitRun={submit} diagnostics={null} />);
    await tapPlay(user);
    await buildLevel1Reference(user);
    await launchAndSkip(user);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await launchAndSkip(user);

    const second = call(calls, 1);
    await act(async () => {
      second.resolve(okResponse(second.body, { improved: false }));
    });
    const first = call(calls, 0);
    await act(async () => {
      first.resolve(okResponse(first.body, { improved: true }));
    });
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(screen.queryByText('New best!')).toBeNull();
  });
});
