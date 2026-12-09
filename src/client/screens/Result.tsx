import { useMemo } from 'react';
import type { BestResult } from '../../shared/api';
import type {
  Cell,
  Level,
  RaftDesign,
  ResolvedWorld,
  RunResult,
  RunSummary,
} from '../../shared/sim/types';
import { bestLine, LOGIN_HINT } from '../saving';
import { AwardsCard, type AwardsCardProps } from './AwardsCard';
import { CommentResult, type CommentResultProps } from './CommentResult';
import type { HintStore } from '../hints';
import { DailyLeaderboard, type DailyLeaderboardProps } from './DailyLeaderboard';
import { FirstVisitHint } from './HintBanner';
import { RaftSnapshot } from './RaftSnapshot';
import { resultModel } from './resultModel';
import { SaveBanner } from './SaveBanner';
import { BUTTON, IDLE, PRIMARY, SCREEN } from './ui';

// Result screen (Req 8.6, 19.5, 19.6, 20.3-20.6): outcome, Passengers
// delivered, Money_Saved, one Failure_Reason line and one fix tip; for
// Passenger_Fell a still drawing of the raft with the cell the Passenger
// fell from highlighted. Then the saving state: the Server-verified summary
// replaces the local one once it arrives, with the Best_Result and whether
// this run improved it. Retry returns to Build with the launched design,
// unchanged. The Ghost boats button appears once the player has a verified
// Success on the post (Req 15.1). "Comment my result" (CommentResult.tsx)
// is its own control, shown to a logged-in player with a stored Best_Result
// (Req 17.1). Below the saving state come the Daily_Leaderboard with the
// player's rank (Req 13.3) and the day's Award holders (Req 14.8).

/** Saving state of the shown run, as the Result screen needs it. */
export type ResultSave =
  | { kind: 'local' }
  | { kind: 'pending' }
  | {
      kind: 'saved';
      summary: RunSummary;
      best: BestResult;
      improved: boolean;
      /** Daily_Leaderboard rank after this submission, or null when not on it. */
      rank?: number | null;
    }
  | { kind: 'error'; banner: string | null };

export type ResultProps = {
  /** The local result; replaced by the Server summary once saved. */
  result: RunResult;
  level: Level;
  /** World of the run, for the fallen-passenger drawing. */
  world: ResolvedWorld;
  /** The launched design, drawn with the fallen-from cell highlighted. */
  design: RaftDesign;
  save: ResultSave;
  onRetry: () => void;
  onHome: () => void;
  /**
   * Opens the Ghost_Boats view. Given only once the player has a verified
   * Success on this post (Req 15.1); without it the button is hidden.
   */
  onGhosts?: () => void;
  /**
   * The separate "Comment my result" control (Req 17.1). Given only to a
   * logged-in player with a stored Best_Result; without it the control is
   * hidden.
   */
  comment?: CommentResultProps;
  /**
   * The Daily_Leaderboard (Req 13.3). The rank from the latest saved
   * submission is taken from `save`. Omitted in screen-only tests.
   */
  leaderboard?: Omit<DailyLeaderboardProps, 'submitRank'>;
  /** The day's Award holders (Req 14.8). Omitted in screen-only tests. */
  awards?: AwardsCardProps;
  /** Shows the first-visit hint until dismissed (Req 22.9, 22.10). */
  hints?: HintStore;
};

function SaveLine({ save }: { save: ResultSave }) {
  switch (save.kind) {
    case 'local':
      return <p>Playing locally. {LOGIN_HINT}</p>;
    case 'pending':
      return <p role="status">Saving your result…</p>;
    case 'saved':
      return (
        <>
          <p className="text-lg font-semibold">
            {save.improved ? 'New best!' : 'Saved.'}
          </p>
          <p>
            Best: <strong>{bestLine(save.best)}</strong>
          </p>
        </>
      );
    case 'error':
      return <SaveBanner text={save.banner} />;
  }
}

export function Result({
  result,
  level,
  world,
  design,
  save,
  onRetry,
  onHome,
  onGhosts,
  comment,
  leaderboard,
  awards,
  hints,
}: ResultProps) {
  // The Server's result is the one that counts (Req 9.3). It matches the
  // local result by design; if it ever differs, the Server values are shown.
  const shown: RunSummary = save.kind === 'saved' ? save.summary : result;
  const view = resultModel(shown, level);
  // The launched boat's name; an unnamed raft that became the Best_Result
  // shows the name the Server generated for it (Req 16.6).
  const boatName =
    design.name ??
    (save.kind === 'saved' && save.improved ? save.best.name : undefined);
  const fellCol = view.fellFrom?.col;
  const fellRow = view.fellFrom?.row;
  const highlights = useMemo<readonly Cell[]>(
    () =>
      fellCol === undefined || fellRow === undefined
        ? []
        : [{ col: fellCol, row: fellRow }],
    [fellCol, fellRow]
  );
  return (
    <main className={`${SCREEN} px-3 pt-6`}>
      <section
        aria-labelledby="result-heading"
        aria-live="polite"
        className={`flex flex-col gap-1 rounded-lg border-2 p-3 ${
          view.success
            ? 'border-[#2d7a46] bg-[#e7f6ea]'
            : 'border-[#ef476f] bg-[#fff4e0]'
        }`}
      >
        <h1 id="result-heading" className="text-2xl font-bold">
          <span aria-hidden="true">{view.success ? '🎉 ' : '💦 '}</span>
          {view.heading}
        </h1>
        {view.reasonLine !== null && (
          <p className="text-lg" data-testid="failure-reason">
            {view.reasonLine}
          </p>
        )}
        {view.tip !== null && (
          <p data-testid="fix-tip">
            <strong>Tip:</strong> {view.tip}
          </p>
        )}
      </section>

      {hints === undefined ? null : <FirstVisitHint screen="result" hints={hints} />}

      {view.fellFromLine !== null && (
        <section aria-label="Where it happened" className="flex flex-col gap-1">
          <RaftSnapshot
            world={world}
            design={design}
            highlights={highlights}
            label={`Your raft. ${view.fellFromLine}`}
          />
          <p className="text-sm">{view.fellFromLine}</p>
        </section>
      )}

      <section aria-label="Score" className="flex flex-col gap-1">
        {boatName !== undefined && (
          <p data-testid="boat-name">
            Boat: <strong>{boatName}</strong>
          </p>
        )}
        <p className="text-lg font-semibold">{view.deliveredLine}</p>
        <p className="text-lg font-semibold">{view.savedLine}</p>
        <p>{view.costLine}</p>
        <p>{view.timeLine}</p>
      </section>

      <section aria-label="Saving" className="flex flex-col gap-1">
        <SaveLine save={save} />
      </section>

      {leaderboard === undefined ? null : (
        <DailyLeaderboard
          {...leaderboard}
          submitRank={save.kind === 'saved' ? (save.rank ?? null) : null}
        />
      )}

      {awards === undefined ? null : <AwardsCard {...awards} />}

      {comment === undefined ? null : <CommentResult {...comment} />}

      {onGhosts === undefined ? null : (
        <button
          type="button"
          className={`${BUTTON} ${IDLE}`}
          onClick={onGhosts}
        >
          <span aria-hidden="true">👻 </span>Ghost boats
        </button>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          className={`${BUTTON} ${IDLE}`}
          onClick={onHome}
        >
          Menu
        </button>
        <button
          type="button"
          className={`${BUTTON} ${PRIMARY} flex-1`}
          onClick={onRetry}
        >
          Retry
        </button>
      </div>
    </main>
  );
}
