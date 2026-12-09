import { useEffect, useState } from 'react';
import { NOT_MODERATOR, type ModQueueItem } from '../../shared/api';
import type { ModActionResult, ModActor, ModQueueLoader, ModQueueResult } from '../api';
import { BUTTON, IDLE, PRIMARY, SCREEN } from './ui';

// Moderator review (Req 18.3-18.5). Reached from the Start screen only when
// /api/init says the player is a moderator; the Server checks again on every
// call. Lists reported boats, oldest report first, each with Remove (hide it
// from leaderboards, Awards and Ghost_Boats) and Dismiss (keep it).

export type ModReviewProps = {
  loadQueue: ModQueueLoader;
  moderate: ModActor;
  onBack: () => void;
};

type QueueState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; items: ModQueueItem[] };

function queueErrorText(result: Extract<ModQueueResult, { ok: false }>): string {
  if (result.code === NOT_MODERATOR || result.status === 401) {
    return 'Only moderators can open this view.';
  }
  return "Couldn't load the reported boats. Try again later.";
}

function summaryLine(item: ModQueueItem): string {
  const { summary } = item;
  if (summary === null) return 'No saved result.';
  if (summary.outcome !== 'success') return 'Saved result: did not arrive.';
  return `Saved result: ${summary.delivered} delivered, ${summary.moneySaved} saved.`;
}

function reportsText(count: number): string {
  return count === 1 ? '1 report' : `${count} reports`;
}

/** UTC date and time of a report, e.g. "2026-01-05 09:30 UTC". */
function reportedAt(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const itemKey = (item: ModQueueItem) => `${item.postId}:${item.entryId}`;

export function ModReview({ loadQueue, moderate, onBack }: ModReviewProps) {
  const [queue, setQueue] = useState<QueueState>({ kind: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadQueue()
      .catch((): ModQueueResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        if (!active) return;
        setQueue(
          result.ok
            ? { kind: 'ready', items: result.data.items }
            : { kind: 'error', message: queueErrorText(result) }
        );
      });
    return () => {
      active = false;
    };
  }, [loadQueue]);

  const act = (item: ModQueueItem, action: 'remove' | 'dismiss') => {
    const key = itemKey(item);
    setBusy(key);
    setNotice(null);
    void moderate(action, { postId: item.postId, entryId: item.entryId })
      .catch((): ModActionResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        setBusy(null);
        if (!result.ok) {
          setNotice(
            result.code === NOT_MODERATOR
              ? 'Only moderators can do that.'
              : "Couldn't save that decision. Try again later."
          );
          return;
        }
        setQueue((prev) =>
          prev.kind === 'ready'
            ? { kind: 'ready', items: prev.items.filter((i) => itemKey(i) !== key) }
            : prev
        );
        setNotice(
          action === 'remove'
            ? `Removed “${item.boatName}”.`
            : `Dismissed the reports on “${item.boatName}”.`
        );
      });
  };

  return (
    <main className={`${SCREEN} px-3 pt-6`}>
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Moderator review</h1>
        <button type="button" className={`${BUTTON} ${IDLE}`} onClick={onBack}>
          Back
        </button>
      </header>

      {notice === null ? null : (
        <p role="status" className="font-semibold">
          {notice}
        </p>
      )}

      {queue.kind === 'loading' ? <p role="status">Loading reported boats…</p> : null}
      {queue.kind === 'error' ? <p role="alert">{queue.message}</p> : null}
      {queue.kind === 'ready' && queue.items.length === 0 ? (
        <p>No reported boats right now.</p>
      ) : null}
      {queue.kind === 'ready' && queue.items.length > 0 ? (
        <ul aria-label="Reported boats" className="flex flex-col gap-2">
          {queue.items.map((item) => {
            const key = itemKey(item);
            return (
              <li
                key={key}
                className="flex flex-col gap-1 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
              >
                <p className="text-lg font-semibold">{item.boatName}</p>
                <p className="text-sm">
                  {item.label} · {reportsText(item.reports)} · first {reportedAt(item.firstReportedAt)}
                </p>
                <p className="text-sm">{summaryLine(item)}</p>
                <p className="text-sm">Post {item.postId}</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={`${BUTTON} ${PRIMARY} flex-1`}
                    aria-label={`Remove ${item.boatName}`}
                    disabled={busy !== null}
                    onClick={() => act(item, 'remove')}
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    className={`${BUTTON} ${IDLE} flex-1`}
                    aria-label={`Dismiss reports on ${item.boatName}`}
                    disabled={busy !== null}
                    onClick={() => act(item, 'dismiss')}
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </main>
  );
}
