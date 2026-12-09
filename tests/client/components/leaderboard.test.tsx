// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  AwardsLoader,
  EntryReporter,
  InitLoader,
  LeaderboardLoader,
  LeaderboardResult,
  RunSubmitter,
  SubmitResult,
} from '../../../src/client/api';
import { App } from '../../../src/client/App';
import {
  AWARD_UNCLAIMED_TEXT,
  LEADERBOARD_EMPTY_TEXT,
  LEADERBOARD_ERROR_TEXT,
} from '../../../src/client/screens/communityText';
import type {
  AwardHolder,
  InitResponse,
  LeaderboardEntry,
  LeaderboardResponse,
  SubmitRequest,
} from '../../../src/shared/api';
import { LOCAL_PUZZLE, localInitResponse } from '../../fixtures/localPuzzle';
import {
  buildLevel1Reference,
  installDomStubs,
  launchAndSkip,
  resetClientStorage,
  silentSubmit,
  tapPlay,
} from './harness';

// Daily_Leaderboard and Awards on the Client (task 6.12, Req 13.3, 14.8,
// 18.1): the Result screen lists the top rows with the player's rank and own
// row, and both Start and Result show the three Award holders. Report
// controls appear only on other players' entries for logged-in viewers.

const DAY = LOCAL_PUZZLE.config.puzzleDay;
const LB_NAME = "Today's leaderboard";
const AWARDS_NAME = "Today's awards";

const entryId = (n: number) => `e_${n.toString(16).padStart(24, '0')}`;

function row(rank: number, overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return {
    rank,
    label: `Rafter #${rank}`,
    boatName: `Boat ${rank}`,
    delivered: 2,
    moneySaved: 30 - rank,
    isYou: false,
    // The Server sends report ids only for other players' rows.
    ...(overrides.isYou === true ? {} : { entryId: entryId(rank) }),
    ...overrides,
  };
}

function boardOf(
  entries: LeaderboardEntry[],
  you: LeaderboardResponse['you'] = null
): LeaderboardLoader {
  return async () => ({ ok: true, data: { puzzleDay: DAY, entries, you } });
}

function okSubmit(name: string, rank: number | null): RunSubmitter {
  return async (body: SubmitRequest) => ({
    ok: true,
    data: {
      summary: body.clientSummary,
      best: {
        design: body.design,
        summary: body.clientSummary,
        name,
        submittedAt: 1_000,
        onDay: true,
      },
      improved: true,
      streak: { current: 1, longest: 1 },
      rank,
    },
  });
}

const noReports: EntryReporter = async () => ({
  ok: true,
  data: { reported: true, alreadyReported: false },
});

type RenderOptions = {
  init?: Partial<InitResponse>;
  submitRun?: RunSubmitter;
  loadLeaderboard?: LeaderboardLoader;
  loadAwards?: AwardsLoader;
};

function renderApp({
  init = {},
  submitRun = silentSubmit,
  loadLeaderboard = boardOf([]),
  loadAwards = async () => ({ ok: true, data: [] }),
}: RenderOptions) {
  const loadInit: InitLoader = async () => ({ ok: true, init: localInitResponse(init) });
  render(
    <App
      loadInit={loadInit}
      submitRun={submitRun}
      diagnostics={null}
      report={noReports}
      loadLeaderboard={loadLeaderboard}
      loadAwards={loadAwards}
    />
  );
}

async function reachResult(user: ReturnType<typeof userEvent.setup>) {
  await tapPlay(user);
  await buildLevel1Reference(user);
  await launchAndSkip(user);
  expect(screen.getByRole('heading', { name: 'Made it across!' })).toBeTruthy();
}

function region(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

function topRows(): HTMLElement[] {
  return within(within(region(LB_NAME)).getByRole('list', { name: 'Top rafts' })).getAllByRole(
    'listitem'
  );
}

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
  resetClientStorage();
});

