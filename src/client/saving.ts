import {
  NAME_REJECTED,
  type BestResult,
  type InitResponse,
  type StreakView,
  type SubmitResponse,
} from '../shared/api';
import { nextBestBy } from '../shared/rules/score';
import type { SubmitResult } from './api';

// Client-side saving state (task 4.9, Req 8.6, 12.9, 19.3, 23.6) as a pure
// reducer. Every Launch gets a new launch id; a Server response is applied
// only when its id is the latest, so a slow response for an earlier Launch
// never overwrites a newer one. The cached Best_Result only ever moves up in
// rank, whichever order responses arrive in.
//
// Saving never blocks play: the Replay starts before the request is sent and
// every failure becomes a non-blocking banner.

export type SaveStatus =
  | { kind: 'idle' }
  | { kind: 'pending'; launchId: number }
  | { kind: 'saved'; launchId: number; response: SubmitResponse }
  | { kind: 'error'; launchId: number; code: string; retryAfter?: number };

export type SavingState = {
  /** False when no Reddit user is logged in: play is local only. */
  loggedIn: boolean;
  /** The id of the latest Launch that was submitted; 0 before any. */
  latestLaunch: number;
  status: SaveStatus;
  best: BestResult | null;
  streak: StreakView;
  hasSuccess: boolean;
};

export type SavingAction =
  | { type: 'submit_started'; launchId: number }
  | { type: 'submit_finished'; launchId: number; result: SubmitResult }
  /** POST /api/name renamed the stored Best_Result boat. */
  | { type: 'renamed'; name: string };

export function initialSavingState(init: InitResponse): SavingState {
  return {
    loggedIn: init.loggedIn,
    latestLaunch: 0,
    // Saved data could not be read: show the saving banner from the start
    // (Req 23.6). The next successful save clears it.
    status:
      init.storageUnavailable === true
        ? { kind: 'error', launchId: 0, code: 'storage_unavailable' }
        : { kind: 'idle' },
    best: init.best,
    streak: init.streak,
    hasSuccess: init.hasSuccess,
  };
}

function higherBest(stored: BestResult | null, incoming: BestResult): BestResult {
  return nextBestBy(stored ?? undefined, incoming, (record) => record.summary).best;
}

export function savingReducer(state: SavingState, action: SavingAction): SavingState {
  switch (action.type) {
    case 'renamed':
      if (state.best === null || state.best.name === action.name) return state;
      return { ...state, best: { ...state.best, name: action.name } };
    case 'submit_started':
      if (!state.loggedIn || action.launchId <= state.latestLaunch) return state;
      return {
        ...state,
        latestLaunch: action.launchId,
        status: { kind: 'pending', launchId: action.launchId },
      };
    case 'submit_finished': {
      const { result, launchId } = action;
      const latest = launchId === state.latestLaunch;
      if (result.ok) {
        const best = higherBest(state.best, result.data.best);
        const hasSuccess =
          state.hasSuccess || best.summary.outcome === 'success';
        if (!latest) {
          // Stale: keep the newer Launch's status and Streak, but never lose
          // a higher Best_Result that the Server has stored.
          return best === state.best && hasSuccess === state.hasSuccess
            ? state
            : { ...state, best, hasSuccess };
        }
        return {
          ...state,
          status: { kind: 'saved', launchId, response: result.data },
          best,
          hasSuccess,
          streak: result.data.streak ?? state.streak,
        };
      }
      if (result.code === 'not_logged_in') {
        // The session has no user after all: switch to local-only play.
        return { ...state, loggedIn: false, status: { kind: 'idle' } };
      }
      if (!latest) return state;
      return {
        ...state,
        status: {
          kind: 'error',
          launchId,
          code: result.code,
          ...(result.retryAfter === undefined ? {} : { retryAfter: result.retryAfter }),
        },
      };
    }
  }
}

/** The non-blocking banner text for a failed save, or null. */
export function saveBanner(status: SaveStatus): string | null {
  if (status.kind !== 'error') return null;
  switch (status.code) {
    case 'storage_unavailable':
      return 'Saving is temporarily unavailable.';
    case 'rate_limited':
      return status.retryAfter === undefined
        ? 'Slow down a moment.'
        : `Slow down a moment. Try again in ${status.retryAfter} s.`;
    case NAME_REJECTED:
      return "Couldn't save this run: please pick a different boat name.";
    default:
      return "Couldn't save this run.";
  }
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** One-line Best_Result text, e.g. "2 passengers delivered · 27 saved". */
export function bestLine(best: BestResult): string {
  const { delivered, moneySaved } = best.summary;
  return `${plural(delivered, 'passenger', 'passengers')} delivered · ${moneySaved} saved`;
}

/** "3 days" style Streak text. */
export function daysText(n: number): string {
  return plural(n, 'day', 'days');
}

export const LOGIN_HINT = 'Log in to save your best and streak.';
