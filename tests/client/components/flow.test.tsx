// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent, type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InitLoader, InitResult } from '../../../src/client/api';
import { App } from '../../../src/client/App';
import { designKey } from '../../../src/client/storage';
import {
  LOCAL_POST_ID,
  localInit,
  localInitResponse,
} from '../../fixtures/localPuzzle';
import {
  installDomStubs,
  resetClientStorage,
  silentSubmit,
  UI_FLOW_TIMEOUT_MS,
} from './harness';

// App flow tests (task 2.6): Start → Build → Replay → Skip → Result →
// Retry, and the design restored from localStorage (Req 19.2-19.7). The
// config comes from an injected /api/init loader (task 3.3).

function cell(row: number, col: number): HTMLElement {
  return screen.getByRole('button', {
    name: new RegExp(`^Row ${row}, column ${col}:`),
  });
}

function labelOf(row: number, col: number): string | null {
  return cell(row, col).getAttribute('aria-label');
}

/** Waits for /api/init to resolve, then taps Play on the Start screen. */
async function play(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole('button', { name: 'Play' }));
}

/** Level 1 Reference_Solution: barrels and planks in columns 3-5, bunnies on the ends. */
async function buildReferenceRaft(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole('button', { name: /^Barrel/ }));
  for (const col of [3, 4, 5]) await user.click(cell(1, col));
  await user.click(screen.getByRole('button', { name: /^Plank/ }));
  for (const col of [3, 4, 5]) await user.click(cell(2, col));
  await user.click(screen.getByRole('button', { name: 'Bunny 1' }));
  await user.click(cell(3, 3));
  // Bunny 2 is selected automatically once Bunny 1 boards.
  await user.click(cell(3, 5));
}

function expectReferenceRaft(): void {
  for (const col of [3, 4, 5]) {
    expect(labelOf(1, col)).toBe(`Row 1, column ${col}: barrel`);
    expect(labelOf(2, col)).toBe(`Row 2, column ${col}: plank`);
  }
  expect(labelOf(3, 3)).toBe('Row 3, column 3: Bunny 1');
  expect(labelOf(3, 5)).toBe('Row 3, column 5: Bunny 2');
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

describe('App loading', () => {
  it('shows a loading state until /api/init resolves, then the Start screen', async () => {
    let resolve: (result: InitResult) => void = () => {};
    const pending: InitLoader = () =>
      new Promise((r) => {
        resolve = r;
      });
    render(<App loadInit={pending} diagnostics={null} />);

    expect(screen.getByRole('status').textContent).toMatch(/Loading/);
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();

    resolve({ ok: true, init: localInitResponse() });
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    expect(screen.getByText('Level 1: Calm Creek')).toBeTruthy();
  });

  it("shows \"This puzzle can't load\" when the post has no config", async () => {
    const missing: InitLoader = async () => ({
      ok: false,
      code: 'config_missing',
      status: 404,
    });
    render(<App loadInit={missing} diagnostics={null} />);

    expect(
      await screen.findByRole('heading', { name: "This puzzle can't load" })
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  });

  it('shows the error state when the loader rejects', async () => {
    const broken: InitLoader = () => Promise.reject(new Error('boom'));
    render(<App loadInit={broken} diagnostics={null} />);
    expect(
      await screen.findByRole('heading', { name: "This puzzle can't load" })
    ).toBeTruthy();
  });
});

describe('App flow', { timeout: UI_FLOW_TIMEOUT_MS }, () => {
  it('goes Start → Build → Replay, Skip shows Result, Retry keeps the design (Req 19.4, 19.6)', async () => {
    const user = userEvent.setup();
    render(<App loadInit={localInit} submitRun={silentSubmit} diagnostics={null} />);

    await play(user);
    expect(screen.getByRole('group', { name: /^Build grid/ })).toBeTruthy();

    await buildReferenceRaft(user);
    const launch = screen.getByRole('button', { name: 'Launch!' });
    expect(launch).toHaveProperty('disabled', false);
    await user.click(launch);

    const skip = screen.getByRole('button', {
      name: 'Skip replay and show the result',
    });
    await user.click(skip);

    expect(
      screen.getByRole('heading', { name: 'Made it across!' })
    ).toBeTruthy();
    expect(screen.getByText('Passengers delivered: 2')).toBeTruthy();
    expect(screen.getByText('Money saved: 27')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('group', { name: /^Build grid/ })).toBeTruthy();
    expectReferenceRaft();
  });

  it('restores the saved design for the post after a remount (Req 19.7)', async () => {
    const user = userEvent.setup();
    const first = render(<App loadInit={localInit} submitRun={silentSubmit} diagnostics={null} />);
    await play(user);
    await user.click(cell(1, 2));
    await user.click(cell(1, 3));
    first.unmount();

    // Saved under the postId returned by /api/init.
    expect(
      window.localStorage.getItem(designKey(LOCAL_POST_ID))
    ).not.toBeNull();

    // Fresh modules give a fresh storage instance with no session cache, so
    // the design must come back from localStorage, as on a page reload.
    vi.resetModules();
    const fresh = await import('../../../src/client/App');
    render(<fresh.App loadInit={localInit} submitRun={silentSubmit} />);
    await play(user);
    expect(labelOf(1, 2)).toBe('Row 1, column 2: plank');
    expect(labelOf(1, 3)).toBe('Row 1, column 3: plank');
    expect(labelOf(1, 4)).toBe('Row 1, column 4: empty');
  });

  it('keeps designs of different posts apart', async () => {
    const user = userEvent.setup();
    const first = render(<App loadInit={localInit} submitRun={silentSubmit} diagnostics={null} />);
    await play(user);
    await user.click(cell(1, 2));
    first.unmount();

    const otherPost: InitLoader = async () => ({
      ok: true,
      init: localInitResponse({ postId: 't3_other' }),
    });
    render(<App loadInit={otherPost} submitRun={silentSubmit} diagnostics={null} />);
    await play(user);
    expect(labelOf(1, 2)).toBe('Row 1, column 2: empty');
    window.localStorage.removeItem(designKey('t3_other'));
  });
});
