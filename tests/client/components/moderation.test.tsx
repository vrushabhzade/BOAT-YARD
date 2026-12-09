// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  EntryReporter,
  InitLoader,
  ModActionResult,
  ModActor,
  ModQueueLoader,
  ReportResult,
} from '../../../src/client/api';
import { moderateEntry, reportEntry } from '../../../src/client/api';
import { App } from '../../../src/client/App';
import { ReportButton } from '../../../src/client/screens/ReportButton';
import type { InitResponse, ModQueueItem, ReportRequest } from '../../../src/shared/api';
import { localInitResponse } from '../../fixtures/localPuzzle';
import { installDomStubs, resetClientStorage, silentSubmit } from './harness';

// Reporting and Moderator review on the Client (task 6.9, Req 18.1-18.5):
// the reusable ReportButton and the ModReview screen reached from Start.

const ENTRY = `e_${'a'.repeat(24)}`;
const OTHER = `e_${'b'.repeat(24)}`;

function manualReporter() {
  const calls: Array<{ body: ReportRequest; resolve: (r: ReportResult) => void }> = [];
  const report: EntryReporter = (body) =>
    new Promise((resolve) => {
      calls.push({ body, resolve });
    });
  return { report, calls };
}

const item = (entryId: string, boatName: string): ModQueueItem => ({
  postId: 't3_local',
  entryId,
  label: 'Rafter #4F2K',
  boatName,
  reports: 2,
  firstReportedAt: Date.UTC(2026, 0, 5, 9, 30),
  summary: null,
});

beforeEach(() => {
  installDomStubs();
  resetClientStorage();
});

afterEach(() => {
  cleanup();
});

describe('ReportButton (Req 18.1, 18.2)', () => {
  it('asks for confirmation, sends the report and shows Reported', async () => {
    const user = userEvent.setup();
    const { report, calls } = manualReporter();
    render(<ReportButton entryId={ENTRY} boatName="Soggy Tub" report={report} />);

    await user.click(screen.getByRole('button', { name: 'Report Soggy Tub' }));
    expect(calls).toEqual([]);
    expect(screen.getByRole('group', { name: 'Confirm report of Soggy Tub' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Yes, report' }));
    expect(calls.map((c) => c.body)).toEqual([{ entryId: ENTRY }]);
    await act(async () => calls[0]?.resolve({ ok: true, data: { reported: true, alreadyReported: false } }));
    expect(screen.getByRole('status').textContent).toMatch(/Reported/);
    expect(screen.queryByRole('button', { name: 'Report Soggy Tub' })).toBeNull();
  });

  it('sends nothing when cancelled', async () => {
    const user = userEvent.setup();
    const { report, calls } = manualReporter();
    render(<ReportButton entryId={ENTRY} boatName="Soggy Tub" report={report} />);
    await user.click(screen.getByRole('button', { name: 'Report Soggy Tub' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls).toEqual([]);
    expect(screen.getByRole('button', { name: 'Report Soggy Tub' })).toBeTruthy();
  });

  it('shows an error and lets the player try again', async () => {
    const user = userEvent.setup();
    render(
      <ReportButton
        entryId={ENTRY}
        boatName="Soggy Tub"
        report={async () => ({ ok: false, code: 'storage_unavailable', status: 503 })}
      />
    );
    await user.click(screen.getByRole('button', { name: 'Report Soggy Tub' }));
    await user.click(screen.getByRole('button', { name: 'Yes, report' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't send the report/);
    expect(screen.getByRole('button', { name: 'Report Soggy Tub' })).toBeTruthy();
  });
});

describe('client API calls', () => {
  it('POSTs reports and moderation actions as JSON', async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      seen.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      const body = url === '/api/report' ? { reported: true, alreadyReported: true } : { action: 'removed' };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    expect(await reportEntry({ entryId: ENTRY }, fetchFn)).toEqual({
      ok: true,
      data: { reported: true, alreadyReported: true },
    });
    expect(await moderateEntry('remove', { postId: 't3_local', entryId: ENTRY }, fetchFn)).toEqual({
      ok: true,
      data: { action: 'removed' },
    });
    expect(seen).toEqual([
      { url: '/api/report', body: { entryId: ENTRY } },
      { url: '/api/mod/remove', body: { postId: 't3_local', entryId: ENTRY } },
    ]);
  });

  it('turns a 403 into a failed call', async () => {
    const result = await moderateEntry('dismiss', { postId: 't3_local', entryId: ENTRY }, async () =>
      new Response(JSON.stringify({ code: 'not_moderator' }), { status: 403 })
    );
    expect(result).toEqual({ ok: false, code: 'not_moderator', status: 403 });
  });
});

function renderApp(init: Partial<InitResponse>, loadModQueue: ModQueueLoader, moderate: ModActor) {
  const loadInit: InitLoader = async () => ({ ok: true, init: localInitResponse(init) });
  render(
    <App
      loadInit={loadInit}
      submitRun={silentSubmit}
      diagnostics={null}
      loadModQueue={loadModQueue}
      moderate={moderate}
    />
  );
}

describe('Moderator review (Req 18.3-18.5)', () => {
  it('is not offered to players who are not moderators', async () => {
    renderApp({ isModerator: false }, async () => ({ ok: true, data: { items: [] } }), async () => ({
      ok: true,
      data: { action: 'removed' },
    }));
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByRole('button', { name: 'Moderator review' })).toBeNull();
  });

  it('lists reported boats and removes or dismisses them', async () => {
    const user = userEvent.setup();
    const actions: Array<[string, string]> = [];
    const moderate: ModActor = async (action, body): Promise<ModActionResult> => {
      actions.push([action, body.entryId]);
      return { ok: true, data: { action: action === 'remove' ? 'removed' : 'dismissed' } };
    };
    renderApp(
      { isModerator: true },
      async () => ({ ok: true, data: { items: [item(ENTRY, 'Rude Raft'), item(OTHER, 'Fine Ferry')] } }),
      moderate
    );
    await user.click(await screen.findByRole('button', { name: 'Moderator review' }));
    expect(await screen.findByText('Rude Raft')).toBeTruthy();
    expect(screen.getAllByText(/2 reports · first 2026-01-05 09:30 UTC/)).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Remove Rude Raft' }));
    expect(await screen.findByText('Removed “Rude Raft”.')).toBeTruthy();
    expect(screen.queryByText('Rude Raft')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Dismiss reports on Fine Ferry' }));
    expect(await screen.findByText('No reported boats right now.')).toBeTruthy();
    expect(actions).toEqual([
      ['remove', ENTRY],
      ['dismiss', OTHER],
    ]);

    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  });

  it('shows a message when the Server refuses the queue', async () => {
    const user = userEvent.setup();
    renderApp(
      { isModerator: true },
      async () => ({ ok: false, code: 'not_moderator', status: 403 }),
      async () => ({ ok: false, code: 'not_moderator', status: 403 })
    );
    await user.click(await screen.findByRole('button', { name: 'Moderator review' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Only moderators/);
  });
});
