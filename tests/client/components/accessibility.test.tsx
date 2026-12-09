// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAudio } from '../../../src/client/audio';
import { App } from '../../../src/client/App';
import { FIRST_VISIT_HINTS } from '../../../src/client/hints';
import {
  MUTE_LABEL,
  OS_MOTION_LABEL,
  REDUCE_MOTION_LABEL,
} from '../../../src/client/screens/SettingsBar';
import { failureMessage } from '../../../src/client/screens/resultModel';
import {
  createGameStorage,
  createMemoryStore,
  HINTS_SEEN_KEY,
  MUTE_KEY,
  REDUCED_MOTION_KEY,
  type KeyValueStore,
} from '../../../src/client/storage';
import { simulate } from '../../../src/shared/sim/simulate';
import type { RaftDesign } from '../../../src/shared/sim/types';
import { resolveWorld } from '../../../src/shared/sim/world';
import { LOCAL_PUZZLE, localInit } from '../../fixtures/localPuzzle';
import {
  buildLevel1Reference,
  gridCell,
  installDomStubs,
  launchAndSkip,
  resetClientStorage,
  silentSubmit,
  tapPlay,
  UI_FLOW_TIMEOUT_MS,
} from './harness';

// Accessibility and settings (task 8.1, Req 22.6-22.11): the mute control on
// every screen and its persistence, reduced motion from the OS or the toggle,
// the outcome under reduced motion, first-visit hints that stay dismissed,
// and accessible names on every control.

/** One Plank on the waterline row with Bunny 1 on it: too heavy to float. */
const SINKER: RaftDesign = {
  v: 1,
  parts: [{ type: 'plank', col: 3, row: 0 }],
  passengers: [{ id: LOCAL_PUZZLE.level.roster[0]?.id ?? 'b1', col: 3, row: 1 }],
};

function audioOn(backing: KeyValueStore) {
  return createAudio({
    flags: createGameStorage(() => backing),
    createContext: () => null,
  });
}

function renderApp(backing: KeyValueStore = createMemoryStore()) {
  return render(
    <App
      loadInit={localInit}
      submitRun={silentSubmit}
      diagnostics={null}
      audio={audioOn(backing)}
    />
  );
}

function muteButton(): HTMLElement {
  return screen.getByRole('button', { name: MUTE_LABEL });
}

/**
 * Every control has a non-empty accessible name. Testing Library computes
 * the name as a screen reader would, so aria-hidden icons do not count.
 */
function expectAllControlsNamed(): void {
  expect(screen.getAllByRole('button').length).toBeGreaterThan(0);
  const unnamed = /^\s*$/;
  const roles: readonly string[] = ['button', 'checkbox', 'textbox'];
  const offenders = roles.flatMap((role) =>
    screen.queryAllByRole(role, { name: unnamed })
  );
  expect(offenders.map((el) => el.outerHTML)).toStrictEqual([]);
}

/** A matchMedia stub that reports `prefers-reduced-motion: reduce`. */
function stubOsReducedMotion(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string): MediaQueryList => ({
      matches: true,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'matchMedia');
  resetClientStorage();
});

describe('mute control (Req 22.6, 22.11)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('is on every screen and keeps its state across screens', async () => {
    const user = userEvent.setup();
    renderApp();

    await screen.findByRole('button', { name: 'Play' });
    expect(muteButton().getAttribute('aria-pressed')).toBe('false');
    await user.click(muteButton());
    expect(muteButton().getAttribute('aria-pressed')).toBe('true');

    await tapPlay(user);
    expect(muteButton().getAttribute('aria-pressed')).toBe('true');

    await buildLevel1Reference(user);
    await user.click(screen.getByRole('button', { name: 'Launch!' }));
    expect(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    ).toBeTruthy();
    expect(muteButton().getAttribute('aria-pressed')).toBe('true');

    await user.click(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(muteButton().getAttribute('aria-pressed')).toBe('true');
  });

  it('persists the mute state in local storage', async () => {
    const user = userEvent.setup();
    const backing = createMemoryStore();
    const first = renderApp(backing);
    await screen.findByRole('button', { name: 'Play' });
    await user.click(muteButton());
    expect(backing.getItem(MUTE_KEY)).toBe('1');
    first.unmount();

    renderApp(backing);
    await screen.findByRole('button', { name: 'Play' });
    expect(muteButton().getAttribute('aria-pressed')).toBe('true');
    await user.click(muteButton());
    expect(backing.getItem(MUTE_KEY)).toBe('0');
  });
});

