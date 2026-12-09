import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  NAME_REJECTED,
  nameRejectionSchema,
  USERNAME_UNAVAILABLE,
  type AwardHolder,
  type InitResponse,
} from '../shared/api';
import { showToast } from '@devvit/web/client';
import { getLevel } from '../shared/levels';
import { validateDesign } from '../shared/rules/validate';
import { simulate, summarize } from '../shared/sim/simulate';
import type { Frame, Level, RaftDesign } from '../shared/sim/types';
import { resolveWorld } from '../shared/sim/world';
import type { DiagInfo } from '../shared/diag';
import {
  awardsFromInit,
  defaultLoadCommentPreview,
  defaultLoadGhosts,
  defaultLoadLeaderboard,
  defaultLoadModQueue,
  defaultPostScoreComment,
  defaultModerate,
  defaultRenameBoat,
  defaultReportEntry,
  defaultSubmitRun,
  defaultUpdateSettings,
  loadInit as defaultLoadInit,
  type AwardsLoader,
  type AwardsResult,
  type BoatRenamer,
  type CommentPreviewLoader,
  type EntryReporter,
  type GhostsLoader,
  type InitLoader,
  type LeaderboardLoader,
  type ModActor,
  type ModQueueLoader,
  type RenameResult,
  type RunSubmitter,
  type ScoreCommenter,
  type SettingsResult,
  type SettingsUpdater,
  type SubmitResult,
} from './api';
import { nameRejectionMessage } from './names';
import {
  initialSavingState,
  saveBanner,
  savingReducer,
  type SavingState,
} from './saving';
import { createDiagClient, type DiagClient } from './diag';
import type { Notify } from './screens/CommentResult';
import type { AwardsCardProps } from './screens/AwardsCard';
import { Diagnostics } from './screens/Diagnostics';
import { Ghosts } from './screens/Ghosts';
import { ModReview } from './screens/ModReview';
import { appReducer, initialAppState } from './appState';
import { audio as defaultAudio, type AudioEngine } from './audio';
import { createHintStore } from './hints';
import { useReducedMotion } from './hooks/useReducedMotion';
import { Build } from './screens/Build';
import { restorableDesign } from './screens/buildModel';
import { Replay } from './screens/Replay';
import { Result, type ResultSave } from './screens/Result';
import { SettingsBar } from './screens/SettingsBar';
import { Start } from './screens/Start';
import { storage } from './storage';

// App shell. It loads the post's PuzzleConfig from GET /api/init (the Server
// reads it from Redis, Req 9.5 and 11.10), then runs the screen flow
// Start → Build → Replay (Skip) → Result → Retry (Req 19.1-19.6) from the
// pure reducer in appState.ts. Each Launch replays locally at once and, for a
// logged-in player, is submitted to POST /api/submit in parallel; the saving
// state (saving.ts) feeds the Result and Start screens (Req 8.6, 12.9, 23.6).

/** Stable empty list so the Replay player is not restarted on re-render. */
const NO_FRAMES: readonly Frame[] = Object.freeze([]);

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; code: string }
  | { kind: 'ready'; init: InitResponse; level: Level };

export type AppProps = {
  /** Loads /api/init. Tests inject a local loader. */
  loadInit?: InitLoader;
  /** Sends POST /api/submit. Tests inject a fake. */
  submitRun?: RunSubmitter;
  /**
   * TEMPORARY (task 3.4): playtest diagnostics client, or null to disable.
   * TODO: remove in task 3.5 or 4.x.
   */
  diagnostics?: DiagClient | null;
  /** Sound output; tests inject a recording engine. */
  audio?: AudioEngine;
  /** Sends POST /api/name. Tests inject a fake. */
  renameBoat?: BoatRenamer;
  /** Sends POST /api/settings. Tests inject a fake. */
  updateSettings?: SettingsUpdater;
  /** Loads GET /api/mod/queue. Tests inject a fake. */
  loadModQueue?: ModQueueLoader;
  /** Sends POST /api/mod/remove and /api/mod/dismiss. Tests inject a fake. */
  moderate?: ModActor;
  /** Loads GET /api/ghosts. Tests inject a fake. */
  loadGhosts?: GhostsLoader;
  /** Sends POST /api/report. Tests inject a fake. */
  report?: EntryReporter;
  /** Loads GET /api/comment/preview. Tests inject a fake. */
  loadCommentPreview?: CommentPreviewLoader;
  /** Sends POST /api/comment `{ confirm: true }`. Tests inject a fake. */
  postComment?: ScoreCommenter;
  /** Shows a Reddit toast; defaults to `showToast` from @devvit/web/client. */
  notify?: Notify;
  /** Loads GET /api/leaderboard. Tests inject a fake. */
  loadLeaderboard?: LeaderboardLoader;
  /**
   * Reloads the Award holders after a saved Success. Defaults to reading
   * them from `loadInit` again (GET /api/init), so no extra route is needed.
   */
  loadAwards?: AwardsLoader;
};

