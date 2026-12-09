import { describe, expect, it } from 'vitest';
import { awardsFromInit, fetchLeaderboard } from '../../../src/client/api';
import {
  awardsHeading,
  awardSlots,
  awardValueText,
  leaderboardHeading,
  leaderboardRows,
  rankText,
  scoreText,
  UNNAMED_BOAT,
  yourRankText,
} from '../../../src/client/screens/communityText';
import type {
  AwardHolder,
  LeaderboardEntry,
  LeaderboardResponse,
} from '../../../src/shared/api';
import { localInitResponse } from '../../fixtures/localPuzzle';

// Text and row helpers for the leaderboard and Award cards (task 6.12).

const entry = (rank: number, isYou = false): LeaderboardEntry => ({
  rank,
  label: `Rafter #${rank}`,
  boatName: `Boat ${rank}`,
  delivered: 2,
  moneySaved: 30 - rank,
  isYou,
});

const board = (
  entries: LeaderboardEntry[],
  you: LeaderboardResponse['you']
): LeaderboardResponse => ({ puzzleDay: '2026-01-05', entries, you });

describe('awardValueText', () => {
  it('shows cost, voyage seconds and part count', () => {
    expect(awardValueText('cheapest', 12)).toBe('Cost 12');
    // Same rounding as the Result screen: (endTick + 1) / 60 to one decimal.
    expect(awardValueText('fastest', 929)).toBe('15.5 s');
    expect(awardValueText('fastest', 59)).toBe('1.0 s');
    expect(awardValueText('fewest', 1)).toBe('1 part');
    expect(awardValueText('fewest', 6)).toBe('6 parts');
  });
});

describe('awardSlots', () => {
  it('lists cheapest, fastest, fewest in order with missing holders empty', () => {
    const fewest: AwardHolder = { kind: 'fewest', label: 'A', value: 4, isYou: false };
    const cheapest: AwardHolder = { kind: 'cheapest', label: 'B', value: 9, isYou: true };
    expect(awardSlots([fewest, cheapest])).toEqual([
      { kind: 'cheapest', holder: cheapest },
      { kind: 'fastest', holder: undefined },
      { kind: 'fewest', holder: fewest },
    ]);
    expect(awardSlots([]).map((slot) => slot.holder)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('headings', () => {
  it('say "Today" on the current day and name the day on old posts', () => {
    expect(awardsHeading(true, '2026-01-05')).toBe("Today's awards");
    expect(awardsHeading(false, '2026-01-05')).toBe('Awards · 2026-01-05');
    expect(leaderboardHeading(true, '2026-01-05')).toBe("Today's leaderboard");
    expect(leaderboardHeading(false, '2026-01-05')).toBe('Leaderboard · 2026-01-05');
  });
});

describe('rank and score text', () => {
  it('formats ranks and scores', () => {
    expect(rankText(3)).toBe('#3');
    expect(yourRankText(14)).toBe('Your rank: #14');
    expect(scoreText(2, 27)).toBe('2 delivered · 27 saved');
  });
});

describe('leaderboardRows', () => {
  it('adds no own row when the viewer is in the top rows or not ranked', () => {
    const top = [entry(1), entry(2, true)];
    expect(
      leaderboardRows(board(top, { rank: 2, delivered: 2, moneySaved: 28 }), 'You', 'Mine')
    ).toEqual({ top, own: null });
    expect(leaderboardRows(board(top.slice(0, 1), null), 'You', 'Mine').own).toBeNull();
  });

  it('adds the viewer row from `you` when they rank below the top rows', () => {
    const top = [entry(1), entry(2)];
    const rows = leaderboardRows(
      board(top, { rank: 14, delivered: 1, moneySaved: 5 }),
      'You',
      'Mine'
    );
    expect(rows.top).toEqual(top);
    expect(rows.own).toEqual({
      rank: 14,
      label: 'You',
      boatName: 'Mine',
      delivered: 1,
      moneySaved: 5,
      isYou: true,
    });
    expect(
      leaderboardRows(board(top, { rank: 3, delivered: 1, moneySaved: 5 }), 'You', undefined)
        .own?.boatName
    ).toBe(UNNAMED_BOAT);
  });
});

describe('awardsFromInit', () => {
  const holder: AwardHolder = { kind: 'cheapest', label: 'A', value: 9, isYou: false };

  it('returns the init Award holders', async () => {
    const load = awardsFromInit(async () => ({
      ok: true,
      init: localInitResponse({ awards: [holder] }),
    }));
    expect(await load()).toEqual({ ok: true, data: [holder] });
  });

  it('fails when init failed, threw or could not read saved data', async () => {
    expect(
      await awardsFromInit(async () => ({ ok: false, code: 'http_error', status: 500 }))()
    ).toEqual({ ok: false, code: 'http_error', status: 500 });
    expect(await awardsFromInit(() => Promise.reject(new Error('boom')))()).toEqual({
      ok: false,
      code: 'network_error',
      status: 0,
    });
    const unavailable = await awardsFromInit(async () => ({
      ok: true,
      init: localInitResponse({ awards: [], storageUnavailable: true }),
    }))();
    expect(unavailable.ok).toBe(false);
  });
});

describe('fetchLeaderboard', () => {
  it('parses the response and maps errors', async () => {
    const body = board([entry(1)], null);
    expect(
      await fetchLeaderboard(async () => new Response(JSON.stringify(body), { status: 200 }))
    ).toEqual({ ok: true, data: body });
    expect(
      await fetchLeaderboard(
        async () =>
          new Response(JSON.stringify({ code: 'storage_unavailable' }), { status: 503 })
      )
    ).toEqual({ ok: false, code: 'storage_unavailable', status: 503 });
  });
});
