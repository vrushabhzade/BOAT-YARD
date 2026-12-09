import { describe, expect, it } from 'vitest';
import type { SubmitResult } from '../../src/client/api';
import {
  bestLine,
  initialSavingState,
  saveBanner,
  savingReducer,
  type SavingAction,
  type SavingState,
} from '../../src/client/saving';
import type { BestResult, SubmitResponse } from '../../src/shared/api';
import type { RaftDesign, RunSummary } from '../../src/shared/sim/types';
import { localInitResponse } from '../fixtures/localPuzzle';

// Client saving state (task 4.9): launch ids, stale responses, the cached
// Best_Result and Streak, and the banner text.

const design: RaftDesign = { v: 1, parts: [], passengers: [] };

function summaryWith(delivered: number, moneySaved: number): RunSummary {
  return {
    outcome: delivered > 0 ? 'success' : 'failure',
    ...(delivered > 0 ? {} : { reason: 'sank' }),
    endTick: 500,
    delivered,
    cost: 60 - moneySaved,
    moneySaved,
    partCount: 6,
    bonusAchieved: false,
  };
}

function bestWith(delivered: number, moneySaved: number): BestResult {
  return {
    design,
    summary: summaryWith(delivered, moneySaved),
    submittedAt: 1,
    onDay: true,
  };
}

function ok(
  best: BestResult,
  improved: boolean,
  streak: SubmitResponse['streak'] = null
): SubmitResult {
  return {
    ok: true,
    data: { summary: best.summary, best, improved, streak, rank: null },
  };
}

function apply(state: SavingState, ...actions: SavingAction[]): SavingState {
  return actions.reduce(savingReducer, state);
}

const loggedIn = initialSavingState(localInitResponse());

describe('savingReducer', () => {
  it('starts from the init response', () => {
    const best = bestWith(2, 20);
    const state = initialSavingState(
      localInitResponse({
        best,
        streak: { current: 2, longest: 4 },
        hasSuccess: true,
      })
    );
    expect(state).toStrictEqual({
      loggedIn: true,
      latestLaunch: 0,
      status: { kind: 'idle' },
      best,
      streak: { current: 2, longest: 4 },
      hasSuccess: true,
    });
  });

  it('starts with the storage banner when init reports storageUnavailable, and a later save clears it', () => {
    const start = initialSavingState(localInitResponse({ storageUnavailable: true }));
    expect(saveBanner(start.status)).toBe('Saving is temporarily unavailable.');
    const saved = apply(
      start,
      { type: 'submit_started', launchId: 1 },
      { type: 'submit_finished', launchId: 1, result: ok(bestWith(2, 27), true) }
    );
    expect(saveBanner(saved.status)).toBeNull();
  });

  it('applies the response of the latest launch', () => {
    const best = bestWith(2, 27);
    const state = apply(
      loggedIn,
      { type: 'submit_started', launchId: 1 },
      {
        type: 'submit_finished',
        launchId: 1,
        result: ok(best, true, { current: 1, longest: 1 }),
      }
    );
    expect(state.status.kind).toBe('saved');
    expect(state.best).toBe(best);
    expect(state.streak).toStrictEqual({ current: 1, longest: 1 });
    expect(state.hasSuccess).toBe(true);
  });

  it('keeps the previous Streak when the response has none', () => {
    const start = initialSavingState(
      localInitResponse({ streak: { current: 3, longest: 3 } })
    );
    const state = apply(
      start,
      { type: 'submit_started', launchId: 1 },
      { type: 'submit_finished', launchId: 1, result: ok(bestWith(0, 10), true) }
    );
    expect(state.streak).toStrictEqual({ current: 3, longest: 3 });
    expect(state.hasSuccess).toBe(false);
  });

  it('ignores the status and Streak of a stale response but keeps a higher best', () => {
    const newer = bestWith(2, 20);
    const older = bestWith(2, 25);
    const state = apply(
      loggedIn,
      { type: 'submit_started', launchId: 1 },
      { type: 'submit_started', launchId: 2 },
      {
        type: 'submit_finished',
        launchId: 2,
        result: ok(newer, true, { current: 1, longest: 1 }),
      },
      {
        type: 'submit_finished',
        launchId: 1,
        result: ok(older, true, { current: 9, longest: 9 }),
      }
    );
    expect(state.status).toMatchObject({ kind: 'saved', launchId: 2 });
    expect(state.status.kind === 'saved' && state.status.response.best).toBe(newer);
    expect(state.streak).toStrictEqual({ current: 1, longest: 1 });
    expect(state.best).toBe(older);
  });

  it('never lowers the cached best', () => {
    const high = bestWith(2, 30);
    const state = apply(
      initialSavingState(localInitResponse({ best: high })),
      { type: 'submit_started', launchId: 1 },
      { type: 'submit_finished', launchId: 1, result: ok(bestWith(2, 10), false) }
    );
    expect(state.best).toBe(high);
  });

  it('ignores a stale error', () => {
    const state = apply(
      loggedIn,
      { type: 'submit_started', launchId: 1 },
      { type: 'submit_started', launchId: 2 },
      { type: 'submit_finished', launchId: 2, result: ok(bestWith(2, 20), true) },
      {
        type: 'submit_finished',
        launchId: 1,
        result: { ok: false, code: 'storage_unavailable', status: 503 },
      }
    );
    expect(state.status.kind).toBe('saved');
  });

  it('records errors with retryAfter', () => {
    const state = apply(
      loggedIn,
      { type: 'submit_started', launchId: 1 },
      {
        type: 'submit_finished',
        launchId: 1,
        result: { ok: false, code: 'rate_limited', status: 429, retryAfter: 7 },
      }
    );
    expect(state.status).toStrictEqual({
      kind: 'error',
      launchId: 1,
      code: 'rate_limited',
      retryAfter: 7,
    });
  });

  it('switches to local-only play on not_logged_in', () => {
    const state = apply(
      loggedIn,
      { type: 'submit_started', launchId: 1 },
      {
        type: 'submit_finished',
        launchId: 1,
        result: { ok: false, code: 'not_logged_in', status: 401 },
      },
      { type: 'submit_started', launchId: 2 }
    );
    expect(state.loggedIn).toBe(false);
    expect(state.status).toStrictEqual({ kind: 'idle' });
  });

  it('does not start a submission when logged out', () => {
    const out = initialSavingState(localInitResponse({ loggedIn: false }));
    expect(savingReducer(out, { type: 'submit_started', launchId: 1 })).toBe(out);
  });
});