const defaultDiagClient = createDiagClient();

/** Reddit toast via @devvit/web/client; a failure outside Reddit is ignored. */
const defaultNotify: Notify = (toast) => {
  try {
    showToast(toast);
  } catch {
    // Not inside a Reddit web view; the inline message still shows.
  }
};

export function App({
  loadInit = defaultLoadInit,
  submitRun = defaultSubmitRun,
  diagnostics = defaultDiagClient,
  audio = defaultAudio,
  renameBoat = defaultRenameBoat,
  updateSettings = defaultUpdateSettings,
  loadModQueue = defaultLoadModQueue,
  moderate = defaultModerate,
  loadGhosts = defaultLoadGhosts,
  report = defaultReportEntry,
  loadCommentPreview = defaultLoadCommentPreview,
  postComment = defaultPostScoreComment,
  notify = defaultNotify,
  loadLeaderboard = defaultLoadLeaderboard,
  loadAwards,
}: AppProps) {
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const awardsLoader = useMemo(
    () => loadAwards ?? awardsFromInit(loadInit),
    [loadAwards, loadInit]
  );
  const [diagInfo, setDiagInfo] = useState<DiagInfo | null>(null);

  // Sound and motion settings (Req 22.6, 22.7). The SettingsBar sits above
  // every screen; the audio engine persists `by:mute` and the hook persists
  // `by:reducedMotion`.
  const motion = useReducedMotion();
  const [muted, setMuted] = useState(() => audio.isMuted());
  const onMutedChange = useCallback(
    (next: boolean) => {
      audio.setMuted(next);
      setMuted(next);
    },
    [audio]
  );

  // TEMPORARY (task 3.4): /api/diag answers 200 only for moderators.
  useEffect(() => {
    if (diagnostics === null) return;
    let active = true;
    diagnostics
      .info()
      .then((result) => {
        if (active && result.ok) setDiagInfo(result.data);
      })
      .catch(() => {
        // Diagnostics stay hidden.
      });
    return () => {
      active = false;
    };
  }, [diagnostics]);

  useEffect(() => {
    let active = true;
    loadInit()
      .then((result) => {
        if (!active) return;
        if (!result.ok) {
          setLoad({ kind: 'error', code: result.code });
          return;
        }
        const level = getLevel(result.init.config.levelId);
        setLoad(
          level === undefined
            ? { kind: 'error', code: 'level_missing' }
            : { kind: 'ready', init: result.init, level }
        );
      })
      .catch(() => {
        if (active) setLoad({ kind: 'error', code: 'unexpected' });
      });
    return () => {
      active = false;
    };
  }, [loadInit]);

  let content: ReactNode;
  switch (load.kind) {
    case 'loading':
      content = (
        <p role="status" className="p-6 text-center text-base text-[#2b2118]">
          Loading today's river…
        </p>
      );
      break;
    case 'error':
      content = (
        <div role="alert" className="p-6 text-center text-[#2b2118]">
          <h1 className="text-xl font-bold">This puzzle can't load</h1>
          <p className="mt-2 text-base">Please try again later.</p>
        </div>
      );
      break;
    case 'ready':
      content = (
        <Game
          init={load.init}
          level={load.level}
          submitRun={submitRun}
          audio={audio}
          reducedMotion={motion.reducedMotion}
          renameBoat={renameBoat}
          updateSettings={updateSettings}
          loadModQueue={loadModQueue}
          moderate={moderate}
          loadGhosts={loadGhosts}
          report={report}
          loadCommentPreview={loadCommentPreview}
          postComment={postComment}
          notify={notify}
          loadLeaderboard={loadLeaderboard}
          loadAwards={awardsLoader}
        />
      );
      break;
  }

  return (
    <div className="min-h-full overflow-x-hidden bg-[#fffaf0]">
      <SettingsBar
        muted={muted}
        onMutedChange={onMutedChange}
        reduceMotion={motion.setting}
        osReducedMotion={motion.osPrefers}
        onReduceMotionChange={motion.setSetting}
      />
      {content}
      {diagnostics !== null && diagInfo !== null && load.kind === 'ready' ? (
        <Diagnostics client={diagnostics} info={diagInfo} postId={load.init.postId} />
      ) : null}
    </div>
  );
}

