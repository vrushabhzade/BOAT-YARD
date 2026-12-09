import type { RaftDesign, RunResult } from '../shared/sim/types';

// Screen flow (Req 19.1-19.6, 20.6) as a pure reducer:
//
//   start --play--> build --launch--> replay --skip | replay_done--> result
//   result --retry--> build (same design)
//   build | result --home--> start
//
// The design is never cleared by a Voyage, whatever its outcome, so Retry
// always returns to the design that was launched. Actions that do not apply
// to the current screen return the state unchanged.

export type Screen = 'start' | 'build' | 'replay' | 'result';

export type AppState = {
  screen: Screen;
  /** The design being edited; restored from local storage at start-up. */
  design: RaftDesign;
  /** The last launched Voyage, set from launch onward. */
  run: { design: RaftDesign; result: RunResult } | null;
};

export type AppAction =
  | { type: 'play' }
  | { type: 'edit'; design: RaftDesign }
  | { type: 'launch'; design: RaftDesign; result: RunResult }
  | { type: 'skip' }
  | { type: 'replay_done' }
  | { type: 'retry' }
  | { type: 'home' };

export function initialAppState(design: RaftDesign): AppState {
  return { screen: 'start', design, run: null };
}

export function appReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'play':
      return state.screen === 'start' ? { ...state, screen: 'build' } : state;
    case 'edit':
      return state.screen === 'build'
        ? { ...state, design: action.design }
        : state;
    case 'launch':
      return state.screen === 'build'
        ? {
            screen: 'replay',
            design: action.design,
            run: { design: action.design, result: action.result },
          }
        : state;
    case 'skip':
    case 'replay_done':
      return state.screen === 'replay' && state.run !== null
        ? { ...state, screen: 'result' }
        : state;
    case 'retry':
      return state.screen === 'result'
        ? {
            ...state,
            screen: 'build',
            design: state.run?.design ?? state.design,
          }
        : state;
    case 'home':
      return state.screen === 'build' || state.screen === 'result'
        ? { ...state, screen: 'start' }
        : state;
  }
}
