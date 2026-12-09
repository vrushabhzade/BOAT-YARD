// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  InitLoader,
  SettingsResult,
  SettingsUpdater,
} from '../../../src/client/api';
import { App } from '../../../src/client/App';
import { SHOW_USERNAME_LABEL } from '../../../src/client/screens/Start';
import { USERNAME_UNAVAILABLE, type InitResponse, type SettingsRequest } from '../../../src/shared/api';
import { localInitResponse } from '../../fixtures/localPuzzle';
import { installDomStubs, resetClientStorage, silentSubmit } from './harness';

// The Display_Name_Opt_In toggle on the Start screen (task 6.7,
// Req 18.6-18.8): off by default, optimistic, rolled back with a message
// when the Server does not store the change.

function initWith(overrides: Partial<InitResponse> = {}): InitLoader {
  return async () => ({ ok: true, init: localInitResponse(overrides) });
}

/** A settings updater whose calls are answered by hand. */
function manualUpdater() {
  const calls: Array<{ body: SettingsRequest; resolve: (r: SettingsResult) => void }> = [];
  const update: SettingsUpdater = (body) =>
    new Promise((resolve) => {
      calls.push({ body, resolve });
    });
  return { update, calls };
}

function renderApp(loadInit: InitLoader, updateSettings: SettingsUpdater) {
  render(
    <App
      loadInit={loadInit}
      submitRun={silentSubmit}
      diagnostics={null}
      updateSettings={updateSettings}
    />
  );
}

async function toggle(): Promise<HTMLInputElement> {
  const box = await screen.findByRole('checkbox', { name: SHOW_USERNAME_LABEL });
  if (!(box instanceof HTMLInputElement)) throw new Error('not an input');
  return box;
}

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
});

describe('Show my Reddit username toggle', () => {
  it('is off by default and saves a change (Req 18.6)', async () => {
    const user = userEvent.setup();
    const { update, calls } = manualUpdater();
    renderApp(initWith(), update);
    const box = await toggle();
    expect(box.checked).toBe(false);

    await user.click(box);
    // Optimistic: checked at once, disabled until the Server answers.
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
    expect(calls.map((c) => c.body)).toEqual([{ showUsername: true }]);

    await act(async () => calls[0]?.resolve({ ok: true, showUsername: true }));
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('starts on when init says so and can be turned off', async () => {
    const user = userEvent.setup();
    const { update, calls } = manualUpdater();
    renderApp(initWith({ showUsername: true }), update);
    const box = await toggle();
    expect(box.checked).toBe(true);
    await user.click(box);
    expect(calls.map((c) => c.body)).toEqual([{ showUsername: false }]);
    await act(async () => calls[0]?.resolve({ ok: true, showUsername: false }));
    expect(box.checked).toBe(false);
  });

  it('rolls back with a message when the username is unavailable', async () => {
    const user = userEvent.setup();
    const { update, calls } = manualUpdater();
    renderApp(initWith(), update);
    const box = await toggle();
    await user.click(box);
    await act(async () =>
      calls[0]?.resolve({ ok: false, code: USERNAME_UNAVAILABLE, status: 409 })
    );
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(false);
    expect(screen.getByRole('status').textContent).toMatch(/stays hidden/);
  });

  it('rolls back when saving fails', async () => {
    const user = userEvent.setup();
    renderApp(initWith({ showUsername: true }), async () => {
      throw new Error('network');
    });
    const box = await toggle();
    await user.click(box);
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toMatch(/Couldn't save this setting/);
    expect(box.checked).toBe(true);
  });

  it('is hidden for logged-out players', async () => {
    renderApp(initWith({ loggedIn: false }), manualUpdater().update);
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByRole('checkbox', { name: SHOW_USERNAME_LABEL })).toBeNull();
  });
});
