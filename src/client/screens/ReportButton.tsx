import { useState } from 'react';
import { ENTRY_UNKNOWN, SELF_REPORT, type EntryId } from '../../shared/api';
import type { EntryReporter, ReportResult } from '../api';
import { BUTTON, IDLE } from './ui';

// Report control for another player's entry (Req 18.1, 18.2): a Ghost_Boat,
// a Daily_Leaderboard row or an Award holder. The first tap asks for
// confirmation in the app; confirming sends POST /api/report and the control
// then shows "Reported". The Server counts each player's report once per
// entry, so reporting again is harmless. Task 6.12 places it next to
// leaderboard rows and Award holders, and task 6.10 next to Ghost_Boats.

export type ReportButtonProps = {
  /** The entry's report id from the public response. */
  entryId: EntryId;
  /** Boat_Name of the entry, used in labels and the confirmation. */
  boatName: string;
  report: EntryReporter;
};

type ReportState =
  | { kind: 'idle'; error: string | null }
  | { kind: 'confirming' }
  | { kind: 'pending' }
  | { kind: 'done' };

/** Message after a failed report. */
function reportErrorText(result: Extract<ReportResult, { ok: false }>): string {
  if (result.code === SELF_REPORT) return "You can't report your own boat.";
  if (result.code === ENTRY_UNKNOWN) return 'That boat is no longer listed.';
  if (result.code === 'not_logged_in') return 'Log in to Reddit to report a boat.';
  if (result.code === 'rate_limited') return 'Slow down a moment, then try again.';
  return "Couldn't send the report. Try again later.";
}

export function ReportButton({ entryId, boatName, report }: ReportButtonProps) {
  const [state, setState] = useState<ReportState>({ kind: 'idle', error: null });

  const send = () => {
    setState({ kind: 'pending' });
    void report({ entryId })
      .catch((): ReportResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        setState(
          result.ok ? { kind: 'done' } : { kind: 'idle', error: reportErrorText(result) }
        );
      });
  };

  switch (state.kind) {
    case 'idle':
      return (
        <span className="inline-flex flex-col gap-1">
          <button
            type="button"
            className={`${BUTTON} ${IDLE}`}
            aria-label={`Report ${boatName}`}
            onClick={() => setState({ kind: 'confirming' })}
          >
            <span aria-hidden="true">🚩 </span>Report
          </button>
          {state.error === null ? null : (
            <span role="alert" className="text-sm font-semibold">
              {state.error}
            </span>
          )}
        </span>
      );
    case 'confirming':
      return (
        <span
          role="group"
          aria-label={`Confirm report of ${boatName}`}
          className="inline-flex flex-wrap items-center gap-2"
        >
          <span className="text-sm">Report “{boatName}” to the moderators?</span>
          <button type="button" className={`${BUTTON} ${IDLE}`} onClick={send}>
            Yes, report
          </button>
          <button
            type="button"
            className={`${BUTTON} ${IDLE}`}
            onClick={() => setState({ kind: 'idle', error: null })}
          >
            Cancel
          </button>
        </span>
      );
    case 'pending':
      return (
        <span role="status" className="text-sm">
          Sending report…
        </span>
      );
    case 'done':
      return (
        <span role="status" className="text-sm font-semibold">
          Reported. Thanks!
        </span>
      );
  }
}
