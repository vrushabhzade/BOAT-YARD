import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { vi } from 'vitest';
import type { RunSubmitter } from '../../../src/client/api';
import { createHintStore } from '../../../src/client/hints';
import { LOCAL_POST_ID, LOCAL_PUZZLE } from '../../fixtures/localPuzzle';
import { Build } from '../../../src/client/screens/Build';
import { emptyDesign } from '../../../src/client/screens/buildModel';
import {
  createGameStorage,
  createMemoryStore,
  designKey,
  HINTS_SEEN_KEY,
  REDUCED_MOTION_KEY,
  storage,
} from '../../../src/client/storage';
import type {
  Level,
  PuzzleConfig,
  RaftDesign,
} from '../../../src/shared/sim/types';

// Shared helpers for the jsdom component tests (task 2.6).

/**
 * Timeout for tests that drive the whole App through userEvent (Play, build
 * the Level 1 raft, Launch, Skip). One such flow takes about 1-2 s alone and
 * several times that on a loaded machine, so the 5 s default is too tight.
 * Set on the describe blocks of these tests only.
 */
export const UI_FLOW_TIMEOUT_MS = 20_000;

/**
 * jsdom has no 2D canvas and logs "Not implemented" for getContext. The
 * renderer already handles a null context, so return null quietly.
 * ResizeObserver and matchMedia are absent in jsdom; the production code
 * falls back to getBoundingClientRect (44 px cells) and "no reduced motion".
 */
export function installDomStubs(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
}

/** Clears localStorage and the app-wide storage's session cache. */
export function resetClientStorage(): void {
  window.localStorage.clear();
  storage.removeItem(designKey(LOCAL_POST_ID));
  storage.removeItem(HINTS_SEEN_KEY);
  storage.removeItem(REDUCED_MOTION_KEY);
}

/** The Grid cell button at (row, col). */
export function gridCell(row: number, col: number): HTMLElement {
  return screen.getByRole('button', {
    name: new RegExp(`^Row ${row}, column ${col}:`),
  });
}

/** Waits for /api/init to resolve, then taps Play on the Start screen. */
export async function tapPlay(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Play' }));
}

/** Level 1 Reference_Solution: barrels and planks in columns 3-5, bunnies on the ends. */
export async function buildLevel1Reference(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole('button', { name: /^Barrel/ }));
  for (const col of [3, 4, 5]) await user.click(gridCell(1, col));
  await user.click(screen.getByRole('button', { name: /^Plank/ }));
  for (const col of [3, 4, 5]) await user.click(gridCell(2, col));
  await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
  await user.click(gridCell(3, 3));
  // Bunny 2 is selected automatically once Bunny 1 boards.
  await user.click(gridCell(3, 5));
}

/** Taps Launch, then Skip, and lands on the Result screen. */
export async function launchAndSkip(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Launch!' }));
  await user.click(
    screen.getByRole('button', { name: 'Skip replay and show the result' })
  );
}

/** A submitter that never answers, for tests that do not look at saving. */
export const silentSubmit: RunSubmitter = () => new Promise(() => {});

/** Level 1 config with an optional Budget override. */
export function localConfig(budget?: number): PuzzleConfig {
  const { config } = LOCAL_PUZZLE;
  return budget === undefined ? config : { ...config, budget };
}

export type BuildHarnessProps = {
  config?: PuzzleConfig;
  level?: Level;
  onLaunch?: (design: RaftDesign) => void;
};

/** The Build screen with its design held in local state, as App does. */
export function BuildHarness({
  config = localConfig(),
  level = LOCAL_PUZZLE.level,
  onLaunch = () => {},
}: BuildHarnessProps) {
  const [design, setDesign] = useState<RaftDesign>(emptyDesign);
  const [hints] = useState(() =>
    createHintStore(createGameStorage(() => createMemoryStore()))
  );
  return (
    <Build
      config={config}
      level={level}
      design={design}
      onDesignChange={setDesign}
      onLaunch={onLaunch}
      hints={hints}
      reducedMotion={false}
    />
  );
}
