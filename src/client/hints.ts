import type { RuleCode } from '../shared/rules/validate';
import { HINTS_SEEN_KEY, type GameStorage } from './storage';

// Hints (Req 22.9, 22.10): one message per blocked action (RuleCode) and one
// first-visit hint per screen. A first-visit hint shows on each visit until
// the player dismisses it; dismissed ids are kept under `by:hintsSeen`.

export type HintParams = {
  /** Budget overrun for over_budget (new cost − budget). */
  excess?: number;
  /** What was being placed, for the stand rule. */
  subject?: 'passenger' | 'cake';
};

/** Plain-language message for a rejected placement or a blocked Launch. */
export function ruleHint(code: RuleCode, params: HintParams = {}): string {
  switch (code) {
    case 'over_budget':
      return params.excess !== undefined && params.excess > 0
        ? `That would go ${params.excess} over budget.`
        : 'This raft costs more than the budget.';
    case 'sail_unsupported':
      return 'A sail needs a plank or sail beneath it.';
    case 'passenger_unsupported':
      return params.subject === 'cake'
        ? 'The cake sits on a plank. Pick an empty cell right above a plank.'
        : 'Passengers stand on planks. Pick an empty cell right above a plank.';
    case 'disconnected':
      return 'Every part must touch the raft. Join or remove the highlighted parts.';
    case 'no_passengers':
      return 'At least one passenger must board.';
    case 'no_parts':
      return 'Add parts to build your raft.';
    case 'duplicate_cell':
      return 'That cell already has a part. Tap it to remove it.';
    case 'grid_bounds':
      return 'That spot is outside the build area.';
    case 'unknown_part':
      return 'That part is not available.';
    case 'unknown_passenger':
      return 'That passenger is not on today’s roster.';
    case 'duplicate_passenger':
      return 'That passenger is already aboard.';
    case 'cake_not_allowed':
      return 'The cake only comes along on “Keep the cake dry” days.';
  }
}

/** Shown when the player taps an empty cell with nothing selected. */
export const SELECT_FIRST_HINT = 'Pick a part or a passenger first.';

export type ScreenId = 'start' | 'build' | 'replay' | 'result';

export type FirstVisitHint = { id: string; text: string };

export const FIRST_VISIT_HINTS: Readonly<Record<ScreenId, FirstVisitHint>> =
  Object.freeze({
    start: {
      id: 'first:start',
      text: 'Each day brings a new twist. Read it, then build a raft that gets everyone across.',
    },
    build: {
      id: 'first:build',
      text: 'Pick a part, then tap the grid to place it. Tap a part again to remove it. Passengers stand on planks.',
    },
    replay: {
      id: 'first:replay',
      text: 'Your raft is crossing on its own now. Skip jumps straight to the result.',
    },
    result: {
      id: 'first:result',
      text: 'You can launch as often as you like. Your best run is the one that counts.',
    },
  });

export type HintStore = {
  isSeen(id: string): boolean;
  /** Marks a hint dismissed so it is not shown again (Req 22.10). */
  dismiss(id: string): void;
};

/** Hint dismissals persisted under `by:hintsSeen`. */
export function createHintStore(storage: GameStorage): HintStore {
  return {
    isSeen(id) {
      return storage.loadStringList(HINTS_SEEN_KEY).includes(id);
    },
    dismiss(id) {
      const seen = storage.loadStringList(HINTS_SEEN_KEY);
      if (seen.includes(id)) return;
      storage.saveStringList(HINTS_SEEN_KEY, [...seen, id]);
    },
  };
}