describe('saving text', () => {
  it('maps error codes to one banner each', () => {
    expect(saveBanner({ kind: 'idle' })).toBeNull();
    expect(
      saveBanner({ kind: 'error', launchId: 1, code: 'storage_unavailable' })
    ).toBe('Saving is temporarily unavailable.');
    expect(saveBanner({ kind: 'error', launchId: 1, code: 'rate_limited' })).toBe(
      'Slow down a moment.'
    );
    expect(
      saveBanner({ kind: 'error', launchId: 1, code: 'rate_limited', retryAfter: 5 })
    ).toBe('Slow down a moment. Try again in 5 s.');
    expect(saveBanner({ kind: 'error', launchId: 1, code: 'network_error' })).toBe(
      "Couldn't save this run."
    );
  });

  it('formats the best line', () => {
    expect(bestLine(bestWith(2, 27))).toBe('2 passengers delivered · 27 saved');
    expect(bestLine(bestWith(1, 5))).toBe('1 passenger delivered · 5 saved');
  });
});

describe('savingReducer: renamed (task 6.5)', () => {
  it('renames the cached Best_Result and ignores a rename without one', () => {
    const withBest = initialSavingState(localInitResponse({ best: bestWith(2, 27) }));
    const renamed = savingReducer(withBest, { type: 'renamed', name: 'Moby Barge' });
    expect(renamed.best?.name).toBe('Moby Barge');
    expect(renamed.best?.summary).toEqual(withBest.best?.summary);
    expect(savingReducer(loggedIn, { type: 'renamed', name: 'Ark' })).toBe(loggedIn);
  });

  it('shows a name banner for a rejected name', () => {
    expect(saveBanner({ kind: 'error', launchId: 1, code: 'name_rejected' })).toBe(
      "Couldn't save this run: please pick a different boat name."
    );
  });
});
