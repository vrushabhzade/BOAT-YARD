// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/client/App';
import {
  createDiagClient,
  DIAG_STORAGE_KEY,
  readClientContext,
  runStorageProbe,
  type DiagClient,
} from '../../src/client/diag';
import { createMemoryStore } from '../../src/client/storage';
import type { DiagInfo } from '../../src/shared/diag';
import { installDomStubs, resetClientStorage } from './components/harness';
import { localInit } from '../fixtures/localPuzzle';

// TEMPORARY (task 3.4): tests for the Client side of the playtest
// diagnostics. TODO: remove with src/client/diag.ts.

const INFO: DiagInfo = {
  context: {
    postId: 't3_local',
    userId: 't2_mod',
    subredditName: 'boat_yard_dev',
    username: 'boat_mod',
    appVersion: '0.0.1',
    postDataPresent: true,
    postData: { levelId: 1 },
  },
  getCurrentUsername: { ok: true, value: 'boat_mod' },
  getCurrentUser: { ok: true, value: { id: 't2_mod', username: 'boat_mod' } },
  modPermissions: ['all'],
  redisConfigPresent: true,
};

function diagClient(infoOk: boolean): DiagClient {
  return {
    info: async () =>
      infoOk ? { ok: true, data: INFO } : { ok: false, status: 403, error: 'not_moderator' },
    execProbe: async () => ({ ok: false, status: 503, error: 'unused' }),
    distinguish: async () => ({ ok: false, status: 503, error: 'unused' }),
  };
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

describe('runStorageProbe', () => {
  it('reports the value left by the previous load, then the new one', () => {
    const store = createMemoryStore();
    const first = runStorageProbe(Date.UTC(2026, 0, 5), () => store);
    expect(first).toMatchObject({ available: true, previous: null, error: null });
    expect(first.readBack).toBe(first.wrote);

    const second = runStorageProbe(Date.UTC(2026, 0, 6), () => store);
    expect(second.previous).toBe(first.wrote);
    expect(store.getItem(DIAG_STORAGE_KEY)).toBe(second.wrote);
  });

  it('reports a throwing localStorage as unavailable', () => {
    const probe = runStorageProbe(0, () => {
      throw new Error('SecurityError');
    });
    expect(probe).toMatchObject({ available: false, error: 'Error: SecurityError' });
  });
});

describe('readClientContext', () => {
  it('reports no context outside Reddit', () => {
    expect(readClientContext(undefined)).toMatchObject({ available: false, postDataPresent: false });
  });
});

describe('createDiagClient', () => {
  it('turns a 403 into a failed call', async () => {
    const client = createDiagClient(async () =>
      new Response(JSON.stringify({ code: 'not_moderator' }), { status: 403 })
    );
    expect(await client.info()).toMatchObject({ ok: false, status: 403 });
  });
});

describe('App diagnostics button', () => {
  it('is hidden when /api/diag is refused', async () => {
    render(<App loadInit={localInit} diagnostics={diagClient(false)} />);
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByRole('button', { name: 'Diagnostics' })).toBeNull();
  });

  it('opens a panel with the server info for a moderator', async () => {
    const user = userEvent.setup();
    render(<App loadInit={localInit} diagnostics={diagClient(true)} />);
    await user.click(await screen.findByRole('button', { name: 'Diagnostics' }));
    const panel = screen.getByRole('region', { name: 'Diagnostics' });
    expect(panel.textContent).toContain('"username": "boat_mod"');
    expect(panel.textContent).toContain('"localStorage"');
  });
});
