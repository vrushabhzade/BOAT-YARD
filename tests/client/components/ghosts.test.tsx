// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  EntryReporter,
  GhostsLoader,
  InitLoader,
  RunSubmitter,
} from '../../../src/client/api';
import { fetchGhosts } from '../../../src/client/api';
import { App } from '../../../src/client/App';
import { MORE_GHOSTS_TEXT } from '../../../src/client/screens/Ghosts';
import type { GhostBoat, InitResponse } from '../../../src/shared/api';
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
} from './harness';

// Ghost_Boats on the Client (task 6.10, Req 15.1, 15.4-15.6, 18.1): the
// Result screen offers them only after a verified Success; the view lists
// the Server's ghosts with a report control each, replays one locally and
// comes back to the list.

const REF = LOCAL_PUZZLE.level.referenceSolutions.default;
const WORLD = resolveWorld(LOCAL_PUZZLE.level, LOCAL_PUZZLE.config);

const ghost = (n: number, boatName: string, label: string): GhostBoat => ({
  entryId: `e_${String(n).repeat(24)}`,
  boatName,
  delivered: 2,
  moneySaved: 27,
  label,
  design: REF,
});

const TWO_GHOSTS: GhostBoat[] = [
  ghost(1, 'Soggy Tub', 'bob_boats'),
  ghost(2, 'Duck Dinghy', 'Rafter #4F2K'),
];

const noReports: EntryReporter = async () => ({
  ok: true,
  data: { reported: true, alreadyReported: false },
});

type RenderOptions = {
  init?: Partial<InitResponse>;
  loadGhosts?: GhostsLoader;
  submitRun?: RunSubmitter;
  report?: EntryReporter;
};

function renderApp({
  init = {},
  loadGhosts = async () => ({ ok: true, data: { ghosts: TWO_GHOSTS, more: false } }),
  submitRun = silentSubmit,
  report = noReports,
}: RenderOptions) {
  const loadInit: InitLoader = async () => ({ ok: true, init: localInitResponse(init) });
  render(
    <App
      loadInit={loadInit}
      submitRun={submitRun}
      diagnostics={null}
      loadGhosts={loadGhosts}
      report={report}
    />
  );
}

async function reachResult(user: ReturnType<typeof userEvent.setup>) {
  await tapPlay(user);
  await buildLevel1Reference(user);
  await launchAndSkip(user);
  expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
}

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
  resetClientStorage();
});

describe('Ghost boats button (Req 15.1)', () => {
  it('is hidden while the player has no verified Success', async () => {
    const user = userEvent.setup();
    renderApp({ init: { hasSuccess: false } });
    await reachResult(user);
    expect(screen.queryByRole('button', { name: /Ghost boats/ })).toBeNull();
  });

  it('appears once the Server verifies a Success', async () => {
    const user = userEvent.setup();
    const summary = summarize(simulate(REF, WORLD));
    const submitRun: RunSubmitter = async () => ({
      ok: true,
      data: {
        summary,
        best: { design: REF, summary, name: 'My Raft', submittedAt: 0, onDay: true },
        improved: true,
        streak: { current: 1, longest: 1 },
        rank: 1,
      },
    });
    renderApp({ init: { hasSuccess: false }, submitRun });
    await reachResult(user);
    expect(await screen.findByRole('button', { name: /Ghost boats/ })).toBeTruthy();
  });
});

describe('Ghost boats view (Req 15.4-15.6, 18.1)', () => {
  it('lists the ghosts with Score, label and a report control, and the more-to-come message', async () => {
    const user = userEvent.setup();
    renderApp({ init: { hasSuccess: true } });
    await reachResult(user);
    await user.click(screen.getByRole('button', { name: /Ghost boats/ }));

    const list = await screen.findByRole('list', { name: 'Ghost boats' });
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect(screen.getByText('Soggy Tub')).toBeTruthy();
    expect(screen.getByText('by bob_boats')).toBeTruthy();
    expect(screen.getByText('by Rafter #4F2K')).toBeTruthy();
    expect(screen.getAllByText('2 passengers delivered · 27 saved')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Report Soggy Tub' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Report Duck Dinghy' })).toBeTruthy();
    expect(screen.getByText(MORE_GHOSTS_TEXT)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
  });

  it('does not show the message when three ghosts are listed', async () => {
    const user = userEvent.setup();
    const three = [...TWO_GHOSTS, ghost(3, 'Frog Ferry', 'Sailor #0001')];
    renderApp({
      init: { hasSuccess: true },
      loadGhosts: async () => ({ ok: true, data: { ghosts: three, more: true } }),
    });
    await reachResult(user);
    await user.click(screen.getByRole('button', { name: /Ghost boats/ }));
    expect(await screen.findByText('Frog Ferry')).toBeTruthy();
    expect(screen.queryByText(MORE_GHOSTS_TEXT)).toBeNull();
  });

  it('Watch replays the ghost locally and Skip returns to the list without reloading it', async () => {
    const user = userEvent.setup();
    let loads = 0;
    renderApp({
      init: { hasSuccess: true },
      loadGhosts: async () => {
        loads++;
        return { ok: true, data: { ghosts: TWO_GHOSTS, more: false } };
      },
    });
    await reachResult(user);
    await user.click(screen.getByRole('button', { name: /Ghost boats/ }));
    await user.click(await screen.findByRole('button', { name: 'Watch Soggy Tub' }));

    expect(screen.getByRole('status').textContent).toBe('Watching “Soggy Tub”…');
    expect(screen.getByRole('img', { name: 'Replay of “Soggy Tub” crossing the river' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Skip replay and show the result' }));

    expect(screen.getByRole('list', { name: 'Ghost boats' })).toBeTruthy();
    expect(loads).toBe(1);
  });

  it('shows a message when the Server refuses or fails', async () => {
    const user = userEvent.setup();
    renderApp({
      init: { hasSuccess: true },
      loadGhosts: async () => ({ ok: false, code: 'no_success', status: 403 }),
    });
    await reachResult(user);
    await user.click(screen.getByRole('button', { name: /Ghost boats/ }));
    expect(await screen.findByText(/Get your raft across first/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Ghost boats' })).toBeNull();
    cleanup();
    resetClientStorage();

    renderApp({
      init: { hasSuccess: true },
      loadGhosts: async () => ({ ok: false, code: 'storage_unavailable', status: 503 }),
    });
    await reachResult(user);
    await user.click(screen.getByRole('button', { name: /Ghost boats/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't load ghost boats/);
  });
});

describe('fetchGhosts', () => {
  it('parses the response and turns 403 into a failed call', async () => {
    const body = { ghosts: TWO_GHOSTS, more: false };
    expect(
      await fetchGhosts(async () => new Response(JSON.stringify(body), { status: 200 }))
    ).toEqual({ ok: true, data: body });
    expect(
      await fetchGhosts(
        async () => new Response(JSON.stringify({ code: 'no_success' }), { status: 403 })
      )
    ).toEqual({ ok: false, code: 'no_success', status: 403 });
  });
});