type GameProps = {
  init: InitResponse;
  level: Level;
  submitRun: RunSubmitter;
  audio: AudioEngine;
  /** Reduced motion from the OS or the in-game setting (Req 22.7). */
  reducedMotion: boolean;
  renameBoat: BoatRenamer;
  updateSettings: SettingsUpdater;
  loadModQueue: ModQueueLoader;
  moderate: ModActor;
  loadGhosts: GhostsLoader;
  report: EntryReporter;
  loadCommentPreview: CommentPreviewLoader;
  postComment: ScoreCommenter;
  notify: Notify;
  loadLeaderboard: LeaderboardLoader;
  loadAwards: AwardsLoader;
};

/** The Result screen's view of the saving state for the latest Launch. */
function resultSave(saving: SavingState): ResultSave {
  if (!saving.loggedIn) return { kind: 'local' };
  const { status } = saving;
  switch (status.kind) {
    case 'idle':
      return { kind: 'local' };
    case 'pending':
      return { kind: 'pending' };
    case 'saved':
      return {
        kind: 'saved',
        summary: status.response.summary,
        best: saving.best ?? status.response.best,
        improved: status.response.improved,
        rank: status.response.rank,
      };
    case 'error':
      return { kind: 'error', banner: saveBanner(status) };
  }
}

/** Text shown under the name field after a rename attempt. */
function renameNotice(result: RenameResult): string {
  if (result.ok) return `Your saved raft is now called ${result.name}.`;
  if (result.code === NAME_REJECTED) {
    const reason = nameRejectionSchema.safeParse(result.message);
    return reason.success
      ? nameRejectionMessage(reason.data)
      : 'Please pick a different name.';
  }
  return "Couldn't rename your saved raft. Try again later.";
}

/** Message after a failed Display_Name_Opt_In change. */
function settingsNotice(result: Extract<SettingsResult, { ok: false }>): string {
  if (result.code === USERNAME_UNAVAILABLE) {
    return "Couldn't read your Reddit username, so it stays hidden.";
  }
  return "Couldn't save this setting. Try again later.";
}