describe('Daily_Leaderboard on the Result screen (Req 13.3, 18.1)', () => {
  it('lists the top rows in order, highlights the player and shows their rank', async () => {
    const user = userEvent.setup();
    const entries = [
      row(1),
      row(2, { isYou: true, label: 'Rafter #ME', boatName: 'My Raft' }),
      row(3),
    ];
    renderApp({
      submitRun: okSubmit('My Raft', 2),
      loadLeaderboard: boardOf(entries, { rank: 2, delivered: 2, moneySaved: 28 }),
    });
    await reachResult(user);

    const board = region(LB_NAME);
    expect((await within(board).findByTestId('your-rank')).textContent).toBe('Your rank: #2');
    const items = topRows();
    expect(items.map((item) => within(item).getByText(/^Boat|^My Raft/).textContent)).toEqual([
      'Boat 1',
      'My Raft',
      'Boat 3',
    ]);
    expect(items[0]?.textContent).toContain('Rank #1');
    expect(items[0]?.textContent).toContain('by Rafter #1');
    expect(items[0]?.textContent).toContain('2 delivered · 29 saved');
    expect(items[1]?.getAttribute('data-you')).toBe('true');
    expect(items[1]?.textContent).toContain('by Rafter #ME (you)');
    expect(items[0]?.getAttribute('data-you')).toBeNull();

    // Report controls on others' rows only.
    expect(within(board).getByRole('button', { name: 'Report Boat 1' })).toBeTruthy();
    expect(within(board).getByRole('button', { name: 'Report Boat 3' })).toBeTruthy();
    expect(within(board).queryByRole('button', { name: 'Report My Raft' })).toBeNull();
  });

  it('reloads after the submission is saved so the new Score is included', async () => {
    const user = userEvent.setup();
    let resolveSubmit: (result: SubmitResult) => void = () => {};
    let request: SubmitRequest | undefined;
    const submitRun: RunSubmitter = (body) =>
      new Promise((resolve) => {
        request = body;
        resolveSubmit = resolve;
      });
    const answers: LeaderboardResult[] = [
      { ok: true, data: { puzzleDay: DAY, entries: [], you: null } },
      {
        ok: true,
        data: {
          puzzleDay: DAY,
          entries: [row(1, { isYou: true, boatName: 'My Raft' })],
          you: { rank: 1, delivered: 2, moneySaved: 29 },
        },
      },
    ];
    let loads = 0;
    const loadLeaderboard: LeaderboardLoader = async () => {
      const answer = answers[Math.min(loads, answers.length - 1)];
      loads++;
      if (answer === undefined) throw new Error('no answer');
      return answer;
    };
    renderApp({ submitRun, loadLeaderboard });
    await reachResult(user);
    expect(await within(region(LB_NAME)).findByText(LEADERBOARD_EMPTY_TEXT)).toBeTruthy();
    expect(loads).toBe(1);

    const sent = request;
    if (sent === undefined) throw new Error('no submission');
    const saved = await okSubmit('My Raft', 1)(sent);
    await act(async () => resolveSubmit(saved));

    expect((await within(region(LB_NAME)).findByTestId('your-rank')).textContent).toBe(
      'Your rank: #1'
    );
    expect(await within(region(LB_NAME)).findByText('My Raft')).toBeTruthy();
    expect(loads).toBe(2);
  });

  it('adds the player row below the top 10 when they rank lower', async () => {
    const user = userEvent.setup();
    const top = Array.from({ length: 10 }, (_, i) => row(i + 1));
    renderApp({
      submitRun: okSubmit('Slow Tub', 14),
      loadLeaderboard: boardOf(top, { rank: 14, delivered: 1, moneySaved: 3 }),
    });
    await reachResult(user);

    const board = region(LB_NAME);
    const own = await within(board).findByRole('list', { name: 'Your place' });
    expect(topRows()).toHaveLength(10);
    const ownItem = within(own).getByRole('listitem');
    expect(ownItem.getAttribute('data-you')).toBe('true');
    expect(ownItem.textContent).toContain('Rank #14');
    expect(ownItem.textContent).toContain('Slow Tub');
    expect(ownItem.textContent).toContain('1 delivered · 3 saved');
    expect(within(own).queryByRole('button', { name: /^Report/ })).toBeNull();
    expect(within(board).getByTestId('your-rank').textContent).toBe('Your rank: #14');
  });

  it('shows the empty and error states', async () => {
    const user = userEvent.setup();
    renderApp({});
    await reachResult(user);
    expect(await within(region(LB_NAME)).findByText(LEADERBOARD_EMPTY_TEXT)).toBeTruthy();
    expect(within(region(LB_NAME)).queryByTestId('your-rank')).toBeNull();
    cleanup();
    resetClientStorage();

    renderApp({
      loadLeaderboard: async () => ({ ok: false, code: 'storage_unavailable', status: 503 }),
    });
    await reachResult(user);
    expect(await within(region(LB_NAME)).findByText(LEADERBOARD_ERROR_TEXT)).toBeTruthy();
  });

  it('shows the public rows to a logged-out viewer without rank or report controls', async () => {
    const user = userEvent.setup();
    let loads = 0;
    const base = boardOf([row(1), row(2)]);
    const loadLeaderboard: LeaderboardLoader = () => {
      loads++;
      return base();
    };
    renderApp({ init: { loggedIn: false }, loadLeaderboard });
    await reachResult(user);

    expect(await within(region(LB_NAME)).findByText('Boat 1')).toBeTruthy();
    expect(topRows()).toHaveLength(2);
    expect(within(region(LB_NAME)).queryByTestId('your-rank')).toBeNull();
    expect(within(region(LB_NAME)).queryByRole('button', { name: /^Report/ })).toBeNull();
    expect(loads).toBe(1);
  });
});

