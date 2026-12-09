import { useEffect, useId, useState, type ReactNode } from 'react';
import type { LeaderboardResponse } from '../../shared/api';
import type { EntryReporter, LeaderboardLoader, LeaderboardResult } from '../api';
import {
  LEADERBOARD_EMPTY_TEXT,
  LEADERBOARD_ERROR_TEXT,
  leaderboardHeading,
  leaderboardRows,
  rankText,
  scoreText,
  yourRankText,
  type LeaderboardRow,
} from './communityText';
import { ReportButton } from './ReportButton';

// Daily_Leaderboard on the Result screen (Req 13.3, 18.1). It loads
// GET /api/leaderboard when it mounts and again whenever `refreshKey`
// changes; the Result screen changes the key when the latest submission is
// saved, so the list then includes the new Score. While a refresh is in
// flight the previous rows stay; a failed refresh keeps them too.
//
// Rows show rank, public label, Boat_Name and Score; the viewer's row is
// highlighted, and when the viewer ranks below the top rows their own row is
// added under them. "Your rank" uses the rank from the latest submission
// when there is one, else the leaderboard's own `you`. Logged-out viewers
// see the public rows without a rank or report controls.
//
// Loading and error texts are plain text in an aria-live region rather than
// role=status/alert, so they never compete with the saving status above.

export type DailyLeaderboardProps = {
  load: LeaderboardLoader;
  /** Changing it reloads the rows. */
  refreshKey: number;
  puzzleDay: string;
  /** True while the post's Puzzle_Day is the current UTC day. */
  isToday: boolean;
  /** Rank from the latest saved submission, or null. */
  submitRank: number | null;
  /** The viewer's Boat_Name, for their own row below the top rows. */
  ownBoatName?: string;
  /** Sends reports; omitted for logged-out viewers, which hides the control. */
  report?: EntryReporter;
};

type BoardState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; data: LeaderboardResponse };

/** Label of the viewer's own row when it comes from `you` (no public label is sent). */
const OWN_LABEL = 'You';

function Row({ row, report }: { row: LeaderboardRow; report: EntryReporter | undefined }) {
  const by = row.isYou && row.label !== OWN_LABEL ? `${row.label} (you)` : row.label;
  const { entryId } = row;
  return (
    <li
      data-you={row.isYou ? 'true' : undefined}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border-2 px-2 py-1 ${
        row.isYou ? 'border-[#1d5f99] bg-[#e3eefa]' : 'border-transparent'
      }`}
    >
      <span className="w-10 shrink-0 text-lg font-bold">
        <span className="sr-only">Rank </span>
        {rankText(row.rank)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold" title={row.boatName}>
          {row.boatName}
        </p>
        <p className="truncate text-sm" title={by}>
          by {by}
        </p>
        <p className="text-sm">{scoreText(row.delivered, row.moneySaved)}</p>
      </div>
      {report !== undefined && entryId !== undefined && !row.isYou ? (
        <ReportButton entryId={entryId} boatName={row.boatName} report={report} />
      ) : null}
    </li>
  );
}

export function DailyLeaderboard({
  load,
  refreshKey,
  puzzleDay,
  isToday,
  submitRank,
  ownBoatName,
  report,
}: DailyLeaderboardProps) {
  const headingId = useId();
  const [state, setState] = useState<BoardState>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    void load()
      .catch((): LeaderboardResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        if (!active) return;
        setState((previous) => {
          if (result.ok) return { kind: 'ready', data: result.data };
          return previous.kind === 'ready' ? previous : { kind: 'error' };
        });
      });
    return () => {
      active = false;
    };
  }, [load, refreshKey]);

  const youRank = state.kind === 'ready' ? (state.data.you?.rank ?? null) : null;
  const rank = submitRank ?? youRank;

  let body: ReactNode;
  switch (state.kind) {
    case 'loading':
      body = <p>Loading the leaderboard…</p>;
      break;
    case 'error':
      body = <p>{LEADERBOARD_ERROR_TEXT}</p>;
      break;
    case 'ready': {
      const { top, own } = leaderboardRows(state.data, OWN_LABEL, ownBoatName);
      body =
        top.length === 0 && own === null ? (
          <p>{isToday ? LEADERBOARD_EMPTY_TEXT : 'No one crossed on this day.'}</p>
        ) : (
          <>
            <ol aria-label="Top rafts" className="flex flex-col gap-1">
              {top.map((row) => (
                <Row key={row.rank} row={row} report={report} />
              ))}
            </ol>
            {own === null ? null : (
              <>
                <p aria-hidden="true" className="text-center">
                  ⋯
                </p>
                <ol aria-label="Your place" className="flex flex-col gap-1">
                  <Row row={own} report={undefined} />
                </ol>
              </>
            )}
          </>
        );
      break;
    }
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
    >
      <h2 id={headingId} className="text-xl font-bold">
        <span aria-hidden="true">🏆 </span>
        {leaderboardHeading(isToday, puzzleDay)}
      </h2>
      {rank === null ? null : (
        <p className="text-lg font-semibold" data-testid="your-rank">
          {yourRankText(rank)}
        </p>
      )}
      {isToday ? null : (
        <p className="text-sm">This puzzle day is over, so new runs don't join its leaderboard.</p>
      )}
      <div aria-live="polite" className="flex flex-col gap-1">
        {body}
      </div>
    </section>
  );
}