function Game({
  init,
  level,
  submitRun,
  audio,
  reducedMotion,
  renameBoat,
  updateSettings,
  loadModQueue,
  moderate,
  loadGhosts,
  report,
  loadCommentPreview,
  postComment,
  notify,
  loadLeaderboard,
  loadAwards,
}: GameProps) {
  const { postId, config } = init;
  const world = useMemo(() => resolveWorld(level, config), [level, config]);
  const [saving, dispatchSaving] = useReducer(
    savingReducer,
    init,
    initialSavingState
  );
  const launchCounter = useRef(0);
  const hints = useMemo(() => createHintStore(storage), []);
  const [state, dispatch] = useReducer(appReducer, undefined, () =>
    initialAppState(
      restorableDesign(storage.loadDesign(postId), config, level)
    )
  );

  const onPlay = useCallback(() => dispatch({ type: 'play' }), []);

  const onDesignChange = useCallback(
    (next: RaftDesign) => {
      dispatch({ type: 'edit', design: next });
      storage.saveDesign(postId, next);
    },
    [postId]
  );

  const onLaunch = useCallback(
    (design: RaftDesign) => {
      // Build only enables Launch for a valid design; check again so the
      // Simulation never sees an invalid one.
      if (!validateDesign(design, config, level).ok) return;
      // The Launch tap is the user gesture that lets WebAudio start.
      audio.unlock();
      // Synchronous: Level 1 runs about a thousand Ticks in a few ms.
      const result = simulate(design, world, { frames: true });
      // The Replay starts now; saving runs alongside and never delays it.
      dispatch({ type: 'launch', design, result });
      if (!saving.loggedIn) return; // Local-only play (Req 9.6, 23.6).

      launchCounter.current += 1;
      const launchId = launchCounter.current;
      dispatchSaving({ type: 'submit_started', launchId });
      void submitRun({ design, clientSummary: summarize(result) })
        .catch(
          (): SubmitResult => ({ ok: false, code: 'network_error', status: 0 })
        )
        .then((submitted) =>
          dispatchSaving({ type: 'submit_finished', launchId, result: submitted })
        );
    },
    [config, level, world, saving.loggedIn, submitRun, audio]
  );

  // Renaming after a saved run (Req 16.1): when the name field settles on an
  // accepted name that differs from the stored Best_Result's, rename it.
  const [nameNotice, setNameNotice] = useState<string | null>(null);
  const savedBestName = saving.best?.name;
  const hasSavedBest = saving.loggedIn && saving.best !== null;
  const onNameCommit = useCallback(
    (name: string) => {
      if (!hasSavedBest || savedBestName === name) return;
      void renameBoat({ name })
        .catch(
          (): RenameResult => ({ ok: false, code: 'network_error', status: 0 })
        )
        .then((result) => {
          if (result.ok) dispatchSaving({ type: 'renamed', name: result.name });
          setNameNotice(renameNotice(result));
        });
    },
    [hasSavedBest, savedBestName, renameBoat]
  );

  // Display_Name_Opt_In (Req 18.6-18.8): the toggle moves at once and rolls
  // back with a short message if the Server does not store the change. It
  // is disabled while a change is in flight, so responses never cross.
  const [showUsername, setShowUsername] = useState(init.showUsername);
  const [settingsPending, setSettingsPending] = useState(false);
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);
  const onShowUsernameChange = useCallback(
    (next: boolean) => {
      const previous = !next;
      setShowUsername(next);
      setSettingsPending(true);
      setPrivacyNotice(null);
      void updateSettings({ showUsername: next })
        .catch(
          (): SettingsResult => ({ ok: false, code: 'network_error', status: 0 })
        )
        .then((result) => {
          setSettingsPending(false);
          if (result.ok) {
            setShowUsername(result.showUsername);
          } else {
            setShowUsername(previous);
            setPrivacyNotice(settingsNotice(result));
          }
        });
    },
    [updateSettings]
  );

  const onReplayDone = useCallback(
    () => dispatch({ type: 'replay_done' }),
    []
  );
  const onRetry = useCallback(() => dispatch({ type: 'retry' }), []);
  const onHome = useCallback(() => dispatch({ type: 'home' }), []);

  // Moderator review opens over the Start screen, for moderators only
  // (Req 18.3); it is not part of the four-screen play flow.
  const [modReviewOpen, setModReviewOpen] = useState(false);
  const openModReview = useCallback(() => setModReviewOpen(true), []);
  const closeModReview = useCallback(() => setModReviewOpen(false), []);

  // Ghost_Boats open over the Result screen (Req 15.1-15.6), like
  // ModReview over Start, so the four-screen play flow is unchanged. The
  // button is offered only once the player has a verified Success on this
  // post, from /api/init or a later submission (saving.hasSuccess).
  const [ghostsOpen, setGhostsOpen] = useState(false);
  const openGhosts = useCallback(() => setGhostsOpen(true), []);
  const closeGhosts = useCallback(() => setGhostsOpen(false), []);
  const canSeeGhosts = saving.loggedIn && saving.hasSuccess;

  // "Comment my result" (Req 17.1): only for a logged-in player with a
  // stored Best_Result, and hidden while a submission is still saving, so
  // the previewed text is the Best_Result the Server will comment.
  const comment = useMemo(
    () => ({ loadPreview: loadCommentPreview, postComment, notify }),
    [loadCommentPreview, postComment, notify]
  );
  const canComment =
    saving.loggedIn && saving.best !== null && saving.status.kind !== 'pending';

  // Award holders (Req 14.8) start from /api/init. A saved on-day Success
  // can change them, so they are read again in the background after each
  // one; a failed read keeps the holders already shown. Late runs never
  // change Awards, so old posts are not refreshed.
  const [awards, setAwards] = useState<readonly AwardHolder[]>(init.awards);
  const savedSuccessLaunch =
    saving.status.kind === 'saved' &&
    saving.status.response.summary.outcome === 'success'
      ? saving.status.launchId
      : 0;
  useEffect(() => {
    if (savedSuccessLaunch === 0 || !init.isToday) return;
    let active = true;
    void loadAwards()
      .catch((): AwardsResult => ({ ok: false, code: 'network_error', status: 0 }))
      .then((result) => {
        if (active && result.ok) setAwards(result.data);
      });
    return () => {
      active = false;
    };
  }, [savedSuccessLaunch, init.isToday, loadAwards]);

  // Report controls on leaderboard rows and Award holders (Req 18.1) are
  // offered to logged-in players only.
  const reportIfLoggedIn = saving.loggedIn ? { report } : {};
  const awardsCard: AwardsCardProps = {
    holders: awards,
    puzzleDay: config.puzzleDay,
    isToday: init.isToday,
    ...reportIfLoggedIn,
  };
  // The leaderboard reloads when the latest submission is saved, so it
  // includes the new Score (Req 13.3).
  const ownBoatName = saving.loggedIn ? saving.best?.name : undefined;
  const leaderboard = {
    load: loadLeaderboard,
    refreshKey: saving.status.kind === 'saved' ? saving.status.launchId : 0,
    puzzleDay: config.puzzleDay,
    isToday: init.isToday,
    ...(ownBoatName === undefined ? {} : { ownBoatName }),
    ...reportIfLoggedIn,
  };

  switch (state.screen) {
    case 'start':
      if (init.isModerator && modReviewOpen) {
        return (
          <ModReview
            loadQueue={loadModQueue}
            moderate={moderate}
            onBack={closeModReview}
          />
        );
      }
      return (
        <Start
          config={config}
          level={level}
          progress={{
            loggedIn: saving.loggedIn,
            best: saving.best,
            streak: saving.streak,
            banner: saveBanner(saving.status),
          }}
          privacy={{
            showUsername,
            pending: settingsPending,
            notice: privacyNotice,
            onChange: onShowUsernameChange,
          }}
          onPlay={onPlay}
          {...(init.isModerator ? { onModReview: openModReview } : {})}
          awards={awardsCard}
          hints={hints}
        />
      );
    case 'build':
      return (
        <Build
          config={config}
          level={level}
          design={state.design}
          onDesignChange={onDesignChange}
          onLaunch={onLaunch}
          hints={hints}
          reducedMotion={reducedMotion}
          onNameCommit={onNameCommit}
          nameNotice={nameNotice}
        />
      );
    case 'replay':
      return state.run ? (
        <Replay
          world={world}
          level={level}
          design={state.run.design}
          frames={state.run.result.frames ?? NO_FRAMES}
          outcome={state.run.result.outcome}
          reason={state.run.result.reason}
          reducedMotion={reducedMotion}
          onDone={onReplayDone}
          audio={audio}
          hints={hints}
        />
      ) : null;
    case 'result':
      if (state.run && canSeeGhosts && ghostsOpen) {
        return (
          <Ghosts
            loadGhosts={loadGhosts}
            report={report}
            config={config}
            level={level}
            world={world}
            reducedMotion={reducedMotion}
            audio={audio}
            onBack={closeGhosts}
          />
        );
      }
      return state.run ? (
        <Result
          result={state.run.result}
          level={level}
          world={world}
          design={state.run.design}
          save={resultSave(saving)}
          onRetry={onRetry}
          onHome={onHome}
          {...(canSeeGhosts ? { onGhosts: openGhosts } : {})}
          {...(canComment ? { comment } : {})}
          leaderboard={leaderboard}
          awards={awardsCard}
          hints={hints}
        />
      ) : null;
  }
}