describe('Award holders (Req 14.8, 18.1)', () => {
  const cheapest: AwardHolder = {
    kind: 'cheapest',
    label: 'Rafter #4F2K',
    boatName: 'Penny Pincher',
    value: 12,
    isYou: false,
    entryId: entryId(77),
  };
  const fastest: AwardHolder = {
    kind: 'fastest',
    label: 'Rafter #ME',
    boatName: 'My Raft',
    value: 929,
    isYou: true,
  };

  it('shows each Award with its value, holder and Boat_Name on Start', async () => {
    renderApp({ init: { awards: [fastest, cheapest] } });
    await screen.findByRole('button', { name: 'Play' });

    const card = region(AWARDS_NAME);
    const items = within(card).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]?.textContent).toContain('Cheapest · Cost 12');
    expect(items[0]?.textContent).toContain('Penny Pincher');
    expect(items[0]?.textContent).toContain('by Rafter #4F2K');
    expect(items[1]?.textContent).toContain('Fastest · 15.5 s');
    expect(items[1]?.textContent).toContain('by Rafter #ME (you)');
    expect(items[2]?.textContent).toContain('Fewest parts');
    expect(items[2]?.textContent).toContain(AWARD_UNCLAIMED_TEXT);

    expect(within(card).getByRole('button', { name: 'Report Penny Pincher' })).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Report My Raft' })).toBeNull();
    expect(within(card).getAllByRole('button')).toHaveLength(1);
  });

  it('hides report controls from logged-out viewers', async () => {
    renderApp({ init: { loggedIn: false, awards: [cheapest] } });
    await screen.findByRole('button', { name: 'Play' });
    expect(within(region(AWARDS_NAME)).getByText('Penny Pincher')).toBeTruthy();
    expect(within(region(AWARDS_NAME)).queryByRole('button')).toBeNull();
  });

  it('shows the Awards on Result and refreshes them after a saved Success', async () => {
    const user = userEvent.setup();
    let awardLoads = 0;
    const fewest: AwardHolder = {
      kind: 'fewest',
      label: 'Rafter #ME',
      boatName: 'My Raft',
      value: 6,
      isYou: true,
    };
    renderApp({
      init: { awards: [cheapest] },
      submitRun: okSubmit('My Raft', 1),
      loadAwards: async () => {
        awardLoads++;
        return { ok: true, data: [cheapest, fewest] };
      },
    });
    await reachResult(user);

    const card = region(AWARDS_NAME);
    expect(await within(card).findByText('Fewest parts · 6 parts')).toBeTruthy();
    expect(within(card).getByText('Cheapest ·', { exact: false }).textContent).toBe(
      'Cheapest · Cost 12'
    );
    expect(awardLoads).toBe(1);

    // Back on Start the refreshed holders stay.
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(within(region(AWARDS_NAME)).getByText('Fewest parts · 6 parts')).toBeTruthy();
  });

  it('shows Not yet claimed for every Award when none is held', async () => {
    renderApp({});
    await screen.findByRole('button', { name: 'Play' });
    expect(within(region(AWARDS_NAME)).getAllByText(AWARD_UNCLAIMED_TEXT)).toHaveLength(3);
  });
});
