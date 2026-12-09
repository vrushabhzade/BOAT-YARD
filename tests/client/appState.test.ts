import { describe, expect, it } from 'vitest';
import {
  appReducer,
  initialAppState,
  type AppAction,
  type AppState,
} from '../../src/client/appState';
import { emptyDesign } from '../../src/client/screens/buildModel';
import { simulate } from '../../src/shared/sim/simulate';
import type { RaftDesign, RunResult } from '../../src/shared/sim/types';
import { resolveWorld } from '../../src/shared/sim/world';
import { calmConfig, calmDesign, calmLevel } from '../fixtures/calmLevel';

const world = resolveWorld(calmLevel, calmConfig);
const run: RunResult = simulate(calmDesign, world, { frames: true });

function apply(state: AppState, ...actions: AppAction[]): AppState {
  return actions.reduce(appReducer, state);
}

describe('appReducer', () => {
  it('starts on the Start screen with the restored design', () => {
    const state = initialAppState(calmDesign);
    expect(state.screen).toBe('start');
    expect(state.design).toBe(calmDesign);
    expect(state.run).toBeNull();
  });

  it('walks Start → Build → Replay → Result and Retry keeps the design', () => {
    let state = initialAppState(emptyDesign());
    state = apply(state, { type: 'play' });
    expect(state.screen).toBe('build');

    state = apply(state, { type: 'edit', design: calmDesign });
    expect(state.design).toBe(calmDesign);

    state = apply(state, { type: 'launch', design: calmDesign, result: run });
    expect(state.screen).toBe('replay');
    expect(state.run).toStrictEqual({ design: calmDesign, result: run });

    state = apply(state, { type: 'replay_done' });
    expect(state.screen).toBe('result');

    state = apply(state, { type: 'retry' });
    expect(state.screen).toBe('build');
    expect(state.design).toBe(calmDesign);
  });

  it('Skip during a Replay goes to Result', () => {
    const state = apply(
      initialAppState(calmDesign),
      { type: 'play' },
      { type: 'launch', design: calmDesign, result: run },
      { type: 'skip' }
    );
    expect(state.screen).toBe('result');
    expect(state.run?.result).toBe(run);
  });

  it('keeps the launched design after a Failure (Req 20.6)', () => {
    const failure: RunResult = {
      outcome: 'failure',
      reason: 'sank',
      endTick: 40,
      delivered: 0,
      cost: 66,
      moneySaved: 134,
      partCount: 12,
      bonusAchieved: false,
    };
    const state = apply(
      initialAppState(calmDesign),
      { type: 'play' },
      { type: 'launch', design: calmDesign, result: failure },
      { type: 'replay_done' },
      { type: 'retry' }
    );
    expect(state.screen).toBe('build');
    expect(state.design).toStrictEqual(calmDesign);
  });

  it('Menu returns to Start and Play resumes the same design', () => {
    const state = apply(
      initialAppState(calmDesign),
      { type: 'play' },
      { type: 'launch', design: calmDesign, result: run },
      { type: 'skip' },
      { type: 'home' },
      { type: 'play' }
    );
    expect(state.screen).toBe('build');
    expect(state.design).toBe(calmDesign);
  });

  it('ignores actions that do not apply to the current screen', () => {
    const start = initialAppState(calmDesign);
    const other: RaftDesign = emptyDesign();
    for (const action of [
      { type: 'edit', design: other },
      { type: 'launch', design: other, result: run },
      { type: 'skip' },
      { type: 'replay_done' },
      { type: 'retry' },
      { type: 'home' },
    ] satisfies AppAction[]) {
      expect(appReducer(start, action)).toBe(start);
    }
    const replay = apply(
      start,
      { type: 'play' },
      { type: 'launch', design: calmDesign, result: run }
    );
    expect(appReducer(replay, { type: 'edit', design: other })).toBe(replay);
    expect(appReducer(replay, { type: 'retry' })).toBe(replay);
    expect(appReducer(replay, { type: 'play' })).toBe(replay);
  });
});
