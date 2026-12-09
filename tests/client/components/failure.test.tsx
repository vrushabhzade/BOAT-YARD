// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine, SoundName } from '../../../src/client/audio';
import { App } from '../../../src/client/App';
import { Result } from '../../../src/client/screens/Result';
import { failureMessage, fixTip } from '../../../src/client/screens/resultModel';
import { simulate } from '../../../src/shared/sim/simulate';
import type { RaftDesign, RunResult } from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { LOCAL_PUZZLE, localInit } from '../../fixtures/localPuzzle';
import {
  gridCell,
  installDomStubs,
  launchAndSkip,
  resetClientStorage,
  silentSubmit,
  tapPlay,
  UI_FLOW_TIMEOUT_MS,
} from './harness';

// Failure feedback (task 5.8, Req 20.3-20.6): one reason line, one fix tip,
// the fallen Passenger's cell, and Retry with the same design.

/** One Plank on the waterline row with Bunny 1 on it: too heavy to float. */
const SINKER: RaftDesign = {
  v: 1,
  parts: [{ type: 'plank', col: 3, row: 0 }],
  passengers: [{ id: LOCAL_PUZZLE.level.roster[0]?.id ?? 'b1', col: 3, row: 1 }],
};

type RecordingAudio = AudioEngine & { unlocks: number; played: SoundName[] };

function recordingAudio(): RecordingAudio {
  const played: SoundName[] = [];
  const engine: RecordingAudio = {
    unlocks: 0,
    played,
    unlock() {
      engine.unlocks++;
    },
    play(sound: SoundName) {
      engine.played.push(sound);
    },
    setMuted() {},
    isMuted: () => false,
  };
  return engine;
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

describe('failed launch', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('shows exactly one reason line and one tip, and Retry keeps the design', async () => {
    const world = resolveWorld(LOCAL_PUZZLE.level, LOCAL_PUZZLE.config);
    const expected = simulate(SINKER, world);
    expect(expected.outcome).toBe('failure');
    const reason = expected.reason;
    if (reason === undefined) throw new Error('no failure reason');

    const user = userEvent.setup();
    const audio = recordingAudio();
    render(
      <App
        loadInit={localInit}
        submitRun={silentSubmit}
        diagnostics={null}
        audio={audio}
      />
    );
    await tapPlay(user);
    await user.click(gridCell(1, 4));
    await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
    await user.click(gridCell(2, 4));
    await launchAndSkip(user);
    // The Launch tap unlocks audio for the creak.
    expect(audio.unlocks).toBe(1);

    expect(screen.getByRole('heading', { name: 'Voyage failed' })).toBeTruthy();
    const reasons = screen.getAllByTestId('failure-reason');
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.textContent).toBe(failureMessage(reason));
    const tips = screen.getAllByTestId('fix-tip');
    expect(tips).toHaveLength(1);
    expect(tips[0]?.textContent).toBe(
      `Tip: ${fixTip(expected, LOCAL_PUZZLE.level) ?? ''}`
    );

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(gridCell(1, 4).getAttribute('aria-label')).toBe(
      'Row 1, column 4: plank'
    );
    expect(gridCell(2, 4).getAttribute('aria-label')).toBe(
      'Row 2, column 4: Bunny 1'
    );
    expect(
      screen.getAllByRole('button', { name: /^Row \d, column \d: plank$/ })
    ).toHaveLength(1);
  });
});

describe('Result for Passenger_Fell', () => {
  it('names the Passenger and shows the raft with its cell highlighted', () => {
    const { level, config } = LOCAL_PUZZLE;
    const world = resolveWorld(level, config);
    const second = level.roster[1];
    if (!second) throw new Error('Level 1 needs two passengers');
    const result: RunResult = {
      outcome: 'failure',
      reason: 'passenger_fell',
      fellPassengerId: second.id,
      fellFrom: { col: 5, row: 2 },
      endTick: 300,
      delivered: 0,
      cost: 33,
      moneySaved: 27,
      partCount: 6,
      bonusAchieved: false,
    };
    render(
      <Result
        result={result}
        level={level}
        world={world}
        design={SINKER}
        save={{ kind: 'local' }}
        onRetry={() => {}}
        onHome={() => {}}
      />
    );
    expect(screen.getAllByTestId('failure-reason')).toHaveLength(1);
    expect(screen.getByTestId('failure-reason').textContent).toBe(
      'Bunny 2 fell off.'
    );
    expect(screen.getAllByTestId('fix-tip')).toHaveLength(1);
    expect(
      screen.getByRole('img', {
        name: 'Your raft. Bunny 2 fell from row 3, column 6.',
      })
    ).toBeTruthy();
  });
});