describe('reduced motion (Req 22.7, 22.8)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('persists the in-game setting', async () => {
    const user = userEvent.setup();
    const first = renderApp();
    await screen.findByRole('button', { name: 'Play' });
    const toggle = screen.getByRole('button', { name: REDUCE_MOTION_LABEL });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(REDUCED_MOTION_KEY)).toBe('1');
    first.unmount();

    renderApp();
    await screen.findByRole('button', { name: 'Play' });
    expect(
      screen
        .getByRole('button', { name: REDUCE_MOTION_LABEL })
        .getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('follows the OS preference and keeps reduced motion on', async () => {
    stubOsReducedMotion();
    renderApp();
    await screen.findByRole('button', { name: 'Play' });
    const toggle = screen.getByRole('button', { name: OS_MOTION_LABEL });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle).toHaveProperty('disabled', true);
  });

  it('still shows the outcome and the Failure_Reason', async () => {
    const world = resolveWorld(LOCAL_PUZZLE.level, LOCAL_PUZZLE.config);
    const expected = simulate(SINKER, world);
    const reason = expected.reason;
    if (reason === undefined) throw new Error('no failure reason');

    stubOsReducedMotion();
    const user = userEvent.setup();
    renderApp();
    await tapPlay(user);
    await user.click(gridCell(1, 4));
    await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
    await user.click(gridCell(2, 4));
    await launchAndSkip(user);

    expect(screen.getByRole('heading', { name: 'Voyage failed' })).toBeTruthy();
    expect(screen.getByTestId('failure-reason').textContent).toBe(
      failureMessage(reason)
    );
  });
});

describe('first-visit hints (Req 22.9, 22.10)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('shows one hint per screen and does not repeat a dismissed one', async () => {
    const user = userEvent.setup();
    const first = renderApp();
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.getByText(FIRST_VISIT_HINTS.start.text)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Dismiss hint' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Dismiss hint' }));
    expect(screen.queryByText(FIRST_VISIT_HINTS.start.text)).toBeNull();
    expect(window.localStorage.getItem(HINTS_SEEN_KEY)).toBe(
      JSON.stringify([FIRST_VISIT_HINTS.start.id])
    );

    await tapPlay(user);
    expect(screen.getByText(FIRST_VISIT_HINTS.build.text)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Dismiss hint' }));

    await buildLevel1Reference(user);
    await user.click(screen.getByRole('button', { name: 'Launch!' }));
    expect(screen.getByText(FIRST_VISIT_HINTS.replay.text)).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    );
    expect(screen.getByText(FIRST_VISIT_HINTS.result.text)).toBeTruthy();
    first.unmount();

    renderApp();
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByText(FIRST_VISIT_HINTS.start.text)).toBeNull();
    await tapPlay(user);
    expect(screen.queryByText(FIRST_VISIT_HINTS.build.text)).toBeNull();
  });
});

describe('labelled controls (Req 22.11)', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('gives every control on Start, Build, Replay and Result a text name', async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.getByRole('button', { name: 'Dismiss hint' })).toBeTruthy();
    expectAllControlsNamed();

    await tapPlay(user);
    expectAllControlsNamed();

    await buildLevel1Reference(user);
    await user.click(screen.getByRole('button', { name: 'Launch!' }));
    expectAllControlsNamed();

    await user.click(
      screen.getByRole('button', { name: 'Skip replay and show the result' })
    );
    expectAllControlsNamed();
  });
});
