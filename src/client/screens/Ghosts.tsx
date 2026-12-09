import { useCallback, useEffect, useState } from 'react';
import { GHOST_LIMIT, NO_SUCCESS, type GhostBoat } from '../../shared/api';
import { validateDesign } from '../../shared/rules/validate';
import { simulate } from '../../shared/sim/simulate';
import type {
  Frame,
  Level,
  PuzzleConfig,
  ResolvedWorld,
  RunResult,
} from '../../shared/sim/types';
import type { EntryReporter, GhostsLoader, GhostsResult } from '../api';
import type { AudioEngine } from '../audio';
import { Replay } from './Replay';
import { ReportButton } from './ReportButton';
import { BUTTON, IDLE, PRIMARY, SCREEN } from './ui';

// Ghost_Boats view (Req 15.1-15.6, 18.1). Opened from the Result screen,
// which offers it only once the player has a verified Success on the post;
// it sits over the Result screen and is not one of the four main screens.
// It lists up to GHOST_LIMIT other players' successful rafts with their
// Boat_Name, Score and public label, each with Watch and Report. Watch runs
// the Simulation locally on that design and plays it with the Replay
// screen; when the Replay ends or is skipped the list comes back, without
// loading it again.

export type GhostsProps = {
  loadGhosts: GhostsLoader;
  report: EntryReporter;
  config: PuzzleConfig;
  level: Level;
  world: ResolvedWorld;
  reducedMotion: boolean;
  audio: AudioEngine;
  onBack: () => void;
};

type ListState =
  | { kind: 'loading' }
  | { kind: 'locked' }
  | { kind: 'error' }
  | { kind: 'ready'; ghosts: GhostBoat[] };

type Watching = { ghost: GhostBoat; result: RunResult };

/** Stable empty list so the Replay player is not restarted on re-render. */
const NO_FRAMES: readonly Frame[] = Object.freeze([]);

export const MORE_GHOSTS_TEXT = 'More ghost boats appear as others finish.';

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Score line of a ghost, e.g. "2 passengers delivered · 27 saved". */
function ghostScoreLine(ghost: GhostBoat): string {
  return `${plural(ghost.delivered, 'passenger', 'passengers')} delivered · ${ghost.moneySaved} saved`;
}

function listState(result: GhostsResult): ListState {
  if (result.ok) return { kind: 'ready', ghosts: result.data.ghosts };
  if (result.code === NO_SUCCESS) return { kind: 'locked' };
  return { kind: 'error' };
}

export function Ghosts({
  loadGhosts,
  report,
  config,
  level,
  world,
  reducedMotion,
  audio,
  onBack,
}: GhostsProps) {
  const [list, setList] = useState<ListState>({ kind: 'loading' });
  const [watching, setWatching] = useState<Watching | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadGhosts()
      .catch((): GhostsResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        if (active) setList(listState(result));
      });
    return () => {
      active = false;
    };
  }, [loadGhosts]);

  const watch = (ghost: GhostBoat) => {
    // The Server validated the design on submit; check again so the
    // Simulation never sees an invalid one.
    if (!validateDesign(ghost.design, config, level).ok) {
      setNotice(`“${ghost.boatName}” can't be replayed.`);
      return;
    }
    setNotice(null);
    audio.unlock();
    setWatching({ ghost, result: simulate(ghost.design, world, { frames: true }) });
  };

  const stopWatching = useCallback(() => setWatching(null), []);

  if (watching !== null) {
    return (
      <Replay
        world={world}
        level={level}
        design={watching.ghost.design}
        frames={watching.result.frames ?? NO_FRAMES}
        outcome={watching.result.outcome}
        reason={watching.result.reason}
        reducedMotion={reducedMotion}
        onDone={stopWatching}
        audio={audio}
        subject={watching.ghost.boatName}
      />
    );
  }

  return (
    <main className={`${SCREEN} px-3 pt-6`}>
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Ghost boats</h1>
        <button type="button" className={`${BUTTON} ${IDLE}`} onClick={onBack}>
          Back
        </button>
      </header>

      {notice === null ? null : (
        <p role="alert" className="font-semibold">
          {notice}
        </p>
      )}

      {list.kind === 'loading' ? <p role="status">Loading ghost boats…</p> : null}
      {list.kind === 'locked' ? (
        <p>Get your raft across first to see other players' boats.</p>
      ) : null}
      {list.kind === 'error' ? (
        <p role="alert">Couldn't load ghost boats. Try again later.</p>
      ) : null}
      {list.kind === 'ready' ? (
        <>
          {list.ghosts.length === 0 ? (
            <p>No other boats have made it across yet.</p>
          ) : (
            <ul aria-label="Ghost boats" className="flex flex-col gap-2">
              {list.ghosts.map((ghost) => (
                <li
                  key={ghost.entryId}
                  className="flex flex-col gap-1 rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] p-3"
                >
                  <p className="text-lg font-semibold">{ghost.boatName}</p>
                  <p className="text-sm">by {ghost.label}</p>
                  <p>{ghostScoreLine(ghost)}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={`${BUTTON} ${PRIMARY} flex-1`}
                      aria-label={`Watch ${ghost.boatName}`}
                      onClick={() => watch(ghost)}
                    >
                      Watch
                    </button>
                    <ReportButton
                      entryId={ghost.entryId}
                      boatName={ghost.boatName}
                      report={report}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {list.ghosts.length < GHOST_LIMIT ? <p>{MORE_GHOSTS_TEXT}</p> : null}
        </>
      ) : null}
    </main>
  );
}
